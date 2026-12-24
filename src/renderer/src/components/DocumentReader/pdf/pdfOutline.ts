import { PdfActionType, type PdfBookmarkObject } from '@embedpdf/models'

export interface PdfOutlineItem {
  label: string
  /** 1-based; null when the entry does not lead to a page. */
  page: number | null
  depth: number
}

function bookmarkPage({ target }: PdfBookmarkObject): number | null {
  if (!target) return null
  if (target.type === 'destination') return target.destination.pageIndex + 1
  return target.action.type === PdfActionType.Goto ? target.action.destination.pageIndex + 1 : null
}

export function flattenOutline(bookmarks: PdfBookmarkObject[], depth = 0): PdfOutlineItem[] {
  return bookmarks.flatMap(bookmark => [
    // Titles can carry control characters (line breaks, escapes) that show as boxes.
    { label: bookmark.title.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() || '제목 없음', page: bookmarkPage(bookmark), depth },
    ...flattenOutline(bookmark.children ?? [], depth + 1)
  ])
}

/** The section a page belongs to: the last entry that starts on it or before it. */
export function sectionAt(outline: PdfOutlineItem[], page: number): PdfOutlineItem | null {
  let found: PdfOutlineItem | null = null
  for (const item of outline) {
    if (item.page !== null && item.page <= page && item.page >= (found?.page ?? 0)) found = item
  }
  return found
}

export const pdfTitle = (fileName: string) => fileName.replace(/\.pdf$/i, '').replace(/_+/g, ' ').trim() || fileName
