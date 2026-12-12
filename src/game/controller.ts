import { TacticalAudio } from '../render/audio';
import {
  AbilityPreviewState,
  CoverPreviewState,
  GameRenderer,
  PlacementPreviewState,
} from '../render/renderer';
import { getNearbyCoverPreview } from '../sim/cover';
import { AbilityResult } from '../sim/abilities';
import { AIR_CONFIG, ECONOMY_CONFIG, getBuildingDef, getUnitDef, getUpgradeDef } from '../sim/factions';
import { hasLineOfFire } from '../sim/map';
import { GameSimulation } from '../sim/simulation';
import { BuildingKind, BuildingState, GameCommand, SquadState, TeamId, Vec2, angleBetween, clamp, dist } from '../sim/types';

export type TargetMode =
  | { kind: 'none' }
  | { kind: 'attack_move' }
  | { kind: 'melee_charge' }
  | { kind: 'ability'; squadId: number }
  | { kind: 'build_structure'; squadId: number; buildingKind: BuildingKind }
  | { kind: 'build_wire'; squadId: number }
  | { kind: 'cut_wire' }
  | { kind: 'phosphorus' }
  // Xiscars: apoyo aéreo
  | { kind: 'vtol_drop' }
  | { kind: 'uav_drop' }
  | { kind: 'kamikaze' }
  | { kind: 'cas' };

export interface ControllerCallbacks {
  onStatusMessage: (msg: string, severity?: 'info' | 'warning' | 'danger') => void;
  onTogglePause: () => void;
  onDispatchCommand?: (cmd: GameCommand) => AbilityResult;
}

export class RTSController {
  selectedSquadIds = new Set<number>();
  selectedBuildingId: number | null = null;
  targetMode: TargetMode = { kind: 'none' };
  lastAlertPos: Vec2 | null = null;

  private controlGroups = new Map<number, number[]>();
  private lastGroupRecallNum = -1;
  private lastGroupRecallTime = 0;

  private keys = new Set<string>();
  private isDraggingBox = false;
  private dragStart = { x: 0, y: 0 };
  private dragCurrent = { x: 0, y: 0 };
  private isPanning = false;
  private panLast = { x: 0, y: 0 };
  private placingOrigin: Vec2 | null = null;
  private placementFacing: number | null = null;
  private mouseWorld: Vec2 | null = null;
  private lastClickTime = 0;
  private lastClickedSquadId: number | null = null;

  private sim: GameSimulation | null = null;
  private renderer: GameRenderer;
  private audio: TacticalAudio;
  private selectionBoxEl: HTMLElement;
  private callbacks: ControllerCallbacks;

  constructor(
    renderer: GameRenderer,
    audio: TacticalAudio,
    selectionBoxEl: HTMLElement,
    callbacks: ControllerCallbacks
  ) {
    this.renderer = renderer;
    this.audio = audio;
    this.selectionBoxEl = selectionBoxEl;
    this.callbacks = callbacks;

    this.bindEvents();
  }

  private me(): TeamId {
    return this.sim?.localPlayerId ?? 0;
  }

  private dispatchCmd(cmd: GameCommand): AbilityResult {
    if (!this.sim) return { ok: false };
    return this.callbacks.onDispatchCommand ? this.callbacks.onDispatchCommand(cmd) : this.dispatchCmd(cmd);
  }

  attachSimulation(sim: GameSimulation | null): void {
    this.sim = sim;
    this.selectedSquadIds.clear();
    this.selectedBuildingId = null;
    this.targetMode = { kind: 'none' };
    this.placingOrigin = null;
    this.placementFacing = null;
    this.controlGroups.clear();
    this.lastAlertPos = null;

    if (sim) {
      const me = sim.localPlayerId;
      for (const sq of sim.squads) {
        if (sq.team === me) this.selectedSquadIds.add(sq.id);
      }
    }
  }

  getSelectedBuilding(): BuildingState | null {
    if (!this.sim || this.selectedBuildingId === null) return null;
    const b = this.sim.getBuilding(this.selectedBuildingId);
    if (!b || b.team !== this.sim.localPlayerId || b.hp <= 0) {
      this.selectedBuildingId = null;
      return null;
    }
    return b;
  }

  getSelectedSquads(): SquadState[] {
    if (!this.sim) return [];
    const me = this.sim.localPlayerId;
    const out: SquadState[] = [];
    for (const id of this.selectedSquadIds) {
      const sq = this.sim.getSquad(id);
      if (sq && sq.team === me && sq.embarkedInSquadId === null && sq.soldiers.some((s) => s.alive)) {
        out.push(sq);
      } else {
        this.selectedSquadIds.delete(id);
      }
    }
    return out;
  }

  getSquadGroupMap(): Map<number, number> {
    const map = new Map<number, number>();
    for (const [grpNum, ids] of this.controlGroups) {
      for (const id of ids) {
        if (!map.has(id)) map.set(id, grpNum);
      }
    }
    return map;
  }

  bindControlGroup(num: number): void {
    if (!this.sim || num < 1 || num > 9) return;
    const ids = this.getSelectedSquads().map((s) => s.id);
    if (ids.length === 0) {
      this.controlGroups.delete(num);
      return;
    }
    const idSet = new Set(ids);
    for (const [k, existing] of this.controlGroups) {
      if (k === num) continue;
      const filtered = existing.filter((id) => !idSet.has(id));
      if (filtered.length === 0) this.controlGroups.delete(k);
      else this.controlGroups.set(k, filtered);
    }
    this.controlGroups.set(num, ids);
    this.audio.playClick(640);
    this.callbacks.onStatusMessage(
      `Grupo ${num} asignado (${ids.length} escuadra${ids.length > 1 ? 's' : ''}).`,
      'info'
    );
  }

  selectSquadGroup(ids: number[], focusCamera = false): void {
    if (!this.sim) return;
    const me = this.sim.localPlayerId;
    const aliveIds = ids.filter((id) => {
      const sq = this.sim!.getSquad(id);
      return sq && sq.team === me && sq.embarkedInSquadId === null && sq.soldiers.some((s) => s.alive);
    });
    if (aliveIds.length === 0) return;
    this.selectedSquadIds.clear();
    this.selectedBuildingId = null;
    this.targetMode = { kind: 'none' };
    for (const id of aliveIds) this.selectedSquadIds.add(id);
    if (focusCamera) {
      const first = this.sim.getSquad(aliveIds[0]);
      if (first) this.focusPosition(first.pos);
    }
    this.audio.playClick(540);
  }

  recallControlGroup(num: number): void {
    if (!this.sim) return;
    const me = this.sim.localPlayerId;
    const grp = this.controlGroups.get(num);
    if (!grp || grp.length === 0) return;

    const aliveIds = grp.filter((id) => {
      const sq = this.sim!.getSquad(id);
      return sq && sq.team === me && sq.embarkedInSquadId === null && sq.soldiers.some((s) => s.alive);
    });
    this.controlGroups.set(num, aliveIds);
    if (aliveIds.length === 0) return;

    this.selectedSquadIds.clear();
    this.selectedBuildingId = null;
    this.targetMode = { kind: 'none' };
    for (const id of aliveIds) this.selectedSquadIds.add(id);

    const now = performance.now();
    if (this.lastGroupRecallNum === num && now - this.lastGroupRecallTime < 380) {
      const first = this.sim.getSquad(aliveIds[0]);
      if (first) this.focusPosition(first.pos);
    }
    this.lastGroupRecallNum = num;
    this.lastGroupRecallTime = now;
    this.audio.playClick(540);
  }

  selectBuildingByKind(kind: BuildingKind, focusCamera = false): void {
    if (!this.sim) return;
    const me = this.sim.localPlayerId;
    const b = this.sim.getBuildingByKind(me, kind, false);
    if (!b) {
      const bDef = getBuildingDef(this.sim.getTeamFaction(me), kind);
      this.callbacks.onStatusMessage(
        `Aún no construiste ${bDef.name} (${bDef.hotkey ?? ''}). Seleccioná tus Zapadores para construirlo.`,
        'warning'
      );
      return;
    }
    this.selectedSquadIds.clear();
    this.selectedBuildingId = b.id;
    this.targetMode = { kind: 'none' };
    if (focusCamera) this.focusPosition(b.pos);
    this.audio.playClick(480);
  }

  selectHQ(focusCamera = false): void {
    this.selectBuildingByKind('hq', focusCamera);
  }

  selectBuildingById(buildingId: number, focusCamera = false): void {
    if (!this.sim) return;
    const b = this.sim.getBuilding(buildingId);
    if (!b || b.team !== this.sim.localPlayerId) return;
    this.selectedSquadIds.clear();
    this.selectedBuildingId = b.id;
    this.targetMode = { kind: 'none' };
    if (focusCamera) this.focusPosition(b.pos);
    this.audio.playClick(480);
  }

