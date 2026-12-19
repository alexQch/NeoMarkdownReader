import * as vscode from 'vscode'
import { recordReaderOpen, REVIEW_URL } from './core/reviewPrompt'
import type { ResolvedLink } from './core/types'
import { WorkspaceIndex, type IndexStats } from './index/workspaceIndex'
import {
  NeoReaderProvider,
  READER_VIEW_TYPE,
  type ReaderRenderAck
} from './reader/readerEditor'

const REVIEW_PROMPT_STATE_KEY = 'neoMd.reviewPrompt.v1'

let activeIndex: WorkspaceIndex | undefined

export interface NeoReaderApi {
  ready: Promise<void>
  getStats(): IndexStats
  resolveLink(
    fromId: string,
    target: string,
    heading?: string,
    blockId?: string
  ): ResolvedLink
  rebuildIndex(): Promise<void>
  waitForReaderRender(
    uri: vscode.Uri | string,
    timeoutMs?: number
  ): Promise<ReaderRenderAck>
}

export function activate(context: vscode.ExtensionContext): NeoReaderApi {
  const output = vscode.window.createOutputChannel('Neo Markdown Reader')
  const index = new WorkspaceIndex(context, output)
  activeIndex = index
  context.subscriptions.push(output, index)

  let reviewStateRaw: unknown = context.globalState.get(
    REVIEW_PROMPT_STATE_KEY
  )
  const openReviewPage = async (): Promise<void> => {
    await vscode.env.openExternal(vscode.Uri.parse(REVIEW_URL))
  }
  const promptForReview = async (): Promise<void> => {
    const choice = await vscode.window.showInformationMessage(
      'Enjoying Neo Markdown Reader? A quick rating helps others find it.',
      'Rate Extension',
      'Not Now'
    )
    if (choice === 'Rate Extension') {
      await openReviewPage()
    }
  }
  const noteReaderOpened = (): void => {
    const result = recordReaderOpen(reviewStateRaw, Date.now())
    reviewStateRaw = result.state
    void context.globalState.update(REVIEW_PROMPT_STATE_KEY, result.state)
    if (result.shouldPrompt) {
      void promptForReview()
    }
  }

  const provider = new NeoReaderProvider(
    context,
    index,
    output,
    noteReaderOpened
  )
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(READER_VIEW_TYPE, provider, {
      webviewOptions: { retainContextWhenHidden: false },
      supportsMultipleEditorsPerDocument: false
    })
  )

  const status = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    90
  )
  status.name = 'Neo Markdown Reader'
  status.command = 'neoMd.showIndexStatus'
  context.subscriptions.push(status)

  const updateStatus = (): void => {
    if (!vscode.workspace.workspaceFolders?.length) {
      status.hide()
      return
    }
    const stats = index.stats()
    if (stats.scanning) {
      status.text = '$(sync~spin) Neo indexing'
    } else if (stats.error) {
      status.text = '$(warning) Neo index failed'
    } else {
      status.text = `$(book) ${stats.notes} notes`
    }
    status.tooltip = stats.error
      ? `Indexing failed: ${stats.error}\nClick to retry`
      : `${stats.notes} notes · ${stats.links} links · ${stats.tags} tags\nClick for index status`
    status.show()
  }
  context.subscriptions.push(index.onDidChange(updateStatus))
  updateStatus()

  context.subscriptions.push(
    vscode.commands.registerCommand(
      'neoMd.openReader',
      async (uri?: unknown) => {
        const requested = asUri(uri)
        const editor = vscode.window.activeTextEditor
        const target = requested ?? editor?.document.uri
        if (!target) {
          void vscode.window.showInformationMessage(
            'Open a Markdown file first.'
          )
          return
        }
        // Carry the reading position when switching from that same document.
        const line =
          editor && editor.document.uri.toString() === target.toString()
            ? topVisibleLine(editor)
            : undefined
        await provider.openReaderAt(target, line)
      }
    ),
    vscode.commands.registerCommand('neoMd.toggle', async () => {
      const readerUri = activeReaderUri()
      if (readerUri) {
        const document = await vscode.workspace.openTextDocument(readerUri)
        await provider.openSourceFor(document)
        return
      }
      const editor = vscode.window.activeTextEditor
      if (editor && editor.document.languageId === 'markdown') {
        await provider.openReaderAt(
          editor.document.uri,
          topVisibleLine(editor)
        )
        return
      }
      void vscode.window.showInformationMessage(
        'Open a Markdown file or the Neo Reader to toggle between them.'
      )
    }),
    vscode.commands.registerCommand('neoMd.rebuildIndex', async () => {
      await index.rebuild()
      void vscode.window.showInformationMessage(
        `Neo: indexed ${index.stats().notes} notes.`
      )
    }),
    vscode.commands.registerCommand('neoMd.showIndexStatus', async () => {
      const stats = index.stats()
      const state = stats.scanning
        ? ' (scanning…)'
        : stats.error
          ? ` (failed: ${stats.error})`
          : ''
      const choice = await vscode.window.showInformationMessage(
        `Neo index: ${stats.notes} notes, ${stats.links} links, ${stats.tags} tags${state}.`,
        'Rebuild',
        'Show Log'
      )
      if (choice === 'Rebuild') {
        await vscode.commands.executeCommand('neoMd.rebuildIndex')
      } else if (choice === 'Show Log') {
        output.show()
      }
    }),
    vscode.commands.registerCommand('neoMd.rate', openReviewPage)
  )

  const ready = index.start().catch((error: unknown) => {
    output.appendLine(
      `Neo: index initialization failed: ${String(error)}`
    )
    void vscode.window.showErrorMessage(
      'Neo Markdown Reader failed to index the workspace. See the output channel for details.'
    )
  })

  return {
    ready,
    getStats: () => index.stats(),
    resolveLink: (fromId, target, heading, blockId) =>
      index.notes.resolve(fromId, { target, heading, blockId }),
    rebuildIndex: () => index.rebuild(),
    waitForReaderRender: (uri, timeoutMs) =>
      provider.waitForRender(
        typeof uri === 'string' ? vscode.Uri.parse(uri) : uri,
        timeoutMs
      )
  }
}

export function deactivate(): Thenable<void> | undefined {
  const index = activeIndex
  activeIndex = undefined
  return index?.shutdown()
}

/** URI of the note in the active reader tab, if one is focused. */
function activeReaderUri(): vscode.Uri | undefined {
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input
  return input instanceof vscode.TabInputCustom &&
    input.viewType === READER_VIEW_TYPE
    ? input.uri
    : undefined
}

/** 1-based line at the top of the text editor's viewport. */
function topVisibleLine(editor: vscode.TextEditor): number | undefined {
  const range = editor.visibleRanges[0]
  return range ? range.start.line + 1 : undefined
}

function asUri(value: unknown): vscode.Uri | undefined {
  if (value instanceof vscode.Uri) {
    return value
  }
  if (
    typeof value === 'object' &&
    value !== null &&
    'scheme' in value &&
    'path' in value
  ) {
    return value as vscode.Uri
  }
  return undefined
}
