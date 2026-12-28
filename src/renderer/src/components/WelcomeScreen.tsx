import { useEffect, useMemo, useRef, useState } from 'react'
import { Book, BookOpen, FolderOpen, Search, Upload, Trash2 } from 'lucide-react'
import type { PdfEngine } from '@embedpdf/models'
import { useDocumentStore } from '../store/useDocumentStore'
import { useBookOpening } from '../store/useBookOpening'
import { useUIStore } from '../store/useUIStore'
import { renderPdfCover } from './DocumentReader/pdf/pdfCover'
import { closePdfEngine, createPdfEngine } from './DocumentReader/pdf/pdfEngine'
import { readPdfOpening } from './DocumentReader/pdf/pdfIntroText'
import { filename, toLibraryBook, useCoverLooks, type CoverInfo, type FileStatus } from './Bookshelf/book'
import { BookDetail, type ReadMode } from './Bookshelf/BookDetail'
import { Bookshelf, bookPlaces, type BookPlaces, type PickedFrom } from './Bookshelf/Bookshelf'
import { SHELF_ORDERS, SHELF_SCALE, sortBooks, type ShelfOrder } from '../../../shared/bookshelf'
import { Button } from './ui/button'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from './ui/empty'
import { Alert, AlertDescription } from './ui/alert'

interface WelcomeScreenProps { onOpenFile: () => void; onDocumentOpened: () => void; onResizePanel: () => void }

const ORDER_NAMES: Record<ShelfOrder, string> = { recent: '최근', length: '길이', color: '색', author: '저자', title: '제목' }

const isImageFile = (file: File) => file.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|heic|tiff?|bmp)$/i.test(file.name)
const errorText = (e: unknown, fallback: string) => e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') || fallback : fallback

// Kept across visits to the home screen so covers do not flash or reload.
const coverCache = new Map<string, CoverInfo>()
const statusCache = new Map<string, FileStatus>()

