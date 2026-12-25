import type { PdfDocumentObject, PdfEngine, PdfPageGeometry, Position, Rect } from '@embedpdf/models'
import { expandToLineBoundary, expandToWordBoundary, glyphAt, rectsWithinSlice, sliceBounds, type SelectionRangeX } from '@embedpdf/plugin-selection'

/** A stretch of text: glyph indices on 0-based pages, both ends included. */
export type TextSpan = SelectionRangeX
/** A spot on a page (0-based), in the page's own units from its top left corner. */
export interface PagePoint extends Position { page: number }
export interface TextMatch {
  page: number
  /** Which of the page's matches this is. */
  order: number
  before: string
  text: string
  after: string
}

const PAGES_PER_READ = 20
/** Text read ahead for the coach: a few pages at a time, so that drawing pages does not wait long. */
const PAGES_PER_CHAPTER_READ = 4
/** More than any page holds: the engine stops at the page's last character. */
const WHOLE_PAGE = 100_000
const MAX_MATCHES = 2000
const CONTEXT = 28

const CJK = /[\u1100-\u11ff\u2e80-\u9fff\ua960-\ua97f\uac00-\ud7ff\uf900-\ufaff\uff00-\uffef]/
const escaped = (char: string) => char.replace(/[\\^$.*+?()[\]{}|/]/, '\\$&')

/**
 * The words as a PDF may have them: broken over two lines (Korean anywhere in a word, Latin at a
 * hyphen), and in Korean with or without the space.
 */
export function searchPattern(query: string): RegExp | null {
  const chars = [...query.normalize('NFC').trim().replace(/\s+/g, ' ')]
  if (!chars.length) return null
  let source = ''
  chars.forEach((char, i) => {
    if (char === ' ') return
    const previous = chars[i - 1]
    if (previous === ' ') source += CJK.test(char) && CJK.test(chars[i - 2]) ? '\\s*' : '\\s+'
    else if (previous) source += CJK.test(char) && CJK.test(previous) ? '(?:\\s*[\\r\\n]\\s*)?' : '(?:-?[\\r\\n]+)?'
    source += escaped(char)
  })
  return new RegExp(source, 'giu')
}

export const spanKey = ({ start, end }: TextSpan) => `pdf:${start.page + 1}:${start.index}-${end.page + 1}:${end.index}`

export function parseSpan(key: string): TextSpan | null {
  const parts = /^pdf:(\d+):(\d+)-(\d+):(-?\d+)$/.exec(key)?.slice(1).map(Number)
  return parts ? { start: { page: parts[0] - 1, index: parts[1] }, end: { page: parts[2] - 1, index: parts[3] } } : null
}

/** A place between glyphs: before the one with this index. */
export interface TextCaret { page: number; index: number }

export function spanBetween(a: TextCaret, b: TextCaret): TextSpan | null {
  const [start, end] = a.page < b.page || (a.page === b.page && a.index <= b.index) ? [a, b] : [b, a]
  if (start.page === end.page && start.index === end.index) return null
  return { start, end: { page: end.page, index: end.index - 1 } }
}

export const spanPages = ({ start, end }: TextSpan) => Array.from({ length: end.page - start.page + 1 }, (_, i) => start.page + i)

/**
 * Some fonts, often Korean ones that are not embedded, claim boxes almost three times as high as
 * their letters, which reach over the lines above and below. Those are cut to about the letters.
 */
function withLineBoxes(geometry: PdfPageGeometry): PdfPageGeometry {
  return {
    runs: geometry.runs.map(run => {
      const inked = run.glyphs.filter(glyph => glyph.flags !== 2 && glyph.tightY !== undefined && glyph.tightHeight)
      if (!inked.length) return run
      const top = Math.min(...inked.map(glyph => glyph.tightY!))
      const height = Math.max(...inked.map(glyph => glyph.tightY! + glyph.tightHeight!)) - top
      const isPunctuation = height < 0.6 * Math.max(...inked.map(glyph => glyph.width))
      if (isPunctuation || Math.max(...inked.map(glyph => glyph.height)) < 2.4 * height) return run
      const box = { y: top - height * 0.15, height: height * 1.3 }
      return { ...run, rect: { ...run.rect, ...box }, glyphs: run.glyphs.map(glyph => glyph.height > 0 ? { ...glyph, ...box } : glyph) }
    })
  }
}

