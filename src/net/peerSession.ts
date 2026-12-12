import Peer, { DataConnection } from 'peerjs';
import { AbilityResult } from '../sim/abilities';
import { SkirmishAI } from '../sim/ai';
import { GameSimulation } from '../sim/simulation';
import {
  AllianceId,
  Difficulty,
  FactionId,
  GameCommand,
  GameConfig,
  MapId,
  PLAYER_COLORS,
  PlayerSlotConfig,
  SimEvent,
  TeamId,
  getPlayerColorPreset,
} from '../sim/types';
import { LockstepEngine } from './lockstep';
import {
  NetMessage,
  OnlineLobbyState,
  PEER_ID_PREFIX,
  generateRoomCode,
  normalizeRoomCode,
} from './protocol';

export type SessionStatus = 'idle' | 'connecting' | 'lobby' | 'in_match' | 'error';

export interface PeerSessionCallbacks {
  onStateChange: () => void;
  onMatchStart: (config: GameConfig, localSlot: TeamId) => void;
  onReturnToLobby: (lobby: OnlineLobbyState) => void;
  onHostDisconnectedInMatch: (reason: string) => void;
  onSlotDisconnectedInMatch: (slot: TeamId, playerName: string) => void;
  onDesync: (turn: number, localHash: number, hostHash: number) => void;
}

const PEER_CONFIG = {
  debug: 1,
  config: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:global.stun.twilio.com:3478' },
    ],
  },
};

function sanitizeName(raw: string, fallback: string): string {
  const clean = raw.trim().replace(/\s+/g, ' ').slice(0, 18);
  return clean || fallback;
}

function buildDefaultLobby(roomCode: string, hostName: string, base?: Partial<OnlineLobbyState>): OnlineLobbyState {
  const defaultSlots: PlayerSlotConfig[] = [
    {
      slot: 0,
      name: hostName,
      controller: 'human',
      faction: 'felswand',
      alliance: 1,
      colorId: 'azure',
    },
    {
      slot: 1,
      name: 'Abierto (Jugador)',
      controller: 'empty',
      faction: 'vesp',
      alliance: 2,
      colorId: 'crimson',
      aiDifficulty: 'normal',
    },
    {
      slot: 2,
      name: 'Abierto (Jugador)',
      controller: 'empty',
      faction: 'xiscars',
      alliance: 1,
      colorId: 'emerald',
      aiDifficulty: 'normal',
    },
    {
      slot: 3,
      name: 'Abierto (Jugador)',
      controller: 'empty',
      faction: 'vesp',
      alliance: 2,
      colorId: 'amber',
      aiDifficulty: 'normal',
    },
  ];

  const slots = base?.slots
    ? base.slots.map((s, idx) =>
        idx === 0
          ? { ...s, controller: 'human' as const, name: hostName }
          : { ...s }
      )
    : defaultSlots;

  return {
    roomCode,
    mapId: base?.mapId ?? 'rift_pass_2p',
    gameMode: base?.gameMode ?? 'skirmish_vp',
    cohesionEnabled: base?.cohesionEnabled ?? true,
    slots,
    connectedHumanSlots: [0],
    chatMessages: [],
  };
}

export class PeerSession {
  status: SessionStatus = 'idle';
  role: 'host' | 'guest' | null = null;
  localSlot: TeamId = 0;
  roomCode = '';
  lobby: OnlineLobbyState | null = null;
  pingMs = 0;
  errorMessage = '';
  lockstep: LockstepEngine | null = null;

  private callbacks: PeerSessionCallbacks;
  private peer: Peer | null = null;
  private guestConns = new Map<TeamId, DataConnection>();
  private hostConn: DataConnection | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private connectTimeout: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  constructor(callbacks: PeerSessionCallbacks) {
    this.callbacks = callbacks;
  }

  private emitChange(): void {
    if (!this.destroyed) {
      this.callbacks.onStateChange();
    }
  }

