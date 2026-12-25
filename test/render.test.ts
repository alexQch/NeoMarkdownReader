import { describe, expect, it } from 'vitest'
import { NoteIndex } from '../src/core/note-index'
import { parseNote } from '../src/core/parser'
import type { Note } from '../src/core/types'
import { renderMarkdown } from '../src/reader/render'

function makeNote(id: string, markdown: string): Note {
  const fileName = id.slice(id.lastIndexOf('/') + 1).replace(/\.md$/i, '')
  return {
    id,
    ...parseNote(markdown, fileName),
    mtime: 0,
    size: markdown.length
  }
}

function setup() {
  const index = new NoteIndex()
  index.set(makeNote('alpha.md', '# Alpha\n\n## Section'))
  const sourceText = '# Source\n\n[[alpha]] [[missing]] [[alpha#Section]]'
  const source = makeNote('source.md', sourceText)
  index.set(source)
  return { index, source, sourceText }
}

describe('renderMarkdown', () => {
  it('renders resolved and unresolved wikilinks', async () => {
    const { index, source, sourceText } = setup()
    const result = await renderMarkdown(sourceText, { note: source, index })

    expect(result.unresolved).toBe(1)
    expect(result.html).toContain('data-wikilink="alpha"')
    expect(result.html).toContain('data-heading="Section"')
    expect(result.html).toContain('is-resolved')
    expect(result.html).toContain('is-unresolved')
    expect(result.html).toContain('data-unresolved="true"')
  })

  it('renders ambiguous links with the ambiguity marker', async () => {
    const index = new NoteIndex()
    index.set(makeNote('x/dup.md', '# X'))
    index.set(makeNote('y/dup.md', '# Y'))
    const note = makeNote('z.md', '[[dup]]')
    index.set(note)

    const result = await renderMarkdown('[[dup]]', { note, index })
    expect(result.html).toContain('is-ambiguous')
    expect(result.html).toContain('Ambiguous link')
    expect(result.html).toContain('x/dup.md')
    expect(result.html).toContain('y/dup.md')
  })

  it('adds heading ids, source lines and a table of contents', async () => {
    const { index } = setup()
    const markdown = '# Title\n\n## Child'
    const note = makeNote('toc.md', markdown)
    index.set(note)

    const result = await renderMarkdown(markdown, { note, index })
    expect(result.html).toContain('id="title"')
    expect(result.html).toContain('id="child"')
    expect(result.html).toContain('data-line="1"')
    expect(result.toc).toEqual([
      { depth: 1, text: 'Title', slug: 'title' },
      { depth: 2, text: 'Child', slug: 'child' }
    ])
  })

  it('derives table of contents anchors from the rendered document', async () => {
    const { index } = setup()
    const markdown = [
      '## A <kbd>B</kbd> C',
      '',
      '## Image ![alt](x.png)',
      '',
      '## Note[^1]',
      '',
      '[^1]: detail'
    ].join('\n')
    const note = makeNote('anchors.md', markdown)
    index.set(note)

    const result = await renderMarkdown(markdown, { note, index })
    const ids = [
      ...result.html.matchAll(/<h[1-6][^>]*id="([^"]*)"/g)
    ].map((match) => match[1])

    expect(result.toc.map((item) => item.slug)).toEqual([
      'a-b-c',
      'image-',
      'note1'
    ])
    for (const item of result.toc) {
      expect(ids).toContain(item.slug)
    }
    expect(result.toc.some((item) => item.slug === 'footnote-label')).toBe(false)
  })

  it('points backlinks at the linking line in the source note', async () => {
    const index = new NoteIndex()
    const target = makeNote('target.md', '# Target\n\none\n\n## Section')
    const source = makeNote(
      'source.md',
      '# Source\n\nline\n\ntext [[target#Section]]'
    )
    index.set(target)
    index.set(source)

    const result = await renderMarkdown('# Target\n\none\n\n## Section', {
      note: target,
      index
    })
    expect(result.backlinkTotal).toBe(1)
    expect(result.backlinks[0]).toMatchObject({ id: 'source.md', line: 5 })
  })

  it('sanitizes dangerous HTML and javascript links', async () => {
    const { index } = setup()
    const markdown = [
      '# Safe',
      '',
      '<script>alert(1)</script>',
      '',
      '<img src=x onerror="alert(1)">',
      '',
      '[click](javascript:alert(1))',
      '',
      '[ok](https://example.com)'
    ].join('\n')
    const note = makeNote('safe.md', markdown)

    const result = await renderMarkdown(markdown, { note, index })
    expect(result.html).not.toContain('<script')
    expect(result.html).not.toContain('onerror')
    expect(result.html).not.toContain('javascript:')
    expect(result.html).toContain('href="https://example.com"')
  })

  it('prefixes generated footnote ids exactly once so note HTML cannot win', async () => {
    const { index } = setup()
    const markdown = 'Ref[^1]\n\n[^1]: detail'
    const note = makeNote('notes.md', markdown)
    index.set(note)

    const result = await renderMarkdown(markdown, { note, index })
    expect(result.html).toContain('id="user-content-fn-1"')
    expect(result.html).toContain('id="user-content-fnref-1"')
    expect(result.html).not.toContain('user-content-user-content')
    expect(result.toc.some((item) => item.slug === 'footnote-label')).toBe(false)
  })

  it('keeps block anchors unprefixed even with id clobbering on', async () => {
    const { index } = setup()
    const markdown = 'Quotable paragraph. ^quote-2'
    const note = makeNote('clobber.md', markdown)
    index.set(note)

    const result = await renderMarkdown(markdown, { note, index })
    expect(result.html).toContain('id="quote-2"')
    expect(result.html).not.toContain('user-content-quote-2')
  })

  it('supports task lists, code highlighting and math', async () => {
    const { index } = setup()
    const markdown = [
      '- [x] done',
      '- [ ] todo',
      '',
      '```js',
      'const x = 1',
      '```',
      '',
      '$x^2$'
    ].join('\n')
    const note = makeNote('features.md', markdown)

    const result = await renderMarkdown(markdown, { note, index })
    expect(result.html).toContain('<input')
    expect(result.html).toContain('checked')
    expect(result.html).toContain('hljs')
    expect(result.html).toContain('katex')
  })

  it('rewrites relative image resources after sanitization', async () => {
    const { index } = setup()
    const markdown = '![alt](images/pic.png)'
    const note = makeNote('image.md', markdown)

    const result = await renderMarkdown(markdown, {
      note,
      index,
      toResourceUri: (src) => `mapped:${src}`
    })
    expect(result.html).toContain('src="mapped:images/pic.png"')
  })

  it('reports backlinks for the rendered note', async () => {
    const { index } = setup()
    const alpha = index.get('alpha.md')
    expect(alpha).toBeDefined()

    const result = await renderMarkdown('# Alpha\n\n## Section', {
      note: alpha!,
      index
    })
    expect(result.backlinks.some((backlink) => backlink.id === 'source.md')).toBe(
      true
    )
  })

  it('counts distinct linking notes for the backlink total', async () => {
    const index = new NoteIndex()
    const target = makeNote('target.md', '# Target')
    const source = makeNote(
      'source.md',
      '# Source\n\n[[target]]\n\n[[target]]'
    )
    index.set(target)
    index.set(source)

    const result = await renderMarkdown('# Target', { note: target, index })
    expect(result.backlinks).toHaveLength(2)
    expect(result.backlinkTotal).toBe(1)
  })

  it('reuses cached processors without leaking state across documents', async () => {
    const index = new NoteIndex()
    const first = makeNote('a.md', '# Shared\n\n[[b]]')
    const second = makeNote('b.md', '# Shared\n\n[[a]]')
    index.set(first)
    index.set(second)

    const markdown = '# Shared\n\nfoot[^1]\n\n[^1]: note'
    const one = await renderMarkdown(markdown, { note: first, index })
    const two = await renderMarkdown(markdown, { note: second, index })
    expect(one.html).toContain('id="shared"')
    expect(one.html).toContain('id="user-content-fn-1"')
    expect(two.html).toBe(one.html)
  })

  it('keeps generated data attributes and drops note-authored ones', async () => {
    const { index, source, sourceText } = setup()
    const markdown = [
      '<div data-wikilink="evil" data-line="1">raw</div>',
      '',
      sourceText
    ].join('\n')
    const result = await renderMarkdown(markdown, { note: source, index })

    expect(result.html).not.toContain('data-wikilink="evil"')
    expect(result.html.match(/data-wikilink=/g)?.length).toBe(3)
    expect(result.html).toContain('data-line="')
  })
})

