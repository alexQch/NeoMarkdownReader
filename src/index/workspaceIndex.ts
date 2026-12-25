import { minimatch } from 'minimatch'
import * as vscode from 'vscode'
import {
  CACHE_SCHEMA_VERSION,
  parseCache,
  serializeCache,
  type CacheData,
  type CachedNote
} from '../core/cache'
import { NoteIndex } from '../core/note-index'
import { parseNote } from '../core/parser'
import {
  assignFolderPrefixes,
  baseName,
  noteIdFromRelative,
  stripMarkdownExtension
} from '../core/paths'
import type { Note } from '../core/types'

const DEFAULT_EXCLUDES = [
  '**/node_modules/**',
  '**/.git/**',
  '**/.hg/**',
  '**/.svn/**',
  '**/dist/**',
  '**/out/**'
]

const DOCUMENT_DEBOUNCE_MS = 200
const PERSIST_DEBOUNCE_MS = 1500
const SCAN_BATCH_SIZE = 24

export interface IndexStats {
  notes: number
  links: number
  tags: number
  ready: boolean
  scanning: boolean
  error?: string
}

/** Notes whose parsed content changed; empty means "assume everything". */
export interface IndexChange {
  changed: string[]
}

export class WorkspaceIndex implements vscode.Disposable {
  private readonly index = new NoteIndex()
  private readonly uris = new Map<string, vscode.Uri>()
  private readonly cacheEntries = new Map<string, CachedNote>()
  private readonly changeEmitter = new vscode.EventEmitter<IndexChange>()
  private readonly disposables: vscode.Disposable[] = []
  private readonly folderPrefixes = new Map<string, string>()
  private readonly documentTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >()
  private readonly cacheUri: vscode.Uri | undefined
  private readonly extensionVersion: string
  private excludePatterns: string[]
  private maxFileSize: number
  private persistTimer: ReturnType<typeof setTimeout> | undefined
  private scanPromise: Promise<void> | undefined
  private scanning = false
  private pendingRebuild = false
  private ready = false
  private failure: string | undefined
  private disposed = false
  private readonly syncTokens = new Map<string, number>()

