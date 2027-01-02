import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Rect } from '@embedpdf/models'
import type { EpubAnnotationStyle } from '../../../global'
import type { PdfDocumentTab } from '../../../store/useDocumentStore'
import { useUIStore } from '../../../store/useUIStore'
import { isReaderInteractionBlocked } from '../../../lib/readerInteraction'
import { shouldApplyRedUnderlineShortcut } from '../utils/annotationShortcut'
import { parseSpan, PdfText, spanBetween, spanKey, spanPages, type PagePoint, type TextCaret, type TextMatch, type TextSpan } from './pdfText'
import type { OpenPdf } from './usePdfReading'

const SEARCH_DELAY_MS = 250

export type PdfMarkStyle = EpubAnnotationStyle | 'selection' | 'match' | 'active-match' | 'coach'
export interface PdfMark { rect: Rect; style: PdfMarkStyle }
interface Highlight { span: TextSpan; style: EpubAnnotationStyle }

/** How a view shows places on the pages. Pages are 0-based. */
export interface PdfPlaces {
  root: () => Element | null
  /** The screen box around some rectangles of a page, or null where they are not in view. */
  boxOf: (page: number, rects: Rect[]) => DOMRect | null
  /** Turn or scroll to a page, and to the rectangle on it if it is out of view. */
  reveal: (page: number, rect: Rect | null) => void
}

/**
 * Selecting, highlighting and searching text, the same in the 2D and the 3D view. The view turns
 * pointer events into page points, draws `marksOn(page)`, and says where a place is on screen.
 * `placeKey` changes when the pages under a selection are gone from view. With a pen in hand
 * (`penStyle`), what is dragged over is inked in whole words and kept at once, without the menu.
 */
