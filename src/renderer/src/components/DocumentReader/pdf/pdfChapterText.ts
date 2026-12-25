import { normalizeCoachText } from '../../../../../shared/coach'

/** Text as it is compared: without spaces, line breaks and hyphens, which a PDF puts where its lines end. */
export const compactPdfText = (text: string) => normalizeCoachText(text.normalize('NFKC')).replace(/[\s\u0000-\u001f\u007f\ufffe\uffff-]+/g, '')

/** A letter with its accents, or a Korean syllable stored as separate letters, is compared as one. */
const LETTERS = /[\u1100-\u115f][\u1160-\u11a7][\u11a8-\u11ff]?|\P{M}\p{M}*|\p{M}+/gu

/** Compact text, and where each of its characters begins and ends in the original. */
export interface CompactText { text: string; from: number[]; to: number[] }
export function compactIndex(source: string): CompactText {
  let text = ''
  const from: number[] = []
  const to: number[] = []
  for (const { 0: letter, index } of source.matchAll(LETTERS)) {
    const kept = compactPdfText(letter)
    text += kept
    for (let i = 0; i < kept.length; i++) { from.push(index); to.push(index + letter.length - 1) }
  }
  return { text, from, to }
}

const linesOf = (text: string) => text.split(/[\r\n]+/).filter(line => line.trim())
const edgesOf = (lines: string[]) => new Set([0, 1, lines.length - 2, lines.length - 1].filter(i => i >= 0 && i < lines.length))
const headKey = (line: string) => line.replace(/[\d\s]+/g, '')
/** A line at the top or bottom of this many pages is a running head. */
const RUNNING_PAGES = 3

/** One line of prose: words whole again, typographic ligatures (ﬁ) as letters. */
const prose = (lines: string[]) => lines.join('\n')
  .replace(/(\p{L})-\s*\n\s*(?=\p{Ll})/gu, '$1')
  .replace(/[\ufb00-\ufb06]/g, letter => letter.normalize('NFKC'))
  .normalize('NFC').replace(/[\s\u0000-\u001f]+/g, ' ').trim()

/** Compact characters [from, to) of one page (1-based). */
export interface PagePart { page: number; from: number; to: number; text: string }

/** A chapter's text for the coach, and where its words are on the pages. */
export class PdfChapterText {
  /** What the coach reads: page numbers and repeated running heads are left out. */
  readonly text: string
  private readonly pages: Array<CompactText & { source: string; prose: string; start: number }> = []
  private readonly compact: string

  constructor(readonly href: string, private readonly first: number, sources: string[]) {
    const counts = new Map<string, number>()
    const pageLines = sources.map(linesOf)
    for (const lines of pageLines) {
      for (const key of new Set([...edgesOf(lines)].map(i => headKey(lines[i])))) counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    const seen = new Set<string>()
    let start = 0
    pageLines.forEach((lines, page) => {
      const edges = edgesOf(lines)
      const kept = lines.filter((line, i) => {
        if (!edges.has(i)) return true
        const key = headKey(line)
        if (!key) return false // a page number
        // The first one stays: it is often the chapter's own title.
        const repeated = seen.has(key) && counts.get(key)! >= RUNNING_PAGES
        seen.add(key)
        return !repeated
      })
      const index = compactIndex(sources[page])
      this.pages.push({ ...index, source: sources[page], prose: prose(kept), start })
      start += index.text.length
    })
    this.compact = this.pages.map(page => page.text).join('')
    this.text = this.pages.map(page => page.prose).filter(Boolean).join('\n')
  }

  /** The prose of one page (1-based), as it is in `text`. */
  pageText(page: number): string {
    return this.pages[page - this.first]?.prose ?? ''
  }

  private find(quote: string, occurrence = 0): { start: number; end: number } | null {
    const needle = compactPdfText(quote)
    if (needle.length < 2) return null
    let start = this.compact.indexOf(needle)
    for (let n = occurrence; n > 0 && start >= 0; n--) {
      const next = this.compact.indexOf(needle, start + 1)
      if (next < 0) break
      start = next
    }
    return start < 0 ? null : { start, end: start + needle.length }
  }

  /** Where a quote is: its first place in the chapter, or the one with the given number. */
  locate(quote: string, occurrence?: number): PagePart[] {
    const found = this.find(quote, occurrence)
    if (!found) return []
    return this.pages.flatMap((page, i) => {
      const from = Math.max(0, found.start - page.start)
      const to = Math.min(page.text.length, found.end - page.start)
      return to > from ? [{ page: this.first + i, from, to, text: page.text.slice(from, to) }] : []
    })
  }

  /** Which match of the quote is the one that starts at a compact character of a page. */
  occurrenceAt(quote: string, page: number, offset: number): number {
    const needle = compactPdfText(quote)
    const at = (this.pages[page - this.first]?.start ?? 0) + offset
    let count = 0
    if (needle) for (let start = this.compact.indexOf(needle); start >= 0 && start < at; start = this.compact.indexOf(needle, start + 1)) count++
    return count
  }

  /** The text around a quote: a PDF does not say where its paragraphs begin. */
  passage(quote: string, occurrence?: number, reach = 600): string {
    const [part] = this.locate(quote, occurrence)
    if (!part) return ''
    const { source, from, to } = this.pages[part.page - this.first]
    const start = Math.max(0, from[part.from] - reach)
    const end = to[part.to - 1] + 1 + reach
    // Cut words at the ends are left out.
    return prose([source.slice(start, end).replace(start > 0 ? /^\S*\s+/ : '', '').replace(end < source.length ? /\s+\S*$/ : '', '')])
  }
}
