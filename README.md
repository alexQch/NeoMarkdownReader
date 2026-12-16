# Neo Markdown Reader

A reader-first Markdown vault experience for VS Code, with Foam/Obsidian-style
wikilinks.

Open any Markdown file and run **Open in Neo Reader** (`Reopen Editor With…` →
**Neo Reader**) to get a rendered, distraction-free reading view in a normal
editor tab. Wikilinks are resolved against a workspace-wide note index and open
the target note in the same reader.

## Features (P0)

- Read-only rendered Markdown in a real editor tab (tabs, split view, restore).
- `[[wikilink]]`, `[[note|alias]]`, `[[note#Heading]]`, `[[note#^block]]`,
  `![[embed]]`, `[[#Heading]]`.
- Case-insensitive basename resolution plus folder-relative/path-suffix
  resolution, with deterministic ambiguity handling.
- Frontmatter `title`, `aliases`, `tags`; `#inline/tags`; `^block-id` anchors.
- Hover-expanding table of contents: a small, vertically centred dot cluster
  where both dot size and spacing encode depth (8px dot with 7px lead for H1,
  5px with 5px for H2, 3px with 4px for H3; H4+ ignored). The dots are a
  read-only progress indicator — the current section is tinted, the rest stay
  neutral: hovering the skeleton reveals the outline, and you jump by clicking
  a section there. The outline is pinned to the skeleton — vertically centred on
  it, so it never moves with the pointer — and stays open while the pointer
  travels from the skeleton into it (a hover bridge covers the gap, plus a
  short close grace period).
- Backlinks footer, unresolved-link placeholders, and "create note" from a
  broken wikilink.
- Syntax highlighting, GFM (tables, task lists, footnotes), and KaTeX math.
- Workspace index with a disk cache, file watcher and live updates while the
  source buffer is edited.

Not yet implemented: graph view, transclusion of `![[note]]` contents, link
completion/hover/rename rewriting, tag explorer. Those are the next phases.

## Publishing

### Automated builds and releases

CI builds a VSIX on every push and pull request; download it from the run's
**Artifacts** section (90-day retention).

Releases are tag-driven. Bump the version, update `CHANGELOG.md`, and push the
tag — the **Release** workflow verifies the tag matches `package.json`, runs the
checks and the host smoke test, packages the minified VSIX, attaches it to a
GitHub Release and publishes it to the VS Code Marketplace:

```bash
npm version minor --no-git-tag-version   # or patch / major
# edit CHANGELOG.md, commit
git commit -am "chore(release): v0.2.0"
git tag -a v0.2.0 -m "v0.2.0"   # annotated, so --follow-tags pushes it
git push --follow-tags
```

Re-running is safe: **Actions → Release → Run workflow** accepts an existing tag
and re-uploads the asset, and `dry_run` builds the VSIX without touching the
release or the Marketplace.

### Marketplace