export function usePdfMarks(tab: PdfDocumentTab, pdf: OpenPdf | null, currentPage: number, placeKey: string, places: PdfPlaces, penStyle: EpubAnnotationStyle | null = null) {
  const placesRef = useRef(places)
  placesRef.current = places
  const text = useMemo(() => pdf && new PdfText(pdf.engine, pdf.doc), [pdf])
  /** Counts what was read since: marks are drawn from it. */
  const [version, setVersion] = useState(0)
  const load = useCallback((page: number) => {
    void text?.load(page).then(() => setVersion(value => value + 1)).catch(cause => console.error('[PDF] Failed to read the text of a page:', cause))
  }, [text])

  // ─── Highlights: kept with the EPUB ones, a glyph range standing where those have a CFI ───
  const [highlights, setHighlights] = useState<Highlight[]>([])
  useEffect(() => {
    let cancelled = false
    window.api.epub.listAnnotations({ documentId: tab.documentHash, fileName: tab.fileName }).then(records => {
      if (cancelled) return
      setHighlights(records.flatMap(({ cfiRange, style }) => {
        const span = parseSpan(cfiRange)
        return span ? [{ span, style }] : []
      }))
    }).catch(cause => console.error('[PDF] Failed to read the highlights:', cause))
    return () => { cancelled = true }
  }, [tab.documentHash, tab.fileName])

  // ─── Selection ───
  const [span, setSpan] = useState<TextSpan | null>(null)
  const [selectedText, setSelectedText] = useState('')
  const [openHighlight, setOpenHighlight] = useState<TextSpan | null>(null)
  const anchorRef = useRef<TextCaret | null>(null)
  const spanRef = useRef<TextSpan | null>(null)

  const select = useCallback((next: TextSpan | null) => {
    if (next && spanRef.current && spanKey(next) === spanKey(spanRef.current)) return
    spanRef.current = next
    setSpan(next)
    setSelectedText('')
    setOpenHighlight(null)
  }, [])
  const clearSelection = useCallback(() => { anchorRef.current = null; select(null) }, [select])
  const isOnText = useCallback((point: PagePoint | null) => point !== null && text?.hit(point) != null, [text])

  const beginSelection = useCallback((point: PagePoint) => {
    clearSelection()
    anchorRef.current = text?.caret(point) ?? null
  }, [clearSelection, text])
  const extendSelection = useCallback((point: PagePoint) => {
    const caret = text?.caret(point)
    if (!caret || !anchorRef.current || !text) return
    const next = spanBetween(anchorRef.current, caret)
    if (!next || !penStyle) { select(next); return }
    const first = text.expand('word', next.start.page, next.start.index)
    const last = text.expand('word', next.end.page, next.end.index)
    select({ start: first?.start ?? next.start, end: last?.end ?? next.end })
  }, [penStyle, select, text])

  const addHighlight = useCallback((target: TextSpan, words: string, style: EpubAnnotationStyle) => {
    const cfiRange = spanKey(target)
    setHighlights(current => [...current.filter(item => spanKey(item.span) !== cfiRange), { span: target, style }])
    void window.api.epub.saveAnnotation({
      documentId: tab.documentHash, fileName: tab.fileName, filePath: tab.filePath, cfiRange, text: words, style,
      kind: style === 'red-underline' ? 'underline' : 'highlight'
    }).catch(cause => console.error('[PDF] Failed to save the highlight:', cause))
  }, [tab.documentHash, tab.fileName, tab.filePath])
  /** Released: read the words, which opens the menu (or, with the pen, keeps the highlight). */
  const finishSelection = useCallback(() => {
    anchorRef.current = null
    const finished = spanRef.current
    if (!finished || !text) return
    text.textOf(finished).then(words => {
      if (penStyle && words) addHighlight(finished, words, penStyle)
      if (spanRef.current !== finished) return
      if (words && !penStyle) setSelectedText(words)
      else select(null)
    }).catch(cause => { console.error('[PDF] Failed to read the selected text:', cause); if (spanRef.current === finished) select(null) })
  }, [addHighlight, penStyle, select, text])
  const selectUnit = useCallback((unit: 'word' | 'line', point: PagePoint) => {
    const index = text?.hit(point)
    if (index == null || !text) return
    select(text.expand(unit, point.page, index))
    finishSelection()
  }, [finishSelection, select, text])

  const highlightsAt = useCallback((point: PagePoint) => highlights.filter(item => text?.rects(item.span, point.page).some(({ origin, size }) =>
    point.x >= origin.x && point.x <= origin.x + size.width && point.y >= origin.y && point.y <= origin.y + size.height)), [highlights, text])

  /** A click: closes the selection, or opens the menu of the highlight under it. True if it did either. */
  const tap = useCallback((point: PagePoint | null): boolean => {
    const wasOpen = spanRef.current !== null || openHighlight !== null
    clearSelection()
    setOpenHighlight(null)
    const under = point && highlightsAt(point).at(-1)
    if (under) setOpenHighlight(under.span)
    else if (penStyle && point && !wasOpen) selectUnit('word', point)
    return wasOpen || Boolean(under) || penStyle !== null
  }, [clearSelection, highlightsAt, openHighlight, penStyle, selectUnit])

  useEffect(() => { clearSelection(); setOpenHighlight(null) }, [clearSelection, placeKey, text])

  const highlightSelection = useCallback((style: EpubAnnotationStyle) => {
    if (span && selectedText) addHighlight(span, selectedText, style)
  }, [addHighlight, selectedText, span])

  const removeHighlight = useCallback((target: TextSpan) => {
    const cfiRange = spanKey(target)
    setHighlights(current => current.filter(item => spanKey(item.span) !== cfiRange))
    setOpenHighlight(null)
    void window.api.epub.deleteAnnotation({ documentId: tab.documentHash, cfiRange })
      .catch(cause => console.error('[PDF] Failed to delete the highlight:', cause))
  }, [tab.documentHash])
  const deleteHighlight = useCallback(() => { if (openHighlight) removeHighlight(openHighlight) }, [openHighlight, removeHighlight])
  /** The eraser takes away every highlight it touches, whole. */
  const eraseAt = useCallback((points: PagePoint[]) => {
    clearSelection()
    setOpenHighlight(null)
    for (const item of new Set(points.flatMap(highlightsAt))) removeHighlight(item.span)
  }, [clearSelection, highlightsAt, removeHighlight])

  // ─── Search ───
  const { showSearch, setShowSearch } = useUIStore()
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<TextMatch[] | null>(null)
  const [active, setActive] = useState(0)
  const [spansByPage, setSpansByPage] = useState<Map<number, TextSpan[]>>(new Map())
  const pageRef = useRef(currentPage)
  pageRef.current = currentPage
  useEffect(() => {
    setMatches(null)
    setSpansByPage(new Map())
    if (!text || !showSearch || !query.trim()) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      text.search(query, () => cancelled).then(found => {
        if (cancelled || !found) return
        const fromHere = found.findIndex(match => match.page >= pageRef.current - 1)
        setActive(Math.max(0, fromHere))
        setMatches(found)
      }).catch(cause => { console.error('[PDF] Search failed:', cause); if (!cancelled) setMatches([]) })
    }, SEARCH_DELAY_MS)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [query, showSearch, text])

  const pagesWithMatches = useMemo(() => new Set(matches?.map(match => match.page)), [matches])
  const activeMatch = matches?.[active] ?? null
  const [requestedPages, setRequestedPages] = useState<number[]>([])
  useEffect(() => {
    if (!text) return
    let cancelled = false
    const wanted = new Set(requestedPages)
    if (activeMatch) wanted.add(activeMatch.page)
    for (const page of wanted) {
      if (!pagesWithMatches.has(page) || spansByPage.has(page)) continue
      text.matchSpans(query, page)
        .then(spans => { if (!cancelled) setSpansByPage(current => new Map(current).set(page, spans)) })
        .catch(cause => console.error('[PDF] Failed to locate the matches:', cause))
    }
    return () => { cancelled = true }
  }, [activeMatch, pagesWithMatches, query, requestedPages, spansByPage, text])

  // Go to the match as soon as its place is known, once for each match.
  const revealedRef = useRef<TextMatch | null>(null)
  useEffect(() => {
    if (!activeMatch || !text || revealedRef.current === activeMatch) return
    const spans = spansByPage.get(activeMatch.page)
    if (!spans) return
    revealedRef.current = activeMatch
    const found = spans[activeMatch.order]
    placesRef.current.reveal(activeMatch.page, (found && text.rects(found, activeMatch.page)[0]) ?? null)
  }, [activeMatch, spansByPage, text])

  const stepMatch = useCallback((step: 1 | -1) => {
    if (!matches?.length) return
    revealedRef.current = null
    setActive(current => (current + step + matches.length) % matches.length)
  }, [matches])
  const goToMatch = useCallback((index: number) => { revealedRef.current = null; setActive(index) }, [])
  const closeSearch = useCallback(() => setShowSearch(false), [setShowSearch])

  // ─── What to draw ───
  /** The view names the pages it draws, so that their text is read. */
  const watchPages = useCallback((pages: number[]) => {
    pages.forEach(load)
    setRequestedPages(pages)
  }, [load])

  const marksOn = useCallback((page: number): PdfMark[] => {
    if (!text) return []
    const marks: PdfMark[] = []
    const add = (target: TextSpan, style: PdfMarkStyle) => {
      if (page < target.start.page || page > target.end.page) return
      for (const rect of text.rects(target, page)) marks.push({ rect, style })
    }
    for (const item of highlights) add(item.span, item.style)
    spansByPage.get(page)?.forEach((target, order) => add(target, activeMatch?.page === page && activeMatch.order === order ? 'active-match' : 'match'))
    if (span) add(span, penStyle ?? 'selection')
    return marks
    // `version` stands for the pages read since.
  }, [activeMatch, highlights, penStyle, span, spansByPage, text, version]) // eslint-disable-line react-hooks/exhaustive-deps

  /** The screen box of a span, for its menu. */
  const boxOf = (target: TextSpan | null): DOMRect | null => {
    if (!target || !text) return null
    const boxes = spanPages(target).flatMap(page => placesRef.current.boxOf(page, text.rects(target, page)) ?? [])
    if (!boxes.length) return null
    const left = Math.min(...boxes.map(box => box.left))
    const top = Math.min(...boxes.map(box => box.top))
    return new DOMRect(left, top, Math.max(...boxes.map(box => box.right)) - left, Math.max(...boxes.map(box => box.bottom)) - top)
  }
  /** Redraws the menus after the pages moved under them. */
  const followPages = useCallback(() => { if (spanRef.current || openHighlight) setVersion(value => value + 1) }, [openHighlight])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isReaderInteractionBlocked(placesRef.current.root())) return
      if (event.key === 'Escape' && (span || openHighlight)) { event.preventDefault(); clearSelection(); setOpenHighlight(null) }
      else if (selectedText && shouldApplyRedUnderlineShortcut(event)) {
        event.preventDefault()
        highlightSelection('red-underline')
        clearSelection()
      }
    }
    const handleCopy = (event: ClipboardEvent) => {
      // The pages are pictures: the browser has nothing of its own to copy.
      const focused = document.activeElement
      if (!selectedText || window.getSelection()?.toString() || focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) return
      event.clipboardData?.setData('text/plain', selectedText)
      event.preventDefault()
    }
    window.addEventListener('keydown', handleKeyDown)
    document.addEventListener('copy', handleCopy)
    return () => { window.removeEventListener('keydown', handleKeyDown); document.removeEventListener('copy', handleCopy) }
  }, [clearSelection, highlightSelection, openHighlight, selectedText, span])

  return {
    text, span,
    marksOn, watchPages, followPages,
    isOnText, beginSelection, extendSelection, finishSelection, selectUnit, tap,
    clearSelection, highlightSelection, deleteHighlight, eraseAt, selectedText,
    selectionBox: selectedText ? boxOf(span) : null,
    highlightBox: boxOf(openHighlight),
    search: { open: showSearch, query, setQuery, matches, active, stepMatch, goToMatch, close: closeSearch }
  }
}

export type PdfMarks = ReturnType<typeof usePdfMarks>