/** The text of an open PDF and where it lies, read page by page as it is needed. */
export class PdfText {
  private readonly geometries = new Map<number, PdfPageGeometry>()
  private readonly loading = new Map<number, Promise<void>>()
  private readonly texts = new Map<number, string>()
  private readonly charTexts = new Map<number, Promise<{ text: string; indices: number[] }>>()

  constructor(private readonly engine: PdfEngine, private readonly doc: PdfDocumentObject) {}

  /** Reads where a page's glyphs lie; `hit` and `rects` answer for the page after that. */
  load(page: number): Promise<void> {
    const target = this.doc.pages[page]
    if (!target) return Promise.resolve()
    let task = this.loading.get(page)
    if (!task) {
      task = this.engine.getPageGeometry(this.doc, target).toPromise().then(geometry => { this.geometries.set(page, withLineBoxes(geometry)) })
      task.catch(() => this.loading.delete(page))
      this.loading.set(page, task)
    }
    return task
  }

  /** The glyph under a point; with `nearest`, the closest one when the point is beside the text. */
  hit({ page, x, y }: PagePoint, nearest = false): number | null {
    const geometry = this.geometries.get(page)
    if (!geometry) return null
    const index = glyphAt(geometry, { x, y }, nearest ? 0 : 0.6)
    if (index >= 0) return index
    if (!nearest) return null
    let best: number | null = null
    let distance = Infinity
    const gap = (value: number, from: number, size: number) => Math.max(from - value, value - from - size, 0)
    for (const run of geometry.runs) {
      run.glyphs.forEach((glyph, i) => {
        if (glyph.width <= 0 || glyph.height <= 0) return
        // The line counts for more than the place on it, as when dragging through a margin.
        const away = gap(y, glyph.y, glyph.height) * 8 + gap(x, glyph.x, glyph.width)
        if (away < distance) { distance = away; best = run.charStart + i }
      })
    }
    return best
  }

  /** The place between glyphs closest to a point, whichever way the text runs. */
  caret(point: PagePoint): TextCaret | null {
    const index = this.hit(point, true)
    if (index === null) return null
    const run = this.geometries.get(point.page)!.runs.find(({ charStart, glyphs }) => index >= charStart && index < charStart + glyphs.length)!
    const at = index - run.charStart
    const middle = (i: number) => ({ x: run.glyphs[i].x + run.glyphs[i].width / 2, y: run.glyphs[i].y + run.glyphs[i].height / 2 })
    const from = middle(Math.max(0, at - 1))
    const to = middle(Math.min(run.glyphs.length - 1, at + 1))
    const [dx, dy] = from.x === to.x && from.y === to.y ? [1, 0] : [to.x - from.x, to.y - from.y]
    const glyph = middle(at)
    return { page: point.page, index: index + ((point.x - glyph.x) * dx + (point.y - glyph.y) * dy > 0 ? 1 : 0) }
  }

  expand(unit: 'word' | 'line', page: number, index: number): TextSpan | null {
    const geometry = this.geometries.get(page)
    const range = geometry && (unit === 'word' ? expandToWordBoundary : expandToLineBoundary)(geometry, index)
    return range ? { start: { page, index: range.from }, end: { page, index: range.to } } : null
  }

  rects(span: TextSpan, page: number): Rect[] {
    const geometry = this.geometries.get(page)
    const bounds = geometry && sliceBounds(span, geometry, page)
    return bounds && bounds.to >= bounds.from ? rectsWithinSlice(geometry, bounds.from, bounds.to) : []
  }

