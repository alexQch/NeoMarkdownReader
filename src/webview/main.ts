import 'katex/dist/katex.min.css'
import './reader.css'

interface TocItem {
  depth: number
  text: string
  slug: string
}

interface BacklinkItem {
  id: string
  title: string
  raw: string
  context: string
  line?: number
}

interface RenderMeta {
  title: string
  path: string
  toc: TocItem[]
  showToc: boolean
  showBacklinks: boolean
  backlinks: BacklinkItem[]
  unresolved: number
}

interface RenderMessage {
  type: 'render'
  html: string
  meta: RenderMeta
}

interface RevealMessage {
  type: 'reveal'
  heading?: string
  blockId?: string
  line?: number
}

interface ErrorMessage {
  type: 'error'
  message: string
}

interface WebviewState {
  anchor?: string
  line?: number
}

declare function acquireVsCodeApi(): {
  postMessage(message: unknown): void
  getState(): unknown
  setState(state: unknown): void
}

const vscode = acquireVsCodeApi()
let state = (vscode.getState() as WebviewState | undefined) ?? {}

const content = byId<HTMLElement>('content')
const toc = byId<HTMLElement>('toc')
const tocSidebar = byId<HTMLElement>('toc-sidebar')
const backlinks = byId<HTMLElement>('backlinks')
const docTitle = byId<HTMLElement>('doc-title')
const docPath = byId<HTMLElement>('doc-path')
const docStats = byId<HTMLElement>('doc-stats')
const openSource = byId<HTMLButtonElement>('open-source')

content.addEventListener('click', (event) => {
  const element = event.target
  if (!(element instanceof Element)) {
    return
  }
  const anchor = element.closest('a')
  if (!anchor) {
    return
  }
  event.preventDefault()
  const target = anchor.dataset.wikilink
  if (target !== undefined) {
    vscode.postMessage({
      type: 'openLink',
      target,
      heading: anchor.dataset.heading || undefined,
      blockId: anchor.dataset.block || undefined
    })
    return
  }
  const href = anchor.getAttribute('href') ?? ''
  if (href.startsWith('#')) {
    const id = decodeURIComponent(href.slice(1))
    document.getElementById(id)?.scrollIntoView({
      behavior: 'smooth',
      block: 'start'
    })
    return
  }
  if (href) {
    vscode.postMessage({ type: 'openHref', href })
  }
})

openSource.addEventListener('click', () => {
  vscode.postMessage({
    type: 'openSource',
    line: firstVisibleHeadingLine()
  })
})

let scrollTimer: ReturnType<typeof setTimeout> | undefined
window.addEventListener(
  'scroll',
  () => {
    if (scrollTimer) {
      clearTimeout(scrollTimer)
    }
    scrollTimer = setTimeout(() => {
      scrollTimer = undefined
      saveState()
    }, 150)
  },
  { passive: true }
)

window.addEventListener('message', (event: MessageEvent<unknown>) => {
  const message = event.data
  if (!isRecord(message) || typeof message.type !== 'string') {
    return
  }
  if (message.type === 'render') {
    render(message as unknown as RenderMessage)
  } else if (message.type === 'reveal') {
    reveal(message as unknown as RevealMessage)
  } else if (message.type === 'error') {
    showError(message as unknown as ErrorMessage)
  }
})

function render(message: RenderMessage): void {
  const anchor = currentAnchor()
  const anchorElement = anchor ? elementForAnchor(anchor) : undefined
  const anchorOffset = anchorElement
    ? anchorElement.getBoundingClientRect().top
    : undefined
  content.innerHTML = message.html
  renderMeta(message.meta)
  if (anchor && anchorOffset !== undefined) {
    const next = elementForAnchor(anchor)
    if (next) {
      next.scrollIntoView({ block: 'start' })
      window.scrollBy(0, -anchorOffset)
    }
  } else if (state.line !== undefined) {
    elementForLine(state.line)?.scrollIntoView({ block: 'start' })
  }
  state = { ...state, line: undefined }
  saveState()
  vscode.postMessage({
    type: 'rendered',
    headings: headings().length,
    links: content.querySelectorAll('a.wikilink').length,
    title: message.meta.title
  })
}

function renderMeta(meta: RenderMeta): void {
  docTitle.textContent = meta.title
  docPath.textContent = meta.path
  docStats.textContent =
    meta.unresolved > 0
      ? `${meta.unresolved} unresolved link${meta.unresolved === 1 ? '' : 's'}`
      : ''
  document.title = meta.title

  renderToc(meta)
  renderBacklinks(meta)
}

