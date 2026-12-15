export interface Vec2 {
  x: number;
  z: number;
}

export type FactionId = 'felswand' | 'vesp' | 'xiscars';
export type GameMode = 'skirmish_vp' | 'annihilation';
export type Difficulty = 'easy' | 'normal' | 'hard';
export type TeamId = 0 | 1 | 2 | 3; // Slot/Player ID (0..3)
export type PlayerId = TeamId;
export type AllianceId = 1 | 2 | 3 | 4;
export type SlotControllerType = 'human' | 'ai' | 'empty';
export type MapId = 'rift_pass_2p' | 'crossroads_4p';

export interface PlayerColorPreset {
  id: string;
  name: string;
  hex: number;
  css: string;
}

export const PLAYER_COLORS: PlayerColorPreset[] = [
  { id: 'azure', name: 'Azul', hex: 0x4fb3ff, css: '#4fb3ff' },
  { id: 'crimson', name: 'Rojo', hex: 0xff5a52, css: '#ff5a52' },
  { id: 'emerald', name: 'Verde', hex: 0x42e388, css: '#42e388' },
  { id: 'amber', name: 'Dorado', hex: 0xf7b93e, css: '#f7b93e' },
  { id: 'violet', name: 'Violeta', hex: 0xb76eff, css: '#b76eff' },
  { id: 'teal', name: 'Turquesa', hex: 0x2de0d0, css: '#2de0d0' },
];

export function getPlayerColorPreset(colorId: string): PlayerColorPreset {
  return PLAYER_COLORS.find((c) => c.id === colorId) ?? PLAYER_COLORS[0];
}

export interface PlayerSlotConfig {
  slot: TeamId;
  name: string;
  controller: SlotControllerType;
  faction: FactionId;
  alliance: AllianceId;
  colorId: string;
  aiDifficulty?: Difficulty;
}

export interface PlayerState {
  id: TeamId;
  name: string;
  controller: 'human' | 'ai';
  faction: FactionId;
  alliance: AllianceId;
  colorHex: number;
  colorCss: string;
  aiDifficulty: Difficulty;
  eliminated: boolean;
}

export type UnitRole = 'engineer' | 'infantry' | 'heavy_infantry' | 'specialist' | 'vehicle';
export type MoraleState = 'steady' | 'wavering' | 'routing' | 'fervor';
export type CoverLevel = 'none' | 'light' | 'heavy';
export type RangeBand = 'short' | 'medium' | 'long';

export type BuildingKind = 'hq' | 'tier2' | 'tier3' | 'arsenal' | 'pillbox';
export type ResourcePointKind = 'vp' | 'req' | 'alloy' | 'nacar';

export type UpgradeId =
  // Felswand Arsenal
  | 'fels_flamethrowers'
  | 'fels_lowlight_visors'
  | 'fels_extended_arms'
  | 'fels_concussion_grenades'
  | 'fels_at_launchers'
  // Vesp Arsenal
  | 'vesp_gas_launchers'
  | 'vesp_assault_rifles'
  | 'vesp_white_phosphorus'
  | 'vesp_war_propaganda'
  // Xiscars Arsenal
  | 'xis_thermal_capacitors'
  | 'xis_optical_camo'
  | 'xis_cas_wing';

export type SquadWeaponId =
  | 'fels_flamethrower'
  | 'fels_smg'
  | 'fels_at_launcher'
  | 'fels_lmg'
  | 'vesp_gas_launcher'
  | 'vesp_assault_rifle'
  | 'vesp_lmg';

export interface SquadWeaponDefinition {
  id: SquadWeaponId;
  faction: FactionId;
  name: string;
  shortName: string;
  description: string;
  unitIds: string[];
  requiredUpgrade?: UpgradeId;
  costAlloy: number;
  costNacar: number;
  isLmg?: boolean;
}

export type AbilityId =
  | 'cavar_tunel'
  | 'granada_conmocion'
  | 'muro_acero'
  | 'pulso_sismico'
  | 'transporte_subterraneo'
  | 'embestida_demolicion'
  | 'granadas_gas'
  | 'disparo_perforante'
  | 'ejecucion_ejemplar'
  | 'saturacion_quimica'
  | 'salva_emboscada'
  | 'decreto_corte'
  | 'escudo_deflector';

export type AbilityTargetType = 'none' | 'point' | 'ally_squad';

