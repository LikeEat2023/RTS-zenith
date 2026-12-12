import type { AbilityResult } from './abilities';
import { AIR_CONFIG, getUnitDef } from './factions';
import { clampToMap, resolveObstacleCollision } from './map';
import type { GameSimulation } from './simulation';
import {
  AirUnitKind,
  AirUnitState,
  GameCommand,
  SquadState,
  TeamId,
  Vec2,
  WeaponStats,
  clamp,
  dist,
} from './types';

/**
 * Poder aéreo Xiscar:
 *  - vtol_drop        Despliegue de tropas desde la base a CUALQUIER punto (VTOL vulnerable al soltar).
 *  - vtol_extract     Extracción rápida de la Guardia Humana (campo -> base).
 *  - vtol_uav_drop    VTOL de apoyo que suelta UAVs terrestres con ametralladora.
 *  - launch_kamikaze  Munición merodeadora (dron suicida).
 *  - call_cas         Pasada de Apoyo Aéreo Cercano (requiere mejora xis_cas_wing).
 *
 * Convención: una escuadra embarcada en una aeronave tiene embarkedInSquadId = -air.id
 * (los ids positivos siguen siendo Taladros de Transporte).
 */

export type AirCommand = Extract<
  GameCommand,
  { type: 'vtol_drop' | 'vtol_uav_drop' | 'vtol_extract' | 'vtol_medevac' | 'launch_kamikaze' | 'call_cas' }
>;

const FAIL = (reason: string): AbilityResult => ({ ok: false, reason });

// ------------------------------------------------------------------ helpers

function normalize(dx: number, dz: number): Vec2 {
  const len = Math.max(0.0001, Math.hypot(dx, dz));
  return { x: dx / len, z: dz / len };
}

function isLiveSquad(sq: SquadState | undefined): sq is SquadState {
  return !!sq && sq.soldiers.some((s) => s.alive);
}

export function canWeaponHitAir(weapon: WeaponStats): boolean {
  if (weapon.isMelee) return false;
  return (
    weapon.damageType === 'kinetic' ||
    weapon.damageType === 'thermal' ||
    weapon.damageType === 'explosive' ||
    weapon.damageType === 'corrosive'
  );
}

function checkXiscarsHq(sim: GameSimulation, team: TeamId): AbilityResult | null {
  if (sim.getTeamFaction(team) !== 'xiscars') return FAIL('Exclusivo de los Xiscars del Arca.');
  const hq = sim.getHQ(team);
  if (!hq || hq.hp <= 0) return FAIL('Módulo de Aterrizaje destruido: sin soporte aéreo.');
  return null;
}

function countAir(sim: GameSimulation, team: TeamId, kinds: AirUnitKind[]): number {
  return sim.airUnits.filter((a) => a.team === team && a.hp > 0 && kinds.includes(a.kind)).length;
}

function spawnAir(
  sim: GameSimulation,
  p: {
    team: TeamId;
    kind: AirUnitKind;
    origin: Vec2;
    target: Vec2;
    exit: Vec2;
    speed?: number;
    mission?: 'drop' | 'extract' | 'medevac';
    cargo?: number[];
    targetSquadId?: number;
    pickupSquadIds?: number[];
    medevacDownedId?: number;
  }
): AirUnitState {
  const cfg = AIR_CONFIG.units[p.kind];
  const dir = normalize(p.target.x - p.origin.x, p.target.z - p.origin.z);
  const air: AirUnitState = {
    id: sim.nextAirId++,
    team: p.team,
    kind: p.kind,
    pos: { ...p.origin },
    facing: Math.atan2(dir.x, dir.z),
    hp: cfg.hp,
    maxHp: cfg.hp,
    speed: p.speed ?? cfg.speed,
    phase: 'inbound',
    timer: 0,
    origin: { ...p.origin },
    target: { ...p.target },
    exit: { ...p.exit },
    cargoSquadIds: p.cargo ? [...p.cargo] : [],
    targetSquadId: p.targetSquadId,
    dir,
    fxTimer: 0,
    strafeTimer: 0,
    missilesLeft: p.kind === 'vtol_cas' ? AIR_CONFIG.cas.missiles : 0,
    salvoDone: false,
    mission: p.mission,
    pickupSquadIds: p.pickupSquadIds,
    medevacDownedId: p.medevacDownedId,
    announced: false,
  };
  sim.airUnits.push(air);
  return air;
}

