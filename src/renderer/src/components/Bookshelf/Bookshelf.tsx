import { useLayoutEffect, useMemo, useRef, useState, type DragEvent, type ReactNode, type RefObject } from 'react'
import { CloudOff, FileQuestion, ImagePlus } from 'lucide-react'
import { arrangeShelves, fittingScale, layoutShelves, LEAN_DEGREES, SHELF_EDGES, shelfLabel, type BookPose, type ShelfOrder } from '../../../../shared/bookshelf'
import type { LibraryBook } from './book'
import { CoverFace, SpineFace } from './BookFaces'
import { ShelfLamp } from './ShelfLamp'
import { ShelfOrnament } from './ShelfOrnament'

/** Where every book stood before the shelf was rearranged. */
export type BookPlaces = Map<string, DOMRect>
export const bookPlaces = (): BookPlaces => new Map([...document.querySelectorAll<HTMLElement>('.book-card')].map(card => [card.dataset.path!, card.getBoundingClientRect()]))

export interface PickedFrom { rect: DOMRect; pose: BookPose | 'stack' }

interface BookshelfProps {
  /** In the order they are to stand. */
  books: LibraryBook[]
  order: ShelfOrder
  /** Set just before `order` changes: the books travel from here to their new places. */
  movingFrom: RefObject<BookPlaces | null>
  scale: number
  /** The book that has been taken off the shelf: its place stays empty. */
  takenOut: string | null
  /** The plate under the books that face the reader, most recently read first. */
  coversLabel: string
  onPick: (book: LibraryBook, from: PickedFrom) => void
  onPutBack: () => void
  onDropCover: (path: string, event: DragEvent) => void
}

const isImageDrag = (event: DragEvent) => Array.from(event.dataTransfer.items).some(item => item.kind === 'file' && item.type.startsWith('image/'))

export function Bookshelf({ books, order, movingFrom, scale: wantedScale, takenOut, coversLabel, onPick, onPutBack, onDropCover }: BookshelfProps) {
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
  const shelves = useMemo(() => {
    const standing = books.map(book => ({ id: book.path, ...book.size }))
    const width = Math.floor(room / scale) - SHELF_EDGES
    return order === 'recent' ? layoutShelves(standing, width, Math.max(6, Math.round(5 / scale))) : arrangeShelves(standing, width)
  }, [books, order, room, scale])
  // The books of each shelf in their order (a pile is stacked by size).
  const labels = useMemo(() => {
    if (order === 'recent') return []
    let next = 0
    return shelves.map(shelf => shelfLabel(books.slice(next, next += shelf.count), order))
  }, [books, order, shelves])

  useLayoutEffect(() => {
    const from = movingFrom.current
    const shelf = measureRef.current
    movingFrom.current = null
    if (!from || !shelf || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const isSeen = (rect: DOMRect) => rect.bottom > 0 && rect.top < window.innerHeight
    const moves: Animation[] = []
    for (const card of shelf.querySelectorAll<HTMLElement>('.book-card')) {
      const old = from.get(card.dataset.path!)
      const now = card.getBoundingClientRect()
      if (!old || !(isSeen(old) || isSeen(now))) continue
      // Lengths inside the shelf are scaled by its zoom.
      const x = (old.left + old.width / 2 - now.left - now.width / 2) / scale
      const y = (old.bottom - now.bottom) / scale
      if (Math.abs(x) < 1 && Math.abs(y) < 1) continue
      const tilt = Math.max(-14, Math.min(14, x / 40))
      moves.push(card.animate([
        { transform: `translate(${x}px, ${y}px)` },
        { transform: `translate(${x * 0.45}px, ${y * 0.45 - 26}px) rotate(${tilt}deg)`, offset: 0.45 },
        { transform: 'none' }
      ], { duration: 820, delay: Math.min(220, Math.abs(x) * 0.12), fill: 'backwards', easing: 'cubic-bezier(.45, .05, .2, 1)' }))
    }
    if (!moves.length) return
    shelf.toggleAttribute('data-moving', true)
    const settle = () => shelf.removeAttribute('data-moving')
    void Promise.allSettled(moves.map(move => move.finished)).then(settle)
    return () => moves.forEach(move => move.cancel())
  }, [order]) // eslint-disable-line react-hooks/exhaustive-deps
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

  return <div ref={measureRef} data-order={order}><div className="bookcase" style={{ zoom: scale }}>
    {shelves.map((shelf, row) => <section key={row} className="shelf" aria-label={labels[row] ?? (row === 0 ? coversLabel : '서가')}>
      <div className="shelf-books">
        {shelf.lamp && <ShelfLamp />}
        {shelf.items.map(item => item.kind === 'book' ? card(item.id, item.pose)
          : <div key={`pile-${item.ids[0]}`} className="book-pile">{item.ids.map(id => card(id, 'stack'))}</div>)}
        {shelf.decor && <ShelfOrnament kind={row} />}
      </div>
      <div className="shelf-board">
        {labels[row] && <span className="shelf-plate">{labels[row]}</span>}
        {order === 'recent' && row === 0 && <span className="shelf-plate">{coversLabel} · {shelf.count}</span>}
        {order === 'recent' && row === 1 && <span className="shelf-plate">서가 · {spineCount}</span>}
      </div>
    </section>)}
  </div></div>
}
