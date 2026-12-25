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
  if (!isRecord(value)) {
    return false
  }
  const note = value.note
  if (!isRecord(note)) {
    return false
  }
  return (
    isFiniteNumber(value.mtime) &&
    isFiniteNumber(value.size) &&
    isString(note.id) &&
    isString(note.title) &&
    (note.hash === undefined || isString(note.hash)) &&
    isStringArray(note.aliases) &&
    isHeadingArray(note.headings) &&
    isBlockArray(note.blocks) &&
    isTagArray(note.tags) &&
    isLinkArray(note.links)
  )
}

/** A cache entry is trusted only after it matches the full `Note` shape. */
function isHeadingArray(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        isRecord(entry) &&
        isString(entry.text) &&
        isString(entry.slug) &&
        isFiniteNumber(entry.level) &&
        isFiniteNumber(entry.line)
    )
  )
}

function isBlockArray(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        isRecord(entry) && isString(entry.id) && isFiniteNumber(entry.line)
    )
  )
}

function isTagArray(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        isRecord(entry) && isString(entry.name) && isFiniteNumber(entry.line)
    )
  )
}

function isLinkArray(value: unknown): boolean {
  return Array.isArray(value) && value.every(isLinkRef)
}

function isLinkRef(value: unknown): boolean {
  if (!isRecord(value)) {
    return false
  }
  return (
    isString(value.raw) &&
    isString(value.target) &&
    typeof value.embed === 'boolean' &&
    isFiniteNumber(value.line) &&
    isString(value.context) &&
    Array.isArray(value.range) &&
    value.range.length === 2 &&
    value.range.every(isFiniteNumber) &&
    (value.heading === undefined || isString(value.heading)) &&
    (value.blockId === undefined || isString(value.blockId)) &&
    (value.alias === undefined || isString(value.alias)) &&
    (value.resolved === undefined ||
      value.resolved === null ||
      isString(value.resolved))
  )
}

function isStringArray(value: unknown): boolean {
  return Array.isArray(value) && value.every(isString)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isString(value: unknown): boolean {
  return typeof value === 'string'
}

function isFiniteNumber(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value)
}
