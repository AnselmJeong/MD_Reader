import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useChatStore } from '../../store/useChatStore'
import { useUIStore } from '../../store/useUIStore'
import { useDocumentStore } from '../../store/useDocumentStore'
import type { EpubAnnotationStyle } from '../../global'

const highlightChoices: Array<{
  style: EpubAnnotationStyle
  label: string
  swatch: string
  underline?: boolean
}> = [
  { style: 'yellow', label: 'Yellow highlight', swatch: 'rgba(238, 192, 68, 0.85)' },
  { style: 'green', label: 'Green highlight', swatch: 'rgba(119, 184, 112, 0.82)' },
  { style: 'blue', label: 'Blue highlight', swatch: 'rgba(93, 155, 214, 0.82)' },
  { style: 'pink', label: 'Pink highlight', swatch: 'rgba(223, 118, 163, 0.82)' },
  { style: 'red-underline', label: 'Red underline (U)', swatch: 'rgba(214, 63, 55, 0.95)', underline: true }
]

interface TextSelectionMenuProps {
  rect: DOMRect
  selectedText: string
  /** Left out where highlights cannot be kept (the 3D view): the Highlight button is hidden. */
  onHighlight?: (style: EpubAnnotationStyle) => void
  onClose: () => void
  onAnnotate?: () => void
  /** Called when the selection is sent to the AI (the coach records a "missed" passage). */
  onAsk?: () => void
  /** Ask the reading coach for a card about the selection. */
  onCoachCard?: () => void
}

