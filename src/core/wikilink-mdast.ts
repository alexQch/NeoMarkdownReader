import type {
  CompileContext,
  Extension as FromMarkdownExtension
} from 'mdast-util-from-markdown'
import type { Node } from 'mdast'
import type { Processor } from 'unified'
import {
  parseWikiLinkContent,
  wikiLinkLabel,
  wikilinkSyntax,
  type WikiLinkData
} from './wikilink-syntax'

export type WikiLink = Node & {
  type: 'wikiLink'
  value: string
  data?: WikiLinkData
}

declare module 'mdast' {
  interface PhrasingContentMap {
    wikiLink: WikiLink
  }

  interface RootContentMap {
    wikiLink: WikiLink
  }
}

export function wikilinkFromMarkdown(): FromMarkdownExtension {
  return {
    enter: {
      wikilink(this: CompileContext, token) {
        this.enter(
          {
            type: 'wikiLink',
            value: '',
            data: { embed: false, target: '', raw: '', inner: '' }
          },
          token
        )
      }
    },
    exit: {
      wikilink(this: CompileContext, token) {
        const node = this.stack[this.stack.length - 1]
        if (node?.type === 'wikiLink') {
          const data = parseWikiLinkContent(this.sliceSerialize(token))
          node.data = data
          node.value = wikiLinkLabel(data)
        }
        this.exit(token)
      }
    }
  }
}

export function remarkWikilink(this: Processor): void {
  const data = this.data() as {
    micromarkExtensions?: unknown[]
    fromMarkdownExtensions?: unknown[]
  }
  const micromarkExtensions =
    data.micromarkExtensions ?? (data.micromarkExtensions = [])
  const fromMarkdownExtensions =
    data.fromMarkdownExtensions ?? (data.fromMarkdownExtensions = [])

  micromarkExtensions.push(wikilinkSyntax())
  fromMarkdownExtensions.push(wikilinkFromMarkdown())
}
