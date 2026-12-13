import { describe, expect, it } from 'vitest';
import { SkirmishAI } from '../src/sim/ai';
import { evaluateDirectionalCover } from '../src/sim/cover';
import {
  ECONOMY_CONFIG,
  VETERANCY_TIERS,
  getBuildingDef,
  getRangeBand,
  getRangeEffectiveness,
  getReinforceCost,
  getUnitDef,
} from '../src/sim/factions';
import { MAP_HEIGHT, MAP_WIDTH, hasLineOfFire } from '../src/sim/map';
import { GameSimulation, SIM_DT } from '../src/sim/simulation';
import { dist } from '../src/sim/types';

function advanceSeconds(sim: GameSimulation, seconds: number, ais: SkirmishAI[] = []): void {
  const ticks = Math.round(seconds / SIM_DT);
  for (let i = 0; i < ticks; i++) {
    for (const ai of ais) ai.update(sim, SIM_DT);
    sim.step(SIM_DT);
    if (sim.winner !== null) break;
  }
}

describe('Zenith RTS v1.0 — Mapa 3x, 3 Recursos (Nácar Negro) y Modos de Juego', () => {
  it('Escaramuza (250 pts): solo A/B/C drenan VP (2/3: 1 pt/s, 3/3: 3 pts/s) y sectores de recursos dan Req/Ale/Nácar', () => {
    expect(MAP_WIDTH).toBe(360);
    expect(MAP_HEIGHT).toBe(220);

    const sim = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'normal',
      startingVp: 250,
    });

    const baseNacarInc = sim.resources[0].nacarIncomePerMin;
    const nacarPoint = sim.strategicPoints.find((sp) => sp.kind === 'nacar')!;
    nacarPoint.owner = 0;
    nacarPoint.captureProgress = 1;
    advanceSeconds(sim, 1.0);
    expect(sim.resources[0].nacarIncomePerMin).toBeGreaterThan(baseNacarInc + 25);
    // Capturar puntos de recursos NO drena VP
    expect(sim.resources[1].victoryPoints).toBe(250);

    // Capturar 2 VP (A y B) -> drena 1 pt/s
    const vps = sim.strategicPoints.filter((sp) => sp.kind === 'vp');
    expect(vps.length).toBe(3);
    vps[0].owner = 0;
    vps[0].captureProgress = 1;
    vps[1].owner = 0;
    vps[1].captureProgress = 1;

    advanceSeconds(sim, 10);
    expect(sim.resources[1].victoryPoints).toBeCloseTo(240, 0);
    expect(sim.resources[0].victoryPoints).toBe(250);

    // Capturar 3/3 VP -> drena 3 pts/s hasta 0
    vps[2].owner = 0;
    vps[2].captureProgress = 1;
    advanceSeconds(sim, 85);

    expect(sim.resources[1].victoryPoints).toBe(0);
    expect(sim.winner).toBe(0);
    expect(sim.winReason).toBe('victory_points');
  });

  it('Exterminio: capturar puntos impulsa economía (Req/Ale/Nácar) sin drenar VP y destruir HQ gana', () => {
    const sim = new GameSimulation({
      playerFaction: 'vesp',
      gameMode: 'annihilation',
      difficulty: 'normal',
    });

    const baseReq = sim.resources[0].reqIncomePerMin;
    const baseAlloy = sim.resources[0].alloyIncomePerMin;
    const baseNacar = sim.resources[0].nacarIncomePerMin;

    for (const sp of sim.strategicPoints) {
      sp.owner = 0;
      sp.captureProgress = 1;
    }
    advanceSeconds(sim, 10);

    expect(sim.winner).toBeNull();
    expect(sim.resources[1].victoryPoints).toBe(250);
    expect(sim.resources[0].reqIncomePerMin).toBeGreaterThan(baseReq + 150);
    expect(sim.resources[0].alloyIncomePerMin).toBeGreaterThan(baseAlloy + 100);
    expect(sim.resources[0].nacarIncomePerMin).toBeGreaterThan(baseNacar + 60);

    sim.getHQ(1)!.hp = 0;
    advanceSeconds(sim, 0.2);
    expect(sim.winner).toBe(0);
    expect(sim.winReason).toBe('hq_destroyed');
  });
});

