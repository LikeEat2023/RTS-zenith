import {
  ECONOMY_CONFIG,
  getBuildingDef,
  getReinforceCost,
  getSquadWeaponDef,
  getUnitDef,
  getUpgradeDef,
} from './factions';
import { clampToMap } from './map';
import { GameSimulation } from './simulation';
import {
  BuildingKind,
  BuildingState,
  Difficulty,
  SquadState,
  SquadWeaponId,
  TeamId,
  UpgradeId,
  Vec2,
  angleBetween,
  clamp,
  dist,
} from './types';

interface AIProfile {
  decisionInterval: number;
  maxSquads: number;
  abilityGlobalCooldown: number;
  allowTechTier2: boolean;
  allowTechTier3: boolean;
  allowArsenal: boolean;
  allowPillbox: boolean;
  arsenalDelay: number;
  tier2Delay: number;
  tier3Delay: number;
  targetVehicles: number;
  allowTunnelsAndDrill: boolean;
  allowRetreatAndReinforce: boolean;
  useStrategicDoctrine: boolean;
  pushHqThreshold: number;
}

const AI_PROFILES: Record<Difficulty, AIProfile> = {
  // Fácil: ritmo accesible, pero construye Arsenal -> F2 -> F3 y despliega vehículos en mid/late game
  easy: {
    decisionInterval: 4.0,
    maxSquads: 6,
    abilityGlobalCooldown: 24,
    allowTechTier2: true,
    allowTechTier3: true,
    allowArsenal: true,
    allowPillbox: false,
    arsenalDelay: 20,
    tier2Delay: 42,
    tier3Delay: 78,
    targetVehicles: 1,
    allowTunnelsAndDrill: false,
    allowRetreatAndReinforce: false,
    useStrategicDoctrine: false,
    pushHqThreshold: 99,
  },
  // Normal: la antigua IA Difícil (presión sólida, combos, edificios y vehículos completos)
  normal: {
    decisionInterval: 1.8,
    maxSquads: 10,
    abilityGlobalCooldown: 5,
    allowTechTier2: true,
    allowTechTier3: true,
    allowArsenal: true,
    allowPillbox: true,
    arsenalDelay: 6,
    tier2Delay: 20,
    tier3Delay: 40,
    targetVehicles: 2,
    allowTunnelsAndDrill: true,
    allowRetreatAndReinforce: true,
    useStrategicDoctrine: false,
    pushHqThreshold: 6,
  },
  // Difícil: IA ESTRATÉGICA — usa el mismo límite de población (55) y economía justa (1.0x) que el jugador,
  // pero despliega todo el ejército que pueda, esquiva y flanquea conos de Pitbox con AT/explosivos,
  // castiga coberturas con granadas y levanta defensas avanzadas en puntos estratégicos!
  hard: {
    decisionInterval: 1.0,
    maxSquads: 99,
    abilityGlobalCooldown: 0,
    allowTechTier2: true,
    allowTechTier3: true,
    allowArsenal: true,
    allowPillbox: true,
    arsenalDelay: 4,
    tier2Delay: 16,
    tier3Delay: 32,
    targetVehicles: 2,
    allowTunnelsAndDrill: true,
    allowRetreatAndReinforce: true,
    useStrategicDoctrine: true,
    pushHqThreshold: 6,
  },
};

export class SkirmishAI {
  readonly team: TeamId;
  readonly difficulty: Difficulty;
  private profile: AIProfile;
  private decisionTimer: number;
  private abilityThrottleTimer = 0;
  private squadAssignments = new Map<number, string>();
  private lastKiteTime = new Map<number, number>();

  constructor(team: TeamId, difficulty: Difficulty) {
    this.team = team;
    this.difficulty = difficulty;
    this.profile = AI_PROFILES[difficulty];
    this.decisionTimer = difficulty === 'easy' ? 3.5 : difficulty === 'normal' ? 1.5 : 0.6;
  }

  update(sim: GameSimulation, dt: number): void {
    if (sim.winner !== null) return;
    if (sim.players[this.team]?.eliminated) return;
    if (this.abilityThrottleTimer > 0) {
      this.abilityThrottleTimer = Math.max(0, this.abilityThrottleTimer - dt);
    }

    this.decisionTimer -= dt;
    if (this.decisionTimer > 0) return;
    this.decisionTimer = this.profile.decisionInterval;

    this.manageBaseConstruction(sim);
    this.manageProduction(sim);
    this.manageResearch(sim);
    this.manageSquadWeapons(sim);
    this.manageReinforcements(sim);
    this.manageAbilities(sim);
    this.manageSquadOrders(sim);
  }

  /**
   * Returns the dedicated base-builder Zapadores squad while tech buildings (F2/F3/Arsenal)
   * are still pending, preventing it from suiciding across the map before base tech is done!
   */
  private getDedicatedEngineerId(sim: GameSimulation): number | null {
    const needsTech =
      (this.profile.allowTechTier2 && !sim.getBuildingByKind(this.team, 'tier2', true)) ||
      (this.profile.allowTechTier3 && !sim.getBuildingByKind(this.team, 'tier3', true)) ||
      (this.profile.allowArsenal && !sim.getBuildingByKind(this.team, 'arsenal', true)) ||
      sim.buildings.some((b) => b.team === this.team && !b.built && b.hp > 0);

    if (!needsTech) return null;

    const hq = sim.getHQ(this.team);
    const builders = sim.squads.filter(
      (s) =>
        s.team === this.team &&
        !s.underground &&
        s.embarkedInSquadId === null &&
        getUnitDef(s.defId).canBuild &&
        s.soldiers.some((m) => m.alive)
    );
    if (builders.length === 0) return null;
    if (!hq) return builders[0].id;
    // Pick the engineer closest to HQ
    builders.sort((a, b) => dist(a.pos, hq.pos) - dist(b.pos, hq.pos));
    return builders[0].id;
  }

  private getResourceReserve(sim: GameSimulation): { req: number; alloy: number; nacar: number } {
    const fac = sim.getTeamFaction(this.team);
    const queuedCombatSquads = sim.buildings
      .filter((b) => b.team === this.team && b.hp > 0)
      .reduce(
        (acc, b) => acc + b.queue.filter((q) => !getUnitDef(q.unitDefId).canBuild).length,
        0
      );
    const myCombatSquads =
      sim.squads.filter((s) => s.team === this.team && !getUnitDef(s.defId).canBuild).length +
      queuedCombatSquads;

    // Vesp relies on numerical presence (3 squads) before holding resources; Felswand needs 2 quality squads
    const minArmyForTech = fac === 'vesp' ? 3 : 2;
    if (myCombatSquads < minArmyForTech) return { req: 0, alloy: 0, nacar: 0 };

    if (
      this.profile.allowArsenal &&
      sim.time >= this.profile.arsenalDelay &&
      !sim.getBuildingByKind(this.team, 'arsenal')
    ) {
      const def = getBuildingDef(fac, 'arsenal');
      return { req: def.costReq, alloy: def.costAlloy, nacar: def.costNacar };
    }

    if (
      this.profile.allowTechTier2 &&
      sim.time >= this.profile.tier2Delay &&
      sim.getBuildingByKind(this.team, 'arsenal', true) &&
      !sim.getBuildingByKind(this.team, 'tier2')
    ) {
      const def = getBuildingDef(fac, 'tier2');
      return { req: def.costReq, alloy: def.costAlloy, nacar: def.costNacar };
    }

    if (
      this.profile.allowTechTier3 &&
      sim.time >= this.profile.tier3Delay &&
      sim.getBuildingByKind(this.team, 'tier2', true) &&
      !sim.getBuildingByKind(this.team, 'tier3')
    ) {
      const def = getBuildingDef(fac, 'tier3');
      return { req: def.costReq, alloy: def.costAlloy, nacar: def.costNacar };
    }

    const hasT3Built = Boolean(sim.getBuildingByKind(this.team, 'tier3', true));
    const vehicleCount = this.countVehicles(sim);
    if (hasT3Built && vehicleCount < this.profile.targetVehicles) {
      return { req: 200, alloy: 85, nacar: 45 };
    }

    return { req: 0, alloy: 0, nacar: 0 };
  }

  private countVehicles(sim: GameSimulation): number {
    const live = sim.squads.filter(
      (s) => s.team === this.team && getUnitDef(s.defId).role === 'vehicle'
    ).length;
    const queued = sim.buildings
      .filter((b) => b.team === this.team && b.hp > 0)
      .reduce(
        (acc, b) => acc + b.queue.filter((q) => getUnitDef(q.unitDefId).role === 'vehicle').length,
        0
      );
    return live + queued;
  }

