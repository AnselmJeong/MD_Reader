import type { PdfEngine } from '@embedpdf/models'
import { pdfBuffer } from './pdfEngine'

// The library's covers are 2:3; drawn at about twice the size they are shown at.
const WIDTH = 480
const HEIGHT = 720

/** A PDF's first page as a cover: the whole page, the rest of the cover in the colours of its edges. */
export async function renderPdfCover(engine: PdfEngine<Blob>, id: string, bytes: Uint8Array): Promise<string> {
  const doc = await engine.openDocumentBuffer({ id, content: pdfBuffer(bytes) }).toPromise()
  try {
    const page = doc.pages[0]
    if (!page) throw new Error('The PDF has no pages')
    const scaleFactor = Math.min(WIDTH / page.size.width, HEIGHT / page.size.height)
    const image = await engine.renderPageRaw(doc, page, { scaleFactor, dpr: 1, withAnnotations: true }).toPromise()
    const canvas = document.createElement('canvas')
    canvas.width = WIDTH
    canvas.height = HEIGHT
    const context = canvas.getContext('2d')!
    const x = Math.round((WIDTH - image.width) / 2)
    const y = Math.round((HEIGHT - image.height) / 2)
    const colorAt = (column: number, row: number) => {
      const at = (row * image.width + column) * 4
      return `rgb(${image.data[at]}, ${image.data[at + 1]}, ${image.data[at + 2]})`
    }
    context.fillStyle = colorAt(0, 0)
    context.fillRect(0, 0, WIDTH, HEIGHT)
    context.fillStyle = colorAt(image.width - 1, image.height - 1)
    if (y > 0) context.fillRect(0, HEIGHT / 2, WIDTH, HEIGHT / 2)
    else context.fillRect(WIDTH / 2, 0, WIDTH / 2, HEIGHT)
    context.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), x, y)
    return canvas.toDataURL('image/jpeg', 0.86)
  } finally {
    engine.closeDocument(doc).wait(() => undefined, () => undefined)
  }
}