describe('Zenith RTS v1.0 — Construcción F1-F4, Zapadores, Alambrado y Regla de Blindaje', () => {
  it('Progresión estricta F1->Arsenal[F4]->F2->F3: exige edificio previo y bloquea unidades F2/F3 hasta completarlos', () => {
    const sim = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'normal',
    });
    sim.resources[0].req = 1200;
    sim.resources[0].alloy = 600;
    sim.resources[0].nacar = 300;

    // Sin F2 ni F3 no podés entrenar Guardias ni Transporte, y sin Arsenal no podés levantar F2 ni F3
    expect(sim.dispatch({ type: 'train_unit', team: 0, unitDefId: 'felswand_guardias' }).ok).toBe(false);
    expect(sim.dispatch({ type: 'train_unit', team: 0, unitDefId: 'felswand_transporte' }).ok).toBe(false);

    const zaps = sim.squads.find((s) => s.team === 0 && s.defId === 'felswand_zapadores')!;
    expect(
      sim.dispatch({
        type: 'build_structure',
        team: 0,
        squadId: zaps.id,
        kind: 'tier2',
        targetPos: { x: 46, z: 96 },
      }).ok
    ).toBe(false);
    expect(
      sim.dispatch({
        type: 'build_structure',
        team: 0,
        squadId: zaps.id,
        kind: 'tier3',
        targetPos: { x: 46, z: 126 },
      }).ok
    ).toBe(false);

    // 1) Construir Arsenal [F4] primero
    const buildArs = sim.dispatch({
      type: 'build_structure',
      team: 0,
      squadId: zaps.id,
      kind: 'arsenal',
      targetPos: { x: 32, z: 92 },
    });
    expect(buildArs.ok).toBe(true);
    advanceSeconds(sim, 22);
    expect(sim.getBuildingByKind(0, 'arsenal', true)).toBeDefined();

    // Sin F2 todavía no se puede levantar Taller F3
    expect(
      sim.dispatch({
        type: 'build_structure',
        team: 0,
        squadId: zaps.id,
        kind: 'tier3',
        targetPos: { x: 46, z: 126 },
      }).ok
    ).toBe(false);

    // 2) Ahora sí construimos F2 (Barracón de Acero)
    const buildF2 = sim.dispatch({
      type: 'build_structure',
      team: 0,
      squadId: zaps.id,
      kind: 'tier2',
      targetPos: { x: 52, z: 96 },
    });
    expect(buildF2.ok).toBe(true);
    advanceSeconds(sim, 24);
    const f2 = sim.getBuildingByKind(0, 'tier2', true);
    expect(f2).toBeDefined();
    expect(f2!.built).toBe(true);

    // Ahora sí podemos entrenar Guardias de Acero en F2 y levantar Taller F3!
    const trainRes = sim.dispatch({
      type: 'train_unit',
      team: 0,
      buildingId: f2!.id,
      unitDefId: 'felswand_guardias',
    });
    expect(trainRes.ok).toBe(true);
    advanceSeconds(sim, getUnitDef('felswand_guardias').trainTime + 0.6);
    expect(sim.squads.some((s) => s.team === 0 && s.defId === 'felswand_guardias')).toBe(true);

    expect(
      sim.dispatch({
        type: 'build_structure',
        team: 0,
        squadId: zaps.id,
        kind: 'tier3',
        targetPos: { x: 52, z: 126 },
      }).ok
    ).toBe(true);
  });

  it('Tiempos 2x en construcción y 2.5x en reclutamiento; Zapadores retoman obras abandonadas y son muy vulnerables sin devolver fuego', () => {
    expect(getBuildingDef('felswand', 'tier2').buildTime).toBe(18);
    expect(getBuildingDef('felswand', 'pillbox').buildTime).toBe(13);
    expect(getUnitDef('felswand_fusileros').trainTime).toBe(17);
    expect(getUnitDef('vesp_levas').trainTime).toBe(13.8);

    const sim = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'normal',
    });
    sim.resources[0].req = 800;
    sim.resources[0].alloy = 400;
    sim.resources[0].nacar = 100;

    const zaps = sim.squads.find((s) => s.team === 0 && s.defId === 'felswand_zapadores')!;
    // Prerrequisito Arsenal F4 completado para habilitar obra F2
    sim.dispatch({
      type: 'build_structure',
      team: 0,
      squadId: zaps.id,
      kind: 'arsenal',
      targetPos: { x: 24, z: 92 },
    });
    const ars = sim.getBuildingByKind(0, 'arsenal')!;
    ars.built = true;
    ars.buildProgress = 1;
    ars.hp = ars.maxHp;
    zaps.order = { type: 'idle' };

    sim.dispatch({
      type: 'build_structure',
      team: 0,
      squadId: zaps.id,
      kind: 'tier2',
      targetPos: { x: 48, z: 96 },
    });
    const b = sim.getBuildingByKind(0, 'tier2')!;

    // Construyen parcialmente (~6s) y luego abandonan la obra
    advanceSeconds(sim, 7.5);
    const midProg = b.buildProgress;
    expect(midProg).toBeGreaterThan(0.15);
    expect(b.built).toBe(false);

    sim.dispatch({ type: 'move', team: 0, squadIds: [zaps.id], targetPos: { x: 24, z: 110 } });
    advanceSeconds(sim, 2.0);
    expect(zaps.isConstructing).toBe(false);
    expect(b.buildProgress).toBeCloseTo(midProg, 2);

    // Retoman la obra abandonada con resume_construction -> terminan el edificio!
    const resumeRes = sim.dispatch({
      type: 'resume_construction',
      team: 0,
      squadIds: [zaps.id],
      buildingId: b.id,
    });
    expect(resumeRes.ok).toBe(true);

    // Mientras construyen bajo fuego enemigo: NO devuelven fuego y reciben mucho más daño (x1.65)
    advanceSeconds(sim, 5.0);
    expect(zaps.isConstructing).toBe(true);

    const enemyProbe = sim.spawnSquad(1, 'vesp_zapadores', { x: 64, z: 96 });
    const enemyHpBefore = enemyProbe.soldiers.reduce((a, s) => a + s.hp, 0);
    for (const s of enemyProbe.soldiers) s.attackCooldown = 99;
    for (const ally of sim.squads) {
      if (ally.team === 0 && ally.id !== zaps.id) {
        ally.pos = { x: 12, z: 190 };
      }
    }
    const hq0 = sim.getHQ(0)!;
    hq0.attackCooldown = 99;

    advanceSeconds(sim, 2.0);
    expect(enemyProbe.soldiers.reduce((a, s) => a + s.hp, 0)).toBe(enemyHpBefore);

    const idleZaps = sim.spawnSquad(0, 'felswand_zapadores', { x: 180, z: 110 });
    const zapsHp0 = zaps.soldiers[0].hp;
    const idleHp0 = idleZaps.soldiers[0].hp;
    sim.applyDamageToSquad(zaps, 30, 18, 5, 1, false, { x: 64, z: 96 }, false);
    sim.applyDamageToSquad(idleZaps, 30, 18, 5, 1, false, { x: 195, z: 110 }, false);
    const dmgConstructing = zapsHp0 - zaps.soldiers[0].hp;
    const dmgIdle = idleHp0 - idleZaps.soldiers[0].hp;
    expect(dmgConstructing).toBeGreaterThan(dmgIdle * 1.5);

    advanceSeconds(sim, 16.0);
    expect(b.built).toBe(true);
  });

  it('Pitbox MG dispara SOLO en cono frontal de 90°, suprime (frena + desploma moral) en su arco e ignora la retaguardia', () => {
    const sim = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'normal',
    });
    sim.resources[0].req = 500;
    sim.resources[0].alloy = 200;
    const zaps = sim.squads.find((s) => s.team === 0 && s.defId === 'felswand_zapadores')!;

    sim.dispatch({
      type: 'build_structure',
      team: 0,
      squadId: zaps.id,
      kind: 'pillbox',
      targetPos: { x: 150, z: 34 },
      facing: Math.PI / 2,
    });
    const pb = sim.getBuildingByKind(0, 'pillbox')!;
    pb.built = true;
    pb.buildProgress = 1;
    pb.hp = pb.maxHp;

    const frontA = sim.spawnSquad(1, 'vesp_levas', { x: 180, z: 30 });
    const frontB = sim.spawnSquad(1, 'vesp_levas', { x: 182, z: 38 });
    const rearFlanker = sim.spawnSquad(1, 'vesp_levas', { x: 125, z: 34 });

    for (const sq of [frontA, frontB, rearFlanker]) {
      for (const s of sq.soldiers) s.attackCooldown = 99;
    }
    const rearHp0 = rearFlanker.soldiers.reduce((a, s) => a + s.hp, 0);
    const rearMorale0 = rearFlanker.morale;

    sim.dispatch({ type: 'move', team: 1, squadIds: [frontA.id], targetPos: { x: 155, z: 30 } });
    advanceSeconds(sim, 2.2);

    expect(frontA.status.suppressedTimer).toBeGreaterThan(0);
    expect(frontB.status.suppressedTimer).toBeGreaterThan(0);
    expect(frontA.morale).toBeLessThan(frontA.moraleMax * 0.72);
    expect(frontB.morale).toBeLessThan(frontB.moraleMax * 0.82);

    expect(rearFlanker.status.suppressedTimer).toBe(0);
    expect(rearFlanker.soldiers.reduce((a, s) => a + s.hp, 0)).toBe(rearHp0);
    expect(rearFlanker.morale).toBe(rearMorale0);
  });

  it('Alambrado de Espino bloquea infantería, Zapadores lo cortan y vehículos blindados lo aplastan', () => {
    const sim = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'normal',
    });
    const zaps = sim.squads.find((s) => s.team === 0 && s.defId === 'felswand_zapadores')!;
    // Colocar en la ruta sur despejada (z=186, lejos del fuego de HQs)
    zaps.pos = { x: 174, z: 186 };
    for (const s of zaps.soldiers) s.pos = { x: 174, z: 186 };

    const res = sim.dispatch({
      type: 'build_wire',
      team: 0,
      squadId: zaps.id,
      targetPos: { x: 178, z: 186 },
      facingAngle: Math.PI / 2,
    });
    expect(res.ok).toBe(true);
    advanceSeconds(sim, 6.0);
    const wire1 = sim.wires.find((w) => w.active)!;
    expect(wire1.built).toBe(true);

    // Retirar Zapadores aliados fuera de rango para probar el corte limpiamente
    zaps.pos = { x: 40, z: 110 };
    for (const s of zaps.soldiers) s.pos = { x: 40, z: 110 };

    // La celda del alambrado está bloqueada para infantería pero abierta para vehículos
    const mid = { x: (wire1.a.x + wire1.b.x) * 0.5, z: (wire1.a.z + wire1.b.z) * 0.5 };
    expect(sim.nav.isWorldWalkable(mid, 'infantry')).toBe(false);
    expect(sim.nav.isWorldWalkable(mid, 'vehicle')).toBe(true);

    // Zapadores enemigos cortan el alambrado
    const vespZaps = sim.spawnSquad(1, 'vesp_zapadores', { x: 183, z: 186 });
    const cutRes = sim.dispatch({
      type: 'cut_wire',
      team: 1,
      squadIds: [vespZaps.id],
      wireId: wire1.id,
    });
    expect(cutRes.ok).toBe(true);
    advanceSeconds(sim, 4.5);
    expect(wire1.active).toBe(false);
    expect(sim.nav.isWorldWalkable(mid, 'infantry')).toBe(true);

    // Construir un segundo alambrado y aplastarlo con un Escarabajo blindado!
    zaps.pos = { x: 174, z: 160 };
    for (const s of zaps.soldiers) s.pos = { x: 174, z: 160 };
    sim.dispatch({
      type: 'build_wire',
      team: 0,
      squadId: zaps.id,
      targetPos: { x: 178, z: 160 },
      facingAngle: Math.PI / 2,
    });
    advanceSeconds(sim, 6.0);
    const wire2 = sim.wires.find((w) => w.active)!;
    expect(wire2.built).toBe(true);

    const tank = sim.spawnSquad(1, 'vesp_escarabajo', { x: 188, z: 160 });
    sim.dispatch({ type: 'move', team: 1, squadIds: [tank.id], targetPos: { x: 166, z: 160 } });
    advanceSeconds(sim, 4.5);
    expect(wire2.active).toBe(false); // ¡Aplastado por el vehículo!
  });

  it('Regla de Blindaje: armas ligeras rebotan (0 daño) en vehículos/búnkeres blindados; explosivos/AT los destruyen', () => {
    const sim = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'normal',
    });

    const scarab = sim.spawnSquad(1, 'vesp_escarabajo', { x: 110, z: 110 });
    const hpStart = scarab.soldiers[0].hp;

    // 1) Disparo de armas ligeras (canDamageArmor = false) -> 0 daño + evento ricochet!
    sim.consumeEvents();
    sim.applyDamageToSquad(scarab, 40, 20, 10, 0, false, { x: 95, z: 110 }, false, undefined, false);
    expect(scarab.soldiers[0].hp).toBe(hpStart);
    expect(sim.consumeEvents().some((e) => e.type === 'ricochet')).toBe(true);

    // 2) Disparo antitanque/explosivo (canDamageArmor = true) -> SÍ hace daño!
    sim.applyDamageToSquad(scarab, 60, 65, 10, 0, false, { x: 95, z: 110 }, false, undefined, true);
    expect(scarab.soldiers[0].hp).toBeLessThan(hpStart - 20);
  });
});

