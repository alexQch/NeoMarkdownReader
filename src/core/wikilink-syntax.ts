import type {
  Code,
  Construct,
  Effects,
  Extension,
  State
} from 'micromark-util-types'

declare module 'micromark-util-types' {
  interface TokenTypeMap {
    wikilink: 'wikilink'
    wikilinkMarker: 'wikilinkMarker'
    wikilinkData: 'wikilinkData'
  }
}

const EXCLAMATION = 33
const LEFT_BRACKET = 91
const RIGHT_BRACKET = 93
const CARRIAGE_RETURN = 13
const LINE_FEED = 10

export interface WikiLinkData {
  embed: boolean
  target: string
  heading?: string
  blockId?: string
  alias?: string
  raw: string
  inner: string
  resolved?: string | null
  resolvedLine?: number
  ambiguous?: boolean
  candidates?: string[]
  [key: string]: unknown
}

const wikilinkConstruct: Construct = {
  name: 'wikilink',
  tokenize: tokenizeWikilink
}

export function wikilinkSyntax(): Extension {
  return {
    text: {
      [EXCLAMATION]: wikilinkConstruct,
      [LEFT_BRACKET]: wikilinkConstruct
    }
  }
}

function tokenizeWikilink(
  effects: Effects,
  ok: State,
  nok: State
): State {
  return start

  function start(code: Code): State | undefined {
    effects.enter('wikilink')
    effects.enter('wikilinkMarker')
    if (code === EXCLAMATION) {
      effects.consume(code)
      return afterBang
    }
    if (code === LEFT_BRACKET) {
      effects.consume(code)
      return afterFirstBracket
    }
    return nok(code)
  }

  function afterBang(code: Code): State | undefined {
    if (code === LEFT_BRACKET) {
      effects.consume(code)
      return afterFirstBracket
    }
    return nok(code)
  }

  function afterFirstBracket(code: Code): State | undefined {
    if (code === LEFT_BRACKET) {
      effects.consume(code)
      effects.exit('wikilinkMarker')
      return dataStart
    }
    return nok(code)
  }

  function dataStart(code: Code): State | undefined {
    if (
      code === null ||
      code === RIGHT_BRACKET ||
      code === CARRIAGE_RETURN ||
      code === LINE_FEED ||
      code < 0
    ) {
      return nok(code)
    }
    effects.enter('wikilinkData')
    return data(code)
  }

  function data(code: Code): State | undefined {
    if (code === null || code < 0 || code === CARRIAGE_RETURN || code === LINE_FEED) {
      return nok(code)
    }
    if (code === LEFT_BRACKET) {
      return nok(code)
    }
    if (code === RIGHT_BRACKET) {
      effects.exit('wikilinkData')
      effects.enter('wikilinkMarker')
      effects.consume(code)
      return closeSecondBracket
    }
    effects.consume(code)
    return data
  }

  function closeSecondBracket(code: Code): State | undefined {
    if (code === RIGHT_BRACKET) {
      effects.consume(code)
      effects.exit('wikilinkMarker')
      effects.exit('wikilink')
      return ok
    }
    return nok(code)
  }
}

export function parseWikiLinkContent(raw: string): WikiLinkData {
  const embed = raw.startsWith('!')
  const start = embed ? 3 : 2
  const inner = raw.slice(start, -2)
  const { left, alias } = splitAlias(inner)
  const hashIndex = left.indexOf('#')
  const target = (hashIndex === -1 ? left : left.slice(0, hashIndex)).trim()
  const fragment = hashIndex === -1 ? '' : left.slice(hashIndex + 1).trim()
  let heading: string | undefined
  let blockId: string | undefined
  if (fragment) {
    if (fragment.startsWith('^')) {
      blockId = fragment.slice(1).trim() || undefined
    } else {
      heading = fragment
    }
  }
  return {
    embed,
    target,
    heading,
    blockId,
    alias: alias || undefined,
    raw,
    inner
  }
}

function splitAlias(inner: string): { left: string; alias?: string } {
  for (let index = 0; index < inner.length; index += 1) {
    if (inner[index] === '|') {
      const escaped = inner[index - 1] === '\\'
      const left = escaped ? inner.slice(0, index - 1) : inner.slice(0, index)
      return {
        left: left.replace(/\\\|/g, '|'),
        alias: inner
          .slice(index + 1)
          .replace(/\\\|/g, '|')
          .trim()
      }
    }
  }
  return { left: inner.replace(/\\\|/g, '|') }
}

export function wikiLinkLabel(data: WikiLinkData): string {
  if (data.alias) {
    return data.alias
  }
  if (data.target) {
    return data.heading ? `${data.target} › ${data.heading}` : data.target
  }
  return data.heading ?? data.blockId ?? data.target
}
