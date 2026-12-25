import type { PdfDocumentObject, PdfEngine } from '@embedpdf/models';
import type { PdfMark, PdfMarkStyle } from '../../../components/DocumentReader/pdf/usePdfMarks';
import { LOGICAL_PAGE_WIDTH } from '../epub/epubPaginator';
import { THEME_PALETTES, type BookDocument, type BookMetadata, type ReadingAnchor, type ThemeMode } from '../../types/book';

// Deeper than on the 2D page: the 3D page is lit and tone-mapped, which washes colours out.
const MARK_COLORS: Record<PdfMarkStyle, string> = {
  yellow: '#ffd84d',
  green: '#9fdc97',
  blue: '#93c4f5',
  pink: '#f3a3c9',
  'red-underline': '#d63f37',
  selection: '#8db4f2',
  match: '#ffe58a',
  'active-match': '#ff9d3c',
  coach: 'oklch(0.47 0.18 245)' // as on the 3D page of an EPUB
};
/** Page pictures kept so that a changed mark (a selection being dragged) needs no new one: the open pages and one more. */
const KEPT_RASTERS = 3;

/**
 * A PDF as a book for the 3D stage. The stage draws page index 0 on the left, but page 1 of a
 * book lies on the right, so index 0 is a blank leaf and every other index is the page number.
 */
export class PdfAdapter implements BookDocument {
  public readonly format = 'pdf' as const;
  public readonly isReflowable = false;
  public readonly metadata: BookMetadata = { title: '', author: '', language: '', toc: [] };
  private readonly aspect: number;
  private readonly marks = new Map<number, PdfMark[]>();
  private readonly rasters = new Map<string, HTMLCanvasElement>();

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

  /** The part of a book page that a PDF page covers: one of another shape is centred on it. */
  private frame(pageIndex: number): { width: number; height: number; x: number; y: number } {
    const { size } = this.doc.pages[pageIndex - 1];
    const relative = size.width / size.height / this.aspect;
    const width = Math.min(1, relative);
    const height = Math.min(1, 1 / relative);
    return { width, height, x: (1 - width) / 2, y: (1 - height) / 2 };
  }

  /** From a spot on the sheet (u: 0 left → 1 right, v: 0 bottom → 1 top) to the PDF page's own units. */
  public fromSheet(pageIndex: number, u: number, v: number): { x: number; y: number } | null {
    const page = this.doc.pages[pageIndex - 1];
    if (!page) return null;
    const frame = this.frame(pageIndex);
    return { x: ((u - frame.x) / frame.width) * page.size.width, y: ((1 - v - frame.y) / frame.height) * page.size.height };
  }

  public toSheet(pageIndex: number, x: number, y: number): { u: number; v: number } | null {
    const page = this.doc.pages[pageIndex - 1];
    if (!page) return null;
    const frame = this.frame(pageIndex);
    return { u: frame.x + (x / page.size.width) * frame.width, v: 1 - frame.y - (y / page.size.height) * frame.height };
  }

  /** What to draw over a page's text. True if that changed, and the page needs drawing again. */
  public setMarks(pageIndex: number, marks: PdfMark[]): boolean {
    if (JSON.stringify(marks) === JSON.stringify(this.marks.get(pageIndex) ?? [])) return false;
    this.marks.set(pageIndex, marks);
    return true;
  }

  private async raster(pageIndex: number, scaleFactor: number): Promise<HTMLCanvasElement> {
    const key = `${pageIndex}:${scaleFactor}`;
    let raster = this.rasters.get(key);
    if (!raster) {
      const image = await this.engine.renderPageRaw(this.doc, this.doc.pages[pageIndex - 1], { scaleFactor, dpr: 1, withAnnotations: true }).toPromise();
      raster = document.createElement('canvas');
      raster.width = image.width;
      raster.height = image.height;
      raster.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
    }
    this.rasters.delete(key);
    this.rasters.set(key, raster);
    if (this.rasters.size > KEPT_RASTERS) this.rasters.delete(this.rasters.keys().next().value!);
    return raster;
  }

  public async renderPage(pageIndex: number, target: HTMLCanvasElement, width: number, height: number, theme: ThemeMode): Promise<void> {
    const page = this.doc.pages[pageIndex - 1];
    const frame = page && this.frame(pageIndex);
    const scale = page && (width * frame.width) / page.size.width;
    const raster = page && await this.raster(pageIndex, scale);
    const ctx = target.getContext('2d')!;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = THEME_PALETTES[theme].paperBg;
    ctx.fillRect(0, 0, width, height);
    if (!raster) return;
    // Printed on the book's paper: white takes the paper's colour.
    ctx.globalCompositeOperation = 'multiply';
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(raster, width * frame.x, height * frame.y, width * frame.width, height * frame.height);
    // Placed as the picture above is, on each axis by itself, so that marks stay on their words
    // whatever shape the canvas has.
    const scaleX = (width * frame.width) / page.size.width;
    const scaleY = (height * frame.height) / page.size.height;
    for (const { rect: { origin, size }, style } of this.marks.get(pageIndex) ?? []) {
      const x = width * frame.x + origin.x * scaleX;
      const y = height * frame.y + origin.y * scaleY;
      if (style === 'coach') {
        this.drawCoachMark(ctx, width, x, y, size.width * scaleX, size.height * scaleY);
        continue;
      }
      const thickness = style === 'red-underline' ? Math.max(1.8, size.height * 0.1) : size.height;
      ctx.fillStyle = MARK_COLORS[style];
      ctx.fillRect(x, y + (size.height - thickness) * scaleY, size.width * scaleX, thickness * scaleY);
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  /** The dotted underline of an EPUB's 3D page, with its soft wash, in the same proportion to the page. */
  private drawCoachMark(ctx: CanvasRenderingContext2D, pageWidth: number, x: number, y: number, width: number, height: number): void {
    const unit = pageWidth / LOGICAL_PAGE_WIDTH;
    ctx.save();
    ctx.fillStyle = ctx.strokeStyle = MARK_COLORS.coach;
    ctx.globalAlpha = 0.13;
    ctx.fillRect(x - unit, y, width + 2 * unit, height);
    ctx.globalAlpha = 1;
    ctx.lineWidth = 2.6 * unit;
    ctx.lineCap = 'round';
    ctx.setLineDash([0.1 * unit, 4.4 * unit]);
    ctx.beginPath();
    ctx.moveTo(x, y + height + unit);
    ctx.lineTo(x + width, y + height + unit);
    ctx.stroke();
    ctx.restore();
  }

  public dispose(): void {
    // The engine belongs to the view that made it, which closes the document with it.
  }
}
