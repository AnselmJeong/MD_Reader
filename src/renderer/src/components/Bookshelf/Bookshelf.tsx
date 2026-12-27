import { useLayoutEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { CloudOff, FileQuestion, ImagePlus } from 'lucide-react'
import { fittingScale, layoutShelves, LEAN_DEGREES, SHELF_EDGES, type BookPose } from '../../../../shared/bookshelf'
import type { LibraryBook } from './book'
import { CoverFace, SpineFace } from './BookFaces'
import { ShelfOrnament } from './ShelfOrnament'

export interface PickedFrom { rect: DOMRect; pose: BookPose | 'stack' }

interface BookshelfProps {
  books: LibraryBook[]
  scale: number
  /** The book that has been taken off the shelf: its place stays empty. */
  takenOut: string | null
  /** The plate under the books that face the reader. */
  coversLabel: string
  onPick: (book: LibraryBook, from: PickedFrom) => void
  onPutBack: () => void
  onDropCover: (path: string, event: DragEvent) => void
}

const isImageDrag = (event: DragEvent) => Array.from(event.dataTransfer.items).some(item => item.kind === 'file' && item.type.startsWith('image/'))

export function Bookshelf({ books, scale: wantedScale, takenOut, coversLabel, onPick, onPutBack, onDropCover }: BookshelfProps) {
  const measureRef = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState(0)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  useLayoutEffect(() => {
    const element = measureRef.current
    if (!element) return
    const measure = () => setRoom(element.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const byPath = useMemo(() => new Map(books.map(book => [book.path, book])), [books])
  const scale = fittingScale(wantedScale, room)
  // Smaller books leave room for more covers on the top shelf.
  const shelves = useMemo(() => layoutShelves(books.map(book => ({ id: book.path, ...book.size })), Math.floor(room / scale) - SHELF_EDGES, Math.max(6, Math.round(5 / scale))), [books, room, scale])
  const spineCount = books.length - (shelves[0]?.count ?? 0)

  const card = (id: string, pose: BookPose | 'stack') => {
    const book = byPath.get(id)
    if (!book) return null
    const { height, thickness, coverWidth } = book.size
    const out = id === takenOut
    const editable = book.status === 'ok'
    const flag: ReactNode = dropTarget === id ? <ImagePlus /> : book.status === 'missing' ? <FileQuestion /> : book.status === 'offline' ? <CloudOff /> : null
    const box = pose === 'cover' ? { width: coverWidth, height } : pose === 'stack' ? { width: height, height: thickness } : { width: thickness, height }
    return <div key={id} className="book-card" data-pose={pose} data-status={book.status} data-path={id} data-out={out ? '' : undefined} data-cover-drop={editable ? '' : undefined} data-drop-target={dropTarget === id ? '' : undefined}
      style={{ ...box, ...(pose === 'lean' ? { marginLeft: Math.ceil(height * Math.sin(LEAN_DEGREES * Math.PI / 180)), rotate: `${-LEAN_DEGREES}deg` } : {}) }}
      onDragOver={editable ? event => { if (isImageDrag(event)) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setDropTarget(id) } } : undefined}
      onDragLeave={editable ? event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(current => current === id ? null : current) } : undefined}
      onDrop={editable ? event => { setDropTarget(null); onDropCover(id, event) } : undefined}>
      <button className="book-open" title={out ? '제자리에 꽂기' : book.author ? `${book.title}\n${book.author}` : book.title} aria-pressed={out} aria-label={book.author ? `${book.title}, ${book.author}` : book.title}
        onClick={event => out ? event.detail < 2 && onPutBack() : onPick(book, { rect: event.currentTarget.getBoundingClientRect(), pose })}>
        {pose === 'cover' ? <span className="book-cover"><CoverFace book={book} /></span> : <SpineFace book={book} flat={pose === 'stack'} />}
        {flag && <span className="book-flag">{flag}</span>}
      </button>
    </div>
  }

  return <div ref={measureRef}><div className="bookcase" style={{ zoom: scale }}>
    {shelves.map((shelf, row) => <section key={row} className="shelf" aria-label={row === 0 ? coversLabel : '서가'}>
      <div className="shelf-books">
        {shelf.items.map(item => item.kind === 'book' ? card(item.id, item.pose)
          : <div key={`pile-${item.ids[0]}`} className="book-pile">{item.ids.map(id => card(id, 'stack'))}</div>)}
        {shelf.decor && <ShelfOrnament kind={row} />}
      </div>
      <div className="shelf-board">
        {row === 0 && <span className="shelf-plate">{coversLabel} · {shelf.count}</span>}
        {row === 1 && <span className="shelf-plate">서가 · {spineCount}</span>}
      </div>
    </section>)}
  </div></div>
}