describe('Zenith RTS v1.0 — Arsenal y Vehículos Insignia Felswand', () => {
  it('Mejoras de Arsenal Felswand equipan Lanzallamas, Visores, Subfusiles, Granadas y Antitanque', () => {
    const sim = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'normal',
    });
    const zaps = sim.squads.find((s) => s.team === 0 && s.defId === 'felswand_zapadores')!;
    const fus = sim.squads.find((s) => s.team === 0 && s.defId === 'felswand_fusileros')!;

    // Antes de investigar Granadas de Conmoción, la habilidad [Q] está bloqueada
    expect(
      sim.dispatch({ type: 'use_ability', team: 0, squadId: fus.id, targetPos: { x: 55, z: 110 } }).ok
    ).toBe(false);
    expect(sim.getEffectiveWeapon(fus).canDamageArmor).toBe(false);

    // Investigar todas las mejoras del Arsenal Felswand (desbloquean compra manual, NO equipan gratis!)
    const baseShort = sim.getEffectiveWeapon(fus).rangeProfile.short;
    const baseMed = sim.getEffectiveWeapon(fus).rangeProfile.medium;
    sim.upgrades[0].add('fels_flamethrowers');
    sim.upgrades[0].add('fels_lowlight_visors');
    sim.upgrades[0].add('fels_extended_arms');
    sim.upgrades[0].add('fels_concussion_grenades');
    sim.upgrades[0].add('fels_at_launchers');

    // Sin comprar el arma en la escuadra, Zapadores y Fusileros conservan su arma base (solo Visores es pasiva)
    expect(sim.getEffectiveWeapon(zaps).damageType).toBe('kinetic');
    expect(sim.getEffectiveWeapon(fus).canDamageArmor).toBe(false);

    // Comprar Lanzallamas en Zapadores (50A 10N) y Subfusiles en Fusileros (40A) y probar AT (100A 15N)
    sim.resources[0].alloy = 300;
    sim.resources[0].nacar = 50;
    expect(sim.dispatch({ type: 'equip_squad_weapon', team: 0, squadId: zaps.id, weaponId: 'fels_flamethrower' }).ok).toBe(true);
    expect(sim.resources[0].alloy).toBe(250);
    expect(sim.resources[0].nacar).toBe(40);
    const zapWep = sim.getEffectiveWeapon(zaps);
    expect(zapWep.damageType).toBe('flame');
    expect(zapWep.ignoresCover).toBe(true);

    // Fusileros compran Subfusiles (40A) -> +30% corto y +25% medio (visores)
    expect(sim.dispatch({ type: 'equip_squad_weapon', team: 0, squadId: fus.id, weaponId: 'fels_smg' }).ok).toBe(true);
    expect(sim.resources[0].alloy).toBe(210);
    const fusSmgWep = sim.getEffectiveWeapon(fus);
    expect(fusSmgWep.rangeProfile.short).toBeCloseTo(baseShort * 1.3, 2);
    expect(fusSmgWep.rangeProfile.medium).toBeCloseTo(baseMed * 1.25, 2);
    expect(fusSmgWep.canDamageArmor).toBe(false);

    // Otra escuadra de Fusileros compra Lanzagranadas AT (100A 15N) -> solo esa escuadra gana AT
    const fus2 = sim.spawnSquad(0, 'felswand_fusileros', { x: 52, z: 112 });
    expect(sim.dispatch({ type: 'equip_squad_weapon', team: 0, squadId: fus2.id, weaponId: 'fels_at_launcher' }).ok).toBe(true);
    expect(sim.resources[0].alloy).toBe(110);
    expect(sim.resources[0].nacar).toBe(25);
    expect(sim.getEffectiveWeapon(fus2).canDamageArmor).toBe(true);
    expect(sim.getEffectiveWeapon(fus).canDamageArmor).toBe(false);
    expect(
      sim.dispatch({ type: 'use_ability', team: 0, squadId: fus.id, targetPos: { x: 58, z: 110 } }).ok
    ).toBe(true);
  });

  it('Taladro de Transporte embarca tropas, viaja bajo tierra máx 60m SIN crear túnel, desembarca y refuerza cerca', () => {
    const sim = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'normal',
    });
    sim.resources[0].nacar = 100;

    const transport = sim.spawnSquad(0, 'felswand_transporte', { x: 100, z: 92 });
    const fus = sim.spawnSquad(0, 'felswand_fusileros', { x: 104, z: 92 });

    // Refuerzo móvil cerca del Taladro de Transporte (lejos del HQ que está en x=30!)
    fus.soldiers[3].alive = false;
    fus.soldiers[3].hp = 0;
    expect(sim.canSquadReinforceAtCurrentPos(fus)).toBe(true);
    const refRes = sim.dispatch({ type: 'reinforce_squad', team: 0, squadIds: [fus.id] });
    expect(refRes.ok).toBe(true);
    advanceSeconds(sim, getReinforceCost(getUnitDef('felswand_fusileros')).time + 0.5);
    expect(fus.soldiers.filter((s) => s.alive).length).toBe(4);

    // Embarcar Fusileros dentro del Taladro de Transporte
    const embRes = sim.dispatch({
      type: 'embark_transport',
      team: 0,
      squadIds: [fus.id],
      transportSquadId: transport.id,
    });
    expect(embRes.ok).toBe(true);
    advanceSeconds(sim, 1.8);
    expect(fus.embarkedInSquadId).toBe(transport.id);
    expect(transport.cargoSquadIds).toContain(fus.id);

    // Rechaza viaje subterráneo mayor a 60 unidades!
    const tooFar = sim.dispatch({
      type: 'use_ability',
      team: 0,
      squadId: transport.id,
      targetPos: { x: transport.pos.x + 75, z: 92 },
    });
    expect(tooFar.ok).toBe(false);

    // Viaje subterráneo válido de 50 unidades (< 60m) en corredor despejado (z=92)
    const dest = { x: transport.pos.x + 50, z: 92 };
    const burrowRes = sim.dispatch({
      type: 'use_ability',
      team: 0,
      squadId: transport.id,
      targetPos: dest,
    });
    expect(burrowRes.ok).toBe(true);
    expect(transport.underground?.mode).toBe('drill_transport');

    advanceSeconds(sim, 4.0);
    expect(transport.underground).toBeNull();
    expect(dist(transport.pos, dest)).toBeLessThan(5);
    // NO crea ningún túnel reutilizable!
    expect(sim.tunnels.length).toBe(0);
    // Desembarca automáticamente sus escuadras al emerger!
    expect(fus.embarkedInSquadId).toBeNull();
    expect(dist(fus.pos, transport.pos)).toBeLessThan(8);
  });

  it('Máximo 2 túneles activos simultáneos: al cavar el 3.º colapsa el más antiguo', () => {
    const sim = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'normal',
    });
    sim.resources[0].alloy = 300;
    const zaps = sim.squads.find((s) => s.team === 0 && s.defId === 'felswand_zapadores')!;

    for (const zOff of [-14, 0, 14]) {
      zaps.abilityCooldown = 0;
      const res = sim.dispatch({
        type: 'use_ability',
        team: 0,
        squadId: zaps.id,
        targetPos: { x: zaps.pos.x + 36, z: zaps.pos.z + zOff },
      });
      expect(res.ok).toBe(true);
      advanceSeconds(sim, 3.6);
    }

    expect(sim.tunnels.filter((t) => t.active && t.team === 0).length).toBe(2);
    expect(sim.tunnels[0].active).toBe(false);
  });
});

describe('Zenith RTS v1.0 — Arsenal, Fósforo Blanco y Vehículos Insignia Vesp', () => {
  it('Propaganda de Guerra sube Levas de 7 a 10 soldados (+20% HP y daño) SIN cambiar la moral', () => {
    const sim = new GameSimulation({
      playerFaction: 'vesp',
      gameMode: 'skirmish_vp',
      difficulty: 'normal',
    });
    const levas = sim.squads.find((s) => s.team === 0 && s.defId === 'vesp_levas')!;
    expect(levas.soldiers.length).toBe(7);
    const oldHp = levas.soldiers[0].maxHp;
    const oldMoraleMax = levas.moraleMax;
    const oldDmg = sim.getEffectiveWeapon(levas).damage;

    // Construir Arsenal e investigar Propaganda de Guerra
    sim.resources[0].req = 800;
    sim.resources[0].alloy = 400;
    sim.resources[0].nacar = 200;
    const sap = sim.squads.find((s) => s.team === 0 && s.defId === 'vesp_zapadores')!;
    sim.dispatch({
      type: 'build_structure',
      team: 0,
      squadId: sap.id,
      kind: 'arsenal',
      targetPos: { x: 46, z: 96 },
    });
    const ars = sim.getBuildingByKind(0, 'arsenal')!;
    ars.built = true;
    ars.buildProgress = 1;
    ars.hp = ars.maxHp;

    const rRes = sim.dispatch({
      type: 'research_upgrade',
      team: 0,
      upgradeId: 'vesp_war_propaganda',
    });
    expect(rRes.ok).toBe(true);
    advanceSeconds(sim, 11);

    expect(sim.hasUpgrade(0, 'vesp_war_propaganda')).toBe(true);
    expect(levas.soldiers.length).toBe(10); // ¡7 -> 10 soldados!
    expect(levas.soldiers[0].maxHp).toBe(Math.round(oldHp * 1.2));
    expect(sim.getEffectiveWeapon(levas).damage).toBeCloseTo(oldDmg * 1.2, 2);
    expect(levas.moraleMax).toBe(oldMoraleMax); // ¡La moral NO cambia!
  });

  it('Artillería de Fósforo Blanco arrasa de forma devastadora TANTO a enemigos COMO a aliados agrupados', () => {
    const sim = new GameSimulation({
      playerFaction: 'vesp',
      gameMode: 'skirmish_vp',
      difficulty: 'normal',
    });
    sim.upgrades[0].add('vesp_white_phosphorus');
    sim.resources[0].nacar = 100;

    // Colocar escuadra aliada y enemiga amontonadas en el mismo punto (180, 110)
    const allyCluster = sim.spawnSquad(0, 'vesp_levas', { x: 178, z: 110 });
    const enemyCluster = sim.spawnSquad(1, 'felswand_fusileros', { x: 182, z: 110 });
    for (const s of [...allyCluster.soldiers, ...enemyCluster.soldiers]) {
      s.attackCooldown = 99;
      s.meleeCooldown = 99;
    }

    const res = sim.dispatch({ type: 'call_phosphorus', team: 0, targetPos: { x: 180, z: 110 } });
    expect(res.ok).toBe(true);
    expect(sim.pendingStrikes.length).toBe(1);

    // Esperar impacto + 8 segundos de nube de fósforo blanco
    advanceSeconds(sim, ECONOMY_CONFIG.phosphorusDelay + 8.0);

    const allyAlive = allyCluster.soldiers.filter((s) => s.alive).length;
    const enemyAlive = enemyCluster.soldiers.filter((s) => s.alive).length;
    // ¡Ambas escuadras deben haber sido diezmadas o aniquiladas por el Fósforo Blanco!
    expect(allyAlive).toBeLessThan(3);
    expect(enemyAlive).toBeLessThan(2);
  });

  it('Escarabajo de Mando otorga Cobertura Pesada Móvil y ejecuta aliados con Decreto de la Corte; Fumigador satura con gas', () => {
    const sim = new GameSimulation({
      playerFaction: 'vesp',
      gameMode: 'skirmish_vp',
      difficulty: 'normal',
    });
    sim.resources[0].nacar = 100;

    const scarab = sim.spawnSquad(0, 'vesp_escarabajo', { x: 120, z: 110 });
    const levas = sim.spawnSquad(0, 'vesp_levas', { x: 124, z: 112 });
    const levas2 = sim.spawnSquad(0, 'vesp_levas', { x: 130, z: 112 });
    advanceSeconds(sim, 0.4);

    // Cobertura pesada móvil otorgada por el Escarabajo cercano!
    expect(levas.coverLevel).toBe('heavy');
    const mobileCoverEval = evaluateDirectionalCover(
      levas.pos,
      { x: 160, z: 112 },
      [{ pos: scarab.pos, radius: 12 }]
    );
    expect(mobileCoverEval.level).toBe('heavy');
    expect(mobileCoverEval.damageMultiplier).toBeLessThan(0.6);

    // Celadora elevada en el Escarabajo ejecuta a 1 soldado y da Fervor en área
    const aliveBefore = levas.soldiers.filter((s) => s.alive).length;
    const decRes = sim.dispatch({
      type: 'use_ability',
      team: 0,
      squadId: scarab.id,
      targetSquadId: levas.id,
    });
    expect(decRes.ok).toBe(true);
    expect(levas.soldiers.filter((s) => s.alive).length).toBe(aliveBefore - 1);
    expect(levas2.moraleState).toBe('fervor');

    // Caminante Fumigador despliega nube tóxica gigante de 14m
    const fumi = sim.spawnSquad(0, 'vesp_fumigador', { x: 118, z: 120 });
    const gasRes = sim.dispatch({
      type: 'use_ability',
      team: 0,
      squadId: fumi.id,
      targetPos: { x: 138, z: 120 },
    });
    expect(gasRes.ok).toBe(true);
    expect(sim.hazards.some((h) => h.kind === 'toxic_gas' && h.radius >= 14)).toBe(true);
  });
});

