import * as THREE from 'three';
import { DeformableLeaf } from './leafMesh';
import type { CurvePoint } from './bookGeometry';

export type TurnDirection = 'next' | 'prev';

export interface ActiveTurn {
  id: number;
  leaf: DeformableLeaf;
  direction: TurnDirection;
  frontPage: number;
  backPage: number;
  fromSpread: number;
  toSpread: number;
  progress: number;       // 0 = resting on right, 1 = resting on left
  targetProgress: number; // 0 or 1 once released
  velocity: number;
  isDragging: boolean;
  dragY: number;          // -1 (bottom) .. +1 (top)
  committed: boolean;
  /** How far the held corner is rolled up (0 to 1). */
  peel: number;
  /** One of several leaves that run over while the book opens, on its own clock (seconds). */
  riffleTime: number | null;
}

/** A corner that lifts under the pointer, to show that the page can be turned. */
interface Peek {
  turn: ActiveTurn;
  isHeld: boolean;
}

export interface TurnAnimatorCallbacks {
  onSpreadCommitted: (newSpread: number) => void;
  onStaticPagesChanged: (leftPage: number, rightPage: number) => void;
  onRequestTexturesForLeaf: (leaf: DeformableLeaf, frontPage: number, backPage: number) => void;
  onTurnSettled: () => void;
  /** A leaf came down, on the other side or back where it was. */
  onLeafLanded: () => void;
}

const LEAF_POOL_SIZE = 5;
/** Leaves that run over while the book opens: how long each takes, and how far apart they start. */
const RIFFLE_TURN_S = 0.46;
const RIFFLE_GAP_S = 0.07;

export class TurnAnimator {
  public readonly group = new THREE.Group();
  private pool: DeformableLeaf[] = [];
  private activeTurns: ActiveTurn[] = [];
  private nextId = 1;
  private peek: Peek | null = null;

  private totalSpreads = 1;
  private committedSpread = 0; // Spread index after all committed in-flight turns finish
  private landedSpread = 0;    // Spread index currently settled on both stacks

  private callbacks: TurnAnimatorCallbacks;

  constructor(blankTex: THREE.Texture, callbacks: TurnAnimatorCallbacks) {
    this.callbacks = callbacks;
    for (let i = 0; i < LEAF_POOL_SIZE; i++) {
      const leaf = new DeformableLeaf(blankTex);
      this.pool.push(leaf);
      this.group.add(leaf.mesh);
    }
  }

  public getLeaves(): DeformableLeaf[] {
    return this.pool;
  }

  public getActiveCount(): number {
    return this.activeTurns.length;
  }

  public hasActiveTurns(): boolean {
    return this.activeTurns.length > 0;
  }

  public isDragging(): boolean {
    return this.activeTurns.some((t) => t.isDragging);
  }

  public getLogicalSpread(): number {
    return this.committedSpread;
  }

  public reset(totalSpreads: number, spreadIndex: number): void {
    this.dropPeek();
    for (const turn of this.activeTurns) {
      turn.leaf.mesh.visible = false;
    }
    this.activeTurns = [];
    this.totalSpreads = Math.max(1, totalSpreads);
    const clamped = Math.max(0, Math.min(this.totalSpreads - 1, spreadIndex));
    this.committedSpread = clamped;
    this.landedSpread = clamped;
    this.notifyStaticPages();
  }

  public setTotalSpreads(totalSpreads: number): void {
    this.totalSpreads = Math.max(1, totalSpreads);
    this.committedSpread = Math.max(0, Math.min(this.totalSpreads - 1, this.committedSpread));
    this.landedSpread = Math.max(0, Math.min(this.totalSpreads - 1, this.landedSpread));
  }

  private acquireLeaf(): DeformableLeaf | null {
    const busy = new Set(this.activeTurns.map((t) => t.leaf));
    if (this.peek) busy.add(this.peek.turn.leaf);
    for (const leaf of this.pool) {
      if (!busy.has(leaf)) return leaf;
    }
    return null;
  }

