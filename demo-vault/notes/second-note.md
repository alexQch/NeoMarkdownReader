# Second Note

Links back to [[first-note]] so the backlinks section has something to show.

## Embed syntax

`![[first-note]]` is parsed (and styled with a marker), but P0 does not inline
the note contents yet:

![[first-note]]

## Escapes and code

A wikilink inside inline code stays literal: `[[first-note]]`.

```md
[[first-note]] inside a fence is literal too
```

A table cell needs an escaped pipe:

| Link | Meaning |
| --- | --- |
| [[first-note\|alias]] | alias form |
| [[missing-in-table]] | unresolved |

#demo
