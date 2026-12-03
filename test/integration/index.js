const assert = require('node:assert')
const vscode = require('vscode')

async function run() {
  const extension = vscode.extensions.getExtension('neo.neo-markdown-reader')
  assert.ok(extension, 'extension is installed')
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
  assert.ok(commands.includes('neoMd.openSource'), 'openSource command is registered')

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

  // The reader has no chrome, so switching to the source uses the title-bar
  // command; it must land on the same note in a text editor.
  await vscode.commands.executeCommand('neoMd.openSource')
  const editor = vscode.window.activeTextEditor
  assert.ok(editor, 'openSource activated a text editor')
  assert.strictEqual(editor.document.uri.toString(), sourceUri.toString())
  assert.strictEqual(editor.document.languageId, 'markdown')
  console.log('Neo integration checks passed')
}

module.exports = { run }
