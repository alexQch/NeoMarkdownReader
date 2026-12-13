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
