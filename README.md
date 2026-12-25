# Neo Markdown Reader

[![VS Code Marketplace](https://img.shields.io/visual-studio-marketplace/v/NeoMarkdownReader.neo-markdown-reader?label=marketplace&color=2f7cf6)](https://marketplace.visualstudio.com/items?itemName=NeoMarkdownReader.neo-markdown-reader)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/NeoMarkdownReader.neo-markdown-reader)](https://marketplace.visualstudio.com/items?itemName=NeoMarkdownReader.neo-markdown-reader)
[![Rating](https://img.shields.io/visual-studio-marketplace/r/NeoMarkdownReader.neo-markdown-reader)](https://marketplace.visualstudio.com/items?itemName=NeoMarkdownReader.neo-markdown-reader&ssr=false#review-details)
[![License: MIT](https://img.shields.io/github/license/alexQch/NeoMarkdownReader)](https://github.com/alexQch/NeoMarkdownReader/blob/main/LICENSE)

A reader-first Markdown vault experience for VS Code, with Foam/Obsidian-style
wikilinks, backlinks and a fast note index.

> **Enjoying Neo Markdown Reader?** A quick rating on the VS Code Marketplace
> helps other people find it.
> [Rate & Review →](https://marketplace.visualstudio.com/items?itemName=NeoMarkdownReader.neo-markdown-reader&ssr=false#review-details)

## Install

```bash
code --install-extension NeoMarkdownReader.neo-markdown-reader
```

Or open the **Extensions** view and search for **Neo Markdown Reader**. To
install a locally built VSIX instead, see
[Building a VSIX](https://github.com/alexQch/NeoMarkdownReader/blob/main/CONTRIBUTING.md#building-a-vsix).

## Highlights

- Rendered, read-only Markdown in a real editor tab — tabs, split views and
  session restore all keep working.
- Foam/Obsidian-style links: `[[wikilink]]`, `[[note|alias]]`,
  `[[note#Heading]]`, `[[note#^block]]`, `![[embed]]` and `[[#Heading]]`, with
  case-insensitive basename resolution plus folder-relative and path-suffix
  matching. Image embeds (`![[diagram.png]]`, `![[photo.jpg|Caption]]`) render
  inline; ambiguous links let you pick which note to open.
- Frontmatter `title`, `aliases` and `tags`; inline `#tags`; `^block-id`
  anchors on paragraphs, headings, list items and blockquotes.
- Hover-expanding table of contents: a compact dot skeleton at the left edge
  encodes heading depth and reading progress. Hover it to reveal the outline,
  then click a section to jump. The outline stays pinned while your pointer
  travels into it.
- Backlinks footer, unresolved-link placeholders and a **Create note** flow for
  broken wikilinks.
- GFM tables, task lists and footnotes, KaTeX math, and syntax highlighting.
- Workspace note index with a disk cache, a file watcher and live updates while
  you edit the source buffer.

## Usage

1. Open a workspace containing Markdown files.
2. Open a `.md` file and click the book icon in the editor title bar, or run
   **Neo: Open in Reader** from the command palette or Explorer context menu.
   You can also use **Reopen Editor With… → Neo Reader**.
3. To make Neo Reader the default for Markdown files, add:

   ```json
   "workbench.editorAssociations": {
     "*.md": "neoMd.reader"
   }
   ```

The reader is read-only by design. **Neo: Toggle Reader / Source** — the
`$(arrow-swap)` button in the reader's title bar, or the command palette —
flips the active note between the reader and the text editor and carries your
reading position both ways:

- Editor → Reader: the reader opens at the block that was at the top of the
  editor viewport.
- Reader → Editor: the editor opens, top-aligned, at the block that was at the
  top of the reader.

Switching back and forth is stable, not drifting, and the reader re-renders as
you type in the source editor.

Wikilink resolution follows the note filename (not frontmatter title), so
vaults stay portable to Foam and Obsidian.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `neoMd.notes.exclude` | common build/vendor dirs | Globs excluded from the index, matched against both the folder-relative path and the note id |
| `neoMd.index.maxFileSizeKB` | `2048` | Skip larger files |
| `neoMd.reader.showToc` | `true` | Hover-expanding TOC rail |
| `neoMd.reader.showBacklinks` | `true` | Backlinks footer |
| `neoMd.reader.allowRemoteImages` | `true` | Allow https images |
| `neoMd.reader.renderMath` | `true` | KaTeX rendering |

## Trust and privacy

The reader works in **untrusted workspaces** and only touches files through
`vscode.workspace.fs`. It sends no telemetry, and remote images are blocked in
restricted workspaces regardless of `neoMd.reader.allowRemoteImages`.

## Roadmap

Not yet implemented: graph view, transclusion of `![[note]]` contents, link
completion/hover/rename rewriting, and a tag explorer. Image embeds
(`![[image.png]]`) are already rendered inline.

## Contributing

Bug reports and feature requests are welcome in
[GitHub Issues](https://github.com/alexQch/NeoMarkdownReader/issues). Development,
testing, icon and release instructions live in
[CONTRIBUTING.md](https://github.com/alexQch/NeoMarkdownReader/blob/main/CONTRIBUTING.md).

## License

[MIT](https://github.com/alexQch/NeoMarkdownReader/blob/main/LICENSE)
