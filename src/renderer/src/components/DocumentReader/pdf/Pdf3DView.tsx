import { useCallback, useEffect, useRef, useState } from 'react'
import type { PdfEngine } from '@embedpdf/models'
import { PdfAdapter } from '../../../book3d/adapters/pdf/pdfAdapter'
import { BookStage } from '../../../book3d/stage/bookStage'
import type { DisplaySettings, ThemeMode } from '../../../book3d/types/book'
import { GestureController } from '../../../book3d/ui/gestureController'
import { isReaderInteractionBlocked } from '../../../lib/readerInteraction'
import type { PdfDocumentTab } from '../../../store/useDocumentStore'
import { useSettingsStore } from '../../../store/useSettingsStore'
import { useCoachStore } from '../../../store/useCoachStore'
import { useUIStore } from '../../../store/useUIStore'
import { CoachHoverCard, CoachPendingCard } from '../CoachCard'
import { CoachIntakeDialog } from '../CoachIntakeDialog'
import { CoachRail } from '../CoachRail'
import { dressBook, isFirstOpening, openBook, useBookOpening3d } from '../hooks/useBookOpening3d'
import { PenControls, strokeSteps, usePen } from '../PenControls'
import { ReadingPaneFooter, ReadingPaneHeader, ReadingSensesPanel } from '../ReadingChrome'
import { closePdfEngine, createPdfEngine, pdfBuffer } from './pdfEngine'
import { pdfTitle } from './pdfOutline'
import { PdfToc } from './PdfToc'
import { PdfMarksUi } from './PdfMarksUi'
import type { PagePoint } from './pdfText'
import { usePdfCoach } from './usePdfCoach'
import { usePdfMarks, type PdfPlaces } from './usePdfMarks'
import { isEditableTarget, usePdfReading } from './usePdfReading'

const BINDING_COLOR = '#6a3326'

/** A PDF's pages keep their own colours in the dark theme (figures would suffer): only the room goes dark. */
const displayFor = (theme: ThemeMode, lampOn: boolean): DisplaySettings => ({
  curvature: 0.65,
  shadowStrength: 0.55,
  bleedThrough: false,
  bleedStrength: 0.18,
  bindingColor: BINDING_COLOR,
  showPerfHud: false,
  theme: theme === 'dark' ? 'light' : theme,
  surroundings: theme,
  lampOn
})

