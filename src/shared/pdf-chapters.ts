// How a PDF is divided for the reading coach, which prepares its cards chapter by chapter.
// An EPUB comes in chapter files; a PDF only has pages and, often, an outline. (No runtime imports.)

/** Pages are 1-based; both ends belong to the chapter. */
export interface PdfChapter {
  /** Decks are stored under this, where an EPUB has the chapter's file name. */
  href: string
  label: string
  first: number
  last: number
}
interface OutlineEntry { label: string; page: number | null; depth: number }

/** Up to this many pages are one chapter: a paper is read as a whole, not by its short sections. */
const WHOLE_PAGES = 40
/** A long chapter is not cut into its sections if they are shorter than this on average. */
const MIN_SECTION_PAGES = 5
/** Without a usable outline the book is cut into runs of pages. */
const RUN_PAGES = 20

const chapter = (label: string, first: number, last: number): PdfChapter => ({ href: `pdf:${first}-${last}`, label, first, last })

function divide(entries: OutlineEntry[], label: string, first: number, last: number, isBook: boolean): PdfChapter[] {
  const whole = [chapter(label, first, last)]
  const pages = last - first + 1
  if (pages <= WHOLE_PAGES || !entries.length) return whole
  const level = Math.min(...entries.map(entry => entry.depth))
  // Of several entries on one page the last is the one being read.
  const heads = new Map(entries.filter(entry => entry.depth === level).map(entry => [entry.page!, entry]))
  if (!isBook && pages / heads.size < MIN_SECTION_PAGES) return whole
  const starts = [...heads.keys()]
  return [
    ...(starts[0] > first ? [chapter(label, first, starts[0] - 1)] : []),
    ...starts.flatMap((start, i) => {
      const end = i + 1 < starts.length ? starts[i + 1] - 1 : last
      return divide(entries.filter(entry => entry.depth > level && entry.page! >= start && entry.page! <= end), heads.get(start)!.label, start, end, false)
    })
  ]
}

/** The chapters of a PDF, in order and without gaps. */
export function pdfChapters(outline: OutlineEntry[], pageCount: number, title: string): PdfChapter[] {
  if (pageCount < 1) return []
  const entries = outline.filter(({ page }) => page !== null && page >= 1 && page <= pageCount).sort((a, b) => a.page! - b.page!)
  const chapters = divide(entries, title, 1, pageCount, true)
  if (chapters.length > 1 || pageCount <= WHOLE_PAGES) return chapters
  return Array.from({ length: Math.ceil(pageCount / RUN_PAGES) }, (_, i) => {
    const first = i * RUN_PAGES + 1
    const last = Math.min(pageCount, first + RUN_PAGES - 1)
    return chapter(`${first}–${last}쪽`, first, last)
  })
}
