import { useEffect, useState } from 'react'
import type { PdfDocumentObject, PdfEngine } from '@embedpdf/models'
import { useDocumentStore, type PdfDocumentTab } from '../../../store/useDocumentStore'
import { flattenOutline, sectionAt, type PdfOutlineItem } from './pdfOutline'

const SAVE_DELAY_MS = 500
const TEXT_DELAY_MS = 250

export interface OpenPdf { engine: PdfEngine; doc: PdfDocumentObject }

/** What both PDF views share: the outline, the saved place, and the visible text for the AI panel. */
export function usePdfReading(tab: PdfDocumentTab, pdf: OpenPdf | null, place: {
  page: number
  /** 1-based pages on screen. */
  visiblePages: number[]
  zoom: number | null
  /** False until the view has moved to the saved place: what it shows before that is not a place to save. */
  settled: boolean
}) {
  const updatePdf = useDocumentStore(state => state.updatePdf)
  const [outline, setOutline] = useState<PdfOutlineItem[] | null>(null)
  const { page, zoom, settled } = place
  const pageCount = pdf?.doc.pageCount ?? 0

  useEffect(() => {
    if (!pdf) return
    let cancelled = false
    pdf.engine.getBookmarks(pdf.doc).toPromise()
      .then(({ bookmarks }) => { if (!cancelled) setOutline(flattenOutline(bookmarks)) })
      .catch(cause => { console.error('[PDF] Failed to read the outline:', cause); if (!cancelled) setOutline([]) })
    return () => { cancelled = true }
  }, [pdf])

  useEffect(() => {
    if (!settled || !pageCount) return
    updatePdf(tab.id, { currentPage: page, pageCount, zoom })
    const timer = window.setTimeout(() => {
      void window.api.pdf.saveProgress({
        documentId: tab.documentHash, fileName: tab.fileName, filePath: tab.filePath, page, pageCount, zoom
      }).catch(cause => console.error('[PDF] Failed to save the reading position:', cause))
    }, SAVE_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [page, pageCount, settled, tab.documentHash, tab.fileName, tab.filePath, tab.id, updatePdf, zoom])

  const visibleKey = place.visiblePages.join(',')
  useEffect(() => {
    if (!pdf || !settled || !visibleKey) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      pdf.engine.extractText(pdf.doc, visibleKey.split(',').map(number => Number(number) - 1)).toPromise()
        .then(content => { if (!cancelled) updatePdf(tab.id, { content }) })
        .catch(cause => console.error('[PDF] Failed to read the page text:', cause))
    }, TEXT_DELAY_MS)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [pdf, settled, tab.id, updatePdf, visibleKey])

  const entries = outline ?? []
  return {
    outline: entries, isOutlineRead: outline !== null, section: sectionAt(entries, page), pageCount, progress: pageCount > 1 ? (page - 1) / (pageCount - 1) : 0
  }
}

export function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'))
}