export function TextSelectionMenu({ rect, selectedText, onHighlight, onClose, onAnnotate, onAsk, onCoachCard }: TextSelectionMenuProps) {
  const [showHighlightChoices, setShowHighlightChoices] = useState(false)
  const {
    sendMessage,
    setInputDraft,
    setPendingQuotedText,
    requestInputFocus,
    selectedModel,
    isStreaming
  } = useChatStore()
  const { showChat } = useUIStore()
  const { toggleChat } = useUIStore()
  const { content } = useDocumentStore()

  const ensureChatOpen = () => {
    if (!showChat) toggleChat()
  }

  const closeMenu = () => {
    onClose()
    window.getSelection()?.removeAllRanges()
  }

  const sendToAI = (prompt: string) => {
    onAsk?.()
    ensureChatOpen()

    if (!selectedModel || isStreaming) {
      setInputDraft(prompt)
      closeMenu()
      return
    }

    closeMenu()
    void sendMessage({
      text: prompt,
      documentContent: content,
      quotedText: selectedText
    })
  }

  const handleAskAI = () => {
    onAsk?.()
    ensureChatOpen()
    setPendingQuotedText(selectedText)
    setInputDraft('')
    requestInputFocus()
    closeMenu()
  }

  const handleSummarize = () => {
    sendToAI(`Summarize the selected passage in 3-5 concise bullet points:\n\n${selectedText}`)
  }

  const handleHighlight = (style: EpubAnnotationStyle) => {
    onHighlight?.(style)
    closeMenu()
  }

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(selectedText)
    } catch (error) {
      console.error('Failed to copy selection:', error)
    }
    closeMenu()
  }

  const top = Math.max(46, rect.top - 48)
  // Keep the whole menu on screen using its real width (it grows with "코치 카드" and "주석"),
  // and point the arrow at the selection even when the menu had to move.
  const menuRef = useRef<HTMLDivElement>(null)
  const anchor = rect.left + rect.width / 2
  const [width, setWidth] = useState(440)
  useLayoutEffect(() => { if (menuRef.current) setWidth(menuRef.current.offsetWidth) }, [onCoachCard, onAnnotate])
  const half = width / 2 + 8
  const left = window.innerWidth < width + 16 ? window.innerWidth / 2 : Math.min(Math.max(anchor, half), window.innerWidth - half)
  const arrow = Math.min(Math.max(anchor - left + width / 2, 12), width - 12)
  const itemClass = 'selection-menu-item'
  const iconClass = 'h-3.5 w-3.5 shrink-0'

  // Rendered in <body>: inside the reader pane a `fixed` menu was clipped and squeezed by the pane.
  return createPortal(
    <div
      ref={menuRef}
      data-selection-menu="true"
      onMouseDown={(e) => e.preventDefault()}
      className="selection-floating-menu fixed z-50 flex w-max items-center gap-0 whitespace-nowrap rounded-lg border px-1 py-1 ui-text"
      style={{
        top: `${Math.max(8, top)}px`,
        left: `${left}px`,
        transform: 'translateX(-50%)',
        ['--menu-arrow-x' as string]: `${arrow}px`,
        background: 'var(--selection-menu-bg)',
        borderColor: 'var(--selection-menu-hair)',
        boxShadow: 'var(--shadow-lg)',
      }}
    >
      <button
        onClick={handleAskAI}
        className="selection-menu-primary"
      >
        <svg className={iconClass} viewBox="0 0 16 16" aria-hidden="true"><path className="icon-stroke" d="M8 1.75l.9 3.35L12.25 6l-3.35.9L8 10.25l-.9-3.35L3.75 6l3.35-.9L8 1.75z" /></svg>
        Ask AI
      </button>
      <div className="mx-1 h-4 w-px bg-white/10" />
      {onCoachCard && (
        <button onClick={() => { onCoachCard(); closeMenu() }} className={itemClass} title="이 글에 대한 코치 카드를 만들어 본문에 붙입니다">
          <svg className={iconClass} viewBox="0 0 16 16" aria-hidden="true"><path className="icon-stroke" d="M2.5 4.5h11v8h-11zM5 2.5h6M5 7.5h6M5 10h3.5" /></svg>
          코치 카드
        </button>
      )}
      {onAnnotate && <button onClick={onAnnotate} className={itemClass}>＋ 주석</button>}
      <button
        onClick={handleSummarize}
        className={itemClass}
      >
        <svg className={iconClass} viewBox="0 0 16 16" aria-hidden="true"><path className="icon-stroke" d="M4 4h8M4 8h8M4 12h8" /></svg>
        Summarize
      </button>
      {onHighlight && (
        <>
          <div className="h-4 w-px bg-white/10" />
          <div className="relative flex">
            <button
              onClick={() => setShowHighlightChoices((current) => !current)}
              className={itemClass}
            >
              <svg className={iconClass} viewBox="0 0 16 16" aria-hidden="true"><path className="icon-stroke" d="M3 11.5l4.5-9 5.5 5.5-9 4.5zM8.5 3.5l4 4" /></svg>
              Highlight
            </button>
            {showHighlightChoices && (
              <div
                className="selection-highlight-popover absolute left-1/2 top-[calc(100%+10px)] flex -translate-x-1/2 items-center gap-1 rounded-md border px-1.5 py-1.5"
                style={{
                  background: 'var(--selection-menu-bg)',
                  borderColor: 'var(--selection-menu-hair)',
                  boxShadow: 'var(--shadow-md)'
                }}
              >
                {highlightChoices.map((choice) => (
                  <button
                    key={choice.style}
                    onClick={() => handleHighlight(choice.style)}
                    className="selection-highlight-swatch"
                    title={choice.label}
                    aria-label={choice.label}
                  >
                    <span
                      className={choice.underline ? 'selection-highlight-underline' : 'selection-highlight-fill'}
                      style={choice.underline ? { borderBottomColor: choice.swatch } : { background: choice.swatch }}
                    />
                  </button>
                ))}
              </div>
            )}
          </div>
        </>
      )}
      <div className="h-4 w-px bg-white/10" />
      <button
        onClick={handleCopy}
        className={itemClass}
      >
        <svg className={iconClass} viewBox="0 0 16 16" aria-hidden="true"><path className="icon-stroke" d="M5.5 5.5h7v7h-7zM3.5 10.5v-7h7" /></svg>
        Copy
      </button>
    </div>,
    document.body
  )
}