  private manageBaseConstruction(sim: GameSimulation): void {
    const hq = sim.getHQ(this.team);
    if (!hq || hq.hp <= 0) return;

    const freeBuilders = sim.squads.filter(
      (s) =>
        s.team === this.team &&
        !s.underground &&
        !s.isRetreating &&
        s.embarkedInSquadId === null &&
        s.soldiers.some((m) => m.alive) &&
        getUnitDef(s.defId).canBuild &&
        s.order.type !== 'build_structure' &&
        s.order.type !== 'build_wire' &&
        s.order.type !== 'cut_wire'
    );
    if (freeBuilders.length === 0) return;

    const dedicatedId = this.getDedicatedEngineerId(sim);
    const baseBuilder =
      (dedicatedId !== null ? freeBuilders.find((s) => s.id === dedicatedId) : undefined) ??
      [...freeBuilders].sort((a, b) => dist(a.pos, hq.pos) - dist(b.pos, hq.pos))[0];

    const res = sim.resources[this.team];
    const fac = hq.faction;
    const fwd = sim.getForwardDirFromHq(this.team);
    const right = Math.abs(fwd.z) < 0.01 ? { x: 0, z: 1 } : { x: -fwd.z, z: fwd.x };
    const hqFacing = angleBetween(hq.pos, sim.getMapCenter());
    const visibleEnemies = sim.squads.filter(
      (e) =>
        sim.isEnemy(this.team, e.team) &&
        !e.underground &&
        e.embarkedInSquadId === null &&
        e.soldiers.some((m) => m.alive) &&
        sim.fog.isSquadVisibleTo(e, this.team)
    );

    const tryBuildAt = (
      builderSq: SquadState,
      kind: BuildingKind,
      pos: Vec2,
      facing: number
    ): boolean => {
      const existing = sim.buildings.filter((b) => b.team === this.team && b.kind === kind && b.hp > 0);
      const bDef = getBuildingDef(fac, kind);
      if (existing.length >= bDef.maxCount) return false;
      const bPop = bDef.popCost ?? 0;
      if (bPop > 0 && res.popUsed + bPop > res.popMax) return false;
      if (res.req < bDef.costReq || res.alloy < bDef.costAlloy || res.nacar < bDef.costNacar) {
        return false;
      }
      return sim.dispatch({
        type: 'build_structure',
        team: this.team,
        squadId: builderSq.id,
        kind,
        targetPos: clampToMap(pos, 10, sim.map),
        facing,
      }).ok;
    };

    const tryBuildNearHq = (
      builderSq: SquadState,
      kind: BuildingKind,
      offsets: Array<[number, number]>
    ): boolean => {
      for (const [ox, oz] of offsets) {
        const pos: Vec2 = {
          x: hq.pos.x + fwd.x * ox + right.x * oz,
          z: hq.pos.z + fwd.z * ox + right.z * oz,
        };
        if (tryBuildAt(builderSq, kind, pos, hqFacing)) return true;
      }
      return false;
    };

    // 1. Resume any unfinished friendly building (or wire) that lost its builder!
    const unfinished = sim.buildings.find(
      (b) =>
        b.team === this.team &&
        !b.built &&
        b.hp > 0 &&
        !sim.squads.some(
          (s) =>
            s.team === this.team &&
            s.order.type === 'build_structure' &&
            s.order.targetBuildingId === b.id
        )
    );
    if (unfinished) {
      const closestBuilder = [...freeBuilders].sort(
        (a, b) => dist(a.pos, unfinished.pos) - dist(b.pos, unfinished.pos)
      )[0];
      sim.dispatch({
        type: 'resume_construction',
        team: this.team,
        squadIds: [closestBuilder.id],
        buildingId: unfinished.id,
      });
      return;
    }

    // 2. Priority tech chain on baseBuilder: F4 (Arsenal) -> F2 -> F3 (Taller!)
    let baseBuilderBusy = false;
    if (
      this.profile.allowArsenal &&
      sim.time >= this.profile.arsenalDelay &&
      !sim.getBuildingByKind(this.team, 'arsenal')
    ) {
      if (
        tryBuildNearHq(baseBuilder, 'arsenal', [
          [-6, -18],
          [-6, 18],
          [18, -18],
          [18, 18],
        ])
      ) {
        baseBuilderBusy = true;
      }
    }

    if (
      !baseBuilderBusy &&
      this.profile.allowTechTier2 &&
      sim.time >= this.profile.tier2Delay &&
      sim.getBuildingByKind(this.team, 'arsenal', true) &&
      !sim.getBuildingByKind(this.team, 'tier2')
    ) {
      if (
        tryBuildNearHq(baseBuilder, 'tier2', [
          [18, -18],
          [20, 18],
          [14, -26],
        ])
      ) {
        baseBuilderBusy = true;
      }
    }

    if (
      !baseBuilderBusy &&
      this.profile.allowTechTier3 &&
      sim.time >= this.profile.tier3Delay &&
      sim.getBuildingByKind(this.team, 'tier2', true) &&
      !sim.getBuildingByKind(this.team, 'tier3')
    ) {
      if (
        tryBuildNearHq(baseBuilder, 'tier3', [
          [22, 18],
          [22, -18],
          [14, 26],
          [-6, 20],
          [32, 0],
        ])
      ) {
        baseBuilderBusy = true;
      }
    }

    // 3. Forward Strategic Pillboxes (respecting 7-pop cost & vehicle headroom!)
    const defenseBuilders = freeBuilders.filter(
      (b) => !(baseBuilderBusy && b.id === baseBuilder.id) && (dedicatedId === null || b.id !== dedicatedId)
    );
    const pbBuilderPool =
      defenseBuilders.length > 0
        ? defenseBuilders
        : !baseBuilderBusy && dedicatedId === null
          ? [baseBuilder]
          : [];

    if (
      pbBuilderPool.length > 0 &&
      this.profile.allowPillbox &&
      sim.time > 45 &&
      sim.getBuildingByKind(this.team, 'tier2', true) &&
      (!sim.getBuildingByKind(this.team, 'tier3', true) || this.countVehicles(sim) >= 1)
    ) {
      const reserve = this.getResourceReserve(sim);
      const pbDef = getBuildingDef(fac, 'pillbox');
      const pbPop = pbDef.popCost ?? 0;
      const pillboxes = sim.buildings.filter(
        (b) => b.team === this.team && b.kind === 'pillbox' && b.hp > 0
      );
      const maxPb = this.profile.useStrategicDoctrine ? 2 : 1;
      // Leave pop headroom for flagship vehicles before committing 7 pop to a Pillbox!
      const popHeadroomOk =
        res.popUsed + pbPop <= res.popMax &&
        (this.countVehicles(sim) >= this.profile.targetVehicles || res.popMax - res.popUsed >= pbPop + 8);

      if (
        pillboxes.length < maxPb &&
        popHeadroomOk &&
        res.req >= Math.max(175, pbDef.costReq) + reserve.req &&
        res.alloy >= Math.max(55, pbDef.costAlloy) + reserve.alloy
      ) {
        let builtForwardPb = false;

        if (this.profile.useStrategicDoctrine) {
          // Prioritize owned VPs, then owned Nácar Negro, then owned Alloy/Req points without a Pillbox nearby
          const priorityPoints = sim.strategicPoints
            .filter(
              (sp) =>
                sp.owner === this.team &&
                !pillboxes.some((pb) => dist(pb.pos, sp.pos) < 36) &&
                !visibleEnemies.some((e) => dist(e.pos, sp.pos) < 24)
            )
            .sort((a, b) => {
              const rank = (k: typeof a.kind) => (k === 'vp' ? 0 : k === 'nacar' ? 1 : k === 'alloy' ? 2 : 3);
              if (rank(a.kind) !== rank(b.kind)) return rank(a.kind) - rank(b.kind);
              return dist(a.pos, hq.pos) - dist(b.pos, hq.pos);
            });

          for (const sp of priorityPoints) {
            const closestEng = [...pbBuilderPool].sort(
              (a, b) => dist(a.pos, sp.pos) - dist(b.pos, sp.pos)
            )[0];
            if (!closestEng || dist(closestEng.pos, sp.pos) > 155) continue;

            // Place 17–21m on OUR HQ side of the point, aimed straight through the point toward the enemy!
            const toHqX = hq.pos.x - sp.pos.x;
            const toHqZ = hq.pos.z - sp.pos.z;
            const toHqLen = Math.max(0.01, Math.hypot(toHqX, toHqZ));
            const ux = toHqX / toHqLen;
            const uz = toHqZ / toHqLen;
            const px = -uz;
            const pz = ux;
            const candidateOffsets: Array<[number, number]> = [
              [18, 0],
              [19, -9],
              [19, 9],
              [22, 0],
            ];
            for (const [backDist, lat] of candidateOffsets) {
              const cand = clampToMap(
                { x: sp.pos.x + ux * backDist + px * lat, z: sp.pos.z + uz * backDist + pz * lat },
                12,
                sim.map
              );
              const facing = angleBetween(cand, sp.pos);
              if (tryBuildAt(closestEng, 'pillbox', cand, facing)) {
                builtForwardPb = true;
                break;
              }
            }
            if (builtForwardPb) break;
          }
        }

        // Fallback: defensive Pillbox covering base lane if no forward points held yet
        if (!builtForwardPb && (!this.profile.useStrategicDoctrine || sim.time > 90)) {
          const eng = [...pbBuilderPool].sort((a, b) => dist(a.pos, hq.pos) - dist(b.pos, hq.pos))[0];
          if (eng) {
            tryBuildNearHq(eng, 'pillbox', [
              [42, -16],
              [42, 16],
              [38, 0],
            ]);
          }
        }
      }
    }

    // 4. Hard AI Field Fortifications: Barbed Wire blocking flank/point approaches!
    if (
      this.profile.useStrategicDoctrine &&
      sim.time > 50 &&
      sim.getBuildingByKind(this.team, 'tier2', true)
    ) {
      const reserve = this.getResourceReserve(sim);
      const activeWires = sim.wires.filter((w) => w.active && w.team === this.team);
      if (
        activeWires.length < 3 &&
        res.req >= ECONOMY_CONFIG.wireCostReq + reserve.req + 30
      ) {
        const wireEng = freeBuilders.find(
          (b) =>
            b.id !== dedicatedId &&
            b.order.type !== 'build_structure' &&
            b.order.type !== 'build_wire' &&
            b.inCombatTimer <= 0
        );
        if (wireEng) {
          const targetSp = sim.strategicPoints.find(
            (sp) =>
              sp.owner === this.team &&
              dist(wireEng.pos, sp.pos) <= 58 &&
              !activeWires.some(
                (w) => dist({ x: (w.a.x + w.b.x) * 0.5, z: (w.a.z + w.b.z) * 0.5 }, sp.pos) < 26
              ) &&
              !visibleEnemies.some((e) => dist(e.pos, sp.pos) < 22)
          );
          if (targetSp) {
            // Lay wire on the enemy-facing side of the captured point (perpendicular to approach from HQ)
            const toSpX = targetSp.pos.x - hq.pos.x;
            const toSpZ = targetSp.pos.z - hq.pos.z;
            const toSpLen = Math.max(0.01, Math.hypot(toSpX, toSpZ));
            const ux = toSpX / toSpLen;
            const uz = toSpZ / toSpLen;
            const wireCenter = clampToMap(
              { x: targetSp.pos.x + ux * 13.5, z: targetSp.pos.z + uz * 13.5 },
              10,
              sim.map
            );
            sim.dispatch({
              type: 'build_wire',
              team: this.team,
              squadId: wireEng.id,
              targetPos: wireCenter,
              facingAngle: Math.atan2(uz, ux) + Math.PI / 2,
            });
          }
        }
      }
    }
  }

