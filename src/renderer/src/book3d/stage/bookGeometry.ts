import * as THREE from 'three';

export const PAGE_W = 2.0;
export const PAGE_H = 2.84;
export const BOARD_OVERHANG = 0.075;
export const BOARD_THICKNESS = 0.044;
export const SPINE_HALF_GAP = 0.032;
export const SPINE_Y = 0.024;

export interface CurvePoint {
  x: number;
  y: number;
  s: number; // normalized arc length [0, 1]
}

/**
 * Computes an arc-length-preserving cross-section of a resting open page
 * from spine (u = 0) to fore-edge (u = 1), matching the graceful hardcover arch
 * seen in physical books (thicker stacks arch higher near the spine).
 */
export function computeRestingProfile(
  side: 'left' | 'right',
  stackHeight: number,
  curvature: number,
  segments: number
): CurvePoint[] {
  const sign = side === 'right' ? 1 : -1;
  const ds = PAGE_W / segments;
  const points: CurvePoint[] = [];

  // A thick stack lifts the page within a short climb out of the gutter; past it the page lies
  // almost flat, so the block keeps its full height across its width and the lines stay level.
  const targetEndY = Math.max(0.016, stackHeight);
  const climb = Math.min(0.72, Math.max(0.3, stackHeight * 1.35));
  const archAmp = curvature * (0.036 + Math.min(stackHeight, 0.3) * 0.16);

  // First pass: evaluate raw y(u) and integrate arc-length-exact x(u)
  let x = sign * 0.005;
  let prevY = SPINE_Y;

  for (let i = 0; i <= segments; i++) {
    const u = i / segments;
    // Rise from spine gutter -> gentle crown -> settle to stack fore-edge
    const rest = 1 - Math.min(1, u / climb);
    const baseBlend = 1 - rest * rest;
    const baseY = SPINE_Y + (targetEndY - SPINE_Y) * baseBlend;
    const hump = Math.sin(Math.pow(u, 0.78) * Math.PI) * archAmp;
    // Subtle dip right at the spine crease
    const creaseDip = Math.exp(-u * 18.0) * 0.012 * curvature;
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
const STACK_ROWS = 8;
/** How much block thickness one repeat of the page-edge texture covers. */
const EDGE_TEXTURE_SPAN = 0.6;
/** How far the lowest leaves reach out past the top one, per unit of stack height. */
const STACK_FAN = 0.3;

/**
 * Where the lowest leaf of a stack ends. Leaves lower in an open block climb less out of the
 * gutter, so they reach further out: this slant is what shows the block's thickness from above.
 */
export function stackBaseEndX(profile: CurvePoint[]): number {
  const end = profile[profile.length - 1];
  return Math.sign(end.x) * (Math.max(PAGE_W, Math.abs(end.x)) + 0.012 + end.y * STACK_FAN);
}

/**
 * Builds the 3 visible outer walls (top-edge, bottom-edge, and fore-edge) of a curved PageStack
 * extruded from `profile` down to the hardcover board (`y = 0`), the leaves fanned out downwards.
 */
export function buildPageStackGeometry(
  side: 'left' | 'right',
  profile: CurvePoint[]
): THREE.BufferGeometry {
  const segX = profile.length - 1;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const halfH = PAGE_H * 0.5;
  const baseEndX = stackBaseEndX(profile);

  const pushVertex = (p: CurvePoint, row: number, z: number, along: number) => {
    const depth = row / STACK_ROWS;
    const reach = 1 - (1 - depth) * (1 - depth);
    const y = p.y + (0.002 - p.y) * depth;
    positions.push(p.x + (baseEndX * p.s - p.x) * reach, y, z);
    uvs.push(along, ((p.y - y) / EDGE_TEXTURE_SPAN));
    // Darker where the block meets the board
    const shade = 1 - 0.22 * Math.exp(-y * 28);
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

/**
 * Creates the hardcover boards, flexible spine gutter, and decorative headbands.
 */
export function createHardcoverGroup(
  clothMaterial: THREE.MeshStandardMaterial,
  endpaperMaterial: THREE.MeshStandardMaterial
): {
  group: THREE.Group;
  /** Returns the outer edges of the covers. */
  updateSpreadWidth: (leftEndX: number, rightEndX: number) => [number, number];
} {
  const group = new THREE.Group();

  const boardW = PAGE_W + BOARD_OVERHANG;
  const boardH = PAGE_H + BOARD_OVERHANG * 2;

  // The face turned to the spine is left out: it is never seen, and seen edge-on from above it
  // can flicker through the pages as thin lines. (Box faces come in the order +x, -x, ...)
  const boardGeometry = (innerFace: 0 | 1) => {
    const geometry = new THREE.BoxGeometry(boardW, BOARD_THICKNESS, boardH);
    const index = Array.from(geometry.getIndex()!.array);
    index.splice(innerFace * 6, 6);
    geometry.clearGroups();
    geometry.setIndex(index);
    return geometry;
  };

  const leftBoard = new THREE.Mesh(boardGeometry(0), clothMaterial);
  leftBoard.castShadow = true;
  leftBoard.receiveShadow = true;
  group.add(leftBoard);

  const rightBoard = new THREE.Mesh(boardGeometry(1), clothMaterial);
  rightBoard.castShadow = true;
  rightBoard.receiveShadow = true;
  group.add(rightBoard);

  // Inner paste-down endpapers (thin sheet sitting on inside of boards)
  const endpaperGeo = new THREE.PlaneGeometry(boardW - 0.045, boardH - 0.05);
  endpaperGeo.rotateX(-Math.PI / 2);

  const leftEndpaper = new THREE.Mesh(endpaperGeo, endpaperMaterial);
  leftEndpaper.position.y = 0.001;
  leftEndpaper.receiveShadow = true;
  group.add(leftEndpaper);

  const rightEndpaper = new THREE.Mesh(endpaperGeo, endpaperMaterial);
  rightEndpaper.position.y = 0.001;
  rightEndpaper.receiveShadow = true;
  group.add(rightEndpaper);

  // Flexible central spine strip
  const spineW = SPINE_HALF_GAP * 2 + 0.09;
  const spineGeo = new THREE.BoxGeometry(spineW, BOARD_THICKNESS * 0.85, boardH);
  const spineMesh = new THREE.Mesh(spineGeo, clothMaterial);
  spineMesh.position.set(0, -BOARD_THICKNESS * 0.58, 0);
  spineMesh.castShadow = true;
  spineMesh.receiveShadow = true;
  group.add(spineMesh);

  // The folds of the leaves at the bottom of the gutter: paper, not cloth, shows between the pages
  const foldGeo = new THREE.PlaneGeometry(1, PAGE_H);
  foldGeo.rotateX(-Math.PI / 2);
  const foldMesh = new THREE.Mesh(foldGeo, endpaperMaterial);
  foldMesh.position.y = 0.006;
  foldMesh.receiveShadow = true;
  group.add(foldMesh);

  // Subtle decorative woven headbands at top and bottom of spine
  const headbandMat = new THREE.MeshStandardMaterial({
    color: 0xd9d2c5,
    roughness: 0.9,
    metalness: 0.0
  });
  const headbandGeo = new THREE.CylinderGeometry(0.016, 0.016, 0.07, 10);
  headbandGeo.rotateZ(Math.PI / 2);

  const topHeadband = new THREE.Mesh(headbandGeo, headbandMat);
  topHeadband.position.set(0, 0.012, -PAGE_H * 0.5 - 0.004);
  group.add(topHeadband);

  const botHeadband = new THREE.Mesh(headbandGeo, headbandMat);
  botHeadband.position.set(0, 0.012, PAGE_H * 0.5 + 0.004);
  group.add(botHeadband);

  const updateSpreadWidth = (leftEndX: number, rightEndX: number): [number, number] => {
    const leftOuter = Math.min(-PAGE_W + 0.06, leftEndX) - BOARD_OVERHANG;
    const rightOuter = Math.max(PAGE_W - 0.06, rightEndX) + BOARD_OVERHANG;
    const leftCenterX = leftOuter + boardW * 0.5;
    const rightCenterX = rightOuter - boardW * 0.5;

    leftBoard.position.set(leftCenterX, -BOARD_THICKNESS * 0.5, 0);
    rightBoard.position.set(rightCenterX, -BOARD_THICKNESS * 0.5, 0);
    leftEndpaper.position.set(leftCenterX + 0.01, 0.001, 0);
    rightEndpaper.position.set(rightCenterX - 0.01, 0.001, 0);

    // The boards move apart for a thick block: the spine is as wide as the gap between them.
    const spineLeft = leftOuter + boardW - 0.045;
    const spineRight = rightOuter - boardW + 0.045;
    spineMesh.scale.x = Math.max(1, (spineRight - spineLeft) / spineW);
    spineMesh.position.x = (spineLeft + spineRight) * 0.5;
    foldMesh.scale.x = spineRight - spineLeft + 0.06;
    foldMesh.position.x = spineMesh.position.x;
    return [leftOuter, rightOuter];
  };

  updateSpreadWidth(-PAGE_W, PAGE_W);

  return { group, updateSpreadWidth };
}