export function Pdf3DView({ tab }: { tab: PdfDocumentTab }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<BookStage | null>(null)
  const theme = useSettingsStore(state => state.theme)
  const themeRef = useRef(theme)
  themeRef.current = theme
  const lampOn = useUIStore(state => state.lampOn)
  const { showToC, toggleToC, focusMode, toggleFocusMode, setPdfViewMode } = useUIStore()
  const coachEnabled = useCoachStore(state => Boolean(state.preferences?.enabled))
  const [adapter, setAdapter] = useState<PdfAdapter | null>(null)
  const [failed, setFailed] = useState(false)
  // The stage's page index is the page number; 0 is the blank leaf facing page 1.
  const [index, setIndex] = useState(tab.currentPage)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let disposed = false
    let opened: PdfAdapter | null = null
    let engine: PdfEngine<Blob> | null = null
    const stage = new BookStage(host, displayFor(themeRef.current, useUIStore.getState().lampOn), {
      onPageChanged: page => { if (!disposed && opened) setIndex(page) },
      startClosed: isFirstOpening(tab.documentHash)
    })
    stageRef.current = stage
    const cover = dressBook(stage, { filePath: tab.filePath, title: pdfTitle(tab.fileName), cloth: BINDING_COLOR })
    const gestures = new GestureController(stage, {
      isTapBlocked: event => gestureRef.current.tap(gestureRef.current.pointAt(event)),
      selection: {
        canStart: event => gestureRef.current.canStart(gestureRef.current.pointAt(event)),
        update: (start, event) => gestureRef.current.drag(start, event),
        end: event => gestureRef.current.release(event)
      }
    })
    const fitLayout = () => {
      const { clientWidth: width, clientHeight: height } = host
      if (width > 0 && height > 0) stage.setLayoutMode(width / height < 0.92 ? 'single' : 'spread')
      stage.handleResize()
    }
    const resizeObserver = new ResizeObserver(fitLayout)
    resizeObserver.observe(host)

    void (async () => {
      engine = await createPdfEngine()
      if (disposed) { closePdfEngine(engine); return }
      const book = await PdfAdapter.open(engine, tab.documentHash, pdfBuffer(tab.pdfBytes))
      if (disposed) return
      opened = book
      ;(window as unknown as { __mdReader3dStage?: BookStage }).__mdReader3dStage = stage // for smoke tests
      fitLayout()
      stage.setDocument(book, tab.currentPage)
      openBook(stage, tab.documentHash, cover)
      setAdapter(book)
    })().catch(cause => {
      if (disposed) return
      console.error('[3D] Failed to open PDF:', cause)
      setFailed(true)
    })

    return () => {
      disposed = true
      resizeObserver.disconnect()
      gestures.dispose()
      stage.dispose()
      if (engine) closePdfEngine(engine)
      stageRef.current = null
      setAdapter(null)
    }
    // The file is opened once; the page it opens at is only read then.
  }, [tab.documentHash]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { stageRef.current?.applyDisplaySettings(displayFor(theme, lampOn)) }, [theme, lampOn])
  useBookOpening3d(() => stageRef.current, () => hostRef.current)
  const pen = usePen(() => stageRef.current, adapter !== null)

  const page = Math.max(1, index)
  const left = index - (index % 2)
  const visiblePages = [left, left + 1].filter(number => number >= 1 && number <= (adapter?.doc.pageCount ?? 0))
  const { outline, isOutlineRead, section, pageCount, progress } = usePdfReading(tab, adapter, { page, visiblePages, zoom: tab.zoom, settled: adapter !== null })
  const goTo = useCallback((target: number) => stageRef.current?.goToPage(target, false), [])

  // ─── Text: selection, highlights, search (the stage's page index is the 0-based page plus one) ───
  const places: PdfPlaces = {
    root: () => hostRef.current,
    boxOf: (pageIndex, rects) => {
      const corners = rects.flatMap(({ origin, size }) => [
        [origin.x, origin.y], [origin.x + size.width, origin.y], [origin.x, origin.y + size.height], [origin.x + size.width, origin.y + size.height]
      ]).flatMap(([x, y]) => {
        const at = adapter?.toSheet(pageIndex + 1, x, y)
        return (at && stageRef.current?.pagePointToClient(pageIndex + 1, at.u, at.v)) ?? []
      })
      if (!corners.length) return null
      const x = Math.min(...corners.map(point => point.x))
      const y = Math.min(...corners.map(point => point.y))
      return new DOMRect(x, y, Math.max(...corners.map(point => point.x)) - x, Math.max(...corners.map(point => point.y)) - y)
    },
    reveal: pageIndex => { if (!visiblePages.includes(pageIndex + 1)) goTo(pageIndex + 1) }
  }
  const marks = usePdfMarks(tab, adapter, page, String(left), places, pen.style)
  const coach = usePdfCoach(tab, marks.text, { outline: isOutlineRead ? outline : null, pageCount, visiblePages, boxOf: places.boxOf })
  const pointAt = (event: { clientX: number; clientY: number }): PagePoint | null => {
    const pick = stageRef.current?.pickPage(event.clientX, event.clientY)
    const at = pick && adapter?.fromSheet(pick.pageIndex, pick.u, pick.v)
    return at ? { page: pick.pageIndex - 1, ...at } : null
  }
  const dragRef = useRef<{ frame: number; last: PointerEvent } | null>(null)
  const extend = () => {
    const point = dragRef.current && gestureRef.current.pointAt(dragRef.current.last)
    if (point) gestureRef.current.extendSelection(point)
  }
  const erasedToRef = useRef<PointerEvent | null>(null)
  const isErasing = pen.tool === 'eraser'
  const gestures = {
    ...marks, pointAt,
    // The eraser wipes from anywhere on a page; other drags from beside the text turn it.
    canStart: (point: PagePoint | null) => isErasing ? point !== null : marks.isOnText(point),
    hover: coach.hover,
    // A click on a card's words does not turn the page: the pointer has opened the card.
    tap: (point: PagePoint | null) => {
      if (isErasing) { marks.eraseAt(point ? [point] : []); return true }
      return marks.tap(point) || Boolean(coach.markAt(point))
    },
    drag: (start: { clientX: number; clientY: number }, event: PointerEvent) => {
      if (isErasing) {
        if (!erasedToRef.current) coach.hide()
        const from = erasedToRef.current ?? start
        marks.eraseAt([from, ...strokeSteps(from, event)].flatMap(at => pointAt(at) ?? []))
        erasedToRef.current = event
        return
      }
      if (!dragRef.current) {
        const point = pointAt(start)
        if (!point) return
        coach.hide()
        marks.beginSelection(point)
        dragRef.current = { frame: 0, last: event }
      }
      const drag = dragRef.current
      drag.last = event
      drag.frame ||= requestAnimationFrame(() => { drag.frame = 0; if (dragRef.current === drag) extend() })
    },
    release: (event: PointerEvent | null) => {
      erasedToRef.current = null
      if (!dragRef.current) return
      cancelAnimationFrame(dragRef.current.frame)
      if (event) { dragRef.current.last = event; extend() }
      dragRef.current = null
      marks.finishSelection()
    }
  }
  const gestureRef = useRef(gestures)
  gestureRef.current = gestures

  const { followPages, marksOn, watchPages } = marks
  const { marksOn: coachMarksOn } = coach
  // The pages a turn away are drawn ahead, so they get their marks ahead too.
  useEffect(() => {
    if (adapter) watchPages([-2, -1, 0, 1, 2, 3].map(step => left + step - 1).filter(number => number >= 0 && number < adapter.doc.pageCount))
  }, [adapter, left, watchPages])
  // One redraw at a time: two on the same page canvas would mix their pictures.
  const repaintRef = useRef({ running: false, pending: new Set<number>() })
  useEffect(() => {
    if (!adapter) return
    const queue = repaintRef.current
    for (let sheet = Math.max(1, left - 2); sheet <= Math.min(adapter.doc.pageCount, left + 3); sheet++) {
      if (adapter.setMarks(sheet, [...coachMarksOn(sheet - 1), ...marksOn(sheet - 1)])) queue.pending.add(sheet)
    }
    const next = () => {
      const stage = stageRef.current
      const sheets = [...queue.pending]
      queue.pending.clear()
      queue.running = Boolean(stage && sheets.length)
      if (stage && sheets.length) stage.repaintPages(sheets).catch(cause => console.error('[3D] Failed to redraw pages:', cause)).finally(next)
    }
    if (!queue.running) next()
  }, [adapter, coachMarksOn, left, marksOn])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let frame = 0
    const follow = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => { frame = 0; followPages() }) }
    const hover = (event: PointerEvent) => {
      if (event.buttons) return
      const point = gestureRef.current.pointAt(event)
      host.style.cursor = gestureRef.current.hover(point) ? 'help' : gestureRef.current.isOnText(point) ? 'text' : ''
    }
    const leave = () => { gestureRef.current.hover(null) }
    host.addEventListener('wheel', follow)
    host.addEventListener('pointermove', hover)
    host.addEventListener('pointerleave', leave)
    const observer = new ResizeObserver(follow)
    observer.observe(host)
    return () => { cancelAnimationFrame(frame); host.removeEventListener('wheel', follow); host.removeEventListener('pointermove', hover); host.removeEventListener('pointerleave', leave); observer.disconnect() }
  }, [followPages])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      if (isReaderInteractionBlocked(hostRef.current) || isEditableTarget(event.target)) return
      const act = (action: () => void) => { event.preventDefault(); action() }
      if (event.code === 'KeyF') act(toggleFocusMode)
      else if (event.key === 'ArrowRight' || event.key === 'PageDown') act(() => stageRef.current?.nextPage())
      else if (event.key === 'ArrowLeft' || event.key === 'PageUp') act(() => stageRef.current?.prevPage())
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [toggleFocusMode])

  return (
    <div className={`reading-stage epub-reading-stage epub-3d-stage ${focusMode ? 'focus-mode' : ''}`}>
      <ReadingPaneHeader label={section?.label ?? pdfTitle(tab.fileName)} progress={progress} showToC={showToC} onToggleFocusMode={toggleFocusMode} onToggleToC={toggleToC} />
      {showToC && <PdfToc outline={outline} current={section} onNavigate={goTo} onClose={toggleToC} />}

      <div className="reading-viewport epub-3d-viewport" data-book-status={failed ? 'error' : adapter ? 'ready' : 'loading'}>
        <div ref={hostRef} className="epub-3d-host" aria-label="3D 책" />
        {!adapter && !failed && <div className="epub-3d-note ui-text">3D 책을 준비하는 중…</div>}
        {failed && (
          <div className="epub-3d-status ui-text">
            <p>PDF를 열 수 없습니다.</p>
            <p className="text-on-surface-muted">암호가 걸려 있거나 손상된 파일인지 확인해 주세요.</p>
          </div>
        )}
        {coachEnabled && coach.isTextless && <div className="epub-3d-note ui-text">글자 정보가 없는 PDF(스캔본)에는 코치 카드를 만들 수 없습니다.</div>}
      </div>

      <button onClick={() => stageRef.current?.prevPage()} className="epub-page-button epub-page-button-left" title="이전 쪽">‹</button>
      <button onClick={() => stageRef.current?.nextPage()} className="epub-page-button epub-page-button-right" title="다음 쪽">›</button>
      <div className="epub-view-controls ui-text">
        <button onClick={() => setPdfViewMode('2d')} title="2D 보기로 돌아가기">2D로</button>
        <PenControls pen={pen} />
        <button onClick={() => useCoachStore.getState().setIntakeOpen(true)} aria-pressed={coachEnabled} className={coachEnabled ? 'active' : ''} title="독서 코치 설정">코치</button>
      </div>
      <ReadingPaneFooter progress={progress} detail={pageCount ? `${visiblePages.join('–')} / ${pageCount}쪽` : '3D'} />
      <ReadingSensesPanel pageOnly is3D />
      <PdfMarksUi marks={marks} onAsk={coach.recordMiss} onCoachCard={(...selection) => { void coach.createCardFromSelection(...selection) }} />
      <CoachIntakeDialog />
      <CoachRail visibleText={coach.visibleText} atChapterEnd={coach.atChapterEnd} />
      {coach.pendingCard && !coach.hovered && <CoachPendingCard {...coach.pendingCard} onClose={coach.closePending} />}
      {coach.hovered && (
        <CoachHoverCard key={coach.hovered.card.id} card={coach.hovered.card} deck={coach.hovered.deck} rect={coach.hovered.rect}
          cardRef={coach.cardRef} {...coach.hoverHandlers} />
      )}
    </div>
  )
}