  private manageResearch(sim: GameSimulation): void {
    const arsenal = sim.getBuildingByKind(this.team, 'arsenal', true);
    if (!arsenal || arsenal.researchQueue.length > 0) return;

    const fac = arsenal.faction;
    const combatCount =
      sim.squads.filter((s) => s.team === this.team && !getUnitDef(s.defId).canBuild).length +
      sim.buildings
        .filter((b) => b.team === this.team && b.hp > 0)
        .reduce((acc, b) => acc + b.queue.filter((q) => !getUnitDef(q.unitDefId).canBuild).length, 0);
    const minArmyForTech = fac === 'vesp' ? 3 : 2;
    if (combatCount < minArmyForTech) return;
    if (sim.getBuildingByKind(this.team, 'tier3', true) && this.countVehicles(sim) < 1) return;

    const enemyHasPillbox = sim.buildings.some(
      (b) => sim.isEnemy(this.team, b.team) && b.kind === 'pillbox' && b.hp > 0
    );
    const enemyHasArmor =
      sim.squads.some((s) => sim.isEnemy(this.team, s.team) && getUnitDef(s.defId).isArmored) ||
      enemyHasPillbox;
    const enemyInCover = sim.squads.some(
      (s) =>
        sim.isEnemy(this.team, s.team) &&
        s.coverLevel !== 'none' &&
        sim.fog.isSquadVisibleTo(s, this.team)
    );

    const order: UpgradeId[] =
      arsenal.faction === 'xiscars'
        ? ['xis_thermal_capacitors', 'xis_optical_camo']
        : arsenal.faction === 'felswand'
        ? enemyHasArmor
          ? [
            'fels_at_launchers',
            'fels_concussion_grenades',
            'fels_extended_arms',
            'fels_lowlight_visors',
            'fels_flamethrowers',
          ]
          : this.profile.useStrategicDoctrine && enemyInCover
            ? [
              'fels_concussion_grenades',
              'fels_extended_arms',
              'fels_lowlight_visors',
              'fels_flamethrowers',
              'fels_at_launchers',
            ]
            : [
              'fels_concussion_grenades',
              'fels_extended_arms',
              'fels_lowlight_visors',
              'fels_flamethrowers',
              'fels_at_launchers',
            ]
        : this.profile.useStrategicDoctrine && enemyInCover
          ? [
            'vesp_gas_launchers',
            'vesp_assault_rifles',
            'vesp_white_phosphorus',
            'vesp_war_propaganda',
          ]
          : [
            'vesp_assault_rifles',
            'vesp_war_propaganda',
            'vesp_white_phosphorus',
            'vesp_gas_launchers',
          ];

    const res = sim.resources[this.team];
    const reserve = this.getResourceReserve(sim);
    for (const upId of order) {
      if (sim.hasUpgrade(this.team, upId)) continue;
      const def = getUpgradeDef(upId);
      if (
        res.req >= def.costReq + reserve.req &&
        res.alloy >= def.costAlloy + reserve.alloy &&
        res.nacar >= def.costNacar + reserve.nacar
      ) {
        sim.dispatch({ type: 'research_upgrade', team: this.team, upgradeId: upId });
        return;
      }
    }
  }

  private manageSquadWeapons(sim: GameSimulation): void {
    const res = sim.resources[this.team];
    const reserve = this.getResourceReserve(sim);
    const enemyHasArmor =
      sim.squads.some((s) => sim.isEnemy(this.team, s.team) && getUnitDef(s.defId).isArmored) ||
      sim.buildings.some((b) => sim.isEnemy(this.team, b.team) && b.kind === 'pillbox' && b.hp > 0);

    const tryEquip = (sq: SquadState, weaponId: SquadWeaponId): boolean => {
      if (sq.equippedWeapon) return false;
      const wDef = getSquadWeaponDef(weaponId);
      if (wDef.requiredUpgrade && !sim.hasUpgrade(this.team, wDef.requiredUpgrade)) return false;
      if (res.alloy < wDef.costAlloy + reserve.alloy || res.nacar < wDef.costNacar + reserve.nacar) {
        return false;
      }
      return sim.dispatch({ type: 'equip_squad_weapon', team: this.team, squadId: sq.id, weaponId }).ok;
    };

    const mySquads = sim.squads.filter(
      (s) =>
        s.team === this.team &&
        !s.underground &&
        !s.isRetreating &&
        s.embarkedInSquadId === null &&
        s.soldiers.some((m) => m.alive)
    );

    const guardiasLmgCount = mySquads.filter(
      (s) => s.equippedWeapon === 'fels_lmg' || s.equippedWeapon === 'vesp_lmg'
    ).length;

    for (const sq of mySquads) {
      if (sq.equippedWeapon) continue;
      if (sq.defId === 'felswand_zapadores') {
        if (tryEquip(sq, 'fels_flamethrower')) return;
      } else if (sq.defId === 'vesp_zapadores') {
        if (tryEquip(sq, 'vesp_gas_launcher')) return;
      } else if (sq.defId === 'vesp_levas') {
        if (tryEquip(sq, 'vesp_assault_rifle')) return;
      } else if (sq.defId === 'felswand_fusileros') {
        if (enemyHasArmor && sim.hasUpgrade(this.team, 'fels_at_launchers')) {
          if (tryEquip(sq, 'fels_at_launcher')) return;
        } else if (tryEquip(sq, 'fels_smg')) {
          return;
        }
      } else if (sq.defId === 'felswand_guardias') {
        if (enemyHasArmor && sim.hasUpgrade(this.team, 'fels_at_launchers')) {
          if (tryEquip(sq, 'fels_at_launcher')) return;
        } else if (guardiasLmgCount < 1 && tryEquip(sq, 'fels_lmg')) {
          return;
        } else if (tryEquip(sq, 'fels_smg')) {
          return;
        }
      } else if (sq.defId === 'vesp_guardia') {
        if (!enemyHasArmor && guardiasLmgCount < 1 && tryEquip(sq, 'vesp_lmg')) {
          return;
        }
      }
    }
  }

  private manageReinforcements(sim: GameSimulation): void {
    if (!this.profile.allowRetreatAndReinforce) return;
    const res = sim.resources[this.team];
    for (const sq of sim.squads) {
      if (sq.team !== this.team || sq.underground || sq.isRetreating || sq.embarkedInSquadId !== null)
        continue;
      if (!sim.canSquadReinforceAtCurrentPos(sq)) continue;
      const def = getUnitDef(sq.defId);
      if (def.squadSize <= 1) continue;
      const missing = sq.soldiers.filter((s) => !s.alive).length - sq.reinforceQueue;
      if (missing <= 0) continue;
      const cost = getReinforceCost(def);
      if (res.req >= cost.req && res.alloy >= cost.alloy) {
        sim.dispatch({ type: 'reinforce_squad', team: this.team, squadIds: [sq.id] });
      }
    }
  }