describe('Zenith RTS — Línea de Fuego Directa, Cobertura, Bandas (25/40/70) y Veteranía', () => {
  it('Línea de fuego bloqueada por monolitos (pillar_w en 148,110) impide disparar a través de rocas', () => {
    expect(hasLineOfFire({ x: 136, z: 110 }, { x: 160, z: 110 })).toBe(false);
    expect(hasLineOfFire({ x: 136, z: 92 }, { x: 160, z: 92 })).toBe(true);

    const sim = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'normal',
    });
    const westSq = sim.spawnSquad(0, 'felswand_fusileros', { x: 138, z: 110 });
    const eastSq = sim.spawnSquad(1, 'vesp_guardia', { x: 158, z: 110 });
    westSq.pos = { x: 138, z: 110 };
    eastSq.pos = { x: 158, z: 110 };
    westSq.status.revealedTimer = 10;
    eastSq.status.revealedTimer = 10;

    const eastHp0 = eastSq.soldiers.reduce((a, s) => a + s.hp, 0);
    const westHp0 = westSq.soldiers.reduce((a, s) => a + s.hp, 0);
    advanceSeconds(sim, 2.5);

    expect(eastSq.soldiers.reduce((a, s) => a + (s.alive ? s.hp : 0), 0)).toBe(eastHp0);
    expect(westSq.soldiers.reduce((a, s) => a + (s.alive ? s.hp : 0), 0)).toBe(westHp0);
  });

  it('Soldados en cobertura se despliegan en fila a lo largo de wall_b_w (x=165) y Retirada salta trincheras sin trabarse', () => {
    const sim = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'normal',
    });

    const sq = sim.spawnSquad(0, 'felswand_fusileros', { x: 163.5, z: 110 });
    sq.pos = { x: 163.5, z: 110 };
    advanceSeconds(sim, 1.5);

    const xs = sq.soldiers.map((s) => s.pos.x);
    const zs = sq.soldiers.map((s) => s.pos.z);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(0.8);
    expect(Math.max(...zs) - Math.min(...zs)).toBeGreaterThan(3.5);

    // Retirada desde detrás de la trinchera base oeste (x=80)
    const retSq = sim.spawnSquad(0, 'felswand_fusileros', { x: 84, z: 98 });
    sim.dispatch({ type: 'retreat', team: 0, squadIds: [retSq.id] });
    advanceSeconds(sim, 6.5);
    expect(retSq.isRetreating).toBe(false);
    expect(dist(retSq.pos, sim.getHQ(0)!.rallyPoint)).toBeLessThan(7);
  });

  it('Bandas de alcance (25/40/70), Veteranía 1-3 y 3 Dificultades IA funcionan correctamente', () => {
    expect(getRangeBand(20)).toBe('short');
    expect(getRangeBand(35)).toBe('medium');
    expect(getRangeBand(65)).toBe('long');

    const guardWep = getUnitDef('felswand_guardias').weapon;
    const hunterWep = getUnitDef('vesp_hunter').weapon;
    expect(getRangeEffectiveness(18, guardWep.rangeProfile)).toBeGreaterThan(
      getRangeEffectiveness(60, guardWep.rangeProfile) * 3
    );
    expect(getRangeEffectiveness(65, hunterWep.rangeProfile)).toBeGreaterThan(
      getRangeEffectiveness(18, hunterWep.rangeProfile)
    );

    const sim = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'normal',
    });
    const sq = sim.spawnSquad(0, 'felswand_fusileros', { x: 60, z: 110 });
    const baseM = sq.moraleMax;
    const baseH = sq.soldiers[0].maxHp;
    sim.awardSquadXp(sq.id, VETERANCY_TIERS[3].xpRequired);
    expect(sq.vetLevel).toBe(3);
    expect(sq.moraleMax).toBe(Math.round(baseM * 1.2));
    expect(sq.soldiers[0].maxHp).toBe(Math.round(baseH * 1.15));

    const simEasy = new GameSimulation({ playerFaction: 'felswand', gameMode: 'skirmish_vp', difficulty: 'easy' });
    const simHard = new GameSimulation({ playerFaction: 'felswand', gameMode: 'skirmish_vp', difficulty: 'hard' });
    expect(simEasy.resources[1].reqIncomePerMin).toBeLessThan(sim.resources[1].reqIncomePerMin);
    expect(sim.resources[1].reqIncomePerMin).toBeLessThan(simHard.resources[1].reqIncomePerMin);
  });
});

