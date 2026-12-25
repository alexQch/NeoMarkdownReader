import { describe, expect, it } from 'vitest'
import {
  CACHE_SCHEMA_VERSION,
  parseCache,
  serializeCache
} from '../src/core/cache'

describe('parseCache', () => {
  it('round-trips the workspace key the ids were derived from', () => {
    const raw = serializeCache({
      schemaVersion: CACHE_SCHEMA_VERSION,
      extensionVersion: '1.0.0',
      workspaceKey: 'abc',
      files: {}
    })
    expect(parseCache(raw)?.workspaceKey).toBe('abc')
  })

  it('rejects caches from an older schema version', () => {
    const raw = JSON.stringify({
      schemaVersion: CACHE_SCHEMA_VERSION - 1,
      extensionVersion: '1.0.0',
      workspaceKey: 'abc',
      files: {}
    })
    expect(parseCache(raw)).toBeUndefined()
  })

  it('keeps a structurally valid note', () => {
    const note = {
      id: 'notes/a.md',
      title: 'A',
      aliases: ['Alpha'],
      headings: [{ text: 'A', slug: 'a', level: 1, line: 1 }],
      blocks: [{ id: 'b1', line: 3 }],
      tags: [{ name: 'tag', line: 2 }],
      links: [
        {
          raw: '[[a]]',
          target: 'a',
          embed: false,
          line: 2,
          range: [0, 5] as [number, number],
          context: '[[a]]'
        }
      ],
      mtime: 10,
      size: 42
    }
    const raw = serializeCache({
      schemaVersion: CACHE_SCHEMA_VERSION,
      extensionVersion: '1.0.0',
      workspaceKey: 'abc',
      files: { 'notes/a.md': { mtime: 10, size: 42, note } }
    })
    expect(parseCache(raw)?.files['notes/a.md'].note).toEqual(note)
  })

  it('drops entries whose note shape is malformed', () => {
    const base = {
      id: 'notes/a.md',
      title: 'A',
      aliases: [],
      headings: [],
      blocks: [],
      tags: [],
      links: [],
      mtime: 0,
      size: 0
    }
    const brokenLink = {
      ...base,
      links: [{ raw: '[[a]]', target: 'a', embed: false }]
    }
    const missingAliases = { ...base, aliases: undefined }
    const raw = JSON.stringify({
      schemaVersion: CACHE_SCHEMA_VERSION,
      extensionVersion: '1.0.0',
      workspaceKey: 'abc',
      files: {
        'notes/a.md': { mtime: 0, size: 0, note: brokenLink },
        'notes/b.md': { mtime: 0, size: 0, note: missingAliases }
      }
    })
    expect(parseCache(raw)?.files).toEqual({})
  })
})