function renderToc(meta: RenderMeta): void {
  toc.replaceChildren()
  if (!meta.showToc || meta.toc.length === 0) {
    tocSidebar.hidden = true
    return
  }
  tocSidebar.hidden = false
  for (const item of meta.toc) {
    if (item.depth > 4) {
      continue
    }
    const link = document.createElement('a')
    link.className = `toc-link toc-level-${item.depth}`
    link.href = `#${item.slug}`
    link.textContent = item.text
    link.addEventListener('click', (event) => {
      event.preventDefault()
      document.getElementById(item.slug)?.scrollIntoView({
        behavior: 'smooth',
        block: 'start'
      })
    })
    toc.appendChild(link)
  }
}

function renderBacklinks(meta: RenderMeta): void {
  backlinks.replaceChildren()
  if (!meta.showBacklinks || meta.backlinks.length === 0) {
    backlinks.hidden = true
    return
  }
  backlinks.hidden = false

  const heading = document.createElement('h2')
  heading.textContent = `Linked from ${meta.backlinks.length} note${
    meta.backlinks.length === 1 ? '' : 's'
  }`

  const list = document.createElement('ul')
  list.className = 'backlink-list'
  for (const item of meta.backlinks) {
    const entry = document.createElement('li')
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'backlink'
    button.textContent = item.title
    button.addEventListener('click', () => {
      vscode.postMessage({
        type: 'openNote',
        id: item.id,
        line: item.line
      })
    })
    const context = document.createElement('span')
    context.className = 'backlink-context'
    context.textContent = item.context
    entry.append(button, context)
    list.appendChild(entry)
  }
  backlinks.append(heading, list)
}

function reveal(message: RevealMessage): void {
  let element: HTMLElement | undefined
  if (message.line !== undefined) {
    element = elementForLine(message.line)
  }
  if (!element && message.heading) {
    element = headingForText(message.heading)
  }
  if (!element) {
    return
  }
  element.scrollIntoView({ behavior: 'smooth', block: 'center' })
  element.classList.add('is-revealed')
  setTimeout(() => element?.classList.remove('is-revealed'), 1600)
}

function showError(message: ErrorMessage): void {
  content.replaceChildren()
  const error = document.createElement('div')
  error.className = 'error'
  error.textContent = message.message
  content.appendChild(error)
  tocSidebar.hidden = true
  docStats.textContent = ''
  backlinks.hidden = true
}

function elementForAnchor(anchor: string): HTMLElement | undefined {
  return document.getElementById(anchor) ?? elementForLine(Number(anchor))
}

function saveState(): void {
  vscode.setState({
    anchor: currentAnchor(),
    line: firstVisibleHeadingLine()
  } satisfies WebviewState)
}

function currentAnchor(): string | undefined {
  for (const heading of headings()) {
    if (heading.getBoundingClientRect().top >= -8) {
      return heading.id || heading.dataset.line
    }
  }
  const last = headings().pop()
  return last?.id || last?.dataset.line
}

function firstVisibleHeadingLine(): number | undefined {
  for (const heading of headings()) {
    if (heading.getBoundingClientRect().top >= -8) {
      return numberFromDataset(heading.dataset.line)
    }
  }
  return undefined
}

function elementForLine(line: number): HTMLElement | undefined {
  const exact = content.querySelector<HTMLElement>(`[data-line="${line}"]`)
  if (exact) {
    return exact
  }
  const closestBlock = closestBlockForLine(line)
  if (closestBlock) {
    return closestBlock
  }
  let closest: HTMLElement | undefined
  for (const heading of headings()) {
    const value = numberFromDataset(heading.dataset.line)
    if (value === undefined) {
      continue
    }
    if (value <= line) {
      closest = heading
    } else {
      break
    }
  }
  return closest
}

function closestBlockForLine(line: number): HTMLElement | undefined {
  let closest: HTMLElement | undefined
  for (const element of content.querySelectorAll<HTMLElement>('[data-line]')) {
    const value = numberFromDataset(element.dataset.line)
    if (value === undefined || value > line) {
      continue
    }
    if (!closest) {
      closest = element
      continue
    }
    const previous = numberFromDataset(closest.dataset.line) ?? -1
    if (value >= previous) {
      closest = element
    }
  }
  return closest
}

function headingForText(text: string): HTMLElement | undefined {
  const lower = text.toLowerCase()
  for (const heading of headings()) {
    if ((heading.textContent ?? '').trim().toLowerCase() === lower) {
      return heading
    }
  }
  return undefined
}

function headings(): HTMLElement[] {
  return Array.from(
    content.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')
  )
}

function numberFromDataset(value: string | undefined): number | undefined {
  if (!value) {
    return undefined
  }
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id)
  if (!element) {
    throw new Error(`Neo reader: missing #${id}`)
  }
  return element as T
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

vscode.postMessage({ type: 'ready' })
