import { describe, expect, it } from 'vitest'
import { closestAtOrBefore, firstVisibleLine } from '../src/webview/line-map'
import {
  selectVisibleEntries,
  spread,
  tocAvailableHeight,
  tocCapacity
} from '../src/webview/toc-layout'

describe('toc-layout', () => {
  it('sizes the cluster to 60% of the viewport with a 150px minimum', () => {
    expect(tocAvailableHeight(1000)).toBe(600)
    expect(tocAvailableHeight(300)).toBe(150)
    expect(tocAvailableHeight(800)).toBe(480)
  })

  it('derives capacity from the available height and keeps a floor of 4', () => {
    expect(tocCapacity(300, 13)).toBe(23)
    expect(tocCapacity(20, 13)).toBe(4)
  })

  it('spreads picks evenly while keeping first and last', () => {
    const list = [1, 2, 3, 4, 5]
    expect(spread(list, 3)).toEqual(new Set([1, 3, 5]))
    expect(spread(list, 2)).toEqual(new Set([1, 5]))
    expect(spread(list, 0)).toEqual(new Set())
    expect(spread(list, 10)).toEqual(new Set(list))
    expect(spread(list, 1)).toEqual(new Set([1]))
  })

  it('keeps all majors and thins minors when over capacity', () => {
    const entries = [
      { depth: 1 },
      { depth: 2 },
      { depth: 3 },
      { depth: 3 },
      { depth: 3 },
      { depth: 3 }
    ]
    const visible = selectVisibleEntries(entries, 4)
    expect(visible.has(entries[0])).toBe(true)
    expect(visible.has(entries[1])).toBe(true)
    expect(visible.size).toBe(4)
    // First and last minor are kept for context.
    expect(visible.has(entries[2])).toBe(true)
    expect(visible.has(entries[5])).toBe(true)
  })

  it('thins majors evenly when they alone exceed capacity', () => {
    const entries = [
      { depth: 1 },
      { depth: 2 },
      { depth: 2 },
      { depth: 2 },
      { depth: 2 }
    ]
    const visible = selectVisibleEntries(entries, 3)
    expect(visible.size).toBe(3)
    expect(visible.has(entries[0])).toBe(true)
    expect(visible.has(entries[4])).toBe(true)
  })

  it('returns every entry when they all fit', () => {
    const entries = [{ depth: 1 }, { depth: 3 }]
    expect(selectVisibleEntries(entries, 10)).toEqual(new Set(entries))
  })
})

describe('line-map', () => {
  it('picks the closest entry at or before the line', () => {
    const entries = [
      { line: 1, value: 'a' },
      { line: 5, value: 'b' },
      { line: 9, value: 'c' }
    ]
    expect(closestAtOrBefore(entries, 6)).toBe('b')
    expect(closestAtOrBefore(entries, 5)).toBe('b')
    expect(closestAtOrBefore(entries, 0)).toBeUndefined()
    expect(closestAtOrBefore([], 4)).toBeUndefined()
  })

  it('prefers the later entry when lines tie', () => {
    const entries = [
      { line: 4, value: 'first' },
      { line: 4, value: 'second' }
    ]
    expect(closestAtOrBefore(entries, 4)).toBe('second')
  })

  it('reports the first block at or below the viewport threshold', () => {
    const blocks = [
      { top: -50, line: 1 },
      { top: -1, line: 4 },
      { top: 20, line: 9 }
    ]
    expect(firstVisibleLine(blocks)).toBe(4)
    expect(firstVisibleLine(blocks, 0)).toBe(9)
  })

  it('falls back to the last block when all are above the viewport', () => {
    expect(
      firstVisibleLine([
        { top: -80, line: 2 },
        { top: -10, line: 5 }
      ])
    ).toBe(5)
    expect(firstVisibleLine([])).toBeUndefined()
  })
})