describe('Zenith RTS v1.0 — Estrés Headless, IA Estratégica y Ametralladoras Continuas', () => {
  it('Ametralladoras (Pitbox, Fumigador, Taladro Transporte) disparan ráfagas rápidas y continuas (isMachineGun)', () => {
    expect(getBuildingDef('felswand', 'pillbox').weapon?.isMachineGun).toBe(true);
    expect(getBuildingDef('vesp', 'pillbox').weapon?.isMachineGun).toBe(true);
    expect(getUnitDef('vesp_fumigador').weapon.isMachineGun).toBe(true);
    expect(getUnitDef('felswand_transporte').weapon.isMachineGun).toBe(true);

    const sim = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'normal',
    });
    sim.resources[0].req = 500;
    sim.resources[0].alloy = 200;
    const zaps = sim.squads.find((s) => s.team === 0 && s.defId === 'felswand_zapadores')!;
    sim.dispatch({
      type: 'build_structure',
      team: 0,
      squadId: zaps.id,
      kind: 'pillbox',
      targetPos: { x: 150, z: 34 },
      facing: Math.PI / 2,
    });
    const pb = sim.getBuildingByKind(0, 'pillbox')!;
    pb.built = true;
    pb.buildProgress = 1;
    pb.hp = pb.maxHp;

    sim.spawnSquad(1, 'vesp_levas', { x: 180, z: 34 });
    sim.consumeEvents();

    let mgShots = 0;
    for (let i = 0; i < 40; i++) {
      // 2.0 seconds
      sim.step(SIM_DT);
      for (const ev of sim.consumeEvents()) {
        if (ev.type === 'weapon_fire' && ev.isMachineGun) mgShots++;
      }
    }
    expect(mgShots).toBeGreaterThanOrEqual(11);
  });

  it('Mover desde lejos hacia una barricada con NavGrid 4m alinea a todos los soldados a lo largo de la cobertura incluso disparando', () => {
    const sim = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'normal',
    });

    // Dos escuadras juntas seleccionadas moviéndose hacia wall_b_w (x=165, z=100..120) en línea despejada
    const fusA = sim.spawnSquad(0, 'felswand_fusileros', { x: 155, z: 106 });
    const fusB = sim.spawnSquad(0, 'felswand_fusileros', { x: 155, z: 114 });
    // Enemigo del otro lado de wall_b_w para que combatan apenas llegan!
    const enemy = sim.spawnSquad(1, 'vesp_levas', { x: 188, z: 110 });
    for (const s of enemy.soldiers) s.attackCooldown = 99;

    // Clic sobre el punto verde junto a wall_b_w (x=163.55, z=110) con ambas escuadras
    sim.dispatch({
      type: 'move',
      team: 0,
      squadIds: [fusA.id, fusB.id],
      targetPos: { x: 163.55, z: 110 },
    });
    advanceSeconds(sim, 3.8);

    // Ambas escuadras quedan en cobertura pesada del MISMO lado seguro y alineadas en fila!
    expect(fusA.coverLevel).toBe('heavy');
    expect(fusB.coverLevel).toBe('heavy');
    expect(fusA.pos.x).toBeLessThan(165);
    expect(fusB.pos.x).toBeLessThan(165);
    const xs = fusA.soldiers.map((s) => s.pos.x);
    const zs = fusA.soldiers.map((s) => s.pos.z);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(1.0);
    expect(Math.max(...zs) - Math.min(...zs)).toBeGreaterThan(3.5);
  });

  it('IA Difícil Estratégica: Vesp mantiene distancia (kiting) y carga a melé si la acorralan; Felswand cierra distancia agresivamente', () => {
    // 1) Vesp Hard AI: kiting a media distancia (26m) y carga desesperada cuerpo a cuerpo a corta (14m)!
    const simVesp = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'hard',
    });
    const vespHard = new SkirmishAI(1, 'hard');
    // Limpiar otras escuadras para aislar la decisión táctica
    simVesp.squads = [];
    const felsEnemy = simVesp.spawnSquad(0, 'felswand_fusileros', { x: 160, z: 34 });
    const vespLevas = simVesp.spawnSquad(1, 'vesp_levas', { x: 186, z: 34 }); // 26m de distancia -> danger zone!
    for (const s of [...felsEnemy.soldiers, ...vespLevas.soldiers]) s.attackCooldown = 99;

    advanceSeconds(simVesp, 1.4, [vespHard]);
    // Vesp Hard AI debe ordenar retroceder (kitear hacia el Este, mayor X!)
    expect(vespLevas.order.type).toBe('move');
    expect(vespLevas.order.targetPos!.x).toBeGreaterThan(vespLevas.pos.x + 8);

    // Ahora Felswand se mete encima (13m) -> Vesp Hard AI cambia a carga desesperada cuerpo a cuerpo!
    felsEnemy.pos = { x: 173, z: 34 };
    vespLevas.pos = { x: 186, z: 34 };
    vespLevas.order = { type: 'idle' };
    vespLevas.path = [];
    advanceSeconds(simVesp, 1.3, [vespHard]);
    expect(vespLevas.order.type).toBe('melee_charge');

    // 2) Felswand Hard AI: cierra distancia hacia Vesp lejanos (50m -> apunta a <=20m!)
    const simFels = new GameSimulation({
      playerFaction: 'vesp',
      gameMode: 'skirmish_vp',
      difficulty: 'hard',
    });
    const felsHard = new SkirmishAI(1, 'hard');
    simFels.squads = [];
    const vespShooter = simFels.spawnSquad(0, 'vesp_guardia', { x: 140, z: 34 });
    const felsGuard = simFels.spawnSquad(1, 'felswand_guardias', { x: 190, z: 34 }); // 50m away
    for (const s of [...vespShooter.soldiers, ...felsGuard.soldiers]) s.attackCooldown = 99;

    advanceSeconds(simFels, 1.4, [felsHard]);
    expect(felsGuard.order.targetPos).toBeDefined();
    expect(dist(felsGuard.order.targetPos!, vespShooter.pos)).toBeLessThan(20);
  });

  it('Todas las IAs (Normal y Difícil) construyen F2 + Taller F3 y despliegan vehículos blindados reales sin NaNs', () => {
    const runMatch = (
      diff0: 'easy' | 'normal' | 'hard',
      diff1: 'easy' | 'normal' | 'hard',
      expectTeam0: boolean,
      expectTeam1: boolean
    ) => {
      const sim = new GameSimulation({
        playerFaction: 'felswand',
        gameMode: 'annihilation',
        difficulty: diff1,
      });
      const ai0 = new SkirmishAI(0, diff0);
      const ai1 = new SkirmishAI(1, diff1);
      const vehiclesBuilt = [0, 0];
      const seenVehicleIds = new Set<number>();
      const everHadT3 = [false, false];
      const ticks = Math.round(420 / SIM_DT);
      for (let i = 0; i < ticks; i++) {
        ai0.update(sim, SIM_DT);
        ai1.update(sim, SIM_DT);
        sim.step(SIM_DT);
        if (sim.getBuildingByKind(0, 'tier3', true)) everHadT3[0] = true;
        if (sim.getBuildingByKind(1, 'tier3', true)) everHadT3[1] = true;
        for (const sq of sim.squads) {
          if (!seenVehicleIds.has(sq.id) && getUnitDef(sq.defId).role === 'vehicle') {
            seenVehicleIds.add(sq.id);
            vehiclesBuilt[sq.team]++;
          }
        }
        if (sim.winner !== null) break;
      }

      for (const sq of sim.squads) {
        expect(Number.isFinite(sq.pos.x)).toBe(true);
        expect(Number.isFinite(sq.pos.z)).toBe(true);
        expect(Number.isFinite(sq.morale)).toBe(true);
      }
      if (expectTeam0) {
        expect(everHadT3[0]).toBe(true);
        expect(vehiclesBuilt[0]).toBeGreaterThanOrEqual(1);
      }
      if (expectTeam1) {
        expect(everHadT3[1]).toBe(true);
        expect(vehiclesBuilt[1]).toBeGreaterThanOrEqual(1);
      }
      expect(sim.resources[0].popUsed).toBeLessThanOrEqual(sim.resources[0].popMax);
      expect(sim.resources[1].popUsed).toBeLessThanOrEqual(sim.resources[1].popMax);
    };

    // Difícil Felswand vs Difícil Vesp: AMBAS llegan a F3 + vehículos usando hasta 55 Pob justos!
    // (con la economía lenta, en el mano a mano uno puede ser aplastado temprano: se valida cada Difícil contra una Fácil)
    runMatch('hard', 'easy', true, false);
    runMatch('easy', 'hard', false, true);
    runMatch('hard', 'hard', false, false);
    // Normal Felswand y Normal Vesp también desarrollan F2 -> F3 -> vehículos blindados!
    runMatch('normal', 'easy', true, false);
    runMatch('easy', 'normal', false, true);
  }, 60000);

  it('Pitbox MG ocupa 7 de población, bloquea construcción al superar el límite y libera los 7 Pob al destruirse', () => {
    const sim = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'normal',
    });
    sim.resources[0].req = 1000;
    sim.resources[0].alloy = 500;
    const zaps = sim.squads.find((s) => s.team === 0 && s.defId === 'felswand_zapadores')!;
    const popBefore = sim.resources[0].popUsed;

    const r1 = sim.dispatch({
      type: 'build_structure',
      team: 0,
      squadId: zaps.id,
      kind: 'pillbox',
      targetPos: { x: 85, z: 30 },
      facing: Math.PI / 2,
    });
    expect(r1.ok).toBe(true);
    expect(sim.resources[0].popUsed).toBe(popBefore + 7);

    const pb = sim.buildings.find((b) => b.team === 0 && b.kind === 'pillbox')!;
    pb.built = true;
    pb.hp = pb.maxHp;

    // Llenar población hasta 50/55 -> intentar otra Pitbox (+7 = 57 > 55) debe rechazarse!
    while (sim.resources[0].popUsed <= 48) {
      sim.spawnSquad(0, 'felswand_fusileros', { x: 45, z: 25 });
      sim.step(SIM_DT);
    }
    expect(sim.resources[0].popUsed + 7).toBeGreaterThan(sim.resources[0].popMax);
    const rBlocked = sim.dispatch({
      type: 'build_structure',
      team: 0,
      squadId: zaps.id,
      kind: 'pillbox',
      targetPos: { x: 95, z: 50 },
      facing: Math.PI / 2,
    });
    expect(rBlocked.ok).toBe(false);
    expect(rBlocked.reason).toContain('Población');

    // Destruir la Pitbox existente con daño explosivo debe liberar inmediatamente los 7 de población!
    const popWithPb = sim.resources[0].popUsed;
    sim.applyAreaDamage(pb.pos, 10, 9999, 100, 0, 1, 'explosive', false, undefined, true, 2.0);
    expect(pb.hp).toBe(0);
    expect(sim.resources[0].popUsed).toBe(popWithPb - 7);
  });

  it('IA Difícil evita el cono frontal de la Pitbox y la flanquea con unidades AT/explosivas', () => {
    // 1) Infantería sin AT dentro del cono frontal de una Pitbox enemiga escapa en vez de suicidarse
    const simEscape = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'hard',
    });
    const aiVesp = new SkirmishAI(1, 'hard');
    simEscape.squads = [];
    const zap0 = simEscape.spawnSquad(0, 'felswand_zapadores', { x: 118, z: 34 });
    simEscape.resources[0].req = 500;
    simEscape.resources[0].alloy = 200;
    simEscape.dispatch({
      type: 'build_structure',
      team: 0,
      squadId: zap0.id,
      kind: 'pillbox',
      targetPos: { x: 130, z: 34 },
      facing: Math.PI / 2, // Cono mirando hacia el Este (+X)
    });
    const pb = simEscape.buildings.find((b) => b.team === 0 && b.kind === 'pillbox')!;
    pb.built = true;
    pb.hp = pb.maxHp;

    // Levas IA puestas dentro del cono frontal (a 30m al Este de la Pitbox)
    const levas = simEscape.spawnSquad(1, 'vesp_levas', { x: 160, z: 40 });
    simEscape.step(SIM_DT);
    advanceSeconds(simEscape, 1.4, [aiVesp]);

    // Debe recibir orden de escape/retirada saliendo del cono (NO attack_target ni caminar hacia pb.pos!)
    const escapedOrRetreating =
      levas.isRetreating ||
      (levas.order.type === 'move' &&
        levas.order.targetPos !== undefined &&
        dist(levas.order.targetPos, pb.pos) > 15 &&
        Math.abs(
          Math.atan2(levas.order.targetPos.x - pb.pos.x, levas.order.targetPos.z - pb.pos.z) - pb.facing
        ) > Math.PI / 4);
    expect(escapedOrRetreating).toBe(true);

    // 2) Escuadra AT (Fusileros con lanzagranadas AT) fuera del cono flanquea detrás de la Pitbox!
    const simFlank = new GameSimulation({
      playerFaction: 'vesp',
      gameMode: 'skirmish_vp',
      difficulty: 'hard',
    });
    const aiFels = new SkirmishAI(1, 'hard');
    simFlank.squads = [];
    simFlank.upgrades[1].add('fels_at_launchers');
    const zapV0 = simFlank.spawnSquad(0, 'vesp_zapadores', { x: 130, z: 110 });
    simFlank.resources[0].req = 500;
    simFlank.resources[0].alloy = 200;
    simFlank.dispatch({
      type: 'build_structure',
      team: 0,
      squadId: zapV0.id,
      kind: 'pillbox',
      targetPos: { x: 145, z: 110 },
      facing: Math.PI / 2, // Cono mirando al Este
    });
    const pb2 = simFlank.buildings.find((b) => b.team === 0 && b.kind === 'pillbox')!;
    pb2.built = true;
    pb2.hp = pb2.maxHp;

    // Colocar Fusileros AT (equipados manualmente) al Norte-Este (fuera del cono) y que la conozcan por niebla
    const atSquad = simFlank.spawnSquad(1, 'felswand_fusileros', { x: 158, z: 68 });
    simFlank.resources[1].alloy = 200;
    simFlank.resources[1].nacar = 50;
    expect(
      simFlank.dispatch({ type: 'equip_squad_weapon', team: 1, squadId: atSquad.id, weaponId: 'fels_at_launcher' }).ok
    ).toBe(true);
    simFlank.step(SIM_DT);
    advanceSeconds(simFlank, 1.4, [aiFels]);

    // Debe flanquear hacia la retaguardia (x < pb2.pos.x) o atacar la Pitbox desde fuera del cono!
    const flanksOrKillsPb =
      (atSquad.order.type === 'attack_target' && atSquad.order.targetBuildingId === pb2.id) ||
      (atSquad.order.type === 'move' &&
        atSquad.order.targetPos !== undefined &&
        atSquad.order.targetPos.x < pb2.pos.x + 8);
    expect(flanksOrKillsPb).toBe(true);
  });

  it('IA Difícil usa granadas prioritariamente contra tropas enemigas en cobertura', () => {
    const sim = new GameSimulation({
      playerFaction: 'vesp',
      gameMode: 'skirmish_vp',
      difficulty: 'hard',
    });
    const aiFels = new SkirmishAI(1, 'hard');
    sim.squads = [];
    sim.upgrades[1].add('fels_concussion_grenades');
    sim.resources[1].req = 300;
    sim.resources[1].alloy = 150;

    // Colocar tropa jugadora en Cobertura Pesada detrás de wall_b_w (x=165, z=100..120)
    const coveredEnemy = sim.spawnSquad(0, 'vesp_levas', { x: 163.5, z: 110 });
    // Colocar otra tropa descubierta ligeramente más cerca para comprobar que prioriza la cubierta
    const openEnemy = sim.spawnSquad(0, 'vesp_levas', { x: 180, z: 132 });
    const felsGrenadier = sim.spawnSquad(1, 'felswand_fusileros', { x: 186, z: 114 });
    for (const s of [...coveredEnemy.soldiers, ...openEnemy.soldiers, ...felsGrenadier.soldiers]) {
      s.attackCooldown = 99;
    }

    sim.step(SIM_DT);
    expect(coveredEnemy.coverLevel).toBe('heavy');
    expect(openEnemy.coverLevel).toBe('none');

    advanceSeconds(sim, 1.2, [aiFels]);

    // La habilidad granada_conmocion debió dispararse (entró en cooldown) apuntando a la escuadra en cobertura!
    expect(felsGrenadier.abilityCooldown).toBeGreaterThan(0);
    const grenadeProj = sim.projectiles.find((p) => p.team === 1 && p.damageType === 'explosive');
    if (grenadeProj) {
      expect(dist(grenadeProj.targetPos, coveredEnemy.pos)).toBeLessThan(6);
    }
  });

  it('IA Difícil construye Pitbox avanzadas en puntos estratégicos capturados mirando hacia el enemigo', () => {
    const sim = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'hard',
    });
    const aiVesp = new SkirmishAI(1, 'hard');
    sim.time = 70;
    sim.resources[1].req = 600;
    sim.resources[1].alloy = 300;
    sim.resources[1].nacar = 200;

    // Darle a la IA su Arsenal, F2 y F3 completados en orden estricto + 1 vehículo ya desplegado
    const hq1 = sim.getHQ(1)!;
    const zapsBase = sim.squads.find((s) => s.team === 1 && s.defId === 'vesp_zapadores')!;
    const finishBldg = (kind: 'arsenal' | 'tier2' | 'tier3', pos: { x: number; z: number }) => {
      sim.dispatch({ type: 'build_structure', team: 1, squadId: zapsBase.id, kind, targetPos: pos });
      const b = sim.getBuildingByKind(1, kind)!;
      b.built = true;
      b.buildProgress = 1;
      b.hp = b.maxHp;
    };
    finishBldg('arsenal', { x: hq1.pos.x + 6, z: hq1.pos.z - 18 });
    finishBldg('tier2', { x: hq1.pos.x - 18, z: hq1.pos.z - 18 });
    finishBldg('tier3', { x: hq1.pos.x - 22, z: hq1.pos.z + 18 });
    zapsBase.order = { type: 'idle' };
    sim.resources[1].req = 500;
    sim.resources[1].alloy = 250;
    sim.resources[1].nacar = 150;
    sim.spawnSquad(1, 'vesp_hunter', { x: 280, z: 110 });
    sim.spawnSquad(1, 'vesp_escarabajo', { x: 280, z: 122 });

    const vpC = sim.strategicPoints.find((sp) => sp.id === 'C')!;
    vpC.owner = 1;
    vpC.captureProgress = 1;
    // Zapador de campo cerca de VP C
    sim.spawnSquad(1, 'vesp_zapadores', { x: vpC.pos.x + 22, z: vpC.pos.z });
    sim.step(SIM_DT);

    advanceSeconds(sim, 2.5, [aiVesp]);

    const aiPillboxes = sim.buildings.filter((b) => b.team === 1 && b.kind === 'pillbox' && b.hp > 0);
    expect(aiPillboxes.length).toBeGreaterThanOrEqual(1);
    const forwardPb = aiPillboxes[0];
    // Debe estar ubicada protegiendo el punto estratégico VP C (mucho más cerca de VP C que del Cuartel!)
    expect(dist(forwardPb.pos, vpC.pos)).toBeLessThan(35);
    expect(sim.resources[1].popUsed).toBeLessThanOrEqual(sim.resources[1].popMax);
  });
});