  private manageProduction(sim: GameSimulation): void {
    const hq = sim.getHQ(this.team);
    if (!hq || hq.hp <= 0) return;

    const mySquads = sim.squads.filter((s) => s.team === this.team);
    const totalQueued = sim.buildings
      .filter((b) => b.team === this.team && b.hp > 0)
      .reduce((acc, b) => acc + b.queue.length, 0);
    if (mySquads.length + totalQueued >= this.profile.maxSquads) return;

    const nonVehicleCount =
      mySquads.filter((s) => getUnitDef(s.defId).role !== 'vehicle').length +
      sim.buildings
        .filter((b) => b.team === this.team && b.hp > 0)
        .reduce(
          (acc, b) => acc + b.queue.filter((q) => getUnitDef(q.unitDefId).role !== 'vehicle').length,
          0
        );
    // For Easy/Normal keep squad count cap; on Strategic Hard use the exact shared 55-pop cap fairly!
    const maxNonVehicles = Math.max(3, this.profile.maxSquads - this.profile.targetVehicles);

    const res = sim.resources[this.team];
    const hasT2 = Boolean(sim.getBuildingByKind(this.team, 'tier2', true));
    const hasT3 = Boolean(sim.getBuildingByKind(this.team, 'tier3', true));
    const reserve = this.getResourceReserve(sim);
    const currentVehicles = this.countVehicles(sim);
    // Reserve pop headroom for our first targetVehicles so Hard AI never locks itself out of F3 tanks!
    const vehiclePopReserve =
      this.profile.useStrategicDoctrine &&
        this.profile.allowTechTier3 &&
        currentVehicles < this.profile.targetVehicles &&
        (hasT3 || sim.time > 45)
        ? 16
        : 0;

    const countOf = (defId: string) =>
      mySquads.filter((s) => s.defId === defId).length +
      sim.buildings
        .filter((b) => b.team === this.team && b.hp > 0)
        .reduce((acc, b) => acc + b.queue.filter((q) => q.unitDefId === defId).length, 0);

    const tryTrain = (defId: string, ignoreReserve = false): boolean => {
      const def = getUnitDef(defId);
      if (!this.profile.useStrategicDoctrine && def.role !== 'vehicle' && nonVehicleCount >= maxNonVehicles) {
        return false;
      }
      const popCapForUnit = def.role === 'vehicle' ? res.popMax : res.popMax - vehiclePopReserve;
      const minReq = ignoreReserve ? def.costReq : def.costReq + reserve.req;
      const minAlloy = ignoreReserve ? def.costAlloy : def.costAlloy + reserve.alloy;
      const minNacar = ignoreReserve ? def.costNacar : def.costNacar + reserve.nacar;
      if (
        res.req < minReq ||
        res.alloy < minAlloy ||
        res.nacar < minNacar ||
        res.popUsed + def.popCost > popCapForUnit
      ) {
        return false;
      }
      return sim.dispatch({ type: 'train_unit', team: this.team, unitDefId: defId }).ok;
    };

    const enemyHasArmoredVehicle = sim.squads.some(
      (s) => sim.isEnemy(this.team, s.team) && getUnitDef(s.defId).isArmored
    );
    const enemyHasPillbox = sim.buildings.some(
      (b) => sim.isEnemy(this.team, b.team) && b.kind === 'pillbox' && b.hp > 0
    );
    const enemyHasArmor = enemyHasArmoredVehicle || enemyHasPillbox;

    const needFlagshipVehicle =
      hasT3 && currentVehicles < this.profile.targetVehicles && res.alloy >= 70 && res.nacar >= 40;

    if (hq.faction === 'felswand') {
      const combatCount =
        mySquads.filter((s) => !getUnitDef(s.defId).canBuild).length +
        sim.buildings
          .filter((b) => b.team === this.team && b.hp > 0)
          .reduce((acc, b) => acc + b.queue.filter((q) => !getUnitDef(q.unitDefId).canBuild).length, 0);
      const desiredZaps = this.profile.useStrategicDoctrine && hasT2 && combatCount >= 3 ? 2 : 1;
      if (countOf('felswand_zapadores') < 1) {
        tryTrain('felswand_zapadores', true);
        return;
      }

      // TOP PRIORITY once F3 Taller is ready & Alloy/Nácar are banked: deploy flagship armored vehicles FIRST!
      if (hasT3) {
        if (this.profile.useStrategicDoctrine) {
          if (countOf('felswand_transporte') < 1 && tryTrain('felswand_transporte', true)) return;
          if (countOf('felswand_rompemuros') < 1 && tryTrain('felswand_rompemuros', true)) return;
          // Late-game Hard AI keeps reinforcing armor up to pop limit!
          if (countOf('felswand_rompemuros') < 2 && tryTrain('felswand_rompemuros')) return;
        } else {
          if (countOf('felswand_rompemuros') < 1 && tryTrain('felswand_rompemuros', true)) return;
          if (countOf('felswand_transporte') < 1 && tryTrain('felswand_transporte', true)) return;
        }
        // Hold Requisa for our flagship tank instead of spending every 125R on basic infantry!
        if (needFlagshipVehicle) return;
      }

      if (countOf('felswand_fusileros') < 2) {
        tryTrain('felswand_fusileros', true);
        return; // Save for core combat squads instead of draining Req on extra builders!
      }
      if (hasT2 && enemyHasPillbox && countOf('felswand_mortero') < 1 && tryTrain('felswand_mortero'))
        return;
      const desiredGuardias = this.profile.useStrategicDoctrine ? 3 : 2;
      if (hasT2 && countOf('felswand_guardias') < desiredGuardias && tryTrain('felswand_guardias')) return;
      const desiredMorteros = this.profile.useStrategicDoctrine && enemyHasArmor ? 2 : 1;
      if (hasT2 && countOf('felswand_mortero') < desiredMorteros && tryTrain('felswand_mortero')) return;
      if (countOf('felswand_zapadores') < desiredZaps && tryTrain('felswand_zapadores')) return;
      if (tryTrain('felswand_fusileros')) return;
      if (hasT3 && this.profile.useStrategicDoctrine) {
        tryTrain('felswand_transporte');
      }
    } else if (hq.faction === 'xiscars') {
      const combatCount =
        mySquads.filter((s) => !getUnitDef(s.defId).canBuild).length +
        sim.buildings
          .filter((b) => b.team === this.team && b.hp > 0)
          .reduce((acc, b) => acc + b.queue.filter((q) => !getUnitDef(q.unitDefId).canBuild).length, 0);
      const desiredZaps = this.profile.useStrategicDoctrine && hasT2 && combatCount >= 3 ? 2 : 1;
      if (countOf('xiscars_tecnicos') < 1) {
        tryTrain('xiscars_tecnicos', true);
        return;
      }
      // First Guardia Humana is the priority once F2 stands: bank Req for it instead of re-buying Activos
      if (hasT2 && countOf('xiscars_guardia') < 1 && countOf('xiscars_activos') >= 1) {
        if (tryTrain('xiscars_guardia', true)) return;
        return;
      }
      // The single Autómata is the crown jewel: bank resources for it once F3 stands
      if (hasT3 && countOf('xiscars_automata') < 1) {
        if (tryTrain('xiscars_automata', true)) return;
        if (res.alloy >= 70 && res.nacar >= 40) return;
      }
      if (countOf('xiscars_activos') < 2) {
        tryTrain('xiscars_activos', true);
        return;
      }
      const desiredGuardia = this.profile.useStrategicDoctrine ? 3 : 2;
      if (hasT2 && countOf('xiscars_guardia') < desiredGuardia && tryTrain('xiscars_guardia')) return;
      if (countOf('xiscars_tecnicos') < desiredZaps && tryTrain('xiscars_tecnicos')) return;
      if (this.profile.useStrategicDoctrine || countOf('xiscars_activos') < 4) {
        tryTrain('xiscars_activos');
      }
    } else {
      const combatCount =
        mySquads.filter((s) => !getUnitDef(s.defId).canBuild).length +
        sim.buildings
          .filter((b) => b.team === this.team && b.hp > 0)
          .reduce((acc, b) => acc + b.queue.filter((q) => !getUnitDef(q.unitDefId).canBuild).length, 0);
      const desiredZaps = this.profile.useStrategicDoctrine && hasT2 && combatCount >= 4 ? 2 : 1;
      if (countOf('vesp_zapadores') < 1) {
        tryTrain('vesp_zapadores', true);
        return;
      }

      // TOP PRIORITY once F3 Forja Quitina is ready & Alloy/Nácar are banked: deploy Hunter & Escarabajo FIRST!
      if (hasT3) {
        if (countOf('vesp_hunter') < 1 && tryTrain('vesp_hunter', true)) return;
        if (countOf('vesp_escarabajo') < 1 && tryTrain('vesp_escarabajo', true)) return;
        if (this.profile.useStrategicDoctrine && countOf('vesp_hunter') < 2 && tryTrain('vesp_hunter'))
          return;
        // Hold Requisa so Levas (95R) never starve our flagship F3 mechs!
        if (needFlagshipVehicle) return;
      }

      if (countOf('vesp_levas') < 3) {
        tryTrain('vesp_levas', true);
        return;
      }
      if (
        hasT2 &&
        enemyHasArmor &&
        countOf('vesp_guardia') < 2 &&
        tryTrain('vesp_guardia', enemyHasArmoredVehicle)
      )
        return;
      const desiredGuardia = this.profile.useStrategicDoctrine ? 3 : 1;
      if (hasT2 && countOf('vesp_guardia') < desiredGuardia && tryTrain('vesp_guardia')) return;
      const desiredCeladoras = this.profile.useStrategicDoctrine && countOf('vesp_levas') >= 4 ? 2 : 1;
      if (hasT2 && countOf('vesp_celadora') < desiredCeladoras && tryTrain('vesp_celadora')) return;
      const desiredFumigadores = this.profile.useStrategicDoctrine ? 2 : 1;
      if (hasT2 && countOf('vesp_fumigador') < desiredFumigadores && tryTrain('vesp_fumigador', hasT3))
        return;
      if (countOf('vesp_zapadores') < desiredZaps && tryTrain('vesp_zapadores')) return;
      // Hard AI fills remaining pop cap with Levas waves; Easy/Normal caps at 4
      if (this.profile.useStrategicDoctrine || countOf('vesp_levas') < 4) {
        if (tryTrain('vesp_levas')) return;
      }
      if (hasT3 && this.profile.useStrategicDoctrine) {
        tryTrain('vesp_escarabajo');
      }
    }
  }

