import * as THREE from 'three';
import type { ThemeMode } from '../types/book';
import { PAGE_H, PAGE_W } from './bookGeometry';
// "Dark Wood" by Dario Barresi, Dimitrios Savva and Rico Cilliers (https://polyhaven.com/a/dark_wood, CC0),
// turned upright, recoloured to a dark walnut and softened; it repeats without a seam.
// Inlined: a file:// image would taint the WebGL texture.
import deskWoodUrl from '../assets/desk-wood.webp?inline';

/** How wide one repeat of the wood picture is, where a page is 2 wide. */
const WOOD_TILE_WIDTH = 6.4;
const DESK_SIZE = 64;
const DESK_Y = -0.05;
/** How far the soft shadow around the book reaches. */
const CONTACT_REACH = 0.6;

/** The wood's average colour: shown until its picture is ready. */
const WOOD_COLOR = 0x4b3f34;

const WOOD_TINT: Record<ThemeMode, number> = {
  light: 0xe6d3c0,
  sepia: 0xe6cfb6,
  dark: 0xa39a90
};

const CAST_SHADOW: Record<ThemeMode, number> = { light: 0.7, sepia: 0.7, dark: 0.75 };

/** A pool of light over the book, falling off toward the edges of the desk. */
function createDeskGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.PlaneGeometry(DESK_SIZE, DESK_SIZE, 128, 128);
  geometry.rotateX(-Math.PI / 2);
  const position = geometry.getAttribute('position');
  const colors = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i++) {
    const distance = Math.hypot((position.getX(i) + 1) / 1.5, position.getZ(i) + 0.5);
    // Dark at the rim, where the desk meets the dark of the app around it.
    colors.fill(1.04 - 0.84 * THREE.MathUtils.smoothstep(distance, 0.55, 3), i * 3, i * 3 + 3);
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geometry;
}

/** A blurred box, dark under the book and clear at the rim. */
function createContactTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 384;
  const ctx = canvas.getContext('2d')!;
  const marginX = canvas.width * (CONTACT_REACH / (PAGE_W * 2 + CONTACT_REACH * 2));
  const marginY = canvas.height * (CONTACT_REACH / (PAGE_H + CONTACT_REACH * 2));
  ctx.filter = `blur(${marginX * 0.34}px)`;
  ctx.fillRect(marginX, marginY, canvas.width - marginX * 2, canvas.height - marginY * 2);
  return new THREE.CanvasTexture(canvas);
}

/**
 * The wooden desk the book lies on. The wood keeps its own colours (no lights);
 * shadows are laid over it: the one the key light casts, and a soft one hugging the book, without
 * which the book seems to float over so dark a ground.
 */
export class Desk {
  /** Stays put, whatever the book's size. */
  public readonly group = new THREE.Group();
  /** Belongs in the book's group, so that it grows with it. */
  public readonly contactShadow: THREE.Mesh;

  private woodMaterial = new THREE.MeshBasicMaterial({ color: WOOD_COLOR, vertexColors: true, depthWrite: false });
  private castShadowMaterial = new THREE.ShadowMaterial();
  private contactMaterial = new THREE.MeshBasicMaterial({ map: createContactTexture(), transparent: true, opacity: 0.85, depthWrite: false });
  private wood: THREE.Texture | null = null;
  private theme: ThemeMode = 'light';
  private light = 1;
  private disposed = false;

  constructor(maxAnisotropy: number, onReady: () => void) {
    const wood = new THREE.Mesh(createDeskGeometry(), this.woodMaterial);
    wood.position.y = DESK_Y;
    wood.renderOrder = -1;
    this.group.add(wood);

    const shadowPlane = new THREE.Mesh(new THREE.PlaneGeometry(18, 14), this.castShadowMaterial);
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.y = DESK_Y + 0.002;
    shadowPlane.receiveShadow = true;
    this.group.add(shadowPlane);

    this.contactShadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.contactMaterial);
    this.contactShadow.position.y = DESK_Y + 0.001;
    this.contactShadow.scale.z = PAGE_H + CONTACT_REACH * 2;

    new THREE.TextureLoader().load(deskWoodUrl, (texture) => {
      if (this.disposed) { texture.dispose(); return; }
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      texture.anisotropy = maxAnisotropy;
      const tileHeight = WOOD_TILE_WIDTH * texture.image.height / texture.image.width;
      texture.repeat.set(DESK_SIZE / WOOD_TILE_WIDTH, DESK_SIZE / tileHeight);
      this.wood = texture;
      this.woodMaterial.map = texture;
      this.woodMaterial.needsUpdate = true;
      this.setTheme(this.theme);
      onReady();
    }, undefined, (cause) => console.error('[3D] Failed to load the desk picture:', cause));
  }

  public setTheme(theme: ThemeMode): void {
    this.theme = theme;
    this.woodMaterial.color.setHex(WOOD_TINT[theme]);
    if (!this.wood) this.woodMaterial.color.multiply(new THREE.Color(WOOD_COLOR));
    this.woodMaterial.color.multiplyScalar(this.light);
    this.castShadowMaterial.opacity = CAST_SHADOW[theme];
  }

  /** How brightly the desk is lit, 1 being the reading lamp's light. */
  public setLight(light: number): void {
    this.light = light;
    this.setTheme(this.theme);
  }

  /** The outer edges of the open covers. */
  public setBookEdges(left: number, right: number): void {
    this.contactShadow.position.x = (left + right) / 2;
    this.contactShadow.scale.x = right - left + CONTACT_REACH * 2;
  }

  public dispose(): void {
    this.disposed = true;
    for (const mesh of [...this.group.children, this.contactShadow] as THREE.Mesh[]) mesh.geometry.dispose();
    this.wood?.dispose();
    this.contactMaterial.map?.dispose();
    this.woodMaterial.dispose();
    this.castShadowMaterial.dispose();
    this.contactMaterial.dispose();
  }
}
