import { app, nativeImage } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import JSZip from 'jszip'
import { DOMParser, type Element as XmlElement } from '@xmldom/xmldom'
import { readFileTolerant } from './safe-read'
import { readCommentaryEpub } from './commentary-epub'
import { readCustomCover } from './custom-cover-service'
import { getBookIntro, writeBookIntro } from './book-intro-service'
import { getEpubReadingProgress } from './epub-reading-progress-service'
import { getPdfReadingProgress } from './pdf-reading-progress-service'
import { estimatePages } from '../shared/bookshelf'

export type RecentFileStatus = 'ok' | 'missing' | 'offline'
export interface RecentFileInfo { filePath: string; status: RecentFileStatus }
export interface RecentFileCover {
  title: string | null
  author: string | null
  cover: string | null
  /** The id reading positions, highlights and coach cards are stored under (null: unreadable). */
  documentId?: string | null
  /** True when `cover` is one the user chose rather than the book's own. */
  customCover?: boolean
  /** For a PDF: whether its first page was drawn as `cover` ('page'), or could not be ('none'). */
  pageCover?: 'page' | 'none'
  /** True when the window should draw the PDF's first page and hand it to `saveRecentPageCover`. */
  wantsPageCover?: boolean
  /** About how many printed pages it has, for the thickness of its spine (null: not known yet). */
  pages?: number | null
  /** The publisher's description, from the EPUB or the front matter. */
  description?: string | null
  /** How the text begins, for a book without a description. */
  excerpt?: string | null
}

/** What the bookshelf shows about a book before it is opened. */
export interface RecentFileDetails {
  pages: number | null
  description: string | null
  excerpt: string | null
  /** Written by the AI because the user asked for it. */
  intro: string | null
  /** 0 to 1. */
  progress: number | null
  chapter: string | null
  page: number | null
  lastReadAt: number | null
}

const STAT_TIMEOUT_MS = 2500
const COVER_WIDTH = 480
const MAX_COVER_IMAGE_BYTES = 30 * 1024 * 1024

const withTimeout = <T>(promise: Promise<T>, ms: number) => new Promise<T>((resolve, reject) => {
  const timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })), ms)
  promise.then(value => { clearTimeout(timer); resolve(value) }, error => { clearTimeout(timer); reject(error) })
})

/** The mount point of a file under /Volumes, or null for files on the startup disk. */
function volumeRoot(filePath: string): string | null {
  const parts = path.resolve(filePath).split(path.sep)
  return parts[1] === 'Volumes' && parts[2] ? path.join('/', 'Volumes', parts[2]) : null
}

async function fileStatus(filePath: string): Promise<RecentFileStatus> {
  try {
    const stat = await withTimeout(fs.stat(filePath), STAT_TIMEOUT_MS)
    return stat.isFile() ? 'ok' : 'missing'
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ETIMEDOUT') return 'offline'
    const root = volumeRoot(filePath)
    if (root) {
      // An unmounted NAS or external drive is not the same as a deleted file.
      try { await withTimeout(fs.access(root), STAT_TIMEOUT_MS) } catch { return 'offline' }
    }
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'offline'
  }
}

export async function getRecentFileInfo(paths: string[]): Promise<RecentFileInfo[]> {
  return Promise.all(paths.map(async filePath => ({ filePath, status: await fileStatus(filePath) })))
}

// ─── Covers ───

const coverDir = () => path.join(app.getPath('userData'), 'covers')
const memoryCache = new Map<string, RecentFileCover>()
const pending = new Map<string, Promise<RecentFileCover>>()

const elements = (node: { getElementsByTagName(name: string): ArrayLike<XmlElement> }, name: string) =>
  Array.from(node.getElementsByTagName(name) as ArrayLike<XmlElement>)
const firstText = (node: Parameters<typeof elements>[0], ...names: string[]) => {
  for (const name of names) {
    const text = elements(node, name)[0]?.textContent?.trim()
    if (text) return text
  }
  return null
}

function resolveZipPath(base: string, href: string) {
  const decoded = decodeURIComponent(href.split('#')[0])
  return path.posix.normalize(path.posix.join(path.posix.dirname(base), decoded)).replace(/^\/+/, '')
}

