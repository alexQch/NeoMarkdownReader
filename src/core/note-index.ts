import GithubSlugger from 'github-slugger'
import {
  baseName,
  dirname,
  normalizeLinkTarget,
  normalizePathSegments,
  stripMarkdownExtension
} from './paths'
import type { Backlink, LinkRef, Note, ResolvedLink } from './types'

export class NoteIndex {
  private readonly notes = new Map<string, Note>()
  private readonly byBasename = new Map<string, string[]>()
  private readonly byLowerId = new Map<string, string>()
  private readonly byAlias = new Map<string, string[]>()
  /** target note id -> linking note id -> links that resolve to the target */
  private readonly backlinksByTarget = new Map<string, Map<string, LinkRef[]>>()
  /** linking note id -> targets its outgoing links currently point at */
  private readonly outgoingByNote = new Map<string, Set<string>>()
  /**
   * Set when a mutation can change how links in *other* notes resolve (a note
   * is added, removed, or its aliases change). Backlinks are then rebuilt
   * lazily on the next query instead of on every keystroke.
   */
  private backlinksStale = false

  get size(): number {
    return this.notes.size
  }

  get linkCount(): number {
    let count = 0
    for (const note of this.notes.values()) {
      count += note.links.length
    }
    return count
  }

  get tagCount(): number {
    const tags = new Set<string>()
    for (const note of this.notes.values()) {
      for (const tag of note.tags) {
        tags.add(tag.name)
      }
    }
    return tags.size
  }

  get(id: string): Note | undefined {
    return this.notes.get(id)
  }

  has(id: string): boolean {
    return this.notes.has(id)
  }

  all(): IterableIterator<Note> {
    return this.notes.values()
  }

  set(note: Note): void {
    const previous = this.notes.get(note.id)
    if (previous) {
      this.removeBasename(previous)
      this.removeAliases(previous)
      this.removeOutgoing(previous.id)
      if (!sameAliases(previous, note)) {
        this.backlinksStale = true
      }
    } else {
      // A new id can capture links that used to resolve elsewhere or nowhere.
      this.backlinksStale = true
    }
    this.notes.set(note.id, note)
    this.byLowerId.set(note.id.toLowerCase(), note.id)
    const key = baseName(note.id, true).toLowerCase()
    const ids = this.byBasename.get(key) ?? []
    if (!ids.includes(note.id)) {
      ids.push(note.id)
    }
    this.byBasename.set(key, ids)
    for (const alias of note.aliases) {
      const aliasKey = alias.toLowerCase()
      const aliased = this.byAlias.get(aliasKey) ?? []
      if (!aliased.includes(note.id)) {
        aliased.push(note.id)
      }
      this.byAlias.set(aliasKey, aliased)
    }
    if (!this.backlinksStale) {
      this.indexOutgoing(note)
    }
  }

  delete(id: string): boolean {
    const note = this.notes.get(id)
    if (!note) {
      return false
    }
    this.removeBasename(note)
    this.removeAliases(note)
    this.removeOutgoing(id)
    this.notes.delete(id)
    if (this.byLowerId.get(id.toLowerCase()) === id) {
      this.byLowerId.delete(id.toLowerCase())
    }
    this.backlinksStale = true
    return true
  }

  clear(): void {
    this.notes.clear()
    this.byBasename.clear()
    this.byLowerId.clear()
    this.byAlias.clear()
    this.backlinksByTarget.clear()
    this.outgoingByNote.clear()
    this.backlinksStale = false
  }

  resolve(
    from: Note | string | undefined,
    link: Pick<LinkRef, 'target' | 'heading' | 'blockId'>
  ): ResolvedLink {
    const fromNote = typeof from === 'string' ? this.notes.get(from) : from
    const fromId = fromNote?.id ?? (typeof from === 'string' ? from : '')
    const target = normalizeLinkTarget(link.target)

    if (!target) {
      if (!fromNote) {
        return { noteId: null, ambiguous: false, candidates: [] }
      }
      return this.resolveFragment(fromNote, link, false, [fromNote.id])
    }

    let candidates: string[] = []

    if (target.includes('/')) {
      const relative = normalizePathSegments(
        `${dirname(fromId)}/${target}`
      )
      const relativeMatch = this.findNoteIdByPath(relative)
      if (relativeMatch) {
        candidates = [relativeMatch]
      } else {
        const rootMatch = this.findNoteIdByPath(target)
        if (rootMatch) {
          candidates = [rootMatch]
        } else {
          candidates = this.findByPathSuffix(target)
        }
      }
    } else {
      candidates = this.byBasename.get(target.toLowerCase()) ?? []
      if (candidates.length === 0) {
        candidates = this.findByAlias(target)
      }
    }

    if (candidates.length === 0) {
      return { noteId: null, ambiguous: false, candidates: [] }
    }

    const sortedCandidates = [...candidates].sort((a, b) => a.localeCompare(b))
    const picked = this.pickCandidate(candidates, fromId)
    const note = this.notes.get(picked)
    if (!note) {
      return { noteId: null, ambiguous: false, candidates: sortedCandidates }
    }
    return this.resolveFragment(
      note,
      link,
      candidates.length > 1,
      sortedCandidates
    )
  }

