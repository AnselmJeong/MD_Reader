import * as THREE from 'three';
import type { BookDocument, DisplaySettings, LayoutMode, ThemeMode } from '../types/book';
import { playCoverLanding, playPageLanding, playPageTurn } from '../core/pageSound';
import { PageTextureCache } from '../core/textureCache';
import {
  BOARD_H,
  BOARD_W,
  buildPageStackGeometry,
  createRestingPageGeometry,
  Hardcover,
  PAGE_H,
  PAGE_W,
  stackBaseEndX,
  updateRestingPageGeometry,
  type CurvePoint
} from './bookGeometry';
import { Desk } from './desk';
import { Eraser, HighlighterPen } from './handTools';
import { ensureProfileSegments } from './leafMesh';
import {
  createPaperMaterial,
  getClothBumpTexture,
  getPageEdgeTexture,
  type PaperMaterialBundle
} from './paperMaterial';
import { createHeadbandMaterial, createLiningMaterial, liningColor } from './trim';
import { TurnAnimator, type TurnDirection } from './turnAnimator';

const ENDPAPER_COLOR: Record<ThemeMode, number> = {
  light: 0xf4f1ea,
  sepia: 0xeee5d0,
  dark: 0x221d18
};

const EDGE_TINT: Record<ThemeMode, number> = {
  light: 0xffffff,
  sepia: 0xf5e6c8,
  dark: 0x615646
};

const LIGHT: Record<'day' | 'dark', { hemi: number; key: number }> = {
  day: { hemi: 1.5, key: 2.12 },
  dark: { hemi: 1.6, key: 1.95 }
};

/** What is left of each light when the reading lamp is off: enough to read by, but it is evening. */
const LAMP_OFF = { day: { hemi: 0.72, key: 0.24, desk: 0.42 }, dark: { hemi: 0.95, key: 0.4, desk: 0.42 } };
const LAMP_S = 0.45;
/** The room's light beside the lamp's, and the warmer one the eye settles on without it. */
const ROOM_COLOR = { lit: new THREE.Color(0xf3f4fa), unlit: new THREE.Color(0xffe6c6) };

/** The book's opening, in seconds: the cover swings over, then leaves run to the page last read. */
const COVER_S = 0.8;
const RIFFLE_START_S = 0.42;
const OPENING_S = 1.25;
/** How long a page picture or the cover may keep the closed book waiting. */
const OPENING_WAIT_MS = 1500;
const MAX_RIFFLE_LEAVES = 5;

interface Opening {
  /** Seconds since the cover began to move; null while the book lies closed. */
  time: number | null;
  hasLanded: boolean;
}

const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const easeInOut = (t: number) => t * t * (3 - 2 * t);

export interface StageStats {
  fps: number;
  cachedTextures: number;
  maxTextures: number;
  activeLeaves: number;
  texWidth: number;
  texHeight: number;
}

export class BookStage {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private textureCache: PageTextureCache;
  private doc: BookDocument | null = null;
  private pageHeight = PAGE_H;

  private bookGroup = new THREE.Group();
  private hardcover: Hardcover;
  /** The front cover and the pages on it: they turn over together when the book opens. */
  private leftHalf = new THREE.Group();
  private clothMaterial: THREE.MeshStandardMaterial;
  private endpaperMaterial: THREE.MeshStandardMaterial;
  private liningMaterial: THREE.MeshStandardMaterial;
  private headbandMaterial: THREE.MeshStandardMaterial;
  private pageEdgeMaterial: THREE.MeshStandardMaterial;

  private leftStackMesh: THREE.Mesh;
  private rightStackMesh: THREE.Mesh;
  private leftPageGeo: THREE.BufferGeometry;
  private rightPageGeo: THREE.BufferGeometry;
  private leftPageBundle: PaperMaterialBundle;
  private rightPageBundle: PaperMaterialBundle;
  private leftPageMesh: THREE.Mesh;
  private rightPageMesh: THREE.Mesh;

  private leftProfile: CurvePoint[] = [];
  private rightProfile: CurvePoint[] = [];

  private turnAnimator: TurnAnimator;
  private desk: Desk;
  private keyLight: THREE.SpotLight;
  private hemiLight: THREE.HemisphereLight;
  /** 1 with the reading lamp on, 0 with it off, and between while it changes. */
  private lampLevel: number;

  private displaySettings: DisplaySettings;
  private layoutMode: LayoutMode = 'spread';
  private currentPageIndex = 0; // Exact current page index (0-based)
  private displayedLeftPage = 0;
  private displayedRightPage = 1;

  // Camera framing & zoom/pan state
  private zoom = 1.0;
  private targetZoom = 1.0;
  private panX = 0;
  private panY = 0;
  private targetPanX = 0;
  private targetPanY = 0;
  private cameraTargetX = 0;
  private currentCamX = 0;
  private zoomResTimer: number | null = null;

  private opening: Opening | null = null;
  private tool: HighlighterPen | Eraser | null = null;
  /** Where the pointer is over the canvas, for the tool in hand; null when it is elsewhere. */
  private pointer: { x: number; y: number; isDown: boolean } | null = null;

  // Render loop & performance tracking
  private rafId: number | null = null;
  private disposed = false;
  private needsRender = true;
  private lastFrameTime = 0;
  private fpsAccum = 0;
  private fpsFrames = 0;
  private currentFps = 60;
  private onPageChanged: (pageIndex: number, totalPages: number) => void;
  private onStatsUpdate?: (stats: StageStats) => void;

