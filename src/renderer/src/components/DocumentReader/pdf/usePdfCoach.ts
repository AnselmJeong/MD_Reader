import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Rect } from '@embedpdf/models'
import type { CoachCard } from '../../../../../shared/coach'
import { pdfChapters, type PdfChapter } from '../../../../../shared/pdf-chapters'
import type { PdfDocumentTab } from '../../../store/useDocumentStore'
import { PREFETCH_CHAPTERS, PREFETCH_MIN_CHARS, useCoachCore, type UpcomingChapter } from '../hooks/useCoachCore'
import { useSelectionCard } from '../hooks/useSelectionCard'
import { compactIndex, PdfChapterText, type CompactText, type PagePart } from './pdfChapterText'
import { pdfTitle, type PdfOutlineItem } from './pdfOutline'
import type { PagePoint, PdfText, TextSpan } from './pdfText'
import type { PdfMark } from './usePdfMarks'

export interface PdfCoachMark extends PdfMark { cardId: string }
interface PlacedQuote { cardId: string; part: PagePart }
/** A page's compact text and the glyph each character of its text belongs to. */
interface PageGlyphs extends CompactText { glyphs: number[] }

const chapterAt = (chapters: PdfChapter[], page: number) => chapters.find(({ first, last }) => page >= first && page <= last)
const pagesOf = ({ first, last }: PdfChapter) => Array.from({ length: last - first + 1 }, (_, i) => first - 1 + i)
const HIT_MARGIN = 2

/**
 * Connects the reading coach to a PDF: chapters come from the outline, and cards are placed by
 * finding their words among the page's glyphs. The view draws `marksOn(page)` and reports the pointer.
 */