  private manageAbilities(sim: GameSimulation): void {
    if (this.abilityThrottleTimer > 0) return;

    const mySquads = sim.squads.filter(
      (s) => s.team === this.team && !s.underground && !s.digging && s.embarkedInSquadId === null
    );
    const visibleEnemies = sim.squads.filter(
      (e) =>
        sim.isEnemy(this.team, e.team) &&
        !e.underground &&
        e.embarkedInSquadId === null &&
        e.soldiers.some((m) => m.alive) &&
        sim.fog.isSquadVisibleTo(e, this.team)
    );
    const knownEnemyPillboxes = sim.buildings.filter(
      (b) =>
        sim.isEnemy(this.team, b.team) &&
        b.kind === 'pillbox' &&
        b.hp > 0 &&
        sim.fog.isPosExplored(this.team, b.pos)
    );

    const markUsed = () => {
      if (this.profile.abilityGlobalCooldown > 0) {
        this.abilityThrottleTimer = this.profile.abilityGlobalCooldown;
      }
    };

    // Global Vesp White Phosphorus strike when enemy clumps 2+ squads (or entrenched covered cluster) safely away from own & allied troops
    if (
      sim.hasUpgrade(this.team, 'vesp_white_phosphorus') &&
      sim.resources[this.team].phosphorusCooldown <= 0 &&
      sim.resources[this.team].nacar >= ECONOMY_CONFIG.phosphorusCostNacar
    ) {
      let bestPhosPos: Vec2 | null = null;
      let bestPhosScore = 0;
      for (const e of visibleEnemies) {
        const nearbyEnemies = visibleEnemies.filter((o) => dist(e.pos, o.pos) <= 18);
        const alliesNear = sim.squads.filter(
          (a) =>
            sim.isAllied(this.team, a.team) &&
            !a.underground &&
            a.embarkedInSquadId === null &&
            a.soldiers.some((m) => m.alive) &&
            dist(e.pos, a.pos) <= 24
        ).length;
        if (alliesNear > 0) continue;
        const coveredBonus = nearbyEnemies.filter((o) => o.coverLevel !== 'none').length * 10;
        const score = nearbyEnemies.length * 20 + coveredBonus;
        if (nearbyEnemies.length >= 2 && score > bestPhosScore) {
          bestPhosScore = score;
          bestPhosPos = e.pos;
        }
      }
      if (bestPhosPos && sim.dispatch({ type: 'call_phosphorus', team: this.team, targetPos: bestPhosPos }).ok) {
        markUsed();
        return;
      }
    }

    for (const sq of mySquads) {
      if (this.abilityThrottleTimer > 0) break;
      if (sq.abilityCooldown > 0 || sq.moraleState === 'routing' || sq.isRetreating) continue;
      if (sq.order.type === 'build_structure' || sq.order.type === 'build_wire') continue;
      const def = getUnitDef(sq.defId);
      if (!def.ability) continue;

      const closestEnemy = this.findClosestSquad(sq.pos, visibleEnemies);
      const enemyDist = closestEnemy ? dist(sq.pos, closestEnemy.pos) : Infinity;

      switch (def.ability.id) {
        case 'cavar_tunel': {
          if (!this.profile.allowTunnelsAndDrill) break;
          // Don't interrupt base engineer before F2/F3 are built!
          if (sq.id === this.getDedicatedEngineerId(sim)) break;
          const myTunnels = sim.tunnels.filter((t) => t.active && t.team === this.team);
          if (myTunnels.length < 2 && sim.resources[this.team].alloy >= 60 && sq.inCombatTimer <= 0) {
            // Strategic Hard digs directly behind enemy lines or onto contested/enemy VP!
            let targetPos: Vec2 | null = null;
            if (this.profile.useStrategicDoctrine && closestEnemy && enemyDist >= 22 && enemyDist <= 58) {
              const dirToEnemyX = closestEnemy.pos.x - sq.pos.x;
              const dirToEnemyZ = closestEnemy.pos.z - sq.pos.z;
              const len = Math.max(1, Math.hypot(dirToEnemyX, dirToEnemyZ));
              const behind = clampToMap(
                {
                  x: closestEnemy.pos.x + (dirToEnemyX / len) * 12,
                  z: closestEnemy.pos.z + (dirToEnemyZ / len) * 12,
                },
                10,
                sim.map
              );
              if (dist(sq.pos, behind) <= 68 && sim.nav.isWorldWalkable(behind, 'infantry')) {
                targetPos = behind;
              }
            }
            if (!targetPos) {
              const sp = sim.strategicPoints.find(
                (p) =>
                  (p.owner === null || sim.isEnemy(this.team, p.owner)) &&
                  dist(sq.pos, p.pos) >= 24 &&
                  dist(sq.pos, p.pos) <= 68
              );
              if (sp) targetPos = sp.pos;
            }
            if (targetPos && sim.dispatch({ type: 'use_ability', team: this.team, squadId: sq.id, targetPos }).ok) {
              markUsed();
            }
          }
          break;
        }
        case 'escudo_deflector':
        case 'muro_acero': {
          if (closestEnemy && enemyDist < 26 && sq.inCombatTimer > 0) {
            if (sim.dispatch({ type: 'use_ability', team: this.team, squadId: sq.id }).ok) markUsed();
          }
          break;
        }
        case 'pulso_sismico': {
          if (this.profile.useStrategicDoctrine && (closestEnemy || sim.time > 45)) {
            if (sim.dispatch({ type: 'use_ability', team: this.team, squadId: sq.id }).ok) markUsed();
          }
          break;
        }
        case 'granada_conmocion': {
          const targetPos = this.profile.useStrategicDoctrine
            ? this.pickBestGrenadeOrAoeTarget(
              sim,
              sq,
              visibleEnemies,
              knownEnemyPillboxes,
              def.ability.range - 1.5,
              def.ability.radius,
              true,
              false
            )
            : closestEnemy && enemyDist <= def.ability.range - 2
              ? closestEnemy.pos
              : null;
          if (targetPos) {
            if (sim.dispatch({ type: 'use_ability', team: this.team, squadId: sq.id, targetPos }).ok) {
              markUsed();
            }
          }
          break;
        }
        case 'granadas_gas': {
          const targetPos = this.profile.useStrategicDoctrine
            ? this.pickBestGrenadeOrAoeTarget(
              sim,
              sq,
              visibleEnemies,
              knownEnemyPillboxes,
              def.ability.range - 1.5,
              def.ability.radius,
              false,
              true
            )
            : closestEnemy && enemyDist <= def.ability.range - 2
              ? closestEnemy.pos
              : null;
          if (targetPos) {
            if (sim.dispatch({ type: 'use_ability', team: this.team, squadId: sq.id, targetPos }).ok) {
              markUsed();
            }
          }
          break;
        }
        case 'saturacion_quimica': {
          const targetPos = this.profile.useStrategicDoctrine
            ? this.pickBestGrenadeOrAoeTarget(
              sim,
              sq,
              visibleEnemies,
              knownEnemyPillboxes,
              def.ability.range - 1.5,
              def.ability.radius,
              false,
              true
            )
            : closestEnemy && enemyDist <= def.ability.range - 2
              ? closestEnemy.pos
              : null;
          if (targetPos) {
            if (sim.dispatch({ type: 'use_ability', team: this.team, squadId: sq.id, targetPos }).ok) {
              markUsed();
            }
          }
          break;
        }
        case 'embestida_demolicion': {
          const targetPos = this.profile.useStrategicDoctrine
            ? this.pickBestGrenadeOrAoeTarget(
              sim,
              sq,
              visibleEnemies,
              knownEnemyPillboxes,
              def.ability.range - 1.5,
              def.ability.radius,
              true,
              false
            )
            : closestEnemy && enemyDist <= def.ability.range - 2
              ? closestEnemy.pos
              : null;
          if (targetPos) {
            if (sim.dispatch({ type: 'use_ability', team: this.team, squadId: sq.id, targetPos }).ok) {
              markUsed();
            }
          }
          break;
        }
        case 'disparo_perforante':
        case 'salva_emboscada': {
          // Prioritize enemy armored vehicles for AT abilities!
          const armorTarget = visibleEnemies.find(
            (e) => getUnitDef(e.defId).isArmored && dist(sq.pos, e.pos) <= def.ability!.range - 2
          );
          const pick = armorTarget ?? (closestEnemy && enemyDist <= def.ability.range - 2 ? closestEnemy : null);
          if (pick) {
            if (sim.dispatch({ type: 'use_ability', team: this.team, squadId: sq.id, targetPos: pick.pos }).ok) {
              markUsed();
            }
          }
          break;
        }
        case 'transporte_subterraneo': {
          if (!this.profile.allowTunnelsAndDrill) break;
          // On Strategic Hard, prefer burrowing when carrying shock troops (or right onto ranged enemies!)
          const priorityTarget =
            visibleEnemies.find(
              (e) =>
                (e.defId === 'vesp_guardia' || e.defId === 'vesp_celadora' || e.defId === 'vesp_hunter') &&
                dist(sq.pos, e.pos) >= 16 &&
                dist(sq.pos, e.pos) <= 56
            ) ?? closestEnemy;
          const pDist = priorityTarget ? dist(sq.pos, priorityTarget.pos) : Infinity;
          const readyToDrop = !this.profile.useStrategicDoctrine || sq.cargoSquadIds.length > 0 || pDist <= 42;
          if (priorityTarget && readyToDrop && pDist >= 16 && pDist <= 56) {
            if (
              sim.dispatch({ type: 'use_ability', team: this.team, squadId: sq.id, targetPos: priorityTarget.pos }).ok
            ) {
              markUsed();
            }
          }
          break;
        }
        case 'ejecucion_ejemplar':
        case 'decreto_corte': {
          if (this.difficulty === 'easy') break;
          const nearbyAllies = mySquads.filter(
            (a) =>
              a.id !== sq.id &&
              a.faction === 'vesp' &&
              getUnitDef(a.defId).role !== 'vehicle' &&
              a.soldiers.filter((s) => s.alive).length >= 3 &&
              dist(sq.pos, a.pos) <= def.ability!.range
          );
          // Strategic Hard proactively executes when enemies rush within 20m to ignite a desperate Fervor counter-charge!
          const struggling =
            nearbyAllies.find((a) => a.moraleState === 'routing' || a.moraleState === 'wavering') ??
            (this.profile.useStrategicDoctrine && closestEnemy && enemyDist <= 22
              ? nearbyAllies.find((a) => a.defId === 'vesp_levas' && a.status.fervorTimer <= 0)
              : undefined);
          if (struggling) {
            if (
              sim.dispatch({
                type: 'use_ability',
                team: this.team,
                squadId: sq.id,
                targetSquadId: struggling.id,
              }).ok
            ) {
              markUsed();
            }
          }
          break;
        }
      }
    }
  }

