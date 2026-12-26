import type { CSSProperties } from 'react'
import { fitSpineText, spineStyle, spineTitle, type SpineStyle } from '../../../../shared/bookshelf'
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

/** The first author, or only the surname when the full name is too long for a spine. */
function spineAuthor(author: string | null): string {
  const first = author?.split(/[,;&]/)[0].trim() ?? ''
  return first.length > 12 && /^[\u0000-\u024f]+$/.test(first) ? first.split(' ').pop()! : first.slice(0, 14)
}

/** What each design keeps clear above and below the text (see .spine-face in bookshelf.css). */
const MARGINS: Record<SpineStyle, number> = { plain: 23, label: 37, band: 38, classic: 44 }

/** `flat`: lying in a pile, where every title reads along the spine. */
export function SpineFace({ book, flat = false }: { book: LibraryBook; flat?: boolean }) {
  const { thickness, height } = book.size
  const title = spineTitle(book.title)
  const author = spineAuthor(book.author)
  const style = spineStyle(book.path)
  // The author has at most a third of the spine; the title gets what is left between the margins.
  const authorEms = author.length * (/^[\u0000-\u024f]*$/.test(author) ? 0.62 : 1)
  const authorSize = Math.max(8, Math.min(10.5, thickness * 0.32, height * 0.29 / authorEms))
  const authorLength = author ? Math.min(height * 0.32, authorEms * authorSize + 4) + 6 : 0
  const text = fitSpineText(title, flat ? Math.min(thickness, 29) : thickness, height - MARGINS[style] - authorLength)
  return <span className="spine-face" data-style={style} data-upright={text.upright ? '' : undefined} aria-hidden="true" style={{
    width: thickness, height,
    '--spine-bg': book.colors.background, '--spine-fg': book.colors.foreground,
    '--spine-accent': book.colors.accent, '--spine-on-accent': book.colors.onAccent
  } as CSSProperties}>
    <span className="spine-title" style={{ fontSize: text.fontSize, whiteSpace: text.lines === 1 ? 'nowrap' : undefined }}>{title}</span>
    {author && <span className="spine-author" style={{ fontSize: authorSize, maxHeight: height * 0.32 }}>{author}</span>}
  </span>
}
