import type { Element, Root as HastRoot } from 'hast'
import type { Schema } from 'hast-util-sanitize'
import type { Paragraph, Root as MdastRoot } from 'mdast'
import type { Handler, Handlers, State } from 'mdast-util-to-hast'
import rehypeHighlight from 'rehype-highlight'
import rehypeKatex from 'rehype-katex'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'
import rehypeSlug from 'rehype-slug'
import rehypeStringify from 'rehype-stringify'
import remarkFrontmatter from 'remark-frontmatter'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'
import type { NoteIndex } from '../core/note-index'
import type { Note } from '../core/types'
import { remarkWikilink, type WikiLink } from '../core/wikilink-mdast'
import { wikiLinkLabel } from '../core/wikilink-syntax'

export interface TocItem {
  depth: number
  text: string
  slug: string
}

export interface BacklinkItem {
  id: string
  title: string
  raw: string
  context: string
  line?: number
}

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
  unresolved: number
}

type AttributeEntries = NonNullable<Schema['attributes']>[string]

const baseAttributes = defaultSchema.attributes ?? {}

function allowClassAndData(tag: string): AttributeEntries {
  return [
    ...(baseAttributes[tag] ?? []).filter(
      (entry) => !(Array.isArray(entry) && entry[0] === 'className')
    ),
    'className',
    'data*'
  ]
}

const sanitizeSchema: Schema = {
  ...defaultSchema,
  clobberPrefix: '',
  tagNames: [...(defaultSchema.tagNames ?? []), 'input', 'section'],
  attributes: {
    ...baseAttributes,
    '*': [...(baseAttributes['*'] ?? []), 'id', 'className', 'data*'],
    a: allowClassAndData('a'),
    code: allowClassAndData('code'),
    input: ['type', 'checked', 'disabled']
  }
}

export async function renderMarkdown(
  markdown: string,
  options: RenderOptions
): Promise<RenderResult> {
  const processor = createProcessor(options)
  const tree = processor.parse(markdown) as MdastRoot
  let unresolved = 0

  visit(tree, 'wikiLink', (node) => {
    const wikiLink = node as WikiLink
    const data = wikiLink.data
    if (!data) {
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

  const hast = (await processor.run(tree)) as HastRoot
  const backlinks = options.index
    .backlinks(options.note.id)
    .slice(0, 50)
    .map(({ note, link, line }) => ({
      id: note.id,
      title: note.title,
      raw: link.raw,
      context: link.context,
      line
    }))

  return {
    html: processor.stringify(hast),
    toc: options.note.headings.map((heading) => ({
      depth: heading.level,
      text: heading.text,
      slug: heading.slug
    })),
    backlinks,
    unresolved
  }
}

function createProcessor(options: RenderOptions) {
  const base = unified()
    .use(remarkParse)
    .use(remarkFrontmatter)
    .use(remarkGfm)
    .use(remarkWikilink)
    .use(remarkBlockAnchors)
  const pipeline =
    options.renderMath === false ? base : base.use(remarkMath)

  return pipeline
    .use(remarkRehype, {
      handlers: { wikiLink: wikiLinkHandler } as Handlers
    })
    .use(rehypeSourceLines)
    .use(rehypeSanitize, sanitizeSchema)
    .use(rehypeSlug)
    .use(rehypeKatex)
    .use(rehypeHighlight, { detect: false })
    .use(rehypeRewriteResources, options.toResourceUri)
    .use(rehypeStringify)
}

const wikiLinkHandler: Handler = (_state: State, node) => {
  const wikiLink = node as WikiLink
  const data = wikiLink.data ?? {
    embed: false,
    target: '',
    raw: '',
    inner: ''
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

const BLOCK_ID_PATTERN = /(?:^|\s)\^([A-Za-z0-9][\w-]*)\s*$/

/**
 * Obsidian-style block ids (`^id`) are anchors, not content: hide them and make
 * the paragraph targetable so `[[note#^id]]` can scroll to the exact block.
 */
function remarkBlockAnchors() {
  return (tree: MdastRoot): void => {
    visit(tree, 'paragraph', (node: Paragraph) => {
      const children = node.children
      const last = children[children.length - 1]
      if (!last || last.type !== 'text') {
        return
      }
      const match = BLOCK_ID_PATTERN.exec(last.value)
      if (!match?.[1]) {
        return
      }
      last.value = last.value.slice(0, match.index).trimEnd()
      if (!last.value) {
        children.pop()
      }
      node.data = {
        ...node.data,
        hProperties: {
          ...(node.data?.hProperties ?? {}),
          id: match[1],
          dataLine: node.position?.start.line
        }
      }
    })
  }
}

/**
 * Block-level tags that map back to a source line. Used for scroll anchoring and
 * for jumping to the editor from a double-click.
 */
const SOURCE_LINE_TAGS = new Set([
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
])

function rehypeSourceLines() {
  return (tree: HastRoot): void => {
    visit(tree, 'element', (node: Element) => {
      const line = node.position?.start.line
      if (line === undefined || !SOURCE_LINE_TAGS.has(node.tagName)) {
        return
      }
      node.properties ??= {}
      node.properties.dataLine = line
    })
  }
}

function rehypeRewriteResources(
  toResourceUri?: (src: string) => string | undefined
) {
  return (tree: HastRoot): void => {
    if (!toResourceUri) {
      return
    }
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
}
