/**
 * The home screen's bookshelf: how big each book is, what its spine looks like, and where it stands.
 * Everything is worked out from the book itself (length, cover, path), so a book always looks the same.
 */

export type SpineStyle = 'plain' | 'label' | 'band' | 'classic'
export interface SpineColors { background: string; foreground: string; accent: string; onAccent: string; /** Small print on the background: the accent where it can be read, or else the foreground. */ detail: string }
/** A book is as tall facing the reader (`coverWidth` wide) as with its spine out (`thickness` wide). */
export interface BookSize { thickness: number; height: number; coverWidth: number }
export type BookPose = 'cover' | 'upright' | 'lean'

/** The tallest book on a shelf, in CSS pixels at a shelf scale of 1. */
export const MAX_BOOK_HEIGHT = 288
const COVER_GAP = 26
const STACK_GAP = 26
const DECOR_WIDTH = 146
/** A leaning book: how far it tilts, and the room its tilted top needs. */
export const LEAN_DEGREES = 7
const leanRoom = (height: number) => Math.ceil(height * Math.sin(LEAN_DEGREES * Math.PI / 180))

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

/** FNV-1a: the same path always gives the same look. */
export function bookHash(id: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 0x01000193) >>> 0
  // Mix once more: similar paths differ mostly in the low bits.
  hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d) >>> 0
  return (hash ^ (hash >>> 13)) >>> 0
}