  private manageSquadOrders(sim: GameSimulation): void {
    const myHq = sim.getHQ(this.team);
    if (!myHq || myHq.hp <= 0) return;
    const myFaction = myHq.faction;
    const dedicatedEngId = this.getDedicatedEngineerId(sim);

    const mySquads = sim.squads.filter(
      (s) => s.team === this.team && !s.underground && !s.digging && s.embarkedInSquadId === null
    );
    const visibleEnemies = sim.squads.filter(
      (e) =>
        sim.isEnemy(this.team, e.team) &&
        !e.underground &&
        e.embarkedInSquadId === null &&
        e.soldiers.some((m) => m.alive) &&
        sim.fog.isSquadVisibleTo(e, this.team)
    );
    const enemyArmor = visibleEnemies.filter((e) => getUnitDef(e.defId).isArmored);
    const enemyPillboxes = sim.buildings.filter(
      (b) =>
        sim.isEnemy(this.team, b.team) &&
        b.kind === 'pillbox' &&
        b.hp > 0 &&
        sim.fog.isPosExplored(this.team, b.pos)
    );
    const activeEnemyPillboxes = enemyPillboxes.filter((b) => b.built);

    const alliedHqs = sim.buildings.filter(
      (b) => b.kind === 'hq' && b.hp > 0 && sim.isAllied(this.team, b.team)
    );
    const baseThreats = visibleEnemies.filter(
      (e) =>
        dist(e.pos, myHq.pos) < 58 ||
        alliedHqs.some((ahq) => ahq.id !== myHq.id && dist(e.pos, ahq.pos) < 42)
    );
    const ownedVp = sim.strategicPoints.filter(
      (sp) => sp.kind === 'vp' && sp.owner !== null && sim.isAllied(this.team, sp.owner)
    );
    const unownedPoints = sim.strategicPoints.filter(
      (sp) => sp.owner === null || sim.isEnemy(this.team, sp.owner)
    );
    const levasSquads = mySquads.filter((s) => s.defId === 'vesp_levas');
    const escarabajo =
      mySquads.find((s) => s.defId === 'vesp_escarabajo') ??
      sim.squads.find(
        (s) =>
          s.defId === 'vesp_escarabajo' &&
          sim.isAllied(this.team, s.team) &&
          !s.underground &&
          s.soldiers.some((m) => m.alive)
      );
    const transportDrill = mySquads.find((s) => s.defId === 'felswand_transporte');

    mySquads.forEach((sq, idx) => {
      if (
        sq.moraleState === 'routing' ||
        sq.isRetreating ||
        sq.order.type === 'build_structure' ||
        sq.order.type === 'build_wire' ||
        sq.order.type === 'cut_wire' ||
        sq.order.type === 'enter_tunnel' ||
        sq.order.type === 'embark'
      ) {
        return;
      }

      // Dedicated base engineer stays near HQ to build F2/F3/Arsenal instead of suiciding!
      if (sq.id === dedicatedEngId) {
        if (dist(sq.pos, myHq.pos) > 30) {
          sim.dispatch({ type: 'move', team: this.team, squadIds: [sq.id], targetPos: myHq.rallyPoint });
        }
        return;
      }

      if (sq.reinforceQueue > 0 && sim.canSquadReinforceAtCurrentPos(sq)) return;

      const def = getUnitDef(sq.defId);
      const effWeapon = sim.getEffectiveWeapon(sq, def);
      const living = sq.soldiers.filter((s) => s.alive);
      const hpRatio =
        living.reduce((a, m) => a + m.hp, 0) / Math.max(1, sq.soldiers.reduce((a, m) => a + m.maxHp, 0));

      // 1. Retreat preservation & Pillbox Suppression escape!
      if (this.profile.allowRetreatAndReinforce && def.role !== 'vehicle') {
        const pinnedDanger =
          this.profile.useStrategicDoctrine &&
          sq.status.suppressedTimer > 0 &&
          (sq.morale < sq.moraleMax * 0.45 || hpRatio < 0.6);
        const lowHealthRetreat =
          sq.soldiers.length >= 3 &&
          (living.length === 1 || (this.profile.useStrategicDoctrine && hpRatio < 0.32)) &&
          sq.inCombatTimer > 0 &&
          dist(sq.pos, myHq.pos) > 35;

        if (pinnedDanger || lowHealthRetreat) {
          sim.dispatch({ type: 'retreat', team: this.team, squadIds: [sq.id] });
          return;
        }
      }

      // 2. Defend base against direct threats
      if (baseThreats.length > 0 && idx < 4) {
        sim.dispatch({
          type: 'attack_move',
          team: this.team,
          squadIds: [sq.id],
          targetPos: { ...baseThreats[0].pos },
        });
        return;
      }

      // ================= STRATEGIC HARD AI FACTION DOCTRINES =================
      if (this.profile.useStrategicDoctrine) {
        const nearestEnemy = this.findClosestSquad(sq.pos, visibleEnemies);
        const enemyD = nearestEnemy ? dist(sq.pos, nearestEnemy.pos) : Infinity;
        const hasAntiPbGrenade = this.isAbilityReady(sim, sq, 'granada_conmocion');
        const hasGasGrenade = this.isAbilityReady(sim, sq, 'granadas_gas');
        const canKillPillbox = effWeapon.canDamageArmor || hasAntiPbGrenade;
        const coneThreatPb = !def.isArmored
          ? this.getPillboxThreateningPos(sq.pos, activeEnemyPillboxes)
          : null;

        // 1) NEVER suicide non-armored infantry inside an enemy Pillbox's 90° frontal MG cone!
        //    Escape laterally/back out of the cone immediately before doing anything else!
        if (coneThreatPb) {
          const escapePos = this.getConeEscapePos(sim, sq.pos, coneThreatPb, myHq.pos);
          sim.dispatch({ type: 'move', team: this.team, squadIds: [sq.id], targetPos: escapePos });
          return;
        }

        // 2) Universal Hard counter: AT/explosive/grenade units hunt enemy Armor & FLANK Pillboxes!
        if (canKillPillbox) {
          if (effWeapon.canDamageArmor) {
            const closeArmor = this.findClosestSquad(sq.pos, enemyArmor);
            if (closeArmor && dist(sq.pos, closeArmor.pos) < 88) {
              if (myFaction === 'vesp' && dist(sq.pos, closeArmor.pos) < 34) {
                // Vesp Hunter / Guardia de Élite kites back while firing AT!
                this.issueKiteBack(sim, sq, closeArmor.pos, myHq.pos, 22);
              } else {
                sim.dispatch({
                  type: 'attack_target',
                  team: this.team,
                  squadIds: [sq.id],
                  targetSquadId: closeArmor.id,
                });
              }
              return;
            }
          }

          const closePb = this.findClosestBuilding(sq.pos, enemyPillboxes);
          if (closePb && dist(sq.pos, closePb.pos) < 115) {
            const dPb = dist(sq.pos, closePb.pos);
            const pbDef = getBuildingDef(closePb.faction, closePb.kind);
            const pbConeRange = (pbDef.weapon?.range ?? 56) + closePb.radius + 5;

            // Armored vehicles (immune to MG bullets) OR long-range outrangers outside cone range can attack directly
            const safeDirectFire =
              def.isArmored ||
              !closePb.built ||
              (effWeapon.canDamageArmor &&
                effWeapon.range > pbConeRange + 2 &&
                dPb >= pbConeRange &&
                dPb <= effWeapon.range - 1);

            if (safeDirectFire && effWeapon.canDamageArmor) {
              sim.dispatch({
                type: 'attack_target',
                team: this.team,
                squadIds: [sq.id],
                targetBuildingId: closePb.id,
              });
              return;
            }

            // Otherwise FLANK BEHIND the Pillbox's 90° frontal cone!
            const inSafeFlankSector = !this.isInsidePillboxCone(sq.pos, closePb, 0.16, 6);
            if (inSafeFlankSector && effWeapon.canDamageArmor && dPb <= effWeapon.range - 1.5) {
              sim.dispatch({
                type: 'attack_target',
                team: this.team,
                squadIds: [sq.id],
                targetBuildingId: closePb.id,
              });
              return;
            }

            const desiredFlankRadius = effWeapon.canDamageArmor
              ? clamp(effWeapon.range * 0.62, 16, 28)
              : 22;
            const flankPos = this.getPillboxFlankPos(sim, sq.pos, closePb, desiredFlankRadius);
            const crossesCone = this.segmentCrossesPillboxCone(sq.pos, flankPos, closePb);
            const moveTarget = crossesCone
              ? this.getLateralBypassWaypoint(sim, sq.pos, closePb)
              : flankPos;
            sim.dispatch({
              type: 'move',
              team: this.team,
              squadIds: [sq.id],
              targetPos: moveTarget,
            });
            return;
          }
        }

        // 3) Proactive Anti-Cover Grenade Push: advance into throw range when player hides troops in cover!
        if (hasAntiPbGrenade || hasGasGrenade) {
          const throwRange = def.ability?.range ?? 32;
          const coveredEnemy = visibleEnemies
            .filter(
              (e) =>
                e.coverLevel !== 'none' &&
                !(hasGasGrenade && getUnitDef(e.defId).isArmored) &&
                dist(sq.pos, e.pos) > throwRange - 2 &&
                dist(sq.pos, e.pos) <= 56 &&
                !this.getPillboxThreateningPos(e.pos, activeEnemyPillboxes)
            )
            .sort((a, b) => dist(sq.pos, a.pos) - dist(sq.pos, b.pos))[0];

          if (coveredEnemy) {
            const throwSpot = this.pointAtDistanceFrom(coveredEnemy.pos, sq.pos, throwRange - 6, sim.map);
            if (
              !this.getPillboxThreateningPos(throwSpot, activeEnemyPillboxes) &&
              !activeEnemyPillboxes.some((pb) => this.segmentCrossesPillboxCone(sq.pos, throwSpot, pb))
            ) {
              sim.dispatch({
                type: 'attack_move',
                team: this.team,
                squadIds: [sq.id],
                targetPos: throwSpot,
              });
              return;
            }
          }
        }

        // Non-AT suppressed squad immediately steps back out of MG fire instead of feeding
        if (sq.status.suppressedTimer > 0 && def.role !== 'vehicle') {
          const nearbyPb = this.findClosestBuilding(sq.pos, activeEnemyPillboxes);
          if (nearbyPb && dist(sq.pos, nearbyPb.pos) < 70) {
            const escapePos = this.getConeEscapePos(sim, sq.pos, nearbyPb, myHq.pos);
            sim.dispatch({ type: 'move', team: this.team, squadIds: [sq.id], targetPos: escapePos });
            return;
          }
          if (nearestEnemy) {
            this.issueKiteBack(sim, sq, nearestEnemy.pos, myHq.pos, 24);
            return;
          }
        }

        // ---------- HARD FELSWAND DOCTRINE: Close-Quarters Aggression, Tunnels & Drill Drops ----------
        if (myFaction === 'felswand') {
          // A) Load close-combat shock squad into Transport Drill for subterranean flank drop!
          if (
            transportDrill &&
            sq.id !== transportDrill.id &&
            (sq.defId === 'felswand_guardias' || sq.defId === 'felswand_fusileros') &&
            transportDrill.cargoSquadIds.length < 1 &&
            transportDrill.abilityCooldown <= 2 &&
            sim.resources[this.team].nacar >= 15 &&
            dist(sq.pos, transportDrill.pos) < 26 &&
            enemyD > 25
          ) {
            sim.dispatch({
              type: 'embark_transport',
              team: this.team,
              squadIds: [sq.id],
              transportSquadId: transportDrill.id,
            });
            return;
          }

          // B) Use active Felswand tunnels to flank behind the player!
          if (def.canUseTunnels && sq.inCombatTimer <= 0 && enemyD > 35) {
            const goodTunnel = sim.tunnels.find(
              (t) =>
                t.active &&
                t.team === this.team &&
                dist(sq.pos, t.entryPos) < 28 &&
                dist(t.exitPos, myHq.pos) > dist(t.entryPos, myHq.pos) + 18 &&
                !this.getPillboxThreateningPos(t.exitPos, activeEnemyPillboxes)
            );
            if (goodTunnel) {
              sim.dispatch({
                type: 'enter_tunnel',
                team: this.team,
                squadIds: [sq.id],
                tunnelId: goodTunnel.id,
                end: 'entry',
              });
              return;
            }
          }

          // C) Aggressively close distance into Felswand's deadly <=22m short-range band (NEVER into a Pillbox cone)!
          if (
            nearestEnemy &&
            sq.defId !== 'felswand_mortero' &&
            enemyD < 68 &&
            enemyD > 16
          ) {
            const closeSpot = this.pointAtDistanceFrom(nearestEnemy.pos, sq.pos, 15, sim.map);
            const blockedByPb =
              !def.isArmored &&
              (this.getPillboxThreateningPos(closeSpot, activeEnemyPillboxes) !== null ||
                this.getPillboxThreateningPos(nearestEnemy.pos, activeEnemyPillboxes) !== null ||
                activeEnemyPillboxes.some((pb) => this.segmentCrossesPillboxCone(sq.pos, closeSpot, pb)));

            if (!blockedByPb) {
              if (sq.defId === 'felswand_guardias' && enemyD <= 20) {
                sim.dispatch({
                  type: 'melee_charge',
                  team: this.team,
                  squadIds: [sq.id],
                  targetSquadId: nearestEnemy.id,
                });
              } else {
                // Rush closer into short range instead of losing a 60m shootout against Vesp!
                sim.dispatch({
                  type: 'attack_move',
                  team: this.team,
                  squadIds: [sq.id],
                  targetPos: closeSpot,
                });
              }
              return;
            }
          }
        }

        // ---------- HARD VESP DOCTRINE: Long-Range Kiting + Desperate Fervor Counter-Charge ----------
        if (myFaction === 'vesp') {
          const isRangedKiter =
            sq.defId === 'vesp_levas' ||
            sq.defId === 'vesp_guardia' ||
            sq.defId === 'vesp_hunter';

          if (nearestEnemy && isRangedKiter) {
            // 1) If Felswand closed right into our face (<= 18m) OR we are already in Fervor:
            //    NO option to kite -> launch desperate fanatical MELEE COUNTER-CHARGE with Levas (if not into a Pillbox cone)!
            const enemyInPbCone =
              !def.isArmored &&
              this.getPillboxThreateningPos(nearestEnemy.pos, activeEnemyPillboxes) !== null;
            if (sq.defId === 'vesp_levas' && !enemyInPbCone && (enemyD <= 18 || sq.status.fervorTimer > 0)) {
              sim.dispatch({
                type: 'melee_charge',
                team: this.team,
                squadIds: [sq.id],
                targetSquadId: nearestEnemy.id,
              });
              return;
            }

            // 2) Stutter-step kiting when enemy closes into danger band (18m..34m):
            //    Step back 14m (every ~4s) while pouring long-range fire — never flee endlessly off points!
            const minSafeDist = sq.defId === 'vesp_levas' ? 30 : 36;
            const lastKite = this.lastKiteTime.get(sq.id) ?? -10;
            const insideMobileCover = Boolean(escarabajo && dist(sq.pos, escarabajo.pos) <= 11);
            if (enemyD < minSafeDist && !insideMobileCover && sim.time - lastKite >= 3.8) {
              const canKite = this.issueKiteBack(sim, sq, nearestEnemy.pos, myHq.pos, 15);
              if (!canKite && sq.defId === 'vesp_levas' && !enemyInPbCone) {
                sim.dispatch({
                  type: 'melee_charge',
                  team: this.team,
                  squadIds: [sq.id],
                  targetSquadId: nearestEnemy.id,
                });
              }
              return;
            }

            // 3) Ideal long-range engagement band (32m..66m): hold & focus fire if enemy threatens us or a point!
            const nearOwnedOrContested = sim.strategicPoints.some(
              (p) => dist(sq.pos, p.pos) <= 22 && p.owner === this.team
            );
            if (
              enemyD <= 64 &&
              (sq.inCombatTimer > 0 || nearOwnedOrContested) &&
              sim.fog.isSquadVisibleTo(nearestEnemy, this.team)
            ) {
              sim.dispatch({
                type: 'attack_target',
                team: this.team,
                squadIds: [sq.id],
                targetSquadId: nearestEnemy.id,
              });
              return;
            }
          }

          // Escarabajo Rolling Phalanx: keep 1 Levas squad riding inside its 12m mobile Heavy Cover!
          if (sq.defId === 'vesp_levas' && escarabajo && idx % 3 === 0 && dist(sq.pos, escarabajo.pos) > 10) {
            const toHqX = myHq.pos.x - escarabajo.pos.x;
            const toHqZ = myHq.pos.z - escarabajo.pos.z;
            const toHqLen = Math.max(0.1, Math.hypot(toHqX, toHqZ));
            const followPos = clampToMap(
              {
                x: escarabajo.pos.x + (toHqX / toHqLen) * 4,
                z: escarabajo.pos.z + (toHqZ / toHqLen) * 4,
              },
              10,
              sim.map
            );
            if (!this.getPillboxThreateningPos(followPos, activeEnemyPillboxes)) {
              sim.dispatch({
                type: 'attack_move',
                team: this.team,
                squadIds: [sq.id],
                targetPos: followPos,
              });
              return;
            }
          }
        }
      }

      // ================= GENERAL TACTICAL ORDERS (ALL DIFFICULTIES) =================
      // Normal Felswand closes to medium range (~26m) instead of passively losing 65m shootouts vs Vesp
      if (
        !this.profile.useStrategicDoctrine &&
        this.difficulty === 'normal' &&
        myFaction === 'felswand' &&
        (sq.defId === 'felswand_fusileros' || sq.defId === 'felswand_guardias')
      ) {
        const closeEnemy = this.findClosestSquad(sq.pos, visibleEnemies);
        if (closeEnemy) {
          const d = dist(sq.pos, closeEnemy.pos);
          if (d > 28 && d < 66) {
            const adv = this.pointAtDistanceFrom(closeEnemy.pos, sq.pos, 22, sim.map);
            sim.dispatch({ type: 'attack_move', team: this.team, squadIds: [sq.id], targetPos: adv });
            return;
          }
        }
      }

      // Celadora escorts Levas
      if (sq.defId === 'vesp_celadora' && levasSquads.length > 0) {
        const escort = levasSquads[idx % levasSquads.length];
        if (dist(sq.pos, escort.pos) > 10) {
          sim.dispatch({ type: 'attack_move', team: this.team, squadIds: [sq.id], targetPos: escort.pos });
        }
        return;
      }

      // Push closest surviving enemy HQ when dominant
      const pushHq =
        (sim.gameMode === 'annihilation' && mySquads.length >= this.profile.pushHqThreshold && ownedVp.length >= 2) ||
        (ownedVp.length === 3 && mySquads.length >= this.profile.pushHqThreshold + 1);
      if (pushHq && idx % 2 === 0) {
        const enemyHqs = sim.buildings.filter(
          (b) => b.kind === 'hq' && b.hp > 0 && sim.isEnemy(this.team, b.team)
        );
        const targetHq = this.findClosestBuilding(sq.pos, enemyHqs);
        if (targetHq) {
          sim.dispatch({
            type: 'attack_target',
            team: this.team,
            squadIds: [sq.id],
            targetBuildingId: targetHq.id,
          });
          return;
        }
      }

      // Capture sectors (prioritize home Nácar Negro & Alloy sectors early so EVERY AI fuels its F3 vehicles!)
      if (sq.order.type === 'idle' || sq.inCombatTimer <= 0) {
        let pool = unownedPoints.length > 0 ? unownedPoints : sim.strategicPoints;
        // Hard AI non-armored squads avoid walking into sectors locked down by an active enemy Pillbox cone!
        if (this.profile.useStrategicDoctrine && !def.isArmored && activeEnemyPillboxes.length > 0) {
          const safePool = pool.filter(
            (p) => !this.getPillboxThreateningPos(p.pos, activeEnemyPillboxes)
          );
          if (safePool.length > 0) {
            pool = safePool;
          }
        }

        const assignedId = this.squadAssignments.get(sq.id);
        let targetPoint = pool.find((p) => p.id === assignedId);
        if (!targetPoint) {
          const sorted = [...pool].sort((a, b) => {
            const score = (p: typeof a) => {
              const d = dist(p.pos, myHq.pos);
              // Bonus priority for home-half Nácar Negro and Alloy nodes!
              const fuelBonus = p.kind === 'nacar' && d < 145 ? -55 : p.kind === 'alloy' && d < 145 ? -35 : 0;
              return d + fuelBonus;
            };
            return score(a) - score(b);
          });
          targetPoint = sorted[idx % Math.min(sorted.length, 5)];
          this.squadAssignments.set(sq.id, targetPoint.id);
        }

        if (dist(sq.pos, targetPoint.pos) > targetPoint.radius * 0.7) {
          // ALWAYS step inside unowned points to capture them; use nearby cover walls when defending allied points!
          let dest =
            this.profile.useStrategicDoctrine &&
              targetPoint.owner !== null &&
              sim.isAllied(this.team, targetPoint.owner) &&
              def.role !== 'vehicle'
              ? this.findCoverNearPoint(sim, targetPoint.pos, myHq.pos) ?? targetPoint.pos
              : targetPoint.pos;

          if (this.profile.useStrategicDoctrine && !def.isArmored && activeEnemyPillboxes.length > 0) {
            if (this.getPillboxThreateningPos(dest, activeEnemyPillboxes)) {
              return; // Hold safely outside Pillbox cone until AT clears it
            }
            const crossingPb = activeEnemyPillboxes.find((pb) =>
              this.segmentCrossesPillboxCone(sq.pos, dest, pb)
            );
            if (crossingPb) {
              dest = this.getLateralBypassWaypoint(sim, sq.pos, crossingPb);
            }
          }

          sim.dispatch({
            type: 'attack_move',
            team: this.team,
            squadIds: [sq.id],
            targetPos: { ...dest },
          });
        }
      }
    });
  }

