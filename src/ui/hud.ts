import { RTSController } from '../game/controller';
import { SessionStatus } from '../net/peerSession';
import { OnlineLobbyState, normalizeRoomCode } from '../net/protocol';
import { TacticalAudio } from '../render/audio';
import { GameRenderer } from '../render/renderer';
import { AbilityResult } from '../sim/abilities';
import {
  AIR_CONFIG,
  ECONOMY_CONFIG,
  FACTIONS,
  VETERANCY_TIERS,
  getBuildingDef,
  getReinforceCost,
  getSquadWeaponDef,
  getSquadWeaponsForUnit,
  getUnitDef,
  getUpgradeDef,
} from '../sim/factions';
import { FOG_EXPLORED, FOG_VISIBLE } from '../sim/fog';
import { MAPS } from '../sim/map';
import { GameSimulation } from '../sim/simulation';
import {
  AbilityId,
  AllianceId,
  BuildingKind,
  BuildingState,
  Difficulty,
  FactionId,
  GameCommand,
  GameConfig,
  GameMode,
  MapId,
  PLAYER_COLORS,
  PlayerSlotConfig,
  RangeBand,
  SlotControllerType,
  SquadState,
  SquadWeaponId,
  TeamId,
  UpgradeId,
  Vec2,
  getPlayerColorPreset,
} from '../sim/types';

export interface OnlineSessionView {
  status: SessionStatus;
  role: 'host' | 'guest' | null;
  localSlot: TeamId;
  roomCode: string;
  lobby: OnlineLobbyState | null;
  pingMs: number;
  errorMessage: string;
}

export interface HUDCallbacks {
  onStartMatch: (config: GameConfig) => void;
  onReturnToMenu: () => void;
  onTogglePause: () => void;
  onDispatchCommand?: (cmd: GameCommand) => AbilityResult;
  onCreateOnlineRoom?: (playerName: string, baseLobby: Partial<OnlineLobbyState>) => void;
  onJoinOnlineRoom?: (roomCode: string, playerName: string) => void;
  onLeaveOnlineRoom?: () => void;
  onUpdateOnlineLobby?: (mutator: (lobby: OnlineLobbyState) => void) => void;
  onUpdateOnlineSelf?: (patch: { faction?: FactionId; alliance?: AllianceId; colorId?: string; name?: string }) => void;
  onSendOnlineChat?: (text: string) => void;
  onKickOnlineGuest?: (slot: TeamId) => void;
  onStartOnlineMatch?: () => void;
  onReturnToOnlineLobby?: () => void;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

interface ToastItem {
  id: number;
  message: string;
  severity: 'info' | 'warning' | 'danger';
  pos?: Vec2;
  expiresAt: number;
}

interface RosterBucket {
  key: string;
  groupNum: number | null;
  label: string;
  squads: SquadState[];
}

const ICONS = {
  stop: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M18 11V6a2 2 0 0 0-4 0v4"/><path d="M14 10V4a2 2 0 0 0-4 0v6"/><path d="M10 10.5V5a2 2 0 0 0-4 0v9"/><path d="M6 14v-1a2 2 0 0 0-4 0v3a7 7 0 0 0 7 7h3a7 7 0 0 0 7-7v-5a2 2 0 0 0-4 0"/></svg>`,
  attackMove: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="7"/><line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/></svg>`,
  melee: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="14.5 17.5 3 6 3 3 6 3 17.5 14.5"/><line x1="13" y1="19" x2="19" y2="13"/><line x1="16" y1="16" x2="20" y2="20"/><polyline points="9.5 17.5 21 6 21 3 18 3 6.5 14.5"/><line x1="11" y1="19" x2="5" y2="13"/><line x1="8" y1="16" x2="4" y2="20"/></svg>`,
  retreat: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="4" x2="12" y2="18"/><polyline points="6 13 12 20 18 13"/><line x1="5" y1="21" x2="19" y2="21"/></svg>`,
  reinforce: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="7" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><line x1="19" y1="8" x2="19" y2="14"/><line x1="16" y1="11" x2="22" y2="11"/></svg>`,
  disembark: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="10" height="16" rx="2"/><polyline points="16 8 21 12 16 16"/><line x1="9" y1="12" x2="21" y2="12"/></svg>`,
  base: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 3 3 9 3 20 21 20 21 9 12 3"/><rect x="9" y="13" width="6" height="7"/></svg>`,
  tier2: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="7" width="18" height="13" rx="1"/><path d="M7 7V4h10v3"/><line x1="9" y1="20" x2="9" y2="12"/><line x1="15" y1="20" x2="15" y2="12"/></svg>`,
  tier3: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 20h18v-9l-5-3v3l-5-3v3L3 8v12z"/><line x1="7" y1="20" x2="7" y2="15"/><line x1="12" y1="20" x2="12" y2="15"/></svg>`,
  arsenal: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1L7 17M17 7l2.1-2.1"/></svg>`,
  pillbox: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19h16v-5l-3-6H7l-3 6v5z"/><line x1="12" y1="10" x2="21" y2="10"/><rect x="8" y="13" width="8" height="2.5"/></svg>`,
  wire: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 16l4-8 4 8 4-8 4 8 2-4"/><line x1="2" y1="12" x2="22" y2="12"/></svg>`,
  cutWire: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><line x1="7.5" y1="16" x2="17" y2="5"/><line x1="16.5" y1="16" x2="7" y2="5"/></svg>`,
  squad: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3l7 3v6c0 5-3.5 7.8-7 9-3.5-1.2-7-4-7-9V6l7-3z"/></svg>`,
  groupStack: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 4l6 2.5V11c0 3.8-2.6 6.2-6 7.4C5.6 17.2 3 14.8 3 11V6.5L9 4z"/><path d="M15 6.5L21 9v4.5c0 3.4-2.2 5.6-5 6.8"/></svg>`,
  shield: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l8 3.2v6.3c0 5.1-3.4 8.6-8 10.5-4.6-1.9-8-5.4-8-10.5V5.2L12 2z"/></svg>`,
  upgrade: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><polygon points="12 2 15 8.5 22 9.5 17 14 18.2 21 12 17.7 5.8 21 7 14 2 9.5 9 8.5 12 2"/></svg>`,
};

function squadWeaponIcon(id: SquadWeaponId): string {
  switch (id) {
    case 'fels_flamethrower':
    case 'vesp_gas_launcher':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3c2 3 5 5.2 5 9a5 5 0 0 1-10 0c0-2.1 1-4 2.2-5.5C10 8 11 8.5 12 3z"/></svg>`;
    case 'fels_at_launcher':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><line x1="3" y1="15" x2="19" y2="7"/><polygon points="18 5 22 6 19 9"/><line x1="5" y1="18" x2="10" y2="15"/></svg>`;
    case 'fels_lmg':
    case 'vesp_lmg':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><rect x="3" y="9" width="12" height="4" rx="1"/><line x1="15" y1="11" x2="22" y2="11"/><line x1="11" y1="13" x2="8" y2="19"/><line x1="14" y1="13" x2="17" y2="19"/></svg>`;
    default:
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><line x1="3" y1="14" x2="21" y2="8"/><line x1="8" y1="12.5" x2="10" y2="18"/><line x1="14" y1="10.5" x2="15.5" y2="14"/></svg>`;
  }
}

const RANGE_BAND_LABEL: Record<RangeBand, string> = {
  short: 'Corta (≤25m)',
  medium: 'Media (≤40m)',
  long: 'Larga (≤70m)',
};

function formatCost(req: number, alloy: number, nacar = 0): string {
  const parts: string[] = [];
  if (req > 0) parts.push(`${req}R`);
  if (alloy > 0) parts.push(`${alloy}A`);
  if (nacar > 0) parts.push(`${nacar}N`);
  return parts.join(' ');
}

function unitRoleIcon(defId: string): string {
  switch (defId) {
    case 'felswand_zapadores':
    case 'vesp_zapadores':
    case 'xiscars_tecnicos':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 19L19 5"/><path d="M14 4l6 6-3 3-6-6z"/><path d="M4 15l5 5"/></svg>`;
    case 'felswand_fusileros':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><line x1="3" y1="15" x2="21" y2="7"/><line x1="8" y1="13" x2="11" y2="19"/><line x1="15" y1="9.5" x2="18" y2="12"/></svg>`;
    case 'felswand_guardias':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-3z"/><line x1="12" y1="7" x2="12" y2="16"/><line x1="8" y1="11" x2="16" y2="11"/></svg>`;
    case 'felswand_mortero':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><path d="M5 19h14"/><path d="M9 19l6-12 3 1.5L12 19"/><circle cx="17" cy="5" r="2"/></svg>`;
    case 'felswand_transporte':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="8" width="12" height="8" rx="1"/><polygon points="14 7 22 12 14 17"/><line x1="3" y1="18" x2="13" y2="18"/><line x1="6" y1="11" x2="10" y2="11"/></svg>`;
    case 'felswand_rompemuros':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><rect x="2" y="9" width="11" height="8" rx="1"/><polygon points="13 8 22 13 13 18"/><rect x="5" y="5" width="7" height="4"/><line x1="12" y1="7" x2="18" y2="7"/></svg>`;
    case 'vesp_levas':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><line x1="5" y1="19" x2="19" y2="5"/><polygon points="15 4 20 4 20 9"/><line x1="9" y1="19" x2="21" y2="7"/></svg>`;
    case 'vesp_guardia':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="3" y1="15" x2="21" y2="7"/><circle cx="15" cy="9.5" r="2.2"/><path d="M5 18l4-3"/><line x1="18" y1="5" x2="22" y2="7"/></svg>`;
    case 'vesp_celadora':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 18l2-11 6 5 6-5 2 11z"/><circle cx="12" cy="5" r="1.5"/></svg>`;
    case 'vesp_fumigador':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><ellipse cx="14" cy="10" rx="6" ry="4"/><rect x="3" y="9" width="5" height="4" rx="1"/><path d="M6 13L3 19M11 14l-1 6M17 14l2 6"/></svg>`;
    case 'vesp_hunter':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="7" y="9" width="8" height="5" rx="1"/><line x1="8" y1="6" x2="22" y2="6"/><path d="M8 14L4 20M14 14l4 6M10 14l-1 6"/></svg>`;
    case 'vesp_escarabajo':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><path d="M4 14a8 6 0 0 1 16 0H4z"/><rect x="9" y="5" width="6" height="4"/><line x1="17" y1="12" x2="22" y2="12"/><path d="M6 14l-2 5M12 14v5M18 14l2 5"/></svg>`;
    case 'xiscars_activos':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><circle cx="12" cy="7" r="3.2"/><path d="M6 20v-5a6 6 0 0 1 12 0v5"/><line x1="9" y1="10" x2="15" y2="10"/></svg>`;
    case 'xiscars_guardia':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="3" y1="16" x2="21" y2="8"/><circle cx="12" cy="12" r="2"/><path d="M17 5l4 1M18 9l4 1" /></svg>`;
    case 'xiscars_automata':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><rect x="8" y="3" width="8" height="6" rx="1"/><rect x="6" y="9" width="12" height="7" rx="1"/><path d="M9 16l-2 5M15 16l2 5"/><line x1="18" y1="12" x2="22" y2="12"/></svg>`;
    default:
      return ICONS.squad;
  }
}

function abilityIcon(id: AbilityId): string {
  switch (id) {
    case 'cavar_tunel':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><path d="M4 19V12a8 8 0 0 1 16 0v7"/><path d="M8 19v-5a4 4 0 0 1 8 0v5"/><line x1="2" y1="19" x2="22" y2="19"/></svg>`;
    case 'granada_conmocion':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><circle cx="12" cy="14" r="6"/><path d="M12 8V4h4"/><line x1="9" y1="14" x2="15" y2="14"/></svg>`;
    case 'muro_acero':
    case 'escudo_deflector':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 3l8 3v6c0 5-3.5 8-8 9.5C7.5 20 4 17 4 12V6l8-3z"/></svg>`;
    case 'pulso_sismico':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="2.5"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="9.5"/></svg>`;
    case 'transporte_subterraneo':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><polygon points="12 3 18 13 6 13"/><line x1="4" y1="17" x2="20" y2="17"/><line x1="7" y1="20" x2="17" y2="20"/></svg>`;
    case 'embestida_demolicion':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><path d="M12 3c2 4 5 5 5 10a5 5 0 0 1-10 0c0-3 2-5 3-7 0 2 2 2 2-3z"/></svg>`;
    case 'granadas_gas':
    case 'saturacion_quimica':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="8" cy="14" r="4"/><circle cx="15" cy="13" r="4.5"/><circle cx="12" cy="8" r="3.5"/></svg>`;
    case 'disparo_perforante':
    case 'salva_emboscada':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><circle cx="12" cy="12" r="7"/><line x1="2" y1="12" x2="22" y2="12"/><polygon points="18 9 22 12 18 15"/></svg>`;
    case 'ejecucion_ejemplar':
    case 'decreto_corte':
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><circle cx="12" cy="8" r="4"/><path d="M6 20l12-12"/><path d="M18 20L6 8"/></svg>`;
  }
}

function buildingIcon(kind: BuildingKind): string {
  switch (kind) {
    case 'hq':
      return ICONS.base;
    case 'tier2':
      return ICONS.tier2;
    case 'tier3':
      return ICONS.tier3;
    case 'arsenal':
      return ICONS.arsenal;
    case 'pillbox':
      return ICONS.pillbox;
  }
}

export class GameHUD {
  private hudRoot: HTMLElement;
  private menuRoot: HTMLElement;
  private callbacks: HUDCallbacks;

  private lobbyMapId: MapId = 'rift_pass_2p';
  private selectedMode: GameMode = 'skirmish_vp';
  private cohesionEnabled = true;
  private cohesionBannerText = '';
  private cohesionBannerUntil = 0;
  private cohesionBannerMine = false;
  private lobbySlots: PlayerSlotConfig[] = [
    {
      slot: 0,
      name: 'Tú',
      controller: 'human',
      faction: 'felswand',
      alliance: 1,
      colorId: 'azure',
    },
    {
      slot: 1,
      name: 'IA Rival',
      controller: 'ai',
      faction: 'vesp',
      alliance: 2,
      colorId: 'crimson',
      aiDifficulty: 'normal',
    },
    {
      slot: 2,
      name: 'IA Aliada',
      controller: 'empty',
      faction: 'felswand',
      alliance: 1,
      colorId: 'emerald',
      aiDifficulty: 'hard',
    },
    {
      slot: 3,
      name: 'IA Rival 2',
      controller: 'empty',
      faction: 'vesp',
      alliance: 2,
      colorId: 'amber',
      aiDifficulty: 'normal',
    },
  ];

  private minimapCanvas: HTMLCanvasElement | null = null;
  private minimapCtx: CanvasRenderingContext2D | null = null;
  private toasts: ToastItem[] = [];
  private nextToastId = 1;
  private isPaused = false;
  private victoryShown = false;

  private expandedRosterBucket: string | null = null;
  private lastBuckets: RosterBucket[] = [];

  private lastInspectorKey = '';
  private lastRosterKey = '';
  private lastCmdKey = '';
  private lastToastKey = '';
  private hoveredTip = '';

  private activeSim: GameSimulation | null = null;
  private activeController: RTSController | null = null;
  private activeAudio: TacticalAudio | null = null;

  private menuTab: 'solo' | 'online' = 'solo';
  private onlineNickname = '';
  private onlineJoinCode = '';
  private onlineChatDraft = '';
  private onlineCopyHint = '';
  private onlineView: OnlineSessionView = {
    status: 'idle',
    role: null,
    localSlot: 0,
    roomCode: '',
    lobby: null,
    pingMs: 0,
    errorMessage: '',
  };
  private menuRenderer: (() => void) | null = null;
  private onlineModeActive = false;
  private onlineRole: 'host' | 'guest' | null = null;

  private els: Record<string, HTMLElement | null> = {};

  constructor(hudRoot: HTMLElement, menuRoot: HTMLElement, callbacks: HUDCallbacks) {
    this.hudRoot = hudRoot;
    this.menuRoot = menuRoot;
    this.callbacks = callbacks;
    try {
      this.onlineNickname = localStorage.getItem('zenith_nick') ?? '';
    } catch {
      this.onlineNickname = '';
    }
  }

  private dispatchCmd(cmd: GameCommand): AbilityResult {
    if (!this.activeSim) return { ok: false };
    return this.callbacks.onDispatchCommand
      ? this.callbacks.onDispatchCommand(cmd)
      : this.activeSim.dispatch(cmd);
  }

  syncOnlineSession(view: OnlineSessionView): void {
    this.onlineView = view;
    if (view.status === 'lobby' || view.status === 'connecting') {
      this.menuTab = 'online';
    }
    if (this.menuRenderer && this.menuRoot.innerHTML !== '') {
      this.menuRenderer();
    }
  }

  setExpandedRosterBucket(bucketKey: string | null): void {
    this.expandedRosterBucket = bucketKey;
    this.lastRosterKey = '';
  }

  private applyLobbyPreset(preset: '1v1' | 'mirror' | '2v2_hard' | 'ffa3' | 'ffa4'): void {
    if (preset === '1v1') {
      this.lobbyMapId = 'rift_pass_2p';
      this.lobbySlots = [
        { slot: 0, name: 'Tú', controller: 'human', faction: 'felswand', alliance: 1, colorId: 'azure' },
        { slot: 1, name: 'IA Rival', controller: 'ai', faction: 'vesp', alliance: 2, colorId: 'crimson', aiDifficulty: 'normal' },
        { slot: 2, name: 'IA 3', controller: 'empty', faction: 'felswand', alliance: 1, colorId: 'emerald', aiDifficulty: 'normal' },
        { slot: 3, name: 'IA 4', controller: 'empty', faction: 'vesp', alliance: 2, colorId: 'amber', aiDifficulty: 'normal' },
      ];
    } else if (preset === 'mirror') {
      const mirrorFac = this.lobbySlots[0]?.faction ?? 'felswand';
      this.lobbyMapId = 'rift_pass_2p';
      this.lobbySlots = [
        { slot: 0, name: 'Tú', controller: 'human', faction: mirrorFac, alliance: 1, colorId: 'azure' },
        { slot: 1, name: 'IA Espejo', controller: 'ai', faction: mirrorFac, alliance: 2, colorId: 'crimson', aiDifficulty: 'normal' },
        { slot: 2, name: 'IA 3', controller: 'empty', faction: mirrorFac, alliance: 1, colorId: 'emerald', aiDifficulty: 'normal' },
        { slot: 3, name: 'IA 4', controller: 'empty', faction: mirrorFac, alliance: 2, colorId: 'amber', aiDifficulty: 'normal' },
      ];
    } else if (preset === '2v2_hard') {
      this.lobbyMapId = 'crossroads_4p';
      this.lobbySlots = [
        { slot: 0, name: 'Tú', controller: 'human', faction: 'felswand', alliance: 1, colorId: 'azure' },
        { slot: 1, name: 'IA Aliada (Difícil)', controller: 'ai', faction: 'vesp', alliance: 1, colorId: 'teal', aiDifficulty: 'hard' },
        { slot: 2, name: 'IA Rival 1', controller: 'ai', faction: 'felswand', alliance: 2, colorId: 'crimson', aiDifficulty: 'normal' },
        { slot: 3, name: 'IA Rival 2', controller: 'ai', faction: 'vesp', alliance: 2, colorId: 'amber', aiDifficulty: 'normal' },
      ];
    } else if (preset === 'ffa3') {
      this.lobbyMapId = 'crossroads_4p';
      this.lobbySlots = [
        { slot: 0, name: 'Tú', controller: 'human', faction: 'felswand', alliance: 1, colorId: 'azure' },
        { slot: 1, name: 'IA Rival 1', controller: 'ai', faction: 'vesp', alliance: 2, colorId: 'crimson', aiDifficulty: 'normal' },
        { slot: 2, name: 'IA Rival 2', controller: 'ai', faction: 'felswand', alliance: 3, colorId: 'emerald', aiDifficulty: 'normal' },
        { slot: 3, name: 'IA 4', controller: 'empty', faction: 'vesp', alliance: 4, colorId: 'amber', aiDifficulty: 'normal' },
      ];
    } else {
      this.lobbyMapId = 'crossroads_4p';
      this.lobbySlots = [
        { slot: 0, name: 'Tú', controller: 'human', faction: 'felswand', alliance: 1, colorId: 'azure' },
        { slot: 1, name: 'IA Rival 1', controller: 'ai', faction: 'vesp', alliance: 2, colorId: 'crimson', aiDifficulty: 'normal' },
        { slot: 2, name: 'IA Rival 2', controller: 'ai', faction: 'felswand', alliance: 3, colorId: 'emerald', aiDifficulty: 'normal' },
        { slot: 3, name: 'IA Rival 3', controller: 'ai', faction: 'vesp', alliance: 4, colorId: 'amber', aiDifficulty: 'normal' },
      ];
    }
  }

