export function clampPage(page: number, pageCount: number): number {
  return Math.min(Math.max(1, Number.isFinite(page) ? Math.trunc(page) : 1), Math.max(1, pageCount))
}

/**
 * The pages shown together with `page`. Two-page spreads follow a printed book, as the 3D view
 * does: page 1 stands alone on the right, then 2-3, 4-5 and so on.
 */
export function getPageGroup(page: number, pageCount: number, twoPages: boolean) {
  const current = clampPage(page, pageCount)
  const first = twoPages && current > 1 ? current - (current % 2) : current
  const last = twoPages && first > 1 ? Math.min(first + 1, Math.max(1, pageCount)) : first
  return {
    first,
    last,
    previous: first > 1 ? (twoPages ? Math.max(1, first - 2) : first - 1) : null,
    next: last < pageCount ? last + 1 : null
  }
}
