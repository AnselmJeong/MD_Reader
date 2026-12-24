import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPluginRegistration, type PluginRegistry } from '@embedpdf/core'
import { EmbedPDF, useDocumentState } from '@embedpdf/core/react'
import type { PdfEngine } from '@embedpdf/models'
import { DocumentContent, DocumentManagerPluginPackage } from '@embedpdf/plugin-document-manager/react'
import { RenderPluginPackage } from '@embedpdf/plugin-render/react'
import { Rotate, RotatePluginPackage } from '@embedpdf/plugin-rotate/react'
import { ScrollPluginPackage, ScrollStrategy, useScroll, type PageLayout } from '@embedpdf/plugin-scroll/react'
import { SpreadMode, SpreadPluginPackage, useSpread } from '@embedpdf/plugin-spread/react'
import { TilingLayer, TilingPluginPackage } from '@embedpdf/plugin-tiling/react'
import { ViewportPluginPackage } from '@embedpdf/plugin-viewport/react'
import { useZoom, ZoomPluginPackage } from '@embedpdf/plugin-zoom/react'
import type { PdfDocumentTab } from '../../../store/useDocumentStore'
import { useUIStore } from '../../../store/useUIStore'
import { isReaderInteractionBlocked } from '../../../lib/readerInteraction'
import { ReadingPaneFooter, ReadingPaneHeader, ReadingSensesPanel } from '../ReadingChrome'
import { ContinuousViewport } from './ContinuousViewport'
import type { FitMode } from './fitZoom'
import { clampPage, getPageGroup } from './pageNavigation'
import { PaginatedViewport } from './PaginatedViewport'
import { closePdfEngine, createPdfEngine, pdfBuffer } from './pdfEngine'
import { pdfTitle } from './pdfOutline'
import { PdfToc } from './PdfToc'
import { isEditableTarget, usePdfReading, usePdfSearchNotice } from './usePdfReading'

// The 2D PDF view. The two viewports and the page handling come from PDFie.

/** After this long a view that never reached the saved page (it cannot scroll that far) counts as placed. */
const SETTLE_TIMEOUT_MS = 1500
const STEADY_FRAMES = 12

function createPlugins(tab: PdfDocumentTab, twoPages: boolean) {
  return [
    createPluginRegistration(DocumentManagerPluginPackage, {
      maxDocuments: 1,
      initialDocuments: [{ documentId: tab.documentHash, buffer: pdfBuffer(tab.pdfBytes), name: tab.fileName, autoActivate: true }]
    }),
    createPluginRegistration(ViewportPluginPackage, { viewportGap: 16 }),
    createPluginRegistration(SpreadPluginPackage, { defaultSpreadMode: twoPages ? SpreadMode.Even : SpreadMode.None }),
    createPluginRegistration(ScrollPluginPackage, { defaultStrategy: ScrollStrategy.Vertical, defaultPageGap: 18, defaultBufferSize: 3 }),
    createPluginRegistration(RenderPluginPackage, { defaultImageType: 'image/webp', defaultImageQuality: 0.92 }),
    createPluginRegistration(TilingPluginPackage, { tileSize: 768, overlapPx: 2, extraRings: 1 }),
    createPluginRegistration(ZoomPluginPackage, { defaultZoomLevel: tab.zoom ?? 1, minZoom: 0.25, maxZoom: 5, zoomStep: 0.1 }),
    createPluginRegistration(RotatePluginPackage)
  ]
}

export function PdfDocumentView({ tab }: { tab: PdfDocumentTab }) {
  const [engine, setEngine] = useState<PdfEngine<Blob> | null>(null)
  const [error, setError] = useState<Error | null>(null)
  useEffect(() => {
    let disposed = false
    let created: PdfEngine<Blob> | null = null
    createPdfEngine().then(ready => {
      if (disposed) { closePdfEngine(ready); return }
      created = ready
      setEngine(ready)
    }).catch(cause => { if (!disposed) setError(cause instanceof Error ? cause : new Error(String(cause))) })
    return () => { disposed = true; if (created) closePdfEngine(created) }
  }, [])
  const [registry, setRegistry] = useState<PluginRegistry | null>(null)
  // Only another file rebuilds the viewer; the page, zoom and layout are changed in place.
  const plugins = useMemo(() => createPlugins(tab, useUIStore.getState().pdfTwoPages), [tab.documentHash]) // eslint-disable-line react-hooks/exhaustive-deps

  const message = error
    ? <PdfMessage title="PDF 엔진을 시작하지 못했습니다." detail={error.message} />
    : <PdfMessage title="PDF를 여는 중…" />
  if (error || !engine) return message
  return (
    <EmbedPDF engine={engine} plugins={plugins} onInitialized={async (initialized) => setRegistry(initialized)}>
      {({ activeDocumentId }) => (
        <DocumentContent documentId={activeDocumentId}>
          {({ isError, isLoaded }) => {
            if (isError) return <PdfMessage title="PDF를 열 수 없습니다." detail="암호가 걸려 있거나 손상된 파일인지 확인해 주세요." />
            if (!isLoaded || !activeDocumentId || !registry) return message
            return <PdfReader tab={tab} documentId={activeDocumentId} registry={registry} />
          }}
        </DocumentContent>
      )}
    </EmbedPDF>
  )
}

