import type {
  BookDocument,
  BookMetadata,
  ReadingAnchor,
  ThemeMode,
  TypographySettings
} from '../../types/book';
import { parseEpubBuffer, type ParsedEpub } from './epubParser';
import {
  EpubPaginator,
  getMargins,
  LOGICAL_PAGE_HEIGHT,
  LOGICAL_PAGE_WIDTH,
  type PaginatedPage
} from './epubPaginator';
import { collectBoxClasses, parseXhtmlToBlocks, type SemanticBlock } from './xhtmlParser';
import { renderPaginatedPageToCanvas, type PageInkRect, type PageMarkRect, type PageSelectionRect } from './canvasPageRenderer';
import { mathPlainText } from './mathLayout';
import { normalizeCoachText } from '../../../../../shared/coach';

export type { PageInkRect, PageMarkRect, PageSelectionRect };

/** A caret position in a chapter's whitespace-free text (an offset between characters). */
export interface TextCaret {
  spineIndex: number;
  offset: number;
}

/** Whitespace-free text of one chapter as laid out, with each character's place on the pages. */
export interface SpineTextIndex {
  text: string;
  positions: Array<{ page: number; line: number; run: number; char: number }>;
}

/** Characters [start, end) of a chapter's whitespace-free text. */
export interface TextRange {
  spineIndex: number;
  start: number;
  end: number;
}

export interface QuoteEntry {
  cardId: string;
  quote: string;
  occurrence?: number;
}

/** Same comparison as the 2D coach marks: whitespace is ignored, quotes and dashes normalized. */
export const compactText = (text: string): string => normalizeCoachText(text).replace(/\s+/g, '');

/** The pages whose rectangles differ between two versions. */
function changedPages<T extends PageSelectionRect>(before: Map<number, T[]>, after: Map<number, T[]>, tagOf: (rect: T) => string): number[] {
  const signature = (rects: T[] | undefined) =>
    (rects ?? []).map((r) => `${tagOf(r)}:${Math.round(r.x)}:${Math.round(r.y)}:${Math.round(r.width)}`).join('|');
  return [...new Set([...before.keys(), ...after.keys()])].filter((page) => signature(before.get(page)) !== signature(after.get(page)));
}

/** Pixel size from a PNG, GIF, JPEG or WebP header, without decoding the image. */
export function readImageSize(bytes: Uint8Array): { width: number; height: number } | null {
  const at = (i: number) => bytes[i] ?? 0;
  if (bytes.length > 24 && at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (bytes.length > 10 && at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46) {
    return { width: at(6) | (at(7) << 8), height: at(8) | (at(9) << 8) };
  }
  if (at(0) === 0xff && at(1) === 0xd8) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (at(i) !== 0xff) { i++; continue; }
      const marker = at(i + 1);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: (at(i + 5) << 8) | at(i + 6), width: (at(i + 7) << 8) | at(i + 8) };
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      i += 2 + ((at(i + 2) << 8) | at(i + 3));
    }
    return null;
  }
  if (bytes.length > 30 && at(0) === 0x52 && at(1) === 0x49 && at(8) === 0x57 && at(9) === 0x45) {
    const chunk = String.fromCharCode(at(12), at(13), at(14), at(15));
    if (chunk === 'VP8X') return { width: 1 + (at(24) | (at(25) << 8) | (at(26) << 16)), height: 1 + (at(27) | (at(28) << 8) | (at(29) << 16)) };
    if (chunk === 'VP8 ') return { width: (at(26) | (at(27) << 8)) & 0x3fff, height: (at(28) | (at(29) << 8)) & 0x3fff };
    if (chunk === 'VP8L') {
      const b = at(21) | (at(22) << 8) | (at(23) << 16) | (at(24) << 24);
      return { width: 1 + (b & 0x3fff), height: 1 + ((b >> 14) & 0x3fff) };
    }
  }
  return null;
}

export function parseChapterDocument(xhtml: string): Document {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xhtml, 'application/xhtml+xml');
  if (doc.querySelector('parsererror') || !doc.body) return parser.parseFromString(xhtml, 'text/html');
  return doc;
}

