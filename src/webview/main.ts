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
const TOC_MIN_PITCH = 13
const TOC_MIN_RHYTHM = 0.3
const TOC_MIN_SCALE = 0.7
const TOC_CLUSTER_MAX_RATIO = 0.6
const TOC_HOVER_GRACE_MS = 320
const TOC_SUPPRESS_MAX_MS = 1500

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
const tocPanel = byId<HTMLElement>('toc-panel')
const toc = byId<HTMLElement>('toc')
const backlinks = byId<HTMLElement>('backlinks')

// Double-clicking the note opens the text editor at that point, mirroring the
// "jump back to the source" affordance without any chrome.
content.addEventListener('dblclick', (event) => {
  const target = event.target
  if (!(target instanceof Element)) {
    return
  }
  if (target.closest('a, button, .backlinks')) {
    return
  }
  const line = sourceLineFor(target)
  if (line === undefined) {
    return
  }
  window.getSelection()?.removeAllRanges()
  vscode.postMessage({ type: 'openSource', line })
})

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

// The rail only indicates reading progress; the outline it reveals is the
// navigation surface, so the dots themselves stay inert. The outline is pinned
// to the cluster, so its position never follows the pointer.

tocRail.addEventListener('focus', () => {
  releaseTocSuppression()
})

/**
 * Keep the outline open while the pointer travels from the rail into the panel,
 * and close it with a short grace period so small excursions (diagonal moves,
 * overshooting a link) do not dismiss it mid-click.
 */
let tocCloseTimer: ReturnType<typeof setTimeout> | undefined
let tocSuppressTimer: ReturnType<typeof setTimeout> | undefined
const tocSuppressionMoves = new Set<(event: PointerEvent) => void>()

window.addEventListener('pointerover', (event) => {
  if (!isInsideToc(event.target)) {
    return
  }
  cancelTocClose()
  // Moving onto the skeleton is a deliberate reopen request, even right after
  // picking a section.
  if (isInsideTocRail(event.target)) {
    releaseTocSuppression()
  }
  tocShell.classList.add('is-open')
})

window.addEventListener('pointerout', (event) => {
  if (!isInsideToc(event.target)) {
    return
  }
  if (isInsideToc(event.relatedTarget)) {
    return
  }
  scheduleTocClose()
})

function isInsideToc(target: EventTarget | null): boolean {
  return target instanceof Node && tocShell.contains(target)
}

function isInsideTocRail(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('#toc-rail') !== null
}

function cancelTocClose(): void {
  if (tocCloseTimer) {
    clearTimeout(tocCloseTimer)
    tocCloseTimer = undefined
  }
}

function scheduleTocClose(): void {
  cancelTocClose()
  tocCloseTimer = setTimeout(() => {
    tocCloseTimer = undefined
    if (!tocShell.matches(':hover')) {
      tocShell.classList.remove('is-open')
    }
  }, TOC_HOVER_GRACE_MS)
}

/**
 * Pin the outline to the cluster: vertically centred on the skeleton, clamped to
 * the viewport, so it never jumps around while the pointer moves.
 */
function positionPanel(): void {
  const shellRect = tocShell.getBoundingClientRect()
  const panelHeight = tocPanel.offsetHeight
  if (panelHeight <= 0) {
    return
  }
  const margin = 12
  const centred = shellRect.top + shellRect.height / 2 - panelHeight / 2
  const maxTop = window.innerHeight - panelHeight - margin
  const top = Math.min(Math.max(margin, centred), Math.max(margin, maxTop))
  tocShell.style.setProperty('--toc-panel-top', `${top - shellRect.top}px`)
}

/**
 * After picking a section, keep the panel closed until the pointer leaves it,
 * so the collapsed hover state does not immediately reopen it.
 */
function suppressUntilPointerLeaves(): void {
  cancelTocClose()
  tocShell.classList.remove('is-open')
  tocShell.classList.add('is-suppressed')

  const onMove = (event: PointerEvent): void => {
    if (isInsidePanelBox(event)) {
      cancelTocClose()
      return
    }
    // Anywhere outside the panel's footprint means the user is done with this
    // selection, so future hovers may reopen normally.
    releaseTocSuppression()
  }
  window.addEventListener('pointermove', onMove)
  tocSuppressionMoves.add(onMove)

  // Safety net for users who never move the pointer again.
  tocSuppressTimer = setTimeout(releaseTocSuppression, TOC_SUPPRESS_MAX_MS)
}

function isInsidePanelBox(event: PointerEvent): boolean {
  const rect = tocPanel.getBoundingClientRect()
  return (
    event.clientX >= rect.left &&
    event.clientX <= rect.right &&
    event.clientY >= rect.top &&
    event.clientY <= rect.bottom
  )
}

function releaseTocSuppression(): void {
  if (tocSuppressTimer) {
    clearTimeout(tocSuppressTimer)
    tocSuppressTimer = undefined
  }
  for (const onMove of tocSuppressionMoves) {
    window.removeEventListener('pointermove', onMove)
  }
  tocSuppressionMoves.clear()
  tocShell.classList.remove('is-suppressed')
}

window.addEventListener('message', (event: MessageEvent<unknown>) => {
  const message = event.data
  if (!isRecord(message) || typeof message.type !== 'string') {
    return
  }
  if (message.type === 'requestSourceLine') {
    vscode.postMessage({ type: 'sourceLine', line: firstVisibleHeadingLine() })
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
      // Keyboard activation leaves no pointer to move away, so let blur close
      // the outline instead of waiting for a pointer exit.
      if (event.detail > 0) {
        suppressUntilPointerLeaves()
      }
    })
    toc.appendChild(link)

    const dot = document.createElement('span')
    dot.className = `toc-dot toc-level-${item.depth}`
    tocTicks.appendChild(dot)

    tocEntries.push({
      slug: item.slug,
      depth: item.depth,
      tick: dot,
      link,
      heading: null
    })
  }

  releaseTocSuppression()
  tocShell.classList.remove('is-open')
  cancelTocClose()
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
  positionPanel()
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
  let rhythm = 1
  let scale = 1

  tocRail.style.setProperty('--dot-rhythm', '1')
  tocRail.style.setProperty('--dot-scale', '1')

  // Tighten spacing first, then size, and stop as soon as the cluster fits.
  for (let pass = 0; pass < 24 && clusterHeight() > available; pass += 1) {
    if (rhythm > TOC_MIN_RHYTHM) {
      rhythm = Math.max(TOC_MIN_RHYTHM, rhythm - 0.08)
      tocRail.style.setProperty('--dot-rhythm', rhythm.toFixed(2))
    } else if (scale > TOC_MIN_SCALE) {
      scale = Math.max(TOC_MIN_SCALE, scale - 0.05)
      tocRail.style.setProperty('--dot-scale', scale.toFixed(2))
    } else {
      break
    }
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

  // Dots keep a single neutral look; only the current section is tinted.
  for (const entry of tocEntries) {
    const active = entries.indexOf(entry) === current
    entry.tick.classList.toggle('is-current', active)
    entry.link.classList.toggle('is-current', active)
  }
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

function sourceLineFor(element: Element): number | undefined {
  const block = element.closest<HTMLElement>('[data-line]')
  if (!block) {
    return undefined
  }
  const line = numberFromDataset(block.dataset.line)
  if (line !== undefined) {
    return line
  }
  const heading = element.closest<HTMLElement>('h1, h2, h3, h4, h5, h6')
  return heading ? numberFromDataset(heading.dataset.line) : undefined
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
