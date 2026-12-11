import { MapDefinition, getActiveMap } from './map';
import { CoverLevel, Vec2, clamp, dist } from './types';

export interface CoverEvaluation {
  level: CoverLevel;
  damageMultiplier: number;
  moraleMultiplier: number;
}

export const COVER_MODIFIERS: Record<CoverLevel, CoverEvaluation> = {
  none: { level: 'none', damageMultiplier: 1.0, moraleMultiplier: 1.0 },
  light: { level: 'light', damageMultiplier: 0.75, moraleMultiplier: 0.8 },
  heavy: { level: 'heavy', damageMultiplier: 0.52, moraleMultiplier: 0.55 },
};

/**
 * Closest point on segment AB to point P.
 */
export function closestPointOnSegment(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  const abx = b.x - a.x;
  const abz = b.z - a.z;
  const lenSq = abx * abx + abz * abz;
  if (lenSq < 1e-6) return { x: a.x, z: a.z };
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.z - a.z) * abz) / lenSq));
  return { x: a.x + abx * t, z: a.z + abz * t };
}

/**
 * Evaluates directional Company-of-Heroes-style cover for a defender against an incoming fire position.
 */
export function evaluateDirectionalCover(
  defenderPos: Vec2,
  attackerPos: Vec2,
  mobileCoverSources?: Array<{ pos: Vec2; radius: number }>,
  map: MapDefinition = getActiveMap()
): CoverEvaluation {
  // Mobile Heavy Cover (e.g. Vesp Escarabajo de Mando y Asedio shielding nearby Vesp infantry!)
  if (mobileCoverSources && mobileCoverSources.length > 0) {
    for (const src of mobileCoverSources) {
      if (dist(defenderPos, src.pos) <= src.radius) {
        return COVER_MODIFIERS.heavy;
      }
    }
  }

  let best: CoverLevel = 'none';

  for (const wall of map.coverWalls) {
    const closest = closestPointOnSegment(defenderPos, wall.a, wall.b);
    const dToWall = dist(defenderPos, closest);
    if (dToWall > 4.6) continue;

    const wx = wall.b.x - wall.a.x;
    const wz = wall.b.z - wall.a.z;
    const wLen = Math.hypot(wx, wz);
    if (wLen < 0.01) continue;
    const nx = -wz / wLen;
    const nz = wx / wLen;

    const defSide = (defenderPos.x - closest.x) * nx + (defenderPos.z - closest.z) * nz;
    const atkDx = attackerPos.x - closest.x;
    const atkDz = attackerPos.z - closest.z;
    const atkDist = Math.hypot(atkDx, atkDz);
    if (atkDist < 0.5) continue;

    const atkSide = atkDx * nx + atkDz * nz;
    const sameSide = defSide * atkSide > 0;
    const cosToNormal = Math.abs(atkSide) / atkDist;
    if (!sameSide && cosToNormal >= 0.42) {
      if (wall.coverType === 'heavy') {
        return COVER_MODIFIERS.heavy;
      }
      best = 'light';
    }
  }

  for (const crater of map.coverCraters) {
    if (dist(defenderPos, crater.pos) <= crater.radius) {
      if (crater.coverType === 'heavy') return COVER_MODIFIERS.heavy;
      if (best === 'none') best = 'light';
    }
  }

  return COVER_MODIFIERS[best];
}

export function evaluatePositionCover(
  pos: Vec2,
  threatPos: Vec2,
  mobileCoverSources?: Array<{ pos: Vec2; radius: number }>,
  map: MapDefinition = getActiveMap()
): CoverLevel {
  return evaluateDirectionalCover(pos, threatPos, mobileCoverSources, map).level;
}

/**
 * Computes evenly spaced soldier firing-line slots along a nearby cover wall or inside a crater,
 * matching the exact green/yellow preview dots shown before issuing the move order!
 */
