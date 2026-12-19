const assert = require('node:assert')
const path = require('node:path')
const vscode = require('vscode')

const manifest = require(path.join(__dirname, '..', '..', 'package.json'))
const extensionId = `${manifest.publisher}.${manifest.name}`

async function run() {
  const extension = vscode.extensions.getExtension(extensionId)
  assert.ok(extension, `extension ${extensionId} is installed`)
  const api = await extension.activate()
  assert.ok(api, 'extension exports an API')
  await api.ready

  const stats = api.getStats()
  assert.ok(stats.notes >= 4, `expected at least 4 indexed notes, got ${stats.notes}`)

  const resolved = api.resolveLink('vault/notes/source.md', 'target')
  assert.strictEqual(resolved.noteId, 'vault/target.md')
  const withHeading = api.resolveLink('vault/notes/source.md', 'target', 'Section')
  assert.strictEqual(withHeading.noteId, 'vault/target.md')
  assert.strictEqual(withHeading.line, 3)

  const commands = await vscode.commands.getCommands(true)
  assert.ok(commands.includes('neoMd.openReader'), 'openReader command is registered')
  assert.ok(commands.includes('neoMd.toggle'), 'toggle command is registered')
  assert.ok(commands.includes('neoMd.rate'), 'rate command is registered')

  // The palette label comes from the manifest the host loaded; assert it here so
  // a stale build or a missing category cannot silently hide the command.
  const toggleContribution = extension.packageJSON.contributes.commands.find(
    (entry) => entry.command === 'neoMd.toggle'
  )
  assert.ok(toggleContribution, 'toggle is contributed in the manifest')
  assert.strictEqual(toggleContribution.category, 'Neo')
  assert.strictEqual(toggleContribution.title, 'Toggle Reader / Source')
  const togglePalette = extension.packageJSON.contributes.menus.commandPalette.find(
    (entry) => entry.command === 'neoMd.toggle'
  )
  assert.ok(togglePalette, 'toggle appears in the command palette')
  assert.strictEqual(togglePalette.when, undefined, 'toggle is not gated')

  const folder = vscode.workspace.workspaceFolders[0]
  const sourceUri = vscode.Uri.joinPath(folder.uri, 'notes', 'source.md')
  const renderPromise = api.waitForReaderRender(sourceUri, 15000)
  await vscode.commands.executeCommand('vscode.openWith', sourceUri, 'neoMd.reader', {
    preview: false
  })
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab
  assert.ok(tab, 'a tab was opened')
  assert.ok(tab.input instanceof vscode.TabInputCustom, 'custom editor tab')
  assert.strictEqual(tab.input.viewType, 'neoMd.reader')
  assert.strictEqual(tab.input.uri.toString(), sourceUri.toString())

  const ack = await renderPromise
  assert.strictEqual(ack.headings, 1, `expected one heading, got ${ack.headings}`)
  assert.strictEqual(ack.links, 2, `expected two wikilinks, got ${ack.links}`)
  assert.strictEqual(ack.title, 'Source')

  // Toggle from the reader back to the source, then back again, checking that
  // the viewport line survives the round trip.
  await vscode.commands.executeCommand('neoMd.toggle')
  const source = await waitFor(
    () => {
      const editor = vscode.window.activeTextEditor
      return editor?.document.uri.toString() === sourceUri.toString()
        ? editor
        : undefined
    },
    'toggle returned to the text editor'
  )
  assert.strictEqual(source.document.languageId, 'markdown')

  const longUri = vscode.Uri.joinPath(folder.uri, 'notes', 'long.md')
  const longDocument = await vscode.workspace.openTextDocument(longUri)
  const longEditor = await vscode.window.showTextDocument(longDocument, {
    preview: false
  })
  const targetLine = 19 // 1-based line 20 in the fixture
  const position = new vscode.Position(targetLine, 0)
  longEditor.selection = new vscode.Selection(position, position)
  longEditor.revealRange(
    new vscode.Range(position, position),
    vscode.TextEditorRevealType.AtTop
  )

  const longRender = api.waitForReaderRender(longUri, 15000)
  await vscode.commands.executeCommand('neoMd.toggle')
  const longAck = await longRender
  assert.ok(longAck.headings > 0, 'long note rendered in the reader')

  await vscode.commands.executeCommand('neoMd.toggle')
  const returned = await waitFor(
    () => {
      const editor = vscode.window.activeTextEditor
      return editor?.document.uri.toString() === longUri.toString()
        ? editor
        : undefined
    },
    'toggle returned to the long note'
  )
  const returnedLine = returned.visibleRanges[0].start.line + 1
  assert.ok(
    Math.abs(returnedLine - 20) <= 3,
    `expected to return near line 20, got ${returnedLine}`
  )
  // Live updates: an edit to the buffer must reach the webview through the
  // index-owned parse instead of the reader re-parsing on its own.
  const otherUri = vscode.Uri.joinPath(folder.uri, 'notes', 'other.md')
  const otherRender = api.waitForReaderRender(otherUri, 15000)
  await vscode.commands.executeCommand(
    'vscode.openWith',
    otherUri,
    'neoMd.reader',
    { preview: false }
  )
  await otherRender

  const editedRender = api.waitForReaderRender(otherUri, 15000)
  const insert = new vscode.WorkspaceEdit()
  insert.insert(otherUri, new vscode.Position(0, 0), '## Added\n\n')
  assert.ok(await vscode.workspace.applyEdit(insert), 'edit applied')
  const edited = await editedRender
  assert.strictEqual(edited.headings, 2, 'the reader re-rendered the edit')

  const revertRender = api.waitForReaderRender(otherUri, 15000)
  const revert = new vscode.WorkspaceEdit()
  revert.delete(otherUri, new vscode.Range(0, 0, 2, 0))
  assert.ok(await vscode.workspace.applyEdit(revert), 'edit reverted')
  await revertRender

  // A render that never arrives settles on timeout instead of leaking a waiter.
  await assert.rejects(
    () =>
      api.waitForReaderRender(
        vscode.Uri.joinPath(folder.uri, 'notes', 'never-opened.md'),
        300
      ),
    /Timed out waiting for Neo Reader/
  )

  // Closing the reader tab rejects anyone still waiting on it. Use a fresh
  // note and let the reader's 1s fallback render settle first, so no render is
  // already in flight when the waiter registers.
  const closeUri = vscode.Uri.joinPath(folder.uri, 'target.md')
  const closeRender = api.waitForReaderRender(closeUri, 15000)
  await vscode.commands.executeCommand(
    'vscode.openWith',
    closeUri,
    'neoMd.reader',
    { preview: false }
  )
  await closeRender
  await new Promise((resolve) => setTimeout(resolve, 1200))

  const closing = api.waitForReaderRender(closeUri, 15000)
  assert.ok(await closeReaderTab(closeUri), 'the reader tab was closed')
  await assert.rejects(closing, /closed before it rendered/)

  console.log('Neo integration checks passed')
}

async function closeReaderTab(uri) {
  const tab = vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .find(
      (candidate) =>
        candidate.input instanceof vscode.TabInputCustom &&
        candidate.input.viewType === 'neoMd.reader' &&
        candidate.input.uri.toString() === uri.toString()
    )
  if (!tab) {
    return undefined
  }
  await vscode.window.tabGroups.close(tab)
  return tab
}

async function waitFor(predicate, label, timeout = 10000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const value = await predicate()
    if (value) {
      return value
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

module.exports = { run }
