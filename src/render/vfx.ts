import * as THREE from 'three';
import { MapDefinition, getActiveMap, getTerrainHeight } from '../sim/map';
import {
  ActiveHazardZone,
  PendingArtilleryStrike,
  ProjectileState,
  SeismicPing,
  SimEvent,
  TeamId,
  Vec2,
} from '../sim/types';

interface TransientEffect {
  mesh: THREE.Object3D;
  age: number;
  maxAge: number;
  update: (t: number, dt: number) => void;
}

export class VFXManager {
  private group = new THREE.Group();
  private transients: TransientEffect[] = [];
  private hazardMeshes = new Map<number, THREE.Group>();
  private strikeMeshes = new Map<number, THREE.Group>();
  private projMeshes = new Map<number, THREE.Mesh>();
  private seismicMeshes = new Map<number, THREE.Mesh>();

  constructor(scene: THREE.Scene) {
    scene.add(this.group);
  }

  handleEvent(
    ev: SimEvent,
    isVisibleToPlayer: boolean,
    isAlliedToLocal: (team: TeamId) => boolean = (t) => t === 0,
    getColorHex: (team: TeamId) => number = (t) => (t === 0 ? 0x4fb3ff : 0xff5a52)
  ): void {
    switch (ev.type) {
      case 'weapon_fire': {
        if (!isVisibleToPlayer) return;
        if (ev.isRedLaser) {
          this.spawnRedLaserBeam(ev.from, ev.to);
        } else if (ev.isMachineGun) {
          this.spawnMachineGunBurst(ev.from, ev.to);
        } else {
          this.spawnTracer(ev.from, ev.to, ev.damageType);
        }
        break;
      }
      case 'impact': {
        if (!isVisibleToPlayer) return;
        const color =
          ev.damageType === 'seismic' || ev.damageType === 'explosive'
            ? 0xff8c2b
            : ev.damageType === 'flame'
              ? 0xff5a1a
              : ev.damageType === 'chemical' || ev.damageType === 'corrosive'
                ? 0x62f55e
                : 0xffd27a;
        this.spawnExpandingRing(ev.pos, Math.max(1.2, ev.radius), color, 0.45);
        if (ev.damageType === 'explosive' && ev.radius >= 3.5) {
          this.spawnDebrisBurst(ev.pos, 0x5c4c3d, 7);
        }
        break;
      }
      case 'ricochet': {
        if (!isVisibleToPlayer) return;
        this.spawnExpandingRing(ev.pos, 0.9, 0xeef8ff, 0.22);
        break;
      }
      case 'melee_hit': {
        if (!isVisibleToPlayer) return;
        this.spawnExpandingRing(ev.pos, 1.3, 0xffdd99, 0.25);
        break;
      }
      case 'execution': {
        if (!isVisibleToPlayer && !isAlliedToLocal(ev.team)) return;
        this.spawnTracer(ev.celadoraPos, ev.victimPos, 'corrosive', 0xff2244, 0.45);
        this.spawnExpandingRing(ev.victimPos, ev.radius, 0xff2850, 0.95);
        this.spawnExpandingRing(ev.victimPos, ev.radius * 0.55, 0xffc845, 0.7);
        break;
      }
      case 'seismic_pulse': {
        if (!isAlliedToLocal(ev.team) && !isVisibleToPlayer) return;
        this.spawnExpandingRing(ev.pos, ev.radius, 0xffaa33, 1.15);
        break;
      }
      case 'tunnel_warning': {
        this.spawnExpandingRing(ev.pos, 6.0, 0xff7b29, 1.4);
        this.spawnDebrisBurst(ev.pos, 0x735b43, 8);
        break;
      }
      case 'tunnel_opened': {
        this.spawnDebrisBurst(ev.entryPos, 0x6b5642, 10);
        this.spawnDebrisBurst(ev.exitPos, 0x6b5642, 12);
        this.spawnExpandingRing(ev.exitPos, 5.0, getColorHex(ev.team), 0.8);
        break;
      }
      case 'drill_emerge': {
        // Visual emergence pit + shockwave (no reusable tunnel!)
        this.spawnExpandingRing(ev.pos, ev.radius, 0xff7722, 0.9);
        this.spawnDebrisBurst(ev.pos, 0x6e5a44, 16);
        this.spawnTemporaryPit(ev.pos, 4.2, 8.5);
        break;
      }
      case 'gas_deployed': {
        if (!isVisibleToPlayer && !isAlliedToLocal(ev.team)) return;
        this.spawnExpandingRing(ev.pos, ev.radius, 0x59e85b, 0.7);
        break;
      }
      case 'phosphorus_warning': {
        // Always visible deadly flare warning!
        this.spawnExpandingRing(ev.pos, ev.radius, 0xff3b47, 1.8);
        this.spawnExpandingRing(ev.pos, ev.radius * 0.65, 0xffffff, 1.4);
        break;
      }
      case 'phosphorus_strike': {
        // Blinding white phosphorus explosion!
        this.spawnExpandingRing(ev.pos, ev.radius * 1.1, 0xffffff, 1.25);
        this.spawnExpandingRing(ev.pos, ev.radius * 0.75, 0xff8833, 0.95);
        this.spawnDebrisBurst(ev.pos, 0xf2f5ff, 22);
        break;
      }
      case 'building_completed': {
        if (!isVisibleToPlayer && !isAlliedToLocal(ev.team)) return;
        this.spawnExpandingRing(ev.pos, 5.8, getColorHex(ev.team), 0.85);
        break;
      }
      case 'wire_cut': {
        if (!isVisibleToPlayer) return;
        this.spawnDebrisBurst(ev.pos, 0xb8c5d0, 7);
        break;
      }
      case 'point_captured': {
        this.spawnExpandingRing(ev.pos, 11.0, getColorHex(ev.owner), 1.0);
        break;
      }
      case 'squad_reinforced': {
        if (!isVisibleToPlayer && !isAlliedToLocal(ev.team)) return;
        this.spawnExpandingRing(ev.pos, 3.2, 0x4cd97b, 0.55);
        break;
      }
      case 'veterancy_up': {
        if (!isVisibleToPlayer && !isAlliedToLocal(ev.team)) return;
        this.spawnExpandingRing(ev.pos, 5.4, 0xffd24c, 0.9);
        this.spawnExpandingRing(ev.pos, 3.2, 0xfff0a3, 0.6);
        break;
      }
      case 'vtol_deploy': {
        if (!isVisibleToPlayer && !isAlliedToLocal(ev.team)) return;
        this.spawnExpandingRing(ev.pos, Math.max(5.5, ev.radius), 0xc8c0a8, 0.85);
        this.spawnDebrisBurst(ev.pos, 0x7d7261, 10);
        break;
      }
      case 'air_destroyed': {
        if (!isVisibleToPlayer && !isAlliedToLocal(ev.team)) return;
        const r = ev.kind === 'kamikaze' ? 2.6 : 7.5;
        this.spawnExpandingRing(ev.pos, r, 0xff6b2b, 0.85);
        this.spawnExpandingRing(ev.pos, r * 0.6, 0xfff0b3, 0.55);
        this.spawnDebrisBurst(ev.pos, 0x353b42, ev.kind === 'kamikaze' ? 6 : 16);
        break;
      }
      case 'kamikaze_blast': {
        if (!isVisibleToPlayer && !isAlliedToLocal(ev.team)) return;
        this.spawnAreaExplosion(ev.pos, ev.radius);
        break;
      }
      case 'unit_downed': {
        if (!isVisibleToPlayer && !isAlliedToLocal(ev.team)) return;
        this.spawnExpandingRing(ev.pos, 4.0, ev.hasStasis ? 0x8beeff : 0xffb84d, 0.9);
        break;
      }
      case 'unit_rescued': {
        if (!isVisibleToPlayer && !isAlliedToLocal(ev.team)) return;
        this.spawnExpandingRing(ev.pos, 5.0, 0x42e388, 0.9);
        break;
      }
      case 'cohesion_loss': {
        if (!isVisibleToPlayer && !isAlliedToLocal(ev.team)) return;
        this.spawnExpandingRing(ev.pos, 6.5, 0xff3b47, 1.0);
        break;
      }
      case 'squad_wiped': {
        if (!isVisibleToPlayer) return;
        this.spawnDebrisBurst(ev.pos, getColorHex(ev.team), 8);
        break;
      }
    }
  }

