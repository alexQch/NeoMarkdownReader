import type { Element, Nodes as HastNode, Root as HastRoot } from 'hast'
import type { Schema } from 'hast-util-sanitize'
import type { Root as MdastRoot } from 'mdast'
import type { Handler, Handlers, State } from 'mdast-util-to-hast'
import rehypeHighlight from 'rehype-highlight'
import rehypeKatex from 'rehype-katex'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'
import rehypeSlug from 'rehype-slug'
import rehypeStringify from 'rehype-stringify'
import remarkRehype from 'remark-rehype'
import { visit } from 'unist-util-visit'
import { extractBlockIds, type BlockIdMatch } from '../core/block-ids'
import {
  createMarkdownProcessor,
  type MarkdownProcessor
} from '../core/markdown'
import type { NoteIndex } from '../core/note-index'
import type { Note } from '../core/types'
import type { WikiLink } from '../core/wikilink-mdast'
import { wikiLinkLabel } from '../core/wikilink-syntax'
import type { BacklinkItem, TocItem } from '../shared/protocol'

export type { BacklinkItem, TocItem } from '../shared/protocol'

export interface RenderOptions {
  note: Note
  index: NoteIndex
  renderMath?: boolean
  toResourceUri?: (src: string) => string | undefined
}

export interface RenderResult {
  html: string
  toc: TocItem[]
  backlinks: BacklinkItem[]
  backlinkTotal: number
  unresolved: number
}

const baseAttributes = defaultSchema.attributes ?? {}

/** Elements that carry a `data-line` for reader ↔ source position sync. */
const SOURCE_LINE_TAGS = [
  'p',
  'li',
  'blockquote',
  'pre',
  'td',
  'th',
  'dd',
  'dt',
  'figcaption',
  'caption',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6'
]

const sourceLineAttributes = Object.fromEntries(
  SOURCE_LINE_TAGS.map((tag) => [
    tag,
    [...(baseAttributes[tag] ?? []), 'dataLine']
  ])
)

/**
 * Allowlist of the attributes this module itself generates. Note-authored HTML
 * does not get `data-*` or arbitrary class names, so it cannot impersonate the
 * reader's own controls (`data-wikilink`, `data-line`, …).
 */
const unrestrictedBaseA = (baseAttributes.a ?? []).filter(
  (entry) => !Array.isArray(entry)
)

const sanitizeSchema: Schema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), 'section'],
  attributes: {
    ...baseAttributes,
    ...sourceLineAttributes,
    a: [
      ...unrestrictedBaseA,
      // Wikilinks carry several state classes; the default schema only allows
      // the footnote-backref class on anchors, so drop that restriction.
      'className',
      'dataWikilink',
      'dataHeading',
      'dataBlock',
      'dataEmbed',
      'dataUnresolved',
      'dataAmbiguous'
    ]
  }
}

const processorCache = new Map<boolean, MarkdownProcessor>()

/** Pipelines are stateless once frozen, so one per `renderMath` setting is reused. */
function processorFor(renderMath: boolean): MarkdownProcessor {
  const cached = processorCache.get(renderMath)
  if (cached) {
    return cached
  }
  const processor = createMarkdownProcessor({ math: renderMath })
    .use(remarkRehype, {
      handlers: { wikiLink: wikiLinkHandler } as Handlers,
      // Sanitization is the single place that prefixes note HTML ids, so the
      // footnote ids it also prefixes stay consistent with their links.
      clobberPrefix: ''
    })
    .use(rehypeSourceLines)
    .use(rehypeSanitize, sanitizeSchema)
    .use(rehypeSlug)
    .use(rehypeKatex)
    .use(rehypeHighlight, { detect: false })
    .use(rehypeStringify)
  processorCache.set(renderMath, processor)
  return processor
}

