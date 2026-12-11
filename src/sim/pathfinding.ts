import { MapDefinition, NAV_CELL_SIZE, clampToMap, getActiveMap } from './map';
import { BarbedWireState, BuildingState, Vec2, clamp } from './types';

export type NavMode = 'infantry' | 'vehicle' | 'retreat';

export class NavGrid {
  readonly map: MapDefinition;
  readonly cols: number;
  readonly rows: number;
  readonly cellSize = NAV_CELL_SIZE;
  readonly blocked: Uint8Array;
  readonly hardBlocked: Uint8Array;
  readonly wireBlocked: Uint8Array;
  readonly buildingBlocked: Uint8Array;
  readonly losBlocked: Uint8Array;

  constructor(map: MapDefinition = getActiveMap()) {
    this.map = map;
    this.cols = Math.floor(map.width / NAV_CELL_SIZE);
    this.rows = Math.floor(map.height / NAV_CELL_SIZE);
    const total = this.cols * this.rows;
    this.blocked = new Uint8Array(total);
    this.hardBlocked = new Uint8Array(total);
    this.wireBlocked = new Uint8Array(total);
    this.buildingBlocked = new Uint8Array(total);
    this.losBlocked = new Uint8Array(total);
    this.bakeStaticObstacles();
  }

  private bakeStaticObstacles(): void {
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const wx = (c + 0.5) * this.cellSize;
        const wz = (r + 0.5) * this.cellSize;
        const idx = r * this.cols + c;

        if (c === 0 || r === 0 || c === this.cols - 1 || r === this.rows - 1) {
          this.blocked[idx] = 1;
          this.hardBlocked[idx] = 1;
          continue;
        }

        for (const obs of this.map.obstacles) {
          const d = Math.hypot(wx - obs.pos.x, wz - obs.pos.z);
          if (d <= obs.radius + 1.5) {
            this.blocked[idx] = 1;
            this.hardBlocked[idx] = 1;
          }
          if (obs.blocksLos && d <= obs.radius + 0.3) {
            this.losBlocked[idx] = 1;
          }
        }

        for (const wall of this.map.coverWalls) {
          const abx = wall.b.x - wall.a.x;
          const abz = wall.b.z - wall.a.z;
          const lenSq = abx * abx + abz * abz;
          if (lenSq < 1e-4) continue;
          const t = clamp(((wx - wall.a.x) * abx + (wz - wall.a.z) * abz) / lenSq, 0, 1);
          const cx = wall.a.x + abx * t;
          const cz = wall.a.z + abz * t;
          if (Math.hypot(wx - cx, wz - cz) <= 1.8) {
            this.blocked[idx] = 1;
          }
        }
      }
    }
  }

  /**
   * Re-bakes dynamic barbed wire (blocks infantry ONLY; crushed by vehicles!)
   * and constructed buildings into the navigation layers.
   */
  rebuildDynamicLayers(buildings: BuildingState[], wires: BarbedWireState[]): void {
    this.wireBlocked.fill(0);
    this.buildingBlocked.fill(0);

    for (const b of buildings) {
      if (b.hp <= 0) continue;
      const rad = b.radius + 0.6;
      const minC = clamp(Math.floor((b.pos.x - rad) / this.cellSize), 1, this.cols - 2);
      const maxC = clamp(Math.floor((b.pos.x + rad) / this.cellSize), 1, this.cols - 2);
      const minR = clamp(Math.floor((b.pos.z - rad) / this.cellSize), 1, this.rows - 2);
      const maxR = clamp(Math.floor((b.pos.z + rad) / this.cellSize), 1, this.rows - 2);
      for (let r = minR; r <= maxR; r++) {
        const wz = (r + 0.5) * this.cellSize;
        for (let c = minC; c <= maxC; c++) {
          const wx = (c + 0.5) * this.cellSize;
          if (Math.hypot(wx - b.pos.x, wz - b.pos.z) <= rad) {
            this.buildingBlocked[r * this.cols + c] = 1;
          }
        }
      }
    }

    for (const w of wires) {
      if (!w.active || !w.built) continue;
      const minX = Math.min(w.a.x, w.b.x) - 2.5;
      const maxX = Math.max(w.a.x, w.b.x) + 2.5;
      const minZ = Math.min(w.a.z, w.b.z) - 2.5;
      const maxZ = Math.max(w.a.z, w.b.z) + 2.5;
      const minC = clamp(Math.floor(minX / this.cellSize), 1, this.cols - 2);
      const maxC = clamp(Math.floor(maxX / this.cellSize), 1, this.cols - 2);
      const minR = clamp(Math.floor(minZ / this.cellSize), 1, this.rows - 2);
      const maxR = clamp(Math.floor(maxZ / this.cellSize), 1, this.rows - 2);
      const abx = w.b.x - w.a.x;
      const abz = w.b.z - w.a.z;
      const lenSq = abx * abx + abz * abz;
      if (lenSq < 1e-4) continue;

      for (let r = minR; r <= maxR; r++) {
        const wz = (r + 0.5) * this.cellSize;
        for (let c = minC; c <= maxC; c++) {
          const wx = (c + 0.5) * this.cellSize;
          const t = clamp(((wx - w.a.x) * abx + (wz - w.a.z) * abz) / lenSq, 0, 1);
          const cx = w.a.x + abx * t;
          const cz = w.a.z + abz * t;
          if (Math.hypot(wx - cx, wz - cz) <= 2.1) {
            this.wireBlocked[r * this.cols + c] = 1;
          }
        }
      }
    }
  }

  worldToCell(pos: Vec2): { c: number; r: number } {
    return {
      c: clamp(Math.floor(pos.x / this.cellSize), 0, this.cols - 1),
      r: clamp(Math.floor(pos.z / this.cellSize), 0, this.rows - 1),
    };
  }

  cellToWorld(c: number, r: number): Vec2 {
    return {
      x: (c + 0.5) * this.cellSize,
      z: (r + 0.5) * this.cellSize,
    };
  }

  isCellWalkable(c: number, r: number, mode: NavMode = 'infantry'): boolean {
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return false;
    const idx = r * this.cols + c;
    if (this.hardBlocked[idx] === 1 || this.buildingBlocked[idx] === 1) return false;
    if (mode === 'retreat') return true;
    if (mode === 'vehicle') return this.blocked[idx] === 0; // ignores wireBlocked so vehicles crush wire!
    return this.blocked[idx] === 0 && this.wireBlocked[idx] === 0;
  }

  isWorldWalkable(pos: Vec2, mode: NavMode = 'infantry'): boolean {
    if (pos.x < 3 || pos.z < 3 || pos.x > this.map.width - 3 || pos.z > this.map.height - 3) {
      return false;
    }
    const { c, r } = this.worldToCell(pos);
    return this.isCellWalkable(c, r, mode);
  }

  findNearestWalkableCell(c0: number, r0: number, mode: NavMode = 'infantry'): { c: number; r: number } {
    if (this.isCellWalkable(c0, r0, mode)) return { c: c0, r: r0 };
    for (let rad = 1; rad <= 14; rad++) {
      for (let dr = -rad; dr <= rad; dr++) {
        for (let dc = -rad; dc <= rad; dc++) {
          if (Math.abs(dr) !== rad && Math.abs(dc) !== rad) continue;
          const c = c0 + dc;
          const r = r0 + dr;
          if (this.isCellWalkable(c, r, mode)) {
            return { c, r };
          }
        }
      }
    }
    return { c: clamp(c0, 1, this.cols - 2), r: clamp(r0, 1, this.rows - 2) };
  }

  findNearestWalkablePos(pos: Vec2, mode: NavMode = 'infantry'): Vec2 {
    const clamped = clampToMap(pos, 3.5, this.map);
    if (this.isWorldWalkable(clamped, mode)) return clamped;
    const { c, r } = this.worldToCell(clamped);
    const nearest = this.findNearestWalkableCell(c, r, mode);
    return this.cellToWorld(nearest.c, nearest.r);
  }

  hasClearWalkLine(a: Vec2, b: Vec2, mode: NavMode = 'infantry'): boolean {
    const d = Math.hypot(b.x - a.x, b.z - a.z);
    const steps = Math.max(2, Math.ceil(d / (this.cellSize * 0.45)));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const wx = a.x + (b.x - a.x) * t;
      const wz = a.z + (b.z - a.z) * t;
      const { c, r } = this.worldToCell({ x: wx, z: wz });
      if (!this.isCellWalkable(c, r, mode)) return false;
    }
    return true;
  }

  findPath(startPos: Vec2, goalPos: Vec2, mode: NavMode = 'infantry'): Vec2[] {
    const goal = this.findNearestWalkablePos(goalPos, mode);
    if (this.hasClearWalkLine(startPos, goal, mode)) {
      return [goal];
    }

    const startRaw = this.worldToCell(startPos);
    const start = this.findNearestWalkableCell(startRaw.c, startRaw.r, mode);
    const endRaw = this.worldToCell(goal);
    const end = this.findNearestWalkableCell(endRaw.c, endRaw.r, mode);

    const total = this.cols * this.rows;
    const gScore = new Float32Array(total);
    gScore.fill(1e9);
    const cameFrom = new Int32Array(total);
    cameFrom.fill(-1);
    const closed = new Uint8Array(total);

    const startIdx = start.r * this.cols + start.c;
    const endIdx = end.r * this.cols + end.c;
    gScore[startIdx] = 0;

    const heapIdx: number[] = [startIdx];
    const heapF: number[] = [Math.hypot(end.c - start.c, end.r - start.r)];

    const pushHeap = (idx: number, f: number) => {
      heapIdx.push(idx);
      heapF.push(f);
      let i = heapIdx.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heapF[p] <= heapF[i]) break;
        [heapIdx[p], heapIdx[i]] = [heapIdx[i], heapIdx[p]];
        [heapF[p], heapF[i]] = [heapF[i], heapF[p]];
        i = p;
      }
    };

    const popHeap = (): number => {
      const top = heapIdx[0];
      const lastIdx = heapIdx.pop()!;
      const lastF = heapF.pop()!;
      if (heapIdx.length > 0) {
        heapIdx[0] = lastIdx;
        heapF[0] = lastF;
        let i = 0;
        const n = heapIdx.length;
        while (true) {
          const l = i * 2 + 1;
          const r = l + 1;
          let smallest = i;
          if (l < n && heapF[l] < heapF[smallest]) smallest = l;
          if (r < n && heapF[r] < heapF[smallest]) smallest = r;
          if (smallest === i) break;
          [heapIdx[i], heapIdx[smallest]] = [heapIdx[smallest], heapIdx[i]];
          [heapF[i], heapF[smallest]] = [heapF[smallest], heapF[i]];
          i = smallest;
        }
      }
      return top;
    };

    const dirs = [
      [1, 0, 1],
      [-1, 0, 1],
      [0, 1, 1],
      [0, -1, 1],
      [1, 1, Math.SQRT2],
      [-1, 1, Math.SQRT2],
      [1, -1, Math.SQRT2],
      [-1, -1, Math.SQRT2],
    ];

    let found = false;
    while (heapIdx.length > 0) {
      const current = popHeap();
      if (current === endIdx) {
        found = true;
        break;
      }
      if (closed[current]) continue;
      closed[current] = 1;

      const cc = current % this.cols;
      const cr = (current - cc) / this.cols;

      for (const [dc, dr, cost] of dirs) {
        const nc = cc + dc;
        const nr = cr + dr;
        if (!this.isCellWalkable(nc, nr, mode)) continue;
        if (dc !== 0 && dr !== 0) {
          if (
            !this.isCellWalkable(cc + dc, cr, mode) ||
            !this.isCellWalkable(cc, cr + dr, mode)
          ) {
            continue;
          }
        }

        const nIdx = nr * this.cols + nc;
        if (closed[nIdx]) continue;

        const tentativeG = gScore[current] + cost;
        if (tentativeG < gScore[nIdx]) {
          cameFrom[nIdx] = current;
          gScore[nIdx] = tentativeG;
          pushHeap(nIdx, tentativeG + Math.hypot(end.c - nc, end.r - nr));
        }
      }
    }

    if (!found) {
      return [goal];
    }

    const rawPoints: Vec2[] = [];
    let cur = endIdx;
    while (cur !== -1 && cur !== startIdx) {
      const c = cur % this.cols;
      const r = (cur - c) / this.cols;
      rawPoints.push(this.cellToWorld(c, r));
      cur = cameFrom[cur];
    }
    rawPoints.reverse();
    if (rawPoints.length > 0) {
      rawPoints[rawPoints.length - 1] = goal;
    } else {
      return [goal];
    }

    const smoothed: Vec2[] = [];
    let anchor = startPos;
    let i = 0;
    while (i < rawPoints.length) {
      let furthest = i;
      for (let j = rawPoints.length - 1; j > i; j--) {
        if (this.hasClearWalkLine(anchor, rawPoints[j], mode)) {
          furthest = j;
          break;
        }
      }
      smoothed.push(rawPoints[furthest]);
      anchor = rawPoints[furthest];
      i = furthest + 1;
    }

    return smoothed;
  }
}
