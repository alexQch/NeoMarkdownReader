import { describe, expect, it } from 'vitest'
import {
  parseHostMessage,
  parseWebviewMessage,
  type RenderMessage
} from '../src/shared/protocol'

function renderMessage(): RenderMessage {
  return {
    type: 'render',
    html: '<p>Hi</p>',
    meta: {
      title: 'Title',
      path: 'notes/a.md',
      toc: [{ depth: 2, text: 'Section', slug: 'section' }],
      showToc: true,
      showBacklinks: true,
      backlinks: [
        {
          id: 'b.md',
          title: 'B',
          raw: '[[a]]',
          context: 'see [[a]]',
          line: 4
        }
      ],
      backlinksTotal: 1
    }
  }
}

describe('parseHostMessage', () => {
  it('accepts a well-formed render message', () => {
    const message = renderMessage()
    expect(parseHostMessage(message)).toEqual(message)
  })

  it('accepts a render message with empty toc text and no backlink line', () => {
    const message = renderMessage()
    message.meta.toc = [{ depth: 1, text: '', slug: 'x' }]
    delete message.meta.backlinks[0].line
    expect(parseHostMessage(message)).toBeDefined()
  })

  it('rejects render messages with malformed meta', () => {
    const message = renderMessage()
    const broken = {
      ...message,
      meta: { ...message.meta, toc: [{ depth: 'deep' }] }
    }
    expect(parseHostMessage(broken)).toBeUndefined()
    expect(
      parseHostMessage({ ...message, meta: { ...message.meta, showToc: 'yes' } })
    ).toBeUndefined()
    expect(parseHostMessage({ type: 'render', html: 42 })).toBeUndefined()
  })

  it('validates reveal and source-line requests', () => {
    expect(parseHostMessage({ type: 'reveal', heading: 'H', line: 3 })).toEqual({
      type: 'reveal',
      heading: 'H',
      blockId: undefined,
      line: 3
    })
    expect(parseHostMessage({ type: 'reveal', line: 'three' })).toBeUndefined()
    expect(
      parseHostMessage({ type: 'requestSourceLine', requestId: 7 })
    ).toEqual({ type: 'requestSourceLine', requestId: 7 })
    expect(parseHostMessage({ type: 'requestSourceLine' })).toBeUndefined()
    expect(parseHostMessage({ type: 'error', message: 'boom' })).toEqual({
      type: 'error',
      message: 'boom'
    })
  })

  it('ignores unknown message types and non-objects', () => {
    expect(parseHostMessage({ type: 'later' })).toBeUndefined()
    expect(parseHostMessage(null)).toBeUndefined()
    expect(parseHostMessage('render')).toBeUndefined()
  })
})

describe('parseWebviewMessage', () => {
  it('accepts a self-link with an empty target', () => {
    expect(
      parseWebviewMessage({ type: 'openLink', target: '', heading: 'Local' })
    ).toEqual({
      type: 'openLink',
      target: '',
      heading: 'Local',
      blockId: undefined
    })
  })

  it('validates source-line replies with their request id', () => {
    expect(
      parseWebviewMessage({ type: 'sourceLine', requestId: 2, line: 9 })
    ).toEqual({ type: 'sourceLine', requestId: 2, line: 9 })
    expect(parseWebviewMessage({ type: 'sourceLine', line: 9 })).toBeUndefined()
    expect(
      parseWebviewMessage({ type: 'sourceLine', requestId: 2, line: 'x' })
    ).toBeUndefined()
  })

  it('accepts ready, rendered, openHref and openNote messages', () => {
    expect(parseWebviewMessage({ type: 'ready' })).toEqual({ type: 'ready' })
    expect(
      parseWebviewMessage({ type: 'rendered', headings: 2, links: 1, title: 'T' })
    ).toEqual({ type: 'rendered', headings: 2, links: 1, title: 'T' })
    expect(parseWebviewMessage({ type: 'rendered', headings: 2 })).toBeUndefined()
    expect(
      parseWebviewMessage({ type: 'openHref', href: 'other.md' })
    ).toEqual({ type: 'openHref', href: 'other.md' })
    expect(
      parseWebviewMessage({ type: 'openNote', id: 'a.md', line: 3 })
    ).toEqual({ type: 'openNote', id: 'a.md', line: 3 })
    expect(parseWebviewMessage({ type: 'openNote' })).toBeUndefined()
  })
})