export interface WeaponRangeProfile {
  short: number;  // <= 25 units
  medium: number; // 25..40 units
  long: number;   // 40..70 units
}

export interface WeaponStats {
  name: string;
  range: number;
  damage: number;
  cooldown: number;
  armorPenetration: number;
  moraleDamage: number;
  aoeRadius: number;
  projectileSpeed: number;
  isMelee: boolean;
  meleeRange?: number;
  meleeDamage?: number;
  meleeCooldown?: number;
  damageType: 'kinetic' | 'thermal' | 'seismic' | 'chemical' | 'drill' | 'corrosive' | 'flame' | 'explosive';
  rangeProfile: WeaponRangeProfile;
  optimalBand: RangeBand;
  canDamageArmor: boolean;     // true ONLY for explosives / anti-tank weapons!
  buildingBonus?: number;      // e.g. 1.7x vs pillboxes / buildings
  ignoresCover?: boolean;      // true for flamethrowers / gas / explosions
  spawnsMiniGas?: boolean;     // true for Vesp gas launcher upgrade
  fireArcHalfAngle?: number;   // directional cone half-angle in radians (e.g. PI/4 = 90° cone for Pillbox!)
  suppresses?: boolean;        // true for heavy MG pillbox / LMG suppression!
  isMachineGun?: boolean;      // true for rapid bullet stream & fast repeating MG audio
  requiresStationary?: boolean;// true for LMGs: cannot fire while squad is moving!
}

export interface AbilityDefinition {
  id: AbilityId;
  name: string;
  hotkey: 'Q';
  description: string;
  targetType: AbilityTargetType;
  range: number;
  cooldown: number;
  costReq: number;
  costAlloy: number;
  costNacar?: number;
  radius: number;
  duration: number;
  requiredVetLevel?: 0 | 1 | 2 | 3;
  requiredUpgrade?: UpgradeId;
}

export interface UnitDefinition {
  id: string;
  faction: FactionId;
  name: string;
  shortName: string;
  role: UnitRole;
  producedAt: 'hq' | 'tier2' | 'tier3';
  description: string;
  modelId: string;
  squadSize: number;
  costReq: number;
  costAlloy: number;
  costNacar: number;
  popCost: number;
  trainTime: number;
  hpPerModel: number;
  armor: number;
  isArmored: boolean;          // if true, immune to non-AT/non-explosive weapons!
  speed: number;
  radius: number;
  formationSpacing: number;
  visionRange: number;
  seismicRange: number;
  moraleMax: number;
  moraleResistance: number;
  gasResistance: number;
  canCapture: boolean;
  canUseTunnels: boolean;
  canBuild: boolean;           // Zapadores in both factions!
  canCutWire: boolean;
  crushesWire: boolean;        // Vehicles crush barbed wire!
  transportCapacity?: number;  // e.g. 2 squads for Felswand Transport Drill
  reinforceAuraRadius?: number;// e.g. 18m for Felswand Transport Drill
  mobileCoverRadius?: number;  // e.g. 11m for Vesp Escarabajo de Mando
  celadoraAuraRadius?: number; // e.g. 20m for Celadora & Escarabajo
  weapon: WeaponStats;
  ability: AbilityDefinition | null;
  passiveNote?: string;
  // --- Xiscars traits ---
  suppressionImmune?: boolean;   // Activos: never pinned / slowed by suppression
  fearless?: boolean;            // Activos: morale never drops (no routing)
  opticalCamo?: boolean;         // Guardia Humana: hidden while stationary in cover
  demoralizeRadius?: number;     // Autómata: enemy morale drain aura
  regenPerSec?: number;          // Autómata: nanobot self-repair (HP/s per model, out of combat)
  maxAlive?: number;             // unit cap per player (Autómata = 1)
  lossPenalty?: { req: number; alloy: number; nacar: number }; // resources lost when destroyed
  thermalFocus?: boolean;        // Lasgun: damage scales with # of squads focusing the same target
  canRequestExtraction?: boolean;// Guardia Humana: puede solicitar extracción rápida por VTOL
  // --- Army Cohesion & Rescue traits ---
  cohesionCost?: number;         // Army cohesion % lost when squad/vehicle is wiped
  abandonedCohesionCost?: number;// Felswand: cohesion % lost if left to bleed out without any rescue attempt
  canBeDowned?: boolean;         // true for infantry eligible for 50% downed/agonizing state
  hasStasisShield?: boolean;     // true for Xiscars Guardia Humana emergency stasis dome
  canGainVeterancy?: boolean;    // false for mindless Xiscars Activos
}

