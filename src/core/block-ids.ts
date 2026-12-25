import type { Heading as MdastHeading, Paragraph, Root, Text } from 'mdast'
import { visit } from 'unist-util-visit'

export const BLOCK_ID_PATTERN = /(?:^|\s)\^([A-Za-z0-9][\w-]*)\s*$/

export interface BlockIdMatch {
  id: string
  /** Line the marker itself sits on (where the id is attached in source). */
  line: number
  /** First line of the owning block, used to find its rendered element. */
  startLine: number
}

/**
 * Strips Obsidian-style trailing `^id` markers from every paragraph and
 * heading (including those nested in lists and blockquotes) and records where
 * each id came from. Rendering applies the ids to elements after
 * sanitization; the index uses them as block anchors.
 */
export function extractBlockIds(tree: Root): BlockIdMatch[] {
  const matches: BlockIdMatch[] = []
  visit(tree, (node) => {
    if (node.type !== 'paragraph' && node.type !== 'heading') {
      return
    }
    const block = node as Paragraph | MdastHeading
    const children = block.children
    const last = children[children.length - 1]
    if (!last || last.type !== 'text') {
      return
    }
    const text = last as Text
    const match = BLOCK_ID_PATTERN.exec(text.value)
    const endLine = block.position?.end.line
    const startLine = block.position?.start.line
    if (!match?.[1] || endLine === undefined || startLine === undefined) {
      return
    }
    matches.push({ id: match[1], line: endLine, startLine })
    text.value = text.value.slice(0, match.index).trimEnd()
    if (!text.value) {
      children.pop()
    }
  })
  return matches
}
