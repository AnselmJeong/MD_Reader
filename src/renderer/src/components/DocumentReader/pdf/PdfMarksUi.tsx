import { AnnotationMenu } from '../AnnotationMenu'
import { BookSearchPanel } from '../BookSearchPanel'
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
      {marks.search.open && <BookSearchPanel {...marks.search} placeholder="PDF 전체에서 찾기" />}
    </>
  )
}
