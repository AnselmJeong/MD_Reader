import type { CSSProperties } from 'react'
import { fitSpineText, spineTitle, type SpineFont } from '../../../../shared/bookshelf'
import { coverHue, format, type LibraryBook } from './book'

export function CoverFace({ book }: { book: LibraryBook }) {
  if (book.cover) return <img className="book-cover-image" src={book.cover} alt="" draggable={false} />
  return <div className="book-cover-placeholder" style={{ '--cover-hue': coverHue(book.path) } as CSSProperties} aria-hidden="true">
    <span>{format(book.path)}</span>
    <strong>{book.title}</strong>
    {book.author && <small>{book.author}</small>}
    <i />
  </div>
}

const LATIN = /^[\u0000-\u024f]+$/

/** The first author, or only the surname when the full name is too long for a spine. */
function spineAuthor(author: string | null): string {
  const first = author?.split(/[,;&]/)[0].trim() ?? ''
  return first.length > 9 && LATIN.test(first) ? first.split(' ').pop()! : first.slice(0, 14)
}

/** What each design keeps clear at the head and foot of the spine (see .spine-face in bookshelf.css). */
function insets(book: LibraryBook, picture: number, bands: number): [head: number, foot: number] {
  const { size: { height }, design, edges } = book
  switch (design.style) {
    case 'wrap': return [picture + 4, 14]
    case 'art': return design.artFirst ? [picture + 12, 14] : [16, picture + 10]
    case 'edge': return [edges?.top ? edges.top.size * height * bands + 10 : 18, edges?.bottom ? edges.bottom.size * height * bands + 10 : 14]
    case 'band': return [32, 18]
    case 'classic': return [32, 26]
    default: return [18, 14]
  }
}

/** Wide lettering takes more of the spine's length than fitSpineText reckons with. */
const FONT_WIDTH: Record<SpineFont, number> = { serif: 1, book: 0.96, sans: 1.02, heavy: 1.1, narrow: 1 }

/** `flat`: lying in a pile, where every title reads along the spine. */
export function SpineFace({ book, flat = false }: { book: LibraryBook; flat?: boolean }) {
  const { design, colors, edges } = book
  const { thickness, height } = book.size
  const { style } = design
  const plainTitle = spineTitle(book.title)
  const author = spineAuthor(book.author)
  // The author has at most a third of the spine; the title gets what is left between the margins.
  const authorEms = [...author].reduce((sum, char) => sum + (char <= '\u024f' ? 0.62 : 1), 0)
  const authorSize = Math.max(11, Math.min(15, thickness * 0.3, height * 0.29 / authorEms))
  const authorLength = author ? Math.min(height * 0.32, authorEms * authorSize + 4) + 10 : 0
  const fit = (title: string, picture: number, bands = 1) => {
    const [head, foot] = insets(book, picture, bands)
    const label = style === 'label' ? 16 : 0
    const text = fitSpineText(title, (flat ? Math.min(thickness, 43) : thickness) - label / 2, (height - head - foot - label - authorLength) * 0.95 / FONT_WIDTH[design.font])
    return { title, picture, bands, head, foot, text }
  }
  // The picture or the bands are as large as they can be without making the title hard to read.
  const sizes = style === 'wrap' ? [height * 0.3, height * 0.2, height * 0.12] : style === 'art' ? [thickness, thickness * 0.7, thickness * 0.45] : [0]
  const fitAll = (title: string) => style === 'edge' ? [1, 0.7, 0.45].map(bands => fit(title, 0, bands)) : sizes.map(size => fit(title, size))
  const legible = (options: ReturnType<typeof fitAll>) => options.find(option => option.text.fontSize >= 17)
  const fits = fitAll(plainTitle)
  // Capitals take more room: only where they stay as easy to read.
  const { title, picture, bands, head, foot, text } = (design.capitals && LATIN.test(plainTitle) && legible(fitAll(plainTitle.toUpperCase()))) || legible(fits) || fits[fits.length - 1]
  const name = author && <span className="spine-author" style={{ fontSize: authorSize, maxHeight: height * 0.32 }}>{author}</span>
  return <span className="spine-face" data-style={style} data-font={design.font} data-tinted={design.tinted ? '' : undefined} data-upright={text.upright ? '' : undefined} aria-hidden="true" style={{
    width: thickness, height, paddingTop: head, paddingBottom: foot,
    '--spine-bg': colors.background, '--spine-fg': colors.foreground,
    '--spine-accent': colors.accent, '--spine-detail': colors.detail, '--spine-on-accent': colors.onAccent
  } as CSSProperties}>
    {style === 'edge' && edges?.top && <i className="spine-edge" style={{ top: 0, height: edges.top.size * height * bands, background: edges.top.color }} />}
    {style === 'edge' && edges?.bottom && <i className="spine-edge" style={{ bottom: 0, height: edges.bottom.size * height * bands, background: edges.bottom.color }} />}
    {book.picture && style === 'art' && <i className="spine-art" style={{ [design.artFirst ? 'top' : 'bottom']: 0, height: picture, backgroundImage: `url(${book.picture})` }} />}
    {book.picture && style === 'wrap' && <i className="spine-wrap" style={{ '--clear': `${picture}px`, '--spine-picture': `url(${book.picture})` } as CSSProperties} />}
    {design.authorFirst && name}
    <span className="spine-title" style={{ fontSize: text.fontSize, whiteSpace: text.lines === 1 ? 'nowrap' : undefined }}>{title}</span>
    {!design.authorFirst && name}
  </span>
}
