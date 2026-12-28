import * as THREE from 'three';

/** A felt-tip pen. Its tip is at the group's origin, so that it stays on the text as the pen leans. */
export class HighlighterPen {
  public readonly group = new THREE.Group();
  private readonly body = new THREE.MeshStandardMaterial({ roughness: 0.25 });
  private readonly collar = new THREE.MeshStandardMaterial({ roughness: 0.55 });
  private readonly felt = new THREE.MeshStandardMaterial({ roughness: 0.95 });

  constructor() {
    const barrel: Array<[number, number]> = [
      [0.05, 0.15], [0.078, 0.165], [0.086, 0.2], [0.086, 1.1], [0.081, 1.17], [0.052, 1.2], [0, 1.206]
    ];
    this.add(new THREE.LatheGeometry(barrel.map(([radius, y]) => new THREE.Vector2(radius, y)), 40), this.body, 0);
    this.add(new THREE.CylinderGeometry(0.05, 0.036, 0.11, 28), this.collar, 0.1);
    this.add(new THREE.BoxGeometry(0.06, 0.06, 0.026), this.felt, 0.03);
    this.group.visible = false;
    this.group.rotation.order = 'YXZ';
  }

  private add(geometry: THREE.BufferGeometry, material: THREE.Material, y: number): void {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.y = y;
    mesh.castShadow = true;
    this.group.add(mesh);
  }

  public setColor(color: string): void {
    this.body.color.set(color).lerp(new THREE.Color(0xffffff), 0.15);
    this.collar.color.set(color).multiplyScalar(0.8);
    this.felt.color.set(color).multiplyScalar(0.62);
  }

  /**
   * Moves the tip to a place on the page (from straight above it, a little off the paper unless
   * it is drawing) and leans the pen. True while it is still leaning.
   */
  public follow(tip: THREE.Vector3, isDrawing: boolean, zoom: number, dt: number): boolean {
    const wasHidden = !this.group.visible;
    this.group.visible = true;
    this.group.position.copy(tip);
    this.group.position.y += isDrawing ? 0.004 : 0.03;
    // Closer pages do not need as large a pen.
    this.group.scale.setScalar(0.76 / Math.sqrt(zoom));
    const { rotation } = this.group;
    const tilt = isDrawing ? -1.02 : -0.86;
    const lean = -0.42 - tip.x * 0.06;
    const blend = wasHidden ? 1 : 1 - Math.exp(-14 * dt);
    rotation.x += (tilt - rotation.x) * blend;
    rotation.z += (lean - rotation.z) * blend;
    return Math.abs(tilt - rotation.x) + Math.abs(lean - rotation.z) > 0.003;
  }

  public dispose(): void {
    for (const mesh of this.group.children as THREE.Mesh[]) mesh.geometry.dispose();
    this.body.dispose();
    this.collar.dispose();
    this.felt.dispose();
  }
}