export class EpubAdapter implements BookDocument {
  public readonly format = 'epub' as const;
  public readonly isReflowable = true;
  public readonly metadata: BookMetadata;

  private parsed: ParsedEpub;
  private chapters: Array<{ spineIndex: number; chapterTitle: string; blocks: SemanticBlock[] }>;
  private paginator: EpubPaginator;
  private pages: PaginatedPage[] = [];
  private spineStartPage = new Map<number, number>();
  private settings: TypographySettings;
  private bitmapCache = new Map<string, ImageBitmap>();
  private imageUrls = new Map<string, string>();
  private textIndexCache = new Map<number, SpineTextIndex>();
  private chapterDocs = new Map<number, Document>();
  private marksByPage = new Map<number, PageMarkRect[]>();
  private markColor = '#3b6fb6';
  private selectionByPage = new Map<number, PageSelectionRect[]>();
  private selectionColor = '#3d7bd9';
  private inkByPage = new Map<number, PageInkRect[]>();
  private measureCtx: CanvasRenderingContext2D | null = null;

  private constructor(
    parsed: ParsedEpub,
    chapters: Array<{ spineIndex: number; chapterTitle: string; blocks: SemanticBlock[] }>,
    settings: TypographySettings
  ) {
    this.parsed = parsed;
    this.chapters = chapters;
    this.metadata = parsed.metadata;
    this.settings = { ...settings };
    this.paginator = new EpubPaginator();
    this.runPagination();
  }

  public static async fromBuffer(
    buffer: ArrayBuffer,
    initialSettings: TypographySettings
  ): Promise<EpubAdapter> {
    const parsed = await parseEpubBuffer(buffer);
    const chapters: Array<{ spineIndex: number; chapterTitle: string; blocks: SemanticBlock[] }> = [];

    // Which classes the book's own stylesheets draw as panels (notes, explanation boxes).
    const decoder = new TextDecoder('utf-8');
    const stylesheets: string[] = [];
    for (const [path, bytes] of parsed.files) {
      if (path.toLowerCase().endsWith('.css')) stylesheets.push(decoder.decode(bytes));
    }
    for (const item of parsed.spine) {
      for (const style of item.xhtml.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) stylesheets.push(style[1]);
    }
    const boxClasses = collectBoxClasses(stylesheets);

    for (let i = 0; i < parsed.spine.length; i++) {
      const item = parsed.spine[i];
      const { blocks, inferredTitle } = parseXhtmlToBlocks(item.xhtml, item.fullPath, i, boxClasses);
      // Images are laid out at their own proportions (and never blown up past their pixel size).
      for (const block of blocks) {
        if (block.kind !== 'image' || !block.imagePath) continue;
        const lower = block.imagePath.toLowerCase();
        let bytes = parsed.files.get(block.imagePath);
        if (!bytes) for (const [key, value] of parsed.files) if (key.toLowerCase() === lower) { bytes = value; break; }
        const size = bytes ? readImageSize(bytes) : null;
        if (size && size.width > 0 && size.height > 0) {
          block.imageWidth = size.width;
          block.imageHeight = size.height;
        }
      }
      const chapterTitle = item.chapterTitle || inferredTitle || `Chapter ${i + 1}`;
      item.chapterTitle = chapterTitle;
      chapters.push({
        spineIndex: i,
        chapterTitle,
        blocks
      });
    }

    // If TOC was empty, synthesize TOC from chapter titles
    if (parsed.metadata.toc.length === 0) {
      for (const ch of chapters) {
        if (ch.blocks.length > 0) {
          parsed.metadata.toc.push({
            label: ch.chapterTitle,
            href: parsed.spine[ch.spineIndex].fullPath,
            spineIndex: ch.spineIndex,
            depth: 0
          });
        }
      }
    }

    return new EpubAdapter(parsed, chapters, initialSettings);
  }

