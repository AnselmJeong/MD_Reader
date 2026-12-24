import { TocPanel } from '../TocPanel'
import type { PdfOutlineItem } from './pdfOutline'

interface PdfTocProps {
  outline: PdfOutlineItem[]
  current: PdfOutlineItem | null
  onNavigate: (page: number) => void
  onClose: () => void
}

export function PdfToc({ outline, current, onNavigate, onClose }: PdfTocProps) {
  return (
    <TocPanel>
      <div className="h-full w-72 shrink-0 overflow-y-auto border-r border-border bg-surface-alt">
        <div className="sticky top-0 flex items-center justify-between border-b border-border bg-surface-alt px-4 py-3">
          <span className="small-caps text-on-surface">Contents</span>
          <button onClick={onClose} className="rounded px-1 text-on-surface-muted transition-colors hover:bg-[var(--ink-3)] hover:text-on-surface" aria-label="목차 닫기">
            <svg className="h-4 w-4" viewBox="0 0 16 16" aria-hidden="true"><path className="icon-stroke" d="M4 4l8 8M12 4l-8 8" /></svg>
          </button>
        </div>
        <div className="p-3">
          {outline.map((item, index) => (
            <button
              key={index}
              onClick={() => item.page && onNavigate(item.page)}
              disabled={!item.page}
              aria-current={item === current ? 'true' : undefined}
              className={`flex w-full items-baseline gap-2 rounded-md px-3 py-1.5 text-left text-[12px] transition-colors hover:bg-[var(--ink-3)] ui-text ${item === current ? 'bg-[var(--ink-3)]' : ''}`}
              style={{ paddingLeft: `${Math.min(item.depth, 4) * 16 + 12}px` }}
              title={item.label}
            >
              <span className={`min-w-0 flex-1 truncate ${item.depth === 0 ? 'font-semibold text-on-surface' : 'text-on-surface-muted'}`}>{item.label}</span>
              {item.page && <span className="shrink-0 tabular-nums text-on-surface-muted">{item.page}</span>}
            </button>
          ))}
          {outline.length === 0 && <p className="px-3 py-2 text-[12px] text-on-surface-muted">이 PDF에는 목차가 없습니다.</p>}
        </div>
      </div>
    </TocPanel>
  )
}