  getAbilityPreview(): AbilityPreviewState | null {
    if (!this.sim || !this.mouseWorld) return null;

    if (this.targetMode.kind === 'phosphorus') {
      return {
        origin: this.mouseWorld,
        target: this.mouseWorld,
        range: 0,
        aoeRadius: ECONOMY_CONFIG.phosphorusRadius,
        valid: true,
        isTunnelOrDrill: false,
        isPhosphorus: true,
      };
    }

    if (this.targetMode.kind === 'cas') {
      const center = this.placingOrigin ?? this.mouseWorld;
      const dragDist = this.placingOrigin ? dist(this.placingOrigin, this.mouseWorld) : 0;
      const facing =
        this.placingOrigin && dragDist > 1.8
          ? angleBetween(this.placingOrigin, this.mouseWorld)
          : (this.placementFacing ?? this.getDefaultCasFacing(center));
      return {
        origin: center,
        target: center,
        range: 0,
        aoeRadius: 0,
        valid: true,
        isTunnelOrDrill: false,
        isPhosphorus: false,
        casRect: {
          length: AIR_CONFIG.cas.strafeStartDist + AIR_CONFIG.cas.strafeEndDist,
          width: 14,
          facing,
        },
      };
    }

    const airRadius =
      this.targetMode.kind === 'kamikaze'
        ? AIR_CONFIG.kamikaze.blastRadius
        : this.targetMode.kind === 'vtol_drop' || this.targetMode.kind === 'uav_drop'
          ? 6
          : 0;
    if (airRadius > 0) {
      return {
        origin: this.mouseWorld,
        target: this.mouseWorld,
        range: 0,
        aoeRadius: airRadius,
        valid: true,
        isTunnelOrDrill: false,
        isPhosphorus: false,
      };
    }

    if (this.targetMode.kind !== 'ability') return null;
    const sq = this.sim.getSquad(this.targetMode.squadId);
    if (!sq) return null;
    const def = getUnitDef(sq.defId);
    const ab = def.ability;
    if (!ab) return null;
    const d = dist(sq.pos, this.mouseWorld);

    let valid = d <= ab.range;
    if (ab.id === 'cavar_tunel') {
      valid =
        valid &&
        d >= ECONOMY_CONFIG.tunnelMinRange &&
        this.sim.nav.isWorldWalkable(this.mouseWorld, 'infantry');
    } else if (ab.id === 'transporte_subterraneo') {
      valid =
        valid &&
        d >= 10 &&
        this.sim.nav.isWorldWalkable(this.mouseWorld, 'vehicle');
    } else if (ab.id === 'disparo_perforante' || ab.id === 'salva_emboscada') {
      valid = valid && hasLineOfFire(sq.pos, this.mouseWorld, this.sim.map);
    }

    return {
      origin: sq.pos,
      target: this.mouseWorld,
      range: ab.range,
      aoeRadius: ab.radius,
      valid,
      isTunnelOrDrill: ab.id === 'cavar_tunel' || ab.id === 'transporte_subterraneo',
    };
  }

  private getDefaultPlacementFacing(pos: Vec2): number {
    if (!this.sim) return 0;
    if (this.targetMode.kind === 'build_wire') {
      const builder = this.sim.getSquad(this.targetMode.squadId);
      return builder ? Math.atan2(pos.z - builder.pos.z, pos.x - builder.pos.x) + Math.PI / 2 : 0;
    }
    return angleBetween(pos, this.sim.getNearestEnemyPos(this.me(), pos));
  }

  private getDefaultCasFacing(targetPos: Vec2): number {
    if (!this.sim) return 0;
    const hq = this.sim.getHQ(this.me());
    if (!hq || dist(hq.pos, targetPos) < 8) {
      const fwd = this.sim.getForwardDirFromHq(this.me());
      return Math.atan2(fwd.x, fwd.z);
    }
    return Math.atan2(targetPos.x - hq.pos.x, targetPos.z - hq.pos.z);
  }

  private rotatePlacementBy(deltaRad: number): void {
    if (!this.sim) return;
    if (
      this.targetMode.kind !== 'build_structure' &&
      this.targetMode.kind !== 'build_wire' &&
      this.targetMode.kind !== 'cas'
    ) {
      return;
    }
    const refPos = this.placingOrigin ?? this.mouseWorld ?? this.sim.getMapCenter();
    const base =
      this.placementFacing ??
      (this.targetMode.kind === 'cas'
        ? this.getDefaultCasFacing(refPos)
        : this.getDefaultPlacementFacing(refPos));
    if (this.targetMode.kind === 'build_wire') {
      this.placementFacing = base - deltaRad;
    } else {
      this.placementFacing = base + deltaRad;
    }
  }

  getPlacementPreview(): PlacementPreviewState | null {
    if (!this.sim || !this.mouseWorld) return null;

    if (this.targetMode.kind === 'build_structure') {
      const builder = this.sim.getSquad(this.targetMode.squadId);
      if (!builder) return null;
      const bDef = getBuildingDef(builder.faction, this.targetMode.buildingKind);
      const isPillbox = this.targetMode.buildingKind === 'pillbox';
      const pos = this.placingOrigin ?? this.mouseWorld;
      let valid = this.sim.nav.isWorldWalkable(pos, 'infantry');
      if (valid) {
        for (const other of this.sim.buildings) {
          if (other.hp <= 0) continue;
          if (dist(pos, other.pos) < other.radius + bDef.radius + 3.5) {
            valid = false;
            break;
          }
        }
      }
      if (valid) {
        for (const sp of this.sim.strategicPoints) {
          if (dist(pos, sp.pos) < sp.radius + bDef.radius) {
            valid = false;
            break;
          }
        }
      }

      const facing =
        this.placingOrigin && dist(this.placingOrigin, this.mouseWorld) > 1.8
          ? angleBetween(this.placingOrigin, this.mouseWorld)
          : (this.placementFacing ?? angleBetween(pos, this.sim.getNearestEnemyPos(this.me(), pos)));

      return {
        kind: 'building',
        buildingKind: this.targetMode.buildingKind,
        pos,
        radius: bDef.radius,
        facing,
        valid,
        coneRange: isPillbox ? bDef.weapon?.range : undefined,
        coneHalfAngle: isPillbox ? bDef.weapon?.fireArcHalfAngle : undefined,
        coneFacing: isPillbox ? facing : undefined,
      };
    }

    if (this.targetMode.kind === 'build_wire') {
      const builder = this.sim.getSquad(this.targetMode.squadId);
      if (!builder) return null;
      const pos = this.placingOrigin ?? this.mouseWorld;
      const defaultAngle = Math.atan2(pos.z - builder.pos.z, pos.x - builder.pos.x) + Math.PI / 2;
      const angle =
        this.placingOrigin && dist(this.placingOrigin, this.mouseWorld) > 1.8
          ? Math.atan2(this.mouseWorld.z - this.placingOrigin.z, this.mouseWorld.x - this.placingOrigin.x)
          : (this.placementFacing ?? defaultAngle);
      const valid = this.sim.nav.isWorldWalkable(pos, 'infantry');
      return {
        kind: 'wire',
        pos,
        radius: ECONOMY_CONFIG.wireLength * 0.5,
        angle,
        valid,
      };
    }

    return null;
  }

  getCoverPreview(): CoverPreviewState | null {
    if (!this.sim || this.targetMode.kind !== 'none' || !this.mouseWorld) return null;
    const selected = this.getSelectedSquads();
    if (selected.length === 0) return null;
    const infantry = selected.find((sq) => getUnitDef(sq.defId).role !== 'vehicle');
    if (!infantry) return null;
    const livingCount = infantry.soldiers.filter((s) => s.alive).length;
    const enemyPos = this.sim.getNearestEnemyPos(this.me(), this.mouseWorld);

    return getNearbyCoverPreview(this.mouseWorld, enemyPos, livingCount, this.sim.map);
  }