function loadSquadIntoAir(sim: GameSimulation, sq: SquadState, air: AirUnitState): void {
  sim.cancelReinforcements(sq);
  sq.embarkedInSquadId = -air.id;
  sq.order = { type: 'idle' };
  sq.path = [];
  sq.isMoving = false;
  sq.isConstructing = false;
  sq.digging = null;
  sq.pos.x = air.pos.x;
  sq.pos.z = air.pos.z;
  air.cargoSquadIds.push(sq.id);
}

/** Baja las escuadras de la aeronave alrededor de `at`. */
function unloadAirCargo(sim: GameSimulation, air: AirUnitState, at: Vec2, restoreMorale: boolean): void {
  const cargo = [...air.cargoSquadIds];
  air.cargoSquadIds = [];
  cargo.forEach((cid, idx) => {
    const sq = sim.getSquad(cid);
    if (!isLiveSquad(sq)) return;
    const def = getUnitDef(sq.defId);
    const ang = air.facing + idx * Math.PI + Math.PI / 2;
    const spot = sim.nav.findNearestWalkablePos(
      { x: at.x + Math.cos(ang) * 4.5, z: at.z + Math.sin(ang) * 4.5 },
      def.role === 'vehicle' ? 'vehicle' : 'infantry'
    );
    sq.embarkedInSquadId = null;
    sq.pos = { ...spot };
    sq.order = { type: 'idle' };
    sq.path = [];
    sq.isMoving = false;
    for (const s of sq.soldiers) {
      if (!s.alive) continue;
      s.pos = resolveObstacleCollision({ x: spot.x + s.offsetX, z: spot.z + s.offsetZ }, def.radius, false, sim.map);
    }
    if (restoreMorale) sq.morale = Math.max(sq.morale, sq.moraleMax * 0.6);
  });
}

function removeAir(sim: GameSimulation, air: AirUnitState): void {
  const i = sim.airUnits.indexOf(air);
  if (i >= 0) sim.airUnits.splice(i, 1);
}

const KIND_LABEL: Record<AirUnitKind, string> = {
  vtol_transport: 'VTOL de transporte',
  vtol_uav: 'VTOL de apoyo (UAV)',
  vtol_cas: 'VTOL de ataque CAS',
  kamikaze: 'Dron kamikaze',
};

// ------------------------------------------------------------------ daño a aeronaves

export function destroyAir(
  sim: GameSimulation,
  air: AirUnitState,
  attackerTeam?: TeamId,
  attackerSquadId?: number
): void {
  removeAir(sim, air);
  air.hp = 0;

  // Cargamento perdido: si el VTOL cae antes de soltar a las tropas, mueren con él.
  let lostSquads = 0;
  for (const cid of air.cargoSquadIds) {
    const sq = sim.getSquad(cid);
    if (!sq) continue;
    let killed = 0;
    for (const s of sq.soldiers) {
      if (!s.alive) continue;
      s.alive = false;
      s.hp = 0;
      killed++;
    }
    sq.embarkedInSquadId = null;
    if (killed > 0) {
      lostSquads++;
      if (attackerTeam !== undefined) sim.stats.modelsKilled[attackerTeam] += killed;
    }
  }
  air.cargoSquadIds = [];

  // Si era un VTOL médico (medevac): si ya había levantado al herido (outbound), muere con la nave; si no, vuelve a quedar en el suelo.
  if (air.mission === 'medevac' && air.medevacDownedId !== undefined) {
    const downed = sim.getDowned(air.medevacDownedId);
    if (downed) {
      downed.vtolExtractingAirId = null;
      if (air.phase === 'outbound') {
        lostSquads++;
        sim.killDownedUnit(downed, 'VTOL médico derribado');
      }
    }
  }

  if (attackerSquadId !== undefined) {
    sim.awardSquadXp(attackerSquadId, air.kind === 'kamikaze' ? 12 : 55);
  }

  sim.emitEvent({ type: 'air_destroyed', pos: { ...air.pos }, team: air.team, kind: air.kind });
  sim.emitEvent({ type: 'impact', pos: { ...air.pos }, radius: air.kind === 'kamikaze' ? 2 : 4.5, damageType: 'explosive' });

  if (air.kind !== 'kamikaze') {
    sim.emitEvent({
      type: 'alert',
      team: air.team,
      pos: { ...air.pos },
      message:
        lostSquads > 0
          ? `¡${KIND_LABEL[air.kind]} derribado! Se perdió todo el cargamento.`
          : `¡${KIND_LABEL[air.kind]} derribado!`,
      severity: 'danger',
    });
    if (attackerTeam !== undefined && attackerTeam !== air.team) {
      sim.emitEvent({
        type: 'alert',
        team: attackerTeam,
        pos: { ...air.pos },
        message: `¡${KIND_LABEL[air.kind]} Xiscar derribado!`,
        severity: 'info',
      });
    }
  }
}

