import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isReaderInteractionBlocked } from '../../lib/readerInteraction'
import { normalizeCoachText, type CoachCard } from '../../../../shared/coach'
import { compactText, EpubAdapter, type TextCaret, type TextRange } from '../../book3d/adapters/epub/epubAdapter'
import { LOGICAL_PAGE_HEIGHT, LOGICAL_PAGE_WIDTH } from '../../book3d/adapters/epub/epubPaginator'
import { BookStage } from '../../book3d/stage/bookStage'
import { GestureController, type TextSelectionGesture } from '../../book3d/ui/gestureController'
import type { DisplaySettings, ThemeMode, TocItem, TypographySettings } from '../../book3d/types/book'
import type { EpubAnnotationStyle } from '../../global'
import { useDocumentStore, type EpubDocumentTab } from '../../store/useDocumentStore'
import { useSettingsStore } from '../../store/useSettingsStore'
import { useUIStore } from '../../store/useUIStore'
import { useCoachStore } from '../../store/useCoachStore'
import { ReadingPaneFooter, ReadingPaneHeader, ReadingSensesPanel } from './ReadingChrome'
import { CoachIntakeDialog } from './CoachIntakeDialog'
import { CoachHoverCard, CoachPendingCard } from './CoachCard'
import { CoachRail } from './CoachRail'
import { useCoachCore, type CoachHoverHit } from './hooks/useCoachCore'
import { useSelectionCard } from './hooks/useSelectionCard'
import { dressBook, isFirstOpening, openBook, useBookOpening3d } from './hooks/useBookOpening3d'
import { useEpub3dMarks } from './hooks/useEpub3dMarks'
import { AnnotationMenu } from './AnnotationMenu'
import { BookSearchPanel } from './BookSearchPanel'
import { PenControls, strokeSteps, usePen } from './PenControls'
import { TextSelectionMenu } from './TextSelectionMenu'
import { ImageDialog } from './EpubImageViewer'
import type { EpubImage } from './utils/epubImages'
import { coachQuoteBlock, selectionOccurrence } from './utils/epubCoachMarks'
import { sourceAnchor } from './utils/epubCommentaryAnchors'
import { cfiForCompactOffset, chapterTextIndex, compactOffsetOfCfi, mapCompactOffset } from './utils/epub3dPositions'
import { shouldApplyRedUnderlineShortcut } from './utils/annotationShortcut'
import { TocPanel } from './TocPanel'

// The 3D view is for relaxed reading: pages turn like a hardcover book and coach cards appear over
// it. Text can be selected (a drag that starts on the text) for Ask AI, a coach card, a highlight or
// a copy, marked with a highlighter pen, wiped clean with an eraser, and searched. Notes stay in 2D; switching keeps the
// reading position.

const DISPLAY: Omit<DisplaySettings, 'theme' | 'lampOn'> = {
  curvature: 0.65,
  shadowStrength: 0.55,
  bleedThrough: false,
  bleedStrength: 0.18,
  bindingColor: '#6a3326',
  showPerfHud: false
}

const SAVE_DELAY_MS = 500
const RELAYOUT_DELAY_MS = 120

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = window.atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes.buffer
}

function typographyFor(fontSize: number, lineHeight: number, fontFamily: string): TypographySettings {
  return {
    fontPreset: 'serif-classic',
    fontSizePx: fontSize,
    lineHeight,
    marginPreset: 'balanced',
    textAlign: 'justify',
    fontFamily: fontFamily || 'Newsreader'
  }
}

/**
 * Canvas layout measures text, so the faces it will draw with must be loaded before pages are cut.
 * Web fonts (Korean ones especially) come in unicode-range pieces that load only for the text asked.
 */
async function waitForFont(family: string, size: number, text = 'Aa가'): Promise<void> {
  if (!('fonts' in document)) return
  const timeout = new Promise<void>(resolve => window.setTimeout(resolve, 4000))
  const families = [family.replaceAll('"', ''), 'Noto Serif KR']
  const load = Promise.all(families.flatMap(name => ['400', '600', 'italic 400'].map(style =>
    document.fonts.load(`${style} ${size}px "${name}"`, text).catch(() => [])
  ))).then(() => document.fonts.ready).then(() => undefined).catch(() => undefined)
  await Promise.race([load, timeout])
}

/** The reader's selection, a browser-like blue. */
function selectionColor3D(theme: string): string {
  if (theme === 'dark') return '#5b8ff0'
  if (theme === 'sepia') return '#3a6cc0'
  return '#2f6fdc'
}

/** Same blue-teal family as the 2D coach marks, a little deeper: the dots are small on a tilted page. */
function coachMarkColor3D(theme: string): string {
  if (theme === 'dark') return 'oklch(0.8 0.13 215)'
  if (theme === 'sepia') return 'oklch(0.48 0.13 220)'
  return 'oklch(0.5 0.16 240)'
}

const chapterTextOf = (doc: Document | null) => doc?.body?.textContent?.replace(/[ \t]+/g, ' ') ?? ''

interface PageInfo {
  page: number
  total: number
  /** Chapters (spine items) on the two visible pages, left first. */
  spines: number[]
}

interface MarkHit { cardId: string; page: number; x: number; y: number; width: number; height: number }

/** A finished selection, with what the selection menu and a coach card need. */
interface Selection3D extends TextRange {
  text: string
  rect: DOMRect
  paragraph: string
  occurrence: number
}

const sameRange = (a: TextRange | null, b: TextRange | null) =>
  a === b || Boolean(a && b && a.spineIndex === b.spineIndex && a.start === b.start && a.end === b.end)