export function PdfMessage({ title, detail }: { title: string; detail?: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 text-[13px] text-on-surface-muted ui-text" role="status">
      <p>{title}</p>
      {detail && <p>{detail}</p>}
    </div>
  )
}

function PdfReader({ tab, documentId, registry }: { tab: PdfDocumentTab; documentId: string; registry: PluginRegistry }) {
  const {
    showToC, toggleToC, focusMode, toggleFocusMode,
    pdfLayout, setPdfLayout, pdfTwoPages, setPdfTwoPages, setPdfViewMode
  } = useUIStore()
  const { provides: scroll, state: scrollState } = useScroll(documentId)
  const { provides: zoom, state: zoomState } = useZoom(documentId)
  const { provides: spread, spreadMode } = useSpread(documentId)
  const doc = useDocumentState(documentId)?.document ?? null
  const pdf = useMemo(() => doc && { engine: registry.getEngine(), doc }, [doc, registry])
  const stageRef = useRef<HTMLDivElement>(null)
  const surfaceRef = useRef<HTMLElement>(null)

  const [fitMode, setFitMode] = useState<FitMode | null>(tab.zoom ? null : pdfLayout === 'continuous' ? 'fit-width' : 'fit-page')
  const clearFitMode = useCallback(() => setFitMode(null), [])
  const [pagedPage, setPagedPage] = useState(tab.currentPage)
  const [pageDraft, setPageDraft] = useState<string | null>(null)
  const totalPages = scrollState.totalPages
  const page = clampPage(pdfLayout === 'continuous' ? scrollState.currentPage : pagedPage, totalPages)
  const group = getPageGroup(page, totalPages, pdfTwoPages)

  // ─── The page to open at, or to return to after a layout change remounts the viewport ───
  // The new viewport starts at the top, then measures and zooms itself, so the page is asked for
  // until it has stayed on screen for a moment.
  const [destination, setDestination] = useState<number | null>(tab.currentPage)
  const pageRef = useRef(page)
  pageRef.current = page
  useEffect(() => {
    if (destination === null || !scroll || !totalPages) return
    const target = clampPage(destination, totalPages)
    const giveUpAt = performance.now() + SETTLE_TIMEOUT_MS
    let steadyFrames = 0
    let frame = 0
    const check = () => {
      if (pageRef.current === target) steadyFrames++
      else {
        steadyFrames = 0
        scroll.scrollToPage({ pageNumber: target, behavior: 'instant' })
      }
      if (steadyFrames >= STEADY_FRAMES || performance.now() > giveUpAt) setDestination(null)
      else frame = requestAnimationFrame(check)
    }
    frame = requestAnimationFrame(check)
    return () => cancelAnimationFrame(frame)
  }, [destination, scroll, totalPages])

  const goTo = useCallback((target: number | null) => {
    if (target !== null) scroll?.scrollToPage({ pageNumber: clampPage(target, totalPages), behavior: 'instant' })
  }, [scroll, totalPages])
  const turn = useCallback((direction: -1 | 1) => goTo(direction < 0 ? group.previous : group.next), [goTo, group.next, group.previous])

  const changeLayout = (layout: 'paged' | 'continuous') => {
    if (layout === pdfLayout) return
    setDestination(page)
    setPagedPage(page)
    setPdfLayout(layout)
    setFitMode(layout === 'continuous' ? 'fit-width' : 'fit-page')
  }
  const changeSpread = (twoPages: boolean) => {
    if (twoPages === pdfTwoPages) return
    setDestination(page)
    setPdfTwoPages(twoPages)
    setFitMode(current => current ?? 'fit-page')
  }
  useEffect(() => {
    const mode = pdfTwoPages ? SpreadMode.Even : SpreadMode.None
    if (spread && spreadMode !== mode) spread.setSpreadMode(mode)
  }, [pdfTwoPages, spread, spreadMode])

  const visiblePages = pdfTwoPages && group.last !== group.first ? [group.first, group.last] : [page]
  const { outline, section, pageCount, progress } = usePdfReading(tab, pdf, {
    page, visiblePages, zoom: fitMode ? null : zoomState.currentZoomLevel, settled: destination === null
  })
  const notice = usePdfSearchNotice()

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || isReaderInteractionBlocked(stageRef.current) || isEditableTarget(event.target)) return
      const act = (action: () => void) => { event.preventDefault(); action() }
      if (event.metaKey || event.ctrlKey) {
        if (event.key === '=' || event.key === '+') act(() => zoom?.zoomIn())
        else if (event.key === '-') act(() => zoom?.zoomOut())
        else if (event.key === '0') act(() => setFitMode('fit-page'))
        return
      }
      if (event.shiftKey) return
      if (event.code === 'KeyF') act(toggleFocusMode)
      else if (event.key === 'ArrowLeft' || event.key === 'PageUp') act(() => turn(-1))
      else if (event.key === 'ArrowRight' || event.key === 'PageDown') act(() => turn(1))
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [toggleFocusMode, turn, zoom])

  // A trackpad pinch arrives as a wheel event with ctrlKey.
  useEffect(() => {
    const surface = surfaceRef.current
    if (!surface || !zoom) return
    const handleWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      zoom.requestZoom(Math.min(5, Math.max(0.25, zoom.getState().currentZoomLevel * Math.exp(-Math.max(-50, Math.min(50, event.deltaY)) * 0.01))))
    }
    surface.addEventListener('wheel', handleWheel, { passive: false })
    return () => surface.removeEventListener('wheel', handleWheel)
  }, [zoom])

  const renderPage = (layout: PageLayout) => (
    <div className="pdf-page" style={{ width: layout.rotatedWidth, height: layout.rotatedHeight }} data-page-number={layout.pageNumber}>
      <Rotate documentId={documentId} pageIndex={layout.pageIndex} className="pdf-sheet" style={{ width: layout.width, height: layout.height }}>
        <TilingLayer documentId={documentId} pageIndex={layout.pageIndex} scale={zoomState.currentZoomLevel} className="pdf-page-tiles" aria-hidden="true" />
      </Rotate>
    </div>
  )

  const button = (label: string, title: string, active: boolean, onClick: () => void) => (
    <button onClick={onClick} aria-pressed={active} className={active ? 'active' : ''} title={title}>{label}</button>
  )

  return (
    <div ref={stageRef} className={`reading-stage pdf-reading-stage ${focusMode ? 'focus-mode' : ''}`}>
      <ReadingPaneHeader label={section?.label ?? pdfTitle(tab.fileName)} progress={progress} showToC={showToC} onToggleFocusMode={toggleFocusMode} onToggleToC={toggleToC} />
      {showToC && <PdfToc outline={outline} current={section} onNavigate={goTo} onClose={toggleToC} />}

      <div className="pdf-reading-viewport">
        <main ref={surfaceRef} className="pdf-surface">
          {pdfLayout === 'continuous' ? (
            <ContinuousViewport documentId={documentId} fitMode={fitMode} onManualZoom={clearFitMode} renderPage={renderPage} />
          ) : (
            <PaginatedViewport documentId={documentId} initialPage={pagedPage} fitMode={fitMode} onManualZoom={clearFitMode}
              onPageChange={setPagedPage} onNavigatePage={turn} renderPage={renderPage} />
          )}
          {notice && <div className="epub-3d-toast ui-text" role="status">{notice}</div>}
        </main>
        <nav className="pdf-controls ui-text" aria-label="PDF 보기">
          <div>
            {button('1쪽', '한 쪽씩 보기', !pdfTwoPages, () => changeSpread(false))}
            {button('2쪽', '두 쪽씩 보기', pdfTwoPages, () => changeSpread(true))}
          </div>
          <div>
            {button('넘기기', '쪽 단위로 넘기기', pdfLayout === 'paged', () => changeLayout('paged'))}
            {button('스크롤', '이어서 스크롤하기', pdfLayout === 'continuous', () => changeLayout('continuous'))}
          </div>
          <div>
            <button onClick={() => turn(-1)} disabled={group.previous === null} title="이전 쪽 (←)" aria-label="이전 쪽">‹</button>
            <label className="pdf-page-input">
              <input
                value={pageDraft ?? String(page)}
                inputMode="numeric"
                aria-label={`현재 쪽, 전체 ${pageCount}쪽`}
                onFocus={event => event.currentTarget.select()}
                onChange={event => setPageDraft(event.target.value.replace(/\D/g, ''))}
                onBlur={() => setPageDraft(null)}
                onKeyDown={event => {
                  if (event.key === 'Enter' && pageDraft) goTo(Number(pageDraft))
                  if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur()
                }}
              />
              <span aria-hidden="true">/ {pageCount}</span>
            </label>
            <button onClick={() => turn(1)} disabled={group.next === null} title="다음 쪽 (→)" aria-label="다음 쪽">›</button>
          </div>
          <div>
            <button onClick={() => zoom?.zoomOut()} title="축소 (⌘-)" aria-label="축소">−</button>
            <button onClick={() => setFitMode(fitMode === 'fit-page' ? 'fit-width' : 'fit-page')} className="pdf-zoom-level"
              title={fitMode === 'fit-page' ? '눌러서 너비에 맞추기' : '눌러서 쪽 전체 보기 (⌘0)'}>{Math.round(zoomState.currentZoomLevel * 100)}%</button>
            <button onClick={() => zoom?.zoomIn()} title="확대 (⌘=)" aria-label="확대">+</button>
          </div>
          <div>
            <button onClick={() => setPdfViewMode('3d')} title="3D 책으로 보기">3D</button>
          </div>
        </nav>
      </div>

      <ReadingPaneFooter progress={progress} detail={`${visiblePages.join('–')} / ${pageCount}쪽`} />
      <ReadingSensesPanel pageOnly />
    </div>
  )
}
