import { describe, expect, it } from 'vitest'
import { assignFolderPrefixes } from '../src/core/paths'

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