  enterBuildStructureMode(kind: BuildingKind): void {
    if (!this.sim) return;
    const me = this.me();
    const builder = this.getSelectedSquads().find((s) => getUnitDef(s.defId).canBuild);
    if (!builder) {
      this.callbacks.onStatusMessage('Seleccioná tus Zapadores para construir.', 'warning');
      return;
    }
    if (kind === 'tier2' && !this.sim.getBuildingByKind(me, 'arsenal', true)) {
      this.callbacks.onStatusMessage('Primero tenés que construir el Arsenal [F4].', 'warning');
      return;
    }
    if (kind === 'tier3' && !this.sim.getBuildingByKind(me, 'tier2', true)) {
      const t2Def = getBuildingDef(builder.faction, 'tier2');
      this.callbacks.onStatusMessage(`Primero tenés que construir ${t2Def.name} [F2].`, 'warning');
      return;
    }
    const bDef = getBuildingDef(builder.faction, kind);
    const existing = this.sim.buildings.filter((b) => b.team === me && b.kind === kind && b.hp > 0).length;
    if (existing >= bDef.maxCount) {
      this.callbacks.onStatusMessage(`Ya alcanzaste el máximo de ${bDef.name} (${bDef.maxCount}).`, 'warning');
      return;
    }
    const res = this.sim.resources[me];
    const bPop = bDef.popCost ?? 0;
    if (bPop > 0 && res.popUsed + bPop > res.popMax) {
      this.callbacks.onStatusMessage(
        `Población insuficiente para ${bDef.name} (requiere ${bPop} Pob).`,
        'warning'
      );
      return;
    }
    if (res.req < bDef.costReq || res.alloy < bDef.costAlloy || res.nacar < bDef.costNacar) {
      this.callbacks.onStatusMessage(
        `Recursos insuficientes para ${bDef.name} (${bDef.costReq}R${bDef.costAlloy ? ` ${bDef.costAlloy}A` : ''}${bDef.costNacar ? ` ${bDef.costNacar}N` : ''}).`,
        'warning'
      );
      return;
    }
    this.targetMode = { kind: 'build_structure', squadId: builder.id, buildingKind: kind };
    this.placingOrigin = null;
    this.placementFacing = null;
    this.audio.playClick(600);
    this.callbacks.onStatusMessage(
      `Colocar ${bDef.name}: Q/E, R, Shift+Rueda o clic izq. + arrastrar para rotar en 360° (clic der. cancela).`,
      'info'
    );
  }

  enterBuildWireMode(): void {
    if (!this.sim) return;
    const builder = this.getSelectedSquads().find((s) => getUnitDef(s.defId).canBuild);
    if (!builder) {
      this.callbacks.onStatusMessage('Seleccioná tus Zapadores para colocar alambrado.', 'warning');
      return;
    }
    if (this.sim.resources[this.me()].req < ECONOMY_CONFIG.wireCostReq) {
      this.callbacks.onStatusMessage(`Necesitás ${ECONOMY_CONFIG.wireCostReq} Requisa para Alambrado.`, 'warning');
      return;
    }
    this.targetMode = { kind: 'build_wire', squadId: builder.id };
    this.placingOrigin = null;
    this.placementFacing = null;
    this.audio.playClick(600);
    this.callbacks.onStatusMessage(
      'Alambrado de Espino: Q/E, R, Shift+Rueda o clic izq. + arrastrar para rotar en 360° (clic der. cancela).',
      'info'
    );
  }

  enterCutWireMode(): void {
    if (!this.sim) return;
    const cutter = this.getSelectedSquads().find((s) => getUnitDef(s.defId).canCutWire);
    if (!cutter) {
      this.callbacks.onStatusMessage('Solo los Zapadores pueden cortar alambrado.', 'warning');
      return;
    }
    this.targetMode = { kind: 'cut_wire' };
    this.audio.playClick(620);
    this.callbacks.onStatusMessage(
      'Cortar Alambrado: clic izq. sobre un tramo de alambrado (o clic der. directo con Zapadores).',
      'info'
    );
  }

  enterPhosphorusMode(): void {
    if (!this.sim) return;
    const me = this.me();
    if (this.sim.getTeamFaction(me) !== 'vesp') return;
    if (!this.sim.hasUpgrade(me, 'vesp_white_phosphorus')) {
      this.callbacks.onStatusMessage('Investigá Artillería de Fósforo Blanco en el Arsenal [F4].', 'warning');
      return;
    }
    const r0 = this.sim.resources[me];
    if (r0.phosphorusCooldown > 0) {
      this.callbacks.onStatusMessage(
        `Fósforo Blanco en recarga (${Math.ceil(r0.phosphorusCooldown)}s).`,
        'warning'
      );
      return;
    }
    if (r0.nacar < ECONOMY_CONFIG.phosphorusCostNacar) {
      this.callbacks.onStatusMessage(
        `Necesitás ${ECONOMY_CONFIG.phosphorusCostNacar} Nácar Negro para lanzar Fósforo Blanco.`,
        'warning'
      );
      return;
    }
    this.targetMode = { kind: 'phosphorus' };
    this.audio.playClick(720);
    this.callbacks.onStatusMessage(
      '☢ FÓSFORO BLANCO: clic izq. en cualquier punto del mapa (¡Daña TAMBIÉN a aliados!).',
      'danger'
    );
  }

  // ======================== XISCARS: APOYO AÉREO ========================

  private requireXiscars(): TeamId | null {
    if (!this.sim) return null;
    const me = this.me();
    if (this.sim.getTeamFaction(me) !== 'xiscars') return null;
    return me;
  }

  /** [Z] Despliegue VTOL: las escuadras seleccionadas (junto al Módulo) son soltadas en el punto elegido. */
  enterVtolDropMode(): void {
    const me = this.requireXiscars();
    if (me === null || !this.sim) return;
    const r0 = this.sim.resources[me];
    if (r0.vtolCooldown > 0) {
      this.callbacks.onStatusMessage(`Flota VTOL en recarga (${Math.ceil(r0.vtolCooldown)}s).`, 'warning');
      return;
    }
    if (this.getSelectedSquads().length === 0) {
      this.callbacks.onStatusMessage(
        `Seleccioná hasta ${AIR_CONFIG.drop.capacity} escuadras de infantería junto al Módulo de Aterrizaje.`,
        'warning'
      );
      return;
    }
    this.targetMode = { kind: 'vtol_drop' };
    this.audio.playClick(700);
    this.callbacks.onStatusMessage(
      `DESPLIEGUE VTOL (${AIR_CONFIG.drop.costReq}R): clic izq. en cualquier punto del mapa. ¡El VTOL es vulnerable al soltar!`,
      'info'
    );
  }

  /** [X] VTOL de apoyo con 2 UAV terrestres. */
  enterUavDropMode(): void {
    const me = this.requireXiscars();
    if (me === null || !this.sim) return;
    const r0 = this.sim.resources[me];
    if (r0.uavCooldown > 0) {
      this.callbacks.onStatusMessage(`VTOL de apoyo en recarga (${Math.ceil(r0.uavCooldown)}s).`, 'warning');
      return;
    }
    this.targetMode = { kind: 'uav_drop' };
    this.audio.playClick(700);
    this.callbacks.onStatusMessage(
      `UAV AEROTRANSPORTADOS (${AIR_CONFIG.uav.costReq}R ${AIR_CONFIG.uav.costAlloy}A): clic izq. donde soltar los 2 drones de ruedas.`,
      'info'
    );
  }

  /** [K] Dron suicida: clic sobre un enemigo/edificio. Shift mantiene el modo para lanzar varios. */
  enterKamikazeMode(): void {
    const me = this.requireXiscars();
    if (me === null || !this.sim) return;
    const r0 = this.sim.resources[me];
    if (r0.kamikazeCooldown > 0) {
      this.callbacks.onStatusMessage(`Drones en recarga (${Math.ceil(r0.kamikazeCooldown)}s).`, 'warning');
      return;
    }
    this.targetMode = { kind: 'kamikaze' };
    this.audio.playClick(700);
    this.callbacks.onStatusMessage(
      `DRON SUICIDA (${AIR_CONFIG.kamikaze.costReq}R ${AIR_CONFIG.kamikaze.costAlloy}A): clic en un enemigo, búnker o vehículo. Shift = lanzar varios.`,
      'danger'
    );
  }

  /** [V] Pasada CAS (requiere el Ala CAS del Arsenal). */
  enterCasMode(): void {
    const me = this.requireXiscars();
    if (me === null || !this.sim) return;
    if (!this.sim.hasUpgrade(me, 'xis_cas_wing')) {
      this.callbacks.onStatusMessage('Investigá el Ala de Apoyo Aéreo Cercano (CAS) en el Arsenal [F4].', 'warning');
      return;
    }
    const r0 = this.sim.resources[me];
    if (r0.casCooldown > 0) {
      this.callbacks.onStatusMessage(`CAS en recarga (${Math.ceil(r0.casCooldown)}s).`, 'warning');
      return;
    }
    if (r0.nacar < AIR_CONFIG.cas.costNacar) {
      this.callbacks.onStatusMessage(`Necesitás ${AIR_CONFIG.cas.costNacar} Nácar Negro para el CAS.`, 'warning');
      return;
    }
    this.targetMode = { kind: 'cas' };
    this.placingOrigin = null;
    this.placementFacing = null;
    this.audio.playClick(720);
    this.callbacks.onStatusMessage(
      'CAS: clic izq. para lanzar la pasada (Q/E, R, Shift+Rueda o clic izq. + arrastrar para orientar el rectángulo).',
      'danger'
    );
  }

