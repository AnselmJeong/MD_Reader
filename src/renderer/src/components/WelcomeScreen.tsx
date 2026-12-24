import { useEffect, useMemo, useState } from 'react'
import { ArrowUpRight, BookOpen, FolderOpen, Search, Upload, Clock3, X, Trash2, CloudOff, FileQuestion, ImagePlus, RotateCcw } from 'lucide-react'
import type { PdfEngine } from '@embedpdf/models'
import { useDocumentStore } from '../store/useDocumentStore'
import { renderPdfCover } from './DocumentReader/pdf/pdfCover'
import { closePdfEngine, createPdfEngine } from './DocumentReader/pdf/pdfEngine'
import { Button } from './ui/button'
import { Badge } from './reui/badge'
import { Frame, FrameHeader, FramePanel, FrameTitle } from './reui/frame'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from './ui/empty'
import { Alert, AlertDescription } from './ui/alert'

interface WelcomeScreenProps { onOpenFile: () => void; onDocumentOpened: () => void }
type FileStatus = 'ok' | 'missing' | 'offline'
interface CoverInfo { title: string | null; author: string | null; cover: string | null; customCover?: boolean; wantsPageCover?: boolean }

const filename = (path: string) => path.split('/').pop() || path
const folder = (path: string) => path.split('/').slice(-2, -1)[0] || 'Local documents'
const format = (path: string) => path.split('.').pop()?.toUpperCase() || 'DOC'
const prettyName = (path: string) => filename(path).replace(/\.(epub|pdf|md|qmd|markdown|txt)$/i, '').replace(/[-_]/g, ' ')
const isImageFile = (file: File) => file.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|heic|tiff?|bmp)$/i.test(file.name)
const errorText = (e: unknown, fallback: string) => e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') || fallback : fallback
const hue = (path: string) => [...path].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 360, 7)

// Kept across visits to the home screen so covers do not flash or reload.
const coverCache = new Map<string, CoverInfo>()
const statusCache = new Map<string, FileStatus>()

function BookCover({ path, info, status }: { path: string; info?: CoverInfo; status?: FileStatus }) {
  const title = info?.title || prettyName(path)
  if (info?.cover && status !== 'missing') return <img className="book-cover-image" src={info.cover} alt="" draggable={false} />
  return <div className="book-cover-placeholder" style={{ '--cover-hue': hue(path) } as React.CSSProperties} aria-hidden="true">
    <span>{format(path)}</span>
    <strong>{title}</strong>
    {info?.author && <small>{info.author}</small>}
    <i />
  </div>
}