describe('image embeds', () => {
  it('renders image embeds as images and leaves note embeds as links', async () => {
    const index = new NoteIndex()
    index.set(makeNote('note.md', '# Note'))
    const markdown =
      '![[pic.png]] ![[photo.jpg|A caption]] ![[note]] ![[diagram.svg#section]]'
    const note = makeNote('embed.md', markdown)
    index.set(note)

    const result = await renderMarkdown(markdown, { note, index })
    expect(result.html).toContain('<img src="pic.png" alt="pic.png"')
    expect(result.html).toContain('<img src="photo.jpg" alt="A caption"')
    expect(result.html).toContain('data-wikilink="note"')
    // A heading fragment keeps the embed a link rather than an image.
    expect(result.html).toContain('data-wikilink="diagram.svg"')
    // Image embeds are attachments, not unresolved note links.
    expect(result.unresolved).toBe(1)
  })

  it('rewrites embedded image sources through the resource mapper', async () => {
    const index = new NoteIndex()
    const markdown = '![[images/pic.png]]'
    const note = makeNote('embed.md', markdown)
    index.set(note)

    const result = await renderMarkdown(markdown, {
      note,
      index,
      toResourceUri: (src) => `mapped:${src}`
    })
    expect(result.html).toContain('src="mapped:images/pic.png"')
  })
})

