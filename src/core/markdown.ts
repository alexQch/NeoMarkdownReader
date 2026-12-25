import remarkFrontmatter from 'remark-frontmatter'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import remarkParse from 'remark-parse'
import { unified, type Processor } from 'unified'
import { remarkWikilink } from './wikilink-mdast'

/** A configured unified processor; tree types are handled by the callers. */
export type MarkdownProcessor = Processor<any, any, any, any, any>

export interface CoreMarkdownOptions {
  /** Enable `remark-math`. The note index leaves it off so heading text and
   * slugs stay literal; the reader renders math and needs it on. */
  math?: boolean
}

/**
 * Single definition of the Markdown dialect shared by the note index and the
 * reader, so syntax support cannot drift between the two parsers.
 */
export function createMarkdownProcessor(
  options: CoreMarkdownOptions = {}
): MarkdownProcessor {
  const processor: MarkdownProcessor = unified()
    .use(remarkParse)
    .use(remarkFrontmatter)
    .use(remarkGfm)
    .use(remarkWikilink)
  return options.math ? processor.use(remarkMath) : processor
}
