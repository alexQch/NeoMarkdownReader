import type { Note } from './types'

export const CACHE_SCHEMA_VERSION = 2

export interface CachedNote {
  mtime: number
  size: number
  note: Note
}

export interface CacheData {
  schemaVersion: number
  extensionVersion: string
  /** Fingerprint of the workspace folders the ids were derived from. */
  workspaceKey: string
  files: Record<string, CachedNote>
}

export function parseCache(raw: string): CacheData | undefined {
  try {
    const data = JSON.parse(raw) as Partial<CacheData>
    if (
      !data ||
      data.schemaVersion !== CACHE_SCHEMA_VERSION ||
      typeof data.files !== 'object' ||
      data.files === null
    ) {
      return undefined
    }
    const files: Record<string, CachedNote> = {}
    for (const [id, entry] of Object.entries(data.files)) {
      if (isCachedNote(entry) && entry.note.id === id) {
        files[id] = entry
      }
    }
    return {
      schemaVersion: CACHE_SCHEMA_VERSION,
      extensionVersion:
        typeof data.extensionVersion === 'string' ? data.extensionVersion : '',
      workspaceKey:
        typeof data.workspaceKey === 'string' ? data.workspaceKey : '',
      files
    }
  } catch {
    return undefined
  }
}

export function serializeCache(data: CacheData): string {
  return JSON.stringify(data)
}

function isCachedNote(value: unknown): value is CachedNote {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const entry = value as Partial<CachedNote>
  const note = entry.note
  return (
    typeof entry.mtime === 'number' &&
    typeof entry.size === 'number' &&
    typeof note === 'object' &&
    note !== null &&
    typeof note.id === 'string' &&
    typeof note.title === 'string' &&
    Array.isArray(note.links) &&
    Array.isArray(note.headings)
  )
}