describe('block ids', () => {
  it('hides block ids and turns them into anchor targets', async () => {
    const index = new NoteIndex()
    const markdown = 'A quotable paragraph. ^quote-1\n\nOrdinary paragraph.'
    const note = makeNote('block.md', markdown)
    index.set(note)

    const result = await renderMarkdown(markdown, { note, index })
    expect(result.html).not.toContain('^quote-1')
    expect(result.html).toContain('id="quote-1"')
    expect(result.html).toContain('data-line="1"')
  })

  it('supports block ids on headings, list items and blockquotes', async () => {
    const index = new NoteIndex()
    const markdown = [
      '## Section ^sec-1',
      '',
      '- item one ^item-1',
      '',
      '> quoted ^quote-2'
    ].join('\n')
    const note = makeNote('block.md', markdown)
    index.set(note)

    const result = await renderMarkdown(markdown, { note, index })
    expect(result.html).not.toContain('^sec-1')
    expect(result.html).toContain('id="sec-1"')
    expect(result.html).toContain('id="item-1"')
    expect(result.html).toContain('id="quote-2"')
    expect(result.toc).toEqual([{ depth: 2, text: 'Section', slug: 'sec-1' }])
  })
})

describe('source line mapping', () => {
  it('tags block elements so a click can be mapped to the source line', async () => {
    const index = new NoteIndex()
    const markdown = [
      '# Title',
      '',
      'Paragraph one.',
      '',
      '- item a',
      '- item b',
      '',
      '> quoted',
      '',
      '```js',
      'const x = 1',
      '```',
      '',
      '| h |',
      '| - |',
      '| c |'
    ].join('\n')
    const note = makeNote('lines.md', markdown)
    index.set(note)

    const result = await renderMarkdown(markdown, { note, index })
    expect(result.html).toContain('<h1 data-line="1" id="title">')
    expect(result.html).toContain('<p data-line="3">Paragraph one.</p>')
    expect(result.html).toContain('<li data-line="5">item a</li>')
    expect(result.html).toContain('<li data-line="6">item b</li>')
    expect(result.html).toContain('<blockquote data-line="8">')
    expect(result.html).toMatch(/<pre data-line="10">/)
    expect(result.html).toContain('<td data-line="16">c</td>')
  })
})
