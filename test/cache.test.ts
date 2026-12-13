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
})
