export interface Heading {
  text: string
  slug: string
  level: number
  line: number
}

export interface BlockRef {
  id: string
  line: number
}

export interface TagRef {
  name: string
  line: number
}

export interface LinkRef {
  raw: string
  target: string
  heading?: string
  blockId?: string
  alias?: string
  embed: boolean
  line: number
  range: [number, number]
  context: string
  resolved?: string | null
}

export interface ParsedNote {
  title: string
  aliases: string[]
  headings: Heading[]
  blocks: BlockRef[]
  tags: TagRef[]
  links: LinkRef[]
}

export interface Note extends ParsedNote {
  id: string
  mtime: number
  size: number
  hash?: string
}

export interface ResolvedLink {
  noteId: string | null
  line?: number
  ambiguous: boolean
  candidates: string[]
}

export interface Backlink {
  note: Note
  link: LinkRef
  line?: number
}
