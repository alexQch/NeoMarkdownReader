import GithubSlugger from 'github-slugger'
import type { Heading as MdastHeading, Paragraph, Root, Text, Yaml } from 'mdast'
import { toString } from 'mdast-util-to-string'
import remarkFrontmatter from 'remark-frontmatter'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'
import { parse as parseYaml } from 'yaml'
import { lineAt } from './paths'
import type { BlockRef, Heading, LinkRef, ParsedNote, TagRef } from './types'
import { remarkWikilink, type WikiLink } from './wikilink-mdast'

const TAG_PATTERN = /(^|[\s(])#([\p{L}\p{N}_/-]+)/gu
const BLOCK_PATTERN = /(?:^|\s)\^([A-Za-z0-9][\w-]*)\s*$/

const parser = unified()
  .use(remarkParse)
  .use(remarkFrontmatter)
  .use(remarkGfm)
  .use(remarkWikilink)

export function parseNote(markdown: string, fallbackTitle: string): ParsedNote {
  const tree = parser.parse(markdown) as Root
  const lines = markdown.split(/\r?\n/)
  const frontmatter = readFrontmatter(tree)
  const slugger = new GithubSlugger()
  const headings: Heading[] = []
  const blocks: BlockRef[] = []
  const tags: TagRef[] = []
  const links: LinkRef[] = []

  visit(tree, (node) => {
    switch (node.type) {
      case 'heading': {
        const heading = node as MdastHeading
        const text = toString(heading).trim()
        if (!text) {
          break
        }
        headings.push({
          text,
          slug: slugger.slug(text),
          level: heading.depth,
          line: heading.position?.start.line ?? 1
        })
        break
      }
      case 'wikiLink': {
        const wikiLink = node as WikiLink
        const data = wikiLink.data
        if (!data) {
          break
        }
        const line = wikiLink.position?.start.line ?? 1
        const startOffset = wikiLink.position?.start.offset ?? 0
        links.push({
          raw: data.raw,
          target: data.target,
          heading: data.heading,
          blockId: data.blockId,
          alias: data.alias,
          embed: data.embed,
          line,
          range: [
            startOffset,
            wikiLink.position?.end.offset ?? startOffset + data.raw.length
          ],
          context: lineAt(lines, line).slice(0, 200)
        })
        break
      }
      case 'text': {
        const text = node as Text
        scanTags(text.value, text.position?.start.line ?? 1, tags)
        break
      }
      case 'paragraph': {
        const paragraph = node as Paragraph
        const paragraphText = toString(paragraph)
        const match = BLOCK_PATTERN.exec(paragraphText)
        if (match?.[1]) {
          const offset = match.index ?? 0
          blocks.push({
            id: match[1],
            line:
              (paragraph.position?.start.line ?? 1) +
              countNewlines(paragraphText.slice(0, offset))
          })
        }
        break
      }
    }
  })

  for (const tag of toStringArray(frontmatter.tags)) {
    const name = normalizeTag(tag)
    if (isValidTag(name)) {
      tags.push({ name, line: 1 })
    }
  }

  const frontmatterTitle =
    typeof frontmatter.title === 'string' ? frontmatter.title.trim() : ''
  const firstH1 = headings.find((heading) => heading.level === 1)
  const aliases = [
    ...new Set(
      [...toStringArray(frontmatter.aliases), ...toStringArray(frontmatter.alias)]
        .map((alias) => alias.trim())
        .filter(Boolean)
    )
  ]

  return {
    title: frontmatterTitle || firstH1?.text || headings[0]?.text || fallbackTitle,
    aliases,
    headings,
    blocks,
    tags,
    links
  }
}

function readFrontmatter(tree: Root): Record<string, unknown> {
  let result: Record<string, unknown> = {}
  let found = false
  visit(tree, 'yaml', (node: Yaml) => {
    if (found) {
      return
    }
    found = true
    try {
      const value: unknown = parseYaml(node.value)
      if (isRecord(value)) {
        result = value
      }
    } catch {
      // Invalid YAML is treated as absent frontmatter.
    }
  })
  return result
}

function scanTags(value: string, startLine: number, tags: TagRef[]): void {
  for (const match of value.matchAll(TAG_PATTERN)) {
    const name = normalizeTag(match[2] ?? '')
    if (!isValidTag(name)) {
      continue
    }
    const leading = match[1] ?? ''
    const index = (match.index ?? 0) + leading.length
    tags.push({
      name,
      line: startLine + countNewlines(value.slice(0, index))
    })
  }
}

function normalizeTag(value: string): string {
  return value.trim().replace(/^#+/, '').replace(/\/+$/, '')
}

function isValidTag(name: string): boolean {
  return name.length > 0 && !/^\d+$/.test(name)
}

function toStringArray(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value]
  }
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string')
  }
  return []
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function countNewlines(value: string): number {
  let count = 0
  for (const character of value) {
    if (character === '\n') {
      count += 1
    }
  }
  return count
}