export interface BuildingDefinition {
  kind: BuildingKind;
  faction: FactionId;
  name: string;
  shortName: string;
  hotkey?: 'F1' | 'F2' | 'F3' | 'F4';
  description: string;
  costReq: number;
  costAlloy: number;
  costNacar: number;
  popCost?: number;
  buildTime: number;
  maxHp: number;
  armor: number;
  isArmored: boolean;
  radius: number;
  visionRange: number;
  maxCount: number; // 1 for tier2/tier3/arsenal, 6 for pillbox
  weapon?: WeaponStats;
  producesUnitIds: string[];
}

export interface UpgradeDefinition {
  id: UpgradeId;
  faction: FactionId;
  name: string;
  shortName: string;
  description: string;
  costReq: number;
  costAlloy: number;
  costNacar: number;
  researchTime: number;
}

export interface FactionInfo {
  id: FactionId;
  name: string;
  epithet: string;
  summary: string;
  strengths: string[];
  primaryColor: string;
  accentColor: string;
  hqName: string;
  hqHp: number;
  hqArmor: number;
  hqWeapon: WeaponStats;
  unitIds: string[];
  upgradeIds: UpgradeId[];
}

export interface SoldierState {
  id: number;
  offsetX: number;
  offsetZ: number;
  pos: Vec2;
  facing: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  attackCooldown: number;
  meleeCooldown: number;
  walkPhase: number;
}

export type SquadOrderType =
  | 'idle'
  | 'move'
  | 'attack_move'
  | 'attack_target'
  | 'melee_charge'
  | 'retreat'
  | 'enter_tunnel'
  | 'dig_tunnel'
  | 'burrow_assault'
  | 'build_structure'
  | 'build_wire'
  | 'cut_wire'
  | 'embark'
  | 'rescue_downed'
  | 'execute_downed'
  | 'finish_downed';

export interface SquadOrder {
  type: SquadOrderType;
  targetPos?: Vec2;
  targetEndPos?: Vec2;
  targetSquadId?: number;
  targetBuildingId?: number;
  targetHqTeam?: TeamId;
  targetTunnelId?: number;
  targetWireId?: number;
  targetDownedId?: number;
  tunnelEnd?: 'entry' | 'exit';
  buildKind?: BuildingKind;
}

export interface SquadStatusEffects {
  steelWallTimer: number;
  fervorTimer: number;
  corrodedTimer: number;
  slowedTimer: number;
  suppressedTimer: number;
  revealedTimer: number;
}

export interface UndergroundTransitState {
  mode: 'tunnel' | 'drill_transport';
  tunnelId?: number;
  startPos: Vec2;
  destPos: Vec2;
  elapsed: number;
  duration: number;
  warningEmitted: boolean;
}

export interface DiggingState {
  entryPos: Vec2;
  exitPos: Vec2;
  elapsed: number;
  duration: number;
  warningEmitted: boolean;
}

export interface SquadState {
  id: number;
  defId: string;
  faction: FactionId;
  team: TeamId;
  pos: Vec2;
  facing: number;
  soldiers: SoldierState[];
  morale: number;
  moraleMax: number;
  moraleState: MoraleState;
  abilityCooldown: number;
  order: SquadOrder;
  path: Vec2[];
  status: SquadStatusEffects;
  underground: UndergroundTransitState | null;
  digging: DiggingState | null;
  embarkedInSquadId: number | null; // inside a Transport Drill
  cargoSquadIds: number[];          // squads carried by this Transport Drill
  wireCutTimer: number;
  isConstructing: boolean;
  isMoving: boolean;
  isRetreating: boolean;
  inCombatTimer: number;
  lastDamagedTime: number;
  coverLevel: CoverLevel;
  kills: number;
  xp: number;
  vetLevel: 0 | 1 | 2 | 3;
  reinforceQueue: number;
  reinforceTimer: number;
  reinforceDuration: number;
  heatSources?: Record<number, number>; // attackerSquadId -> last lasgun hit time (thermal focus)
  carryingDownedId?: number | null;     // ID of friendly DownedUnitState being dragged/carried
  lastFatalHeavyBlast?: boolean;        // true if final lethal blow was heavy explosive/artillery
  equippedWeapon?: SquadWeaponId | null;// manual special weapon bought per squad
}

