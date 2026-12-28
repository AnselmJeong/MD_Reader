import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { createCoverFace, createRibbon } from './trim';

export const PAGE_W = 2.0;
export const PAGE_H = 2.84;
export const BOARD_OVERHANG = 0.075;
export const BOARD_THICKNESS = 0.044;
export const SPINE_HALF_GAP = 0.032;
export const SPINE_Y = 0.024;
export const BOARD_W = PAGE_W + BOARD_OVERHANG;
export const BOARD_H = PAGE_H + BOARD_OVERHANG * 2;

export interface CurvePoint {
  x: number;
  y: number;
  s: number; // normalized arc length [0, 1]
}

/**
 * Computes an arc-length-preserving cross-section of a resting open page
 * from spine (u = 0) to fore-edge (u = 1), matching the graceful hardcover arch
 * seen in physical books (thicker stacks arch higher near the spine). In a book that is still
 * closed (`openness` 0) the pages lie flat on each other up to the spine.
 */
export function computeRestingProfile(
  side: 'left' | 'right',
  stackHeight: number,
  curvature: number,
  segments: number,
  openness = 1
): CurvePoint[] {
  const sign = side === 'right' ? 1 : -1;
  const ds = PAGE_W / segments;
  const points: CurvePoint[] = [];

  // A thick stack lifts the page within a short climb out of the gutter; past it the page lies
  // almost flat, so the block keeps its full height across its width and the lines stay level.
  const targetEndY = Math.max(0.016, stackHeight);
  const climb = Math.min(0.72, Math.max(0.3, stackHeight * 1.35));
  const spineY = targetEndY + (SPINE_Y - targetEndY) * openness;
  const archAmp = openness * curvature * (0.036 + Math.min(stackHeight, 0.3) * 0.16);

  // First pass: evaluate raw y(u) and integrate arc-length-exact x(u)
  let x = sign * 0.005;
  let prevY = spineY;

  for (let i = 0; i <= segments; i++) {
    const u = i / segments;
    // Rise from spine gutter -> gentle crown -> settle to stack fore-edge
    const rest = 1 - Math.min(1, u / climb);
    const baseBlend = 1 - rest * rest;
    const baseY = spineY + (targetEndY - spineY) * baseBlend;
    const hump = Math.sin(Math.pow(u, 0.78) * Math.PI) * archAmp;
    // Subtle dip right at the spine crease
    const creaseDip = Math.exp(-u * 18.0) * 0.012 * curvature * openness;
    const y = Math.max(0.012, baseY + hump - creaseDip);

    if (i > 0) {
      const dy = y - prevY;
      const dx = Math.sqrt(Math.max(0.0001, ds * ds - dy * dy));
      x += sign * dx;
    }

    points.push({ x, y, s: u });
    prevY = y;
  }

  return points;
}

/**
 * Builds/updates a curved resting page BufferGeometry (subdivided grid)
 * whose top surface lies precisely on `profile`.
 */
export function createRestingPageGeometry(segX = 44, segZ = 18): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const vertCount = (segX + 1) * (segZ + 1);
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices: number[] = [];

  for (let iz = 0; iz <= segZ; iz++) {
    const v = iz / segZ; // 0 = bottom (+H/2), 1 = top (-H/2)
    for (let ix = 0; ix <= segX; ix++) {
      const u = ix / segX;
      const idx = iz * (segX + 1) + ix;
      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = v;
    }
  }

  for (let iz = 0; iz < segZ; iz++) {
    for (let ix = 0; ix < segX; ix++) {
      const a = iz * (segX + 1) + ix;
      const b = a + 1;
      const c = a + (segX + 1);
      const d = c + 1;
      indices.push(a, b, d);
      indices.push(a, d, c);
    }
  }

  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

export function updateRestingPageGeometry(
  geo: THREE.BufferGeometry,
  side: 'left' | 'right',
  profile: CurvePoint[],
  segZ = 18
): void {
  const segX = profile.length - 1;
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const uvs = geo.getAttribute('uv') as THREE.BufferAttribute;

  for (let iz = 0; iz <= segZ; iz++) {
    const v = iz / segZ;
    // v = 1 -> top (-PAGE_H / 2), v = 0 -> bottom (+PAGE_H / 2)
    const z = (0.5 - v) * PAGE_H;

    for (let ix = 0; ix <= segX; ix++) {
      // For left page: ix=0 is outer left (u=0 on canvas), ix=segX is spine (u=1 on canvas)
      // For right page: ix=0 is spine (u=0 on canvas), ix=segX is outer right (u=1 on canvas)
      const p = side === 'left' ? profile[segX - ix] : profile[ix];
      const idx = iz * (segX + 1) + ix;
      pos.setXYZ(idx, p.x, p.y + 0.0025, z);
      uvs.setXY(idx, ix / segX, v);
    }
  }

  pos.needsUpdate = true;
  uvs.needsUpdate = true;
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
}

