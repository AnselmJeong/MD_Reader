import { useDocumentState } from '@embedpdf/core/react'
import { type PageLayout, type ScrollerLayout, useScrollPlugin } from '@embedpdf/plugin-scroll/react'
import {
  useIsViewportGated,
  useViewportPlugin,
  ViewportElementContext
} from '@embedpdf/plugin-viewport/react'
import { useZoomPlugin } from '@embedpdf/plugin-zoom/react'
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { type FitMode, resolveViewportZoom } from './fitZoom'

/**
 * Continuous vertical scrolling through every page, virtualized by the scroll
 * plugin.
 */
export function ContinuousViewport({
  documentId,
  fitMode,
  onManualZoom,
  renderPage
}: {
  documentId: string
  fitMode: FitMode | null
  onManualZoom: () => void
  renderPage: (page: PageLayout) => ReactNode
}) {
  const { plugin: scrollPlugin } = useScrollPlugin()
  const { plugin: viewportPlugin } = useViewportPlugin()
  const { plugin: zoomPlugin } = useZoomPlugin()
  const gated = useIsViewportGated(documentId)
  const documentState = useDocumentState(documentId)
  const containerRef = useRef<HTMLDivElement>(null)
  const [layout, setLayout] = useState<ScrollerLayout | null>(null)
  const applyingFit = useRef(false)
  const gap = viewportPlugin?.provides().getViewportGap() ?? 16

  useLayoutEffect(() => {
    if (!zoomPlugin) return
    return zoomPlugin
      .provides()
      .forDocument(documentId)
      .onZoomChange((event) => {
        if (!applyingFit.current && event.oldZoom !== event.newZoom) onManualZoom()
      })
  }, [documentId, onManualZoom, zoomPlugin])

  useLayoutEffect(() => {
    if (!scrollPlugin) return
    const stop = scrollPlugin.onScrollerData(documentId, setLayout)
    return () => {
      stop()
      setLayout(null)
      scrollPlugin.clearLayoutReady(documentId)
    }
  }, [documentId, scrollPlugin])

  useLayoutEffect(() => {
    if (scrollPlugin && layout) scrollPlugin.setLayoutReady(documentId)
  }, [documentId, layout, scrollPlugin])

  useLayoutEffect(() => {
    const container = containerRef.current
    if (!viewportPlugin || !container) return
    viewportPlugin.registerViewport(documentId)
    const metrics = () => ({
      width: container.offsetWidth,
      height: container.offsetHeight,
      clientWidth: container.clientWidth,
      clientHeight: container.clientHeight,
      scrollTop: container.scrollTop,
      scrollLeft: container.scrollLeft,
      scrollWidth: container.scrollWidth,
      scrollHeight: container.scrollHeight,
      clientLeft: container.clientLeft,
      clientTop: container.clientTop
    })
    const scroll = () =>
      viewportPlugin.setViewportScrollMetrics(documentId, {
        scrollTop: container.scrollTop,
        scrollLeft: container.scrollLeft
      })
    const resize = () => viewportPlugin.setViewportResizeMetrics(documentId, metrics())
    container.addEventListener('scroll', scroll)
    const observer = new ResizeObserver(resize)
    observer.observe(container)
    const stopRequests = viewportPlugin.onScrollRequest(documentId, ({ x, y, behavior = 'auto' }) => {
      requestAnimationFrame(() =>
        container.scrollTo({ left: x, top: y, behavior })
      )
    })
    resize()
    return () => {
      container.removeEventListener('scroll', scroll)
      observer.disconnect()
      stopRequests()
      viewportPlugin.unregisterViewport(documentId)
    }
  }, [documentId, viewportPlugin])

  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container || !zoomPlugin || !viewportPlugin || !layout) return
    const applyZoom = () => {
      if (!container.clientWidth || !container.clientHeight) return
      const zoom = zoomPlugin.provides().forDocument(documentId)
      const zoomState = zoom.getState()
      const initializing = viewportPlugin.provides().forDocument(documentId).hasGate('zoom')
      // Unscaled sizes from the document: the scaled layout can lag a zoom change.
      const pages = documentState?.document?.pages ?? []
      const turn = documentState?.rotation ?? 0
      const size = (page: (typeof pages)[number]) =>
        ((page.rotation ?? 0) + turn) % 2 === 1
          ? { width: page.size.height, height: page.size.width }
          : page.size
      const currentPage = scrollPlugin?.provides().forDocument(documentId).getCurrentPage() ?? 1
      const pageWidth = Math.max(0, ...pages.map((page) => size(page).width))
      const current = pages[currentPage - 1] ?? pages[0]
      const pageHeight = current ? size(current).height : 0
      let fitZoom: number | null = null
      if (fitMode && pageWidth > 0 && pageHeight > 0) {
        const width = (container.clientWidth - gap * 2) / pageWidth
        const value =
          fitMode === 'fit-width' ? width : Math.min(width, (container.clientHeight - gap * 2) / pageHeight)
        fitZoom = Math.floor(Math.min(5, Math.max(0.25, value)) * 1000) / 1000
      }
      const target = resolveViewportZoom({
        fitZoom,
        savedZoom: typeof zoomState.zoomLevel === 'number' ? zoomState.zoomLevel : null,
        currentZoom: zoomState.currentZoomLevel,
        initializing
      })
      if (target === null) return
      applyingFit.current = true
      try {
        zoom.requestZoom(target)
      } finally {
        applyingFit.current = false
      }
    }
    applyZoom()
    const observer = new ResizeObserver(applyZoom)
    observer.observe(container)
    return () => observer.disconnect()
  }, [documentId, documentState, fitMode, gap, layout, scrollPlugin, viewportPlugin, zoomPlugin])

  return (
    <ViewportElementContext.Provider value={containerRef as React.RefObject<HTMLDivElement>}>
      <div ref={containerRef} className="pdf-viewport pdf-continuous-viewport" style={{ padding: gap }}>
        {!gated && layout && (
          <div
            className="pdf-continuous-content"
            style={{ width: layout.totalWidth, height: layout.totalHeight }}
          >
            <div style={{ height: layout.startSpacing }} />
            <div className="pdf-continuous-pages" style={{ gap: layout.pageGap }}>
              {layout.items.map((item) => (
                <div
                  key={item.pageNumbers.join('-')}
                  className="pdf-continuous-item"
                  style={{ gap: layout.pageGap }}
                >
                  {item.pageLayouts.map((page) => (
                    <div
                      key={page.pageNumber}
                      style={{
                        position: 'relative',
                        width: page.rotatedWidth,
                        height: page.rotatedHeight,
                        zIndex: page.elevated ? 1 : undefined
                      }}
                    >
                      {renderPage(page)}
                    </div>
                  ))}
                </div>
              ))}
            </div>
            <div style={{ height: layout.endSpacing }} />
          </div>
        )}
      </div>
    </ViewportElementContext.Provider>
  )
}