const HANGUL_OR_CJK = /[\u1100-\u11ff\u3040-\u30ff\u3130-\u318f\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/g

/** Printed pages a text would fill: about 600 Korean or 1,800 Latin characters each. */
export function estimatePages(text: string): number {
  const dense = text.match(HANGUL_OR_CJK)?.length ?? 0
  const visible = text.replace(/\s+/g, '').length
  return Math.max(1, Math.round(dense / 600 + (visible - dense) / 1500))
}

/** `aspect` is the cover's width over its height. Thickness follows the page count, a little exaggerated so that titles fit. */
export function bookSize(id: string, pages: number | null | undefined, aspect: number | null | undefined): BookSize {
  const height = MAX_BOOK_HEIGHT - (bookHash(id) % 9) * 5
  return {
    height,
    thickness: Math.round(pages ? clamp(44 + pages * 0.075, 51, 90) : 56),
    coverWidth: Math.round(height * clamp(aspect || 2 / 3, 0.58, 0.8))
  }
}

export function spineStyle(id: string): SpineStyle {
  return (['plain', 'label', 'band', 'classic', 'plain', 'label'] as const)[(bookHash(id) >>> 4) % 6]
}

// ─── Title ───

/** The main title: a spine has no room for the subtitle or for a note such as "한국어 축약판". */
export function spineTitle(title: string): string {
  const clean = title.replace(/\s+/g, ' ').trim()
  const short = clean.split(/\s+[—–-]\s+|\s*·\s+|\s*[:：|]\s+|\s*[([]/)[0].trim()
  return (short.length >= 2 ? short : clean).replace(/\s+(한국어|한글)\s*(해설|해석|요약)*\s*(축약|번역|교정).*$/, '').trim() || clean
}

/** Roughly how long a title is, in units of its font size. */
const emsOf = (text: string) => [...text].reduce((sum, char) => sum + (/\s/.test(char) ? 0.3 : char > '\u024f' ? 0.98 : /[A-ZMWmw]/.test(char) ? 0.8 : 0.58), 0)

/** The longer line when a title is broken between words where the two lines come out most even. */
function longerLine(title: string): number {
  const words = title.split(/\s+/)
  return Math.min(...words.map((_, i) => Math.max(emsOf(words.slice(0, i).join(' ')), emsOf(words.slice(i).join(' ')))))
}

export interface SpineText { fontSize: number; lines: 1 | 2; upright: boolean }

/** Fits a title along `length` pixels of a spine `thickness` wide. Thin books and long titles are set sideways. */
export function fitSpineText(title: string, thickness: number, length: number): SpineText {
  const dense = title.match(HANGUL_OR_CJK)?.length ?? 0
  if (dense > 0 && dense >= title.replace(/\s/g, '').length * 0.7 && thickness >= 44) {
    const fontSize = Math.min(thickness * 0.5, length / (dense * 1.08 + (title.length - dense) * 0.4), 28)
    if (fontSize >= 18) return { fontSize: Math.floor(fontSize * 2) / 2, lines: 1, upright: true }
  }
  const one = Math.min(thickness * 0.52, length / emsOf(title), 28)
  const two = Math.min(thickness * 0.4, length / longerLine(title), 26)
  const lines = one >= 19 || one >= two ? 1 : 2
  return { fontSize: Math.max(13, Math.floor((lines === 1 ? one : two) * 2) / 2), lines, upright: false }
}

// ─── Colours ───

type Rgb = [number, number, number]
const css = (color: Rgb) => `rgb(${color.map(Math.round).join(', ')})`
const luminance = (color: Rgb) => {
  const [r, g, b] = color.map(value => { const c = value / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: Rgb, b: Rgb) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05) }
const distance = (a: Rgb, b: Rgb) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const saturation = (color: Rgb) => { const max = Math.max(...color); return max ? (max - Math.min(...color)) / max : 0 }
const CREAM: Rgb = [250, 244, 230]
const INK: Rgb = [30, 26, 24]
const readableOn = (color: Rgb) => contrast(CREAM, color) >= contrast(INK, color) ? CREAM : INK

/** Spine colours from a cover's pixels (RGBA): its main colour, and the colour that stands out most against it. */
export function colorsFromPixels(pixels: ArrayLike<number>): SpineColors {
  const buckets = new Map<number, { count: number; sum: Rgb }>()
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const key = (pixels[i] >> 5) << 6 | (pixels[i + 1] >> 5) << 3 | pixels[i + 2] >> 5
    const bucket = buckets.get(key) ?? { count: 0, sum: [0, 0, 0] as Rgb }
    bucket.count++
    for (let c = 0; c < 3; c++) bucket.sum[c] += pixels[i + c]
    buckets.set(key, bucket)
  }
  const colors = [...buckets.values()].map(({ count, sum }) => ({ count, color: sum.map(value => value / count) as Rgb }))
  if (!colors.length) return { background: css(INK), foreground: css(CREAM), accent: css(CREAM), onAccent: css(INK), detail: css(CREAM) }
  // A coloured area says more about a cover than an equally large grey, white or black one.
  let background = colors.reduce((best, item) => item.count * (0.6 + saturation(item.color)) > best.count * (0.6 + saturation(best.color)) ? item : best).color
  const minimum = pixels.length / 4 * 0.006
  let accent: Rgb | null = null
  let bestScore = 0
  for (const { count, color } of colors) {
    if (count < minimum || contrast(color, background) < 2.2) continue
    const score = Math.sqrt(count) * distance(color, background) * (0.35 + saturation(color))
    if (score > bestScore) { bestScore = score; accent = color }
  }
  const foreground = readableOn(background)
  // Neither light nor dark lettering reads well on a middling colour: deepen or lighten it a little.
  for (let i = 0; i < 12 && contrast(foreground, background) < 5.2; i++) background = background.map(value => foreground === CREAM ? value * 0.94 : value + (255 - value) * 0.06) as Rgb
  accent ??= foreground
  return { background: css(background), foreground: css(foreground), accent: css(accent), onAccent: css(readableOn(accent)), detail: css(contrast(accent, background) >= 4.5 ? accent : foreground) }
}

/** Cloth colours for a book without a cover; `hue` is the one its drawn-up cover uses. */
export function colorsFromHue(hue: number): SpineColors {
  return { background: `oklch(0.42 0.06 ${hue})`, foreground: 'oklch(0.95 0.02 90)', accent: 'oklch(0.8 0.09 85)', onAccent: 'oklch(0.25 0.03 60)', detail: 'oklch(0.85 0.08 85)' }
}

// ─── Layout ───

/** How large the shelf is drawn: books, boards and ornaments together. The reader sets it with a slider. */
export const SHELF_SCALE = { min: 0.5, max: 1.2, step: 0.05, initial: 0.8 }
/** Room beside the books: the case's sides and the space left at both ends of a shelf. */
export const SHELF_EDGES = 72

/** The scale the shelf gets in `room` pixels: a narrow window still holds the widest cover. */
export const fittingScale = (scale: number, room: number) => Math.min(scale, room / (SHELF_EDGES + MAX_BOOK_HEIGHT * 0.8))

export interface ShelfBook extends BookSize { id: string }
export type ShelfItem =
  | { kind: 'book'; id: string; pose: BookPose }
  | { kind: 'stack'; ids: string[] }
export interface Shelf { items: ShelfItem[]; count: number; /** Room is left at the end for an ornament. */ decor: boolean }

/**
 * Books come most recently read first. Those on the top shelf face the reader; the rest stand
 * spine out, some shelves ending in a short pile. Nothing is ever wider than the shelf.
 */
export function layoutShelves(books: ShelfBook[], width: number, maxCovers = 6): Shelf[] {
  if (!books.length || width <= 0) return []
  const shelves: Shelf[] = []
  let used = 0
  let covers = 0
  while (covers < Math.min(books.length, maxCovers)) {
    const next = used + (covers ? COVER_GAP : 0) + books[covers].coverWidth
    if (covers && next > width) break
    used = next
    covers++
  }
  shelves.push({ items: books.slice(0, covers).map(({ id }) => ({ kind: 'book', id, pose: 'cover' })), count: covers, decor: width - used >= DECOR_WIDTH + COVER_GAP })

  let rest = books.slice(covers)
  for (let row = 0; rest.length; row++) {
    const items: ShelfItem[] = []
    // A pile, for shelves with enough books and room to stand most of them.
    const wanted = rest.length >= 8 && width >= 640 ? 3 + row % 2 : 0
    const lying = wanted ? Math.max(...rest.map(book => book.height)) + STACK_GAP : 0
    let space = width - lying
    let standing = 0
    while (standing < rest.length - wanted && rest[standing].thickness <= space) space -= rest[standing++].thickness
    if (!standing) standing = 1
    const upright = rest.slice(0, standing)
    // The last book leans on its neighbours if there is room for it to tilt.
    const last = upright[upright.length - 1]
    const leans = standing >= 4 && space >= leanRoom(last.height)
    if (leans) space -= leanRoom(last.height)
    upright.forEach((book, index) => items.push({ kind: 'book', id: book.id, pose: leans && index === standing - 1 ? 'lean' : 'upright' }))
    rest = rest.slice(standing)
    let count = standing
    if (wanted) {
      const pile: ShelfBook[] = []
      let tall = 0
      while (pile.length < wanted && rest.length && tall + rest[0].thickness <= MAX_BOOK_HEIGHT * 0.86) { tall += rest[0].thickness; pile.push(rest.shift()!) }
      if (pile.length) items.push({ kind: 'stack', ids: pile.sort((a, b) => a.height - b.height).map(book => book.id) })
      count += pile.length
    }
    shelves.push({ items, count, decor: space >= DECOR_WIDTH + STACK_GAP })
  }
  return shelves
}
