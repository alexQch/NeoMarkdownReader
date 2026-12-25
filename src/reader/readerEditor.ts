import { randomBytes } from 'node:crypto'
import * as vscode from 'vscode'
import { baseName, resolveRelativePath } from '../core/paths'
import type { Note } from '../core/types'
import type { WorkspaceIndex } from '../index/workspaceIndex'
import {
  parseWebviewMessage,
  type HostMessage,
  type WebviewMessage
} from '../shared/protocol'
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

interface SourceLineWaiter {
  requestId: number
  resolve: (line: number | undefined) => void
}

type LinkTarget =
  | { kind: 'resolved'; id: string; line?: number }
  | { kind: 'unresolved' }
  | { kind: 'cancelled' }

export class NeoReaderProvider implements vscode.CustomTextEditorProvider {
  private readonly panelsByNote = new Map<string, vscode.WebviewPanel>()
  private readonly sourceLineWaiters = new Map<string, SourceLineWaiter>()
  private readonly pendingReveal = new Map<string, PendingReveal>()
  private readonly renderWaiters = new Map<
    string,
    Array<(ack: ReaderRenderAck | undefined, error?: Error) => void>
  >()
  private nextSourceLineRequest = 0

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

        const renderMessage: HostMessage = {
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
        }
        await webview.postMessage(renderMessage)

