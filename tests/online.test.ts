import { describe, expect, it } from 'vitest';
import { LockstepEngine, computeSimHash } from '../src/net/lockstep';
import { TurnBundle, normalizeRoomCode } from '../src/net/protocol';
import { SkirmishAI } from '../src/sim/ai';
import { GameSimulation, SIM_DT } from '../src/sim/simulation';
import { GameConfig, PlayerSlotConfig, TeamId } from '../src/sim/types';

function make4pPlayers(): PlayerSlotConfig[] {
  return [
    { slot: 0, name: 'Host', controller: 'human', faction: 'felswand', alliance: 1, colorId: 'azure' },
    { slot: 1, name: 'Guest1', controller: 'human', faction: 'vesp', alliance: 2, colorId: 'crimson' },
    { slot: 2, name: 'Guest2', controller: 'human', faction: 'xiscars', alliance: 1, colorId: 'emerald' },
    { slot: 3, name: 'Bot', controller: 'ai', faction: 'vesp', alliance: 2, colorId: 'amber', aiDifficulty: 'hard' },
  ];
}

describe('Online P2P Lockstep & Determinismo', () => {
  it('Determinismo entre peers distintos (localPlayerId: 0 vs 2) con 4 jugadores, comandos mixtos e IA durante 60s', () => {
    const baseCfg: GameConfig = {
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'hard',
      mapId: 'crossroads_4p',
      players: make4pPlayers(),
      localPlayerId: 0,
    };

    const simA = new GameSimulation({ ...baseCfg, localPlayerId: 0 });
    const simB = new GameSimulation({ ...baseCfg, localPlayerId: 2 });
    const aiA = new SkirmishAI(3, 'hard');
    const aiB = new SkirmishAI(3, 'hard');

    const runCmds = (sim: GameSimulation, tick: number) => {
      if (tick === 2) {
        const sap0 = sim.squads.find((s) => s.team === 0 && s.defId === 'felswand_zapadores')!;
        const sp = sim.strategicPoints[0].pos;
        sim.dispatch({ type: 'move', team: 0, squadIds: [sap0.id], targetPos: sp });
        const levas1 = sim.squads.find((s) => s.team === 1 && s.defId === 'vesp_levas')!;
        sim.dispatch({ type: 'attack_move', team: 1, squadIds: [levas1.id], targetPos: sim.getMapCenter() });
        const act2 = sim.squads.find((s) => s.team === 2 && s.defId === 'xiscars_activos')!;
        sim.dispatch({ type: 'attack_move', team: 2, squadIds: [act2.id], targetPos: sim.getMapCenter() });
      }
      if (tick === 10) {
        sim.dispatch({ type: 'train_unit', team: 0, unitDefId: 'felswand_fusileros' });
        sim.dispatch({ type: 'train_unit', team: 1, unitDefId: 'vesp_levas' });
        sim.dispatch({ type: 'train_unit', team: 2, unitDefId: 'xiscars_activos' });
      }
      if (tick === 30) {
        const sap0 = sim.squads.find((s) => s.team === 0 && s.defId === 'felswand_zapadores')!;
        const hq0 = sim.getHQ(0)!;
        sim.dispatch({
          type: 'build_structure',
          team: 0,
          squadId: sap0.id,
          kind: 'arsenal',
          targetPos: { x: hq0.pos.x + 18, z: hq0.pos.z + 10 },
          facing: 1.15,
        });
      }
      if (tick === 200) {
        const fus0 = sim.squads.find((s) => s.team === 0 && s.defId === 'felswand_fusileros');
        if (fus0) sim.dispatch({ type: 'use_ability', team: 0, squadId: fus0.id });
        const tech2 = sim.squads.find((s) => s.team === 2 && s.defId === 'xiscars_tecnicos');
        const hq2 = sim.getHQ(2)!;
        if (tech2) {
          sim.dispatch({
            type: 'build_structure',
            team: 2,
            squadId: tech2.id,
            kind: 'arsenal',
            targetPos: { x: hq2.pos.x - 16, z: hq2.pos.z + 12 },
            facing: 2.4,
          });
        }
      }
      if (tick === 600) {
        // Test Xiscars air command determinism as well (even if F2 isn't up yet, dispatch path is identical)
        sim.dispatch({ type: 'launch_kamikaze', team: 2, targetPos: sim.getMapCenter() });
      }
    };

    const totalTicks = Math.round(60 / SIM_DT);
    for (let t = 0; t < totalTicks; t++) {
      runCmds(simA, t);
      runCmds(simB, t);
      aiA.update(simA, SIM_DT);
      aiB.update(simB, SIM_DT);
      simA.step(SIM_DT);
      simB.step(SIM_DT);
    }

    expect(computeSimHash(simA)).toBe(computeSimHash(simB));
    expect(simA.squads.length).toBe(simB.squads.length);
    expect(simA.buildings.length).toBe(simB.buildings.length);
    for (const pid of simA.activePlayerIds) {
      expect(simA.resources[pid].req).toBeCloseTo(simB.resources[pid].req, 6);
      expect(simA.resources[pid].alloy).toBeCloseTo(simB.resources[pid].alloy, 6);
      expect(simA.resources[pid].nacar).toBeCloseTo(simB.resources[pid].nacar, 6);
    }
  });

  it('Red Lockstep de 3 humanos + 1 IA Difícil con entrega escalonada mantiene hash idéntico tras 40s', () => {
    const baseCfg: GameConfig = {
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'hard',
      mapId: 'crossroads_4p',
      players: make4pPlayers(),
    };

    const sims = ([0, 1, 2] as TeamId[]).map(
      (slot) => new GameSimulation({ ...baseCfg, localPlayerId: slot })
    );
    const aisByPeer = sims.map(() => [new SkirmishAI(3, 'hard')]);

    // Staggered delivery queue simulating async WebRTC messages
    const guestToHostQueue: Array<{ deliverAt: number; msg: { type: 'turn_cmds'; turn: number; slot: TeamId; cmds: any[] } }> = [];
    const bundleQueue: Array<{ deliverAt: number; targetIdx: number; bundle: TurnBundle }> = [];
    const hashQueue: Array<{ deliverAt: number; targetIdx: number; turn: number; hash: number }> = [];
    let frameIdx = 0;

    let hostEngine!: LockstepEngine;
    const guestEngines: LockstepEngine[] = [];
    let desyncCount = 0;

    hostEngine = new LockstepEngine({
      role: 'host',
      localSlot: 0,
      humanSlots: [0, 1, 2],
      sendToHost: () => {},
      broadcastBundle: (bundle) => {
        bundleQueue.push({ deliverAt: frameIdx + 1, targetIdx: 1, bundle });
        bundleQueue.push({ deliverAt: frameIdx + 2, targetIdx: 2, bundle });
      },
      broadcastSyncHash: (turn, hash) => {
        hashQueue.push({ deliverAt: frameIdx + 1, targetIdx: 1, turn, hash });
        hashQueue.push({ deliverAt: frameIdx + 2, targetIdx: 2, turn, hash });
      },
      onDesync: () => {
        desyncCount++;
      },
    });

    for (const slot of [1, 2] as TeamId[]) {
      guestEngines.push(
        new LockstepEngine({
          role: 'guest',
          localSlot: slot,
          humanSlots: [0, 1, 2],
          sendToHost: (msg) => {
            guestToHostQueue.push({ deliverAt: frameIdx + (slot === 1 ? 1 : 2), msg });
          },
          broadcastBundle: () => {},
          onDesync: () => {
            desyncCount++;
          },
        })
      );
    }

    const engines = [hostEngine, guestEngines[0], guestEngines[1]];
    const totalFrames = Math.round(40 / SIM_DT);

    for (frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
      // Deliver scheduled messages
      for (let i = guestToHostQueue.length - 1; i >= 0; i--) {
        if (guestToHostQueue[i].deliverAt <= frameIdx) {
          const item = guestToHostQueue.splice(i, 1)[0];
          hostEngine.onReceiveTurnCmds(item.msg.turn, item.msg.slot, item.msg.cmds);
        }
      }
      for (let i = bundleQueue.length - 1; i >= 0; i--) {
        if (bundleQueue[i].deliverAt <= frameIdx) {
          const item = bundleQueue.splice(i, 1)[0];
          engines[item.targetIdx].onReceiveTurnBundle(item.bundle);
        }
      }
      for (let i = hashQueue.length - 1; i >= 0; i--) {
        if (hashQueue[i].deliverAt <= frameIdx) {
          const item = hashQueue.splice(i, 1)[0];
          engines[item.targetIdx].onReceiveSyncHash(item.turn, item.hash);
        }
      }

      // Queue distinct player commands on different frames
      if (frameIdx === 3) {
        const fus0 = sims[0].squads.find((s) => s.team === 0 && s.defId === 'felswand_fusileros')!;
        hostEngine.queueLocalCommand({ type: 'attack_move', team: 0, squadIds: [fus0.id], targetPos: sims[0].getMapCenter() });
      }
      if (frameIdx === 5) {
        const lev1 = sims[1].squads.find((s) => s.team === 1 && s.defId === 'vesp_levas')!;
        guestEngines[0].queueLocalCommand({ type: 'attack_move', team: 1, squadIds: [lev1.id], targetPos: sims[1].getMapCenter() });
      }
      if (frameIdx === 7) {
        guestEngines[1].queueLocalCommand({ type: 'train_unit', team: 2, unitDefId: 'xiscars_activos' });
      }
      if (frameIdx === 120) {
        hostEngine.queueLocalCommand({ type: 'train_unit', team: 0, unitDefId: 'felswand_fusileros' });
        guestEngines[0].queueLocalCommand({ type: 'train_unit', team: 1, unitDefId: 'vesp_levas' });
      }

      for (let p = 0; p < 3; p++) {
        engines[p].stepFrame(sims[p], aisByPeer[p], SIM_DT, () => {});
      }
    }

    // Drain a few extra frames so all peers finish the exact same turn
    const targetTurn = Math.min(...engines.map((e) => e.currentTurn));
    expect(targetTurn).toBeGreaterThan(150);

    // Run until all 3 peers reach the same turn
    const syncTurn = Math.max(...engines.map((e) => e.currentTurn)) + 2;
    for (let guard = 0; guard < 40; guard++) {
      frameIdx++;
      for (const item of guestToHostQueue.splice(0)) {
        hostEngine.onReceiveTurnCmds(item.msg.turn, item.msg.slot, item.msg.cmds);
      }
      for (const item of bundleQueue.splice(0)) {
        engines[item.targetIdx].onReceiveTurnBundle(item.bundle);
      }
      for (const item of hashQueue.splice(0)) {
        engines[item.targetIdx].onReceiveSyncHash(item.turn, item.hash);
      }
      for (let p = 0; p < 3; p++) {
        if (engines[p].currentTurn < syncTurn) {
          engines[p].stepFrame(sims[p], aisByPeer[p], SIM_DT, () => {});
        }
      }
      if (engines.every((e) => e.currentTurn === syncTurn)) break;
    }

    expect(desyncCount).toBe(0);
    const h0 = computeSimHash(sims[0]);
    expect(computeSimHash(sims[1])).toBe(h0);
    expect(computeSimHash(sims[2])).toBe(h0);
  });

  it('Desconexión en partida: el slot caído pasa a IA en Host y Guest en el mismo tick y siguen sincronizados', () => {
    const baseCfg: GameConfig = {
      playerFaction: 'felswand',
      gameMode: 'skirmish_vp',
      difficulty: 'normal',
      mapId: 'crossroads_4p',
      players: make4pPlayers(),
    };

    const sim0 = new GameSimulation({ ...baseCfg, localPlayerId: 0 });
    const sim1 = new GameSimulation({ ...baseCfg, localPlayerId: 1 });
    const ais0 = [new SkirmishAI(3, 'hard')];
    const ais1 = [new SkirmishAI(3, 'hard')];

    let dropped1Notice = -1;
    let guest1!: LockstepEngine;

    const host = new LockstepEngine({
      role: 'host',
      localSlot: 0,
      humanSlots: [0, 1, 2],
      sendToHost: () => {},
      broadcastBundle: (bundle) => {
        guest1.onReceiveTurnBundle(bundle);
      },
      broadcastSyncHash: (turn, hash) => {
        guest1.onReceiveSyncHash(turn, hash);
      },
    });

    guest1 = new LockstepEngine({
      role: 'guest',
      localSlot: 1,
      humanSlots: [0, 1, 2],
      sendToHost: (msg) => host.onReceiveTurnCmds(msg.turn, msg.slot, msg.cmds),
      broadcastBundle: () => {},
      onSlotDisconnectedInMatch: (slot) => {
        dropped1Notice = slot;
      },
    });

    let guest2Connected = true;
    const guest2 = new LockstepEngine({
      role: 'guest',
      localSlot: 2,
      humanSlots: [0, 1, 2],
      sendToHost: (msg) => {
        if (guest2Connected) host.onReceiveTurnCmds(msg.turn, msg.slot, msg.cmds);
      },
      broadcastBundle: () => {},
    });

    // Step first 5 seconds with all 3 connected
    for (let i = 0; i < Math.round(5 / SIM_DT); i++) {
      host.stepFrame(sim0, ais0, SIM_DT, () => {});
      guest1.stepFrame(sim1, ais1, SIM_DT, () => {});
      if (guest2Connected) {
        guest2.submitCurrentTargetTurn();
      }
    }

    // Guest 2 drops!
    guest2Connected = false;
    host.markSlotDisconnected(2);

    // Continue for 20 more seconds with only Host + Guest 1
    for (let i = 0; i < Math.round(20 / SIM_DT); i++) {
      host.stepFrame(sim0, ais0, SIM_DT, () => {});
      guest1.stepFrame(sim1, ais1, SIM_DT, () => {});
    }

    expect(dropped1Notice).toBe(2);
    expect(host.isWaitingForPeers).toBe(false);
    expect(guest1.isWaitingForPeers).toBe(false);
    expect(ais0.some((a) => a.team === 2)).toBe(true);
    expect(ais1.some((a) => a.team === 2)).toBe(true);
    expect(sim0.players[2].controller).toBe('ai');
    expect(sim1.players[2].controller).toBe('ai');
    expect(computeSimHash(sim0)).toBe(computeSimHash(sim1));
  });

  it('Normalización de códigos de sala y links con ?room=CODE', () => {
    expect(normalizeRoomCode('k7m9xp')).toBe('K7M9XP');
    expect(normalizeRoomCode('  k7m-9xp  ')).toBe('K7M9XP');
    expect(normalizeRoomCode('https://papafocona.github.io/RTS-zenith/?room=k7m9xp')).toBe('K7M9XP');
    expect(normalizeRoomCode('https://user.github.io/RTS-zenith/?foo=1&room=ab23cd#hash')).toBe('AB23CD');
    expect(normalizeRoomCode('')).toBe('');
  });
});