  private clearTimers(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.connectTimeout !== null) {
      clearTimeout(this.connectTimeout);
      this.connectTimeout = null;
    }
  }

  // ==================== HOST FLOW ====================

  createRoom(playerName: string, baseLobby?: Partial<OnlineLobbyState>): void {
    this.teardownConnections();
    const cleanName = sanitizeName(playerName, 'Anfitrión');
    this.role = 'host';
    this.localSlot = 0;
    this.status = 'connecting';
    this.errorMessage = '';
    this.pingMs = 0;
    this.emitChange();

    this.tryHostPeerCreation(cleanName, baseLobby, 0);
  }

  private tryHostPeerCreation(
    hostName: string,
    baseLobby: Partial<OnlineLobbyState> | undefined,
    attempt: number
  ): void {
    if (this.destroyed || this.role !== 'host') return;
    const code = generateRoomCode(6);
    const peerId = PEER_ID_PREFIX + code;
    const peer = new Peer(peerId, PEER_CONFIG);
    this.peer = peer;

    peer.on('open', () => {
      if (this.destroyed || this.peer !== peer) return;
      this.roomCode = code;
      this.lobby = buildDefaultLobby(code, hostName, baseLobby);
      this.status = 'lobby';
      this.errorMessage = '';
      this.emitChange();
    });

    peer.on('connection', (conn) => {
      if (this.destroyed || this.peer !== peer) {
        conn.close();
        return;
      }
      this.attachIncomingGuestConn(conn);
    });

    peer.on('error', (err) => {
      if (this.destroyed || this.peer !== peer) return;
      const errType = (err as { type?: string }).type;
      if (errType === 'unavailable-id' && attempt < 3) {
        try {
          peer.destroy();
        } catch {
          // ignore
        }
        this.peer = null;
        this.tryHostPeerCreation(hostName, baseLobby, attempt + 1);
        return;
      }
      this.status = 'error';
      this.errorMessage = `Error de red P2P: ${err.message || errType || 'desconocido'}`;
      this.emitChange();
    });

    peer.on('disconnected', () => {
      if (this.destroyed || this.peer !== peer) return;
      // Keep active DataConnections alive; attempt signaling reconnect if in lobby
      if (this.status === 'lobby') {
        try {
          peer.reconnect();
        } catch {
          // ignore
        }
      }
    });
  }

  private attachIncomingGuestConn(conn: DataConnection): void {
    let assignedSlot: TeamId | null = null;
    let joined = false;

    const handleDisconnect = () => {
      if (this.destroyed || assignedSlot === null) return;
      const slot = assignedSlot;
      assignedSlot = null;
      if (this.guestConns.get(slot) !== conn) return;
      this.guestConns.delete(slot);

      if (!this.lobby) return;
      const slotCfg = this.lobby.slots.find((s) => s.slot === slot);
      const oldName = slotCfg?.name ?? `Jugador ${slot + 1}`;
      this.lobby.connectedHumanSlots = this.lobby.connectedHumanSlots.filter((s) => s !== slot);

      if (this.status === 'in_match') {
        if (slotCfg) {
          slotCfg.controller = 'ai';
          slotCfg.aiDifficulty = 'normal';
          if (!slotCfg.name.endsWith(' (IA)')) slotCfg.name = `${slotCfg.name} (IA)`;
        }
        this.lockstep?.markSlotDisconnected(slot);
        this.callbacks.onSlotDisconnectedInMatch(slot, oldName);
        this.emitChange();
      } else {
        if (slotCfg) {
          slotCfg.controller = 'empty';
          slotCfg.name = 'Abierto (Jugador)';
        }
        this.appendSystemChat(`${oldName} salió de la sala.`);
        this.broadcastLobbyState();
        this.emitChange();
      }
    };

    conn.on('data', (raw) => {
      const msg = raw as NetMessage;
      if (!msg || typeof msg !== 'object') return;

      if (!joined) {
        if (msg.type !== 'join_req') return;
        if (!this.lobby || this.status === 'in_match') {
          this.sendToConn(conn, {
            type: 'join_err',
            reason: 'La partida ya comenzó. Esperá a que vuelvan a la sala.',
          });
          setTimeout(() => conn.close(), 150);
          return;
        }

        const slot = this.findSlotForGuest();
        if (slot === null) {
          this.sendToConn(conn, {
            type: 'join_err',
            reason: 'La sala está llena (4/4 jugadores humanos).',
          });
          setTimeout(() => conn.close(), 150);
          return;
        }

        joined = true;
        assignedSlot = slot;
        this.guestConns.set(slot, conn);

        const slotCfg = this.lobby.slots.find((s) => s.slot === slot)!;
        const guestName = sanitizeName(msg.playerName, `Jugador ${slot + 1}`);
        slotCfg.controller = 'human';
        slotCfg.name = guestName;
        if (!this.lobby.connectedHumanSlots.includes(slot)) {
          this.lobby.connectedHumanSlots.push(slot);
          this.lobby.connectedHumanSlots.sort((a, b) => a - b);
        }

        this.appendSystemChat(`${guestName} se unió como J${slot + 1}.`);
        this.sendToConn(conn, {
          type: 'join_ok',
          assignedSlot: slot,
          lobby: this.cloneLobby(),
        });
        this.broadcastLobbyState(slot);
        this.emitChange();
        return;
      }

      if (assignedSlot === null) return;
      this.handleHostReceivedMessage(assignedSlot, conn, msg);
    });

    conn.on('close', handleDisconnect);
    conn.on('error', handleDisconnect);
  }

  private findSlotForGuest(): TeamId | null {
    if (!this.lobby) return null;
    const orderEmpty: TeamId[] = [1, 2, 3];
    for (const s of orderEmpty) {
      const cfg = this.lobby.slots.find((p) => p.slot === s);
      if (cfg && cfg.controller === 'empty') return s;
    }
    const orderAi: TeamId[] = [3, 2, 1];
    for (const s of orderAi) {
      const cfg = this.lobby.slots.find((p) => p.slot === s);
      if (cfg && cfg.controller === 'ai') return s;
    }
    return null;
  }

  private handleHostReceivedMessage(fromSlot: TeamId, conn: DataConnection, msg: NetMessage): void {
    switch (msg.type) {
      case 'ping': {
        this.sendToConn(conn, { type: 'pong', sentAt: msg.sentAt });
        break;
      }
      case 'lobby_update_self': {
        if (!this.lobby || this.status !== 'lobby') return;
        const slotCfg = this.lobby.slots.find((s) => s.slot === fromSlot);
        if (!slotCfg || slotCfg.controller !== 'human') return;
        if (msg.patch.faction) slotCfg.faction = msg.patch.faction;
        if (msg.patch.alliance) slotCfg.alliance = msg.patch.alliance;
        if (msg.patch.colorId && PLAYER_COLORS.some((c) => c.id === msg.patch.colorId)) {
          slotCfg.colorId = msg.patch.colorId;
        }
        if (msg.patch.name) slotCfg.name = sanitizeName(msg.patch.name, slotCfg.name);
        this.broadcastLobbyState();
        this.emitChange();
        break;
      }
      case 'lobby_chat': {
        if (!this.lobby) return;
        const slotCfg = this.lobby.slots.find((s) => s.slot === fromSlot);
        const text = msg.text.trim().slice(0, 160);
        if (!text || !slotCfg) return;
        const colorCss = getPlayerColorPreset(slotCfg.colorId).css;
        this.pushChat(slotCfg.name, colorCss, text);
        this.broadcastLobbyState();
        this.emitChange();
        break;
      }
      case 'turn_cmds': {
        if (this.status !== 'in_match' || !this.lockstep) return;
        // Enforce slot ownership so a guest can never spoof commands for another team
        if (msg.slot !== fromSlot) return;
        this.lockstep.onReceiveTurnCmds(msg.turn, fromSlot, msg.cmds);
        break;
      }
    }
  }

  updateHostLobby(mutator: (lobby: OnlineLobbyState) => void): void {
    if (this.role !== 'host' || !this.lobby || this.status !== 'lobby') return;
    mutator(this.lobby);
    // Ensure host slot remains human & connected humans remain human
    for (const hSlot of this.lobby.connectedHumanSlots) {
      const s = this.lobby.slots.find((p) => p.slot === hSlot);
      if (s) s.controller = 'human';
    }
    const activeCount = this.lobby.slots.filter((s) => s.controller !== 'empty').length;
    if (activeCount > 2 && this.lobby.mapId === 'rift_pass_2p') {
      this.lobby.mapId = 'crossroads_4p';
    }
    this.broadcastLobbyState();
    this.emitChange();
  }

  kickGuest(slot: TeamId): void {
    if (this.role !== 'host' || slot === 0 || !this.lobby) return;
    const conn = this.guestConns.get(slot);
    if (conn) {
      this.sendToConn(conn, { type: 'host_kick', reason: 'El anfitrión te desconectó de la sala.' });
      setTimeout(() => {
        try {
          conn.close();
        } catch {
          // ignore
        }
      }, 100);
      this.guestConns.delete(slot);
    }
    this.lobby.connectedHumanSlots = this.lobby.connectedHumanSlots.filter((s) => s !== slot);
    const sCfg = this.lobby.slots.find((s) => s.slot === slot);
    if (sCfg) {
      const oldName = sCfg.name;
      sCfg.controller = 'empty';
      sCfg.name = 'Abierto (Jugador)';
      this.appendSystemChat(`${oldName} fue expulsado de la sala.`);
    }
    this.broadcastLobbyState();
    this.emitChange();
  }

  startOnlineMatch(): { ok: boolean; reason?: string } {
    if (this.role !== 'host' || !this.lobby || this.status !== 'lobby') {
      return { ok: false, reason: 'No estás en una sala como anfitrión.' };
    }

    const activeSlots = this.lobby.slots.filter((s) => s.controller !== 'empty');
    if (activeSlots.length < 2) {
      return { ok: false, reason: 'Activá al menos 2 participantes.' };
    }
    const distinctAlliances = new Set(activeSlots.map((s) => s.alliance));
    if (distinctAlliances.size < 2) {
      return { ok: false, reason: 'Se necesitan al menos 2 equipos distintos.' };
    }

    const resolvedMap: MapId = activeSlots.length > 2 ? 'crossroads_4p' : this.lobby.mapId;
    this.lobby.mapId = resolvedMap;

    const diffRank: Record<Difficulty, number> = { easy: 0, normal: 1, hard: 2 };
    let topDiff: Difficulty = 'normal';
    const activeAis = activeSlots.filter((s) => s.controller === 'ai');
    if (activeAis.length > 0) {
      topDiff = activeAis.reduce<Difficulty>(
        (best, s) =>
          diffRank[s.aiDifficulty ?? 'normal'] > diffRank[best] ? (s.aiDifficulty ?? 'normal') : best,
        'easy'
      );
    }

    const humanSlots = [...this.lobby.connectedHumanSlots].sort((a, b) => a - b);
    const seed = Math.floor(Math.random() * 0x7fffffff) + 1;
    const config: GameConfig = {
      playerFaction: this.lobby.slots[0].faction,
      gameMode: this.lobby.gameMode,
      cohesionEnabled: this.lobby.cohesionEnabled,
      seed,
      difficulty: topDiff,
      mapId: resolvedMap,
      players: this.lobby.slots.map((s) => ({ ...s })),
      localPlayerId: 0,
    };

    this.lockstep = new LockstepEngine({
      role: 'host',
      localSlot: 0,
      humanSlots,
      sendToHost: () => {},
      broadcastBundle: (bundle) => {
        this.broadcastAll({ type: 'turn_bundle', bundle });
      },
      broadcastSyncHash: (turn, hash) => {
        this.broadcastAll({ type: 'sync_hash', turn, hash });
      },
      onSlotDisconnectedInMatch: () => {},
      onDesync: (turn, localHash, hostHash) => {
        this.callbacks.onDesync(turn, localHash, hostHash);
      },
    });

    this.status = 'in_match';
    this.broadcastAll({
      type: 'match_start',
      config,
      humanSlots,
    });
    this.emitChange();
    this.callbacks.onMatchStart({ ...config, localPlayerId: 0 }, 0);
    return { ok: true };
  }

  returnAllToLobby(): void {
    if (this.role !== 'host' || !this.lobby) return;
    this.lockstep = null;
    this.status = 'lobby';
    // Restore disconnected slots that dropped mid-match back to empty if no conn
    for (const s of this.lobby.slots) {
      if (s.slot === 0) {
        s.controller = 'human';
      } else if (s.controller === 'human' && !this.guestConns.has(s.slot)) {
        s.controller = 'empty';
        s.name = 'Abierto (Jugador)';
      }
    }
    this.lobby.connectedHumanSlots = [0, ...[...this.guestConns.keys()].sort((a, b) => a - b)];
    const snapshot = this.cloneLobby();
    this.broadcastAll({ type: 'return_to_lobby', lobby: snapshot });
    this.emitChange();
    this.callbacks.onReturnToLobby(snapshot);
  }

  // ==================== GUEST FLOW ====================

  joinRoom(rawCode: string, playerName: string): void {
    const code = normalizeRoomCode(rawCode);
    if (code.length < 4) {
      this.status = 'error';
      this.errorMessage = 'Ingresá un código o link de sala válido.';
      this.emitChange();
      return;
    }

    this.teardownConnections();
    const cleanName = sanitizeName(playerName, 'Invitado');
    this.role = 'guest';
    this.roomCode = code;
    this.status = 'connecting';
    this.errorMessage = '';
    this.pingMs = 0;
    this.emitChange();

    const peer = new Peer(PEER_CONFIG);
    this.peer = peer;

    this.connectTimeout = setTimeout(() => {
      if (this.destroyed || this.peer !== peer) return;
      if (this.status === 'connecting') {
        this.teardownConnections();
        this.status = 'error';
        this.errorMessage = `Tiempo agotado al conectar con la sala ${code}. Verificá el código o si el anfitrión sigue conectado.`;
        this.emitChange();
      }
    }, 12000);

    peer.on('open', () => {
      if (this.destroyed || this.peer !== peer) return;
      const conn = peer.connect(PEER_ID_PREFIX + code, {
        reliable: true,
        serialization: 'json',
      });
      this.hostConn = conn;

      conn.on('open', () => {
        if (this.destroyed || this.hostConn !== conn) return;
        this.sendToConn(conn, { type: 'join_req', playerName: cleanName });
      });

      conn.on('data', (raw) => {
        if (this.destroyed || this.hostConn !== conn) return;
        this.handleGuestReceivedMessage(raw as NetMessage);
      });

      conn.on('close', () => {
        if (this.destroyed || this.hostConn !== conn) return;
        const wasInMatch = this.status === 'in_match';
        this.teardownConnections();
        if (wasInMatch) {
          this.status = 'idle';
          this.callbacks.onHostDisconnectedInMatch('Se perdió la conexión con el anfitrión.');
        } else if (this.status !== 'error') {
          this.status = 'error';
          this.errorMessage = 'El anfitrión cerró la sala o se perdió la conexión.';
        }
        this.emitChange();
      });

      conn.on('error', (err) => {
        if (this.destroyed || this.hostConn !== conn) return;
        const wasInMatch = this.status === 'in_match';
        this.teardownConnections();
        if (wasInMatch) {
          this.status = 'idle';
          this.callbacks.onHostDisconnectedInMatch(`Conexión perdida: ${err.message || 'error P2P'}`);
        } else {
          this.status = 'error';
          this.errorMessage = `No se pudo conectar con la sala ${code}: ${err.message || 'error P2P'}`;
        }
        this.emitChange();
      });
    });

    peer.on('error', (err) => {
      if (this.destroyed || this.peer !== peer) return;
      const errType = (err as { type?: string }).type;
      const wasInMatch = this.status === 'in_match';
      this.teardownConnections();
      if (wasInMatch) {
        this.status = 'idle';
        this.callbacks.onHostDisconnectedInMatch('Se perdió la conexión con el anfitrión.');
      } else {
        this.status = 'error';
        this.errorMessage =
          errType === 'peer-unavailable'
            ? `No se encontró ninguna sala activa con el código ${code}.`
            : `Error de conexión P2P: ${err.message || errType || 'desconocido'}`;
      }
      this.emitChange();
    });
  }

  private handleGuestReceivedMessage(msg: NetMessage): void {
    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'join_ok': {
        this.clearTimers();
        this.localSlot = msg.assignedSlot;
        this.lobby = msg.lobby;
        this.roomCode = msg.lobby.roomCode;
        this.status = 'lobby';
        this.errorMessage = '';
        this.startGuestPingLoop();
        this.emitChange();
        break;
      }
      case 'join_err': {
        const reason = msg.reason;
        this.teardownConnections();
        this.status = 'error';
        this.errorMessage = reason;
        this.emitChange();
        break;
      }
      case 'host_kick': {
        const reason = msg.reason;
        this.teardownConnections();
        this.status = 'error';
        this.errorMessage = reason;
        this.emitChange();
        break;
      }
      case 'lobby_state': {
        this.lobby = msg.lobby;
        this.emitChange();
        break;
      }
      case 'pong': {
        this.pingMs = Math.max(1, Math.round(performance.now() - msg.sentAt));
        break;
      }
      case 'match_start': {
        this.lockstep = new LockstepEngine({
          role: 'guest',
          localSlot: this.localSlot,
          humanSlots: msg.humanSlots,
          sendToHost: (turnMsg) => {
            if (this.hostConn && this.hostConn.open) {
              this.sendToConn(this.hostConn, turnMsg);
            }
          },
          broadcastBundle: () => {},
          onSlotDisconnectedInMatch: (slot) => {
            const name = this.lobby?.slots.find((s) => s.slot === slot)?.name ?? `Jugador ${slot + 1}`;
            this.callbacks.onSlotDisconnectedInMatch(slot, name);
          },
          onDesync: (turn, localHash, hostHash) => {
            this.callbacks.onDesync(turn, localHash, hostHash);
          },
        });
        this.status = 'in_match';
        this.emitChange();
        this.callbacks.onMatchStart({ ...msg.config, localPlayerId: this.localSlot }, this.localSlot);
        break;
      }
      case 'turn_bundle': {
        this.lockstep?.onReceiveTurnBundle(msg.bundle);
        break;
      }
      case 'sync_hash': {
        this.lockstep?.onReceiveSyncHash(msg.turn, msg.hash);
        break;
      }
      case 'return_to_lobby': {
        this.lockstep = null;
        this.lobby = msg.lobby;
        this.status = 'lobby';
        this.emitChange();
        this.callbacks.onReturnToLobby(msg.lobby);
        break;
      }
    }
  }

  private startGuestPingLoop(): void {
    if (this.pingTimer !== null) clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => {
      if (this.hostConn && this.hostConn.open) {
        this.sendToConn(this.hostConn, { type: 'ping', sentAt: performance.now() });
      }
    }, 2000);
  }

  updateSelf(patch: { faction?: FactionId; alliance?: AllianceId; colorId?: string; name?: string }): void {
    if (this.role === 'host' && this.lobby && this.status === 'lobby') {
      this.updateHostLobby((lobby) => {
        const s = lobby.slots[0];
        if (!s) return;
        if (patch.faction) s.faction = patch.faction;
        if (patch.alliance) s.alliance = patch.alliance;
        if (patch.colorId) s.colorId = patch.colorId;
        if (patch.name) s.name = sanitizeName(patch.name, s.name);
      });
      return;
    }
    if (this.role === 'guest' && this.hostConn && this.hostConn.open && this.status === 'lobby') {
      this.sendToConn(this.hostConn, { type: 'lobby_update_self', patch });
    }
  }

  // ==================== SHARED IN-ROOM & IN-MATCH ====================

  sendChat(rawText: string): void {
    const text = rawText.trim().slice(0, 160);
    if (!text) return;

    if (this.role === 'host' && this.lobby) {
      const hostSlot = this.lobby.slots[0];
      const colorCss = getPlayerColorPreset(hostSlot.colorId).css;
      this.pushChat(hostSlot.name, colorCss, text);
      this.broadcastLobbyState();
      this.emitChange();
    } else if (this.role === 'guest' && this.hostConn && this.hostConn.open) {
      this.sendToConn(this.hostConn, { type: 'lobby_chat', text });
    }
  }

  queueCommand(cmd: GameCommand): AbilityResult {
    if (!this.lockstep) return { ok: false, reason: 'Sin sesión de red activa.' };
    this.lockstep.queueLocalCommand(cmd);
    return { ok: true };
  }

  stepLockstep(
    sim: GameSimulation,
    ais: SkirmishAI[],
    dt: number,
    processEvents: (sim: GameSimulation, events: SimEvent[]) => void,
    onLocalCmdError?: (reason: string) => void
  ): void {
    this.lockstep?.stepFrame(sim, ais, dt, processEvents, onLocalCmdError);
  }

  leaveRoom(): void {
    this.teardownConnections();
    this.status = 'idle';
    this.role = null;
    this.localSlot = 0;
    this.roomCode = '';
    this.lobby = null;
    this.errorMessage = '';
    this.pingMs = 0;
    this.emitChange();
  }

  destroy(): void {
    this.destroyed = true;
    this.teardownConnections();
  }

  private teardownConnections(): void {
    this.clearTimers();
    this.lockstep = null;
    for (const [, conn] of this.guestConns) {
      try {
        conn.close();
      } catch {
        // ignore
      }
    }
    this.guestConns.clear();
    if (this.hostConn) {
      try {
        this.hostConn.close();
      } catch {
        // ignore
      }
      this.hostConn = null;
    }
    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // ignore
      }
      this.peer = null;
    }
  }

  private sendToConn(conn: DataConnection, msg: NetMessage): void {
    if (!conn.open) return;
    try {
      conn.send(msg);
    } catch {
      // ignore send errors on closing channels
    }
  }

  private broadcastAll(msg: NetMessage, excludeSlot?: TeamId): void {
    for (const [slot, conn] of this.guestConns) {
      if (excludeSlot !== undefined && slot === excludeSlot) continue;
      this.sendToConn(conn, msg);
    }
  }

  private broadcastLobbyState(excludeSlot?: TeamId): void {
    if (!this.lobby) return;
    this.broadcastAll({ type: 'lobby_state', lobby: this.cloneLobby() }, excludeSlot);
  }

  private cloneLobby(): OnlineLobbyState {
    return JSON.parse(JSON.stringify(this.lobby)) as OnlineLobbyState;
  }

  private pushChat(sender: string, colorCss: string, text: string): void {
    if (!this.lobby) return;
    this.lobby.chatMessages.push({ sender, colorCss, text });
    if (this.lobby.chatMessages.length > 30) {
      this.lobby.chatMessages.splice(0, this.lobby.chatMessages.length - 30);
    }
  }

  private appendSystemChat(text: string): void {
    this.pushChat('Sistema', '#94a3b8', text);
  }
}

