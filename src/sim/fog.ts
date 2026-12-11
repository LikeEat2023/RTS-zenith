import { getBuildingDef, getUnitDef } from './factions';
import { MapDefinition, NAV_CELL_SIZE, getActiveMap } from './map';
import { NavGrid } from './pathfinding';
import {
  ActiveHazardZone,
  AllianceId,
  BuildingState,
  FactionId,
  PlayerState,
  SeismicPing,
  SquadState,
  StrategicPointState,
  TeamId,
  TunnelLink,
  UpgradeId,
  Vec2,
  clamp,
  distSq,
} from './types';

export const FOG_UNEXPLORED = 0;
export const FOG_EXPLORED = 1;
export const FOG_VISIBLE = 2;

export interface PulseReveal {
  team: TeamId;
  pos: Vec2;
  radius: number;
  remainingTime: number;
}

const RAY_COUNT = 240;
const RAY_COS = new Float32Array(RAY_COUNT);
const RAY_SIN = new Float32Array(RAY_COUNT);
for (let i = 0; i < RAY_COUNT; i++) {
  const ang = (i / RAY_COUNT) * Math.PI * 2;
  RAY_COS[i] = Math.cos(ang);
  RAY_SIN[i] = Math.sin(ang);
}

export class FogOfWar {
  readonly cols: number;
  readonly rows: number;
  readonly cellSize = NAV_CELL_SIZE;
  readonly grids: Uint8Array[];
  readonly pulseReveals: PulseReveal[] = [];
  readonly seismicPings: SeismicPing[] = [];
  private uniqueGrids: Uint8Array[] = [];
  private alliances: [AllianceId, AllianceId, AllianceId, AllianceId] = [1, 2, 3, 4];
  private activeIds: TeamId[] = [0, 1];
  private nextPingId = 1;
  private seismicCooldownBySquad = new Map<number, number>();

  constructor(map: MapDefinition = getActiveMap(), players?: PlayerState[]) {
    this.cols = Math.floor(map.width / NAV_CELL_SIZE);
    this.rows = Math.floor(map.height / NAV_CELL_SIZE);
    const total = this.cols * this.rows;

    const allianceGridMap = new Map<AllianceId, Uint8Array>();
    const gridList: Uint8Array[] = [
      new Uint8Array(total),
      new Uint8Array(total),
      new Uint8Array(total),
      new Uint8Array(total),
    ];

    if (players && players.length > 0) {
      this.activeIds = players.map((p) => p.id);
      for (const p of players) {
        this.alliances[p.id] = p.alliance;
        let g = allianceGridMap.get(p.alliance);
        if (!g) {
          g = new Uint8Array(total);
          allianceGridMap.set(p.alliance, g);
        }
        gridList[p.id] = g;
      }
      this.uniqueGrids = Array.from(allianceGridMap.values());
    } else {
      this.uniqueGrids = [gridList[0], gridList[1]];
    }

    this.grids = gridList;
  }

  isAllied(a: TeamId, b: TeamId): boolean {
    return a === b || this.alliances[a] === this.alliances[b];
  }

  addPulseReveal(team: TeamId, pos: Vec2, radius: number, duration: number): void {
    this.pulseReveals.push({ team, pos: { ...pos }, radius, remainingTime: duration });
  }

  private lastSquads: SquadState[] = [];
  private upgradesRef: [Set<UpgradeId>, Set<UpgradeId>, Set<UpgradeId>, Set<UpgradeId>] | null = null;

  setUpgradesRef(upgrades: [Set<UpgradeId>, Set<UpgradeId>, Set<UpgradeId>, Set<UpgradeId>]): void {
    this.upgradesRef = upgrades;
  }

  isSquadCloaked(squad: SquadState): boolean {
    if (squad.inCombatTimer > 0 || squad.isMoving || squad.isRetreating) return false;
    if (squad.underground !== null || squad.embarkedInSquadId !== null) return false;
    if (!getUnitDef(squad.defId).opticalCamo) return false;
    return Boolean(this.upgradesRef?.[squad.team]?.has('xis_optical_camo'));
  }