/** Rows from the top page down to the board in the walls of a page stack. */
const STACK_ROWS = 30;
/** Every so many rows, the gap between two gatherings of leaves. */
const GATHERING_ROWS = 6;
/** How much block thickness one repeat of the page-edge texture covers. */
const EDGE_TEXTURE_SPAN = 0.6;
/** How far the lowest leaves reach out past the top one, per unit of stack height. */
const STACK_FAN = 0.3;

/**
 * Where the lowest leaf of a stack ends. Leaves lower in an open block climb less out of the
 * gutter, so they reach further out: this slant is what shows the block's thickness from above.
 */
export function stackBaseEndX(profile: CurvePoint[], openness = 1): number {
  const end = profile[profile.length - 1];
  return Math.sign(end.x) * (Math.max(PAGE_W, Math.abs(end.x)) + 0.012 + end.y * STACK_FAN * openness);
}

/**
 * Builds the 3 visible outer walls (top-edge, bottom-edge, and fore-edge) of a curved PageStack
 * extruded from `profile` down to the hardcover board (`y = 0`), the leaves fanned out downwards.
 */
export function buildPageStackGeometry(
  side: 'left' | 'right',
  profile: CurvePoint[],
  openness = 1
): THREE.BufferGeometry {
  const segX = profile.length - 1;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const halfH = PAGE_H * 0.5;
  const baseEndX = stackBaseEndX(profile, openness);

  const pushVertex = (p: CurvePoint, row: number, z: number, along: number) => {
    const depth = row / STACK_ROWS;
    const isInside = row > 0 && row < STACK_ROWS;
    const isGap = isInside && row % GATHERING_ROWS === 0;
    // The leaves are not cut to one smooth face: small ridges, and a step at each gathering.
    const ridge = isInside ? 0.0035 * Math.sin(row * 4.3) - (isGap ? 0.004 : 0) : 0;
    const reach = 1 - (1 - depth) * (1 - depth) + ridge;
    const y = p.y + (0.002 - p.y) * depth;
    positions.push(p.x + (baseEndX * p.s - p.x) * reach, y, z);
    uvs.push(along, ((p.y - y) / EDGE_TEXTURE_SPAN));
    // Darker where the block meets the board, and into the gutter
    const shade = (1 - 0.4 * Math.exp(-y * 22)) * (isGap ? 0.8 : 1) * (1 - 0.45 * Math.exp(-9 * p.s));
    colors.push(shade, shade, shade);
  };
  /** A wall of (columns + 1) x (STACK_ROWS + 1) points, facing out of the block. */
  const pushWall = (columns: number, flip: boolean, vertex: (column: number, row: number) => void) => {
    const base = positions.length / 3;
    for (let column = 0; column <= columns; column++) {
      for (let row = 0; row <= STACK_ROWS; row++) vertex(column, row);
    }
    for (let column = 0; column < columns; column++) {
      for (let row = 0; row < STACK_ROWS; row++) {
        const a = base + column * (STACK_ROWS + 1) + row;
        const b = a + STACK_ROWS + 1;
        if (flip) indices.push(a, b, b + 1, a, b + 1, a + 1);
        else indices.push(a, a + 1, b + 1, a, b + 1, b);
      }
    }
  };

  const right = side === 'right';
  const end = profile[segX];
  pushWall(segX, !right, (column, row) => pushVertex(profile[column], row, halfH, profile[column].s));
  pushWall(segX, right, (column, row) => pushVertex(profile[column], row, -halfH, profile[column].s));
  pushWall(1, !right, (column, row) => pushVertex(end, row, column === 0 ? halfH : -halfH, column));

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** A cover's board, its edges a little rounded. */
function createBoardGeometry(width: number, height: number, innerSide: 1 | -1): THREE.BufferGeometry {
  const geometry = new RoundedBoxGeometry(width, BOARD_THICKNESS, height, 3, 0.015);
  geometry.clearGroups();
  // The side turned to the spine is left out: it is never seen, and seen edge-on from above it
  // can flicker through the pages as thin lines.
  const position = geometry.getAttribute('position');
  const faces: number[] = [];
  for (let i = 0; i < position.count; i += 3) {
    const isInner = [i, i + 1, i + 2].every((corner) => position.getX(corner) * innerSide > width / 2 - 0.004);
    if (!isInner) faces.push(i, i + 1, i + 2);
  }
  geometry.setIndex(faces);
  return geometry;
}

export interface HardcoverMaterials {
  cloth: THREE.Material;
  /** The patterned paper inside the covers. */
  lining: THREE.Material;
  /** The folds of the leaves in the gutter. */
  paper: THREE.Material;
  headband: THREE.Material;
}

/** The boards with their lining, the spine, and what is seen of the binding between the pages. */
export class Hardcover {
  /** What stays on the desk while the book is opened. */
  public readonly group = new THREE.Group();
  /** The front cover, which opens to the left. */
  public readonly front = new THREE.Group();
  /** The picture on the outside of the front cover. */
  public readonly face: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;

  private readonly leftBoard: THREE.Mesh;
  private readonly rightBoard: THREE.Mesh;
  private readonly leftLining: THREE.Mesh;
  private readonly rightLining: THREE.Mesh;
  private readonly spine: THREE.Mesh;
  /** Folds, headbands and ribbon: they lie flat in the gutter of the open book. */
  private readonly gutter = new THREE.Group();
  private readonly folds: THREE.Mesh;
  private readonly ribbon = createRibbon();

  constructor(materials: HardcoverMaterials) {
    this.leftBoard = new THREE.Mesh(createBoardGeometry(BOARD_W, BOARD_H, 1), materials.cloth);
    this.rightBoard = new THREE.Mesh(createBoardGeometry(BOARD_W, BOARD_H, -1), materials.cloth);
    const liningGeometry = new THREE.PlaneGeometry(BOARD_W - 0.045, BOARD_H - 0.05).rotateX(-Math.PI / 2);
    this.leftLining = new THREE.Mesh(liningGeometry, materials.lining);
    this.rightLining = new THREE.Mesh(liningGeometry, materials.lining);
    this.face = createCoverFace(BOARD_W - 0.012, BOARD_H - 0.012);
    this.spine = new THREE.Mesh(new THREE.BoxGeometry(1, BOARD_THICKNESS * 0.85, BOARD_H), materials.cloth);
    // Paper, not cloth, shows between the pages.
    this.folds = new THREE.Mesh(new THREE.PlaneGeometry(1, PAGE_H).rotateX(-Math.PI / 2), materials.paper);
    this.folds.position.y = 0.006;

    const bandGeometry = new THREE.CylinderGeometry(0.02, 0.02, 0.34, 16).rotateZ(Math.PI / 2);
    for (const end of [-1, 1]) {
      const band = new THREE.Mesh(bandGeometry, materials.headband);
      band.position.set(0, 0.012, end * (PAGE_H * 0.5 + 0.004));
      band.receiveShadow = true;
      this.gutter.add(band);
    }
    this.gutter.add(this.folds);

    for (const part of [this.leftBoard, this.rightBoard, this.spine]) part.castShadow = true;
    for (const part of [this.leftBoard, this.rightBoard, this.spine, this.leftLining, this.rightLining, this.folds]) part.receiveShadow = true;
    this.front.add(this.leftBoard, this.leftLining, this.face);
    this.group.add(this.rightBoard, this.rightLining, this.spine, this.gutter, this.ribbon);
  }

  /**
   * Fits the covers to the pages. `closing` is the angle (0 to PI) by which the front cover is
   * turned over about the pivot, `openness` how far the pages lie apart (0 to 1). Returns the
   * outer edges of the book on the desk.
   */
  public fit(leftEndX: number, rightEndX: number, pivotY: number, closing: number, openness: number): [number, number] {
    const leftOuter = Math.min(-PAGE_W + 0.06, leftEndX) - BOARD_OVERHANG;
    const rightOuter = Math.max(PAGE_W - 0.06, rightEndX) + BOARD_OVERHANG;
    const leftCenter = leftOuter + BOARD_W * 0.5;
    const rightCenter = rightOuter - BOARD_W * 0.5;
    this.leftBoard.position.set(leftCenter, -BOARD_THICKNESS * 0.5, 0);
    this.rightBoard.position.set(rightCenter, -BOARD_THICKNESS * 0.5, 0);
    this.leftLining.position.set(leftCenter + 0.01, 0.001, 0);
    this.rightLining.position.set(rightCenter - 0.01, 0.001, 0);
    this.face.position.set(leftCenter, -BOARD_THICKNESS - 0.001, 0);

    // The boards move apart for a thick block: the spine spans the gap between them, and stands
    // up behind the pages as the book closes.
    const spineY = -BOARD_THICKNESS * 0.58;
    const ends = [leftOuter + BOARD_W - 0.045, rightOuter - BOARD_W + 0.045].map((x) => new THREE.Vector2(x, spineY));
    const [spineLeft, spineRight] = [ends[0].x, ends[1].x];
    ends[0].rotateAround(new THREE.Vector2(0, pivotY), -closing);
    const span = ends[1].clone().sub(ends[0]);
    const behind = (1 - openness) * 0.07;
    this.spine.position.set((ends[0].x + ends[1].x) / 2 - behind, (ends[0].y + ends[1].y) / 2, 0);
    this.spine.rotation.z = Math.atan2(span.y, span.x);
    this.spine.scale.x = Math.max(SPINE_HALF_GAP * 2 + 0.09, span.length());

    this.gutter.visible = openness > 0.05;
    this.gutter.scale.x = Math.max(0.05, openness);
    this.folds.scale.x = spineRight - spineLeft + 0.06;
    this.folds.position.x = (spineLeft + spineRight) * 0.5;
    this.ribbon.position.x = (1 - openness) * 0.08;
    return [Math.min(-0.07, leftOuter * Math.cos(closing)), rightOuter];
  }

  public dispose(): void {
    for (const root of [this.group, this.front]) {
      root.traverse((part) => { if (part instanceof THREE.Mesh) part.geometry.dispose(); });
    }
    (this.ribbon.material as THREE.Material).dispose();
    this.face.material.map?.dispose();
    this.face.material.dispose();
  }
}