function findEntry(zip: JSZip, name: string) {
  return zip.file(name) ?? zip.file(new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'))[0] ?? null
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”' }
function htmlText(html: string): string {
  return html
    .replace(/<(style|script|head|rt|rp)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/(p|div|h[1-6]|li|blockquote|tr)\s*>|<br\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (whole, name: string) => {
      if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole
      const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/[ \t\r\u00a0]+/g, ' ').replace(/ ?\n[ \n]*/g, '\n').trim()
}

/** Converters leave notes such as "Compiled from sources in /Users/…" where the description belongs. */
const realDescription = (text: string) => text.length < 20 || /(^|\s)(~|\/(Users|Volumes|home|tmp|private))\/|[A-Z]:\\/.test(text) ? null : text.slice(0, 3000)

const MAX_EXCERPT = 420
const FRONT_MATTER = /copyright|©|all rights reserved|\bisbn\b|저작권|판권|무단 ?(전재|복제)|translated by|table of contents/i

/** The first real sentences: headings, title pages and copyright notices are passed over. */
function excerptOf(text: string): string | null {
  let excerpt = ''
  for (const line of text.slice(0, 60_000).split('\n')) {
    const paragraph = line.trim()
    if (paragraph.length < 60 || FRONT_MATTER.test(paragraph)) continue
    excerpt = excerpt ? `${excerpt}\n${paragraph}` : paragraph
    if (excerpt.length >= 200) break
  }
  if (!excerpt) return null
  return excerpt.length > MAX_EXCERPT ? `${excerpt.slice(0, MAX_EXCERPT).trimEnd()}…` : excerpt
}

/** An EPUB's text in reading order. */
async function epubText(zip: JSZip, opfPath: string, opf: ReturnType<DOMParser['parseFromString']>): Promise<string> {
  const hrefs = new Map(elements(opf, 'item').map(item => [item.getAttribute('id'), item.getAttribute('href')]))
  const parts: string[] = []
  for (const itemref of elements(opf, 'itemref')) {
    const href = hrefs.get(itemref.getAttribute('idref'))
    const html = href ? await findEntry(zip, resolveZipPath(opfPath, href))?.async('string') : null
    if (html) parts.push(htmlText(html))
  }
  return parts.join('\n')
}

async function openEpub(buffer: Buffer) {
  const zip = await JSZip.loadAsync(buffer)
  const container = await findEntry(zip, 'META-INF/container.xml')?.async('string')
  const opfPath = container?.match(/full-path\s*=\s*["']([^"']+)["']/i)?.[1]
  const opfText = opfPath ? await findEntry(zip, opfPath)?.async('string') : null
  return opfPath && opfText ? { zip, opfPath, opf: new DOMParser().parseFromString(opfText, 'application/xml') } : null
}

async function epubCover(buffer: Buffer): Promise<RecentFileCover> {
  const book = await openEpub(buffer)
  if (!book) return { title: null, author: null, cover: null, pages: null }
  const { zip, opfPath, opf } = book
  const title = firstText(opf, 'dc:title', 'title')
  const author = firstText(opf, 'dc:creator', 'creator')
  // Some books carry their description as escaped HTML.
  const description = realDescription(htmlText(firstText(opf, 'dc:description', 'description') ?? ''))
  const text = await epubText(zip, opfPath, opf).catch(() => '')
  const about = { title, author, description, pages: text ? estimatePages(text) : null, excerpt: excerptOf(text) }
  const items = elements(opf, 'item')
  const isImage = (item: XmlElement) => /^image\//i.test(item.getAttribute('media-type') ?? '') || /\.(jpe?g|png|gif|webp)$/i.test(item.getAttribute('href') ?? '')

  // EPUB 3 cover-image property, then the EPUB 2 <meta name="cover">, then name heuristics.
  let coverItem = items.find(item => /(^|\s)cover-image(\s|$)/.test(item.getAttribute('properties') ?? ''))
  if (!coverItem) {
    const coverId = elements(opf, 'meta').find(meta => meta.getAttribute('name') === 'cover')?.getAttribute('content')
    if (coverId) coverItem = items.find(item => item.getAttribute('id') === coverId && isImage(item))
  }
  if (!coverItem) coverItem = items.find(item => isImage(item) && /cover/i.test(`${item.getAttribute('id')} ${item.getAttribute('href')}`))
  let imagePath = coverItem?.getAttribute('href') ? resolveZipPath(opfPath, coverItem.getAttribute('href')!) : null

  // Some books only reference the cover image from the first (cover) page.
  if (!imagePath) {
    const firstSpine = elements(opf, 'itemref')[0]?.getAttribute('idref')
    const page = items.find(item => item.getAttribute('id') === firstSpine)
    const pagePath = page?.getAttribute('href') ? resolveZipPath(opfPath, page.getAttribute('href')!) : null
    const html = pagePath ? await findEntry(zip, pagePath)?.async('string') : null
    const src = html?.match(/<(?:img|image)\b[^>]*?(?:src|xlink:href|href)\s*=\s*["']([^"']+)["']/i)?.[1]
    if (pagePath && src) imagePath = resolveZipPath(pagePath, src)
  }

  const entry = imagePath ? findEntry(zip, imagePath) : null
  if (!entry) return { ...about, cover: null }
  const bytes = await entry.async('nodebuffer')
  if (bytes.length > MAX_COVER_IMAGE_BYTES) return { ...about, cover: null }
  const image = nativeImage.createFromBuffer(bytes)
  if (image.isEmpty()) return { ...about, cover: null }
  const resized = image.getSize().width > COVER_WIDTH ? image.resize({ width: COVER_WIDTH, quality: 'good' }) : image
  return { ...about, cover: `data:image/jpeg;base64,${resized.toJPEG(82).toString('base64')}` }
}

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')

/** The same id readDocumentFile gives the book, so per-book data can be found from the home screen. */
async function epubDocumentId(buffer: Buffer): Promise<string | null> {
  try { return sha256(await readCommentaryEpub(buffer, false)) } catch { return null }
}

const plainMarkdown = (content: string) => content
  .replace(/^---\s*\n[\s\S]*?\n---\s*\n/, '')
  .replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, '')
  .replace(/^#+\s.*$/gm, '')
  .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/[*_`>]/g, '')

async function markdownTitle(filePath: string): Promise<RecentFileCover> {
  const content = await readFileTolerant(filePath, 'utf-8')
  const text = content.slice(0, 8000)
  const frontmatter = text.match(/^---\s*\n([\s\S]*?)\n---/)?.[1] ?? ''
  const unquote = (value?: string) => value?.trim().replace(/^["']|["']$/g, '') || null
  const title = unquote(frontmatter.match(/^title:\s*(.+)$/m)?.[1]) ?? unquote(text.match(/^#\s+(.+)$/m)?.[1])
  const author = unquote(frontmatter.match(/^author:\s*(.+)$/m)?.[1])
  const description = unquote(frontmatter.match(/^(?:description|abstract|subtitle):\s*([^|>\s].*)$/m)?.[1])
  const body = plainMarkdown(content)
  return { title, author, cover: null, description, pages: estimatePages(body), excerpt: excerptOf(body), documentId: sha256(content.replace(/\r\n/g, '\n')) }
}

const isPdf = (filePath: string) => path.extname(filePath).toLowerCase() === '.pdf'

async function readCover(filePath: string): Promise<RecentFileCover> {
  const extension = path.extname(filePath).toLowerCase()
  if (isPdf(filePath)) return { title: null, author: null, cover: null, documentId: sha256(await readFileTolerant(filePath)) }
  if (extension !== '.epub') return markdownTitle(filePath)
  const buffer = await readFileTolerant(filePath)
  const [cover, documentId] = await Promise.all([epubCover(buffer), epubDocumentId(buffer)])
  return { ...cover, documentId }
}

async function saveCache(cacheFile: string, result: RecentFileCover) {
  try {
    await fs.mkdir(coverDir(), { recursive: true })
    await fs.writeFile(cacheFile, JSON.stringify(result))
  } catch (error) { console.error('[Covers] Could not cache cover:', error) }
}

/** A file's covers are cached by path, size and modification time. */
async function coverKey(filePath: string): Promise<string> {
  const stat = await withTimeout(fs.stat(filePath), STAT_TIMEOUT_MS)
  return createHash('sha1').update(`${path.resolve(filePath)}\0${stat.size}\0${stat.mtimeMs}`).digest('hex')
}

/** The book's own cover and metadata. */
async function loadCover(filePath: string): Promise<RecentFileCover> {
  const key = await coverKey(filePath)
  const cached = memoryCache.get(key)
  if (cached) return cached
  const cacheFile = path.join(coverDir(), `${key}.json`)
  try {
    const stored = JSON.parse(await fs.readFile(cacheFile, 'utf-8')) as RecentFileCover
    // Entries cached before the bookshelf know nothing of the book's length or text: read it again, once.
    if (stored.pages === undefined && !isPdf(filePath)) throw new Error('outdated')
    // Entries cached before custom covers existed have no document id yet: work it out once.
    if (stored.documentId === undefined) {
      stored.documentId = (await readCover(filePath)).documentId ?? null
      await saveCache(cacheFile, stored)
    }
    memoryCache.set(key, stored)
    return stored
  } catch { /* not cached yet, or outdated */ }

  const result = await readCover(filePath)
  memoryCache.set(key, result)
  await saveCache(cacheFile, result)
  return result
}

function loadCoverOnce(filePath: string): Promise<RecentFileCover> {
  const existing = pending.get(filePath)
  if (existing) return existing
  const task = loadCover(filePath).finally(() => pending.delete(filePath))
  pending.set(filePath, task)
  return task
}

/** The id the book's data is stored under, for setting or removing its custom cover. */
export async function getRecentFileDocumentId(filePath: string): Promise<string> {
  const documentId = (await loadCoverOnce(filePath)).documentId
  if (!documentId) throw new Error('이 책을 읽을 수 없어 커버를 바꿀 수 없습니다.')
  return documentId
}

export async function getRecentFileCover(filePath: string): Promise<RecentFileCover> {
  try {
    let base = await loadCoverOnce(filePath)
    // A PDF's length is known once it has been opened.
    if (isPdf(filePath) && base.documentId) base = { ...base, pages: getPdfReadingProgress(base.documentId, filePath)?.pageCount || null }
    const custom = await readCustomCover(base.documentId)
    if (custom) return { ...base, cover: custom, customCover: true }
    return { ...base, customCover: false, wantsPageCover: isPdf(filePath) && !base.pageCover }
  } catch (error) {
    console.error(`[Covers] Could not read cover for ${filePath}:`, error)
    return { title: null, author: null, cover: null }
  }
}

export async function getRecentFileDetails(filePath: string): Promise<RecentFileDetails> {
  const { documentId, pages = null, description = null, excerpt = null } = await loadCoverOnce(filePath)
  const details: RecentFileDetails = { pages, description, excerpt, intro: getBookIntro(documentId), progress: null, chapter: null, page: null, lastReadAt: null }
  if (!documentId) return details
  if (isPdf(filePath)) {
    const read = getPdfReadingProgress(documentId, filePath)
    if (!read) return details
    return { ...details, pages: read.pageCount || null, page: read.page, progress: read.pageCount ? Math.min(1, read.page / read.pageCount) : null, lastReadAt: read.updatedAt }
  }
  if (path.extname(filePath).toLowerCase() !== '.epub') return details
  const read = getEpubReadingProgress({ documentId, filePath })
  return read ? { ...details, progress: read.progress ?? null, chapter: read.chapterLabel ?? null, lastReadAt: read.updatedAt } : details
}

/** Has the AI write an introduction. A PDF's text comes from the window, where PDFium runs. */
export async function writeRecentFileIntro(filePath: string, pdfText?: string): Promise<string> {
  const { documentId, title, author } = await loadCoverOnce(filePath)
  if (!documentId) throw new Error('이 책을 읽을 수 없습니다.')
  let text = ''
  if (isPdf(filePath)) text = typeof pdfText === 'string' ? pdfText : ''
  else if (path.extname(filePath).toLowerCase() === '.epub') {
    const book = await openEpub(await readFileTolerant(filePath))
    if (book) text = await epubText(book.zip, book.opfPath, book.opf)
  } else text = plainMarkdown(await readFileTolerant(filePath, 'utf-8'))
  return writeBookIntro({ documentId, title: title ?? path.basename(filePath, path.extname(filePath)), author, text })
}

/** The bytes of a PDF in the library, for drawing its cover (PDFium runs in the window, not here). */
export async function readRecentPdf(filePath: string): Promise<Buffer> {
  if (!isPdf(filePath)) throw new Error('Not a PDF')
  return readFileTolerant(filePath)
}

/** Keeps the drawn first page of a PDF as its cover; null if it could not be drawn, so that it is not tried again. */
export async function saveRecentPageCover(filePath: string, image: string | null): Promise<RecentFileCover> {
  if (!isPdf(filePath)) throw new Error('Not a PDF')
  if (image !== null && !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(image)) throw new Error('Not a cover image')
  const base = await loadCoverOnce(filePath)
  const key = await coverKey(filePath)
  const result: RecentFileCover = { ...base, cover: image, pageCover: image ? 'page' : 'none' }
  memoryCache.set(key, result)
  await saveCache(path.join(coverDir(), `${key}.json`), result)
  return getRecentFileCover(filePath)
}