  private runPagination(): void {
    const result = this.paginator.paginate(
      this.chapters,
      this.settings,
      this.parsed.loadedFontFamilies
    );
    this.pages = result.pages;
    this.spineStartPage = result.spineStartPage;
    this.textIndexCache.clear();
    this.marksByPage.clear();
    this.selectionByPage.clear();
    this.inkByPage.clear();

    for (const item of this.metadata.toc) {
      item.pageIndex = this.spineStartPage.get(item.spineIndex) ?? 0;
    }
  }

  public getPageCount(): number {
    return this.pages.length;
  }

  public getPageAspectRatio(): number {
    return LOGICAL_PAGE_WIDTH / LOGICAL_PAGE_HEIGHT;
  }

  public getPageIndexForSpine(spineIndex: number): number {
    return this.spineStartPage.get(spineIndex) ?? 0;
  }

  public getAnchorForPage(pageIndex: number): ReadingAnchor {
    const clamped = Math.max(0, Math.min(this.pages.length - 1, pageIndex));
    return { ...this.pages[clamped].startAnchor };
  }

  public async relayout(settings: TypographySettings, anchor: ReadingAnchor): Promise<number> {
    this.settings = { ...settings };
    this.runPagination();
    return this.findPageForAnchor(anchor);
  }

  private findPageForAnchor(anchor: ReadingAnchor): number {
    // Find the last page whose startAnchor <= target anchor
    let best = 0;
    for (let i = 0; i < this.pages.length; i++) {
      const a = this.pages[i].startAnchor;
      const cmp =
        a.spineIndex !== anchor.spineIndex
          ? a.spineIndex - anchor.spineIndex
          : a.blockIndex !== anchor.blockIndex
            ? a.blockIndex - anchor.blockIndex
            : a.tokenOffset - anchor.tokenOffset;
      if (cmp <= 0) {
        best = i;
      } else {
        break;
      }
    }
    return best;
  }

  private async getImageBitmap(path: string): Promise<ImageBitmap | null> {
    const cached = this.bitmapCache.get(path);
    if (cached) return cached;

    let bytes = this.parsed.files.get(path);
    if (!bytes) {
      const lower = path.toLowerCase();
      for (const [k, v] of this.parsed.files.entries()) {
        if (k.toLowerCase() === lower) {
          bytes = v;
          break;
        }
      }
    }
    if (!bytes) return null;

    try {
      const mime = path.toLowerCase().endsWith('.svg')
        ? 'image/svg+xml'
        : path.toLowerCase().endsWith('.png')
          ? 'image/png'
          : path.toLowerCase().endsWith('.webp')
            ? 'image/webp'
            : 'image/jpeg';
      const blob = new Blob([bytes.slice()], { type: mime });
      if (mime === 'image/svg+xml') {
        const url = URL.createObjectURL(blob);
        try {
          const img = new Image();
          img.decoding = 'async';
          await new Promise<void>((res, rej) => {
            img.onload = () => res();
            img.onerror = () => rej(new Error('SVG load failed'));
            img.src = url;
          });
          const bmp = await createImageBitmap(img);
          this.bitmapCache.set(path, bmp);
          return bmp;
        } finally {
          URL.revokeObjectURL(url);
        }
      }
      const bmp = await createImageBitmap(blob);
      this.bitmapCache.set(path, bmp);
      return bmp;
    } catch {
      return null;
    }
  }

  public async renderPage(
    pageIndex: number,
    targetCanvas: HTMLCanvasElement,
    pixelWidth: number,
    pixelHeight: number,
    theme: ThemeMode
  ): Promise<void> {
    const page = pageIndex >= 0 && pageIndex < this.pages.length ? this.pages[pageIndex] : null;
    // Standard book convention: pageIndex 0 = page 1 (left or right depending on spread; here even index = left page, odd = right page)
    const isLeftPage = pageIndex % 2 === 0;
    await renderPaginatedPageToCanvas(
      page,
      this.metadata.title,
      pageIndex + 1,
      isLeftPage,
      this.settings.marginPreset,
      theme,
      targetCanvas,
      pixelWidth,
      pixelHeight,
      { getImageBitmap: (p) => this.getImageBitmap(p) },
      { rects: this.marksByPage.get(pageIndex) ?? [], color: this.markColor },
      { rects: this.selectionByPage.get(pageIndex) ?? [], color: this.selectionColor },
      this.inkByPage.get(pageIndex)
    );
  }

