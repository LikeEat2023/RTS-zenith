import { AbilityResult, executeSquadAbility } from './abilities';
import { canWeaponHitAir, damageAirUnit, dispatchAirCommand, findAirTarget, updateAirUnits } from './air';
import { computeCoverSlots, evaluateDirectionalCover, evaluatePositionCover } from './cover';
import {
  COHESION_CONFIG,
  ECONOMY_CONFIG,
  VETERANCY_TIERS,
  getBuildingDef,
  getRangeEffectiveness,
  getReinforceCost,
  getSquadWeaponDef,
  getUnitDef,
  getUpgradeDef,
  getVetBonuses,
} from './factions';
import { FogOfWar } from './fog';
import {
  MapDefinition,
  clampToMap,
  createInitialStrategicPoints,
  hasLineOfFire,
  resolveObstacleCollision,
  setActiveMap,
} from './map';
import { NavGrid, NavMode } from './pathfinding';
import {
  ActiveHazardZone,
  AirUnitState,
  AllianceId,
  BarbedWireState,
  BuildingKind,
  BuildingState,
  Difficulty,
  DownedUnitState,
  FactionId,
  GameCommand,
  GameConfig,
  GameMode,
  MatchStats,
  PendingArtilleryStrike,
  PlayerState,
  ProjectileState,
  SimEvent,
  SoldierState,
  SquadState,
  StrategicPointState,
  TeamId,
  TeamResources,
  TunnelLink,
  UpgradeId,
  Vec2,
  WeaponStats,
  angleBetween,
  clamp,
  dist,
  distSq,
  getPlayerColorPreset,
  lerp,
} from './types';

type CombatTarget = {
  kind: 'squad' | 'building' | 'tunnel' | 'air' | 'downed';
  pos: Vec2;
  radius: number;
  squad?: SquadState;
  building?: BuildingState;
  tunnel?: TunnelLink;
  air?: AirUnitState;
  downed?: DownedUnitState;
};

export const SIM_TICK_RATE = 20;
export const SIM_DT = 1 / SIM_TICK_RATE;

export class GameSimulation {
  readonly config: GameConfig;
  readonly map: MapDefinition;
  readonly gameMode: GameMode;
  readonly difficulty: Difficulty;
  readonly localPlayerId: TeamId;
  readonly cohesionEnabled: boolean;
  readonly players: [PlayerState, PlayerState, PlayerState, PlayerState];
  readonly activePlayerIds: TeamId[];
  readonly activeAlliances: AllianceId[];
  readonly nav: NavGrid;
  readonly fog: FogOfWar;

  time = 0;
  winner: TeamId | null = null;
  winnerAlliance: AllianceId | null = null;
  winReason: 'victory_points' | 'hq_destroyed' | 'cohesion_collapsed' | null = null;

  buildings: BuildingState[] = [];
  wires: BarbedWireState[] = [];
  resources: [TeamResources, TeamResources, TeamResources, TeamResources];
  allianceVp: Record<AllianceId, number>;
  upgrades: [Set<UpgradeId>, Set<UpgradeId>, Set<UpgradeId>, Set<UpgradeId>] = [
    new Set(),
    new Set(),
    new Set(),
    new Set(),
  ];
  strategicPoints: StrategicPointState[];
  squads: SquadState[] = [];
  tunnels: TunnelLink[] = [];
  hazards: ActiveHazardZone[] = [];
  pendingStrikes: PendingArtilleryStrike[] = [];
  projectiles: ProjectileState[] = [];
  airUnits: AirUnitState[] = [];
  downedUnits: DownedUnitState[] = [];
  nextAirId = 1;
  private nextDownedId = 1;
  private rngState: number;
  stats: MatchStats;

  private events: SimEvent[] = [];
  private nextBuildingId = 1;
  private nextWireId = 1;
  private nextSquadId = 1;
  private nextSoldierId = 1;
  private nextTunnelId = 1;
  private nextHazardId = 1;
  private nextStrikeId = 1;
  private nextProjectileId = 1;
  private fogTickCounter = 0;

  constructor(config: GameConfig) {
    this.config = config;
    this.gameMode = config.gameMode;
    this.difficulty = config.difficulty;
    this.localPlayerId = config.localPlayerId ?? 0;
    this.cohesionEnabled = config.cohesionEnabled ?? false;
    this.rngState = ((config.seed ?? 0x9e3779b9) >>> 0) || 1;

    const makeDefaultRes = (vp: number): TeamResources => ({
      req: ECONOMY_CONFIG.startingReq,
      alloy: ECONOMY_CONFIG.startingAlloy,
      nacar: ECONOMY_CONFIG.startingNacar,
      reqIncomePerMin: ECONOMY_CONFIG.baseReqPerMin,
      alloyIncomePerMin: ECONOMY_CONFIG.baseAlloyPerMin,
      nacarIncomePerMin: ECONOMY_CONFIG.baseNacarPerMin,
      popUsed: 0,
      popMax: ECONOMY_CONFIG.popMax,
      victoryPoints: vp,
      cohesion: COHESION_CONFIG.startingCohesion,
      phosphorusCooldown: 0,
      vtolCooldown: 0,
      uavCooldown: 0,
      kamikazeCooldown: 0,
      casCooldown: 0,
    });

    const startingVp = config.startingVp ?? ECONOMY_CONFIG.defaultStartingVp;
    this.allianceVp = { 1: startingVp, 2: startingVp, 3: startingVp, 4: startingVp };

    // Build normalized 4-slot player list (100% backwards compatible when config.players is omitted!)
    const rawSlots =
      config.players && config.players.length > 0
        ? config.players
        : [
            {
              slot: 0 as TeamId,
              name: 'Tú',
              controller: 'human' as const,
              faction: config.playerFaction,
              alliance: 1 as AllianceId,
              colorId: 'azure',
            },
            {
              slot: 1 as TeamId,
              name: 'IA Rival',
              controller: 'ai' as const,
              faction: (config.playerFaction === 'felswand' ? 'vesp' : 'felswand') as FactionId,
              alliance: 2 as AllianceId,
              colorId: 'crimson',
              aiDifficulty: config.difficulty,
            },
          ];

    const slotById = new Map(rawSlots.map((s) => [s.slot, s]));
    const activeSlots: TeamId[] = [];
    const playerStates: PlayerState[] = [];
    const defaultColors = ['azure', 'crimson', 'emerald', 'amber'];

    for (let id = 0; id < 4; id++) {
      const tid = id as TeamId;
      const cfg = slotById.get(tid);
      if (cfg && cfg.controller !== 'empty') {
        activeSlots.push(tid);
        const col = getPlayerColorPreset(cfg.colorId || defaultColors[id]);
        playerStates.push({
          id: tid,
          name: cfg.name || `Jugador ${id + 1}`,
          controller: cfg.controller,
          faction: cfg.faction,
          alliance: cfg.alliance,
          colorHex: col.hex,
          colorCss: col.css,
          aiDifficulty: cfg.aiDifficulty ?? config.difficulty,
          eliminated: false,
        });
      } else {
        const col = getPlayerColorPreset(defaultColors[id]);
        playerStates.push({
          id: tid,
          name: `Slot ${id + 1}`,
          controller: 'ai',
          faction: 'felswand',
          alliance: ((id + 1) as AllianceId),
          colorHex: col.hex,
          colorCss: col.css,
          aiDifficulty: config.difficulty,
          eliminated: true,
        });
      }
    }

    this.players = playerStates as [PlayerState, PlayerState, PlayerState, PlayerState];
    this.activePlayerIds = activeSlots;

    const allianceSet = new Set<AllianceId>();
    for (const id of this.activePlayerIds) {
      allianceSet.add(this.players[id].alliance);
    }
    this.activeAlliances = Array.from(allianceSet).sort((a, b) => a - b);

    // Choose map: default rift_pass_2p for 2 players, automatically crossroads_4p when >2 players!
    const requestedMapId = config.mapId ?? (this.activePlayerIds.length > 2 ? 'crossroads_4p' : 'rift_pass_2p');
    const resolvedMapId =
      requestedMapId === 'rift_pass_2p' && this.activePlayerIds.length > 2
        ? 'crossroads_4p'
        : requestedMapId;
    this.map = setActiveMap(resolvedMapId);

    this.nav = new NavGrid(this.map);
    const activePlayers = this.activePlayerIds.map((id) => this.players[id]);
    this.fog = new FogOfWar(this.map, activePlayers);
    this.fog.setUpgradesRef(this.upgrades);

    this.resources = [
      makeDefaultRes(startingVp),
      makeDefaultRes(startingVp),
      makeDefaultRes(startingVp),
      makeDefaultRes(startingVp),
    ];

    this.strategicPoints = createInitialStrategicPoints(this.map);
    this.stats = {
      squadsTrained: [0, 0, 0, 0],
      squadsLost: [0, 0, 0, 0],
      modelsKilled: [0, 0, 0, 0],
      tunnelsDug: [0, 0, 0, 0],
      executionsPerformed: [0, 0, 0, 0],
      gasCloudsDeployed: [0, 0, 0, 0],
      buildingsConstructed: [0, 0, 0, 0],
    };

    // Assign spawns smartly: on 4p map with 2 players use diagonal corners [0, 3];
    // with 3-4 players group allies on the same flank [NW, SW] vs [NE, SE]!
    const spawnIndices = this.computeSpawnIndices();
    for (let i = 0; i < this.activePlayerIds.length; i++) {
      const pid = this.activePlayerIds[i];
      const spawnIdx = spawnIndices[i] ?? i;
      const hqPos = this.map.hqPositions[spawnIdx] ?? this.map.hqPositions[0];
      const rallyPos = this.map.rallyPositions[spawnIdx] ?? this.map.rallyPositions[0];
      this.createBuilding(pid, this.players[pid].faction, 'hq', hqPos, true, rallyPos);
    }

    this.nav.rebuildDynamicLayers(this.buildings, this.wires);
    for (const pid of this.activePlayerIds) {
      this.spawnStartingForces(pid);
    }
    this.recomputeEconomyAndPop();
    this.fog.update(0, this.nav, this.buildings, this.squads, this.strategicPoints, this.tunnels, this.hazards);
  }

  private computeSpawnIndices(): number[] {
    if (this.map.maxPlayers === 2) {
      return this.activePlayerIds.map((_, i) => i);
    }
    if (this.activePlayerIds.length <= 2) {
      return [0, 3].slice(0, this.activePlayerIds.length);
    }
    // Group players by alliance (keeping host/slot-0's alliance on the West side [0, 1] deterministically across all peers)
    const hostAlliance = this.players[this.activePlayerIds[0]].alliance;
    const sorted = [...this.activePlayerIds].sort((a, b) => {
      const aa = this.players[a].alliance;
      const ab = this.players[b].alliance;
      if (aa === hostAlliance && ab !== hostAlliance) return -1;
      if (ab === hostAlliance && aa !== hostAlliance) return 1;
      if (aa !== ab) return aa - ab;
      return a - b;
    });
    const result = new Array<number>(this.activePlayerIds.length);
    sorted.forEach((pid, rank) => {
      const origIdx = this.activePlayerIds.indexOf(pid);
      result[origIdx] = rank;
    });
    return result;
  }

  getAlliance(team: TeamId): AllianceId {
    return this.players[team]?.alliance ?? ((team + 1) as AllianceId);
  }

  isAllied(a: TeamId, b: TeamId): boolean {
    return a === b || this.getAlliance(a) === this.getAlliance(b);
  }

  isEnemy(a: TeamId, b: TeamId): boolean {
    return !this.isAllied(a, b);
  }

  getEnemiesOf(team: TeamId): TeamId[] {
    return this.activePlayerIds.filter((id) => this.isEnemy(team, id));
  }

  getAlliesOf(team: TeamId): TeamId[] {
    return this.activePlayerIds.filter((id) => this.isAllied(team, id));
  }

  getPlayerColorHex(team: TeamId | null): number {
    if (team === null) return 0xffffff;
    return this.players[team]?.colorHex ?? 0xffffff;
  }

  getPlayerColorCss(team: TeamId | null): string {
    if (team === null) return '#cbd4e0';
    return this.players[team]?.colorCss ?? '#cbd4e0';
  }

  getMapCenter(): Vec2 {
    return { x: this.map.width * 0.5, z: this.map.height * 0.5 };
  }

  getForwardDirFromHq(team: TeamId): Vec2 {
    const hq = this.getHQ(team);
    const center = this.getMapCenter();
    if (!hq) return { x: team === 0 ? 1 : -1, z: 0 };
    const dx = center.x - hq.pos.x;
    const dz = center.z - hq.pos.z;
    const len = Math.max(0.01, Math.hypot(dx, dz));
    return { x: dx / len, z: dz / len };
  }

  getNearestEnemyPos(team: TeamId, from: Vec2): Vec2 {
    let bestPos: Vec2 = this.getMapCenter();
    let bestDist = Infinity;

    for (const sq of this.squads) {
      if (!this.isEnemy(team, sq.team) || sq.underground || sq.embarkedInSquadId !== null) continue;
      if (!sq.soldiers.some((s) => s.alive)) continue;
      if (!this.fog.isSquadVisibleTo(sq, team)) continue;
      const d = dist(from, sq.pos);
      if (d < bestDist) {
        bestDist = d;
        bestPos = sq.pos;
      }
    }
    if (bestDist < Infinity) return bestPos;

    for (const b of this.buildings) {
      if (b.kind !== 'hq' || b.hp <= 0 || !this.isEnemy(team, b.team)) continue;
      const d = dist(from, b.pos);
      if (d < bestDist) {
        bestDist = d;
        bestPos = b.pos;
      }
    }
    return bestPos;
  }

  isPlayerWinner(team: TeamId): boolean {
    return this.winnerAlliance !== null && this.getAlliance(team) === this.winnerAlliance;
  }

  // Compatibility getter for HQ access
  getHQ(team: TeamId): BuildingState | undefined {
    return this.buildings.find((b) => b.team === team && b.kind === 'hq');
  }

  getBuilding(id: number): BuildingState | undefined {
    return this.buildings.find((b) => b.id === id && b.hp > 0);
  }

  getBuildingByKind(team: TeamId, kind: BuildingKind, mustBeBuilt = false): BuildingState | undefined {
    return this.buildings.find(
      (b) => b.team === team && b.kind === kind && b.hp > 0 && (!mustBeBuilt || b.built)
    );
  }

  hasUpgrade(team: TeamId, upgradeId: UpgradeId): boolean {
    return this.upgrades[team].has(upgradeId);
  }

  getTeamFaction(team: TeamId): FactionId {
    return this.players[team]?.faction ?? 'felswand';
  }

  private createBuilding(
    team: TeamId,
    faction: FactionId,
    kind: BuildingKind,
    pos: Vec2,
    prebuilt: boolean,
    rallyOverride?: Vec2,
    facingOverride?: number
  ): BuildingState {
    const def = getBuildingDef(faction, kind);
    const center = this.getMapCenter();
    const dx = center.x - pos.x;
    const dz = center.z - pos.z;
    const defaultFacing = Math.atan2(dx, dz);
    const facing = facingOverride ?? defaultFacing;
    const rally = rallyOverride
      ? { ...rallyOverride }
      : {
          x: clamp(pos.x + Math.sin(facing) * (def.radius + 7), 8, this.map.width - 8),
          z: clamp(pos.z + Math.cos(facing) * (def.radius + 7), 8, this.map.height - 8),
        };

    const b: BuildingState = {
      id: this.nextBuildingId++,
      kind,
      team,
      faction,
      pos: clampToMap(pos, def.radius + 3, this.map),
      rallyPoint: rally,
      radius: def.radius,
      hp: prebuilt ? def.maxHp : Math.round(def.maxHp * 0.2),
      maxHp: def.maxHp,
      armor: def.armor,
      isArmored: def.isArmored,
      built: prebuilt,
      buildProgress: prebuilt ? 1 : 0,
      buildTime: def.buildTime,
      attackCooldown: 0,
      facing,
      turretFacing: facing,
      queue: [],
      researchQueue: [],
    };
    this.buildings.push(b);
    return b;
  }

  private spawnStartingForces(team: TeamId): void {
    const hq = this.getHQ(team)!;
    const fwd = this.getForwardDirFromHq(team);
    const right = Math.abs(fwd.z) < 0.01 ? { x: 0, z: 1 } : { x: -fwd.z, z: fwd.x };
    if (hq.faction === 'felswand') {
      this.spawnSquad(team, 'felswand_zapadores', {
        x: hq.pos.x + fwd.x * 13 - right.x * 7,
        z: hq.pos.z + fwd.z * 13 - right.z * 7,
      });
      this.spawnSquad(team, 'felswand_fusileros', {
        x: hq.pos.x + fwd.x * 13 + right.x * 7,
        z: hq.pos.z + fwd.z * 13 + right.z * 7,
      });
    } else if (hq.faction === 'xiscars') {
      this.spawnSquad(team, 'xiscars_tecnicos', {
        x: hq.pos.x + fwd.x * 13 - right.x * 7,
        z: hq.pos.z + fwd.z * 13 - right.z * 7,
      });
      this.spawnSquad(team, 'xiscars_activos', {
        x: hq.pos.x + fwd.x * 13 + right.x * 7,
        z: hq.pos.z + fwd.z * 13 + right.z * 7,
      });
    } else {
      this.spawnSquad(team, 'vesp_zapadores', {
        x: hq.pos.x + fwd.x * 12 - right.x * 8,
        z: hq.pos.z + fwd.z * 12 - right.z * 8,
      });
      this.spawnSquad(team, 'vesp_levas', {
        x: hq.pos.x + fwd.x * 15,
        z: hq.pos.z + fwd.z * 15,
      });
      this.spawnSquad(team, 'vesp_levas', {
        x: hq.pos.x + fwd.x * 12 + right.x * 8,
        z: hq.pos.z + fwd.z * 12 + right.z * 8,
      });
    }
  }

  spawnSquad(team: TeamId, defId: string, spawnPos: Vec2): SquadState {
    const def = getUnitDef(defId);
    const navMode: NavMode = def.role === 'vehicle' ? 'vehicle' : 'infantry';
    const pos = this.nav.findNearestWalkablePos(spawnPos, navMode);
    const fwd = this.getForwardDirFromHq(team);
    const facing = Math.atan2(fwd.x, fwd.z);

    // Vesp War Propaganda upgrades Levas from 7 -> 10 models & +20% HP!
    const hasProp = defId === 'vesp_levas' && this.hasUpgrade(team, 'vesp_war_propaganda');
    const squadSize = hasProp ? 10 : def.squadSize;
    const hpPerModel = hasProp ? Math.round(def.hpPerModel * 1.2) : def.hpPerModel;

    const soldiers: SoldierState[] = [];
    const offsets = computeFormationOffsets(squadSize, def.formationSpacing);
    for (let i = 0; i < squadSize; i++) {
      const off = offsets[i];
      const worldPos = resolveObstacleCollision(
        { x: pos.x + off.x, z: pos.z + off.z },
        def.radius,
        false,
        this.map
      );
      soldiers.push({
        id: this.nextSoldierId++,
        offsetX: off.x,
        offsetZ: off.z,
        pos: worldPos,
        facing,
        hp: hpPerModel,
        maxHp: hpPerModel,
        alive: true,
        attackCooldown: (i * 0.13) % Math.max(0.2, def.weapon.cooldown),
        meleeCooldown: 0,
        walkPhase: i * 1.1,
      });
    }

    const squad: SquadState = {
      id: this.nextSquadId++,
      defId,
      faction: def.faction,
      team,
      pos: { ...pos },
      facing,
      soldiers,
      morale: def.moraleMax,
      moraleMax: def.moraleMax,
      moraleState: 'steady',
      abilityCooldown: 0,
      order: { type: 'idle' },
      path: [],
      status: {
        steelWallTimer: 0,
        fervorTimer: 0,
        corrodedTimer: 0,
        slowedTimer: 0,
        suppressedTimer: 0,
        revealedTimer: 0,
      },
      underground: null,
      digging: null,
      embarkedInSquadId: null,
      cargoSquadIds: [],
      wireCutTimer: 0,
      isConstructing: false,
      inCombatTimer: 0,
      lastDamagedTime: -100,
      isMoving: false,
      isRetreating: false,
      coverLevel: 'none',
      kills: 0,
      xp: 0,
      vetLevel: 0,
      reinforceQueue: 0,
      reinforceTimer: 0,
      reinforceDuration: 0,
      carryingDownedId: null,
      lastFatalHeavyBlast: false,
      equippedWeapon: null,
    };

    this.squads.push(squad);
    this.recomputeEconomyAndPop();
    this.fog.update(0, this.nav, this.buildings, this.squads, this.strategicPoints, this.tunnels, this.hazards);
    return squad;
  }

