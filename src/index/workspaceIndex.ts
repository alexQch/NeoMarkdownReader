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
import { baseName, noteIdFromRelative, stripMarkdownExtension } from '../core/paths'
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
}

export class WorkspaceIndex implements vscode.Disposable {
  private readonly index = new NoteIndex()
  private readonly uris = new Map<string, vscode.Uri>()
  private readonly cacheEntries = new Map<string, CachedNote>()
  private readonly changeEmitter = new vscode.EventEmitter<void>()
  private readonly disposables: vscode.Disposable[] = []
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
  private ready = false
  private disposed = false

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
      scanning: this.scanning
    }
  }

  noteIdFor(uri: vscode.Uri): string | undefined {
    if (!vscode.workspace.getWorkspaceFolder(uri)) {
      return undefined
    }
    return noteIdFromRelative(vscode.workspace.asRelativePath(uri, true))
  }

  uriFor(noteId: string): vscode.Uri | undefined {
    const known = this.uris.get(noteId)
    if (known) {
      return known
    }
    const folders = vscode.workspace.workspaceFolders ?? []
    for (const folder of folders) {
      const prefix = `${folder.name}/`
      if (noteId.startsWith(prefix)) {
        return vscode.Uri.joinPath(
          folder.uri,
          ...noteId.slice(prefix.length).split('/')
        )
      }
    }
    if (folders.length === 1) {
      return vscode.Uri.joinPath(folders[0].uri, ...noteId.split('/'))
    }
    return undefined
  }

  async rebuild(): Promise<void> {
    if (this.scanning) {
      return
    }
    this.scanning = true
    this.index.clear()
    this.uris.clear()
    this.cacheEntries.clear()
    this.emitChange()
    try {
      await this.scanWorkspace()
    } finally {
      this.scanning = false
      this.ready = true
      this.emitChange()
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
    await this.loadCache()
    this.emitChange()
    await this.scanWorkspace()
    this.scanning = false
    this.ready = true
    this.emitChange()
    this.schedulePersist()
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
      if (!data || data.extensionVersion !== this.extensionVersion) {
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
    try {
      const stat = await vscode.workspace.fs.stat(uri)
      if (stat.size > this.maxFileSize) {
        const hadNote = this.index.delete(id)
        this.uris.delete(id)
        this.cacheEntries.delete(id)
        if (hadNote && !silent) {
          this.emitChange()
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
        this.emitChange()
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

    const note = this.createNote(id, text, mtime, size)
    this.index.set(note)
    this.uris.set(id, document.uri)
    this.cacheEntries.set(id, { mtime, size, note })
    this.emitChange()
    this.schedulePersist()
  }

  private removeUri(uri: vscode.Uri): void {
    const id = this.noteIdFor(uri)
    if (!id) {
      return
    }
    const removed = this.index.delete(id)
    this.uris.delete(id)
    this.cacheEntries.delete(id)
    if (removed) {
      this.emitChange()
      this.schedulePersist()
    }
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
    return this.excludePatterns.some((pattern) =>
      minimatch(relativePath, pattern, { dot: true })
    )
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

  private emitChange(): void {
    if (!this.disposed) {
      this.changeEmitter.fire()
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