  private isAbilityReady(sim: GameSimulation, sq: SquadState, abilityId: string): boolean {
    const def = getUnitDef(sq.defId);
    const ab = def.ability;
    if (!ab || ab.id !== abilityId) return false;
    if (sq.abilityCooldown > 0 || sq.moraleState === 'routing' || sq.isRetreating) return false;
    if (ab.requiredVetLevel && sq.vetLevel < ab.requiredVetLevel) return false;
    if (ab.requiredUpgrade && !sim.hasUpgrade(sq.team, ab.requiredUpgrade)) return false;
    const res = sim.resources[sq.team];
    return (
      res.req >= ab.costReq &&
      res.alloy >= ab.costAlloy &&
      res.nacar >= (ab.costNacar ?? 0)
    );
  }

  private pickBestGrenadeOrAoeTarget(
    sim: GameSimulation,
    sq: SquadState,
    visibleEnemies: SquadState[],
    enemyPillboxes: BuildingState[],
    maxRange: number,
    aoeRadius: number,
    canHurtBuildings: boolean,
    isToxicGas: boolean
  ): Vec2 | null {
    let bestPos: Vec2 | null = null;
    let bestScore = 0;

    for (const e of visibleEnemies) {
      const d = dist(sq.pos, e.pos);
      if (d > maxRange) continue;
      if (isToxicGas && getUnitDef(e.defId).isArmored) continue;
      if (
        isToxicGas &&
        sim.hazards.some((h) => h.kind === 'toxic_gas' && dist(h.pos, e.pos) < h.radius * 0.75)
      ) {
        continue;
      }

      let score = 15;
      // Strongly prioritize flushing player troops hiding in Heavy / Light cover!
      if (e.coverLevel === 'heavy') score += 45;
      else if (e.coverLevel === 'light') score += 30;

      // Clumped enemy squads bonus
      const nearbyCount = visibleEnemies.filter(
        (o) => o.id !== e.id && dist(e.pos, o.pos) <= aoeRadius + 3.5
      ).length;
      score += nearbyCount * 18;
      score -= d * 0.1;

      if (score > bestScore) {
        bestScore = score;
        bestPos = e.pos;
      }
    }

    if (canHurtBuildings) {
      for (const pb of enemyPillboxes) {
        const d = dist(sq.pos, pb.pos);
        if (d > maxRange) continue;
        const score = 58 - d * 0.1;
        if (score > bestScore) {
          bestScore = score;
          bestPos = pb.pos;
        }
      }
    }

    return bestPos;
  }

