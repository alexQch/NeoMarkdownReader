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

interface TocEntry {
  slug: string
  depth: number
  tick: HTMLElement
  link: HTMLElement
  heading: HTMLElement | null
}

const TOC_MAX_DEPTH = 3
const TOC_MAX_DOTS = 40
const TOC_COMPRESS_FROM = 12
const TOC_MIN_PITCH = 9
const TOC_CLUSTER_MAX_RATIO = 0.6

let tocEntries: TocEntry[] = []
let tocFrame = 0

declare function acquireVsCodeApi(): {
  postMessage(message: unknown): void
  getState(): unknown
  setState(state: unknown): void
}

const vscode = acquireVsCodeApi()
let state = (vscode.getState() as WebviewState | undefined) ?? {}

const content = byId<HTMLElement>('content')
const tocShell = byId<HTMLElement>('toc-shell')
const tocRail = byId<HTMLElement>('toc-rail')
const tocTicks = byId<HTMLElement>('toc-ticks')
const tocSpineFill = byId<HTMLElement>('toc-spine-fill')
const tocPanel = byId<HTMLElement>('toc-panel')
const toc = byId<HTMLElement>('toc')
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
    scheduleTocUpdate()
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

let resizeTimer: ReturnType<typeof setTimeout> | undefined
window.addEventListener('resize', () => {
  if (resizeTimer) {
    clearTimeout(resizeTimer)
  }
  resizeTimer = setTimeout(() => {
    resizeTimer = undefined
    refreshTocLayout()
  }, 120)
})

tocRail.addEventListener('pointermove', (event) => {
  positionPanel(event.clientY)
})

tocRail.addEventListener('click', (event) => {
  if ((event.target as Element | null)?.closest('.toc-tick')) {
    return
  }
  positionPanel(event.clientY)
  setPinned(!tocShell.classList.contains('is-pinned'))
})

tocRail.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    setPinned(true)
    toc.querySelector<HTMLElement>('.toc-link')?.focus()
    return
  }
  if (event.key === 'Escape') {
    setPinned(false)
  }
})

document.addEventListener('click', (event) => {
  const target = event.target
  if (!(target instanceof Node) || tocShell.contains(target)) {
    return
  }
  setPinned(false)
})

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && tocShell.classList.contains('is-pinned')) {
    setPinned(false)
  }
})

function setPinned(pinned: boolean): void {
  tocShell.classList.toggle('is-pinned', pinned)
  tocRail.setAttribute('aria-expanded', String(pinned))
  if (pinned) {
    tocShell.classList.remove('is-suppressed')
  }
}

/**
 * Keep the panel next to the pointer so it stays reachable on a long rail.
 */
function positionPanel(pointerY?: number): void {
  const shellRect = tocShell.getBoundingClientRect()
  const panelHeight = tocPanel.offsetHeight
  if (panelHeight <= 0) {
    return
  }
  const margin = 12
  const anchor = pointerY === undefined ? shellRect.top : pointerY - 34
  const maxTop = window.innerHeight - panelHeight - margin
  const top = Math.min(Math.max(margin, anchor), Math.max(margin, maxTop))
  tocShell.style.setProperty('--toc-panel-top', `${top - shellRect.top}px`)
}

/**
 * After picking a section, keep the panel closed until the pointer leaves it,
 * so the collapsed hover state does not immediately reopen it.
 */
function suppressUntilPointerLeaves(): void {
  tocShell.classList.remove('is-pinned')
  tocShell.classList.add('is-suppressed')
  const clear = (event: PointerEvent): void => {
    const panelRect = tocPanel.getBoundingClientRect()
    const railRect = tocRail.getBoundingClientRect()
    const insidePanel =
      event.clientX >= panelRect.left &&
      event.clientX <= panelRect.right &&
      event.clientY >= panelRect.top &&
      event.clientY <= panelRect.bottom
    const insideRail =
      event.clientX >= railRect.left &&
      event.clientX <= railRect.right &&
      event.clientY >= railRect.top &&
      event.clientY <= railRect.bottom
    if (insidePanel || insideRail) {
      return
    }
    tocShell.classList.remove('is-suppressed')
    window.removeEventListener('pointermove', clear)
  }
  window.addEventListener('pointermove', clear)
}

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
  watchImages()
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

