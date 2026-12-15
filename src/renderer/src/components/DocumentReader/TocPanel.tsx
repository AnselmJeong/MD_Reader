import { ReactNode, useEffect, useRef } from 'react'
import { useUIStore } from '../../store/useUIStore'

/**
 * Floating Contents panel. Closes itself when the reader moves focus elsewhere:
 * a click or tap outside the panel, focus moving into the EPUB iframe, or Escape.
 * Clicks on a contents toggle button (marked with data-toc-toggle) are ignored so
 * the button keeps working as a toggle instead of closing and reopening the panel.
 */
export function TocPanel({ children }: { children: ReactNode }) {
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const close = () => {
      if (useUIStore.getState().showToC) useUIStore.getState().toggleToC()
    }

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (panelRef.current?.contains(target)) return
      if (target instanceof Element && target.closest('[data-toc-toggle]')) return
      close()
    }

    // Clicks inside an iframe (the 2D EPUB view) never reach this document, but
    // they move focus into the iframe, which blurs this window.
    const handleWindowBlur = () => {
      window.setTimeout(() => {
        if (document.activeElement instanceof HTMLIFrameElement) close()
      }, 0)
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }

    document.addEventListener('pointerdown', handlePointerDown, true)
    window.addEventListener('blur', handleWindowBlur)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      window.removeEventListener('blur', handleWindowBlur)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [])

  return (
    <div ref={panelRef} className="reading-toc-panel">
      {children}
    </div>
  )
}