  getSquad(id: number): SquadState | undefined {
    return this.squads.find((s) => s.id === id);
  }

  getAir(id: number): AirUnitState | undefined {
    return this.airUnits.find((a) => a.id === id && a.hp > 0);
  }

  getDowned(id: number): DownedUnitState | undefined {
    return this.downedUnits.find((d) => d.id === id);
  }

  /** Deterministic PRNG (Mulberry32) so 50% downed rolls stay 100% identical in P2P Lockstep. */
  nextRandom(): number {
    this.rngState = (this.rngState + 0x6d2b79f5) | 0;
    let t = Math.imul(this.rngState ^ (this.rngState >>> 15), 1 | this.rngState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  applyCohesionLoss(team: TeamId, delta: number, unitName: string, reason: string, pos: Vec2): void {
    if (!this.cohesionEnabled || delta <= 0) return;
    const res = this.resources[team];
    const prev = res.cohesion;
    if (prev <= 0) return;
    res.cohesion = Math.max(0, prev - delta);
    this.emitEvent({
      type: 'cohesion_loss',
      team,
      delta,
      remaining: res.cohesion,
      unitName,
      reason,
      pos: { ...pos },
    });
    const facLabel = this.players[team]?.name ?? `J${team + 1}`;
    const msg = `-${delta}% Cohesión (${facLabel}): ${unitName} — ${reason}`;
    for (const pid of this.activePlayerIds) {
      this.emitEvent({
        type: 'alert',
        team: pid,
        pos: { ...pos },
        message: msg,
        severity: pid === team ? 'danger' : 'info',
      });
    }
    if (prev >= COHESION_CONFIG.lowThreshold && res.cohesion < COHESION_CONFIG.lowThreshold && res.cohesion > 0) {
      this.emitEvent({
        type: 'alert',
        team,
        pos: { ...pos },
        message: '¡COHESIÓN CRÍTICA (<30%)! Refuerzos más lentos y tus tropas entran en pánico mucho más rápido.',
        severity: 'danger',
      });
    }
  }

  damageDownedUnit(downed: DownedUnitState, rawDamage: number, attackerTeam: TeamId): void {
    if (!this.isEnemy(attackerTeam, downed.team)) return;
    if (downed.carrierSquadId !== null || downed.vtolExtractingAirId !== null) return;
    let rem = rawDamage;
    if (downed.stasisShieldHp > 0) {
      const absorbed = Math.min(downed.stasisShieldHp, rem);
      downed.stasisShieldHp -= absorbed;
      rem -= absorbed;
      this.emitEvent({ type: 'ricochet', pos: { ...downed.pos } });
    }
    if (rem > 0) {
      downed.hp -= rem;
      if (downed.hp <= 0) {
        downed.hp = 0;
        this.killDownedUnit(downed, 'Rematado en combate');
      }
    }
  }

  killDownedUnit(downed: DownedUnitState, reason: string, customPenalty?: number): void {
    const idx = this.downedUnits.indexOf(downed);
    if (idx < 0) return;
    this.downedUnits.splice(idx, 1);

    // Clear carrier reference if any
    if (downed.carrierSquadId !== null) {
      const carrier = this.getSquad(downed.carrierSquadId);
      if (carrier && carrier.carryingDownedId === downed.id) {
        carrier.carryingDownedId = null;
      }
    }

    const def = getUnitDef(downed.defId);
    const isFelsAbandoned =
      downed.faction === 'felswand' &&
      !downed.everPickedUp &&
      def.abandonedCohesionCost !== undefined;
    const penalty =
      customPenalty !== undefined
        ? customPenalty
        : isFelsAbandoned
          ? def.abandonedCohesionCost!
          : (def.cohesionCost ?? 0);
    const finalReason = isFelsAbandoned ? 'Hermano abandonado sin intento de rescate' : reason;
    this.applyCohesionLoss(downed.team, penalty, def.shortName, finalReason, downed.pos);
  }

  completeDownedRescue(downed: DownedUnitState, rescuePos: Vec2): SquadState | null {
    const idx = this.downedUnits.indexOf(downed);
    if (idx < 0) return null;
    this.downedUnits.splice(idx, 1);

    if (downed.carrierSquadId !== null) {
      const carrier = this.getSquad(downed.carrierSquadId);
      if (carrier && carrier.carryingDownedId === downed.id) {
        carrier.carryingDownedId = null;
      }
    }

    // Revives FREE at base with 1 living soldier + full veterancy, XP & equipped special weapon!
    const revived = this.spawnSquad(downed.team, downed.defId, rescuePos);
    const def = getUnitDef(downed.defId);
    revived.xp = downed.xp;
    revived.vetLevel = downed.vetLevel;
    revived.equippedWeapon = downed.equippedWeapon ?? null;
    const tier = VETERANCY_TIERS[downed.vetLevel];
    const hasProp = downed.defId === 'vesp_levas' && this.hasUpgrade(downed.team, 'vesp_war_propaganda');
    const baseHp = hasProp ? def.hpPerModel * 1.2 : def.hpPerModel;
    const maxHp = Math.round(baseHp * tier.hpMult);
    revived.moraleMax = Math.round(def.moraleMax * tier.moraleMult);
    revived.morale = Math.round(revived.moraleMax * 0.75);

    for (let i = 0; i < revived.soldiers.length; i++) {
      revived.soldiers[i].maxHp = maxHp;
      if (i === 0) {
        revived.soldiers[i].alive = true;
        revived.soldiers[i].hp = Math.round(maxHp * 0.65);
      } else {
        revived.soldiers[i].alive = false;
        revived.soldiers[i].hp = 0;
      }
    }

    this.emitEvent({ type: 'unit_rescued', team: downed.team, unitName: def.shortName, pos: { ...revived.pos } });
    this.emitEvent({
      type: 'alert',
      team: downed.team,
      pos: { ...revived.pos },
      message: `¡${def.shortName} rescatada! Sobrevive gratis con 1 soldado y su veteranía (reforzá con [R]).`,
      severity: 'info',
    });
    return revived;
  }

  getTunnel(id: number): TunnelLink | undefined {
    return this.tunnels.find((t) => t.id === id && t.active);
  }

  getWire(id: number): BarbedWireState | undefined {
    return this.wires.find((w) => w.id === id && w.active);
  }

  emitEvent(ev: SimEvent): void {
    this.events.push(ev);
  }

  consumeEvents(): SimEvent[] {
    if (this.events.length === 0) return [];
    const out = this.events;
    this.events = [];
    return out;
  }

  spawnHazardZone(params: {
    kind: ActiveHazardZone['kind'];
    team: TeamId;
    pos: Vec2;
    radius: number;
    duration: number;
    dps: number;
    blocksLos: boolean;
    friendlyFire: boolean;
    canDamageArmor: boolean;
  }): ActiveHazardZone {
    const zone: ActiveHazardZone = {
      id: this.nextHazardId++,
      kind: params.kind,
      team: params.team,
      pos: clampToMap(params.pos, 3, this.map),
      radius: params.radius,
      remainingTime: params.duration,
      totalTime: params.duration,
      dps: params.dps,
      blocksLos: params.blocksLos,
      friendlyFire: params.friendlyFire,
      canDamageArmor: params.canDamageArmor,
    };
    this.hazards.push(zone);
    return zone;
  }

  spawnProjectile(params: {
    team: TeamId;
    attackerSquadId?: number;
    sourcePos: Vec2;
    targetPos: Vec2;
    targetSquadId?: number;
    targetBuildingId?: number;
    targetTunnelId?: number;
    targetAirId?: number;
    targetDownedId?: number;
    speed: number;
    damage: number;
    armorPenetration: number;
    moraleDamage: number;
    aoeRadius: number;
    damageType: WeaponStats['damageType'];
    canDamageArmor: boolean;
    buildingBonus?: number;
    ignoresCover?: boolean;
    corrodeOnHit?: boolean;
    spawnGasOnHit?: boolean;
    spawnFlameOnHit?: boolean;
    suppresses?: boolean;
    arcHeight?: number;
  }): ProjectileState {
    const distance = Math.max(0.5, dist(params.sourcePos, params.targetPos));
    const proj: ProjectileState = {
      id: this.nextProjectileId++,
      team: params.team,
      attackerSquadId: params.attackerSquadId,
      sourcePos: { ...params.sourcePos },
      pos: { ...params.sourcePos },
      targetPos: { ...params.targetPos },
      targetSquadId: params.targetSquadId,
      targetBuildingId: params.targetBuildingId,
      targetTunnelId: params.targetTunnelId,
      targetAirId: params.targetAirId,
      targetDownedId: params.targetDownedId,
      speed: params.speed,
      damage: params.damage,
      armorPenetration: params.armorPenetration,
      moraleDamage: params.moraleDamage,
      aoeRadius: params.aoeRadius,
      damageType: params.damageType,
      canDamageArmor: params.canDamageArmor,
      buildingBonus: params.buildingBonus ?? 1.0,
      ignoresCover: params.ignoresCover ?? false,
      corrodeOnHit: params.corrodeOnHit,
      spawnGasOnHit: params.spawnGasOnHit,
      spawnFlameOnHit: params.spawnFlameOnHit,
      suppresses: params.suppresses,
      arcHeight: params.arcHeight ?? (params.damageType === 'seismic' ? 9.0 : 0.45),
      progress: 0,
      distance,
    };
    this.projectiles.push(proj);
    return proj;
  }

  /**
   * Computes a squad's effective weapon factoring in passive Arsenal upgrades
   * and any special weapon manually equipped on this squad!
   */
  getEffectiveWeapon(sq: SquadState, def = getUnitDef(sq.defId)): WeaponStats {
    const base = def.weapon;
    const up = this.upgrades[sq.team];
    const eq = sq.equippedWeapon ?? null;
    const hasVisors = sq.faction === 'felswand' && def.role !== 'vehicle' && up.has('fels_lowlight_visors');

    // Per-squad equipped special weapons
    if (eq === 'fels_flamethrower') {
      return {
        name: 'Lanzallamas de Galería',
        range: 28,
        damage: 16.5,
        cooldown: 0.95,
        armorPenetration: 18,
        moraleDamage: 12,
        aoeRadius: 3.4,
        projectileSpeed: 46,
        isMelee: false,
        meleeRange: 2.5,
        meleeDamage: 14,
        meleeCooldown: 1.0,
        damageType: 'flame',
        rangeProfile: { short: 1.4, medium: 0.75 * (hasVisors ? 1.25 : 1.0), long: 0.1 },
        optimalBand: 'short',
        canDamageArmor: false,
        buildingBonus: 1.4,
        ignoresCover: true,
      };
    }

    if (eq === 'vesp_gas_launcher') {
      return {
        name: 'Lanzador de Gas Químico',
        range: 36,
        damage: 8.5,
        cooldown: 1.45,
        armorPenetration: 14,
        moraleDamage: 7,
        aoeRadius: 3.0,
        projectileSpeed: 46,
        isMelee: false,
        meleeRange: 2.4,
        meleeDamage: 9,
        meleeCooldown: 1.0,
        damageType: 'chemical',
        rangeProfile: { short: 1.15, medium: 1.0, long: 0.25 },
        optimalBand: 'medium',
        canDamageArmor: false,
        ignoresCover: true,
        spawnsMiniGas: true,
      };
    }

    if (eq === 'fels_lmg') {
      return {
        name: 'Ametralladora Ligera (Quieta)',
        range: 62,
        damage: 4.5,
        cooldown: 0.24,
        armorPenetration: 20,
        moraleDamage: 4.8,
        aoeRadius: 0,
        projectileSpeed: 108,
        isMelee: false,
        meleeRange: base.meleeRange,
        meleeDamage: base.meleeDamage,
        meleeCooldown: base.meleeCooldown,
        damageType: 'kinetic',
        rangeProfile: { short: 1.0, medium: 1.2 * (hasVisors ? 1.25 : 1.0), long: 0.72 },
        optimalBand: 'medium',
        canDamageArmor: false,
        suppresses: true,
        isMachineGun: true,
        requiresStationary: true,
      };
    }

    if (eq === 'vesp_lmg') {
      return {
        name: 'MG Ligera Dinástica (Quieta)',
        range: 68,
        damage: 4.3,
        cooldown: 0.24,
        armorPenetration: 18,
        moraleDamage: 4.8,
        aoeRadius: 0,
        projectileSpeed: 110,
        isMelee: false,
        meleeRange: base.meleeRange,
        meleeDamage: base.meleeDamage,
        meleeCooldown: base.meleeCooldown,
        damageType: 'kinetic',
        rangeProfile: { short: 0.85, medium: 1.15, long: 0.95 },
        optimalBand: 'medium',
        canDamageArmor: false,
        suppresses: true,
        isMachineGun: true,
        requiresStationary: true,
      };
    }

    let name = base.name;
    let damage = base.damage;
    let meleeDamage = base.meleeDamage;
    let armorPen = base.armorPenetration;
    let canDamageArmor = base.canDamageArmor;
    let damageType = base.damageType;
    let optimalBand = base.optimalBand;
    const rangeProfile = { ...base.rangeProfile };

    if (hasVisors) {
      rangeProfile.medium *= 1.25;
    }

    if (eq === 'fels_smg') {
      name = 'Escopetas y Subfusiles';
      rangeProfile.short *= 1.3;
      optimalBand = 'short';
    } else if (eq === 'fels_at_launcher') {
      name = 'Lanzagranadas Antitanque';
      canDamageArmor = true;
      armorPen = Math.max(armorPen, 58);
      damageType = 'explosive';
    } else if (eq === 'vesp_assault_rifle') {
      name = 'Fusiles de Asalto Dinásticos';
      rangeProfile.medium *= 1.35;
      rangeProfile.long *= 1.4;
    }

    if (sq.defId === 'vesp_levas' && up.has('vesp_war_propaganda')) {
      damage *= 1.2;
      if (meleeDamage !== undefined) meleeDamage *= 1.2;
    }

    return {
      ...base,
      name,
      damage,
      meleeDamage,
      armorPenetration: armorPen,
      canDamageArmor,
      damageType,
      optimalBand,
      rangeProfile,
    };
  }

  canSquadReinforceAtCurrentPos(sq: SquadState): boolean {
    const hq = this.getHQ(sq.team);
    if (hq && hq.hp > 0 && dist(sq.pos, hq.pos) <= ECONOMY_CONFIG.reinforceRadiusFromHq) {
      return true;
    }
    // Felswand Transport Drill forward mobile reinforcement aura (self or allied Transport Drill)!
    for (const ally of this.squads) {
      if (!this.isAllied(ally.team, sq.team) || ally.id === sq.id || ally.underground) continue;
      if (!ally.soldiers.some((s) => s.alive)) continue;
      const aDef = getUnitDef(ally.defId);
      if (aDef.reinforceAuraRadius && dist(sq.pos, ally.pos) <= aDef.reinforceAuraRadius) {
        return true;
      }
    }
    return false;
  }

  dispatch(cmd: GameCommand): AbilityResult {
    if (this.winner !== null) return { ok: false, reason: 'La partida ya terminó.' };

    switch (cmd.type) {
      case 'move':
      case 'attack_move': {
        const count = cmd.squadIds.length;
        const spreadOffsets = computeFormationOffsets(count, 5.2);
        // If ordering infantry onto a cover wall, spread ALL squads neatly along the SAME safe side of the wall!
        const sharedCoverWall = computeCoverSlots(cmd.targetPos, Math.max(1, count), 4.8, this.map);
        cmd.squadIds.forEach((id, idx) => {
          const sq = this.getSquad(id);
          if (!sq || sq.team !== cmd.team || sq.underground || sq.isRetreating || sq.embarkedInSquadId !== null)
            return;
          if (sq.moraleState === 'routing') return;
          if (sq.digging) sq.digging = null;

          const def = getUnitDef(sq.defId);
          const mode: NavMode = def.role === 'vehicle' ? 'vehicle' : 'infantry';
          const off = spreadOffsets[idx] ?? { x: 0, z: 0 };
          let rawDest: Vec2;
          let exactCoverAnchor: Vec2 | null = null;
          if (def.role !== 'vehicle' && sharedCoverWall && sharedCoverWall.slots[idx]) {
            rawDest = { ...sharedCoverWall.slots[idx] };
            exactCoverAnchor = resolveObstacleCollision(rawDest, 0.85, false, this.map);
          } else {
            rawDest = {
              x: cmd.targetPos.x + off.x,
              z: cmd.targetPos.z + off.z,
            };
            const localCover = def.role !== 'vehicle' ? computeCoverSlots(rawDest, 1, 4.6, this.map) : null;
            if (localCover) exactCoverAnchor = resolveObstacleCollision(localCover.slots[0], 0.85, false, this.map);
          }
          const navDest = this.nav.findNearestWalkablePos(rawDest, mode);
          const path = this.nav.findPath(sq.pos, navDest, mode);
          if (exactCoverAnchor) {
            path.push(exactCoverAnchor);
          }
          sq.order = { type: cmd.type, targetPos: exactCoverAnchor ?? navDest };
          sq.path = path;
        });
        return { ok: true };
      }

      case 'attack_target':
      case 'melee_charge': {
        const targetBuildingId =
          cmd.targetBuildingId ??
          (cmd.targetHqTeam !== undefined ? this.getHQ(cmd.targetHqTeam)?.id : undefined);

        for (const id of cmd.squadIds) {
          const sq = this.getSquad(id);
          if (!sq || sq.team !== cmd.team || sq.underground || sq.isRetreating || sq.embarkedInSquadId !== null)
            continue;
          if (sq.moraleState === 'routing') continue;
          if (sq.digging) sq.digging = null;

          sq.order = {
            type: cmd.type,
            targetSquadId: cmd.targetSquadId,
            targetBuildingId,
            targetTunnelId: cmd.targetTunnelId,
          };
          sq.path = [];
        }
        return { ok: true };
      }

      case 'retreat': {
        const hq = this.getHQ(cmd.team);
        if (!hq || hq.hp <= 0) return { ok: false, reason: 'Cuartel destruido.' };
        const rally = hq.rallyPoint;
        for (const id of cmd.squadIds) {
          const sq = this.getSquad(id);
          if (!sq || sq.team !== cmd.team || sq.underground || sq.isRetreating || sq.embarkedInSquadId !== null)
            continue;
          if (sq.digging) sq.digging = null;
          this.cancelReinforcements(sq);
          sq.isRetreating = true;
          sq.isConstructing = false;
          sq.status.steelWallTimer = 0;
          sq.status.suppressedTimer = 0;
          sq.order = { type: 'retreat', targetPos: { ...rally } };
          sq.path = this.nav.findPath(sq.pos, rally, 'retreat');
        }
        return { ok: true };
      }

      case 'reinforce_squad': {
        const res = this.resources[cmd.team];
        let queuedAny = false;
        let lastReason = 'No se requiere refuerzo.';

        for (const id of cmd.squadIds) {
          const sq = this.getSquad(id);
          if (!sq || sq.team !== cmd.team || sq.underground || sq.isRetreating || sq.embarkedInSquadId !== null)
            continue;
          if (sq.moraleState === 'routing') {
            lastReason = 'Escuadra en pánico.';
            continue;
          }
          const def = getUnitDef(sq.defId);
          if (def.squadSize <= 1) {
            lastReason = 'Los vehículos no se refuerzan por soldados.';
            continue;
          }
          if (!this.canSquadReinforceAtCurrentPos(sq)) {
            lastReason = 'Acercá la escuadra a tu Cuartel o a un Taladro de Transporte para reforzar.';
            continue;
          }
          const deadCount = sq.soldiers.filter((s) => !s.alive).length;
          if (deadCount - sq.reinforceQueue <= 0) {
            lastReason = 'La escuadra ya está completa o con todos sus refuerzos en cola.';
            continue;
          }
          const cost = getReinforceCost(def);
          if (res.req < cost.req || res.alloy < cost.alloy) {
            lastReason = `Recursos insuficientes para reforzar (${cost.req}R${cost.alloy ? ` ${cost.alloy}A` : ''}).`;
            continue;
          }
          res.req -= cost.req;
          res.alloy -= cost.alloy;
          sq.reinforceQueue++;
          if (sq.reinforceTimer <= 0) {
            sq.reinforceDuration = cost.time;
            sq.reinforceTimer = cost.time;
          }
          queuedAny = true;
        }
        return queuedAny ? { ok: true } : { ok: false, reason: lastReason };
      }

      case 'stop': {
        for (const id of cmd.squadIds) {
          const sq = this.getSquad(id);
          if (!sq || sq.team !== cmd.team || sq.underground || sq.isRetreating || sq.embarkedInSquadId !== null)
            continue;
          if (sq.moraleState === 'routing') continue;
          if (sq.digging) sq.digging = null;
          sq.order = { type: 'idle' };
          sq.path = [];
        }
        return { ok: true };
      }

      case 'enter_tunnel': {
        const tunnel = this.getTunnel(cmd.tunnelId);
        if (!tunnel || tunnel.team !== cmd.team) return { ok: false, reason: 'Túnel no válido.' };
        const entryPt = cmd.end === 'entry' ? tunnel.entryPos : tunnel.exitPos;
        for (const id of cmd.squadIds) {
          const sq = this.getSquad(id);
          if (!sq || sq.team !== cmd.team || sq.underground || sq.isRetreating || sq.embarkedInSquadId !== null)
            continue;
          const def = getUnitDef(sq.defId);
          if (!def.canUseTunnels || sq.moraleState === 'routing') continue;
          if (sq.digging) sq.digging = null;
          sq.order = {
            type: 'enter_tunnel',
            targetTunnelId: tunnel.id,
            tunnelEnd: cmd.end,
            targetPos: { ...entryPt },
          };
          sq.path = this.nav.findPath(sq.pos, entryPt, 'infantry');
        }
        return { ok: true };
      }

      case 'embark_transport': {
        const transport = this.getSquad(cmd.transportSquadId);
        if (!transport || transport.team !== cmd.team || transport.underground) {
          return { ok: false, reason: 'Transporte no disponible.' };
        }
        const tDef = getUnitDef(transport.defId);
        if (!tDef.transportCapacity) return { ok: false, reason: 'Esa unidad no puede transportar tropas.' };
        if (transport.cargoSquadIds.length >= tDef.transportCapacity) {
          return { ok: false, reason: 'Taladro de Transporte lleno (máx. 2 escuadras).' };
        }

        let orderedAny = false;
        for (const id of cmd.squadIds) {
          const sq = this.getSquad(id);
          if (!sq || sq.team !== cmd.team || sq.id === transport.id || sq.underground || sq.isRetreating)
            continue;
          const sDef = getUnitDef(sq.defId);
          if (sDef.role === 'vehicle' || sq.embarkedInSquadId !== null) continue;
          sq.order = { type: 'embark', targetSquadId: transport.id };
          sq.path = this.nav.findPath(sq.pos, transport.pos, 'infantry');
          orderedAny = true;
        }
        return orderedAny ? { ok: true } : { ok: false, reason: 'Solo infantería puede embarcar.' };
      }

      case 'disembark_transport': {
        const transport = this.getSquad(cmd.transportSquadId);
        if (!transport || transport.team !== cmd.team || transport.underground) {
          return { ok: false, reason: 'Transporte bajo tierra o no disponible.' };
        }
        if (transport.cargoSquadIds.length === 0) {
          return { ok: false, reason: 'No hay escuadras embarcadas.' };
        }
        this.unloadTransportCargo(transport, false);
        return { ok: true };
      }

      case 'build_structure': {
        const builder = this.getSquad(cmd.squadId);
        if (!builder || builder.team !== cmd.team || builder.underground || builder.isRetreating) {
          return { ok: false, reason: 'Zapadores no disponibles.' };
        }
        const uDef = getUnitDef(builder.defId);
        if (!uDef.canBuild) return { ok: false, reason: 'Solo los Zapadores pueden construir.' };
        if (cmd.kind === 'hq') return { ok: false, reason: 'No podés construir otro Cuartel.' };
        if (cmd.kind === 'tier2' && !this.getBuildingByKind(cmd.team, 'arsenal', true)) {
          const arsDef = getBuildingDef(builder.faction, 'arsenal');
          return {
            ok: false,
            reason: `Primero tenés que construir ${arsDef.name} [F4] antes de levantar F2.`,
          };
        }
        if (cmd.kind === 'tier3' && !this.getBuildingByKind(cmd.team, 'tier2', true)) {
          const t2Def = getBuildingDef(builder.faction, 'tier2');
          return {
            ok: false,
            reason: `Primero tenés que construir ${t2Def.name} [F2] antes de levantar el Taller F3.`,
          };
        }

        const bDef = getBuildingDef(builder.faction, cmd.kind);
        const existingCount = this.buildings.filter(
          (b) => b.team === cmd.team && b.kind === cmd.kind && b.hp > 0
        ).length;
        if (existingCount >= bDef.maxCount) {
          return {
            ok: false,
            reason: `Límite alcanzado para ${bDef.name} (máx. ${bDef.maxCount}).`,
          };
        }

        const res = this.resources[cmd.team];
        const bPop = bDef.popCost ?? 0;
        if (bPop > 0 && res.popUsed + bPop > res.popMax) {
          return {
            ok: false,
            reason: `Población insuficiente para ${bDef.shortName} (requiere ${bPop} Pob).`,
          };
        }
        if (res.req < bDef.costReq || res.alloy < bDef.costAlloy || res.nacar < bDef.costNacar) {
          return { ok: false, reason: 'Recursos insuficientes para construir.' };
        }

        const placePos = this.nav.findNearestWalkablePos(cmd.targetPos, 'infantry');
        // Ensure no overlap with other buildings or strategic points
        for (const other of this.buildings) {
          if (other.hp <= 0) continue;
          if (dist(placePos, other.pos) < other.radius + bDef.radius + 3.5) {
            return { ok: false, reason: 'Terreno obstruido por otro edificio.' };
          }
        }
        for (const sp of this.strategicPoints) {
          if (dist(placePos, sp.pos) < sp.radius + bDef.radius) {
            return { ok: false, reason: 'No podés construir encima de un punto de captura.' };
          }
        }

        res.req -= bDef.costReq;
        res.alloy -= bDef.costAlloy;
        res.nacar -= bDef.costNacar;

        const building = this.createBuilding(
          cmd.team,
          builder.faction,
          cmd.kind,
          placePos,
          false,
          undefined,
          cmd.facing
        );
        this.nav.rebuildDynamicLayers(this.buildings, this.wires);
        this.recomputeEconomyAndPop();

        builder.order = {
          type: 'build_structure',
          targetBuildingId: building.id,
          targetPos: { ...building.pos },
          buildKind: cmd.kind,
        };
        builder.path = this.nav.findPath(builder.pos, building.pos, 'infantry');
        return { ok: true };
      }

      case 'resume_construction': {
        let ordered = false;
        if (cmd.buildingId !== undefined) {
          const b = this.getBuilding(cmd.buildingId);
          if (!b || b.team !== cmd.team || b.built) {
            return { ok: false, reason: 'Ese edificio ya está terminado o no es tuyo.' };
          }
          for (const id of cmd.squadIds) {
            const sq = this.getSquad(id);
            if (!sq || sq.team !== cmd.team || sq.underground || sq.isRetreating || sq.embarkedInSquadId !== null)
              continue;
            if (!getUnitDef(sq.defId).canBuild) continue;
            if (sq.digging) sq.digging = null;
            sq.order = {
              type: 'build_structure',
              targetBuildingId: b.id,
              targetPos: { ...b.pos },
              buildKind: b.kind,
            };
            sq.path = this.nav.findPath(sq.pos, b.pos, 'infantry');
            ordered = true;
          }
          return ordered ? { ok: true } : { ok: false, reason: 'Solo los Zapadores pueden retomar construcciones.' };
        }
        if (cmd.wireId !== undefined) {
          const w = this.getWire(cmd.wireId);
          if (!w || w.team !== cmd.team || w.built) {
            return { ok: false, reason: 'Ese alambrado ya está terminado.' };
          }
          const mid: Vec2 = { x: (w.a.x + w.b.x) * 0.5, z: (w.a.z + w.b.z) * 0.5 };
          for (const id of cmd.squadIds) {
            const sq = this.getSquad(id);
            if (!sq || sq.team !== cmd.team || sq.underground || sq.isRetreating || sq.embarkedInSquadId !== null)
              continue;
            if (!getUnitDef(sq.defId).canBuild) continue;
            if (sq.digging) sq.digging = null;
            sq.order = { type: 'build_wire', targetWireId: w.id, targetPos: mid };
            sq.path = this.nav.findPath(sq.pos, mid, 'infantry');
            ordered = true;
          }
          return ordered ? { ok: true } : { ok: false, reason: 'Solo los Zapadores pueden retomar alambrado.' };
        }
        return { ok: false, reason: 'Sin obra válida para retomar.' };
      }

      case 'build_wire': {
        const builder = this.getSquad(cmd.squadId);
        if (!builder || builder.team !== cmd.team || builder.underground || builder.isRetreating) {
          return { ok: false, reason: 'Zapadores no disponibles.' };
        }
        if (!getUnitDef(builder.defId).canBuild) {
          return { ok: false, reason: 'Solo los Zapadores colocan alambrado.' };
        }
        const res = this.resources[cmd.team];
        if (res.req < ECONOMY_CONFIG.wireCostReq) {
          return { ok: false, reason: `Necesitás ${ECONOMY_CONFIG.wireCostReq} Requisa.` };
        }

        const activeWires = this.wires.filter((w) => w.active && w.team === cmd.team);
        if (activeWires.length >= 12) {
          return { ok: false, reason: 'Límite máximo de 12 tramos de alambrado.' };
        }

        const center = clampToMap(cmd.targetPos, 6, this.map);
        const angle =
          cmd.facingAngle ??
          Math.atan2(center.z - builder.pos.z, center.x - builder.pos.x) + Math.PI / 2;
        const half = ECONOMY_CONFIG.wireLength * 0.5;
        const a: Vec2 = clampToMap(
          { x: center.x - Math.cos(angle) * half, z: center.z - Math.sin(angle) * half },
          4,
          this.map
        );
        const b: Vec2 = clampToMap(
          { x: center.x + Math.cos(angle) * half, z: center.z + Math.sin(angle) * half },
          4,
          this.map
        );

        res.req -= ECONOMY_CONFIG.wireCostReq;
        const wire: BarbedWireState = {
          id: this.nextWireId++,
          team: cmd.team,
          a,
          b,
          hp: ECONOMY_CONFIG.wireHp,
          maxHp: ECONOMY_CONFIG.wireHp,
          built: false,
          buildProgress: 0,
          active: true,
        };
        this.wires.push(wire);

        builder.order = { type: 'build_wire', targetWireId: wire.id, targetPos: center };
        builder.path = this.nav.findPath(builder.pos, center, 'infantry');
        return { ok: true };
      }

      case 'cut_wire': {
        const wire = this.getWire(cmd.wireId);
        if (!wire) return { ok: false, reason: 'Alambrado no encontrado.' };
        const mid: Vec2 = { x: (wire.a.x + wire.b.x) * 0.5, z: (wire.a.z + wire.b.z) * 0.5 };
        let ordered = false;
        for (const id of cmd.squadIds) {
          const sq = this.getSquad(id);
          if (!sq || sq.team !== cmd.team || sq.underground || sq.isRetreating) continue;
          if (!getUnitDef(sq.defId).canCutWire) continue;
          sq.order = { type: 'cut_wire', targetWireId: wire.id, targetPos: mid };
          sq.path = this.nav.findPath(sq.pos, mid, 'retreat'); // approach right up to wire!
          ordered = true;
        }
        return ordered ? { ok: true } : { ok: false, reason: 'Solo los Zapadores pueden cortar alambrado.' };
      }

      case 'call_phosphorus': {
        if (this.getTeamFaction(cmd.team) !== 'vesp') {
          return { ok: false, reason: 'Exclusivo de las Cortes Vesp.' };
        }
        if (!this.hasUpgrade(cmd.team, 'vesp_white_phosphorus')) {
          return { ok: false, reason: 'Investigá Artillería de Fósforo Blanco en el Arsenal [F4].' };
        }
        const res = this.resources[cmd.team];
        if (res.phosphorusCooldown > 0) {
          return {
            ok: false,
            reason: `Fósforo Blanco en recarga (${Math.ceil(res.phosphorusCooldown)}s).`,
          };
        }
        if (res.nacar < ECONOMY_CONFIG.phosphorusCostNacar) {
          return {
            ok: false,
            reason: `Necesitás ${ECONOMY_CONFIG.phosphorusCostNacar} Nácar Negro.`,
          };
        }
        res.nacar -= ECONOMY_CONFIG.phosphorusCostNacar;
        res.phosphorusCooldown = ECONOMY_CONFIG.phosphorusCooldown;

        const target = clampToMap(cmd.targetPos, 8, this.map);
        this.pendingStrikes.push({
          id: this.nextStrikeId++,
          team: cmd.team,
          pos: target,
          radius: ECONOMY_CONFIG.phosphorusRadius,
          countdown: ECONOMY_CONFIG.phosphorusDelay,
          totalDelay: ECONOMY_CONFIG.phosphorusDelay,
        });
        this.emitEvent({
          type: 'phosphorus_warning',
          pos: target,
          radius: ECONOMY_CONFIG.phosphorusRadius,
          team: cmd.team,
        });
        for (const eTeam of this.getEnemiesOf(cmd.team)) {
          this.emitEvent({
            type: 'alert',
            team: eTeam,
            pos: target,
            message: '¡ALERTA! Bengala de Artillería de Fósforo Blanco detectada — ¡dispersá tus tropas!',
            severity: 'danger',
          });
        }
        this.emitEvent({
          type: 'alert',
          team: cmd.team,
          pos: target,
          message: '¡Fósforo Blanco en camino (fuego amigo letal)!',
          severity: 'warning',
        });
        return { ok: true };
      }

      case 'vtol_drop':
      case 'vtol_uav_drop':
      case 'vtol_extract':
      case 'vtol_medevac':
      case 'launch_kamikaze':
      case 'call_cas':
        return dispatchAirCommand(this, cmd);

      case 'rescue_downed': {
        const sq = this.getSquad(cmd.squadId);
        const downed = this.getDowned(cmd.downedId);
        if (!sq || sq.team !== cmd.team || sq.underground || sq.isRetreating || sq.embarkedInSquadId !== null) {
          return { ok: false, reason: 'Escuadra no disponible para rescatar.' };
        }
        if (!downed || downed.team !== cmd.team) {
          return { ok: false, reason: 'Herido no encontrado.' };
        }
        if (downed.faction === 'vesp') {
          return { ok: false, reason: 'Los Vesp no rescatan heridos (usá una Celadora para Tiro de Gracia).' };
        }
        const def = getUnitDef(sq.defId);
        if (def.role === 'vehicle' || sq.defId === 'xiscars_activos') {
          return { ok: false, reason: 'Esta unidad no puede cargar heridos.' };
        }
        if (sq.carryingDownedId) {
          return { ok: false, reason: 'Esta escuadra ya está cargando a un herido.' };
        }
        if (downed.carrierSquadId !== null || downed.vtolExtractingAirId !== null) {
          return { ok: false, reason: 'Otro aliado ya está rescatando a ese herido.' };
        }
        sq.order = { type: 'rescue_downed', targetDownedId: downed.id, targetPos: { ...downed.pos } };
        sq.path = this.nav.findPath(sq.pos, downed.pos, 'infantry');
        return { ok: true };
      }

      case 'execute_downed': {
        const sq = this.getSquad(cmd.squadId);
        const downed = this.getDowned(cmd.downedId);
        if (!sq || sq.team !== cmd.team || sq.underground || sq.isRetreating || sq.embarkedInSquadId !== null) {
          return { ok: false, reason: 'Unidad no disponible.' };
        }
        if (!downed || downed.team !== cmd.team || downed.faction !== 'vesp') {
          return { ok: false, reason: 'Solo podés dar Tiro de Gracia a un herido Vesp.' };
        }
        const def = getUnitDef(sq.defId);
        if (!def.celadoraAuraRadius) {
          return { ok: false, reason: 'Solo una Celadora o Escarabajo puede dar el Tiro de Gracia.' };
        }
        sq.order = { type: 'execute_downed', targetDownedId: downed.id, targetPos: { ...downed.pos } };
        sq.path = this.nav.findPath(sq.pos, downed.pos, def.role === 'vehicle' ? 'vehicle' : 'infantry');
        return { ok: true };
      }

      case 'finish_downed': {
        const downed = this.getDowned(cmd.downedId);
        if (!downed || !this.isEnemy(cmd.team, downed.team)) {
          return { ok: false, reason: 'Herido enemigo no encontrado.' };
        }
        let issued = false;
        for (const id of cmd.squadIds) {
          const sq = this.getSquad(id);
          if (!sq || sq.team !== cmd.team || sq.underground || sq.isRetreating || sq.embarkedInSquadId !== null)
            continue;
          sq.order = { type: 'finish_downed', targetDownedId: downed.id, targetPos: { ...downed.pos } };
          sq.path = [];
          issued = true;
        }
        return issued ? { ok: true } : { ok: false };
      }

      case 'use_ability': {
        const sq = this.getSquad(cmd.squadId);
        if (!sq || sq.team !== cmd.team) return { ok: false, reason: 'Escuadra no encontrada.' };
        return executeSquadAbility(this, sq, cmd.targetPos, cmd.targetSquadId);
      }

      case 'train_unit': {
        const def = getUnitDef(cmd.unitDefId);
        const producer = cmd.buildingId
          ? this.getBuilding(cmd.buildingId)
          : this.getBuildingByKind(cmd.team, def.producedAt, true);

        if (!producer || !producer.built || producer.team !== cmd.team) {
          const reqName = getBuildingDef(this.getTeamFaction(cmd.team), def.producedAt).name;
          return { ok: false, reason: `Requiere construir ${reqName} primero.` };
        }
        if (def.faction !== producer.faction || producer.kind !== def.producedAt) {
          return { ok: false, reason: 'Esta unidad se produce en otro edificio.' };
        }
        if (producer.queue.length >= 5) return { ok: false, reason: 'Cola de producción llena.' };
        if (def.maxAlive !== undefined) {
          const alive = this.squads.filter(
            (s) => s.team === cmd.team && s.defId === def.id && s.soldiers.some((m) => m.alive)
          ).length;
          const queued = this.buildings
            .filter((b) => b.team === cmd.team && b.hp > 0)
            .reduce((acc, b) => acc + b.queue.filter((q) => q.unitDefId === def.id).length, 0);
          if (alive + queued >= def.maxAlive) {
            return { ok: false, reason: `Solo podés tener ${def.maxAlive} ${def.shortName} a la vez.` };
          }
        }

        const res = this.resources[cmd.team];
        if (res.req < def.costReq || res.alloy < def.costAlloy || res.nacar < def.costNacar) {
          return { ok: false, reason: 'Recursos insuficientes.' };
        }
        if (res.popUsed + def.popCost > res.popMax) {
          return { ok: false, reason: 'Límite de población alcanzado.' };
        }

        res.req -= def.costReq;
        res.alloy -= def.costAlloy;
        res.nacar -= def.costNacar;
        producer.queue.push({
          unitDefId: def.id,
          remainingTime: def.trainTime,
          totalTime: def.trainTime,
        });
        this.recomputeEconomyAndPop();
        return { ok: true };
      }

      case 'cancel_production': {
        const b = cmd.buildingId
          ? this.getBuilding(cmd.buildingId)
          : this.getHQ(cmd.team);
        if (!b || b.team !== cmd.team) return { ok: false };
        const item = b.queue[cmd.queueIndex];
        if (!item) return { ok: false };
        const def = getUnitDef(item.unitDefId);
        this.resources[cmd.team].req += def.costReq;
        this.resources[cmd.team].alloy += def.costAlloy;
        this.resources[cmd.team].nacar += def.costNacar;
        b.queue.splice(cmd.queueIndex, 1);
        this.recomputeEconomyAndPop();
        return { ok: true };
      }

      case 'research_upgrade': {
        const arsenal = this.getBuildingByKind(cmd.team, 'arsenal', true);
        if (!arsenal) return { ok: false, reason: 'Construí primero el Arsenal [F4] con Zapadores.' };
        const up = getUpgradeDef(cmd.upgradeId);
        if (up.faction !== arsenal.faction) return { ok: false, reason: 'Mejora de otra facción.' };
        if (this.hasUpgrade(cmd.team, cmd.upgradeId)) return { ok: false, reason: 'Mejora ya investigada.' };
        if (arsenal.researchQueue.some((r) => r.upgradeId === cmd.upgradeId)) {
          return { ok: false, reason: 'Mejora ya en investigación.' };
        }

        const res = this.resources[cmd.team];
        if (res.req < up.costReq || res.alloy < up.costAlloy || res.nacar < up.costNacar) {
          return { ok: false, reason: 'Recursos insuficientes para investigar.' };
        }

        res.req -= up.costReq;
        res.alloy -= up.costAlloy;
        res.nacar -= up.costNacar;
        arsenal.researchQueue.push({
          upgradeId: up.id,
          remainingTime: up.researchTime,
          totalTime: up.researchTime,
        });
        return { ok: true };
      }

      case 'equip_squad_weapon': {
        const sq = this.getSquad(cmd.squadId);
        if (!sq || sq.team !== cmd.team || !sq.soldiers.some((s) => s.alive)) {
          return { ok: false, reason: 'Escuadra no encontrada.' };
        }
        if (sq.underground || sq.isRetreating || sq.embarkedInSquadId !== null) {
          return { ok: false, reason: 'La escuadra no puede equipar armas en este estado.' };
        }
        const wDef = getSquadWeaponDef(cmd.weaponId);
        if (!wDef.unitIds.includes(sq.defId)) {
          return { ok: false, reason: 'Esta escuadra no puede equipar esa arma.' };
        }
        if (wDef.requiredUpgrade && !this.hasUpgrade(cmd.team, wDef.requiredUpgrade)) {
          const reqUp = getUpgradeDef(wDef.requiredUpgrade);
          return { ok: false, reason: `Requiere investigar "${reqUp.name}" en el Arsenal [F4].` };
        }
        if (sq.equippedWeapon === cmd.weaponId) {
          return { ok: false, reason: 'Esta escuadra ya tiene equipada esa arma.' };
        }
        const res = this.resources[cmd.team];
        if (res.alloy < wDef.costAlloy || res.nacar < wDef.costNacar) {
          return {
            ok: false,
            reason: `Necesitás ${wDef.costAlloy} Aleación${wDef.costNacar > 0 ? ` y ${wDef.costNacar} Nácar Negro` : ''}.`,
          };
        }
        res.alloy -= wDef.costAlloy;
        res.nacar -= wDef.costNacar;
        sq.equippedWeapon = cmd.weaponId;
        for (const s of sq.soldiers) {
          if (s.alive) s.attackCooldown = Math.min(s.attackCooldown, 0.2);
        }
        const uDef = getUnitDef(sq.defId);
        this.emitEvent({
          type: 'alert',
          team: cmd.team,
          pos: { ...sq.pos },
          message: `${uDef.shortName} equipada con ${wDef.shortName}.`,
          severity: 'info',
        });
        return { ok: true };
      }

      case 'set_rally': {
        const b = cmd.buildingId ? this.getBuilding(cmd.buildingId) : this.getHQ(cmd.team);
        if (!b || b.team !== cmd.team) return { ok: false };
        b.rallyPoint = this.nav.findNearestWalkablePos(cmd.targetPos, 'infantry');
        return { ok: true };
      }
    }
  }

  step(dt: number = SIM_DT): void {
    if (this.winner !== null) return;
    this.time += dt;

    this.recomputeEconomyAndPop();
    this.updateEconomy(dt);
    this.updateBuildingsAndResearch(dt);
    this.updatePendingStrikes(dt);
    this.updateStrategicPointsAndVP(dt);
    this.updateHazardZones(dt);
    updateAirUnits(this, dt); // antes de updateSquads: el cargamento embarcado sigue a la aeronave sin retraso
    this.updateSquads(dt);
    this.updateDownedUnits(dt);
    this.updateProjectiles(dt);
    this.cleanupDeadEntities();

    this.fogTickCounter++;
    if (this.fogTickCounter >= 4) {
      this.fogTickCounter = 0;
      this.fog.update(
        dt * 4,
        this.nav,
        this.buildings,
        this.squads,
        this.strategicPoints,
        this.tunnels,
        this.hazards
      );
    }

    this.checkWinConditions();
  }

  private recomputeEconomyAndPop(): void {
    for (const team of this.activePlayerIds) {
      const pState = this.players[team];
      let reqMin = ECONOMY_CONFIG.baseReqPerMin;
      let alloyMin = ECONOMY_CONFIG.baseAlloyPerMin;
      let nacarMin = ECONOMY_CONFIG.baseNacarPerMin;

      for (const sp of this.strategicPoints) {
        if (sp.owner === team) {
          reqMin += sp.reqBonusPerMin;
          alloyMin += sp.alloyBonusPerMin;
          nacarMin += sp.nacarBonusPerMin;
        }
      }

      let pop = 0;
      for (const sq of this.squads) {
        if (sq.team === team && sq.soldiers.some((s) => s.alive)) {
          pop += getUnitDef(sq.defId).popCost;
        }
      }
      for (const b of this.buildings) {
        if (b.team === team && b.hp > 0) {
          pop += getBuildingDef(b.faction, b.kind).popCost ?? 0;
          for (const q of b.queue) {
            pop += getUnitDef(q.unitDefId).popCost;
          }
        }
      }

      const aiIncomeMult =
        pState.controller === 'ai'
          ? pState.aiDifficulty === 'easy'
            ? 0.62
            : pState.aiDifficulty === 'normal'
              ? 0.85
              : 1.0
          : 1.0;

      this.resources[team].reqIncomePerMin = reqMin * aiIncomeMult;
      this.resources[team].alloyIncomePerMin = alloyMin * aiIncomeMult;
      this.resources[team].nacarIncomePerMin = nacarMin * aiIncomeMult;
      this.resources[team].popUsed = pop;
    }
  }

  private updateEconomy(dt: number): void {
    for (const team of this.activePlayerIds) {
      if (this.players[team].eliminated) continue;
      const res = this.resources[team];
      res.req += (res.reqIncomePerMin / 60) * dt;
      res.alloy += (res.alloyIncomePerMin / 60) * dt;
      res.nacar += (res.nacarIncomePerMin / 60) * dt;
      if (res.phosphorusCooldown > 0) {
        res.phosphorusCooldown = Math.max(0, res.phosphorusCooldown - dt);
      }
      if (res.vtolCooldown > 0) res.vtolCooldown = Math.max(0, res.vtolCooldown - dt);
      if (res.uavCooldown > 0) res.uavCooldown = Math.max(0, res.uavCooldown - dt);
      if (res.kamikazeCooldown > 0) res.kamikazeCooldown = Math.max(0, res.kamikazeCooldown - dt);
      if (res.casCooldown > 0) res.casCooldown = Math.max(0, res.casCooldown - dt);
    }
  }

  private updateBuildingsAndResearch(dt: number): void {
    for (const b of this.buildings) {
      if (b.hp <= 0 || !b.built) continue;

      // Unit production queue
      if (b.queue.length > 0) {
        const current = b.queue[0];
        current.remainingTime -= dt;
        if (current.remainingTime <= 0) {
          b.queue.shift();
          const fwd = this.getForwardDirFromHq(b.team);
          const perp = Math.abs(fwd.z) < 0.01 ? { x: 0, z: 1 } : { x: -fwd.z, z: fwd.x };
          const laneOff = ((this.nextSquadId % 3) - 1) * 3.5;
          const spawnOrigin = {
            x: b.pos.x + fwd.x * (b.radius + 4.2) + perp.x * laneOff,
            z: b.pos.z + fwd.z * (b.radius + 4.2) + perp.z * laneOff,
          };
          const sq = this.spawnSquad(b.team, current.unitDefId, spawnOrigin);
          this.stats.squadsTrained[b.team]++;
          if (dist(sq.pos, b.rallyPoint) > 4) {
            const mode: NavMode = getUnitDef(sq.defId).role === 'vehicle' ? 'vehicle' : 'infantry';
            sq.order = { type: 'attack_move', targetPos: { ...b.rallyPoint } };
            sq.path = this.nav.findPath(sq.pos, b.rallyPoint, mode);
          }
        }
      }

      // Arsenal research queue
      if (b.kind === 'arsenal' && b.researchQueue.length > 0) {
        const resItem = b.researchQueue[0];
        resItem.remainingTime -= dt;
        if (resItem.remainingTime <= 0) {
          b.researchQueue.shift();
          this.completeUpgrade(b.team, resItem.upgradeId, b.pos);
        }
      }

      // Defensive weapons (HQ 360° & Pillboxes with 90° forward suppression cone!)
      const bDef = getBuildingDef(b.faction, b.kind);
      if (bDef.weapon) {
        b.attackCooldown = Math.max(0, b.attackCooldown - dt);
        if (b.attackCooldown <= 0) {
          const weapon = bDef.weapon;
          const maxRange = weapon.range + b.radius;
          const halfArc = weapon.fireArcHalfAngle;

          let closest: SquadState | null = null;
          let bestDist = maxRange;
          const coneTargets: SquadState[] = [];

          for (const sq of this.squads) {
            if (!this.isEnemy(b.team, sq.team) || sq.underground || sq.embarkedInSquadId !== null) continue;
            if (!sq.soldiers.some((s) => s.alive)) continue;
            if (!this.fog.isSquadVisibleTo(sq, b.team)) continue;
            if (getUnitDef(sq.defId).isArmored && !weapon.canDamageArmor) continue;

            const d = dist(b.pos, sq.pos);
            if (d > maxRange) continue;

            // Directional forward firing cone check (Pillbox MG!)
            if (halfArc !== undefined) {
              const angToSq = angleBetween(b.pos, sq.pos);
              if (Math.abs(shortestAngleDiff(angToSq, b.facing)) > halfArc) continue;
            }

            if (!hasLineOfFire(b.pos, sq.pos, this.map)) continue;

            coneTargets.push(sq);
            if (d <= bestDist) {
              bestDist = d;
              closest = sq;
            }
          }

          // Sin blancos terrestres: las defensas también disparan al aire (VTOL / kamikazes)
          if (!closest && canWeaponHitAir(weapon)) {
            const airHit = findAirTarget(this, b.team, b.pos, maxRange);
            if (airHit) {
              const air = airHit.air;
              const inCone =
                halfArc === undefined ||
                Math.abs(shortestAngleDiff(angleBetween(b.pos, air.pos), b.facing)) <= halfArc;
              if (inCone) {
                const dAir = dist(b.pos, air.pos);
                b.attackCooldown = weapon.cooldown;
                b.turretFacing = angleBetween(b.pos, air.pos);
                if (halfArc === undefined) b.facing = b.turretFacing;
                const rangeMultAir = getRangeEffectiveness(dAir, weapon.rangeProfile);
                this.spawnProjectile({
                  team: b.team,
                  sourcePos: { ...b.pos },
                  targetPos: { ...air.pos },
                  targetAirId: air.id,
                  speed: weapon.projectileSpeed,
                  damage: weapon.damage * rangeMultAir,
                  armorPenetration: weapon.armorPenetration,
                  moraleDamage: 0,
                  aoeRadius: 0,
                  damageType: weapon.damageType,
                  canDamageArmor: weapon.canDamageArmor,
                  arcHeight: 1.2,
                });
                this.emitEvent({
                  type: 'weapon_fire',
                  from: { ...b.pos },
                  to: { ...air.pos },
                  damageType: weapon.damageType,
                  team: b.team,
                  isMachineGun: weapon.isMachineGun,
                });
              }
            }
          }

          if (closest) {
            b.attackCooldown = weapon.cooldown;
            b.turretFacing = angleBetween(b.pos, closest.pos);
            if (halfArc === undefined) {
              b.facing = b.turretFacing;
            }

            const rangeMult = getRangeEffectiveness(bestDist, weapon.rangeProfile);
            this.spawnProjectile({
              team: b.team,
              sourcePos: { ...b.pos },
              targetPos: { ...closest.pos },
              targetSquadId: closest.id,
              speed: weapon.projectileSpeed,
              damage: weapon.damage * rangeMult,
              armorPenetration: weapon.armorPenetration,
              moraleDamage: weapon.moraleDamage * rangeMult,
              aoeRadius: weapon.aoeRadius,
              damageType: weapon.damageType,
              canDamageArmor: weapon.canDamageArmor,
              arcHeight: 1.2,
            });
            this.emitEvent({
              type: 'weapon_fire',
              from: { ...b.pos },
              to: { ...closest.pos },
              damageType: weapon.damageType,
              team: b.team,
              isMachineGun: weapon.isMachineGun,
            });

            // Heavy MG Suppression Sweep across ALL infantry squads caught in the forward cone!
            if (weapon.suppresses) {
              for (const tSq of coneTargets) {
                const tDef = getUnitDef(tSq.defId);
                if (tDef.role === 'vehicle' || tDef.suppressionImmune) continue;
                tSq.status.suppressedTimer = Math.max(tSq.status.suppressedTimer, 3.2);
                if (tSq.id !== closest.id) {
                  // Sweeping burst hits additional infantry in cone with suppression morale shock + tracers!
                  this.applyMoraleDamage(tSq, weapon.moraleDamage * 0.65);
                  tSq.inCombatTimer = Math.max(tSq.inCombatTimer, 3.0);
                  this.emitEvent({
                    type: 'weapon_fire',
                    from: { ...b.pos },
                    to: { ...tSq.pos },
                    damageType: weapon.damageType,
                    team: b.team,
                    isMachineGun: weapon.isMachineGun,
                  });
                }
              }
            }
          }
        }
      }
    }
  }

  private completeUpgrade(team: TeamId, upgradeId: UpgradeId, pos: Vec2): void {
    this.upgrades[team].add(upgradeId);
    const up = getUpgradeDef(upgradeId);

    // Vesp Propaganda de Guerra immediately boosts all living Levas squads from 7 -> 10 models & +20% HP!
    if (upgradeId === 'vesp_war_propaganda') {
      const def = getUnitDef('vesp_levas');
      const newOffsets = computeFormationOffsets(10, def.formationSpacing);
      for (const sq of this.squads) {
        if (sq.team !== team || sq.defId !== 'vesp_levas') continue;
        const vetHpMult = getVetBonuses(sq.vetLevel).hpMult;
        const newMaxHp = Math.round(def.hpPerModel * 1.2 * vetHpMult);
        for (const s of sq.soldiers) {
          const ratio = s.maxHp > 0 ? s.hp / s.maxHp : 1;
          s.maxHp = newMaxHp;
          if (s.alive) s.hp = Math.round(newMaxHp * ratio);
        }
        while (sq.soldiers.length < 10) {
          const i = sq.soldiers.length;
          const off = newOffsets[i] ?? { x: 0, z: 0 };
          sq.soldiers.push({
            id: this.nextSoldierId++,
            offsetX: off.x,
            offsetZ: off.z,
            pos: resolveObstacleCollision({ x: sq.pos.x + off.x, z: sq.pos.z + off.z }, def.radius, false, this.map),
            facing: sq.facing,
            hp: newMaxHp,
            maxHp: newMaxHp,
            alive: true,
            attackCooldown: 0.2,
            meleeCooldown: 0,
            walkPhase: i * 0.9,
          });
        }
        // Refresh formation offsets cleanly for 10 soldiers
        sq.soldiers.forEach((s, idx) => {
          s.offsetX = newOffsets[idx]?.x ?? 0;
          s.offsetZ = newOffsets[idx]?.z ?? 0;
        });
      }
    }

    this.emitEvent({ type: 'upgrade_completed', upgradeId, team });
    this.emitEvent({
      type: 'alert',
      team,
      pos: { ...pos },
      message: `Mejora completada: ${up.name}!`,
      severity: 'info',
    });
  }

  private updatePendingStrikes(dt: number): void {
    for (let i = this.pendingStrikes.length - 1; i >= 0; i--) {
      const st = this.pendingStrikes[i];
      st.countdown -= dt;
      if (st.countdown <= 0) {
        this.pendingStrikes.splice(i, 1);
        // White Phosphorus impacts BOTH enemy AND friendly units catastrophically!
        this.spawnHazardZone({
          kind: 'white_phosphorus',
          team: st.team,
          pos: st.pos,
          radius: st.radius,
          duration: ECONOMY_CONFIG.phosphorusDuration,
          dps: ECONOMY_CONFIG.phosphorusDps,
          blocksLos: true,
          friendlyFire: true,
          canDamageArmor: true,
        });
        this.emitEvent({
          type: 'phosphorus_strike',
          pos: { ...st.pos },
          radius: st.radius,
          team: st.team,
        });
      }
    }
  }

  private updateStrategicPointsAndVP(dt: number): void {
    for (const sp of this.strategicPoints) {
      const playerCounts: [number, number, number, number] = [0, 0, 0, 0];
      const allianceCounts = new Map<AllianceId, number>();
      const rSq = sp.radius * sp.radius;

      for (const sq of this.squads) {
        if (sq.underground || sq.isRetreating || sq.embarkedInSquadId !== null || sq.moraleState === 'routing')
          continue;
        if (!getUnitDef(sq.defId).canCapture) continue;
        const aliveCount = sq.soldiers.reduce((acc, s) => acc + (s.alive ? 1 : 0), 0);
        if (aliveCount === 0) continue;
        if (distSq(sq.pos, sp.pos) <= rSq) {
          playerCounts[sq.team] += aliveCount;
          const al = this.getAlliance(sq.team);
          allianceCounts.set(al, (allianceCounts.get(al) ?? 0) + aliveCount);
        }
      }

      const activeAlliancesOnPoint = Array.from(allianceCounts.entries()).filter(([, cnt]) => cnt > 0);
      if (activeAlliancesOnPoint.length > 1) {
        sp.contested = true;
      } else {
        sp.contested = false;
        if (activeAlliancesOnPoint.length === 1) {
          const [capturingAlliance] = activeAlliancesOnPoint[0];
          // Pick capturing player within that alliance: keep allied owner if already allied, else highest count
          let activeTeam: TeamId | null =
            sp.owner !== null && this.getAlliance(sp.owner) === capturingAlliance ? sp.owner : null;
          if (activeTeam === null) {
            let bestCnt = -1;
            for (const pid of this.activePlayerIds) {
              if (this.getAlliance(pid) !== capturingAlliance) continue;
              if (playerCounts[pid] > bestCnt) {
                bestCnt = playerCounts[pid];
                activeTeam = pid;
              }
            }
          }

          if (activeTeam !== null) {
            const speedMult = clamp(0.85 + (allianceCounts.get(capturingAlliance) ?? 1) * 0.1, 0.9, 1.55);
            const rate = ECONOMY_CONFIG.captureBaseRate * speedMult * dt;

            if (sp.owner !== null && this.isAllied(sp.owner, activeTeam)) {
              // Allied owner: reinforce capture bar to 100%, never steal/decap ally's point!
              sp.captureProgress = Math.min(1, sp.captureProgress + rate);
              sp.capturingTeam = sp.owner;
            } else if (sp.owner !== null) {
              sp.capturingTeam = activeTeam;
              sp.captureProgress -= rate;
              if (sp.captureProgress <= 0) {
                sp.owner = null;
                sp.captureProgress = 0;
              }
            } else {
              if (
                sp.capturingTeam !== null &&
                this.isEnemy(sp.capturingTeam, activeTeam) &&
                sp.captureProgress > 0
              ) {
                sp.captureProgress = Math.max(0, sp.captureProgress - rate);
                if (sp.captureProgress === 0) sp.capturingTeam = activeTeam;
              } else {
                sp.capturingTeam = activeTeam;
                sp.captureProgress += rate;
                if (sp.captureProgress >= 1) {
                  sp.captureProgress = 1;
                  sp.owner = activeTeam;
                  this.emitEvent({
                    type: 'point_captured',
                    pointId: sp.id,
                    owner: activeTeam,
                    pos: { ...sp.pos },
                  });
                  for (const allyId of this.getAlliesOf(activeTeam)) {
                    this.emitEvent({
                      type: 'alert',
                      team: allyId,
                      pos: { ...sp.pos },
                      message: `${sp.name} asegurado.`,
                      severity: 'info',
                    });
                  }
                  for (const enemyId of this.getEnemiesOf(activeTeam)) {
                    this.emitEvent({
                      type: 'alert',
                      team: enemyId,
                      pos: { ...sp.pos },
                      message: `¡El enemigo capturó ${sp.name}!`,
                      severity: 'warning',
                    });
                  }
                }
              }
            }
          }
        }
      }
    }

    // Victory Point drain counts ONLY the 3 VP points (A, B, C), summed per living Alliance!
    if (this.gameMode === 'skirmish_vp') {
      const livingAlliances = this.getSurvivingAlliances();
      if (livingAlliances.length >= 2) {
        const vpCounts = new Map<AllianceId, number>();
        for (const al of livingAlliances) vpCounts.set(al, 0);

        for (const sp of this.strategicPoints) {
          if (sp.kind !== 'vp' || sp.owner === null) continue;
          const al = this.getAlliance(sp.owner);
          if (vpCounts.has(al)) {
            vpCounts.set(al, (vpCounts.get(al) ?? 0) + 1);
          }
        }

        let maxVps = -1;
        let leader: AllianceId | null = null;
        let tie = false;
        for (const [al, cnt] of vpCounts) {
          if (cnt > maxVps) {
            maxVps = cnt;
            leader = al;
            tie = false;
          } else if (cnt === maxVps) {
            tie = true;
          }
        }

        if (!tie && leader !== null && maxVps >= 2) {
          const drain =
            maxVps === 3 ? ECONOMY_CONFIG.vpDrainThreePointsPerSec : ECONOMY_CONFIG.vpDrainTwoPointsPerSec;
          for (const al of livingAlliances) {
            if (al !== leader) {
              this.allianceVp[al] = Math.max(0, this.allianceVp[al] - drain * dt);
              if (this.allianceVp[al] <= 0) {
                for (const pid of this.activePlayerIds) {
                  if (this.getAlliance(pid) === al && !this.players[pid].eliminated) {
                    this.players[pid].eliminated = true;
                  }
                }
              }
            }
          }
        }
      }

      // Sync alliance VP back to each player's TeamResources for HUD compatibility
      for (const pid of this.activePlayerIds) {
        this.resources[pid].victoryPoints = this.allianceVp[this.getAlliance(pid)];
      }
    }
  }

  private updateHazardZones(dt: number): void {
    for (let i = this.hazards.length - 1; i >= 0; i--) {
      const zone = this.hazards[i];
      zone.remainingTime -= dt;
      if (zone.remainingTime <= 0) {
        this.hazards.splice(i, 1);
        continue;
      }

      const rSq = zone.radius * zone.radius;
      for (const sq of this.squads) {
        if (sq.underground || sq.embarkedInSquadId !== null) continue;
        if (distSq(sq.pos, zone.pos) > rSq + 9) continue;

        const def = getUnitDef(sq.defId);

        // White Phosphorus burns EVERYTHING (allies & enemies, infantry & vehicles!)
        if (zone.kind === 'white_phosphorus') {
          const dmgMult = def.isArmored ? 0.55 : 1.0;
          for (const s of sq.soldiers) {
            if (!s.alive) continue;
            if (distSq(s.pos, zone.pos) <= rSq) {
              s.hp -= zone.dps * dmgMult * dt;
              if (s.hp <= 0) {
                s.hp = 0;
                s.alive = false;
                sq.lastFatalHeavyBlast = true;
                this.onSoldierKilled(sq, zone.team);
              }
            }
          }
          sq.lastDamagedTime = this.time;
          sq.inCombatTimer = Math.max(sq.inCombatTimer, 2.5);
          this.applyMoraleDamage(sq, 18 * dt);
          continue;
        }

        // Toxic gas & flame do NOT hurt allies (and toxic gas doesn't hurt armored vehicles)
        if (!zone.friendlyFire && this.isAllied(sq.team, zone.team)) continue;
        if (def.isArmored && !zone.canDamageArmor) continue;

        const resist = zone.kind === 'toxic_gas' ? def.gasResistance : 0;
        const effectiveDps = zone.dps * (1 - resist);
        if (effectiveDps > 0.2) {
          for (const s of sq.soldiers) {
            if (!s.alive) continue;
            if (distSq(s.pos, zone.pos) <= rSq) {
              s.hp -= effectiveDps * dt;
              if (s.hp <= 0) {
                s.hp = 0;
                s.alive = false;
                this.onSoldierKilled(sq, zone.team);
              }
            }
          }
          sq.lastDamagedTime = this.time;
          sq.inCombatTimer = Math.max(sq.inCombatTimer, 2.0);
          if (zone.kind === 'toxic_gas' && sq.faction !== 'vesp') {
            sq.status.slowedTimer = Math.max(sq.status.slowedTimer, 0.4);
            this.applyMoraleDamage(sq, 4.0 * dt);
          } else if (zone.kind === 'flame') {
            this.applyMoraleDamage(sq, 8.0 * dt);
          }
        }
      }
    }
  }

  private updateSquads(dt: number): void {
    // Pre-cache Celadora/Escarabajo auras & Escarabajo mobile cover sources (shared across Alliance!)
    const celadoraAuras = new Map<AllianceId, Array<{ pos: Vec2; radius: number }>>();
    const mobileCovers = new Map<AllianceId, Array<{ pos: Vec2; radius: number }>>();
    for (const al of this.activeAlliances) {
      celadoraAuras.set(al, []);
      mobileCovers.set(al, []);
    }

    for (const sq of this.squads) {
      if (sq.underground || sq.embarkedInSquadId !== null) continue;
      if (!sq.soldiers.some((s) => s.alive)) continue;
      const def = getUnitDef(sq.defId);
      const al = this.getAlliance(sq.team);
      if (def.celadoraAuraRadius) {
        celadoraAuras.get(al)?.push({ pos: sq.pos, radius: def.celadoraAuraRadius });
      }
      if (def.mobileCoverRadius) {
        mobileCovers.get(al)?.push({ pos: sq.pos, radius: def.mobileCoverRadius });
      }
    }

    for (const sq of this.squads) {
      const living = sq.soldiers.filter((s) => s.alive);
      if (living.length === 0) continue;

      // Embarked squads ride safely inside their Transport Drill
      if (sq.embarkedInSquadId !== null) {
        // Ids negativos = a bordo de una aeronave VTOL (ver air.ts)
        if (sq.embarkedInSquadId < 0) {
          const air = this.getAir(-sq.embarkedInSquadId);
          if (!air) {
            sq.embarkedInSquadId = null;
          } else {
            sq.pos.x = air.pos.x;
            sq.pos.z = air.pos.z;
            sq.isMoving = true;
            continue;
          }
        }
      }
      if (sq.embarkedInSquadId !== null) {
        const transport = this.getSquad(sq.embarkedInSquadId);
        if (!transport || !transport.soldiers.some((s) => s.alive)) {
          sq.embarkedInSquadId = null;
        } else {
          sq.pos.x = transport.pos.x;
          sq.pos.z = transport.pos.z;
          sq.isMoving = transport.isMoving;
          continue;
        }
      }

      const def = getUnitDef(sq.defId);
      const navMode: NavMode = def.role === 'vehicle' ? 'vehicle' : 'infantry';
      sq.isConstructing = false;

      if (sq.abilityCooldown > 0) sq.abilityCooldown = Math.max(0, sq.abilityCooldown - dt);
      if (sq.inCombatTimer > 0) sq.inCombatTimer = Math.max(0, sq.inCombatTimer - dt);

      sq.status.steelWallTimer = Math.max(0, sq.status.steelWallTimer - dt);
      sq.status.fervorTimer = Math.max(0, sq.status.fervorTimer - dt);
      sq.status.corrodedTimer = Math.max(0, sq.status.corrodedTimer - dt);
      sq.status.slowedTimer = Math.max(0, sq.status.slowedTimer - dt);
      sq.status.suppressedTimer = Math.max(0, sq.status.suppressedTimer - dt);
      sq.status.revealedTimer = Math.max(0, sq.status.revealedTimer - dt);

      // Continuous morale pressure while pinned down by MG suppression
      if (sq.status.suppressedTimer > 0 && !sq.isRetreating && def.role !== 'vehicle') {
        this.applyMoraleDamage(sq, 6.5 * dt);
      }

      // Xiscar Autómata: demoralizing presence (enemy infantry) + nanobot self-repair
      if (def.role !== 'vehicle' && !sq.underground) {
        for (const src of this.squads) {
          if (!this.isEnemy(sq.team, src.team) || src.underground || src.embarkedInSquadId !== null) continue;
          const sDef = getUnitDef(src.defId);
          if (!sDef.demoralizeRadius || !src.soldiers.some((m) => m.alive)) continue;
          if (dist(src.pos, sq.pos) <= sDef.demoralizeRadius) {
            this.applyMoraleDamage(sq, 12.0 * dt);
          }
        }
      }
      if (def.regenPerSec && sq.lastDamagedTime < this.time - 3.0) {
        for (const m of living) {
          if (m.hp < m.maxHp) m.hp = Math.min(m.maxHp, m.hp + def.regenPerSec * dt);
        }
      }

      // Update directional & mobile Escarabajo cover indicator
      if (def.role === 'vehicle' || sq.underground || sq.isRetreating) {
        sq.coverLevel = 'none';
      } else {
        let threatPos: Vec2 = this.getNearestEnemyPos(sq.team, sq.pos);
        let bestEnemyD = 42;
        for (const e of this.squads) {
          if (!this.isEnemy(sq.team, e.team) || e.underground || e.embarkedInSquadId !== null) continue;
          if (!e.soldiers.some((s) => s.alive)) continue;
          const ed = dist(sq.pos, e.pos);
          if (ed < bestEnemyD) {
            bestEnemyD = ed;
            threatPos = e.pos;
          }
        }
        sq.coverLevel = evaluatePositionCover(
          sq.pos,
          threatPos,
          mobileCovers.get(this.getAlliance(sq.team)),
          this.map
        );
      }

      // Base / Transport healing aura out of combat
      const myHq = this.getHQ(sq.team);
      if (sq.inCombatTimer <= 0 && !sq.underground && this.canSquadReinforceAtCurrentPos(sq)) {
        for (const s of living) {
          if (s.hp < s.maxHp) s.hp = Math.min(s.maxHp, s.hp + 14 * dt);
        }
      }

      // Reinforcement queue processing
      if (sq.reinforceQueue > 0) {
        if (sq.underground || !this.canSquadReinforceAtCurrentPos(sq)) {
          this.cancelReinforcements(sq);
        } else {
          const reinforceRate =
            this.cohesionEnabled && this.resources[sq.team].cohesion < COHESION_CONFIG.lowThreshold
              ? COHESION_CONFIG.lowReinforceSpeedMult
              : 1.0;
          sq.reinforceTimer -= dt * reinforceRate;
          if (sq.reinforceTimer <= 0) {
            const deadSoldier = sq.soldiers.find((s) => !s.alive);
            sq.reinforceQueue--;
            if (deadSoldier) {
              const hasProp = sq.defId === 'vesp_levas' && this.hasUpgrade(sq.team, 'vesp_war_propaganda');
              const baseHp = hasProp ? def.hpPerModel * 1.2 : def.hpPerModel;
              const vetHp = Math.round(baseHp * getVetBonuses(sq.vetLevel).hpMult);
              deadSoldier.alive = true;
              deadSoldier.maxHp = vetHp;
              deadSoldier.hp = vetHp;
              deadSoldier.pos = resolveObstacleCollision(
                { x: sq.pos.x + deadSoldier.offsetX, z: sq.pos.z + deadSoldier.offsetZ },
                def.radius,
                false,
                this.map
              );
              this.emitEvent({
                type: 'squad_reinforced',
                pos: { ...sq.pos },
                team: sq.team,
                squadId: sq.id,
              });
            }
            const stillDead = sq.soldiers.some((s) => !s.alive);
            if (sq.reinforceQueue > 0 && stillDead) {
              const cost = getReinforceCost(def);
              sq.reinforceDuration = cost.time;
              sq.reinforceTimer = cost.time;
            } else {
              if (sq.reinforceQueue > 0) this.cancelReinforcements(sq);
              sq.reinforceTimer = 0;
              sq.reinforceDuration = 0;
            }
          }
        }
      }

      // Morale recovery & state machine
      const nearCeladora = (celadoraAuras.get(this.getAlliance(sq.team)) ?? []).some(
        (c) => dist(c.pos, sq.pos) <= c.radius
      );
      if (sq.inCombatTimer <= 0) {
        sq.morale = Math.min(sq.moraleMax, sq.morale + (nearCeladora ? 16 : 9) * dt);
      } else if (nearCeladora && sq.moraleState !== 'routing') {
        sq.morale = Math.min(sq.moraleMax, sq.morale + 3.8 * dt);
      }

      if (sq.status.fervorTimer > 0) {
        sq.morale = sq.moraleMax;
        sq.moraleState = 'fervor';
      } else if (sq.moraleState === 'routing') {
        if (sq.morale >= sq.moraleMax * 0.45) {
          sq.moraleState = 'steady';
          sq.order = { type: 'idle' };
          sq.path = [];
        }
      } else if (sq.morale <= 0) {
        sq.moraleState = 'routing';
        sq.digging = null;
        if (myHq) {
          sq.order = { type: 'move', targetPos: { ...myHq.rallyPoint } };
          sq.path = this.nav.findPath(sq.pos, myHq.rallyPoint, 'retreat');
        }
      } else if (sq.morale < sq.moraleMax * 0.35) {
        sq.moraleState = 'wavering';
      } else {
        sq.moraleState = 'steady';
      }

      // Vehicles automatically crush barbed wire when driving over it!
      if (def.crushesWire && !sq.underground) {
        let crushedAny = false;
        for (const w of this.wires) {
          if (!w.active) continue;
          const abx = w.b.x - w.a.x;
          const abz = w.b.z - w.a.z;
          const lenSq = abx * abx + abz * abz;
          if (lenSq < 1e-4) continue;
          const t = clamp(((sq.pos.x - w.a.x) * abx + (sq.pos.z - w.a.z) * abz) / lenSq, 0, 1);
          const cx = w.a.x + abx * t;
          const cz = w.a.z + abz * t;
          if (Math.hypot(sq.pos.x - cx, sq.pos.z - cz) <= def.radius + 1.4) {
            w.active = false;
            crushedAny = true;
            this.emitEvent({ type: 'wire_cut', pos: { x: cx, z: cz } });
          }
        }
        if (crushedAny) {
          this.nav.rebuildDynamicLayers(this.buildings, this.wires);
        this.recomputeEconomyAndPop();
        }
      }

      // 1) Digging tunnel channel
      if (sq.digging) {
        sq.isMoving = false;
        sq.digging.elapsed += dt;
        if (!sq.digging.warningEmitted && sq.digging.elapsed >= sq.digging.duration - 2.0) {
          sq.digging.warningEmitted = true;
          this.emitEvent({ type: 'tunnel_warning', pos: { ...sq.digging.exitPos }, team: sq.team });
          for (const eTeam of this.getEnemiesOf(sq.team)) {
            this.emitEvent({
              type: 'alert',
              team: eTeam,
              pos: { ...sq.digging.exitPos },
              message: '¡Temblores sísmicos detectados! Un túnel Felswand está por abrirse.',
              severity: 'danger',
            });
          }
        }
        if (sq.digging.elapsed >= sq.digging.duration) {
          this.openTunnel(sq.team, sq.digging.entryPos, sq.digging.exitPos);
          sq.digging = null;
          sq.order = { type: 'idle' };
        }
        continue;
      }

      // 2) Underground transit (Tunnel OR Transport Drill Burrow — NO tunnel left behind for Drill!)
      if (sq.underground) {
        sq.isMoving = true;
        sq.underground.elapsed += dt;
        const t = clamp(sq.underground.elapsed / sq.underground.duration, 0, 1);
        sq.pos.x = lerp(sq.underground.startPos.x, sq.underground.destPos.x, t);
        sq.pos.z = lerp(sq.underground.startPos.z, sq.underground.destPos.z, t);

        if (!sq.underground.warningEmitted && sq.underground.elapsed >= sq.underground.duration - 1.1) {
          sq.underground.warningEmitted = true;
          this.emitEvent({ type: 'tunnel_warning', pos: { ...sq.underground.destPos }, team: sq.team });
        }

        if (sq.underground.elapsed >= sq.underground.duration) {
          const mode = sq.underground.mode;
          const dest = this.nav.findNearestWalkablePos(sq.underground.destPos, navMode);
          sq.pos = { ...dest };
          for (const s of sq.soldiers) {
            if (!s.alive) continue;
            s.pos = resolveObstacleCollision({ x: dest.x + s.offsetX, z: dest.z + s.offsetZ }, def.radius, false, this.map);
          }
          sq.underground = null;
          sq.order = { type: 'idle' };
          sq.path = [];

          if (mode === 'drill_transport') {
            const vetDmg = getVetBonuses(sq.vetLevel).damageMult;
            this.applyAreaDamage(dest, 5.5, 42 * vetDmg, 35, 36, sq.team, 'drill', false, sq.id, true, 1.0);
            this.emitEvent({ type: 'drill_emerge', pos: { ...dest }, radius: 5.5, team: sq.team });
            // Automatically unload embarked close-combat troops if carrying any!
            if (sq.cargoSquadIds.length > 0) {
              this.unloadTransportCargo(sq, false);
            }
          } else {
            this.emitEvent({
              type: 'alert',
              team: sq.team,
              pos: { ...dest },
              message: `${def.shortName} emergieron del túnel.`,
              severity: 'info',
            });
          }
        }
        continue;
      }

      // 3) Manual Retreat to Base (T) — vaults low cover walls cleanly!
      if (sq.isRetreating && myHq) {
        const rally = myHq.rallyPoint;
        if (dist(sq.pos, rally) <= 6.0) {
          sq.isRetreating = false;
          sq.order = { type: 'idle' };
          sq.path = [];
          sq.morale = Math.max(sq.morale, sq.moraleMax * 0.75);
          if (sq.moraleState === 'routing') sq.moraleState = 'steady';
        } else {
          if (sq.path.length === 0) sq.path = this.nav.findPath(sq.pos, rally, 'retreat');
          const vetSpd = getVetBonuses(sq.vetLevel).speedMult;
          this.moveSquadAlongPath(sq, def.speed * vetSpd * 1.42, dt, true);
          this.updateSoldierPositions(sq, def, dt, true);
          continue;
        }
      }

      // 3b) Routing
      if (sq.moraleState === 'routing' && myHq) {
        const rally = myHq.rallyPoint;
        if (sq.path.length === 0 && dist(sq.pos, rally) > 6) {
          sq.path = this.nav.findPath(sq.pos, rally, 'retreat');
        }
        this.moveSquadAlongPath(sq, def.speed * 1.15, dt, true);
        this.updateSoldierPositions(sq, def, dt, true);
        continue;
      }

      if (sq.order.type === 'rescue_downed' && sq.order.targetDownedId !== undefined) {
        const downed = this.getDowned(sq.order.targetDownedId);
        if (!downed || downed.carrierSquadId !== null || downed.vtolExtractingAirId !== null || sq.carryingDownedId) {
          sq.order = { type: 'idle' };
          sq.path = [];
        } else if (dist(sq.pos, downed.pos) <= 4.4) {
          downed.carrierSquadId = sq.id;
          downed.everPickedUp = true;
          sq.carryingDownedId = downed.id;
          const myHq = this.getHQ(sq.team);
          if (myHq && myHq.hp > 0) {
            sq.order = { type: 'move', targetPos: { ...myHq.rallyPoint } };
            sq.path = this.nav.findPath(sq.pos, myHq.rallyPoint, 'infantry');
          } else {
            sq.order = { type: 'idle' };
            sq.path = [];
          }
          this.emitEvent({
            type: 'alert',
            team: sq.team,
            pos: { ...downed.pos },
            message: `${def.shortName} recogió al herido. ¡Llevalo a la base${sq.faction === 'felswand' ? ' o a un túnel' : ''}!`,
            severity: 'info',
          });
        } else if (sq.path.length === 0 || dist(sq.path[sq.path.length - 1], downed.pos) > 3.5) {
          sq.path = this.nav.findPath(sq.pos, downed.pos, 'infantry');
        }
      }

      if (sq.order.type === 'execute_downed' && sq.order.targetDownedId !== undefined) {
        const downed = this.getDowned(sq.order.targetDownedId);
        if (!downed || downed.team !== sq.team || downed.faction !== 'vesp') {
          sq.order = { type: 'idle' };
          sq.path = [];
        } else if (dist(sq.pos, downed.pos) <= 10.5) {
          // Celadora Coup-de-Grâce: executes wounded Vesp to inspire Fanatical Fervor in 24m!
          const dPos = { ...downed.pos };
          this.killDownedUnit(downed, 'Tiro de Gracia de Celadora');
          this.stats.executionsPerformed[sq.team]++;
          this.emitEvent({
            type: 'execution',
            celadoraPos: { ...sq.pos },
            victimPos: dPos,
            radius: COHESION_CONFIG.celadoraMercyRadius,
            team: sq.team,
          });
          for (const ally of this.squads) {
            if (!this.isAllied(ally.team, sq.team) || ally.faction !== 'vesp' || ally.underground || ally.embarkedInSquadId !== null)
              continue;
            if (!ally.soldiers.some((s) => s.alive)) continue;
            if (dist(ally.pos, dPos) <= COHESION_CONFIG.celadoraMercyRadius) {
              ally.status.fervorTimer = Math.max(ally.status.fervorTimer, COHESION_CONFIG.celadoraMercyDuration);
              ally.morale = ally.moraleMax;
              ally.moraleState = 'fervor';
            }
          }
          sq.order = { type: 'idle' };
          sq.path = [];
          continue;
        } else if (sq.path.length === 0 || dist(sq.path[sq.path.length - 1], downed.pos) > 3.5) {
          sq.path = this.nav.findPath(sq.pos, downed.pos, navMode);
        }
      }

      // 4) Special engineer / tunnel / embark orders
      if (sq.order.type === 'enter_tunnel' && sq.order.targetTunnelId !== undefined) {
        const tunnel = this.getTunnel(sq.order.targetTunnelId);
        if (!tunnel) {
          sq.order = { type: 'idle' };
          sq.path = [];
        } else {
          const startEnd = sq.order.tunnelEnd === 'exit' ? tunnel.exitPos : tunnel.entryPos;
          const destEnd = sq.order.tunnelEnd === 'exit' ? tunnel.entryPos : tunnel.exitPos;
          if (dist(sq.pos, startEnd) <= 4.6) {
            sq.underground = {
              mode: 'tunnel',
              tunnelId: tunnel.id,
              startPos: { ...startEnd },
              destPos: { ...destEnd },
              elapsed: 0,
              duration: clamp(dist(startEnd, destEnd) / 22, 1.6, 3.8),
              warningEmitted: false,
            };
            sq.path = [];
            continue;
          }
        }
      }

      if (sq.order.type === 'embark' && sq.order.targetSquadId !== undefined) {
        const transport = this.getSquad(sq.order.targetSquadId);
        const tDef = transport ? getUnitDef(transport.defId) : null;
        if (
          !transport ||
          !tDef?.transportCapacity ||
          transport.underground ||
          transport.cargoSquadIds.length >= tDef.transportCapacity
        ) {
          sq.order = { type: 'idle' };
          sq.path = [];
        } else if (dist(sq.pos, transport.pos) <= 5.2) {
          sq.embarkedInSquadId = transport.id;
          transport.cargoSquadIds.push(sq.id);
          sq.order = { type: 'idle' };
          sq.path = [];
          continue;
        } else if (sq.path.length === 0 || dist(sq.path[sq.path.length - 1], transport.pos) > 4) {
          sq.path = this.nav.findPath(sq.pos, transport.pos, 'infantry');
        }
      }

      if (sq.order.type === 'build_structure' && sq.order.targetBuildingId !== undefined) {
        const b = this.getBuilding(sq.order.targetBuildingId);
        if (!b || b.built) {
          sq.order = { type: 'idle' };
          sq.path = [];
        } else if (dist(sq.pos, b.pos) <= b.radius + 5.8) {
          sq.path = [];
          sq.isMoving = false;
          sq.isConstructing = true;
          const stepProg = dt / Math.max(1, b.buildTime);
          b.buildProgress = Math.min(1, b.buildProgress + stepProg);
          b.hp = Math.min(b.maxHp, b.hp + b.maxHp * 0.8 * stepProg);
          if (b.buildProgress >= 1) {
            b.built = true;
            b.hp = b.maxHp;
            this.stats.buildingsConstructed[b.team]++;
            this.nav.rebuildDynamicLayers(this.buildings, this.wires);
            this.recomputeEconomyAndPop();
            this.emitEvent({
              type: 'building_completed',
              buildingId: b.id,
              kind: b.kind,
              team: b.team,
              pos: { ...b.pos },
            });
            const bDef = getBuildingDef(b.faction, b.kind);
            this.emitEvent({
              type: 'alert',
              team: b.team,
              pos: { ...b.pos },
              message: `¡${bDef.name} completado!`,
              severity: 'info',
            });
            sq.order = { type: 'idle' };
            sq.isConstructing = false;
          }
          this.updateSoldierPositions(sq, def, dt, false);
          continue; // Never returns fire while actively constructing!
        } else if (sq.path.length === 0) {
          sq.path = this.nav.findPath(sq.pos, b.pos, 'infantry');
        }
      }

      if (sq.order.type === 'build_wire' && sq.order.targetWireId !== undefined) {
        const w = this.getWire(sq.order.targetWireId);
        if (!w || w.built) {
          sq.order = { type: 'idle' };
          sq.path = [];
        } else {
          const mid: Vec2 = { x: (w.a.x + w.b.x) * 0.5, z: (w.a.z + w.b.z) * 0.5 };
          if (dist(sq.pos, mid) <= 6.8) {
            sq.path = [];
            sq.isMoving = false;
            sq.isConstructing = true;
            w.buildProgress = Math.min(1, w.buildProgress + dt / ECONOMY_CONFIG.wireBuildTime);
            if (w.buildProgress >= 1) {
              w.built = true;
              this.nav.rebuildDynamicLayers(this.buildings, this.wires);
              this.recomputeEconomyAndPop();
              sq.order = { type: 'idle' };
              sq.isConstructing = false;
            }
            this.updateSoldierPositions(sq, def, dt, false);
            continue; // Never returns fire while actively constructing wire!
          } else if (sq.path.length === 0) {
            sq.path = this.nav.findPath(sq.pos, mid, 'infantry');
          }
        }
      }

      if (sq.order.type === 'cut_wire' && sq.order.targetWireId !== undefined) {
        const w = this.getWire(sq.order.targetWireId);
        if (!w) {
          sq.order = { type: 'idle' };
          sq.path = [];
          sq.wireCutTimer = 0;
        } else {
          const mid: Vec2 = { x: (w.a.x + w.b.x) * 0.5, z: (w.a.z + w.b.z) * 0.5 };
          if (dist(sq.pos, mid) <= 7.0) {
            sq.path = [];
            sq.isMoving = false;
            sq.wireCutTimer += dt;
            if (sq.wireCutTimer >= ECONOMY_CONFIG.wireCutTime) {
              w.active = false;
              sq.wireCutTimer = 0;
              sq.order = { type: 'idle' };
              this.nav.rebuildDynamicLayers(this.buildings, this.wires);
              this.recomputeEconomyAndPop();
              this.emitEvent({ type: 'wire_cut', pos: mid });
              this.emitEvent({
                type: 'alert',
                team: sq.team,
                pos: mid,
                message: 'Alambrado cortado: paso despejado.',
                severity: 'info',
              });
            }
            this.updateSoldierPositions(sq, def, dt, false);
            continue;
          }
        }
      }

      // 5) Movement speed modifiers
      const effWeapon = this.getEffectiveWeapon(sq, def);
      let moveSpeed = def.speed * getVetBonuses(sq.vetLevel).speedMult;
      if (sq.status.fervorTimer > 0) moveSpeed *= 1.35;
      if (sq.order.type === 'melee_charge') moveSpeed *= 1.12;
      if (sq.status.steelWallTimer > 0) moveSpeed *= 0.55;
      if (sq.status.slowedTimer > 0) moveSpeed *= 0.68;
      if (sq.status.suppressedTimer > 0 && def.role !== 'vehicle') moveSpeed *= 0.42;
      if (sq.moraleState === 'wavering') moveSpeed *= 0.85;
      if (sq.carryingDownedId) moveSpeed *= COHESION_CONFIG.carrySpeedMult;

      // 6) Combat acquisition & movement
      const target = this.acquireTarget(sq, def, effWeapon);
      let shouldMove = false;

      let fervorChased = false;
      if (
        sq.order.type === 'move' ||
        sq.order.type === 'enter_tunnel' ||
        sq.order.type === 'embark' ||
        sq.order.type === 'build_structure' ||
        sq.order.type === 'build_wire' ||
        sq.order.type === 'cut_wire' ||
        sq.order.type === 'rescue_downed' ||
        sq.order.type === 'execute_downed'
      ) {
        shouldMove = sq.path.length > 0;
      } else if (sq.order.type === 'attack_target' || sq.order.type === 'melee_charge' || sq.order.type === 'finish_downed') {
        if (!target) {
          sq.order = { type: 'idle' };
          sq.path = [];
        } else {
          const desiredRange = this.getDesiredEngagementRange(sq, effWeapon);
          const d = dist(sq.pos, target.pos) - target.radius;
          const hasLof =
            sq.order.type === 'melee_charge' ? false : this.canFireAt(effWeapon, sq.pos, target.pos);
          if (d > desiredRange || (sq.order.type === 'attack_target' && !hasLof)) {
            if (sq.path.length === 0 || dist(sq.path[sq.path.length - 1], target.pos) > 4.0) {
              sq.path = this.nav.findPath(sq.pos, target.pos, navMode);
            }
            shouldMove = true;
          } else {
            sq.path = [];
            shouldMove = false;
          }
        }
      } else if (sq.order.type === 'attack_move') {
        if (target) {
          const desiredRange = this.getDesiredEngagementRange(sq, effWeapon);
          const d = dist(sq.pos, target.pos) - target.radius;
          if (d > desiredRange || !this.canFireAt(effWeapon, sq.pos, target.pos)) {
            if (sq.path.length === 0 || dist(sq.path[sq.path.length - 1], target.pos) > 4.5) {
              sq.path = this.nav.findPath(sq.pos, target.pos, navMode);
            }
            shouldMove = true;
          } else {
            sq.path = [];
            shouldMove = false;
          }
        } else {
          shouldMove = sq.path.length > 0;
          if (!shouldMove && sq.order.targetPos && dist(sq.pos, sq.order.targetPos) > 4) {
            sq.path = this.nav.findPath(sq.pos, sq.order.targetPos, navMode);
            shouldMove = sq.path.length > 0;
          }
        }
      } else {
        if (target && sq.status.fervorTimer > 0 && effWeapon.meleeDamage) {
          const d = dist(sq.pos, target.pos) - target.radius;
          if (d > (effWeapon.meleeRange ?? 2.6)) {
            this.moveSquadDirectlyToward(sq, target.pos, moveSpeed, dt);
            fervorChased = true;
          }
        }
      }

      if (shouldMove) {
        this.moveSquadAlongPath(sq, moveSpeed, dt, false);
      } else if (!fervorChased) {
        // Ensure stopped squads (including while firing from cover!) cleanly set isMoving=false so soldiers line up along cover walls!
        sq.isMoving = false;
      }

      this.applySquadSeparation(sq, def, dt);
      this.updateSoldierPositions(sq, def, dt, false);

      if (target) {
        this.performSquadCombat(sq, def, effWeapon, target, dt);
      }
    }
  }

  private updateDownedUnits(dt: number): void {
    for (let i = this.downedUnits.length - 1; i >= 0; i--) {
      const d = this.downedUnits[i];
      if (d.vtolExtractingAirId !== null) {
        const air = this.getAir(d.vtolExtractingAirId);
        if (!air) {
          d.vtolExtractingAirId = null;
        } else {
          // Bleed timer frozen while medical VTOL is extracting!
          if (air.phase === 'outbound') {
            d.pos.x = air.pos.x;
            d.pos.z = air.pos.z;
          }
          continue;
        }
      }

      if (d.carrierSquadId !== null) {
        const carrier = this.getSquad(d.carrierSquadId);
        if (!carrier || !carrier.soldiers.some((s) => s.alive)) {
          d.carrierSquadId = null;
        } else {
          // Bleed timer paused while carried by allied squad (works through Felswand tunnels too!)
          d.pos.x = carrier.pos.x;
          d.pos.z = carrier.pos.z;
          const hq = this.getHQ(d.team);
          if (!carrier.underground && hq && hq.hp > 0 && dist(carrier.pos, hq.pos) <= ECONOMY_CONFIG.reinforceRadiusFromHq) {
            this.completeDownedRescue(d, hq.rallyPoint);
          }
          continue;
        }
      }

      // Passive Celadora Coup-de-Grâce if an idle Vesp Celadora stands right next to a downed Vesp
      if (d.faction === 'vesp') {
        const nearbyCel = this.squads.find(
          (s) =>
            s.team === d.team &&
            !s.underground &&
            !s.isRetreating &&
            s.soldiers.some((m) => m.alive) &&
            Boolean(getUnitDef(s.defId).celadoraAuraRadius) &&
            dist(s.pos, d.pos) <= 9.0
        );
        if (nearbyCel) {
          const dPos = { ...d.pos };
          this.killDownedUnit(d, 'Tiro de Gracia de Celadora');
          this.stats.executionsPerformed[nearbyCel.team]++;
          this.emitEvent({
            type: 'execution',
            celadoraPos: { ...nearbyCel.pos },
            victimPos: dPos,
            radius: COHESION_CONFIG.celadoraMercyRadius,
            team: nearbyCel.team,
          });
          for (const ally of this.squads) {
            if (!this.isAllied(ally.team, nearbyCel.team) || ally.faction !== 'vesp' || ally.underground || ally.embarkedInSquadId !== null)
              continue;
            if (!ally.soldiers.some((s) => s.alive)) continue;
            if (dist(ally.pos, dPos) <= COHESION_CONFIG.celadoraMercyRadius) {
              ally.status.fervorTimer = Math.max(ally.status.fervorTimer, COHESION_CONFIG.celadoraMercyDuration);
              ally.morale = ally.moraleMax;
              ally.moraleState = 'fervor';
            }
          }
          continue;
        }
      }

      d.bleedTimer -= dt;
      if (d.bleedTimer <= 0) {
        this.killDownedUnit(d, 'Desangrado en el campo');
      }
    }
  }

  private unloadTransportCargo(transport: SquadState, damagedEject: boolean): void {
    const cargo = [...transport.cargoSquadIds];
    transport.cargoSquadIds = [];
    cargo.forEach((cid, idx) => {
      const sq = this.getSquad(cid);
      if (!sq) return;
      sq.embarkedInSquadId = null;
      const ang = (idx === 0 ? 1 : -1) * 1.1 + transport.facing;
      const dropPos = this.nav.findNearestWalkablePos(
        { x: transport.pos.x + Math.cos(ang) * 4.5, z: transport.pos.z + Math.sin(ang) * 4.5 },
        'infantry'
      );
      sq.pos = dropPos;
      const def = getUnitDef(sq.defId);
      for (const s of sq.soldiers) {
        if (!s.alive) continue;
        s.pos = resolveObstacleCollision({ x: dropPos.x + s.offsetX, z: dropPos.z + s.offsetZ }, def.radius, false, this.map);
        if (damagedEject) s.hp = Math.max(10, s.hp * 0.65);
      }
      if (damagedEject) this.applyMoraleDamage(sq, 35);
    });
  }

  cancelReinforcements(sq: SquadState): void {
    if (sq.reinforceQueue <= 0) return;
    const def = getUnitDef(sq.defId);
    const cost = getReinforceCost(def);
    this.resources[sq.team].req += cost.req * sq.reinforceQueue;
    this.resources[sq.team].alloy += cost.alloy * sq.reinforceQueue;
    sq.reinforceQueue = 0;
    sq.reinforceTimer = 0;
    sq.reinforceDuration = 0;
  }

  private getDesiredEngagementRange(sq: SquadState, weapon: WeaponStats): number {
    if (
      sq.order.type === 'melee_charge' ||
      (weapon.meleeRange && weapon.meleeDamage && sq.status.fervorTimer > 0)
    ) {
      return (weapon.meleeRange ?? 2.5) * 0.9;
    }
    if (weapon.optimalBand === 'long') return Math.min(weapon.range * 0.92, 64);
    if (weapon.optimalBand === 'medium') return Math.min(weapon.range * 0.92, 38);
    return Math.min(weapon.range * 0.92, 23);
  }

  private canFireAt(weapon: WeaponStats, fromPos: Vec2, toPos: Vec2): boolean {
    if (weapon.damageType === 'seismic') return true;
    return hasLineOfFire(fromPos, toPos, this.map);
  }

  awardSquadXp(squadId: number | undefined, amount: number): void {
    if (squadId === undefined || amount <= 0) return;
    const sq = this.getSquad(squadId);
    if (!sq || !sq.soldiers.some((s) => s.alive)) return;

    const def = getUnitDef(sq.defId);
    if (def.canGainVeterancy === false) return;

    sq.xp += amount;
    const hasProp = sq.defId === 'vesp_levas' && this.hasUpgrade(sq.team, 'vesp_war_propaganda');
    const baseHp = hasProp ? def.hpPerModel * 1.2 : def.hpPerModel;

    while (sq.vetLevel < 3) {
      const nextLevel = (sq.vetLevel + 1) as 1 | 2 | 3;
      const tier = VETERANCY_TIERS[nextLevel];
      if (sq.xp < tier.xpRequired) break;

      const prevTier = VETERANCY_TIERS[sq.vetLevel];
      sq.vetLevel = nextLevel;

      const newMoraleMax = Math.round(def.moraleMax * tier.moraleMult);
      const moraleGain = Math.max(0, newMoraleMax - sq.moraleMax);
      sq.moraleMax = newMoraleMax;
      sq.morale = Math.min(sq.moraleMax, sq.morale + moraleGain + 15);

      const hpRatioGain = tier.hpMult / prevTier.hpMult;
      const newMaxHp = Math.round(baseHp * tier.hpMult);
      for (const s of sq.soldiers) {
        s.maxHp = newMaxHp;
        if (s.alive) s.hp = Math.min(newMaxHp, s.hp * hpRatioGain);
      }

      this.emitEvent({ type: 'veterancy_up', pos: { ...sq.pos }, team: sq.team, squadId: sq.id, level: nextLevel });
      const unlockMsg =
        def.ability?.requiredVetLevel === nextLevel ? ` ¡${def.ability.name} [Q] desbloqueada!` : '';
      this.emitEvent({
        type: 'alert',
        team: sq.team,
        pos: { ...sq.pos },
        message: `${def.shortName} alcanzó Veteranía ${'★'.repeat(nextLevel)}!${unlockMsg}`,
        severity: 'info',
      });
    }
  }

  private openTunnel(team: TeamId, entryPos: Vec2, exitPos: Vec2): void {
    const activeOwned = this.tunnels.filter((t) => t.active && t.team === team);
    while (activeOwned.length >= ECONOMY_CONFIG.tunnelMaxLinksPerTeam) {
      const oldest = activeOwned.shift()!;
      this.collapseTunnel(oldest, 'El túnel más antiguo colapsó al abrir uno nuevo (máx. 2).');
    }

    this.tunnels.push({
      id: this.nextTunnelId++,
      team,
      entryPos: { ...entryPos },
      exitPos: { ...exitPos },
      hp: ECONOMY_CONFIG.tunnelHp,
      maxHp: ECONOMY_CONFIG.tunnelHp,
      active: true,
    });
    this.stats.tunnelsDug[team]++;
    this.emitEvent({ type: 'tunnel_opened', entryPos: { ...entryPos }, exitPos: { ...exitPos }, team });
    this.emitEvent({
      type: 'alert',
      team,
      pos: { ...exitPos },
      message: '¡Túnel Felswand abierto y listo para cruzar!',
      severity: 'info',
    });
  }

  private collapseTunnel(tunnel: TunnelLink, message: string): void {
    if (!tunnel.active) return;
    tunnel.active = false;
    for (const sq of this.squads) {
      if (sq.underground && sq.underground.tunnelId === tunnel.id) {
        sq.pos = this.nav.findNearestWalkablePos(sq.underground.startPos, 'infantry');
        sq.underground = null;
        this.applyMoraleDamage(sq, 25);
      }
    }
    this.emitEvent({ type: 'alert', team: tunnel.team, pos: { ...tunnel.exitPos }, message, severity: 'warning' });
  }

  private moveSquadAlongPath(sq: SquadState, speed: number, dt: number, ignoreCoverWalls = false): void {
    if (sq.path.length === 0) {
      sq.isMoving = false;
      return;
    }

    let remaining = speed * dt;
    sq.isMoving = true;

    while (remaining > 0 && sq.path.length > 0) {
      const next = sq.path[0];
      const dx = next.x - sq.pos.x;
      const dz = next.z - sq.pos.z;
      const d = Math.hypot(dx, dz);

      if (d < 0.75) {
        sq.path.shift();
        continue;
      }

      sq.facing = Math.atan2(dx, dz);
      if (d <= remaining) {
        sq.pos.x = next.x;
        sq.pos.z = next.z;
        remaining -= d;
        sq.path.shift();
      } else {
        sq.pos.x += (dx / d) * remaining;
        sq.pos.z += (dz / d) * remaining;
        remaining = 0;
      }
    }

    sq.pos = resolveObstacleCollision(sq.pos, 1.0, ignoreCoverWalls, this.map);
    if (sq.path.length === 0 && (sq.order.type === 'move' || sq.order.type === 'attack_move')) {
      sq.order = { type: 'idle' };
      sq.isMoving = false;
    }
  }

  private moveSquadDirectlyToward(sq: SquadState, dest: Vec2, speed: number, dt: number): void {
    const dx = dest.x - sq.pos.x;
    const dz = dest.z - sq.pos.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.3) {
      sq.isMoving = false;
      return;
    }
    sq.isMoving = true;
    sq.facing = Math.atan2(dx, dz);
    const stepDist = Math.min(d, speed * dt);
    sq.pos.x += (dx / d) * stepDist;
    sq.pos.z += (dz / d) * stepDist;
    sq.pos = resolveObstacleCollision(sq.pos, 1.0, false, this.map);
  }

  private applySquadSeparation(sq: SquadState, def: ReturnType<typeof getUnitDef>, dt: number): void {
    const minDist = def.role === 'vehicle' ? 4.4 : 2.6;
    let pushX = 0;
    let pushZ = 0;

    for (const other of this.squads) {
      if (other.id === sq.id || other.underground || other.embarkedInSquadId !== null) continue;
      if (!other.soldiers.some((s) => s.alive)) continue;
      const dx = sq.pos.x - other.pos.x;
      const dz = sq.pos.z - other.pos.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.001 && d < minDist) {
        const force = (minDist - d) / minDist;
        pushX += (dx / d) * force;
        pushZ += (dz / d) * force;
      }
    }

    for (const b of this.buildings) {
      if (b.hp <= 0) continue;
      const dx = sq.pos.x - b.pos.x;
      const dz = sq.pos.z - b.pos.z;
      const d = Math.hypot(dx, dz);
      const minB = b.radius + (def.role === 'vehicle' ? 2.4 : 1.5);
      if (d > 0.001 && d < minB) {
        const force = (minB - d) / minB;
        pushX += (dx / d) * force * 3.5;
        pushZ += (dz / d) * force * 3.5;
      }
    }

    if (pushX !== 0 || pushZ !== 0) {
      sq.pos.x += pushX * 3.4 * dt;
      sq.pos.z += pushZ * 3.4 * dt;
      sq.pos = resolveObstacleCollision(sq.pos, 1.0, sq.isRetreating || sq.moraleState === 'routing', this.map);
    }
  }

