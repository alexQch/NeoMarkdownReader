import { describe, expect, it } from 'vitest'
import {
  REVIEW_PROMPT_MIN_DAYS,
  REVIEW_PROMPT_MIN_READER_OPENS,
  recordReaderOpen
} from '../src/core/reviewPrompt'

const DAY_MS = 24 * 60 * 60 * 1000

describe('recordReaderOpen', () => {
  it('starts tracking from the first reader open without prompting', () => {
    const { state, shouldPrompt } = recordReaderOpen(undefined, 1000)
    expect(state).toEqual({ firstSeenAt: 1000, readerOpens: 1 })
    expect(shouldPrompt).toBe(false)
  })

  it('waits for both the open count and the minimum age', () => {
    let raw: unknown = undefined
    const start = 10_000
    let result = recordReaderOpen(raw, start)
    raw = result.state
    for (let index = 1; index < REVIEW_PROMPT_MIN_READER_OPENS; index += 1) {
      result = recordReaderOpen(raw, start + index * 1000)
      raw = result.state
    }
    const early = recordReaderOpen(raw, start + 6 * DAY_MS)
    expect(early.shouldPrompt).toBe(false)
    expect(early.state.readerOpens).toBe(REVIEW_PROMPT_MIN_READER_OPENS + 1)

    const ready = recordReaderOpen(
      result.state,
      start + REVIEW_PROMPT_MIN_DAYS * DAY_MS
    )
    expect(ready.shouldPrompt).toBe(true)
    expect(ready.state.readerOpens).toBe(REVIEW_PROMPT_MIN_READER_OPENS + 1)
  })

  it('prompts at most once', () => {
    let state: unknown = {
      firstSeenAt: 0,
      readerOpens: REVIEW_PROMPT_MIN_READER_OPENS - 1
    }
    const first = recordReaderOpen(
      state,
      REVIEW_PROMPT_MIN_DAYS * DAY_MS
    )
    expect(first.shouldPrompt).toBe(true)
    expect(first.state.promptedAt).toBe(REVIEW_PROMPT_MIN_DAYS * DAY_MS)

    const second = recordReaderOpen(
      first.state,
      REVIEW_PROMPT_MIN_DAYS * DAY_MS + DAY_MS
    )
    expect(second.shouldPrompt).toBe(false)
    expect(second.state.promptedAt).toBe(first.state.promptedAt)
  })

  it('ignores malformed persisted state', () => {
    const { state, shouldPrompt } = recordReaderOpen(
      { firstSeenAt: 'yesterday', readerOpens: 'many' },
      5000
    )
    expect(state).toEqual({ firstSeenAt: 5000, readerOpens: 1 })
    expect(shouldPrompt).toBe(false)
  })
})