  private shortestAngleDiff(a: number, b: number): number {
    let d = (a - b) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    return d;
  }

  private isInsidePillboxCone(
    pos: Vec2,
    pb: BuildingState,
    extraAngle = 0.16,
    extraRange = 6
  ): boolean {
    if (!pb.built || pb.hp <= 0) return false;
    const bDef = getBuildingDef(pb.faction, pb.kind);
    if (!bDef.weapon) return false;
    const maxRange = bDef.weapon.range + pb.radius + extraRange;
    if (dist(pb.pos, pos) > maxRange) return false;
    const halfArc = (bDef.weapon.fireArcHalfAngle ?? Math.PI / 4) + extraAngle;
    const ang = angleBetween(pb.pos, pos);
    return Math.abs(this.shortestAngleDiff(ang, pb.facing)) <= halfArc;
  }

  private getPillboxThreateningPos(
    pos: Vec2,
    pillboxes: BuildingState[],
    extraAngle = 0.16,
    extraRange = 6
  ): BuildingState | null {
    for (const pb of pillboxes) {
      if (this.isInsidePillboxCone(pos, pb, extraAngle, extraRange)) return pb;
    }
    return null;
  }

  private segmentCrossesPillboxCone(from: Vec2, to: Vec2, pb: BuildingState): boolean {
    for (let i = 1; i <= 5; i++) {
      const t = i / 5;
      const p: Vec2 = { x: from.x + (to.x - from.x) * t, z: from.z + (to.z - from.z) * t };
      if (this.isInsidePillboxCone(p, pb, 0.12, 4)) return true;
    }
    return false;
  }

  private getConeEscapePos(
    sim: GameSimulation,
    sqPos: Vec2,
    pb: BuildingState,
    myHqPos: Vec2
  ): Vec2 {
    const bDef = getBuildingDef(pb.faction, pb.kind);
    const maxRange = (bDef.weapon?.range ?? 56) + pb.radius;
    const halfArc = bDef.weapon?.fireArcHalfAngle ?? Math.PI / 4;
    const angToSq = angleBetween(pb.pos, sqPos);
    const diff = this.shortestAngleDiff(angToSq, pb.facing);
    const preferredSign = diff !== 0 ? (diff > 0 ? 1 : -1) : sqPos.z >= pb.pos.z ? -1 : 1;
    const curDist = dist(pb.pos, sqPos);

    const candidates: Vec2[] = [];
    // Lateral flank exits on both sides (safely outside the ±45° cone!)
    const latRadius = clamp(curDist, 22, 42);
    for (const sign of [preferredSign, -preferredSign]) {
      const outAng = pb.facing + sign * (halfArc + 0.48);
      candidates.push(
        clampToMap(
          { x: pb.pos.x + Math.sin(outAng) * latRadius, z: pb.pos.z + Math.cos(outAng) * latRadius },
          12,
          sim.map
        )
      );
    }
    // Straight back out of range along pb -> sq line
    const backRange = maxRange + 12;
    candidates.push(
      clampToMap(
        { x: pb.pos.x + Math.sin(angToSq) * backRange, z: pb.pos.z + Math.cos(angToSq) * backRange },
        12,
        sim.map
      )
    );

    let best: Vec2 | null = null;
    let bestDist = Infinity;
    for (const c of candidates) {
      const w = sim.nav.findNearestWalkablePos(c, 'infantry');
      if (this.isInsidePillboxCone(w, pb, 0.12, 4)) continue;
      const travel = dist(sqPos, w);
      if (travel < bestDist) {
        bestDist = travel;
        best = w;
      }
    }
    return best ?? sim.nav.findNearestWalkablePos(myHqPos, 'infantry');
  }

  private getPillboxFlankPos(
    sim: GameSimulation,
    sqPos: Vec2,
    pb: BuildingState,
    radius: number
  ): Vec2 {
    // 180° directly behind the Pillbox + rear-left and rear-right flanks (100% blind spot of the 90° cone!)
    const angles = [pb.facing + Math.PI, pb.facing + Math.PI * 0.72, pb.facing - Math.PI * 0.72];
    let best: Vec2 | null = null;
    let bestTravel = Infinity;
    for (const ang of angles) {
      const raw = clampToMap(
        { x: pb.pos.x + Math.sin(ang) * radius, z: pb.pos.z + Math.cos(ang) * radius },
        12,
        sim.map
      );
      const w = sim.nav.findNearestWalkablePos(raw, 'infantry');
      if (this.isInsidePillboxCone(w, pb, 0.16, 6)) continue;
      const travel = dist(sqPos, w);
      if (travel < bestTravel) {
        bestTravel = travel;
        best = w;
      }
    }
    return best ?? clampToMap({ x: pb.pos.x - Math.sin(pb.facing) * radius, z: pb.pos.z - Math.cos(pb.facing) * radius }, 12, sim.map);
  }

  private getLateralBypassWaypoint(sim: GameSimulation, sqPos: Vec2, pb: BuildingState): Vec2 {
    const angToSq = angleBetween(pb.pos, sqPos);
    const diff = this.shortestAngleDiff(angToSq, pb.facing);
    const sign = diff !== 0 ? (diff > 0 ? 1 : -1) : sqPos.z >= pb.pos.z ? -1 : 1;
    const radius = clamp(Math.max(36, dist(pb.pos, sqPos) * 0.75), 32, 54);
    for (const s of [sign, -sign]) {
      const sideAng = pb.facing + s * (Math.PI * 0.62);
      const raw = clampToMap(
        { x: pb.pos.x + Math.sin(sideAng) * radius, z: pb.pos.z + Math.cos(sideAng) * radius },
        12,
        sim.map
      );
      const w = sim.nav.findNearestWalkablePos(raw, 'infantry');
      if (!this.isInsidePillboxCone(w, pb, 0.18, 6)) return w;
    }
    return this.getPillboxFlankPos(sim, sqPos, pb, 24);
  }

  private issueKiteBack(
    sim: GameSimulation,
    sq: SquadState,
    threatPos: Vec2,
    hqPos: Vec2,
    retreatDist: number
  ): boolean {
    const last = this.lastKiteTime.get(sq.id) ?? -10;
    if (sim.time - last < 1.6 && sq.isMoving) return true;

    // Direction away from threat, gently biased toward friendly HQ so we don't kite into corners!
    let dx = sq.pos.x - threatPos.x;
    let dz = sq.pos.z - threatPos.z;
    const len = Math.max(0.1, Math.hypot(dx, dz));
    dx /= len;
    dz /= len;

    const hqx = hqPos.x - sq.pos.x;
    const hqz = hqPos.z - sq.pos.z;
    const hqLen = Math.max(0.1, Math.hypot(hqx, hqz));

    const bx = dx * 0.65 + (hqx / hqLen) * 0.35;
    const bz = dz * 0.65 + (hqz / hqLen) * 0.35;
    const bLen = Math.max(0.1, Math.hypot(bx, bz));

    const candidate = clampToMap(
      { x: sq.pos.x + (bx / bLen) * retreatDist, z: sq.pos.z + (bz / bLen) * retreatDist },
      14,
      sim.map
    );

    // If cornered near edge and candidate barely moves away from threat -> signal cornered!
    if (dist(candidate, threatPos) <= dist(sq.pos, threatPos) + 5) {
      return false;
    }

    const mode = getUnitDef(sq.defId).role === 'vehicle' ? 'vehicle' : 'infantry';
    const walkable = sim.nav.findNearestWalkablePos(candidate, mode);
    this.lastKiteTime.set(sq.id, sim.time);
    sim.dispatch({ type: 'move', team: this.team, squadIds: [sq.id], targetPos: walkable });
    return true;
  }

  private pointAtDistanceFrom(
    targetPos: Vec2,
    fromPos: Vec2,
    desiredDist: number,
    map = undefined as GameSimulation['map'] | undefined
  ): Vec2 {
    const dx = fromPos.x - targetPos.x;
    const dz = fromPos.z - targetPos.z;
    const len = Math.max(0.1, Math.hypot(dx, dz));
    return clampToMap(
      { x: targetPos.x + (dx / len) * desiredDist, z: targetPos.z + (dz / len) * desiredDist },
      10,
      map
    );
  }

  private findCoverNearPoint(sim: GameSimulation, pointPos: Vec2, myHqPos: Vec2): Vec2 | null {
    let best: Vec2 | null = null;
    let bestDist = 18;
    for (const wall of sim.map.coverWalls) {
      const mid = { x: (wall.a.x + wall.b.x) * 0.5, z: (wall.a.z + wall.b.z) * 0.5 };
      const d = dist(mid, pointPos);
      if (d < bestDist) {
        bestDist = d;
        const wx = wall.b.x - wall.a.x;
        const wz = wall.b.z - wall.a.z;
        const wLen = Math.max(0.1, Math.hypot(wx, wz));
        const nx = -wz / wLen;
        const nz = wx / wLen;
        // Stand on the side of the wall closer to our HQ (handles vertical & horizontal walls!)
        const dot = (myHqPos.x - mid.x) * nx + (myHqPos.z - mid.z) * nz;
        const side = dot >= 0 ? 1 : -1;
        best = { x: mid.x + nx * side * 1.6, z: mid.z + nz * side * 1.6 };
      }
    }
    return best;
  }

  private findClosestSquad(from: Vec2, list: SquadState[]): SquadState | null {
    let best: SquadState | null = null;
    let bestD = Infinity;
    for (const sq of list) {
      const d = dist(from, sq.pos);
      if (d < bestD) {
        bestD = d;
        best = sq;
      }
    }
    return best;
  }

  private findClosestBuilding(from: Vec2, list: BuildingState[]): BuildingState | null {
    let best: BuildingState | null = null;
    let bestD = Infinity;
    for (const b of list) {
      const d = dist(from, b.pos);
      if (d < bestD) {
        bestD = d;
        best = b;
      }
    }
    return best;
  }
}
