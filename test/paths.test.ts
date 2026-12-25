import { describe, expect, it } from 'vitest'
import {
  assignFolderPrefixes,
  resolveRelativePath
} from '../src/core/paths'

describe('assignFolderPrefixes', () => {
  it('keeps unique folder names as-is', () => {
    expect(assignFolderPrefixes(['docs', 'notes'])).toEqual(['docs', 'notes'])
  })

  it('suffixes folders that share a name so ids cannot collide', () => {
    expect(assignFolderPrefixes(['docs', 'notes', 'docs'])).toEqual([
      'docs',
      'notes',
      'docs~2'
    ])
    expect(assignFolderPrefixes(['docs', 'docs', 'docs~2'])).toEqual([
      'docs',
      'docs~2',
      'docs~2~2'
    ])
  })

  it('falls back to a stable prefix for unusable folder names', () => {
    expect(assignFolderPrefixes(['', '  '])).toEqual(['workspace', 'workspace~2'])
  })
})

describe('resolveRelativePath', () => {
  const boundary = '/workspace/vault'
  const base = '/workspace/vault/notes/'
  const resolve = (target: string): string | undefined =>
    resolveRelativePath(boundary, base, target)

  it('resolves relative targets against the document directory', () => {
    expect(resolve('target.md')).toBe('/workspace/vault/notes/target.md')
    expect(resolve('../assets/pic.png')).toBe('/workspace/vault/assets/pic.png')
    expect(resolve('./same.md')).toBe('/workspace/vault/notes/same.md')
  })

  it('treats a leading slash as workspace root relative', () => {
    expect(resolve('/assets/pic.png')).toBe('/workspace/vault/assets/pic.png')
  })

  it('decodes percent-encoding and normalizes separators', () => {
    expect(resolve('my%20note.md')).toBe('/workspace/vault/notes/my note.md')
    expect(resolve('sub\\other.md')).toBe('/workspace/vault/notes/sub/other.md')
  })

  it('refuses targets that escape the boundary', () => {
    expect(resolve('../../etc/passwd')).toBeUndefined()
    expect(resolve('%2e%2e/%2e%2e/secret.md')).toBeUndefined()
    expect(resolve('/../outside.md')).toBeUndefined()
  })

  it('refuses non-file targets', () => {
    expect(resolve('')).toBeUndefined()
    expect(resolve('#heading')).toBeUndefined()
    expect(resolve('https://example.com/a.png')).toBeUndefined()
    expect(resolve('//host/share/a.png')).toBeUndefined()
    expect(resolve('file:///etc/passwd')).toBeUndefined()
  })

  it('handles a boundary that already ends with a slash', () => {
    expect(
      resolveRelativePath('/workspace/', '/workspace/', 'notes/a.md')
    ).toBe('/workspace/notes/a.md')
  })
})