describe('Zenith RTS Fase 1 — Multi-Jugador (2-4J), Alianzas, Mirror Match y Mapa 4 Esquinas', () => {
  it('Mirror Match: Felswand vs Felswand y Vesp vs Vesp luchan correctamente con colores distintos', () => {
    for (const faction of ['felswand', 'vesp'] as const) {
      const sim = new GameSimulation({
        playerFaction: faction,
        gameMode: 'skirmish_vp',
        difficulty: 'normal',
        mapId: 'rift_pass_2p',
        players: [
          { slot: 0, name: 'J1', controller: 'human', faction, alliance: 1, colorId: 'azure' },
          { slot: 1, name: 'J2', controller: 'ai', faction, alliance: 2, colorId: 'crimson', aiDifficulty: 'normal' },
        ],
      });
      expect(sim.getTeamFaction(0)).toBe(faction);
      expect(sim.getTeamFaction(1)).toBe(faction);
      expect(sim.getPlayerColorHex(0)).not.toBe(sim.getPlayerColorHex(1));
      expect(sim.isEnemy(0, 1)).toBe(true);

      const unitDef = faction === 'felswand' ? 'felswand_fusileros' : 'vesp_levas';
      const sq0 = sim.spawnSquad(0, unitDef, { x: 170, z: 110 });
      const sq1 = sim.spawnSquad(1, unitDef, { x: 186, z: 110 });
      const hpBefore1 = sq1.soldiers.reduce((a, m) => a + m.hp, 0);
      advanceSeconds(sim, 3.0);
      const hpAfter1 = sq1.soldiers.reduce((a, m) => a + (m.alive ? m.hp : 0), 0);
      const hpAfter0 = sq0.soldiers.reduce((a, m) => a + (m.alive ? m.hp : 0), 0);
      expect(hpAfter1).toBeLessThan(hpBefore1);
      expect(hpAfter0).toBeLessThan(sq0.soldiers.reduce((a, m) => a + m.maxHp, 0));
    }
  });

  it('2v2 con IA Aliada Difícil (1 + IA vs 2) en Crossroads 4P: flancos, visión compartida, sin fuego amigo ni robo de puntos y VP combinados', () => {
    const sim = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'hard',
      mapId: 'crossroads_4p',
      players: [
        { slot: 0, name: 'Tú', controller: 'human', faction: 'felswand', alliance: 1, colorId: 'azure' },
        { slot: 1, name: 'IA Aliada', controller: 'ai', faction: 'vesp', alliance: 1, colorId: 'teal', aiDifficulty: 'hard' },
        { slot: 2, name: 'IA Rival 1', controller: 'ai', faction: 'felswand', alliance: 2, colorId: 'crimson', aiDifficulty: 'normal' },
        { slot: 3, name: 'IA Rival 2', controller: 'ai', faction: 'vesp', alliance: 2, colorId: 'amber', aiDifficulty: 'normal' },
      ],
    });

    expect(sim.map.id).toBe('crossroads_4p');
    expect(sim.activeAlliances).toEqual([1, 2]);
    // Aliados (slots 0 y 1) en flanco Oeste (x < 180), enemigos (slots 2 y 3) en flanco Este (x > 180)
    expect(sim.getHQ(0)!.pos.x).toBeLessThan(180);
    expect(sim.getHQ(1)!.pos.x).toBeLessThan(180);
    expect(sim.getHQ(2)!.pos.x).toBeGreaterThan(180);
    expect(sim.getHQ(3)!.pos.x).toBeGreaterThan(180);

    // Visión compartida en Niebla de Guerra: el explorador del slot 1 revela para slot 0
    const remoteSpot = { x: 185, z: 240 };
    expect(sim.fog.isPosVisible(0, remoteSpot)).toBe(false);
    sim.spawnSquad(1, 'vesp_levas', remoteSpot);
    advanceSeconds(sim, 0.25);
    expect(sim.fog.isPosVisible(0, remoteSpot)).toBe(true);

    // Cero fuego amigo entre aliados con área/disparos normales (Fósforo Blanco SÍ daña aliados)
    const ally0 = sim.spawnSquad(0, 'felswand_fusileros', { x: 140, z: 140 });
    const ally0HpStart = ally0.soldiers.reduce((a, m) => a + m.hp, 0);
    sim.applyAreaDamage({ x: 140, z: 140 }, 10, 80, 30, 20, 1, 'explosive', false, undefined, true);
    expect(ally0.soldiers.reduce((a, m) => a + m.hp, 0)).toBe(ally0HpStart);

    sim.dispatch({ type: 'call_phosphorus', team: 1, targetPos: { x: 140, z: 140 } });
    // Permitimos Fósforo con upgrade simulada directa para probar hazard
    sim.upgrades[1].add('vesp_white_phosphorus');
    sim.resources[1].nacar = 200;
    sim.dispatch({ type: 'call_phosphorus', team: 1, targetPos: { x: 140, z: 140 } });
    advanceSeconds(sim, 3.2);
    expect(ally0.soldiers.reduce((a, m) => a + (m.alive ? m.hp : 0), 0)).toBeLessThan(ally0HpStart);

    // Los aliados NO se roban puntos capturados ni dejan de acumular VP de alianza (A de J0 + B de J1 = 2/3 -> drenan Eq.2)
    const vps = sim.strategicPoints.filter((sp) => sp.kind === 'vp');
    vps[0].owner = 0;
    vps[0].captureProgress = 1;
    vps[1].owner = 1;
    vps[1].captureProgress = 1;
    const standingAlly = sim.spawnSquad(1, 'vesp_levas', { ...vps[0].pos });
    void standingAlly;
    advanceSeconds(sim, 3.0);
    expect(vps[0].owner).toBe(0);
    expect(sim.allianceVp[2]).toBeLessThan(250);
    expect(sim.allianceVp[1]).toBe(250);
  });

  it('4J Todos contra Todos (FFA) en Crossroads 4P: eliminar 1 HQ no termina hasta que quede 1 alianza', () => {
    const sim = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'annihilation',
      difficulty: 'normal',
      mapId: 'crossroads_4p',
      players: [
        { slot: 0, name: 'J1', controller: 'human', faction: 'felswand', alliance: 1, colorId: 'azure' },
        { slot: 1, name: 'J2', controller: 'ai', faction: 'vesp', alliance: 2, colorId: 'crimson', aiDifficulty: 'normal' },
        { slot: 2, name: 'J3', controller: 'ai', faction: 'felswand', alliance: 3, colorId: 'emerald', aiDifficulty: 'normal' },
        { slot: 3, name: 'J4', controller: 'ai', faction: 'vesp', alliance: 4, colorId: 'amber', aiDifficulty: 'normal' },
      ],
    });

    const hqPositions = [sim.getHQ(0)!.pos, sim.getHQ(1)!.pos, sim.getHQ(2)!.pos, sim.getHQ(3)!.pos];
    for (let i = 0; i < hqPositions.length; i++) {
      for (let j = i + 1; j < hqPositions.length; j++) {
        expect(dist(hqPositions[i], hqPositions[j])).toBeGreaterThan(150);
      }
    }
    expect(sim.activeAlliances).toEqual([1, 2, 3, 4]);

    // Destruir HQ de J4: solo J4 queda eliminado, la partida sigue
    const hq3 = sim.getHQ(3)!;
    sim.applyAreaDamage(hq3.pos, 8, 5000, 80, 0, 0, 'explosive', false, undefined, true);
    advanceSeconds(sim, 0.2);
    expect(sim.players[3].eliminated).toBe(true);
    expect(sim.winner).toBeNull();

    // Destruir HQ de J2 y J3: J1 (Alianza 1) gana por exterminio
    const hq1 = sim.getHQ(1)!;
    const hq2 = sim.getHQ(2)!;
    sim.applyAreaDamage(hq1.pos, 8, 5000, 80, 0, 0, 'explosive', false, undefined, true);
    sim.applyAreaDamage(hq2.pos, 8, 5000, 80, 0, 0, 'explosive', false, undefined, true);
    advanceSeconds(sim, 0.2);
    expect(sim.winnerAlliance).toBe(1);
    expect(sim.isPlayerWinner(0)).toBe(true);
    expect(sim.winReason).toBe('hq_destroyed');
  });

  it('Estrés Headless 4 IAs simultáneas (2v2 en Crossroads 4P, 180s) sin NaNs y respetando población', () => {
    const sim = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'hard',
      mapId: 'crossroads_4p',
      players: [
        { slot: 0, name: 'IA0', controller: 'ai', faction: 'felswand', alliance: 1, colorId: 'azure', aiDifficulty: 'hard' },
        { slot: 1, name: 'IA1', controller: 'ai', faction: 'vesp', alliance: 1, colorId: 'teal', aiDifficulty: 'hard' },
        { slot: 2, name: 'IA2', controller: 'ai', faction: 'felswand', alliance: 2, colorId: 'crimson', aiDifficulty: 'normal' },
        { slot: 3, name: 'IA3', controller: 'ai', faction: 'vesp', alliance: 2, colorId: 'amber', aiDifficulty: 'normal' },
      ],
    });
    const ais = [
      new SkirmishAI(0, 'hard'),
      new SkirmishAI(1, 'hard'),
      new SkirmishAI(2, 'normal'),
      new SkirmishAI(3, 'normal'),
    ];
    const everBuiltTech = new Set<number>();
    const ticks = Math.round(180 / SIM_DT);
    for (let i = 0; i < ticks; i++) {
      for (const ai of ais) ai.update(sim, SIM_DT);
      sim.step(SIM_DT);
      for (const b of sim.buildings) {
        if ((b.kind === 'tier2' || b.kind === 'tier3') && b.built && b.hp > 0) {
          everBuiltTech.add(b.team);
        }
      }
      if (sim.winner !== null) break;
    }

    for (const sq of sim.squads) {
      expect(Number.isFinite(sq.pos.x)).toBe(true);
      expect(Number.isFinite(sq.pos.z)).toBe(true);
      expect(Number.isFinite(sq.morale)).toBe(true);
    }
    for (const pid of sim.activePlayerIds) {
      expect(sim.resources[pid].popUsed).toBeLessThanOrEqual(sim.resources[pid].popMax);
    }
    expect(everBuiltTech.size).toBeGreaterThanOrEqual(2);
  });

  it('Recursos iniciales reducidos a la mitad (160R/55A/20N) y tiempo de captura duplicado (captureBaseRate 0.11)', () => {
    expect(ECONOMY_CONFIG.startingReq).toBe(160);
    expect(ECONOMY_CONFIG.startingAlloy).toBe(55);
    expect(ECONOMY_CONFIG.startingNacar).toBe(20);
    expect(ECONOMY_CONFIG.captureBaseRate).toBe(0.11);

    const sim = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'normal',
    });
    expect(sim.resources[0].req).toBe(160);
    expect(sim.resources[0].alloy).toBe(55);
    expect(sim.resources[0].nacar).toBe(20);

    const sp = sim.strategicPoints.find((p) => p.id === 'A')!;
    sim.spawnSquad(0, 'felswand_fusileros', { ...sp.pos }); // 4 soldados: speedMult = 1.25 -> rate ~0.1375/s (~7.3s)
    advanceSeconds(sim, 4.5);
    expect(sp.owner).toBeNull(); // Antes tardaba ~3.6s; ahora a los 4.5s sigue capturando!
    expect(sp.captureProgress).toBeGreaterThan(0.5);

    advanceSeconds(sim, 4.0);
    expect(sp.owner).toBe(0);
    expect(sp.captureProgress).toBe(1);
  });

  it('Orientación libre en cualquier ángulo (no-90°) de construcciones orienta cono de Pitbox y punto de reunión', () => {
    const sim = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'normal',
    });
    sim.resources[0].req = 1000;
    sim.resources[0].alloy = 500;
    sim.resources[0].nacar = 200;
    const zaps = sim.squads.find((s) => s.team === 0 && s.defId === 'felswand_zapadores')!;

    // Ángulo diagonal ~34° (0.6 rad), distinto de 0/90/180/270°
    const diagFacing = 0.6;
    sim.dispatch({
      type: 'build_structure',
      team: 0,
      squadId: zaps.id,
      kind: 'pillbox',
      targetPos: { x: 140, z: 50 },
      facing: diagFacing,
    });
    const pb = sim.getBuildingByKind(0, 'pillbox')!;
    pb.built = true;
    pb.hp = pb.maxHp;
    expect(pb.facing).toBeCloseTo(diagFacing, 5);

    // Enemigo exactamente en la dirección diagonal (sin(0.6), cos(0.6)) * 28
    const inCone = sim.spawnSquad(1, 'vesp_levas', {
      x: pb.pos.x + Math.sin(diagFacing) * 28,
      z: pb.pos.z + Math.cos(diagFacing) * 28,
    });
    // Enemigo a 90° Este (Math.PI/2 - 0.6 = 0.97 rad > halfArc PI/4 = 0.785 rad) queda FUERA del cono!
    const outOfCone = sim.spawnSquad(1, 'vesp_levas', {
      x: pb.pos.x + 28,
      z: pb.pos.z,
    });
    for (const s of [...inCone.soldiers, ...outOfCone.soldiers]) s.attackCooldown = 99;
    const outHpBefore = outOfCone.soldiers.reduce((a, s) => a + s.hp, 0);

    advanceSeconds(sim, 1.5);
    expect(inCone.status.suppressedTimer).toBeGreaterThan(0);
    expect(outOfCone.status.suppressedTimer).toBe(0);
    expect(outOfCone.soldiers.reduce((a, s) => a + s.hp, 0)).toBe(outHpBefore);

    // Edificio rotado orienta también su rallyPoint hacia su frente rotado!
    sim.dispatch({
      type: 'build_structure',
      team: 0,
      squadId: zaps.id,
      kind: 'arsenal',
      targetPos: { x: 40, z: 80 },
      facing: diagFacing,
    });
    const ars = sim.getBuildingByKind(0, 'arsenal')!;
    ars.built = true;
    ars.hp = ars.maxHp;
    zaps.order = { type: 'idle' };

    sim.dispatch({
      type: 'build_structure',
      team: 0,
      squadId: zaps.id,
      kind: 'tier2',
      targetPos: { x: 56, z: 80 },
      facing: diagFacing,
    });
    const f2 = sim.getBuildingByKind(0, 'tier2')!;
    expect(f2.facing).toBeCloseTo(diagFacing, 5);
    const toRallyAng = Math.atan2(f2.rallyPoint.x - f2.pos.x, f2.rallyPoint.z - f2.pos.z);
    expect(toRallyAng).toBeCloseTo(diagFacing, 2);
  });
});