  backlinks(targetId: string): Backlink[] {
    if (this.backlinksStale) {
      this.rebuildBacklinks()
    }
    const bySource = this.backlinksByTarget.get(targetId)
    if (!bySource) {
      return []
    }
    const result: Backlink[] = []
    for (const [sourceId, links] of bySource) {
      const note = this.notes.get(sourceId)
      if (!note) {
        continue
      }
      for (const link of links) {
        // The backlink is opened in `note`, so point at the line the link
        // itself starts on rather than the fragment inside the target.
        result.push({ note, link, line: link.line })
      }
    }
    return result.sort(
      (a, b) =>
        a.note.title.localeCompare(b.note.title) ||
        (a.line ?? 0) - (b.line ?? 0) ||
        a.link.raw.localeCompare(b.link.raw)
    )
  }

  private resolveFragment(
    note: Note,
    link: Pick<LinkRef, 'heading' | 'blockId'>,
    ambiguous: boolean,
    candidates: string[]
  ): ResolvedLink {
    let line: number | undefined
    if (link.heading) {
      const wanted = link.heading.trim()
      const wantedLower = wanted.toLowerCase()
      const slug = new GithubSlugger().slug(wanted)
      const heading =
        note.headings.find(
          (candidate) => candidate.text.toLowerCase() === wantedLower
        ) ??
        note.headings.find(
          (candidate) => candidate.slug === wanted || candidate.slug === slug
        )
      line = heading?.line
    } else if (link.blockId) {
      line = note.blocks.find((block) => block.id === link.blockId)?.line
    }
    return { noteId: note.id, line, ambiguous, candidates }
  }

  private findNoteIdByPath(path: string): string | undefined {
    const normalized = normalizePathSegments(path)
    if (!normalized) {
      return undefined
    }
    for (const candidate of [normalized, `${normalized}.md`]) {
      const exact = this.notes.get(candidate)
      if (exact) {
        return exact.id
      }
      const lower = this.byLowerId.get(candidate.toLowerCase())
      if (lower) {
        return lower
      }
    }
    return undefined
  }

  private findByPathSuffix(path: string): string[] {
    const suffix = `/${normalizePathSegments(path).toLowerCase()}`
    const matches: string[] = []
    for (const id of this.notes.keys()) {
      const withoutExtension = `/${stripMarkdownExtension(id.toLowerCase())}`
      if (withoutExtension.endsWith(suffix)) {
        matches.push(id)
      }
    }
    return matches
  }

  private findByAlias(target: string): string[] {
    return this.byAlias.get(target.toLowerCase()) ?? []
  }

  private indexOutgoing(note: Note): void {
    for (const link of note.links) {
      const resolved = this.resolve(note, link)
      if (!resolved.noteId || resolved.noteId === note.id) {
        continue
      }
      let bySource = this.backlinksByTarget.get(resolved.noteId)
      if (!bySource) {
        bySource = new Map()
        this.backlinksByTarget.set(resolved.noteId, bySource)
      }
      const links = bySource.get(note.id) ?? []
      links.push(link)
      bySource.set(note.id, links)
      let targets = this.outgoingByNote.get(note.id)
      if (!targets) {
        targets = new Set()
        this.outgoingByNote.set(note.id, targets)
      }
      targets.add(resolved.noteId)
    }
  }

  private removeOutgoing(noteId: string): void {
    const targets = this.outgoingByNote.get(noteId)
    if (!targets) {
      return
    }
    for (const targetId of targets) {
      const bySource = this.backlinksByTarget.get(targetId)
      if (!bySource) {
        continue
      }
      bySource.delete(noteId)
      if (bySource.size === 0) {
        this.backlinksByTarget.delete(targetId)
      }
    }
    this.outgoingByNote.delete(noteId)
  }

  private rebuildBacklinks(): void {
    this.backlinksByTarget.clear()
    this.outgoingByNote.clear()
    this.backlinksStale = false
    for (const note of this.notes.values()) {
      this.indexOutgoing(note)
    }
  }

  private removeAliases(note: Note): void {
    for (const alias of note.aliases) {
      const key = alias.toLowerCase()
      const ids = this.byAlias.get(key)
      if (!ids) {
        continue
      }
      const filtered = ids.filter((id) => id !== note.id)
      if (filtered.length === 0) {
        this.byAlias.delete(key)
      } else {
        this.byAlias.set(key, filtered)
      }
    }
  }

  private pickCandidate(candidates: string[], fromId: string): string {
    const fromDir = dirname(fromId)
    const sorted = [...candidates].sort((a, b) => {
      const aSameDirectory = dirname(a) === fromDir ? 0 : 1
      const bSameDirectory = dirname(b) === fromDir ? 0 : 1
      if (aSameDirectory !== bSameDirectory) {
        return aSameDirectory - bSameDirectory
      }
      const aDepth = a.split('/').length
      const bDepth = b.split('/').length
      if (aDepth !== bDepth) {
        return aDepth - bDepth
      }
      return a.localeCompare(b)
    })
    return sorted[0]
  }

  private removeBasename(note: Note): void {
    const key = baseName(note.id, true).toLowerCase()
    const ids = this.byBasename.get(key)
    if (!ids) {
      return
    }
    const filtered = ids.filter((id) => id !== note.id)
    if (filtered.length === 0) {
      this.byBasename.delete(key)
    } else {
      this.byBasename.set(key, filtered)
    }
  }
}

function sameAliases(a: Note, b: Note): boolean {
  if (a.aliases.length !== b.aliases.length) {
    return false
  }
  const keys = new Set(a.aliases.map((alias) => alias.toLowerCase()))
  return b.aliases.every((alias) => keys.has(alias.toLowerCase()))
}
