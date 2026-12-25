import { useEffect, useRef } from 'react'
import { AnnotationMenu } from '../AnnotationMenu'
import { TextSelectionMenu } from '../TextSelectionMenu'
import type { TextSpan } from './pdfText'
import type { PdfMarks } from './usePdfMarks'

/** The menus over the pages and the search panel, the same in 2D and 3D. The coach is only in 3D. */
export function PdfMarksUi({ marks, onAsk, onCoachCard }: { marks: PdfMarks; onAsk?: (selectedText: string) => void; onCoachCard?: (selectedText: string, span: TextSpan, rect: DOMRect) => void }) {
  const { selectionBox, selectedText, span } = marks
  return (
    <>
      {selectionBox && (
        <TextSelectionMenu rect={selectionBox} selectedText={selectedText} onHighlight={marks.highlightSelection} onClose={marks.clearSelection}
          onAsk={onAsk && (() => onAsk(selectedText))} onCoachCard={onCoachCard && span ? () => onCoachCard(selectedText, span, selectionBox) : undefined} />
      )}
      {marks.highlightBox && <AnnotationMenu rect={marks.highlightBox} onDelete={marks.deleteHighlight} />}
      {marks.search.open && <PdfSearch {...marks.search} />}
    </>
  )
}

function PdfSearch({ query, setQuery, matches, active, stepMatch, goToMatch, close }: PdfMarks['search']) {
  const inputRef = useRef<HTMLInputElement>(null)
  const activeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const focus = () => { inputRef.current?.focus(); inputRef.current?.select() }
    const frame = requestAnimationFrame(focus)
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') focus()
      else if (event.key === 'Escape' && !event.defaultPrevented) close()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => { cancelAnimationFrame(frame); window.removeEventListener('keydown', handleKeyDown) }
  }, [close])
  useEffect(() => { activeRef.current?.scrollIntoView({ block: 'nearest' }) }, [active, matches])

  const count = !query.trim() ? '' : !matches ? '찾는 중…' : matches.length ? `${active + 1} / ${matches.length}` : '결과 없음'
  return (
    <div data-search-panel="true" className="pdf-search ui-text">
      <div className="pdf-search-bar">
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            event.preventDefault()
            stepMatch(event.shiftKey ? -1 : 1)
          }}
          placeholder="PDF 전체에서 찾기"
          aria-label="PDF 전체에서 찾기"
          spellCheck={false}
        />
        <span role="status">{count}</span>
        <button onClick={() => stepMatch(-1)} disabled={!matches?.length} title="이전 결과 (⇧Enter)" aria-label="이전 결과">↑</button>
        <button onClick={() => stepMatch(1)} disabled={!matches?.length} title="다음 결과 (Enter)" aria-label="다음 결과">↓</button>
        <button onClick={close} title="닫기 (Esc)" aria-label="검색 닫기">✕</button>
      </div>
      {!!matches?.length && (
        <ol className="pdf-search-results">
          {matches.map((match, index) => (
            <li key={`${match.page}:${match.order}`}>
              <button ref={index === active ? activeRef : undefined} aria-current={index === active} onClick={() => goToMatch(index)}>
                <span>{match.page + 1}쪽</span>
                <span>{match.before}<mark>{match.text}</mark>{match.after}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
