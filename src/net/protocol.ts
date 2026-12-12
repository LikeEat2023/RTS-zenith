import {
  AllianceId,
  FactionId,
  GameCommand,
  GameConfig,
  GameMode,
  MapId,
  PlayerSlotConfig,
  TeamId,
} from '../sim/types';

export const PEER_ID_PREFIX = 'zenith-rts-room-';
export const TICKS_PER_TURN = 2; // 100ms per lockstep turn at SIM_DT = 0.05s
export const COMMAND_DELAY_TURNS = 2; // 200ms input latency buffer
export const HASH_INTERVAL_TURNS = 20; // state checksum every 2.0s

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateRoomCode(length = 6): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    const idx = Math.floor(Math.random() * ROOM_ALPHABET.length);
    out += ROOM_ALPHABET[idx];
  }
  return out;
}

/**
 * Extracts and normalizes a room code from either a raw code, spaced/dashed input,
 * or a full invite URL containing `?room=CODE`.
 */
export function normalizeRoomCode(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';

  // Try parsing as a URL or query string containing `room=`
  const roomMatch = trimmed.match(/[?&]room=([^&#]+)/i);
  const candidate = roomMatch ? decodeURIComponent(roomMatch[1]) : trimmed;

  return candidate.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export interface LobbyChatMessage {
  sender: string;
  colorCss: string;
  text: string;
}

export interface OnlineLobbyState {
  roomCode: string;
  mapId: MapId;
  gameMode: GameMode;
  cohesionEnabled: boolean;
  slots: PlayerSlotConfig[];
  connectedHumanSlots: TeamId[];
  chatMessages: LobbyChatMessage[];
}

export interface TurnBundle {
  turn: number;
  commands: GameCommand[];
  disconnectedSlots?: TeamId[];
}

export type NetMessage =
  // Guest -> Host
  | { type: 'join_req'; playerName: string }
  | {
      type: 'lobby_update_self';
      patch: { faction?: FactionId; alliance?: AllianceId; colorId?: string; name?: string };
    }
  | { type: 'lobby_chat'; text: string }
  | { type: 'turn_cmds'; turn: number; slot: TeamId; cmds: GameCommand[] }
  | { type: 'ping'; sentAt: number }
  // Host -> Guest
  | { type: 'join_ok'; assignedSlot: TeamId; lobby: OnlineLobbyState }
  | { type: 'join_err'; reason: string }
  | { type: 'lobby_state'; lobby: OnlineLobbyState }
  | { type: 'match_start'; config: GameConfig; humanSlots: TeamId[] }
  | { type: 'turn_bundle'; bundle: TurnBundle }
  | { type: 'sync_hash'; turn: number; hash: number }
  | { type: 'return_to_lobby'; lobby: OnlineLobbyState }
  | { type: 'pong'; sentAt: number }
  | { type: 'host_kick'; reason: string };