export function WelcomeScreen({ onOpenFile, onDocumentOpened }: WelcomeScreenProps) {
  const { recentFiles, setDocument, setRecentFiles } = useDocumentStore()
  const [query, setQuery] = useState('')
  const [opening, setOpening] = useState<string | null>(null)
  const [error, setError] = useState<{ message: string; path?: string } | null>(null)
  const [covers, setCovers] = useState<Map<string, CoverInfo>>(() => new Map(coverCache))
  const [statuses, setStatuses] = useState<Map<string, FileStatus>>(() => new Map(statusCache))
  const [coverBusy, setCoverBusy] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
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

  const titleOf = (path: string) => covers.get(path)?.title || prettyName(path)
  const recent = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return recentFiles
    return recentFiles.filter(path => `${filename(path)} ${covers.get(path)?.title ?? ''} ${covers.get(path)?.author ?? ''}`.toLowerCase().includes(needle))
  }, [covers, query, recentFiles])
  const missing = recentFiles.filter(path => statuses.get(path) === 'missing')
  const featured = !query ? recentFiles.find(path => statuses.get(path) !== 'missing') : undefined

  const removeRecent = async (paths: string[]) => {
    const next = await window.api.file.removeRecent(paths)
    paths.forEach(path => { coverCache.delete(path); statusCache.delete(path) })
    setRecentFiles(next)
    setError(current => current?.path && paths.includes(current.path) ? null : current)
  }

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
      setError({ message: errorText(e, '커버를 바꾸지 못했습니다.') })
    } finally { setCoverBusy(null) }
  }

  const dropCover = (path: string, event: React.DragEvent) => {
    const file = Array.from(event.dataTransfer.files).find(isImageFile)
    setDropTarget(null)
    if (!file) return // anything else (an EPUB, say) still opens as a document
    event.preventDefault()
    event.stopPropagation()
    const imagePath = window.api.utils.getPathForFile(file)
    if (imagePath) void changeCover(path, { imagePath })
  }

  const openRecent = async (path: string) => {
    if (opening) return
    setError(null)
    const status = statuses.get(path)
    if (status === 'missing') { setError({ message: `파일을 찾을 수 없습니다: ${path}`, path }); return }
    setOpening(path)
    try {
      const existing = useDocumentStore.getState().tabs.find(tab => tab.filePath === path)
      if (existing) useDocumentStore.getState().selectTab(existing.id)
      else setDocument(await window.api.file.read(path))
      onDocumentOpened()
    } catch (e) {
      const message = e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : ''
      if (/ENOENT/.test(message)) {
        statusCache.set(path, 'missing'); setStatuses(new Map(statusCache))
        setError({ message: `파일을 찾을 수 없습니다: ${path}`, path })
      } else setError({ message: message || '문서를 열 수 없습니다. 파일 위치를 확인해 주세요.' })
    } finally { setOpening(null) }
  }

  return <main className="home-workspace">
    <header className="home-heading">
      <div><p className="workspace-eyebrow">YOUR READING SPACE</p><h1>다시, 읽던 곳으로.</h1><p>최근 문서를 열거나 새 문서를 가져오세요.</p></div>
      <Button onClick={onOpenFile}><FolderOpen data-icon="inline-start" />문서 열기<kbd>⌘O</kbd></Button>
    </header>
    {error && <Alert variant="destructive" className="home-alert"><AlertDescription>
      <span>{error.message}</span>
      {error.path && <Button size="sm" variant="outline" onClick={() => void removeRecent([error.path!])}><Trash2 data-icon="inline-start" />목록에서 제거</Button>}
    </AlertDescription></Alert>}
    {featured && <section className="home-featured" aria-label="마지막으로 열었던 문서">
      <div className="featured-cover"><BookCover path={featured} info={covers.get(featured)} status={statuses.get(featured)} /></div>
      <div className="featured-details"><Badge variant="primary-light" radius="full">마지막으로 열었던 문서</Badge><h2 title={filename(featured)}>{titleOf(featured)}</h2><p><FolderOpen />{covers.get(featured)?.author ? `${covers.get(featured)!.author} · ${folder(featured)}` : folder(featured)}</p><Button variant="outline" disabled={Boolean(opening)} onClick={() => void openRecent(featured)}>{opening === featured ? '여는 중…' : '다시 열기'}<ArrowUpRight data-icon="inline-end" /></Button></div>
    </section>}
    <Frame variant="ghost" className="recent-frame">
      <FrameHeader className="recent-heading">
        <FrameTitle><Clock3 />최근 문서 <Badge variant="secondary" radius="full">{recentFiles.length}</Badge></FrameTitle>
        <div className="recent-tools">
          {missing.length > 0 && <Button size="sm" variant="ghost" className="recent-cleanup" onClick={() => void removeRecent(missing)} title="디스크에서 찾을 수 없는 문서를 목록에서 뺍니다. 파일은 지우지 않습니다.">
            <Trash2 data-icon="inline-start" />없는 파일 정리 ({missing.length})
          </Button>}
          <label className="recent-search"><Search /><input aria-label="최근 문서 검색" placeholder="문서 찾기" value={query} onChange={e => setQuery(e.target.value)} /></label>
        </div>
      </FrameHeader>
      <FramePanel className="recent-panel">
        {recent.length ? <div className="bookshelf">{recent.map(path => {
          const status = statuses.get(path)
          const info = covers.get(path)
          const editable = !status || status === 'ok'
          return <div key={path} className="book-card" data-status={status ?? 'ok'} data-cover-drop={editable ? '' : undefined} data-drop-target={dropTarget === path ? '' : undefined}
            onDragOver={editable ? event => { if (Array.from(event.dataTransfer.items).some(item => item.kind === 'file' && item.type.startsWith('image/'))) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setDropTarget(path) } } : undefined}
            onDragLeave={editable ? event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(current => current === path ? null : current) } : undefined}
            onDrop={editable ? event => dropCover(path, event) : undefined}>
            <button className="book-open" onClick={() => void openRecent(path)} disabled={Boolean(opening)} title={path}>
              <span className="book-cover">
                <BookCover path={path} info={info} status={status} />
                {status === 'missing' && <span className="book-flag"><FileQuestion />파일 없음</span>}
                {status === 'offline' && <span className="book-flag"><CloudOff />연결 안 됨</span>}
                {opening === path && <span className="book-flag">여는 중…</span>}
                {coverBusy === path && <span className="book-flag">커버 바꾸는 중…</span>}
                {dropTarget === path && <span className="book-flag book-drop-hint"><ImagePlus />놓으면 커버로 사용</span>}
                {!status || status === 'ok' ? opening !== path && <span className="book-format">{format(path)}</span> : null}
              </span>
              <strong>{titleOf(path)}</strong>
              <small>{info?.author || folder(path)}</small>
            </button>
            {editable && <span className="book-cover-tools">
              <button onClick={() => void changeCover(path, {})} disabled={Boolean(coverBusy)} aria-label={`${titleOf(path)} 커버 이미지 바꾸기`} title="커버 이미지 바꾸기 (이미지를 책 위에 끌어다 놓아도 됩니다)"><ImagePlus /></button>
              {info?.customCover && <button onClick={() => void changeCover(path, 'reset')} disabled={Boolean(coverBusy)} aria-label={`${titleOf(path)} 원래 커버로 되돌리기`} title="원래 커버로 되돌리기"><RotateCcw /></button>}
            </span>}
            <button className="book-remove" onClick={() => void removeRecent([path])} aria-label={`${titleOf(path)} 최근 목록에서 제거`} title="최근 목록에서 제거 (파일은 지우지 않음)"><X /></button>
          </div>
        })}</div> : <Empty><EmptyHeader><EmptyMedia variant="icon"><BookOpen /></EmptyMedia><EmptyTitle>{query ? '검색 결과가 없습니다' : '첫 문서를 열어보세요'}</EmptyTitle><EmptyDescription>{query ? '다른 문서 이름으로 검색해 주세요.' : 'Markdown, Quarto, EPUB, PDF를 한곳에서 읽고 질문하세요.'}</EmptyDescription></EmptyHeader>{!query && <Button variant="outline" onClick={onOpenFile}>문서 선택</Button>}</Empty>}
      </FramePanel>
    </Frame>
    <button className="home-dropzone" onClick={onOpenFile}><span><Upload /></span><div><strong>문서를 이곳에 놓으세요</strong><small>.md · .qmd · .epub · .pdf · .txt</small></div><kbd>⌘O</kbd></button>
  </main>
}