export interface DownedUnitState {
  id: number;
  defId: string;
  faction: FactionId;
  team: TeamId;
  pos: Vec2;
  bleedTimer: number;       // 45s countdown (paused while carried or medevac'd)
  maxBleedTimer: number;
  hp: number;               // health if enemy tries to finish off
  maxHp: number;
  stasisShieldHp: number;   // 140 for Xiscars Guardia Humana stasis dome, 0 otherwise
  stasisShieldMaxHp: number;
  vetLevel: 0 | 1 | 2 | 3;
  xp: number;
  carrierSquadId: number | null;
  vtolExtractingAirId: number | null;
  everPickedUp: boolean;    // Felswand brotherhood check (-15% if false when dying)
  equippedWeapon?: SquadWeaponId | null;
}

export interface ProductionItem {
  unitDefId: string;
  remainingTime: number;
  totalTime: number;
}

export interface ResearchItem {
  upgradeId: UpgradeId;
  remainingTime: number;
  totalTime: number;
}

export interface BuildingState {
  id: number;
  kind: BuildingKind;
  team: TeamId;
  faction: FactionId;
  pos: Vec2;
  rallyPoint: Vec2;
  radius: number;
  hp: number;
  maxHp: number;
  armor: number;
  isArmored: boolean;
  built: boolean;
  buildProgress: number; // 0..1
  buildTime: number;
  attackCooldown: number;
  facing: number;       // fixed embrasure / firing cone direction (radians)
  turretFacing: number; // current visual turret aim angle
  queue: ProductionItem[];
  researchQueue: ResearchItem[];
}

export interface BarbedWireState {
  id: number;
  team: TeamId;
  a: Vec2;
  b: Vec2;
  hp: number;
  maxHp: number;
  built: boolean;
  buildProgress: number;
  active: boolean;
}

export interface StrategicPointState {
  id: string;
  name: string;
  kind: ResourcePointKind;
  pos: Vec2;
  radius: number;
  owner: TeamId | null;
  capturingTeam: TeamId | null;
  captureProgress: number;
  contested: boolean;
  reqBonusPerMin: number;
  alloyBonusPerMin: number;
  nacarBonusPerMin: number;
}

export interface TunnelLink {
  id: number;
  team: TeamId;
  entryPos: Vec2;
  exitPos: Vec2;
  hp: number;
  maxHp: number;
  active: boolean;
}

export interface ActiveHazardZone {
  id: number;
  kind: 'toxic_gas' | 'white_phosphorus' | 'flame';
  team: TeamId;
  pos: Vec2;
  radius: number;
  remainingTime: number;
  totalTime: number;
  dps: number;
  blocksLos: boolean;
  friendlyFire: boolean; // true for White Phosphorus!
  canDamageArmor: boolean;
}

export interface PendingArtilleryStrike {
  id: number;
  team: TeamId;
  pos: Vec2;
  radius: number;
  countdown: number;
  totalDelay: number;
}

export interface ProjectileState {
  id: number;
  team: TeamId;
  attackerSquadId?: number;
  sourcePos: Vec2;
  pos: Vec2;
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
  buildingBonus: number;
  ignoresCover: boolean;
  corrodeOnHit?: boolean;
  spawnGasOnHit?: boolean;
  spawnFlameOnHit?: boolean;
  suppresses?: boolean;
  arcHeight: number;
  progress: number;
  distance: number;
}

export interface SeismicPing {
  id: number;
  team: TeamId;
  pos: Vec2;
  age: number;
  maxAge: number;
  intensity: number;
}

export interface TeamResources {
  req: number;
  alloy: number;
  nacar: number;
  reqIncomePerMin: number;
  alloyIncomePerMin: number;
  nacarIncomePerMin: number;
  popUsed: number;
  popMax: number;
  victoryPoints: number;
  cohesion: number;         // Army Cohesion / Global Morale (0..100)
  phosphorusCooldown: number;
  // Xiscars: apoyo aéreo
  vtolCooldown: number;     // despliegue / extracción de tropas por VTOL
  uavCooldown: number;      // VTOL de apoyo con UAVs terrestres
  kamikazeCooldown: number; // drones suicidas
  casCooldown: number;      // pasada CAS
}

