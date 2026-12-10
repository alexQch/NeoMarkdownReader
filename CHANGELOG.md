# Changelog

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