  /** [C] La Guardia Humana seleccionada pide extracción VTOL, o rescata un herido Xiscar en estasis. */
  issueExtraction(): void {
    const me = this.requireXiscars();
    if (me === null || !this.sim) return;
    const ids = this.getSelectedSquads()
      .filter((s) => getUnitDef(s.defId).canRequestExtraction)
      .map((s) => s.id);
    if (ids.length === 0) {
      // Si no hay Guardia viva seleccionada, buscar un herido Xiscar en estasis para enviar VTOL médico
      const downed = this.sim.downedUnits.find(
        (d) => d.team === me && d.carrierSquadId === null && d.vtolExtractingAirId === null
      );
      if (downed) {
        const res = this.dispatchCmd({ type: 'vtol_medevac', team: me, downedId: downed.id });
        if (!res.ok) {
          this.callbacks.onStatusMessage(res.reason ?? 'No se pudo enviar VTOL médico.', 'warning');
        } else {
          this.audio.playOrder();
          this.renderer.vfx.spawnOrderMarker(downed.pos, 0x57d6ff);
        }
        return;
      }
      this.callbacks.onStatusMessage(
        'Seleccioná Guardia Humana (o tené un herido en estasis) para solicitar extracción VTOL.',
        'warning'
      );
      return;
    }
    const res = this.dispatchCmd({ type: 'vtol_extract', team: me, squadIds: ids });
    if (!res.ok) {
      this.callbacks.onStatusMessage(res.reason ?? 'No se pudo solicitar la extracción.', 'warning');
    } else {
      this.audio.playOrder();
    }
  }

  issueDisembark(): void {
    if (!this.sim) return;
    const transport = this.getSelectedSquads().find(
      (s) => (getUnitDef(s.defId).transportCapacity ?? 0) > 0 && s.cargoSquadIds.length > 0
    );
    if (!transport) {
      this.callbacks.onStatusMessage('No hay escuadras embarcadas en el Taladro seleccionado.', 'info');
      return;
    }
    const res = this.dispatchCmd({
      type: 'disembark_transport',
      team: this.me(),
      transportSquadId: transport.id,
    });
    if (!res.ok && res.reason) {
      this.callbacks.onStatusMessage(res.reason, 'warning');
    } else {
      this.audio.playOrder();
      this.callbacks.onStatusMessage('Escuadras desembarcadas del Taladro de Transporte.', 'info');
    }
  }

  triggerAbilityForSelection(): void {
    if (!this.sim) return;
    const me = this.me();
    const selected = this.getSelectedSquads();
    if (selected.length === 0) return;

    const isUnlocked = (s: SquadState) => {
      const ab = getUnitDef(s.defId).ability;
      if (!ab) return false;
      if (ab.requiredVetLevel && s.vetLevel < ab.requiredVetLevel) return false;
      if (ab.requiredUpgrade && !this.sim!.hasUpgrade(me, ab.requiredUpgrade)) return false;
      return true;
    };

    const unlocked = selected.filter(isUnlocked);
    if (unlocked.length === 0) {
      const firstDef = getUnitDef(selected[0].defId);
      if (firstDef.ability?.requiredUpgrade) {
        const up = getUpgradeDef(firstDef.ability.requiredUpgrade);
        this.callbacks.onStatusMessage(
          `${firstDef.ability.name} requiere investigar «${up.name}» en el Arsenal [F4].`,
          'info'
        );
      } else if (firstDef.ability?.requiredVetLevel) {
        this.callbacks.onStatusMessage(
          `${firstDef.ability.name} se desbloquea en Veteranía ${'★'.repeat(firstDef.ability.requiredVetLevel)}.`,
          'info'
        );
      } else {
        this.callbacks.onStatusMessage(
          firstDef.passiveNote ?? `${firstDef.shortName} no tiene habilidad activa.`,
          'info'
        );
      }
      return;
    }

    const sq = unlocked.find((s) => s.abilityCooldown <= 0) ?? unlocked[0];
    const def = getUnitDef(sq.defId);
    const ab = def.ability!;

    if (sq.isRetreating) {
      this.callbacks.onStatusMessage('La escuadra se está retirando a la base.', 'warning');
      return;
    }

    if (sq.abilityCooldown > 0) {
      this.callbacks.onStatusMessage(
        `${ab.name} en enfriamiento (${Math.ceil(sq.abilityCooldown)}s).`,
        'warning'
      );
      return;
    }

    const res = this.sim.resources[me];
    const costNacar = ab.costNacar ?? 0;
    if (res.req < ab.costReq || res.alloy < ab.costAlloy || res.nacar < costNacar) {
      this.callbacks.onStatusMessage(
        `Recursos insuficientes para ${ab.name}.`,
        'warning'
      );
      return;
    }

    if (ab.targetType === 'none') {
      const result = this.dispatchCmd({ type: 'use_ability', team: me, squadId: sq.id });
      if (!result.ok && result.reason) {
        this.callbacks.onStatusMessage(result.reason, 'warning');
      } else {
        this.audio.playOrder();
      }
      return;
    }

    this.targetMode = { kind: 'ability', squadId: sq.id };
    this.audio.playClick(640);
    const hint =
      ab.targetType === 'ally_squad'
        ? 'Elegí una escuadra Vesp aliada para ejecutar (clic der. cancela).'
        : `Elegí el punto objetivo para ${ab.name} (clic der. cancela).`;
    this.callbacks.onStatusMessage(hint, 'info');
  }

  enterAttackMoveMode(): void {
    if (this.getSelectedSquads().length === 0) return;
    this.targetMode = { kind: 'attack_move' };
    this.audio.playClick(580);
    this.callbacks.onStatusMessage('Ataque-Mov: clic izquierdo en el destino (clic der. cancela).', 'info');
  }

  enterMeleeChargeMode(): void {
    if (this.getSelectedSquads().length === 0) return;
    this.targetMode = { kind: 'melee_charge' };
    this.audio.playClick(660);
    this.callbacks.onStatusMessage(
      'Cuerpo a Cuerpo: clic izquierdo sobre la unidad enemiga a la que querés cargar (clic der. cancela).',
      'info'
    );
  }

  issueRetreat(): void {
    if (!this.sim) return;
    const ids = this.getSelectedSquads()
      .filter((s) => !s.isRetreating && !s.underground)
      .map((s) => s.id);
    if (ids.length === 0) return;
    this.dispatchCmd({ type: 'retreat', team: this.me(), squadIds: ids });
    this.targetMode = { kind: 'none' };
    this.audio.playClick(320);
    this.callbacks.onStatusMessage('¡Retirada a la base ordenada! (T)', 'warning');
  }

  issueReinforce(): void {
    if (!this.sim) return;
    const ids = this.getSelectedSquads().map((s) => s.id);
    if (ids.length === 0) return;
    const res = this.dispatchCmd({ type: 'reinforce_squad', team: this.me(), squadIds: ids });
    if (!res.ok && res.reason) {
      this.callbacks.onStatusMessage(res.reason, 'warning');
    } else {
      this.audio.playClick(680);
    }
  }

  issueStop(): void {
    if (!this.sim) return;
    const ids = this.getSelectedSquads().map((s) => s.id);
    if (ids.length === 0) return;
    this.dispatchCmd({ type: 'stop', team: this.me(), squadIds: ids });
    this.targetMode = { kind: 'none' };
    this.audio.playClick(420);
  }

  selectOnlySquad(squadId: number, focusCamera = false): void {
    if (!this.sim) return;
    const sq = this.sim.getSquad(squadId);
    if (!sq || sq.team !== this.me() || sq.embarkedInSquadId !== null) return;
    this.selectedSquadIds.clear();
    this.selectedSquadIds.add(squadId);
    this.selectedBuildingId = null;
    this.targetMode = { kind: 'none' };
    if (focusCamera) this.focusPosition(sq.pos);
    this.audio.playClick(540);
  }

  toggleSquadFromRoster(squadId: number, shiftKey: boolean, focusCamera = false): void {
    if (!this.sim) return;
    const sq = this.sim.getSquad(squadId);
    if (!sq || sq.team !== this.me() || sq.embarkedInSquadId !== null) return;
    this.selectedBuildingId = null;
    this.targetMode = { kind: 'none' };
    if (shiftKey) {
      if (this.selectedSquadIds.has(squadId)) this.selectedSquadIds.delete(squadId);
      else this.selectedSquadIds.add(squadId);
    } else {
      this.selectedSquadIds.clear();
      this.selectedSquadIds.add(squadId);
    }
    if (focusCamera) this.focusPosition(sq.pos);
    this.audio.playClick(540);
  }

  focusPosition(pos: Vec2): void {
    this.renderer.camTarget.set(pos.x, 0, pos.z);
    this.renderer.updateCameraTransform();
  }