export function damageAirUnit(
  sim: GameSimulation,
  air: AirUnitState,
  rawDamage: number,
  armorPen: number,
  canDamageArmor: boolean,
  attackerTeam: TeamId,
  attackerSquadId?: number
): void {
  if (air.hp <= 0) return;
  const cfg = AIR_CONFIG.units[air.kind];
  const effArmor = clamp(cfg.armor - armorPen, 0, 60);
  let dmg = rawDamage * (1 - effArmor / 115);
  if (!canDamageArmor) dmg *= AIR_CONFIG.smallArmsFactor;
  air.hp -= dmg;
  if (air.hp <= 0) destroyAir(sim, air, attackerTeam, attackerSquadId);
}

/**
 * Mejor aeronave enemiga visible dentro de `range`. Los kamikazes y los VTOL
 * suspendidos (soltando/recogiendo tropas) son prioritarios: son el blanco ideal.
 */
export function findAirTarget(
  sim: GameSimulation,
  team: TeamId,
  from: Vec2,
  range: number
): { air: AirUnitState; priority: boolean } | null {
  let best: AirUnitState | null = null;
  let bestScore = Infinity;
  let bestPriority = false;
  for (const air of sim.airUnits) {
    if (air.hp <= 0 || !sim.isEnemy(team, air.team)) continue;
    const cfg = AIR_CONFIG.units[air.kind];
    const d = dist(from, air.pos);
    if (d > range + cfg.hitRadius) continue;
    if (!sim.fog.isPosVisible(team, air.pos)) continue;
    const priority = air.kind === 'kamikaze' || air.phase === 'deploying';
    const score = d - (priority ? 30 : 0);
    if (score < bestScore) {
      bestScore = score;
      best = air;
      bestPriority = priority;
    }
  }
  return best ? { air: best, priority: bestPriority } : null;
}

// ------------------------------------------------------------------ comandos

