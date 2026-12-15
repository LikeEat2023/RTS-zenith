import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { ECONOMY_CONFIG, getBuildingDef, getUnitDef } from '../sim/factions';
import { FOG_EXPLORED, FOG_VISIBLE } from '../sim/fog';
import {
  MapDefinition,
  NAV_CELL_SIZE,
  RIFT_PASS_MAP,
  getTerrainHeight,
} from '../sim/map';
import { GameSimulation } from '../sim/simulation';
import {
  BuildingKind,
  BuildingState,
  CoverLevel,
  SquadState,
  Vec2,
  clamp,
  dist,
} from '../sim/types';
import { AssetRegistry } from './assets';
import { MapTexturePack, createMapTexturePack } from './terrainTextures';
import { VFXManager } from './vfx';
import type { BipedRig } from './xiscarsModels';

interface RenderedSquad {
  group: THREE.Group;
  soldiers: Map<number, THREE.Group>;
  selectionRing: THREE.Mesh;
  statusAura: THREE.Mesh;
  auraRadiusRing: THREE.Mesh | null;
}

interface RenderedBuilding {
  group: THREE.Group;
  mesh: THREE.Group;
  selectionRing: THREE.Mesh;
  buildRing: THREE.Mesh;
  coneGroup: THREE.Group | null;
}

interface RenderedStrategicPoint {
  group: THREE.Group;
  ringMat: THREE.MeshBasicMaterial;
  flagMat: THREE.MeshStandardMaterial;
  beacon: THREE.Mesh;
  progressRing: THREE.Mesh;
  neutralColor: number;
}

interface RenderedTunnel {
  entry: THREE.Group;
  exit: THREE.Group;
  linkLine: THREE.Line;
}

interface RenderedAirUnit {
  group: THREE.Group;
  mesh: THREE.Group;
  shadow: THREE.Mesh;
  hpBarGroup: THREE.Group;
  hpFill: THREE.Mesh;
  curAlt: number;
  curPitch: number;
  curNacellePitch: number;
  curDoorOpen: number;
}

interface RenderedDownedUnit {
  group: THREE.Group;
  ring: THREE.Mesh;
  stasisDome: THREE.Mesh | null;
  badge: HTMLDivElement;
}

export interface AbilityPreviewState {
  origin: Vec2;
  target: Vec2;
  range: number;
  aoeRadius: number;
  valid: boolean;
  isTunnelOrDrill: boolean;
  isPhosphorus?: boolean;
  casRect?: {
    length: number;
    width: number;
    facing: number;
  };
}

export interface PlacementPreviewState {
  kind: 'building' | 'wire';
  buildingKind?: BuildingKind;
  pos: Vec2;
  radius: number;
  facing?: number;
  angle?: number;
  valid: boolean;
  coneRange?: number;
  coneHalfAngle?: number;
  coneFacing?: number;
}

export interface CoverPreviewState {
  level: CoverLevel;
  dots: Vec2[];
}

export class GameRenderer {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly assets = new AssetRegistry();
  readonly vfx: VFXManager;

  // Camera rig state (dynamically supports 2P 360x220 & 4P 360x280 maps!)
  camTarget = new THREE.Vector3(48, 0, 110);
  camDistance = 58;
  camYaw = 0;
  camPitch = 0.86;
  currentMap: MapDefinition = RIFT_PASS_MAP;

  private sunLight!: THREE.DirectionalLight;
  private mapTextures!: MapTexturePack;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private mapGroup = new THREE.Group();
  private terrainMesh!: THREE.Mesh;
  private fogTexture!: THREE.DataTexture;
  private fogData!: Uint8Array;
  private fogSmoothAlpha!: Float32Array;
  private lastSyncedSim: GameSimulation | null = null;

  private buildingVisuals = new Map<number, RenderedBuilding>();
  private wireVisuals = new Map<number, THREE.Group>();
  private rallyMarker!: THREE.Mesh;
  private spVisuals = new Map<string, RenderedStrategicPoint>();
  private squadVisuals = new Map<number, RenderedSquad>();
  private airVisuals = new Map<number, RenderedAirUnit>();
  private downedVisuals = new Map<number, RenderedDownedUnit>();
  private tunnelVisuals = new Map<number, RenderedTunnel>();

  // Ability targeting preview meshes
  private previewGroup = new THREE.Group();
  private previewRangeRing!: THREE.Mesh;
  private previewAoeRing!: THREE.Mesh;
  private previewLine!: THREE.Line;
  private previewCasRect!: THREE.Group;

  // Building / Wire placement ghost preview
  private placementGroup = new THREE.Group();
  private placementCircle!: THREE.Mesh;
  private placementRing!: THREE.Mesh;
  private placementWireBar!: THREE.Mesh;
  private placementCone!: THREE.Group;
  private placementArrow!: THREE.Group;

  // CoH ground cover preview dots (up to 10 for Propaganda Vesp Levas!)
  private coverPreviewGroup = new THREE.Group();
  private coverDots: THREE.Mesh[] = [];

  private overlayRoot: HTMLElement;
  private squadBadges = new Map<number, HTMLDivElement>();
  private buildingBadges = new Map<number, HTMLDivElement>();
  private spBadges = new Map<string, HTMLDivElement>();

  private raycaster = new THREE.Raycaster();
  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  constructor(canvas: HTMLCanvasElement, overlayRoot: HTMLElement) {
    this.overlayRoot = overlayRoot;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x1c232e);
    this.scene.fog = new THREE.FogExp2(0x1f2631, 0.00175);

    this.camera = new THREE.PerspectiveCamera(46, window.innerWidth / window.innerHeight, 0.6, 620);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;

    // PBR studio environment reflections so Sketchfab metallic .glb models & alloys never render black
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    this.scene.environment = this.envRT.texture;
    this.scene.environmentIntensity = 0.62;
    pmrem.dispose();

    this.mapTextures = createMapTexturePack(this.renderer.capabilities.getMaxAnisotropy());
    this.vfx = new VFXManager(this.scene);
    this.scene.add(this.mapGroup);

    this.setupLighting();
    this.rebuildMapGeometry(RIFT_PASS_MAP);
    this.buildPreviewHelpers();
    this.updateCameraTransform();