  private notifyStaticPages(): void {
    // Determine which static left/right pages should be visible underneath active turns
    let leftSpread = this.landedSpread;
    let rightSpread = this.landedSpread;

    for (const turn of this.peek ? [...this.activeTurns, this.peek.turn] : this.activeTurns) {
      if (turn.direction === 'next') {
        // Right stack has already revealed the destination right page
        rightSpread = Math.max(rightSpread, turn.toSpread);
      } else {
        // Left stack has already revealed the destination left page
        leftSpread = Math.min(leftSpread, turn.toSpread);
      }
    }

    this.callbacks.onStaticPagesChanged(leftSpread * 2, rightSpread * 2 + 1);
  }

  /** The leaf for a turn, lying still: the one whose corner is up already, or one from the pool. */
  private startTurn(direction: TurnDirection, dragY: number): ActiveTurn | null {
    const peek = this.peek;
    if (peek?.turn.direction === direction) {
      this.peek = null;
      return peek.turn;
    }
    this.dropPeek();
    const leaf = this.acquireLeaf();
    if (!leaf) return null;

    const fromSpread = this.committedSpread;
    const toSpread = direction === 'next' ? fromSpread + 1 : fromSpread - 1;
    const frontPage = direction === 'next' ? fromSpread * 2 + 1 : toSpread * 2 + 1;
    const backPage = direction === 'next' ? toSpread * 2 : fromSpread * 2;
    const rest = direction === 'next' ? 0 : 1;
    leaf.mesh.visible = true;
    this.callbacks.onRequestTexturesForLeaf(leaf, frontPage, backPage);
    return {
      id: this.nextId++,
      leaf,
      direction,
      frontPage,
      backPage,
      fromSpread,
      toSpread,
      progress: rest,
      targetProgress: rest,
      velocity: 0,
      isDragging: false,
      dragY: Math.max(-1, Math.min(1, dragY)),
      committed: false,
      peel: 0,
      riffleTime: null
    };
  }

  /** Lifts the outer corner of the page that `direction` would turn. */
  public liftCorner(direction: TurnDirection, isTop: boolean): boolean {
    if (this.activeTurns.length > 0) return false;
    const toSpread = this.committedSpread + (direction === 'next' ? 1 : -1);
    if (toSpread < 0 || toSpread >= this.totalSpreads) return false;
    const dragY = isTop ? 1 : -1;
    if (this.peek && (this.peek.turn.direction !== direction || this.peek.turn.dragY !== dragY)) this.dropPeek();
    if (!this.peek) {
      const turn = this.startTurn(direction, dragY);
      if (!turn) return false;
      this.peek = { turn, isHeld: true };
      this.notifyStaticPages();
    }
    this.peek.isHeld = true;
    return true;
  }

  /** Lets a lifted corner sink back. True if there is one. */
  public releaseCorner(): boolean {
    if (this.peek) this.peek.isHeld = false;
    return this.peek !== null;
  }

  /** Puts a lifted corner down at once. */
  public dropPeek(): void {
    if (!this.peek) return;
    this.peek.turn.leaf.mesh.visible = false;
    this.peek = null;
    this.notifyStaticPages();
  }

  /** The page on top of a side, when that is a leaf with a lifted corner. */
  public getPeekPage(side: 'left' | 'right'): number | null {
    if (!this.peek) return null;
    const { direction, frontPage, backPage } = this.peek.turn;
    if (side === 'right') return direction === 'next' ? frontPage : null;
    return direction === 'prev' ? backPage : null;
  }

  /** Runs leaves over from right to left, after `delay` seconds, as part of the book's opening. */
  public riffle(count: number, delay: number, front: THREE.Texture, back: THREE.Texture): void {
    this.finishAllImmediately();
    for (const [index, leaf] of this.pool.slice(0, count).entries()) {
      leaf.setTextures(front, back);
      this.activeTurns.push({
        id: this.nextId++,
        leaf,
        direction: 'next',
        frontPage: this.committedSpread * 2 + 1,
        backPage: this.committedSpread * 2,
        fromSpread: this.committedSpread,
        toSpread: this.committedSpread,
        progress: 0,
        targetProgress: 1,
        velocity: 0,
        isDragging: false,
        dragY: -0.3 - index * 0.1,
        committed: true,
        peel: 0,
        riffleTime: -delay - index * RIFFLE_GAP_S
      });
    }
  }