export function dispatchAirCommand(sim: GameSimulation, cmd: AirCommand): AbilityResult {
  const gate = checkXiscarsHq(sim, cmd.team);
  if (gate) return gate;
  const hq = sim.getHQ(cmd.team)!;
  const res = sim.resources[cmd.team];

  switch (cmd.type) {
    // ============================================================ DESPLIEGUE DE TROPAS
    case 'vtol_drop': {
      if (res.vtolCooldown > 0) return FAIL(`Flota VTOL en recarga (${Math.ceil(res.vtolCooldown)}s).`);
      if (countAir(sim, cmd.team, ['vtol_transport', 'vtol_uav']) >= AIR_CONFIG.maxActiveTransports) {
        return FAIL('Todos los VTOL de transporte están en vuelo.');
      }
      if (res.req < AIR_CONFIG.drop.costReq) return FAIL(`Necesitás ${AIR_CONFIG.drop.costReq} Requisa para el despliegue.`);

      let lastReason = 'Seleccioná infantería cerca del Módulo de Aterrizaje.';
      const picked: SquadState[] = [];
      for (const id of cmd.squadIds) {
        if (picked.length >= AIR_CONFIG.drop.capacity) break;
        const sq = sim.getSquad(id);
        if (!isLiveSquad(sq) || sq.team !== cmd.team) continue;
        if (sq.underground || sq.embarkedInSquadId !== null) continue;
        if (sq.isRetreating || sq.moraleState === 'routing') {
          lastReason = 'Escuadra en retirada o pánico.';
          continue;
        }
        if (getUnitDef(sq.defId).role === 'vehicle') {
          lastReason = 'El VTOL de transporte solo carga infantería (los UAV usan [X]).';
          continue;
        }
        if (dist(sq.pos, hq.pos) > AIR_CONFIG.drop.loadRadius) {
          lastReason = `Acercá las escuadras al Módulo de Aterrizaje (≤${AIR_CONFIG.drop.loadRadius}m) para abordar el VTOL.`;
          continue;
        }
        picked.push(sq);
      }
      if (picked.length === 0) return FAIL(lastReason);

      const dropPos = sim.nav.findNearestWalkablePos(clampToMap(cmd.targetPos, 6, sim.map), 'infantry');
      if (dist(dropPos, hq.pos) < 14) return FAIL('Destino demasiado cerca de la base: caminen.');

      res.req -= AIR_CONFIG.drop.costReq;
      res.vtolCooldown = AIR_CONFIG.drop.cooldown;
      const air = spawnAir(sim, {
        team: cmd.team,
        kind: 'vtol_transport',
        origin: hq.pos,
        target: dropPos,
        exit: hq.pos,
        mission: 'drop',
      });
      for (const sq of picked) loadSquadIntoAir(sim, sq, air);
      sim.emitEvent({
        type: 'alert',
        team: cmd.team,
        pos: { ...hq.pos },
        message: 'VTOL despegando con tropas. Vulnerable al soltarlas: cubrí la zona.',
        severity: 'info',
      });
      return { ok: true };
    }

    // ============================================================ EXTRACCIÓN
    case 'vtol_extract': {
      if (res.vtolCooldown > 0) return FAIL(`Flota VTOL en recarga (${Math.ceil(res.vtolCooldown)}s).`);
      if (countAir(sim, cmd.team, ['vtol_transport', 'vtol_uav']) >= AIR_CONFIG.maxActiveTransports) {
        return FAIL('Todos los VTOL de transporte están en vuelo.');
      }
      const ex = AIR_CONFIG.extract;
      if (res.req < ex.costReq || res.alloy < ex.costAlloy) {
        return FAIL(`Extracción: ${ex.costReq}R ${ex.costAlloy}A.`);
      }

      let lastReason = 'Solo la Guardia Humana puede solicitar extracción por VTOL.';
      const picked: SquadState[] = [];
      for (const id of cmd.squadIds) {
        if (picked.length >= ex.capacity) break;
        const sq = sim.getSquad(id);
        if (!isLiveSquad(sq) || sq.team !== cmd.team) continue;
        if (sq.underground || sq.embarkedInSquadId !== null) continue;
        if (!getUnitDef(sq.defId).canRequestExtraction) continue;
        // Ya hay un VTOL en camino a recogerla
        if (sim.airUnits.some((a) => a.team === cmd.team && a.pickupSquadIds?.includes(sq.id) && a.hp > 0)) {
          lastReason = 'Ya hay un VTOL en camino a recoger esa escuadra.';
          continue;
        }
        picked.push(sq);
      }
      if (picked.length === 0) return FAIL(lastReason);

      // Punto de recogida = centroide de las escuadras (terreno transitable)
      const cx = picked.reduce((a, s) => a + s.pos.x, 0) / picked.length;
      const cz = picked.reduce((a, s) => a + s.pos.z, 0) / picked.length;
      const lz = sim.nav.findNearestWalkablePos({ x: cx, z: cz }, 'infantry');

      res.req -= ex.costReq;
      res.alloy -= ex.costAlloy;
      res.vtolCooldown = AIR_CONFIG.drop.cooldown;
      spawnAir(sim, {
        team: cmd.team,
        kind: 'vtol_transport',
        origin: hq.pos,
        target: lz,
        exit: hq.rallyPoint,
        speed: ex.speed,
        mission: 'extract',
        pickupSquadIds: picked.map((s) => s.id),
      });

      // La escuadra corre al punto de recogida (si no está ya ahí)
      for (const sq of picked) {
        if (dist(sq.pos, lz) > 6) {
          sq.order = { type: 'move', targetPos: { ...lz } };
          sq.path = sim.nav.findPath(sq.pos, lz, 'infantry');
        }
      }
      sim.emitEvent({
        type: 'alert',
        team: cmd.team,
        pos: { ...lz },
        message: 'Extracción solicitada: mantené la posición, el VTOL llega en segundos.',
        severity: 'warning',
      });
      return { ok: true };
    }

    // ============================================================ EXTRACCIÓN MÉDICA DE HERIDO EN ESTASIS
    case 'vtol_medevac': {
      if (res.vtolCooldown > 0) return FAIL(`Flota VTOL en recarga (${Math.ceil(res.vtolCooldown)}s).`);
      if (countAir(sim, cmd.team, ['vtol_transport', 'vtol_uav']) >= AIR_CONFIG.maxActiveTransports) {
        return FAIL('Todos los VTOL de transporte están en vuelo.');
      }
      const ex = AIR_CONFIG.extract;
      if (res.req < ex.costReq || res.alloy < ex.costAlloy) {
        return FAIL(`Extracción médica: ${ex.costReq}R ${ex.costAlloy}A.`);
      }
      const downed = sim.getDowned(cmd.downedId);
      if (!downed || downed.team !== cmd.team || downed.faction !== 'xiscars') {
        return FAIL('Herido Xiscar no encontrado.');
      }
      if (downed.carrierSquadId !== null || downed.vtolExtractingAirId !== null) {
        return FAIL('Ese herido ya está siendo rescatado.');
      }

      const lz = sim.nav.findNearestWalkablePos(downed.pos, 'infantry');
      res.req -= ex.costReq;
      res.alloy -= ex.costAlloy;
      res.vtolCooldown = AIR_CONFIG.drop.cooldown;

      const air = spawnAir(sim, {
        team: cmd.team,
        kind: 'vtol_transport',
        origin: hq.pos,
        target: lz,
        exit: hq.rallyPoint,
        speed: ex.speed,
        mission: 'medevac',
        medevacDownedId: downed.id,
      });
      downed.vtolExtractingAirId = air.id;
      downed.everPickedUp = true;

      sim.emitEvent({
        type: 'alert',
        team: cmd.team,
        pos: { ...lz },
        message: 'VTOL de extracción médica en camino al herido en estasis.',
        severity: 'info',
      });
      return { ok: true };
    }

    // ============================================================ UAVs AEROTRANSPORTADOS
    case 'vtol_uav_drop': {
      if (!sim.getBuildingByKind(cmd.team, 'tier2', true)) {
        return FAIL('Requiere el Barracón de Élite Humana [F2] para operar los UAV.');
      }
      if (res.uavCooldown > 0) return FAIL(`VTOL de apoyo en recarga (${Math.ceil(res.uavCooldown)}s).`);
      if (countAir(sim, cmd.team, ['vtol_transport', 'vtol_uav']) >= AIR_CONFIG.maxActiveTransports) {
        return FAIL('Todos los VTOL de transporte están en vuelo.');
      }
      const uav = AIR_CONFIG.uav;
      const uavDef = getUnitDef('xiscars_uav');
      const aliveUav = sim.squads.filter((s) => s.team === cmd.team && s.defId === 'xiscars_uav' && isLiveSquad(s)).length;
      if (aliveUav >= uav.maxSquads) return FAIL(`Máximo ${uav.maxSquads} escuadras de UAV a la vez.`);
      if (res.req < uav.costReq || res.alloy < uav.costAlloy) {
        return FAIL(`UAV: ${uav.costReq}R ${uav.costAlloy}A.`);
      }
      if (res.popUsed + uavDef.popCost > res.popMax) return FAIL('Límite de población alcanzado.');

      const dropPos = sim.nav.findNearestWalkablePos(clampToMap(cmd.targetPos, 6, sim.map), 'vehicle');
      if (dist(dropPos, hq.pos) < 14) return FAIL('Destino demasiado cerca de la base.');

      res.req -= uav.costReq;
      res.alloy -= uav.costAlloy;
      res.uavCooldown = uav.cooldown;

      const squad = sim.spawnSquad(cmd.team, 'xiscars_uav', hq.pos);
      const air = spawnAir(sim, {
        team: cmd.team,
        kind: 'vtol_uav',
        origin: hq.pos,
        target: dropPos,
        exit: hq.pos,
        mission: 'drop',
      });
      loadSquadIntoAir(sim, squad, air);
      sim.emitEvent({
        type: 'alert',
        team: cmd.team,
        pos: { ...hq.pos },
        message: 'VTOL de apoyo en camino con 2 UAV. Es vulnerable mientras los suelta.',
        severity: 'info',
      });
      return { ok: true };
    }

    // ============================================================ KAMIKAZE
    case 'launch_kamikaze': {
      if (!sim.getBuildingByKind(cmd.team, 'tier2', true)) {
        return FAIL('Requiere el Barracón de Élite Humana [F2] para lanzar drones suicidas.');
      }
      const kz = AIR_CONFIG.kamikaze;
      if (res.kamikazeCooldown > 0) return FAIL(`Drones en recarga (${Math.ceil(res.kamikazeCooldown)}s).`);
      if (countAir(sim, cmd.team, ['kamikaze']) >= kz.maxActive) return FAIL(`Máximo ${kz.maxActive} drones en vuelo.`);
      if (res.req < kz.costReq || res.alloy < kz.costAlloy) return FAIL(`Dron suicida: ${kz.costReq}R ${kz.costAlloy}A.`);

      let target = clampToMap(cmd.targetPos, 2, sim.map);
      let targetSquadId: number | undefined;
      if (cmd.targetSquadId !== undefined) {
        const t = sim.getSquad(cmd.targetSquadId);
        if (isLiveSquad(t) && sim.isEnemy(cmd.team, t.team) && !t.underground && t.embarkedInSquadId === null) {
          targetSquadId = t.id;
          target = { ...t.pos };
        }
      }

      // Se lanza desde la retaguardia (Módulo) o desde un VTOL aliado más cercano al objetivo
      let origin: Vec2 = { ...hq.pos };
      let best = dist(hq.pos, target);
      for (const a of sim.airUnits) {
        if (a.team !== cmd.team || a.hp <= 0 || a.kind === 'kamikaze') continue;
        const d = dist(a.pos, target);
        if (d < best) {
          best = d;
          origin = { ...a.pos };
        }
      }
      if (best > kz.maxRange) return FAIL('Objetivo fuera del alcance de los drones.');

      res.req -= kz.costReq;
      res.alloy -= kz.costAlloy;
      res.kamikazeCooldown = kz.cooldown;
      spawnAir(sim, {
        team: cmd.team,
        kind: 'kamikaze',
        origin,
        target,
        exit: target,
        targetSquadId,
      });
      return { ok: true };
    }

    // ============================================================ CAS
    case 'call_cas': {
      if (!sim.hasUpgrade(cmd.team, 'xis_cas_wing')) {
        return FAIL('Investigá el Ala de Apoyo Aéreo Cercano (CAS) en el Arsenal [F4].');
      }
      const cas = AIR_CONFIG.cas;
      if (res.casCooldown > 0) return FAIL(`CAS en recarga (${Math.ceil(res.casCooldown)}s).`);
      if (res.nacar < cas.costNacar) return FAIL(`Necesitás ${cas.costNacar} Nácar Negro para el CAS.`);

      const target = clampToMap(cmd.targetPos, 4, sim.map);
      // La pasada usa la orientación elegida (o entra desde la base hacia el objetivo por defecto)
      let dir: Vec2;
      if (cmd.facing !== undefined && Number.isFinite(cmd.facing)) {
        dir = { x: Math.sin(cmd.facing), z: Math.cos(cmd.facing) };
      } else {
        dir = normalize(target.x - hq.pos.x, target.z - hq.pos.z);
        if (dist(target, hq.pos) < 8) dir = sim.getForwardDirFromHq(cmd.team);
      }
      const origin = { x: target.x - dir.x * cas.approachDist, z: target.z - dir.z * cas.approachDist };
      const exit = { x: target.x + dir.x * cas.exitDist, z: target.z + dir.z * cas.exitDist };

      res.nacar -= cas.costNacar;
      res.casCooldown = cas.cooldown;
      spawnAir(sim, { team: cmd.team, kind: 'vtol_cas', origin, target, exit });

      for (const eTeam of sim.getEnemiesOf(cmd.team)) {
        sim.emitEvent({
          type: 'alert',
          team: eTeam,
          pos: { ...target },
          message: '¡ALERTA! Aeronave de ataque Xiscar en aproximación: ¡dispersá y disparale!',
          severity: 'danger',
        });
      }
      sim.emitEvent({
        type: 'alert',
        team: cmd.team,
        pos: { ...target },
        message: 'CAS en camino: pasada de cañones y misiles sobre la zona.',
        severity: 'info',
      });
      return { ok: true };
    }
  }
}