  /** The span's words on one line, a word hyphenated over two lines made whole. */
  async textOf(span: TextSpan): Promise<string> {
    const pages = spanPages(span)
    await Promise.all(pages.map(page => this.load(page)))
    const slices = pages.flatMap(page => {
      const bounds = sliceBounds(span, this.geometries.get(page), page)
      return bounds && bounds.to >= bounds.from ? [{ pageIndex: page, charIndex: bounds.from, charCount: bounds.to - bounds.from + 1 }] : []
    })
    const texts = await this.engine.getTextSlices(this.doc, slices).toPromise()
    return texts.join(' ').replace(/\s+/g, ' ').trim()
  }

  private async readTexts(pages: number[]): Promise<void> {
    const missing = pages.filter(page => !this.texts.has(page))
    if (!missing.length) return
    const texts = await this.engine.getTextSlices(this.doc, missing.map(pageIndex => ({ pageIndex, charIndex: 0, charCount: WHOLE_PAGE }))).toPromise()
    missing.forEach((page, i) => this.texts.set(page, texts[i]))
  }

  /** The whole text of some pages, with their line breaks. */
  async pageTexts(pages: number[]): Promise<string[]> {
    for (let i = 0; i < pages.length; i += PAGES_PER_CHAPTER_READ) await this.readTexts(pages.slice(i, i + PAGES_PER_CHAPTER_READ))
    return pages.map(page => this.texts.get(page) ?? '')
  }

  /** Every place the query appears, in reading order; null if `isCancelled` said to stop. */
  async search(query: string, isCancelled: () => boolean): Promise<TextMatch[] | null> {
    const pattern = searchPattern(query)
    const matches: TextMatch[] = []
    if (!pattern) return matches
    for (let first = 0; first < this.doc.pageCount; first += PAGES_PER_READ) {
      const pages = Array.from({ length: Math.min(PAGES_PER_READ, this.doc.pageCount - first) }, (_, i) => first + i)
      await this.readTexts(pages)
      if (isCancelled()) return null
      const clean = (text: string) => text.replace(/\s+/g, ' ')
      for (const page of pages) {
        const text = this.texts.get(page)!
        let order = 0
        for (const found of text.matchAll(pattern)) {
          const end = found.index + found[0].length
          matches.push({
            page, order: order++, text: clean(found[0]),
            before: clean(text.slice(Math.max(0, found.index - CONTEXT), found.index)),
            after: clean(text.slice(end, end + CONTEXT))
          })
          if (matches.length >= MAX_MATCHES) return matches
        }
      }
    }
    return matches
  }

  /** A page's text, and which glyph each of its characters belongs to. */
  chars(page: number): Promise<{ text: string; indices: number[] }> {
    // Characters the engine leaves out of a page's text still count in its indices, so the
    // characters are read one by one to know which index each belongs to.
    let chars = this.charTexts.get(page)
    if (!chars) {
      chars = this.load(page).then(async () => {
        const count = Math.max(0, ...(this.geometries.get(page)?.runs ?? []).map(run => run.charStart + run.glyphs.length))
        const texts = await this.engine.getTextSlices(this.doc, Array.from({ length: count }, (_, charIndex) => ({ pageIndex: page, charIndex, charCount: 1 }))).toPromise()
        const indices: number[] = []
        texts.forEach((text, index) => { for (let i = 0; i < text.length; i++) indices.push(index) })
        return { text: texts.join(''), indices }
      })
      chars.catch(() => this.charTexts.delete(page))
      this.charTexts.set(page, chars)
    }
    return chars
  }

  /** The spans of a page's matches, by their `order`. */
  async matchSpans(query: string, page: number): Promise<TextSpan[]> {
    const pattern = searchPattern(query)
    if (!pattern) return []
    const { text, indices } = await this.chars(page)
    return [...text.matchAll(pattern)].map(found => ({
      start: { page, index: indices[found.index] },
      end: { page, index: indices[found.index + found[0].length - 1] }
    }))
  }
}
