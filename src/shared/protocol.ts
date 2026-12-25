/**
 * Message contract between the reader host and the webview.
 *
 * The module is dependency-free so both the extension bundle (node) and the
 * webview bundle (browser) can import it. Every message that crosses the
 * boundary is validated by `parseHostMessage` / `parseWebviewMessage` instead
 * of being cast.
 */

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

export interface RenderMeta {
  title: string
  path: string
  toc: TocItem[]
  showToc: boolean
  showBacklinks: boolean
  backlinks: BacklinkItem[]
  backlinksTotal: number
}

export interface RenderMessage {
  type: 'render'
  html: string
  meta: RenderMeta
}

export interface RevealMessage {
  type: 'reveal'
  heading?: string
  blockId?: string
  line?: number
}

export interface ErrorMessage {
  type: 'error'
  message: string
}

export interface RequestSourceLineMessage {
  type: 'requestSourceLine'
  requestId: number
}

export type HostMessage =
  | RenderMessage
  | RevealMessage
  | ErrorMessage
  | RequestSourceLineMessage

export interface ReadyMessage {
  type: 'ready'
}

export interface RenderedMessage {
  type: 'rendered'
  headings: number
  links: number
  title: string
}

export interface SourceLineMessage {
  type: 'sourceLine'
  requestId: number
  line?: number
}

export interface OpenLinkMessage {
  type: 'openLink'
  target: string
  heading?: string
  blockId?: string
}

export interface OpenHrefMessage {
  type: 'openHref'
  href: string
}

export interface OpenNoteMessage {
  type: 'openNote'
  id: string
  line?: number
}

export type WebviewMessage =
  | ReadyMessage
  | RenderedMessage
  | SourceLineMessage
  | OpenLinkMessage
  | OpenHrefMessage
  | OpenNoteMessage

type Rec = Record<string, unknown>

export function parseHostMessage(value: unknown): HostMessage | undefined {
  if (!isRecord(value) || typeof value.type !== 'string') {
    return undefined
  }
  switch (value.type) {
    case 'render': {
      const html = asString(value.html)
      const meta = parseRenderMeta(value.meta)
      return html !== undefined && meta ? { type: 'render', html, meta } : undefined
    }
    case 'reveal': {
      const line = asOptionalNumber(value.line)
      if (line === null) {
        return undefined
      }
      return {
        type: 'reveal',
        heading: asString(value.heading),
        blockId: asString(value.blockId),
        line
      }
    }
    case 'error': {
      const message = asString(value.message)
      return message !== undefined ? { type: 'error', message } : undefined
    }
    case 'requestSourceLine': {
      const requestId = asOptionalNumber(value.requestId)
      return typeof requestId === 'number'
        ? { type: 'requestSourceLine', requestId }
        : undefined
    }
    default:
      return undefined
  }
}

export function parseWebviewMessage(value: unknown): WebviewMessage | undefined {
  if (!isRecord(value) || typeof value.type !== 'string') {
    return undefined
  }
  switch (value.type) {
    case 'ready':
      return { type: 'ready' }
    case 'rendered': {
      const headings = asOptionalNumber(value.headings)
      const links = asOptionalNumber(value.links)
      const title = asString(value.title)
      return typeof headings === 'number' &&
        typeof links === 'number' &&
        title !== undefined
        ? { type: 'rendered', headings, links, title }
        : undefined
    }
    case 'sourceLine': {
      const requestId = asOptionalNumber(value.requestId)
      const line = asOptionalNumber(value.line)
      if (typeof requestId !== 'number' || line === null) {
        return undefined
      }
      return { type: 'sourceLine', requestId, line }
    }
    case 'openLink': {
      const target = asString(value.target)
      if (target === undefined) {
        return undefined
      }
      return {
        type: 'openLink',
        target,
        heading: asString(value.heading),
        blockId: asString(value.blockId)
      }
    }
    case 'openHref': {
      const href = asString(value.href)
      return href !== undefined ? { type: 'openHref', href } : undefined
    }
    case 'openNote': {
      const id = asString(value.id)
      const line = asOptionalNumber(value.line)
      if (id === undefined || line === null) {
        return undefined
      }
      return { type: 'openNote', id, line }
    }
    default:
      return undefined
  }
}

function parseRenderMeta(value: unknown): RenderMeta | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const title = asString(value.title)
  const path = asString(value.path)
  const toc = parseList(value.toc, parseTocItem)
  const backlinks = parseList(value.backlinks, parseBacklinkItem)
  if (
    title === undefined ||
    path === undefined ||
    typeof value.showToc !== 'boolean' ||
    typeof value.showBacklinks !== 'boolean' ||
    toc === undefined ||
    backlinks === undefined
  ) {
    return undefined
  }
  const backlinksTotal = asOptionalNumber(value.backlinksTotal)
  if (typeof backlinksTotal !== 'number') {
    return undefined
  }
  return {
    title,
    path,
    toc,
    showToc: value.showToc,
    showBacklinks: value.showBacklinks,
    backlinks,
    backlinksTotal
  }
}

function parseTocItem(value: unknown): TocItem | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const depth = asOptionalNumber(value.depth)
  const text = asString(value.text)
  const slug = asString(value.slug)
  return typeof depth === 'number' && text !== undefined && slug !== undefined
    ? { depth, text, slug }
    : undefined
}

function parseBacklinkItem(value: unknown): BacklinkItem | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const id = asString(value.id)
  const title = asString(value.title)
  const raw = asString(value.raw)
  const context = asString(value.context) ?? ''
  const line = asOptionalNumber(value.line)
  if (
    id === undefined ||
    title === undefined ||
    raw === undefined ||
    line === null
  ) {
    return undefined
  }
  return { id, title, raw, context, line }
}

function parseList<T>(
  value: unknown,
  parse: (entry: unknown) => T | undefined
): T[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const items: T[] = []
  for (const entry of value) {
    const parsed = parse(entry)
    if (parsed === undefined) {
      return undefined
    }
    items.push(parsed)
  }
  return items
}

function isRecord(value: unknown): value is Rec {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Empty strings are valid payloads (for example `[[#Heading]]` has no target). */
function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/**
 * `undefined` means "absent", `null` means "present but not a finite number",
 * so invalid payloads are rejected instead of silently dropped.
 */
function asOptionalNumber(value: unknown): number | undefined | null {
  if (value === undefined || value === null) {
    return undefined
  }
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}