  update(
    dt: number,
    nav: NavGrid,
    buildings: BuildingState[],
    squads: SquadState[],
    points: StrategicPointState[],
    tunnels: TunnelLink[],
    hazards: ActiveHazardZone[]
  ): void {
    this.lastSquads = squads;
    for (let i = this.pulseReveals.length - 1; i >= 0; i--) {
      this.pulseReveals[i].remainingTime -= dt;
      if (this.pulseReveals[i].remainingTime <= 0) {
        this.pulseReveals.splice(i, 1);
      }
    }

    for (let i = this.seismicPings.length - 1; i >= 0; i--) {
      this.seismicPings[i].age += dt;
      if (this.seismicPings[i].age >= this.seismicPings[i].maxAge) {
        this.seismicPings.splice(i, 1);
      }
    }
    for (const [id, cd] of this.seismicCooldownBySquad) {
      if (cd - dt <= 0) this.seismicCooldownBySquad.delete(id);
      else this.seismicCooldownBySquad.set(id, cd - dt);
    }

    // Pass 1: Decay previous VISIBLE -> EXPLORED ONCE per unique alliance grid!
    for (const uGrid of this.uniqueGrids) {
      for (let i = 0; i < uGrid.length; i++) {
        if (uGrid[i] === FOG_VISIBLE) uGrid[i] = FOG_EXPLORED;
      }
    }

    // Pass 2: Accumulate vision from all active players into their alliance's shared grid
    for (const team of this.activeIds) {
      const grid = this.grids[team];
      const hq = buildings.find((b) => b.team === team && b.kind === 'hq');
      const teamFaction = hq?.faction ?? 'felswand';

      for (const b of buildings) {
        if (b.team !== team || b.hp <= 0) continue;
        const bDef = getBuildingDef(b.faction, b.kind);
        const range = b.built ? bDef.visionRange : 22;
        this.revealCircle(grid, nav, b.pos, range, team, teamFaction, hazards, b.kind === 'hq' || b.kind === 'pillbox');
      }

      for (const sp of points) {
        if (sp.owner === team) {
          this.revealCircle(grid, nav, sp.pos, 32, team, teamFaction, hazards, false);
        }
      }

      for (const t of tunnels) {
        if (t.active && t.team === team) {
          this.revealCircle(grid, nav, t.entryPos, 24, team, teamFaction, hazards, false);
          this.revealCircle(grid, nav, t.exitPos, 24, team, teamFaction, hazards, false);
        }
      }

      for (const sq of squads) {
        if (sq.team !== team || sq.underground || sq.embarkedInSquadId !== null) continue;
        if (!sq.soldiers.some((s) => s.alive)) continue;
        const def = getUnitDef(sq.defId);
        this.revealCircle(grid, nav, sq.pos, def.visionRange, team, sq.faction, hazards, true);
      }

      for (const pulse of this.pulseReveals) {
        if (pulse.team === team) {
          this.revealCircle(grid, nav, pulse.pos, pulse.radius, team, teamFaction, hazards, false);
        }
      }
    }

    // Felswand Seismic Sense: detects moving/fighting enemies beyond 70m sight
    for (const sensor of squads) {
      if (sensor.underground || sensor.embarkedInSquadId !== null) continue;
      const sensorDef = getUnitDef(sensor.defId);
      if (sensorDef.seismicRange <= 0) continue;
      if (!sensor.soldiers.some((s) => s.alive)) continue;

      const rangeSq = sensorDef.seismicRange * sensorDef.seismicRange;

      for (const target of squads) {
        if (this.isAllied(sensor.team, target.team) || target.underground || target.embarkedInSquadId !== null)
          continue;
        if (!target.soldiers.some((s) => s.alive)) continue;
        if (!target.isMoving && target.inCombatTimer <= 0) continue;
        if (this.isSquadVisibleTo(target, sensor.team)) continue;

        if (distSq(sensor.pos, target.pos) <= rangeSq) {
          const pingKey = target.id * 4 + sensor.team;
          if (!this.seismicCooldownBySquad.has(pingKey)) {
            this.seismicCooldownBySquad.set(pingKey, 1.35);
            this.seismicPings.push({
              id: this.nextPingId++,
              team: sensor.team,
              pos: { x: target.pos.x, z: target.pos.z },
              age: 0,
              maxAge: 2.0,
              intensity: target.isMoving ? 1.0 : 0.7,
            });
          }
        }
      }
    }
  }

