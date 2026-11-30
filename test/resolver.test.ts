import { describe, expect, it } from 'vitest'
import { NoteIndex } from '../src/core/note-index'
import { parseNote } from '../src/core/parser'
import type { Note } from '../src/core/types'

function makeNote(id: string, markdown: string): Note {
  const fileName = id.slice(id.lastIndexOf('/') + 1).replace(/\.md$/i, '')
  return {
    id,
    ...parseNote(markdown, fileName),
    mtime: 0,
    size: markdown.length
  }
}

function createIndex(): NoteIndex {
  const index = new NoteIndex()
  index.set(makeNote('root.md', '# Root'))
  index.set(
    makeNote(
      'notes/alpha.md',
      '# Alpha\n\n## First Section\n\n## Second Section\n\nBlock text ^block1'
    )
  )
  index.set(makeNote('notes/beta.md', '# Beta\n\n[[alpha]] and [[missing]]'))
  index.set(makeNote('other/alpha.md', '# Other Alpha'))
  index.set(
    makeNote(
      'notes/alias.md',
      '---\naliases: [Nickname]\n---\n# Alias'
    )
  )
  return index
}

describe('NoteIndex.resolve', () => {
  it('resolves basenames case-insensitively and prefers the same folder', () => {
    const index = createIndex()
    const resolved = index.resolve('notes/beta.md', { target: 'ALPHA' })

    expect(resolved.noteId).toBe('notes/alpha.md')
    expect(resolved.ambiguous).toBe(true)
    expect(resolved.candidates).toEqual([
      'notes/alpha.md',
      'other/alpha.md'
    ])
  })

  it('resolves relative paths and workspace-root paths', () => {
    const index = createIndex()

    expect(
      index.resolve('notes/beta.md', { target: '../root' }).noteId
    ).toBe('root.md')
    expect(
      index.resolve('notes/beta.md', { target: 'other/alpha' }).noteId
    ).toBe('other/alpha.md')
    expect(
      index.resolve('root.md', { target: 'NOTES/ALPHA' }).noteId
    ).toBe('notes/alpha.md')
  })

  it('resolves path suffixes, extensions and aliases', () => {
    const index = createIndex()

    expect(
      index.resolve('root.md', { target: 'other/alpha' }).noteId
    ).toBe('other/alpha.md')
    expect(
      index.resolve('notes/beta.md', { target: 'alpha.md' }).noteId
    ).toBe('notes/alpha.md')
    expect(
      index.resolve('root.md', { target: 'nickname' }).noteId
    ).toBe('notes/alias.md')
  })

  it('resolves heading and block fragments to source lines', () => {
    const index = createIndex()

    expect(
      index.resolve('root.md', {
        target: 'alpha',
        heading: 'Second Section'
      })
    ).toMatchObject({ noteId: 'notes/alpha.md', line: 5 })
    expect(
      index.resolve('root.md', {
        target: 'alpha',
        heading: 'second-section'
      })
    ).toMatchObject({ noteId: 'notes/alpha.md', line: 5 })
    expect(
      index.resolve('root.md', { target: 'alpha', blockId: 'block1' })
    ).toMatchObject({ noteId: 'notes/alpha.md', line: 7 })
  })

  it('resolves self links without requiring an index entry', () => {
    const index = createIndex()
    const resolved = index.resolve('notes/alpha.md', {
      target: '',
      heading: 'First Section'
    })

    expect(resolved).toMatchObject({
      noteId: 'notes/alpha.md',
      line: 3,
      ambiguous: false
    })
  })

  it('returns unresolved links without throwing', () => {
    const index = createIndex()
    expect(index.resolve('root.md', { target: 'missing' })).toEqual({
      noteId: null,
      ambiguous: false,
      candidates: []
    })
  })

  it('reports backlinks and removes deleted notes', () => {
    const index = createIndex()
    const backlinks = index.backlinks('notes/alpha.md')

    expect(backlinks).toHaveLength(1)
    expect(backlinks[0].note.id).toBe('notes/beta.md')
    expect(backlinks[0].link.target).toBe('alpha')

    expect(index.delete('notes/alpha.md')).toBe(true)
    expect(index.resolve('notes/beta.md', { target: 'alpha' }).noteId).not.toBe(
      'notes/alpha.md'
    )
  })
})
