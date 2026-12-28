import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { EpubAdapter, PageInkRect, TextRange } from '../../../book3d/adapters/epub/epubAdapter'
import type { InkStyle } from '../../../book3d/core/inkMarks'
import type { EpubAnnotationStyle } from '../../../global'
import type { EpubDocumentTab } from '../../../store/useDocumentStore'
import { useUIStore } from '../../../store/useUIStore'
import type { BookSearch, BookSearchMatch } from '../BookSearchPanel'
import { cfiRangeForCompact, chapterTextIndex, compactRangeOfCfi, mapCompactRange, spinePositionOfCfi } from '../utils/epub3dPositions'
import { searchPattern } from '../utils/searchPattern'

const SEARCH_DELAY_MS = 250
const MAX_MATCHES = 2000
const CONTEXT = 28
/** Pages drawn ahead on both sides of the open ones: they get their marks ahead too. */
const PAGES_AHEAD = 3

interface Highlight { cfiRange: string; style: EpubAnnotationStyle }
interface Match extends BookSearchMatch { range: TextRange }

/**
 * Highlights and search on the 3D pages of an EPUB. Highlights are the ones of the 2D view: they
 * are kept as CFI ranges of the chapter's XHTML and found again in the 3D layout, and back.
 */
export function useEpub3dMarks({ tab, adapter, layoutVersion, leftPage, chapterLabelOf, repaint, reveal }: {
  tab: EpubDocumentTab
  adapter: EpubAdapter | null
  layoutVersion: number
  leftPage: number
  chapterLabelOf: (spineIndex: number) => string | null
  repaint: (pages: number[]) => void
  reveal: (page: number) => void
}) {
  const revealRef = useRef(reveal)
  revealRef.current = reveal
  const spineItems = useMemo(() => adapter?.getSpineItems() ?? [], [adapter])

  // ─── Highlights ───
  const [highlights, setHighlights] = useState<Highlight[]>([])
  useEffect(() => {
    let cancelled = false
    const load = () => {
      window.api.epub.listAnnotations({ documentId: tab.documentHash, fileName: tab.fileName })
        .then(records => { if (!cancelled) setHighlights(records.map(({ cfiRange, style }) => ({ cfiRange, style }))) })
        .catch(cause => console.error('[3D] Failed to read the highlights:', cause))
    }
    load()
    const unsubscribe = window.api.sync.onChanged(changes => { if (changes.annotations?.length) load() })
    return () => { cancelled = true; unsubscribe() }
  }, [tab.documentHash, tab.fileName])

  /** Which chapter a highlight is in, by the place its CFI names in the spine. */
  const spineOfPosition = useMemo(
    () => new Map(spineItems.map(item => [spinePositionOfCfi(`epubcfi(${item.cfiBase}!/4)`), item.spineIndex])),
    [spineItems]
  )
  /** The characters of the printed chapter under each highlight; another layout has the same ones. */
  const rangeCache = useMemo(() => new Map<string, TextRange | null>(), [adapter]) // eslint-disable-line react-hooks/exhaustive-deps
  const rangeOf = useCallback((cfiRange: string, spineIndex: number): TextRange | null => {
    const cached = rangeCache.get(cfiRange)
    if (cached !== undefined || !adapter) return cached ?? null
    const doc = adapter.getChapterDocument(spineIndex)
    const inDocument = doc && compactRangeOfCfi(doc, cfiRange)
    const printed = inDocument && mapCompactRange(chapterTextIndex(doc).text, adapter.getSpineTextIndex(spineIndex).text, ...inDocument)
    const range = printed ? { spineIndex, start: printed[0], end: printed[1] } : null
    if (!range) console.info('[3D] A highlight was not found in the 3D layout and is not shown:', cfiRange)
    rangeCache.set(cfiRange, range)
    return range
  }, [adapter, rangeCache])

  const addHighlight = useCallback((range: TextRange, text: string, style: EpubAnnotationStyle) => {
    const doc = adapter?.getChapterDocument(range.spineIndex)
    const item = spineItems[range.spineIndex]
    if (!adapter || !doc || !item) return
    const inDocument = mapCompactRange(adapter.getSpineTextIndex(range.spineIndex).text, chapterTextIndex(doc).text, range.start, range.end)
    const cfiRange = inDocument && cfiRangeForCompact(doc, ...inDocument, item.cfiBase)
    if (!cfiRange) { console.error('[3D] Could not place the highlight in the chapter.'); return }
    rangeCache.set(cfiRange, range)
    setHighlights(current => [...current.filter(highlight => highlight.cfiRange !== cfiRange), { cfiRange, style }])
    void window.api.epub.saveAnnotation({
      documentId: tab.documentHash, fileName: tab.fileName, filePath: tab.filePath, cfiRange, text, style,
      kind: style === 'red-underline' ? 'underline' : 'highlight', chapterHref: item.href, chapterLabel: chapterLabelOf(range.spineIndex)
    }).catch(cause => console.error('[3D] Failed to save the highlight:', cause))
  }, [adapter, chapterLabelOf, rangeCache, spineItems, tab.documentHash, tab.fileName, tab.filePath])

  const deleteHighlight = useCallback((cfiRange: string) => {
    setHighlights(current => current.filter(highlight => highlight.cfiRange !== cfiRange))
    void window.api.epub.deleteAnnotation({ documentId: tab.documentHash, cfiRange })
      .catch(cause => console.error('[3D] Failed to delete the highlight:', cause))
  }, [tab.documentHash])

  const highlightsIn = useCallback((spineIndex: number) => highlights.flatMap(highlight => {
    const range = spineOfPosition.get(spinePositionOfCfi(highlight.cfiRange)) === spineIndex ? rangeOf(highlight.cfiRange, spineIndex) : null
    return range ? [{ ...highlight, range }] : []
  }), [highlights, rangeOf, spineOfPosition])

  /** The highlight at a point of a page (logical page coordinates), the latest one on top. */
  const highlightAt = useCallback((pageIndex: number, x: number, y: number): { cfiRange: string; range: TextRange } | null => {
    if (!adapter) return null
    const isUnder = (range: TextRange) => adapter.getRangeRects(range.spineIndex, range.start, range.end).get(pageIndex)
      ?.some(rect => x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height)
    return highlightsIn(adapter.getPageSpine(pageIndex)).reverse().find(({ range }) => isUnder(range)) ?? null
  }, [adapter, highlightsIn])

  // ─── Search ───
  const { showSearch, setShowSearch } = useUIStore()
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<Match[] | null>(null)
  const [active, setActive] = useState(0)
  const leftPageRef = useRef(leftPage)
  leftPageRef.current = leftPage
  const lastQueryRef = useRef('')
  useEffect(() => {
    const pattern = searchPattern(query.normalize('NFC').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-'))
    if (!adapter || !showSearch || !pattern) { setMatches(null); lastQueryRef.current = ''; return }
    // The same search after a new layout: only the places are looked up again.
    const isNewQuery = lastQueryRef.current !== query
    if (isNewQuery) setMatches(null)
    let cancelled = false
    const timer = window.setTimeout(async () => {
      const found: Match[] = []
      const clean = (text: string) => text.replace(/\s+/g, ' ')
      const orders = new Map<number, number>()
      for (const { spineIndex } of spineItems) {
        // Reading a chapter for the first time takes a moment: the pages keep moving in between.
        await new Promise(resolve => window.setTimeout(resolve))
        if (cancelled) return
        const { text, offsets } = adapter.getSpineSearchText(spineIndex)
        for (const hit of text.matchAll(pattern)) {
          const last = hit.index + hit[0].length
          const range = { spineIndex, start: offsets[hit.index], end: offsets[last - 1] + 1 }
          const page = adapter.getPageForCompactOffset(spineIndex, range.start)
          const order = orders.get(page) ?? 0
          orders.set(page, order + 1)
          found.push({
            page, order, range, text: clean(hit[0]),
            before: clean(text.slice(Math.max(0, hit.index - CONTEXT), hit.index)), after: clean(text.slice(last, last + CONTEXT))
          })
          if (found.length >= MAX_MATCHES) break
        }
        if (found.length >= MAX_MATCHES) break
      }
      lastQueryRef.current = query
      setMatches(found)
      if (!isNewQuery) return
      const first = Math.max(0, found.findIndex(match => match.page >= leftPageRef.current))
      setActive(first)
      if (found[first]) revealRef.current(found[first].page)
    }, isNewQuery ? SEARCH_DELAY_MS : 0)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [adapter, layoutVersion, query, showSearch, spineItems])

  const goToMatch = useCallback((index: number) => {
    const match = matches?.[index]
    if (!match) return
    setActive(index)
    revealRef.current(match.page)
  }, [matches])
  const stepMatch = useCallback((step: 1 | -1) => {
    if (matches?.length) goToMatch((active + step + matches.length) % matches.length)
  }, [active, goToMatch, matches])
  const close = useCallback(() => setShowSearch(false), [setShowSearch])
  const search: BookSearch & { open: boolean } = { open: showSearch, query, setQuery, matches, active, stepMatch, goToMatch, close }

  // ─── Drawing ───
  /** What the pen is drawing now, before it is kept as a highlight. */
  const strokeRef = useRef<{ range: TextRange; style: EpubAnnotationStyle } | null>(null)
  const draw = useCallback(() => {
    if (!adapter) return
    const byPage = new Map<number, PageInkRect[]>()
    const add = ({ spineIndex, start, end }: TextRange, style: InkStyle) => {
      for (const [page, rects] of adapter.getRangeRects(spineIndex, start, end)) {
        byPage.set(page, [...(byPage.get(page) ?? []), ...rects.map(rect => ({ ...rect, style }))])
      }
    }
    const spines = new Set<number>()
    for (let page = leftPage - PAGES_AHEAD; page <= leftPage + 1 + PAGES_AHEAD; page++) spines.add(adapter.getPageSpine(page))
    for (const spine of spines) for (const { range, style } of highlightsIn(spine)) add(range, style)
    matches?.forEach((match, index) => { if (spines.has(match.range.spineIndex)) add(match.range, index === active ? 'active-match' : 'match') })
    if (strokeRef.current) add(strokeRef.current.range, strokeRef.current.style)
    const changed = adapter.setInk(byPage)
    if (changed.length) repaint(changed)
    // A new layout has dropped what was drawn before.
  }, [active, adapter, highlightsIn, layoutVersion, leftPage, matches, repaint]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(draw, [draw])

  const setStroke = useCallback((range: TextRange | null, style: EpubAnnotationStyle) => {
    strokeRef.current = range && { range, style }
    draw()
  }, [draw])

  return { addHighlight, deleteHighlight, highlightAt, setStroke, search }
}
