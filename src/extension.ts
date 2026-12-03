import * as vscode from 'vscode'
import type { ResolvedLink } from './core/types'
import { WorkspaceIndex, type IndexStats } from './index/workspaceIndex'
import {
  NeoReaderProvider,
  READER_VIEW_TYPE,
  type ReaderRenderAck
} from './reader/readerEditor'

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

  const provider = new NeoReaderProvider(context, index, output)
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
    } else {
      status.text = `$(book) ${stats.notes} notes`
    }
    status.tooltip = `${stats.notes} notes · ${stats.links} links · ${stats.tags} tags\nClick for index status`
    status.show()
  }
  context.subscriptions.push(index.onDidChange(updateStatus))
  updateStatus()

  context.subscriptions.push(
    vscode.commands.registerCommand(
      'neoMd.openReader',
      async (uri?: unknown) => {
        const target =
          asUri(uri) ?? vscode.window.activeTextEditor?.document.uri
        if (!target) {
          void vscode.window.showInformationMessage(
            'Open a Markdown file first.'
          )
          return
        }
        await vscode.commands.executeCommand(
          'vscode.openWith',
          target,
          READER_VIEW_TYPE,
          { preview: false }
        )
      }
    ),
    vscode.commands.registerCommand('neoMd.openSource', async () => {
      const uri = activeReaderUri()
      if (!uri) {
        return
      }
      const document = await vscode.workspace.openTextDocument(uri)
      await provider.openSourceFor(document)
    }),
    vscode.commands.registerCommand('neoMd.rebuildIndex', async () => {
      await index.rebuild()
      void vscode.window.showInformationMessage(
        `Neo: indexed ${index.stats().notes} notes.`
      )
    }),
    vscode.commands.registerCommand('neoMd.showIndexStatus', async () => {
      const stats = index.stats()
      const choice = await vscode.window.showInformationMessage(
        `Neo index: ${stats.notes} notes, ${stats.links} links, ${stats.tags} tags${
          stats.scanning ? ' (scanning…)' : ''
        }.`,
        'Rebuild',
        'Show Log'
      )
      if (choice === 'Rebuild') {
        await vscode.commands.executeCommand('neoMd.rebuildIndex')
      } else if (choice === 'Show Log') {
        output.show()
      }
    })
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
