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
  tool: EpubAnnotationStyle | 'eraser' | null
  /** What the pen in hand draws; null when there is none (or the eraser). */
  style: EpubAnnotationStyle | null
  toggle: () => void
  toggleEraser: () => void
  choose: (style: EpubAnnotationStyle) => void
}

/** The highlighter (H) and the eraser (E) of the 3D views: taken up and put down with the button or the key (Esc also puts them down). */
export function usePen(getStage: () => BookStage | null, isReady: boolean): Pen {
  const [tool, setTool] = useState<Pen['tool']>(null)
  const lastStyleRef = useRef<EpubAnnotationStyle>('yellow')
  const choose = useCallback((next: EpubAnnotationStyle) => { lastStyleRef.current = next; setTool(next) }, [])
  const toggle = useCallback(() => setTool(current => current && current !== 'eraser' ? null : lastStyleRef.current), [])
  const toggleEraser = useCallback(() => setTool(current => current === 'eraser' ? null : 'eraser'), [])
  const getStageRef = useRef(getStage)
  getStageRef.current = getStage

  useEffect(() => {
    if (isReady) getStageRef.current()?.setTool(tool && tool !== 'eraser' ? { ink: inkColor(tool) } : tool)
  }, [isReady, tool])

  useEffect(() => {
    if (!isReady) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      const target = event.target as HTMLElement | null
      if (isReaderInteractionBlocked(getStageRef.current()?.getDomElement() ?? null) || target?.closest('input, textarea, select, [contenteditable="true"]')) return
      if (event.code === 'KeyH') { event.preventDefault(); toggle() }
      else if (event.code === 'KeyE') { event.preventDefault(); toggleEraser() }
      else if (event.key === 'Escape' && tool) { event.preventDefault(); setTool(null) }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isReady, toggle, toggleEraser, tool])

  return { tool, style: tool === 'eraser' ? null : tool, toggle, toggleEraser, choose }
}

/** Steps of a stroke between two screen points, close enough not to jump over a line of text. */
export function strokeSteps(from: { clientX: number; clientY: number }, to: { clientX: number; clientY: number }) {
  const count = Math.max(1, Math.min(40, Math.ceil(Math.hypot(to.clientX - from.clientX, to.clientY - from.clientY) / 8)))
  return Array.from({ length: count }, (_, index) => {
    const part = (index + 1) / count
    return { clientX: from.clientX + (to.clientX - from.clientX) * part, clientY: from.clientY + (to.clientY - from.clientY) * part }
  })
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
      <button onClick={pen.toggleEraser} aria-pressed={pen.tool === 'eraser'} className={pen.tool === 'eraser' ? 'active' : ''} title="지우개 들기, 놓기 (E)">지우개</button>
    </>
  )
}
