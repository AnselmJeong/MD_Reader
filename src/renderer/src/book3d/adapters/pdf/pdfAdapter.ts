import type { PdfDocumentObject, PdfEngine } from '@embedpdf/models';
import { THEME_PALETTES, type BookDocument, type BookMetadata, type ReadingAnchor, type ThemeMode } from '../../types/book';

/**
 * A PDF as a book for the 3D stage. The stage draws page index 0 on the left, but page 1 of a
 * book lies on the right, so index 0 is a blank leaf and every other index is the page number.
 */
export class PdfAdapter implements BookDocument {
  public readonly format = 'pdf' as const;
  public readonly isReflowable = false;
  public readonly metadata: BookMetadata = { title: '', author: '', language: '', toc: [] };
  private readonly aspect: number;

  private constructor(public readonly engine: PdfEngine<Blob>, public readonly doc: PdfDocumentObject) {
    // The shape most pages have; a cover or a fold-out is often different.
    const counts = new Map<string, { aspect: number; count: number }>();
    for (const { size } of doc.pages) {
      const aspect = size.width / size.height;
      const entry = counts.get(aspect.toFixed(2)) ?? { aspect, count: 0 };
      entry.count++;
      counts.set(aspect.toFixed(2), entry);
    }
    this.aspect = [...counts.values()].reduce((best, entry) => (entry.count > best.count ? entry : best)).aspect;
  }

  public static async open(engine: PdfEngine<Blob>, id: string, content: ArrayBuffer): Promise<PdfAdapter> {
    return new PdfAdapter(engine, await engine.openDocumentBuffer({ id, content }).toPromise());
  }

  public getPageCount(): number {
    return this.doc.pageCount + 1;
  }

  public getPageAspectRatio(): number {
    return this.aspect;
  }

  public getPageIndexForSpine(): number {
    return 1;
  }

  public getAnchorForPage(pageIndex: number): ReadingAnchor {
    return { spineIndex: 0, blockIndex: pageIndex, tokenOffset: 0, globalProgress: pageIndex / this.doc.pageCount };
  }

  public async renderPage(pageIndex: number, target: HTMLCanvasElement, width: number, height: number, theme: ThemeMode): Promise<void> {
    const page = this.doc.pages[pageIndex - 1];
    let raster: HTMLCanvasElement | null = null;
    // The canvas stands for a whole book page; a page of another shape is centred on it.
    const relative = page ? page.size.width / page.size.height / this.aspect : 1;
    const drawWidth = width * Math.min(1, relative);
    const drawHeight = height * Math.min(1, 1 / relative);
    if (page) {
      const image = await this.engine.renderPageRaw(this.doc, page, { scaleFactor: drawWidth / page.size.width, dpr: 1, withAnnotations: true }).toPromise();
      raster = document.createElement('canvas');
      raster.width = image.width;
      raster.height = image.height;
      raster.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
    }
    const ctx = target.getContext('2d')!;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = THEME_PALETTES[theme].paperBg;
    ctx.fillRect(0, 0, width, height);
    if (!raster) return;
    // Printed on the book's paper: white takes the paper's colour.
    ctx.globalCompositeOperation = 'multiply';
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(raster, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
    ctx.globalCompositeOperation = 'source-over';
  }

  public dispose(): void {
    // The engine belongs to the view that made it, which closes the document with it.
  }
}