  private revealCircle(
    grid: Uint8Array,
    nav: NavGrid,
    origin: Vec2,
    range: number,
    team: TeamId,
    faction: FactionId,
    hazards: ActiveHazardZone[],
    useLos: boolean
  ): void {
    const { c: oc, r: or } = nav.worldToCell(origin);

    if (!useLos) {
      const cellRadius = Math.ceil(range / this.cellSize);
      const rangeSq = range * range;
      const minR = clamp(or - cellRadius, 0, this.rows - 1);
      const maxR = clamp(or + cellRadius, 0, this.rows - 1);
      const minC = clamp(oc - cellRadius, 0, this.cols - 1);
      const maxC = clamp(oc + cellRadius, 0, this.cols - 1);

      for (let r = minR; r <= maxR; r++) {
        const dz = (r + 0.5) * this.cellSize - origin.z;
        for (let c = minC; c <= maxC; c++) {
          const dx = (c + 0.5) * this.cellSize - origin.x;
          if (dx * dx + dz * dz <= rangeSq) {
            grid[r * this.cols + c] = FOG_VISIBLE;
          }
        }
      }
      return;
    }

    const blockingSmoke = hazards.filter(
      (g) => g.blocksLos && (g.kind === 'white_phosphorus' || (!this.isAllied(g.team, team) && faction !== 'vesp'))
    );
    const stepWorld = this.cellSize * 0.65;
    const maxSteps = Math.ceil(range / stepWorld);
    grid[or * this.cols + oc] = FOG_VISIBLE;

    for (let ray = 0; ray < RAY_COUNT; ray++) {
      const dx = RAY_COS[ray] * stepWorld;
      const dz = RAY_SIN[ray] * stepWorld;
      let wx = origin.x;
      let wz = origin.z;

      for (let s = 1; s <= maxSteps; s++) {
        wx += dx;
        wz += dz;
        const c = Math.floor(wx / this.cellSize);
        const r = Math.floor(wz / this.cellSize);
        if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) break;

        const idx = r * this.cols + c;
        grid[idx] = FOG_VISIBLE;

        if (nav.losBlocked[idx] === 1) break;

        if (blockingSmoke.length > 0) {
          let blocked = false;
          for (let g = 0; g < blockingSmoke.length; g++) {
            const hz = blockingSmoke[g];
            const gx = wx - hz.pos.x;
            const gz = wz - hz.pos.z;
            if (gx * gx + gz * gz < hz.radius * hz.radius * 0.72) {
              blocked = true;
              break;
            }
          }
          if (blocked) break;
        }
      }
    }
  }

  getCellState(team: TeamId, c: number, r: number): number {
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return FOG_UNEXPLORED;
    return this.grids[team][r * this.cols + c];
  }

  isPosVisible(team: TeamId, pos: Vec2): boolean {
    const c = clamp(Math.floor(pos.x / this.cellSize), 0, this.cols - 1);
    const r = clamp(Math.floor(pos.z / this.cellSize), 0, this.rows - 1);
    return this.grids[team][r * this.cols + c] === FOG_VISIBLE;
  }

  isPosExplored(team: TeamId, pos: Vec2): boolean {
    const c = clamp(Math.floor(pos.x / this.cellSize), 0, this.cols - 1);
    const r = clamp(Math.floor(pos.z / this.cellSize), 0, this.rows - 1);
    return this.grids[team][r * this.cols + c] >= FOG_EXPLORED;
  }

  isSquadVisibleTo(squad: SquadState, viewerTeam: TeamId): boolean {
    if (squad.embarkedInSquadId !== null) return false;
    if (this.isAllied(squad.team, viewerTeam)) return true;
    if (squad.underground !== null) return false;
    if (squad.status.revealedTimer > 0) return true;
    if (!this.isPosVisible(viewerTeam, squad.pos)) return false;
    // Xiscar optical camo (Arsenal upgrade): invisible while stationary & out of combat, detected only at close range
    if (this.isSquadCloaked(squad)) {
      const r2 = 16 * 16;
      for (const s of this.lastSquads) {
        if (!this.isAllied(s.team, viewerTeam) || s.underground || s.embarkedInSquadId !== null) continue;
        if (!s.soldiers.some((m) => m.alive)) continue;
        if (distSq(s.pos, squad.pos) <= r2) return true;
      }
      return false;
    }
    return true;
  }
}