  // ─── Spine and text lookups used by the host app ───

  /** Every distinct character in the book: web fonts split by unicode-range load only what is asked for. */
  public getDistinctCharacters(): string {
    const seen = new Set<string>();
    for (const chapter of this.chapters) {
      for (const block of chapter.blocks) {
        for (const run of block.runs) for (const ch of run.text) seen.add(ch);
      }
    }
    return [...seen].join('');
  }

  public getSpineItems(): Array<{ spineIndex: number; href: string; cfiBase: string; chapterTitle: string }> {
    return this.parsed.spine.map((item, spineIndex) => ({
      spineIndex,
      href: item.href.split('#')[0],
      cfiBase: item.cfiBase,
      chapterTitle: item.chapterTitle
    }));
  }

  /** The spine item whose manifest href (the key epub.js uses) matches. */
  public getSpineIndexForHref(href: string | null | undefined): number {
    if (!href) return -1;
    const clean = (value: string) => {
      const base = value.split('#')[0];
      try {
        return decodeURIComponent(base);
      } catch {
        return base;
      }
    };
    const target = clean(href);
    const exact = this.parsed.spine.findIndex((item) => clean(item.href) === target);
    if (exact >= 0) return exact;
    return this.parsed.spine.findIndex(
      (item) => item.fullPath === target || item.fullPath.endsWith(`/${target}`) || target.endsWith(`/${clean(item.href)}`)
    );
  }

  public getPageSpine(pageIndex: number): number {
    return this.pages[pageIndex]?.spineIndex ?? -1;
  }

  /** First and last page of a chapter (inclusive), or null if it has no pages. */
  public getSpinePageRange(spineIndex: number): [number, number] | null {
    const start = this.spineStartPage.get(spineIndex);
    if (start === undefined) return null;
    let end = start;
    while (end + 1 < this.pages.length && this.pages[end + 1].spineIndex === spineIndex) end++;
    return [start, end];
  }

  /** The chapter's XHTML as a document, parsed the way epub.js shows it (for CFIs and coach anchors). */
  public getChapterDocument(spineIndex: number): Document | null {
    const item = this.parsed.spine[spineIndex];
    if (!item) return null;
    let doc = this.chapterDocs.get(spineIndex);
    if (!doc) {
      doc = parseChapterDocument(item.xhtml);
      this.chapterDocs.set(spineIndex, doc);
    }
    return doc;
  }

  /** The words printed on one page, paragraphs separated by blank lines. */
  public getPageText(pageIndex: number): string {
    const page = this.pages[pageIndex];
    if (!page) return '';
    let text = '';
    for (const line of page.lines) {
      text += line.runs.map((run) => (run.math ? mathPlainText(run.math.spec) : run.text)).join('');
      text += line.isLastInParagraph ? '\n\n' : ' ';
    }
    return text.trim();
  }

  /** Counts of what the layout holds, for tests. */
  public getLayoutStats(): { pages: number; mathRuns: number; boxes: number; printedText: string } {
    let mathRuns = 0;
    let boxes = 0;
    let printedText = '';
    for (const page of this.pages) {
      boxes += page.boxes.length;
      for (const line of page.lines) {
        for (const run of line.runs) {
          if (run.math) mathRuns++;
          printedText += run.text;
        }
        printedText += '\n';
      }
    }
    return { pages: this.pages.length, mathRuns, boxes, printedText };
  }

  public getSpineTextIndex(spineIndex: number): SpineTextIndex {
    const cached = this.textIndexCache.get(spineIndex);
    if (cached) return cached;
    const index: SpineTextIndex = { text: '', positions: [] };
    const range = this.getSpinePageRange(spineIndex);
    if (range) {
      for (let page = range[0]; page <= range[1]; page++) {
        this.pages[page].lines.forEach((line, lineIndex) => {
          line.runs.forEach((run, runIndex) => {
            if (run.isSpace) return;
            for (let char = 0; char < run.text.length; char++) {
              const value = compactText(run.text[char]);
              if (!value) continue;
              index.text += value;
              index.positions.push({ page, line: lineIndex, run: runIndex, char });
            }
          });
        });
      }
    }
    this.textIndexCache.set(spineIndex, index);
    return index;
  }