export function WelcomeScreen({ onOpenFile, onDocumentOpened, onResizePanel }: WelcomeScreenProps) {
  const { recentFiles, setDocument, setRecentFiles } = useDocumentStore()
  const [query, setQuery] = useState('')
  const [opening, setOpening] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [picked, setPicked] = useState<{ path: string; from: PickedFrom } | null>(null)
  const [covers, setCovers] = useState<Map<string, CoverInfo>>(() => new Map(coverCache))
  const [statuses, setStatuses] = useState<Map<string, FileStatus>>(() => new Map(statusCache))
  const [coverBusy, setCoverBusy] = useState<string | null>(null)
  const [coverReload, setCoverReload] = useState(0)

  // A cover set on another Mac arrives through sync.
  useEffect(() => window.api.sync.onChanged(changes => {
    if (!changes.covers) return
    coverCache.clear()
    setCoverReload(n => n + 1)
  }), [])

  useEffect(() => {
    let active = true
    void window.api.file.getRecentInfo(recentFiles).then(infos => {
      infos.forEach(info => statusCache.set(info.filePath, info.status))
      if (!active) return
      setStatuses(new Map(statusCache))
      // Load covers one at a time: large EPUBs on a NAS should not all be read at once.
      void (async () => {
        const show = (filePath: string, cover: CoverInfo) => {
          coverCache.set(filePath, cover)
          if (active) setCovers(new Map(coverCache))
        }
        for (const { filePath, status } of infos) {
          if (!active) return
          if (status !== 'ok' || coverCache.has(filePath)) continue
          show(filePath, await window.api.file.getRecentCover(filePath))
        }
        // Then the PDFs that have no cover yet: their first page is drawn once and kept.
        const undrawn = infos.filter(({ filePath, status }) => status === 'ok' && coverCache.get(filePath)?.wantsPageCover)
        if (!undrawn.length || !active) return
        let engine: PdfEngine<Blob> | null = null
        try {
          engine = await createPdfEngine()
          for (const { filePath } of undrawn) {
            if (!active) return
            const bytes = await window.api.file.readRecentPdf(filePath)
            const image = await renderPdfCover(engine, filePath, bytes).catch(cause => {
              console.error('[Covers] Could not draw the first page of a PDF:', cause)
              return null
            })
            show(filePath, await window.api.file.saveRecentPageCover(filePath, image))
          }
        } finally { if (engine) closePdfEngine(engine) }
      })().catch(cause => console.error('[Covers] Could not load covers:', cause))
    }).catch(console.error)
    return () => { active = false }
  }, [recentFiles, coverReload])

  const images = useMemo(() => recentFiles.flatMap(path => covers.get(path)?.cover ?? []), [covers, recentFiles])
  const lookOf = useCoverLooks(images)
  const books = recentFiles.map(path => toLibraryBook(path, covers.get(path), statuses.get(path), lookOf(covers.get(path)?.cover)))
  const needle = query.trim().toLowerCase()
  const shown = needle ? books.filter(book => `${filename(book.path)} ${book.title} ${book.author ?? ''}`.toLowerCase().includes(needle)) : books
  const shelfOrder = useUIStore(state => state.shelfOrder)
  const setShelfOrder = useUIStore(state => state.setShelfOrder)
  const movingFrom = useRef<BookPlaces | null>(null)
  const rearrange = (order: ShelfOrder) => {
    if (order === shelfOrder) return
    movingFrom.current = bookPlaces()
    setShelfOrder(order)
  }
  const missing = recentFiles.filter(path => statuses.get(path) === 'missing')
  const pickedBook = picked && books.find(book => book.path === picked.path)
  // Until a book is picked, the sidebar shows the one read last, ready to go on with.
  const panelBook = pickedBook || books.find(book => book.status !== 'missing') || books[0]
  const shelfScale = useUIStore(state => state.shelfScale)
  const setShelfScale = useUIStore(state => state.setShelfScale)
  const panelWidth = useUIStore(state => state.chatWidth)

  const removeRecent = async (paths: string[]) => {
    const next = await window.api.file.removeRecent(paths)
    paths.forEach(path => { coverCache.delete(path); statusCache.delete(path) })
    setRecentFiles(next)
    setError(null)
    setPicked(null)
  }

  const putBack = () => { setPicked(null); setError(null) }
  useEffect(() => {
    if (!picked) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('[role="dialog"], [role="menu"]')) putBack() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [picked])

  /** Use an image as the book's cover (a picker when no image is given), or go back to its own. */
  const changeCover = async (path: string, action: { imagePath?: string } | 'reset') => {
    if (coverBusy) return
    setError(null)
    setCoverBusy(path)
    try {
      const next = action === 'reset' ? await window.api.file.resetRecentCover(path) : await window.api.file.setRecentCover(path, action.imagePath)
      if (!next) return
      coverCache.set(path, next)
      setCovers(new Map(coverCache))
      if (next.wantsPageCover) setCoverReload(n => n + 1)
    } catch (e) {
      setError(errorText(e, '표지를 바꾸지 못했습니다.'))
    } finally { setCoverBusy(null) }
  }

  const dropCover = (path: string, event: React.DragEvent) => {
    const file = Array.from(event.dataTransfer.files).find(isImageFile)
    if (!file) return // anything else (an EPUB, say) still opens as a document
    event.preventDefault()
    event.stopPropagation()
    const imagePath = window.api.utils.getPathForFile(file)
    if (imagePath) void changeCover(path, { imagePath })
  }

  const openRecent = async (path: string, mode: ReadMode, cover: DOMRect | null) => {
    if (opening) return
    setError(null)
    setOpening(path)
    const book = books.find(item => item.path === path)
    const kind = /\.epub$/i.test(path) ? 'epub' : /\.pdf$/i.test(path) ? 'pdf' : null
    try {
      const existing = useDocumentStore.getState().tabs.find(tab => tab.filePath === path)
      const document = existing ? null : await window.api.file.read(path)
      if (kind === 'epub') useUIStore.getState().setEpubViewMode(mode)
      if (kind === 'pdf') useUIStore.getState().setPdfViewMode(mode)
      if (kind && mode === '3d' && cover && book) useBookOpening.getState().start(book, cover)
      if (existing) useDocumentStore.getState().selectTab(existing.id)
      else setDocument(document!)
      onDocumentOpened()
    } catch (e) {
      const message = errorText(e, '문서를 열 수 없습니다. 파일 위치를 확인해 주세요.')
      if (/ENOENT/.test(message)) { statusCache.set(path, 'missing'); setStatuses(new Map(statusCache)) }
      else setError(message)
    } finally { setOpening(null) }
  }

  return <div className="library"><main className="home-workspace">
    <header className="home-heading">
      <h1>서가 <small>{needle ? `${recentFiles.length}권 중 ${shown.length}권` : `${recentFiles.length}권`}</small></h1>
      <div className="recent-tools">
        {missing.length > 0 && <Button size="sm" variant="ghost" className="recent-cleanup" onClick={() => void removeRecent(missing)} title="디스크에서 찾을 수 없는 문서를 서가에서 뺍니다. 파일은 지우지 않습니다.">
          <Trash2 data-icon="inline-start" />없는 파일 정리 ({missing.length})
        </Button>}
        <label className="recent-search"><Search /><input aria-label="서가 검색" placeholder="책 찾기" value={query} onChange={e => setQuery(e.target.value)} /></label>
        <Button variant="secondary" className="home-open" onClick={onOpenFile}><FolderOpen data-icon="inline-start" />문서 열기<kbd>⌘O</kbd></Button>
      </div>
    </header>
    <div className="shelf-tools">
      {books.length > 1 && <div className="shelf-order" role="group" aria-label="책 정렬"><span>정렬</span>
        {SHELF_ORDERS.map(order => <button key={order} aria-pressed={order === shelfOrder} onClick={() => rearrange(order)}>{ORDER_NAMES[order]}</button>)}
      </div>}
      <p className="home-drop-hint"><Upload />책 파일을 책장 아무 곳에나 끌어다 놓으세요</p>
      <label className="shelf-size" title="책 크기 (두 번 클릭하면 기본 크기)"><Book /><input type="range" aria-label="책 크기" min={SHELF_SCALE.min} max={SHELF_SCALE.max} step={SHELF_SCALE.step} value={shelfScale}
          aria-valuetext={`기본 크기의 ${Math.round(shelfScale / SHELF_SCALE.initial * 100)}%`} onChange={event => setShelfScale(Number(event.target.value))} onDoubleClick={() => setShelfScale(SHELF_SCALE.initial)} /><Book /></label>
    </div>
    {error && !panelBook && <Alert variant="destructive" className="home-alert"><AlertDescription>{error}</AlertDescription></Alert>}
    {shown.length ? <Bookshelf books={sortBooks(shown, shelfOrder)} order={shelfOrder} movingFrom={movingFrom} scale={shelfScale} takenOut={pickedBook ? pickedBook.path : null} onPutBack={putBack} coversLabel={needle ? '찾은 책' : '최근 읽은 책'} onPick={(book, from) => { setError(null); setPicked({ path: book.path, from }) }} onDropCover={dropCover} />
      : <Empty><EmptyHeader><EmptyMedia variant="icon"><BookOpen /></EmptyMedia><EmptyTitle>{query ? '검색 결과가 없습니다' : '첫 문서를 열어보세요'}</EmptyTitle><EmptyDescription>{query ? '다른 제목이나 저자로 검색해 주세요.' : 'Markdown, Quarto, EPUB, PDF를 한곳에서 읽고 질문하세요.'}</EmptyDescription></EmptyHeader>{!query && <Button variant="outline" onClick={onOpenFile}>문서 선택</Button>}</Empty>}
  </main>
    {panelBook && <aside className="book-panel" aria-label="책 정보" style={{ width: panelWidth, maxWidth: 'min(46vw, calc(100vw - 360px))' }}>
      <div className="book-panel-resize" role="separator" aria-label="책 정보 너비" aria-orientation="vertical" onMouseDown={onResizePanel} />
      <BookDetail key={panelBook.path} book={panelBook} from={pickedBook ? picked.from : null} error={error}
        busy={opening === panelBook.path ? 'opening' : coverBusy === panelBook.path ? 'cover' : null}
        onRead={(mode, cover) => void openRecent(panelBook.path, mode, cover)}
        onChangeCover={() => void changeCover(panelBook.path, {})} onResetCover={() => void changeCover(panelBook.path, 'reset')}
        onRemove={() => void removeRecent([panelBook.path])} readPdfText={readPdfOpening} onPutBack={pickedBook ? putBack : null} />
    </aside>}
  </div>
}
