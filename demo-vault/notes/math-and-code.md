# Math and Code

## Task list

- [x] Index the vault
- [x] Resolve wikilinks
- [ ] Render transclusions
- [ ] Graph view

## Table

| Feature | P0 | Notes |
| --- | :---: | --- |
| Wikilinks | ✅ | `[[note]]`, `[[note\|alias]]` |
| Backlinks | ✅ | footer of the reader |
| Graph | ❌ | planned |

## Code

```ts
export function slugify(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '')
}
```

```python
def hello(name: str) -> str:
    return f"hello {name}"
```

## Math

Inline: $E = mc^2$ and a display block:

$$
\int_0^1 x^2 \, dx = \frac{1}{3}
$$

## Footnote

Reader supports GFM footnotes.[^1]

[^1]: This is the footnote text.

Back to [[README|home]].