  public triggerTurn(direction: TurnDirection, dragY = -0.25): boolean {
    // Cancel if any active turn is going the opposite direction and still dragging
    if (this.isDragging()) return false;

    const targetSpread =
      direction === 'next' ? this.committedSpread + 1 : this.committedSpread - 1;
    if (targetSpread < 0 || targetSpread >= this.totalSpreads) {
      return false;
    }

    // If opposing turns are flying, fast-complete them so rapid reversal stays crisp
    const hasOpposite = this.activeTurns.some((t) => t.direction !== direction);
    if (hasOpposite) {
      this.finishAllImmediately();
    }

    const turn = this.startTurn(direction, dragY);
    if (!turn) return false;
    turn.progress = direction === 'next' ? Math.max(0.001, turn.progress) : Math.min(0.999, turn.progress);
    turn.targetProgress = direction === 'next' ? 1.0 : 0.0;
    turn.velocity = direction === 'next' ? 2.15 : -2.15;
    turn.committed = true;

    this.committedSpread = turn.toSpread;
    this.activeTurns.push(turn);
    this.notifyStaticPages();
    this.callbacks.onSpreadCommitted(this.committedSpread);
    return true;
  }

  public beginDrag(direction: TurnDirection, dragY: number): boolean {
    if (this.activeTurns.length > 0) {
      this.finishAllImmediately();
    }

    const targetSpread =
      direction === 'next' ? this.committedSpread + 1 : this.committedSpread - 1;
    if (targetSpread < 0 || targetSpread >= this.totalSpreads) {
      return false;
    }

    const turn = this.startTurn(direction, dragY);
    if (!turn) return false;
    turn.isDragging = true;
    this.activeTurns.push(turn);
    this.notifyStaticPages();
    return true;
  }

  public updateDrag(normalizedDelta: number, dragY: number): void {
    const turn = this.activeTurns.find((t) => t.isDragging);
    if (!turn) return;

    // normalizedDelta > 0 means dragging toward the target side
    const clamped = Math.max(0.002, Math.min(0.998, normalizedDelta));
    turn.progress = turn.direction === 'next' ? clamped : 1.0 - clamped;
    turn.dragY = Math.max(-1, Math.min(1, dragY));
  }

  public endDrag(velocityTowardTarget: number): void {
    const turn = this.activeTurns.find((t) => t.isDragging);
    if (!turn) return;

    turn.isDragging = false;
    const travelRatio = turn.direction === 'next' ? turn.progress : 1.0 - turn.progress;
    const shouldCommit = travelRatio > 0.34 || velocityTowardTarget > 0.55;

    if (shouldCommit) {
      turn.committed = true;
      turn.targetProgress = turn.direction === 'next' ? 1.0 : 0.0;
      const baseSpeed = Math.max(1.85, Math.min(4.2, Math.abs(velocityTowardTarget) + 1.85));
      turn.velocity = turn.direction === 'next' ? baseSpeed : -baseSpeed;
      this.committedSpread = turn.toSpread;
      this.callbacks.onSpreadCommitted(this.committedSpread);
    } else {
      turn.committed = false;
      turn.targetProgress = turn.direction === 'next' ? 0.0 : 1.0;
      turn.velocity = turn.direction === 'next' ? -2.2 : 2.2;
    }
  }

  public finishAllImmediately(): void {
    for (const turn of this.activeTurns) {
      turn.leaf.mesh.visible = false;
      if (turn.committed) {
        this.landedSpread = turn.toSpread;
      }
    }
    this.activeTurns = [];
    this.landedSpread = this.committedSpread;
    this.notifyStaticPages();
  }