  /** Where the first character of a page falls in its chapter's whitespace-free text. */
  public getCompactOffsetForPage(pageIndex: number): { spineIndex: number; offset: number } | null {
    const page = this.pages[pageIndex];
    if (!page) return null;
    const index = this.getSpineTextIndex(page.spineIndex);
    const offset = index.positions.findIndex((position) => position.page >= pageIndex);
    return { spineIndex: page.spineIndex, offset: offset < 0 ? index.positions.length : offset };
  }

  public getPageForCompactOffset(spineIndex: number, offset: number): number {
    const index = this.getSpineTextIndex(spineIndex);
    const position = index.positions[Math.max(0, Math.min(index.positions.length - 1, offset))];
    return position?.page ?? this.getPageIndexForSpine(spineIndex);
  }

  private measureText(text: string, font: string): number {
    if (!this.measureCtx) this.measureCtx = document.createElement('canvas').getContext('2d');
    if (!this.measureCtx) return 0;
    this.measureCtx.font = font;
    return this.measureCtx.measureText(text).width;
  }

  /** Underline rectangles for each quote, per page. `missing` counts quotes not found in the layout. */
  public findQuoteMarks(spineIndex: number, entries: QuoteEntry[]): { byPage: Map<number, PageMarkRect[]>; missing: number } {
    const byPage = new Map<number, PageMarkRect[]>();
    const index = this.getSpineTextIndex(spineIndex);
    let missing = 0;
    for (const entry of entries) {
      const needle = compactText(entry.quote);
      if (needle.length < 2) continue;
      let start = index.text.indexOf(needle);
      if (start < 0) {
        missing++;
        continue;
      }
      for (let n = entry.occurrence ?? 0; n > 0; n--) {
        const next = index.text.indexOf(needle, start + 1);
        if (next < 0) break;
        start = next;
      }
      for (const [page, rects] of this.rectsForRange(index, start, start + needle.length)) {
        byPage.set(page, [...(byPage.get(page) ?? []), ...rects.map((rect) => ({ ...rect, cardId: entry.cardId }))]);
      }
    }
    return { byPage, missing };
  }

  /** Left edge of the text column on a page (the gutter is on the right of left pages). */
  private leftMarginOf(pageIndex: number): number {
    const margins = getMargins(this.settings.marginPreset);
    return pageIndex % 2 === 0 ? margins.outer : margins.inner;
  }

  /** Where each character of a run starts and ends, in page coordinates. */
  private charEdges(pageIndex: number, lineIndex: number, runIndex: number): number[] {
    const line = this.pages[pageIndex].lines[lineIndex];
    const run = line.runs[runIndex];
    const left = this.leftMarginOf(pageIndex) + line.indentLeft + run.x;
    const edges = [left];
    for (let char = 1; char <= run.text.length; char++) {
      // A formula is one box: its characters are not drawn one by one.
      edges.push(run.math ? left + (run.width * char) / run.text.length : left + this.measureText(run.text.slice(0, char), run.fontString));
    }
    return edges;
  }