// ------------------------------------------------------------------ simulación por tick

/** Avanza hacia `dest`. Devuelve true si llegó. */
function flyToward(air: AirUnitState, dest: Vec2, dt: number): boolean {
  const dx = dest.x - air.pos.x;
  const dz = dest.z - air.pos.z;
  const d = Math.hypot(dx, dz);
  const step = air.speed * dt;
  if (d <= step || d < 0.001) {
    air.pos.x = dest.x;
    air.pos.z = dest.z;
    return true;
  }
  air.dir = { x: dx / d, z: dz / d };
  air.facing = Math.atan2(air.dir.x, air.dir.z);
  air.pos.x += air.dir.x * step;
  air.pos.z += air.dir.z * step;
  return false;
}

function announceToEnemies(sim: GameSimulation, air: AirUnitState, message: string): void {
  if (air.announced) return;
  for (const eTeam of sim.getEnemiesOf(air.team)) {
    if (!sim.fog.isPosVisible(eTeam, air.pos)) continue;
    air.announced = true;
    sim.emitEvent({ type: 'alert', team: eTeam, pos: { ...air.pos }, message, severity: 'danger' });
  }
}

function updateTransport(sim: GameSimulation, air: AirUnitState, dt: number): void {
  const isExtract = air.mission === 'extract';
  const isMedevac = air.mission === 'medevac';
  switch (air.phase) {
    case 'inbound': {
      if (flyToward(air, air.target, dt)) {
        air.phase = 'deploying';
        air.timer =
          isExtract || isMedevac
            ? AIR_CONFIG.extract.hoverTime
            : air.kind === 'vtol_uav'
              ? AIR_CONFIG.uav.hoverTime
              : AIR_CONFIG.drop.hoverTime;
      }
      break;
    }
    case 'deploying': {
      // Suspendido en el aire: VULNERABLE al fuego terrestre
      air.timer -= dt;
      announceToEnemies(
        sim,
        air,
        isMedevac
          ? '¡VTOL médico Xiscar rescatando un herido en estasis! ¡Derribalo!'
          : isExtract
            ? '¡VTOL Xiscar recogiendo tropas! Está expuesto: ¡derribalo!'
            : '¡VTOL Xiscar desplegando tropas! Está expuesto: ¡derribalo!'
      );
      if (air.timer > 0) break;

      if (isMedevac) {
        const downed = air.medevacDownedId !== undefined ? sim.getDowned(air.medevacDownedId) : undefined;
        if (downed) {
          downed.vtolExtractingAirId = air.id;
          sim.emitEvent({
            type: 'alert',
            team: air.team,
            pos: { ...air.pos },
            message: 'Herido en estasis asegurado: VTOL médico regresando a la base.',
            severity: 'info',
          });
        }
      } else if (isExtract) {
        let loaded = 0;
        for (const id of air.pickupSquadIds ?? []) {
          const sq = sim.getSquad(id);
          if (!isLiveSquad(sq) || sq.underground || sq.embarkedInSquadId !== null) continue;
          if (dist(sq.pos, air.pos) > AIR_CONFIG.extract.pickupRadius) continue;
          loadSquadIntoAir(sim, sq, air);
          loaded++;
        }
        sim.emitEvent({
          type: 'alert',
          team: air.team,
          pos: { ...air.pos },
          message: loaded > 0 ? 'Escuadra extraída: regresando a la base.' : 'Extracción abortada: nadie llegó al punto de recogida.',
          severity: loaded > 0 ? 'info' : 'warning',
        });
      } else {
        unloadAirCargo(sim, air, air.target, false);
        sim.emitEvent({ type: 'vtol_deploy', pos: { ...air.target }, radius: 6, team: air.team, kind: air.kind });
        sim.emitEvent({
          type: 'alert',
          team: air.team,
          pos: { ...air.target },
          message: air.kind === 'vtol_uav' ? 'UAV desplegado en el campo.' : 'Tropas desplegadas desde el aire.',
          severity: 'info',
        });
      }
      air.phase = 'outbound';
      break;
    }
    case 'outbound': {
      if (flyToward(air, air.exit, dt)) {
        if (isMedevac && air.medevacDownedId !== undefined) {
          const downed = sim.getDowned(air.medevacDownedId);
          if (downed) {
            downed.vtolExtractingAirId = null;
            sim.completeDownedRescue(downed, air.exit);
            sim.emitEvent({ type: 'vtol_deploy', pos: { ...air.exit }, radius: 6, team: air.team, kind: air.kind });
          }
        } else if (air.cargoSquadIds.length > 0) {
          unloadAirCargo(sim, air, air.exit, true);
          sim.emitEvent({ type: 'vtol_deploy', pos: { ...air.exit }, radius: 6, team: air.team, kind: air.kind });
        }
        removeAir(sim, air);
      }
      break;
    }
    default:
      break;
  }
}

