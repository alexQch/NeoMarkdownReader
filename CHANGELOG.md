# Changelog

## Unreleased

## 0.3.0

- Redesigned the extension icon for small sizes with a high-contrast blue tile,
  and fixed its PNG export (previously opaque white corners and a 219×219
  artwork offset inside the 256×256 canvas). `npm run build:icon` regenerates
  `media/icon.png` from `media/icon.svg`, and packaging does it automatically.
- Added **Neo: Rate and Review** and a one-time, dismissible prompt shown only
  after several reader opens over at least a week. Review links open the
  Marketplace rating page; no telemetry is collected.
- Reworked the README for Marketplace users: Marketplace-first install, rating
  call-to-action, badges, and trust/settings sections. Development, testing,
  icon and release docs moved to `CONTRIBUTING.md`.
- Added Marketplace search keywords and stopped shipping workflow definitions,
  icon sources and contributor scripts in the VSIX.

## 0.2.2

- Releases publish to the VS Code Marketplace using GitHub Actions Trusted
  Publishing (OIDC), with the publisher ID `NeoMarkdownReader`.
- The VS Code host smoke test resolves the extension ID from `package.json`
  so publisher changes no longer break it.

## 0.2.0

- Readers no longer leak pending reveals or render waiters: a closed tab rejects
  its waiters, timeouts unregister themselves, and a failed tab open drops the
  queued position instead of jumping there later.
- Note HTML can no longer claim generated element ids: sanitization prefixes
  them while generated heading, block and footnote anchors stay unprefixed.
- Continuous integration runs type-check, unit tests, packaging and the VS Code
  host smoke test on every push and pull request.
- Pushing a `v*` tag whose version matches `package.json` builds the VSIX and
  publishes a GitHub Release with it attached.
- Table of contents anchors are read from the rendered document, so headings
  containing inline HTML, footnotes or images no longer produce dead links, and
  the generated footnotes section stays out of the outline.
- Backlinks open the source note at the line where the link actually appears.
- Note ids use unique, folder-qualified prefixes and the on-disk cache is keyed
  by the workspace folders, so two folders with the same name cannot collide and
  a renamed folder rebuilds instead of resolving to stale paths.
- Indexing failures are reported in the status bar and no longer leave the index
  stuck in a `scanning` state that blocks rebuilds.
- The reader reuses the index's parsed note instead of parsing the buffer twice
  per keystroke.

## 0.1.0

First packaged release.

- Read-only reader as a custom editor (`neoMd.reader`), openable from the tab
  menu or as the default editor for `*.md`.
- Foam/Obsidian-style wikilinks: `[[note]]`, `[[note|alias]]`,
  `[[note#Heading]]`, `[[note#^block]]`, `![[embed]]`, `[[#Heading]]`, with
  escaped table pipes.
- Workspace note index with case-insensitive basename resolution, relative and
  path-suffix matching, deterministic ambiguity handling, frontmatter
  `title`/`aliases`/`tags`, inline `#tags` and `^block-id` anchors.
- Hover-expanding table of contents: a centred dot cluster (size and spacing
  encode heading depth) whose outline opens on hover or focus and pins to the
  skeleton. The skeleton is a read-only progress indicator.
- Backlinks footer, unresolved-link placeholders with a "create note" flow.
- Sanitized rendering with GFM, KaTeX math and syntax highlighting.
- `Neo: Toggle Reader / Source` switches between the reader and the text editor
  and carries the reading position both ways.
- Workspace index cached on disk, refreshed by a file watcher and by edits in
  open buffers.