  constructor(
    container: HTMLElement,
    initialDisplay: DisplaySettings,
    callbacks: {
      onPageChanged: (pageIndex: number, totalPages: number) => void;
      onStatsUpdate?: (stats: StageStats) => void;
      /** The book lies closed until its document is there, then opens (see `open`). */
      startClosed?: boolean;
    }
  ) {
    this.container = container;
    this.displaySettings = { ...initialDisplay };
    this.lampLevel = initialDisplay.lampOn ? 1 : 0;
    this.onPageChanged = callbacks.onPageChanged;
    this.onStatsUpdate = callbacks.onStatsUpdate;

    // 1. Renderer
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance'
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2.5));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    // No tone mapping: it would turn the cream of the paper grey.
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.domElement.className = 'stage-canvas';
    this.container.appendChild(this.renderer.domElement);

    // Handle WebGL context recovery gracefully
    this.renderer.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    });
    this.renderer.domElement.addEventListener('webglcontextrestored', () => {
      this.textureCache.invalidateAll();
      this.refreshStaticPageTextures();
      this.requestRender();
    });

    // 2. Scene & Narrow-FOV Camera (20° matching studio reference photo)
    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(20, 1, 0.5, 45);
    this.camera.position.set(0, 10.6, 2.55);
    this.camera.lookAt(0, 0.08, 0.02);

    // 3. A reading lamp up on the left, and the soft light of the room
    this.hemiLight = new THREE.HemisphereLight(ROOM_COLOR.lit, 0xd8d0c4, LIGHT.day.hemi);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.SpotLight(0xfff0d8, LIGHT.day.key, 0, 0.62, 1, 0);
    this.keyLight.position.set(-3.6, 6.2, -2.6);
    this.keyLight.target.position.set(0.1, 0, 0.1);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.camera.near = 2;
    this.keyLight.shadow.camera.far = 16;
    this.keyLight.shadow.bias = -0.0008;
    this.keyLight.shadow.normalBias = 0.02;
    this.keyLight.shadow.radius = 4.5;
    this.keyLight.shadow.intensity = 0.72;
    this.scene.add(this.keyLight, this.keyLight.target);

    // The desk the book lies on, and the book's shadow on it
    this.desk = new Desk(this.renderer.capabilities.getMaxAnisotropy(), () => this.requestRender());
    this.scene.add(this.desk.group);
    this.bookGroup.add(this.desk.contactShadow);

    // 4. Texture Cache
    this.textureCache = new PageTextureCache(this.renderer.capabilities.getMaxAnisotropy(), 14);
    this.textureCache.setTheme(initialDisplay.theme);

    // 5. Hardcover & Page Stacks
    this.liningMaterial = createLiningMaterial(BOARD_W, BOARD_H);
    this.headbandMaterial = createHeadbandMaterial();
    this.clothMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color(initialDisplay.bindingColor),
      roughness: 0.78,
      metalness: 0.04,
      bumpMap: getClothBumpTexture(),
      bumpScale: 0.6
    });
    this.endpaperMaterial = new THREE.MeshStandardMaterial({
      color: ENDPAPER_COLOR[initialDisplay.theme],
      roughness: 0.94,
      metalness: 0.0
    });
    this.pageEdgeMaterial = new THREE.MeshStandardMaterial({
      color: EDGE_TINT[initialDisplay.theme],
      map: getPageEdgeTexture(),
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.0
    });

    this.hardcover = new Hardcover({
      cloth: this.clothMaterial,
      lining: this.liningMaterial,
      paper: this.endpaperMaterial,
      headband: this.headbandMaterial
    });
    this.leftHalf.add(this.hardcover.front);
    this.bookGroup.add(this.hardcover.group, this.leftHalf);

    this.leftStackMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.pageEdgeMaterial);
    this.leftStackMesh.castShadow = true;
    this.leftStackMesh.receiveShadow = true;
    this.leftHalf.add(this.leftStackMesh);

    this.rightStackMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.pageEdgeMaterial);
    this.rightStackMesh.castShadow = true;
    this.rightStackMesh.receiveShadow = true;
    this.bookGroup.add(this.rightStackMesh);

    // 6. Resting Left & Right Curved Page Meshes
    const blank = this.textureCache.getBlankTexture();
    this.leftPageGeo = createRestingPageGeometry(46, 20);
    this.rightPageGeo = createRestingPageGeometry(46, 20);
    this.leftPageBundle = createPaperMaterial(blank, blank, {
      isDoubleSidedLeaf: false,
      isLeftResting: true
    });
    this.rightPageBundle = createPaperMaterial(blank, blank, {
      isDoubleSidedLeaf: false,
      isLeftResting: false
    });

    this.leftPageMesh = new THREE.Mesh(this.leftPageGeo, this.leftPageBundle.material);
    this.rightPageMesh = new THREE.Mesh(this.rightPageGeo, this.rightPageBundle.material);
    // Lit pages do not cast: they lie on their stacks, which do.
    this.leftPageMesh.receiveShadow = true;
    this.rightPageMesh.receiveShadow = true;
    this.leftHalf.add(this.leftPageMesh);
    this.bookGroup.add(this.rightPageMesh);

    // 7. Turn Animator (5-leaf reusable pool)
    this.turnAnimator = new TurnAnimator(blank, {
      onSpreadCommitted: (newSpread) => {
        if (this.layoutMode === 'spread') {
          this.currentPageIndex = Math.min(this.getTotalPages() - 1, newSpread * 2);
        }
        this.rebuildBookThickness(newSpread);
        this.textureCache.prefetchRange(newSpread * 2, 4);
        playPageTurn();
        this.onPageChanged(this.currentPageIndex, this.getTotalPages());
        this.requestRender();
      },
      onStaticPagesChanged: (leftPage, rightPage) => {
        this.displayedLeftPage = leftPage;
        this.displayedRightPage = rightPage;
        this.refreshStaticPageTextures();
        this.requestRender();
      },
      onRequestTexturesForLeaf: (leaf, frontPage, backPage) => {
        const blankTex = this.textureCache.getBlankTexture();
        const fPeek = this.textureCache.peekTexture(frontPage) ?? blankTex;
        const bPeek = this.textureCache.peekTexture(backPage) ?? blankTex;
        leaf.setTextures(fPeek, bPeek);
        void Promise.all([
          this.textureCache.getTexture(frontPage),
          this.textureCache.getTexture(backPage)
        ]).then(([fTex, bTex]) => {
          leaf.setTextures(fTex, bTex);
          this.requestRender();
        });
      },
      onTurnSettled: () => {
        this.refreshStaticPageTextures();
        this.requestRender();
      },
      onLeafLanded: () => {
        playPageLanding(this.opening ? 0.4 : 1);
        if (!this.opening || this.opening.hasLanded) return;
        this.opening.hasLanded = true;
        this.refreshStaticPageTextures();
      }
    });
    this.bookGroup.add(this.turnAnimator.group);

    this.scene.add(this.bookGroup);
    if (callbacks.startClosed && !prefersReducedMotion()) this.opening = { time: null, hasLanded: false };

    this.applyDisplaySettings(this.displaySettings);
    this.handleResize();
    this.rebuildBookThickness(0);
    this.requestRender();

    const canvas = this.renderer.domElement;
    canvas.addEventListener('pointermove', this.trackPointer);
    canvas.addEventListener('pointerdown', this.trackPointer);
    canvas.addEventListener('pointerup', this.trackPointer);
    canvas.addEventListener('pointerleave', this.losePointer);
    canvas.addEventListener('pointercancel', this.losePointer);
  }

  public getDomElement(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  public getTotalPages(): number {
    return this.doc ? this.doc.getPageCount() : 0;
  }

  public getTotalSpreads(): number {
    return Math.max(1, Math.ceil(this.getTotalPages() / 2));
  }

  public getCurrentPageIndex(): number {
    return this.currentPageIndex;
  }

  public getLayoutMode(): LayoutMode {
    return this.layoutMode;
  }

  public setDocument(doc: BookDocument, initialPage = 0): void {
    this.doc = doc;
    // Pages keep their width; the whole book is made as tall as the document's pages are.
    this.pageHeight = PAGE_W / Math.max(0.4, Math.min(2.5, doc.getPageAspectRatio()));
    this.bookGroup.scale.z = this.pageHeight / PAGE_H;
    this.fitCover();
    this.textureCache.setDocument(doc);
    this.updateTextureResolution();

    const totalPages = doc.getPageCount();
    this.currentPageIndex = Math.max(0, Math.min(totalPages - 1, initialPage));
    const spreadIdx = Math.floor(this.currentPageIndex / 2);

    this.turnAnimator.reset(this.getTotalSpreads(), spreadIdx);
    this.rebuildBookThickness(spreadIdx);
    this.updateCameraFocusForLayout();
    this.refreshStaticPageTextures();
    this.textureCache.prefetchRange(this.currentPageIndex, 4);
    this.onPageChanged(this.currentPageIndex, totalPages);
    this.requestRender();
  }

  // ─── The opening: the closed book opens at the page last read ───

  /** The picture on the front cover, seen while the book is closed. */
  public setCover(picture: ImageBitmap | HTMLCanvasElement): void {
    const texture = new THREE.CanvasTexture(picture);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    const { face } = this.hardcover;
    face.material.map?.dispose();
    face.material.map = texture;
    face.material.needsUpdate = true;
    face.visible = true;
    this.fitCover();
    this.requestRender();
  }

  /** The picture fills the board; what sticks out on its longer side is cut off. */
  private fitCover(): void {
    const texture = this.hardcover.face.material.map;
    if (!texture) return;
    const shape = texture.image.width / Math.max(1, texture.image.height);
    const wanted = BOARD_W / (BOARD_H * this.bookGroup.scale.z);
    texture.repeat.set(Math.min(1, wanted / shape), Math.min(1, shape / wanted));
    texture.offset.set((1 - texture.repeat.x) / 2, (1 - texture.repeat.y) / 2);
  }

  /** Opens the closed book once its pages (and its cover, given as `ready`) can be shown. */
  public async open(ready: Promise<unknown>): Promise<void> {
    const opening = this.opening;
    if (!opening) return;
    const timeout = new Promise((resolve) => window.setTimeout(resolve, OPENING_WAIT_MS));
    const pages = [this.displayedLeftPage, this.displayedRightPage].map((page) => this.textureCache.getTexture(page));
    await Promise.race([Promise.allSettled([ready, ...pages]), timeout]);
    if (this.disposed || this.opening !== opening || opening.time !== null) return;
    // A moment to see the cover, and for the pictures to reach the graphics card.
    this.renderer.render(this.scene, this.camera);
    opening.time = 0;
    const leaves = Math.min(MAX_RIFFLE_LEAVES, this.turnAnimator.getLogicalSpread());
    if (leaves > 0) {
      const blank = this.textureCache.getBlankTexture();
      this.turnAnimator.riffle(
        leaves,
        RIFFLE_START_S,
        this.textureCache.peekTexture(this.displayedRightPage) ?? blank,
        this.textureCache.peekTexture(this.displayedLeftPage) ?? blank
      );
    } else {
      opening.hasLanded = true;
    }
    playPageTurn(0.6);
    this.refreshStaticPageTextures();
    this.requestRender();
  }

  public isOpening(): boolean {
    return this.opening !== null;
  }

  /** Ends the opening at once, with the book open. */
  public finishOpening(): void {
    if (!this.opening) return;
    this.opening = null;
    this.turnAnimator.reset(this.getTotalSpreads(), this.turnAnimator.getLogicalSpread());
    this.rebuildBookThickness(this.turnAnimator.getLogicalSpread());
    this.refreshStaticPageTextures();
    this.requestRender();
  }

  private stepOpening(dt: number): void {
    const opening = this.opening;
    if (!opening || opening.time === null) return;
    const before = opening.time;
    opening.time += dt;
    if (before < COVER_S && opening.time >= COVER_S) playCoverLanding();
    if (opening.time >= OPENING_S && !this.turnAnimator.hasActiveTurns()) this.finishOpening();
    else this.rebuildBookThickness(this.turnAnimator.getLogicalSpread());
  }

  // ─── Pen, eraser and page corners: they follow the pointer ───

  /** Puts a highlighter of some ink colour, or the eraser, in the reader's hand, or takes it away (null). */
  public setTool(tool: { ink: string } | 'eraser' | null): void {
    if (this.tool) {
      this.scene.remove(this.tool.group);
      this.tool.dispose();
      this.tool = null;
    }
    if (tool) {
      this.tool = tool === 'eraser' ? new Eraser() : new HighlighterPen();
      if (this.tool instanceof HighlighterPen && tool !== 'eraser') this.tool.setColor(tool.ink);
      this.scene.add(this.tool.group);
      this.turnAnimator.dropPeek();
    } else this.renderer.domElement.style.cursor = '';
    this.requestRender();
  }

  private trackPointer = (event: PointerEvent): void => {
    this.pointer = { x: event.clientX, y: event.clientY, isDown: (event.buttons & 1) === 1 };
    if (this.tool) this.requestRender();
    else if (event.type === 'pointermove' && event.buttons === 0) this.liftCornerAt(event);
  };

  private losePointer = (): void => {
    this.pointer = null;
    const isLifted = this.turnAnimator.releaseCorner();
    if (this.tool || isLifted) this.requestRender();
  };

  /** The outer corners of the pages lift under the pointer: a click there turns the page. */
  private liftCornerAt(event: PointerEvent): void {
    const pick = event.pointerType !== 'touch' && this.targetZoom <= 1.04 && !prefersReducedMotion() ? this.pickPage(event.clientX, event.clientY) : null;
    const isLeft = pick !== null && pick.pageIndex % 2 === 0;
    const fromEdge = pick ? (isLeft ? pick.u : 1 - pick.u) : 1;
    const isTop = pick !== null && pick.v > 0.5;
    const fromEnd = pick ? (isTop ? 1 - pick.v : pick.v) : 1;
    const isCorner = fromEdge < 0.11 && fromEnd < 0.085;
    const isChanged = isCorner ? this.turnAnimator.liftCorner(isLeft ? 'prev' : 'next', isTop) : this.turnAnimator.releaseCorner();
    if (isChanged) this.requestRender();
  }

  /** Keeps the tool on the page under the pointer; beside the pages there is only the pointer. */
  private stepTool(dt: number): boolean {
    if (!this.tool) return false;
    const point = this.pointer && !this.isTurning() ? this.castPointer(this.pointer.x, this.pointer.y)[0]?.point : undefined;
    this.renderer.domElement.style.cursor = point ? 'none' : '';
    if (!point) {
      this.tool.group.visible = false;
      return false;
    }
    return this.tool.follow(point, this.pointer!.isDown, this.zoom, dt);
  }

  public onDocumentRelayout(newPageIndex: number): void {
    if (!this.doc) return;
    this.finishOpening();
    this.textureCache.invalidateAll();
    const totalPages = this.doc.getPageCount();
    this.currentPageIndex = Math.max(0, Math.min(totalPages - 1, newPageIndex));
    const spreadIdx = Math.floor(this.currentPageIndex / 2);

    this.turnAnimator.reset(this.getTotalSpreads(), spreadIdx);
    this.rebuildBookThickness(spreadIdx);
    this.updateCameraFocusForLayout();
    this.refreshStaticPageTextures();
    this.textureCache.prefetchRange(this.currentPageIndex, 4);
    this.onPageChanged(this.currentPageIndex, totalPages);
    this.requestRender();
  }

  public goToPage(pageIndex: number, animate = false): void {
    if (!this.doc) return;
    this.finishOpening();
    const total = this.doc.getPageCount();
    const clamped = Math.max(0, Math.min(total - 1, pageIndex));
    const currentSpread = this.turnAnimator.getLogicalSpread();
    const targetSpread = Math.floor(clamped / 2);

    if (animate && Math.abs(targetSpread - currentSpread) === 1) {
      this.currentPageIndex = clamped;
      this.turnAnimator.triggerTurn(targetSpread > currentSpread ? 'next' : 'prev');
      this.updateCameraFocusForLayout();
      this.onPageChanged(this.currentPageIndex, total);
      return;
    }

    this.currentPageIndex = clamped;
    this.turnAnimator.reset(this.getTotalSpreads(), targetSpread);
    this.rebuildBookThickness(targetSpread);
    this.updateCameraFocusForLayout();
    this.refreshStaticPageTextures();
    this.textureCache.prefetchRange(clamped, 4);
    this.onPageChanged(this.currentPageIndex, total);
    this.requestRender();
  }

  public nextPage(): boolean {
    if (!this.doc) return false;
    this.finishOpening();
    const total = this.doc.getPageCount();
    if (this.layoutMode === 'single') {
      if (this.currentPageIndex >= total - 1) return false;
      const nextIdx = this.currentPageIndex + 1;
      const curSpread = Math.floor(this.currentPageIndex / 2);
      const nextSpread = Math.floor(nextIdx / 2);
      this.currentPageIndex = nextIdx;
      if (nextSpread !== curSpread) {
        this.turnAnimator.triggerTurn('next');
      }
      this.updateCameraFocusForLayout();
      this.textureCache.prefetchRange(nextIdx, 4);
      this.onPageChanged(this.currentPageIndex, total);
      this.requestRender();
      return true;
    }
    return this.turnAnimator.triggerTurn('next');
  }

  public prevPage(): boolean {
    if (!this.doc) return false;
    this.finishOpening();
    const total = this.doc.getPageCount();
    if (this.layoutMode === 'single') {
      if (this.currentPageIndex <= 0) return false;
      const prevIdx = this.currentPageIndex - 1;
      const curSpread = Math.floor(this.currentPageIndex / 2);
      const prevSpread = Math.floor(prevIdx / 2);
      this.currentPageIndex = prevIdx;
      if (prevSpread !== curSpread) {
        this.turnAnimator.triggerTurn('prev');
      }
      this.updateCameraFocusForLayout();
      this.textureCache.prefetchRange(prevIdx, 4);
      this.onPageChanged(this.currentPageIndex, total);
      this.requestRender();
      return true;
    }
    return this.turnAnimator.triggerTurn('prev');
  }

  public beginDragTurn(direction: TurnDirection, dragY: number): boolean {
    if (this.layoutMode === 'single') {
      if (direction === 'next' && this.currentPageIndex % 2 === 0 && this.currentPageIndex + 1 < this.getTotalPages()) {
        // Facing right page is already on the same spread; let drag end glide to it
        return false;
      }
      if (direction === 'prev' && this.currentPageIndex % 2 === 1) {
        return false;
      }
    }
    const started = this.turnAnimator.beginDrag(direction, dragY);
    if (started) this.requestRender();
    return started;
  }

  public updateDragTurn(normalizedDelta: number, dragY: number): void {
    this.turnAnimator.updateDrag(normalizedDelta, dragY);
    this.requestRender();
  }

  public endDragTurn(velocityTowardTarget: number): void {
    const prevSpread = this.turnAnimator.getLogicalSpread();
    this.turnAnimator.endDrag(velocityTowardTarget);
    const newSpread = this.turnAnimator.getLogicalSpread();
    if (this.layoutMode === 'single' && newSpread !== prevSpread) {
      this.currentPageIndex =
        newSpread > prevSpread
          ? Math.min(this.getTotalPages() - 1, newSpread * 2)
          : Math.min(this.getTotalPages() - 1, newSpread * 2 + 1);
      this.updateCameraFocusForLayout();
      this.onPageChanged(this.currentPageIndex, this.getTotalPages());
    }
    this.requestRender();
  }

  // ─── Host-app hooks: picking and projecting points on the resting pages ───

  private raycaster = new THREE.Raycaster();

  public isTurning(): boolean {
    return this.opening !== null || this.turnAnimator.hasActiveTurns() || this.turnAnimator.isDragging();
  }

  public getDisplayedPages(): [number, number] {
    return [this.pageOn('left'), this.pageOn('right')];
  }

  /** The page seen on a side: a leaf with a lifted corner covers the page that lies under it. */
  private pageOn(side: 'left' | 'right'): number {
    return this.turnAnimator.getPeekPage(side) ?? (side === 'left' ? this.displayedLeftPage : this.displayedRightPage);
  }

  private castPointer(clientX: number, clientY: number): THREE.Intersection[] {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return [];
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    return this.raycaster.intersectObjects([this.leftPageMesh, this.rightPageMesh], false);
  }

  /** Redraw some pages' textures in place (their content changed, e.g. underlines). */
  public repaintPages(pageIndices: number[]): Promise<void> {
    return this.textureCache.repaintPages(pageIndices).then(() => this.requestRender());
  }

  /** Which resting page is under a screen point, and where on it (u: 0 left → 1 right, v: 0 bottom → 1 top). */
  public pickPage(clientX: number, clientY: number): { pageIndex: number; u: number; v: number } | null {
    if (!this.doc || this.isTurning()) return null;
    const hit = this.castPointer(clientX, clientY)[0];
    if (!hit?.uv) return null;
    const pageIndex = this.pageOn(hit.object === this.leftPageMesh ? 'left' : 'right');
    if (pageIndex < 0 || pageIndex >= this.doc.getPageCount()) return null;
    return { pageIndex, u: hit.uv.x, v: hit.uv.y };
  }

  /** Screen point (client coordinates) of a spot on a resting page. */
  public pagePointToClient(pageIndex: number, u: number, v: number): { x: number; y: number } | null {
    const mesh = pageIndex === this.pageOn('left') ? this.leftPageMesh : pageIndex === this.pageOn('right') ? this.rightPageMesh : null;
    if (!mesh) return null;
    const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const segZ = 20;
    const rowLength = pos.count / (segZ + 1);
    const segX = rowLength - 1;
    if (!Number.isInteger(rowLength) || segX < 1) return null;
    const fx = Math.max(0, Math.min(segX, u * segX));
    const fz = Math.max(0, Math.min(segZ, v * segZ));
    const ix = Math.min(segX - 1, Math.floor(fx));
    const iz = Math.min(segZ - 1, Math.floor(fz));
    const tx = fx - ix;
    const tz = fz - iz;
    const at = (x: number, z: number) => new THREE.Vector3().fromBufferAttribute(pos, z * rowLength + x);
    const top = at(ix, iz).lerp(at(ix + 1, iz), tx);
    const bottom = at(ix, iz + 1).lerp(at(ix + 1, iz + 1), tx);
    const point = top.lerp(bottom, tz);
    mesh.localToWorld(point);
    point.project(this.camera);
    const rect = this.renderer.domElement.getBoundingClientRect();
    return {
      x: rect.left + ((point.x + 1) / 2) * rect.width,
      y: rect.top + ((1 - point.y) / 2) * rect.height
    };
  }

  public setLayoutMode(mode: LayoutMode): void {
    if (this.layoutMode === mode) return;
    this.layoutMode = mode;
    this.targetPanX = 0;
    this.targetPanY = 0;
    this.updateCameraFocusForLayout();
    this.handleResize();
    this.requestRender();
  }

  public setZoom(newZoom: number): void {
    this.turnAnimator.dropPeek();
    this.targetZoom = Math.max(0.85, Math.min(2.4, newZoom));
    if (this.targetZoom <= 1.02) {
      this.targetPanX = 0;
      this.targetPanY = 0;
    }
    this.scheduleZoomResolutionRefresh();
    this.requestRender();
  }

  public getZoom(): number {
    return this.targetZoom;
  }

  public panBy(dxWorld: number, dyWorld: number): void {
    if (this.targetZoom <= 1.02) return;
    const maxPanX = 1.6 * (this.targetZoom - 1);
    const maxPanY = 1.2 * (this.targetZoom - 1);
    this.targetPanX = Math.max(-maxPanX, Math.min(maxPanX, this.targetPanX + dxWorld));
    this.targetPanY = Math.max(-maxPanY, Math.min(maxPanY, this.targetPanY + dyWorld));
    this.requestRender();
  }

  public applyDisplaySettings(settings: DisplaySettings): void {
    const prevTheme = this.displaySettings.theme;
    const prevCurvature = this.displaySettings.curvature;
    const prevBleed = this.displaySettings.bleedThrough;
    this.displaySettings = { ...settings };

    // Theme updates
    this.endpaperMaterial.color.setHex(ENDPAPER_COLOR[settings.theme]);
    this.pageEdgeMaterial.color.setHex(EDGE_TINT[settings.theme]);
    this.clothMaterial.color.set(settings.bindingColor);

    const isDark = settings.theme === 'dark';
    const room = settings.surroundings ?? settings.theme;
    this.liningMaterial.color.copy(liningColor(this.clothMaterial.color, room));
    this.headbandMaterial.color.setScalar(room === 'dark' ? 0.55 : 1);
    this.desk.setTheme(room);
    if (prefersReducedMotion()) this.lampLevel = settings.lampOn ? 1 : 0;
    this.applyLight();

    // Paper shader uniforms across resting pages & all pool leaves
    const bleedVal = settings.bleedThrough ? settings.bleedStrength : 0.0;
    const allBundles: PaperMaterialBundle[] = [
      this.leftPageBundle,
      this.rightPageBundle,
      ...this.turnAnimator.getLeaves().map((l) => l.bundle)
    ];
    for (const bundle of allBundles) {
      bundle.uniforms.uShadowStrength.value = settings.shadowStrength;
      bundle.uniforms.uBleedThrough.value = bleedVal;
      bundle.uniforms.uIsDark.value = isDark ? 1.0 : 0.0;
    }

    if (prevTheme !== settings.theme) {
      this.turnAnimator.dropPeek();
      this.textureCache.setTheme(settings.theme);
      this.refreshStaticPageTextures();
    } else if (!prevBleed && settings.bleedThrough) {
      // Load opposite-side textures for bleed-through when user explicitly toggles ON
      this.refreshStaticPageTextures();
    }

    if (Math.abs(prevCurvature - settings.curvature) > 0.001) {
      this.rebuildBookThickness(this.turnAnimator.getLogicalSpread());
    }

    this.requestRender();
  }

  private applyLight(): void {
    const room = (this.displaySettings.surroundings ?? this.displaySettings.theme) === 'dark' ? 'dark' : 'day';
    const light = LIGHT[room];
    const unlit = LAMP_OFF[room];
    const level = easeInOut(this.lampLevel);
    this.hemiLight.intensity = light.hemi * THREE.MathUtils.lerp(unlit.hemi, 1, level);
    this.hemiLight.color.lerpColors(ROOM_COLOR.unlit, ROOM_COLOR.lit, level);
    this.keyLight.intensity = light.key * THREE.MathUtils.lerp(unlit.key, 1, level);
    this.desk.setLight(THREE.MathUtils.lerp(unlit.desk, 1, level));
  }

  /** Brings the lamp up or down; true while it is changing. */
  private stepLamp(dt: number): boolean {
    const target = this.displaySettings.lampOn ? 1 : 0;
    if (this.lampLevel === target) return false;
    const step = dt / LAMP_S;
    this.lampLevel = target ? Math.min(1, this.lampLevel + step) : Math.max(0, this.lampLevel - step);
    this.applyLight();
    return this.lampLevel !== target;
  }

  private rebuildBookThickness(spreadIndex: number): void {
    const totalPages = Math.max(2, this.getTotalPages());
    const totalSpreads = Math.max(1, Math.ceil(totalPages / 2));
    // Block thickness follows the page count, up to about 400 pages (thicker would tilt the text too much)
    const totalThickness = Math.min(0.6, 0.14 + totalPages * 0.0012);
    let progress = totalSpreads <= 1 ? 0.5 : spreadIndex / (totalSpreads - 1);

    // While the book opens, the leaves still lie on the right side and run over to the left.
    let openness = 1;
    let closing = 0;
    if (this.opening) {
      const time = this.opening.time ?? 0;
      openness = easeInOut(Math.min(1, time / COVER_S));
      closing = Math.PI * (1 - openness);
      progress *= easeInOut(THREE.MathUtils.clamp((time - RIFFLE_START_S) / (OPENING_S - RIFFLE_START_S), 0, 1));
    }

    // Match reference image: early pages -> thin left stack, thick right stack
    const minStack = 0.024;
    const hLeft = minStack + (totalThickness - minStack) * progress;
    const hRight = minStack + (totalThickness - minStack) * (1 - progress);

    this.leftProfile = ensureProfileSegments('left', hLeft, this.displaySettings.curvature, openness);
    this.rightProfile = ensureProfileSegments('right', hRight, this.displaySettings.curvature, openness);

    updateRestingPageGeometry(this.leftPageGeo, 'left', this.leftProfile, 20);
    updateRestingPageGeometry(this.rightPageGeo, 'right', this.rightProfile, 20);

    const newLeftStack = buildPageStackGeometry('left', this.leftProfile, openness);
    this.leftStackMesh.geometry.dispose();
    this.leftStackMesh.geometry = newLeftStack;

    const newRightStack = buildPageStackGeometry('right', this.rightProfile, openness);
    this.rightStackMesh.geometry.dispose();
    this.rightStackMesh.geometry = newRightStack;

    // Closed, the left half lies upside down on the right one: it turns about the middle of the block.
    const pivotY = (hLeft + hRight) / 2;
    this.leftHalf.rotation.z = -closing;
    this.leftHalf.position.set(-pivotY * Math.sin(closing), pivotY - pivotY * Math.cos(closing), 0);
    const [left, right] = this.hardcover.fit(
      stackBaseEndX(this.leftProfile, openness), stackBaseEndX(this.rightProfile, openness), pivotY, closing, openness
    );
    this.desk.setBookEdges(left, right);
  }

  private refreshStaticPageTextures(): void {
    const blank = this.textureCache.getBlankTexture();

    const applyPage = (bundle: PaperMaterialBundle, pageIdx: number, oppPageIdx: number) => {
      const frontPeek = this.textureCache.peekTexture(pageIdx) ?? blank;
      bundle.uniforms.uFrontMap.value = frontPeek;
      void this.textureCache.getTexture(pageIdx).then((tex) => {
        // Guard against stale async arrival
        if (
          (bundle === this.leftPageBundle && this.displayedLeftPage === pageIdx && !(this.opening && !this.opening.hasLanded)) ||
          (bundle === this.rightPageBundle && this.displayedRightPage === pageIdx)
        ) {
          bundle.uniforms.uFrontMap.value = tex;
          this.requestRender();
        }
      });

      if (this.displaySettings.bleedThrough) {
        const backPeek = this.textureCache.peekTexture(oppPageIdx) ?? blank;
        bundle.uniforms.uBackMap.value = backPeek;
        void this.textureCache.getTexture(oppPageIdx).then((tex) => {
          bundle.uniforms.uBackMap.value = tex;
          this.requestRender();
        });
      } else {
        bundle.uniforms.uBackMap.value = blank;
      }
    };

    // Until the leaves have run over, the left side of an opening book has nothing to read.
    const isLeftPending = this.opening !== null && !this.opening.hasLanded;
    applyPage(this.leftPageBundle, isLeftPending ? -1 : this.displayedLeftPage, this.displayedLeftPage - 1);
    applyPage(this.rightPageBundle, this.displayedRightPage, this.displayedRightPage + 1);
  }

  private updateCameraFocusForLayout(): void {
    if (this.layoutMode === 'single') {
      const isLeft = this.currentPageIndex % 2 === 0;
      this.cameraTargetX = isLeft ? -PAGE_W * 0.49 : PAGE_W * 0.49;
    } else {
      this.cameraTargetX = 0;
    }
  }

  private updateTextureResolution(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2.25);
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    // High-DPI floor (1024px wide min) guarantees crisp serif/Korean strokes even on 1x displays
    const pageScreenPx =
      this.layoutMode === 'spread' ? Math.min(w * 0.44, h * 0.62) : Math.min(w * 0.85, h * 0.72);
    const targetW = Math.round(pageScreenPx * Math.max(1.5, dpr) * Math.min(1.6, Math.max(1.0, this.targetZoom)));
    const clampedW = Math.max(1024, Math.min(1600, targetW));
    const aspect = this.doc ? this.doc.getPageAspectRatio() : PAGE_W / PAGE_H;
    const clampedH = Math.round(clampedW / aspect);
    this.textureCache.setResolution(clampedW, clampedH);
  }

  private scheduleZoomResolutionRefresh(): void {
    if (this.zoomResTimer !== null) window.clearTimeout(this.zoomResTimer);
    this.zoomResTimer = window.setTimeout(() => {
      this.zoomResTimer = null;
      this.updateTextureResolution();
      this.refreshStaticPageTextures();
      this.requestRender();
    }, 180);
  }

  public handleResize(): void {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    const size = this.renderer.getSize(new THREE.Vector2());
    if (size.x !== width || size.y !== height) {
      this.turnAnimator.dropPeek();
      // Pages may be drawn anew at another size: those on leaves in flight would go blank.
      if (this.opening?.time != null) this.finishOpening();
    }
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2.5));
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();

    this.updateTextureResolution();
    this.refreshStaticPageTextures();
    this.requestRender();
  }

  private computeBaseCameraDistance(): number {
    const fovRad = THREE.MathUtils.degToRad(this.camera.fov);
    const tanHalfV = Math.tan(fovRad * 0.5);
    const tanHalfH = tanHalfV * this.camera.aspect;

    // Fit full open book (or single page) cleanly within safe margins between top/bottom bars
    const targetW = this.layoutMode === 'spread' ? PAGE_W * 2.26 : PAGE_W * 1.18;
    const targetH = this.pageHeight * 1.30;

    const distForH = targetH / (2 * tanHalfV);
    const distForW = targetW / (2 * tanHalfH);
    return Math.max(distForH, distForW);
  }

  public requestRender(): void {
    if (this.disposed) return; // a page redraw may land after the view closed
    this.needsRender = true;
    if (this.rafId === null) {
      this.lastFrameTime = performance.now();
      this.rafId = requestAnimationFrame(this.tick);
    }
  }

  private tick = (now: number): void => {
    this.rafId = null;
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameTime) / 1000));
    this.lastFrameTime = now;

    // FPS tracking
    this.fpsAccum += dt;
    this.fpsFrames++;
    if (this.fpsAccum >= 0.35) {
      this.currentFps = Math.round(this.fpsFrames / this.fpsAccum);
      this.fpsAccum = 0;
      this.fpsFrames = 0;
    }

    // 1. Step the opening and the deformable leaves
    this.stepOpening(dt);
    const isTurning = this.turnAnimator.step(
      dt,
      this.rightProfile,
      this.leftProfile,
      this.displaySettings.curvature
    );

    // 2. Smooth camera framing / zoom / pan damping
    const damp = 1 - Math.exp(-12 * dt);
    const prevZoom = this.zoom;
    const prevPanX = this.panX;
    const prevPanY = this.panY;
    const prevCamX = this.currentCamX;

    this.zoom += (this.targetZoom - this.zoom) * damp;
    this.panX += (this.targetPanX - this.panX) * damp;
    this.panY += (this.targetPanY - this.panY) * damp;
    this.currentCamX += (this.cameraTargetX - this.currentCamX) * damp;

    const cameraMoving =
      Math.abs(this.targetZoom - this.zoom) > 0.001 ||
      Math.abs(this.targetPanX - this.panX) > 0.001 ||
      Math.abs(this.targetPanY - this.panY) > 0.001 ||
      Math.abs(this.cameraTargetX - this.currentCamX) > 0.001 ||
      Math.abs(prevZoom - this.zoom) > 0.0005 ||
      Math.abs(prevPanX - this.panX) > 0.0005 ||
      Math.abs(prevPanY - this.panY) > 0.0005 ||
      Math.abs(prevCamX - this.currentCamX) > 0.0005;

    // Position camera along an elevated reading angle (~19 deg off vertical) so 3D arch & page stacks pop
    const dist = this.computeBaseCameraDistance() / this.zoom;
    const tiltRad = THREE.MathUtils.degToRad(19.0);
    const lookX = this.currentCamX + this.panX;
    const lookZ = 0.04 + this.panY;

    this.camera.position.set(
      lookX,
      Math.cos(tiltRad) * dist,
      lookZ + Math.sin(tiltRad) * dist
    );
    this.camera.lookAt(lookX, 0.12, lookZ);
    this.camera.updateMatrixWorld();

    // A closed book lies in the middle of what is seen, and moves over as it opens
    const closed = this.opening ? 1 - easeInOut(Math.min(1, (this.opening.time ?? 0) / COVER_S)) : 0;
    this.bookGroup.position.x = (this.currentCamX - PAGE_W / 2) * closed;
    const isToolMoving = this.stepTool(dt);
    const isLampChanging = this.stepLamp(dt);

    // 3. Render
    this.renderer.render(this.scene, this.camera);
    this.needsRender = false;

    if (this.displaySettings.showPerfHud && this.onStatsUpdate) {
      const res = this.textureCache.getResolution();
      this.onStatsUpdate({
        fps: this.currentFps,
        cachedTextures: this.textureCache.getCachedCount(),
        maxTextures: this.textureCache.getMaxEntries(),
        activeLeaves: this.turnAnimator.getActiveCount(),
        texWidth: res.width,
        texHeight: res.height
      });
    }

    // On-Demand Render Loop: sleep completely when settled to save GPU/battery
    const isOpening = this.opening !== null && this.opening.time !== null;
    if (isTurning || isOpening || isToolMoving || isLampChanging || cameraMoving || this.needsRender) {
      this.rafId = requestAnimationFrame(this.tick);
    }
  };

  public dispose(): void {
    this.disposed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    if (this.zoomResTimer !== null) window.clearTimeout(this.zoomResTimer);
    this.turnAnimator.dispose();
    this.desk.dispose();
    this.tool?.dispose();
    this.hardcover.dispose();
    for (const material of [this.liningMaterial, this.headbandMaterial]) {
      material.map?.dispose();
      material.dispose();
    }
    this.textureCache.dispose();
    this.leftPageGeo.dispose();
    this.rightPageGeo.dispose();
    this.leftStackMesh.geometry.dispose();
    this.rightStackMesh.geometry.dispose();
    this.leftPageBundle.material.dispose();
    this.rightPageBundle.material.dispose();
    this.clothMaterial.dispose();
    this.endpaperMaterial.dispose();
    this.pageEdgeMaterial.dispose();
    this.renderer.dispose();
    // Give the GL context back now: tabs and 2D/3D switches would otherwise pile them up.
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }
}