  spawnOrderMarker(pos: Vec2, color: number): void {
    this.spawnExpandingRing(pos, 2.2, color, 0.45);
  }

  syncState(
    dt: number,
    hazards: ActiveHazardZone[],
    pendingStrikes: PendingArtilleryStrike[],
    projectiles: ProjectileState[],
    seismicPings: SeismicPing[],
    localPlayerId: TeamId,
    isAlliedToLocal: (team: TeamId) => boolean,
    isVisible: (pos: Vec2) => boolean,
    map: MapDefinition = getActiveMap()
  ): void {
    // 1. Update transient VFX
    for (let i = this.transients.length - 1; i >= 0; i--) {
      const fx = this.transients[i];
      fx.age += dt;
      const t = Math.min(1, fx.age / fx.maxAge);
      fx.update(t, dt);
      if (fx.age >= fx.maxAge) {
        this.group.remove(fx.mesh);
        this.disposeObject(fx.mesh);
        this.transients.splice(i, 1);
      }
    }

    // 2. Sync Active Hazard Zones (Toxic Gas, White Phosphorus, Flames!)
    const activeHazardIds = new Set<number>();
    for (const zone of hazards) {
      activeHazardIds.add(zone.id);
      let cloud = this.hazardMeshes.get(zone.id);
      if (!cloud) {
        cloud = this.createHazardMesh(zone);
        const y = getTerrainHeight(zone.pos.x, zone.pos.z, map);
        cloud.position.set(zone.pos.x, y + 0.45, zone.pos.z);
        this.group.add(cloud);
        this.hazardMeshes.set(zone.id, cloud);
      }
      // White phosphorus is massive & always visible even through fog; gas/flame respect vision
      cloud.visible =
        zone.kind === 'white_phosphorus' || isAlliedToLocal(zone.team) || isVisible(zone.pos);
      const fade = Math.min(1, zone.remainingTime / 2.0);
      const baseOpacity =
        zone.kind === 'white_phosphorus' ? 0.72 : zone.kind === 'flame' ? 0.65 : 0.44;
      cloud.rotation.y += dt * (zone.kind === 'flame' ? 0.9 : 0.25);
      const pulse = zone.kind === 'flame' ? 0.14 : 0.08;
      cloud.scale.setScalar(0.92 + pulse * Math.sin(zone.remainingTime * 3.4));
      cloud.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshStandardMaterial) {
          obj.material.opacity = baseOpacity * fade;
        }
      });
    }
    for (const [id, cloud] of this.hazardMeshes) {
      if (!activeHazardIds.has(id)) {
        this.group.remove(cloud);
        this.disposeObject(cloud);
        this.hazardMeshes.delete(id);
      }
    }

    // 3. Sync Pending White Phosphorus Strikes (pulsing danger target rings)
    const activeStrikeIds = new Set<number>();
    for (const st of pendingStrikes) {
      activeStrikeIds.add(st.id);
      let grp = this.strikeMeshes.get(st.id);
      if (!grp) {
        grp = this.createStrikeWarningMesh(st.radius);
        const y = getTerrainHeight(st.pos.x, st.pos.z, map);
        grp.position.set(st.pos.x, y + 0.4, st.pos.z);
        this.group.add(grp);
        this.strikeMeshes.set(st.id, grp);
      }
      const prog = Math.max(0.05, st.countdown / Math.max(0.1, st.totalDelay));
      const inner = grp.userData.innerRing as THREE.Mesh | undefined;
      if (inner) {
        inner.scale.set(prog, prog, 1);
      }
      grp.rotation.y += dt * 1.8;
    }
    for (const [id, grp] of this.strikeMeshes) {
      if (!activeStrikeIds.has(id)) {
        this.group.remove(grp);
        this.disposeObject(grp);
        this.strikeMeshes.delete(id);
      }
    }

    // 4. Sync Projectiles
    const activeProjIds = new Set<number>();
    for (const p of projectiles) {
      activeProjIds.add(p.id);
      let mesh = this.projMeshes.get(p.id);
      if (!mesh) {
        const col =
          p.damageType === 'seismic' || p.damageType === 'explosive'
            ? 0xff8c2b
            : p.damageType === 'flame'
              ? 0xff5a1a
              : p.damageType === 'chemical' || p.damageType === 'corrosive'
                ? 0x67ff63
                : 0xffe49c;
        const size = p.aoeRadius > 0 ? 0.36 : p.canDamageArmor ? 0.24 : 0.16;
        mesh = new THREE.Mesh(
          new THREE.OctahedronGeometry(size, 0),
          new THREE.MeshBasicMaterial({ color: col })
        );
        this.group.add(mesh);
        this.projMeshes.set(p.id, mesh);
      }
      const groundY = getTerrainHeight(p.pos.x, p.pos.z, map);
      const arc = Math.sin(Math.min(1, p.progress) * Math.PI) * p.arcHeight;
      mesh.position.set(p.pos.x, groundY + 1.15 + arc, p.pos.z);
      mesh.visible = isAlliedToLocal(p.team) || isVisible(p.pos);
    }
    for (const [id, mesh] of this.projMeshes) {
      if (!activeProjIds.has(id)) {
        this.group.remove(mesh);
        this.disposeObject(mesh);
        this.projMeshes.delete(id);
      }
    }

    // 5. Sync Felswand Seismic Pings (shared with allied players!)
    const activePingIds = new Set<number>();
    for (const ping of seismicPings) {
      if (!isAlliedToLocal(ping.team) && ping.team !== localPlayerId) continue;
      activePingIds.add(ping.id);
      let ring = this.seismicMeshes.get(ping.id);
      if (!ring) {
        const geo = new THREE.RingGeometry(0.65, 1.0, 20);
        const mat = new THREE.MeshBasicMaterial({
          color: 0xffa73b,
          transparent: true,
          opacity: 0.85,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        ring = new THREE.Mesh(geo, mat);
        ring.rotation.x = -Math.PI / 2;
        const y = getTerrainHeight(ping.pos.x, ping.pos.z, map);
        ring.position.set(ping.pos.x, y + 0.38, ping.pos.z);
        this.group.add(ring);
        this.seismicMeshes.set(ping.id, ring);
      }
      const t = Math.min(1, ping.age / ping.maxAge);
      const s = 1.0 + t * 4.5;
      ring.scale.set(s, s, 1);
      (ring.material as THREE.MeshBasicMaterial).opacity = (1 - t) * 0.85;
    }
    for (const [id, ring] of this.seismicMeshes) {
      if (!activePingIds.has(id)) {
        this.group.remove(ring);
        this.disposeObject(ring);
        this.seismicMeshes.delete(id);
      }
    }
  }

  private createHazardMesh(zone: ActiveHazardZone): THREE.Group {
    const g = new THREE.Group();
    const radius = zone.radius;

    if (zone.kind === 'white_phosphorus') {
      // Huge blinding dense white smoke + burning ember core!
      const whiteMat = new THREE.MeshStandardMaterial({
        color: 0xf4f7ff,
        emissive: 0xaab8d0,
        transparent: true,
        opacity: 0.72,
        roughness: 0.9,
        flatShading: true,
        depthWrite: false,
      });
      const emberMat = new THREE.MeshStandardMaterial({
        color: 0xff8c2b,
        emissive: 0xff4c12,
        transparent: true,
        opacity: 0.8,
        roughness: 0.6,
        flatShading: true,
        depthWrite: false,
      });

      const puffCount = 16;
      for (let i = 0; i < puffCount; i++) {
        const ang = (i / puffCount) * Math.PI * 2;
        const distFactor = i < 2 ? 0.15 * i : 0.32 + ((i * 41) % 58) / 100;
        const puffRad = radius * (i < 2 ? 0.42 : 0.24 + ((i * 23) % 16) / 100);
        const puff = new THREE.Mesh(new THREE.IcosahedronGeometry(puffRad, 0), whiteMat);
        puff.position.set(
          Math.cos(ang) * radius * distFactor,
          0.9 + ((i * 17) % 14) * 0.22,
          Math.sin(ang) * radius * distFactor
        );
        puff.scale.y = 0.68;
        g.add(puff);
      }
      // Glowing white-hot burning droplets inside cloud
      for (let i = 0; i < 8; i++) {
        const ang = (i / 8) * Math.PI * 2 + 0.3;
        const ember = new THREE.Mesh(new THREE.OctahedronGeometry(0.65, 0), emberMat);
        ember.position.set(
          Math.cos(ang) * radius * 0.55,
          0.5 + (i % 3) * 0.5,
          Math.sin(ang) * radius * 0.55
        );
        g.add(ember);
      }

      const ring = new THREE.Mesh(
        new THREE.RingGeometry(radius - 0.4, radius, 36),
        new THREE.MeshBasicMaterial({
          color: 0xff4550,
          transparent: true,
          opacity: 0.72,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = -0.1;
      g.add(ring);
      return g;
    }

    if (zone.kind === 'flame') {
      const fireMat = new THREE.MeshStandardMaterial({
        color: 0xff7b22,
        emissive: 0xe84208,
        transparent: true,
        opacity: 0.65,
        roughness: 0.7,
        flatShading: true,
        depthWrite: false,
      });
      const count = 9;
      for (let i = 0; i < count; i++) {
        const ang = (i / count) * Math.PI * 2;
        const r = i === 0 ? 0 : radius * (0.35 + ((i * 29) % 45) / 100);
        const tongue = new THREE.Mesh(
          new THREE.ConeGeometry(radius * 0.22, 1.5 + (i % 3) * 0.6, 5),
          fireMat
        );
        tongue.position.set(Math.cos(ang) * r, 0.65, Math.sin(ang) * r);
        g.add(tongue);
      }
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(radius - 0.25, radius, 24),
        new THREE.MeshBasicMaterial({
          color: 0xff7b22,
          transparent: true,
          opacity: 0.55,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = -0.12;
      g.add(ring);
      return g;
    }

    // Default: Vesp Toxic Gas Cloud
    const mat = new THREE.MeshStandardMaterial({
      color: 0x57db4d,
      emissive: 0x267521,
      transparent: true,
      opacity: 0.44,
      roughness: 0.9,
      flatShading: true,
      depthWrite: false,
    });
    const puffCount = 11;
    for (let i = 0; i < puffCount; i++) {
      const ang = (i / puffCount) * Math.PI * 2;
      const distFactor = i === 0 ? 0 : 0.35 + ((i * 37) % 55) / 100;
      const puffRad = radius * (i === 0 ? 0.42 : 0.25 + ((i * 19) % 16) / 100);
      const puff = new THREE.Mesh(new THREE.IcosahedronGeometry(puffRad, 0), mat);
      puff.position.set(
        Math.cos(ang) * radius * distFactor,
        0.5 + ((i * 13) % 10) * 0.14,
        Math.sin(ang) * radius * distFactor
      );
      puff.scale.y = 0.58;
      g.add(puff);
    }
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(radius - 0.28, radius, 28),
      new THREE.MeshBasicMaterial({
        color: 0x70ff66,
        transparent: true,
        opacity: 0.52,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = -0.15;
    g.add(ring);
    return g;
  }

  private createStrikeWarningMesh(radius: number): THREE.Group {
    const g = new THREE.Group();
    const outer = new THREE.Mesh(
      new THREE.RingGeometry(radius - 0.5, radius, 40),
      new THREE.MeshBasicMaterial({
        color: 0xff3b47,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    outer.rotation.x = -Math.PI / 2;
    g.add(outer);

    const inner = new THREE.Mesh(
      new THREE.RingGeometry(radius - 0.4, radius, 36),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.75,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    inner.rotation.x = -Math.PI / 2;
    g.add(inner);
    g.userData.innerRing = inner;

    // Red-white flare beacon in center
    const flare = new THREE.Mesh(
      new THREE.ConeGeometry(0.8, 4.2, 6),
      new THREE.MeshBasicMaterial({ color: 0xff4550, transparent: true, opacity: 0.85 })
    );
    flare.position.y = 2.1;
    g.add(flare);
    return g;
  }

  private spawnTemporaryPit(pos: Vec2, radius: number, duration: number): void {
    // Visual dirt crater pit when Taladro de Transporte emerges (purely visual, no reusable tunnel!)
    const g = new THREE.Group();
    const y = getTerrainHeight(pos.x, pos.z);
    g.position.set(pos.x, y + 0.08, pos.z);

    const bermMat = new THREE.MeshStandardMaterial({
      color: 0x564637,
      roughness: 0.95,
      transparent: true,
      opacity: 0.9,
      flatShading: true,
    });
    const berm = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.72, 0.55, 5, 10), bermMat);
    berm.rotation.x = Math.PI / 2;
    berm.scale.z = 0.55;
    berm.position.y = 0.2;
    g.add(berm);

    const holeMat = new THREE.MeshBasicMaterial({
      color: 0x111216,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    const hole = new THREE.Mesh(new THREE.CircleGeometry(radius * 0.68, 10), holeMat);
    hole.rotation.x = -Math.PI / 2;
    hole.position.y = 0.05;
    g.add(hole);

    this.group.add(g);
    this.transients.push({
      mesh: g,
      age: 0,
      maxAge: duration,
      update: (t) => {
        const fade = t > 0.7 ? (1 - t) / 0.3 : 1;
        bermMat.opacity = 0.9 * fade;
        holeMat.opacity = 0.92 * fade;
      },
    });
  }

  private spawnMachineGunBurst(from: Vec2, to: Vec2): void {
    // High-visibility sizzling golden MG bullet streak with slight natural spread + muzzle flash!
    const spreadX = (Math.random() - 0.5) * 1.1;
    const spreadZ = (Math.random() - 0.5) * 1.1;
    const jitteredTo: Vec2 = { x: to.x + spreadX, z: to.z + spreadZ };
    const y1 = getTerrainHeight(from.x, from.z) + 1.45;
    const y2 = getTerrainHeight(jitteredTo.x, jitteredTo.z) + 0.95;

    // Bright elongated luminous streak bolt flying rapidly along the line of fire
    const dx = jitteredTo.x - from.x;
    const dy = y2 - y1;
    const dz = jitteredTo.z - from.z;
    const totalLen = Math.max(0.5, Math.hypot(dx, dy, dz));
    const boltLen = Math.min(totalLen * 0.45, 7.5);
    const geo = new THREE.BoxGeometry(0.11, 0.11, boltLen);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffe888,
      transparent: true,
      opacity: 0.96,
    });
    const bolt = new THREE.Mesh(geo, mat);
    bolt.position.set(from.x, y1, from.z);
    bolt.lookAt(jitteredTo.x, y2, jitteredTo.z);
    this.group.add(bolt);

    const travelDur = Math.max(0.06, Math.min(0.22, totalLen / 115));
    this.transients.push({
      mesh: bolt,
      age: 0,
      maxAge: travelDur,
      update: (t) => {
        bolt.position.set(from.x + dx * t, y1 + dy * t, from.z + dz * t);
        mat.opacity = 1 - t * 0.35;
      },
    });

    // Crisp faint full-line tracer glow + muzzle spark
    this.spawnTracer(from, jitteredTo, 'kinetic', 0xffdf7a, 0.085);
    this.spawnExpandingRing(from, 0.95, 0xffcc44, 0.09);
  }

  private spawnRedLaserBeam(from: Vec2, to: Vec2): void {
    // Focused crimson thermal laser beam (Guardia Humana Lasgun) with hot white-rose core & red flash!
    const y1 = getTerrainHeight(from.x, from.z) + 1.35;
    const y2 = getTerrainHeight(to.x, to.z) + 1.05;
    const p1 = new THREE.Vector3(from.x, y1, from.z);
    const p2 = new THREE.Vector3(to.x, y2, to.z);
    const dir = new THREE.Vector3().subVectors(p2, p1);
    const len = Math.max(0.4, dir.length());
    const mid = new THREE.Vector3().addVectors(p1, p2).multiplyScalar(0.5);

    const beamGroup = new THREE.Group();
    beamGroup.position.copy(mid);
    beamGroup.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());

    const outerMat = new THREE.MeshBasicMaterial({
      color: 0xff1a2b,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
    });
    const outer = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.115, len, 6, 1, true), outerMat);

    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xffdce0,
      transparent: true,
      opacity: 0.98,
      depthWrite: false,
    });
    const core = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, len, 5, 1, true), coreMat);

    beamGroup.add(outer, core);
    this.group.add(beamGroup);

    this.transients.push({
      mesh: beamGroup,
      age: 0,
      maxAge: 0.28,
      update: (t) => {
        const fade = 1 - t;
        const widthScale = 0.45 + fade * 0.75;
        outer.scale.set(widthScale, 1, widthScale);
        core.scale.set(widthScale, 1, widthScale);
        outerMat.opacity = 0.88 * fade;
        coreMat.opacity = 0.98 * fade;
      },
    });

    this.spawnExpandingRing(from, 0.85, 0xff2638, 0.14);
    this.spawnExpandingRing(to, 1.35, 0xff2638, 0.24);
  }

  private spawnTracer(
    from: Vec2,
    to: Vec2,
    damageType: string,
    overrideColor?: number,
    duration = 0.14
  ): void {
    const y1 = getTerrainHeight(from.x, from.z) + 1.1;
    const y2 = getTerrainHeight(to.x, to.z) + 1.0;
    const color =
      overrideColor ??
      (damageType === 'chemical' || damageType === 'corrosive'
        ? 0x70ff66
        : damageType === 'flame'
          ? 0xff5f1a
          : damageType === 'thermal'
            ? 0x5ce2ff
            : damageType === 'seismic' || damageType === 'explosive'
              ? 0xff9d3b
              : 0xffe8a3);

    const pts = [new THREE.Vector3(from.x, y1, from.z), new THREE.Vector3(to.x, y2, to.z)];
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 });
    const line = new THREE.Line(geo, mat);
    this.group.add(line);

    this.transients.push({
      mesh: line,
      age: 0,
      maxAge: duration,
      update: (t) => {
        mat.opacity = 1 - t;
      },
    });
  }

  private spawnAreaExplosion(pos: Vec2, radius: number): void {
    const y = getTerrainHeight(pos.x, pos.z);
    const root = new THREE.Group();
    root.position.set(pos.x, y + 0.2, pos.z);

    // 1. Bright incandescent flash core sphere
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xfff3b8,
      transparent: true,
      opacity: 0.98,
    });
    const core = new THREE.Mesh(new THREE.SphereGeometry(1, 14, 10), coreMat);
    core.position.y = 1.0;
    root.add(core);

    // 2. Expanding blast shockwave hemisphere matching the real AoE radius
    const domeMat = new THREE.MeshBasicMaterial({
      color: 0xff6b24,
      transparent: true,
      opacity: 0.42,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const dome = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.5), domeMat);
    root.add(dome);

    // 3. Multi-lobe billowing fireball & dark smoke plumes rising upward
    const fireMat = new THREE.MeshBasicMaterial({
      color: 0xff5a18,
      transparent: true,
      opacity: 0.88,
    });
    const smokeMat = new THREE.MeshStandardMaterial({
      color: 0x2c2421,
      roughness: 0.95,
      flatShading: true,
      transparent: true,
      opacity: 0.78,
    });
    const plumes: Array<{ mesh: THREE.Mesh; dirX: number; dirZ: number; rise: number; baseScale: number }> = [];
    for (let i = 0; i < 6; i++) {
      const ang = (i / 6) * Math.PI * 2;
      const isSmoke = i % 2 === 1;
      const m = new THREE.Mesh(
        new THREE.IcosahedronGeometry(0.85, 0),
        isSmoke ? smokeMat : fireMat
      );
      root.add(m);
      plumes.push({
        mesh: m,
        dirX: Math.cos(ang),
        dirZ: Math.sin(ang),
        rise: isSmoke ? 4.4 : 2.8,
        baseScale: isSmoke ? 1.15 : 0.95,
      });
    }

    this.group.add(root);
    this.transients.push({
      mesh: root,
      age: 0,
      maxAge: 0.95,
      update: (t) => {
        // Core flash expands fast then dissipates
        const coreT = Math.min(1, t / 0.36);
        core.scale.setScalar(0.8 + coreT * radius * 0.48);
        coreMat.opacity = Math.max(0, (1 - coreT) * 0.98);
        core.visible = coreT < 1;

        // Shockwave dome expands cleanly to full AoE radius
        const domeT = Math.min(1, t / 0.58);
        const domeScale = 0.6 + Math.pow(domeT, 0.55) * (radius - 0.6);
        dome.scale.set(domeScale, domeScale * 0.72, domeScale);
        domeMat.opacity = Math.max(0, (1 - domeT) * 0.45);
        dome.visible = domeT < 1;

        // Fireball / smoke cloud lobes billow outward and upward
        const ease = 1 - Math.pow(1 - t, 2);
        for (const p of plumes) {
          const spread = ease * radius * 0.42;
          p.mesh.position.set(p.dirX * spread, 0.7 + ease * p.rise, p.dirZ * spread);
          p.mesh.scale.setScalar(p.baseScale * (0.65 + ease * 1.45));
          p.mesh.rotation.y += 0.04;
        }
        fireMat.opacity = Math.max(0, (1 - Math.min(1, t / 0.72)) * 0.88);
        smokeMat.opacity = Math.max(0, (1 - Math.max(0, (t - 0.25) / 0.7)) * 0.78);
      },
    });

    // Double ground shockwave rings & incandescent + ash debris chunks
    this.spawnExpandingRing(pos, radius * 1.15, 0xff6e24, 0.7);
    this.spawnExpandingRing(pos, radius * 0.82, 0xffe478, 0.48);
    this.spawnDebrisBurst(pos, 0xff7b29, 10);
    this.spawnDebrisBurst(pos, 0x3b3530, 10);
  }

  private spawnExpandingRing(pos: Vec2, maxRadius: number, color: number, duration: number): void {
    const geo = new THREE.RingGeometry(0.78, 1.0, 24);
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(geo, mat);
    ring.rotation.x = -Math.PI / 2;
    const y = getTerrainHeight(pos.x, pos.z);
    ring.position.set(pos.x, y + 0.35, pos.z);
    this.group.add(ring);

    this.transients.push({
      mesh: ring,
      age: 0,
      maxAge: duration,
      update: (t) => {
        const s = 0.4 + t * maxRadius;
        ring.scale.set(s, s, 1);
        mat.opacity = (1 - t) * 0.9;
      },
    });
  }

  private spawnDebrisBurst(pos: Vec2, color: number, count: number): void {
    const burst = new THREE.Group();
    const y = getTerrainHeight(pos.x, pos.z);
    burst.position.set(pos.x, y + 0.4, pos.z);
    const mat = new THREE.MeshStandardMaterial({ color, flatShading: true });

    const chunks: Array<{ mesh: THREE.Mesh; vx: number; vy: number; vz: number }> = [];
    for (let i = 0; i < count; i++) {
      const m = new THREE.Mesh(new THREE.DodecahedronGeometry(0.28, 0), mat);
      const ang = (i / count) * Math.PI * 2 + (i % 3) * 0.2;
      const spd = 2.5 + (i % 4) * 1.4;
      burst.add(m);
      chunks.push({
        mesh: m,
        vx: Math.cos(ang) * spd,
        vy: 5.5 + (i % 3) * 2.2,
        vz: Math.sin(ang) * spd,
      });
    }

    this.group.add(burst);
    this.transients.push({
      mesh: burst,
      age: 0,
      maxAge: 0.75,
      update: (t, dt) => {
        for (const c of chunks) {
          c.mesh.position.x += c.vx * dt;
          c.mesh.position.y = Math.max(0, c.mesh.position.y + c.vy * dt);
          c.mesh.position.z += c.vz * dt;
          c.vy -= 18 * dt;
          c.mesh.scale.setScalar(1 - t * 0.85);
        }
      },
    });
  }

  private disposeObject(obj: THREE.Object3D): void {
    obj.traverse((child) => {
      if (child instanceof THREE.Mesh || child instanceof THREE.Line) {
        child.geometry.dispose();
        if (Array.isArray(child.material)) {
          child.material.forEach((m) => m.dispose());
        } else {
          child.material.dispose();
        }
      }
    });
  }
}
