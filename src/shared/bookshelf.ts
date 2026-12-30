/**
 * The home screen's bookshelf: how big each book is, what its spine looks like, and where it stands.
 * Everything is worked out from the book itself (length, cover, path), so a book always looks the same.
 */

/**
 * How a spine takes after its cover. `wrap`: the picture runs on round the binding. `art`: a detail
 * of the picture on the cover's colour. `edge`: the cover's bands of colour run on. The others are
 * lettering alone, in the cover's colours.
 */
export type SpineStyle = 'wrap' | 'art' | 'edge' | 'plain' | 'label' | 'band' | 'classic'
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

/** The lettering a book is given, as publishers differ: this cannot be read off a cover. */
export type SpineFont = 'serif' | 'book' | 'sans' | 'heavy' | 'narrow'
export interface SpineDesign {
  style: SpineStyle
  font: SpineFont
  /** A Latin title in capitals. */
  capitals: boolean
  /** The author's name stands above the title rather than below it. */
  authorFirst: boolean
  /** The title in the cover's second colour. */
  tinted: boolean
  /** The picture (if there is one) is at the head of the spine rather than at its foot. */
  artFirst: boolean
}

/** `cover`: what was seen on it (null: no cover). */
export function spineDesign(id: string, cover: CoverReading | null): SpineDesign {
  const hash = bookHash(id)
  const pick = <T>(shift: number, options: readonly T[]): T => options[(hash >>> shift) % options.length]
  const lettering = pick(4, ['plain', 'label', 'band', 'classic', 'plain'] as const)
  const style: SpineStyle = cover?.edge === 'picture' ? 'wrap'
    : cover?.top || cover?.bottom ? 'edge'
      : cover?.art && hash % 5 < 4 ? 'art' : lettering
  return {
    style,
    font: pick(8, ['serif', 'sans', 'book', 'heavy', 'narrow'] as const),
    capitals: pick(12, [true, false, false]),
    authorFirst: style !== 'label' && pick(15, [true, false]),
    // Over a picture only the plainest lettering is easy to read.
    tinted: style !== 'wrap' && pick(18, [true, false]),
    artFirst: pick(21, [true, false])
  }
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

/** Part of a cover, as fractions of its width and height. */
export interface CoverArea { x: number; y: number; width: number; height: number }
export interface CoverReading {
  colors: SpineColors
  /** What the cover has along its left edge, where it turns into the spine. */
  edge: 'plain' | 'picture'
  /** A frame of one colour round the picture, as a fraction of the cover's width: the picture begins inside it. */
  frame: number
  /** Bands of another colour across the top and bottom of that edge, as fractions of the height. */
  top: { size: number; color: string } | null
  bottom: { size: number; color: string } | null
  /** The most eventful square of the cover's picture; null for a cover of lettering and flat colour. */
  art: CoverArea | null
}

/** Where a cover is looked at for the colour of its edge: past a thin border, before the title. */
const EDGE_FROM = 0.05
const EDGE_TO = 0.13
/** The side of the picture square, as a fraction of the cover's width. */
const ART_SIDE = 0.42
/** Bits of colour variety that tell a picture from lettering on a flat ground. */
const PICTURE_VARIETY = 2.4
/** What a detail must reach, less what its lettering costs it, to be worth showing. */
const ART_VARIETY = 2.8

/** How varied the colours in part of a picture are: near 0 for a flat ground, about 1 for lettering on it, above 2 for most pictures. */
function variety(pixels: ArrayLike<number>, width: number, x0: number, x1: number, y0: number, y1: number): number {
  const counts = new Uint16Array(512)
  for (let y = y0; y < y1; y++) for (let i = (y * width + x0) * 4, end = (y * width + x1) * 4; i < end; i += 4) {
    counts[(pixels[i] >> 5) << 6 | (pixels[i + 1] >> 5) << 3 | pixels[i + 2] >> 5]++
  }
  const total = (x1 - x0) * (y1 - y0)
  let bits = 0
  for (const count of counts) if (count) bits -= count / total * Math.log2(count / total)
  return bits
}

/** How much of part of a picture is hard edges, as lettering has: the share of pixels that differ sharply from their neighbour. */
function sharpness(pixels: ArrayLike<number>, width: number, x0: number, x1: number, y0: number, y1: number): number {
  let sharp = 0
  for (let y = y0; y < y1; y++) for (let i = (y * width + x0) * 4, end = (y * width + x1 - 1) * 4; i < end; i += 4) {
    const red = pixels[i] - pixels[i + 4], green = pixels[i + 1] - pixels[i + 5], blue = pixels[i + 2] - pixels[i + 6]
    if (red * red + green * green + blue * blue > 70 * 70) sharp++
  }
  return sharp / ((x1 - x0) * (y1 - y0))
}

/** Looks at a small copy of a cover (RGBA) for what its spine should take from it. */
export function readCover(pixels: ArrayLike<number>, width: number, height: number): CoverReading {
  const pixel = (x: number, y: number) => { const i = (y * width + x) * 4; return [pixels[i], pixels[i + 1], pixels[i + 2]] as Rgb }
  const from = Math.floor(width * EDGE_FROM)
  const to = Math.max(from + 2, Math.ceil(width * EDGE_TO))
  // The edge row by row: its colour, and whether it is of one colour.
  const rows = Array.from({ length: height }, (_, y) => {
    const cells = Array.from({ length: to - from }, (_, k) => pixel(from + k, y))
    const color = [0, 1, 2].map(c => cells.reduce((sum, cell) => sum + cell[c], 0) / cells.length) as Rgb
    return { color, even: cells.every(cell => distance(cell, color) < 34) }
  })
  // The colour most of the edge has.
  let ground: Rgb = rows[0].color
  let share = 0
  for (const { color } of rows) {
    const near = rows.filter(row => row.even && distance(row.color, color) < 44).length / height
    if (near > share) { share = near; ground = color }
  }
  const band = (order: typeof rows): { size: number; color: string } | null => {
    // A thin frame round the cover is not a band.
    const start = Math.round(height * 0.03)
    const first = order[start]
    if (!first.even || distance(first.color, ground) < 60) return null
    let end = start
    while (end < height && order[end].even && distance(order[end].color, first.color) < 40) end++
    const size = end / height
    return size >= 0.08 && size <= 0.4 ? { size, color: css(first.color) } : null
  }
  const plain = share >= 0.5
  const side = Math.max(4, Math.round(width * ART_SIDE))
  // Nor should the square take in what surrounds a picture set on a plain ground.
  const groundShare = (left: number, upper: number) => {
    let count = 0
    for (let y = upper; y < upper + side; y += 2) for (let x = left; x < left + side; x += 2) if (distance(pixel(x, y), ground) < 24) count++
    return count * 4 / (side * side)
  }
  let art: CoverArea | null = null
  let most = ART_VARIETY
  for (let y = Math.round(height * 0.04); y + side <= height * 0.96; y += 4) for (let x = Math.round(width * 0.06); x + side <= width * 0.94; x += 4) {
    // Cut-off words would look like a mistake: keep away from lettering where the picture allows it.
    const found = variety(pixels, width, x, x + side, y, y + side) - 7 * sharpness(pixels, width, x, x + side, y, y + side) - (plain ? 4 * groundShare(x, y) : 0)
    if (found > most) { most = found; art = { x: x / width, y: y / height, width: side / width, height: side / height } }
  }
  // A frame: the outermost columns are of one colour, and it ends before the edge that was looked at.
  const evenColumn = (x: number) => rows.every((_, y) => distance(pixel(x, y), pixel(0, height >> 1)) < 40)
  let frame = 0
  while (frame < to && evenColumn(frame)) frame++
  const edge = !plain && variety(pixels, width, 0, to, 0, height) > PICTURE_VARIETY ? 'picture' : 'plain'
  return {
    colors: colorsFromPixels(pixels, plain ? ground : undefined),
    edge,
    // One column more: the frame's inner line is blurred in the small copy.
    frame: frame && frame < to ? (frame + 1) / width : 0,
    top: plain ? band(rows) : null,
    bottom: plain ? band([...rows].reverse()) : null,
    art
  }
}

/**
 * Spine colours from a cover's pixels (RGBA): its main colour (or the `ground` it is known to have
 * at the binding), and the colour that stands out most against it.
 */
export function colorsFromPixels(pixels: ArrayLike<number>, ground?: Rgb): SpineColors {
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
  let background = ground ?? colors.reduce((best, item) => item.count * (0.6 + saturation(item.color)) > best.count * (0.6 + saturation(best.color)) ? item : best).color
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
  return { background: css(background), foreground: css(foreground), accent: css(accent), onAccent: css(readableOn(accent)), detail: css(contrast(accent, background) >= 5.5 ? accent : foreground) }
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

/** The lamp stands at the left end of the top shelf, where the light on the books comes from. */
export const LAMP_WIDTH = 128

export interface ShelfBook extends BookSize { id: string }
export type ShelfItem =
  | { kind: 'book'; id: string; pose: BookPose }
  | { kind: 'stack'; ids: string[] }
export interface Shelf { items: ShelfItem[]; count: number; /** Room is left at the end for an ornament. */ decor: boolean; /** It begins with the lamp. */ lamp: boolean }

/**
 * Books come most recently read first. Those on the top shelf face the reader; the rest stand
 * spine out, some shelves ending in a short pile. Nothing is ever wider than the shelf.
 */
export function layoutShelves(books: ShelfBook[], width: number, maxCovers = 6): Shelf[] {
  if (!books.length || width <= 0) return []
  const shelves: Shelf[] = []
  const lamp = lampRoom(books, width)
  let used = lamp
  let covers = 0
  while (covers < Math.min(books.length, maxCovers)) {
    const next = used + (covers ? COVER_GAP : 0) + books[covers].coverWidth
    if (covers && next > width) break
    used = next
    covers++
  }
  shelves.push({ items: books.slice(0, covers).map(({ id }) => ({ kind: 'book', id, pose: 'cover' })), count: covers, decor: width - used >= DECOR_WIDTH + COVER_GAP, lamp: lamp > 0 })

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
    shelves.push({ items, count, decor: space >= DECOR_WIDTH + STACK_GAP, lamp: false })
  }
  return shelves
}

/** A shelf too narrow for the lamp and a book goes without the lamp. */
const lampRoom = (books: ShelfBook[], width: number) => width >= LAMP_WIDTH + Math.max(...books.map(book => book.coverWidth)) ? LAMP_WIDTH : 0

/**
 * Books in an order of the reader's choosing, from left to right and top to bottom. Every shelf mixes
 * spines with a few covers or a short pile, so that a long row does not become a wall of spines.
 */
export function arrangeShelves(books: ShelfBook[], width: number): Shelf[] {
  if (!books.length || width <= 0) return []
  const shelves: Shelf[] = []
  const lamp = lampRoom(books, width)
  let rest = books
  for (let row = 0; rest.length; row++) {
    const items: ShelfItem[] = []
    const widestCover = Math.max(...rest.map(book => book.coverWidth)) + COVER_GAP
    const start = row === 0 ? lamp : 0
    let space = width - start
    let count = 0
    const roomy = rest.length >= 6 && space >= 560
    // Covers take at most two fifths of a shelf.
    const facing = roomy && row % 3 !== 2 ? Math.max(1, Math.min(row % 3 === 0 ? 3 : 2, Math.floor(space * 0.4 / widestCover))) : 0
    const lying = roomy && row % 3 !== 0 && rest.length - facing >= 7 && space - facing * widestCover >= 640 ? 3 : 0
    const face = () => {
      for (const book of rest.slice(0, facing)) { items.push({ kind: 'book', id: book.id, pose: 'cover' }); space -= book.coverWidth + COVER_GAP; count++ }
      rest = rest.slice(facing)
    }
    if (row % 3 === 1) face()
    const kept = (row % 3 === 0 ? facing * widestCover : 0) + (lying ? Math.max(...rest.map(book => book.height)) + STACK_GAP : 0)
    const after = (row % 3 === 0 ? facing : 0) + lying
    let standing = 0
    while (standing < rest.length - after && rest[standing].thickness <= space - kept) space -= rest[standing++].thickness
    if (!standing && !count && !after) standing = 1
    const last = rest[standing - 1]
    const leans = standing >= 4 && space - kept >= leanRoom(last.height)
    if (leans) space -= leanRoom(last.height)
    rest.slice(0, standing).forEach((book, index) => items.push({ kind: 'book', id: book.id, pose: leans && index === standing - 1 ? 'lean' : 'upright' }))
    count += standing
    rest = rest.slice(standing)
    if (row % 3 === 0) face()
    if (lying) {
      const pile: ShelfBook[] = []
      let tall = 0
      while (pile.length < lying && rest.length && tall + rest[0].thickness <= MAX_BOOK_HEIGHT * 0.86) { tall += rest[0].thickness; pile.push(rest[0]); rest = rest.slice(1) }
      items.push({ kind: 'stack', ids: pile.sort((a, b) => a.height - b.height).map(book => book.id) })
      space -= Math.max(...pile.map(book => book.height)) + STACK_GAP
      count += pile.length
    }
    shelves.push({ items, count, decor: space >= DECOR_WIDTH + STACK_GAP, lamp: start > 0 })
  }
  return shelves
}

// ─── Order ───

export const SHELF_ORDERS = ['recent', 'length', 'color', 'author', 'title'] as const
export type ShelfOrder = typeof SHELF_ORDERS[number]
export interface SortableBook { path: string; title: string; author: string | null; pages: number | null; colors: { background: string } }

/** The first author as filed in a library: a Latin name by its surname. */
function filedAuthor(author: string | null): string {
  const first = author?.split(/[,;&]/)[0].trim() ?? ''
  if (!/^[\u0000-\u024f]+$/.test(first)) return first
  const words = first.split(/\s+/)
  return [words.pop(), ...words].join(' ')
}
const filedTitle = (title: string) => spineTitle(title).replace(/^(the|an?)\s+/i, '').replace(/^[^\p{L}\p{N}]+/u, '')

/** Red, green and blue (0 to 1) of the two notations spine colours are written in. */
function rgbOf(color: string): Rgb {
  const [a = 0, b = 0, c = 0] = (color.match(/[\d.]+/g) ?? []).map(Number)
  if (!color.startsWith('oklch')) return [a / 255, b / 255, c / 255]
  const [x, y] = [b * Math.cos(c * Math.PI / 180), b * Math.sin(c * Math.PI / 180)]
  const [l, m, s] = [a + 0.3963 * x + 0.2158 * y, a - 0.1056 * x - 0.0639 * y, a - 0.0895 * x - 1.2915 * y].map(value => value ** 3)
  return [4.0767 * l - 3.3077 * m + 0.2310 * s, -1.2684 * l + 2.6098 * m - 0.3413 * s, -0.0042 * l - 0.7034 * m + 1.7076 * s]
    .map(value => clamp(value <= 0.0031 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055, 0, 1)) as Rgb
}

const HUES: Array<[until: number, name: string]> = [[22, '빨강'], [48, '주황'], [72, '노랑'], [176, '초록'], [255, '파랑'], [300, '보라'], [345, '분홍']]

/** Where a colour comes in the row: around the rainbow from red, then from white to black. */
export function colorPlace(color: string): { rank: number; name: string } {
  const [r, g, b] = rgbOf(color)
  const [max, min] = [Math.max(r, g, b), Math.min(r, g, b)]
  const spread = max - min
  const light = (max + min) / 2
  // Too pale, too dark or too dull to be called a colour.
  if (spread < 0.09 || (light > 0.74 && spread < 0.25) || spread / (1 - Math.abs(2 * light - 1)) < 0.16) return { rank: 1000 + (1 - light) * 100, name: light > 0.72 ? '흰색' : light > 0.25 ? '회색' : '검정' }
  const hue = (60 * (max === r ? (g - b) / spread : max === g ? 2 + (b - r) / spread : 4 + (r - g) / spread) + 360) % 360
  const turned = hue >= 345 ? hue - 360 : hue
  return { rank: turned + 15, name: HUES.find(([until]) => turned < until)?.[1] ?? '빨강' }
}

const byName = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' })

/** `books` come most recently read first, and stay so where the order does not tell them apart. */
export function sortBooks<T extends SortableBook>(books: T[], order: ShelfOrder): T[] {
  if (order === 'recent') return books
  const compare: Record<Exclude<ShelfOrder, 'recent'>, (a: T, b: T) => number> = {
    length: (a, b) => (a.pages ?? Infinity) === (b.pages ?? Infinity) ? 0 : (a.pages ?? Infinity) - (b.pages ?? Infinity),
    color: (a, b) => colorPlace(a.colors.background).rank - colorPlace(b.colors.background).rank,
    // Books without an author come last.
    author: (a, b) => Number(!a.author) - Number(!b.author) || byName.compare(filedAuthor(a.author), filedAuthor(b.author)),
    title: (a, b) => byName.compare(filedTitle(a.title), filedTitle(b.title))
  }
  return [...books].sort(compare[order])
}

const INITIALS = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'
function initial(name: string): string {
  const char = name[0] ?? ''
  const syllable = char.charCodeAt(0) - 0xac00
  return syllable >= 0 && syllable < 11172 ? INITIALS[Math.floor(syllable / 588)] : char.normalize('NFD')[0]?.toUpperCase() ?? ''
}

/** What the plate under a shelf says about its books, given in order: where the shelf begins and ends. */
export function shelfLabel(books: SortableBook[], order: Exclude<ShelfOrder, 'recent'>): string {
  const nameOf = (book: SortableBook) => {
    if (order === 'length') return book.pages ? String(book.pages) : ''
    if (order === 'color') return colorPlace(book.colors.background).name
    return initial(order === 'author' ? filedAuthor(book.author) : filedTitle(book.title))
  }
  const names = books.map(nameOf).filter(Boolean)
  if (!names.length) return order === 'length' ? '분량 모름' : order === 'author' ? '저자 모름' : '서가'
  const [first, last] = [names[0], names[names.length - 1]]
  return `${first === last ? first : `${first} – ${last}`}${order === 'length' ? '쪽' : ''}`
}