function detonateKamikaze(sim: GameSimulation, air: AirUnitState): void {
  const kz = AIR_CONFIG.kamikaze;
  sim.applyAreaDamage(
    air.pos,
    kz.blastRadius,
    kz.damage,
    kz.armorPenetration,
    kz.moraleDamage,
    air.team,
    'explosive',
    false,
    undefined,
    true,
    kz.buildingBonus
  );
  sim.emitEvent({ type: 'impact', pos: { ...air.pos }, radius: kz.blastRadius, damageType: 'explosive' });
  removeAir(sim, air);
}

function updateKamikaze(sim: GameSimulation, air: AirUnitState, dt: number): void {
  const kz = AIR_CONFIG.kamikaze;
  if (air.targetSquadId !== undefined) {
    const t = sim.getSquad(air.targetSquadId);
    if (isLiveSquad(t) && !t.underground && t.embarkedInSquadId === null) {
      air.target = { ...t.pos };
    } else {
      air.targetSquadId = undefined; // perdió al blanco: va al último punto conocido
    }
  }
  announceToEnemies(sim, air, '¡Dron kamikaze entrante! Derribalo antes de que impacte.');
  const arrived = flyToward(air, air.target, dt);
  if (arrived || dist(air.pos, air.target) <= kz.triggerRadius) {
    detonateKamikaze(sim, air);
  }
}