  /** One rectangle per printed line that the characters [start, end) of a chapter touch, per page. */
  private rectsForRange(index: SpineTextIndex, start: number, end: number): Map<number, PageSelectionRect[]> {
    const byPage = new Map<number, PageSelectionRect[]>();
    type Position = SpineTextIndex['positions'][number];
    let segment: { first: Position; last: Position } | null = null;
    const flush = () => {
      if (!segment) return;
      const { first, last } = segment;
      const line = this.pages[first.page].lines[first.line];
      const x = this.charEdges(first.page, first.line, first.run)[first.char];
      const right = this.charEdges(last.page, last.line, last.run)[last.char + 1];
      const rect: PageSelectionRect = {
        x,
        y: line.y,
        width: Math.max(2, right - x),
        height: line.height,
        baseline: line.y + line.baselineOffset,
        fontSize: Math.max(...line.runs.map((run) => run.fontSize))
      };
      byPage.set(first.page, [...(byPage.get(first.page) ?? []), rect]);
      segment = null;
    };
    for (let i = Math.max(0, start); i < Math.min(end, index.positions.length); i++) {
      const position = index.positions[i];
      if (segment && (segment.first.page !== position.page || segment.first.line !== position.line)) flush();
      if (!segment) segment = { first: position, last: position };
      else segment.last = position;
    }
    flush();
    return byPage;
  }

