/** The menu of an existing highlight, under it. */
export function AnnotationMenu({ rect, onDelete }: { rect: DOMRect; onDelete: () => void }) {
  return (
    <div
      data-selection-menu="true"
      onMouseDown={(event) => event.preventDefault()}
      className="epub-annotation-menu selection-floating-menu fixed z-50 flex items-center rounded-lg border px-1 py-1 ui-text"
      style={{
        top: `${Math.min(window.innerHeight - 48, rect.bottom + 10)}px`,
        left: `${Math.min(Math.max(rect.left + rect.width / 2, 84), window.innerWidth - 84)}px`,
        transform: 'translateX(-50%)',
        background: 'var(--selection-menu-bg)',
        borderColor: 'var(--selection-menu-hair)',
        boxShadow: 'var(--shadow-lg)'
      }}
    >
      <button
        onClick={onDelete}
        className="selection-menu-item text-[rgba(255,130,120,0.95)] hover:text-[rgba(255,165,155,1)]"
        title="Delete highlight"
      >
        <svg className="h-3.5 w-3.5 shrink-0" viewBox="0 0 16 16" aria-hidden="true">
          <path className="icon-stroke" d="M3.5 4.5h9M6 4.5v-1h4v1M5 6.5l.4 6h5.2l.4-6M7 7.5v3.5M9 7.5v3.5" />
        </svg>
        Delete
      </button>
    </div>
  )
}