export function usePdfCoach(tab: PdfDocumentTab, text: PdfText | null, place: {
  /** null until it is read. */
  outline: PdfOutlineItem[] | null
  pageCount: number
  /** 1-based pages on screen. */
  visiblePages: number[]
  /** The screen box of some rectangles of a page (0-based). */
  boxOf: (page: number, rects: Rect[]) => DOMRect | null
}) {
  const { outline, pageCount, visiblePages } = place
  const documentId = tab.documentHash
  const bookTitle = pdfTitle(tab.fileName)
  const boxOfRef = useRef(place.boxOf)
  boxOfRef.current = place.boxOf

  // ─── Chapters and their text ───
  const chapters = useMemo(() => outline ? pdfChapters(outline, pageCount, bookTitle) : [], [bookTitle, outline, pageCount])
  const visibleKey = visiblePages.join(',')
  const open = useMemo(() => [...new Set(visibleKey.split(',').flatMap(page => chapterAt(chapters, Number(page)) ?? []))], [chapters, visibleKey])
  // Of two chapters on the open pages, the one that begins there is being read.
  const current = open[open.length - 1] ?? null

  const [texts, setTexts] = useState<Map<string, PdfChapterText>>(new Map())
  const readChapter = useCallback(async (chapter: PdfChapter) => new PdfChapterText(chapter.href, chapter.first, await text!.pageTexts(pagesOf(chapter))), [text])
  useEffect(() => { setTexts(new Map()) }, [text])
  useEffect(() => {
    if (!text) return
    let cancelled = false
    for (const chapter of open) {
      if (texts.has(chapter.href)) continue
      readChapter(chapter)
        .then(read => { if (!cancelled) setTexts(known => new Map(known).set(chapter.href, read)) })
        .catch(cause => { if (!cancelled) console.error('[Coach] Failed to read a chapter of the PDF:', cause) })
    }
    return () => { cancelled = true }
  }, [open, readChapter, text, texts])
  const currentText = current && texts.get(current.href)
  const visibleText = useMemo(() => visibleKey.split(',').map(Number)
    .map(page => texts.get(chapterAt(chapters, page)?.href ?? '')?.pageText(page)).filter(Boolean).join('\n'), [chapters, texts, visibleKey])

  const resolveCard = useCallback((card: CoachCard) => {
    for (const { href } of open) {
      if (card.at && card.at.href !== href) continue
      const paragraph = texts.get(href)?.passage(card.quote, card.at?.occurrence)
      if (paragraph) return { anchor: null, paragraph }
    }
    return { anchor: null, paragraph: '' }
  }, [open, texts])

  const loadUpcomingChapters = useCallback(async (href: string, max: number) => {
    const start = chapters.findIndex(chapter => chapter.href === href)
    const upcoming: UpcomingChapter[] = []
    if (start < 0) return upcoming
    let found = 0
    for (const chapter of chapters.slice(start + 1, start + 1 + max)) {
      const read = await readChapter(chapter)
      upcoming.push({ href: chapter.href, label: chapter.label, text: read.text })
      if (read.text.length >= PREFETCH_MIN_CHARS && ++found >= PREFETCH_CHAPTERS) break
    }
    return upcoming
  }, [chapters, readChapter])

  const extraChapters = useMemo(() => open.map(chapter => chapter.href), [open])
  const core = useCoachCore({
    documentId, bookTitle, chapterHref: current?.href ?? null, chapterLabel: current?.label ?? null, visibleText,
    currentLocation: `pdf:${visibleKey}`, chapterText: currentText?.text ?? '', extraChapters,
    atChapterEnd: current !== null && visiblePages.includes(current.last), resolveCard, loadUpcomingChapters
  })
  const { buildMarkEntries, hide, onMarkHover, showCard } = core

  // ─── Marks: the quotes of the cards to show, then the glyphs under them ───
  const [placed, setPlaced] = useState<PlacedQuote[]>([])
  useEffect(() => {
    const entries = buildMarkEntries(open.map(chapter => chapter.href))
    setPlaced(open.flatMap(({ href }) => (entries.get(href) ?? []).flatMap(({ cardId, quote, occurrence }) =>
      (texts.get(href)?.locate(quote, occurrence) ?? []).map(part => ({ cardId, part })))))
  }, [buildMarkEntries, open, texts])

  const [glyphs, setGlyphs] = useState<Map<number, PageGlyphs>>(new Map())
  const readGlyphs = useCallback(async (page: number): Promise<PageGlyphs> => {
    const chars = await text!.chars(page - 1)
    return { ...compactIndex(chars.text), glyphs: chars.indices }
  }, [text])
  useEffect(() => { setGlyphs(new Map()) }, [text])
  useEffect(() => {
    if (!text) return
    let cancelled = false
    // The pages around the open ones too: they are drawn before they are turned to.
    const near = Number(visibleKey.split(',')[0])
    for (const page of new Set(placed.map(item => item.part.page))) {
      if (Math.abs(page - near) > 4 || glyphs.has(page)) continue
      readGlyphs(page)
        .then(read => { if (!cancelled) setGlyphs(known => new Map(known).set(page, read)) })
        .catch(cause => { if (!cancelled) console.error('[Coach] Failed to place the cards of a page:', cause) })
    }
    return () => { cancelled = true }
  }, [glyphs, placed, readGlyphs, text, visibleKey])

  const marks = useMemo(() => {
    const byPage = new Map<number, PdfCoachMark[]>()
    for (const { cardId, part } of placed) {
      const page = glyphs.get(part.page)
      if (!page || !text) continue
      const from = page.text.startsWith(part.text, part.from) ? part.from : page.text.indexOf(part.text)
      if (from < 0) continue
      const index = part.page - 1
      const span = {
        start: { page: index, index: page.glyphs[page.from[from]] },
        end: { page: index, index: page.glyphs[page.to[from + part.text.length - 1]] }
      }
      byPage.set(index, [...(byPage.get(index) ?? []), ...text.rects(span, index).map(rect => ({ rect, style: 'coach' as const, cardId }))])
    }
    return byPage
  }, [glyphs, placed, text])
  const marksOn = useCallback((page: number) => marks.get(page) ?? [], [marks])

  const markAt = useCallback((point: PagePoint | null) => point && marksOn(point.page).find(({ rect: { origin, size } }) =>
    point.x >= origin.x - HIT_MARGIN && point.x <= origin.x + size.width + HIT_MARGIN && point.y >= origin.y - HIT_MARGIN && point.y <= origin.y + size.height + HIT_MARGIN), [marksOn])
  const hoveredId = useRef<string | null>(null)
  /** The pointer moved over the pages, or left them (null). True if it is on a card's words. */
  const hover = useCallback((point: PagePoint | null): boolean => {
    const mark = markAt(point)
    const id = mark ? mark.cardId : null
    if (id !== hoveredId.current) {
      hoveredId.current = id
      const rect = mark && point && boxOfRef.current(point.page, [mark.rect])
      onMarkHover(rect && id ? { cardId: id, rect } : null)
    }
    return id !== null
  }, [markAt, onMarkHover])

  // ─── A card about the selected text ───
  const { createCard, pendingCard, closePending } = useSelectionCard({
    documentId, bookTitle, chapterLabel: current?.label ?? null, currentLocation: `pdf:${visibleKey}`, showCard, hide
  })
  const createCardFromSelection = useCallback(async (selectedText: string, span: TextSpan, rect: DOMRect) => {
    const page = span.start.page + 1
    const chapter = chapterAt(chapters, page)
    if (!chapter || !current) return
    const request = { chapterHref: current.href, selectedText, rect }
    let position: { paragraph: string; at?: { href: string; occurrence: number } } = { paragraph: '' }
    try {
      const [read, on] = await Promise.all([texts.get(chapter.href) ?? readChapter(chapter), glyphs.get(page) ?? readGlyphs(page)])
      // Same 300-character cut as the card's quote, so the count matches what is marked later.
      const quote = selectedText.replace(/\s+/g, ' ').trim().slice(0, 300)
      const offset = on.from.findIndex(at => on.glyphs[at] >= span.start.index)
      const occurrence = read.occurrenceAt(quote, page, Math.max(0, offset))
      position = { paragraph: read.passage(quote, occurrence), at: { href: chapter.href, occurrence } }
    } catch (cause) { console.error('[Coach] Failed to place the selection:', cause) }
    await createCard({ ...request, ...position })
  }, [chapters, createCard, current, glyphs, readChapter, readGlyphs, texts])

  return {
    marksOn, markAt, hover, hide, createCardFromSelection, pendingCard, closePending, visibleText,
    atChapterEnd: current !== null && visiblePages.includes(current.last),
    /** The chapter has pages but no text to work from, as in a scanned book. */
    isTextless: Boolean(current && current.last > current.first && currentText && !currentText.text),
    hovered: core.hovered, cardRef: core.cardRef, hoverHandlers: core.hoverHandlers, recordMiss: core.recordMiss
  }
}
