export const REVIEW_URL =
  'https://marketplace.visualstudio.com/items?itemName=NeoMarkdownReader.neo-markdown-reader&ssr=false#review-details'

export const REVIEW_PROMPT_MIN_READER_OPENS = 5
export const REVIEW_PROMPT_MIN_DAYS = 7

const DAY_MS = 24 * 60 * 60 * 1000

export interface ReviewPromptState {
  firstSeenAt: number
  readerOpens: number
  promptedAt?: number
}

export function parseReviewPromptState(
  raw: unknown
): ReviewPromptState | undefined {
  if (typeof raw !== 'object' || raw === null) {
    return undefined
  }
  const value = raw as Record<string, unknown>
  if (
    typeof value.firstSeenAt !== 'number' ||
    !Number.isFinite(value.firstSeenAt) ||
    typeof value.readerOpens !== 'number' ||
    !Number.isFinite(value.readerOpens) ||
    value.readerOpens < 0
  ) {
    return undefined
  }
  const promptedAt =
    typeof value.promptedAt === 'number' && Number.isFinite(value.promptedAt)
      ? value.promptedAt
      : undefined
  return {
    firstSeenAt: value.firstSeenAt,
    readerOpens: Math.floor(value.readerOpens),
    ...(promptedAt !== undefined ? { promptedAt } : {})
  }
}

export function recordReaderOpen(
  raw: unknown,
  now: number
): { state: ReviewPromptState; shouldPrompt: boolean } {
  const parsed = parseReviewPromptState(raw)
  const state: ReviewPromptState = parsed
    ? { ...parsed, readerOpens: parsed.readerOpens + 1 }
    : { firstSeenAt: now, readerOpens: 1 }
  const shouldPrompt =
    state.promptedAt === undefined &&
    state.readerOpens >= REVIEW_PROMPT_MIN_READER_OPENS &&
    now - state.firstSeenAt >= REVIEW_PROMPT_MIN_DAYS * DAY_MS
  if (shouldPrompt) {
    state.promptedAt = now
  }
  return { state, shouldPrompt }
}
