import { randomBytes } from 'node:crypto'
import * as path from 'node:path'
import * as vscode from 'vscode'
import { baseName } from '../core/paths'
import type { WorkspaceIndex } from '../index/workspaceIndex'
import { renderMarkdown } from './render'

export const READER_VIEW_TYPE = 'neoMd.reader'

export interface ReaderRenderAck {
  headings: number
  links: number
  title: string
}

interface PendingReveal {
  heading?: string
  blockId?: string
  line?: number
}

export class NeoReaderProvider implements vscode.CustomTextEditorProvider {
  private readonly panelsByNote = new Map<string, vscode.WebviewPanel>()
  private readonly sourceLineWaiters = new Map<
    string,
    (line: number | undefined) => void
  >()
  private readonly pendingReveal = new Map<string, PendingReveal>()
  private readonly renderWaiters = new Map<
    string,
    Array<(ack: ReaderRenderAck | undefined, error?: Error) => void>
  >()

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly index: WorkspaceIndex,
    private readonly output: vscode.OutputChannel,
    private readonly onReaderOpened?: () => void
  ) {}

  async resolveCustomTextEditor(
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel,
    _token: vscode.CancellationToken
  ): Promise<void> {
    this.onReaderOpened?.()
    const noteId = this.noteIdForUri(document.uri)
    const webview = panel.webview
    webview.options = {
      enableScripts: true,
      localResourceRoots: this.localRoots(document)
    }
    webview.html = this.createHtml(webview)

    this.panelsByNote.set(noteId, panel)

    let disposed = false
    let renderCounter = 0
    let renderTimer: ReturnType<typeof setTimeout> | undefined

    const render = async (): Promise<void> => {
      if (disposed) {
        return
      }
      const currentRender = (renderCounter += 1)
      const configuration = vscode.workspace.getConfiguration('neoMd')
      const showToc = configuration.get<boolean>('reader.showToc', true)
      const showBacklinks = configuration.get<boolean>(
        'reader.showBacklinks',
        true
      )

      try {
        // The index owns parsing, so the same text is never parsed twice.
        const note = this.index.noteForDocument(document)
        const result = await renderMarkdown(document.getText(), {
          note,
          index: this.index.notes,
          renderMath: configuration.get<boolean>('reader.renderMath', true),
          toResourceUri: (src) =>
            this.resourceUri(webview, document.uri, src)
        })
        if (disposed || currentRender !== renderCounter) {
          return
        }

        await webview.postMessage({
          type: 'render',
          html: result.html,
          meta: {
            title: note.title,
            path: vscode.workspace.asRelativePath(document.uri),
            toc: showToc ? result.toc : [],
            showToc,
            showBacklinks,
            backlinks: showBacklinks ? result.backlinks : [],
            backlinksTotal: showBacklinks ? result.backlinkTotal : 0
          }
        })

        const pending = this.pendingReveal.get(noteId)
        if (pending) {
          this.pendingReveal.delete(noteId)
          await webview.postMessage({ type: 'reveal', ...pending })
        }
      } catch (error) {
        this.output.appendLine(`Neo: failed to render ${document.uri.fsPath}: ${String(error)}`)
        if (!disposed && currentRender === renderCounter) {
          await webview.postMessage({
            type: 'error',
            message: `Could not render this note: ${String(error)}`
          })
        }
      }
    }

    const scheduleRender = (delay = 150): void => {
      if (disposed) {
        return
      }
      if (renderTimer) {
        clearTimeout(renderTimer)
      }
      renderTimer = setTimeout(() => {
        renderTimer = undefined
        void render()
      }, delay)
      renderTimer.unref?.()
    }

    const messageSubscription = webview.onDidReceiveMessage(
      (message: unknown) => {
        if (isRecord(message) && message.type === 'ready') {
          void render()
          return
        }
        if (isRecord(message) && message.type === 'rendered') {
          const waiters = this.renderWaiters.get(document.uri.toString())
          if (waiters) {
            this.renderWaiters.delete(document.uri.toString())
            const ack: ReaderRenderAck = {
              headings: asNumber(message.headings) ?? 0,
              links: asNumber(message.links) ?? 0,
              title: asString(message.title) ?? ''
            }
            for (const waiter of waiters) {
              waiter(ack)
            }
          }
          return
        }
        void this.handleMessage(message, document, panel, noteId)
      }
    )

    const documentSubscription = vscode.workspace.onDidChangeTextDocument(
      (event) => {
        if (event.document.uri.toString() === document.uri.toString()) {
          scheduleRender()
        }
      }
    )

    const indexSubscription = this.index.onDidChange((change) => {
      // This panel has already rendered its own content; only changes to other
      // notes can affect it (through backlinks).
      const ownChange =
        change.changed.length > 0 &&
        change.changed.every((id) => id === noteId)
      if (!ownChange) {
        scheduleRender(250)
      }
    })

    const configurationSubscription =
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('neoMd.reader')) {
          scheduleRender(0)
        }
      })

    const disposeTimer = setTimeout(() => {
      if (!disposed) {
        void render()
      }
    }, 1000)
    disposeTimer.unref?.()

    panel.onDidDispose(() => {
      disposed = true
      if (renderTimer) {
        clearTimeout(renderTimer)
      }
      clearTimeout(disposeTimer)
      messageSubscription.dispose()
      documentSubscription.dispose()
      indexSubscription.dispose()
      configurationSubscription.dispose()
      if (this.panelsByNote.get(noteId) === panel) {
        this.panelsByNote.delete(noteId)
      }
      this.pendingReveal.delete(noteId)
      this.settleSourceLineWaiter(noteId, undefined)
      this.failRenderWaiters(
        document.uri.toString(),
        'the Neo Reader was closed before it rendered'
      )
    })
  }

  waitForRender(
    uri: vscode.Uri,
    timeoutMs = 10_000
  ): Promise<ReaderRenderAck> {
    const key = uri.toString()
    return new Promise((resolve, reject) => {
      let settled = false
      let timeout: ReturnType<typeof setTimeout>
      const finish = (
        ack: ReaderRenderAck | undefined,
        error?: Error
      ): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timeout)
        this.removeRenderWaiter(key, finish)
        if (error) {
          reject(error)
        } else if (ack) {
          resolve(ack)
        } else {
          reject(new Error(`Neo Reader did not render ${key}`))
        }
      }
      timeout = setTimeout(() => {
        finish(
          undefined,
          new Error(`Timed out waiting for Neo Reader to render ${key}`)
        )
      }, timeoutMs)
      timeout.unref?.()
      const waiters = this.renderWaiters.get(key) ?? []
      waiters.push(finish)
      this.renderWaiters.set(key, waiters)
    })
  }

  private removeRenderWaiter(
    key: string,
    waiter: (ack: ReaderRenderAck | undefined, error?: Error) => void
  ): void {
    const waiters = this.renderWaiters.get(key)
    if (!waiters) {
      return
    }
    const remaining = waiters.filter((candidate) => candidate !== waiter)
    if (remaining.length === 0) {
      this.renderWaiters.delete(key)
    } else {
      this.renderWaiters.set(key, remaining)
    }
  }

  private failRenderWaiters(key: string, reason: string): void {
    const waiters = this.renderWaiters.get(key)
    if (!waiters) {
      return
    }
    this.renderWaiters.delete(key)
    for (const waiter of waiters) {
      waiter(undefined, new Error(`Neo Reader did not render: ${reason}`))
    }
  }

  private settleSourceLineWaiter(
    noteId: string,
    line: number | undefined
  ): void {
    const waiter = this.sourceLineWaiters.get(noteId)
    if (waiter) {
      this.sourceLineWaiters.delete(noteId)
      waiter(line)
    }
  }

  private async handleMessage(
    message: unknown,
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel,
    noteId: string
  ): Promise<void> {
    if (!isRecord(message) || typeof message.type !== 'string') {
      return
    }
    switch (message.type) {
      case 'openLink': {
        const target =
          typeof message.target === 'string' ? message.target : undefined
        if (target === undefined) {
          return
        }
        await this.openWikiLink(
          document,
          panel,
          noteId,
          target,
          asString(message.heading),
          asString(message.blockId)
        )
        return
      }
      case 'openHref': {
        const href = asString(message.href)
        if (href) {
          await this.openHref(document, href)
        }
        return
      }
      case 'sourceLine': {
        this.settleSourceLineWaiter(noteId, asNumber(message.line))
        return
      }
      case 'openNote': {
        const id = asString(message.id)
        if (id) {
          await this.openNote(id, asNumber(message.line))
        }
        return
      }
      default:
        return
    }
  }

  private async openWikiLink(
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel,
    noteId: string,
    target: string,
    heading?: string,
    blockId?: string
  ): Promise<void> {
    if (isAttachmentTarget(target)) {
      await this.openRelativeFile(document, target)
      return
    }

    const fromNote = this.index.noteForDocument(document)
    const resolved = this.index.notes.resolve(fromNote, {
      target,
      heading,
      blockId
    })

    if (!resolved.noteId) {
      await this.offerCreateNote(document, target)
      return
    }

    if (resolved.noteId === noteId) {
      await panel.webview.postMessage({
        type: 'reveal',
        heading,
        blockId,
        line: resolved.line
      })
      return
    }

    const uri = this.index.uriFor(resolved.noteId)
    if (!uri) {
      void vscode.window.showWarningMessage(
        `Neo: could not locate note "${resolved.noteId}".`
      )
      return
    }

    const opened = await this.openReader(uri, resolved.noteId, {
      heading,
      blockId,
      line: resolved.line
    })
    if (!opened) {
      return
    }

    const existing = this.panelsByNote.get(resolved.noteId)
    if (existing) {
      existing.reveal(existing.viewColumn)
      const pending = this.pendingReveal.get(resolved.noteId)
      if (pending) {
        this.pendingReveal.delete(resolved.noteId)
        await existing.webview.postMessage({ type: 'reveal', ...pending })
      }
    }
  }

  private async openHref(
    document: vscode.TextDocument,
    href: string
  ): Promise<void> {
    if (/^(?:https?|mailto):/i.test(href)) {
      await vscode.env.openExternal(vscode.Uri.parse(href))
      return
    }
    if (href.startsWith('#')) {
      return
    }
    const pathPart = href.split('#')[0].split('?')[0]
    if (!pathPart) {
      return
    }
    const uri = this.resolveRelativeUri(document.uri, pathPart)
    if (!uri) {
      return
    }
    try {
      await vscode.workspace.fs.stat(uri)
    } catch {
      void vscode.window.showWarningMessage(`Neo: file not found: ${pathPart}`)
      return
    }
    if (/\.md$/i.test(uri.path)) {
      await vscode.commands.executeCommand('vscode.openWith', uri, READER_VIEW_TYPE, {
        preview: false
      })
    } else {
      await vscode.commands.executeCommand('vscode.open', uri)
    }
  }

  private async openRelativeFile(
    document: vscode.TextDocument,
    target: string
  ): Promise<void> {
    const uri = this.resolveRelativeUri(document.uri, target)
    if (!uri) {
      return
    }
    await vscode.commands.executeCommand('vscode.open', uri)
  }

  private noteIdForUri(uri: vscode.Uri): string {
    return this.index.noteIdFor(uri) ?? baseName(uri.path)
  }

  /**
   * Open (or focus) the reader for a note and, when a line is given, reveal it.
   * Used by the toggle command to carry the editor's viewport across.
   */
  async openReaderAt(uri: vscode.Uri, line?: number): Promise<void> {
    const noteId = this.noteIdForUri(uri)
    const existing = this.panelsByNote.get(noteId)
    if (existing) {
      existing.reveal(existing.viewColumn)
      if (line !== undefined) {
        await existing.webview.postMessage({ type: 'reveal', line })
      }
      return
    }
    await this.openReader(uri, noteId, { line })
  }

  /**
   * Open a note in a reader tab. The reveal is queued only for the new panel:
   * if the open command fails the queued position is dropped, so a later
   * unrelated render cannot jump to a stale line.
   */
  private async openReader(
    uri: vscode.Uri,
    noteId: string,
    reveal: PendingReveal
  ): Promise<boolean> {
    const queued = reveal.line !== undefined || reveal.heading || reveal.blockId
    if (queued) {
      this.pendingReveal.set(noteId, reveal)
    }
    try {
      await vscode.commands.executeCommand(
        'vscode.openWith',
        uri,
        READER_VIEW_TYPE,
        { preview: false }
      )
      return true
    } catch (error) {
      this.pendingReveal.delete(noteId)
      this.output.appendLine(
        `Neo: failed to open ${uri.fsPath} in the reader: ${String(error)}`
      )
      void vscode.window.showWarningMessage(
        `Neo: could not open ${baseName(uri.path)} in the reader.`
      )
      return false
    }
  }

  private async openNote(noteId: string, line?: number): Promise<void> {
    const uri = this.index.uriFor(noteId)
    if (!uri) {
      return
    }
    const existing = this.panelsByNote.get(noteId)
    if (existing) {
      existing.reveal(existing.viewColumn)
      if (line) {
        await existing.webview.postMessage({ type: 'reveal', line })
      }
      return
    }
    await this.openReader(uri, noteId, { line })
  }

  /**
   * Reveal the note in a text editor. The reader reports which heading is on
   * screen so the editor lands near the same place, without needing any chrome
   * in the reader itself.
   */
  async openSourceFor(document: vscode.TextDocument): Promise<void> {
    const line = await this.requestVisibleLine(this.noteIdForUri(document.uri))
    await this.openSource(document, line)
  }

  private requestVisibleLine(noteId: string): Promise<number | undefined> {
    const panel = this.panelsByNote.get(noteId)
    if (!panel) {
      return Promise.resolve(undefined)
    }
    return new Promise((resolve) => {
      let settled = false
      const finish = (line: number | undefined): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        if (this.sourceLineWaiters.get(noteId) === finish) {
          this.sourceLineWaiters.delete(noteId)
        }
        resolve(line)
      }
      const timer = setTimeout(() => finish(undefined), 400)
      timer.unref?.()
      this.sourceLineWaiters.set(noteId, finish)
      void panel.webview.postMessage({ type: 'requestSourceLine' })
    })
  }

  private async openSource(
    document: vscode.TextDocument,
    line?: number
  ): Promise<void> {
    const editor = await vscode.window.showTextDocument(document, {
      preview: false,
      viewColumn: vscode.ViewColumn.Active
    })
    if (line && line > 0) {
      const position = new vscode.Position(line - 1, 0)
      editor.selection = new vscode.Selection(position, position)
      // Top-aligned so a reader -> source -> reader round trip lands on the
      // same line instead of drifting toward the middle of the document.
      editor.revealRange(
        new vscode.Range(position, position),
        vscode.TextEditorRevealType.AtTop
      )
    }
  }

  private async offerCreateNote(
    document: vscode.TextDocument,
    target: string
  ): Promise<void> {
    const clean = target.trim()
    if (!clean) {
      return
    }
    const choice = await vscode.window.showInformationMessage(
      `Note "${clean}" was not found.`,
      'Create note'
    )
    if (choice !== 'Create note') {
      return
    }
    const created = await this.createNote(document, clean)
    if (!created) {
      return
    }
    await this.openReader(created.uri, created.id, { line: 1 })
  }

  private async createNote(
    document: vscode.TextDocument,
    target: string
  ): Promise<{ id: string; uri: vscode.Uri } | undefined> {
    const folder = vscode.workspace.getWorkspaceFolder(document.uri)
    if (!folder) {
      void vscode.window.showWarningMessage(
        'Neo: open a workspace folder before creating notes.'
      )
      return undefined
    }

    const segments = target
      .replace(/\\/g, '/')
      .split('/')
      .map((segment) => segment.trim())
      .filter((segment) => segment && segment !== '.' && segment !== '..')
    if (segments.length === 0) {
      return undefined
    }
    const title = segments[segments.length - 1].replace(/\.md$/i, '')
    if (!title) {
      return undefined
    }
    segments[segments.length - 1] = `${title}.md`

    const base = target.includes('/')
      ? folder.uri
      : document.uri.with({
          path: document.uri.path.slice(
            0,
            document.uri.path.lastIndexOf('/') + 1
          )
        })
    const uri = vscode.Uri.joinPath(base, ...segments)
    if (!uri.path.startsWith(`${folder.uri.path}/`)) {
      void vscode.window.showWarningMessage(
        'Neo: refusing to create a note outside the workspace folder.'
      )
      return undefined
    }

    try {
      await vscode.workspace.fs.stat(uri)
      return { id: this.relativeId(uri), uri }
    } catch {
      // Create it below.
    }

    await vscode.workspace.fs.writeFile(
      uri,
      new TextEncoder().encode(`# ${title}\n`)
    )
    await this.index.syncUri(uri, true)
    return { id: this.relativeId(uri), uri }
  }

  private relativeId(uri: vscode.Uri): string {
    return this.index.noteIdFor(uri) ?? baseName(uri.path)
  }

  private resolveRelativeUri(
    documentUri: vscode.Uri,
    target: string
  ): vscode.Uri | undefined {
    let value = target
    try {
      value = decodeURI(value)
    } catch {
      // Keep raw text when percent-encoding is invalid.
    }
    value = value.replace(/\\/g, '/')
    if (!value || value.startsWith('#')) {
      return undefined
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//')) {
      return undefined
    }

    const folder = vscode.workspace.getWorkspaceFolder(documentUri)
    const documentDirectory = documentUri.path.slice(
      0,
      documentUri.path.lastIndexOf('/') + 1
    )
    const boundary = folder ? folder.uri.path : documentDirectory
    const rootRelative = value.startsWith('/')
    const basePath = rootRelative ? boundary : documentDirectory
    const relative = rootRelative ? value.slice(1) : value
    const normalized = path.posix.normalize(basePath + relative)
    const prefix = boundary.endsWith('/') ? boundary : `${boundary}/`
    if (!normalized.startsWith(prefix)) {
      return undefined
    }
    return documentUri.with({ path: normalized })
  }

  private resourceUri(
    webview: vscode.Webview,
    documentUri: vscode.Uri,
    src: string
  ): string | undefined {
    const match = /^([^?#]*)(.*)$/.exec(src)
    if (!match || !match[1]) {
      return undefined
    }
    const resolved = this.resolveRelativeUri(documentUri, match[1])
    if (!resolved) {
      return undefined
    }
    return `${webview.asWebviewUri(resolved).toString()}${match[2] ?? ''}`
  }

  private localRoots(document: vscode.TextDocument): vscode.Uri[] {
    const roots = [vscode.Uri.joinPath(this.context.extensionUri, 'media')]
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      roots.push(folder.uri)
    }
    roots.push(vscode.Uri.joinPath(document.uri, '..'))
    return roots
  }

  private createHtml(webview: vscode.Webview): string {
    const nonce = randomBytes(16).toString('hex')
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'media', 'reader.css')
    )
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'media', 'reader.js')
    )
    // Remote images are only fetched in trusted workspaces, mirroring the
    // built-in Markdown preview, so a note cannot ping a tracker from a
    // repository you have not reviewed.
    const allowRemoteImages =
      vscode.workspace.isTrusted &&
      vscode.workspace
        .getConfiguration('neoMd')
        .get<boolean>('reader.allowRemoteImages', true)
    const imageSource = allowRemoteImages
      ? `${webview.cspSource} data: https:`
      : `${webview.cspSource} data:`
    const contentSecurityPolicy = [
      "default-src 'none'",
      `img-src ${imageSource}`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `font-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
      "base-uri 'none'",
      "form-action 'none'"
    ].join('; ')

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="light dark">
  <link rel="stylesheet" href="${styleUri}">
  <title>Neo Reader</title>
</head>
<body>
  <div class="reader">
    <main id="content" class="markdown-body" tabindex="-1">
      <p class="loading">Loading…</p>
    </main>
    <footer id="backlinks" class="backlinks" hidden></footer>
  </div>
  <div id="toc-shell" class="toc-shell" hidden>
    <div id="toc-rail" class="toc-rail" tabindex="0"
         aria-label="Table of contents">
      <span class="toc-spine" aria-hidden="true"></span>
      <div id="toc-ticks" class="toc-ticks" aria-hidden="true"></div>
    </div>
    <aside id="toc-panel" class="toc-panel">
      <div class="toc-panel-title">On this page</div>
      <nav id="toc" class="toc" aria-label="Table of contents"></nav>
    </aside>
  </div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

const ATTACHMENT_PATTERN =
  /\.(?:avif|bmp|gif|ico|jpe?g|mov|mp3|mp4|pdf|png|svg|wav|webm|webp)$/i

function isAttachmentTarget(target: string): boolean {
  return ATTACHMENT_PATTERN.test(target.trim())
}
