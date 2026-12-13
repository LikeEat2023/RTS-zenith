import { AbilityResult } from '../sim/abilities';
import { SkirmishAI } from '../sim/ai';
import { GameSimulation, SIM_DT } from '../sim/simulation';
import { GameCommand, SimEvent, TeamId } from '../sim/types';
import { COMMAND_DELAY_TURNS, HASH_INTERVAL_TURNS, TICKS_PER_TURN, TurnBundle } from './protocol';

function fnvMix(h: number, v: number): number {
  let hash = h ^ (v | 0);
  hash = Math.imul(hash, 0x01000193);
  return hash >>> 0;
}

function fnvMixStr(h: number, s: string): number {
  let hash = h;
  for (let i = 0; i < s.length; i++) {
    hash = fnvMix(hash, s.charCodeAt(i));
  }
  return hash;
}

/**
 * Computes a fast deterministic 32-bit FNV-1a checksum of the simulation state.
 * Never reads `localPlayerId` or UI-only fields.
 */
export function computeSimHash(sim: GameSimulation): number {
  let h = 0x811c9dc5;

  h = fnvMix(h, Math.round(sim.time * 100));
  h = fnvMix(h, sim.winner ?? -1);

  for (const pid of sim.activePlayerIds) {
    const r = sim.resources[pid];
    h = fnvMix(h, pid);
    h = fnvMix(h, Math.round(r.req * 10));
    h = fnvMix(h, Math.round(r.alloy * 10));
    h = fnvMix(h, Math.round(r.nacar * 10));
    h = fnvMix(h, r.popUsed);
    h = fnvMix(h, Math.round(r.cohesion * 10));
  }

  for (const al of sim.activeAlliances) {
    h = fnvMix(h, al);
    h = fnvMix(h, Math.round((sim.allianceVp[al] ?? 0) * 10));
  }

  for (const sq of sim.squads) {
    let aliveCount = 0;
    let hpSum = 0;
    for (const s of sq.soldiers) {
      if (s.alive) {
        aliveCount++;
        hpSum += Math.round(s.hp * 10);
      }
    }
    h = fnvMix(h, sq.id);
    h = fnvMix(h, Math.round(sq.pos.x * 100));
    h = fnvMix(h, Math.round(sq.pos.z * 100));
    h = fnvMix(h, Math.round(sq.morale * 10));
    h = fnvMix(h, aliveCount);
    h = fnvMix(h, hpSum);
    h = fnvMixStr(h, sq.equippedWeapon ?? '');
  }

  for (const b of sim.buildings) {
    h = fnvMix(h, b.id);
    h = fnvMix(h, Math.round(b.hp * 10));
    h = fnvMix(h, b.built ? 1 : 0);
    h = fnvMix(h, b.queue.length);
  }

  for (const air of sim.airUnits) {
    h = fnvMix(h, air.id);
    h = fnvMix(h, Math.round(air.pos.x * 100));
    h = fnvMix(h, Math.round(air.pos.z * 100));
    h = fnvMix(h, Math.round(air.hp * 10));
  }

  for (const d of sim.downedUnits) {
    h = fnvMix(h, d.id);
    h = fnvMix(h, Math.round(d.pos.x * 100));
    h = fnvMix(h, Math.round(d.pos.z * 100));
    h = fnvMix(h, Math.round(d.bleedTimer * 10));
    h = fnvMix(h, Math.round(d.hp * 10));
    h = fnvMix(h, Math.round(d.stasisShieldHp * 10));
    h = fnvMix(h, d.carrierSquadId ?? -1);
    h = fnvMixStr(h, d.equippedWeapon ?? '');
  }

  for (const sp of sim.strategicPoints) {
    h = fnvMix(h, sp.owner ?? -1);
    h = fnvMix(h, Math.round(sp.captureProgress * 100));
  }

  return h >>> 0;
}

