import { useEffect, useRef } from 'react'

export interface BookSearchMatch {
  /** 0-based. */
  page: number
  /** Which of the page's matches this is. */
  order: number
  before: string
  text: string
  after: string
}

export interface BookSearch {
  query: string
  setQuery: (query: string) => void
  /** Null while searching. */
  matches: BookSearchMatch[] | null
  active: number
  stepMatch: (step: 1 | -1) => void
  goToMatch: (index: number) => void
  close: () => void
}

/** Search through a whole book: the field, how many matches there are, and a list of them. */
export function BookSearchPanel({ query, setQuery, matches, active, stepMatch, goToMatch, close, placeholder }: BookSearch & { placeholder: string }) {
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
          placeholder={placeholder}
          aria-label={placeholder}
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
