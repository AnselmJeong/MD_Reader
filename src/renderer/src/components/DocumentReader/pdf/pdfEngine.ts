import { createPdfiumEngine, type FontFallbackConfig } from '@embedpdf/engines/pdfium-worker-engine'
import { FontCharset, type PdfEngine } from '@embedpdf/models'
import pdfiumWasm from '@embedpdf/pdfium/pdfium.wasm?url'
// The package does not export its font files, so they are named by path.
import koreanBold from '../../../../../../node_modules/@embedpdf/fonts-kr/fonts/NotoSansKR-Bold.otf?url'
import koreanRegular from '../../../../../../node_modules/@embedpdf/fonts-kr/fonts/NotoSansKR-Regular.otf?url'

const absolute = (url: string) => new URL(url, window.location.href).href

// Drawn when a PDF names a font without carrying it; without one PDFium leaves that text blank.
// The Korean face also covers kana and most Chinese characters, so it stands in for those too.
// The engine accepts a font only from a request that answers 200, which file:// URLs (the packaged
// app) never do: it gets blob URLs of the bundled files instead.
let fontFallback: Promise<FontFallbackConfig | null> | null = null
async function loadFontFallback(): Promise<FontFallbackConfig> {
  const blobUrl = async (url: string) => URL.createObjectURL(await (await fetch(absolute(url))).blob())
  const [regular, bold] = await Promise.all([blobUrl(koreanRegular), blobUrl(koreanBold)])
  const korean = [{ url: regular, weight: 400 }, { url: bold, weight: 700 }]
  return {
    fonts: {
      [FontCharset.HANGEUL]: korean,
      [FontCharset.SHIFTJIS]: korean,
      [FontCharset.GB2312]: korean,
      [FontCharset.CHINESEBIG5]: korean
    }
  }
}

/** A PDFium engine in a worker of its own. Whoever asks for it ends it with `closePdfEngine`. */
export async function createPdfEngine(): Promise<PdfEngine<Blob>> {
  fontFallback ??= loadFontFallback().catch(cause => {
    console.error('[PDF] Failed to load the fallback fonts:', cause)
    return null
  })
  // The worker is made from a blob, where only absolute URLs resolve.
  return createPdfiumEngine(absolute(pdfiumWasm), { fontFallback: await fontFallback })
}

export function closePdfEngine(engine: PdfEngine<Blob>): void {
  const destroy = () => { engine.destroy?.() }
  engine.closeAllDocuments().wait(destroy, destroy)
}

/** The bytes as a buffer of their own, whatever view they arrived in. */
export function pdfBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer as ArrayBuffer
}