  readonly onDidChange = this.changeEmitter.event

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly output: vscode.OutputChannel
  ) {
    this.extensionVersion = String(
      context.extension.packageJSON.version ?? '0.0.0'
    )
    this.cacheUri = context.storageUri
      ? vscode.Uri.joinPath(context.storageUri, 'note-index.json')
      : undefined
    this.excludePatterns = this.readExcludePatterns()
    this.maxFileSize = this.readMaxFileSize()
    this.refreshFolderPrefixes()
  }

  get notes(): NoteIndex {
    return this.index
  }

  start(): Promise<void> {
    this.scanPromise ??= this.initialize()
    return this.scanPromise
  }

  stats(): IndexStats {
    return {
      notes: this.index.size,
      links: this.index.linkCount,
      tags: this.index.tagCount,
      ready: this.ready,
      scanning: this.scanning,
      error: this.failure
    }
  }

  noteIdFor(uri: vscode.Uri): string | undefined {
    const folder = vscode.workspace.getWorkspaceFolder(uri)
    if (!folder) {
      return undefined
    }
    const prefix = this.folderPrefixes.get(folder.uri.toString())
    if (!prefix) {
      return undefined
    }
    // `asRelativePath` yields `<folder>/<inside>` for the folder we already
    // matched, so the remainder is the path within that folder even when two
    // folders share a display name.
    const relative = vscode.workspace.asRelativePath(uri, true)
    const separator = relative.indexOf('/')
    if (separator === -1) {
      return undefined
    }
    const within = relative.slice(separator + 1)
    if (!within) {
      return undefined
    }
    return noteIdFromRelative(`${prefix}/${within}`)
  }

  uriFor(noteId: string): vscode.Uri | undefined {
    const known = this.uris.get(noteId)
    if (known) {
      return known
    }
    for (const [folderKey, prefix] of this.folderPrefixes) {
      if (!noteId.startsWith(`${prefix}/`)) {
        continue
      }
      const folder = (vscode.workspace.workspaceFolders ?? []).find(
        (candidate) => candidate.uri.toString() === folderKey
      )
      if (!folder) {
        continue
      }
      return vscode.Uri.joinPath(
        folder.uri,
        ...noteId.slice(prefix.length + 1).split('/')
      )
    }
    return undefined
  }

  /**
   * Parsed view of an open document, owned by the index so the reader never
   * parses the same text twice.
   */
  noteForDocument(document: vscode.TextDocument): Note {
    const text = document.getText()
    const hash = hashText(text)
    const id = this.trackedIdFor(document.uri)
    if (!id) {
      return this.createNote(
        baseName(document.uri.path),
        text,
        -1,
        Buffer.byteLength(text, 'utf8')
      )
    }
    const existing = this.index.get(id)
    if (existing?.hash === hash) {
      this.uris.set(id, document.uri)
      return existing
    }
    return this.storeFromDocument(document, id, text)
  }

  async rebuild(): Promise<void> {
    if (this.disposed) {
      return
    }
    if (this.scanning) {
      // A scan cannot be restarted mid-flight; run one more pass when it ends
      // so a settings change during the initial scan is not silently dropped.
      this.pendingRebuild = true
      return
    }
    do {
      this.pendingRebuild = false
      await this.runRebuild()
    } while (this.pendingRebuild && !this.disposed)
  }

  private async runRebuild(): Promise<void> {
    this.scanning = true
    this.failure = undefined
    this.index.clear()
    this.uris.clear()
    this.cacheEntries.clear()
    this.emitChange([])
    try {
      await this.scanWorkspace()
    } catch (error) {
      this.reportFailure(error)
    } finally {
      this.scanning = false
      this.ready = true
      this.emitChange([])
      this.schedulePersist()
    }
  }

  async syncUri(uri: vscode.Uri, force = false): Promise<void> {
    if (this.disposed) {
      return
    }
    const id = this.noteIdFor(uri)
    if (!id || this.isExcluded(id)) {
      return
    }
    await this.indexUri(uri, force, false)
  }

  async shutdown(): Promise<void> {
    await this.persist()
    this.dispose()
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    for (const timer of this.documentTimers.values()) {
      clearTimeout(timer)
    }
    this.documentTimers.clear()
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = undefined
    }
    for (const disposable of this.disposables) {
      disposable.dispose()
    }
    this.disposables.length = 0
    this.changeEmitter.dispose()
  }

  private async initialize(): Promise<void> {
    this.scanning = true
    this.registerListeners()
    try {
      await this.loadCache()
      this.emitChange([])
      await this.scanWorkspace()
      this.failure = undefined
    } catch (error) {
      // Never leave `scanning` set: that would disable rebuilds and leave the
      // status bar spinning for the rest of the session.
      this.reportFailure(error)
    } finally {
      this.scanning = false
      this.ready = true
      this.emitChange([])
      this.schedulePersist()
      if (this.pendingRebuild) {
        this.pendingRebuild = false
        void this.rebuild()
      }
    }
  }

  private reportFailure(error: unknown): void {
    this.failure = String(error)
    this.output.appendLine(`Neo: indexing failed: ${this.failure}`)
  }

  private registerListeners(): void {
    const watcher = vscode.workspace.createFileSystemWatcher('**/*.md')
    this.disposables.push(
      watcher,
      watcher.onDidCreate((uri) => {
        void this.syncUri(uri)
      }),
      watcher.onDidChange((uri) => {
        if (!this.isDirtyDocument(uri)) {
          void this.syncUri(uri)
        }
      }),
      watcher.onDidDelete((uri) => {
        this.removeUri(uri)
      }),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (this.isTrackedDocument(event.document)) {
          this.scheduleDocumentUpdate(event.document)
        }
      }),
      vscode.workspace.onDidSaveTextDocument((document) => {
        if (this.isTrackedDocument(document)) {
          this.scheduleDocumentUpdate(document, 0)
        }
      }),
      vscode.workspace.onDidCloseTextDocument((document) => {
        if (this.isTrackedDocument(document)) {
          void this.syncUri(document.uri, true)
        }
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (
          event.affectsConfiguration('neoMd.notes.exclude') ||
          event.affectsConfiguration('neoMd.index.maxFileSizeKB')
        ) {
          this.excludePatterns = this.readExcludePatterns()
          this.maxFileSize = this.readMaxFileSize()
          void this.rebuild()
        }
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        // Ids are derived from folder names, so the whole index is stale.
        this.refreshFolderPrefixes()
        void this.rebuild()
      })
    )
  }

  private async loadCache(): Promise<void> {
    if (!this.cacheUri) {
      return
    }
    try {
      const bytes = await vscode.workspace.fs.readFile(this.cacheUri)
      const data = parseCache(new TextDecoder().decode(bytes))
      if (
        !data ||
        data.extensionVersion !== this.extensionVersion ||
        data.workspaceKey !== this.workspaceKey()
      ) {
        return
      }
      for (const [id, entry] of Object.entries(data.files)) {
        const uri = this.uriFor(id)
        if (!uri) {
          continue
        }
        this.index.set(entry.note)
        this.uris.set(id, uri)
        this.cacheEntries.set(id, entry)
      }
      this.output.appendLine(`Neo: loaded ${this.index.size} notes from cache`)
    } catch {
      // A missing or unreadable cache is simply rebuilt.
    }
  }

  private async scanWorkspace(): Promise<void> {
    const files = await vscode.workspace.findFiles(
      '**/*.md',
      this.excludeGlob(),
      undefined
    )
    const seen = new Set<string>()

    for (let offset = 0; offset < files.length; offset += SCAN_BATCH_SIZE) {
      if (this.disposed) {
        return
      }
      const batch = files.slice(offset, offset + SCAN_BATCH_SIZE)
      await Promise.all(
        batch.map(async (uri) => {
          const id = this.noteIdFor(uri)
          if (!id || this.isExcluded(id)) {
            return
          }
          seen.add(id)
          await this.indexUri(uri, false, true)
        })
      )
      await yieldToHost()
    }

    const openIds = new Set(
      vscode.workspace.textDocuments
        .map((document) => this.noteIdFor(document.uri))
        .filter((id): id is string => typeof id === 'string')
    )
    for (const note of [...this.index.all()]) {
      if (!seen.has(note.id) && !openIds.has(note.id)) {
        this.index.delete(note.id)
        this.uris.delete(note.id)
        this.cacheEntries.delete(note.id)
      }
    }
    this.output.appendLine(`Neo: indexed ${this.index.size} notes`)
  }

  private async indexUri(
    uri: vscode.Uri,
    force: boolean,
    silent: boolean
  ): Promise<void> {
    const id = this.noteIdFor(uri)
    if (!id) {
      return
    }
    const token = this.beginSync(id)
    try {
      const stat = await vscode.workspace.fs.stat(uri)
      if (!this.isSyncCurrent(id, token)) {
        return
      }
      if (stat.size > this.maxFileSize) {
        const hadNote = this.index.delete(id)
        this.uris.delete(id)
        this.cacheEntries.delete(id)
        if (hadNote && !silent) {
          this.emitChange([id])
        }
        return
      }

      const cached = this.cacheEntries.get(id)
      if (
        !force &&
        cached &&
        cached.mtime !== -1 &&
        cached.mtime === stat.mtime &&
        cached.size === stat.size
      ) {
        if (!this.index.has(id)) {
          this.index.set(cached.note)
          this.uris.set(id, uri)
        }
        return
      }

      const bytes = await vscode.workspace.fs.readFile(uri)
      if (!this.isSyncCurrent(id, token)) {
        return
      }
      const text = new TextDecoder().decode(bytes)
      const note = this.createNote(id, text, stat.mtime, stat.size)
      const previous = this.index.get(id)
      this.index.set(note)
      this.uris.set(id, uri)
      this.cacheEntries.set(id, {
        mtime: note.mtime,
        size: note.size,
        note
      })
      if (!silent && previous?.hash !== note.hash) {
        this.emitChange([id])
      }
      this.schedulePersist()
    } catch (error) {
      this.output.appendLine(
        `Neo: failed to index ${uri.fsPath}: ${String(error)}`
      )
    }
  }

  private scheduleDocumentUpdate(
    document: vscode.TextDocument,
    delay = DOCUMENT_DEBOUNCE_MS
  ): void {
    const key = document.uri.toString()
    const existing = this.documentTimers.get(key)
    if (existing) {
      clearTimeout(existing)
    }
    const timer = setTimeout(() => {
      this.documentTimers.delete(key)
      void this.updateFromDocument(document)
    }, delay)
    timer.unref?.()
    this.documentTimers.set(key, timer)
  }

  private async updateFromDocument(
    document: vscode.TextDocument
  ): Promise<void> {
    if (this.disposed || !this.isTrackedDocument(document)) {
      return
    }
    const id = this.noteIdFor(document.uri)
    if (!id) {
      return
    }
    const text = document.getText()
    const hash = hashText(text)
    const previous = this.index.get(id)
    const wasUnsaved = previous?.mtime === -1
    if (previous?.hash === hash && !(wasUnsaved && !document.isDirty)) {
      return
    }

    const token = this.beginSync(id)
    let mtime = -1
    let size = Buffer.byteLength(text, 'utf8')
    if (!document.isDirty) {
      try {
        const stat = await vscode.workspace.fs.stat(document.uri)
        mtime = stat.mtime
        size = stat.size
      } catch {
        // The file may not exist yet; keep the unsaved sentinel.
      }
    }
    if (!this.isSyncCurrent(id, token)) {
      return
    }

    const note = this.createNote(id, text, mtime, size)
    this.index.set(note)
    this.uris.set(id, document.uri)
    this.cacheEntries.set(id, { mtime, size, note })
    this.emitChange([id])
    this.schedulePersist()
  }

  private removeUri(uri: vscode.Uri): void {
    const id = this.noteIdFor(uri)
    if (!id) {
      return
    }
    // Invalidate any in-flight read so a deleted note cannot be resurrected.
    this.beginSync(id)
    const removed = this.index.delete(id)
    this.uris.delete(id)
    this.cacheEntries.delete(id)
    if (removed) {
      this.emitChange([id])
      this.schedulePersist()
    }
  }

  private beginSync(id: string): number {
    const token = (this.syncTokens.get(id) ?? 0) + 1
    this.syncTokens.set(id, token)
    return token
  }

  private isSyncCurrent(id: string, token: number): boolean {
    return !this.disposed && this.syncTokens.get(id) === token
  }

  private createNote(
    id: string,
    text: string,
    mtime: number,
    size: number
  ): Note {
    const parsed = parseNote(text, stripMarkdownExtension(baseName(id)))
    return {
      id,
      ...parsed,
      mtime,
      size,
      hash: hashText(text)
    }
  }

  private storeFromDocument(
    document: vscode.TextDocument,
    id: string,
    text: string
  ): Note {
    const size = Buffer.byteLength(text, 'utf8')
    // The on-disk mtime is unknown here; the sentinel makes the next sync
    // re-read the file and fill it in.
    const note = this.createNote(id, text, -1, size)
    this.index.set(note)
    this.uris.set(id, document.uri)
    this.cacheEntries.set(id, { mtime: -1, size, note })
    this.emitChange([id])
    this.schedulePersist()
    return note
  }

  private trackedIdFor(uri: vscode.Uri): string | undefined {
    const id = this.noteIdFor(uri)
    return id && !this.isExcluded(id) ? id : undefined
  }

  private refreshFolderPrefixes(): void {
    this.folderPrefixes.clear()
    const folders = vscode.workspace.workspaceFolders ?? []
    const prefixes = assignFolderPrefixes(folders.map((folder) => folder.name))
    folders.forEach((folder, position) => {
      this.folderPrefixes.set(folder.uri.toString(), prefixes[position])
    })
  }

  private workspaceKey(): string {
    const folders = vscode.workspace.workspaceFolders ?? []
    return hashText(
      folders
        .map((folder) => `${folder.name}\u0000${folder.uri.toString()}`)
        .sort()
        .join('\n')
    )
  }

  private isTrackedDocument(document: vscode.TextDocument): boolean {
    return (
      document.languageId === 'markdown' && this.isTrackedUri(document.uri)
    )
  }

  private isTrackedUri(uri: vscode.Uri): boolean {
    const id = this.noteIdFor(uri)
    return !!id && /\.md$/i.test(id) && !this.isExcluded(id)
  }

  private isDirtyDocument(uri: vscode.Uri): boolean {
    return vscode.workspace.textDocuments.some(
      (document) =>
        document.uri.toString() === uri.toString() && document.isDirty
    )
  }

  private isExcluded(relativePath: string): boolean {
    if (this.excludePatterns.length === 0) {
      return false
    }
    const within = this.withinFolder(relativePath)
    return this.excludePatterns.some(
      (pattern) =>
        minimatch(relativePath, pattern, { dot: true }) ||
        (within !== undefined &&
          within !== relativePath &&
          minimatch(within, pattern, { dot: true }))
    )
  }

  /** Path of a note id inside its workspace folder, without the folder prefix. */
  private withinFolder(id: string): string | undefined {
    for (const prefix of this.folderPrefixes.values()) {
      if (id.startsWith(`${prefix}/`)) {
        return id.slice(prefix.length + 1)
      }
    }
    return undefined
  }

  private readExcludePatterns(): string[] {
    const configured = vscode.workspace
      .getConfiguration('neoMd')
      .get<string[]>('notes.exclude')
    return Array.isArray(configured) ? configured : DEFAULT_EXCLUDES
  }

  private readMaxFileSize(): number {
    const size = vscode.workspace
      .getConfiguration('neoMd')
      .get<number>('index.maxFileSizeKB', 2048)
    return Math.max(1, size) * 1024
  }

  private excludeGlob(): string | null {
    if (this.excludePatterns.length === 0) {
      return null
    }
    return this.excludePatterns.length === 1
      ? this.excludePatterns[0]
      : `{${this.excludePatterns.join(',')}}`
  }

  private emitChange(changed: string[]): void {
    if (!this.disposed) {
      this.changeEmitter.fire({ changed })
    }
  }

  private schedulePersist(): void {
    if (!this.cacheUri) {
      return
    }
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
    }
    this.persistTimer = setTimeout(() => {
      this.persistTimer = undefined
      void this.persist()
    }, PERSIST_DEBOUNCE_MS)
    this.persistTimer.unref?.()
  }

  private async persist(): Promise<void> {
    if (!this.cacheUri || this.disposed) {
      return
    }
    const files: Record<string, CachedNote> = {}
    for (const [id, entry] of this.cacheEntries) {
      if (this.index.has(id)) {
        files[id] = entry
      }
    }
    const data: CacheData = {
      schemaVersion: CACHE_SCHEMA_VERSION,
      extensionVersion: this.extensionVersion,
      workspaceKey: this.workspaceKey(),
      files
    }
    try {
      const storageUri = this.context.storageUri
      if (!storageUri) {
        return
      }
      await vscode.workspace.fs.createDirectory(storageUri)
      const temporary = this.cacheUri.with({
        path: `${this.cacheUri.path}.tmp`
      })
      await vscode.workspace.fs.writeFile(
        temporary,
        new TextEncoder().encode(serializeCache(data))
      )
      await vscode.workspace.fs.rename(temporary, this.cacheUri, {
        overwrite: true
      })
    } catch (error) {
      this.output.appendLine(`Neo: failed to persist index cache: ${String(error)}`)
    }
  }
}

function yieldToHost(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
}

function hashText(value: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16)
}