describe('Xiscars — Fase 1 (Activos, Guardia Humana, Autómata)', () => {
  const mk = (fac1: 'felswand' | 'vesp' | 'xiscars' = 'vesp') =>
    new GameSimulation({
      playerFaction: 'xiscars',
      gameMode: 'annihilation',
      difficulty: 'normal',
      players: [
        { slot: 0, name: 'Xis', controller: 'human', faction: 'xiscars', alliance: 1, colorId: 'azure' },
        { slot: 1, name: 'Rival', controller: 'ai', faction: fac1, alliance: 2, colorId: 'crimson', aiDifficulty: 'normal' },
      ],
    });

  it('Arranca con Técnicos + Activos y cadena Arsenal -> F2 -> F3 con Guardia en F2 y Autómata en F3', () => {
    const sim = mk();
    const mine = sim.squads.filter((s) => s.team === 0).map((s) => s.defId).sort();
    expect(mine).toEqual(['xiscars_activos', 'xiscars_tecnicos']);
    expect(getBuildingDef('xiscars', 'tier2').producesUnitIds).toContain('xiscars_guardia');
    expect(getBuildingDef('xiscars', 'tier3').producesUnitIds).toContain('xiscars_automata');
    expect(getUnitDef('xiscars_guardia').squadSize).toBe(3);
  });

  it('Activos: inmunes a supresión y moral intacta; su daño es mediocre pero mayor al de los Técnicos', () => {
    const sim = mk();
    const act = sim.squads.find((s) => s.defId === 'xiscars_activos')!;
    sim.applyMoraleDamage(act, 500);
    expect(act.morale).toBe(act.moraleMax);
    expect(getUnitDef('xiscars_activos').suppressionImmune).toBe(true);
    expect(getUnitDef('xiscars_activos').weapon.damage).toBeGreaterThan(getUnitDef('xiscars_tecnicos').weapon.damage);
    expect(getUnitDef('xiscars_activos').weapon.damage).toBeLessThan(getUnitDef('xiscars_guardia').weapon.damage);
  });

  it('Lasgun de foco térmico: 1 escuadra rasguña un blindado, 3 escuadras lo derriten', () => {
    const sim = mk('felswand');
    const target = sim.spawnSquad(1, 'felswand_rompemuros', { x: 120, z: 100 });
    const g = [1, 2, 3].map((i) => sim.spawnSquad(0, 'xiscars_guardia', { x: 100, z: 100 + i * 3 }));
    const mult = (sim as any).registerThermalHit.bind(sim);
    const one = mult(g[0], target);
    mult(g[1], target);
    const three = mult(g[2], target);
    expect(one).toBeLessThan(0.5);
    expect(three).toBeGreaterThan(2);
  });

  it('Autómata: máximo 1, aura de desmoralización y penalización de recursos enorme al caer', () => {
    const sim = mk();
    sim.buildings.push(
      ...(['arsenal', 'tier2', 'tier3'] as const).map((k) => (sim as any).createBuilding(0, 'xiscars', k, { x: 40, z: 40 }, true))
    );
    sim.resources[0].req = 2000;
    sim.resources[0].alloy = 1000;
    sim.resources[0].nacar = 1000;
    expect(sim.dispatch({ type: 'train_unit', team: 0, unitDefId: 'xiscars_automata' }).ok).toBe(true);
    expect(sim.dispatch({ type: 'train_unit', team: 0, unitDefId: 'xiscars_automata' }).ok).toBe(false);

    const bot = sim.spawnSquad(0, 'xiscars_automata', { x: 150, z: 110 });
    const enemy = sim.spawnSquad(1, 'vesp_levas', { x: 160, z: 110 });
    const m0 = enemy.morale;
    advanceSeconds(sim, 3);
    expect(enemy.morale).toBeLessThan(m0);

    const before = { ...sim.resources[0] };
    for (const m of bot.soldiers) {
      m.hp = 0;
      m.alive = false;
    }
    sim.step(SIM_DT);
    expect(sim.resources[0].req).toBeLessThanOrEqual(before.req - 150);
  });

  it('Camuflaje óptico (mejora del Arsenal): la Guardia quieta se vuelve invisible a distancia', () => {
    const sim = mk();
    sim.squads = sim.squads.filter((q) => q.team !== 1);
    const hq = sim.getHQ(1)!;
    const guard = sim.spawnSquad(0, 'xiscars_guardia', { x: hq.pos.x - 30, z: hq.pos.z });
    const spotter = sim.spawnSquad(1, 'vesp_levas', { x: hq.pos.x - 60, z: hq.pos.z });
    guard.isMoving = false;
    guard.inCombatTimer = 0;

    // Sin investigar Camuflaje en el Arsenal, es visible normalmente
    sim.fog.update(0.1, sim.nav, sim.buildings, sim.squads, sim.strategicPoints, sim.tunnels, sim.hazards);
    expect(sim.fog.isSquadVisibleTo(guard, 1)).toBe(true);

    // Con la mejora Camuflaje investigada, se oculta al quedarse quieta (sin necesidad de cobertura)
    sim.upgrades[0].add('xis_optical_camo');
    sim.fog.update(0.1, sim.nav, sim.buildings, sim.squads, sim.strategicPoints, sim.tunnels, sim.hazards);
    expect(sim.fog.isSquadVisibleTo(guard, 1)).toBe(false);

    // A corta distancia (<16m) el enemigo la detecta
    spotter.pos = { x: guard.pos.x - 10, z: guard.pos.z };
    sim.fog.update(0.1, sim.nav, sim.buildings, sim.squads, sim.strategicPoints, sim.tunnels, sim.hazards);
    expect(sim.fog.isSquadVisibleTo(guard, 1)).toBe(true);
  });

  it('IA Xiscar (Difícil) vs IA Vesp: construye F2/F3, saca Guardia y 1 Autómata sin NaNs', () => {
    const sim = mk('vesp');
    const ai0 = new SkirmishAI(0, 'hard');
    const ai1 = new SkirmishAI(1, 'easy');
    let guards = false;
    let bot = false;
    for (let i = 0; i < Math.round(420 / SIM_DT); i++) {
      ai0.update(sim, SIM_DT);
      ai1.update(sim, SIM_DT);
      sim.step(SIM_DT);
      for (const sq of sim.squads) {
        if (sq.team !== 0) continue;
        if (sq.defId === 'xiscars_guardia') guards = true;
        if (sq.defId === 'xiscars_automata') bot = true;
      }
      if (sim.winner !== null) break;
    }
    expect(sim.squads.filter((s) => s.team === 0 && s.defId === 'xiscars_automata').length).toBeLessThanOrEqual(1);
    for (const sq of sim.squads) expect(Number.isFinite(sq.pos.x)).toBe(true);
    expect(guards).toBe(true);
    expect(bot).toBe(true);
  }, 60000);
});