export interface LockstepOptions {
  role: 'host' | 'guest';
  localSlot: TeamId;
  humanSlots: TeamId[];
  sendToHost: (msg: { type: 'turn_cmds'; turn: number; slot: TeamId; cmds: GameCommand[] }) => void;
  broadcastBundle: (bundle: TurnBundle) => void;
  broadcastSyncHash?: (turn: number, hash: number) => void;
  onSlotDisconnectedInMatch?: (slot: TeamId) => void;
  onDesync?: (turn: number, localHash: number, hostHash: number) => void;
}

export class LockstepEngine {
  readonly role: 'host' | 'guest';
  readonly localSlot: TeamId;

  private options: LockstepOptions;
  private connectedHumans = new Set<TeamId>();
  private pendingLocalCmds: GameCommand[] = [];
  private sentTurns = new Set<number>();

  // Host turn collection
  private receivedByTurn = new Map<number, Map<TeamId, GameCommand[]>>();
  private pendingDisconnects: TeamId[] = [];

  // Ready turns ready for simulation execution
  private readyBundles = new Map<number, TurnBundle>();

  // Checksum tracking
  private localHashes = new Map<number, number>();
  private hostHashes = new Map<number, number>();

  private accumulator = 0;
  private ticksRemainingInTurn = 0;
  private _currentTurn = 0;
  private _isWaitingForPeers = false;
  private _desyncDetected = false;

  constructor(options: LockstepOptions) {
    this.options = options;
    this.role = options.role;
    this.localSlot = options.localSlot;
    for (const s of options.humanSlots) {
      this.connectedHumans.add(s);
    }

    // Pre-seed initial buffer turns so turns 0..(COMMAND_DELAY_TURNS - 1) start immediately
    for (let t = 0; t < COMMAND_DELAY_TURNS; t++) {
      this.readyBundles.set(t, { turn: t, commands: [] });
    }
  }

  get currentTurn(): number {
    return this._currentTurn;
  }

  get isWaitingForPeers(): boolean {
    return this._isWaitingForPeers;
  }

  get desyncDetected(): boolean {
    return this._desyncDetected;
  }

  queueLocalCommand(cmd: GameCommand): void {
    const cloned = JSON.parse(JSON.stringify(cmd)) as GameCommand;
    this.pendingLocalCmds.push(cloned);
  }

  submitCurrentTargetTurn(): void {
    const targetTurn = this._currentTurn + COMMAND_DELAY_TURNS;
    if (this.sentTurns.has(targetTurn)) return;

    this.sentTurns.add(targetTurn);
    const cmds = this.pendingLocalCmds;
    this.pendingLocalCmds = [];

    if (this.role === 'host') {
      this.onReceiveTurnCmds(targetTurn, this.localSlot, cmds);
    } else {
      this.options.sendToHost({
        type: 'turn_cmds',
        turn: targetTurn,
        slot: this.localSlot,
        cmds,
      });
    }
  }

  onReceiveTurnCmds(turn: number, slot: TeamId, cmds: GameCommand[]): void {
    if (this.role !== 'host') return;
    let turnMap = this.receivedByTurn.get(turn);
    if (!turnMap) {
      turnMap = new Map<TeamId, GameCommand[]>();
      this.receivedByTurn.set(turn, turnMap);
    }
    turnMap.set(slot, cmds);
    this.trySealHostTurn(turn);
  }

  private trySealHostTurn(turn: number): void {
    if (this.role !== 'host') return;
    if (this.readyBundles.has(turn)) return;
    const turnMap = this.receivedByTurn.get(turn);
    if (!turnMap) return;

    for (const humanSlot of this.connectedHumans) {
      if (!turnMap.has(humanSlot)) return;
    }

    const mergedCommands: GameCommand[] = [];
    const orderedSlots: TeamId[] = [0, 1, 2, 3];
    for (const slot of orderedSlots) {
      const slotCmds = turnMap.get(slot);
      if (slotCmds && slotCmds.length > 0) {
        mergedCommands.push(...slotCmds);
      }
    }

    const disconnectedSlots =
      this.pendingDisconnects.length > 0 ? [...this.pendingDisconnects] : undefined;
    this.pendingDisconnects = [];

    const bundle: TurnBundle = {
      turn,
      commands: mergedCommands,
      ...(disconnectedSlots ? { disconnectedSlots } : {}),
    };

    this.readyBundles.set(turn, bundle);
    this.receivedByTurn.delete(turn);
    this.options.broadcastBundle(bundle);
  }

