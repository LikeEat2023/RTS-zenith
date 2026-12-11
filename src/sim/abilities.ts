import { ECONOMY_CONFIG, getUnitDef, getVetBonuses } from './factions';
import { hasLineOfFire } from './map';
import {
  SquadState,
  Vec2,
  clamp,
  dist,
  distSq,
} from './types';
import type { GameSimulation } from './simulation';

export interface AbilityResult {
  ok: boolean;
  reason?: string;
}

export function executeSquadAbility(
  sim: GameSimulation,
  squad: SquadState,
  targetPos?: Vec2,
  targetSquadId?: number
): AbilityResult {
  const def = getUnitDef(squad.defId);
  const ab = def.ability;
  if (!ab) {
    return { ok: false, reason: `${def.shortName} no tiene habilidad activa.` };
  }

  if (ab.requiredVetLevel && squad.vetLevel < ab.requiredVetLevel) {
    return {
      ok: false,
      reason: `${ab.name} se desbloquea en Veteranía ${'★'.repeat(ab.requiredVetLevel)}.`,
    };
  }

  if (ab.requiredUpgrade && !sim.hasUpgrade(squad.team, ab.requiredUpgrade)) {
    return {
      ok: false,
      reason: `${ab.name} requiere investigar la mejora en el Arsenal [F4].`,
    };
  }

  if (squad.underground || squad.digging || squad.isRetreating || squad.embarkedInSquadId !== null) {
    return { ok: false, reason: 'La escuadra no puede usar habilidades ahora.' };
  }
  if (squad.moraleState === 'routing') {
    return { ok: false, reason: 'Escuadra en pánico.' };
  }
  if (squad.abilityCooldown > 0) {
    return { ok: false, reason: 'Habilidad en enfriamiento.' };
  }

  const res = sim.resources[squad.team];
  const costNacar = ab.costNacar ?? 0;
  if (res.req < ab.costReq || res.alloy < ab.costAlloy || res.nacar < costNacar) {
    return { ok: false, reason: 'Recursos insuficientes.' };
  }

  const spendAndCooldown = () => {
    res.req -= ab.costReq;
    res.alloy -= ab.costAlloy;
    res.nacar -= costNacar;
    squad.abilityCooldown = ab.cooldown;
  };

  switch (ab.id) {
    // ======================== FELSWAND ========================
    case 'cavar_tunel': {
      if (!targetPos) return { ok: false, reason: 'Elegí un punto de salida para el túnel.' };
      const snappedExit = sim.nav.findNearestWalkablePos(targetPos, 'infantry');
      const d = dist(squad.pos, snappedExit);
      if (d < ECONOMY_CONFIG.tunnelMinRange) {
        return { ok: false, reason: 'La salida del túnel está demasiado cerca.' };
      }
      if (d > ab.range) {
        return { ok: false, reason: 'Destino fuera del alcance de excavación.' };
      }
      const blockedByEnemyHq = sim.buildings.some(
        (b) =>
          b.kind === 'hq' &&
          b.hp > 0 &&
          sim.isEnemy(squad.team, b.team) &&
          dist(snappedExit, b.pos) < b.radius + 5
      );
      if (blockedByEnemyHq) {
        return { ok: false, reason: 'No podés abrir un túnel debajo del Cuartel enemigo.' };
      }

      spendAndCooldown();
      squad.path = [];
      squad.order = { type: 'dig_tunnel', targetPos: snappedExit };
      squad.digging = {
        entryPos: sim.nav.findNearestWalkablePos(squad.pos, 'infantry'),
        exitPos: snappedExit,
        elapsed: 0,
        duration: ab.duration,
        warningEmitted: false,
      };
      sim.emitEvent({
        type: 'alert',
        team: squad.team,
        pos: squad.pos,
        message: 'Zapadores excavando túnel subterráneo...',
        severity: 'info',
      });
      return { ok: true };
    }

    case 'granada_conmocion': {
      if (!targetPos) return { ok: false, reason: 'Elegí dónde arrojar la Granada de Conmoción.' };
      if (dist(squad.pos, targetPos) > ab.range) {
        return { ok: false, reason: 'Objetivo fuera del alcance de la granada.' };
      }
      spendAndCooldown();
      const vetDmg = getVetBonuses(squad.vetLevel).damageMult;
      sim.spawnProjectile({
        team: squad.team,
        attackerSquadId: squad.id,
        sourcePos: { ...squad.pos },
        targetPos: { ...targetPos },
        speed: 38,
        damage: 58 * vetDmg,
        armorPenetration: 45,
        moraleDamage: 42,
        aoeRadius: ab.radius,
        damageType: 'explosive',
        canDamageArmor: true,
        buildingBonus: 1.4,
        ignoresCover: true,
        arcHeight: 4.5,
      });
      sim.emitEvent({
        type: 'weapon_fire',
        from: { ...squad.pos },
        to: { ...targetPos },
        damageType: 'explosive',
        team: squad.team,
      });
      return { ok: true };
    }

    case 'muro_acero': {
      spendAndCooldown();
      squad.status.steelWallTimer = ab.duration;
      squad.morale = Math.min(squad.moraleMax, squad.morale + 25);
      return { ok: true };
    }

    case 'escudo_deflector': {
      spendAndCooldown();
      squad.status.steelWallTimer = Math.max(squad.status.steelWallTimer, ab.duration);
      return { ok: true };
    }

    case 'pulso_sismico': {
      spendAndCooldown();
      sim.fog.addPulseReveal(squad.team, squad.pos, ab.radius, ab.duration);

      const rSq = ab.radius * ab.radius;
      for (const enemy of sim.squads) {
        if (!sim.isEnemy(squad.team, enemy.team) || enemy.underground || enemy.embarkedInSquadId !== null) continue;
        if (!enemy.soldiers.some((s) => s.alive)) continue;
        if (distSq(squad.pos, enemy.pos) <= rSq) {
          enemy.status.revealedTimer = Math.max(enemy.status.revealedTimer, ab.duration);
          const eDef = getUnitDef(enemy.defId);
          if (eDef.role !== 'vehicle') {
            enemy.status.slowedTimer = Math.max(enemy.status.slowedTimer, 4.0);
          }
          sim.applyMoraleDamage(enemy, 10);
        }
      }

      sim.emitEvent({
        type: 'seismic_pulse',
        pos: { ...squad.pos },
        radius: ab.radius,
        team: squad.team,
      });
      return { ok: true };
    }

    case 'transporte_subterraneo': {
      if (!targetPos) return { ok: false, reason: 'Elegí dónde emerger con el Taladro de Transporte.' };
      const snappedDest = sim.nav.findNearestWalkablePos(targetPos, 'vehicle');
      const d = dist(squad.pos, snappedDest);
      if (d < 8) return { ok: false, reason: 'Destino demasiado cercano.' };
      if (d > ab.range) {
        return { ok: false, reason: `Distancia máxima subterránea: ${ab.range} unidades.` };
      }

      spendAndCooldown();
      squad.path = [];
      squad.order = { type: 'burrow_assault', targetPos: snappedDest };
      squad.underground = {
        mode: 'drill_transport',
        startPos: { ...squad.pos },
        destPos: snappedDest,
        elapsed: 0,
        duration: clamp(1.8 + d / 26, 2.0, 3.6),
        warningEmitted: false,
      };
      return { ok: true };
    }

    case 'embestida_demolicion': {
      if (!targetPos) return { ok: false, reason: 'Elegí el punto para Purga de Trinchera.' };
      if (dist(squad.pos, targetPos) > ab.range) {
        return { ok: false, reason: 'Objetivo fuera del alcance del Rompemuros.' };
      }
      spendAndCooldown();
      const vetDmg = getVetBonuses(squad.vetLevel).damageMult;
      sim.applyAreaDamage(
        targetPos,
        ab.radius,
        78 * vetDmg,
        75,
        36,
        squad.team,
        'explosive',
        true,
        squad.id,
        true,
        1.85
      );
      sim.spawnHazardZone({
        kind: 'flame',
        team: squad.team,
        pos: targetPos,
        radius: ab.radius * 0.8,
        duration: ab.duration,
        dps: 22,
        blocksLos: false,
        friendlyFire: false,
        canDamageArmor: false,
      });
      sim.emitEvent({
        type: 'impact',
        pos: { ...targetPos },
        radius: ab.radius,
        damageType: 'flame',
      });
      return { ok: true };
    }

    // ======================== VESP ========================
    case 'granadas_gas': {
      if (!targetPos) return { ok: false, reason: 'Elegí dónde arrojar las Granadas de Gas.' };
      if (dist(squad.pos, targetPos) > ab.range) {
        return { ok: false, reason: 'Destino fuera del alcance de las granadas.' };
      }
      spendAndCooldown();
      const vetDmg = getVetBonuses(squad.vetLevel).damageMult;
      sim.applyAreaDamage(
        targetPos,
        ab.radius * 0.75,
        20 * vetDmg,
        15,
        14,
        squad.team,
        'chemical',
        false,
        squad.id,
        false,
        1.0
      );
      sim.spawnHazardZone({
        kind: 'toxic_gas',
        team: squad.team,
        pos: targetPos,
        radius: ab.radius,
        duration: ab.duration,
        dps: 10.5,
        blocksLos: true,
        friendlyFire: false,
        canDamageArmor: false,
      });
      sim.stats.gasCloudsDeployed[squad.team]++;
      sim.emitEvent({
        type: 'gas_deployed',
        pos: { ...targetPos },
        radius: ab.radius,
        team: squad.team,
      });
      return { ok: true };
    }

    case 'saturacion_quimica': {
      if (!targetPos) return { ok: false, reason: 'Elegí el área a saturar con gas tóxico.' };
      if (dist(squad.pos, targetPos) > ab.range) {
        return { ok: false, reason: 'Área fuera del alcance del Fumigador.' };
      }
      spendAndCooldown();
      sim.spawnHazardZone({
        kind: 'toxic_gas',
        team: squad.team,
        pos: targetPos,
        radius: ab.radius,
        duration: ab.duration,
        dps: 12.5,
        blocksLos: true,
        friendlyFire: false,
        canDamageArmor: false,
      });
      sim.stats.gasCloudsDeployed[squad.team]++;
      sim.emitEvent({
        type: 'gas_deployed',
        pos: { ...targetPos },
        radius: ab.radius,
        team: squad.team,
      });
      return { ok: true };
    }

    case 'disparo_perforante':
    case 'salva_emboscada': {
      if (!targetPos) return { ok: false, reason: 'Elegí un blanco en línea de fuego.' };
      if (dist(squad.pos, targetPos) > ab.range) {
        return { ok: false, reason: 'Objetivo fuera de alcance.' };
      }
      if (!hasLineOfFire(squad.pos, targetPos, sim.map)) {
        return { ok: false, reason: 'Sin línea de fuego directa: hay un obstáculo bloqueando el tiro.' };
      }

      spendAndCooldown();
      const vetDmg = getVetBonuses(squad.vetLevel).damageMult;
      const isHunter = ab.id === 'salva_emboscada';
      sim.spawnProjectile({
        team: squad.team,
        attackerSquadId: squad.id,
        sourcePos: { ...squad.pos },
        targetPos: { ...targetPos },
        speed: 108,
        damage: (isHunter ? 95 : 72) * vetDmg,
        armorPenetration: isHunter ? 90 : 80,
        moraleDamage: 20,
        aoeRadius: ab.radius,
        damageType: 'corrosive',
        canDamageArmor: true,
        buildingBonus: 1.2,
        ignoresCover: false,
        corrodeOnHit: true,
        arcHeight: 0.6,
      });
      sim.emitEvent({
        type: 'weapon_fire',
        from: { ...squad.pos },
        to: { ...targetPos },
        damageType: 'corrosive',
        team: squad.team,
      });
      return { ok: true };
    }

    case 'ejecucion_ejemplar':
    case 'decreto_corte': {
      let victimSquad: SquadState | undefined;
      if (targetSquadId !== undefined) {
        const candidate = sim.getSquad(targetSquadId);
        if (
          candidate &&
          candidate.team === squad.team &&
          candidate.faction === 'vesp' &&
          candidate.id !== squad.id &&
          !candidate.underground &&
          candidate.embarkedInSquadId === null &&
          getUnitDef(candidate.defId).role !== 'vehicle' &&
          candidate.soldiers.some((s) => s.alive) &&
          dist(squad.pos, candidate.pos) <= ab.range
        ) {
          victimSquad = candidate;
        }
      }

      if (!victimSquad) {
        const anchor = targetPos ?? squad.pos;
        let bestScore = Infinity;
        for (const ally of sim.squads) {
          if (ally.team !== squad.team || ally.faction !== 'vesp' || ally.id === squad.id) continue;
          if (ally.underground || ally.embarkedInSquadId !== null) continue;
          if (getUnitDef(ally.defId).role === 'vehicle') continue;
          if (!ally.soldiers.some((s) => s.alive)) continue;
          if (dist(squad.pos, ally.pos) > ab.range) continue;

          const score = dist(anchor, ally.pos) - (ally.moraleState === 'routing' ? 12 : 0);
          if (score < bestScore) {
            bestScore = score;
            victimSquad = ally;
          }
        }
      }

      if (!victimSquad) {
        return { ok: false, reason: `Necesitás infantería Vesp aliada a menos de ${ab.range}m.` };
      }

      spendAndCooldown();

      const livingSoldiers = victimSquad.soldiers.filter((s) => s.alive);
      const victimSoldier = livingSoldiers[livingSoldiers.length - 1];
      const victimPos = { ...victimSoldier.pos };

      if (livingSoldiers.length >= 2) {
        victimSoldier.hp = 0;
        victimSoldier.alive = false;
      } else {
        victimSoldier.hp = Math.max(1, victimSoldier.hp - victimSoldier.maxHp * 0.45);
      }

      const buffRadiusSq = ab.radius * ab.radius;
      for (const ally of sim.squads) {
        if (!sim.isAllied(ally.team, squad.team) || ally.faction !== 'vesp' || ally.underground || ally.embarkedInSquadId !== null)
          continue;
        if (!ally.soldiers.some((s) => s.alive)) continue;
        if (distSq(victimPos, ally.pos) <= buffRadiusSq || ally.id === victimSquad.id || ally.id === squad.id) {
          ally.morale = ally.moraleMax;
          ally.status.fervorTimer = ab.duration;
          ally.moraleState = 'fervor';
        }
      }

      sim.stats.executionsPerformed[squad.team]++;
      sim.emitEvent({
        type: 'execution',
        celadoraPos: { ...squad.pos },
        victimPos,
        radius: ab.radius,
        team: squad.team,
      });
      sim.emitEvent({
        type: 'alert',
        team: squad.team,
        pos: victimPos,
        message: '¡Ejecución Ejemplar! Fervor Fanático desatado.',
        severity: 'info',
      });
      return { ok: true };
    }
  }
}
