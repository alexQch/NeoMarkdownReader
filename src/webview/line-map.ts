/** Pure source-line lookup helpers; kept DOM-free so they can be unit tested. */

export interface LineEntry<T> {
  line: number
  value: T
}

export interface BlockPosition {
  /** Viewport-relative top edge in pixels. */
  top: number
  /** Source line owned by the block. */
  line: number
}

/**
 * The entry with the greatest line that is still `<= line`, or `undefined`.
 * Later entries win ties, mirroring document order.
 */
export function closestAtOrBefore<T>(
  entries: LineEntry<T>[],
  line: number
): T | undefined {
  let closest: LineEntry<T> | undefined
  for (const entry of entries) {
    if (entry.line > line) {
      continue
    }
    if (!closest || entry.line >= closest.line) {
      closest = entry
    }
  }
  return closest?.value
}

/**
 * Source line of the first block whose top edge is at or below `threshold`;
 * falls back to the last block when every one is above it.
 */
export function firstVisibleLine(
  blocks: BlockPosition[],
  threshold = -1
): number | undefined {
  for (const block of blocks) {
    if (block.top >= threshold) {
      return block.line
    }
  }
  return blocks.length > 0 ? blocks[blocks.length - 1].line : undefined
}
