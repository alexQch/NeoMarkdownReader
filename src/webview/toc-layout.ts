/** Pure TOC layout math; kept DOM-free so it can be unit tested. */

export const TOC_MAX_DEPTH = 3
export const TOC_MIN_PITCH = 13
export const TOC_CLUSTER_MAX_RATIO = 0.6
export const TOC_MIN_VISIBLE_ENTRIES = 4
export const TOC_MIN_AVAILABLE_HEIGHT = 150

export interface TocEntryLike {
  depth: number
}

/** Height the centred cluster may occupy: 60% of the viewport, with margins. */
export function tocAvailableHeight(
  viewportHeight: number,
  maxRatio = TOC_CLUSTER_MAX_RATIO
): number {
  return Math.max(
    TOC_MIN_AVAILABLE_HEIGHT,
    Math.min(viewportHeight * maxRatio, viewportHeight - 150)
  )
}

export function tocCapacity(available: number, minPitch = TOC_MIN_PITCH): number {
  return Math.max(TOC_MIN_VISIBLE_ENTRIES, Math.floor(available / minPitch))
}

/**
 * Pick the entries to show for a capacity: keep all majors (depth <= 2) when
 * they fit, otherwise thin them evenly; spend any leftover capacity on evenly
 * spread minors.
 */
export function selectVisibleEntries<T extends TocEntryLike>(
  entries: T[],
  capacity: number
): Set<T> {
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
export function spread<T>(list: T[], count: number): Set<T> {
  if (count <= 0) {
    return new Set()
  }
  if (list.length <= count) {
    return new Set(list)
  }
  const picked = new Set<T>()
  for (let index = 0; index < count; index += 1) {
    const position =
      count === 1
        ? 0
        : Math.round((index * (list.length - 1)) / (count - 1))
    picked.add(list[position])
  }
  return picked
}