export interface MatchStats {
  squadsTrained: [number, number, number, number];
  squadsLost: [number, number, number, number];
  modelsKilled: [number, number, number, number];
  tunnelsDug: [number, number, number, number];
  executionsPerformed: [number, number, number, number];
  gasCloudsDeployed: [number, number, number, number];
  buildingsConstructed: [number, number, number, number];
}

export interface MapObstacle {
  id: string;
  pos: Vec2;
  radius: number;
  height: number;
  blocksLos: boolean;
  kind: 'cliff' | 'rock' | 'ruin';
}

export interface CoverWall {
  id: string;
  a: Vec2;
  b: Vec2;
  height: number;
  coverType: 'heavy' | 'light';
  kind: 'barricade' | 'sandbags' | 'trench_wall';
}

export interface CoverCrater {
  id: string;
  pos: Vec2;
  radius: number;
  coverType: 'light' | 'heavy';
  kind: 'crater' | 'rubble';
}

export type AirUnitKind = 'vtol_transport' | 'vtol_uav' | 'vtol_cas' | 'kamikaze';

export interface AirUnitState {
  id: number;
  team: TeamId;
  kind: AirUnitKind;
  pos: Vec2;
  facing: number;
  hp: number;
  maxHp: number;
  speed: number;
  phase: 'inbound' | 'deploying' | 'outbound' | 'strafing';
  timer: number;
  origin: Vec2;
  target: Vec2;
  exit: Vec2;
  cargoSquadIds: number[];
  targetSquadId?: number;
  dir: Vec2;
  fxTimer: number;
  strafeTimer: number;
  missilesLeft: number;
  salvoDone: boolean;
  /** 'drop' = base -> punto (despliegue). 'extract' = campo -> base (extracción). 'medevac' = rescate médico. */
  mission?: 'drop' | 'extract' | 'medevac';
  /** Escuadras que solicitaron extracción y a las que este VTOL va a recoger. */
  pickupSquadIds?: number[];
  /** Herido crítico en estasis que este VTOL médico va a rescatar. */
  medevacDownedId?: number;
  /** true cuando ya se avisó a los enemigos que lo ven (evita spam de alertas). */
  announced?: boolean;
}

export interface GameConfig {
  playerFaction: FactionId;
  gameMode: GameMode;
  difficulty: Difficulty;
  startingVp?: number;
  cohesionEnabled?: boolean;
  seed?: number;
  mapId?: MapId;
  players?: PlayerSlotConfig[];
  localPlayerId?: TeamId;
}

export type GameCommand =
  | { type: 'move'; team: TeamId; squadIds: number[]; targetPos: Vec2 }
  | { type: 'attack_move'; team: TeamId; squadIds: number[]; targetPos: Vec2 }
  | {
    type: 'attack_target';
    team: TeamId;
    squadIds: number[];
    targetSquadId?: number;
    targetBuildingId?: number;
    targetHqTeam?: TeamId;
    targetTunnelId?: number;
  }
  | {
    type: 'melee_charge';
    team: TeamId;
    squadIds: number[];
    targetSquadId?: number;
    targetBuildingId?: number;
    targetHqTeam?: TeamId;
    targetTunnelId?: number;
  }
  | { type: 'retreat'; team: TeamId; squadIds: number[] }
  | { type: 'reinforce_squad'; team: TeamId; squadIds: number[] }
  | { type: 'stop'; team: TeamId; squadIds: number[] }
  | { type: 'enter_tunnel'; team: TeamId; squadIds: number[]; tunnelId: number; end: 'entry' | 'exit' }
  | { type: 'embark_transport'; team: TeamId; squadIds: number[]; transportSquadId: number }
  | { type: 'disembark_transport'; team: TeamId; transportSquadId: number }
  | { type: 'build_structure'; team: TeamId; squadId: number; kind: BuildingKind; targetPos: Vec2; facing?: number }
  | { type: 'resume_construction'; team: TeamId; squadIds: number[]; buildingId?: number; wireId?: number }
  | { type: 'build_wire'; team: TeamId; squadId: number; targetPos: Vec2; facingAngle?: number }
  | { type: 'cut_wire'; team: TeamId; squadIds: number[]; wireId: number }
  | { type: 'call_phosphorus'; team: TeamId; targetPos: Vec2 }
  | { type: 'vtol_drop'; team: TeamId; squadIds: number[]; targetPos: Vec2 }
  | { type: 'vtol_uav_drop'; team: TeamId; targetPos: Vec2 }
  | { type: 'vtol_extract'; team: TeamId; squadIds: number[] }
  | { type: 'vtol_medevac'; team: TeamId; downedId: number }
  | { type: 'launch_kamikaze'; team: TeamId; targetPos: Vec2; targetSquadId?: number }
  | { type: 'call_cas'; team: TeamId; targetPos: Vec2; facing?: number }
  | { type: 'rescue_downed'; team: TeamId; squadId: number; downedId: number }
  | { type: 'execute_downed'; team: TeamId; squadId: number; downedId: number }
  | { type: 'finish_downed'; team: TeamId; squadIds: number[]; downedId: number }
  | {
    type: 'use_ability';
    team: TeamId;
    squadId: number;
    targetPos?: Vec2;
    targetSquadId?: number;
  }
  | { type: 'train_unit'; team: TeamId; buildingId?: number; unitDefId: string }
  | { type: 'cancel_production'; team: TeamId; buildingId?: number; queueIndex: number }
  | { type: 'research_upgrade'; team: TeamId; upgradeId: UpgradeId }
  | { type: 'equip_squad_weapon'; team: TeamId; squadId: number; weaponId: SquadWeaponId }
  | { type: 'set_rally'; team: TeamId; buildingId?: number; targetPos: Vec2 };

