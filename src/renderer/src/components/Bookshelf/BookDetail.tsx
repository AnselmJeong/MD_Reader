import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { CloudOff, FileQuestion, ImagePlus, MoreHorizontal, RotateCcw, Sparkles, SquareStack, Trash2 } from 'lucide-react'
import type { RecentDetails } from '../../../../preload'
import { Button } from '../ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../ui/dropdown-menu'
import { folder, format, type LibraryBook } from './book'
import { CoverFace, SpineFace } from './BookFaces'
import type { PickedFrom } from './Bookshelf'

export type ReadMode = '3d' | '2d'

interface BookDetailProps {
  book: LibraryBook
  from: PickedFrom | null
  busy: 'opening' | 'cover' | null
  error: string | null
  onRead: (mode: ReadMode, cover: DOMRect | null) => void
  onChangeCover: () => void
  onResetCover: () => void
  onRemove: () => void
  /** The text the AI introduction is written from, for formats only the window can read. */
  readPdfText: (path: string) => Promise<string>
  /** Null while the book is only shown, still in its place on the shelf. */
  onPutBack: (() => void) | null
}

const COVER_HEIGHT = 270
const REST = 'rotateY(24deg)'
const lastRead = (time: number) => new Date(time).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' })
const errorText = (cause: unknown) => (cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : '') || '소개를 쓰지 못했습니다.'

