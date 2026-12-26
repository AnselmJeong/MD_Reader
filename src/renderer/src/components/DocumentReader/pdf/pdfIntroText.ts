import { closePdfEngine, createPdfEngine, pdfBuffer } from './pdfEngine'

const PAGES = 14

/** The text of a PDF's first pages, for an introduction to it. */
export async function readPdfOpening(path: string): Promise<string> {
  const bytes = await window.api.file.readRecentPdf(path)
  const engine = await createPdfEngine()
  try {
    const doc = await engine.openDocumentBuffer({ id: path, content: pdfBuffer(bytes) }).toPromise()
    return await engine.extractText(doc, doc.pages.slice(0, PAGES).map((_, index) => index)).toPromise()
  } finally { closePdfEngine(engine) }
}