  private getSlotControllerValue(s: PlayerSlotConfig): string {
    if (s.controller === 'human') return 'human';
    if (s.controller === 'empty') return 'empty';
    return `ai:${s.aiDifficulty ?? 'normal'}`;
  }

  showStartMenu(initialTab?: 'solo' | 'online', prefillRoomCode?: string): void {
    this.hudRoot.innerHTML = '';
    this.victoryShown = false;
    this.isPaused = false;
    this.onlineModeActive = false;
    this.onlineRole = null;

    if (initialTab) this.menuTab = initialTab;
    if (prefillRoomCode) {
      this.onlineJoinCode = normalizeRoomCode(prefillRoomCode);
      this.menuTab = 'online';
    }

    const renderMenu = () => {
      const prevActive = document.activeElement as HTMLElement | null;
      const focusedId = prevActive?.id ?? '';
      const selStart =
        prevActive instanceof HTMLInputElement ? prevActive.selectionStart : null;
      const selEnd =
        prevActive instanceof HTMLInputElement ? prevActive.selectionEnd : null;

      const fFels = FACTIONS.felswand;
      const fVesp = FACTIONS.vesp;
      const fXis = FACTIONS.xiscars;
      const map2 = MAPS.rift_pass_2p;
      const map4 = MAPS.crossroads_4p;

      const tabsHtml = `
        <div class="menu-mode-tabs">
          <button class="mm-tab ${this.menuTab === 'solo' ? 'active' : ''}" data-menu-tab="solo">SOLO / VS IA</button>
          <button class="mm-tab ${this.menuTab === 'online' ? 'active' : ''}" data-menu-tab="online">ONLINE (P2P)</button>
        </div>`;

      let bodyHtml = '';

      if (this.menuTab === 'solo') {
        const activeSlots = this.lobbySlots.filter((s) => s.controller !== 'empty');
        if (activeSlots.length > 2 && this.lobbyMapId === 'rift_pass_2p') {
          this.lobbyMapId = 'crossroads_4p';
        }
        const distinctAlliances = new Set(activeSlots.map((s) => s.alliance));
        let validationError = '';
        if (activeSlots.length < 2) {
          validationError = 'Activá al menos 2 participantes para iniciar la escaramuza.';
        } else if (distinctAlliances.size < 2) {
          validationError =
            'Se necesitan al menos 2 equipos distintos (todos los activos están en el mismo equipo).';
        }

        const slotsHtml = this.lobbySlots
          .map((s) => {
            const isHost = s.slot === 0;
            const isEmpty = s.controller === 'empty';
            const color = getPlayerColorPreset(s.colorId);
            const ctrlVal = this.getSlotControllerValue(s);

            const controllerHtml = isHost
              ? `<div class="slot-host-tag">Tú (Anfitrión)</div>`
              : `<select class="slot-select" data-slot-ctrl="${s.slot}">
                  <option value="ai:easy" ${ctrlVal === 'ai:easy' ? 'selected' : ''}>IA Fácil</option>
                  <option value="ai:normal" ${ctrlVal === 'ai:normal' ? 'selected' : ''}>IA Normal</option>
                  <option value="ai:hard" ${ctrlVal === 'ai:hard' ? 'selected' : ''}>IA Difícil</option>
                  <option value="empty" ${ctrlVal === 'empty' ? 'selected' : ''}>Cerrado</option>
                </select>`;

            const allianceOpts = ([1, 2, 3, 4] as AllianceId[])
              .map((al) => `<option value="${al}" ${s.alliance === al ? 'selected' : ''}>Equipo ${al}</option>`)
              .join('');

            return `
              <div class="slot-row ${isEmpty ? 'empty' : ''}">
                <span class="slot-num">J${s.slot + 1}</span>
                <button class="color-swatch-btn" data-slot-color="${s.slot}" ${isEmpty ? 'disabled' : ''} title="Color: ${color.name} — clic para cambiar" style="background:${color.css}"></button>
                <div class="slot-ctrl">${controllerHtml}</div>
                <div class="faction-toggle">
                  <button class="ft-btn felswand ${s.faction === 'felswand' ? 'active' : ''}" data-slot-fac="${s.slot}:felswand" ${isEmpty ? 'disabled' : ''}>Felswand</button>
                  <button class="ft-btn vesp ${s.faction === 'vesp' ? 'active' : ''}" data-slot-fac="${s.slot}:vesp" ${isEmpty ? 'disabled' : ''}>Vesp</button>
                  <button class="ft-btn xiscars ${s.faction === 'xiscars' ? 'active' : ''}" data-slot-fac="${s.slot}:xiscars" ${isEmpty ? 'disabled' : ''}>Xiscars</button>
                </div>
                <select class="slot-select alliance-select" data-slot-alliance="${s.slot}" ${isEmpty ? 'disabled' : ''}>
                  ${allianceOpts}
                </select>
              </div>`;
          })
          .join('');

        const twoPlayerBlocked = activeSlots.length > 2;
        bodyHtml = `
          <div class="menu-section-label">1. CONFIGURACIÓN RÁPIDA</div>
          <div class="lobby-presets">
            <button class="preset-btn" data-preset="1v1"><strong>1 vs 1</strong><span>Clásico</span></button>
            <button class="preset-btn" data-preset="mirror"><strong>Mirror Match</strong><span>Misma facción</span></button>
            <button class="preset-btn" data-preset="2v2_hard"><strong>1 + IA Difícil vs 2</strong><span>2 vs 2 cooperativo</span></button>
            <button class="preset-btn" data-preset="ffa3"><strong>3J FFA</strong><span>Todos contra todos</span></button>
            <button class="preset-btn" data-preset="ffa4"><strong>4J FFA</strong><span>4 esquinas</span></button>
          </div>

          <div class="menu-section-label">2. PARTICIPANTES, COLORES Y EQUIPOS (${activeSlots.length}/4 activos · ${distinctAlliances.size} equipos)</div>
          <div class="lobby-slots">${slotsHtml}</div>

          <div class="faction-ref-strip">
            <div class="fref felswand"><strong>${fFels.name}:</strong> ${fFels.summary}</div>
            <div class="fref vesp"><strong>${fVesp.name}:</strong> ${fVesp.summary}</div>
            <div class="fref xiscars"><strong>${fXis.name}:</strong> ${fXis.summary}</div>
          </div>

          <div class="menu-row-2">
            <div>
              <div class="menu-section-label">3. MAPA</div>
              <div class="map-grid">
                <button class="map-card ${this.lobbyMapId === 'rift_pass_2p' ? 'active' : ''}" data-map="rift_pass_2p" ${twoPlayerBlocked ? 'disabled' : ''}>
                  <strong>${map2.name} · 2J</strong>
                  <span>${twoPlayerBlocked ? 'Requiere máx. 2 jugadores activos' : map2.description}</span>
                </button>
                <button class="map-card ${this.lobbyMapId === 'crossroads_4p' ? 'active' : ''}" data-map="crossroads_4p">
                  <strong>${map4.name} · 4J</strong>
                  <span>${map4.description}</span>
                </button>
              </div>
            </div>

            <div>
              <div class="menu-section-label">4. MODO DE JUEGO</div>
              <div class="mode-group">
                <button class="pill-btn ${this.selectedMode === 'skirmish_vp' ? 'active' : ''}" data-mode="skirmish_vp">
                  <strong>Escaramuza (250 pts)</strong>
                  <span>Controlá A, B, C (2/3: 1 pt/s · 3/3: 3 pts/s) + sectores de recursos</span>
                </button>
                <button class="pill-btn ${this.selectedMode === 'annihilation' ? 'active' : ''}" data-mode="annihilation">
                  <strong>Exterminio</strong>
                  <span>Destruí los Cuarteles rivales hasta ser el último equipo en pie</span>
                </button>
              </div>
            </div>
          </div>

          <div class="cohesion-toggle-row">
            <button class="cohesion-toggle-btn ${this.cohesionEnabled ? 'active' : ''}" id="btn-toggle-cohesion">
              <span class="ct-pill">${this.cohesionEnabled ? 'ACTIVADA' : 'DESACTIVADA'}</span>
              <div>
                <strong>Cohesión de Ejército (Moral Global) y Rescate de Heridos</strong>
                <span>Perdés si tu cohesión llega a 0% · &lt;30% penaliza refuerzos y pánico · 50% de heridos críticos rescatables (Felswand túneles, Xiscars Estasis/VTOL, Vesp Celadora).</span>
              </div>
            </button>
          </div>

          <div class="menu-controls-hint">
            <span><strong>F1–F4:</strong> Base / F2 / Taller / Arsenal</span>
            <span><strong>R:</strong> Reforzar</span>
            <span><strong>T:</strong> Retirada</span>
            <span><strong>E:</strong> Melé</span>
            <span><strong>Q:</strong> Habilidad</span>
            <span><strong>U:</strong> Desembarcar</span>
            <span><strong>B:</strong> Fósforo Blanco</span>
          </div>

          ${validationError ? `<div class="lobby-error">${validationError}</div>` : ''}

          <div class="menu-footer">
            <button class="start-btn" id="btn-start-match" ${validationError ? 'disabled' : ''}>INICIAR BATALLA</button>
          </div>
        `;
      } else {
        // ONLINE P2P TAB
        const ov = this.onlineView;
        if (!ov.lobby) {
          const isConnecting = ov.status === 'connecting';
          bodyHtml = `
            <div class="online-nick-row">
              <label for="online-nick-input">TU NOMBRE:</label>
              <input id="online-nick-input" class="online-input" type="text" maxlength="18" placeholder="Comandante" value="${escapeHtml(this.onlineNickname)}" ${isConnecting ? 'disabled' : ''} />
            </div>

            ${
              isConnecting
                ? `<div class="online-status-banner">Conectando por WebRTC P2P${ov.roomCode ? ` a sala ${escapeHtml(ov.roomCode)}` : ''}...</div>`
                : ''
            }
            ${ov.status === 'error' && ov.errorMessage ? `<div class="lobby-error">${escapeHtml(ov.errorMessage)}</div>` : ''}

            <div class="online-connect-grid">
              <div class="online-box">
                <h3>CREAR SALA ONLINE</h3>
                <p>Generá un código único e invitá hasta 3 amigos (o combiná humanos + IAs). Funciona directo desde GitHub Pages sin servidor propio.</p>
                <button class="start-btn" id="btn-online-create" ${isConnecting ? 'disabled' : ''}>CREAR SALA</button>
              </div>
              <div class="online-box">
                <h3>UNIRSE POR CÓDIGO O LINK</h3>
                <p>Pegá el código de 6 letras o el link completo con <code>?room=...</code> que te pasó el anfitrión.</p>
                <div class="online-join-row">
                  <input id="online-join-input" class="online-input" type="text" placeholder="Ej: K7M9XP o link..." value="${escapeHtml(this.onlineJoinCode)}" ${isConnecting ? 'disabled' : ''} />
                  <button class="start-btn" id="btn-online-join" ${isConnecting ? 'disabled' : ''}>UNIRSE</button>
                </div>
              </div>
            </div>
          `;
        } else {
          // CONNECTED ONLINE LOBBY
          const lobby = ov.lobby;
          const isHost = ov.role === 'host';
          const mySlot = ov.localSlot;
          const activeSlots = lobby.slots.filter((s) => s.controller !== 'empty');
          const distinctAlliances = new Set(activeSlots.map((s) => s.alliance));
          let validationError = '';
          if (activeSlots.length < 2) {
            validationError = 'Activá al menos 2 participantes para iniciar la partida online.';
          } else if (distinctAlliances.size < 2) {
            validationError = 'Se necesitan al menos 2 equipos distintos.';
          }

          const slotsHtml = lobby.slots
            .map((s) => {
              const isMine = s.slot === mySlot;
              const isHuman = s.controller === 'human';
              const isEmpty = s.controller === 'empty';
              const color = getPlayerColorPreset(s.colorId);
              const ctrlVal = this.getSlotControllerValue(s);

              const canEditRow = isMine || (isHost && !isHuman);
              const canEditColor = canEditRow && !isEmpty;

              let controllerHtml = '';
              if (isHuman) {
                const roleTag = s.slot === 0 ? 'Anfitrión' : isMine ? 'Tú' : 'Conectado';
                const kickBtn =
                  isHost && s.slot !== 0
                    ? `<button class="kick-btn" data-kick-slot="${s.slot}" title="Expulsar jugador">×</button>`
                    : '';
                controllerHtml = `
                  <div class="slot-human-tag">
                    <span class="online-dot"></span>
                    <span>${escapeHtml(s.name)}</span>
                    <span class="slot-role-badge">${roleTag}</span>
                    ${kickBtn}
                  </div>`;
              } else if (isHost) {
                controllerHtml = `
                  <select class="slot-select" data-onl-ctrl="${s.slot}">
                    <option value="empty" ${ctrlVal === 'empty' ? 'selected' : ''}>Abierto (Jugador)</option>
                    <option value="ai:easy" ${ctrlVal === 'ai:easy' ? 'selected' : ''}>IA Fácil</option>
                    <option value="ai:normal" ${ctrlVal === 'ai:normal' ? 'selected' : ''}>IA Normal</option>
                    <option value="ai:hard" ${ctrlVal === 'ai:hard' ? 'selected' : ''}>IA Difícil</option>
                  </select>`;
              } else {
                const lbl = isEmpty
                  ? 'Abierto (Jugador)'
                  : `IA ${s.aiDifficulty === 'hard' ? 'Difícil' : s.aiDifficulty === 'easy' ? 'Fácil' : 'Normal'}`;
                controllerHtml = `<div class="slot-host-tag" style="color:#94a3b8">${lbl}</div>`;
              }

              const allianceOpts = ([1, 2, 3, 4] as AllianceId[])
                .map((al) => `<option value="${al}" ${s.alliance === al ? 'selected' : ''}>Equipo ${al}</option>`)
                .join('');

              const facDis = !canEditRow || isEmpty ? 'disabled' : '';
              return `
                <div class="slot-row ${isEmpty ? 'empty' : ''}">
                  <span class="slot-num">J${s.slot + 1}</span>
                  <button class="color-swatch-btn" data-onl-color="${s.slot}" ${canEditColor ? '' : 'disabled'} title="Color: ${color.name}" style="background:${color.css}"></button>
                  <div class="slot-ctrl">${controllerHtml}</div>
                  <div class="faction-toggle">
                    <button class="ft-btn felswand ${s.faction === 'felswand' ? 'active' : ''}" data-onl-fac="${s.slot}:felswand" ${facDis}>Felswand</button>
                    <button class="ft-btn vesp ${s.faction === 'vesp' ? 'active' : ''}" data-onl-fac="${s.slot}:vesp" ${facDis}>Vesp</button>
                    <button class="ft-btn xiscars ${s.faction === 'xiscars' ? 'active' : ''}" data-onl-fac="${s.slot}:xiscars" ${facDis}>Xiscars</button>
                  </div>
                  <select class="slot-select alliance-select" data-onl-alliance="${s.slot}" ${facDis}>
                    ${allianceOpts}
                  </select>
                </div>`;
            })
            .join('');

          const chatHtml =
            lobby.chatMessages.length > 0
              ? lobby.chatMessages
                  .map(
                    (c) =>
                      `<div class="chat-line"><strong style="color:${escapeHtml(c.colorCss)}">${escapeHtml(c.sender)}:</strong> ${escapeHtml(c.text)}</div>`
                  )
                  .join('')
              : `<div class="chat-line" style="color:#64748b">Sala lista. Compartí el código o link con tus amigos.</div>`;

          const twoPlayerBlocked = activeSlots.length > 2;
          const pingLabel = isHost ? 'Anfitrión P2P' : `Ping: ${ov.pingMs || '--'} ms`;

          bodyHtml = `
            <div class="online-room-bar">
              <div class="room-code-group">
                <span class="menu-section-label" style="margin:0">SALA:</span>
                <span class="room-code-pill" id="online-room-code">${escapeHtml(lobby.roomCode)}</span>
                <span style="font-size:11px;color:#94a3b8">${lobby.connectedHumanSlots.length}/4 humanos · ${pingLabel}</span>
              </div>
              <div class="room-actions">
                <button class="mini-btn" id="btn-copy-code">Copiar Código</button>
                <button class="mini-btn" id="btn-copy-link">Copiar Link</button>
                <button class="mini-btn danger" id="btn-leave-room">Salir de Sala</button>
              </div>
            </div>
            ${this.onlineCopyHint ? `<div class="online-status-banner">${escapeHtml(this.onlineCopyHint)}</div>` : ''}

            ${
              isHost
                ? `<div class="menu-section-label">1. CONFIGURACIÓN RÁPIDA (SOLO ANFITRIÓN)</div>
                  <div class="lobby-presets">
                    <button class="preset-btn" data-onl-preset="1v1"><strong>1 vs 1</strong><span>Humanos / Abierto</span></button>
                    <button class="preset-btn" data-onl-preset="mirror"><strong>Mirror</strong><span>Misma facción</span></button>
                    <button class="preset-btn" data-onl-preset="2v2_hard"><strong>+ IA Difícil</strong><span>2 vs 2 cooperativo</span></button>
                    <button class="preset-btn" data-onl-preset="ffa3"><strong>3J FFA</strong><span>Todos vs todos</span></button>
                    <button class="preset-btn" data-onl-preset="ffa4"><strong>4J FFA</strong><span>4 esquinas</span></button>
                  </div>`
                : ''
            }

            <div class="menu-section-label">PARTICIPANTES (${activeSlots.length}/4 activos · ${distinctAlliances.size} equipos)</div>
            <div class="lobby-slots">${slotsHtml}</div>

            <div class="menu-row-2">
              <div>
                <div class="menu-section-label">MAPA</div>
                <div class="map-grid">
                  <button class="map-card ${lobby.mapId === 'rift_pass_2p' ? 'active' : ''}" data-onl-map="rift_pass_2p" ${!isHost || twoPlayerBlocked ? 'disabled' : ''}>
                    <strong>${map2.name} · 2J</strong>
                    <span>${twoPlayerBlocked ? 'Requiere máx. 2 jugadores activos' : map2.description}</span>
                  </button>
                  <button class="map-card ${lobby.mapId === 'crossroads_4p' ? 'active' : ''}" data-onl-map="crossroads_4p" ${!isHost ? 'disabled' : ''}>
                    <strong>${map4.name} · 4J</strong>
                    <span>${map4.description}</span>
                  </button>
                </div>
              </div>

              <div>
                <div class="menu-section-label">MODO DE JUEGO</div>
                <div class="mode-group">
                  <button class="pill-btn ${lobby.gameMode === 'skirmish_vp' ? 'active' : ''}" data-onl-mode="skirmish_vp" ${!isHost ? 'disabled' : ''}>
                    <strong>Escaramuza (250 pts)</strong>
                    <span>Controlá A, B, C + recursos</span>
                  </button>
                  <button class="pill-btn ${lobby.gameMode === 'annihilation' ? 'active' : ''}" data-onl-mode="annihilation" ${!isHost ? 'disabled' : ''}>
                    <strong>Exterminio</strong>
                    <span>Destruí los Cuarteles rivales</span>
                  </button>
                </div>
              </div>
            </div>

            <div class="cohesion-toggle-row">
              <button class="cohesion-toggle-btn ${lobby.cohesionEnabled ? 'active' : ''}" id="btn-onl-toggle-cohesion" ${!isHost ? 'disabled' : ''}>
                <span class="ct-pill">${lobby.cohesionEnabled ? 'ACTIVADA' : 'DESACTIVADA'}</span>
                <div>
                  <strong>Cohesión de Ejército (Moral Global) y Rescate de Heridos</strong>
                  <span>Perdés si tu cohesión llega a 0% · &lt;30% penaliza refuerzos y pánico · Heridos rescatables por facción.</span>
                </div>
              </button>
            </div>

            <div class="online-chat-box">
              <div class="online-chat-log" id="online-chat-log">${chatHtml}</div>
              <div class="online-chat-form">
                <input id="online-chat-input" class="online-input" type="text" maxlength="160" placeholder="Escribí un mensaje en la sala..." value="${escapeHtml(this.onlineChatDraft)}" />
                <button class="mini-btn" id="btn-send-chat">Enviar</button>
              </div>
            </div>

            ${validationError ? `<div class="lobby-error">${validationError}</div>` : ''}

            <div class="menu-footer">
              ${
                isHost
                  ? `<button class="start-btn" id="btn-start-online" ${validationError ? 'disabled' : ''}>INICIAR BATALLA ONLINE</button>`
                  : `<div class="guest-wait-note">Esperando a que el anfitrión inicie la batalla...</div>`
              }
            </div>
          `;
        }
      }

      this.menuRoot.innerHTML = `
        <div class="menu-backdrop">
          <div class="menu-card">
            <div class="menu-header">
              <div class="menu-eyebrow">UNIVERSO ZENITH · SALA DE ESCARAMUZA (2–4 JUGADORES)</div>
              <h1>ZENITH: FRONTLINES</h1>
              <p class="menu-subtitle">Elegí facciones libres (Mirror Match), alianzas (2v2 / 1+IA vs 2 / FFA) y mapa</p>
            </div>
            ${tabsHtml}
            ${bodyHtml}
          </div>
        </div>
      `;

      // Tab switcher
      this.menuRoot.querySelectorAll<HTMLButtonElement>('[data-menu-tab]').forEach((btn) => {
        btn.onclick = () => {
          this.menuTab = btn.dataset.menuTab as 'solo' | 'online';
          renderMenu();
        };
      });

      if (this.menuTab === 'solo') {
        this.menuRoot.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((btn) => {
          btn.onclick = () => {
            this.applyLobbyPreset(btn.dataset.preset as '1v1' | 'mirror' | '2v2_hard' | 'ffa3' | 'ffa4');
            renderMenu();
          };
        });

        this.menuRoot.querySelectorAll<HTMLButtonElement>('[data-slot-color]').forEach((btn) => {
          btn.onclick = () => {
            const slotId = Number(btn.dataset.slotColor) as TeamId;
            const s = this.lobbySlots.find((p) => p.slot === slotId);
            if (!s) return;
            const curIdx = PLAYER_COLORS.findIndex((c) => c.id === s.colorId);
            s.colorId = PLAYER_COLORS[(curIdx + 1 + PLAYER_COLORS.length) % PLAYER_COLORS.length].id;
            renderMenu();
          };
        });

        this.menuRoot.querySelectorAll<HTMLSelectElement>('[data-slot-ctrl]').forEach((sel) => {
          sel.onchange = () => {
            const slotId = Number(sel.dataset.slotCtrl) as TeamId;
            const s = this.lobbySlots.find((p) => p.slot === slotId);
            if (!s) return;
            const val = sel.value;
            if (val === 'empty') {
              s.controller = 'empty' as SlotControllerType;
            } else if (val.startsWith('ai:')) {
              s.controller = 'ai';
              s.aiDifficulty = val.slice(3) as Difficulty;
              s.name = `IA ${s.slot + 1}`;
            }
            renderMenu();
          };
        });

        this.menuRoot.querySelectorAll<HTMLButtonElement>('[data-slot-fac]').forEach((btn) => {
          btn.onclick = () => {
            const [idStr, fac] = btn.dataset.slotFac!.split(':');
            const s = this.lobbySlots.find((p) => p.slot === Number(idStr));
            if (!s) return;
            s.faction = fac as FactionId;
            renderMenu();
          };
        });

        this.menuRoot.querySelectorAll<HTMLSelectElement>('[data-slot-alliance]').forEach((sel) => {
          sel.onchange = () => {
            const slotId = Number(sel.dataset.slotAlliance) as TeamId;
            const s = this.lobbySlots.find((p) => p.slot === slotId);
            if (!s) return;
            s.alliance = Number(sel.value) as AllianceId;
            renderMenu();
          };
        });

        this.menuRoot.querySelectorAll<HTMLButtonElement>('[data-map]').forEach((btn) => {
          btn.onclick = () => {
            if (btn.disabled) return;
            this.lobbyMapId = btn.dataset.map as MapId;
            renderMenu();
          };
        });

        this.menuRoot.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
          btn.onclick = () => {
            this.selectedMode = btn.dataset.mode as GameMode;
            renderMenu();
          };
        });

        this.menuRoot.querySelector<HTMLButtonElement>('#btn-toggle-cohesion')?.addEventListener('click', () => {
          this.cohesionEnabled = !this.cohesionEnabled;
          renderMenu();
        });

        const startBtn = this.menuRoot.querySelector<HTMLButtonElement>('#btn-start-match');
        if (startBtn) {
          startBtn.onclick = () => {
            const curActive = this.lobbySlots.filter((s) => s.controller !== 'empty');
            const distinctAl = new Set(curActive.map((s) => s.alliance));
            if (curActive.length < 2 || distinctAl.size < 2) return;
            const resolvedMap: MapId = curActive.length > 2 ? 'crossroads_4p' : this.lobbyMapId;
            const diffRank: Record<Difficulty, number> = { easy: 0, normal: 1, hard: 2 };
            let topDiff: Difficulty = 'normal';
            const activeAis = curActive.filter((s) => s.controller === 'ai');
            if (activeAis.length > 0) {
              topDiff = activeAis.reduce<Difficulty>(
                (best, s) =>
                  diffRank[s.aiDifficulty ?? 'normal'] > diffRank[best]
                    ? (s.aiDifficulty ?? 'normal')
                    : best,
                'easy'
              );
            }

            this.menuRenderer = null;
            this.menuRoot.innerHTML = '';
            this.callbacks.onStartMatch({
              playerFaction: this.lobbySlots[0].faction,
              gameMode: this.selectedMode,
              cohesionEnabled: this.cohesionEnabled,
              seed: Math.floor(Math.random() * 0x7fffffff) + 1,
              difficulty: topDiff,
              mapId: resolvedMap,
              players: this.lobbySlots.map((s) => ({ ...s })),
              localPlayerId: 0,
            });
          };
        }
      } else {
        // ONLINE TAB LISTENERS
        const nickInput = this.menuRoot.querySelector<HTMLInputElement>('#online-nick-input');
        nickInput?.addEventListener('input', () => {
          this.onlineNickname = nickInput.value;
          try {
            localStorage.setItem('zenith_nick', this.onlineNickname);
          } catch {
            // ignore
          }
        });

        const joinInput = this.menuRoot.querySelector<HTMLInputElement>('#online-join-input');
        joinInput?.addEventListener('input', () => {
          this.onlineJoinCode = joinInput.value;
        });

        const triggerJoin = () => {
          const code = joinInput?.value ?? this.onlineJoinCode;
          const nick = nickInput?.value ?? this.onlineNickname;
          this.callbacks.onJoinOnlineRoom?.(code, nick || 'Invitado');
        };

        this.menuRoot.querySelector<HTMLButtonElement>('#btn-online-create')?.addEventListener('click', () => {
          const nick = nickInput?.value ?? this.onlineNickname;
          this.callbacks.onCreateOnlineRoom?.(nick || 'Anfitrión', {
            mapId: this.lobbyMapId,
            gameMode: this.selectedMode,
            cohesionEnabled: this.cohesionEnabled,
          });
        });

        this.menuRoot.querySelector<HTMLButtonElement>('#btn-online-join')?.addEventListener('click', triggerJoin);
        joinInput?.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') triggerJoin();
        });

        // Connected online lobby listeners
        const chatLog = this.menuRoot.querySelector<HTMLElement>('#online-chat-log');
        if (chatLog) chatLog.scrollTop = chatLog.scrollHeight;

        const chatInput = this.menuRoot.querySelector<HTMLInputElement>('#online-chat-input');
        chatInput?.addEventListener('input', () => {
          this.onlineChatDraft = chatInput.value;
        });
        const sendChat = () => {
          const text = (chatInput?.value ?? this.onlineChatDraft).trim();
          if (!text) return;
          this.onlineChatDraft = '';
          this.callbacks.onSendOnlineChat?.(text);
        };
        this.menuRoot.querySelector<HTMLButtonElement>('#btn-send-chat')?.addEventListener('click', sendChat);
        chatInput?.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') sendChat();
        });

        this.menuRoot.querySelector<HTMLButtonElement>('#btn-copy-code')?.addEventListener('click', () => {
          if (!this.onlineView.lobby) return;
          navigator.clipboard?.writeText(this.onlineView.lobby.roomCode).catch(() => {});
          this.onlineCopyHint = `Código ${this.onlineView.lobby.roomCode} copiado.`;
          renderMenu();
        });

        this.menuRoot.querySelector<HTMLButtonElement>('#btn-copy-link')?.addEventListener('click', () => {
          if (!this.onlineView.lobby) return;
          const url = `${window.location.origin}${window.location.pathname}?room=${this.onlineView.lobby.roomCode}`;
          navigator.clipboard?.writeText(url).catch(() => {});
          this.onlineCopyHint = 'Link de invitación copiado al portapapeles.';
          renderMenu();
        });

        this.menuRoot.querySelector<HTMLButtonElement>('#btn-leave-room')?.addEventListener('click', () => {
          this.onlineCopyHint = '';
          this.onlineChatDraft = '';
          this.callbacks.onLeaveOnlineRoom?.();
        });

        this.menuRoot.querySelectorAll<HTMLButtonElement>('[data-onl-preset]').forEach((btn) => {
          btn.onclick = () => {
            const preset = btn.dataset.onlPreset as '1v1' | 'mirror' | '2v2_hard' | 'ffa3' | 'ffa4';
            this.callbacks.onUpdateOnlineLobby?.((lobby) => {
              const connected = new Set(lobby.connectedHumanSlots);
              if (preset === '1v1') {
                lobby.mapId = connected.size > 2 ? 'crossroads_4p' : 'rift_pass_2p';
                lobby.slots[0].alliance = 1;
                lobby.slots[1].alliance = 2;
                if (!connected.has(1)) {
                  lobby.slots[1].controller = 'empty';
                  lobby.slots[1].name = 'Abierto (Jugador)';
                }
                for (const sIdx of [2, 3] as TeamId[]) {
                  if (!connected.has(sIdx)) {
                    lobby.slots[sIdx].controller = 'empty';
                    lobby.slots[sIdx].name = 'Abierto (Jugador)';
                  }
                }
              } else if (preset === 'mirror') {
                const fac = lobby.slots[0].faction;
                lobby.slots.forEach((s) => {
                  s.faction = fac;
                });
              } else if (preset === '2v2_hard') {
                lobby.mapId = 'crossroads_4p';
                lobby.slots[0].alliance = 1;
                if (!connected.has(1)) {
                  lobby.slots[1].controller = 'ai';
                  lobby.slots[1].aiDifficulty = 'hard';
                  lobby.slots[1].name = 'IA Aliada (Difícil)';
                  lobby.slots[1].alliance = 1;
                }
                lobby.slots[2].alliance = 2;
                lobby.slots[3].alliance = 2;
                if (!connected.has(2) && lobby.slots[2].controller === 'empty') {
                  lobby.slots[2].controller = 'ai';
                  lobby.slots[2].aiDifficulty = 'normal';
                  lobby.slots[2].name = 'IA Rival 1';
                }
                if (!connected.has(3) && lobby.slots[3].controller === 'empty') {
                  lobby.slots[3].controller = 'ai';
                  lobby.slots[3].aiDifficulty = 'normal';
                  lobby.slots[3].name = 'IA Rival 2';
                }
              } else if (preset === 'ffa3' || preset === 'ffa4') {
                lobby.mapId = 'crossroads_4p';
                lobby.slots[0].alliance = 1;
                lobby.slots[1].alliance = 2;
                lobby.slots[2].alliance = 3;
                lobby.slots[3].alliance = 4;
                if (!connected.has(3) && preset === 'ffa3') {
                  lobby.slots[3].controller = 'empty';
                  lobby.slots[3].name = 'Abierto (Jugador)';
                }
              }
            });
          };
        });

        this.menuRoot.querySelectorAll<HTMLButtonElement>('[data-kick-slot]').forEach((btn) => {
          btn.onclick = () => {
            this.callbacks.onKickOnlineGuest?.(Number(btn.dataset.kickSlot) as TeamId);
          };
        });

        this.menuRoot.querySelectorAll<HTMLSelectElement>('[data-onl-ctrl]').forEach((sel) => {
          sel.onchange = () => {
            const slotId = Number(sel.dataset.onlCtrl) as TeamId;
            const val = sel.value;
            this.callbacks.onUpdateOnlineLobby?.((lobby) => {
              const s = lobby.slots.find((p) => p.slot === slotId);
              if (!s || s.controller === 'human') return;
              if (val === 'empty') {
                s.controller = 'empty';
                s.name = 'Abierto (Jugador)';
              } else if (val.startsWith('ai:')) {
                s.controller = 'ai';
                s.aiDifficulty = val.slice(3) as Difficulty;
                s.name = `IA ${s.slot + 1}`;
              }
            });
          };
        });

        this.menuRoot.querySelectorAll<HTMLButtonElement>('[data-onl-color]').forEach((btn) => {
          btn.onclick = () => {
            if (btn.disabled) return;
            const slotId = Number(btn.dataset.onlColor) as TeamId;
            const lobby = this.onlineView.lobby;
            if (!lobby) return;
            const cur = lobby.slots.find((p) => p.slot === slotId);
            if (!cur) return;
            const curIdx = PLAYER_COLORS.findIndex((c) => c.id === cur.colorId);
            const nextColorId =
              PLAYER_COLORS[(curIdx + 1 + PLAYER_COLORS.length) % PLAYER_COLORS.length].id;
            if (slotId === this.onlineView.localSlot) {
              this.callbacks.onUpdateOnlineSelf?.({ colorId: nextColorId });
            } else {
              this.callbacks.onUpdateOnlineLobby?.((lb) => {
                const s = lb.slots.find((p) => p.slot === slotId);
                if (s) s.colorId = nextColorId;
              });
            }
          };
        });

        this.menuRoot.querySelectorAll<HTMLButtonElement>('[data-onl-fac]').forEach((btn) => {
          btn.onclick = () => {
            if (btn.disabled) return;
            const [idStr, fac] = btn.dataset.onlFac!.split(':');
            const slotId = Number(idStr) as TeamId;
            const faction = fac as FactionId;
            if (slotId === this.onlineView.localSlot) {
              this.callbacks.onUpdateOnlineSelf?.({ faction });
            } else {
              this.callbacks.onUpdateOnlineLobby?.((lb) => {
                const s = lb.slots.find((p) => p.slot === slotId);
                if (s) s.faction = faction;
              });
            }
          };
        });

        this.menuRoot.querySelectorAll<HTMLSelectElement>('[data-onl-alliance]').forEach((sel) => {
          sel.onchange = () => {
            const slotId = Number(sel.dataset.onlAlliance) as TeamId;
            const alliance = Number(sel.value) as AllianceId;
            if (slotId === this.onlineView.localSlot) {
              this.callbacks.onUpdateOnlineSelf?.({ alliance });
            } else {
              this.callbacks.onUpdateOnlineLobby?.((lb) => {
                const s = lb.slots.find((p) => p.slot === slotId);
                if (s) s.alliance = alliance;
              });
            }
          };
        });

        this.menuRoot.querySelectorAll<HTMLButtonElement>('[data-onl-map]').forEach((btn) => {
          btn.onclick = () => {
            if (btn.disabled) return;
            const mapId = btn.dataset.onlMap as MapId;
            this.callbacks.onUpdateOnlineLobby?.((lb) => {
              lb.mapId = mapId;
            });
          };
        });

        this.menuRoot.querySelectorAll<HTMLButtonElement>('[data-onl-mode]').forEach((btn) => {
          btn.onclick = () => {
            if (btn.disabled) return;
            const mode = btn.dataset.onlMode as GameMode;
            this.callbacks.onUpdateOnlineLobby?.((lb) => {
              lb.gameMode = mode;
            });
          };
        });

        this.menuRoot.querySelector<HTMLButtonElement>('#btn-onl-toggle-cohesion')?.addEventListener('click', () => {
          this.callbacks.onUpdateOnlineLobby?.((lb) => {
            lb.cohesionEnabled = !lb.cohesionEnabled;
          });
        });

        this.menuRoot.querySelector<HTMLButtonElement>('#btn-start-online')?.addEventListener('click', () => {
          this.onlineCopyHint = '';
          this.callbacks.onStartOnlineMatch?.();
        });
      }

      // Restore focus & selection range if user was typing in an online input
      if (
        focusedId &&
        (focusedId === 'online-nick-input' ||
          focusedId === 'online-join-input' ||
          focusedId === 'online-chat-input')
      ) {
        const el = this.menuRoot.querySelector<HTMLInputElement>(`#${focusedId}`);
        if (el && !el.disabled) {
          el.focus();
          if (selStart !== null && selEnd !== null) {
            try {
              el.setSelectionRange(selStart, selEnd);
            } catch {
              // ignore
            }
          }
        }
      }
    };

    this.menuRenderer = renderMenu;
    renderMenu();
  }

  mountBattleHUD(
    sim: GameSimulation,
    controller: RTSController,
    renderer: GameRenderer,
    audio: TacticalAudio,
    onlineMeta?: { isOnline: boolean; role: 'host' | 'guest' | null }
  ): void {
    this.menuRenderer = null;
    this.menuRoot.innerHTML = '';
    this.onlineModeActive = Boolean(onlineMeta?.isOnline);
    this.onlineRole = onlineMeta?.role ?? null;
    this.victoryShown = false;
    this.isPaused = false;
    this.toasts = [];
    this.expandedRosterBucket = null;
    this.lastBuckets = [];
    this.lastInspectorKey = '';
    this.lastRosterKey = '';
    this.lastCmdKey = '';
    this.lastToastKey = '';
    this.hoveredTip = '';
    this.activeSim = sim;
    this.activeController = controller;
    this.activeAudio = audio;

    const me = sim.localPlayerId;
    const myAlliance = sim.getAlliance(me);
    const playerFac = FACTIONS[sim.getTeamFaction(me)];
    const diffNames: Record<Difficulty, string> = { easy: 'FÁCIL', normal: 'NORMAL', hard: 'DIFÍCIL' };
    const vpPoints = sim.strategicPoints.filter((sp) => sp.kind === 'vp');

    const orderedAlliances = [...sim.activeAlliances].sort((a, b) => {
      if (a === myAlliance && b !== myAlliance) return -1;
      if (b === myAlliance && a !== myAlliance) return 1;
      return a - b;
    });

    const renderAlliancePips = (al: AllianceId) =>
      sim.activePlayerIds
        .filter((pid) => sim.getAlliance(pid) === al)
        .map((pid) => {
          const p = sim.players[pid];
          return `<span class="al-pip" style="background:${p.colorCss}" title="${p.name} (${FACTIONS[p.faction].name})"></span>`;
        })
        .join('');

    const allianceLabel = (al: AllianceId) => {
      const members = sim.activePlayerIds.filter((pid) => sim.getAlliance(pid) === al);
      if (members.length === 1) {
        const p = sim.players[members[0]];
        return `${p.id === me ? 'TÚ' : p.name.toUpperCase()} · ${FACTIONS[p.faction].name.toUpperCase()}`;
      }
      return al === myAlliance ? `TU EQUIPO (${al})` : `EQUIPO ${al}`;
    };

    const vpStripHtml = `
      <div class="vp-strip" id="hud-vp-strip">
        ${vpPoints
          .map(
            (sp) => `
          <button class="vp-diamond" data-sp="${sp.id}" title="${sp.name} — clic para centrar cámara">
            <span>${sp.id}</span>
          </button>`
          )
          .join('')}
      </div>`;

    let scoreBarHtml = '';
    if (orderedAlliances.length === 2) {
      const al0 = orderedAlliances[0];
      const al1 = orderedAlliances[1];
      const col0 = sim.players[sim.activePlayerIds.find((id) => sim.getAlliance(id) === al0) ?? me].colorCss;
      const col1 = sim.players[sim.activePlayerIds.find((id) => sim.getAlliance(id) === al1) ?? me].colorCss;
      scoreBarHtml = `
        <div class="score-bar" id="hud-score-bar">
          <div class="score-team ally">
            <span class="al-pips">${renderAlliancePips(al0)}</span>
            <span class="team-name">${allianceLabel(al0)}</span>
            <span class="team-score" id="hud-al-score-${al0}" style="color:${col0}">250</span>
          </div>
          ${vpStripHtml}
          <div class="score-team enemy">
            <span class="team-score" id="hud-al-score-${al1}" style="color:${col1}">250</span>
            <span class="team-name">${allianceLabel(al1)}</span>
            <span class="al-pips">${renderAlliancePips(al1)}</span>
          </div>
        </div>`;
    } else {
      scoreBarHtml = `
        <div class="score-bar multi-alliance" id="hud-score-bar">
          ${vpStripHtml}
          <div class="alliance-pills">
            ${orderedAlliances
              .map((al) => {
                const leadPid = sim.activePlayerIds.find((id) => sim.getAlliance(id) === al) ?? me;
                const leadCol = sim.players[leadPid].colorCss;
                const shortLabel = al === myAlliance ? 'TÚ' : `EQ ${al}`;
                return `
                  <div class="alliance-pill ${al === myAlliance ? 'mine' : ''}" id="hud-al-pill-${al}">
                    <span class="al-pips">${renderAlliancePips(al)}</span>
                    <span class="al-lbl">${shortLabel}</span>
                    <span class="team-score" id="hud-al-score-${al}" style="color:${leadCol}">250</span>
                  </div>`;
              })
              .join('')}
          </div>
        </div>`;
    }

    const miniW = 216;
    const miniH = Math.round(miniW * (sim.map.height / sim.map.width));
    const playerSummary = sim.activePlayerIds
      .map((pid) => `${sim.players[pid].name} (${FACTIONS[sim.players[pid].faction].name}, Eq.${sim.players[pid].alliance})`)
      .join(' · ');

    const cohesionStripHtml = sim.cohesionEnabled
      ? `<div class="cohesion-strip" id="hud-cohesion-strip">
          ${sim.activePlayerIds
            .map((pid) => {
              const p = sim.players[pid];
              return `
                <div class="coh-bar-card" id="hud-coh-card-${pid}">
                  <div class="coh-bar-head">
                    <span><span class="al-pip" style="background:${p.colorCss}"></span> ${pid === me ? 'TÚ' : escapeHtml(p.name)}</span>
                    <strong id="hud-coh-val-${pid}">100%</strong>
                  </div>
                  <div class="coh-bar-track">
                    <div class="coh-bar-thresh" title="Umbral crítico 30%"></div>
                    <div class="coh-bar-fill" id="hud-coh-fill-${pid}" style="width:100%;background:${p.colorCss}"></div>
                  </div>
                </div>`;
            })
            .join('')}
        </div>
        <div class="cohesion-banner hidden" id="hud-cohesion-banner"></div>`
      : '';

    this.hudRoot.innerHTML = `
      <div class="hud-top">
        <div class="toast-feed" id="hud-toasts"></div>

        <div class="top-center-stack">
          ${scoreBarHtml}
          ${cohesionStripHtml}
        </div>

        <div class="top-right-wrap">
          <button class="phosphorus-btn hidden" id="btn-phosphorus" title="Artillería de Fósforo Blanco [B] (25 Nácar Negro) — ¡Arrasa enemigos Y aliados!">
            <span>☢ FÓSFORO [B]</span>
            <strong id="hud-phos-meta">25N</strong>
          </button>
          <div class="xis-air-bar hidden" id="hud-air-bar">
            <button class="phosphorus-btn" id="btn-air-drop" title="Despliegue VTOL [Z] — Seleccioná hasta ${AIR_CONFIG.drop.capacity} escuadras junto al Módulo y soltalas en cualquier punto del mapa. El VTOL es vulnerable al soltar.">
              <span>✈ VTOL [Z]</span><strong id="hud-air-drop-meta">${AIR_CONFIG.drop.costReq}R</strong>
            </button>
            <button class="phosphorus-btn" id="btn-air-uav" title="UAV blindado aerotransportado [X] — Un VTOL de apoyo suelta 1 UAV blindado de ruedas con autocañón (requiere F2).">
              <span>⛶ UAV [X]</span><strong id="hud-air-uav-meta">${AIR_CONFIG.uav.costReq}R</strong>
            </button>
            <button class="phosphorus-btn" id="btn-air-kami" title="Dron suicida [K] — Munición merodeadora: daño devastador a vehículos, búnkeres e infantería (requiere F2). Shift = lanzar varios.">
              <span>✸ DRON [K]</span><strong id="hud-air-kami-meta">${AIR_CONFIG.kamikaze.costReq}R</strong>
            </button>
            <button class="phosphorus-btn" id="btn-air-cas" title="Ataque CAS [V] — Pasada de cañones rotativos y misiles guiados (requiere el Ala CAS en el Arsenal F4).">
              <span>⚔ CAS [V]</span><strong id="hud-air-cas-meta">${AIR_CONFIG.cas.costNacar}N</strong>
            </button>
            <button class="phosphorus-btn" id="btn-air-ext" title="Extracción rápida [C] — La Guardia Humana seleccionada pide un VTOL que la retira al Módulo de Aterrizaje.">
              <span>⇪ EXTRAER [C]</span><strong id="hud-air-ext-meta">${AIR_CONFIG.extract.costReq}R</strong>
            </button>
          </div>
          <div class="top-right-controls">
            <span class="net-badge hidden" id="hud-net-badge">P2P</span>
            <span class="match-clock" id="hud-clock">00:00</span>
            <span class="mode-badge">${sim.gameMode === 'skirmish_vp' ? 'ESCARAMUZA' : 'EXTERMINIO'} · ${diffNames[sim.difficulty]}</span>
            <button class="icon-btn" id="btn-mute" title="Silenciar / activar audio">SFX</button>
            <button class="icon-btn" id="btn-pause" title="Pausa / Menú (Esc)">☰</button>
          </div>
        </div>
      </div>

      <!-- RIGHT EDGE MERGED ARMY ROSTER SHIELDS (1..9 + UNBOUND) -->
      <div class="roster-column" id="hud-roster"></div>

      <!-- BOTTOM-LEFT CoH CLUSTER -->
      <div class="coh-bottom-left">
        <div class="coh-minimap-box">
          <canvas id="minimap-canvas" width="${miniW}" height="${miniH}"></canvas>
          <div class="minimap-hint">Izq: cámara · Der: atacar-mov · ★ VP · ◆ Nácar</div>
        </div>

        <div class="coh-res-col">
          <div class="coh-res-row req" title="Requisa: mano de obra e infantería">
            <div class="coh-res-top"><span class="coh-res-tag">REQ</span><span class="coh-res-inc" id="hud-req-inc">+130</span></div>
            <span class="coh-res-num" id="hud-req">${ECONOMY_CONFIG.startingReq}</span>
          </div>
          <div class="coh-res-row alloy" title="Aleación: acero / quitina para edificios, mejoras y blindados">
            <div class="coh-res-top"><span class="coh-res-tag">ALE</span><span class="coh-res-inc" id="hud-alloy-inc">+36</span></div>
            <span class="coh-res-num" id="hud-alloy">${ECONOMY_CONFIG.startingAlloy}</span>
          </div>
          <div class="coh-res-row nacar" title="Nácar Negro: combustible abisal para Taller F3, vehículos y Arsenal">
            <div class="coh-res-top"><span class="coh-res-tag">NÁC</span><span class="coh-res-inc" id="hud-nacar-inc">+18</span></div>
            <span class="coh-res-num" id="hud-nacar">${ECONOMY_CONFIG.startingNacar}</span>
          </div>
          <div class="coh-res-row pop" title="Población ocupada / límite máximo">
            <div class="coh-res-top"><span class="coh-res-tag">POB</span></div>
            <span class="coh-res-num" id="hud-pop">7/55</span>
          </div>
        </div>

        <div class="coh-portrait-panel" id="hud-inspector"></div>
      </div>

      <!-- BOTTOM-RIGHT CoH COMMAND MATRIX (ESC / F1 / F2 / F3 / F4) -->
      <div class="coh-command-box">
        <div class="coh-cmd-tabs tabs-5">
          <button class="coh-tab active" id="tab-unit" title="Acciones de la escuadra seleccionada">
            <span>ESC</span>
          </button>
          <button class="coh-tab" id="tab-f1" title="Cuartel General [F1]">
            <span>F1</span>
            <span class="tab-qbadge" id="hud-f1-q"></span>
          </button>
          <button class="coh-tab" id="tab-f2" title="${getBuildingDef(playerFac.id, 'tier2').name} [F2]">
            <span>F2</span>
            <span class="tab-qbadge" id="hud-f2-q"></span>
          </button>
          <button class="coh-tab" id="tab-f3" title="${getBuildingDef(playerFac.id, 'tier3').name} [F3]">
            <span>F3</span>
            <span class="tab-qbadge" id="hud-f3-q"></span>
          </button>
          <button class="coh-tab" id="tab-f4" title="${getBuildingDef(playerFac.id, 'arsenal').name} [F4]">
            <span>F4</span>
            <span class="tab-qbadge" id="hud-f4-q"></span>
          </button>
        </div>
        <div class="coh-cmd-grid" id="hud-cmd-grid"></div>
        <div class="coh-cmd-tip" id="hud-cmd-tip">Seleccioná una escuadra o presioná F1–F4 para gestionar edificios.</div>
      </div>

      <div class="modal-overlay hidden" id="hud-pause-modal">
        <div class="modal-box">
          <h2>${this.onlineModeActive ? 'MENÚ DE PARTIDA (ONLINE)' : 'PARTIDA EN PAUSA'}</h2>
          <p class="modal-sub">Mapa: ${sim.map.name} · ${sim.activePlayerIds.length}J (${orderedAlliances.length} equipos)<br/>${escapeHtml(playerSummary)}${this.onlineModeActive ? '<br/><strong style="color:#ffe08a">En partida online el combate continúa en vivo.</strong>' : ''}</p>
          <div class="modal-actions">
            <button class="start-btn" id="btn-resume">REANUDAR</button>
            ${this.onlineModeActive ? '' : '<button class="secondary-btn" id="btn-restart">REINICIAR</button>'}
            <button class="secondary-btn" id="btn-to-menu">${this.onlineModeActive ? 'ABANDONAR PARTIDA' : 'MENÚ PRINCIPAL'}</button>
          </div>
        </div>
      </div>

      <div class="modal-overlay hidden" id="hud-victory-modal"></div>
    `;

    this.els = {
      req: this.hudRoot.querySelector('#hud-req'),
      reqInc: this.hudRoot.querySelector('#hud-req-inc'),
      alloy: this.hudRoot.querySelector('#hud-alloy'),
      alloyInc: this.hudRoot.querySelector('#hud-alloy-inc'),
      nacar: this.hudRoot.querySelector('#hud-nacar'),
      nacarInc: this.hudRoot.querySelector('#hud-nacar-inc'),
      pop: this.hudRoot.querySelector('#hud-pop'),
      netBadge: this.hudRoot.querySelector('#hud-net-badge'),
      clock: this.hudRoot.querySelector('#hud-clock'),
      phosBtn: this.hudRoot.querySelector('#btn-phosphorus'),
      phosMeta: this.hudRoot.querySelector('#hud-phos-meta'),
      airBar: this.hudRoot.querySelector('#hud-air-bar'),
      airDrop: this.hudRoot.querySelector('#btn-air-drop'),
      airDropMeta: this.hudRoot.querySelector('#hud-air-drop-meta'),
      airUav: this.hudRoot.querySelector('#btn-air-uav'),
      airUavMeta: this.hudRoot.querySelector('#hud-air-uav-meta'),
      airKami: this.hudRoot.querySelector('#btn-air-kami'),
      airKamiMeta: this.hudRoot.querySelector('#hud-air-kami-meta'),
      airCas: this.hudRoot.querySelector('#btn-air-cas'),
      airCasMeta: this.hudRoot.querySelector('#hud-air-cas-meta'),
      airExt: this.hudRoot.querySelector('#btn-air-ext'),
      airExtMeta: this.hudRoot.querySelector('#hud-air-ext-meta'),
      inspector: this.hudRoot.querySelector('#hud-inspector'),
      roster: this.hudRoot.querySelector('#hud-roster'),
      cmdGrid: this.hudRoot.querySelector('#hud-cmd-grid'),
      cmdTip: this.hudRoot.querySelector('#hud-cmd-tip'),
      tabUnit: this.hudRoot.querySelector('#tab-unit'),
      tabF1: this.hudRoot.querySelector('#tab-f1'),
      tabF2: this.hudRoot.querySelector('#tab-f2'),
      tabF3: this.hudRoot.querySelector('#tab-f3'),
      tabF4: this.hudRoot.querySelector('#tab-f4'),
      f1Q: this.hudRoot.querySelector('#hud-f1-q'),
      f2Q: this.hudRoot.querySelector('#hud-f2-q'),
      f3Q: this.hudRoot.querySelector('#hud-f3-q'),
      f4Q: this.hudRoot.querySelector('#hud-f4-q'),
      toasts: this.hudRoot.querySelector('#hud-toasts'),
      cohesionBanner: this.hudRoot.querySelector('#hud-cohesion-banner'),
      pauseModal: this.hudRoot.querySelector('#hud-pause-modal'),
      victoryModal: this.hudRoot.querySelector('#hud-victory-modal'),
    };

    // Strategic point camera jump
    this.hudRoot.querySelectorAll<HTMLButtonElement>('[data-sp]').forEach((btn) => {
      btn.onclick = () => {
        const sp = sim.strategicPoints.find((p) => p.id === btn.dataset.sp);
        if (sp) controller.focusPosition(sp.pos);
      };
    });

    // Global Vesp White Phosphorus button
    this.els.phosBtn?.addEventListener('click', () => controller.enterPhosphorusMode());

    // Xiscar air support buttons
    this.els.airDrop?.addEventListener('click', () => controller.enterVtolDropMode());
    this.els.airUav?.addEventListener('click', () => controller.enterUavDropMode());
    this.els.airKami?.addEventListener('click', () => controller.enterKamikazeMode());
    this.els.airCas?.addEventListener('click', () => controller.enterCasMode());
    this.els.airExt?.addEventListener('click', () => controller.issueExtraction());

    // Command box tabs
    this.els.tabUnit?.addEventListener('click', () => {
      if (controller.getSelectedSquads().length === 0) {
        const first = sim.squads.find((s) => s.team === me && s.embarkedInSquadId === null);
        if (first) controller.selectOnlySquad(first.id, false);
      } else {
        controller.selectedBuildingId = null;
      }
    });
    this.els.tabF1?.addEventListener('click', () => controller.selectBuildingByKind('hq', false));
    this.els.tabF2?.addEventListener('click', () => controller.selectBuildingByKind('tier2', false));
    this.els.tabF3?.addEventListener('click', () => controller.selectBuildingByKind('tier3', false));
    this.els.tabF4?.addEventListener('click', () => controller.selectBuildingByKind('arsenal', false));

    // Delegated clicks: Right-edge MERGED Army Roster shields + breakdown flyout
    this.els.roster?.addEventListener('click', (e) => {
      const sqBtn = (e.target as HTMLElement).closest<HTMLElement>('[data-roster-sq]');
      if (sqBtn && this.activeController) {
        this.activeController.toggleSquadFromRoster(Number(sqBtn.dataset.rosterSq), e.shiftKey, false);
        return;
      }
      const bucketBtn = (e.target as HTMLElement).closest<HTMLElement>('[data-roster-bucket]');
      if (bucketBtn && this.activeController) {
        const bKey = bucketBtn.dataset.rosterBucket!;
        const bucket = this.lastBuckets.find((b) => b.key === bKey);
        if (!bucket) return;

        this.expandedRosterBucket = this.expandedRosterBucket === bKey ? null : bKey;
        this.lastRosterKey = '';
        this.activeController.selectSquadGroup(bucket.squads.map((s) => s.id), false);
      }
    });

    this.els.roster?.addEventListener('dblclick', (e) => {
      const sqBtn = (e.target as HTMLElement).closest<HTMLElement>('[data-roster-sq]');
      if (sqBtn && this.activeController) {
        this.activeController.selectOnlySquad(Number(sqBtn.dataset.rosterSq), true);
        return;
      }
      const bucketBtn = (e.target as HTMLElement).closest<HTMLElement>('[data-roster-bucket]');
      if (bucketBtn && this.activeController) {
        const bucket = this.lastBuckets.find((b) => b.key === bucketBtn.dataset.rosterBucket);
        if (bucket && bucket.squads.length > 0) {
          this.activeController.selectSquadGroup(bucket.squads.map((s) => s.id), true);
        }
      }
    });

    renderer.renderer.domElement.addEventListener('mousedown', () => {
      if (this.expandedRosterBucket !== null) {
        this.expandedRosterBucket = null;
        this.lastRosterKey = '';
      }
    });

    // Delegated clicks: Inspector
    this.els.inspector?.addEventListener('click', (e) => {
      const target = (e.target as HTMLElement).closest<HTMLElement>('[data-pick-sq], [data-cancel-q]');
      if (!target || !this.activeSim || !this.activeController) return;
      if (target.dataset.pickSq) {
        this.activeController.selectOnlySquad(Number(target.dataset.pickSq));
      } else if (target.dataset.cancelQ) {
        const bldgId = target.dataset.bldgId ? Number(target.dataset.bldgId) : undefined;
        this.dispatchCmd({
          type: 'cancel_production',
          team: this.activeSim.localPlayerId,
          buildingId: bldgId,
          queueIndex: Number(target.dataset.cancelQ),
        });
      }
    });

    // Delegated clicks & hover tips: Command / Build / Production / Arsenal Grid
    this.els.cmdGrid?.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(
        '[data-action], [data-train], [data-cancel-q], [data-build], [data-upgrade], [data-equip-wep]'
      );
      if (!btn || btn.disabled || !this.activeSim || !this.activeController || !this.activeAudio) return;
      this.activeAudio.unlock();

      if (btn.dataset.action) {
        switch (btn.dataset.action) {
          case 'stop':
            this.activeController.issueStop();
            break;
          case 'attack_move':
            this.activeController.enterAttackMoveMode();
            break;
          case 'melee_charge':
            this.activeController.enterMeleeChargeMode();
            break;
          case 'retreat':
            this.activeController.issueRetreat();
            break;
          case 'reinforce':
            this.activeController.issueReinforce();
            break;
          case 'disembark':
            this.activeController.issueDisembark();
            break;
          case 'ability':
            this.activeController.triggerAbilityForSelection();
            break;
          case 'build_wire':
            this.activeController.enterBuildWireMode();
            break;
          case 'cut_wire':
            this.activeController.enterCutWireMode();
            break;
        }
      } else if (btn.dataset.build) {
        this.activeController.enterBuildStructureMode(btn.dataset.build as BuildingKind);
      } else if (btn.dataset.train) {
        const bldgId = btn.dataset.bldgId ? Number(btn.dataset.bldgId) : undefined;
        const res = this.dispatchCmd({
          type: 'train_unit',
          team: this.activeSim.localPlayerId,
          buildingId: bldgId,
          unitDefId: btn.dataset.train,
        });
        if (!res.ok && res.reason) {
          this.pushToast(res.reason, 'warning');
        } else {
          this.activeAudio.playClick(620);
        }
      } else if (btn.dataset.upgrade) {
        const res = this.dispatchCmd({
          type: 'research_upgrade',
          team: this.activeSim.localPlayerId,
          upgradeId: btn.dataset.upgrade as UpgradeId,
        });
        if (!res.ok && res.reason) {
          this.pushToast(res.reason, 'warning');
        } else {
          this.activeAudio.playClick(680);
        }
      } else if (btn.dataset.equipWep) {
        const weaponId = btn.dataset.equipWep as SquadWeaponId;
        const wDef = getSquadWeaponDef(weaponId);
        const candidates = this.activeController
          .getSelectedSquads()
          .filter((s) => wDef.unitIds.includes(s.defId) && s.equippedWeapon !== weaponId);
        let anyOk = false;
        let lastReason = '';
        for (const sq of candidates) {
          const res = this.dispatchCmd({
            type: 'equip_squad_weapon',
            team: this.activeSim.localPlayerId,
            squadId: sq.id,
            weaponId,
          });
          if (res.ok) anyOk = true;
          else if (res.reason) lastReason = res.reason;
        }
        if (anyOk) {
          this.activeAudio.playClick(700);
        } else if (lastReason) {
          this.pushToast(lastReason, 'warning');
        }
      } else if (btn.dataset.cancelQ) {
        const bldgId = btn.dataset.bldgId ? Number(btn.dataset.bldgId) : undefined;
        this.dispatchCmd({
          type: 'cancel_production',
          team: this.activeSim.localPlayerId,
          buildingId: bldgId,
          queueIndex: Number(btn.dataset.cancelQ),
        });
      }
    });

    this.els.cmdGrid?.addEventListener('mouseover', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-tip]');
      this.hoveredTip = btn?.dataset.tip ?? '';
    });
    this.els.cmdGrid?.addEventListener('mouseleave', () => {
      this.hoveredTip = '';
    });

    // Delegated clicks: Toasts
    this.els.toasts?.addEventListener('click', (e) => {
      const node = (e.target as HTMLElement).closest<HTMLElement>('[data-toast-id]');
      if (!node || !this.activeController) return;
      const item = this.toasts.find((t) => t.id === Number(node.dataset.toastId));
      if (item?.pos) this.activeController.focusPosition(item.pos);
    });

    const muteBtn = this.hudRoot.querySelector<HTMLButtonElement>('#btn-mute')!;
    muteBtn.onclick = () => {
      const muted = audio.toggleMute();
      muteBtn.textContent = muted ? 'OFF' : 'SFX';
      muteBtn.classList.toggle('muted-btn', muted);
    };

    this.hudRoot.querySelector<HTMLButtonElement>('#btn-pause')!.onclick = () =>
      this.callbacks.onTogglePause();
    this.hudRoot.querySelector<HTMLButtonElement>('#btn-resume')!.onclick = () =>
      this.callbacks.onTogglePause();
    const restartBtn = this.hudRoot.querySelector<HTMLButtonElement>('#btn-restart');
    if (restartBtn) {
      restartBtn.onclick = () => this.callbacks.onStartMatch(sim.config);
    }
    this.hudRoot.querySelector<HTMLButtonElement>('#btn-to-menu')!.onclick = () =>
      this.callbacks.onReturnToMenu();

    // Interactive Minimap
    this.minimapCanvas = this.hudRoot.querySelector<HTMLCanvasElement>('#minimap-canvas');
    this.minimapCtx = this.minimapCanvas?.getContext('2d') ?? null;
    if (this.minimapCanvas) {
      let draggingMini = false;
      const toWorld = (ev: MouseEvent): Vec2 => {
        const rect = this.minimapCanvas!.getBoundingClientRect();
        const nx = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
        const nz = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
        return { x: nx * sim.map.width, z: nz * sim.map.height };
      };
      this.minimapCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
      this.minimapCanvas.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        if (e.button === 0) {
          draggingMini = true;
          controller.focusPosition(toWorld(e));
        } else if (e.button === 2) {
          controller.issueMinimapRightClick(toWorld(e));
        }
      });
      window.addEventListener('mousemove', (e) => {
        if (draggingMini) controller.focusPosition(toWorld(e));
      });
      window.addEventListener('mouseup', () => {
        draggingMini = false;
      });
    }
  }

  setPaused(paused: boolean): void {
    this.isPaused = paused;
    this.els.pauseModal?.classList.toggle('hidden', !paused);
  }

  updateNetworkBadge(opts: {
    isOnline: boolean;
    role: 'host' | 'guest' | null;
    pingMs: number;
    waitingForPeers: boolean;
    desynced: boolean;
  }): void {
    const el = this.els.netBadge;
    if (!el) return;
    if (!opts.isOnline) {
      el.classList.add('hidden');
      return;
    }
    el.classList.remove('hidden', 'ok', 'wait', 'desync');
    if (opts.desynced) {
      el.classList.add('desync');
      el.textContent = 'DESYNC';
    } else if (opts.waitingForPeers) {
      el.classList.add('wait');
      el.textContent = 'ESPERANDO RED...';
    } else {
      el.classList.add('ok');
      el.textContent = opts.role === 'host' ? 'HOST P2P' : `P2P · ${opts.pingMs || '--'}ms`;
    }
  }

  showCohesionBanner(text: string, isMine: boolean): void {
    this.cohesionBannerText = text;
    this.cohesionBannerMine = isMine;
    this.cohesionBannerUntil = performance.now() + 4200;
  }

  pushToast(message: string, severity: 'info' | 'warning' | 'danger' = 'info', pos?: Vec2): void {
    const now = performance.now();
    this.toasts.unshift({
      id: this.nextToastId++,
      message,
      severity,
      pos,
      expiresAt: now + 4500,
    });
    if (this.toasts.length > 4) this.toasts.pop();
  }

  update(sim: GameSimulation, controller: RTSController, renderer: GameRenderer): void {
    if (!this.els.req) return;
    const me = sim.localPlayerId;

    const r0 = sim.resources[me];
    this.els.req.textContent = String(Math.floor(r0.req));
    this.els.reqInc!.textContent = `+${Math.round(r0.reqIncomePerMin)}`;
    this.els.alloy!.textContent = String(Math.floor(r0.alloy));
    this.els.alloyInc!.textContent = `+${Math.round(r0.alloyIncomePerMin)}`;
    this.els.nacar!.textContent = String(Math.floor(r0.nacar));
    this.els.nacarInc!.textContent = `+${Math.round(r0.nacarIncomePerMin)}`;
    this.els.pop!.textContent = `${r0.popUsed}/${r0.popMax}`;

    // Vesp global White Phosphorus strike button
    const hasPhos = sim.getTeamFaction(me) === 'vesp' && sim.hasUpgrade(me, 'vesp_white_phosphorus');
    if (this.els.phosBtn && this.els.phosMeta) {
      this.els.phosBtn.classList.toggle('hidden', !hasPhos);
      if (hasPhos) {
        const cd = Math.ceil(r0.phosphorusCooldown);
        const ready = cd <= 0 && r0.nacar >= ECONOMY_CONFIG.phosphorusCostNacar;
        this.els.phosBtn.classList.toggle('ready', ready);
        this.els.phosBtn.classList.toggle('targeting', controller.targetMode.kind === 'phosphorus');
        this.els.phosMeta.textContent = cd > 0 ? `${cd}s` : `${ECONOMY_CONFIG.phosphorusCostNacar}N`;
      }
    }

    // Xiscar air support bar (VTOL drop / UAV / kamikaze / CAS / extraction)
    const isXis = sim.getTeamFaction(me) === 'xiscars';
    if (this.els.airBar) {
      this.els.airBar.classList.toggle('hidden', !isXis);
      if (isXis) {
        const hasT2 = Boolean(sim.getBuildingByKind(me, 'tier2', true));
        const hasCas = sim.hasUpgrade(me, 'xis_cas_wing');
        const tmk = controller.targetMode.kind;
        const setBtn = (
          btn: HTMLElement | null,
          meta: HTMLElement | null,
          cd: number,
          cost: string,
          afford: boolean,
          unlocked: boolean,
          targeting: boolean,
          lockLabel: string
        ) => {
          if (!btn || !meta) return;
          const c = Math.ceil(cd);
          btn.classList.toggle('ready', unlocked && c <= 0 && afford);
          btn.classList.toggle('targeting', targeting);
          btn.classList.toggle('locked', !unlocked);
          meta.textContent = !unlocked ? lockLabel : c > 0 ? `${c}s` : cost;
        };
        setBtn(this.els.airDrop, this.els.airDropMeta, r0.vtolCooldown, `${AIR_CONFIG.drop.costReq}R`,
          r0.req >= AIR_CONFIG.drop.costReq, true, tmk === 'vtol_drop', '');
        setBtn(this.els.airUav, this.els.airUavMeta, r0.uavCooldown, `${AIR_CONFIG.uav.costReq}R`,
          r0.req >= AIR_CONFIG.uav.costReq && r0.alloy >= AIR_CONFIG.uav.costAlloy, hasT2, tmk === 'uav_drop', 'F2');
        setBtn(this.els.airKami, this.els.airKamiMeta, r0.kamikazeCooldown, `${AIR_CONFIG.kamikaze.costReq}R`,
          r0.req >= AIR_CONFIG.kamikaze.costReq && r0.alloy >= AIR_CONFIG.kamikaze.costAlloy, hasT2, tmk === 'kamikaze', 'F2');
        setBtn(this.els.airCas, this.els.airCasMeta, r0.casCooldown, `${AIR_CONFIG.cas.costNacar}N`,
          r0.nacar >= AIR_CONFIG.cas.costNacar, hasCas, tmk === 'cas', 'F4');
        const guardSel = controller.getSelectedSquads().some((s) => getUnitDef(s.defId).canRequestExtraction);
        const hasDownedMedevac = sim.downedUnits.some(
          (d) => d.team === me && d.carrierSquadId === null && d.vtolExtractingAirId === null
        );
        setBtn(
          this.els.airExt,
          this.els.airExtMeta,
          r0.vtolCooldown,
          `${AIR_CONFIG.extract.costReq}R`,
          r0.req >= AIR_CONFIG.extract.costReq && r0.alloy >= AIR_CONFIG.extract.costAlloy,
          guardSel || hasDownedMedevac,
          false,
          'Guardia'
        );
      }
    }

    // Army Cohesion top strip + floating impact banner
    if (sim.cohesionEnabled) {
      for (const pid of sim.activePlayerIds) {
        const val = Math.max(0, Math.round(sim.resources[pid].cohesion));
        const valEl = this.hudRoot.querySelector<HTMLElement>(`#hud-coh-val-${pid}`);
        const fillEl = this.hudRoot.querySelector<HTMLElement>(`#hud-coh-fill-${pid}`);
        const cardEl = this.hudRoot.querySelector<HTMLElement>(`#hud-coh-card-${pid}`);
        if (valEl) valEl.textContent = `${val}%`;
        if (fillEl) fillEl.style.width = `${val}%`;
        if (cardEl) {
          cardEl.classList.toggle('critical', val > 0 && val < 30);
          cardEl.classList.toggle('collapsed', val <= 0);
        }
      }
      if (this.els.cohesionBanner) {
        const show = performance.now() < this.cohesionBannerUntil && this.cohesionBannerText.length > 0;
        this.els.cohesionBanner.classList.toggle('hidden', !show);
        if (show) {
          this.els.cohesionBanner.textContent = this.cohesionBannerText;
          this.els.cohesionBanner.classList.toggle('mine', this.cohesionBannerMine);
        }
      }
    }

    // Dynamic Multi-Alliance Scores (VP drain or combined HQ HP%)
    const vpPoints = sim.strategicPoints.filter((s) => s.kind === 'vp');
    const surviving = new Set(sim.getSurvivingAlliances());

    let leadAl: AllianceId | null = null;
    if (sim.gameMode === 'skirmish_vp') {
      const vpCounts = new Map<AllianceId, number>();
      for (const al of surviving) vpCounts.set(al, 0);
      for (const sp of vpPoints) {
        if (sp.owner === null) continue;
        const al = sim.getAlliance(sp.owner);
        if (vpCounts.has(al)) vpCounts.set(al, (vpCounts.get(al) ?? 0) + 1);
      }
      let maxVps = -1;
      let tie = false;
      for (const [al, cnt] of vpCounts) {
        if (cnt > maxVps) {
          maxVps = cnt;
          leadAl = al;
          tie = false;
        } else if (cnt === maxVps) {
          tie = true;
        }
      }
      if (tie || maxVps < 2) leadAl = null;
    }

    for (const al of sim.activeAlliances) {
      const scoreEl = this.hudRoot.querySelector<HTMLElement>(`#hud-al-score-${al}`);
      const pillEl = this.hudRoot.querySelector<HTMLElement>(`#hud-al-pill-${al}`);
      const aliveAl = surviving.has(al);
      pillEl?.classList.toggle('eliminated', !aliveAl);

      if (scoreEl) {
        if (sim.gameMode === 'skirmish_vp') {
          scoreEl.textContent = String(Math.ceil(sim.allianceVp[al]));
          const isDraining = aliveAl && leadAl !== null && leadAl !== al;
          scoreEl.classList.toggle('draining', isDraining);
        } else {
          let hpNow = 0;
          let hpMax = 0;
          for (const pid of sim.activePlayerIds) {
            if (sim.getAlliance(pid) !== al) continue;
            const hq = sim.getHQ(pid);
            if (hq) {
              hpNow += Math.max(0, hq.hp);
              hpMax += hq.maxHp;
            }
          }
          scoreEl.textContent = hpMax > 0 ? `${Math.ceil((hpNow / hpMax) * 100)}%` : '0%';
          scoreEl.classList.remove('draining');
        }
      }
    }

    for (const sp of vpPoints) {
      const btn = this.hudRoot.querySelector<HTMLElement>(`[data-sp="${sp.id}"]`);
      if (btn) {
        if (sp.contested) {
          btn.style.borderColor = '#f2be47';
          btn.style.backgroundColor = 'rgba(242, 190, 71, 0.28)';
          btn.style.color = '#ffe8a3';
        } else if (sp.owner !== null) {
          const css = sim.getPlayerColorCss(sp.owner);
          btn.style.borderColor = css;
          btn.style.backgroundColor = `${css}38`;
          btn.style.color = '#ffffff';
        } else {
          btn.style.borderColor = '#93a3b8';
          btn.style.backgroundColor = 'rgba(255, 255, 255, 0.06)';
          btn.style.color = '#edf2f7';
        }
      }
    }

    const mins = Math.floor(sim.time / 60);
    const secs = Math.floor(sim.time % 60);
    this.els.clock!.textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

    // Building tab statuses & queue badges
    const bF1 = sim.getBuildingByKind(me, 'hq', false);
    const bF2 = sim.getBuildingByKind(me, 'tier2', false);
    const bF3 = sim.getBuildingByKind(me, 'tier3', false);
    const bF4 = sim.getBuildingByKind(me, 'arsenal', false);

    this.updateTabBadge(this.els.tabF1, this.els.f1Q, bF1, bF1?.queue.length ?? 0);
    this.updateTabBadge(this.els.tabF2, this.els.f2Q, bF2, bF2?.queue.length ?? 0);
    this.updateTabBadge(this.els.tabF3, this.els.f3Q, bF3, bF3?.queue.length ?? 0);
    this.updateTabBadge(this.els.tabF4, this.els.f4Q, bF4, bF4?.researchQueue.length ?? 0);

    const selected = controller.getSelectedSquads();
    const selBldg = controller.getSelectedBuilding();
    const groupMap = controller.getSquadGroupMap();

    this.renderArmyRoster(sim, controller.selectedSquadIds, groupMap);
    this.renderInspector(sim, selected, selBldg, groupMap);
    this.renderCommandBox(sim, selected, selBldg, controller);
    this.renderToasts();
    this.renderMinimap(sim, renderer);

    if (sim.winner !== null && !this.victoryShown) {
      this.victoryShown = true;
      this.showVictoryModal(sim);
    }
  }

  private updateTabBadge(
    tabEl: HTMLElement | null,
    badgeEl: HTMLElement | null,
    bldg: BuildingState | undefined,
    qCount: number
  ): void {
    if (!tabEl || !badgeEl) return;
    tabEl.classList.toggle('unbuilt', !bldg);
    tabEl.classList.toggle('building', Boolean(bldg && !bldg.built));
    badgeEl.textContent = qCount > 0 ? String(qCount) : '';
    badgeEl.style.display = qCount > 0 ? 'flex' : 'none';
  }

  private renderArmyRoster(
    sim: GameSimulation,
    selectedIds: Set<number>,
    groupMap: Map<number, number>
  ): void {
    const el = this.els.roster;
    if (!el) return;

    const me = sim.localPlayerId;
    const mySquads = sim.squads.filter(
      (s) => s.team === me && s.embarkedInSquadId === null && s.soldiers.some((m) => m.alive)
    );

    const buckets: RosterBucket[] = [];
    for (let g = 1; g <= 9; g++) {
      const members = mySquads.filter((sq) => groupMap.get(sq.id) === g);
      if (members.length > 0) {
        buckets.push({ key: String(g), groupNum: g, label: `GRUPO ${g}`, squads: members });
      }
    }
    const unbound = mySquads.filter((sq) => !groupMap.has(sq.id));
    if (unbound.length > 0) {
      buckets.push({ key: 'unbound', groupNum: null, label: 'SIN GRUPO', squads: unbound });
    }
    this.lastBuckets = buckets;

    if (this.expandedRosterBucket && !buckets.some((b) => b.key === this.expandedRosterBucket)) {
      this.expandedRosterBucket = null;
    }

    const key =
      `exp:${this.expandedRosterBucket ?? ''}|` +
      buckets
        .map((b) =>
          `${b.key}[${b.squads
            .map((sq) => {
              const alive = sq.soldiers.filter((m) => m.alive).length;
              const hp = Math.round(sq.soldiers.reduce((a, m) => a + (m.alive ? m.hp : 0), 0) / 15);
              return `${sq.id}:${alive}/${sq.soldiers.length}:${hp}:${selectedIds.has(sq.id) ? 1 : 0}:${sq.isRetreating ? 'R' : sq.moraleState[0]}:${sq.coverLevel[0]}`;
            })
            .join(',')}]`
        )
        .join('|');
    if (key === this.lastRosterKey) return;
    this.lastRosterKey = key;

    el.innerHTML = buckets
      .map((bucket) => {
        const count = bucket.squads.length;
        const isExpanded = this.expandedRosterBucket === bucket.key;
        const anySelected = bucket.squads.some((sq) => selectedIds.has(sq.id));
        const anyRetreating = bucket.squads.some((sq) => sq.isRetreating);
        const anyFervor = bucket.squads.some((sq) => sq.moraleState === 'fervor');
        const anyUnderFire = bucket.squads.some((sq) => sim.time - sq.lastDamagedTime < 2.5);

        let totalHpNow = 0;
        let totalHpMax = 0;
        let minMoralePct = 100;
        let bestCover: 'none' | 'light' | 'heavy' = 'none';
        for (const sq of bucket.squads) {
          totalHpMax += sq.soldiers.reduce((a, m) => a + m.maxHp, 0);
          totalHpNow += sq.soldiers.reduce((a, m) => a + (m.alive ? m.hp : 0), 0);
          minMoralePct = Math.min(minMoralePct, (sq.morale / sq.moraleMax) * 100);
          if (sq.coverLevel === 'heavy') bestCover = 'heavy';
          else if (sq.coverLevel === 'light' && bestCover === 'none') bestCover = 'light';
        }
        const hpPct = totalHpMax > 0 ? (totalHpNow / totalHpMax) * 100 : 0;

        const singleSq = count === 1 ? bucket.squads[0] : null;
        const iconHtml = singleSq ? unitRoleIcon(singleSq.defId) : ICONS.groupStack;
        const countLabel = singleSq
          ? `${singleSq.soldiers.filter((m) => m.alive).length}/${singleSq.soldiers.length}`
          : `×${count}`;

        let flyoutHtml = '';
        if (isExpanded) {
          const cards = bucket.squads
            .map((sq) => {
              const def = getUnitDef(sq.defId);
              const living = sq.soldiers.filter((m) => m.alive);
              const sqMaxHp = Math.max(1, sq.soldiers.reduce((a, m) => a + m.maxHp, 0));
              const sqHpPct = (living.reduce((a, m) => a + m.hp, 0) / sqMaxHp) * 100;
              const sqMoralePct = (sq.morale / sq.moraleMax) * 100;
              const sel = selectedIds.has(sq.id);
              const vetStr = sq.vetLevel > 0 ? `<span class="fs-vet">${'★'.repeat(sq.vetLevel)}</span>` : '';
              return `
                <button class="flyout-sq ${sel ? 'selected' : ''} ${sq.isRetreating ? 'retreating' : ''}" data-roster-sq="${sq.id}" title="${def.name} — Clic: seleccionar · Doble clic: enfocar">
                  <div class="fs-top">
                    <span class="fs-ic">${unitRoleIcon(sq.defId)}</span>
                    <span class="fs-name">${def.shortName}${vetStr}</span>
                    ${sq.coverLevel !== 'none' ? `<span class="fs-cov ${sq.coverLevel}"></span>` : ''}
                  </div>
                  <div class="fs-meta">
                    <span>${living.length}/${sq.soldiers.length}</span>
                    ${sq.isRetreating ? '<span class="fs-ret">RET</span>' : sq.reinforceQueue > 0 ? `<span class="fs-ref">+${sq.reinforceQueue}</span>` : ''}
                  </div>
                  <div class="fs-bars">
                    <div class="rs-hp" style="width:${sqHpPct.toFixed(0)}%"></div>
                    <div class="rs-morale ${sq.moraleState}" style="width:${sqMoralePct.toFixed(0)}%"></div>
                  </div>
                </button>`;
            })
            .join('');

          flyoutHtml = `
            <div class="roster-flyout">
              <div class="rf-head">
                <span>${bucket.label} (${count})</span>
                <span class="rf-hint">Clic: elegir escuadra</span>
              </div>
              <div class="rf-grid">${cards}</div>
            </div>`;
        }

        const badgeHtml =
          bucket.groupNum !== null
            ? `<span class="rs-grp">${bucket.groupNum}</span>`
            : `<span class="rs-grp unbound">—</span>`;

        return `
          <div class="roster-group-row ${isExpanded ? 'expanded' : ''}">
            ${flyoutHtml}
            <button class="roster-shield ${anySelected ? 'selected' : ''} ${isExpanded ? 'expanded' : ''} ${anyRetreating ? 'retreating' : ''} ${anyFervor ? 'fervor' : ''} ${anyUnderFire ? 'under-fire' : ''}" data-roster-bucket="${bucket.key}" title="${bucket.label} (${count} escuadra${count > 1 ? 's' : ''}) — Clic: seleccionar y ver desglose · Doble clic: enfocar">
              ${badgeHtml}
              ${bestCover !== 'none' ? `<span class="rs-cover ${bestCover}"></span>` : ''}
              ${anyRetreating ? `<span class="rs-retreat">▼</span>` : ''}
              <span class="rs-icon">${iconHtml}</span>
              <span class="rs-count">${countLabel}</span>
              <div class="rs-bars">
                <div class="rs-hp" style="width:${hpPct.toFixed(0)}%"></div>
                <div class="rs-morale ${anyFervor ? 'fervor' : minMoralePct < 35 ? 'wavering' : 'steady'}" style="width:${minMoralePct.toFixed(0)}%"></div>
              </div>
            </button>
          </div>`;
      })
      .join('');
  }

  private renderInspector(
    sim: GameSimulation,
    selected: SquadState[],
    selBldg: BuildingState | null,
    groupMap: Map<number, number>
  ): void {
    const el = this.els.inspector;
    if (!el) return;

    if (selected.length === 1) {
      const sq = selected[0];
      const def = getUnitDef(sq.defId);
      const effWeapon = sim.getEffectiveWeapon(sq, def);
      const living = sq.soldiers.filter((s) => s.alive);
      const hpNow = living.reduce((a, s) => a + s.hp, 0);
      const hpMax = Math.max(1, sq.soldiers.reduce((a, s) => a + s.maxHp, 0));
      const moralePct = Math.round((sq.morale / sq.moraleMax) * 100);
      const grp = groupMap.get(sq.id);
      const key = `1:${sq.id}:${Math.ceil(hpNow)}:${living.length}/${sq.soldiers.length}:${moralePct}:${sq.moraleState}:${sq.coverLevel}:${sq.isRetreating ? 1 : 0}:${sq.status.suppressedTimer > 0 ? 1 : 0}:${sq.isConstructing ? 1 : 0}:${grp ?? 0}:${sq.kills}:${sq.reinforceQueue}:${sq.vetLevel}:${Math.floor(sq.xp / 10)}:${sq.cargoSquadIds.length}:${sq.equippedWeapon ?? ''}:${effWeapon.name}:${effWeapon.canDamageArmor ? 1 : 0}`;
      if (key === this.lastInspectorKey) return;
      this.lastInspectorKey = key;

      const moraleLabels: Record<string, string> = {
        steady: 'Estable',
        wavering: 'Vacilante',
        routing: '¡Pánico!',
        fervor: 'Fervor',
      };
      const coverLabels: Record<string, string> = {
        none: def.isArmored ? 'Blindado (AT/Exp.)' : 'Sin cobertura',
        light: 'Cobertura Ligera (-25%)',
        heavy: 'Cobertura Pesada (-48%)',
      };

      const nextVet = sq.vetLevel < 3 ? VETERANCY_TIERS[(sq.vetLevel + 1) as 1 | 2 | 3] : null;
      const curFloor = VETERANCY_TIERS[sq.vetLevel].xpRequired;
      const xpPct = nextVet
        ? Math.max(0, Math.min(100, ((sq.xp - curFloor) / (nextVet.xpRequired - curFloor)) * 100))
        : 100;
      const vetStars = sq.vetLevel > 0 ? '★'.repeat(sq.vetLevel) : '☆☆☆';
      const xpLabel = nextVet ? `${Math.floor(sq.xp)}/${nextVet.xpRequired} XP` : 'VET MÁX';

      const pips = sq.soldiers
        .map((s) => {
          const pct = s.alive ? Math.round((s.hp / s.maxHp) * 100) : 0;
          return `<div class="model-pip ${s.alive ? 'alive' : 'dead'}"><div style="height:${pct}%"></div></div>`;
        })
        .join('');

      const eqTag = sq.equippedWeapon ? ` · 🔫 ${getSquadWeaponDef(sq.equippedWeapon).shortName}` : '';
      const lmgTag = effWeapon.requiresStationary ? ' (Quieta)' : '';
      const extraTag = def.transportCapacity
        ? ` · Carga ${sq.cargoSquadIds.length}/${def.transportCapacity}`
        : `${eqTag}${lmgTag}${effWeapon.canDamageArmor ? ' · ⚡AT' : ''}`;

      el.innerHTML = `
        <div class="coh-unit-card">
          <div class="coh-portrait ${sq.faction}">
            ${grp !== undefined ? `<span class="port-grp">${grp}</span>` : ''}
            <span class="port-vet ${sq.vetLevel > 0 ? 'has-vet' : ''}" title="Veteranía (${xpLabel})">${vetStars}</span>
            <div class="port-svg">${unitRoleIcon(sq.defId)}</div>
            <div class="port-kills" title="Bajas causadas · ${xpLabel}">☠ ${sq.kills}</div>
            <div class="port-xp" title="${xpLabel}"><div style="width:${xpPct.toFixed(0)}%"></div></div>
          </div>
          <div class="coh-unit-info">
            <div class="coh-unit-top">
              <span class="coh-unit-name">${def.isArmored ? '🛡 ' : ''}${def.name}</span>
              <span class="morale-pill ${sq.isRetreating || sq.status.suppressedTimer > 0 ? 'routing' : sq.moraleState}">
                ${sq.isRetreating ? 'RETIRADA' : sq.status.suppressedTimer > 0 ? 'SUPRIMIDO' : sq.isConstructing ? 'OBRA (VULN.)' : sq.reinforceQueue > 0 ? `REF +${sq.reinforceQueue}` : `${moraleLabels[sq.moraleState]} ${moralePct}%`}
              </span>
            </div>
            <div class="coh-cover-line ${sq.coverLevel}">
              <span class="cov-ic">${ICONS.shield}</span>
              <span>${coverLabels[sq.coverLevel]}</span>
              <span class="cov-arm">· ${RANGE_BAND_LABEL[effWeapon.optimalBand]}${extraTag}</span>
            </div>
            <div class="pips-row">${pips}</div>
            <div class="coh-mini-bars">
              <div class="bar-track"><div class="bar-fill hp" style="width:${(hpNow / hpMax) * 100}%"></div></div>
              <div class="bar-track"><div class="bar-fill morale ${sq.moraleState}" style="width:${moralePct}%"></div></div>
            </div>
          </div>
        </div>
      `;
    } else if (selected.length > 1) {
      const key = `m:${selected
        .map((sq) => `${sq.id}-${sq.soldiers.filter((s) => s.alive).length}-${sq.coverLevel[0]}-${sq.isRetreating ? 1 : 0}`)
        .join('|')}`;
      if (key === this.lastInspectorKey) return;
      this.lastInspectorKey = key;

      el.innerHTML = `
        <div class="insp-multi">
          ${selected
            .slice(0, 6)
            .map((sq) => {
              const def = getUnitDef(sq.defId);
              const alive = sq.soldiers.filter((s) => s.alive).length;
              const maxHp = Math.max(1, sq.soldiers.reduce((a, s) => a + s.maxHp, 0));
              const hpPct = (sq.soldiers.reduce((a, s) => a + (s.alive ? s.hp : 0), 0) / maxHp) * 100;
              return `
                <button class="multi-card ${sq.moraleState} ${sq.isRetreating ? 'retreating' : ''}" data-pick-sq="${sq.id}">
                  <div class="mc-top">
                    <span class="mc-name">${def.shortName}</span>
                    ${sq.coverLevel !== 'none' ? `<span class="mc-cov ${sq.coverLevel}"></span>` : ''}
                  </div>
                  <div class="mc-count">${alive}/${sq.soldiers.length}</div>
                  <div class="mc-bar"><div style="width:${hpPct.toFixed(0)}%"></div></div>
                </button>`;
            })
            .join('')}
        </div>
      `;
    } else {
      const me = sim.localPlayerId;
      const b = selBldg ?? sim.getHQ(me);
      if (!b) return;
      const bDef = getBuildingDef(b.faction, b.kind);
      const qKey = b.queue
        .map((q, i) => `${q.unitDefId}:${i === 0 ? Math.round((1 - q.remainingTime / q.totalTime) * 20) : 0}`)
        .join(',');
      const rKey = b.researchQueue
        .map((r, i) => `${r.upgradeId}:${i === 0 ? Math.round((1 - r.remainingTime / r.totalTime) * 20) : 0}`)
        .join(',');
      const key = `b:${b.id}:${Math.ceil(b.hp)}:${b.built ? 1 : Math.round(b.buildProgress * 20)}:${qKey}:${rKey}`;
      if (key === this.lastInspectorKey) return;
      this.lastInspectorKey = key;

      let bottomHtml = '';
      if (!b.built) {
        const pct = Math.round(b.buildProgress * 100);
        bottomHtml = `<div class="coh-cover-line light">⚒ En construcción: ${pct}% · Clic der. con Zapadores para retomar</div><div class="bar-track"><div class="bar-fill hp" style="width:${pct}%"></div></div>`;
      } else if (b.kind === 'arsenal') {
        const rHtml =
          b.researchQueue.length > 0
            ? b.researchQueue
                .map((r, i) => {
                  const u = getUpgradeDef(r.upgradeId);
                  const pct = Math.round((1 - r.remainingTime / r.totalTime) * 100);
                  return `<span class="queue-pill">${u.shortName} ${i === 0 ? `${pct}%` : ''}</span>`;
                })
                .join('')
            : '<span class="muted">Elegí mejoras permanentes en el panel derecho [F4].</span>';
        bottomHtml = `<div class="coh-cover-line none">Investigaciones activas: ${sim.upgrades[sim.localPlayerId].size}/${FACTIONS[b.faction].upgradeIds.length}</div><div class="queue-strip">${rHtml}</div>`;
      } else if (b.kind === 'pillbox') {
        bottomHtml = `<div class="coh-cover-line heavy">🛡 Cono frontal 90° (56m) · Suprime y frena infantería · Solo vulnerable a AT/Exp.</div>`;
      } else {
        const qHtml =
          b.queue.length > 0
            ? b.queue
                .map((q, i) => {
                  const u = getUnitDef(q.unitDefId);
                  const pct = Math.round((1 - q.remainingTime / q.totalTime) * 100);
                  return `<button class="queue-pill" data-cancel-q="${i}" data-bldg-id="${b.id}" title="Clic para cancelar y reembolsar">${u.shortName} ${i === 0 ? `${pct}%` : ''}</button>`;
                })
                .join('')
            : `<span class="muted">Clic derecho fija Punto de Reunión · Panel derecho produce unidades.</span>`;
        bottomHtml = `<div class="coh-cover-line none">${b.kind === 'hq' ? 'Refuerzo [R] en 28m · ' : ''}${b.isArmored ? '🛡 Blindado' : 'Estructura táctica'}</div><div class="queue-strip">${qHtml}</div>`;
      }

      el.innerHTML = `
        <div class="coh-unit-card">
          <div class="coh-portrait ${b.faction}">
            <div class="port-svg">${buildingIcon(b.kind)}</div>
            <div class="port-kills">${bDef.hotkey ?? 'DEF'}</div>
          </div>
          <div class="coh-unit-info">
            <div class="coh-unit-top">
              <span class="coh-unit-name">${bDef.name}</span>
              <span class="morale-pill steady">${Math.ceil(b.hp)}/${b.maxHp}</span>
            </div>
            ${bottomHtml}
          </div>
        </div>
      `;
    }
  }

  private renderCommandBox(
    sim: GameSimulation,
    selected: SquadState[],
    selBldg: BuildingState | null,
    controller: RTSController
  ): void {
    const grid = this.els.cmdGrid;
    const tipEl = this.els.cmdTip;
    if (!grid || !tipEl) return;

    const me = sim.localPlayerId;
    const showBuilding = selBldg !== null || selected.length === 0;
    const activeBldg = showBuilding ? selBldg ?? sim.getHQ(me) ?? null : null;

    this.els.tabUnit?.classList.toggle('active', !showBuilding);
    this.els.tabF1?.classList.toggle('active', Boolean(showBuilding && activeBldg?.kind === 'hq'));
    this.els.tabF2?.classList.toggle('active', Boolean(showBuilding && activeBldg?.kind === 'tier2'));
    this.els.tabF3?.classList.toggle('active', Boolean(showBuilding && activeBldg?.kind === 'tier3'));
    this.els.tabF4?.classList.toggle('active', Boolean(showBuilding && activeBldg?.kind === 'arsenal'));

    if (showBuilding && activeBldg) {
      const bDef = getBuildingDef(activeBldg.faction, activeBldg.kind);
      const r0 = sim.resources[me];

      // ARSENAL (F4) UPGRADE MENU
      if (activeBldg.kind === 'arsenal') {
        const upIds = FACTIONS[activeBldg.faction].upgradeIds;
        const firstR = activeBldg.researchQueue[0];
        const firstPct = firstR ? Math.round((1 - firstR.remainingTime / firstR.totalTime) * 20) : -1;
        const key = `ars:${activeBldg.id}:${activeBldg.built ? 1 : Math.round(activeBldg.buildProgress * 20)}:${Math.floor(r0.req / 5)}:${Math.floor(r0.alloy / 5)}:${Math.floor(r0.nacar / 5)}:${Array.from(sim.upgrades[me]).join(',')}:${activeBldg.researchQueue.map((r) => r.upgradeId).join(',')}:${firstPct}`;

        if (key !== this.lastCmdKey) {
          this.lastCmdKey = key;
          if (!activeBldg.built) {
            grid.innerHTML = `<div class="coh-bldg-notice">⚒ Construyendo ${bDef.name} (${Math.round(activeBldg.buildProgress * 100)}%)...</div>`;
          } else {
            const tiles = upIds
              .map((uid) => {
                const up = getUpgradeDef(uid);
                const done = sim.hasUpgrade(me, uid);
                const qIdx = activeBldg.researchQueue.findIndex((q) => q.upgradeId === uid);
                const inQ = qIdx >= 0;
                const pct =
                  qIdx === 0 && firstR
                    ? Math.round((1 - firstR.remainingTime / firstR.totalTime) * 100)
                    : 0;
                const ok =
                  !done &&
                  !inQ &&
                  r0.req >= up.costReq &&
                  r0.alloy >= up.costAlloy &&
                  r0.nacar >= up.costNacar;
                const costStr = formatCost(up.costReq, up.costAlloy, up.costNacar);
                const tip = `${up.name} (${costStr}) — ${up.description}`;
                return `
                  <button class="coh-tile upgrade ${done ? 'researched' : inQ ? 'researching' : ok ? '' : 'unaffordable'}" data-upgrade="${uid}" ${done || inQ ? 'disabled' : ''} data-tip="${tip.replace(/"/g, '&quot;')}">
                    ${done ? '<span class="tile-done">✓</span>' : inQ ? `<span class="tile-cd">${qIdx === 0 ? `${pct}%` : 'COLA'}</span>` : ''}
                    <span class="tile-ic">${ICONS.upgrade}</span>
                    <span class="tile-label">${up.shortName}</span>
                    <span class="tile-cost">${done ? 'ACTIVA' : costStr}</span>
                    ${qIdx === 0 ? `<div class="tile-prog"><div style="width:${pct}%"></div></div>` : ''}
                  </button>`;
              })
              .join('');

            const fillCount = Math.max(0, 8 - upIds.length);
            grid.innerHTML =
              tiles + Array.from({ length: fillCount }, () => `<div class="coh-tile empty"></div>`).join('');
          }
        }
        tipEl.textContent =
          this.hoveredTip || `${bDef.name} [F4] · Investigá mejoras permanentes para tus tropas.`;
        return;
      }

      // PILLBOX INFO VIEW
      if (activeBldg.kind === 'pillbox') {
        const key = `pb:${activeBldg.id}:${activeBldg.built ? 1 : Math.round(activeBldg.buildProgress * 20)}`;
        if (key !== this.lastCmdKey) {
          this.lastCmdKey = key;
          grid.innerHTML = `<div class="coh-bldg-notice">${activeBldg.built ? '🛡 Pitbox MG operativa — dispara en cono frontal de 90° (56m) suprimiendo y frenando a toda infantería en su arco.' : `⚒ Construyendo Pitbox MG (${Math.round(activeBldg.buildProgress * 100)}%) · Clic derecho con Zapadores para retomar.`}</div>`;
        }
        tipEl.textContent = bDef.description;
        return;
      }

      // PRODUCTION BUILDING (F1 / F2 / F3)
      const qCounts = new Map<string, number>();
      for (const q of activeBldg.queue) {
        qCounts.set(q.unitDefId, (qCounts.get(q.unitDefId) ?? 0) + 1);
      }
      const firstQ = activeBldg.queue[0];
      const firstPct = firstQ ? Math.round((1 - firstQ.remainingTime / firstQ.totalTime) * 20) : -1;
      const key = `prod:${activeBldg.id}:${activeBldg.built ? 1 : Math.round(activeBldg.buildProgress * 20)}:${Math.floor(r0.req / 5)}:${Math.floor(r0.alloy / 5)}:${Math.floor(r0.nacar / 5)}:${r0.popUsed}:${activeBldg.queue.map((q) => q.unitDefId).join(',')}:${firstPct}`;

      if (key !== this.lastCmdKey) {
        this.lastCmdKey = key;
        if (!activeBldg.built) {
          grid.innerHTML = `<div class="coh-bldg-notice">⚒ Construyendo ${bDef.name} (${Math.round(activeBldg.buildProgress * 100)}%)...</div>`;
        } else {
          const prodTiles = bDef.producesUnitIds
            .map((uid) => {
              const u = getUnitDef(uid);
              const ok =
                r0.req >= u.costReq &&
                r0.alloy >= u.costAlloy &&
                r0.nacar >= u.costNacar &&
                r0.popUsed + u.popCost <= r0.popMax;
              const cnt = qCounts.get(u.id) ?? 0;
              const costStr = formatCost(u.costReq, u.costAlloy, u.costNacar);
              const tip = `${u.name} (${costStr}, ${u.popCost} Pob · ${RANGE_BAND_LABEL[u.weapon.optimalBand]}) — ${u.description}`;
              return `
                <button class="coh-tile recruit ${ok ? '' : 'unaffordable'}" data-train="${u.id}" data-bldg-id="${activeBldg.id}" data-tip="${tip.replace(/"/g, '&quot;')}">
                  ${cnt > 0 ? `<span class="tile-q">${cnt}</span>` : ''}
                  ${u.isArmored ? `<span class="tile-armor-tag">🛡</span>` : ''}
                  <span class="tile-ic">${unitRoleIcon(u.id)}</span>
                  <span class="tile-label">${u.shortName}</span>
                  <span class="tile-cost">${costStr}</span>
                </button>`;
            })
            .join('');

          const padRow1 = Array.from(
            { length: Math.max(0, 4 - bDef.producesUnitIds.length) },
            () => `<div class="coh-tile empty"></div>`
          ).join('');

          const queueRow = activeBldg.queue
            .slice(0, 4)
            .map((q, i) => {
              const u = getUnitDef(q.unitDefId);
              const pct = i === 0 ? Math.round((1 - q.remainingTime / q.totalTime) * 100) : 0;
              return `
                <button class="coh-tile queue-tile" data-cancel-q="${i}" data-bldg-id="${activeBldg.id}" data-tip="Produciendo ${u.name} — clic para cancelar y reembolsar 100%">
                  <span class="tile-ic">${unitRoleIcon(u.id)}</span>
                  <span class="tile-label">${i === 0 ? `${pct}%` : 'COLA'}</span>
                  ${i === 0 ? `<div class="tile-prog"><div style="width:${pct}%"></div></div>` : ''}
                </button>`;
            })
            .join('');

          const emptyQ = Array.from(
            { length: Math.max(0, 4 - activeBldg.queue.length) },
            () => `<div class="coh-tile empty"></div>`
          ).join('');

          grid.innerHTML = prodTiles + padRow1 + queueRow + emptyQ;
        }
      }

      tipEl.textContent =
        this.hoveredTip || `${bDef.name} [${bDef.hotkey ?? ''}] · Elegí una unidad para desplegar.`;
      return;
    }

    // UNIT ACTIONS GRID (CoH 4x2, or 4x3 with Construction row when Zapadores are selected!)
    const isUnlockedAbility = (s: SquadState) => {
      const a = getUnitDef(s.defId).ability;
      if (!a) return false;
      if (a.requiredVetLevel && s.vetLevel < a.requiredVetLevel) return false;
      if (a.requiredUpgrade && !sim.hasUpgrade(me, a.requiredUpgrade)) return false;
      return true;
    };
    const primary =
      selected.find((s) => isUnlockedAbility(s) && s.abilityCooldown <= 0) ??
      selected.find((s) => isUnlockedAbility(s)) ??
      selected.find((s) => getUnitDef(s.defId).ability !== null) ??
      selected[0];
    const def = getUnitDef(primary.defId);
    const ab = def.ability;
    const abVetLocked = Boolean(ab?.requiredVetLevel && primary.vetLevel < ab.requiredVetLevel);
    const abUpLocked = Boolean(ab?.requiredUpgrade && !sim.hasUpgrade(me, ab.requiredUpgrade));
    const abLocked = abVetLocked || abUpLocked;
    const cdSec = Math.ceil(primary.abilityCooldown);
    const allRetreating = selected.every((s) => s.isRetreating);
    const tm = controller.targetMode;
    const tmKey =
      tm.kind === 'build_structure' ? `${tm.kind}:${tm.buildingKind}` : tm.kind;
    const r0 = sim.resources[me];

    const hasBuilder = selected.some((s) => getUnitDef(s.defId).canBuild);
    const transportSq = selected.find((s) => (getUnitDef(s.defId).transportCapacity ?? 0) > 0);

    // Slot 6: Reinforce [R] OR Disembark [U] for Transport Drill
    const reinforceCandidate =
      selected.find((s) => getUnitDef(s.defId).squadSize > 1 && s.soldiers.some((m) => !m.alive)) ??
      selected.find((s) => getUnitDef(s.defId).squadSize > 1);

    let slot6Key = 'none';
    let slot6Html = `<div class="coh-tile empty"></div>`;
    if (transportSq && !reinforceCandidate) {
      const cap = getUnitDef(transportSq.defId).transportCapacity ?? 2;
      const loaded = transportSq.cargoSquadIds.length;
      slot6Key = `tr:${loaded}`;
      slot6Html = `
        <button class="coh-tile reinforce ${loaded > 0 ? 'ready' : ''}" data-action="disembark" ${loaded === 0 || transportSq.underground ? 'disabled' : ''} data-tip="Desembarcar [U]: Despliega las escuadras embarcadas (${loaded}/${cap}). Clic derecho con infantería sobre el Taladro para embarcar.">
          <span class="tile-key">U</span>
          <span class="tile-cost-top">${loaded}/${cap}</span>
          <span class="tile-ic">${ICONS.disembark}</span>
          <span class="tile-label">Desembarcar</span>
        </button>`;
    } else if (reinforceCandidate) {
      const rDef = getUnitDef(reinforceCandidate.defId);
      const rCost = getReinforceCost(rDef);
      const deadCount = reinforceCandidate.soldiers.filter((m) => !m.alive).length;
      const missingUnqueued = deadCount - reinforceCandidate.reinforceQueue;
      const canZone = sim.canSquadReinforceAtCurrentPos(reinforceCandidate);
      const affordable = r0.req >= rCost.req && r0.alloy >= rCost.alloy;
      const canReinforce =
        canZone &&
        missingUnqueued > 0 &&
        affordable &&
        !reinforceCandidate.isRetreating &&
        !reinforceCandidate.underground;
      const refPct =
        reinforceCandidate.reinforceQueue > 0 && reinforceCandidate.reinforceDuration > 0
          ? Math.round((1 - reinforceCandidate.reinforceTimer / reinforceCandidate.reinforceDuration) * 100)
          : 0;

      slot6Key = `${rDef.id}:${deadCount}:${reinforceCandidate.reinforceQueue}:${canZone ? 1 : 0}:${affordable ? 1 : 0}:${Math.floor(refPct / 5)}`;
      const costStr = formatCost(rCost.req, rCost.alloy);
      const refTip = !canZone
        ? `Reforzar [R] (${costStr}): Acercate a tu Base o a un Taladro de Transporte para reponer bajas.`
        : deadCount === 0
          ? `Reforzar [R] (${costStr}): Escuadra completa.`
          : `Reforzar [R] (${costStr}): Repone 1 soldado caído en ${rCost.time}s.`;

      slot6Html = `
        <button class="coh-tile reinforce ${canReinforce ? 'ready' : ''}" data-action="reinforce" ${!canReinforce ? 'disabled' : ''} data-tip="${refTip.replace(/"/g, '&quot;')}">
          <span class="tile-key">R</span>
          ${reinforceCandidate.reinforceQueue > 0 ? `<span class="tile-q">+${reinforceCandidate.reinforceQueue}</span>` : `<span class="tile-cost-top">${rCost.req}R</span>`}
          <span class="tile-ic">${ICONS.reinforce}</span>
          <span class="tile-label">Reforzar</span>
          ${reinforceCandidate.reinforceQueue > 0 ? `<div class="tile-prog"><div style="width:${refPct}%"></div></div>` : ''}
        </button>`;
    }

    const squadWeapons = getSquadWeaponsForUnit(primary.defId);
    const hasArsenalBuilt = Boolean(sim.getBuildingByKind(me, 'arsenal', true));
    const hasTier2Built = Boolean(sim.getBuildingByKind(me, 'tier2', true));
    const builtFlags = hasBuilder
      ? `${hasArsenalBuilt ? 1 : 0}${hasTier2Built ? 1 : 0}${sim.getBuildingByKind(me, 'tier2') ? 1 : 0}${sim.getBuildingByKind(me, 'tier3') ? 1 : 0}${sim.getBuildingByKind(me, 'arsenal') ? 1 : 0}${sim.buildings.filter((b) => b.team === me && b.kind === 'pillbox' && b.hp > 0).length}`
      : '';
    const wepStateKey = `${primary.equippedWeapon ?? ''}:${Array.from(sim.upgrades[me]).join(',')}`;

    const key = `unit:${primary.id}:${def.id}:${primary.vetLevel}:${abLocked ? 1 : 0}:${cdSec}:${tmKey}:${allRetreating ? 1 : 0}:${primary.underground ? 1 : 0}:${primary.digging ? 1 : 0}:${Math.floor(r0.req / 5)}:${Math.floor(r0.alloy / 5)}:${Math.floor(r0.nacar / 5)}:${slot6Key}:${hasBuilder ? 1 : 0}:${builtFlags}:${wepStateKey}`;

    if (key !== this.lastCmdKey) {
      this.lastCmdKey = key;

      const stopTile = `
        <button class="coh-tile stop" data-action="stop" ${allRetreating ? 'disabled' : ''} data-tip="Alto [H]: Detiene inmediatamente a las escuadras seleccionadas.">
          <span class="tile-key">H</span>
          <span class="tile-ic">${ICONS.stop}</span>
          <span class="tile-label">Alto</span>
        </button>`;

      const amoveTile = `
        <button class="coh-tile amove ${tm.kind === 'attack_move' ? 'targeting' : ''}" data-action="attack_move" ${allRetreating ? 'disabled' : ''} data-tip="Ataque-Mov [F]: Avanza hacia el destino atacando enemigos detectados hasta 70m.">
          <span class="tile-key">F</span>
          <span class="tile-ic">${ICONS.attackMove}</span>
          <span class="tile-label">Atacar</span>
        </button>`;

      const meleeTile = `
        <button class="coh-tile melee ${tm.kind === 'melee_charge' ? 'targeting' : ''}" data-action="melee_charge" ${allRetreating ? 'disabled' : ''} data-tip="Cuerpo a Cuerpo [E]: Hacé clic en una unidad enemiga para cargar a melé (ignora cobertura).">
          <span class="tile-key">E</span>
          <span class="tile-ic">${ICONS.melee}</span>
          <span class="tile-label">C. a Cuerpo</span>
        </button>`;

      const retreatTile = `
        <button class="coh-tile retreat" data-action="retreat" ${allRetreating ? 'disabled' : ''} data-tip="Retirada [T]: Retira la escuadra a toda velocidad hacia tu Base (-35% daño al huir).">
          <span class="tile-key">T</span>
          <span class="tile-ic">${ICONS.retreat}</span>
          <span class="tile-label">Retirada</span>
        </button>`;

      let abilitySlot = `<div class="coh-tile empty"></div>`;
      if (ab) {
        const disabled =
          abLocked ||
          cdSec > 0 ||
          primary.isRetreating ||
          primary.underground !== null ||
          primary.digging !== null;
        const costTag = formatCost(ab.costReq, ab.costAlloy, ab.costNacar ?? 0);
        const lockLabel = abVetLocked
          ? `VET ${'★'.repeat(ab.requiredVetLevel!)}`
          : abUpLocked
            ? 'ARSENAL'
            : '';
        const tip = abUpLocked
          ? `${ab.name} [Q] (Requiere Arsenal F4): ${ab.description}`
          : abVetLocked
            ? `${ab.name} [Q] (Requiere Vet ${'★'.repeat(ab.requiredVetLevel!)}): ${ab.description}`
            : `${ab.name} [Q]${costTag ? ` (${costTag})` : ''}: ${ab.description}`;
        abilitySlot = `
          <button class="coh-tile ability ${abLocked ? 'locked' : ''} ${tm.kind === 'ability' ? 'targeting' : ''}" data-action="ability" ${disabled ? 'disabled' : ''} data-tip="${tip.replace(/"/g, '&quot;')}">
            <span class="tile-key">Q</span>
            ${abLocked ? `<span class="tile-lock">${lockLabel}</span>` : cdSec > 0 ? `<span class="tile-cd">${cdSec}s</span>` : costTag ? `<span class="tile-cost-top">${costTag}</span>` : ''}
            <span class="tile-ic">${abilityIcon(ab.id)}</span>
            <span class="tile-label">${ab.name}</span>
          </button>`;
      }

      const weaponTiles = squadWeapons.map((w) => {
        const matchingSelected = selected.filter((s) => w.unitIds.includes(s.defId));
        const allEquipped = matchingSelected.length > 0 && matchingSelected.every((s) => s.equippedWeapon === w.id);
        const upLocked = Boolean(w.requiredUpgrade && !sim.hasUpgrade(me, w.requiredUpgrade));
        const affordable = r0.alloy >= w.costAlloy && r0.nacar >= w.costNacar;
        const costStr = formatCost(0, w.costAlloy, w.costNacar);
        const reqUpName = w.requiredUpgrade ? getUpgradeDef(w.requiredUpgrade).name : '';
        const tip = allEquipped
          ? `${w.name}: YA EQUIPADA en esta escuadra.`
          : upLocked
            ? `${w.name} (${costStr}) — Requiere investigar "${reqUpName}" en el Arsenal [F4]. ${w.description}`
            : `Equipar ${w.name} (${costStr}): ${w.description}`;
        const stateCls = allEquipped ? 'equipped' : upLocked ? 'locked' : affordable ? '' : 'unaffordable';
        return `
          <button class="coh-tile squad-wep ${stateCls}" data-equip-wep="${w.id}" ${allEquipped || upLocked || allRetreating ? 'disabled' : ''} data-tip="${tip.replace(/"/g, '&quot;')}">
            ${allEquipped ? '<span class="tile-done">✓</span>' : upLocked ? '<span class="tile-lock">ARSENAL</span>' : ''}
            <span class="tile-ic">${squadWeaponIcon(w.id)}</span>
            <span class="tile-label">${w.shortName}</span>
            <span class="tile-cost">${allEquipped ? 'EQUIPADA' : costStr}</span>
          </button>`;
      });

      if (hasBuilder) {
        const fac = sim.getTeamFaction(me);
        const wireAffordable = r0.req >= ECONOMY_CONFIG.wireCostReq;
        const wireTile = `
          <button class="coh-tile build ${wireAffordable ? '' : 'unaffordable'} ${tm.kind === 'build_wire' ? 'targeting' : ''}" data-action="build_wire" ${allRetreating ? 'disabled' : ''} data-tip="Alambrado de Espino (${ECONOMY_CONFIG.wireCostReq}R): Bloquea el paso de infantería. Los vehículos lo aplastan al pasar.">
            <span class="tile-cost-top">${ECONOMY_CONFIG.wireCostReq}R</span>
            <span class="tile-ic">${ICONS.wire}</span>
            <span class="tile-label">Alambrado</span>
          </button>`;

        const cutTile = `
          <button class="coh-tile build ${tm.kind === 'cut_wire' ? 'targeting' : ''}" data-action="cut_wire" ${allRetreating ? 'disabled' : ''} data-tip="Cortar Alambrado: Seleccioná un tramo de alambre para cortarlo y abrir paso (o clic der. directo).">
            <span class="tile-ic">${ICONS.cutWire}</span>
            <span class="tile-label">Cortar Al.</span>
          </button>`;

        const bKinds: BuildingKind[] = ['arsenal', 'tier2', 'tier3', 'pillbox'];
        const buildRow = bKinds
          .map((kind) => {
            const bDef = getBuildingDef(fac, kind);
            const curCount = sim.buildings.filter((b) => b.team === me && b.kind === kind && b.hp > 0).length;
            const maxed = curCount >= bDef.maxCount;
            const bPop = bDef.popCost ?? 0;
            const prereqLock =
              kind === 'tier2' && !hasArsenalBuilt
                ? 'REQ F4'
                : kind === 'tier3' && !hasTier2Built
                  ? 'REQ F2'
                  : '';
            const ok =
              !maxed &&
              !prereqLock &&
              r0.req >= bDef.costReq &&
              r0.alloy >= bDef.costAlloy &&
              r0.nacar >= bDef.costNacar &&
              r0.popUsed + bPop <= r0.popMax;
            const costStr = formatCost(bDef.costReq, bDef.costAlloy, bDef.costNacar);
            const popNote = bPop > 0 ? `, ${bPop} Pob` : '';
            const targeting = tm.kind === 'build_structure' && tm.buildingKind === kind;
            const lockNote =
              kind === 'tier2' && !hasArsenalBuilt
                ? ' [BLOQUEADO: primero construí el Arsenal F4]'
                : kind === 'tier3' && !hasTier2Built
                  ? ` [BLOQUEADO: primero construí ${getBuildingDef(fac, 'tier2').name} F2]`
                  : '';
            const tip = `Construir ${bDef.name} (${costStr}${popNote})${lockNote} — ${bDef.description}`;
            const stateCls = maxed ? 'built-done' : prereqLock ? 'locked' : ok ? '' : 'unaffordable';
            return `
              <button class="coh-tile build ${stateCls} ${targeting ? 'targeting' : ''}" data-build="${kind}" ${maxed || prereqLock || allRetreating ? 'disabled' : ''} data-tip="${tip.replace(/"/g, '&quot;')}">
                ${bDef.hotkey ? `<span class="tile-key">${bDef.hotkey}</span>` : ''}
                ${maxed ? `<span class="tile-done">✓</span>` : prereqLock ? `<span class="tile-lock">${prereqLock}</span>` : ''}
                <span class="tile-ic">${buildingIcon(kind)}</span>
                <span class="tile-label">${bDef.shortName}</span>
                <span class="tile-cost">${maxed ? 'LISTO' : costStr}</span>
              </button>`;
          })
          .join('');

        const wepRow =
          weaponTiles.length > 0
            ? weaponTiles.join('') +
              Array.from({ length: Math.max(0, 4 - weaponTiles.length) }, () => `<div class="coh-tile empty"></div>`).join('')
            : '';

        grid.innerHTML =
          stopTile + amoveTile + meleeTile + retreatTile + abilitySlot + slot6Html + wireTile + cutTile + buildRow + wepRow;
      } else if (weaponTiles.length > 0 && weaponTiles.length <= 2) {
        const pad = Array.from({ length: 2 - weaponTiles.length }, () => `<div class="coh-tile empty"></div>`).join('');
        grid.innerHTML =
          stopTile + amoveTile + meleeTile + retreatTile + abilitySlot + slot6Html + weaponTiles.join('') + pad;
      } else if (weaponTiles.length > 2) {
        const padRow3 = Array.from(
          { length: Math.max(0, 4 - (weaponTiles.length % 4 || 4)) },
          () => `<div class="coh-tile empty"></div>`
        ).join('');
        grid.innerHTML =
          stopTile +
          amoveTile +
          meleeTile +
          retreatTile +
          abilitySlot +
          slot6Html +
          `<div class="coh-tile empty"></div><div class="coh-tile empty"></div>` +
          weaponTiles.join('') +
          padRow3;
      } else {
        grid.innerHTML =
          stopTile +
          amoveTile +
          meleeTile +
          retreatTile +
          abilitySlot +
          slot6Html +
          `<div class="coh-tile empty"></div><div class="coh-tile empty"></div>`;
      }
    }

    if (this.hoveredTip) {
      tipEl.textContent = this.hoveredTip;
    } else if (tm.kind === 'build_structure') {
      const bDef = getBuildingDef(sim.getTeamFaction(me), tm.buildingKind);
      tipEl.textContent = `Colocar ${bDef.name}: Q/E, R, Shift+Rueda o clic izq. + arrastrar para rotar en 360° (clic der. cancela).`;
    } else if (tm.kind === 'build_wire') {
      tipEl.textContent = 'Alambrado de Espino: Q/E, R, Shift+Rueda o clic izq. + arrastrar para rotar en 360° (clic der. cancela).';
    } else if (tm.kind === 'cut_wire') {
      tipEl.textContent = 'Cortar Alambrado: clic izquierdo sobre un alambrado (clic der. cancela).';
    } else if (tm.kind === 'phosphorus') {
      tipEl.textContent = '☢ FÓSFORO BLANCO: clic izquierdo en el objetivo (¡Fuego amigo LETAL!).';
    } else if (tm.kind === 'vtol_drop') {
      tipEl.textContent = '✈ DESPLIEGUE VTOL: clic izquierdo en el punto de descenso (el VTOL queda expuesto mientras suelta a las tropas).';
    } else if (tm.kind === 'uav_drop') {
      tipEl.textContent = '⛶ UAV AEROTRANSPORTADOS: clic izquierdo donde soltar los 2 drones de ruedas.';
    } else if (tm.kind === 'kamikaze') {
      tipEl.textContent = '✸ DRON SUICIDA: clic izquierdo sobre el objetivo (Shift = lanzar varios).';
    } else if (tm.kind === 'cas') {
      tipEl.textContent = '⚔ PASADA CAS: clic izq. para atacar (Q/E, R, Shift+Rueda o clic izq. + arrastrar para orientar el rectángulo).';
    } else if (tm.kind === 'melee_charge') {
      tipEl.textContent = 'Cuerpo a Cuerpo: clic izquierdo sobre la unidad enemiga objetivo.';
    } else if (tm.kind === 'ability' && ab) {
      tipEl.textContent = `${ab.name}: elegí el objetivo en el mapa (clic der. cancela).`;
    } else if (ab && !abLocked) {
      tipEl.textContent = `[Q] ${ab.name}: ${ab.description}`;
    } else if (def.passiveNote) {
      tipEl.textContent = def.passiveNote;
    } else {
      tipEl.textContent = 'H: Alto · E: Melé · T: Retirada · R: Reforzar · F1–F4: Edificios.';
    }
  }

  private renderToasts(): void {
    const el = this.els.toasts;
    if (!el) return;
    const now = performance.now();
    this.toasts = this.toasts.filter((t) => t.expiresAt > now);
    const key = this.toasts.map((t) => t.id).join(',');
    if (key === this.lastToastKey) return;
    this.lastToastKey = key;

    el.innerHTML = this.toasts
      .map((t) => `<div class="toast ${t.severity}" data-toast-id="${t.id}">${t.message}</div>`)
      .join('');
  }

  private renderMinimap(sim: GameSimulation, renderer: GameRenderer): void {
    const ctx = this.minimapCtx;
    const canvas = this.minimapCanvas;
    if (!ctx || !canvas) return;

    const me = sim.localPlayerId;
    const w = canvas.width;
    const h = canvas.height;
    const sx = w / sim.map.width;
    const sz = h / sim.map.height;

    ctx.fillStyle = '#3f3b35';
    ctx.fillRect(0, 0, w, h);

    // Obstacles
    ctx.fillStyle = '#23201e';
    for (const obs of sim.map.obstacles) {
      ctx.beginPath();
      ctx.arc(obs.pos.x * sx, obs.pos.z * sz, obs.radius * sx, 0, Math.PI * 2);
      ctx.fill();
    }

    // Cover walls
    ctx.strokeStyle = 'rgba(175, 165, 145, 0.5)';
    ctx.lineWidth = 1.2;
    for (const wall of sim.map.coverWalls) {
      ctx.beginPath();
      ctx.moveTo(wall.a.x * sx, wall.a.z * sz);
      ctx.lineTo(wall.b.x * sx, wall.b.z * sz);
      ctx.stroke();
    }

    // Barbed wires
    ctx.strokeStyle = 'rgba(205, 220, 235, 0.85)';
    ctx.lineWidth = 1.4;
    for (const wire of sim.wires) {
      if (!wire.active) continue;
      ctx.beginPath();
      ctx.moveTo(wire.a.x * sx, wire.a.z * sz);
      ctx.lineTo(wire.b.x * sx, wire.b.z * sz);
      ctx.stroke();
    }

    // Fog of War
    const cols = sim.nav.cols;
    const rows = sim.nav.rows;
    const cellW = w / cols;
    const cellH = h / rows;
    const fogGrid = sim.fog.grids[me];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const state = fogGrid[r * cols + c];
        if (state === FOG_VISIBLE) continue;
        ctx.fillStyle = state === FOG_EXPLORED ? 'rgba(10, 14, 22, 0.44)' : 'rgba(7, 10, 16, 0.85)';
        ctx.fillRect(c * cellW, r * cellH, cellW + 0.5, cellH + 0.5);
      }
    }

    // Active Hazard Zones (White Phosphorus / Toxic Gas / Flames)
    for (const hz of sim.hazards) {
      if (hz.kind !== 'white_phosphorus' && !sim.isAllied(me, hz.team) && !sim.fog.isPosVisible(me, hz.pos))
        continue;
      ctx.fillStyle =
        hz.kind === 'white_phosphorus'
          ? 'rgba(248, 250, 255, 0.65)'
          : hz.kind === 'flame'
            ? 'rgba(255, 120, 35, 0.5)'
            : 'rgba(92, 232, 92, 0.36)';
      ctx.beginPath();
      ctx.arc(hz.pos.x * sx, hz.pos.z * sz, hz.radius * sx, 0, Math.PI * 2);
      ctx.fill();
    }

    // Pending White Phosphorus strike warnings
    for (const st of sim.pendingStrikes) {
      ctx.strokeStyle = '#ff4550';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(st.pos.x * sx, st.pos.z * sz, st.radius * sx, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Aircraft (VTOL / CAS / kamikaze) — enemies only when visible
    for (const air of sim.airUnits) {
      const friendly = sim.isAllied(me, air.team);
      if (!friendly && !sim.fog.isPosVisible(me, air.pos)) continue;
      const ax = air.pos.x * sx;
      const az = air.pos.z * sz;
      const sz2 = air.kind === 'kamikaze' ? 2.2 : air.kind === 'vtol_cas' ? 4.2 : 4.8;
      ctx.save();
      ctx.translate(ax, az);
      ctx.rotate(-air.facing + Math.PI);
      ctx.fillStyle = sim.getPlayerColorCss(air.team);
      ctx.strokeStyle = 'rgba(0,0,0,0.75)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, -sz2);
      ctx.lineTo(sz2 * 0.8, sz2);
      ctx.lineTo(0, sz2 * 0.45);
      ctx.lineTo(-sz2 * 0.8, sz2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Allied tunnels
    ctx.setLineDash([3, 3]);
    for (const t of sim.tunnels) {
      if (!t.active || !sim.isAllied(me, t.team)) continue;
      ctx.strokeStyle = '#ffa63d';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(t.entryPos.x * sx, t.entryPos.z * sz);
      ctx.lineTo(t.exitPos.x * sx, t.exitPos.z * sz);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Strategic & Resource Points color-coded by player color & kind!
    for (const sp of sim.strategicPoints) {
      const neutralCol =
        sp.kind === 'vp'
          ? '#e2e8f0'
          : sp.kind === 'req'
            ? '#52d6ff'
            : sp.kind === 'alloy'
              ? '#f5aa3c'
              : '#c06bff';
      ctx.fillStyle = sp.contested
        ? '#ffd24c'
        : sp.owner !== null
          ? sim.getPlayerColorCss(sp.owner)
          : neutralCol;
      const r = sp.kind === 'vp' ? 4.4 : 3.2;
      ctx.beginPath();
      ctx.arc(sp.pos.x * sx, sp.pos.z * sz, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = sp.kind === 'nacar' ? '#d896ff' : '#0e1218';
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }

    // Buildings (HQ, F2, F3, Arsenal, Pillboxes)
    for (const b of sim.buildings) {
      if (b.hp <= 0) continue;
      if (!sim.isAllied(me, b.team) && !sim.fog.isPosExplored(me, b.pos)) continue;
      ctx.fillStyle = sim.getPlayerColorCss(b.team);
      const szPx = b.kind === 'hq' ? 8 : b.kind === 'pillbox' ? 4 : 5.5;
      ctx.fillRect(b.pos.x * sx - szPx / 2, b.pos.z * sz - szPx / 2, szPx, szPx);
    }

    // Seismic pings
    for (const ping of sim.fog.seismicPings) {
      if (!sim.isAllied(me, ping.team)) continue;
      const t = ping.age / ping.maxAge;
      ctx.strokeStyle = `rgba(255, 168, 56, ${1 - t})`;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(ping.pos.x * sx, ping.pos.z * sz, 2.2 + t * 5.5, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Squads
    for (const sq of sim.squads) {
      if (sq.embarkedInSquadId !== null) continue;
      if (!sim.fog.isSquadVisibleTo(sq, me)) continue;
      const def = getUnitDef(sq.defId);
      ctx.fillStyle = sq.isRetreating ? '#ff9f43' : sim.getPlayerColorCss(sq.team);
      ctx.beginPath();
      ctx.arc(sq.pos.x * sx, sq.pos.z * sz, def.role === 'vehicle' ? 3.0 : 2.1, 0, Math.PI * 2);
      ctx.fill();
    }

    // Camera viewport rectangle
    const viewW = renderer.camDistance * 1.15 * sx;
    const viewH = renderer.camDistance * 0.72 * sz;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(
      renderer.camTarget.x * sx - viewW / 2,
      renderer.camTarget.z * sz - viewH / 2,
      viewW,
      viewH
    );
  }

  private showVictoryModal(sim: GameSimulation): void {
    const modal = this.els.victoryModal;
    if (!modal) return;
    const me = sim.localPlayerId;
    const won = sim.isPlayerWinner(me);
    const winAl = sim.winnerAlliance;
    const reasonText =
      sim.winReason === 'cohesion_collapsed'
        ? won
          ? 'La cohesión del ejército rival colapsó al 0%.'
          : `Tu ejército colapsó por pérdida de cohesión al 0% (gana Equipo ${winAl}).`
        : sim.winReason === 'victory_points'
          ? won
            ? 'Los equipos rivales llegaron a 0 puntos estratégicos.'
            : `Tu equipo llegó a 0 puntos estratégicos (gana Equipo ${winAl}).`
          : won
            ? 'Todos los Cuarteles rivales fueron reducidos a escombros.'
            : `Tu equipo fue eliminado (gana Equipo ${winAl}).`;

    const mins = Math.floor(sim.time / 60);
    const secs = Math.floor(sim.time % 60);

    const playerRows = sim.activePlayerIds
      .map((pid) => {
        const p = sim.players[pid];
        const isWin = sim.isPlayerWinner(pid);
        const status = isWin ? 'VICTORIA' : p.eliminated ? 'ELIMINADO' : 'DERROTA';
        return `
          <tr class="${isWin ? 'win-row' : ''}">
            <td><span class="vt-dot" style="background:${p.colorCss}"></span>${escapeHtml(p.name)}</td>
            <td>${FACTIONS[p.faction].name}</td>
            <td>Eq. ${p.alliance}</td>
            <td>${sim.stats.modelsKilled[pid]}</td>
            <td>${sim.stats.squadsTrained[pid]} / ${sim.stats.buildingsConstructed[pid]}</td>
            <td class="vt-status ${isWin ? 'win' : 'loss'}">${status}</td>
          </tr>`;
      })
      .join('');

    modal.classList.remove('hidden');
    modal.innerHTML = `
      <div class="modal-box victory-box ${won ? 'win' : 'loss'}">
        <div class="victory-eyebrow">${won ? 'SECTOR ASEGURADO' : 'LÍNEA QUEBRADA'} · ${sim.map.name.toUpperCase()}</div>
        <h2>${won ? '¡VICTORIA!' : 'DERROTA'}</h2>
        <p class="modal-sub">${reasonText} · Duración: ${mins}m ${secs}s</p>
        <div class="stats-grid">
          <div><span>Tus bajas causadas</span><strong>${sim.stats.modelsKilled[me]}</strong></div>
          <div><span>Tus escuadras / edificios</span><strong>${sim.stats.squadsTrained[me]} / ${sim.stats.buildingsConstructed[me]}</strong></div>
        </div>
        <table class="victory-table">
          <thead>
            <tr><th>Jugador</th><th>Facción</th><th>Equipo</th><th>Bajas</th><th>Esc / Edif</th><th>Estado</th></tr>
          </thead>
          <tbody>${playerRows}</tbody>
        </table>
        <div class="modal-actions">
          ${
            this.onlineModeActive
              ? this.onlineRole === 'host'
                ? `<button class="start-btn" id="btn-back-to-room">VOLVER A LA SALA</button>
                   <button class="secondary-btn" id="btn-switch">SALIR AL MENÚ</button>`
                : `<div class="guest-wait-note">Esperando a que el anfitrión vuelva a la sala...</div>
                   <button class="secondary-btn" id="btn-switch">SALIR AL MENÚ</button>`
              : `<button class="start-btn" id="btn-rematch">REVANCHA</button>
                 <button class="secondary-btn" id="btn-switch">SALA DE ESCARAMUZA</button>`
          }
        </div>
      </div>
    `;

    modal.querySelector<HTMLButtonElement>('#btn-rematch')?.addEventListener('click', () =>
      this.callbacks.onStartMatch(sim.config)
    );
    modal.querySelector<HTMLButtonElement>('#btn-back-to-room')?.addEventListener('click', () =>
      this.callbacks.onReturnToOnlineLobby?.()
    );
    modal.querySelector<HTMLButtonElement>('#btn-switch')!.onclick = () =>
      this.callbacks.onReturnToMenu();
  }

  getPaused(): boolean {
    return this.isPaused;
  }
}
