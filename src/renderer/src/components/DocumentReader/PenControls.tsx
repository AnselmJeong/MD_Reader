import { useCallback, useEffect, useRef, useState } from 'react'
import { inkColor } from '../../book3d/core/inkMarks'
import type { BookStage } from '../../book3d/stage/bookStage'
import type { EpubAnnotationStyle } from '../../global'
import { isReaderInteractionBlocked } from '../../lib/readerInteraction'

const PEN_STYLES: Array<{ style: EpubAnnotationStyle; label: string }> = [
  { style: 'yellow', label: '노랑' },
  { style: 'green', label: '초록' },
  { style: 'blue', label: '파랑' },
  { style: 'pink', label: '분홍' },
  { style: 'red-underline', label: '빨간 밑줄' }
]

export interface Pen {
  /** What the pen in hand draws; null when there is none. */
  style: EpubAnnotationStyle | null
  toggle: () => void
  choose: (style: EpubAnnotationStyle) => void
}

/** The highlighter of the 3D views: taken up and put down with the button or the H key (Esc also puts it down). */
export function usePen(getStage: () => BookStage | null, isReady: boolean): Pen {
  const [style, setStyle] = useState<EpubAnnotationStyle | null>(null)
  const lastStyleRef = useRef<EpubAnnotationStyle>('yellow')
  const choose = useCallback((next: EpubAnnotationStyle) => { lastStyleRef.current = next; setStyle(next) }, [])
  const toggle = useCallback(() => setStyle(current => current ? null : lastStyleRef.current), [])
  const getStageRef = useRef(getStage)
  getStageRef.current = getStage

  useEffect(() => {
    if (isReady) getStageRef.current()?.setPen(style && inkColor(style))
  }, [isReady, style])

  useEffect(() => {
    if (!isReady) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      const target = event.target as HTMLElement | null
      if (isReaderInteractionBlocked(getStageRef.current()?.getDomElement() ?? null) || target?.closest('input, textarea, select, [contenteditable="true"]')) return
      if (event.code === 'KeyH') { event.preventDefault(); toggle() }
      else if (event.key === 'Escape' && style) { event.preventDefault(); setStyle(null) }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isReady, style, toggle])

  return { style, toggle, choose }
}

export function PenControls({ pen }: { pen: Pen }) {
  return (
    <>
      <button onClick={pen.toggle} aria-pressed={pen.style !== null} className={pen.style ? 'active' : ''} title="형광펜 들기, 놓기 (H)">형광펜</button>
      {pen.style && (
        <span className="pen-colors" role="group" aria-label="형광펜 색">
          {PEN_STYLES.map(({ style, label }) => (
            <button key={style} onClick={() => pen.choose(style)} aria-pressed={pen.style === style} aria-label={label} title={label}>
              <i className={style === 'red-underline' ? 'underline-ink' : undefined} style={{ background: inkColor(style) }} />
            </button>
          ))}
        </span>
      )}
    </>
  )
}