The **Release** workflow publishes to the VS Code Marketplace using
[Trusted Publishing](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#publish-with-github-actions-and-trusted-publishing)
(GitHub Actions OIDC), so no Personal Access Token is stored in the repository.

One-time setup:

1. Create a publisher on the
   [Marketplace management page](https://marketplace.visualstudio.com/manage)
   and set `"publisher"` in `package.json` to that publisher ID.
2. On the publisher's **Trusted Publishing** page, create a policy:
   - Repository owner: `alexQch`
   - Repository: `NeoMarkdownReader`
   - Workflow: `release.yml`
   - Environment: leave empty
3. Push a `v*` tag, or run the **Release** workflow for an existing tag.

`npm run package` still produces the VSIX locally without publishing.

The reader runs in **untrusted workspaces** and only touches files through
`vscode.workspace.fs`. It sends no telemetry, and remote images are blocked in
restricted workspaces regardless of `neoMd.reader.allowRemoteImages`.

## Install

Build a VSIX and install it:

```bash
npm install
npm run package            # -> neo-markdown-reader-<version>.vsix
code --install-extension neo-markdown-reader-<version>.vsix
```

Or install from the UI: **Extensions** view → `…` → **Install from VSIX…**.
Reload the window afterwards so the contributions register.

## Usage

1. Open a workspace containing Markdown files.
2. Run `Neo: Open in Neo Reader` from the editor title, explorer context menu,
   or command palette.
3. To make the reader the default for `.md`, set:

   ```json
   "workbench.editorAssociations": {
     "*.md": "neoMd.reader"
   }
   ```

Reader is read-only by design. **Neo: Toggle Reader / Source** — the
`$(arrow-swap)` button in the reader's editor title bar, or the command palette
(search `Neo:`) — flips the active note between the reader and the text editor
and carries your reading position both ways:

- Editor → Reader: the reader opens at the block that was at the top of the
  editor viewport.
- Reader → Editor: the editor opens, top-aligned, at the block that was at the
  top of the reader.

Switching back and forth is therefore stable, not drifting. The reader
re-renders as you type in the source editor.

Wikilink resolution follows the note filename (not frontmatter title), so vaults
stay portable to Foam and Obsidian.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `neoMd.notes.exclude` | common build/vendor dirs | Globs excluded from the index |
| `neoMd.index.maxFileSizeKB` | `2048` | Skip larger files |
| `neoMd.reader.showToc` | `true` | TOC sidebar |
| `neoMd.reader.showBacklinks` | `true` | Backlinks footer |
| `neoMd.reader.allowRemoteImages` | `true` | Allow https images |
| `neoMd.reader.renderMath` | `true` | KaTeX rendering |

## Development

```bash
npm install
npm run compile          # type-check + bundle extension and webview
npm test                 # unit tests (parser, resolver, renderer)
npm run test:integration # real VS Code host smoke test (downloads VS Code once,
                         # cached in .vscode-test, ~1 GB, gitignored)
```

CI (`.github/workflows/ci.yml`) runs the type-check, unit tests and package step
on every push and pull request, plus the host smoke test on Linux under Xvfb.

Behind a proxy, point the runner at it explicitly — `@vscode/test-electron`
honours `npm_config_https_proxy`:

```bash
npm_config_https_proxy=http://127.0.0.1:7897 npm run test:integration
```

Press <kbd>F5</kbd> and pick a launch configuration:

| Configuration | Opens |
| --- | --- |
| **Run Neo (fixture vault)** | `test/fixtures/vault` — small, deterministic notes for checking behaviour |
| **Run Neo (demo vault)** | `demo-vault` — wikilinks, aliases, CJK, math, code, backlinks |
| **Run Neo Markdown Reader** | empty window, open any folder yourself |

`npm run watch` rebuilds on change; the Extension Development Host reloads with
<kbd>Cmd</kbd>+<kbd>R</kbd>.

### Manual checklist

In the Extension Development Host, open a Markdown file and press the
`$(arrow-swap)` button in the editor title bar (or run **Neo: Toggle Reader /
Source**):

1. Scroll the text editor so a heading is at the top, toggle — the reader opens
   with that block at the top.
2. Toggle back — the editor returns to the same line, top-aligned. Repeat a few
   times: the position must not drift.
3. In the reader, hover the dot skeleton at the left edge — the outline appears,
   pinned to the skeleton. Click a section to jump.
4. Click a `[[wikilink]]`; an unresolved one offers **Create note**.
5. Double-click text — it should select normally and **not** jump anywhere.
6. Edit the source in another tab and confirm the reader re-renders, keeping
   your scroll position.

`test/fixtures/vault/notes/long.md` has headings on lines 1, 11, 21, … 81, which
makes the position sync easy to eyeball.

### What the tests cover

- `npm test` — parser (wikilink tokenizing, frontmatter, tags, block ids),
  resolver (basename/path/alias resolution, ambiguity, headings, blocks,
  backlinks), renderer (sanitization, KaTeX, highlighting, source-line tags,
  table-of-contents anchors) and the cache/workspace-id helpers.
- `npm run test:integration` — activates the extension in a real host against
  `test/fixtures/vault`, checks indexing and link resolution, opens the reader,
  waits for the webview to confirm it rendered, then toggles
  editor → reader → editor on `long.md` and asserts the position survives.