  issueMinimapRightClick(worldPos: Vec2): void {
    if (!this.sim) return;
    const me = this.me();
    const selected = this.getSelectedSquads();
    if (selected.length > 0) {
      this.dispatchCmd({
        type: 'attack_move',
        team: me,
        squadIds: selected.map((s) => s.id),
        targetPos: worldPos,
      });
      this.renderer.vfx.spawnOrderMarker(worldPos, 0x57d6ff);
      this.audio.playOrder();
    } else {
      const b = this.getSelectedBuilding();
      if (b && (b.kind === 'hq' || b.kind === 'tier2' || b.kind === 'tier3')) {
        this.dispatchCmd({ type: 'set_rally', team: me, buildingId: b.id, targetPos: worldPos });
        this.renderer.vfx.spawnOrderMarker(worldPos, 0x57d6ff);
        this.audio.playOrder();
      }
    }
  }

  updateCamera(dt: number): void {
    if (!this.sim) return;
    const panSpeed = this.renderer.camDistance * 1.25;
    let moveRight = 0;
    let moveForward = 0;

    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) moveForward -= 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) moveForward += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) moveRight -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) moveRight += 1;

    if (this.keys.has('BracketLeft') || this.keys.has('Comma')) {
      this.renderer.camYaw -= 1.35 * dt;
    }
    if (this.keys.has('BracketRight') || this.keys.has('Period')) {
      this.renderer.camYaw += 1.35 * dt;
    }

    if (
      (this.targetMode.kind === 'build_structure' ||
        this.targetMode.kind === 'build_wire' ||
        this.targetMode.kind === 'cas') &&
      !this.placingOrigin
    ) {
      if (this.keys.has('KeyQ')) this.rotatePlacementBy(2.0 * dt);
      if (this.keys.has('KeyE')) this.rotatePlacementBy(-2.0 * dt);
    }

    if (moveRight !== 0 || moveForward !== 0) {
      const len = Math.hypot(moveRight, moveForward);
      moveRight /= len;
      moveForward /= len;
      const yaw = this.renderer.camYaw;
      const cos = Math.cos(yaw);
      const sin = Math.sin(yaw);
      const dx = (moveRight * cos + moveForward * sin) * panSpeed * dt;
      const dz = (-moveRight * sin + moveForward * cos) * panSpeed * dt;
      this.renderer.camTarget.x += dx;
      this.renderer.camTarget.z += dz;
    }

    this.renderer.updateCameraTransform();
  }

  private bindEvents(): void {
    const canvas = this.renderer.renderer.domElement;

    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    canvas.addEventListener('mousedown', (e) => {
      this.audio.unlock();
      if (!this.sim) return;

      if (e.button === 1) {
        e.preventDefault();
        this.isPanning = true;
        this.panLast = { x: e.clientX, y: e.clientY };
        return;
      }

      if (e.button === 0) {
        const worldPos = this.renderer.screenToWorld(e.clientX, e.clientY);
        if (worldPos) {
          const me = this.me();
          if (this.targetMode.kind === 'attack_move') {
            const ids = this.getSelectedSquads().map((s) => s.id);
            if (ids.length > 0) {
              this.dispatchCmd({ type: 'attack_move', team: me, squadIds: ids, targetPos: worldPos });
              this.renderer.vfx.spawnOrderMarker(worldPos, 0xff6b52);
              this.audio.playOrder();
            }
            this.targetMode = { kind: 'none' };
            return;
          }

          if (this.targetMode.kind === 'melee_charge') {
            this.handleMeleeTargetClick(worldPos);
            return;
          }

          if (this.targetMode.kind === 'ability') {
            this.handleAbilityTargetClick(this.targetMode.squadId, worldPos);
            return;
          }

          if (
        this.targetMode.kind === 'build_structure' ||
        this.targetMode.kind === 'build_wire' ||
        this.targetMode.kind === 'cas'
      ) {
            // Hold & drag to aim 360° smoothly, or quick click to place with pre-rotated Q/E/R/Wheel angle!
            this.placingOrigin = { ...worldPos };
            return;
          }

          if (this.targetMode.kind === 'cut_wire') {
            const wire = this.findWireNearWorld(worldPos, 6.0);
            if (!wire) {
              this.callbacks.onStatusMessage('Hacé clic directamente sobre un tramo de alambrado.', 'warning');
              return;
            }
            const ids = this.getSelectedSquads().map((s) => s.id);
            const res = this.dispatchCmd({ type: 'cut_wire', team: me, squadIds: ids, wireId: wire.id });
            if (!res.ok) {
              this.callbacks.onStatusMessage(res.reason ?? 'No se pudo cortar el alambrado.', 'warning');
            } else {
              this.audio.playOrder();
              this.renderer.vfx.spawnOrderMarker(worldPos, 0xffd24c);
              this.targetMode = { kind: 'none' };
            }
            return;
          }

          if (this.targetMode.kind === 'phosphorus') {
            const res = this.dispatchCmd({ type: 'call_phosphorus', team: me, targetPos: worldPos });
            if (!res.ok) {
              this.callbacks.onStatusMessage(res.reason ?? 'No se pudo lanzar Fósforo Blanco.', 'warning');
            } else {
              this.audio.playOrder();
              this.renderer.vfx.spawnOrderMarker(worldPos, 0xff4550);
              this.targetMode = { kind: 'none' };
            }
            return;
          }

          if (this.targetMode.kind === 'vtol_drop') {
            const ids = this.getSelectedSquads().map((s) => s.id);
            const res = this.dispatchCmd({ type: 'vtol_drop', team: me, squadIds: ids, targetPos: worldPos });
            if (!res.ok) {
              this.callbacks.onStatusMessage(res.reason ?? 'No se pudo desplegar por VTOL.', 'warning');
            } else {
              this.audio.playOrder();
              this.renderer.vfx.spawnOrderMarker(worldPos, 0x4fd5ff);
              this.targetMode = { kind: 'none' };
            }
            return;
          }

          if (this.targetMode.kind === 'uav_drop') {
            const res = this.dispatchCmd({ type: 'vtol_uav_drop', team: me, targetPos: worldPos });
            if (!res.ok) {
              this.callbacks.onStatusMessage(res.reason ?? 'No se pudo desplegar los UAV.', 'warning');
            } else {
              this.audio.playOrder();
              this.renderer.vfx.spawnOrderMarker(worldPos, 0x4fd5ff);
              this.targetMode = { kind: 'none' };
            }
            return;
          }

          if (this.targetMode.kind === 'kamikaze') {
            const enemySq = this.findSquadNearWorld(worldPos, 'enemy', 5.0);
            const visibleEnemy = enemySq && this.sim.fog.isSquadVisibleTo(enemySq, me) ? enemySq : null;
            const res = this.dispatchCmd({
              type: 'launch_kamikaze',
              team: me,
              targetPos: visibleEnemy ? { ...visibleEnemy.pos } : worldPos,
              targetSquadId: visibleEnemy?.id,
            });
            if (!res.ok) {
              this.callbacks.onStatusMessage(res.reason ?? 'No se pudo lanzar el dron.', 'warning');
            } else {
              this.audio.playOrder();
              this.renderer.vfx.spawnOrderMarker(worldPos, 0xff4550);
              if (!e.shiftKey) this.targetMode = { kind: 'none' };
            }
            return;
          }
        }

        this.isDraggingBox = true;
        this.dragStart = { x: e.clientX, y: e.clientY };
        this.dragCurrent = { x: e.clientX, y: e.clientY };
      }

      if (e.button === 2) {
        if (this.targetMode.kind !== 'none') {
          this.targetMode = { kind: 'none' };
          this.placingOrigin = null;
          this.placementFacing = null;
          this.audio.playClick(340);
          return;
        }
        const worldPos = this.renderer.screenToWorld(e.clientX, e.clientY);
        if (worldPos) {
          this.handleRightClickOrder(worldPos);
        }
      }
    });

    window.addEventListener('mousemove', (e) => {
      if (!this.sim) return;
      this.mouseWorld = this.renderer.screenToWorld(e.clientX, e.clientY);

      if (this.isPanning) {
        const dx = e.clientX - this.panLast.x;
        const dy = e.clientY - this.panLast.y;
        this.panLast = { x: e.clientX, y: e.clientY };
        const scale = this.renderer.camDistance * 0.0028;
        const cos = Math.cos(this.renderer.camYaw);
        const sin = Math.sin(this.renderer.camYaw);
        this.renderer.camTarget.x -= (dx * cos + dy * sin) * scale * 22;
        this.renderer.camTarget.z -= (-dx * sin + dy * cos) * scale * 22;
        this.renderer.updateCameraTransform();
      }

      if (this.isDraggingBox) {
        this.dragCurrent = { x: e.clientX, y: e.clientY };
        const w = Math.abs(this.dragCurrent.x - this.dragStart.x);
        const h = Math.abs(this.dragCurrent.y - this.dragStart.y);
        if (w > 6 || h > 6) {
          this.selectionBoxEl.classList.remove('hidden');
          this.selectionBoxEl.style.left = `${Math.min(this.dragStart.x, this.dragCurrent.x)}px`;
          this.selectionBoxEl.style.top = `${Math.min(this.dragStart.y, this.dragCurrent.y)}px`;
          this.selectionBoxEl.style.width = `${w}px`;
          this.selectionBoxEl.style.height = `${h}px`;
        }
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 1) {
        this.isPanning = false;
      }
      if (
        e.button === 0 &&
        this.placingOrigin &&
        this.sim &&
        (this.targetMode.kind === 'build_structure' ||
          this.targetMode.kind === 'build_wire' ||
          this.targetMode.kind === 'cas')
      ) {
        const me = this.me();
        const origin = this.placingOrigin;
        this.placingOrigin = null;
        const releasePos = this.renderer.screenToWorld(e.clientX, e.clientY) ?? this.mouseWorld;
        const dragged = Boolean(releasePos && dist(origin, releasePos) > 1.8);

        if (this.targetMode.kind === 'build_structure') {
          const facing = dragged
            ? angleBetween(origin, releasePos!)
            : (this.placementFacing ?? angleBetween(origin, this.sim.getNearestEnemyPos(me, origin)));
          const res = this.dispatchCmd({
            type: 'build_structure',
            team: me,
            squadId: this.targetMode.squadId,
            kind: this.targetMode.buildingKind,
            targetPos: origin,
            facing,
          });
          if (!res.ok) {
            this.callbacks.onStatusMessage(res.reason ?? 'No se puede construir ahí.', 'warning');
          } else {
            this.audio.playOrder();
            this.renderer.vfx.spawnOrderMarker(origin, 0x4cd97b);
            this.targetMode = { kind: 'none' };
            this.placementFacing = null;
          }
        } else if (this.targetMode.kind === 'build_wire') {
          const builder = this.sim.getSquad(this.targetMode.squadId);
          const defaultAngle = builder
            ? Math.atan2(origin.z - builder.pos.z, origin.x - builder.pos.x) + Math.PI / 2
            : 0;
          const angle = dragged
            ? Math.atan2(releasePos!.z - origin.z, releasePos!.x - origin.x)
            : (this.placementFacing ?? defaultAngle);
          const res = this.dispatchCmd({
            type: 'build_wire',
            team: me,
            squadId: this.targetMode.squadId,
            targetPos: origin,
            facingAngle: angle,
          });
          if (!res.ok) {
            this.callbacks.onStatusMessage(res.reason ?? 'No se puede colocar alambrado ahí.', 'warning');
          } else {
            this.audio.playOrder();
            this.renderer.vfx.spawnOrderMarker(origin, 0x4cd97b);
            this.targetMode = { kind: 'none' };
            this.placementFacing = null;
          }
        } else if (this.targetMode.kind === 'cas') {
          const facing = dragged
            ? angleBetween(origin, releasePos!)
            : (this.placementFacing ?? this.getDefaultCasFacing(origin));
          const res = this.dispatchCmd({ type: 'call_cas', team: me, targetPos: origin, facing });
          if (!res.ok) {
            this.callbacks.onStatusMessage(res.reason ?? 'No se pudo llamar al CAS.', 'warning');
          } else {
            this.audio.playOrder();
            this.renderer.vfx.spawnOrderMarker(origin, 0xff4550);
            this.targetMode = { kind: 'none' };
            this.placementFacing = null;
          }
        }
        return;
      }
      if (e.button === 0 && this.isDraggingBox) {
        this.isDraggingBox = false;
        this.selectionBoxEl.classList.add('hidden');
        this.finishLeftSelection(e.shiftKey);
      }
    });

    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (
          (this.targetMode.kind === 'build_structure' ||
            this.targetMode.kind === 'build_wire' ||
            this.targetMode.kind === 'cas') &&
          (e.shiftKey || e.altKey)
        ) {
          this.rotatePlacementBy(-Math.sign(e.deltaY) * (Math.PI / 18));
          return;
        }
        this.renderer.camDistance += Math.sign(e.deltaY) * 6.0;
        this.renderer.updateCameraTransform();
      },
      { passive: false }
    );

    window.addEventListener('keydown', (e) => {
      if (!this.sim) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      this.keys.add(e.code);

      if (e.code === 'Escape') {
        if (this.targetMode.kind !== 'none') {
          this.targetMode = { kind: 'none' };
          this.placingOrigin = null;
          this.placementFacing = null;
        } else {
          this.callbacks.onTogglePause();
        }
        return;
      }

      if (
        this.targetMode.kind === 'build_structure' ||
        this.targetMode.kind === 'build_wire' ||
        this.targetMode.kind === 'cas'
      ) {
        if (e.code === 'KeyQ') {
          if (!e.repeat) this.rotatePlacementBy(Math.PI / 36);
          return;
        }
        if (e.code === 'KeyE') {
          if (!e.repeat) this.rotatePlacementBy(-Math.PI / 36);
          return;
        }
        if (e.code === 'KeyR') {
          if (!e.repeat) this.rotatePlacementBy(e.shiftKey ? Math.PI / 12 : -Math.PI / 12);
          return;
        }
      }

      if (e.code === 'KeyQ') {
        this.triggerAbilityForSelection();
      } else if (e.code === 'KeyF') {
        this.enterAttackMoveMode();
      } else if (e.code === 'KeyE') {
        this.enterMeleeChargeMode();
      } else if (e.code === 'KeyT') {
        this.issueRetreat();
      } else if (e.code === 'KeyR') {
        this.issueReinforce();
      } else if (e.code === 'KeyH') {
        this.issueStop();
      } else if (e.code === 'KeyU') {
        this.issueDisembark();
      } else if (e.code === 'KeyB') {
        this.enterPhosphorusMode();
      } else if (e.code === 'KeyZ') {
        this.enterVtolDropMode();
      } else if (e.code === 'KeyX') {
        this.enterUavDropMode();
      } else if (e.code === 'KeyK') {
        this.enterKamikazeMode();
      } else if (e.code === 'KeyV') {
        this.enterCasMode();
      } else if (e.code === 'KeyC') {
        this.issueExtraction();
      } else if (e.code === 'F1') {
        e.preventDefault();
        this.selectBuildingByKind('hq', true);
      } else if (e.code === 'F2') {
        e.preventDefault();
        this.selectBuildingByKind('tier2', true);
      } else if (e.code === 'F3') {
        e.preventDefault();
        this.selectBuildingByKind('tier3', true);
      } else if (e.code === 'F4') {
        e.preventDefault();
        this.selectBuildingByKind('arsenal', true);
      } else if (e.code === 'Space' && this.lastAlertPos) {
        e.preventDefault();
        this.focusPosition(this.lastAlertPos);
      } else if (e.code === 'Tab') {
        e.preventDefault();
        const me = this.me();
        const mySquads = this.sim.squads.filter((s) => s.team === me && s.embarkedInSquadId === null);
        if (mySquads.length > 0) {
          const cur = this.getSelectedSquads()[0];
          const idx = cur ? (mySquads.findIndex((s) => s.id === cur.id) + 1) % mySquads.length : 0;
          this.selectOnlySquad(mySquads[idx].id, true);
        }
      } else if (e.code.startsWith('Digit')) {
        const num = Number(e.code.replace('Digit', ''));
        if (num >= 1 && num <= 9) {
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            this.bindControlGroup(num);
          } else {
            this.recallControlGroup(num);
          }
        }
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
  }

  private handleMeleeTargetClick(worldPos: Vec2): void {
    if (!this.sim) return;
    const me = this.me();
    const ids = this.getSelectedSquads().map((s) => s.id);
    if (ids.length === 0) {
      this.targetMode = { kind: 'none' };
      return;
    }

    const enemySq = this.findSquadNearWorld(worldPos, 'enemy', 6.0);
    if (enemySq && this.sim.fog.isSquadVisibleTo(enemySq, me)) {
      this.dispatchCmd({ type: 'melee_charge', team: me, squadIds: ids, targetSquadId: enemySq.id });
      this.renderer.vfx.spawnOrderMarker(enemySq.pos, 0xff2b4f);
      this.audio.playOrder();
      this.targetMode = { kind: 'none' };
      return;
    }

    const enemyBldg = this.findBuildingNearWorld(worldPos, 'enemy', 3.5);
    if (enemyBldg) {
      this.dispatchCmd({
        type: 'melee_charge',
        team: me,
        squadIds: ids,
        targetBuildingId: enemyBldg.id,
      });
      this.renderer.vfx.spawnOrderMarker(enemyBldg.pos, 0xff2b4f);
      this.audio.playOrder();
      this.targetMode = { kind: 'none' };
      return;
    }

    for (const t of this.sim.tunnels) {
      if (!t.active || !this.sim.isEnemy(me, t.team)) continue;
      if (
        (this.sim.fog.isPosVisible(me, t.entryPos) && dist(worldPos, t.entryPos) < 4.5) ||
        (this.sim.fog.isPosVisible(me, t.exitPos) && dist(worldPos, t.exitPos) < 4.5)
      ) {
        this.dispatchCmd({ type: 'melee_charge', team: me, squadIds: ids, targetTunnelId: t.id });
        this.renderer.vfx.spawnOrderMarker(worldPos, 0xff2b4f);
        this.audio.playOrder();
        this.targetMode = { kind: 'none' };
        return;
      }
    }

    this.callbacks.onStatusMessage('Seleccioná una escuadra o estructura enemiga visible para cargar.', 'warning');
  }

  private handleAbilityTargetClick(squadId: number, worldPos: Vec2): void {
    if (!this.sim) return;
    const me = this.me();
    const sq = this.sim.getSquad(squadId);
    if (!sq) {
      this.targetMode = { kind: 'none' };
      return;
    }

    const def = getUnitDef(sq.defId);
    if (!def.ability) {
      this.targetMode = { kind: 'none' };
      return;
    }

    let targetSquadId: number | undefined;
    if (def.ability.targetType === 'ally_squad') {
      const picked = this.findSquadNearWorld(worldPos, 'own', 5.5, squadId);
      targetSquadId = picked?.id;
    }

    const res = this.dispatchCmd({
      type: 'use_ability',
      team: me,
      squadId,
      targetPos: worldPos,
      targetSquadId,
    });

    if (!res.ok) {
      this.callbacks.onStatusMessage(res.reason ?? 'No se pudo activar la habilidad.', 'warning');
    } else {
      this.audio.playOrder();
      this.renderer.vfx.spawnOrderMarker(worldPos, 0xffb347);
      this.targetMode = { kind: 'none' };
    }
  }

  private handleRightClickOrder(worldPos: Vec2): void {
    if (!this.sim) return;
    const me = this.me();
    const selected = this.getSelectedSquads();

    if (selected.length === 0) {
      const b = this.getSelectedBuilding();
      if (b && (b.kind === 'hq' || b.kind === 'tier2' || b.kind === 'tier3')) {
        this.dispatchCmd({ type: 'set_rally', team: me, buildingId: b.id, targetPos: worldPos });
        this.renderer.vfx.spawnOrderMarker(worldPos, 0x57d6ff);
        this.audio.playOrder();
      }
      return;
    }

    const ids = selected.map((s) => s.id);

    // 1. Enemy squad under cursor
    const enemySq = this.findSquadNearWorld(worldPos, 'enemy', 4.5);
    if (enemySq && this.sim.fog.isSquadVisibleTo(enemySq, me)) {
      const eDef = getUnitDef(enemySq.defId);
      if (eDef.isArmored && !selected.some((s) => this.sim!.getEffectiveWeapon(s).canDamageArmor)) {
        this.callbacks.onStatusMessage(
          `🛡 ${eDef.shortName} es blindado: requiere armas antitanque o explosivos.`,
          'warning'
        );
      }
      this.dispatchCmd({ type: 'attack_target', team: me, squadIds: ids, targetSquadId: enemySq.id });
      this.renderer.vfx.spawnOrderMarker(enemySq.pos, 0xff4d4d);
      this.audio.playOrder();
      return;
    }

    // 1b. Downed unit under cursor (ally rescue / Celadora coup-de-grâce / enemy finish off)
    const downedAlly = this.sim.downedUnits.find(
      (d) => d.team === me && d.carrierSquadId === null && d.vtolExtractingAirId === null && dist(worldPos, d.pos) <= 4.6
    );
    if (downedAlly) {
      if (downedAlly.faction === 'vesp') {
        const cel = selected.find((sq) => Boolean(getUnitDef(sq.defId).celadoraAuraRadius));
        if (cel) {
          const res = this.dispatchCmd({ type: 'execute_downed', team: me, squadId: cel.id, downedId: downedAlly.id });
          if (res.ok) {
            this.renderer.vfx.spawnOrderMarker(downedAlly.pos, 0xff2850);
            this.audio.playOrder();
            this.callbacks.onStatusMessage('Celadora avanzando para dar Tiro de Gracia.', 'info');
            return;
          }
        }
      } else {
        const rescuer = selected.find((sq) => {
          const d = getUnitDef(sq.defId);
          return d.role !== 'vehicle' && sq.defId !== 'xiscars_activos' && !sq.carryingDownedId;
        });
        if (rescuer) {
          const res = this.dispatchCmd({ type: 'rescue_downed', team: me, squadId: rescuer.id, downedId: downedAlly.id });
          if (res.ok) {
            this.renderer.vfx.spawnOrderMarker(downedAlly.pos, 0x4cd97b);
            this.audio.playOrder();
            this.callbacks.onStatusMessage('Escuadra enviada a rescatar al herido.', 'info');
            return;
          } else if (res.reason) {
            this.callbacks.onStatusMessage(res.reason, 'warning');
            return;
          }
        }
      }
    }

    const downedEnemy = this.sim.downedUnits.find(
      (d) =>
        this.sim!.isEnemy(me, d.team) &&
        d.carrierSquadId === null &&
        d.vtolExtractingAirId === null &&
        this.sim!.fog.isPosVisible(me, d.pos) &&
        dist(worldPos, d.pos) <= 4.6
    );
    if (downedEnemy) {
      this.dispatchCmd({ type: 'finish_downed', team: me, squadIds: ids, downedId: downedEnemy.id });
      this.renderer.vfx.spawnOrderMarker(downedEnemy.pos, 0xff4d4d);
      this.audio.playOrder();
      return;
    }

    // 2. Enemy building under cursor (HQ, F2, F3, Arsenal, Pillbox!)
    const enemyBldg = this.findBuildingNearWorld(worldPos, 'enemy', 2.8);
    if (enemyBldg) {
      if (enemyBldg.isArmored && !selected.some((s) => this.sim!.getEffectiveWeapon(s).canDamageArmor)) {
        const bDef = getBuildingDef(enemyBldg.faction, enemyBldg.kind);
        this.callbacks.onStatusMessage(
          `🛡 ${bDef.shortName} es blindado: usá explosivos o antitanque.`,
          'warning'
        );
      }
      this.dispatchCmd({
        type: 'attack_target',
        team: me,
        squadIds: ids,
        targetBuildingId: enemyBldg.id,
      });
      this.renderer.vfx.spawnOrderMarker(enemyBldg.pos, 0xff4d4d);
      this.audio.playOrder();
      return;
    }

    // 3. Enemy tunnel mouth under cursor
    for (const t of this.sim.tunnels) {
      if (!t.active || !this.sim.isEnemy(me, t.team)) continue;
      if (
        (this.sim.fog.isPosVisible(me, t.entryPos) && dist(worldPos, t.entryPos) < 3.8) ||
        (this.sim.fog.isPosVisible(me, t.exitPos) && dist(worldPos, t.exitPos) < 3.8)
      ) {
        this.dispatchCmd({ type: 'attack_target', team: me, squadIds: ids, targetTunnelId: t.id });
        this.renderer.vfx.spawnOrderMarker(worldPos, 0xff4d4d);
        this.audio.playOrder();
        return;
      }
    }

    // 3b. Friendly unfinished building or wire under cursor with Zapadores -> Resume Construction!
    const builderIds = selected.filter((sq) => getUnitDef(sq.defId).canBuild).map((sq) => sq.id);
    if (builderIds.length > 0) {
      const friendlyBldg = this.findBuildingNearWorld(worldPos, 'own', 2.8);
      if (friendlyBldg && !friendlyBldg.built) {
        const res = this.dispatchCmd({
          type: 'resume_construction',
          team: me,
          squadIds: builderIds,
          buildingId: friendlyBldg.id,
        });
        if (res.ok) {
          this.renderer.vfx.spawnOrderMarker(friendlyBldg.pos, 0x4cd97b);
          this.audio.playOrder();
          this.callbacks.onStatusMessage('Zapadores retomando construcción.', 'info');
        }
        return;
      }
      const friendlyUnbuiltWire = this.findWireNearWorld(worldPos, 3.8);
      if (friendlyUnbuiltWire && friendlyUnbuiltWire.team === me && !friendlyUnbuiltWire.built) {
        const res = this.dispatchCmd({
          type: 'resume_construction',
          team: me,
          squadIds: builderIds,
          wireId: friendlyUnbuiltWire.id,
        });
        if (res.ok) {
          this.renderer.vfx.spawnOrderMarker(worldPos, 0x4cd97b);
          this.audio.playOrder();
          this.callbacks.onStatusMessage('Zapadores retomando alambrado.', 'info');
        }
        return;
      }
    }

    // 4. Barbed wire under cursor when Zapadores are selected -> Cut Wire!
    const hasCutter = selected.some((sq) => getUnitDef(sq.defId).canCutWire);
    if (hasCutter) {
      const wire = this.findWireNearWorld(worldPos, 3.6);
      if (wire) {
        this.dispatchCmd({ type: 'cut_wire', team: me, squadIds: ids, wireId: wire.id });
        this.renderer.vfx.spawnOrderMarker(worldPos, 0xffd24c);
        this.audio.playOrder();
        return;
      }
    }

    // 5. Friendly Felswand Transport Drill under cursor -> Embark Infantry!
    const friendlyTransport = this.findFriendlyTransportNearWorld(worldPos, 4.2);
    if (
      friendlyTransport &&
      selected.some((s) => s.id !== friendlyTransport.id && getUnitDef(s.defId).role !== 'vehicle')
    ) {
      const infantryIds = selected
        .filter((s) => s.id !== friendlyTransport.id && getUnitDef(s.defId).role !== 'vehicle')
        .map((s) => s.id);
      const res = this.dispatchCmd({
        type: 'embark_transport',
        team: me,
        squadIds: infantryIds,
        transportSquadId: friendlyTransport.id,
      });
      if (!res.ok && res.reason) {
        this.callbacks.onStatusMessage(res.reason, 'warning');
      } else {
        this.renderer.vfx.spawnOrderMarker(friendlyTransport.pos, 0x4cd97b);
        this.audio.playOrder();
      }
      return;
    }

    // 6. Friendly Felswand tunnel mouth under cursor
    const hasTunnelCapable = selected.some((sq) => getUnitDef(sq.defId).canUseTunnels);
    if (hasTunnelCapable) {
      for (const t of this.sim.tunnels) {
        if (!t.active || !this.sim.isAllied(me, t.team)) continue;
        if (dist(worldPos, t.entryPos) < 3.8) {
          this.dispatchCmd({ type: 'enter_tunnel', team: me, squadIds: ids, tunnelId: t.id, end: 'entry' });
          this.renderer.vfx.spawnOrderMarker(t.entryPos, 0xffa63d);
          this.audio.playOrder();
          return;
        }
        if (dist(worldPos, t.exitPos) < 3.8) {
          this.dispatchCmd({ type: 'enter_tunnel', team: me, squadIds: ids, tunnelId: t.id, end: 'exit' });
          this.renderer.vfx.spawnOrderMarker(t.exitPos, 0xffa63d);
          this.audio.playOrder();
          return;
        }
      }
    }

    // 7. Standard move order (with cover snap if hovering green/yellow cover dots!)
    const coverSnap = this.getCoverPreview();
    const moveTarget =
      coverSnap && coverSnap.dots.length > 0
        ? coverSnap.dots[Math.floor(coverSnap.dots.length / 2)]
        : worldPos;
    const markerColor =
      coverSnap?.level === 'heavy' ? 0x4cd97b : coverSnap?.level === 'light' ? 0xf5c542 : 0x57d6ff;

    this.dispatchCmd({ type: 'move', team: me, squadIds: ids, targetPos: moveTarget });
    this.renderer.vfx.spawnOrderMarker(moveTarget, markerColor);
    this.audio.playOrder();
  }

  private finishLeftSelection(shiftKey: boolean): void {
    if (!this.sim) return;
    const me = this.me();
    const dx = Math.abs(this.dragCurrent.x - this.dragStart.x);
    const dy = Math.abs(this.dragCurrent.y - this.dragStart.y);

    if (dx > 8 || dy > 8) {
      const minX = Math.min(this.dragStart.x, this.dragCurrent.x);
      const maxX = Math.max(this.dragStart.x, this.dragCurrent.x);
      const minY = Math.min(this.dragStart.y, this.dragCurrent.y);
      const maxY = Math.max(this.dragStart.y, this.dragCurrent.y);

      if (!shiftKey) this.selectedSquadIds.clear();
      this.selectedBuildingId = null;

      for (const sq of this.sim.squads) {
        if (sq.team !== me || sq.underground || sq.embarkedInSquadId !== null) continue;
        const scr = this.renderer.worldToScreen(sq.pos, 1.2);
        if (scr.visible && scr.x >= minX && scr.x <= maxX && scr.y >= minY && scr.y <= maxY) {
          this.selectedSquadIds.add(sq.id);
        }
      }
      if (this.selectedSquadIds.size > 0) this.audio.playClick(520);
      return;
    }

    const worldPos = this.renderer.screenToWorld(this.dragCurrent.x, this.dragCurrent.y);
    if (!worldPos) return;

    const picked = this.findSquadNearWorld(worldPos, 'own', 4.4);
    if (picked) {
      const now = performance.now();
      const isDoubleClick = this.lastClickedSquadId === picked.id && now - this.lastClickTime < 360;
      this.lastClickTime = now;
      this.lastClickedSquadId = picked.id;

      this.selectedBuildingId = null;
      if (isDoubleClick) {
        this.selectedSquadIds.clear();
        for (const sq of this.sim.squads) {
          if (sq.team === me && sq.defId === picked.defId && sq.embarkedInSquadId === null) {
            this.selectedSquadIds.add(sq.id);
          }
        }
      } else if (shiftKey) {
        if (this.selectedSquadIds.has(picked.id)) this.selectedSquadIds.delete(picked.id);
        else this.selectedSquadIds.add(picked.id);
      } else {
        this.selectedSquadIds.clear();
        this.selectedSquadIds.add(picked.id);
      }
      this.audio.playClick(560);
      return;
    }

    // Check friendly buildings (HQ, F2, F3, Arsenal, Pillbox!)
    const pickedBldg = this.findBuildingNearWorld(worldPos, 'own', 2.2);
    if (pickedBldg) {
      this.selectBuildingById(pickedBldg.id, false);
      return;
    }

    if (!shiftKey) {
      this.selectedSquadIds.clear();
      this.selectedBuildingId = null;
    }
  }

  private matchesRelation(relation: 'own' | 'ally' | 'enemy', team: TeamId): boolean {
    if (!this.sim) return false;
    const me = this.me();
    if (relation === 'own') return team === me;
    if (relation === 'ally') return this.sim.isAllied(me, team);
    return this.sim.isEnemy(me, team);
  }

  private findSquadNearWorld(
    pos: Vec2,
    relation: 'own' | 'ally' | 'enemy',
    maxDist: number,
    excludeId?: number
  ): SquadState | null {
    if (!this.sim) return null;
    let best: SquadState | null = null;
    let bestD = maxDist;
    for (const sq of this.sim.squads) {
      if (
        !this.matchesRelation(relation, sq.team) ||
        sq.underground ||
        sq.embarkedInSquadId !== null ||
        sq.id === excludeId
      )
        continue;
      if (!sq.soldiers.some((s) => s.alive)) continue;
      const d = dist(pos, sq.pos);
      if (d < bestD) {
        bestD = d;
        best = sq;
      }
      for (const s of sq.soldiers) {
        if (!s.alive) continue;
        const sd = dist(pos, s.pos);
        if (sd < bestD) {
          bestD = sd;
          best = sq;
        }
      }
    }
    return best;
  }

  private findFriendlyTransportNearWorld(pos: Vec2, maxDist: number): SquadState | null {
    if (!this.sim) return null;
    const me = this.me();
    let best: SquadState | null = null;
    let bestD = maxDist;
    for (const sq of this.sim.squads) {
      if (sq.team !== me || sq.underground) continue;
      if (!getUnitDef(sq.defId).transportCapacity) continue;
      const d = dist(pos, sq.pos);
      if (d < bestD) {
        bestD = d;
        best = sq;
      }
    }
    return best;
  }

  private findBuildingNearWorld(
    pos: Vec2,
    relation: 'own' | 'ally' | 'enemy',
    extraRadius: number
  ): BuildingState | null {
    if (!this.sim) return null;
    const me = this.me();
    let best: BuildingState | null = null;
    let bestMargin = Infinity;
    for (const b of this.sim.buildings) {
      if (!this.matchesRelation(relation, b.team) || b.hp <= 0) continue;
      if (relation === 'enemy' && !this.sim.fog.isPosExplored(me, b.pos)) continue;
      const d = dist(pos, b.pos);
      if (d <= b.radius + extraRadius && d < bestMargin) {
        bestMargin = d;
        best = b;
      }
    }
    return best;
  }

  private findWireNearWorld(pos: Vec2, maxDist: number) {
    if (!this.sim) return null;
    let best = null;
    let bestD = maxDist;
    for (const w of this.sim.wires) {
      if (!w.active) continue;
      const abx = w.b.x - w.a.x;
      const abz = w.b.z - w.a.z;
      const lenSq = abx * abx + abz * abz;
      const t = lenSq > 1e-4 ? clamp(((pos.x - w.a.x) * abx + (pos.z - w.a.z) * abz) / lenSq, 0, 1) : 0;
      const cx = w.a.x + abx * t;
      const cz = w.a.z + abz * t;
      const d = Math.hypot(pos.x - cx, pos.z - cz);
      if (d < bestD) {
        bestD = d;
        best = w;
      }
    }
    return best;
  }
}