export type SimEvent =
  | {
      type: 'weapon_fire';
      from: Vec2;
      to: Vec2;
      damageType: WeaponStats['damageType'];
      team: TeamId;
      isMachineGun?: boolean;
      isRedLaser?: boolean;
    }
  | { type: 'impact'; pos: Vec2; radius: number; damageType: WeaponStats['damageType'] }
  | { type: 'ricochet'; pos: Vec2 }
  | { type: 'melee_hit'; pos: Vec2; team: TeamId }
  | { type: 'execution'; celadoraPos: Vec2; victimPos: Vec2; radius: number; team: TeamId }
  | { type: 'seismic_pulse'; pos: Vec2; radius: number; team: TeamId }
  | { type: 'tunnel_warning'; pos: Vec2; team: TeamId }
  | { type: 'tunnel_opened'; entryPos: Vec2; exitPos: Vec2; team: TeamId }
  | { type: 'drill_emerge'; pos: Vec2; radius: number; team: TeamId }
  | { type: 'gas_deployed'; pos: Vec2; radius: number; team: TeamId }
  | { type: 'phosphorus_warning'; pos: Vec2; radius: number; team: TeamId }
  | { type: 'phosphorus_strike'; pos: Vec2; radius: number; team: TeamId }
  | { type: 'point_captured'; pointId: string; owner: TeamId; pos: Vec2 }
  | { type: 'building_completed'; buildingId: number; kind: BuildingKind; team: TeamId; pos: Vec2 }
  | { type: 'upgrade_completed'; upgradeId: UpgradeId; team: TeamId }
  | { type: 'wire_cut'; pos: Vec2 }
  | { type: 'squad_reinforced'; pos: Vec2; team: TeamId; squadId: number }
  | { type: 'veterancy_up'; pos: Vec2; team: TeamId; squadId: number; level: 1 | 2 | 3 }
  | { type: 'squad_wiped'; pos: Vec2; team: TeamId; defId: string }
  | { type: 'air_destroyed'; pos: Vec2; team: TeamId; kind: AirUnitKind }
  | { type: 'kamikaze_blast'; pos: Vec2; radius: number; team: TeamId }
  | { type: 'vtol_deploy'; pos: Vec2; radius: number; team: TeamId; kind: AirUnitKind }
  | { type: 'cohesion_loss'; team: TeamId; delta: number; remaining: number; unitName: string; reason: string; pos: Vec2 }
  | { type: 'unit_downed'; downedId: number; team: TeamId; faction: FactionId; pos: Vec2; hasStasis: boolean }
  | { type: 'unit_rescued'; team: TeamId; unitName: string; pos: Vec2 }
  | { type: 'alert'; team: TeamId; pos: Vec2; message: string; severity: 'info' | 'warning' | 'danger' };

export function distSq(a: Vec2, b: Vec2): number {
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  return dx * dx + dz * dz;
}

export function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function angleBetween(from: Vec2, to: Vec2): number {
  return Math.atan2(to.x - from.x, to.z - from.z);
}
