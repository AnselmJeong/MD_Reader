import { SHELF_ORDERS, SHELF_SCALE, type ShelfOrder } from './bookshelf'

export type EpubSpreadMode = 'none' | 'always' | 'comments'
/** 2D: epub.js pages (all study tools). 3D: a hardcover book for relaxed reading. */
export type EpubViewMode = '2d' | '3d'
export type PdfViewMode = '2d' | '3d'
export type PdfLayout = 'paged' | 'continuous'
export interface ReaderLayout {
  chatWidth: number
  showChat: boolean
  showToC: boolean
  focusMode: boolean
  epubSpreadMode: EpubSpreadMode
  epubViewMode: EpubViewMode
  pdfViewMode: PdfViewMode
  /** Turning page by page, or scrolling through all of them. */
  pdfLayout: PdfLayout
  pdfTwoPages: boolean
  /** How large the books on the home screen are drawn. */
  shelfScale: number
  /** How they are arranged. */
  shelfOrder: ShelfOrder
  /** The lamp on the shelf, which also lights the desk. */
  lampOn: boolean
}

export const defaultReaderLayout: ReaderLayout = {
  chatWidth: 320, showChat: true, showToC: false, focusMode: false, epubSpreadMode: 'always', epubViewMode: '2d',
  pdfViewMode: '2d', pdfLayout: 'paged', pdfTwoPages: false, shelfScale: SHELF_SCALE.initial, shelfOrder: 'recent', lampOn: true
}

export function restoreReaderLayout(value: unknown): ReaderLayout {
  const data = value && typeof value === 'object' ? value as Partial<ReaderLayout> : {}
  return {
    chatWidth: typeof data.chatWidth === 'number' && Number.isFinite(data.chatWidth) ? Math.round(Math.min(800, Math.max(300, data.chatWidth))) : 320,
    showChat: typeof data.showChat === 'boolean' ? data.showChat : true,
    showToC: typeof data.showToC === 'boolean' ? data.showToC : false,
    focusMode: typeof data.focusMode === 'boolean' ? data.focusMode : false,
    epubSpreadMode: ['none', 'always', 'comments'].includes(data.epubSpreadMode ?? '') ? data.epubSpreadMode! : 'always',
    epubViewMode: data.epubViewMode === '3d' ? '3d' : '2d',
    pdfViewMode: data.pdfViewMode === '3d' ? '3d' : '2d',
    pdfLayout: data.pdfLayout === 'continuous' ? 'continuous' : 'paged',
    pdfTwoPages: data.pdfTwoPages === true,
    shelfScale: typeof data.shelfScale === 'number' && Number.isFinite(data.shelfScale) ? Math.min(SHELF_SCALE.max, Math.max(SHELF_SCALE.min, data.shelfScale)) : SHELF_SCALE.initial,
    shelfOrder: SHELF_ORDERS.includes(data.shelfOrder!) ? data.shelfOrder! : 'recent',
    lampOn: data.lampOn !== false
  }
}