  /** Advances all leaves (frame-rate independent dt). True while any of them is moving. */
  public step(
    dt: number,
    rightProfile: CurvePoint[],
    leftProfile: CurvePoint[],
    curvature: number
  ): boolean {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    const isPeeking = this.stepPeek(safeDt, rightProfile, leftProfile, curvature);
    if (this.activeTurns.length === 0) return isPeeking;

    const finished: ActiveTurn[] = [];

    for (let i = 0; i < this.activeTurns.length; i++) {
      const turn = this.activeTurns[i];

      if (turn.riffleTime !== null) {
        turn.riffleTime += safeDt;
        const share = Math.min(1, turn.riffleTime / RIFFLE_TURN_S);
        turn.leaf.mesh.visible = share > 0;
        if (share <= 0) continue;
        turn.progress = share * share * (3 - 2 * share);
        if (share === 1) {
          finished.push(turn);
          continue;
        }
      } else if (!turn.isDragging) {
        const diff = turn.targetProgress - turn.progress;
        // Critically damped spring + minimum speed floor so landing feels crisp and weighty
        const springAcc = diff * 34.0 - turn.velocity * 9.2;
        turn.velocity += springAcc * safeDt;
        const minSpeed = 0.55;
        if (Math.abs(turn.velocity) < minSpeed && Math.abs(diff) > 0.005) {
          turn.velocity = Math.sign(diff) * minSpeed;
        }
        turn.progress += turn.velocity * safeDt;
        if (!turn.committed) turn.peel *= Math.exp(-9 * safeDt);

        const reached =
          (turn.targetProgress >= 0.5 && turn.progress >= 0.997) ||
          (turn.targetProgress < 0.5 && turn.progress <= 0.003);
        if (reached) {
          turn.progress = turn.targetProgress;
          finished.push(turn);
          continue;
        }
      }

      const dirSign: 1 | -1 = turn.direction === 'next' ? 1 : -1;
      // Stack leaves cleanly in depth so multiple rapid turns never z-fight
      const layerOffset = (this.activeTurns.length - i) * 0.0045;
      // A corner that was up unrolls as the whole leaf lifts
      const travelled = turn.direction === 'next' ? turn.progress : 1 - turn.progress;
      turn.leaf.updateDeformation(
        turn.progress,
        rightProfile,
        leftProfile,
        curvature,
        dirSign,
        turn.dragY,
        layerOffset,
        turn.peel * Math.max(0, 1 - travelled / 0.25)
      );
    }

    if (finished.length > 0) {
      for (const done of finished) {
        done.leaf.mesh.visible = false;
        if (done.committed) {
          this.landedSpread = done.toSpread;
        }
      }
      this.activeTurns = this.activeTurns.filter((t) => !finished.includes(t));
      this.notifyStaticPages();
      this.callbacks.onLeafLanded();
      if (this.activeTurns.length === 0) {
        this.callbacks.onTurnSettled();
      }
    }

    return isPeeking || this.activeTurns.length > 0;
  }

  /** Raises or lowers the corner under the pointer. True while it moves. */
  private stepPeek(dt: number, rightProfile: CurvePoint[], leftProfile: CurvePoint[], curvature: number): boolean {
    const peek = this.peek;
    if (!peek) return false;
    const { turn, isHeld } = peek;
    const target = isHeld ? 1 : 0;
    turn.peel += (target - turn.peel) * (1 - Math.exp(-11 * dt));
    const isMoving = Math.abs(target - turn.peel) > 0.004;
    if (!isMoving && !isHeld) {
      this.dropPeek();
      return false;
    }
    turn.leaf.updateDeformation(
      turn.progress, rightProfile, leftProfile, curvature, turn.direction === 'next' ? 1 : -1, turn.dragY, 0.0045, turn.peel
    );
    return isMoving;
  }

  public dispose(): void {
    for (const leaf of this.pool) {
      leaf.dispose();
    }
    this.pool = [];
    this.activeTurns = [];
    this.peek = null;
  }
}
