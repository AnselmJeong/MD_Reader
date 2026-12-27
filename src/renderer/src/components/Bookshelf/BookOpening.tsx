import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useBookOpening } from '../../store/useBookOpening'
import { CoverFace } from './BookFaces'

/** Gives up waiting for the 3D book, so that a stuck one is never hidden behind its cover. */
const LONGEST_WAIT_MS = 20_000

/** The chosen book's cover grows to the size of the 3D book, waits for it, and then swings open. */
export function BookOpening() {
  const { opening, end } = useBookOpening()
  const areaRef = useRef<HTMLSpanElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const coverRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const root = rootRef.current
    const cover = coverRef.current
    if (!opening || !root || !cover) return
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const { from } = opening
    // The cover sets out from the sidebar, outside the reader, so it is drawn over the whole window.
    const area = areaRef.current!.parentElement!.getBoundingClientRect()
    Object.assign(root.style, { left: `${area.left}px`, top: `${area.top}px`, width: `${area.width}px`, height: `${area.height}px` })
    const height = Math.min(area.height * 0.8, area.width * 0.42 / (from.width / from.height))
    const width = height * from.width / from.height
    Object.assign(cover.style, { width: `${width}px`, height: `${height}px`, left: `${(area.width - width) / 2}px`, top: `${(area.height - height) / 2}px` })
    const x = from.left + from.width / 2 - (area.left + area.width / 2)
    const y = from.top + from.height / 2 - (area.top + area.height / 2)
    const motions: Animation[] = []
    const grow = cover.animate([{ transform: `translate(${x}px, ${y}px) scale(${from.height / height})` }, { transform: 'none' }], { duration: still ? 0 : 520, easing: 'cubic-bezier(.3, .7, .2, 1)', fill: 'both' })
    motions.push(grow, root.animate([{ backgroundColor: 'transparent' }, {}], { duration: still ? 0 : 420 }))

    let frame = 0
    let active = true
    const started = performance.now()
    const swing = async () => {
      const timing = { duration: still ? 0 : 680, easing: 'cubic-bezier(.45, .05, .35, 1)', fill: 'forwards' as const }
      const open = cover.animate([
        { transform: 'none', opacity: 1 },
        { transform: `translateX(${width / 2}px) rotateY(-80deg)`, opacity: 1, offset: 0.62 },
        { transform: `translateX(${width / 2}px) rotateY(-118deg)`, opacity: 0 }
      ], timing)
      motions.push(open, root.animate([{}, { backgroundColor: 'transparent' }], { ...timing, duration: still ? 0 : 420 }))
      await open.finished.catch(() => undefined)
      if (active) end()
    }
    const watch = () => {
      const status = document.querySelector<HTMLElement>('.reader-layer:not([data-hidden]) [data-book-status]')?.dataset.bookStatus
      const arrived = grow.playState === 'finished' && (status === 'ready' || status === 'error')
      if (arrived || performance.now() - started > LONGEST_WAIT_MS) { void swing(); return }
      frame = requestAnimationFrame(watch)
    }
    frame = requestAnimationFrame(watch)
    return () => { active = false; cancelAnimationFrame(frame); motions.forEach(motion => motion.cancel()) }
  }, [opening, end])

  if (!opening) return null
  return <><span ref={areaRef} hidden />{createPortal(<div ref={rootRef} className="book-opening" aria-hidden="true">
    <div ref={coverRef} className="book-opening-cover book-cover"><CoverFace book={opening.book} /></div>
  </div>, document.body)}</>
}