    // Hot-swap already-spawned visuals if a .glb finishes loading asynchronously
    this.assets.onModelLoaded((key) => this.hotSwapGlbVisuals(key));
  }

  private hotSwapGlbVisuals(loadedKey: string): void {
    const sim = this.lastSyncedSim;
    if (!sim) return;

    // Air units
    if (loadedKey.startsWith('air_')) {
      for (const air of sim.airUnits) {
        const matches = loadedKey === `air_${air.kind}` || (loadedKey === 'air_vtol' && air.kind !== 'kamikaze');
        if (!matches) continue;
        const vis = this.airVisuals.get(air.id);
        if (!vis) continue;
        vis.group.remove(vis.mesh);
        const colHex = sim.getPlayerColorHex(air.team);
        const nextMesh = this.assets.createAirMesh(air.kind, colHex);
        vis.group.add(nextMesh);
        vis.mesh = nextMesh;
      }
    }

    // Buildings
    if (loadedKey.startsWith('bldg_')) {
      for (const b of sim.buildings) {
        if (`bldg_${b.faction}_${b.kind}` !== loadedKey) continue;
        const vis = this.buildingVisuals.get(b.id);
        if (!vis) continue;
        vis.group.remove(vis.mesh);
        const colHex = sim.getPlayerColorHex(b.team);
        const nextMesh = this.assets.createBuildingMesh(b.faction, b.kind, colHex);
        vis.group.add(nextMesh);
        vis.mesh = nextMesh;
      }
    }

    // Units / Vehicles
    for (const sq of sim.squads) {
      const def = getUnitDef(sq.defId);
      if (def.modelId !== loadedKey) continue;
      const vis = this.squadVisuals.get(sq.id);
      if (!vis) continue;
      const colHex = sim.getPlayerColorHex(sq.team);
      for (const s of sq.soldiers) {
        const oldMesh = vis.soldiers.get(s.id);
        if (oldMesh) vis.group.remove(oldMesh);
        const nextMesh = this.assets.createUnitMesh(def.modelId, colHex);
        vis.group.add(nextMesh);
        vis.soldiers.set(s.id, nextMesh);
      }
    }
  }

  private disposeGroupChildren(grp: THREE.Group): void {
    while (grp.children.length > 0) {
      const child = grp.children[0];
      grp.remove(child);
      child.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.Line) {
          obj.geometry.dispose();
          const mat = obj.material;
          if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
          else if (mat instanceof THREE.Material) mat.dispose();
        }
      });
    }
  }

  rebuildMapGeometry(map: MapDefinition): void {
    this.currentMap = map;
    this.disposeGroupChildren(this.mapGroup);
    if (this.fogTexture) this.fogTexture.dispose();

    this.spVisuals.clear();
    for (const [, badge] of this.spBadges) {
      badge.remove();
    }
    this.spBadges.clear();

    this.buildTerrainAndFog(map);
    this.buildObstaclesAndDecor(map);
    this.buildCoverProps(map);
    this.buildStrategicPoints(map);
  }

  private setupLighting(): void {
    const hemi = new THREE.HemisphereLight(0xaecbf0, 0x4c3f33, 1.15);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xffe9c7, 2.25);
    sun.position.set(115, 92, 140);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.near = 10;
    sun.shadow.camera.far = 310;
    sun.shadow.camera.left = -112;
    sun.shadow.camera.right = 112;
    sun.shadow.camera.top = 102;
    sun.shadow.camera.bottom = -102;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.04;
    this.scene.add(sun);
    this.scene.add(sun.target);
    this.sunLight = sun;

    const rim = new THREE.DirectionalLight(0x6ea4e8, 0.85);
    rim.position.set(-90, 55, -75);
    this.scene.add(rim);

    // Subtle atmospheric dusk horizon dome so the edges of the battlefield never end in flat void
    const skyCanvas = document.createElement('canvas');
    skyCanvas.width = 4;
    skyCanvas.height = 128;
    const sctx = skyCanvas.getContext('2d')!;
    const grad = sctx.createLinearGradient(0, 0, 0, 128);
    grad.addColorStop(0.0, '#121926');
    grad.addColorStop(0.45, '#222d3e');
    grad.addColorStop(0.7, '#3d3936');
    grad.addColorStop(0.84, '#262426');
    grad.addColorStop(1.0, '#12151c');
    sctx.fillStyle = grad;
    sctx.fillRect(0, 0, 4, 128);
    const skyTex = new THREE.CanvasTexture(skyCanvas);
    skyTex.colorSpace = THREE.SRGBColorSpace;
    const skyDome = new THREE.Mesh(
      new THREE.SphereGeometry(520, 20, 12),
      new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide, fog: false, depthWrite: false })
    );
    skyDome.position.set(180, -20, 120);
    this.scene.add(skyDome);
  }

  private buildTerrainAndFog(map: MapDefinition): void {
    const cols = Math.floor(map.width / NAV_CELL_SIZE);
    const rows = Math.floor(map.height / NAV_CELL_SIZE);

    // 2x higher resolution smooth-shaded terrain with procedural soil diffuse, bump & roughness maps
    const tCols = cols * 2;
    const tRows = rows * 2;
    const geo = new THREE.PlaneGeometry(map.width, map.height, tCols, tRows);
    geo.rotateX(-Math.PI / 2);
    geo.translate(map.width / 2, 0, map.height / 2);

    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const colBasin = new THREE.Color(0x3f3c36);
    const colMid = new THREE.Color(0x5d5747);
    const colOlive = new THREE.Color(0x525744);
    const colHigh = new THREE.Color(0x7c705b);
    const colPath = new THREE.Color(0x6e604a);
    const colTrackRut = new THREE.Color(0x4f4435);
    const colBasePad = new THREE.Color(0x545961);
    const colAlloyVein = new THREE.Color(0x7a5634);
    const colNacarStain = new THREE.Color(0x413254);
    const colObsSkirt = new THREE.Color(0x46423d);
    const tmp = new THREE.Color();

    const laneZs =
      map.id === 'crossroads_4p' ? [44, 140, 236] : [34, 110, 186];

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const y = getTerrainHeight(x, z, map);
      pos.setY(i, y);

      const hNorm = clamp((y + 1.2) / 3.2, 0, 1);
      if (hNorm < 0.5) {
        tmp.lerpColors(colBasin, colMid, hNorm * 2);
      } else {
        tmp.lerpColors(colMid, colHigh, (hNorm - 0.5) * 2);
      }

      // Subtle organic olive-moss macro variation across mid elevations
      const macroNoise =
        Math.sin(x * 0.042 + z * 0.025) * 0.5 + Math.cos(x * 0.019 - z * 0.051) * 0.5;
      if (macroNoise > 0.15) {
        tmp.lerp(colOlive, clamp((macroNoise - 0.15) * 0.45, 0, 0.38));
      }

      // Dusty convoy roads along main lanes with darker twin wheel ruts
      let minLaneD = Infinity;
      for (const lz of laneZs) {
        const d = Math.abs(z - lz);
        if (d < minLaneD) minLaneD = d;
      }
      if (minLaneD < 12) {
        const tLane = 1 - minLaneD / 12;
        tmp.lerp(colPath, tLane * 0.52);
        const rutDist = Math.abs(minLaneD - 3.6);
        if (rutDist < 1.6) {
          tmp.lerp(colTrackRut, (1 - rutDist / 1.6) * 0.34);
        }
      }

      // Mineral / strategic ground tinting around resource sectors
      for (const sp of map.strategicPoints) {
        const d = Math.hypot(x - sp.pos.x, z - sp.pos.z);
        if (d < sp.radius * 1.45) {
          const tSp = 1 - d / (sp.radius * 1.45);
          if (sp.kind === 'nacar') tmp.lerp(colNacarStain, tSp * 0.58);
          else if (sp.kind === 'alloy') tmp.lerp(colAlloyVein, tSp * 0.48);
          else if (sp.kind === 'vp') tmp.lerp(colBasePad, tSp * 0.35);
        }
      }

      // Darkened scree skirt beneath major rock/cliff obstacles
      for (const obs of map.obstacles) {
        const d = Math.hypot(x - obs.pos.x, z - obs.pos.z);
        if (d < obs.radius * 1.45) {
          tmp.lerp(colObsSkirt, (1 - d / (obs.radius * 1.45)) * 0.52);
        }
      }

      // Compacted concrete staging pads around all HQs
      for (const hq of map.hqPositions) {
        const d = Math.hypot(x - hq.x, z - hq.z);
        if (d < 36) {
          tmp.lerp(colBasePad, (1 - d / 36) * 0.52);
        }
      }

      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    this.mapTextures.groundDiffuse.repeat.set(Math.round(map.width / 20), Math.round(map.height / 20));
    this.mapTextures.groundBump.repeat.set(Math.round(map.width / 20), Math.round(map.height / 20));
    this.mapTextures.groundRoughness.repeat.set(Math.round(map.width / 20), Math.round(map.height / 20));

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: this.mapTextures.groundDiffuse,
      bumpMap: this.mapTextures.groundBump,
      bumpScale: 0.42,
      roughnessMap: this.mapTextures.groundRoughness,
      roughness: 0.92,
      metalness: 0.05,
    });
    this.terrainMesh = new THREE.Mesh(geo, mat);
    this.terrainMesh.receiveShadow = true;
    this.mapGroup.add(this.terrainMesh);

    // Subtle concrete staging aprons directly beneath each HQ spawn
    const apronMat = new THREE.MeshStandardMaterial({
      map: this.mapTextures.concreteDiffuse,
      bumpMap: this.mapTextures.concreteBump,
      bumpScale: 0.16,
      color: 0x9aa1aa,
      roughness: 0.85,
      metalness: 0.12,
    });
    for (const hq of map.hqPositions) {
      const hy = getTerrainHeight(hq.x, hq.z, map);
      const apron = new THREE.Mesh(new THREE.CylinderGeometry(16, 17.5, 0.22, 8), apronMat);
      apron.position.set(hq.x, hy + 0.04, hq.z);
      apron.rotation.y = Math.PI / 8;
      apron.receiveShadow = true;
      this.mapGroup.add(apron);
    }

    // Extended canyon floor & dramatic outer rim cliff silhouettes framing the playable valley
    const skirtMat = new THREE.MeshStandardMaterial({
      color: 0x262930,
      roughness: 0.96,
      metalness: 0.02,
    });
    const skirt = new THREE.Mesh(
      new THREE.PlaneGeometry(map.width + 320, map.height + 320),
      skirtMat
    );
    skirt.rotation.x = -Math.PI / 2;
    skirt.position.set(map.width / 2, -2.0, map.height / 2);
    this.mapGroup.add(skirt);

    const rimMat = new THREE.MeshStandardMaterial({
      color: 0x3b3836,
      map: this.mapTextures.cliffDiffuse,
      bumpMap: this.mapTextures.cliffBump,
      bumpScale: 0.55,
      roughness: 0.94,
      flatShading: true,
    });
    const rimGeo = new THREE.CylinderGeometry(7, 16, 18, 7);
    const rimPlacements: Array<[number, number, number, number]> = [];
    for (let rx = -18; rx <= map.width + 18; rx += 34) {
      rimPlacements.push([rx, -20 - (Math.abs(rx) % 9), 1.0 + ((rx * 7) % 5) * 0.14, 0.8 + ((rx * 3) % 4) * 0.22]);
      rimPlacements.push([rx, map.height + 20 + (Math.abs(rx) % 9), 1.0 + ((rx * 5) % 5) * 0.14, 0.8 + ((rx * 11) % 4) * 0.22]);
    }
    for (let rz = 12; rz <= map.height - 12; rz += 34) {
      rimPlacements.push([-22 - (rz % 8), rz, 1.0 + ((rz * 7) % 5) * 0.14, 0.85 + ((rz * 3) % 4) * 0.2]);
      rimPlacements.push([map.width + 22 + (rz % 8), rz, 1.0 + ((rz * 5) % 5) * 0.14, 0.85 + ((rz * 11) % 4) * 0.2]);
    }
    const rimInst = new THREE.InstancedMesh(rimGeo, rimMat, rimPlacements.length);
    const dummy = new THREE.Object3D();
    rimPlacements.forEach(([px, pz, sXZ, sY], idx) => {
      dummy.position.set(px, 5.2 * sY, pz);
      dummy.rotation.set(0, idx * 1.13, 0);
      dummy.scale.set(sXZ * 1.3, sY, sXZ * 1.1);
      dummy.updateMatrix();
      rimInst.setMatrixAt(idx, dummy.matrix);
    });
    rimInst.instanceMatrix.needsUpdate = true;
    this.mapGroup.add(rimInst);

    // Fog of War overlay mesh matched to terrain elevation (cols x rows matches fog grid 1:1)
    this.fogData = new Uint8Array(cols * rows * 4);
    this.fogSmoothAlpha = new Float32Array(cols * rows);
    this.fogSmoothAlpha.fill(0.84);

    this.fogTexture = new THREE.DataTexture(
      this.fogData,
      cols,
      rows,
      THREE.RGBAFormat
    );
    this.fogTexture.magFilter = THREE.LinearFilter;
    this.fogTexture.minFilter = THREE.LinearFilter;
    this.fogTexture.flipY = true;
    this.fogTexture.needsUpdate = true;

    const fogGeo = new THREE.PlaneGeometry(map.width, map.height, cols, rows);
    fogGeo.rotateX(-Math.PI / 2);
    fogGeo.translate(map.width / 2, 0, map.height / 2);
    const fogPos = fogGeo.attributes.position;
    for (let i = 0; i < fogPos.count; i++) {
      const fx = fogPos.getX(i);
      const fz = fogPos.getZ(i);
      fogPos.setY(i, getTerrainHeight(fx, fz, map) + 0.3);
    }
    const fogMat = new THREE.MeshBasicMaterial({
      map: this.fogTexture,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    const fogMesh = new THREE.Mesh(fogGeo, fogMat);
    fogMesh.renderOrder = 5;
    this.mapGroup.add(fogMesh);
  }

  private buildObstaclesAndDecor(map: MapDefinition): void {
    const cliffMat = new THREE.MeshStandardMaterial({
      color: 0x827a71,
      map: this.mapTextures.cliffDiffuse,
      bumpMap: this.mapTextures.cliffBump,
      bumpScale: 0.65,
      roughness: 0.92,
      metalness: 0.04,
      flatShading: true,
    });
    const rockMat = new THREE.MeshStandardMaterial({
      color: 0x918474,
      map: this.mapTextures.cliffDiffuse,
      bumpMap: this.mapTextures.cliffBump,
      bumpScale: 0.48,
      roughness: 0.88,
      metalness: 0.06,
      flatShading: true,
    });
    const ruinMat = new THREE.MeshStandardMaterial({
      color: 0xaab1ba,
      map: this.mapTextures.concreteDiffuse,
      bumpMap: this.mapTextures.concreteBump,
      bumpScale: 0.35,
      roughness: 0.78,
      metalness: 0.16,
    });
    const darkSteelMat = new THREE.MeshStandardMaterial({
      color: 0x3a4048,
      roughness: 0.52,
      metalness: 0.58,
      flatShading: true,
    });
    const rustBeamMat = new THREE.MeshStandardMaterial({
      color: 0x6e472c,
      roughness: 0.72,
      metalness: 0.42,
      flatShading: true,
    });

    for (const obs of map.obstacles) {
      const y = getTerrainHeight(obs.pos.x, obs.pos.z, map);
      const group = new THREE.Group();
      group.position.set(obs.pos.x, y, obs.pos.z);
      const seedYaw = ((obs.pos.x * 0.17 + obs.pos.z * 0.23) % (Math.PI * 2));

      if (obs.kind === 'cliff') {
        // Multi-tiered jagged canyon mesa with sedimentary ledges & scree boulders
        const baseTier = new THREE.Mesh(
          new THREE.CylinderGeometry(obs.radius * 0.86, obs.radius * 1.06, obs.height * 0.42, 8),
          cliffMat
        );
        baseTier.position.y = obs.height * 0.2;
        baseTier.rotation.y = seedYaw;
        group.add(baseTier);

        const midTier = new THREE.Mesh(
          new THREE.CylinderGeometry(obs.radius * 0.62, obs.radius * 0.84, obs.height * 0.42, 7),
          cliffMat
        );
        midTier.position.set(obs.radius * 0.08, obs.height * 0.56, -obs.radius * 0.06);
        midTier.rotation.y = seedYaw + 0.5;
        group.add(midTier);

        const crown = new THREE.Mesh(
          new THREE.CylinderGeometry(obs.radius * 0.34, obs.radius * 0.58, obs.height * 0.28, 6),
          rockMat
        );
        crown.position.set(-obs.radius * 0.08, obs.height * 0.86, obs.radius * 0.08);
        crown.rotation.y = seedYaw + 1.1;
        group.add(crown);

        const capRock = new THREE.Mesh(
          new THREE.DodecahedronGeometry(obs.radius * 0.42, 0),
          rockMat
        );
        capRock.scale.set(1.15, 0.52, 0.95);
        capRock.position.set(obs.radius * 0.14, obs.height * 0.96, -obs.radius * 0.1);
        group.add(capRock);

        // Fallen scree boulders anchored around base perimeter
        for (let b = 0; b < 5; b++) {
          const ang = seedYaw + (b / 5) * Math.PI * 2 + 0.2;
          const bRad = obs.radius * (0.2 + (b % 2) * 0.07);
          const boulder = new THREE.Mesh(new THREE.DodecahedronGeometry(bRad, 0), rockMat);
          boulder.position.set(
            Math.cos(ang) * obs.radius * 0.92,
            bRad * 0.42,
            Math.sin(ang) * obs.radius * 0.92
          );
          boulder.scale.set(1.1, 0.65, 0.9);
          boulder.rotation.set(b * 0.4, ang, 0.2);
          group.add(boulder);
        }
      } else if (obs.kind === 'ruin') {
        // Battle-damaged brutalist Zenith fortification ruin with L-walls, exposed I-beams & masonry rubble
        const w = obs.radius * 1.48;
        const d = obs.radius * 1.32;
        const h = obs.height;
        group.rotation.y = seedYaw * 0.35;

        // Stepped concrete foundation plinth
        const plinth = new THREE.Mesh(new THREE.BoxGeometry(w * 1.18, 0.7, d * 1.18), cliffMat);
        plinth.position.y = 0.35;
        group.add(plinth);

        // Thick corner bastion tower (surviving tall section)
        const tower = new THREE.Mesh(new THREE.BoxGeometry(w * 0.56, h * 0.95, d * 0.58), ruinMat);
        tower.position.set(-w * 0.22, h * 0.48, -d * 0.2);
        group.add(tower);

        // Armored roof lip with broken gap
        const roofLip = new THREE.Mesh(new THREE.BoxGeometry(w * 0.62, 0.45, d * 0.64), darkSteelMat);
        roofLip.position.set(-w * 0.22, h * 0.96, -d * 0.2);
        group.add(roofLip);

        // Shattered flanking wall (stepped lower broken section)
        const wallA = new THREE.Mesh(new THREE.BoxGeometry(w * 0.55, h * 0.58, d * 0.24), ruinMat);
        wallA.position.set(w * 0.22, h * 0.29, -d * 0.34);
        group.add(wallA);

        const wallB = new THREE.Mesh(new THREE.BoxGeometry(w * 0.24, h * 0.46, d * 0.62), ruinMat);
        wallB.position.set(-w * 0.36, h * 0.23, d * 0.2);
        group.add(wallB);

        // Slanted exterior buttresses
        for (const bx of [-w * 0.48, 0.04]) {
          const buttress = new THREE.Mesh(new THREE.BoxGeometry(0.65, h * 0.62, 0.95), darkSteelMat);
          buttress.position.set(bx, h * 0.31, -d * 0.52);
          buttress.rotation.x = 0.2;
          group.add(buttress);
        }

        // Protruding rusty steel girders / rebar sticking out of destroyed wall tops
        for (let gIdx = 0; gIdx < 4; gIdx++) {
          const beam = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, 2.6 + (gIdx % 2) * 0.9), rustBeamMat);
          beam.position.set(w * (0.08 + gIdx * 0.11), h * (0.56 + (gIdx % 2) * 0.16), -d * 0.15 + gIdx * 0.35);
          beam.rotation.set(0.15 * (gIdx - 1), 0.25 * gIdx, 0.1);
          group.add(beam);
        }

        // Fallen concrete slab & rubble chunks inside courtyard
        const fallenSlab = new THREE.Mesh(new THREE.BoxGeometry(w * 0.52, 0.42, d * 0.48), ruinMat);
        fallenSlab.position.set(w * 0.2, 0.62, d * 0.18);
        fallenSlab.rotation.set(0.24, 0.3, -0.18);
        group.add(fallenSlab);

        for (let r = 0; r < 5; r++) {
          const ang = r * 1.3 + 0.5;
          const chunk = new THREE.Mesh(new THREE.DodecahedronGeometry(0.6 + (r % 3) * 0.25, 0), ruinMat);
          chunk.position.set(Math.cos(ang) * w * 0.48, 0.45, Math.sin(ang) * d * 0.48);
          chunk.scale.y = 0.62;
          group.add(chunk);
        }
      } else {
        // Clustered angular basalt rock outcrop (main spire + 3 companion crags)
        const mainRock = new THREE.Mesh(new THREE.DodecahedronGeometry(obs.radius * 0.92, 0), rockMat);
        mainRock.scale.set(1.0, obs.height / (obs.radius * 1.35), 0.92);
        mainRock.position.y = obs.height * 0.42;
        mainRock.rotation.set(0.18, seedYaw, 0.08);
        group.add(mainRock);

        for (let k = 0; k < 3; k++) {
          const ang = seedYaw + (k * Math.PI * 2) / 3 + 0.4;
          const subR = obs.radius * (0.48 + (k % 2) * 0.12);
          const sub = new THREE.Mesh(new THREE.DodecahedronGeometry(subR, 0), cliffMat);
          sub.position.set(
            Math.cos(ang) * obs.radius * 0.58,
            obs.height * (0.22 + (k % 2) * 0.1),
            Math.sin(ang) * obs.radius * 0.58
          );
          sub.scale.set(1.05, 0.72, 0.9);
          sub.rotation.set(0.25, ang, 0.15);
          group.add(sub);
        }
      }

      group.traverse((c) => {
        if (c instanceof THREE.Mesh) {
          c.castShadow = true;
          c.receiveShadow = true;
        }
      });
      this.mapGroup.add(group);
    }

    // High-performance instanced environmental scatter (boulders, hardy Zenith scrub, rusted battlefield scrap)
    const isClearForDecor = (px: number, pz: number, minPad = 14): boolean => {
      for (const hq of map.hqPositions) {
        if (Math.hypot(px - hq.x, pz - hq.z) < 28) return false;
      }
      for (const sp of map.strategicPoints) {
        if (Math.hypot(px - sp.pos.x, pz - sp.pos.z) < sp.radius + 3.5) return false;
      }
      for (const obs of map.obstacles) {
        if (Math.hypot(px - obs.pos.x, pz - obs.pos.z) < obs.radius + 2.2) return false;
      }
      return px > minPad && px < map.width - minPad && pz > minPad && pz < map.height - minPad;
    };

    const dummy = new THREE.Object3D();

    // 1) 140 scattered field rocks & scree stones (1 draw call)
    const rockGeo = new THREE.DodecahedronGeometry(0.65, 0);
    const rockScatterMat = new THREE.MeshStandardMaterial({
      color: 0x676056,
      roughness: 0.92,
      flatShading: true,
    });
    const rockCoords: Array<[number, number, number, number]> = [];
    for (let i = 0; i < 240 && rockCoords.length < 140; i++) {
      const px = 16 + ((i * 73 + (i % 7) * 19) % (map.width - 32));
      const pz = 14 + ((i * 97 + (i % 5) * 23) % (map.height - 28));
      if (!isClearForDecor(px, pz)) continue;
      rockCoords.push([px, pz, 0.55 + (i % 4) * 0.34, i * 0.9]);
    }
    const rockInst = new THREE.InstancedMesh(rockGeo, rockScatterMat, rockCoords.length);
    rockInst.receiveShadow = true;
    rockCoords.forEach(([px, pz, sc, rot], idx) => {
      const py = getTerrainHeight(px, pz, map);
      dummy.position.set(px, py + sc * 0.18, pz);
      dummy.rotation.set(rot * 0.3, rot, rot * 0.2);
      dummy.scale.set(sc * 1.15, sc * 0.52, sc * 0.95);
      dummy.updateMatrix();
      rockInst.setMatrixAt(idx, dummy.matrix);
    });
    rockInst.instanceMatrix.needsUpdate = true;
    this.mapGroup.add(rockInst);

    // 2) 210 hardy alien tundra scrub tufts clustered near rocks & ridges (1 draw call)
    const bushGeo = new THREE.ConeGeometry(0.55, 0.95, 5);
    const bushMat = new THREE.MeshStandardMaterial({
      color: 0x4b573b,
      roughness: 0.94,
      flatShading: true,
    });
    const bushCoords: Array<[number, number, number, number]> = [];
    const laneZs = map.id === 'crossroads_4p' ? [44, 140, 236] : [34, 110, 186];
    for (let i = 0; i < 420 && bushCoords.length < 210; i++) {
      const px = 14 + ((i * 61 + (i % 11) * 17) % (map.width - 28));
      const pz = 12 + ((i * 89 + (i % 9) * 13) % (map.height - 24));
      if (!isClearForDecor(px, pz)) continue;
      if (Math.min(...laneZs.map((lz) => Math.abs(pz - lz))) < 7.5) continue;
      bushCoords.push([px, pz, 0.65 + (i % 4) * 0.28, i * 1.27]);
    }
    const bushInst = new THREE.InstancedMesh(bushGeo, bushMat, bushCoords.length);
    bushInst.receiveShadow = true;
    bushCoords.forEach(([px, pz, sc, rot], idx) => {
      const py = getTerrainHeight(px, pz, map);
      dummy.position.set(px, py + sc * 0.32, pz);
      dummy.rotation.set(0.15, rot, -0.1);
      dummy.scale.set(sc * 1.2, sc * 0.85, sc * 1.1);
      dummy.updateMatrix();
      bushInst.setMatrixAt(idx, dummy.matrix);
    });
    bushInst.instanceMatrix.needsUpdate = true;
    this.mapGroup.add(bushInst);

    // 3) 45 weathered battlefield steel girders/debris scattered across no-man's-land (1 draw call)
    const scrapGeo = new THREE.BoxGeometry(0.28, 0.22, 2.2);
    const scrapCoords: Array<[number, number, number]> = [];
    for (let i = 0; i < 120 && scrapCoords.length < 45; i++) {
      const px = 68 + ((i * 53 + (i % 5) * 29) % (map.width - 136));
      const pz = 18 + ((i * 79 + (i % 7) * 17) % (map.height - 36));
      if (!isClearForDecor(px, pz)) continue;
      scrapCoords.push([px, pz, i * 0.83]);
    }
    const scrapInst = new THREE.InstancedMesh(scrapGeo, rustBeamMat, scrapCoords.length);
    scrapInst.receiveShadow = true;
    scrapCoords.forEach(([px, pz, rot], idx) => {
      const py = getTerrainHeight(px, pz, map);
      dummy.position.set(px, py + 0.14, pz);
      dummy.rotation.set(0.08, rot, 0.18);
      dummy.scale.set(1, 1, 0.85 + (idx % 3) * 0.3);
      dummy.updateMatrix();
      scrapInst.setMatrixAt(idx, dummy.matrix);
    });
    scrapInst.instanceMatrix.needsUpdate = true;
    this.mapGroup.add(scrapInst);
  }

  private buildCoverProps(map: MapDefinition): void {
    const sandbagMat = new THREE.MeshStandardMaterial({
      color: 0xbda987,
      map: this.mapTextures.sandbagDiffuse,
      bumpMap: this.mapTextures.sandbagBump,
      bumpScale: 0.24,
      roughness: 0.94,
    });
    const stakeMat = new THREE.MeshStandardMaterial({
      color: 0x4d3b2b,
      roughness: 0.92,
      flatShading: true,
    });
    const steelWallMat = new THREE.MeshStandardMaterial({
      color: 0xb8c2cc,
      map: this.mapTextures.hazardMetalDiffuse,
      bumpMap: this.mapTextures.concreteBump,
      bumpScale: 0.22,
      roughness: 0.5,
      metalness: 0.45,
    });
    const darkTrimMat = new THREE.MeshStandardMaterial({
      color: 0x353c45,
      roughness: 0.52,
      metalness: 0.5,
      flatShading: true,
    });
    const concreteMat = new THREE.MeshStandardMaterial({
      color: 0x9ea3a8,
      map: this.mapTextures.concreteDiffuse,
      bumpMap: this.mapTextures.concreteBump,
      bumpScale: 0.3,
      roughness: 0.88,
    });
    const craterRimMat = new THREE.MeshStandardMaterial({
      color: 0x564b3f,
      bumpMap: this.mapTextures.groundBump,
      bumpScale: 0.35,
      roughness: 0.96,
      flatShading: true,
    });
    const scorchMat = new THREE.MeshBasicMaterial({
      color: 0x1d1916,
      transparent: true,
      opacity: 0.86,
      depthWrite: false,
    });

    for (const wall of map.coverWalls) {
      const midX = (wall.a.x + wall.b.x) * 0.5;
      const midZ = (wall.a.z + wall.b.z) * 0.5;
      const len = Math.hypot(wall.b.x - wall.a.x, wall.b.z - wall.a.z);
      const yaw = Math.atan2(wall.b.x - wall.a.x, wall.b.z - wall.a.z);
      const y = getTerrainHeight(midX, midZ, map);

      const g = new THREE.Group();
      g.position.set(midX, y, midZ);
      g.rotation.y = yaw;

      if (wall.kind === 'sandbags') {
        // Low earth mound beneath the sandbags so they feel dug into the ground
        const mound = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.22, len + 0.4), craterRimMat);
        mound.position.y = 0.08;
        g.add(mound);

        const bagCount = Math.max(4, Math.floor(len / 1.48));
        const bagGeo = new THREE.CapsuleGeometry(0.32, 0.78, 4, 7);
        bagGeo.rotateX(Math.PI / 2);
        for (let row = 0; row < 3; row++) {
          const rowBags = row === 2 ? Math.max(3, bagCount - 1) : bagCount;
          for (let i = 0; i < rowBags; i++) {
            const zPos = -len / 2 + ((i + 0.5) / rowBags) * len;
            const bag = new THREE.Mesh(bagGeo, sandbagMat);
            bag.scale.set(1.22 - row * 0.1, 0.76, 1.0);
            bag.position.set(row === 1 ? 0.08 : -0.05, 0.24 + row * 0.38, zPos);
            bag.rotation.y = ((i + row) % 2 === 0 ? 1 : -1) * 0.06;
            g.add(bag);
          }
        }
        // Wooden retaining stakes along the ends & center
        for (const sz of [-len * 0.48, 0, len * 0.48]) {
          const stake = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 1.38, 5), stakeMat);
          stake.position.set(0.42, 0.66, sz);
          stake.rotation.z = -0.14;
          g.add(stake);
        }
      } else if (wall.kind === 'barricade') {
        // Armored riveted barricade with angled deflection shield, hazard band & rear struts
        const footing = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.24, len + 0.3), concreteMat);
        footing.position.y = 0.12;
        g.add(footing);

        const plate = new THREE.Mesh(new THREE.BoxGeometry(0.55, wall.height, len), steelWallMat);
        plate.position.set(0, wall.height * 0.52, 0);
        plate.rotation.z = 0.1;
        g.add(plate);

        const cap = new THREE.Mesh(new THREE.BoxGeometry(0.74, 0.2, len + 0.14), darkTrimMat);
        cap.position.set(-0.06, wall.height + 0.04, 0);
        g.add(cap);

        const struts = Math.max(3, Math.floor(len / 2.8));
        for (let i = 0; i < struts; i++) {
          const zPos = -len / 2 + ((i + 0.5) / struts) * len;
          const strutA = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.26, 0.34), darkTrimMat);
          strutA.position.set(0, 0.34, zPos);
          g.add(strutA);
          const brace = new THREE.Mesh(new THREE.BoxGeometry(0.24, wall.height * 0.9, 0.26), darkTrimMat);
          brace.position.set(0.42, wall.height * 0.45, zPos);
          brace.rotation.z = 0.42;
          g.add(brace);
        }
      } else {
        // Weathered reinforced concrete trench parapet with ribs & firing step
        const step = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.35, len), craterRimMat);
        step.position.y = 0.17;
        g.add(step);

        const wallMesh = new THREE.Mesh(new THREE.BoxGeometry(0.88, wall.height, len), concreteMat);
        wallMesh.position.y = wall.height * 0.5;
        g.add(wallMesh);

        const topBevel = new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.22, len + 0.1), darkTrimMat);
        topBevel.position.y = wall.height;
        g.add(topBevel);

        const ribCount = Math.max(3, Math.floor(len / 3.2));
        for (let i = 0; i < ribCount; i++) {
          const zPos = -len / 2 + ((i + 0.5) / ribCount) * len;
          const rib = new THREE.Mesh(new THREE.BoxGeometry(1.18, wall.height * 0.9, 0.32), concreteMat);
          rib.position.set(0, wall.height * 0.45, zPos);
          g.add(rib);
        }
      }

      g.traverse((c) => {
        if (c instanceof THREE.Mesh) {
          c.castShadow = true;
          c.receiveShadow = true;
        }
      });
      this.mapGroup.add(g);
    }

    for (const crater of map.coverCraters) {
      const y = getTerrainHeight(crater.pos.x, crater.pos.z, map);
      const g = new THREE.Group();
      g.position.set(crater.pos.x, y, crater.pos.z);

      const floor = new THREE.Mesh(new THREE.CircleGeometry(crater.radius * 0.92, 16), scorchMat);
      floor.rotation.x = -Math.PI / 2;
      floor.position.y = 0.08;
      g.add(floor);

      const berm = new THREE.Mesh(
        new THREE.TorusGeometry(crater.radius * 0.92, 0.48, 6, 14),
        craterRimMat
      );
      berm.rotation.x = Math.PI / 2;
      berm.scale.z = 0.58;
      berm.position.y = 0.22;
      berm.castShadow = true;
      berm.receiveShadow = true;
      g.add(berm);

      // Broken dirt clods & masonry around rim
      const chunkCount = crater.kind === 'rubble' ? 6 : 3;
      for (let i = 0; i < chunkCount; i++) {
        const ang = (i / chunkCount) * Math.PI * 2 + 0.4;
        const chunk = new THREE.Mesh(
          new THREE.DodecahedronGeometry(crater.kind === 'rubble' ? 0.55 : 0.36, 0),
          crater.kind === 'rubble' ? concreteMat : craterRimMat
        );
        chunk.position.set(
          Math.cos(ang) * crater.radius * 0.82,
          0.32,
          Math.sin(ang) * crater.radius * 0.82
        );
        chunk.scale.set(1.1, 0.62, 0.9);
        chunk.castShadow = true;
        chunk.receiveShadow = true;
        g.add(chunk);
      }

      this.mapGroup.add(g);
    }
  }

  private buildStrategicPoints(map: MapDefinition): void {
    const padMat = new THREE.MeshStandardMaterial({
      color: 0x9aa2ab,
      map: this.mapTextures.concreteDiffuse,
      bumpMap: this.mapTextures.concreteBump,
      bumpScale: 0.25,
      roughness: 0.82,
      metalness: 0.14,
    });
    const pillarMat = new THREE.MeshStandardMaterial({
      color: 0x626c78,
      metalness: 0.45,
      roughness: 0.44,
      flatShading: true,
    });
    const darkMetalMat = new THREE.MeshStandardMaterial({
      color: 0x2d333b,
      metalness: 0.52,
      roughness: 0.46,
      flatShading: true,
    });

    for (const sp of map.strategicPoints) {
      const y = getTerrainHeight(sp.pos.x, sp.pos.z, map);
      const g = new THREE.Group();
      g.position.set(sp.pos.x, y, sp.pos.z);

      const neutralColor =
        sp.kind === 'vp'
          ? 0xdce4f0
          : sp.kind === 'req'
            ? 0x45d3ff
            : sp.kind === 'alloy'
              ? 0xf5a638
              : 0xb05cff; // Iridescent Nácar Negro crystal!

      // Reinforced octagonal command pad
      const pad = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 3.85, 0.36, 8), padMat);
      pad.position.y = 0.18;
      g.add(pad);

      const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(1.25, 1.8, 0.85, 8), darkMetalMat);
      pedestal.position.y = 0.72;
      g.add(pedestal);

      // Armored relay mast with cross-bracing & collar
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.28, 5.4, 8), pillarMat);
      pole.position.y = 3.4;
      g.add(pole);

      const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.56, 0.68, 0.45, 6), darkMetalMat);
      collar.position.y = 4.6;
      g.add(collar);

      // Unique lore props around each resource point base!
      if (sp.kind === 'vp') {
        for (let i = 0; i < 4; i++) {
          const ang = (i * Math.PI) / 2 + Math.PI / 4;
          const fin = new THREE.Mesh(new THREE.BoxGeometry(0.28, 2.2, 1.15), darkMetalMat);
          fin.position.set(Math.cos(ang) * 1.35, 1.45, Math.sin(ang) * 1.35);
          fin.rotation.y = -ang + Math.PI / 2;
          g.add(fin);
        }
      } else if (sp.kind === 'req') {
        // Field supply depot crates & comms terminal
        const crateMat = new THREE.MeshStandardMaterial({
          color: 0x5c6f7a,
          roughness: 0.75,
          metalness: 0.2,
          flatShading: true,
        });
        for (let i = 0; i < 3; i++) {
          const ang = (i * Math.PI * 2) / 3 + 0.4;
          const crate = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.85, 0.9), crateMat);
          crate.position.set(Math.cos(ang) * 2.35, 0.76, Math.sin(ang) * 2.35);
          crate.rotation.y = ang;
          g.add(crate);
        }
      } else if (sp.kind === 'nacar') {
        // Cracked dark obsidian vent with erupting iridescent Nácar Negro crystal cluster
        const vent = new THREE.Mesh(
          new THREE.CylinderGeometry(2.6, 3.1, 0.45, 7),
          new THREE.MeshStandardMaterial({ color: 0x20192b, roughness: 0.65, metalness: 0.35, flatShading: true })
        );
        vent.position.y = 0.24;
        g.add(vent);

        const crystalMat = new THREE.MeshStandardMaterial({
          color: 0x9b4dff,
          emissive: 0x4f18a8,
          emissiveIntensity: 0.85,
          roughness: 0.24,
          metalness: 0.45,
          flatShading: true,
        });
        for (let i = 0; i < 6; i++) {
          const ang = (i * Math.PI) / 3 + 0.25;
          const h = 1.9 + (i % 3) * 0.75;
          const shard = new THREE.Mesh(new THREE.ConeGeometry(0.48, h, 5), crystalMat);
          shard.position.set(Math.cos(ang) * 2.25, h * 0.46 + 0.15, Math.sin(ang) * 2.25);
          shard.rotation.set(Math.sin(ang) * 0.22, ang, -Math.cos(ang) * 0.22);
          g.add(shard);
        }
      } else if (sp.kind === 'alloy') {
        const oreMat = new THREE.MeshStandardMaterial({
          color: 0xe0912b,
          emissive: 0x5c3006,
          emissiveIntensity: 0.45,
          roughness: 0.38,
          metalness: 0.58,
          flatShading: true,
        });
        for (let i = 0; i < 4; i++) {
          const ang = (i * Math.PI) / 2 + 0.3;
          const outcrop = new THREE.Mesh(new THREE.DodecahedronGeometry(0.72 + (i % 2) * 0.2, 0), oreMat);
          outcrop.position.set(Math.cos(ang) * 2.3, 0.65, Math.sin(ang) * 2.3);
          outcrop.scale.set(1.1, 0.82, 0.9);
          g.add(outcrop);
        }
      }

      const flagMat = new THREE.MeshStandardMaterial({
        color: neutralColor,
        emissive: neutralColor,
        emissiveIntensity: 0.35,
        roughness: 0.32,
        metalness: 0.35,
        flatShading: true,
      });
      const beacon = new THREE.Mesh(
        sp.kind === 'vp'
          ? new THREE.OctahedronGeometry(0.95, 0)
          : new THREE.DodecahedronGeometry(0.76, 0),
        flagMat
      );
      beacon.position.y = 6.35;
      g.add(beacon);

      const ringMat = new THREE.MeshBasicMaterial({
        color: neutralColor,
        transparent: true,
        opacity: 0.65,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const outerRing = new THREE.Mesh(
        new THREE.RingGeometry(sp.radius - 0.38, sp.radius, 36),
        ringMat
      );
      outerRing.rotation.x = -Math.PI / 2;
      outerRing.position.y = 0.28;
      g.add(outerRing);

      const progressRing = new THREE.Mesh(
        new THREE.RingGeometry(2.0, 2.65, 24),
        new THREE.MeshBasicMaterial({
          color: 0xffffff,
          transparent: true,
          opacity: 0.75,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      progressRing.rotation.x = -Math.PI / 2;
      progressRing.position.y = 0.3;
      g.add(progressRing);

      g.traverse((c) => {
        if (c instanceof THREE.Mesh && c !== outerRing && c !== progressRing) {
          c.castShadow = true;
          c.receiveShadow = true;
        }
      });

      this.mapGroup.add(g);
      this.spVisuals.set(sp.id, { group: g, ringMat, flagMat, beacon, progressRing, neutralColor });

      const badge = document.createElement('div');
      badge.className = `world-sp-badge kind-${sp.kind}`;
      const prefix =
        sp.kind === 'vp' ? '★ ' : sp.kind === 'req' ? '⚡ ' : sp.kind === 'alloy' ? '⛭ ' : '◆ ';
      badge.innerHTML = `<span class="sp-letter">${prefix}${sp.id}</span><div class="sp-cap-bar"><div class="sp-cap-fill"></div></div>`;
      this.overlayRoot.appendChild(badge);
      this.spBadges.set(sp.id, badge);
    }
  }

  private buildPreviewHelpers(): void {
    this.previewRangeRing = new THREE.Mesh(
      new THREE.RingGeometry(0.97, 1.0, 48),
      new THREE.MeshBasicMaterial({
        color: 0x62d0ff,
        transparent: true,
        opacity: 0.45,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    this.previewRangeRing.rotation.x = -Math.PI / 2;

    this.previewAoeRing = new THREE.Mesh(
      new THREE.RingGeometry(0.84, 1.0, 36),
      new THREE.MeshBasicMaterial({
        color: 0xffb347,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    this.previewAoeRing.rotation.x = -Math.PI / 2;

    const lineGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(),
      new THREE.Vector3(),
    ]);
    this.previewLine = new THREE.Line(
      lineGeo,
      new THREE.LineDashedMaterial({ color: 0xffaa33, dashSize: 1.5, gapSize: 1.0 })
    );

    // Rectangular CAS strafe corridor preview (unit 1x1 plane + border + 3 flight direction chevrons)
    this.previewCasRect = new THREE.Group();
    const casFill = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        color: 0xff4550,
        transparent: true,
        opacity: 0.22,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    casFill.rotation.x = -Math.PI / 2;

    const casBorderPts = [
      new THREE.Vector3(-0.5, 0.04, -0.5),
      new THREE.Vector3(0.5, 0.04, -0.5),
      new THREE.Vector3(0.5, 0.04, 0.5),
      new THREE.Vector3(-0.5, 0.04, 0.5),
      new THREE.Vector3(-0.5, 0.04, -0.5),
    ];
    const casBorder = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(casBorderPts),
      new THREE.LineBasicMaterial({ color: 0xff6b72, transparent: true, opacity: 0.92 })
    );

    const casChevrons = new THREE.Group();
    const chevMat = new THREE.MeshBasicMaterial({
      color: 0xffb35c,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const chevShape = new THREE.Shape();
    chevShape.moveTo(0, 0.07);
    chevShape.lineTo(-0.34, -0.02);
    chevShape.lineTo(-0.22, -0.02);
    chevShape.lineTo(0, 0.042);
    chevShape.lineTo(0.22, -0.02);
    chevShape.lineTo(0.34, -0.02);
    chevShape.closePath();
    const chevGeo = new THREE.ShapeGeometry(chevShape);
    chevGeo.rotateX(Math.PI / 2); // +Y maps to +Z (flight direction)
    for (const cz of [-0.3, 0.0, 0.3]) {
      const ch = new THREE.Mesh(chevGeo, chevMat);
      ch.position.set(0, 0.06, cz);
      casChevrons.add(ch);
    }

    this.previewCasRect.add(casFill, casBorder, casChevrons);
    this.previewCasRect.visible = false;

    this.previewGroup.add(this.previewRangeRing, this.previewAoeRing, this.previewLine, this.previewCasRect);
    this.previewGroup.visible = false;
    this.scene.add(this.previewGroup);

    // Building & barbed-wire placement preview ghost
    this.placementCircle = new THREE.Mesh(
      new THREE.CircleGeometry(1, 32),
      new THREE.MeshBasicMaterial({
        color: 0x4cd97b,
        transparent: true,
        opacity: 0.25,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    this.placementCircle.rotation.x = -Math.PI / 2;

    this.placementRing = new THREE.Mesh(
      new THREE.RingGeometry(0.92, 1.0, 32),
      new THREE.MeshBasicMaterial({
        color: 0x4cd97b,
        transparent: true,
        opacity: 0.88,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    this.placementRing.rotation.x = -Math.PI / 2;

    this.placementWireBar = new THREE.Mesh(
      new THREE.BoxGeometry(ECONOMY_CONFIG.wireLength, 1.1, 1.15),
      new THREE.MeshBasicMaterial({
        color: 0x4cd97b,
        transparent: true,
        opacity: 0.52,
        depthWrite: false,
      })
    );

    this.placementCone = this.createFiringConeGroup(1, Math.PI / 4, 0x4cd97b, 0x7effa8, 0.22);
    this.placementCone.visible = false;

    this.placementArrow = new THREE.Group();
    const arrowTipGroup = new THREE.Group();
    const tipMat = new THREE.MeshBasicMaterial({
      color: 0x4cd97b,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const tipShape = new THREE.Shape();
    tipShape.moveTo(0, 1.45);
    tipShape.lineTo(-0.95, -0.35);
    tipShape.lineTo(0.95, -0.35);
    tipShape.closePath();
    const tipGeo = new THREE.ShapeGeometry(tipShape);
    tipGeo.rotateX(Math.PI / 2); // +Y in shape maps to +Z in world (+facing)
    const tipMesh = new THREE.Mesh(tipGeo, tipMat);
    const stemMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.42, 1.35),
      tipMat
    );
    stemMesh.rotation.x = -Math.PI / 2;
    stemMesh.position.z = -0.9;
    arrowTipGroup.add(tipMesh, stemMesh);
    this.placementArrow.add(arrowTipGroup);
    this.placementArrow.userData.tipGroup = arrowTipGroup;
    this.placementArrow.userData.mat = tipMat;
    this.placementArrow.visible = false;

    this.placementGroup.add(
      this.placementCircle,
      this.placementRing,
      this.placementWireBar,
      this.placementCone,
      this.placementArrow
    );
    this.placementGroup.visible = false;
    this.scene.add(this.placementGroup);

    // CoH directional cover preview dots (up to 10 for Propaganda Vesp Levas!)
    for (let i = 0; i < 10; i++) {
      const dot = new THREE.Mesh(
        new THREE.CircleGeometry(0.44, 12),
        new THREE.MeshBasicMaterial({
          color: 0x4cd97b,
          transparent: true,
          opacity: 0.85,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      dot.rotation.x = -Math.PI / 2;
      this.coverPreviewGroup.add(dot);
      this.coverDots.push(dot);
    }
    this.coverPreviewGroup.visible = false;
    this.scene.add(this.coverPreviewGroup);

    // Production Building Rally flag marker
    this.rallyMarker = new THREE.Mesh(
      new THREE.ConeGeometry(0.65, 1.9, 5),
      new THREE.MeshBasicMaterial({ color: 0x4fb3ff, transparent: true, opacity: 0.8 })
    );
    this.rallyMarker.rotation.x = Math.PI;
    this.rallyMarker.visible = false;
    this.scene.add(this.rallyMarker);
  }

  resetForMatch(sim: GameSimulation): void {
    if (this.currentMap.id !== sim.map.id) {
      this.rebuildMapGeometry(sim.map);
    }

    // Clear old buildings
    for (const [, vis] of this.buildingVisuals) {
      this.scene.remove(vis.group);
    }
    this.buildingVisuals.clear();
    for (const [, badge] of this.buildingBadges) {
      badge.remove();
    }
    this.buildingBadges.clear();

    // Clear old wires
    for (const [, mesh] of this.wireVisuals) {
      this.scene.remove(mesh);
    }
    this.wireVisuals.clear();

    // Clear old squads
    for (const [, vis] of this.squadVisuals) {
      this.scene.remove(vis.group);
    }
    this.squadVisuals.clear();
    for (const [, badge] of this.squadBadges) {
      badge.remove();
    }
    this.squadBadges.clear();

    // Clear old air units
    for (const [, av] of this.airVisuals) {
      this.scene.remove(av.group);
      this.scene.remove(av.shadow);
    }
    this.airVisuals.clear();

    // Clear old downed units
    for (const [, dv] of this.downedVisuals) {
      this.scene.remove(dv.group);
      dv.badge.remove();
    }
    this.downedVisuals.clear();

    // Clear old tunnels
    for (const [, tv] of this.tunnelVisuals) {
      this.scene.remove(tv.entry, tv.exit, tv.linkLine);
    }
    this.tunnelVisuals.clear();

    this.lastSyncedSim = sim;
    this.fogSmoothAlpha.fill(0.84);

    // Focus camera near local player's starting base + build area
    const me = sim.localPlayerId;
    const hq = sim.getHQ(me);
    const fwd = sim.getForwardDirFromHq(me);
    this.camTarget.set(
      (hq?.pos.x ?? sim.map.width * 0.5) + fwd.x * 18,
      0,
      (hq?.pos.z ?? sim.map.height * 0.5) + fwd.z * 18
    );
    this.camDistance = 58;
    this.camYaw = 0;
    this.updateCameraTransform();
  }

  resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  updateCameraTransform(): void {
    this.camTarget.x = clamp(this.camTarget.x, 12, this.currentMap.width - 12);
    this.camTarget.z = clamp(this.camTarget.z, 12, this.currentMap.height - 12);
    this.camDistance = clamp(this.camDistance, 24, 130);

    const horiz = Math.cos(this.camPitch) * this.camDistance;
    const vert = Math.sin(this.camPitch) * this.camDistance;
    this.camera.position.set(
      this.camTarget.x + Math.sin(this.camYaw) * horiz,
      vert,
      this.camTarget.z + Math.cos(this.camYaw) * horiz
    );
    this.camera.lookAt(this.camTarget.x, 0.5, this.camTarget.z);

    // Move directional sun shadow frustum with camera target for sharp shadows across 360x220!
    if (this.sunLight) {
      this.sunLight.position.set(this.camTarget.x + 65, 95, this.camTarget.z + 35);
      this.sunLight.target.position.set(this.camTarget.x, 0, this.camTarget.z);
      this.sunLight.target.updateMatrixWorld();
    }
  }

  screenToWorld(clientX: number, clientY: number): Vec2 | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    const hit = new THREE.Vector3();
    if (this.raycaster.ray.intersectPlane(this.groundPlane, hit)) {
      return { x: hit.x, z: hit.z };
    }
    return null;
  }

  worldToScreen(pos: Vec2, yOffset = 2.5): { x: number; y: number; visible: boolean } {
    const y = getTerrainHeight(pos.x, pos.z, this.currentMap) + yOffset;
    const v = new THREE.Vector3(pos.x, y, pos.z).project(this.camera);
    const visible = v.z >= -1 && v.z <= 1;
    return {
      x: (v.x * 0.5 + 0.5) * window.innerWidth,
      y: (-v.y * 0.5 + 0.5) * window.innerHeight,
      visible,
    };
  }

  render(
    sim: GameSimulation,
    dt: number,
    selectedSquadIds: Set<number>,
    selectedBuildingId: number | null,
    abilityPreview: AbilityPreviewState | null,
    placementPreview: PlacementPreviewState | null,
    coverPreview: CoverPreviewState | null,
    squadGroupMap: Map<number, number>
  ): void {
    this.lastSyncedSim = sim;
    const me = sim.localPlayerId;
    this.updateFogTexture(sim, dt, me);
    this.syncStrategicPoints(sim, dt, me);
    this.syncBuildings(sim, dt, selectedBuildingId, me);
    this.syncWires(sim, me);
    this.syncTunnels(sim, me);
    this.syncSquads(sim, dt, selectedSquadIds, squadGroupMap, me);
    this.syncAirUnits(sim, dt, me);
    this.syncDownedUnits(sim, dt, me);
    this.syncAbilityPreview(abilityPreview);
    this.syncPlacementPreview(placementPreview);
    this.syncCoverPreview(coverPreview);

    this.vfx.syncState(
      dt,
      sim.hazards,
      sim.pendingStrikes,
      sim.projectiles,
      sim.fog.seismicPings,
      me,
      (t) => sim.isAllied(me, t),
      (pos) => sim.fog.isPosVisible(me, pos),
      this.currentMap
    );

    this.renderer.render(this.scene, this.camera);
  }

  private updateFogTexture(sim: GameSimulation, dt: number, me: number): void {
    const grid = sim.fog.grids[me];
    const smoothSpeed = Math.min(1, dt * 8.0);

    for (let i = 0; i < grid.length; i++) {
      const state = grid[i];
      const targetAlpha =
        state === FOG_VISIBLE ? 0.0 : state === FOG_EXPLORED ? 0.46 : 0.84;
      const alpha = this.fogSmoothAlpha[i] + (targetAlpha - this.fogSmoothAlpha[i]) * smoothSpeed;
      this.fogSmoothAlpha[i] = alpha;

      const idx = i * 4;
      this.fogData[idx] = 11;
      this.fogData[idx + 1] = 15;
      this.fogData[idx + 2] = 22;
      this.fogData[idx + 3] = Math.round(alpha * 255);
    }
    this.fogTexture.needsUpdate = true;
  }

  private syncStrategicPoints(sim: GameSimulation, dt: number, me: import('../sim/types').TeamId): void {
    for (const sp of sim.strategicPoints) {
      const vis = this.spVisuals.get(sp.id);
      if (!vis) continue;

      vis.beacon.rotation.y += dt * 1.4;
      const color = sp.contested
        ? 0xffcf48
        : sp.owner !== null
          ? sim.getPlayerColorHex(sp.owner)
          : vis.neutralColor;

      vis.ringMat.color.setHex(color);
      vis.flagMat.color.setHex(color);
      vis.flagMat.emissive.setHex(color);
      vis.flagMat.emissiveIntensity = 0.35;

      const progScale = 0.35 + sp.captureProgress * 0.95;
      vis.progressRing.scale.set(progScale, progScale, 1);
      (vis.progressRing.material as THREE.MeshBasicMaterial).color.setHex(
        sp.capturingTeam !== null ? sim.getPlayerColorHex(sp.capturingTeam) : 0xffffff
      );

      const badge = this.spBadges.get(sp.id);
      if (badge) {
        const scr = this.worldToScreen(sp.pos, 7.1);
        if (scr.visible) {
          badge.style.display = 'flex';
          badge.style.transform = `translate(-50%, -50%) translate(${scr.x}px, ${scr.y}px)`;
          const isAllyOwner = sp.owner !== null && sim.isAllied(sp.owner, me);
          badge.dataset.owner = sp.contested
            ? 'contested'
            : sp.owner === null
              ? 'neutral'
              : isAllyOwner
                ? 'ally'
                : 'enemy';
          if (sp.contested) {
            badge.style.borderColor = '#f2be47';
            badge.style.color = '#f2be47';
          } else if (sp.owner !== null) {
            const cCss = sim.getPlayerColorCss(sp.owner);
            badge.style.borderColor = cCss;
            badge.style.color = cCss;
          } else {
            badge.style.borderColor = '';
            badge.style.color = '';
          }
          const fill = badge.querySelector('.sp-cap-fill') as HTMLElement;
          if (fill) {
            fill.style.width = `${Math.round(sp.captureProgress * 100)}%`;
            fill.style.background =
              sp.capturingTeam !== null ? sim.getPlayerColorCss(sp.capturingTeam) : '#cbd4e0';
          }
        } else {
          badge.style.display = 'none';
        }
      }
    }
  }

  private syncBuildings(
    sim: GameSimulation,
    dt: number,
    selectedBuildingId: number | null,
    me: import('../sim/types').TeamId
  ): void {
    const aliveIds = new Set<number>();
    let selectedProdBldg: BuildingState | null = null;

    for (const b of sim.buildings) {
      if (b.hp <= 0) continue;
      aliveIds.add(b.id);
      const colHex = sim.getPlayerColorHex(b.team);
      const colCss = sim.getPlayerColorCss(b.team);
      const isMine = b.team === me;
      const isAllied = sim.isAllied(b.team, me);

      let vis = this.buildingVisuals.get(b.id);
      if (!vis) {
        const group = new THREE.Group();
        const mesh = this.assets.createBuildingMesh(b.faction, b.kind, colHex);
        const y = getTerrainHeight(b.pos.x, b.pos.z, this.currentMap);
        group.position.set(b.pos.x, y, b.pos.z);

        const selRing = new THREE.Mesh(
          new THREE.RingGeometry(b.radius + 0.4, b.radius + 0.85, 36),
          new THREE.MeshBasicMaterial({
            color: 0x57d6ff,
            transparent: true,
            opacity: 0.9,
            side: THREE.DoubleSide,
            depthWrite: false,
          })
        );
        selRing.rotation.x = -Math.PI / 2;
        selRing.position.y = 0.32;
        selRing.visible = false;

        const buildRing = new THREE.Mesh(
          new THREE.RingGeometry(b.radius - 0.1, b.radius + 0.45, 32),
          new THREE.MeshBasicMaterial({
            color: 0xffb84d,
            transparent: true,
            opacity: 0.8,
            side: THREE.DoubleSide,
            depthWrite: false,
          })
        );
        buildRing.rotation.x = -Math.PI / 2;
        buildRing.position.y = 0.35;
        buildRing.visible = !b.built;

        let coneGroup: THREE.Group | null = null;
        if (b.kind === 'pillbox') {
          const bDef = getBuildingDef(b.faction, b.kind);
          const range = bDef.weapon?.range ?? 56;
          const halfArc = bDef.weapon?.fireArcHalfAngle ?? Math.PI / 4;
          coneGroup = this.createFiringConeGroup(range, halfArc, colHex, colHex, 0.12);
          coneGroup.position.y = 0.34;
          coneGroup.rotation.y = b.facing;
          group.add(coneGroup);
        }

        group.add(mesh, selRing, buildRing);
        this.scene.add(group);
        vis = { group, mesh, selectionRing: selRing, buildRing, coneGroup };
        this.buildingVisuals.set(b.id, vis);

        const badge = document.createElement('div');
        badge.className = `world-hq-badge ${isAllied ? 'ally' : 'enemy'} kind-${b.kind}`;
        badge.style.borderColor = colCss;
        this.overlayRoot.appendChild(badge);
        this.buildingBadges.set(b.id, badge);
      }

      const visible =
        isAllied ||
        (b.kind === 'hq'
          ? sim.fog.isPosExplored(me, b.pos)
          : sim.fog.isPosVisible(me, b.pos) || sim.fog.isPosExplored(me, b.pos));

      vis.group.visible = visible;
      vis.selectionRing.visible = b.id === selectedBuildingId && isMine;
      vis.buildRing.visible = !b.built;
      if (!b.built) {
        vis.buildRing.rotation.z += dt * 1.8;
        vis.mesh.scale.y = 0.22 + b.buildProgress * 0.78;
      } else {
        vis.mesh.scale.y = 1;
      }

      // Rotate non-HQ buildings to their placed 360° facing, keeping Pillbox turret aiming accurately
      if (b.kind !== 'hq') {
        const meshYaw =
          b.faction === 'felswand' && (b.kind === 'tier2' || b.kind === 'tier3')
            ? b.facing - Math.PI / 2
            : b.facing;
        vis.mesh.rotation.y = meshYaw;
      }

      if (vis.mesh.userData.turret) {
        (vis.mesh.userData.turret as THREE.Group).rotation.y =
          b.kind !== 'hq' ? b.turretFacing - b.facing : b.turretFacing;
      }
      if (vis.mesh.userData.mixer) {
        (vis.mesh.userData.mixer as THREE.AnimationMixer).update(dt);
      }

      if (vis.coneGroup) {
        vis.coneGroup.rotation.y = b.facing;
        const isSel = b.id === selectedBuildingId;
        vis.coneGroup.visible = isAllied || (visible && b.built);
        const fillMesh = vis.coneGroup.userData.fill as THREE.Mesh | undefined;
        const lineMesh = vis.coneGroup.userData.outline as THREE.Line | undefined;
        if (fillMesh) {
          (fillMesh.material as THREE.MeshBasicMaterial).opacity =
            isMine ? (isSel || !b.built ? 0.22 : 0.08) : 0.1;
        }
        if (lineMesh) {
          (lineMesh.material as THREE.LineBasicMaterial).opacity =
            isMine ? (isSel || !b.built ? 0.78 : 0.32) : 0.36;
        }
      }

      if (b.id === selectedBuildingId && isMine && (b.kind === 'hq' || b.kind === 'tier2' || b.kind === 'tier3')) {
        selectedProdBldg = b;
      }

      // Floating building HP & status badge
      const badge = this.buildingBadges.get(b.id);
      if (badge) {
        const yOff = b.kind === 'hq' ? 8.2 : b.kind === 'pillbox' ? 3.8 : 6.4;
        const scr = this.worldToScreen(b.pos, yOff);
        if (visible && scr.visible) {
          const bDef = getBuildingDef(b.faction, b.kind);
          const hk = isMine && bDef.hotkey ? `[${bDef.hotkey}] ` : '';
          const allyTag = !isMine && isAllied && b.kind === 'hq' ? 'ALIADO · ' : '';
          const armorTag = b.isArmored ? '🛡 ' : '';
          const label = !b.built
            ? `⚒ ${bDef.shortName.toUpperCase()} ${Math.round(b.buildProgress * 100)}%`
            : `${allyTag}${hk}${armorTag}${bDef.shortName.toUpperCase()}`;
          const pct = Math.max(0, (b.hp / b.maxHp) * 100);
          badge.style.display = 'block';
          badge.classList.toggle('selected', b.id === selectedBuildingId);
          badge.style.transform = `translate(-50%, -50%) translate(${scr.x}px, ${scr.y}px)`;
          badge.innerHTML = `<div class="hq-label">${label}</div><div class="hq-hp-bar"><div class="hq-hp-fill" style="width:${pct.toFixed(0)}%;background:${colCss}"></div></div>`;
        } else {
          badge.style.display = 'none';
        }
      }
    }

    for (const [id, vis] of this.buildingVisuals) {
      if (!aliveIds.has(id)) {
        this.scene.remove(vis.group);
        this.buildingVisuals.delete(id);
      }
    }
    for (const [id, badge] of this.buildingBadges) {
      if (!aliveIds.has(id)) {
        badge.remove();
        this.buildingBadges.delete(id);
      }
    }

    // Rally point marker for selected production building
    if (selectedProdBldg && selectedProdBldg.built) {
      const rally = selectedProdBldg.rallyPoint;
      const y = getTerrainHeight(rally.x, rally.z, this.currentMap);
      this.rallyMarker.visible = true;
      this.rallyMarker.position.set(rally.x, y + 1.5 + Math.sin(sim.time * 4) * 0.25, rally.z);
    } else {
      this.rallyMarker.visible = false;
    }
  }

  private syncWires(sim: GameSimulation, me: import('../sim/types').TeamId): void {
    const activeIds = new Set<number>();
    for (const wire of sim.wires) {
      if (!wire.active) continue;
      activeIds.add(wire.id);

      let mesh = this.wireVisuals.get(wire.id);
      if (!mesh) {
        const len = Math.hypot(wire.b.x - wire.a.x, wire.b.z - wire.a.z);
        const midX = (wire.a.x + wire.b.x) * 0.5;
        const midZ = (wire.a.z + wire.b.z) * 0.5;
        const yaw = Math.atan2(wire.b.x - wire.a.x, wire.b.z - wire.a.z);
        const y = getTerrainHeight(midX, midZ, this.currentMap);

        mesh = this.assets.createBarbedWireMesh(len, sim.getPlayerColorHex(wire.team));
        mesh.position.set(midX, y, midZ);
        mesh.rotation.y = yaw;
        this.scene.add(mesh);
        this.wireVisuals.set(wire.id, mesh);
      }

      const mid: Vec2 = { x: (wire.a.x + wire.b.x) * 0.5, z: (wire.a.z + wire.b.z) * 0.5 };
      mesh.visible = sim.isAllied(wire.team, me) || sim.fog.isPosExplored(me, mid);
      mesh.scale.y = wire.built ? 1.0 : 0.28 + wire.buildProgress * 0.72;
    }

    for (const [id, mesh] of this.wireVisuals) {
      if (!activeIds.has(id)) {
        this.scene.remove(mesh);
        this.wireVisuals.delete(id);
      }
    }
  }

  private syncTunnels(sim: GameSimulation, me: import('../sim/types').TeamId): void {
    const activeIds = new Set<number>();
    for (const tunnel of sim.tunnels) {
      if (!tunnel.active) continue;
      activeIds.add(tunnel.id);
      const colHex = sim.getPlayerColorHex(tunnel.team);
      const isAllied = sim.isAllied(tunnel.team, me);

      let vis = this.tunnelVisuals.get(tunnel.id);
      if (!vis) {
        const entry = this.assets.createTunnelMouthMesh(colHex);
        const exit = this.assets.createTunnelMouthMesh(colHex);
        const ey = getTerrainHeight(tunnel.entryPos.x, tunnel.entryPos.z, this.currentMap);
        const xy = getTerrainHeight(tunnel.exitPos.x, tunnel.exitPos.z, this.currentMap);
        entry.position.set(tunnel.entryPos.x, ey, tunnel.entryPos.z);
        exit.position.set(tunnel.exitPos.x, xy, tunnel.exitPos.z);

        const pts = [
          new THREE.Vector3(tunnel.entryPos.x, ey + 0.55, tunnel.entryPos.z),
          new THREE.Vector3(tunnel.exitPos.x, xy + 0.55, tunnel.exitPos.z),
        ];
        const lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
        const lineMat = new THREE.LineDashedMaterial({
          color: colHex,
          dashSize: 1.8,
          gapSize: 1.2,
          transparent: true,
          opacity: 0.72,
        });
        const linkLine = new THREE.Line(lineGeo, lineMat);
        linkLine.computeLineDistances();

        this.scene.add(entry, exit, linkLine);
        vis = { entry, exit, linkLine };
        this.tunnelVisuals.set(tunnel.id, vis);
      }

      const entryVis = isAllied || sim.fog.isPosVisible(me, tunnel.entryPos);
      const exitVis = isAllied || sim.fog.isPosVisible(me, tunnel.exitPos);
      vis.entry.visible = entryVis;
      vis.exit.visible = exitVis;
      vis.linkLine.visible = isAllied;
    }

    for (const [id, vis] of this.tunnelVisuals) {
      if (!activeIds.has(id)) {
        this.scene.remove(vis.entry, vis.exit, vis.linkLine);
        this.tunnelVisuals.delete(id);
      }
    }
  }

  private syncSquads(
    sim: GameSimulation,
    dt: number,
    selectedSquadIds: Set<number>,
    squadGroupMap: Map<number, number>,
    me: import('../sim/types').TeamId
  ): void {
    const aliveSquadIds = new Set<number>();

    for (const sq of sim.squads) {
      aliveSquadIds.add(sq.id);
      const def = getUnitDef(sq.defId);
      const colHex = sim.getPlayerColorHex(sq.team);
      const colCss = sim.getPlayerColorCss(sq.team);
      const isMine = sq.team === me;
      const isAllied = sim.isAllied(sq.team, me);
      let vis = this.squadVisuals.get(sq.id);

      if (!vis) {
        const group = new THREE.Group();
        const ringRadius = def.role === 'vehicle' ? 2.85 : 2.1 + def.squadSize * 0.14;
        const selectionRing = new THREE.Mesh(
          new THREE.RingGeometry(ringRadius - 0.18, ringRadius, 28),
          new THREE.MeshBasicMaterial({
            color: 0x57d6ff,
            transparent: true,
            opacity: 0.9,
            side: THREE.DoubleSide,
            depthWrite: false,
          })
        );
        selectionRing.rotation.x = -Math.PI / 2;

        const statusAura = new THREE.Mesh(
          new THREE.RingGeometry(ringRadius + 0.15, ringRadius + 0.45, 24),
          new THREE.MeshBasicMaterial({
            color: 0xff2850,
            transparent: true,
            opacity: 0.75,
            side: THREE.DoubleSide,
            depthWrite: false,
          })
        );
        statusAura.rotation.x = -Math.PI / 2;
        statusAura.visible = false;

        // Special aura ring (Transport Drill forward reinforcement 20m OR Escarabajo mobile heavy cover 12m!)
        let auraRadiusRing: THREE.Mesh | null = null;
        const specialRadius = def.reinforceAuraRadius ?? def.mobileCoverRadius ?? 0;
        if (specialRadius > 0) {
          const auraColor = def.reinforceAuraRadius ? 0x4cd97b : 0xf5c542;
          auraRadiusRing = new THREE.Mesh(
            new THREE.RingGeometry(specialRadius - 0.28, specialRadius, 48),
            new THREE.MeshBasicMaterial({
              color: auraColor,
              transparent: true,
              opacity: 0.36,
              side: THREE.DoubleSide,
              depthWrite: false,
            })
          );
          auraRadiusRing.rotation.x = -Math.PI / 2;
          auraRadiusRing.visible = false;
          group.add(auraRadiusRing);
        }

        group.add(selectionRing, statusAura);
        const soldiers = new Map<number, THREE.Group>();
        for (const s of sq.soldiers) {
          const m = this.assets.createUnitMesh(def.modelId, colHex);
          group.add(m);
          soldiers.set(s.id, m);
        }

        this.scene.add(group);
        vis = { group, soldiers, selectionRing, statusAura, auraRadiusRing };
        this.squadVisuals.set(sq.id, vis);

        const badge = document.createElement('div');
        badge.className = `world-squad-badge ${isAllied ? 'ally' : 'enemy'} ${sq.faction}`;
        badge.style.borderColor = colCss;
        this.overlayRoot.appendChild(badge);
        this.squadBadges.set(sq.id, badge);
      }

      // Dynamically add soldier meshes if War Propaganda expanded Levas from 7 -> 10!
      for (const s of sq.soldiers) {
        if (!vis.soldiers.has(s.id)) {
          const m = this.assets.createUnitMesh(def.modelId, colHex);
          vis.group.add(m);
          vis.soldiers.set(s.id, m);
        }
      }

      const isEmbarked = sq.embarkedInSquadId !== null;
      const isVisible = !isEmbarked && sim.fog.isSquadVisibleTo(sq, me);
      const isUnderground = sq.underground !== null;
      vis.group.visible = isVisible && !isUnderground;

      const sqY = getTerrainHeight(sq.pos.x, sq.pos.z, this.currentMap);
      const isSelected = selectedSquadIds.has(sq.id);
      vis.selectionRing.visible = isSelected && !isUnderground && !isEmbarked;
      vis.selectionRing.position.set(sq.pos.x, sqY + 0.3, sq.pos.z);

      if (vis.auraRadiusRing) {
        vis.auraRadiusRing.visible = isSelected && isMine && !isUnderground;
        vis.auraRadiusRing.position.set(sq.pos.x, sqY + 0.28, sq.pos.z);
      }

      // Status aura ring
      if (sq.isRetreating) {
        vis.statusAura.visible = true;
        (vis.statusAura.material as THREE.MeshBasicMaterial).color.setHex(0xff4242);
      } else if (sq.status.suppressedTimer > 0) {
        vis.statusAura.visible = true;
        (vis.statusAura.material as THREE.MeshBasicMaterial).color.setHex(0xff8c1a);
      } else if (sq.status.fervorTimer > 0) {
        vis.statusAura.visible = true;
        (vis.statusAura.material as THREE.MeshBasicMaterial).color.setHex(0xff305a);
      } else if (sq.status.steelWallTimer > 0) {
        vis.statusAura.visible = true;
        (vis.statusAura.material as THREE.MeshBasicMaterial).color.setHex(0x7cc8ff);
      } else if (sq.digging || sq.order.type === 'build_structure' || sq.order.type === 'build_wire') {
        vis.statusAura.visible = true;
        (vis.statusAura.material as THREE.MeshBasicMaterial).color.setHex(0xffa438);
      } else if (sim.fog.isSquadCloaked(sq)) {
        vis.statusAura.visible = true;
        (vis.statusAura.material as THREE.MeshBasicMaterial).color.setHex(0x4fd5ff);
      } else {
        vis.statusAura.visible = false;
      }
      vis.statusAura.position.set(sq.pos.x, sqY + 0.33, sq.pos.z);
      vis.statusAura.rotation.z += dt * 1.6;

      // Sync individual soldier transforms & animations
      for (const s of sq.soldiers) {
        const mesh = vis.soldiers.get(s.id);
        if (!mesh) continue;
        mesh.visible = s.alive && !isUnderground && !isEmbarked;
        if (!s.alive || isEmbarked) continue;

        const sy = getTerrainHeight(s.pos.x, s.pos.z, this.currentMap);
        const bob =
          sq.isMoving && def.role !== 'vehicle' ? Math.abs(Math.sin(s.walkPhase)) * 0.14 : 0;
        mesh.position.set(s.pos.x, sy + bob, s.pos.z);
        mesh.rotation.y = s.facing;

        if (mesh.userData.mixer) {
          (mesh.userData.mixer as THREE.AnimationMixer).update(dt);
        }

        if (mesh.userData.drillCone) {
          const drill = mesh.userData.drillCone as THREE.Group;
          drill.rotation.z += dt * (sq.isMoving || sq.inCombatTimer > 0 ? 11.0 : 3.5);
        }

        if (mesh.userData.bipedRig) {
          const rig = mesh.userData.bipedRig as BipedRig;
          if (sq.isMoving) {
            const stride = Math.sin(s.walkPhase * 1.15);
            const legAmp = rig.style === 'lumber' ? 0.42 : 0.56;
            rig.legL.rotation.x = stride * legAmp;
            rig.legR.rotation.x = -stride * legAmp;
            rig.torso.rotation.x = rig.baseTorsoPitch + Math.abs(stride) * (rig.style === 'lumber' ? 0.08 : 0.04);
            rig.torso.rotation.z = stride * (rig.style === 'lumber' ? 0.075 : 0.025);
            rig.torso.rotation.y = -stride * 0.06;
            rig.armL.rotation.x = -stride * 0.12;
            rig.armR.rotation.x = stride * 0.12;
          } else {
            const breathe = Math.sin(sim.time * 2.4 + s.id * 1.3);
            rig.legL.rotation.x *= 0.8;
            rig.legR.rotation.x *= 0.8;
            rig.torso.rotation.x = rig.baseTorsoPitch + breathe * 0.022;
            rig.torso.rotation.z *= 0.8;
            rig.torso.rotation.y *= 0.8;
            rig.armL.rotation.x *= 0.8;
            rig.armR.rotation.x *= 0.8;
          }
        }

        if (mesh.userData.mechBodyUp) {
          const upper = mesh.userData.mechBodyUp as THREE.Group;
          if (sq.isMoving) {
            const step = Math.sin(s.walkPhase * 0.9);
            upper.rotation.z = step * 0.055;
            upper.rotation.y = -step * 0.07;
            upper.rotation.x = 0.04 + Math.abs(step) * 0.035;
          } else {
            upper.rotation.z *= 0.82;
            upper.rotation.y *= 0.82;
            upper.rotation.x *= 0.82;
          }
        }

        if (mesh.userData.walkerLegs) {
          const legs = mesh.userData.walkerLegs as THREE.Group[];
          const amp = sq.isMoving ? 0.32 : 0.04;
          const phase = sq.isMoving ? s.walkPhase : sim.time * 1.5;
          legs.forEach((leg, idx) => {
            const alt = idx % 2 === 0 ? 1 : -1;
            leg.rotation.x = Math.sin(phase * 1.6) * amp * alt;
          });
        }
      }

      const badge = this.squadBadges.get(sq.id);
      if (badge) {
        this.updateSquadBadge(
          badge,
          sq,
          sim.time,
          isVisible,
          isSelected,
          isAllied,
          isMine,
          colCss,
          squadGroupMap.get(sq.id)
        );
      }
    }

    for (const [id, vis] of this.squadVisuals) {
      if (!aliveSquadIds.has(id)) {
        this.scene.remove(vis.group);
        this.squadVisuals.delete(id);
      }
    }
    for (const [id, badge] of this.squadBadges) {
      if (!aliveSquadIds.has(id)) {
        badge.remove();
        this.squadBadges.delete(id);
      }
    }
  }

  private updateSquadBadge(
    badge: HTMLDivElement,
    sq: SquadState,
    simTime: number,
    isVisible: boolean,
    selected: boolean,
    isAllied: boolean,
    isMine: boolean,
    playerColorCss: string,
    groupNum?: number
  ): void {
    if (sq.embarkedInSquadId !== null) {
      badge.style.display = 'none';
      return;
    }

    const showUndergroundForAlly = isAllied && sq.underground !== null;
    if (!isVisible && !showUndergroundForAlly) {
      badge.style.display = 'none';
      return;
    }

    const def = getUnitDef(sq.defId);
    const yOff = def.role === 'vehicle' ? 4.4 : 3.4;
    const scr = this.worldToScreen(sq.pos, yOff);
    if (!scr.visible) {
      badge.style.display = 'none';
      return;
    }

    const living = sq.soldiers.filter((s) => s.alive);
    const totalHp = living.reduce((a, s) => a + s.hp, 0);
    const maxHp = Math.max(1, sq.soldiers.reduce((a, s) => a + s.maxHp, 0));
    const hpPct = Math.max(0, Math.min(100, (totalHp / maxHp) * 100));
    const moralePct = Math.max(0, Math.min(100, (sq.morale / sq.moraleMax) * 100));

    let tag = '';
    if (sq.isRetreating) tag = '▼ RETIRADA';
    else if (sq.moraleState === 'routing') tag = '¡PÁNICO!';
    else if (sq.status.suppressedTimer > 0) tag = '⚠ SUPRIMIDO';
    else if (sq.isConstructing)
      tag = simTime - sq.lastDamagedTime < 2.5 ? '⚒ OBRA (BAJO FUEGO!)' : '⚒ CONSTRUYENDO';
    else if (sq.reinforceQueue > 0) tag = `✚ REFORZANDO +${sq.reinforceQueue}`;
    else if (sq.underground) tag = 'BAJO TIERRA';
    else if (sq.digging) tag = 'EXCAVANDO';
    else if (sq.order.type === 'build_structure' || sq.order.type === 'build_wire') tag = '⚒ YENDO A OBRA';
    else if (sq.order.type === 'cut_wire') tag = '✂ CORTANDO';
    else if (def.transportCapacity && sq.cargoSquadIds.length > 0)
      tag = `CARGA ${sq.cargoSquadIds.length}/${def.transportCapacity}`;
    else if (sq.moraleState === 'fervor') tag = 'FERVOR';
    else if (sq.order.type === 'melee_charge') tag = '⚔ CARGA';
    else if (sq.status.steelWallTimer > 0) tag = 'MURO ACERO';
    else if (sq.status.corrodedTimer > 0) tag = 'CORROÍDO';

    const coverHtml =
      sq.coverLevel !== 'none'
        ? `<span class="sq-cover ${sq.coverLevel}" title="Cobertura ${sq.coverLevel === 'heavy' ? 'Pesada' : 'Ligera'}"></span>`
        : '';
    const armorHtml = def.isArmored ? `<span class="sq-armor" title="Blindado (requiere AT/Explosivo)">🛡</span>` : '';
    const vetHtml =
      sq.vetLevel > 0 ? `<span class="sq-vet">${'★'.repeat(sq.vetLevel)}</span>` : '';
    const groupHtml =
      isMine && groupNum !== undefined
        ? `<span class="sq-grp">${groupNum}</span>`
        : '';
    const teamDot = `<span class="sq-team-dot" style="background:${playerColorCss}"></span>`;
    const hpColor = isMine ? '#4cd97b' : playerColorCss;

    badge.style.display = 'flex';
    badge.classList.toggle('selected', selected);
    badge.classList.toggle('retreating', sq.isRetreating);
    badge.style.transform = `translate(-50%, -100%) translate(${scr.x}px, ${scr.y}px)`;
    badge.innerHTML = `
      ${groupHtml}
      <div class="sq-top">
        <span class="sq-name">${teamDot}${coverHtml}${armorHtml}${def.shortName}${vetHtml}</span>
        <span class="sq-count">${living.length}/${sq.soldiers.length}</span>
      </div>
      <div class="sq-hp"><div class="sq-hp-fill" style="width:${hpPct.toFixed(0)}%;background:${hpColor}"></div></div>
      <div class="sq-morale ${sq.moraleState}"><div class="sq-morale-fill" style="width:${moralePct.toFixed(0)}%"></div></div>
      ${tag ? `<div class="sq-tag ${sq.isRetreating ? 'retreat' : sq.moraleState}">${tag}</div>` : ''}
    `;
  }

  private syncCoverPreview(preview: CoverPreviewState | null): void {
    if (!preview || preview.dots.length === 0) {
      this.coverPreviewGroup.visible = false;
      return;
    }
    this.coverPreviewGroup.visible = true;
    const color = preview.level === 'heavy' ? 0x4cd97b : 0xf5c542;
    for (let i = 0; i < this.coverDots.length; i++) {
      const dot = this.coverDots[i];
      const pt = preview.dots[i];
      if (!pt) {
        dot.visible = false;
        continue;
      }
      dot.visible = true;
      const y = getTerrainHeight(pt.x, pt.z, this.currentMap) + 0.32;
      dot.position.set(pt.x, y, pt.z);
      (dot.material as THREE.MeshBasicMaterial).color.setHex(color);
    }
  }

  private syncPlacementPreview(preview: PlacementPreviewState | null): void {
    if (!preview) {
      this.placementGroup.visible = false;
      return;
    }
    this.placementGroup.visible = true;
    const y = getTerrainHeight(preview.pos.x, preview.pos.z, this.currentMap) + 0.36;
    const col = preview.valid ? 0x4cd97b : 0xff4c4c;

    if (preview.kind === 'building') {
      this.placementCircle.visible = true;
      this.placementRing.visible = true;
      this.placementWireBar.visible = false;

      this.placementCircle.position.set(preview.pos.x, y, preview.pos.z);
      this.placementCircle.scale.set(preview.radius, preview.radius, 1);
      (this.placementCircle.material as THREE.MeshBasicMaterial).color.setHex(col);

      this.placementRing.position.set(preview.pos.x, y + 0.04, preview.pos.z);
      this.placementRing.scale.set(preview.radius, preview.radius, 1);
      (this.placementRing.material as THREE.MeshBasicMaterial).color.setHex(col);

      this.placementArrow.visible = true;
      this.placementArrow.position.set(preview.pos.x, y + 0.08, preview.pos.z);
      this.placementArrow.rotation.y = preview.facing ?? preview.coneFacing ?? 0;
      const tipGroup = this.placementArrow.userData.tipGroup as THREE.Group | undefined;
      if (tipGroup) tipGroup.position.z = preview.radius + 1.1;
      const arrowMat = this.placementArrow.userData.mat as THREE.MeshBasicMaterial | undefined;
      if (arrowMat) arrowMat.color.setHex(col);

      if (preview.coneRange && preview.coneFacing !== undefined) {
        this.placementCone.visible = true;
        this.placementCone.position.set(preview.pos.x, y + 0.06, preview.pos.z);
        this.placementCone.scale.set(preview.coneRange, 1, preview.coneRange);
        this.placementCone.rotation.y = preview.coneFacing;
        const fill = this.placementCone.userData.fill as THREE.Mesh;
        const outline = this.placementCone.userData.outline as THREE.Line;
        (fill.material as THREE.MeshBasicMaterial).color.setHex(col);
        (outline.material as THREE.LineBasicMaterial).color.setHex(col);
      } else {
        this.placementCone.visible = false;
      }
    } else {
      this.placementCircle.visible = false;
      this.placementRing.visible = false;
      this.placementCone.visible = false;
      this.placementArrow.visible = false;
      this.placementWireBar.visible = true;

      this.placementWireBar.position.set(preview.pos.x, y + 0.4, preview.pos.z);
      this.placementWireBar.rotation.y = -(preview.angle ?? 0);
      (this.placementWireBar.material as THREE.MeshBasicMaterial).color.setHex(col);
    }
  }

  /**
   * Builds a flat XZ sector fan whose center axis is +Z, matching Three.js rotation.y = angleBetween(from, to)!
   */
  private createFiringConeGroup(
    radius: number,
    halfAngle: number,
    fillColor: number,
    lineColor: number,
    fillOpacity: number
  ): THREE.Group {
    const g = new THREE.Group();
    const segs = 24;
    const positions: number[] = [];
    const outlinePts: THREE.Vector3[] = [new THREE.Vector3(0, 0.02, 0)];

    for (let i = 0; i < segs; i++) {
      const a0 = -halfAngle + (i / segs) * (halfAngle * 2);
      const a1 = -halfAngle + ((i + 1) / segs) * (halfAngle * 2);
      const x0 = Math.sin(a0) * radius;
      const z0 = Math.cos(a0) * radius;
      const x1 = Math.sin(a1) * radius;
      const z1 = Math.cos(a1) * radius;
      positions.push(0, 0, 0, x0, 0, z0, x1, 0, z1);
      if (i === 0) outlinePts.push(new THREE.Vector3(x0, 0.02, z0));
      outlinePts.push(new THREE.Vector3(x1, 0.02, z1));
    }
    outlinePts.push(new THREE.Vector3(0, 0.02, 0));

    const fillGeo = new THREE.BufferGeometry();
    fillGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    const fillMat = new THREE.MeshBasicMaterial({
      color: fillColor,
      transparent: true,
      opacity: fillOpacity,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const fill = new THREE.Mesh(fillGeo, fillMat);

    const outlineGeo = new THREE.BufferGeometry().setFromPoints(outlinePts);
    const outlineMat = new THREE.LineBasicMaterial({
      color: lineColor,
      transparent: true,
      opacity: Math.min(0.88, fillOpacity * 3.2),
    });
    const outline = new THREE.Line(outlineGeo, outlineMat);

    g.add(fill, outline);
    g.userData.fill = fill;
    g.userData.outline = outline;
    return g;
  }

  private syncAbilityPreview(preview: AbilityPreviewState | null): void {
    if (!preview) {
      this.previewGroup.visible = false;
      return;
    }
    this.previewGroup.visible = true;

    const oy = getTerrainHeight(preview.origin.x, preview.origin.z, this.currentMap) + 0.36;
    const ty = getTerrainHeight(preview.target.x, preview.target.z, this.currentMap) + 0.4;

    this.previewRangeRing.visible = !preview.isPhosphorus && preview.range > 0;
    if (this.previewRangeRing.visible) {
      this.previewRangeRing.position.set(preview.origin.x, oy, preview.origin.z);
      this.previewRangeRing.scale.set(preview.range, preview.range, 1);
    }

    const isCasRect = Boolean(preview.casRect);
    this.previewCasRect.visible = isCasRect;
    this.previewAoeRing.visible = !isCasRect;

    if (preview.casRect) {
      const { length, width, facing } = preview.casRect;
      // Offset center slightly forward along pass (+10m) to match gunLead sweep
      const cx = preview.target.x + Math.sin(facing) * 10;
      const cz = preview.target.z + Math.cos(facing) * 10;
      const cy = getTerrainHeight(cx, cz, this.currentMap) + 0.45;
      this.previewCasRect.position.set(cx, cy, cz);
      this.previewCasRect.rotation.y = facing;
      this.previewCasRect.scale.set(width, 1, length);
    } else {
      const aoe = Math.max(2.2, preview.aoeRadius);
      this.previewAoeRing.position.set(preview.target.x, ty, preview.target.z);
      this.previewAoeRing.scale.set(aoe, aoe, 1);
      const aoeColor = preview.isPhosphorus
        ? 0xff4550
        : preview.valid
          ? 0x62ff7a
          : 0xff4c4c;
      (this.previewAoeRing.material as THREE.MeshBasicMaterial).color.setHex(aoeColor);
    }

    this.previewLine.visible = preview.isTunnelOrDrill;
    if (preview.isTunnelOrDrill) {
      const posAttr = this.previewLine.geometry.attributes.position as THREE.BufferAttribute;
      posAttr.setXYZ(0, preview.origin.x, oy + 0.1, preview.origin.z);
      posAttr.setXYZ(1, preview.target.x, ty + 0.1, preview.target.z);
      posAttr.needsUpdate = true;
      this.previewLine.computeLineDistances();
      (this.previewLine.material as THREE.LineDashedMaterial).color.setHex(
        preview.valid ? 0xffa838 : 0xff4c4c
      );
    }
  }

  private syncAirUnits(sim: GameSimulation, dt: number, me: number): void {
    const aliveIds = new Set<number>();

    for (const air of sim.airUnits) {
      if (air.hp <= 0) continue;
      aliveIds.add(air.id);

      let vis = this.airVisuals.get(air.id);
      if (!vis) {
        const colHex = sim.getPlayerColorHex(air.team);
        const group = new THREE.Group();
        const mesh = this.assets.createAirMesh(air.kind, colHex);
        group.add(mesh);

        // Soft feathered ground contact shadow projected beneath the aircraft
        const shadowSize = air.kind === 'kamikaze' ? 3.2 : 9.4;
        const shadow = new THREE.Mesh(
          new THREE.PlaneGeometry(shadowSize, shadowSize),
          new THREE.MeshBasicMaterial({
            map: this.mapTextures.contactShadow,
            transparent: true,
            opacity: 0.65,
            depthWrite: false,
          })
        );
        shadow.rotation.x = -Math.PI / 2;

        // Floating world-space HP bar above aircraft
        const hpBarGroup = new THREE.Group();
        const barW = air.kind === 'kamikaze' ? 2.0 : 5.2;
        const hpBg = new THREE.Mesh(
          new THREE.PlaneGeometry(barW, 0.42),
          new THREE.MeshBasicMaterial({ color: 0x10141c, transparent: true, opacity: 0.85, side: THREE.DoubleSide })
        );
        const hpFill = new THREE.Mesh(
          new THREE.PlaneGeometry(barW - 0.12, 0.28),
          new THREE.MeshBasicMaterial({ color: colHex, side: THREE.DoubleSide })
        );
        hpFill.position.z = 0.02;
        hpBarGroup.add(hpBg, hpFill);
        hpBarGroup.position.set(0, air.kind === 'kamikaze' ? 1.5 : 4.6, 0);
        group.add(hpBarGroup);

        this.scene.add(group);
        this.scene.add(shadow);

        const initAlt = air.kind === 'kamikaze' ? 5.8 : air.kind === 'vtol_cas' ? 17.5 : 14.0;
        vis = {
          group,
          mesh,
          shadow,
          hpBarGroup,
          hpFill,
          curAlt: initAlt,
          curPitch: 0,
          curNacellePitch: 1.25,
          curDoorOpen: 0,
        };
        this.airVisuals.set(air.id, vis);
      }

      const visible = sim.isAllied(me as 0 | 1 | 2 | 3, air.team) || sim.fog.isPosVisible(me as 0 | 1 | 2 | 3, air.pos);
      vis.group.visible = visible;
      vis.shadow.visible = visible;
      if (!visible) continue;

      const groundY = getTerrainHeight(air.pos.x, air.pos.z, this.currentMap);
      const lerpRate = Math.min(1, dt * 6.5);

      let targetAlt = 14.0;
      let targetPitch = 0;
      let targetNacellePitch = 1.25; // 0 = vertical hover/landing, +1.3 = horizontal forward flight
      let targetDoorOpen = 0;
      let showGear = false;
      let flameScale = 1.0;

      if (air.kind === 'vtol_transport' || air.kind === 'vtol_uav') {
        const dTarget = dist(air.pos, air.target);
        if (air.phase === 'inbound') {
          // Smooth descent & landing flare as VTOL approaches drop/pickup point
          const approachT = clamp(dTarget / 38, 0, 1);
          targetAlt = 0.25 + approachT * 13.75;
          targetNacellePitch = approachT * 1.25;
          targetPitch = approachT < 0.85 ? -0.16 * (1 - approachT) : 0.1;
          showGear = dTarget < 34;
          flameScale = 0.85 + (1 - approachT) * 0.65;
        } else if (air.phase === 'deploying') {
          // Landed on the ground with troop doors wide open & thrusters idling!
          targetAlt = 0.18;
          targetNacellePitch = 0;
          targetPitch = 0;
          targetDoorOpen = 1;
          showGear = true;
          flameScale = 0.55 + Math.sin(air.fxTimer * 18) * 0.12;
        } else {
          // Outbound: doors shut, rapid liftoff, nacelles tilt forward & streak away!
          const departT = clamp(dTarget / 30, 0, 1);
          targetAlt = 1.2 + departT * 15.5;
          targetNacellePitch = 0.25 + departT * 1.1;
          targetPitch = 0.22 * (1 - departT * 0.4);
          targetDoorOpen = 0;
          showGear = dTarget < 12;
          flameScale = 1.35 + Math.sin(air.fxTimer * 24) * 0.18;
        }

        // Hide slung UAV cargo once deployed
        const slung = vis.mesh.userData.slungCargo as THREE.Mesh | undefined;
        if (slung) {
          slung.visible = air.phase !== 'outbound';
        }
      } else if (air.kind === 'vtol_cas') {
        if (air.phase === 'inbound') {
          targetAlt = 17.5;
          targetPitch = 0.08;
          targetNacellePitch = 1.35;
          flameScale = 1.25;
        } else if (air.phase === 'strafing') {
          targetAlt = 10.5;
          targetPitch = 0.18;
          targetNacellePitch = 1.2;
          flameScale = 1.65 + Math.sin(air.fxTimer * 30) * 0.25;
        } else {
          targetAlt = 22.0;
          targetPitch = -0.22;
          targetNacellePitch = 1.4;
          flameScale = 1.5;
        }
      } else {
        // Kamikaze loitering munition drone
        const dTarget = dist(air.pos, air.target);
        const diveT = clamp(dTarget / 22, 0, 1);
        targetAlt = 1.0 + diveT * 5.2;
        targetPitch = (1 - diveT) * 0.45 + 0.1;
        const rotors = vis.mesh.userData.rotors as THREE.Mesh[] | undefined;
        if (rotors) {
          for (const r of rotors) r.rotation.z += dt * 28;
        }
      }

      vis.curAlt += (targetAlt - vis.curAlt) * lerpRate;
      vis.curPitch += (targetPitch - vis.curPitch) * lerpRate;
      vis.curNacellePitch += (targetNacellePitch - vis.curNacellePitch) * lerpRate;
      vis.curDoorOpen += (targetDoorOpen - vis.curDoorOpen) * Math.min(1, dt * 8.0);

      vis.group.position.set(air.pos.x, groundY + vis.curAlt, air.pos.z);
      vis.group.rotation.y = air.facing;
      vis.mesh.rotation.x = vis.curPitch;

      if (vis.mesh.userData.mixer) {
        (vis.mesh.userData.mixer as THREE.AnimationMixer).update(dt);
      }

      // Animate GLB VTOL vectoring tilt-engines (vertical on hover/landing -> diagonal/angled in forward flight!)
      const vtolPivot = vis.mesh.userData.vtolTiltPivot as THREE.Group | undefined;
      if (vtolPivot) {
        vtolPivot.rotation.x = vis.curNacellePitch * 0.62;
        const glbFlames = vis.mesh.userData.vtolGlbFlames as THREE.Mesh[] | undefined;
        if (glbFlames) {
          const jitter = 0.9 + Math.sin(air.fxTimer * 35) * 0.14;
          for (const fl of glbFlames) {
            fl.scale.set(1, flameScale * jitter, 1);
          }
        }
      }

      // Animate tilt-jet nacelles, thruster flame cones, doors & landing gear
      const nacL = vis.mesh.userData.nacelleL as THREE.Group | undefined;
      const nacR = vis.mesh.userData.nacelleR as THREE.Group | undefined;
      if (nacL && nacR) {
        nacL.rotation.x = vis.curNacellePitch;
        nacR.rotation.x = vis.curNacellePitch;
        const flL = nacL.userData.flame as THREE.Mesh | undefined;
        const flR = nacR.userData.flame as THREE.Mesh | undefined;
        if (flL && flR) {
          const jitter = 0.92 + Math.sin(air.fxTimer * 35) * 0.12;
          flL.scale.set(1, flameScale * jitter, 1);
          flR.scale.set(1, flameScale * jitter, 1);
        }
      }

      const doorL = vis.mesh.userData.doorL as THREE.Group | undefined;
      const doorR = vis.mesh.userData.doorR as THREE.Group | undefined;
      if (doorL && doorR) {
        doorL.rotation.z = -vis.curDoorOpen * 1.75;
        doorR.rotation.z = vis.curDoorOpen * 1.75;
      }

      const gear = vis.mesh.userData.gear as THREE.Group | undefined;
      if (gear) {
        gear.visible = showGear;
      }

      // Ground shadow shrinks slightly with altitude
      const shadowScale = clamp(1.15 - vis.curAlt * 0.028, 0.48, 1.15);
      vis.shadow.position.set(air.pos.x, groundY + 0.16, air.pos.z);
      vis.shadow.scale.set(shadowScale, shadowScale, 1);
      (vis.shadow.material as THREE.MeshBasicMaterial).opacity = clamp(0.55 - vis.curAlt * 0.018, 0.18, 0.52);

      // HP bar faces camera when damaged or vulnerable
      const hpRatio = clamp(air.hp / Math.max(1, air.maxHp), 0, 1);
      vis.hpBarGroup.visible = hpRatio < 0.99 || air.phase === 'deploying' || air.phase === 'strafing';
      if (vis.hpBarGroup.visible) {
        vis.hpBarGroup.quaternion.copy(this.camera.quaternion);
        vis.hpFill.scale.x = Math.max(0.01, hpRatio);
      }
    }

    // Cleanup destroyed / exited aircraft
    for (const [id, vis] of this.airVisuals) {
      if (!aliveIds.has(id)) {
        this.scene.remove(vis.group);
        this.scene.remove(vis.shadow);
        this.airVisuals.delete(id);
      }
    }
  }

  private syncDownedUnits(sim: GameSimulation, dt: number, me: number): void {
    const activeIds = new Set<number>();

    for (const d of sim.downedUnits) {
      activeIds.add(d.id);
      let vis = this.downedVisuals.get(d.id);
      if (!vis) {
        const def = getUnitDef(d.defId);
        const colHex = sim.getPlayerColorHex(d.team);
        const group = new THREE.Group();

        // Fallen soldier lying on the ground
        const body = this.assets.createUnitMesh(def.modelId, colHex);
        body.rotation.x = Math.PI / 2;
        body.position.y = 0.28;
        group.add(body);

        // Pulsing bleed-out / rescue ring
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(1.15, 1.5, 24),
          new THREE.MeshBasicMaterial({
            color: d.stasisShieldMaxHp > 0 ? 0x8beeff : 0xffb84d,
            transparent: true,
            opacity: 0.82,
            side: THREE.DoubleSide,
            depthWrite: false,
          })
        );
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 0.14;
        group.add(ring);

        // Xiscars Guardia Humana emergency white-cyan stasis shield dome!
        let stasisDome: THREE.Mesh | null = null;
        if (d.stasisShieldMaxHp > 0) {
          stasisDome = new THREE.Mesh(
            new THREE.SphereGeometry(2.05, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2),
            new THREE.MeshBasicMaterial({
              color: 0xd9f7ff,
              transparent: true,
              opacity: 0.34,
              side: THREE.DoubleSide,
              depthWrite: false,
            })
          );
          stasisDome.position.y = 0.08;
          group.add(stasisDome);
        }

        const badge = document.createElement('div');
        badge.className = 'world-badge downed-badge';
        this.overlayRoot.appendChild(badge);

        this.scene.add(group);
        vis = { group, ring, stasisDome, badge };
        this.downedVisuals.set(d.id, vis);
      }

      const carrier = d.carrierSquadId !== null ? sim.getSquad(d.carrierSquadId) : undefined;
      const inTunnel = Boolean(carrier?.underground);
      const inVtolOutbound =
        d.vtolExtractingAirId !== null && sim.getAir(d.vtolExtractingAirId)?.phase === 'outbound';
      const isMine = d.team === me;
      const isAllied = sim.isAllied(me as 0 | 1 | 2 | 3, d.team);
      const visible =
        !inTunnel &&
        !inVtolOutbound &&
        (isAllied || sim.fog.isPosVisible(me as 0 | 1 | 2 | 3, d.pos));

      vis.group.visible = visible;
      if (!visible) {
        vis.badge.style.display = 'none';
        continue;
      }

      const gy = getTerrainHeight(d.pos.x, d.pos.z, this.currentMap);
      vis.group.position.set(d.pos.x, gy, d.pos.z);
      vis.ring.rotation.z += dt * 1.8;
      const ringMat = vis.ring.material as THREE.MeshBasicMaterial;
      ringMat.color.setHex(
        d.carrierSquadId !== null || d.vtolExtractingAirId !== null
          ? 0x42e388
          : d.stasisShieldHp > 0
            ? 0x8beeff
            : 0xffb84d
      );

      if (vis.stasisDome) {
        vis.stasisDome.visible = d.stasisShieldHp > 0 && d.carrierSquadId === null;
        const ratio = clamp(d.stasisShieldHp / Math.max(1, d.stasisShieldMaxHp), 0, 1);
        (vis.stasisDome.material as THREE.MeshBasicMaterial).opacity = 0.16 + ratio * 0.28;
      }

      const proj = this.worldToScreen({ x: d.pos.x, z: d.pos.z }, 2.6);
      if (!proj.visible) {
        vis.badge.style.display = 'none';
      } else {
        vis.badge.style.display = 'block';
        vis.badge.style.left = `${proj.x}px`;
        vis.badge.style.top = `${proj.y}px`;
        const secs = Math.ceil(d.bleedTimer);
        const pausedCarry = d.carrierSquadId !== null || d.vtolExtractingAirId !== null;
        let label = '';
        if (pausedCarry) {
          label = d.vtolExtractingAirId !== null ? '✈ MEDEVAC' : '✚ CARGANDO';
        } else if (isMine) {
          if (d.faction === 'vesp') label = `☠ TIRO DE GRACIA · ${secs}s`;
          else if (d.stasisShieldHp > 0) label = `🛡 ESTASIS [C] · ${secs}s`;
          else label = `✚ RESCATAR · ${secs}s`;
        } else if (isAllied) {
          label = `✚ HERIDO · ${secs}s`;
        } else {
          label = d.stasisShieldHp > 0 ? `🛡 ESTASIS · ${secs}s` : `✕ REMATAR · ${secs}s`;
        }
        vis.badge.textContent = label;
        vis.badge.style.borderColor = pausedCarry ? '#42e388' : isAllied ? '#ffd24c' : '#ff5a52';
      }
    }

    for (const [id, vis] of this.downedVisuals) {
      if (!activeIds.has(id)) {
        this.scene.remove(vis.group);
        vis.badge.remove();
        this.downedVisuals.delete(id);
      }
    }
  }
}