export async function renderMarkdown(
  markdown: string,
  options: RenderOptions
): Promise<RenderResult> {
  const processor = processorFor(options.renderMath !== false)
  const tree = processor.parse(markdown) as MdastRoot
  let unresolved = 0

  visit(tree, 'wikiLink', (node) => {
    const wikiLink = node as WikiLink
    const data = wikiLink.data
    if (!data || isImageEmbed(data)) {
      return
    }
    const resolved = options.index.resolve(options.note, {
      target: data.target,
      heading: data.heading,
      blockId: data.blockId
    })
    wikiLink.data = {
      ...data,
      resolved: resolved.noteId,
      resolvedLine: resolved.line,
      ambiguous: resolved.ambiguous,
      candidates: resolved.candidates
    }
    if (!resolved.noteId) {
      unresolved += 1
    }
  })

  // Strips `^id` markers; the ids are applied to the rendered tree below so
  // note HTML can never pre-empt them.
  const blockIds = extractBlockIds(tree)

  const hast = (await processor.run(tree)) as HastRoot
  applyBlockAnchors(hast, blockIds)
  if (options.toResourceUri) {
    rewriteResources(hast, options.toResourceUri)
  }

  const allBacklinks = options.index.backlinks(options.note.id)
  const backlinks = allBacklinks
    .slice(0, 50)
    .map(({ note, link, line }) => ({
      id: note.id,
      title: note.title,
      raw: link.raw,
      context: link.context,
      line
    }))

  return {
    html: processor.stringify(hast) as string,
    // Ids are generated by rehype-slug on the rendered tree, so the table of
    // contents must be read back from that same tree or anchors can drift.
    toc: harvestToc(hast),
    backlinks,
    // The footer says "Linked from N notes", so count distinct sources even
    // though each linking line keeps its own row.
    backlinkTotal: new Set(allBacklinks.map(({ note }) => note.id)).size,
    unresolved
  }
}

const HEADING_DEPTH: Record<string, number> = {
  h1: 1,
  h2: 2,
  h3: 3,
  h4: 4,
  h5: 5,
  h6: 6
}

function harvestToc(tree: HastRoot): TocItem[] {
  const items: TocItem[] = []
  const walk = (node: HastNode): void => {
    if (node.type === 'element') {
      // The generated footnotes section is not part of the document outline.
      if (
        node.tagName === 'section' &&
        classNameList(node).includes('footnotes')
      ) {
        return
      }
      const depth = HEADING_DEPTH[node.tagName]
      if (depth) {
        const slug = node.properties?.id
        if (typeof slug === 'string' && slug) {
          items.push({ depth, text: plainText(node).trim(), slug })
        }
        return
      }
    }
    if ('children' in node) {
      for (const child of node.children) {
        walk(child as HastNode)
      }
    }
  }
  walk(tree)
  return items
}

/** Text of a node as it reads, without KaTeX's duplicated MathML rendering. */
function plainText(node: HastNode): string {
  if (node.type === 'text') {
    return node.value
  }
  if (node.type !== 'element') {
    return ''
  }
  if (classNameList(node).includes('katex')) {
    return mathAnnotation(node) ?? ''
  }
  if (node.tagName === 'img') {
    const alt: unknown = node.properties?.alt
    return typeof alt === 'string' ? alt : ''
  }
  if (node.tagName === 'script' || node.tagName === 'style') {
    return ''
  }
  return node.children.map(plainText).join('')
}

function mathAnnotation(node: Element): string | undefined {
  let value: string | undefined
  visit(node, 'element', (child: Element) => {
    if (value === undefined && child.tagName === 'annotation') {
      value = child.children
        .map((text) => (text.type === 'text' ? text.value : ''))
        .join('')
    }
  })
  return value
}

function classNameList(node: Element): string[] {
  const value: unknown = node.properties?.className
  return Array.isArray(value) ? value.map(String) : []
}

const IMAGE_EMBED_PATTERN = /\.(?:avif|bmp|gif|ico|jpe?g|png|svg|webp)$/i

