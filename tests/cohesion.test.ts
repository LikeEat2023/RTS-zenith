import { describe, expect, it } from 'vitest';
import { computeSimHash } from '../src/net/lockstep';
import { COHESION_CONFIG, getUnitDef } from '../src/sim/factions';
import { GameSimulation, SIM_DT } from '../src/sim/simulation';
import { FactionId, GameConfig, SquadState } from '../src/sim/types';

function makeSim(
  fac0: FactionId,
  fac1: FactionId,
  cohesionEnabled = true,
  seed = 4242,
  extra?: Partial<GameConfig>
): GameSimulation {
  return new GameSimulation({
    playerFaction: fac0,
    gameMode: 'annihilation',
    difficulty: 'normal',
    cohesionEnabled,
    seed,
    players: [
      { slot: 0, name: 'P1', controller: 'human', faction: fac0, alliance: 1, colorId: 'azure' },
      { slot: 1, name: 'P2', controller: 'human', faction: fac1, alliance: 2, colorId: 'crimson' },
    ],
    ...extra,
  });
}

function wipeSquad(sim: GameSimulation, sq: SquadState, heavyBlast = false): void {
  sq.lastFatalHeavyBlast = heavyBlast;
  for (const s of sq.soldiers) {
    s.hp = 0;
    s.alive = false;
  }
  sim.step(SIM_DT);
}