        const pending = this.pendingReveal.get(noteId)
        if (pending) {
          this.pendingReveal.delete(noteId)
          await webview.postMessage({ type: 'reveal', ...pending } satisfies HostMessage)
        }
      } catch (error) {
        this.output.appendLine(`Neo: failed to render ${document.uri.fsPath}: ${String(error)}`)
        if (!disposed && currentRender === renderCounter) {
          await webview.postMessage({
            type: 'error',
            message: `Could not render this note: ${String(error)}`
          } satisfies HostMessage)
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

    let disposeTimer: ReturnType<typeof setTimeout> | undefined

    const messageSubscription = webview.onDidReceiveMessage(
      (raw: unknown) => {
        const message = parseWebviewMessage(raw)
        if (!message) {
          return
        }
        if (message.type === 'ready') {
          // The webview is alive; the fallback timer has done its job.
          if (disposeTimer) {
            clearTimeout(disposeTimer)
            disposeTimer = undefined
          }
          void render()
          return
        }
        if (message.type === 'rendered') {
          const waiters = this.renderWaiters.get(document.uri.toString())
          if (waiters) {
            this.renderWaiters.delete(document.uri.toString())
            const ack: ReaderRenderAck = {
              headings: message.headings,
              links: message.links,
              title: message.title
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

    // Fallback for a webview that never posts `ready`.
    disposeTimer = setTimeout(() => {
      disposeTimer = undefined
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
      if (disposeTimer) {
        clearTimeout(disposeTimer)
      }
      messageSubscription.dispose()
      documentSubscription.dispose()
      indexSubscription.dispose()
      configurationSubscription.dispose()
      if (this.panelsByNote.get(noteId) === panel) {
        this.panelsByNote.delete(noteId)
      }
      this.pendingReveal.delete(noteId)
      this.cancelSourceLineWaiter(noteId)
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
    requestId: number,
    line: number | undefined
  ): void {
    const waiter = this.sourceLineWaiters.get(noteId)
    if (!waiter || waiter.requestId !== requestId) {
      return
    }
    this.sourceLineWaiters.delete(noteId)
    waiter.resolve(line)
  }

  private cancelSourceLineWaiter(noteId: string): void {
    const waiter = this.sourceLineWaiters.get(noteId)
    if (waiter) {
      this.sourceLineWaiters.delete(noteId)
      waiter.resolve(undefined)
    }
  }

  private async handleMessage(
    message: WebviewMessage,
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel,
    noteId: string
  ): Promise<void> {
    switch (message.type) {
      case 'openLink':
        await this.openWikiLink(
          document,
          panel,
          noteId,
          message.target,
          message.heading,
          message.blockId
        )
        return
      case 'openHref':
        await this.openHref(document, message.href)
        return
      case 'sourceLine':
        this.settleSourceLineWaiter(noteId, message.requestId, message.line)
        return
      case 'openNote':
        await this.openNote(message.id, message.line)
        return
      case 'ready':
      case 'rendered':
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
    const targetLink = await this.resolveLinkTarget(
      fromNote,
      target,
      heading,
      blockId
    )
    if (targetLink.kind === 'unresolved') {
      await this.offerCreateNote(document, target)
      return
    }
    if (targetLink.kind === 'cancelled') {
      return
    }

    if (targetLink.id === noteId) {
      await panel.webview.postMessage({
        type: 'reveal',
        heading,
        blockId,
        line: targetLink.line
      } satisfies HostMessage)
      return
    }

    const uri = this.index.uriFor(targetLink.id)
    if (!uri) {
      void vscode.window.showWarningMessage(
        `Neo: could not locate note "${targetLink.id}".`
      )
      return
    }

    const opened = await this.openReader(uri, targetLink.id, {
      heading,
      blockId,
      line: targetLink.line
    })
    if (!opened) {
      return
    }

    const existing = this.panelsByNote.get(targetLink.id)
    if (existing) {
      existing.reveal(existing.viewColumn)
      const pending = this.pendingReveal.get(targetLink.id)
      if (pending) {
        this.pendingReveal.delete(targetLink.id)
        await existing.webview.postMessage({
          type: 'reveal',
          ...pending
        } satisfies HostMessage)
      }
    }
  }

  /**
   * Resolve a wikilink, asking the user to pick when several notes match
   * instead of silently opening the nearest candidate.
   */
  private async resolveLinkTarget(
    fromNote: Note,
    target: string,
    heading?: string,
    blockId?: string
  ): Promise<LinkTarget> {
    let resolved = this.index.notes.resolve(fromNote, {
      target,
      heading,
      blockId
    })
    if (resolved.ambiguous && resolved.candidates.length > 1) {
      const picked = await vscode.window.showQuickPick(
        resolved.candidates.map((candidate) => ({
          label: this.index.notes.get(candidate)?.title ?? candidate,
          description: candidate,
          candidateId: candidate
        })),
        {
          placeHolder: `"${target}" matches ${resolved.candidates.length} notes`
        }
      )
      if (!picked) {
        return { kind: 'cancelled' }
      }
      resolved = this.index.notes.resolve(fromNote, {
        target: picked.candidateId,
        heading,
        blockId
      })
      if (resolved.noteId !== picked.candidateId) {
        return { kind: 'resolved', id: picked.candidateId }
      }
    }
    if (!resolved.noteId) {
      return { kind: 'unresolved' }
    }
    return { kind: 'resolved', id: resolved.noteId, line: resolved.line }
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
    const match = /^([^?#]*)(?:\?[^#]*)?(?:#(.*))?$/.exec(href)
    const pathPart = match?.[1] ?? ''
    const fragment = match?.[2]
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
      const noteId = this.index.noteIdFor(uri)
      if (noteId && this.index.notes.has(noteId)) {
        const line = fragment
          ? this.fragmentLine(noteId, fragment)
          : undefined
        await this.openNote(noteId, line)
      } else {
        // Unindexed (excluded or outside the workspace): still open the reader.
        await this.openReader(uri, this.noteIdForUri(uri), {})
      }
    } else {
      await vscode.commands.executeCommand('vscode.open', uri)
    }
  }

  private fragmentLine(noteId: string, fragment: string): number | undefined {
    let heading = fragment
    try {
      heading = decodeURIComponent(fragment)
    } catch {
      // Keep the raw fragment when it is not valid percent-encoding.
    }
    return this.index.notes.resolve(noteId, { target: '', heading }).line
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
      const requestId = (this.nextSourceLineRequest += 1)
      let settled = false
      const finish = (line: number | undefined): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        const current = this.sourceLineWaiters.get(noteId)
        if (current?.requestId === requestId) {
          this.sourceLineWaiters.delete(noteId)
        }
        resolve(line)
      }
      const timer = setTimeout(() => finish(undefined), 400)
      timer.unref?.()
      this.sourceLineWaiters.set(noteId, { requestId, resolve: finish })
      void panel.webview.postMessage({
        type: 'requestSourceLine',
        requestId
      } satisfies HostMessage)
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
    const folder = vscode.workspace.getWorkspaceFolder(documentUri)
    const documentDirectory = documentUri.path.slice(
      0,
      documentUri.path.lastIndexOf('/') + 1
    )
    const boundary = folder ? folder.uri.path : documentDirectory
    const resolved = resolveRelativePath(boundary, documentDirectory, target)
    return resolved ? documentUri.with({ path: resolved }) : undefined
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

const ATTACHMENT_PATTERN =
  /\.(?:avif|bmp|gif|ico|jpe?g|mov|mp3|mp4|pdf|png|svg|wav|webm|webp)$/i

function isAttachmentTarget(target: string): boolean {
  return ATTACHMENT_PATTERN.test(target.trim())
}
