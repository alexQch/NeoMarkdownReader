import { posix } from 'node:path'

export function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, '/')
}

export function noteIdFromRelative(relativePath: string): string {
  return normalizeSlashes(relativePath).replace(/^\.?\//, '')
}

export function dirname(id: string): string {
  const index = id.lastIndexOf('/')
  return index === -1 ? '' : id.slice(0, index)
}

export function baseName(id: string, stripMarkdown = false): string {
  const name = id.slice(id.lastIndexOf('/') + 1)
  return stripMarkdown ? stripMarkdownExtension(name) : name
}

export function stripMarkdownExtension(value: string): string {
  return value.replace(/\.md$/i, '')
}

export function normalizePathSegments(value: string): string {
  const parts: string[] = []
  for (const part of normalizeSlashes(value).split('/')) {
    if (!part || part === '.') {
      continue
    }
    if (part === '..') {
      parts.pop()
      continue
    }
    parts.push(part)
  }
  return parts.join('/')
}

export function normalizeLinkTarget(target: string): string {
  let value = target.trim()
  if (!value) {
    return ''
  }
  value = normalizeSlashes(value)
  try {
    value = decodeURI(value)
  } catch {
    // Keep the raw value when it is not valid percent-encoding.
  }
  value = value.replace(/^\.\//, '')
  return stripMarkdownExtension(value).replace(/\/+$/, '')
}

export function lineAt(lines: readonly string[], line: number): string {
  return (lines[line - 1] ?? '').trim()
}

/**
 * Resolve a relative link or image target against `baseDirectory` and keep the
 * result inside `boundary` (the workspace folder, or the document directory
 * when there is none). Absolute targets (`scheme:`, `//host`, `/root`) follow
 * the same rules the reader has always applied: a leading `/` is workspace
 * root relative, every other scheme is refused. Returns an absolute posix path
 * or `undefined` when the target escapes the boundary or is not a file path.
 */
export function resolveRelativePath(
  boundary: string,
  baseDirectory: string,
  target: string
): string | undefined {
  let value = target
  try {
    value = decodeURI(value)
  } catch {
    // Keep raw text when percent-encoding is invalid.
  }
  value = normalizeSlashes(value)
  if (!value || value.startsWith('#')) {
    return undefined
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//')) {
    return undefined
  }
  const rootRelative = value.startsWith('/')
  const base = rootRelative
    ? boundary.endsWith('/')
      ? boundary
      : `${boundary}/`
    : baseDirectory
  const relative = rootRelative ? value.slice(1) : value
  const normalized = posix.normalize(base + relative)
  const prefix = boundary.endsWith('/') ? boundary : `${boundary}/`
  if (!normalized.startsWith(prefix)) {
    return undefined
  }
  return normalized
}

/**
 * Prefixes that keep note ids unique across workspace folders. Folders that
 * share a name get a numeric suffix so two `docs` folders cannot collide.
 */
export function assignFolderPrefixes(names: readonly string[]): string[] {
  const used = new Set<string>()
  return names.map((name) => {
    const base = normalizePathSegments(name.trim()) || 'workspace'
    let prefix = base
    for (let suffix = 2; used.has(prefix); suffix += 1) {
      prefix = `${base}~${suffix}`
    }
    used.add(prefix)
    return prefix
  })
}