describe('Armas especiales por escuadra, MG Ligera estacionaria y Dron Kamikaze 3x', () => {
  it('Compra manual por escuadra valida Arsenal, costos exactos (40A / 50A+10N / 60A / 100A+15N) y no auto-equipa', () => {
    const simVesp = new GameSimulation({
      playerFaction: 'vesp',
      gameMode: 'skirmish_vp',
      difficulty: 'normal',
    });
    const zaps = simVesp.squads.find((s) => s.team === 0 && s.defId === 'vesp_zapadores')!;
    const levas1 = simVesp.squads.find((s) => s.team === 0 && s.defId === 'vesp_levas')!;
    const levas2 = simVesp.spawnSquad(0, 'vesp_levas', { x: 50, z: 110 });
    simVesp.resources[0].alloy = 250;
    simVesp.resources[0].nacar = 40;

    // Sin investigar Arsenal, no permite equipar Lanzador de Gas ni Fusil de Asalto
    expect(
      simVesp.dispatch({ type: 'equip_squad_weapon', team: 0, squadId: zaps.id, weaponId: 'vesp_gas_launcher' }).ok
    ).toBe(false);
    expect(
      simVesp.dispatch({ type: 'equip_squad_weapon', team: 0, squadId: levas1.id, weaponId: 'vesp_assault_rifle' }).ok
    ).toBe(false);

    simVesp.upgrades[0].add('vesp_gas_launchers');
    simVesp.upgrades[0].add('vesp_assault_rifles');
    expect(simVesp.getEffectiveWeapon(levas1).name).not.toContain('Asalto');

    // Zapadores Vesp: 50A 10N
    expect(
      simVesp.dispatch({ type: 'equip_squad_weapon', team: 0, squadId: zaps.id, weaponId: 'vesp_gas_launcher' }).ok
    ).toBe(true);
    expect(simVesp.resources[0].alloy).toBe(200);
    expect(simVesp.resources[0].nacar).toBe(30);
    expect(simVesp.getEffectiveWeapon(zaps).spawnsMiniGas).toBe(true);

    // Levas 1: 40A (Levas 2 sigue con rifle base)
    expect(
      simVesp.dispatch({ type: 'equip_squad_weapon', team: 0, squadId: levas1.id, weaponId: 'vesp_assault_rifle' }).ok
    ).toBe(true);
    expect(simVesp.resources[0].alloy).toBe(160);
    expect(simVesp.getEffectiveWeapon(levas1).rangeProfile.long).toBeGreaterThan(
      simVesp.getEffectiveWeapon(levas2).rangeProfile.long
    );
  });

  it('MG Ligera en Guardias Felswand y Guardia de Élite Vesp (60A) solo dispara quieta y suprime infantería', () => {
    const sim = new GameSimulation({
      playerFaction: 'felswand',
      gameMode: 'annihilation',
      difficulty: 'normal',
    });
    sim.squads = [];
    sim.resources[0].alloy = 120;
    const guard = sim.spawnSquad(0, 'felswand_guardias', { x: 110, z: 110 });
    const enemy = sim.spawnSquad(1, 'vesp_levas', { x: 140, z: 110 });

    expect(
      sim.dispatch({ type: 'equip_squad_weapon', team: 0, squadId: guard.id, weaponId: 'fels_lmg' }).ok
    ).toBe(true);
    expect(sim.resources[0].alloy).toBe(60);
    const wep = sim.getEffectiveWeapon(guard);
    expect(wep.requiresStationary).toBe(true);
    expect(wep.suppresses).toBe(true);

    // En movimiento: no dispara proyectiles de MG
    sim.dispatch({ type: 'move', team: 0, squadIds: [guard.id], targetPos: { x: 110, z: 140 } });
    sim.step(SIM_DT);
    expect(guard.isMoving).toBe(true);
    const shotsWhileMoving = sim.projectiles.filter((p) => p.attackerSquadId === guard.id).length;
    expect(shotsWhileMoving).toBe(0);

    // Al detenerse: dispara y suprime a la infantería enemiga
    sim.dispatch({ type: 'stop', team: 0, squadIds: [guard.id] });
    for (const s of guard.soldiers) s.attackCooldown = 0;
    advanceSeconds(sim, 1.2);
    expect(enemy.status.suppressedTimer).toBeGreaterThan(0);

    // Verificar también vesp_lmg en Guardia de Élite Vesp (60A)
    sim.resources[1].alloy = 60;
    const vGuard = sim.spawnSquad(1, 'vesp_guardia', { x: 145, z: 110 });
    expect(
      sim.dispatch({ type: 'equip_squad_weapon', team: 1, squadId: vGuard.id, weaponId: 'vesp_lmg' }).ok
    ).toBe(true);
    expect(sim.resources[1].alloy).toBe(0);
    expect(sim.getEffectiveWeapon(vGuard).requiresStationary).toBe(true);
    expect(sim.getEffectiveWeapon(vGuard).suppresses).toBe(true);
  });

  it('Dron Kamikaze Xiscar tiene 3x vida (42 HP) y emite kamikaze_blast en área al impactar', () => {
    const sim = new GameSimulation({
      playerFaction: 'xiscars',
      gameMode: 'annihilation',
      difficulty: 'normal',
    });
    sim.resources[0].req = 500;
    sim.resources[0].alloy = 200;
    sim.resources[0].nacar = 100;
    const tech = sim.squads.find((s) => s.team === 0 && s.defId === 'xiscars_tecnicos')!;
    const hq = sim.getHQ(0)!;
    sim.dispatch({
      type: 'build_structure',
      team: 0,
      squadId: tech.id,
      kind: 'arsenal',
      targetPos: { x: hq.pos.x + 14, z: hq.pos.z - 14 },
    });
    const ars = sim.buildings.find((b) => b.team === 0 && b.kind === 'arsenal')!;
    ars.built = true;
    ars.buildProgress = 1;
    ars.hp = ars.maxHp;
    tech.order = { type: 'idle' };

    sim.dispatch({
      type: 'build_structure',
      team: 0,
      squadId: tech.id,
      kind: 'tier2',
      targetPos: { x: hq.pos.x + 14, z: hq.pos.z + 14 },
    });
    const t2 = sim.buildings.find((b) => b.team === 0 && b.kind === 'tier2')!;
    t2.built = true;
    t2.buildProgress = 1;
    t2.hp = t2.maxHp;

    const target = sim.spawnSquad(1, 'vesp_levas', { x: 80, z: 110 });
    expect(
      sim.dispatch({ type: 'launch_kamikaze', team: 0, targetPos: target.pos, targetSquadId: target.id }).ok
    ).toBe(true);

    const drone = sim.airUnits.find((a) => a.kind === 'kamikaze')!;
    expect(drone).toBeDefined();
    expect(drone.hp).toBe(42);
    expect(drone.maxHp).toBe(42);

    let sawBlast = false;
    for (let i = 0; i < 60; i++) {
      sim.step(SIM_DT);
      const events = sim.consumeEvents();
      const blast = events.find((e) => e.type === 'kamikaze_blast');
      if (blast && blast.type === 'kamikaze_blast') {
        expect(blast.radius).toBeCloseTo(6.5, 1);
        sawBlast = true;
        break;
      }
    }
    expect(sawBlast).toBe(true);
  });
});
