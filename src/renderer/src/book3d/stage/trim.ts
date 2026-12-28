import * as THREE from 'three';
import type { ThemeMode } from '../types/book';

// The small parts of a bound book: patterned paper inside the covers, headbands, ribbon, cover picture.

/** The foot of the pages (half the page height in `bookGeometry`, which builds on this file). */
const PAGE_FOOT = 1.42;

function canvasOf(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return [canvas, canvas.getContext('2d')!];
}

function colorTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** Printed paper pasted inside the covers: small four-pointed stars, in the cloth's own colour. */
export function createLiningMaterial(width: number, height: number): THREE.MeshStandardMaterial {
  const size = 128;
  const [canvas, ctx] = canvasOf(size, size);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = '#9d8f80';
  ctx.lineWidth = 3.5;
  for (const [x, y] of [[0, 0], [size, 0], [0, size], [size, size], [size / 2, size / 2]]) {
    for (const reach of [12, 24, 36]) {
      ctx.beginPath();
      ctx.moveTo(x - reach, y);
      ctx.quadraticCurveTo(x, y, x, y - reach);
      ctx.quadraticCurveTo(x, y, x + reach, y);
      ctx.quadraticCurveTo(x, y, x, y + reach);
      ctx.quadraticCurveTo(x, y, x - reach, y);
      ctx.stroke();
    }
  }
  const map = colorTexture(canvas);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(width * 9, height * 9);
  return new THREE.MeshStandardMaterial({ map, roughness: 0.88 });
}

export function liningColor(cloth: THREE.Color, theme: ThemeMode): THREE.Color {
  return cloth.clone().lerp(new THREE.Color('#e9dcc0'), 0.6).multiplyScalar(theme === 'dark' ? 0.3 : 1);
}

/** Striped silk sewn over the ends of the spine. */
export function createHeadbandMaterial(): THREE.MeshStandardMaterial {
  const threads = 16;
  const [canvas, ctx] = canvasOf(8, threads * 16);
  for (let i = 0; i < threads; i++) {
    const [edge, middle] = i % 2 ? ['#6b1f1c', '#b4483c'] : ['#a8905e', '#fbeec9'];
    const thread = ctx.createLinearGradient(0, i * 16, 0, i * 16 + 16);
    thread.addColorStop(0, edge);
    thread.addColorStop(0.5, middle);
    thread.addColorStop(1, edge);
    ctx.fillStyle = thread;
    ctx.fillRect(0, i * 16, 8, 16);
  }
  return new THREE.MeshStandardMaterial({ map: colorTexture(canvas), roughness: 0.85 });
}

/** A silk ribbon out of the gutter, over the edge of the boards and curling on the desk. */
export function createRibbon(): THREE.Mesh {
  const foot = PAGE_FOOT;
  const path = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0.05, foot - 0.1),
    new THREE.Vector3(0, 0.05, foot + 0.03),
    new THREE.Vector3(0.03, 0.0, foot + 0.12),
    new THREE.Vector3(0.09, -0.035, foot + 0.2),
    new THREE.Vector3(0.2, -0.04, foot + 0.27),
    new THREE.Vector3(0.36, -0.04, foot + 0.27)
  ]);
  const across = 6;
  const along = 40;
  const halfWidth = 0.034;
  const geometry = new THREE.PlaneGeometry(1, 1, across, along);
  const position = geometry.getAttribute('position');
  const colors = new Float32Array(position.count * 3);
  const up = new THREE.Vector3(0, 1, 0);
  for (let row = 0; row <= along; row++) {
    const at = path.getPointAt(row / along);
    const tangent = path.getTangentAt(row / along);
    const side = new THREE.Vector3().crossVectors(tangent, up).normalize();
    for (let column = 0; column <= across; column++) {
      const s = (column / across) * 2 - 1;
      const index = row * (across + 1) + column;
      const notch = row === along ? (1 - Math.abs(s)) * 0.035 : 0;
      position.setXYZ(
        index,
        at.x + side.x * s * halfWidth - tangent.x * notch,
        at.y + 0.004 * (1 - s * s),
        at.z + side.z * s * halfWidth - tangent.z * notch
      );
      colors.fill(Math.abs(s) === 1 ? 0.6 : 1, index * 3, index * 3 + 3);
    }
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  const ribbon = new THREE.Mesh(geometry, new THREE.MeshPhysicalMaterial({
    color: 0xa8283a,
    vertexColors: true,
    side: THREE.DoubleSide,
    roughness: 0.5,
    sheen: 0.6,
    sheenColor: new THREE.Color(0xff8a7a)
  }));
  ribbon.castShadow = true;
  ribbon.receiveShadow = true;
  return ribbon;
}

/**
 * The picture on the front cover. The open book lies on it, face down: it is seen while the book
 * opens. Its left side is at the spine.
 */
export function createCoverFace(width: number, height: number): THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> {
  const geometry = new THREE.PlaneGeometry(width, height);
  // Turned over about the spine: from facing up, read left to right, to facing down.
  geometry.rotateX(-Math.PI / 2);
  geometry.rotateZ(Math.PI);
  const face = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ roughness: 0.6 }));
  face.visible = false;
  return face;
}

/** A cloth cover with the title in gold, for a book without a cover picture. */
export function drawClothCover(title: string, cloth: string): HTMLCanvasElement {
  const width = 640;
  const height = Math.round(width * 1.44);
  const [canvas, ctx] = canvasOf(width, height);
  ctx.fillStyle = cloth;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.035)';
  for (let y = 0; y < height; y += 4) ctx.fillRect(0, y, width, 1.5);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.05)';
  for (let x = 0; x < width; x += 4) ctx.fillRect(x, 0, 1.5, height);
  ctx.strokeStyle = ctx.fillStyle = '#d9bd7c';
  ctx.lineWidth = 3;
  ctx.strokeRect(44, 44, width - 88, height - 88);
  ctx.lineWidth = 1.2;
  ctx.strokeRect(56, 56, width - 112, height - 112);
  ctx.textAlign = 'center';
  ctx.font = '600 44px "Newsreader", "Noto Serif KR", serif';
  const lines: string[] = [];
  let line = '';
  for (const word of title.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > width - 170) { lines.push(line); line = word; } else line = next;
  }
  if (line) lines.push(line);
  lines.slice(0, 6).forEach((text, i) => ctx.fillText(text, width / 2, height * 0.3 + i * 58, width - 150));
  return canvas;
}
