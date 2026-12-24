import { useCallback, useEffect, useRef, useState } from 'react'
import type { PdfEngine } from '@embedpdf/models'
import { PdfAdapter } from '../../../book3d/adapters/pdf/pdfAdapter'
import { BookStage } from '../../../book3d/stage/bookStage'
import type { DisplaySettings, ThemeMode } from '../../../book3d/types/book'
import { GestureController } from '../../../book3d/ui/gestureController'
import { isReaderInteractionBlocked } from '../../../lib/readerInteraction'
import type { PdfDocumentTab } from '../../../store/useDocumentStore'
import { useSettingsStore } from '../../../store/useSettingsStore'
import { useUIStore } from '../../../store/useUIStore'
import { ReadingPaneFooter, ReadingPaneHeader, ReadingSensesPanel } from '../ReadingChrome'
import { closePdfEngine, createPdfEngine, pdfBuffer } from './pdfEngine'
import { pdfTitle } from './pdfOutline'
import { PdfToc } from './PdfToc'
import { isEditableTarget, usePdfReading, usePdfSearchNotice } from './usePdfReading'

/** A PDF's pages keep their own colours in the dark theme (figures would suffer): only the room goes dark. */
const displayFor = (theme: ThemeMode): DisplaySettings => ({
  curvature: 0.65,
  shadowStrength: 0.55,
  bleedThrough: false,
  bleedStrength: 0.18,
  bindingColor: '#6a3326',
  showPerfHud: false,
  theme: theme === 'dark' ? 'light' : theme,
  surroundings: theme
})

export function Pdf3DView({ tab }: { tab: PdfDocumentTab }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<BookStage | null>(null)
  const theme = useSettingsStore(state => state.theme)
  const themeRef = useRef(theme)
  themeRef.current = theme
  const { showToC, toggleToC, focusMode, toggleFocusMode, setPdfViewMode } = useUIStore()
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
    const stage = new BookStage(host, displayFor(themeRef.current), { onPageChanged: page => { if (!disposed && opened) setIndex(page) } })
    stageRef.current = stage
    const gestures = new GestureController(stage)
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

  useEffect(() => { stageRef.current?.applyDisplaySettings(displayFor(theme)) }, [theme])

  const page = Math.max(1, index)
  const left = index - (index % 2)
  const visiblePages = [left, left + 1].filter(number => number >= 1 && number <= (adapter?.doc.pageCount ?? 0))
  const { outline, section, pageCount, progress } = usePdfReading(tab, adapter, { page, visiblePages, zoom: tab.zoom, settled: adapter !== null })
  const notice = usePdfSearchNotice()
  const goTo = useCallback((target: number) => stageRef.current?.goToPage(target, false), [])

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

      <div className="reading-viewport epub-3d-viewport">
        <div ref={hostRef} className="epub-3d-host" aria-label="3D 책" />
        {!adapter && !failed && <div className="epub-3d-status ui-text">3D 책을 준비하는 중…</div>}
        {failed && (
          <div className="epub-3d-status ui-text">
            <p>PDF를 열 수 없습니다.</p>
            <p className="text-on-surface-muted">암호가 걸려 있거나 손상된 파일인지 확인해 주세요.</p>
          </div>
        )}
        {notice && <div className="epub-3d-toast ui-text" role="status">{notice}</div>}
      </div>

      <button onClick={() => stageRef.current?.prevPage()} className="epub-page-button epub-page-button-left" title="이전 쪽">‹</button>
      <button onClick={() => stageRef.current?.nextPage()} className="epub-page-button epub-page-button-right" title="다음 쪽">›</button>
      <div className="epub-view-controls ui-text">
        <button onClick={() => setPdfViewMode('2d')} title="2D 보기로 돌아가기">2D로</button>
      </div>
      <ReadingPaneFooter progress={progress} detail={pageCount ? `${visiblePages.join('–')} / ${pageCount}쪽` : '3D'} />
      <ReadingSensesPanel pageOnly />
    </div>
  )
}