export function BookDetail({ book, from, busy, error, onRead, onChangeCover, onResetCover, onRemove, readPdfText, onPutBack }: BookDetailProps) {
  const placeRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const coverRef = useRef<HTMLDivElement>(null)
  const [details, setDetails] = useState<RecentDetails | null>(null)
  const [intro, setIntro] = useState<{ state: 'idle' | 'writing' } | { state: 'failed'; message: string }>({ state: 'idle' })
  const { path, status } = book
  const isPaged = /\.(epub|pdf)$/i.test(path)

  useEffect(() => {
    let active = true
    setDetails(null)
    if (status !== 'ok') return
    void window.api.file.getRecentDetails(path).then(next => { if (active) setDetails(next) }, cause => {
      console.error('[Library] Could not read about the book:', cause)
      if (active) setDetails({ pages: null, description: null, excerpt: null, intro: null, progress: null, chapter: null, page: null, lastReadAt: null })
    })
    return () => { active = false }
  }, [path, status])

  // The book comes off the shelf: from where it stood, turning its cover to the reader.
  useLayoutEffect(() => {
    const place = placeRef.current
    const body = bodyRef.current
    if (!place || !body || !from || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const to = place.getBoundingClientRect()
    const standing = from.pose !== 'stack'
    const scale = (standing ? from.rect.height : from.rect.width) / to.height
    const x = from.rect.left + from.rect.width / 2 - (to.left + to.width / 2)
    const y = from.rect.top + from.rect.height / 2 - (to.top + to.height / 2)
    const timing = { duration: 480, easing: 'cubic-bezier(.22, .8, .24, 1)' }
    const moves = [
      place.animate([{ transform: `translate(${x}px, ${y}px) rotate(${standing ? 0 : -90}deg) scale(${scale})` }, { transform: 'none' }], timing),
      body.animate([{ transform: `rotateY(${from.pose === 'cover' ? 0 : 88}deg)` }, { transform: REST }], timing)
    ]
    // On its way the book is outside the sidebar, which would cut it off.
    const panel = place.closest<HTMLElement>('.book-detail')!
    panel.scrollTop = 0
    panel.style.overflow = 'visible'
    const settle = () => { panel.style.overflow = '' }
    moves[0].onfinish = settle
    return () => { settle(); moves.forEach(move => move.cancel()) }
  }, [from, path])

  const writeIntro = async () => {
    setIntro({ state: 'writing' })
    try {
      const text = await window.api.file.writeRecentIntro(path, /\.pdf$/i.test(path) ? await readPdfText(path) : undefined)
      setDetails(current => current && { ...current, intro: text })
      setIntro({ state: 'idle' })
    } catch (cause) { setIntro({ state: 'failed', message: errorText(cause) }) }
  }

  const started = Boolean(details && (details.lastReadAt || details.progress))
  const facts = [format(path), details?.pages ? (/\.pdf$/i.test(path) ? `${details.pages}쪽` : `약 ${details.pages.toLocaleString()}쪽`) : null, folder(path)].filter(Boolean)
  const about = details?.description ?? details?.intro ?? null
  const coverWidth = Math.round(COVER_HEIGHT * book.size.coverWidth / book.size.coverHeight)
  const spineScale = COVER_HEIGHT / book.size.height
  const place = details?.page && details.pages ? `${details.pages}쪽 중 ${details.page}쪽` : details?.progress != null ? `${Math.round(details.progress * 100)}% 읽음` : null

  return <div className="book-detail">
      <div className="detail-stand" style={{ '--book-depth': `${book.size.thickness * spineScale}px` } as CSSProperties}><div ref={placeRef} className="detail-book" style={{ width: coverWidth, height: COVER_HEIGHT }}>
        <div ref={bodyRef} className="detail-book-body" style={{ transform: REST }}>
          <div className="detail-book-back" />
          <div className="detail-book-spine"><div style={{ zoom: spineScale }}><SpineFace book={book} /></div></div>
          <div className="detail-book-pages" />
          <div ref={coverRef} className="detail-book-cover book-cover" data-status={status}><CoverFace book={book} /></div>
        </div>
      </div></div>
      <div className="detail-ledge" />
      <div className="detail-text">
        <h2 className="detail-title">{book.title}</h2>
        {book.author && <p className="detail-author">{book.author}</p>}
        <p className="detail-facts">{facts.join(' · ')}</p>
        {error && <p role="alert" className="detail-error">{error}</p>}
        <div className="detail-foot">
          {place && <div className="detail-progress">
            <div role="progressbar" aria-label="읽은 정도" aria-valuenow={Math.round((details?.progress ?? 0) * 100)} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${(details?.progress ?? 0) * 100}%` }} /></div>
            <p><span>{[place, details?.chapter].filter(Boolean).join(' · ')}</span>{details?.lastReadAt && <time>{lastRead(details.lastReadAt)}</time>}</p>
          </div>}
          <div className="detail-actions">
            {status === 'missing'
              ? <Button variant="outline" className="detail-read" onClick={onRemove}><Trash2 data-icon="inline-start" />서가에서 빼기</Button>
              : <Button className="detail-read" disabled={Boolean(busy)} onClick={() => onRead('3d', coverRef.current?.getBoundingClientRect() ?? null)}>{busy === 'opening' ? '여는 중…' : started ? '이어 읽기' : '읽기'}</Button>}
            {status !== 'missing' && <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="secondary" size="icon-lg" aria-label="다른 작업" disabled={Boolean(busy)}><MoreHorizontal /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                {isPaged && <DropdownMenuItem onSelect={() => onRead('2d', null)}><SquareStack />2D로 읽기</DropdownMenuItem>}
                {status === 'ok' && <DropdownMenuItem onSelect={onChangeCover}><ImagePlus />표지 이미지 바꾸기</DropdownMenuItem>}
                {status === 'ok' && book.customCover && <DropdownMenuItem onSelect={onResetCover}><RotateCcw />원래 표지로 되돌리기</DropdownMenuItem>}
                <DropdownMenuItem onSelect={onRemove}><Trash2 />서가에서 빼기</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>}
          </div>
        </div>
        <div className="detail-about">
          {status === 'missing' ? <p className="detail-status"><FileQuestion />파일을 찾을 수 없습니다. 옮겼거나 지운 파일입니다.<small>{path}</small></p>
            : status === 'offline' ? <p className="detail-status"><CloudOff />파일이 있는 디스크가 연결되어 있지 않습니다.<small>{path}</small></p>
              : !details ? <p className="detail-loading">책을 살펴보는 중…</p>
                : about ? <>{!details.description && <h3><Sparkles />AI 소개</h3>}{about.split('\n').map((line, index) => <p key={index}>{line}</p>)}</>
                  : <>
                    {details.excerpt ? <><h3>책의 첫머리</h3>{details.excerpt.split('\n').map((line, index) => <p key={index}>{line}</p>)}</> : <p className="detail-loading">이 파일에는 책 소개가 들어 있지 않습니다.</p>}
                    <Button variant="outline" size="sm" className="detail-intro" disabled={intro.state === 'writing'} onClick={() => void writeIntro()}><Sparkles data-icon="inline-start" />{intro.state === 'writing' ? '소개를 쓰는 중…' : 'AI로 책 소개 쓰기'}</Button>
                    {intro.state === 'failed' && <p role="alert" className="detail-error">{intro.message}</p>}
                  </>}
        </div>
        {onPutBack && <button className="detail-back" onClick={onPutBack}>제자리에 꽂기</button>}
      </div>
  </div>
}
