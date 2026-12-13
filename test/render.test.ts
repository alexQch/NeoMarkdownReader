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
