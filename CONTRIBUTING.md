# Contributing to Neo Markdown Reader

Bug reports and feature requests are welcome in
[GitHub Issues](https://github.com/alexQch/NeoMarkdownReader/issues).

## Development

```bash
npm install
npm run compile          # type-check + bundle extension and webview
npm test                 # unit tests (parser, resolver, renderer, review prompt)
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
  table-of-contents anchors), review prompt eligibility, and the cache /
  workspace-id helpers.
- `npm run test:integration` — activates the extension in a real host against
  `test/fixtures/vault`, checks indexing and link resolution, opens the reader,
  waits for the webview to confirm it rendered, then toggles
  editor → reader → editor on `long.md` and asserts the position survives.

## Extension icon

[`media/icon.svg`](./media/icon.svg) is the source of truth. The Marketplace
requires a PNG (128×128 minimum; we ship 256×256), so regenerate
[`media/icon.png`](./media/icon.png) whenever the SVG changes:

```bash
npm run build:icon
```

`npm run package` runs this automatically. Check the result at 32, 64 and
128px on light and dark backgrounds — thin lines and low contrast disappear at
list sizes.

## Building a VSIX

```bash
npm install
npm run package            # -> neo-markdown-reader-<version>.vsix
code --install-extension neo-markdown-reader-<version>.vsix
```

Or install from the UI: **Extensions** view → `…` → **Install from VSIX…**.
Reload the window afterwards so the contributions register.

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