describe('Cohesión de Ejército (Moral Global) y Sistema de Heridos / Rescate', () => {
  it('Desactivada (cohesionEnabled: false): no descuenta cohesión ni genera heridos', () => {
    const sim = makeSim('xiscars', 'vesp', false);
    const guard = sim.spawnSquad(0, 'xiscars_guardia', { x: 100, z: 100 });
    wipeSquad(sim, guard, false);
    expect(sim.resources[0].cohesion).toBe(100);
    expect(sim.downedUnits.length).toBe(0);
  });

  it('Activos Lobotomizados nunca ganan veteranía, no generan heridos y cuestan 0% cohesión', () => {
    const sim = makeSim('xiscars', 'vesp', true);
    const activos = sim.squads.find((s) => s.team === 0 && s.defId === 'xiscars_activos')!;
    sim.awardSquadXp(activos.id, 999);
    expect(activos.xp).toBe(0);
    expect(activos.vetLevel).toBe(0);

    wipeSquad(sim, activos, false);
    expect(sim.downedUnits.length).toBe(0);
    expect(sim.resources[0].cohesion).toBe(100);
  });

  it('Xiscars: Guardia Humana (-20%) y Autómata (-30%), y colapso al 0% termina la partida', () => {
    const sim = makeSim('xiscars', 'vesp', true);
    const g1 = sim.spawnSquad(0, 'xiscars_guardia', { x: 110, z: 110 });
    wipeSquad(sim, g1, true); // heavy blast -> instant wipe
    expect(sim.resources[0].cohesion).toBe(80);

    const bot = sim.spawnSquad(0, 'xiscars_automata', { x: 110, z: 110 });
    wipeSquad(sim, bot, true);
    expect(sim.resources[0].cohesion).toBe(50);

    // Drop remaining 50% -> cohesion_collapsed defeat
    const g2 = sim.spawnSquad(0, 'xiscars_guardia', { x: 110, z: 110 });
    const bot2 = sim.spawnSquad(0, 'xiscars_automata', { x: 110, z: 110 });
    wipeSquad(sim, g2, true);
    wipeSquad(sim, bot2, true);
    expect(sim.resources[0].cohesion).toBe(0);
    expect(sim.winnerAlliance).toBe(2);
    expect(sim.winReason).toBe('cohesion_collapsed');
  });

  it('2v2: si la cohesión de un jugador llega a 0%, queda eliminado solo ese jugador y su aliado sigue peleando', () => {
    const sim = new GameSimulation({
      playerFaction: 'xiscars',
      gameMode: 'annihilation',
      difficulty: 'normal',
      cohesionEnabled: true,
      mapId: 'crossroads_4p',
      players: [
        { slot: 0, name: 'Xis1', controller: 'human', faction: 'xiscars', alliance: 1, colorId: 'azure' },
        { slot: 1, name: 'FelsAlly', controller: 'human', faction: 'felswand', alliance: 1, colorId: 'emerald' },
        { slot: 2, name: 'Vesp1', controller: 'human', faction: 'vesp', alliance: 2, colorId: 'crimson' },
        { slot: 3, name: 'Vesp2', controller: 'human', faction: 'vesp', alliance: 2, colorId: 'amber' },
      ],
    });
    sim.resources[0].cohesion = 0;
    sim.step(SIM_DT);
    expect(sim.players[0].eliminated).toBe(true);
    expect(sim.players[1].eliminated).toBe(false);
    expect(sim.winner).toBeNull();
  });

  it('Umbral <30% de cohesión: aumenta daño a la moral (+45%) y ralentiza refuerzos', () => {
    const simA = makeSim('felswand', 'vesp', true);
    const simB = makeSim('felswand', 'vesp', true);
    simB.resources[0].cohesion = 20;

    const sqA = simA.squads.find((s) => s.team === 0 && s.defId === 'felswand_fusileros')!;
    const sqB = simB.squads.find((s) => s.team === 0 && s.defId === 'felswand_fusileros')!;
    simA.applyMoraleDamage(sqA, 20);
    simB.applyMoraleDamage(sqB, 20);
    expect(sqB.morale).toBeLessThan(sqA.morale);
  });

  it('Felswand: costos aprobados (5/10/15), abandono sin intento = -15%, rescate gratis en HQ conserva veteranía y pausa timer 45s', () => {
    expect(getUnitDef('felswand_fusileros').cohesionCost).toBe(5);
    expect(getUnitDef('felswand_guardias').cohesionCost).toBe(10);
    expect(getUnitDef('felswand_transporte').cohesionCost).toBe(10);
    expect(getUnitDef('felswand_rompemuros').cohesionCost).toBe(15);

    const sim = makeSim('felswand', 'vesp', true, 12345);
    const hq = sim.getHQ(0)!;

    // 1) Spawn a veteran Fusileros squad and force downed unit until deterministic 50% hits
    let downedId = -1;
    for (let k = 0; k < 12; k++) {
      const sq = sim.spawnSquad(0, 'felswand_fusileros', { x: hq.pos.x + 36, z: hq.pos.z });
      sim.awardSquadXp(sq.id, 250); // Vet 2
      wipeSquad(sim, sq, false);
      if (sim.downedUnits.length > 0) {
        downedId = sim.downedUnits[sim.downedUnits.length - 1].id;
        break;
      }
    }
    expect(downedId).toBeGreaterThan(0);

    // 2) Pick up with another Felswand squad -> timer freezes & revives FREE at HQ with Vet 2!
    const rescuer = sim.spawnSquad(0, 'felswand_zapadores', { x: hq.pos.x + 37, z: hq.pos.z });
    const downed = sim.getDowned(downedId)!;
    const prevCohesion = sim.resources[0].cohesion;
    const prevReq = sim.resources[0].req;

    expect(sim.dispatch({ type: 'rescue_downed', team: 0, squadId: rescuer.id, downedId }).ok).toBe(true);
    sim.step(SIM_DT);
    expect(downed.carrierSquadId).toBe(rescuer.id);
    expect(downed.everPickedUp).toBe(true);

    const frozenTimer = downed.bleedTimer;
    for (let i = 0; i < 20; i++) sim.step(SIM_DT);
    expect(downed.bleedTimer).toBe(frozenTimer); // timer frozen while carried!

    // Move carrier right into HQ radius -> automatic FREE rescue!
    rescuer.pos = { ...hq.pos };
    sim.step(SIM_DT);
    expect(sim.getDowned(downedId)).toBeUndefined();
    expect(sim.resources[0].cohesion).toBe(prevCohesion);
    expect(sim.resources[0].req).toBeGreaterThanOrEqual(prevReq);
    const revived = sim.squads.find((s) => s.team === 0 && s.defId === 'felswand_fusileros' && s.vetLevel === 2);
    expect(revived).toBeDefined();
    expect(revived!.soldiers.filter((s) => s.alive).length).toBe(1);

    // 3) Abandon a downed Felswand squad without ever picking it up -> -15% penalty!
    let abandonedId = -1;
    for (let k = 0; k < 12; k++) {
      const sq = sim.spawnSquad(0, 'felswand_fusileros', { x: 180, z: 110 });
      wipeSquad(sim, sq, false);
      if (sim.downedUnits.length > 0) {
        abandonedId = sim.downedUnits[sim.downedUnits.length - 1].id;
        break;
      }
    }
    expect(abandonedId).toBeGreaterThan(0);
    const cohBeforeAbandon = sim.resources[0].cohesion;
    const ab = sim.getDowned(abandonedId)!;
    ab.bleedTimer = 0.02;
    sim.step(SIM_DT);
    expect(sim.resources[0].cohesion).toBe(cohBeforeAbandon - COHESION_CONFIG.felswandAbandonPenalty);
  });

  it('Xiscars: Guardia Humana entra en cúpula de estasis (140 HP) y puede rescatarse con VTOL médico [C]', () => {
    const sim = makeSim('xiscars', 'vesp', true, 777);
    const hq = sim.getHQ(0)!;
    let downedId = -1;
    for (let k = 0; k < 12; k++) {
      const g = sim.spawnSquad(0, 'xiscars_guardia', { x: hq.pos.x + 55, z: hq.pos.z });
      wipeSquad(sim, g, false);
      if (sim.downedUnits.length > 0) {
        downedId = sim.downedUnits[sim.downedUnits.length - 1].id;
        break;
      }
    }
    expect(downedId).toBeGreaterThan(0);
    const d = sim.getDowned(downedId)!;
    expect(d.stasisShieldHp).toBe(COHESION_CONFIG.stasisShieldHp);

    // Stasis dome absorbs enemy fire before HP drops
    sim.damageDownedUnit(d, 80, 1);
    expect(d.stasisShieldHp).toBe(60);
    expect(d.hp).toBe(COHESION_CONFIG.downedHp);

    // Call medical VTOL extraction
    sim.resources[0].req = 500;
    sim.resources[0].alloy = 200;
    const res = sim.dispatch({ type: 'vtol_medevac', team: 0, downedId });
    expect(res.ok).toBe(true);
    expect(d.vtolExtractingAirId).not.toBeNull();
  });

  it('Vesp: Celadora da Tiro de Gracia a herido Vesp e inspira Fervor Fanático en área', () => {
    const sim = makeSim('vesp', 'felswand', true, 999);
    const cel = sim.spawnSquad(0, 'vesp_celadora', { x: 140, z: 110 });
    const allyLevas = sim.spawnSquad(0, 'vesp_levas', { x: 146, z: 110 });
    allyLevas.morale = 30;

    let downedId = -1;
    for (let k = 0; k < 12; k++) {
      const victim = sim.spawnSquad(0, 'vesp_levas', { x: 143, z: 110 });
      wipeSquad(sim, victim, false);
      if (sim.downedUnits.length > 0) {
        downedId = sim.downedUnits[sim.downedUnits.length - 1].id;
        break;
      }
    }
    expect(downedId).toBeGreaterThan(0);
    expect(cel.soldiers.some((s) => s.alive)).toBe(true);

    // Advance 1 tick -> nearby Celadora executes downed Vesp and grants Fanatical Fervor!
    sim.step(SIM_DT);
    expect(sim.getDowned(downedId)).toBeUndefined();
    expect(allyLevas.status.fervorTimer).toBeGreaterThan(0);
    expect(allyLevas.moraleState).toBe('fervor');
  });

  it('Determinismo Online P2P con cohesión activa y misma seed (localPlayerId 0 vs 1)', () => {
    const simA = makeSim('felswand', 'xiscars', true, 202604, { localPlayerId: 0 });
    const simB = makeSim('felswand', 'xiscars', true, 202604, { localPlayerId: 1 });
    for (let i = 0; i < 6; i++) {
      const sA = simA.spawnSquad(0, 'felswand_fusileros', { x: 120 + i * 2, z: 100 });
      const sB = simB.spawnSquad(0, 'felswand_fusileros', { x: 120 + i * 2, z: 100 });
      wipeSquad(simA, sA, false);
      wipeSquad(simB, sB, false);
    }
    expect(simA.downedUnits.length).toBe(simB.downedUnits.length);
    expect(computeSimHash(simA)).toBe(computeSimHash(simB));
  });

  it('No remata heridos automáticamente (trampa táctica), pero finish_downed manual sí los remata y rescate conserva arma especial', () => {
    const sim = makeSim('felswand', 'vesp', true, 5555);
    const hq = sim.getHQ(0)!;
    sim.resources[0].alloy = 200;
    sim.upgrades[0].add('fels_extended_arms');

    // Crear una escuadra de Fusileros con Subfusiles comprados y abatirla
    let downedId = -1;
    for (let k = 0; k < 12; k++) {
      const sq = sim.spawnSquad(0, 'felswand_fusileros', { x: 140, z: 110 });
      sim.dispatch({ type: 'equip_squad_weapon', team: 0, squadId: sq.id, weaponId: 'fels_smg' });
      wipeSquad(sim, sq, false);
      if (sim.downedUnits.length > 0) {
        downedId = sim.downedUnits[sim.downedUnits.length - 1].id;
        break;
      }
    }
    expect(downedId).toBeGreaterThan(0);
    const downed = sim.getDowned(downedId)!;
    expect(downed.equippedWeapon).toBe('fels_smg');

    // Poner una escuadra enemiga justo al lado sin orden finish_downed -> NO debe rematarlo automáticamente
    const enemy = sim.spawnSquad(1, 'vesp_levas', { x: 144, z: 110 });
    const hpBefore = downed.hp;
    for (let i = 0; i < 20; i++) sim.step(SIM_DT);
    expect(downed.hp).toBe(hpBefore);
    expect(sim.getDowned(downedId)).toBeDefined();

    // Rescate en base conserva el arma especial equipada!
    const rescuer = sim.spawnSquad(0, 'felswand_zapadores', { x: 140, z: 111 });
    sim.dispatch({ type: 'rescue_downed', team: 0, squadId: rescuer.id, downedId });
    sim.step(SIM_DT);
    rescuer.pos = { ...hq.pos };
    sim.step(SIM_DT);
    expect(sim.getDowned(downedId)).toBeUndefined();
    const revived = sim.squads.find((s) => s.team === 0 && s.defId === 'felswand_fusileros' && s.equippedWeapon === 'fels_smg');
    expect(revived).toBeDefined();

    // Ahora probar orden manual finish_downed sobre un herido -> SÍ lo remata
    let downedId2 = -1;
    for (let k = 0; k < 12; k++) {
      const sq = sim.spawnSquad(0, 'felswand_fusileros', { x: 140, z: 115 });
      wipeSquad(sim, sq, false);
      if (sim.downedUnits.length > 0) {
        downedId2 = sim.downedUnits[sim.downedUnits.length - 1].id;
        break;
      }
    }
    expect(downedId2).toBeGreaterThan(0);
    expect(sim.dispatch({ type: 'finish_downed', team: 1, squadIds: [enemy.id], downedId: downedId2 }).ok).toBe(true);
    for (let i = 0; i < 40; i++) sim.step(SIM_DT);
    expect(sim.getDowned(downedId2)).toBeUndefined();
  });
});