function watchImages(): void {
  for (const image of content.querySelectorAll('img')) {
    if (image.complete) {
      continue
    }
    image.addEventListener('load', () => {
      refreshTocLayout()
    }, { once: true })
  }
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
  tocTicks.replaceChildren()
  tocEntries = []

  const items = meta.toc.filter((item) => item.depth <= TOC_MAX_DEPTH)
  if (!meta.showToc || items.length < 2) {
    tocShell.hidden = true
    document.body.classList.remove('has-toc')
    return
  }

  tocShell.hidden = false
  document.body.classList.add('has-toc')

  let previousDepth = 0
  for (const item of items) {
    const link = document.createElement('a')
    link.className = `toc-link toc-level-${item.depth}`
    link.href = `#${item.slug}`
    link.textContent = item.text
    link.dataset.slug = item.slug
    link.addEventListener('click', (event) => {
      event.preventDefault()
      scrollToSlug(item.slug)
      link.blur()
      suppressUntilPointerLeaves()
    })
    toc.appendChild(link)

    const dot = document.createElement('span')
    dot.className = `toc-dot toc-level-${item.depth}`
    if (previousDepth > 0 && item.depth < previousDepth) {
      dot.classList.add('is-group-start')
    }
    dot.dataset.slug = item.slug
    dot.title = item.text
    dot.addEventListener('click', () => {
      scrollToSlug(item.slug)
      suppressUntilPointerLeaves()
    })
    tocTicks.appendChild(dot)

    tocEntries.push({
      slug: item.slug,
      depth: item.depth,
      tick: dot,
      link,
      heading: null
    })
    previousDepth = item.depth
  }

  tocShell.classList.remove('is-suppressed')
  tocShell.classList.remove('is-pinned')
  tocRail.setAttribute('aria-expanded', 'false')
  tocShell.style.setProperty('--toc-panel-top', '0px')
  requestAnimationFrame(() => {
    refreshTocLayout()
    positionPanel()
  })
}

/** Height the centred cluster may occupy: 60% of the viewport, with margins. */
function tocAvailableHeight(): number {
  return Math.max(
    150,
    Math.min(window.innerHeight * TOC_CLUSTER_MAX_RATIO, window.innerHeight - 150)
  )
}

/**
 * Rebuild the visible dot set and its rhythm. Called on render and resize so the
 * cluster always fits and stays centred, whatever the heading count or window.
 */
function refreshTocLayout(): void {
  if (tocShell.hidden || tocEntries.length === 0) {
    return
  }
  const available = tocAvailableHeight()
  applyTocCapacity(available)
  applyTocMetrics(available)
  updateTocState()
}

/**
 * Beyond what fits at a legible pitch, thin out the deepest levels first so the
 * cluster never turns into a wall of dots.
 */
function applyTocCapacity(available: number): void {
  const capacity = Math.max(4, Math.floor(available / TOC_MIN_PITCH))
  const visible = selectVisibleEntries(tocEntries, capacity)
  for (const entry of tocEntries) {
    const show = visible.has(entry)
    entry.tick.hidden = !show
    entry.link.hidden = !show
  }
}

function selectVisibleEntries(
  entries: TocEntry[],
  capacity: number
): Set<TocEntry> {
  if (entries.length <= capacity) {
    return new Set(entries)
  }
  const majors = entries.filter((entry) => entry.depth <= 2)
  if (majors.length >= capacity) {
    return spread(majors, capacity)
  }
  const minors = entries.filter((entry) => entry.depth > 2)
  const keptMinors = spread(minors, capacity - majors.length)
  return new Set(
    entries.filter((entry) => entry.depth <= 2 || keptMinors.has(entry))
  )
}

/** Evenly pick `count` items, always keeping the first and last. */
function spread<T>(list: T[], count: number): Set<T> {
  if (count <= 0) {
    return new Set()
  }
  if (list.length <= count) {
    return new Set(list)
  }
  const picked = new Set<T>()
  for (let index = 0; index < count; index += 1) {
    const position = count === 1
      ? 0
      : Math.round((index * (list.length - 1)) / (count - 1))
    picked.add(list[position])
  }
  return picked
}