  private updateSoldierPositions(
    sq: SquadState,
    def: ReturnType<typeof getUnitDef>,
    dt: number,
    ignoreCoverWalls = false
  ): void {
    const living = sq.soldiers.filter((s) => s.alive);
    if (living.length === 0) return;

    const coverSlots =
      !sq.isMoving && sq.path.length === 0 && !sq.isRetreating && !ignoreCoverWalls && def.role !== 'vehicle'
        ? computeCoverSlots(sq.pos, living.length, 4.8, this.map)
        : null;

    const cos = Math.cos(sq.facing);
    const sin = Math.sin(sq.facing);

    living.forEach((s, idx) => {
      let targetX: number;
      let targetZ: number;

      if (coverSlots && coverSlots.slots[idx]) {
        targetX = coverSlots.slots[idx].x;
        targetZ = coverSlots.slots[idx].z;
      } else {
        const rx = s.offsetX * cos - s.offsetZ * sin;
        const rz = s.offsetX * sin + s.offsetZ * cos;
        targetX = sq.pos.x + rx;
        targetZ = sq.pos.z + rz;
      }

      const dx = targetX - s.pos.x;
      const dz = targetZ - s.pos.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.08) {
        const followSpeed = Math.max(def.speed * 1.48, 9.5);
        const move = Math.min(d, followSpeed * dt);
        s.pos.x += (dx / d) * move;
        s.pos.z += (dz / d) * move;
        s.facing = Math.atan2(dx, dz);
        s.walkPhase += move * 2.6;
      } else if (coverSlots?.facingAngle !== undefined && sq.inCombatTimer <= 0) {
        s.facing = coverSlots.facingAngle;
      } else {
        s.facing = sq.facing;
      }
      s.pos = resolveObstacleCollision(s.pos, def.radius, ignoreCoverWalls, this.map);
    });
  }

  private acquireTarget(
    sq: SquadState,
    _def: ReturnType<typeof getUnitDef>,
    weapon: WeaponStats
  ): CombatTarget | null {
    if (sq.order.type === 'finish_downed' && sq.order.targetDownedId !== undefined) {
      const downed = this.getDowned(sq.order.targetDownedId);
      if (
        downed &&
        this.isEnemy(sq.team, downed.team) &&
        downed.carrierSquadId === null &&
        downed.vtolExtractingAirId === null &&
        this.fog.isPosVisible(sq.team, downed.pos)
      ) {
        return { kind: 'downed', pos: downed.pos, radius: 1.2, downed };
      }
      return null;
    }

    if (sq.order.type === 'attack_target' || sq.order.type === 'melee_charge') {
      if (sq.order.targetSquadId !== undefined) {
        const enemy = this.getSquad(sq.order.targetSquadId);
        if (
          enemy &&
          this.isEnemy(sq.team, enemy.team) &&
          !enemy.underground &&
          enemy.embarkedInSquadId === null &&
          enemy.soldiers.some((s) => s.alive) &&
          (sq.order.type === 'melee_charge' || this.fog.isSquadVisibleTo(enemy, sq.team))
        ) {
          return { kind: 'squad', pos: enemy.pos, radius: 1.8, squad: enemy };
        }
      }
      if (sq.order.targetBuildingId !== undefined) {
        const b = this.getBuilding(sq.order.targetBuildingId);
        if (b && this.isEnemy(sq.team, b.team)) {
          return { kind: 'building', pos: b.pos, radius: b.radius, building: b };
        }
      }
      if (sq.order.targetTunnelId !== undefined) {
        const tunnel = this.getTunnel(sq.order.targetTunnelId);
        if (tunnel && this.isEnemy(sq.team, tunnel.team)) {
          const dEntry = dist(sq.pos, tunnel.entryPos);
          const dExit = dist(sq.pos, tunnel.exitPos);
          return { kind: 'tunnel', pos: dEntry <= dExit ? tunnel.entryPos : tunnel.exitPos, radius: 2.2, tunnel };
        }
      }
      return null;
    }

    // Auto-acquire visible enemies in clear Line of Fire (preferring targets we can ACTUALLY damage!)
    const aggroRange = weapon.range;
    let bestSquad: SquadState | null = null;
    let bestScore = Infinity;

    for (const enemy of this.squads) {
      if (!this.isEnemy(sq.team, enemy.team) || enemy.underground || enemy.embarkedInSquadId !== null) continue;
      if (!enemy.soldiers.some((s) => s.alive)) continue;
      if (!this.fog.isSquadVisibleTo(enemy, sq.team)) continue;
      if (!this.canFireAt(weapon, sq.pos, enemy.pos)) continue;

      const eDef = getUnitDef(enemy.defId);
      // Non-AT squads won't waste shots auto-targeting invincible armored vehicles if infantry exist!
      const canHurt = !eDef.isArmored || weapon.canDamageArmor;
      if (!canHurt) continue;

      const d = dist(sq.pos, enemy.pos);
      if (d <= aggroRange) {
        // Anti-tank units prioritize enemy armored vehicles!
        const priorityBonus = weapon.canDamageArmor && eDef.isArmored ? -22 : 0;
        const score = d + priorityBonus;
        if (score < bestScore) {
          bestScore = score;
          bestSquad = enemy;
        }
      }
    }

    // Enemy aircraft (no hay AA dedicada todavía: toda tropa con arma balística/térmica dispara hacia arriba).
    // Kamikazes y VTOL suspendidos soltando tropas son prioritarios sobre el blanco terrestre.
    if (canWeaponHitAir(weapon)) {
      const airHit = findAirTarget(this, sq.team, sq.pos, weapon.range);
      if (airHit && (airHit.priority || !bestSquad)) {
        return { kind: 'air', pos: airHit.air.pos, radius: 0.5, air: airHit.air };
      }
    }

    if (bestSquad) {
      return { kind: 'squad', pos: bestSquad.pos, radius: 1.8, squad: bestSquad };
    }

    // Enemy tunnels in LOF
    for (const tunnel of this.tunnels) {
      if (!tunnel.active || !this.isEnemy(sq.team, tunnel.team)) continue;
      for (const endPos of [tunnel.entryPos, tunnel.exitPos]) {
        if (!this.fog.isPosVisible(sq.team, endPos)) continue;
        if (!this.canFireAt(weapon, sq.pos, endPos)) continue;
        if (dist(sq.pos, endPos) <= aggroRange) {
          return { kind: 'tunnel', pos: endPos, radius: 2.2, tunnel };
        }
      }
    }

    // Enemy buildings (pillboxes, Tier2/3, Arsenal, HQ) in LOF that our weapon can hurt
    let bestB: BuildingState | null = null;
    let bestBDist = aggroRange;
    for (const b of this.buildings) {
      if (!this.isEnemy(sq.team, b.team) || b.hp <= 0) continue;
      if (b.isArmored && !weapon.canDamageArmor && b.kind !== 'hq') continue;
      if (!this.fog.isPosVisible(sq.team, b.pos)) continue;
      if (!this.canFireAt(weapon, sq.pos, b.pos)) continue;
      const d = dist(sq.pos, b.pos) - b.radius;
      if (d <= bestBDist) {
        bestBDist = d;
        bestB = b;
      }
    }

    if (bestB) {
      return { kind: 'building', pos: bestB.pos, radius: bestB.radius, building: bestB };
    }

    // Enemy downed units are NOT auto-finished: leaving wounded enemies on the field is a tactical choice
    // (explicit right-click 'finish_downed' or AoE blasts are required to finish them off).
    return null;
  }

  /**
   * Lasgun thermal focus: damage accumulates as heat when several distinct squads
   * concentrate fire on the same target. Returns the damage multiplier.
   */
  private registerThermalHit(attacker: SquadState, target: SquadState): number {
    const sources = (target.heatSources ??= {});
    sources[attacker.id] = this.time;
    let n = 0;
    for (const key of Object.keys(sources)) {
      if (this.time - sources[Number(key)] > 3.0) delete sources[Number(key)];
      else n++;
    }
    const tDef = getUnitDef(target.defId);
    const capBoost = this.hasUpgrade(attacker.team, 'xis_thermal_capacitors') ? 1.5 : 1.0;
    if (tDef.isArmored) {
      // A lone squad barely scratches armor; 2-3 squads melt it
      const table = [0, 0.3, 1.3 * capBoost, 2.6 * capBoost];
      return table[Math.min(3, n)];
    }
    const table = [0, 1.0, 1.0 + 0.3 * capBoost, 1.0 + 0.65 * capBoost];
    return table[Math.min(3, n)];
  }

  private performSquadCombat(
    sq: SquadState,
    _def: ReturnType<typeof getUnitDef>,
    weapon: WeaponStats,
    target: CombatTarget,
    dt: number
  ): void {
    const dToTarget = dist(sq.pos, target.pos) - target.radius;
    const inMelee =
      target.kind !== 'air' &&
      weapon.meleeRange !== undefined &&
      weapon.meleeDamage !== undefined &&
      dToTarget <= weapon.meleeRange + 1.4;

    if (!inMelee && dToTarget > weapon.range + 1.0) return;

    const vetDmg = getVetBonuses(sq.vetLevel).damageMult;
    let fireRateMult = sq.moraleState === 'wavering' ? 0.75 : 1.0;
    if (sq.status.suppressedTimer > 0) fireRateMult *= 0.65;
    if (sq.carryingDownedId) fireRateMult *= COHESION_CONFIG.carryFireRateMult;

    for (const s of sq.soldiers) {
      if (!s.alive) continue;
      s.facing = angleBetween(s.pos, target.pos);
      s.attackCooldown = Math.max(0, s.attackCooldown - dt * fireRateMult);
      s.meleeCooldown = Math.max(0, s.meleeCooldown - dt * fireRateMult);

      if (inMelee && weapon.meleeDamage && weapon.meleeCooldown && target.kind !== 'air') {
        if (s.meleeCooldown <= 0) {
          sq.inCombatTimer = Math.max(sq.inCombatTimer, 3.0);
          s.meleeCooldown = weapon.meleeCooldown;
          let dmg = weapon.meleeDamage * vetDmg;
          if (sq.status.fervorTimer > 0) dmg *= 1.4;
          const meleeCanHurtArmor = weapon.damageType === 'drill' || weapon.canDamageArmor;

          this.applyDirectDamage(
            target,
            dmg,
            weapon.armorPenetration + 10,
            weapon.moraleDamage * 1.2,
            sq.team,
            sq,
            meleeCanHurtArmor,
            weapon.buildingBonus ?? 1.0
          );
          this.emitEvent({ type: 'melee_hit', pos: { ...target.pos }, team: sq.team });
        }
      } else if (sq.order.type !== 'melee_charge' && dToTarget <= weapon.range + 1.0) {
        if (weapon.requiresStationary && (sq.isMoving || sq.path.length > 0)) continue;
        if (target.kind !== 'air' && !this.canFireAt(weapon, s.pos, target.pos)) continue;

        if (s.attackCooldown <= 0) {
          sq.inCombatTimer = Math.max(sq.inCombatTimer, 3.0);
          s.attackCooldown = weapon.cooldown;
          const fireDist = dist(s.pos, target.pos);
          const rangeMult = getRangeEffectiveness(fireDist, weapon.rangeProfile);
          let heatMult = 1.0;
          if (_def.thermalFocus && target.squad) {
            heatMult = this.registerThermalHit(sq, target.squad);
          }

          this.spawnProjectile({
            team: sq.team,
            attackerSquadId: sq.id,
            sourcePos: { ...s.pos },
            targetPos: { ...target.pos },
            targetSquadId: target.squad?.id,
            targetBuildingId: target.building?.id,
            targetTunnelId: target.tunnel?.id,
            targetAirId: target.air?.id,
            targetDownedId: target.downed?.id,
            speed: weapon.projectileSpeed,
            damage: weapon.damage * rangeMult * vetDmg * heatMult,
            armorPenetration: weapon.armorPenetration,
            moraleDamage: weapon.moraleDamage * rangeMult,
            aoeRadius: target.kind === 'air' ? 0 : weapon.aoeRadius,
            damageType: weapon.damageType,
            canDamageArmor: weapon.canDamageArmor,
            buildingBonus: weapon.buildingBonus ?? 1.0,
            ignoresCover: weapon.ignoresCover ?? false,
            spawnGasOnHit: weapon.spawnsMiniGas ?? false,
            suppresses: weapon.suppresses ?? false,
          });
          this.emitEvent({
            type: 'weapon_fire',
            from: { ...s.pos },
            to: { ...target.pos },
            damageType: weapon.damageType,
            team: sq.team,
            isMachineGun: weapon.isMachineGun,
            isRedLaser: Boolean(_def.thermalFocus),
          });
        }
      }
    }
  }

  private updateProjectiles(dt: number): void {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];

      if (p.aoeRadius <= 0 && p.targetSquadId !== undefined) {
        const targetSq = this.getSquad(p.targetSquadId);
        if (targetSq && !targetSq.underground && targetSq.soldiers.some((s) => s.alive)) {
          p.targetPos.x = targetSq.pos.x;
          p.targetPos.z = targetSq.pos.z;
        }
      }

      if (p.targetAirId !== undefined) {
        const targetAir = this.getAir(p.targetAirId);
        if (targetAir) {
          // Los proyectiles siguen a la aeronave: re-calcular recorrido restante
          p.targetPos.x = targetAir.pos.x;
          p.targetPos.z = targetAir.pos.z;
          p.distance = Math.max(0.5, dist(p.sourcePos, p.targetPos));
        }
      }

      p.progress += (p.speed * dt) / p.distance;
      const t = clamp(p.progress, 0, 1);
      p.pos.x = lerp(p.sourcePos.x, p.targetPos.x, t);
      p.pos.z = lerp(p.sourcePos.z, p.targetPos.z, t);

      if (p.progress >= 1) {
        this.resolveProjectileImpact(p);
        this.projectiles.splice(i, 1);
      }
    }
  }

  private resolveProjectileImpact(p: ProjectileState): void {
    if (p.aoeRadius > 0) {
      this.applyAreaDamage(
        p.targetPos,
        p.aoeRadius,
        p.damage,
        p.armorPenetration,
        p.moraleDamage,
        p.team,
        p.damageType,
        p.corrodeOnHit,
        p.attackerSquadId,
        p.canDamageArmor,
        p.buildingBonus
      );
      if (p.spawnGasOnHit) {
        this.spawnHazardZone({
          kind: 'toxic_gas',
          team: p.team,
          pos: p.targetPos,
          radius: 5.0,
          duration: 5.0,
          dps: 7.5,
          blocksLos: false,
          friendlyFire: false,
          canDamageArmor: false,
        });
      }
    } else if (p.targetAirId !== undefined) {
      const air = this.getAir(p.targetAirId);
      if (air) {
        damageAirUnit(this, air, p.damage, p.armorPenetration, p.canDamageArmor, p.team, p.attackerSquadId);
      }
    } else if (p.targetDownedId !== undefined) {
      const downed = this.getDowned(p.targetDownedId);
      if (downed) {
        this.damageDownedUnit(downed, p.damage, p.team);
      }
    } else if (p.targetSquadId !== undefined) {
      const sq = this.getSquad(p.targetSquadId);
      if (sq && !sq.underground && sq.embarkedInSquadId === null) {
        const isHeavyBlast = p.damageType === 'explosive' || p.damageType === 'seismic';
        this.applyDamageToSquad(
          sq,
          p.damage,
          p.armorPenetration,
          p.moraleDamage,
          p.team,
          false,
          p.sourcePos,
          p.ignoresCover,
          p.attackerSquadId,
          p.canDamageArmor,
          isHeavyBlast
        );
        if (p.suppresses) {
          const tDef = getUnitDef(sq.defId);
          if (tDef.role !== 'vehicle' && !tDef.suppressionImmune) {
            sq.status.suppressedTimer = Math.max(sq.status.suppressedTimer, 2.5);
          }
        }
      }
    } else if (p.targetBuildingId !== undefined) {
      const b = this.getBuilding(p.targetBuildingId);
      if (b) {
        this.applyDamageToBuilding(
          b,
          p.damage * p.buildingBonus,
          p.armorPenetration,
          p.canDamageArmor,
          p.attackerSquadId
        );
      }
    } else if (p.targetTunnelId !== undefined) {
      const tunnel = this.getTunnel(p.targetTunnelId);
      if (tunnel) this.applyDamageToTunnel(tunnel, p.damage, p.attackerSquadId);
    }

    this.emitEvent({
      type: 'impact',
      pos: { ...p.targetPos },
      radius: Math.max(0.8, p.aoeRadius),
      damageType: p.damageType,
    });
  }

  private applyDirectDamage(
    target: CombatTarget,
    damage: number,
    armorPen: number,
    moraleDamage: number,
    attackerTeam: TeamId,
    attackerSquad: SquadState | undefined,
    canDamageArmor: boolean,
    buildingBonus: number
  ): void {
    if (target.kind === 'squad' && target.squad) {
      this.applyDamageToSquad(
        target.squad,
        damage,
        armorPen,
        moraleDamage,
        attackerTeam,
        false,
        attackerSquad?.pos,
        true,
        attackerSquad?.id,
        canDamageArmor
      );
    } else if (target.kind === 'building' && target.building) {
      this.applyDamageToBuilding(
        target.building,
        damage * buildingBonus,
        armorPen,
        canDamageArmor,
        attackerSquad?.id
      );
    } else if (target.kind === 'tunnel' && target.tunnel) {
      this.applyDamageToTunnel(target.tunnel, damage, attackerSquad?.id);
    } else if (target.kind === 'downed' && target.downed) {
      this.damageDownedUnit(target.downed, damage, attackerTeam);
    }
  }

  applyAreaDamage(
    center: Vec2,
    radius: number,
    damage: number,
    armorPen: number,
    moraleDamage: number,
    attackerTeam: TeamId,
    _damageType: WeaponStats['damageType'],
    corrode?: boolean,
    attackerSquadId?: number,
    canDamageArmor = true,
    buildingBonus = 1.0
  ): void {
    const rSq = radius * radius;

    for (const sq of this.squads) {
      if (!this.isEnemy(attackerTeam, sq.team) || sq.underground || sq.embarkedInSquadId !== null) continue;
      if (!sq.soldiers.some((s) => s.alive)) continue;

      const dSq = distSq(center, sq.pos);
      if (dSq <= rSq + 6) {
        const falloff = clamp(1 - Math.sqrt(dSq) / (radius * 1.25), 0.35, 1.0);
        if (corrode) {
          sq.status.corrodedTimer = Math.max(sq.status.corrodedTimer, 8.0);
          sq.status.slowedTimer = Math.max(sq.status.slowedTimer, 3.0);
        }
        const isHeavyBlast = _damageType === 'explosive' || _damageType === 'seismic';
        this.applyDamageToSquad(
          sq,
          damage * falloff,
          armorPen,
          moraleDamage * falloff,
          attackerTeam,
          true,
          center,
          true,
          attackerSquadId,
          canDamageArmor,
          isHeavyBlast
        );
      }
    }

    for (const d of [...this.downedUnits]) {
      if (!this.isEnemy(attackerTeam, d.team) || d.carrierSquadId !== null || d.vtolExtractingAirId !== null) continue;
      const dSq = distSq(center, d.pos);
      if (dSq <= rSq + 4) {
        const falloff = clamp(1 - Math.sqrt(dSq) / (radius * 1.25), 0.35, 1.0);
        this.damageDownedUnit(d, damage * falloff, attackerTeam);
      }
    }

    for (const b of this.buildings) {
      if (!this.isEnemy(attackerTeam, b.team) || b.hp <= 0) continue;
      if (dist(center, b.pos) <= radius + b.radius) {
        this.applyDamageToBuilding(b, damage * 0.85 * buildingBonus, armorPen, canDamageArmor, attackerSquadId);
      }
    }

    for (const tunnel of this.tunnels) {
      if (!tunnel.active || !this.isEnemy(attackerTeam, tunnel.team)) continue;
      if (dist(center, tunnel.entryPos) <= radius + 2 || dist(center, tunnel.exitPos) <= radius + 2) {
        this.applyDamageToTunnel(tunnel, damage, attackerSquadId);
      }
    }
  }

  applyDamageToSquad(
    sq: SquadState,
    rawDamage: number,
    armorPen: number,
    moraleDamage: number,
    attackerTeam: TeamId,
    splashAcrossModels = false,
    attackerPos?: Vec2,
    ignoreCover = false,
    attackerSquadId?: number,
    canDamageArmor = false,
    isHeavyBlast = false
  ): number {
    const living = sq.soldiers.filter((s) => s.alive);
    if (living.length === 0) return 0;

    const def = getUnitDef(sq.defId);

    // STRICT ARMORED VEHICLE RULE: Armored vehicles ONLY take damage from explosives or anti-tank weapons!
    if (def.isArmored && !canDamageArmor) {
      this.emitEvent({ type: 'ricochet', pos: { ...sq.pos } });
      return 0;
    }

    const corrodedPenalty = sq.status.corrodedTimer > 0 ? 40 : 0;
    const effArmor = clamp(def.armor - corrodedPenalty - armorPen, 0, 80);
    let finalDamage = rawDamage * (1 - effArmor / 115);

    // Directional cover + Mobile Escarabajo heavy cover (builders actively constructing are exposed & take heavy damage!)
    let coverMoraleMult = 1.0;
    if (sq.isConstructing) {
      finalDamage *= 1.65;
      coverMoraleMult = 1.35;
    } else if (!ignoreCover && attackerPos && def.role !== 'vehicle' && !sq.isRetreating) {
      const mobileCovers = this.squads
        .filter(
          (a) =>
            this.isAllied(a.team, sq.team) &&
            !a.underground &&
            a.soldiers.some((m) => m.alive) &&
            getUnitDef(a.defId).mobileCoverRadius !== undefined
        )
        .map((a) => ({ pos: a.pos, radius: getUnitDef(a.defId).mobileCoverRadius! }));

      const cover = evaluateDirectionalCover(sq.pos, attackerPos, mobileCovers, this.map);
      finalDamage *= cover.damageMultiplier;
      coverMoraleMult = cover.moraleMultiplier;
    }

    if (sq.status.steelWallTimer > 0) finalDamage *= 0.55;
    if (sq.isRetreating) finalDamage *= 0.65;

    let kills = 0;
    if (splashAcrossModels && living.length > 1) {
      const perModel = finalDamage * 0.55;
      for (const s of living) {
        s.hp -= perModel;
        if (s.hp <= 0) {
          s.hp = 0;
          s.alive = false;
          kills++;
          this.onSoldierKilled(sq, attackerTeam, attackerSquadId);
        }
      }
    } else {
      const victim = living[0];
      victim.hp -= finalDamage;
      if (victim.hp <= 0) {
        victim.hp = 0;
        victim.alive = false;
        kills++;
        this.onSoldierKilled(sq, attackerTeam, attackerSquadId);
      }
    }

    if (kills > 0 && !sq.soldiers.some((s) => s.alive)) {
      if (isHeavyBlast) sq.lastFatalHeavyBlast = true;
      this.awardSquadXp(attackerSquadId, ECONOMY_CONFIG.xpPerSquadWipe);
    }

    sq.inCombatTimer = Math.max(sq.inCombatTimer, 3.5);
    sq.lastDamagedTime = this.time;
    this.applyMoraleDamage(sq, moraleDamage * coverMoraleMult);
    return kills;
  }

  applyMoraleDamage(sq: SquadState, amount: number): void {
    if (sq.status.fervorTimer > 0 || sq.status.steelWallTimer > 0) return;
    const def = getUnitDef(sq.defId);
    if (def.fearless) return;

    let celadoraFactor = 1.0;
    if (sq.faction === 'vesp') {
      for (const ally of this.squads) {
        if (!this.isAllied(ally.team, sq.team) || ally.underground || ally.embarkedInSquadId !== null) continue;
        const aura = getUnitDef(ally.defId).celadoraAuraRadius;
        if (aura && ally.soldiers.some((s) => s.alive) && dist(ally.pos, sq.pos) <= aura) {
          celadoraFactor = 0.5;
          break;
        }
      }
    }

    const chargeFactor = sq.order.type === 'melee_charge' ? 0.75 : 1.0;
    const lowCohesionFactor =
      this.cohesionEnabled && this.resources[sq.team].cohesion < COHESION_CONFIG.lowThreshold
        ? COHESION_CONFIG.lowMoraleDamageMult
        : 1.0;
    sq.morale = Math.max(
      0,
      sq.morale - amount * def.moraleResistance * celadoraFactor * chargeFactor * lowCohesionFactor
    );
  }

  private onSoldierKilled(sq: SquadState, attackerTeam: TeamId, attackerSquadId?: number): void {
    this.stats.modelsKilled[attackerTeam]++;
    if (attackerSquadId !== undefined) {
      const killer = this.getSquad(attackerSquadId);
      if (killer) killer.kills++;
      this.awardSquadXp(attackerSquadId, ECONOMY_CONFIG.xpPerModelKill);
    }
    this.applyMoraleDamage(sq, 14);
  }

  private applyDamageToBuilding(
    b: BuildingState,
    rawDamage: number,
    armorPen: number,
    canDamageArmor: boolean,
    attackerSquadId?: number
  ): void {
    if (b.hp <= 0) return;
    // Armored pillboxes and Tier3 workshops require explosives / AT (HQ still takes reduced small-arms fallback in Exterminio)
    if (b.isArmored && !canDamageArmor && b.kind !== 'hq') {
      this.emitEvent({ type: 'ricochet', pos: { ...b.pos } });
      return;
    }
    const effArmor = clamp(b.armor - armorPen, 0, 75);
    const smallArmsPenalty = b.kind === 'hq' && !canDamageArmor ? 0.45 : 1.0;
    const dmg = rawDamage * (1 - effArmor / 120) * smallArmsPenalty;
    b.hp = Math.max(0, b.hp - dmg);

    if (b.hp <= 0) {
      this.awardSquadXp(attackerSquadId, 60);
      this.nav.rebuildDynamicLayers(this.buildings, this.wires);
      this.recomputeEconomyAndPop();
      const bDef = getBuildingDef(b.faction, b.kind);
      if (b.kind === 'hq') {
        this.players[b.team].eliminated = true;
        for (const pid of this.activePlayerIds) {
          this.emitEvent({
            type: 'alert',
            team: pid,
            pos: { ...b.pos },
            message: `¡${this.players[b.team].name} perdió su Cuartel General y fue eliminado!`,
            severity: pid === b.team ? 'danger' : 'info',
          });
        }
      } else {
        this.emitEvent({
          type: 'alert',
          team: b.team,
          pos: { ...b.pos },
          message: `¡${bDef.name} fue destruido!`,
          severity: 'danger',
        });
      }
    } else if (b.kind === 'hq' && this.time % 5 < SIM_DT * 2) {
      this.emitEvent({
        type: 'alert',
        team: b.team,
        pos: { ...b.pos },
        message: '¡Nuestro Cuartel está bajo ataque!',
        severity: 'danger',
      });
    }
  }

  private applyDamageToTunnel(tunnel: TunnelLink, damage: number, attackerSquadId?: number): void {
    if (!tunnel.active) return;
    tunnel.hp = Math.max(0, tunnel.hp - damage);
    if (tunnel.hp <= 0) {
      this.awardSquadXp(attackerSquadId, 40);
      this.collapseTunnel(tunnel, '¡Un túnel Felswand fue destruido!');
    }
  }

  private cleanupDeadEntities(): void {
    for (let i = this.squads.length - 1; i >= 0; i--) {
      const sq = this.squads[i];
      if (!sq.soldiers.some((s) => s.alive)) {
        if (sq.cargoSquadIds.length > 0) {
          this.unloadTransportCargo(sq, true);
        }

        // If this squad was carrying a downed ally, BOTH are 100% eradicated with NO rescue chance!
        const wasCarrying = Boolean(sq.carryingDownedId);
        if (sq.carryingDownedId) {
          const carried = this.getDowned(sq.carryingDownedId);
          sq.carryingDownedId = null;
          if (carried) {
            carried.carrierSquadId = null;
            this.killDownedUnit(carried, 'Portador interceptado y erradicado');
          }
        }

        this.stats.squadsLost[sq.team]++;
        const lossDef = getUnitDef(sq.defId);
        if (lossDef.lossPenalty) {
          const r = this.resources[sq.team];
          r.req = Math.max(0, r.req - lossDef.lossPenalty.req);
          r.alloy = Math.max(0, r.alloy - lossDef.lossPenalty.alloy);
          r.nacar = Math.max(0, r.nacar - lossDef.lossPenalty.nacar);
          this.emitEvent({
            type: 'alert',
            team: sq.team,
            pos: { ...sq.pos },
            message: `¡${lossDef.shortName} destruido! Penalización: -${lossDef.lossPenalty.req}R -${lossDef.lossPenalty.alloy}A -${lossDef.lossPenalty.nacar}N`,
            severity: 'danger',
          });
        }

        const eligibleForDowned =
          this.cohesionEnabled &&
          Boolean(lossDef.canBeDowned) &&
          !wasCarrying &&
          !sq.lastFatalHeavyBlast &&
          this.nextRandom() < COHESION_CONFIG.downedChance;

        if (eligibleForDowned) {
          const hasStasis = Boolean(lossDef.hasStasisShield);
          const downed: DownedUnitState = {
            id: this.nextDownedId++,
            defId: sq.defId,
            faction: sq.faction,
            team: sq.team,
            pos: { ...sq.pos },
            bleedTimer: COHESION_CONFIG.bleedDuration,
            maxBleedTimer: COHESION_CONFIG.bleedDuration,
            hp: COHESION_CONFIG.downedHp,
            maxHp: COHESION_CONFIG.downedHp,
            stasisShieldHp: hasStasis ? COHESION_CONFIG.stasisShieldHp : 0,
            stasisShieldMaxHp: hasStasis ? COHESION_CONFIG.stasisShieldHp : 0,
            vetLevel: sq.vetLevel,
            xp: sq.xp,
            carrierSquadId: null,
            vtolExtractingAirId: null,
            everPickedUp: false,
            equippedWeapon: sq.equippedWeapon ?? null,
          };
          this.downedUnits.push(downed);
          this.emitEvent({
            type: 'unit_downed',
            downedId: downed.id,
            team: sq.team,
            faction: sq.faction,
            pos: { ...sq.pos },
            hasStasis,
          });
          this.emitEvent({
            type: 'alert',
            team: sq.team,
            pos: { ...sq.pos },
            message: hasStasis
              ? `¡${lossDef.shortName} en ESTASIS (45s)! Rescatala con infantería o VTOL médico [C] para evitar -${lossDef.cohesionCost}% Cohesión.`
              : sq.faction === 'felswand'
                ? `¡${lossDef.shortName} abatida (45s)! Mandá una escuadra a rescatarla o sufrirás -${lossDef.abandonedCohesionCost ?? 15}% Cohesión.`
                : sq.faction === 'vesp'
                  ? `¡${lossDef.shortName} agonizante! Acercá una Celadora para Tiro de Gracia (Fervor Fanático).`
                  : `¡${lossDef.shortName} abatida (45s)! Rescatala antes de que se desangre.`,
            severity: 'warning',
          });
        } else if (this.cohesionEnabled && (lossDef.cohesionCost ?? 0) > 0) {
          const reason = sq.lastFatalHeavyBlast
            ? 'Aniquilada por explosión pesada'
            : wasCarrying
              ? 'Erradicada durante el rescate'
              : 'Escuadra erradicada';
          this.applyCohesionLoss(sq.team, lossDef.cohesionCost ?? 0, lossDef.shortName, reason, sq.pos);
        }

        this.emitEvent({ type: 'squad_wiped', pos: { ...sq.pos }, team: sq.team, defId: sq.defId });
        this.squads.splice(i, 1);
      }
    }
  }

  getSurvivingAlliances(): AllianceId[] {
    const alive: AllianceId[] = [];
    for (const al of this.activeAlliances) {
      if (this.gameMode === 'skirmish_vp' && this.allianceVp[al] <= 0) continue;
      const hasAlivePlayer = this.activePlayerIds.some((pid) => {
        if (this.getAlliance(pid) !== al || this.players[pid].eliminated) return false;
        if (this.cohesionEnabled && this.resources[pid].cohesion <= 0) return false;
        const hq = this.getHQ(pid);
        return Boolean(hq && hq.hp > 0);
      });
      if (hasAlivePlayer) alive.push(al);
    }
    return alive;
  }

  private checkWinConditions(): void {
    // Sync elimination flags for HQ destruction OR Army Cohesion collapse (individual per player in 2v2!)
    for (const pid of this.activePlayerIds) {
      if (this.players[pid].eliminated) continue;
      const hq = this.getHQ(pid);
      if (!hq || hq.hp <= 0) {
        this.players[pid].eliminated = true;
      } else if (this.cohesionEnabled && this.resources[pid].cohesion <= 0) {
        this.players[pid].eliminated = true;
        this.emitEvent({
          type: 'alert',
          team: pid,
          pos: { ...hq.pos },
          message: `¡COHESIÓN AL 0%! El ejército de ${this.players[pid].name} colapsó.`,
          severity: 'danger',
        });
      }
    }

    const surviving = this.getSurvivingAlliances();
    if (surviving.length === 1) {
      const winAl = surviving[0];
      this.winnerAlliance = winAl;
      this.winner = this.activePlayerIds.find((id) => this.getAlliance(id) === winAl) ?? 0;

      const lostByVp =
        this.gameMode === 'skirmish_vp' &&
        this.activeAlliances.some((al) => al !== winAl && this.allianceVp[al] <= 0);
      const lostByCohesion =
        this.cohesionEnabled &&
        this.activePlayerIds.some(
          (pid) => this.getAlliance(pid) !== winAl && this.resources[pid].cohesion <= 0
        );
      this.winReason = lostByVp ? 'victory_points' : lostByCohesion ? 'cohesion_collapsed' : 'hq_destroyed';
      return;
    }

    if (surviving.length === 0) {
      // Simultaneous wipe fallback: pick alliance with highest remaining VP/HQ HP
      let bestAl: AllianceId = this.activeAlliances[0] ?? 1;
      let bestVp = -1;
      for (const al of this.activeAlliances) {
        if (this.allianceVp[al] > bestVp) {
          bestVp = this.allianceVp[al];
          bestAl = al;
        }
      }
      this.winnerAlliance = bestAl;
      this.winner = this.activePlayerIds.find((id) => this.getAlliance(id) === bestAl) ?? 0;
      this.winReason = this.gameMode === 'skirmish_vp' ? 'victory_points' : 'hq_destroyed';
    }
  }
}

export function computeFormationOffsets(count: number, spacing: number): Vec2[] {
  if (count <= 1) return [{ x: 0, z: 0 }];
  if (count === 2) {
    return [
      { x: -spacing * 0.5, z: 0 },
      { x: spacing * 0.5, z: 0 },
    ];
  }
  if (count === 3) {
    return [
      { x: 0, z: spacing * 0.55 },
      { x: -spacing * 0.65, z: -spacing * 0.45 },
      { x: spacing * 0.65, z: -spacing * 0.45 },
    ];
  }
  if (count === 4) {
    const h = spacing * 0.55;
    return [
      { x: -h, z: h },
      { x: h, z: h },
      { x: -h, z: -h },
      { x: h, z: -h },
    ];
  }

  const offsets: Vec2[] = [{ x: 0, z: 0 }];
  const ringCount = count - 1;
  for (let i = 0; i < ringCount; i++) {
    const ang = (i / ringCount) * Math.PI * 2;
    const rad = count > 7 ? spacing * 1.18 : spacing;
    offsets.push({
      x: Math.cos(ang) * rad,
      z: Math.sin(ang) * rad,
    });
  }
  return offsets;
}

function shortestAngleDiff(a: number, b: number): number {
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}