function updateCas(sim: GameSimulation, air: AirUnitState, dt: number): void {
  const cas = AIR_CONFIG.cas;
  // Posición longitudinal respecto al objetivo: >0 = todavía falta, <0 = ya pasó
  const along = (air.target.x - air.pos.x) * air.dir.x + (air.target.z - air.pos.z) * air.dir.z;

  switch (air.phase) {
    case 'inbound': {
      air.pos.x += air.dir.x * air.speed * dt;
      air.pos.z += air.dir.z * air.speed * dt;
      if (along <= cas.strafeStartDist) {
        air.phase = 'strafing';
        air.speed = cas.strafeSpeed;
        air.strafeTimer = 0;
        air.timer = 0;
      }
      break;
    }
    case 'strafing': {
      air.pos.x += air.dir.x * air.speed * dt;
      air.pos.z += air.dir.z * air.speed * dt;

      // Cañones rotativos: barren la franja bajo la trayectoria
      air.strafeTimer -= dt;
      while (air.strafeTimer <= 0) {
        air.strafeTimer += cas.cannonInterval;
        const gun: Vec2 = {
          x: air.pos.x + air.dir.x * cas.gunLead,
          z: air.pos.z + air.dir.z * cas.gunLead,
        };
        sim.applyAreaDamage(
          gun,
          cas.cannonRadius,
          cas.cannonDamage,
          cas.cannonArmorPen,
          cas.cannonMorale,
          air.team,
          'kinetic',
          false,
          undefined,
          false,
          1.0
        );
        sim.emitEvent({
          type: 'weapon_fire',
          from: { ...air.pos },
          to: gun,
          damageType: 'kinetic',
          team: air.team,
          isMachineGun: true,
        });
      }

      // Misiles guiados: salva repartida sobre el objetivo
      if (air.missilesLeft > 0 && along <= cas.missileRange) {
        air.timer -= dt;
        if (air.timer <= 0) {
          air.timer = cas.missileInterval;
          const idx = cas.missiles - air.missilesLeft;
          const alongOff = (idx - (cas.missiles - 1) / 2) * (cas.missileSpacing * 2.1);
          const lateral = (idx % 2 === 0 ? -1 : 1) * 2.6;
          const aim: Vec2 = {
            x: air.target.x + air.dir.x * alongOff - air.dir.z * lateral,
            z: air.target.z + air.dir.z * alongOff + air.dir.x * lateral,
          };
          sim.spawnProjectile({
            team: air.team,
            sourcePos: { ...air.pos },
            targetPos: aim,
            speed: cas.missileSpeed,
            damage: cas.missileDamage,
            armorPenetration: cas.missileArmorPen,
            moraleDamage: cas.missileMorale,
            aoeRadius: cas.missileRadius,
            damageType: 'explosive',
            canDamageArmor: true,
            buildingBonus: 1.5,
            ignoresCover: true,
            arcHeight: 3.0,
          });
          sim.emitEvent({ type: 'weapon_fire', from: { ...air.pos }, to: aim, damageType: 'explosive', team: air.team });
          air.missilesLeft--;
          if (air.missilesLeft <= 0) air.salvoDone = true;
        }
      }

      if (along <= -cas.strafeEndDist) {
        air.phase = 'outbound';
        air.speed = cas.speed * 1.2;
        air.missilesLeft = 0;
        air.salvoDone = true;
      }
      break;
    }
    case 'outbound': {
      air.pos.x += air.dir.x * air.speed * dt;
      air.pos.z += air.dir.z * air.speed * dt;
      if (along <= -(cas.exitDist - 10)) removeAir(sim, air);
      break;
    }
    default:
      break;
  }
}

export function updateAirUnits(sim: GameSimulation, dt: number): void {
  if (sim.airUnits.length === 0) return;
  for (const air of [...sim.airUnits]) {
    if (!sim.airUnits.includes(air) || air.hp <= 0) continue;
    air.fxTimer += dt;
    if (air.kind === 'kamikaze') updateKamikaze(sim, air, dt);
    else if (air.kind === 'vtol_cas') updateCas(sim, air, dt);
    else updateTransport(sim, air, dt);
  }
}