  /** Index of the first character at or after (page, line, run, char) in a chapter's text index. */
  private lowerBound(index: SpineTextIndex, page: number, line: number, run = 0, char = 0): number {
    let low = 0;
    let high = index.positions.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      const p = index.positions[mid];
      const before = p.page !== page ? p.page < page : p.line !== line ? p.line < line : p.run !== run ? p.run < run : p.char < char;
      if (before) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  /**
   * The caret under a point on a page (logical page coordinates). With `nearest`, a point beside
   * the text (in a margin, between paragraphs) snaps to the closest line, as a drag does; without
   * it, only a point over the text column counts, which is where a selection may start.
   */
  public caretAt(pageIndex: number, x: number, y: number, nearest = false): TextCaret | null {
    const page = this.pages[pageIndex];
    if (!page) return null;
    const index = this.getSpineTextIndex(page.spineIndex);
    if (page.lines.length === 0) {
      if (!nearest) return null;
      return { spineIndex: page.spineIndex, offset: this.lowerBound(index, pageIndex, 0) };
    }
    const margins = getMargins(this.settings.marginPreset);
    const left = this.leftMarginOf(pageIndex);
    const right = LOGICAL_PAGE_WIDTH - (pageIndex % 2 === 0 ? margins.inner : margins.outer);
    let lineIndex = -1;
    let distance = Infinity;
    page.lines.forEach((line, i) => {
      const d = y < line.y ? line.y - y : y > line.y + line.height ? y - line.y - line.height : 0;
      if (d < distance) { distance = d; lineIndex = i; }
    });
    if (!nearest && (distance > 10 || x < left - 8 || x > right + 8)) return null;
    // Above the first line or below the last one: the start or end of the page's text.
    const lines = page.lines;
    if (nearest && y < lines[0].y && lineIndex === 0) return { spineIndex: page.spineIndex, offset: this.lowerBound(index, pageIndex, 0) };
    if (nearest && y > lines[lines.length - 1].y + lines[lines.length - 1].height && lineIndex === lines.length - 1) {
      return { spineIndex: page.spineIndex, offset: this.lowerBound(index, pageIndex + 1, 0) };
    }
    const line = lines[lineIndex];
    let offset = -1;
    for (let runIndex = 0; runIndex < line.runs.length && offset < 0; runIndex++) {
      const run = line.runs[runIndex];
      if (run.isSpace) continue;
      const edges = this.charEdges(pageIndex, lineIndex, runIndex);
      for (let char = 0; char < run.text.length; char++) {
        if (x < (edges[char] + edges[char + 1]) / 2) {
          offset = this.lowerBound(index, pageIndex, lineIndex, runIndex, char);
          break;
        }
      }
    }
    // Past the last character: the caret goes after it.
    if (offset < 0) offset = this.lowerBound(index, pageIndex, lineIndex + 1);
    return { spineIndex: page.spineIndex, offset };
  }

  /** The characters [start, end) of a chapter as printed: words spaced, paragraphs on their own lines. */
  public getSpineTextRange(spineIndex: number, start: number, end: number): string {
    const index = this.getSpineTextIndex(spineIndex);
    let text = '';
    let previous: SpineTextIndex['positions'][number] | null = null;
    for (let i = Math.max(0, start); i < Math.min(end, index.positions.length); i++) {
      const position = index.positions[i];
      const line = this.pages[position.page].lines[position.line];
      const run = line.runs[position.run];
      const sameRun = previous !== null && previous.page === position.page && previous.line === position.line && previous.run === position.run;
      if (previous && !sameRun) {
        const previousLine = this.pages[previous.page].lines[previous.line];
        if (previousLine !== line) {
          text += previousLine.anchor.blockIndex !== line.anchor.blockIndex ? '\n' : ' ';
        } else if (line.runs.slice(previous.run + 1, position.run).some((between) => between.isSpace)) {
          text += ' ';
        }
      }
      // A formula is written out once, as its plain text.
      if (run.math) {
        if (!sameRun) text += mathPlainText(run.math.spec);
      } else {
        text += run.text[position.char];
      }
      previous = position;
    }
    return text.trim();
  }

  /**
   * A chapter as printed, for searching: spaces between words, a line break after every printed
   * line. `offsets` gives each character's place in the whitespace-free text (a space has that of
   * the character after it).
   */
  public getSpineSearchText(spineIndex: number): { text: string; offsets: number[] } {
    const index = this.getSpineTextIndex(spineIndex);
    const offsets: number[] = [];
    let text = '';
    let previous: SpineTextIndex['positions'][number] | null = null;
    index.positions.forEach((position, i) => {
      if (previous && (previous.page !== position.page || previous.line !== position.line)) {
        text += '\n';
        offsets.push(i);
      } else if (previous && previous.run !== position.run) {
        const { runs } = this.pages[position.page].lines[position.line];
        if (runs.slice(previous.run + 1, position.run).some((between) => between.isSpace)) {
          text += ' ';
          offsets.push(i);
        }
      }
      text += index.text[i];
      offsets.push(i);
      previous = position;
    });
    return { text, offsets };
  }

  /** The word around a character of a chapter, on its own printed line; without its punctuation if `bare`. */
  public wordAt(spineIndex: number, offset: number, bare = false): TextRange | null {
    const index = this.getSpineTextIndex(spineIndex);
    const at = index.positions[offset];
    if (!at) return null;
    const { runs } = this.pages[at.page].lines[at.line];
    const isSameWord = (i: number) => {
      const p = index.positions[i];
      if (!p || p.page !== at.page || p.line !== at.line) return false;
      const [from, to] = p.run < at.run ? [p.run, at.run] : [at.run, p.run];
      return !runs.slice(from, to).some((run) => run.isSpace);
    };
    let start = offset;
    let end = offset + 1;
    while (isSameWord(start - 1)) start--;
    while (isSameWord(end)) end++;
    if (bare) {
      const isPunctuation = (i: number) => /[\p{P}\p{S}]/u.test(index.text[i]);
      while (end - 1 > offset && isPunctuation(end - 1)) end--;
      while (start < offset && isPunctuation(start)) start++;
    }
    return { spineIndex, start, end };
  }

  /** The printed text of the paragraph that holds a character of a chapter (for a card's context). */
  public getBlockTextAt(spineIndex: number, offset: number): string {
    const index = this.getSpineTextIndex(spineIndex);
    const at = index.positions[Math.max(0, Math.min(index.positions.length - 1, offset))];
    if (!at) return '';
    const block = this.pages[at.page].lines[at.line].anchor.blockIndex;
    const inBlock = (i: number) => {
      const p = index.positions[i];
      return p ? this.pages[p.page].lines[p.line].anchor.blockIndex === block : false;
    };
    let first = Math.max(0, Math.min(index.positions.length - 1, offset));
    let last = first;
    while (first > 0 && inBlock(first - 1)) first--;
    while (last + 1 < index.positions.length && inBlock(last + 1)) last++;
    return this.getSpineTextRange(spineIndex, first, last + 1);
  }

  /** How many times the characters [start, end) appear earlier in the chapter (0 = this is the first). */
  public occurrenceBefore(spineIndex: number, start: number, end: number): number {
    const { text } = this.getSpineTextIndex(spineIndex);
    const needle = text.slice(start, end);
    if (!needle) return 0;
    let count = 0;
    for (let at = text.indexOf(needle); at >= 0 && at < start; at = text.indexOf(needle, at + 1)) count++;
    return count;
  }

  /** The reader's selection, drawn into page textures from now on. Returns the pages whose selection changed. */
  public setSelection(byPage: Map<number, PageSelectionRect[]>, color: string): number[] {
    const changed = color === this.selectionColor
      ? changedPages(this.selectionByPage, byPage, () => '')
      : [...new Set([...this.selectionByPage.keys(), ...byPage.keys()])];
    this.selectionByPage = byPage;
    this.selectionColor = color;
    return changed;
  }

  /** Highlights and search matches, drawn into page textures from now on. Returns the pages whose ink changed. */
  public setInk(byPage: Map<number, PageInkRect[]>): number[] {
    const changed = changedPages(this.inkByPage, byPage, (rect) => rect.style);
    this.inkByPage = byPage;
    return changed;
  }

  public getInkForPage(pageIndex: number): PageInkRect[] {
    return this.inkByPage.get(pageIndex) ?? [];
  }

  /** Rectangles covering the characters [start, end) of a chapter, per page. */
  public getRangeRects(spineIndex: number, start: number, end: number): Map<number, PageSelectionRect[]> {
    return this.rectsForRange(this.getSpineTextIndex(spineIndex), start, end);
  }

  /** Marks drawn into page textures from now on. Returns the pages whose marks changed. */
  public setMarks(byPage: Map<number, PageMarkRect[]>, color: string): number[] {
    const changed = color === this.markColor
      ? changedPages(this.marksByPage, byPage, (rect) => rect.cardId)
      : [...new Set([...this.marksByPage.keys(), ...byPage.keys()])];
    this.marksByPage = byPage;
    this.markColor = color;
    return changed;
  }

  /** The figure drawn at a page point (page coordinates), as the renderer places it. */
  public getImageAt(pageIndex: number, x: number, y: number): { imagePath: string; caption?: string } | null {
    const page = this.pages[pageIndex];
    if (!page?.images.length) return null;
    const margins = getMargins(this.settings.marginPreset);
    const contentWidth = LOGICAL_PAGE_WIDTH - margins.inner - margins.outer;
    const left = this.leftMarginOf(pageIndex);
    for (const image of page.images) {
      const boxLeft = left + (contentWidth - image.maxWidth) * 0.5;
      if (x >= boxLeft && x <= boxLeft + image.maxWidth && y >= image.y && y <= image.y + image.height) {
        return { imagePath: image.imagePath, caption: image.caption };
      }
    }
    return null;
  }

  /** A URL for an image file in the book, for showing it enlarged. Kept until dispose. */
  public getImageUrl(path: string): string | null {
    const cached = this.imageUrls.get(path);
    if (cached) return cached;
    let bytes = this.parsed.files.get(path);
    if (!bytes) {
      const lower = path.toLowerCase();
      for (const [k, v] of this.parsed.files.entries()) {
        if (k.toLowerCase() === lower) { bytes = v; break; }
      }
    }
    if (!bytes) return null;
    const lower = path.toLowerCase();
    const mime = lower.endsWith('.svg') ? 'image/svg+xml'
      : lower.endsWith('.png') ? 'image/png'
        : lower.endsWith('.webp') ? 'image/webp'
          : lower.endsWith('.gif') ? 'image/gif'
            : 'image/jpeg';
    const url = URL.createObjectURL(new Blob([bytes.slice()], { type: mime }));
    this.imageUrls.set(path, url);
    return url;
  }

  public getMarksForPage(pageIndex: number): PageMarkRect[] {
    return this.marksByPage.get(pageIndex) ?? [];
  }

  public dispose(): void {
    for (const bmp of this.bitmapCache.values()) {
      bmp.close();
    }
    this.bitmapCache.clear();
    for (const url of this.imageUrls.values()) URL.revokeObjectURL(url);
    this.imageUrls.clear();
    this.chapterDocs.clear();
    this.textIndexCache.clear();
    this.parsed.cleanupFonts();
  }
}