function isImageEmbed(data: NonNullable<WikiLink['data']>): boolean {
  return (
    data.embed &&
    IMAGE_EMBED_PATTERN.test(data.target.trim()) &&
    !data.heading &&
    !data.blockId
  )
}

const wikiLinkHandler: Handler = (_state: State, node) => {
  const wikiLink = node as WikiLink
  const data = wikiLink.data ?? {
    embed: false,
    target: '',
    raw: '',
    inner: ''
  }
  if (isImageEmbed(data)) {
    return {
      type: 'element',
      tagName: 'img',
      properties: {
        src: data.target.trim(),
        alt: data.alias ?? data.target.trim(),
        title: `Embedded image: ${data.target.trim()}`
      },
      children: []
    }
  }
  const resolved = data.resolved ?? null
  const className = ['wikilink']

  if (resolved) {
    className.push('is-resolved')
  } else {
    className.push('is-unresolved')
  }
  if (data.embed) {
    className.push('is-embed')
  }
  if (data.ambiguous) {
    className.push('is-ambiguous')
  }

  const title = buildTitle(data, resolved)

  return {
    type: 'element',
    tagName: 'a',
    properties: {
      href: '#',
      className,
      title,
      dataWikilink: data.target,
      dataHeading: data.heading,
      dataBlock: data.blockId,
      dataEmbed: data.embed ? 'true' : undefined,
      dataUnresolved: resolved ? undefined : 'true',
      dataAmbiguous: data.ambiguous ? 'true' : undefined
    },
    children: [{ type: 'text', value: wikiLinkLabel(data) }]
  }
}

function buildTitle(
  data: NonNullable<WikiLink['data']>,
  resolved: string | null
): string {
  if (data.ambiguous && data.candidates?.length) {
    return `Ambiguous link: ${data.candidates.join(', ')}`
  }
  if (resolved) {
    return data.heading
      ? `Open ${resolved} → ${data.heading}`
      : `Open ${resolved}`
  }
  return `Unresolved link: ${data.target || data.inner}`
}

const ANCHOR_TAGS = new Set([
  'p',
  'li',
  'blockquote',
  'pre',
  'td',
  'th',
  'dd',
  'dt',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6'
])

/**
 * Applies block ids to the rendered elements. Runs after sanitization and slug
 * generation, so a block id wins over a heading slug and note HTML cannot
 * pre-empt it. When several elements share a start line (an `<li>` and the
 * paragraph inside it, say) the deepest one wins.
 */
function applyBlockAnchors(tree: HastRoot, matches: BlockIdMatch[]): void {
  if (matches.length === 0) {
    return
  }
  const byStartLine = new Map<number, string>()
  for (const match of matches) {
    byStartLine.set(match.startLine, match.id)
  }
  const assigned = new Map<number, Element>()
  visit(tree, 'element', (node: Element) => {
    const start = node.position?.start.line
    if (start === undefined || !ANCHOR_TAGS.has(node.tagName)) {
      return
    }
    const id = byStartLine.get(start)
    if (!id) {
      return
    }
    const previous = assigned.get(start)
    if (previous?.properties) {
      delete previous.properties.id
    }
    node.properties ??= {}
    node.properties.id = id
    assigned.set(start, node)
  })
}

const SOURCE_LINE_SET = new Set(SOURCE_LINE_TAGS)

function rehypeSourceLines() {
  return (tree: HastRoot): void => {
    visit(tree, 'element', (node: Element) => {
      const line = node.position?.start.line
      if (line === undefined || !SOURCE_LINE_SET.has(node.tagName)) {
        return
      }
      node.properties ??= {}
      node.properties.dataLine = line
    })
  }
}

function rewriteResources(
  tree: HastRoot,
  toResourceUri: (src: string) => string | undefined
): void {
  visit(tree, 'element', (node: Element) => {
    if (node.tagName !== 'img') {
      return
    }
    const src = node.properties?.src
    if (typeof src !== 'string') {
      return
    }
    const mapped = toResourceUri(src)
    if (mapped) {
      node.properties.src = mapped
    }
  })
}