  onReceiveTurnBundle(bundle: TurnBundle): void {
    if (this.role !== 'guest') return;
    this.readyBundles.set(bundle.turn, bundle);
  }

  onReceiveSyncHash(turn: number, hostHash: number): void {
    if (this.role !== 'guest') return;
    this.hostHashes.set(turn, hostHash);
    const localHash = this.localHashes.get(turn);
    if (localHash !== undefined && localHash !== hostHash && !this._desyncDetected) {
      this._desyncDetected = true;
      this.options.onDesync?.(turn, localHash, hostHash);
    }
  }

  markSlotDisconnected(slot: TeamId): void {
    if (this.role !== 'host') return;
    if (!this.connectedHumans.has(slot)) return;

    this.connectedHumans.delete(slot);
    if (!this.pendingDisconnects.includes(slot)) {
      this.pendingDisconnects.push(slot);
    }

    // Re-check all open turns so remaining peers never stall waiting on the dropped slot
    const openTurns = [...this.receivedByTurn.keys()].sort((a, b) => a - b);
    for (const turn of openTurns) {
      this.trySealHostTurn(turn);
    }
  }

  stepFrame(
    sim: GameSimulation,
    ais: SkirmishAI[],
    dt: number,
    processEvents: (sim: GameSimulation, events: SimEvent[]) => void,
    onLocalCmdError?: (reason: string) => void
  ): void {
    this.submitCurrentTargetTurn();
    if (sim.winner !== null) return;

    this.accumulator += dt;
    let steps = 0;

    while (this.accumulator >= SIM_DT && steps < 4) {
      if (this.ticksRemainingInTurn === 0) {
        const bundle = this.readyBundles.get(this._currentTurn);
        if (!bundle) {
          this._isWaitingForPeers = true;
          this.accumulator = Math.min(this.accumulator, SIM_DT);
          break;
        }

        this._isWaitingForPeers = false;
        this.readyBundles.delete(this._currentTurn);

        if (bundle.disconnectedSlots && bundle.disconnectedSlots.length > 0) {
          for (const slot of bundle.disconnectedSlots) {
            const p = sim.players[slot];
            if (p && p.controller !== 'ai') {
              p.controller = 'ai';
              p.aiDifficulty = 'normal';
              if (!p.name.endsWith(' (IA)')) {
                p.name = `${p.name} (IA)`;
              }
            }
            if (!ais.some((a) => a.team === slot)) {
              ais.push(new SkirmishAI(slot, 'normal'));
            }
            this.options.onSlotDisconnectedInMatch?.(slot);
          }
          ais.sort((a, b) => a.team - b.team);
        }

        for (const cmd of bundle.commands) {
          const res: AbilityResult = sim.dispatch(cmd);
          if (cmd.team === this.localSlot && !res.ok && res.reason) {
            onLocalCmdError?.(res.reason);
          }
        }

        this.ticksRemainingInTurn = TICKS_PER_TURN;
      }

      ais.sort((a, b) => a.team - b.team);
      for (const ai of ais) {
        ai.update(sim, SIM_DT);
      }
      sim.step(SIM_DT);
      processEvents(sim, sim.consumeEvents());

      this.accumulator -= SIM_DT;
      this.ticksRemainingInTurn--;
      steps++;

      if (this.ticksRemainingInTurn === 0) {
        if (this._currentTurn > 0 && this._currentTurn % HASH_INTERVAL_TURNS === 0) {
          const h = computeSimHash(sim);
          this.localHashes.set(this._currentTurn, h);
          if (this.role === 'host') {
            this.options.broadcastSyncHash?.(this._currentTurn, h);
          } else {
            const hostHash = this.hostHashes.get(this._currentTurn);
            if (hostHash !== undefined && hostHash !== h && !this._desyncDetected) {
              this._desyncDetected = true;
              this.options.onDesync?.(this._currentTurn, h, hostHash);
            }
          }
        }

        this._currentTurn++;
        this.submitCurrentTargetTurn();
      }
    }
  }
}