export function Epub3DView({ tab }: { tab: EpubDocumentTab }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<BookStage | null>(null)
  const adapterRef = useRef<EpubAdapter | null>(null)
  const initialPageRef = useRef<number | null>(null)
  const { theme, fontSize, lineHeight, readerFontFamily } = useSettingsStore()
  const { showToC, toggleToC, toggleFocusMode, focusMode, setShowSearch, setEpubViewMode } = useUIStore()
  const { updateEpubContent, updateEpubLocation } = useDocumentStore()
  const coachEnabled = useCoachStore(state => Boolean(state.preferences?.enabled))

  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')
  const [title, setTitle] = useState(tab.fileName.replace(/\.[^.]+$/, ''))
  const [toc, setToc] = useState<TocItem[]>([])
  const [info, setInfo] = useState<PageInfo>({ page: 0, total: 0, spines: [] })
  /** Bumped after every (re)layout: marks and texts are recomputed for the new pages. */
  const [layoutVersion, setLayoutVersion] = useState(0)
  const bookBuffer = useMemo(() => base64ToArrayBuffer(tab.epubBase64), [tab.epubBase64])

  const typographyRef = useRef(typographyFor(fontSize, lineHeight, readerFontFamily))
  typographyRef.current = typographyFor(fontSize, lineHeight, readerFontFamily)
  const themeRef = useRef<ThemeMode>(theme)
  themeRef.current = theme
  const lampOn = useUIStore(state => state.lampOn)

  const describePage = useCallback((page: number): PageInfo => {
    const adapter = adapterRef.current
    if (!adapter) return { page, total: 0, spines: [] }
    const left = page - (page % 2)
    const spines = [left, left + 1].map(index => adapter.getPageSpine(index)).filter(index => index >= 0)
    return { page, total: adapter.getPageCount(), spines: [...new Set(spines)] }
  }, [])

  // ─── Where to open: the 2D position (CFI) found again in the 3D layout ───
  const initialPage = useCallback((adapter: EpubAdapter): number => {
    const total = adapter.getPageCount()
    const spine = adapter.getSpineIndexForHref(tab.currentChapterHref)
    if (spine >= 0) {
      const doc = adapter.getChapterDocument(spine)
      const offset = doc && tab.currentLocation ? compactOffsetOfCfi(doc, tab.currentLocation) : null
      if (doc && offset != null) {
        const mapped = mapCompactOffset(chapterTextIndex(doc).text, adapter.getSpineTextIndex(spine).text, offset)
        return adapter.getPageForCompactOffset(spine, mapped)
      }
      return adapter.getPageIndexForSpine(spine)
    }
    const progress = tab.lastProgress ?? 0
    return Math.max(0, Math.min(total - 1, Math.round(progress * (total - 1))))
  }, [tab.currentChapterHref, tab.currentLocation, tab.lastProgress])

  // ─── Mount: stage, gestures, book ───
  const hoverHitRef = useRef<(clientX: number, clientY: number) => MarkHit | null>(() => null)
  const tapBlockedRef = useRef<(event: PointerEvent) => boolean>(() => false)
  const selectionGestureRef = useRef<TextSelectionGesture>({ canStart: () => false, update: () => {}, end: () => {} })
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let disposed = false
    setStatus('loading')
    const stage = new BookStage(host, { ...DISPLAY, theme: themeRef.current, lampOn: useUIStore.getState().lampOn }, {
      onPageChanged: (page) => { if (!disposed) setInfo(describePage(page)) },
      startClosed: isFirstOpening(tab.documentHash)
    })
    stageRef.current = stage
    const cover = dressBook(stage, { filePath: tab.filePath, title: tab.fileName.replace(/\.[^.]+$/, ''), cloth: DISPLAY.bindingColor })
    const gestures = new GestureController(stage, {
      isTapBlocked: (event) => tapBlockedRef.current(event),
      selection: {
        canStart: (event) => selectionGestureRef.current.canStart(event),
        update: (start, event) => selectionGestureRef.current.update(start, event),
        end: (event) => selectionGestureRef.current.end(event)
      }
    })
    const fitLayout = () => {
      const width = host.clientWidth
      const height = host.clientHeight
      if (width > 0 && height > 0) stage.setLayoutMode(width / height < 0.92 ? 'single' : 'spread')
      stage.handleResize()
    }
    const resizeObserver = new ResizeObserver(() => fitLayout())
    resizeObserver.observe(host)

    void (async () => {
      try {
        const typography = typographyRef.current
        await waitForFont(typography.fontFamily ?? 'Newsreader', typography.fontSizePx)
        const adapter = await EpubAdapter.fromBuffer(bookBuffer, typography)
        if (disposed) { adapter.dispose(); return }
        // Load the glyphs this book uses, then cut the pages again with true measurements.
        await waitForFont(typography.fontFamily ?? 'Newsreader', typography.fontSizePx, adapter.getDistinctCharacters())
        if (disposed) { adapter.dispose(); return }
        await adapter.relayout(typography, adapter.getAnchorForPage(0))
        adapterRef.current = adapter
        // For smoke tests: lets a test read the layout and draw pages without the 3D scene.
        ;(window as unknown as { __mdReader3dAdapter?: EpubAdapter }).__mdReader3dAdapter = adapter
        ;(window as unknown as { __mdReader3dStage?: BookStage }).__mdReader3dStage = stage
        setTitle(adapter.metadata.title || tab.fileName.replace(/\.[^.]+$/, ''))
        setToc([...adapter.metadata.toc])
        const page = initialPage(adapter)
        initialPageRef.current = page
        fitLayout()
        stage.setDocument(adapter, page)
        openBook(stage, tab.documentHash, cover)
        setInfo(describePage(stage.getCurrentPageIndex()))
        setLayoutVersion(version => version + 1)
        setStatus('ready')
      } catch (cause) {
        if (disposed) return
        console.error('[3D] Failed to open EPUB:', cause)
        setError(cause instanceof Error ? cause.message : String(cause))
        setStatus('error')
      }
    })()

    return () => {
      disposed = true
      resizeObserver.disconnect()
      gestures.dispose()
      stage.dispose()
      adapterRef.current?.dispose()
      adapterRef.current = null
      stageRef.current = null
    }
    // The book is opened once per tab; typography and theme changes are applied below.
  }, [bookBuffer]) // eslint-disable-line react-hooks/exhaustive-deps

  useBookOpening3d(() => stageRef.current, () => hostRef.current)

  // ─── Theme and typography ───
  useEffect(() => {
    stageRef.current?.applyDisplaySettings({ ...DISPLAY, theme, lampOn })
  }, [theme, lampOn])

  const typographyKey = `${fontSize}|${lineHeight}|${readerFontFamily}`
  const appliedTypography = useRef(typographyKey)
  useEffect(() => {
    if (status !== 'ready' || appliedTypography.current === typographyKey) return
    let cancelled = false
    const timer = window.setTimeout(async () => {
      const adapter = adapterRef.current
      const stage = stageRef.current
      if (!adapter || !stage) return
      const typography = typographyRef.current
      await waitForFont(typography.fontFamily ?? 'Newsreader', typography.fontSizePx, adapter.getDistinctCharacters())
      if (cancelled) return
      const anchor = adapter.getAnchorForPage(stage.getCurrentPageIndex())
      const page = await adapter.relayout(typography, anchor)
      if (cancelled) return
      appliedTypography.current = typographyKey
      stage.onDocumentRelayout(page)
      setToc([...adapter.metadata.toc])
      setLayoutVersion(version => version + 1)
    }, RELAYOUT_DELAY_MS)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [status, typographyKey])

  // ─── What is on screen ───
  const adapter = status === 'ready' ? adapterRef.current : null
  const spineItems = useMemo(() => adapter?.getSpineItems() ?? [], [adapter])
  const leftPage = info.page - (info.page % 2)
  const visiblePages = useMemo(() => [leftPage, leftPage + 1].filter(page => page < info.total), [leftPage, info.total])
  // The chapter being read is the left page's, unless a new chapter opens on the right page
  // (then the left page only holds the end of the previous one).
  const currentSpine = useMemo(() => {
    const last = info.spines[info.spines.length - 1]
    if (adapter && info.spines.length > 1 && adapter.getPageIndexForSpine(last) === leftPage + 1) return last
    return info.spines[0] ?? -1
  }, [adapter, info.spines, leftPage])
  const chapterHref = currentSpine >= 0 ? spineItems[currentSpine]?.href ?? null : null
  const chapterLabel = useMemo(() => {
    if (currentSpine < 0) return null
    return toc.find(item => item.spineIndex === currentSpine)?.label ?? spineItems[currentSpine]?.chapterTitle ?? null
  }, [currentSpine, spineItems, toc])
  const visibleText = useMemo(
    () => adapter ? visiblePages.map(page => adapter.getPageText(page)).join('\n\n') : '',
    [adapter, visiblePages, layoutVersion] // eslint-disable-line react-hooks/exhaustive-deps
  )
  const atChapterEnd = useMemo(() => {
    if (!adapter || currentSpine < 0) return false
    const range = adapter.getSpinePageRange(info.spines[info.spines.length - 1])
    return Boolean(range && visiblePages.includes(range[1]))
  }, [adapter, currentSpine, info.spines, visiblePages])
  const chapterDoc = useMemo(() => (adapter && currentSpine >= 0 ? adapter.getChapterDocument(currentSpine) : null), [adapter, currentSpine])
  const chapterText = useMemo(() => chapterTextOf(chapterDoc), [chapterDoc])
  const visibleHrefs = useMemo(() => info.spines.map(spine => spineItems[spine]?.href).filter((href): href is string => Boolean(href)), [info.spines, spineItems])
  const progress = info.total > 1 ? info.page / (info.total - 1) : 0
  const hasPreciseOnlyContent = useMemo(() => {
    if (!adapter) return false
    return info.spines.some(spine => Boolean(adapter.getChapterDocument(spine)?.querySelector('table')))
  }, [adapter, info.spines])

  // Keep the chat's view of "the text on screen" current, as 2D does.
  useEffect(() => {
    if (visibleText) updateEpubContent(tab.id, visibleText)
  }, [tab.id, updateEpubContent, visibleText])

  // ─── Saving the position (as a CFI 2D understands) ───
  useEffect(() => {
    const current = adapterRef.current
    if (!current || status !== 'ready' || currentSpine < 0) return
    // Opening 3D does not overwrite the exact 2D position: only an actual page turn does.
    if (initialPageRef.current != null && Math.floor(initialPageRef.current / 2) === Math.floor(info.page / 2)) return
    initialPageRef.current = null
    const timer = window.setTimeout(() => {
      const start = current.getCompactOffsetForPage(leftPage)
      const spine = start?.spineIndex ?? currentSpine
      const doc = current.getChapterDocument(spine)
      const item = spineItems[spine]
      if (!start || !doc || !item) return
      const docOffset = mapCompactOffset(current.getSpineTextIndex(spine).text, chapterTextIndex(doc).text, start.offset)
      const cfi = cfiForCompactOffset(doc, docOffset, item.cfiBase)
      const label = toc.find(entry => entry.spineIndex === spine)?.label ?? item.chapterTitle ?? null
      updateEpubLocation(tab.id, cfi, item.href, label, progress)
      if (!cfi) return
      void window.api.epub.saveProgress({
        documentId: tab.documentHash, fileName: tab.fileName, filePath: tab.filePath,
        cfi, chapterHref: item.href, chapterLabel: label, progress
      }).catch(cause => console.error('[3D] Failed to save reading progress:', cause))
    }, SAVE_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [currentSpine, info.page, leftPage, progress, spineItems, status, tab.documentHash, tab.fileName, tab.filePath, tab.id, toc, updateEpubLocation])

  // ─── Coach ───
  const resolveCard = useCallback((card: CoachCard) => {
    const current = adapterRef.current
    if (!current) return { anchor: null, paragraph: '' }
    for (const spine of info.spines) {
      const item = spineItems[spine]
      if (!item || (card.at && card.at.href !== item.href)) continue
      const doc = current.getChapterDocument(spine)
      const block = doc ? coachQuoteBlock(doc, card.quote, card.at?.occurrence) : null
      if (block) return { anchor: sourceAnchor(block, item.href), paragraph: normalizeCoachText(block.textContent ?? '').slice(0, 4000) }
    }
    return { anchor: null, paragraph: '' }
  }, [info.spines, spineItems])

  const loadUpcomingChapters = useCallback(async (href: string, max: number) => {
    const current = adapterRef.current
    const start = spineItems.findIndex(item => item.href === href)
    if (!current || start < 0) return []
    return spineItems.slice(start + 1, start + 1 + max).map((item, offset) => ({
      href: item.href,
      label: toc.find(entry => entry.spineIndex === start + 1 + offset)?.label ?? item.chapterTitle ?? null,
      text: chapterTextOf(current.getChapterDocument(start + 1 + offset))
    }))
  }, [spineItems, toc])

  const coach = useCoachCore({
    documentId: tab.documentHash, bookTitle: title, chapterHref, chapterLabel, visibleText,
    currentLocation: `3d:${leftPage}:${layoutVersion}`, chapterText, extraChapters: visibleHrefs, atChapterEnd, resolveCard, loadUpcomingChapters
  })
  const { buildMarkEntries, onMarkHover } = coach
  const selectionCard = useSelectionCard({
    documentId: tab.documentHash, bookTitle: title, chapterLabel, currentLocation: `3d:${leftPage}:${layoutVersion}`, showCard: coach.showCard, hide: coach.hide
  })

  // Pages whose textures need drawing again (marks or the selection changed). One redraw runs at a
  // time: two at once on the same page canvas would mix their pictures.
  const repaintRef = useRef({ running: false, pending: new Set<number>() })
  const repaint = useCallback((pages: number[]) => {
    const state = repaintRef.current
    for (const page of pages) state.pending.add(page)
    if (state.running) return
    const next = () => {
      const stage = stageRef.current
      const batch = [...state.pending]
      state.pending.clear()
      if (!stage || batch.length === 0) { state.running = false; return }
      state.running = true
      stage.repaintPages(batch).catch(cause => console.error('[3D] Failed to redraw pages:', cause)).finally(next)
    }
    next()
  }, [])

  // Underlines are drawn into the page textures of the chapters on screen.
  useEffect(() => {
    const current = adapterRef.current
    const stage = stageRef.current
    if (!current || !stage || status !== 'ready') return
    const entries = buildMarkEntries(visibleHrefs)
    const byPage = new Map<number, ReturnType<EpubAdapter['getMarksForPage']>>()
    let missing = 0
    let total = 0
    info.spines.forEach((spine) => {
      const href = spineItems[spine]?.href
      const list = href ? entries.get(href) ?? [] : []
      total += list.length
      const found = current.findQuoteMarks(spine, list)
      missing += found.missing
      for (const [page, rects] of found.byPage) byPage.set(page, [...(byPage.get(page) ?? []), ...rects])
    })
    if (missing > 0) console.info(`[Coach 3D] ${missing} of ${total} marked quotes were not found in the 3D layout and are not underlined.`)
    const changed = current.setMarks(byPage, coachMarkColor3D(theme))
    if (changed.length) repaint(changed)
  }, [buildMarkEntries, info.spines, layoutVersion, repaint, spineItems, status, theme, visibleHrefs])

  const labelOf = useCallback((spine: number) => toc.find(item => item.spineIndex === spine)?.label ?? spineItems[spine]?.chapterTitle ?? null, [spineItems, toc])
  const reveal = useCallback((page: number) => {
    const stage = stageRef.current
    if (!stage) return
    const current = stage.getCurrentPageIndex()
    const isVisible = stage.getLayoutMode() === 'single' ? page === current : Math.floor(page / 2) === Math.floor(current / 2)
    if (!isVisible) stage.goToPage(page, false)
  }, [])
  const { addHighlight, deleteHighlight, highlightsAt, setStroke, search } = useEpub3dMarks({
    tab, adapter, layoutVersion, leftPage, chapterLabelOf: labelOf, repaint, reveal
  })
  const pen = usePen(() => stageRef.current, status === 'ready')

  // ─── Selection: a drag that starts on the text selects it, as in 2D ───
  /** The caret under a screen point on the open pages (see `EpubAdapter.caretAt`). */
  const caretAt = useCallback((clientX: number, clientY: number, nearest: boolean): TextCaret | null => {
    const stage = stageRef.current
    const current = adapterRef.current
    if (!stage || !current) return null
    const pick = stage.pickPage(clientX, clientY)
    if (!pick) return null
    return current.caretAt(pick.pageIndex, pick.u * LOGICAL_PAGE_WIDTH, (1 - pick.v) * LOGICAL_PAGE_HEIGHT, nearest)
  }, [])

  const [selection, setSelection] = useState<Selection3D | null>(null)
  const selectionRef = useRef<Selection3D | null>(null)
  selectionRef.current = selection
  /** What is painted on the pages now (follows the drag before the selection is finished). */
  const paintedRef = useRef<TextRange | null>(null)
  const paintSelection = useCallback((range: TextRange | null) => {
    const current = adapterRef.current
    if (!current || sameRange(paintedRef.current, range)) return
    paintedRef.current = range
    const byPage = range ? current.getRangeRects(range.spineIndex, range.start, range.end) : new Map()
    const changed = current.setSelection(byPage, selectionColor3D(themeRef.current))
    if (changed.length) repaint(changed)
  }, [repaint])
  const clearSelection = useCallback(() => {
    paintSelection(null)
    setSelection(null)
  }, [paintSelection])

  /** Screen box around a range on the open pages, for the menu and the coach card. */
  const rangeClientRect = useCallback((range: TextRange): DOMRect | null => {
    const stage = stageRef.current
    const current = adapterRef.current
    if (!stage || !current) return null
    const points: Array<{ x: number; y: number }> = []
    for (const [page, rects] of current.getRangeRects(range.spineIndex, range.start, range.end)) {
      for (const rect of rects) {
        for (const [x, y] of [[rect.x, rect.y], [rect.x + rect.width, rect.y], [rect.x, rect.y + rect.height], [rect.x + rect.width, rect.y + rect.height]]) {
          const point = stage.pagePointToClient(page, x / LOGICAL_PAGE_WIDTH, 1 - y / LOGICAL_PAGE_HEIGHT)
          if (point) points.push(point)
        }
      }
    }
    if (!points.length) return null
    const left = Math.min(...points.map(point => point.x))
    const top = Math.min(...points.map(point => point.y))
    const right = Math.max(...points.map(point => point.x))
    const bottom = Math.max(...points.map(point => point.y))
    return new DOMRect(left, top, right - left, bottom - top)
  }, [])

  /**
   * The finished selection: its words as the chapter's own XHTML has them (so spacing is the
   * book's, and the card is placed the way 2D places it), or as printed if the two differ there.
   */
  const finishSelection = useCallback((range: TextRange): Selection3D | null => {
    const current = adapterRef.current
    const rect = rangeClientRect(range)
    if (!current || !rect || range.end <= range.start) return null
    const printed = current.getSpineTextIndex(range.spineIndex).text
    const needle = printed.slice(range.start, range.end)
    const doc = current.getChapterDocument(range.spineIndex)
    if (doc?.body) {
      const index = chapterTextIndex(doc)
      const start = mapCompactOffset(printed, index.text, range.start)
      const first = index.positions[start]
      const last = index.positions[start + needle.length - 1]
      if (first && last && index.text.slice(start, start + needle.length) === needle) {
        const domRange = doc.createRange()
        domRange.setStart(first.node, first.offset)
        domRange.setEnd(last.node, last.offset + 1)
        const text = domRange.toString().replace(/\s+/g, ' ').trim()
        // Same 300-character cut as the card's quote, so the count matches what is marked later.
        const { occurrence, block } = selectionOccurrence(doc, text.slice(0, 300), domRange)
        if (text) return { ...range, text, rect, paragraph: block?.textContent ?? current.getBlockTextAt(range.spineIndex, range.start), occurrence }
      }
    }
    const text = current.getSpineTextRange(range.spineIndex, range.start, range.end).replace(/[ \t]+/g, ' ').trim()
    if (!text) return null
    const quoteLength = compactText(text.replace(/\s+/g, ' ').slice(0, 300)).length
    return {
      ...range, text: text.replace(/\s+/g, ' '), rect,
      paragraph: current.getBlockTextAt(range.spineIndex, range.start),
      occurrence: current.occurrenceBefore(range.spineIndex, range.start, range.start + quoteLength)
    }
  }, [rangeClientRect])

  // The drag itself: the press point is the anchor, the pointer the other end. Only one chapter is
  // selected: past its end (or start) on the open pages, the selection stops there.
  const dragRef = useRef<{ anchor: TextCaret; range: TextRange | null; frame: number; last: PointerEvent | null } | null>(null)
  /** With the pen, a drag inks whole words and is kept when it is lifted, without the menu. */
  const paintDrag = (range: TextRange | null) => {
    if (pen.style) setStroke(range && wholeWords(range), pen.style)
    else paintSelection(range)
  }
  const wholeWords = (range: TextRange): TextRange => {
    const current = adapterRef.current
    const first = current?.wordAt(range.spineIndex, range.start)
    const last = current?.wordAt(range.spineIndex, range.end - 1)
    return { ...range, start: first?.start ?? range.start, end: last?.end ?? range.end }
  }
  const inkRange = (range: TextRange, style: EpubAnnotationStyle) => {
    const finished = finishSelection(range)
    if (finished) addHighlight(range, finished.text, style)
    setStroke(null, style)
  }
  const rangeTo = useCallback((anchor: TextCaret, clientX: number, clientY: number, previous: TextRange | null): TextRange | null => {
    const current = adapterRef.current
    const focus = caretAt(clientX, clientY, true)
    if (!current || !focus) return previous
    const offset = focus.spineIndex === anchor.spineIndex
      ? focus.offset
      : focus.spineIndex > anchor.spineIndex ? current.getSpineTextIndex(anchor.spineIndex).text.length : 0
    return { spineIndex: anchor.spineIndex, start: Math.min(anchor.offset, offset), end: Math.max(anchor.offset, offset) }
  }, [caretAt])

  const highlightsUnder = (point: { clientX: number; clientY: number }) => {
    const pick = stageRef.current?.pickPage(point.clientX, point.clientY)
    return pick ? highlightsAt(pick.pageIndex, pick.u * LOGICAL_PAGE_WIDTH, (1 - pick.v) * LOGICAL_PAGE_HEIGHT) : []
  }
  /** The eraser takes away every highlight it touches, whole. */
  const eraseAt = (points: Array<{ clientX: number; clientY: number }>) => {
    for (const cfiRange of new Set(points.flatMap(highlightsUnder).map(highlight => highlight.cfiRange))) deleteHighlight(cfiRange)
  }
  const erasedToRef = useRef<PointerEvent | null>(null)

  selectionGestureRef.current = {
    // The eraser wipes from anywhere on a page; other drags from beside the text turn it.
    canStart: (event) => status === 'ready' && (pen.tool === 'eraser'
      ? stageRef.current?.pickPage(event.clientX, event.clientY) != null
      : caretAt(event.clientX, event.clientY, false) != null),
    update: (start, event) => {
      if (pen.tool === 'eraser') {
        if (!erasedToRef.current) { setOpenHighlight(null); coach.hide() }
        const from = erasedToRef.current ?? start
        eraseAt([from, ...strokeSteps(from, event)])
        erasedToRef.current = event
        return
      }
      let drag = dragRef.current
      if (!drag) {
        const anchor = caretAt(start.clientX, start.clientY, true)
        if (!anchor) return
        drag = { anchor, range: null, frame: 0, last: null }
        dragRef.current = drag
        setSelection(null)
        setOpenHighlight(null)
        coach.hide()
      }
      drag.last = event
      if (drag.frame) return
      drag.frame = requestAnimationFrame(() => {
        const live = dragRef.current
        if (!live) return
        live.frame = 0
        if (!live.last) return
        live.range = rangeTo(live.anchor, live.last.clientX, live.last.clientY, live.range)
        paintDrag(live.range && live.range.end > live.range.start ? live.range : null)
      })
    },
    end: (event) => {
      erasedToRef.current = null
      const drag = dragRef.current
      dragRef.current = null
      if (!drag) return
      if (drag.frame) cancelAnimationFrame(drag.frame)
      const range = event ? rangeTo(drag.anchor, event.clientX, event.clientY, drag.range) : null
      if (pen.style) {
        if (range && range.end > range.start) inkRange(wholeWords(range), pen.style)
        else setStroke(null, pen.style)
        return
      }
      const finished = range && range.end > range.start ? finishSelection(range) : null
      paintSelection(finished)
      setSelection(finished)
    }
  }

  // A figure on the open pages, under a client point: tapped, it opens enlarged as in 2D.
  const imageAt = useCallback((clientX: number, clientY: number): EpubImage | null => {
    const stage = stageRef.current
    const current = adapterRef.current
    const host = hostRef.current
    if (!stage || !current || !host) return null
    const pick = stage.pickPage(clientX, clientY)
    if (!pick) return null
    const hit = current.getImageAt(pick.pageIndex, pick.u * LOGICAL_PAGE_WIDTH, (1 - pick.v) * LOGICAL_PAGE_HEIGHT)
    const src = hit ? current.getImageUrl(hit.imagePath) : null
    if (!hit || !src) return null
    return { src, label: (hit.caption || '그림').replace(/\s+/g, ' ').trim(), trigger: host }
  }, [])
  const [zoomedImage, setZoomedImage] = useState<EpubImage | null>(null)
  const closeZoomedImage = useCallback(() => setZoomedImage(null), [])

  const [openHighlight, setOpenHighlight] = useState<{ cfiRange: string; rect: DOMRect } | null>(null)
  const openHighlightRef = useRef(openHighlight)
  openHighlightRef.current = openHighlight

  // A tap with text selected only clears the selection; a tap on an underline opens its card, one
  // on a highlight its menu; a tap on a figure opens it enlarged. With the pen in hand a tap marks
  // a word, with the eraser it takes a highlight away. Anywhere else on the pages, a tap turns the page.
  tapBlockedRef.current = (event) => {
    if (pen.tool === 'eraser') {
      setOpenHighlight(null)
      eraseAt([event])
      return true
    }
    if (selectionRef.current || paintedRef.current || openHighlightRef.current) {
      clearSelection()
      setOpenHighlight(null)
      return true
    }
    if (pen.style || hoverHitRef.current(event.clientX, event.clientY) == null) {
      const highlight = highlightsUnder(event)[0]
      const rect = highlight && rangeClientRect(highlight.range)
      if (rect) {
        coach.hide()
        setOpenHighlight({ cfiRange: highlight.cfiRange, rect })
        return true
      }
    }
    if (pen.style) {
      const caret = caretAt(event.clientX, event.clientY, false)
      const word = caret && adapterRef.current?.wordAt(caret.spineIndex, caret.offset, true)
      if (word) inkRange(word, pen.style)
      return true
    }
    if (hoverHitRef.current(event.clientX, event.clientY) != null) return true
    const image = imageAt(event.clientX, event.clientY)
    if (image) {
      coach.hide()
      setZoomedImage(image)
      return true
    }
    return false
  }

  // The selection belongs to the pages it was made on: turning, relayout and theme changes drop it.
  // (A relayout also clears what the adapter had painted.)
  useEffect(() => { paintedRef.current = null; setSelection(null) }, [layoutVersion])
  useEffect(() => { setOpenHighlight(null) }, [info.page, layoutVersion])
  useEffect(() => { clearSelection() }, [info.page, pen.tool, theme]) // eslint-disable-line react-hooks/exhaustive-deps

  // A press anywhere else (the chat, the toolbar) closes the menu, as in 2D.
  useEffect(() => {
    if (!selection && !openHighlight) return
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('[data-selection-menu="true"]') || target === stageRef.current?.getDomElement()) return
      clearSelection()
      setOpenHighlight(null)
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    return () => document.removeEventListener('pointerdown', handlePointerDown, true)
  }, [clearSelection, openHighlight, selection])

  // Hover: the pointer is raycast onto the open pages and compared with the underlines.
  const markAt = useCallback((clientX: number, clientY: number): MarkHit | null => {
    const stage = stageRef.current
    const current = adapterRef.current
    if (!stage || !current) return null
    const pick = stage.pickPage(clientX, clientY)
    if (!pick) return null
    const x = pick.u * LOGICAL_PAGE_WIDTH
    const y = (1 - pick.v) * LOGICAL_PAGE_HEIGHT
    const mark = current.getMarksForPage(pick.pageIndex).find(rect => x >= rect.x - 1 && x <= rect.x + rect.width + 1 && y >= rect.y - 2 && y <= rect.y + rect.height + 4)
    return mark ? { cardId: mark.cardId, page: pick.pageIndex, x: mark.x, y: mark.y, width: mark.width, height: mark.height } : null
  }, [])
  hoverHitRef.current = markAt

  useEffect(() => {
    const host = hostRef.current
    if (!host || status !== 'ready') return
    let frame = 0
    let last: PointerEvent | null = null
    let current: string | null = null
    const report = (hit: CoachHoverHit | null) => onMarkHover(hit)
    const check = () => {
      frame = 0
      const event = last
      const stage = stageRef.current
      if (!event || !stage || event.buttons !== 0) return
      const hit = markAt(event.clientX, event.clientY)
      host.style.cursor = hit ? 'help' : caretAt(event.clientX, event.clientY, false) ? 'text' : imageAt(event.clientX, event.clientY) ? 'zoom-in' : ''
      if (!hit) {
        if (current !== null) { current = null; report(null) }
        return
      }
      if (current === hit.cardId) return
      current = hit.cardId
      const corners = [
        stage.pagePointToClient(hit.page, hit.x / LOGICAL_PAGE_WIDTH, 1 - hit.y / LOGICAL_PAGE_HEIGHT),
        stage.pagePointToClient(hit.page, (hit.x + hit.width) / LOGICAL_PAGE_WIDTH, 1 - hit.y / LOGICAL_PAGE_HEIGHT),
        stage.pagePointToClient(hit.page, hit.x / LOGICAL_PAGE_WIDTH, 1 - (hit.y + hit.height) / LOGICAL_PAGE_HEIGHT),
        stage.pagePointToClient(hit.page, (hit.x + hit.width) / LOGICAL_PAGE_WIDTH, 1 - (hit.y + hit.height) / LOGICAL_PAGE_HEIGHT)
      ].filter((point): point is { x: number; y: number } => point != null)
      if (!corners.length) return
      const left = Math.min(...corners.map(point => point.x))
      const top = Math.min(...corners.map(point => point.y))
      const right = Math.max(...corners.map(point => point.x))
      const bottom = Math.max(...corners.map(point => point.y))
      report({ cardId: hit.cardId, rect: new DOMRect(left, top, right - left, bottom - top) })
    }
    const move = (event: PointerEvent) => { last = event; if (!frame) frame = requestAnimationFrame(check) }
    const leave = () => {
      host.style.cursor = ''
      if (current !== null) { current = null; report(null) }
    }
    host.addEventListener('pointermove', move)
    host.addEventListener('pointerleave', leave)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      host.removeEventListener('pointermove', move)
      host.removeEventListener('pointerleave', leave)
    }
  }, [caretAt, imageAt, markAt, onMarkHover, status])

  // ─── Keys ───
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isReaderInteractionBlocked(hostRef.current)) return
      const target = event.target as HTMLElement | null
      if (event.defaultPrevented || target?.closest('input, textarea, select, [contenteditable="true"], [data-commentary-ui]')) return
      const stage = stageRef.current
      if (!stage) return
      const selected = selectionRef.current
      if ((selected || openHighlightRef.current) && event.key === 'Escape') {
        event.preventDefault()
        clearSelection()
        setOpenHighlight(null)
        return
      }
      if (selected && shouldApplyRedUnderlineShortcut(event)) {
        event.preventDefault()
        addHighlight(selected, selected.text, 'red-underline')
        clearSelection()
        return
      }
      if (selected && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'c' && !window.getSelection()?.toString()) {
        event.preventDefault()
        void navigator.clipboard.writeText(selected.text).catch(cause => console.error('[3D] Failed to copy selection:', cause))
        return
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setShowSearch(true)
        return
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (target?.closest('button, a, [role="button"], [role="slider"], [role="menuitem"]')) return
      if (event.key === 'ArrowRight' || event.key === 'PageDown') { event.preventDefault(); stage.nextPage() }
      else if (event.key === 'ArrowLeft' || event.key === 'PageUp') { event.preventDefault(); stage.prevPage() }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [addHighlight, clearSelection, setShowSearch])

  const goToTocItem = useCallback((item: TocItem) => {
    const current = adapterRef.current
    if (!current) return
    stageRef.current?.goToPage(item.pageIndex ?? current.getPageIndexForSpine(item.spineIndex), false)
  }, [])

  const label = chapterLabel ?? title
  const pageLabel = info.total > 0 ? `${Math.min(info.total, leftPage + 1)}–${Math.min(info.total, leftPage + 2)} / ${info.total}쪽` : '3D'

  return (
    <div className={`reading-stage epub-reading-stage epub-3d-stage ${focusMode ? 'focus-mode' : ''}`}>
      <ReadingPaneHeader label={label} progress={progress} showToC={showToC} onToggleFocusMode={toggleFocusMode} onToggleToC={toggleToC} />

      {showToC && (
        <TocPanel>
          <div className="h-full w-72 shrink-0 overflow-y-auto border-r border-border bg-surface-alt">
            <div className="sticky top-0 flex items-center justify-between border-b border-border bg-surface-alt px-4 py-3">
              <span className="small-caps text-on-surface">Contents</span>
              <button onClick={toggleToC} className="rounded px-1 text-on-surface-muted transition-colors hover:bg-[var(--ink-3)] hover:text-on-surface" aria-label="목차 닫기">
                <svg className="h-4 w-4" viewBox="0 0 16 16" aria-hidden="true"><path className="icon-stroke" d="M4 4l8 8M12 4l-8 8" /></svg>
              </button>
            </div>
            <div className="p-3">
              {toc.length > 0 ? toc.map((item, index) => (
                <button key={`${item.href}-${index}`} onClick={() => goToTocItem(item)}
                  className="w-full truncate rounded-md px-3 py-1.5 text-left text-[12px] transition-colors hover:bg-[var(--ink-3)] ui-text"
                  style={{ paddingLeft: `${Math.min(item.depth, 4) * 16 + 12}px` }} title={item.label}>
                  <span className={item.depth === 0 ? 'font-semibold text-on-surface' : 'text-on-surface-muted'}>{item.label}</span>
                </button>
              )) : <p className="px-3 py-2 text-[12px] text-on-surface-muted">No EPUB contents found.</p>}
            </div>
          </div>
        </TocPanel>
      )}

      <div className="reading-viewport epub-3d-viewport" data-book-status={status}>
        <div ref={hostRef} className="epub-3d-host" aria-label="3D 책" />
        {status === 'loading' && <div className="epub-3d-note ui-text">3D 책을 준비하는 중…</div>}
        {status === 'error' && (
          <div className="epub-3d-status ui-text">
            <p>3D로 열 수 없는 책입니다.</p>
            <p className="text-on-surface-muted">{error}</p>
            <button onClick={() => setEpubViewMode('2d')}>2D로 보기</button>
          </div>
        )}
        {status === 'ready' && hasPreciseOnlyContent && (
          <div className="epub-3d-note ui-text">이 장의 표는 2D에서 정확히 보입니다.</div>
        )}
      </div>

      <button onClick={() => stageRef.current?.prevPage()} className="epub-page-button epub-page-button-left" title="Previous page">‹</button>
      <button onClick={() => stageRef.current?.nextPage()} className="epub-page-button epub-page-button-right" title="Next page">›</button>
      <div className="epub-view-controls ui-text">
        <button onClick={() => setEpubViewMode('2d')} title="2D 보기로 돌아가기 (주석)">2D로</button>
        <PenControls pen={pen} />
        <button onClick={() => useCoachStore.getState().setIntakeOpen(true)} aria-pressed={coachEnabled} className={coachEnabled ? 'active' : ''} title="독서 코치 설정">코치</button>
      </div>
      <ReadingPaneFooter progress={progress} detail={pageLabel} />
      <ReadingSensesPanel is3D />
      {search.open && <BookSearchPanel {...search} placeholder="책 전체에서 찾기" />}
      {openHighlight && <AnnotationMenu rect={openHighlight.rect} onDelete={() => { deleteHighlight(openHighlight.cfiRange); setOpenHighlight(null) }} />}

      {selection && (
        <TextSelectionMenu
          key={`${selection.spineIndex}:${selection.start}:${selection.end}`}
          rect={selection.rect}
          selectedText={selection.text}
          onClose={clearSelection}
          onHighlight={style => addHighlight(selection, selection.text, style)}
          onAsk={() => coach.recordMiss(selection.text)}
          onCoachCard={() => {
            const href = spineItems[selection.spineIndex]?.href
            const forChapter = chapterHref ?? href
            if (!forChapter) return
            void selectionCard.createCard({
              chapterHref: forChapter, selectedText: selection.text, paragraph: selection.paragraph, rect: selection.rect,
              ...(href ? { at: { href, occurrence: selection.occurrence } } : {})
            })
          }}
        />
      )}
      {zoomedImage && <ImageDialog image={zoomedImage} onClose={closeZoomedImage} />}
      <CoachIntakeDialog />
      <CoachRail visibleText={visibleText} atChapterEnd={atChapterEnd} />
      {selectionCard.pendingCard && !coach.hovered && <CoachPendingCard {...selectionCard.pendingCard} onClose={selectionCard.closePending} />}
      {coach.hovered && (
        <CoachHoverCard key={coach.hovered.card.id} card={coach.hovered.card} deck={coach.hovered.deck} rect={coach.hovered.rect}
          cardRef={coach.cardRef} {...coach.hoverHandlers} />
      )}
    </div>
  )
}