/**
 * Compress spacing, then dot size, until the measured cluster fits. Measuring
 * after layout keeps the result correct across fonts and DPI scaling.
 */
function applyTocMetrics(available: number): void {
  const count = tocEntries.filter((entry) => !entry.tick.hidden).length
  let scale = count <= TOC_COMPRESS_FROM
    ? 1
    : Math.max(0.6, 1 - (count - TOC_COMPRESS_FROM) / (TOC_MAX_DOTS * 1.5))
  let gap = count <= TOC_COMPRESS_FROM ? Number.NaN : 4

  tocRail.style.setProperty('--dot-scale', String(scale))
  tocRail.style.removeProperty('--dot-gap')
  tocRail.style.removeProperty('--group-gap')

  for (let pass = 0; pass < 16 && clusterHeight() > available; pass += 1) {
    if (Number.isNaN(gap)) {
      gap = 4
    } else if (gap > 1) {
      gap = Math.max(1, gap - 0.6)
    } else {
      scale = Math.max(0.55, scale - 0.08)
      tocRail.style.setProperty('--dot-scale', String(scale))
    }
    tocRail.style.setProperty('--dot-gap', `${gap}px`)
    tocRail.style.setProperty('--group-gap', `${Math.max(2, gap * 1.8)}px`)
  }
}

function clusterHeight(): number {
  return tocTicks.getBoundingClientRect().height
}

function visibleTocEntries(): TocEntry[] {
  return tocEntries.filter((entry) => !entry.tick.hidden)
}

function scheduleTocUpdate(): void {
  if (tocFrame) {
    return
  }
  tocFrame = requestAnimationFrame(() => {
    tocFrame = 0
    updateTocState()
  })
}

function updateTocState(): void {
  if (tocShell.hidden) {
    return
  }
  const entries = visibleTocEntries()
  if (entries.length === 0) {
    return
  }

  const probe = window.scrollY + Math.min(window.innerHeight * 0.3, 220)
  let current = -1

  entries.forEach((entry, index) => {
    entry.heading ??= document.getElementById(entry.slug)
    if (!entry.heading) {
      return
    }
    const top = entry.heading.getBoundingClientRect().top + window.scrollY
    if (top <= probe) {
      current = index
    }
  })

  // Before any heading has crossed the probe, the first section is current.
  if (current < 0) {
    current = 0
  }

  for (const entry of tocEntries) {
    const index = entries.indexOf(entry)
    const active = index === current
    const passed = index !== -1 && index < current
    entry.tick.classList.toggle('is-current', active)
    entry.tick.classList.toggle('is-passed', passed)
    entry.link.classList.toggle('is-current', active)
    entry.link.classList.toggle('is-passed', passed)
  }

  updateSpineFill(entries[current])
}

/**
 * Fill the in-cluster hairline up to the active dot so progress stays readable
 * without stretching the skeleton down the whole page.
 */
function updateSpineFill(entry: TocEntry | undefined): void {
  if (!entry) {
    tocSpineFill.style.height = '0px'
    return
  }
  const ticksTop = tocTicks.getBoundingClientRect().top
  const dotBox = entry.tick.getBoundingClientRect()
  const center = dotBox.top - ticksTop + dotBox.height / 2
  tocSpineFill.style.height = `${Math.max(0, center)}px`
}

function scrollToSlug(slug: string): void {
  const heading = document.getElementById(slug)
  if (!heading) {
    return
  }
  heading.scrollIntoView({ behavior: 'smooth', block: 'start' })
  heading.classList.add('is-revealed')
  setTimeout(() => heading.classList.remove('is-revealed'), 1600)
  scheduleTocUpdate()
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
  scheduleTocUpdate()
}

function showError(message: ErrorMessage): void {
  content.replaceChildren()
  const error = document.createElement('div')
  error.className = 'error'
  error.textContent = message.message
  content.appendChild(error)
  tocShell.hidden = true
  document.body.classList.remove('has-toc')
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
