import { describe, expect, it } from 'vitest'
import { parseNote } from '../src/core/parser'

const markdown = [
  '---',
  'title: My Note',
  'aliases:',
  '  - Alias One',
  '  - alias-two',
  'tags:',
  '  - project',
  '  - reading/list',
  '---',
  '',
  '# Heading One',
  '',
  'A [[target]] link with [[folder/other#Section|shown]] and [[#Local Heading]] and ![[image.png]].',
  '',
  'Inline code `[[not-a-link]]` must not become a link.',
  '',
  '```md',
  '[[also-not]]',
  '```',
  '',
  'Escaped \\[[escaped]] is text.',
  '',
  'A #project/sub tag, an invalid #123 tag, and #reading.',
  '',
  'Block paragraph. ^abc123',
  ''
].join('\n')

describe('parseNote', () => {
  it('extracts frontmatter, wikilinks, headings, tags and blocks', () => {
    const note = parseNote(markdown, 'fallback')

    expect(note.title).toBe('My Note')
    expect(note.aliases).toEqual(['Alias One', 'alias-two'])
    expect(note.headings).toHaveLength(1)
    expect(note.headings[0]).toMatchObject({
      text: 'Heading One',
      slug: 'heading-one',
      level: 1,
      line: 11
    })

    expect(note.links).toHaveLength(4)
    expect(note.links.map((link) => link.target)).toEqual([
      'target',
      'folder/other',
      '',
      'image.png'
    ])
    expect(note.links[1]).toMatchObject({
      heading: 'Section',
      alias: 'shown',
      embed: false
    })
    expect(note.links[2]).toMatchObject({
      target: '',
      heading: 'Local Heading'
    })
    expect(note.links[3]).toMatchObject({ embed: true })
    expect(note.links[0].context).toContain('[[target]]')

    for (const link of note.links) {
      expect(markdown.slice(link.range[0], link.range[1])).toBe(link.raw)
    }

    expect(new Set(note.tags.map((tag) => tag.name))).toEqual(
      new Set([
        'project/sub',
        'reading',
        'project',
        'reading/list'
      ])
    )
    expect(note.tags.some((tag) => tag.name === '123')).toBe(false)
    expect(note.blocks).toHaveLength(1)
    expect(note.blocks[0].id).toBe('abc123')
    expect(note.blocks[0].line).toBe(25)
  })

  it('handles aliases, block links, embeds, extensions and escaped table pipes', () => {
    const note = parseNote(
      [
        '| Link |',
        '| --- |',
        '| [[note\\|alias]] |',
        '',
        '[[alpha|one|two]]',
        '[[#^block-1]]',
        '![[note]]',
        '[[note.md]]'
      ].join('\n'),
      'fallback'
    )

    expect(note.links).toHaveLength(5)
    expect(note.links[0]).toMatchObject({ target: 'note', alias: 'alias' })
    expect(note.links[1]).toMatchObject({ target: 'alpha', alias: 'one|two' })
    expect(note.links[2]).toMatchObject({ target: '', blockId: 'block-1' })
    expect(note.links[3]).toMatchObject({ target: 'note', embed: true })
    expect(note.links[4]).toMatchObject({ target: 'note.md' })
  })

  it('does not treat code spans, fenced code or multiline brackets as links', () => {
    const note = parseNote(
      [
        '`[[inline-code]]`',
        '',
        '```',
        '[[fenced]]',
        '```',
        '',
        '[[no',
        'link]]',
        '',
        '[ordinary link](ordinary.md)'
      ].join('\n'),
      'fallback'
    )
    expect(note.links).toHaveLength(0)
  })

  it('uses the first heading as the title and deduplicates heading slugs', () => {
    const note = parseNote('## Only Heading\n\n### Third\n\n## Only Heading', 'fallback')
    expect(note.title).toBe('Only Heading')
    expect(note.headings.map((heading) => heading.slug)).toEqual([
      'only-heading',
      'third',
      'only-heading-1'
    ])
  })

  it('falls back to the provided title', () => {
    expect(parseNote('Some text', 'file-name').title).toBe('file-name')
  })

  it('strips block ids from headings and list items before reading text', () => {
    const note = parseNote('## Section ^sec-1\n\n- item ^item-1', 'fallback')
    expect(note.headings[0]).toMatchObject({
      text: 'Section',
      slug: 'section'
    })
    expect(note.blocks).toEqual([
      { id: 'sec-1', line: 1 },
      { id: 'item-1', line: 3 }
    ])
  })
})
