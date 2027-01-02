import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

/** Next to a page, about as large as the real things are next to a book. */
const TOOL_SCALE = 0.38;

/** What the reader holds over the page. Its tip is at the group's origin, so that it stays on the text as it leans. */
abstract class HandTool {
  public readonly group = new THREE.Group();

  constructor() {
    this.group.visible = false;
    this.group.rotation.order = 'YXZ';
  }

  protected add(geometry: THREE.BufferGeometry, material: THREE.Material, y: number): void {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.y = y;
    mesh.castShadow = true;
    this.group.add(mesh);
  }

  /**
   * Moves the tip to a place on the page (from straight above it, a little off the paper unless
   * it is pressed down) and leans the tool. True while it is still leaning.
   */
  public follow(tip: THREE.Vector3, isDown: boolean, zoom: number, dt: number): boolean {
    const wasHidden = !this.group.visible;
    this.group.visible = true;
    this.group.position.copy(tip);
    this.group.position.y += isDown ? 0.004 : 0.03;
    // Closer pages do not need as large a tool.
    this.group.scale.setScalar(TOOL_SCALE / Math.sqrt(zoom));
    const { rotation } = this.group;
    const tilt = isDown ? -1.02 : -0.86;
    const lean = -0.42 - tip.x * 0.06;
    const blend = wasHidden ? 1 : 1 - Math.exp(-14 * dt);
    rotation.x += (tilt - rotation.x) * blend;
    rotation.z += (lean - rotation.z) * blend;
    return Math.abs(tilt - rotation.x) + Math.abs(lean - rotation.z) > 0.003;
  }

  public dispose(): void {
    for (const mesh of this.group.children as Array<THREE.Mesh<THREE.BufferGeometry, THREE.Material>>) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  }
}

/** A felt-tip pen. */
export class HighlighterPen extends HandTool {
  private readonly body = new THREE.MeshStandardMaterial({ roughness: 0.25 });
  private readonly collar = new THREE.MeshStandardMaterial({ roughness: 0.55 });
  private readonly felt = new THREE.MeshStandardMaterial({ roughness: 0.95 });

  constructor() {
    super();
    const barrel: Array<[number, number]> = [
      [0.05, 0.15], [0.078, 0.165], [0.086, 0.2], [0.086, 1.1], [0.081, 1.17], [0.052, 1.2], [0, 1.206]
    ];
    this.add(new THREE.LatheGeometry(barrel.map(([radius, y]) => new THREE.Vector2(radius, y)), 40), this.body, 0);
    this.add(new THREE.CylinderGeometry(0.05, 0.036, 0.11, 28), this.collar, 0.1);
    this.add(new THREE.BoxGeometry(0.06, 0.06, 0.026), this.felt, 0.03);
  }

  public setColor(color: string): void {
    this.body.color.set(color).lerp(new THREE.Color(0xffffff), 0.15);
    this.collar.color.set(color).multiplyScalar(0.8);
    this.felt.color.set(color).multiplyScalar(0.62);
  }
}

/** A white block eraser in its paper sleeve. */
export class Eraser extends HandTool {
  constructor() {
    super();
    const rubber = new THREE.MeshStandardMaterial({ color: 0xf4f1ea, roughness: 0.9 });
    const sleeve = new THREE.MeshStandardMaterial({ color: 0x2f5d8c, roughness: 0.6 });
    const band = new THREE.MeshStandardMaterial({ color: 0xf7f4ee, roughness: 0.6 });
    this.add(new RoundedBoxGeometry(0.27, 0.6, 0.14, 4, 0.03), rubber, 0.3);
    this.add(new RoundedBoxGeometry(0.285, 0.4, 0.155, 2, 0.012), sleeve, 0.37);
    this.add(new RoundedBoxGeometry(0.288, 0.08, 0.158, 2, 0.012), band, 0.27);
  }
}