export function computeCoverSlots(
  anchorPos: Vec2,
  soldierCount: number,
  maxWallDist = 4.8,
  map: MapDefinition = getActiveMap()
): { level: CoverLevel; slots: Vec2[]; facingAngle?: number } | null {
  if (soldierCount <= 0) return null;

  // 1. Check nearest directional cover wall
  let bestWall: MapDefinition['coverWalls'][number] | null = null;
  let bestWallDist = maxWallDist;
  for (const wall of map.coverWalls) {
    const closest = closestPointOnSegment(anchorPos, wall.a, wall.b);
    const d = dist(anchorPos, closest);
    if (d < bestWallDist) {
      bestWallDist = d;
      bestWall = wall;
    }
  }

  if (bestWall) {
    const closest = closestPointOnSegment(anchorPos, bestWall.a, bestWall.b);
    const wx = bestWall.b.x - bestWall.a.x;
    const wz = bestWall.b.z - bestWall.a.z;
    const wLen = Math.hypot(wx, wz);
    if (wLen < 0.1) return null;

    const nx = -wz / wLen;
    const nz = wx / wLen;
    const side = (anchorPos.x - closest.x) * nx + (anchorPos.z - closest.z) * nz >= 0 ? 1 : -1;

    // Anchor center along the wall, clamped so all soldiers fit neatly inside the wall ends
    const centerT = clamp(
      ((anchorPos.x - bestWall.a.x) * wx + (anchorPos.z - bestWall.a.z) * wz) / (wLen * wLen),
      0.15,
      0.85
    );
    const desiredSpan = Math.min(wLen * 0.84, Math.max(1.5, (soldierCount - 1) * 1.45));
    const halfSpanT = desiredSpan / (2 * wLen);
    const startT = clamp(centerT - halfSpanT, 0.08, Math.max(0.08, 0.92 - halfSpanT * 2));
    const endT = clamp(startT + halfSpanT * 2, 0.08, 0.92);

    const slots: Vec2[] = [];
    for (let i = 0; i < soldierCount; i++) {
      const frac = soldierCount === 1 ? 0.5 : i / (soldierCount - 1);
      const t = startT + (endT - startT) * frac;
      slots.push({
        x: bestWall.a.x + wx * t + nx * side * 1.45,
        z: bestWall.a.z + wz * t + nz * side * 1.45,
      });
    }

    // Face outward across the wall (opposite side of the normal where soldiers stand)
    const facingAngle = Math.atan2(-nx * side, -nz * side);
    return { level: bestWall.coverType, slots, facingAngle };
  }

  // 2. Check omnidirectional light cover crater
  for (const crater of map.coverCraters) {
    if (dist(anchorPos, crater.pos) <= crater.radius + 1.2) {
      const slots: Vec2[] = [];
      if (soldierCount === 1) {
        slots.push({ ...crater.pos });
      } else {
        const innerR = crater.radius * 0.58;
        for (let i = 0; i < soldierCount; i++) {
          const ang = (i / soldierCount) * Math.PI * 2 + Math.PI / 6;
          slots.push({
            x: crater.pos.x + Math.cos(ang) * innerR,
            z: crater.pos.z + Math.sin(ang) * innerR,
          });
        }
      }
      return { level: crater.coverType, slots };
    }
  }

  return null;
}

/**
 * Finds snapped tactical cover dot positions along a nearby wall or crater for ground hover preview.
 */
export function getNearbyCoverPreview(
  cursorPos: Vec2,
  threatPos: Vec2,
  soldierCount = 5,
  map: MapDefinition = getActiveMap()
): { level: CoverLevel; dots: Vec2[] } | null {
  const result = computeCoverSlots(cursorPos, clamp(soldierCount, 1, 10), 5.2, map);
  if (!result || result.slots.length === 0) return null;

  // Evaluate directional cover at the midpoint slot against enemy threat direction
  const mid = result.slots[Math.floor(result.slots.length / 2)];
  const evalLevel = evaluatePositionCover(mid, threatPos, undefined, map);
  return {
    level: evalLevel === 'none' ? result.level : evalLevel,
    dots: result.slots,
  };
}
