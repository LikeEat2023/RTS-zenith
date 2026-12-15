import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { AirUnitKind, BuildingKind, FactionId } from '../sim/types';

export interface GlbModelOptions {
  /** Desired largest dimension in world units (auto-normalizes Sketchfab models of any scale). */
  targetSize?: number;
  /** Extra uniform scale multiplier applied on top of targetSize (or raw scale when targetSize is 0). */
  scale?: number;
  /** Yaw correction in degrees so the model's nose faces +Z. */
  rotationYDeg?: number;
  rotationXDeg?: number;
  rotationZDeg?: number;
  /** Vertical offset in world units after resting the model's lowest point on y = 0. */
  offsetY?: number;
  /** Automatically play embedded glTF animation clips (rotors, walk cycles, etc.). Default: true. */
  playAnimations?: boolean;
  /** Playback speed multiplier for embedded animations. Default: 1.0. */
  animationSpeed?: number;
  /** Subtle team color tint factor (0 = keep original Sketchfab textures untouched, 0.1–0.25 = subtle tint). */
  teamColorTint?: number;
}

export interface GlbManifestEntry extends GlbModelOptions {
  /** Path relative to `public/models/` (e.g. `"vtol.glb"` or `"xiscars/vtol.glb"`). */
  file: string;
  /** Set to true once you place the .glb file in `public/models/`. */
  enabled?: boolean;
}

export interface GlbManifest {
  models: Record<string, GlbManifestEntry>;
}

interface GlbTemplate {
  scene: THREE.Group;
  animations: THREE.AnimationClip[];
  options: GlbModelOptions;
}

const DEFAULT_GLB_TARGET_SIZES: Record<string, number> = {
  // Air units
  air_vtol: 9.6,
  air_vtol_transport: 9.6,
  air_vtol_uav: 9.6,
  air_vtol_cas: 9.6,
  air_kamikaze: 2.8,
  // Vehicles & mechs
  felswand_transport: 6.2,
  felswand_breacher: 6.6,
  vesp_fumigator: 5.4,
  vesp_hunter: 6.2,
  vesp_scarab: 6.8,
  xiscars_uav: 4.8,
  xiscars_automaton: 6.4,
  // Infantry (per individual soldier model)
  felswand_sapper: 2.0,
  felswand_rifle: 2.1,
  felswand_guard: 2.35,
  felswand_mortar: 2.15,
  vesp_sapper: 2.0,
  vesp_levy: 2.05,
  vesp_elite: 2.25,
  vesp_celadora: 2.35,
  xiscars_tech: 2.05,
  xiscars_asset: 2.1,
  xiscars_guard: 2.25,
};

function getDefaultTargetSize(key: string): number {
  if (DEFAULT_GLB_TARGET_SIZES[key] !== undefined) return DEFAULT_GLB_TARGET_SIZES[key];
  if (key.startsWith('bldg_')) {
    if (key.endsWith('_hq')) return 13.0;
    if (key.endsWith('_tier3')) return 10.8;
    if (key.endsWith('_tier2')) return 9.6;
    if (key.endsWith('_arsenal')) return 8.8;
    if (key.endsWith('_pillbox')) return 5.8;
    return 9.5;
  }
  if (key.startsWith('air_')) return 9.2;
  return 2.2;
}

function flatMat(
  color: number,
  roughness = 0.78,
  metalness = 0.15,
  emissive = 0x000000
): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color,
    roughness: Math.max(0.42, roughness),
    metalness: Math.min(0.35, metalness),
    emissive,
    flatShading: true,
  });
}

/**
 * AssetRegistry produces stylized low-poly procedural Three.js models,
 * and seamlessly loads drop-in .glb/.gltf overrides (e.g. from Sketchfab or Blender)
 * via `public/models/manifest.json` or `registerGlbModel()` with automatic scale/origin
 * normalization, SkinnedMesh cloning, and AnimationMixer playback.
 */
export class AssetRegistry {
  private glbTemplates = new Map<string, GlbTemplate>();
  private gltfLoader = new GLTFLoader();
  private listeners = new Set<(modelKey: string) => void>();

  onModelLoaded(cb: (modelKey: string) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  hasGlb(key: string): boolean {
    return this.glbTemplates.has(key);
  }

  getLoadedGlbKeys(): string[] {
    return Array.from(this.glbTemplates.keys());
  }

  /**
   * Loads `public/models/manifest.json` (respecting Vite BASE_URL for GitHub Pages)
   * and registers every enabled `.glb` override asynchronously without blocking startup.
   */
  async preloadFromManifest(baseUrl?: string): Promise<string[]> {
    if (typeof fetch === 'undefined') return [];
    const base = baseUrl ?? ((import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? './');
    const normalizedBase = base.endsWith('/') ? base : `${base}/`;
    const manifestUrl = `${normalizedBase}models/manifest.json`;

    let manifest: GlbManifest;
    try {
      const resp = await fetch(manifestUrl, { cache: 'no-cache' });
      if (!resp.ok) return [];
      manifest = (await resp.json()) as GlbManifest;
    } catch {
      return [];
    }

    if (!manifest || !manifest.models || typeof manifest.models !== 'object') return [];

    const loaded: string[] = [];
    const tasks = Object.entries(manifest.models).map(async ([key, entry]) => {
      if (!entry || !entry.enabled || !entry.file) return;
      const cleanFile = entry.file.replace(/^\/+/, '');
      const url = cleanFile.startsWith('http://') || cleanFile.startsWith('https://')
        ? cleanFile
        : `${normalizedBase}models/${cleanFile}`;
      try {
        await this.registerGlbModel(key, url, entry);
        loaded.push(key);
      } catch (err) {
        console.warn(`[Zenith GLB] No se pudo cargar "${key}" desde ${url} (usando fallback procedural):`, err);
      }
    });

    await Promise.all(tasks);
    return loaded;
  }

  async registerGlbModel(modelId: string, url: string, opts: GlbModelOptions = {}): Promise<void> {
    const gltf = await this.gltfLoader.loadAsync(url);
    const root = new THREE.Group();
    const raw = gltf.scene;

    raw.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = !modelId.startsWith('air_');
        // Ensure double-sided transparency or PBR materials render cleanly under our lighting
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m instanceof THREE.MeshStandardMaterial) {
            m.envMapIntensity = Math.max(0.85, m.envMapIntensity ?? 1.0);
          }
        }
      }
    });

    // Apply user orientation correction first so bounding box aligns to game axes (+Z forward, +Y up)
    const pivot = new THREE.Group();
    pivot.add(raw);
    if (opts.rotationXDeg) pivot.rotation.x = THREE.MathUtils.degToRad(opts.rotationXDeg);
    if (opts.rotationYDeg) pivot.rotation.y = THREE.MathUtils.degToRad(opts.rotationYDeg);
    if (opts.rotationZDeg) pivot.rotation.z = THREE.MathUtils.degToRad(opts.rotationZDeg);

    // Compute world bounds & auto-normalize scale and origin (centered in XZ, resting on y = 0)
    pivot.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(pivot);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    const maxDim = Math.max(size.x, size.y, size.z, 0.0001);
    const desiredSize = opts.targetSize === 0 ? 0 : (opts.targetSize ?? getDefaultTargetSize(modelId));
    const normScale = desiredSize > 0 ? desiredSize / maxDim : 1.0;
    const finalScale = normScale * (opts.scale ?? 1.0);

    pivot.scale.setScalar(finalScale);
    pivot.position.set(
      -center.x * finalScale,
      -box.min.y * finalScale + (opts.offsetY ?? 0),
      -center.z * finalScale
    );
    root.add(pivot);
    root.updateMatrixWorld(true);

    this.glbTemplates.set(modelId, {
      scene: root,
      animations: gltf.animations ?? [],
      options: opts,
    });

    console.info(
      `[Zenith GLB] Modelo "${modelId}" cargado (${url}) · tamaño=${(maxDim * finalScale).toFixed(2)}u · anims=${gltf.animations?.length ?? 0}`
    );

    for (const cb of this.listeners) {
      try {
        cb(modelId);
      } catch {
        // Ignore listener errors
      }
    }
  }

  /**
   * Registers a local `.glb` File (e.g. from drag-and-drop or file picker) for instant in-game testing.
   */
  async registerGlbFile(modelId: string, file: File, opts: GlbModelOptions = {}): Promise<void> {
    const objectUrl = URL.createObjectURL(file);
    try {
      await this.registerGlbModel(modelId, objectUrl, opts);
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  private instantiateGlb(key: string, colorHex: number): THREE.Group | null {
    const tpl = this.glbTemplates.get(key);
    if (!tpl) return null;

    const cloned = cloneSkinned(tpl.scene) as THREE.Group;
    const tintAmt = tpl.options.teamColorTint ?? 0;

    if (tintAmt > 0) {
      const teamCol = new THREE.Color(colorHex);
      cloned.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh) || !obj.material) return;
        const cloneAndTint = (mat: THREE.Material): THREE.Material => {
          const m = mat.clone();
          if (m instanceof THREE.MeshStandardMaterial) {
            m.color.lerp(teamCol, Math.min(0.6, tintAmt));
          }
          return m;
        };
        obj.material = Array.isArray(obj.material)
          ? obj.material.map(cloneAndTint)
          : cloneAndTint(obj.material);
      });
    }

    if (tpl.animations.length > 0 && tpl.options.playAnimations !== false) {
      const mixer = new THREE.AnimationMixer(cloned);
      const speed = tpl.options.animationSpeed ?? 1.0;
      for (const clip of tpl.animations) {
        const action = mixer.clipAction(clip);
        action.timeScale = speed;
        action.play();
      }
      cloned.userData.mixer = mixer;
    }

    cloned.userData.isGlb = true;
    cloned.userData.glbKey = key;
    return cloned;
  }

  createUnitMesh(modelId: string, colorHex: number): THREE.Group {
    const glb = this.instantiateGlb(modelId, colorHex);
    if (glb) return glb;

    const group = this.buildProceduralUnit(modelId, colorHex);
    group.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    return group;
  }

  createBuildingMesh(faction: FactionId, kind: BuildingKind, colorHex: number): THREE.Group {
    const glbKey = `bldg_${faction}_${kind}`;
    const glb = this.instantiateGlb(glbKey, colorHex);
    if (glb) return glb;

    let group: THREE.Group;
    if (kind === 'hq') {
      group = faction === 'xiscars' ? this.buildXiscarsHQ(colorHex) : faction === 'felswand' ? this.buildFelswandHQ(colorHex) : this.buildVespHQ(colorHex);
    } else if (kind === 'tier2') {
      group = faction === 'xiscars' ? this.buildXiscarsBlock(colorHex, 'tier2') : faction === 'felswand' ? this.buildFelswandTier2(colorHex) : this.buildVespTier2(colorHex);
    } else if (kind === 'tier3') {
      group = faction === 'xiscars' ? this.buildXiscarsBlock(colorHex, 'tier3') : faction === 'felswand' ? this.buildFelswandTier3(colorHex) : this.buildVespTier3(colorHex);
    } else if (kind === 'arsenal') {
      group = faction === 'xiscars' ? this.buildXiscarsBlock(colorHex, 'arsenal') : faction === 'felswand' ? this.buildFelswandArsenal(colorHex) : this.buildVespArsenal(colorHex);
    } else {
      group = this.buildPillbox(faction, colorHex);
    }

    group.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    return group;
  }

  createAirMesh(kind: AirUnitKind, colorHex: number): THREE.Group {
    // Prefer specific role override (e.g. "air_vtol_cas"), fallback to shared "air_vtol" for all 3 VTOLs!
    const exact = this.instantiateGlb(`air_${kind}`, colorHex);
    if (exact) return exact;
    if (kind !== 'kamikaze') {
      const sharedVtol = this.instantiateGlb('air_vtol', colorHex);
      if (sharedVtol) return sharedVtol;
    }

    const group =
      kind === 'kamikaze'
        ? this.buildKamikazeDroneMesh(colorHex)
        : this.buildVtolMesh(kind, colorHex);

    group.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.castShadow = true;
        child.receiveShadow = false;
      }
    });
    return group;
  }

  private buildVtolMesh(kind: 'vtol_transport' | 'vtol_uav' | 'vtol_cas', colorHex: number): THREE.Group {
    // Tilt-jet Xiscar VTOL (high wings, twin pivoting wingtip jet nacelles, H-tail, landing gear, side troop doors, nose gun)
    const g = new THREE.Group();
    const hull = flatMat(kind === 'vtol_cas' ? 0x3b424a : 0x454d56, 0.48, 0.34);
    const dark = flatMat(0x23282e, 0.52, 0.35);
    const cockpitGlass = flatMat(0x7cc8e6, 0.42, 0.25, 0x1d4e66);
    const accent = flatMat(colorHex, 0.45, 0.22, colorHex);
    const intakeGlow = flatMat(0x63ddff, 0.4, 0.1, 0x38b6ff);
    const gunMat = flatMat(0x1f2328, 0.46, 0.35);
    const flameMat = new THREE.MeshBasicMaterial({
      color: 0xffa63d,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    // Main faceted fuselage (+Z is forward nose)
    const body = new THREE.Mesh(new THREE.BoxGeometry(2.1, 1.55, 4.4), hull);
    body.position.set(0, 1.55, -0.1);
    g.add(body);

    // Top spine & intake cowling
    const spine = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.55, 3.6), dark);
    spine.position.set(0, 2.45, -0.2);
    g.add(spine);

    // Team accent stripe along dorsal spine
    const dorsalStripe = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.14, 2.4), accent);
    dorsalStripe.position.set(0, 2.74, -0.3);
    g.add(dorsalStripe);

    // Angled cockpit nose
    const nose = new THREE.Mesh(new THREE.BoxGeometry(1.75, 1.15, 2.1), hull);
    nose.position.set(0, 1.42, 2.75);
    nose.rotation.x = 0.22;
    g.add(nose);

    const canopy = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.72, 1.75), cockpitGlass);
    canopy.position.set(0, 1.92, 2.45);
    canopy.rotation.x = 0.32;
    g.add(canopy);

    // Chin rotary cannon
    const turretBase = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.42, 0.72), dark);
    turretBase.position.set(0, 0.82, 3.15);
    g.add(turretBase);
    const barrelLen = kind === 'vtol_cas' ? 2.1 : 1.4;
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, barrelLen, 6), gunMat);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.78, 3.55 + barrelLen * 0.4);
    g.add(barrel);

    // Hinged side troop doors (swing upward during 'deploying')
    const doorL = new THREE.Group();
    doorL.position.set(-1.08, 2.05, 0.35);
    const doorMeshL = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.05, 1.65), hull);
    doorMeshL.position.set(0, -0.52, 0);
    const doorTrimL = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.14, 1.65), accent);
    doorTrimL.position.set(0, -0.95, 0);
    doorL.add(doorMeshL, doorTrimL);
    g.add(doorL);

    const doorR = new THREE.Group();
    doorR.position.set(1.08, 2.05, 0.35);
    const doorMeshR = doorMeshL.clone();
    const doorTrimR = doorTrimL.clone();
    doorR.add(doorMeshR, doorTrimR);
    g.add(doorR);

    // High main wings
    const wing = new THREE.Mesh(new THREE.BoxGeometry(8.6, 0.32, 1.45), hull);
    wing.position.set(0, 2.55, 0.15);
    g.add(wing);

    const wingAccent = new THREE.Mesh(new THREE.BoxGeometry(8.4, 0.35, 0.24), accent);
    wingAccent.position.set(0, 2.56, -0.45);
    g.add(wingAccent);

    // Twin pivoting tilt-jet wingtip engine nacelles
    const makeNacelle = (side: -1 | 1) => {
      const nac = new THREE.Group();
      nac.position.set(side * 4.55, 2.55, 0.15);

      const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.58, 0.68, 2.45, 7), dark);
      nac.add(pod);

      const casing = new THREE.Mesh(new THREE.BoxGeometry(1.05, 1.85, 1.15), hull);
      nac.add(casing);

      const topRing = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.5, 0.3, 7), intakeGlow);
      topRing.position.y = 1.28;
      nac.add(topRing);

      const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.58, 0.45, 7), gunMat);
      nozzle.position.y = -1.35;
      nac.add(nozzle);

      const winglet = new THREE.Mesh(new THREE.BoxGeometry(0.16, 1.2, 0.72), hull);
      winglet.position.set(side * 0.68, -0.35, -0.1);
      winglet.rotation.z = side * 0.45;
      nac.add(winglet);

      // Jet exhaust flame cone pointing downward (-Y in nacelle space)
      const flame = new THREE.Mesh(new THREE.ConeGeometry(0.45, 2.6, 6), flameMat.clone());
      flame.rotation.x = Math.PI;
      flame.position.y = -2.75;
      nac.add(flame);

      nac.userData.flame = flame;
      return nac;
    };

    const nacelleL = makeNacelle(-1);
    const nacelleR = makeNacelle(1);
    g.add(nacelleL, nacelleR);

    // Tail boom & twin H-tail stabilizers
    const tailBoom = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.85, 2.8), hull);
    tailBoom.position.set(0, 1.95, -3.45);
    g.add(tailBoom);

    const hStab = new THREE.Mesh(new THREE.BoxGeometry(3.5, 0.18, 0.78), dark);
    hStab.position.set(0, 2.15, -4.55);
    g.add(hStab);

    for (const side of [-1, 1]) {
      const vFin = new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.85, 1.05), hull);
      vFin.position.set(side * 1.75, 2.55, -4.45);
      vFin.rotation.z = side * -0.14;
      g.add(vFin);

      const finTip = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.28, 0.95), accent);
      finTip.position.set(side * 1.86, 3.38, -4.45);
      g.add(finTip);
    }

    // Retractable tricycle landing gear
    const gear = new THREE.Group();
    const wheelGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.24, 8);
    wheelGeo.rotateZ(Math.PI / 2);
    const wheelMat = flatMat(0x181b20, 0.9, 0.05);
    const gearPts: Array<[number, number]> = [
      [0, 2.25],
      [-1.15, -0.75],
      [1.15, -0.75],
    ];
    for (const [gx, gz] of gearPts) {
      const strut = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.78, 0.12), dark);
      strut.position.set(gx, 0.55, gz);
      const wL = new THREE.Mesh(wheelGeo, wheelMat);
      wL.position.set(gx - 0.16, 0.22, gz);
      const wR = new THREE.Mesh(wheelGeo, wheelMat);
      wR.position.set(gx + 0.16, 0.22, gz);
      gear.add(strut, wL, wR);
    }
    g.add(gear);

    // Variant details: CAS gets twin underwing missile pods; UAV transport gets slung white cargo frame
    if (kind === 'vtol_cas') {
      const warheadMat = flatMat(0xff4a38, 0.45, 0.15, 0xaa1a10);
      for (const side of [-1, 1]) {
        const pod = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.65, 1.55), dark);
        pod.position.set(side * 2.45, 2.02, 0.25);
        g.add(pod);
        const tips = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.44, 0.18), warheadMat);
        tips.position.set(side * 2.45, 2.02, 1.05);
        g.add(tips);
      }
    } else if (kind === 'vtol_uav') {
      const cargoMat = flatMat(0xe6ecf0, 0.45, 0.2);
      const cargo = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.68, 2.1), cargoMat);
      cargo.position.set(0, 0.55, -0.15);
      g.add(cargo);
      g.userData.slungCargo = cargo;
    }

    g.userData.nacelleL = nacelleL;
    g.userData.nacelleR = nacelleR;
    g.userData.doorL = doorL;
    g.userData.doorR = doorR;
    g.userData.gear = gear;
    return g;
  }

  private buildKamikazeDroneMesh(colorHex: number): THREE.Group {
    // Compact dark-grey twin-ducted loitering munition drone (matches bottom-left of concept art!)
    const g = new THREE.Group();
    const hull = flatMat(0x3a4048, 0.46, 0.34);
    const dark = flatMat(0x1f242a, 0.5, 0.35);
    const eyeGlow = flatMat(0x63e8ff, 0.4, 0.1, 0x2cc5ff);
    const warheadGlow = flatMat(0xff4d3b, 0.45, 0.15, 0xc92518);
    const accent = flatMat(colorHex, 0.45, 0.2, colorHex);
    const rotorMat = new THREE.MeshBasicMaterial({
      color: 0x99d9f0,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    const core = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.58, 1.45), hull);
    g.add(core);

    const eye = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.12, 8), eyeGlow);
    eye.rotation.x = Math.PI / 2;
    eye.position.set(0, 0.02, 0.74);
    g.add(eye);

    const dorsalFin = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.48, 0.62), dark);
    dorsalFin.position.set(0, 0.48, -0.25);
    dorsalFin.rotation.x = -0.35;
    g.add(dorsalFin);

    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.88, 0.1, 0.55), accent);
    stripe.position.set(0, 0.28, -0.05);
    g.add(stripe);

    const warhead = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.75, 6), warheadGlow);
    warhead.rotation.x = Math.PI / 2;
    warhead.position.set(0, -0.38, 0.32);
    g.add(warhead);

    const rotors: THREE.Mesh[] = [];
    for (const side of [-1, 1]) {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.12, 0.28), dark);
      arm.position.set(side * 0.65, 0.06, -0.05);
      g.add(arm);

      const duct = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.11, 6, 12), hull);
      duct.rotation.x = Math.PI / 2;
      duct.position.set(side * 1.15, 0.08, -0.05);
      g.add(duct);

      const disc = new THREE.Mesh(new THREE.CircleGeometry(0.48, 10), rotorMat);
      disc.rotation.x = -Math.PI / 2;
      disc.position.set(side * 1.15, 0.1, -0.05);
      g.add(disc);
      rotors.push(disc);
    }

    g.userData.rotors = rotors;
    return g;
  }

  createBarbedWireMesh(length: number, colorHex: number): THREE.Group {
    const group = new THREE.Group();
    const postMat = flatMat(0x5d4b3a, 0.9, 0.08);
    const ironMat = flatMat(0x8894a0, 0.48, 0.35);
    const wireMat = flatMat(0xaeb8c2, 0.45, 0.35);
    const tagMat = flatMat(colorHex, 0.4, 0.2);

    const postCount = Math.max(3, Math.round(length / 2.5) + 1);
    for (let i = 0; i < postCount; i++) {
      const z = -length / 2 + (i / (postCount - 1)) * length;
      // Chevaux-de-frise X-frame posts
      const stakeA = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.35, 0.14), postMat);
      stakeA.position.set(0, 0.52, z);
      stakeA.rotation.z = 0.52;
      const stakeB = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.35, 0.14), postMat);
      stakeB.position.set(0, 0.52, z);
      stakeB.rotation.z = -0.52;
      group.add(stakeA, stakeB);

      if (i === 0 || i === postCount - 1) {
        const cap = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.16, 0.24), tagMat);
        cap.position.set(0, 1.05, z);
        group.add(cap);
      }
    }

    // Horizontal spine & coiled barbed wire rings
    const spine = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, length, 5), ironMat);
    spine.rotation.x = Math.PI / 2;
    spine.position.y = 0.55;
    group.add(spine);

    const coilCount = Math.max(6, Math.round(length * 1.1));
    for (let i = 0; i < coilCount; i++) {
      const z = -length / 2 + ((i + 0.5) / coilCount) * length;
      const coil = new THREE.Mesh(new THREE.TorusGeometry(0.46, 0.045, 4, 8), wireMat);
      coil.position.set(((i % 2) * 2 - 1) * 0.14, 0.56, z);
      coil.rotation.y = 0.45 * (i % 2 === 0 ? 1 : -1);
      group.add(coil);
    }

    group.traverse((c) => {
      if (c instanceof THREE.Mesh) {
        c.castShadow = true;
        c.receiveShadow = true;
      }
    });
    return group;
  }

  createTunnelMouthMesh(colorHex: number): THREE.Group {
    const group = new THREE.Group();
    const dirt = flatMat(0x524234, 0.95, 0.05);
    const steel = flatMat(0x596470, 0.5, 0.35);
    const glowColor = colorHex;
    const lanternMat = flatMat(glowColor, 0.42, 0.1, glowColor);

    const berm = new THREE.Mesh(new THREE.CylinderGeometry(2.0, 2.75, 0.85, 8, 1, true), dirt);
    berm.position.y = 0.42;
    group.add(berm);

    const pit = new THREE.Mesh(
      new THREE.CircleGeometry(1.9, 8),
      new THREE.MeshBasicMaterial({ color: 0x0b0c10 })
    );
    pit.rotation.x = -Math.PI / 2;
    pit.position.y = 0.12;
    group.add(pit);

    const pillarL = new THREE.Mesh(new THREE.BoxGeometry(0.45, 1.85, 0.55), steel);
    pillarL.position.set(-1.35, 0.95, -0.7);
    pillarL.rotation.z = -0.15;
    group.add(pillarL);

    const pillarR = new THREE.Mesh(new THREE.BoxGeometry(0.45, 1.85, 0.55), steel);
    pillarR.position.set(1.35, 0.95, -0.7);
    pillarR.rotation.z = 0.15;
    group.add(pillarR);

    const lintel = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.45, 0.7), steel);
    lintel.position.set(0, 1.85, -0.7);
    group.add(lintel);

    const lantern = new THREE.Mesh(new THREE.OctahedronGeometry(0.28, 0), lanternMat);
    lantern.position.set(0, 2.25, -0.7);
    group.add(lantern);

    group.traverse((c) => {
      if (c instanceof THREE.Mesh) {
        c.castShadow = true;
        c.receiveShadow = true;
      }
    });
    return group;
  }

  private buildProceduralUnit(modelId: string, colorHex: number): THREE.Group {
    const teamHighlight = colorHex;

    switch (modelId) {
      // ======================== XISCARS ========================
      case 'xiscars_tech': {
        const g = new THREE.Group();
        const suit = flatMat(0xdfe6ea, 0.55, 0.15);
        const dark = flatMat(0x39424a, 0.5, 0.3);
        const visor = flatMat(0x4fd5ff, 0.4, 0.1, 0x2aa8d6);
        const accent = flatMat(teamHighlight, 0.45, 0.2, teamHighlight);
        const legL = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.8, 0.24), suit);
        legL.position.set(-0.15, 0.4, 0);
        const legR = legL.clone();
        legR.position.x = 0.15;
        g.add(legL, legR);
        const torso = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.7, 0.34), suit);
        torso.position.y = 1.15;
        g.add(torso);
        const pack = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.5, 0.22), dark);
        pack.position.set(0, 1.2, -0.28);
        g.add(pack);
        const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.1, 0.36), accent);
        stripe.position.y = 1.4;
        g.add(stripe);
        const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 6, 5), suit);
        head.position.y = 1.72;
        g.add(head);
        const vis = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.1, 0.1), visor);
        vis.position.set(0, 1.74, 0.17);
        g.add(vis);
        const tool = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.55), dark);
        tool.position.set(0.34, 1.1, 0.3);
        g.add(tool);
        return g;
      }

      case 'xiscars_active': {
        // Lobotomized Active: pale, hunched, blank white mask, grey fatigues
        const g = new THREE.Group();
        const cloth = flatMat(0x8d959c, 0.8, 0.05);
        const skin = flatMat(0xd8d2c8, 0.7, 0.05);
        const mask = flatMat(0xf4f6f7, 0.5, 0.1);
        const port = flatMat(0x4fd5ff, 0.4, 0.1, 0x2aa8d6);
        const dark = flatMat(0x2e353b, 0.5, 0.3);
        const accent = flatMat(teamHighlight, 0.45, 0.2, teamHighlight);
        const legL = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.78, 0.26), cloth);
        legL.position.set(-0.16, 0.39, 0);
        const legR = legL.clone();
        legR.position.x = 0.16;
        g.add(legL, legR);
        const torso = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.78, 0.38), cloth);
        torso.position.set(0, 1.15, 0.03);
        torso.rotation.x = 0.12;
        g.add(torso);
        const band = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.1, 0.42), accent);
        band.position.set(0, 1.42, 0.04);
        g.add(band);
        const head = new THREE.Mesh(new THREE.SphereGeometry(0.21, 6, 5), skin);
        head.position.set(0, 1.68, 0.1);
        g.add(head);
        const face = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.06), mask);
        face.position.set(0, 1.66, 0.28);
        g.add(face);
        const implant = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.08), port);
        implant.position.set(0, 1.84, 0.12);
        g.add(implant);
        const rifle = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.12, 0.85), dark);
        rifle.position.set(0.28, 1.1, 0.4);
        g.add(rifle);
        return g;
      }

      case 'xiscars_guard': {
        // Human elite: sleek white-and-cyan armor, helmet, long lasgun
        const g = new THREE.Group();
        const armor = flatMat(0xf0f4f6, 0.4, 0.3);
        const under = flatMat(0x2a3138, 0.5, 0.3);
        const glow = flatMat(0x4fd5ff, 0.4, 0.1, 0x2aa8d6);
        const accent = flatMat(teamHighlight, 0.45, 0.2, teamHighlight);
        const legL = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.82, 0.26), under);
        legL.position.set(-0.15, 0.41, 0);
        const legR = legL.clone();
        legR.position.x = 0.15;
        g.add(legL, legR);
        const shinL = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.34, 0.3), armor);
        shinL.position.set(-0.15, 0.3, 0.02);
        const shinR = shinL.clone();
        shinR.position.x = 0.15;
        g.add(shinL, shinR);
        const chest = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.74, 0.42), armor);
        chest.position.y = 1.2;
        g.add(chest);
        const core = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 0.06), glow);
        core.position.set(0, 1.28, 0.23);
        g.add(core);
        const padL = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.2, 0.36), accent);
        padL.position.set(-0.45, 1.5, 0);
        const padR = padL.clone();
        padR.position.x = 0.45;
        g.add(padL, padR);
        const helm = new THREE.Mesh(new THREE.SphereGeometry(0.23, 6, 5), armor);
        helm.position.y = 1.78;
        g.add(helm);
        const vis = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.09, 0.1), glow);
        vis.position.set(0, 1.78, 0.2);
        g.add(vis);
        const gun = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.14, 1.15), under);
        gun.position.set(0.3, 1.2, 0.5);
        g.add(gun);
        const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.12, 6), glow);
        lens.rotation.x = Math.PI / 2;
        lens.position.set(0.3, 1.2, 1.1);
        g.add(lens);
        return g;
      }

      case 'xiscars_automaton': {
        // Tall fast bipedal combat construct with rail cannon + micro-missile pods
        const g = new THREE.Group();
        const shell = flatMat(0xe9eef1, 0.42, 0.3);
        const darkMetal = flatMat(0x2b3238, 0.45, 0.35);
        const glow = flatMat(0x4fd5ff, 0.4, 0.1, 0x2aa8d6);
        const accent = flatMat(teamHighlight, 0.45, 0.2, teamHighlight);

        for (const sx of [-1, 1]) {
          const thigh = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1.7, 0.7), darkMetal);
          thigh.position.set(sx * 0.95, 2.1, -0.1);
          thigh.rotation.x = 0.25;
          g.add(thigh);
          const shin = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1.9, 0.55), shell);
          shin.position.set(sx * 0.95, 0.95, 0.35);
          shin.rotation.x = -0.35;
          g.add(shin);
          const foot = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.3, 1.5), darkMetal);
          foot.position.set(sx * 0.95, 0.15, 0.6);
          g.add(foot);
        }

        const pelvis = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.8, 1.4), darkMetal);
        pelvis.position.y = 3.0;
        g.add(pelvis);
        const torso = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.6, 1.7), shell);
        torso.position.y = 4.1;
        g.add(torso);
        const reactor = new THREE.Mesh(new THREE.OctahedronGeometry(0.55, 0), glow);
        reactor.position.set(0, 4.15, 0.95);
        g.add(reactor);
        const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.22, 1.8), accent);
        stripe.position.y = 4.75;
        g.add(stripe);
        const head = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.6, 0.9), darkMetal);
        head.position.set(0, 5.2, 0.15);
        g.add(head);
        const eye = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.14, 0.1), glow);
        eye.position.set(0, 5.22, 0.62);
        g.add(eye);

        // Rail cannon (right arm) + micro-missile pods (left shoulder)
        const rail = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 4.2), darkMetal);
        rail.position.set(1.7, 4.0, 1.6);
        g.add(rail);
        const railGlow = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.1, 3.2), glow);
        railGlow.position.set(1.7, 4.22, 1.4);
        g.add(railGlow);
        const pod = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.7, 1.1), shell);
        pod.position.set(-1.7, 4.8, 0.2);
        g.add(pod);
        return g;
      }

      // ======================== FELSWAND ========================
      case 'xiscars_uav': {
        // 4-wheeled autonomous white-and-gunmetal combat buggy with autocannon + side red-tipped micro-missile pod
        const g = new THREE.Group();
        const armor = flatMat(0xe6ecf0, 0.44, 0.25);
        const dark = flatMat(0x2d333a, 0.52, 0.34);
        const rubber = flatMat(0x1b1e23, 0.92, 0.05);
        const hub = flatMat(0x8894a0, 0.45, 0.35);
        const headlight = flatMat(0x7beeff, 0.4, 0.1, 0x3ec8ff);
        const warhead = flatMat(0xd93c2e, 0.46, 0.18, 0x8f1c12);
        const accent = flatMat(teamHighlight, 0.45, 0.22, teamHighlight);

        // 4 chunky off-road wheels
        const wheelGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.34, 10);
        wheelGeo.rotateZ(Math.PI / 2);
        const hubGeo = new THREE.CylinderGeometry(0.18, 0.18, 0.36, 6);
        hubGeo.rotateZ(Math.PI / 2);
        const wheelPositions: Array<[number, number]> = [
          [-0.78, 0.72],
          [0.78, 0.72],
          [-0.78, -0.72],
          [0.78, -0.72],
        ];
        for (const [wx, wz] of wheelPositions) {
          const w = new THREE.Mesh(wheelGeo, rubber);
          w.position.set(wx, 0.42, wz);
          const h = new THREE.Mesh(hubGeo, hub);
          h.position.set(wx, 0.42, wz);
          g.add(w, h);
        }

        // Dark lower chassis & axles
        const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.36, 1.85), dark);
        chassis.position.set(0, 0.54, 0);
        g.add(chassis);

        // Sloped white armored hull & hood (+Z forward)
        const hull = new THREE.Mesh(new THREE.BoxGeometry(1.32, 0.46, 1.65), armor);
        hull.position.set(0, 0.86, -0.06);
        g.add(hull);

        const hood = new THREE.Mesh(new THREE.BoxGeometry(1.16, 0.34, 0.78), armor);
        hood.position.set(0, 0.78, 0.78);
        hood.rotation.x = 0.28;
        g.add(hood);

        // Front bumper & twin cyan headlights
        const bumper = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.22, 0.22), dark);
        bumper.position.set(0, 0.56, 1.12);
        g.add(bumper);

        for (const side of [-1, 1]) {
          const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.14, 0.12), headlight);
          lamp.position.set(side * 0.48, 0.88, 0.94);
          g.add(lamp);
        }

        // Team accent stripe along flanks
        const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.1, 1.15), accent);
        stripe.position.set(0, 0.86, -0.08);
        g.add(stripe);

        // Central turret with twin white cheek guards + central autocannon
        const turretBase = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.52, 0.24, 8), dark);
        turretBase.position.set(0, 1.18, -0.1);
        g.add(turretBase);

        for (const side of [-1, 1]) {
          const cheek = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.62, 0.72), armor);
          cheek.position.set(side * 0.34, 1.56, -0.08);
          g.add(cheek);
        }

        const gunBreech = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.34, 0.65), dark);
        gunBreech.position.set(0, 1.56, 0.0);
        g.add(gunBreech);

        const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 1.45, 6), dark);
        barrel.rotation.x = Math.PI / 2;
        barrel.position.set(0, 1.56, 0.88);
        g.add(barrel);

        // Right-side micro-missile pod with red warhead tips
        const pod = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.52, 0.66), armor);
        pod.position.set(-0.68, 1.62, -0.14);
        g.add(pod);
        for (const my of [-0.12, 0.12]) {
          for (const mx of [-0.1, 0.1]) {
            const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.1, 6), warhead);
            tip.rotation.x = Math.PI / 2;
            tip.position.set(-0.68 + mx, 1.62 + my, 0.22);
            g.add(tip);
          }
        }

        // Rear radio whip antenna
        const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.03, 1.15, 5), dark);
        antenna.position.set(-0.42, 1.65, -0.78);
        g.add(antenna);

        // Single larger armored combat UAV
        g.scale.setScalar(1.65);
        return g;
      }

      case 'felswand_sapper': {
        const g = new THREE.Group();
        const fur = flatMat(0x3a2e28, 0.92, 0.05);
        const steel = flatMat(0x63707d, 0.5, 0.35);
        const copper = flatMat(0xd47c2a, 0.45, 0.35);
        const snout = flatMat(0xc77d70, 0.75, 0.05);
        const accent = flatMat(teamHighlight, 0.45, 0.2, teamHighlight);

        const legL = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.48, 0.3), fur);
        legL.position.set(-0.2, 0.24, 0);
        const legR = legL.clone();
        legR.position.x = 0.2;
        g.add(legL, legR);

        const torso = new THREE.Mesh(new THREE.DodecahedronGeometry(0.48, 0), steel);
        torso.scale.set(1.05, 0.95, 0.85);
        torso.position.y = 0.82;
        g.add(torso);

        // Engineering fuel/tool backpack
        const pack = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.62, 0.36), copper);
        pack.position.set(0, 0.9, -0.42);
        g.add(pack);

        const pauldrons = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.24, 0.56), copper);
        pauldrons.position.y = 1.08;
        g.add(pauldrons);

        const badge = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.14, 0.58), accent);
        badge.position.y = 1.12;
        g.add(badge);

        const head = new THREE.Mesh(new THREE.DodecahedronGeometry(0.29, 0), fur);
        head.position.set(0, 1.32, 0.06);
        g.add(head);

        const helm = new THREE.Mesh(new THREE.ConeGeometry(0.35, 0.26, 6), steel);
        helm.position.set(0, 1.52, 0.04);
        g.add(helm);

        const nose = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.22, 5), snout);
        nose.rotation.x = Math.PI / 2;
        nose.position.set(0, 1.3, 0.35);
        g.add(nose);

        // Shovel-axe weapon
        const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.15, 5), copper);
        shaft.rotation.x = Math.PI * 0.35;
        shaft.position.set(0.42, 0.88, 0.36);
        g.add(shaft);

        const blade = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.32, 0.08), steel);
        blade.position.set(0.42, 1.12, 0.8);
        blade.rotation.x = Math.PI * 0.35;
        g.add(blade);

        return g;
      }

      case 'felswand_rifle': {
        const g = new THREE.Group();
        const fur = flatMat(0x362a23, 0.92, 0.05);
        const steel = flatMat(0x586674, 0.48, 0.35);
        const bronze = flatMat(0xc97626, 0.45, 0.35);
        const gunMetal = flatMat(0x3a4048, 0.5, 0.35);
        const goggles = flatMat(0xffae33, 0.42, 0.1, 0xd46a10);
        const accent = flatMat(teamHighlight, 0.45, 0.2, teamHighlight);

        const legL = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.5, 0.32), steel);
        legL.position.set(-0.2, 0.25, 0);
        const legR = legL.clone();
        legR.position.x = 0.2;
        g.add(legL, legR);

        const torso = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.72, 0.54), steel);
        torso.position.y = 0.86;
        g.add(torso);

        const chestPlate = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.3, 0.58), bronze);
        chestPlate.position.y = 1.04;
        g.add(chestPlate);

        const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.14, 0.62), accent);
        stripe.position.y = 1.06;
        g.add(stripe);

        const head = new THREE.Mesh(new THREE.DodecahedronGeometry(0.28, 0), fur);
        head.position.set(0, 1.38, 0.05);
        g.add(head);

        const helm = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.36, 0.28, 7), bronze);
        helm.position.set(0, 1.56, 0.02);
        g.add(helm);

        const visor = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.1, 0.14), goggles);
        visor.position.set(0, 1.42, 0.28);
        g.add(visor);

        // Riveted assault bolt carbine
        const stock = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.18, 0.75), gunMetal);
        stock.position.set(0.38, 0.94, 0.36);
        g.add(stock);

        const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.055, 0.85, 6), steel);
        barrel.rotation.x = Math.PI / 2;
        barrel.position.set(0.38, 0.96, 0.95);
        g.add(barrel);

        return g;
      }

      case 'felswand_guard': {
        const g = new THREE.Group();
        const darkSteel = flatMat(0x46515c, 0.44, 0.35);
        const bronze = flatMat(0xd9842c, 0.44, 0.35);
        const fur = flatMat(0x2e241f, 0.9, 0.05);
        const visor = flatMat(0xffaa33, 0.42, 0.1, 0xd46a10);

        const legs = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.55, 0.52), darkSteel);
        legs.position.y = 0.28;
        g.add(legs);

        const cuirass = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.78, 0.72), darkSteel);
        cuirass.position.y = 0.92;
        g.add(cuirass);

        const shoulderL = new THREE.Mesh(new THREE.DodecahedronGeometry(0.32, 0), bronze);
        shoulderL.position.set(-0.56, 1.18, 0);
        const shoulderR = shoulderL.clone();
        shoulderR.position.x = 0.56;
        g.add(shoulderL, shoulderR);

        const shield = new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.05, 0.76), darkSteel);
        shield.position.set(-0.62, 0.88, 0.35);
        shield.rotation.y = 0.35;
        g.add(shield);

        const shieldTrim = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.22, 0.78), bronze);
        shieldTrim.position.set(-0.62, 1.05, 0.35);
        shieldTrim.rotation.y = 0.35;
        g.add(shieldTrim);

        const helm = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.36, 0.46, 6), darkSteel);
        helm.position.set(0, 1.52, 0.05);
        g.add(helm);

        const slit = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.09, 0.12), visor);
        slit.position.set(0, 1.54, 0.32);
        g.add(slit);

        const gun = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.22, 0.95), fur);
        gun.position.set(0.45, 0.95, 0.52);
        g.add(gun);

        g.scale.setScalar(1.08);
        return g;
      }

      case 'felswand_mortar': {
        const g = new THREE.Group();
        const steel = flatMat(0x5a6570, 0.48, 0.35);
        const copper = flatMat(0xd47822, 0.44, 0.35);
        const fur = flatMat(0x3a2e28, 0.9, 0.05);

        const body = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.72, 0.52), steel);
        body.position.set(-0.28, 0.55, -0.22);
        g.add(body);

        const head = new THREE.Mesh(new THREE.DodecahedronGeometry(0.24, 0), fur);
        head.position.set(-0.28, 1.08, -0.2);
        g.add(head);

        const base = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.5, 0.16, 6), steel);
        base.position.set(0.22, 0.08, 0.22);
        g.add(base);

        const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.24, 1.15, 7), copper);
        barrel.position.set(0.22, 0.66, 0.35);
        barrel.rotation.x = 0.52;
        g.add(barrel);

        const muzzle = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.2, 0.22, 7), steel);
        muzzle.position.set(0.22, 1.1, 0.62);
        muzzle.rotation.x = 0.52;
        g.add(muzzle);

        return g;
      }

      case 'felswand_transport':
      case 'felswand_drill': {
        // Taladro de Transporte y Asalto (APC with armored side troop hatches + huge front auger)
        const g = new THREE.Group();
        const hullSteel = flatMat(0x556270, 0.46, 0.35);
        const treadMat = flatMat(0x23272c, 0.9, 0.25);
        const copper = flatMat(0xd97724, 0.44, 0.35);
        const furnaceGlow = flatMat(0xff7722, 0.42, 0.1, 0xe85510);
        const drillSteel = flatMat(0x9aa7b5, 0.42, 0.35);
        const teamStripe = flatMat(teamHighlight, 0.45, 0.2, teamHighlight);

        // Twin heavy armored tracks
        const trackL = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.92, 4.1), treadMat);
        trackL.position.set(-1.35, 0.46, -0.25);
        const trackR = trackL.clone();
        trackR.position.x = 1.35;
        g.add(trackL, trackR);

        // Long riveted troop carrier hull
        const hull = new THREE.Mesh(new THREE.BoxGeometry(2.25, 1.35, 3.75), hullSteel);
        hull.position.set(0, 1.12, -0.35);
        g.add(hull);

        // Armored side flank deployment doors (lore signature!)
        const doorL = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.95, 1.85), copper);
        doorL.position.set(-1.18, 1.18, -0.55);
        const doorR = doorL.clone();
        doorR.position.x = 1.18;
        g.add(doorL, doorR);

        // Raised armored roof bay + cupola MG
        const roof = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.58, 2.5), copper);
        roof.position.set(0, 2.02, -0.5);
        g.add(roof);

        const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.16, 0.42), teamStripe);
        stripe.position.set(0, 2.34, -0.5);
        g.add(stripe);

        // Twin coaxial cupola gun
        const mg = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 1.15, 6), treadMat);
        mg.rotation.x = Math.PI / 2;
        mg.position.set(0, 2.36, 0.65);
        g.add(mg);

        // Rear furnace exhausts
        const stackL = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 1.05, 6), hullSteel);
        stackL.position.set(-0.82, 2.1, -1.95);
        const stackR = stackL.clone();
        stackR.position.x = 0.82;
        g.add(stackL, stackR);

        const vent = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.44, 0.2), furnaceGlow);
        vent.position.set(0, 1.15, -2.28);
        g.add(vent);

        // Colossal spinning conical front drill!
        const drillGroup = new THREE.Group();
        drillGroup.position.set(0, 1.08, 2.45);
        const cone = new THREE.Mesh(new THREE.ConeGeometry(1.12, 2.45, 7), drillSteel);
        cone.rotation.x = Math.PI / 2;
        drillGroup.add(cone);
        for (let i = 0; i < 3; i++) {
          const ring = new THREE.Mesh(
            new THREE.TorusGeometry(0.96 - i * 0.26, 0.09, 4, 7),
            copper
          );
          ring.position.z = -0.65 + i * 0.6;
          drillGroup.add(ring);
        }
        g.add(drillGroup);
        g.userData.drillCone = drillGroup;

        return g;
      }

      case 'felswand_breacher': {
        // Tanque Taladro Rompemuros (Heavy bunker-buster siege tank + demolition cannon + flamethrowers!)
        const g = new THREE.Group();
        const darkHull = flatMat(0x414b56, 0.46, 0.35);
        const treadMat = flatMat(0x1f2328, 0.9, 0.25);
        const copper = flatMat(0xd96b1f, 0.44, 0.35);
        const drillSteel = flatMat(0xb0bcc9, 0.42, 0.35);
        const flameGlow = flatMat(0xff6b1a, 0.42, 0.1, 0xf04808);
        const teamStripe = flatMat(teamHighlight, 0.45, 0.2, teamHighlight);

        // Massive wide siege tracks
        const trackL = new THREE.Mesh(new THREE.BoxGeometry(0.95, 1.05, 4.1), treadMat);
        trackL.position.set(-1.62, 0.52, -0.2);
        const trackR = trackL.clone();
        trackR.position.x = 1.62;
        g.add(trackL, trackR);

        // Thick sloped bunker-buster hull
        const hull = new THREE.Mesh(new THREE.BoxGeometry(2.65, 1.45, 3.65), darkHull);
        hull.position.set(0, 1.18, -0.25);
        g.add(hull);

        // Heavy side armor skirts
        const skirtL = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.72, 3.7), copper);
        skirtL.position.set(-2.06, 0.92, -0.2);
        const skirtR = skirtL.clone();
        skirtR.position.x = 2.06;
        g.add(skirtL, skirtR);

        // Casemate turret with short wide-bore demolition mortar cannon
        const casemate = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.45, 0.95, 6), darkHull);
        casemate.position.set(0, 2.3, -0.25);
        g.add(casemate);

        const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.18, 0.42), teamStripe);
        stripe.position.set(0, 2.8, -0.25);
        g.add(stripe);

        const demoCannon = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.44, 1.85, 8), copper);
        demoCannon.rotation.x = Math.PI / 2 - 0.12;
        demoCannon.position.set(0, 2.38, 1.2);
        g.add(demoCannon);

        const muzzleRing = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.46, 0.26, 8), treadMat);
        muzzleRing.rotation.x = Math.PI / 2 - 0.12;
        muzzleRing.position.set(0, 2.48, 2.05);
        g.add(muzzleRing);

        // Twin flank flamethrower sponsons with glowing pilot igniters!
        for (const side of [-1, 1]) {
          const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.15, 1.45, 6), darkHull);
          nozzle.rotation.x = Math.PI / 2;
          nozzle.position.set(side * 1.48, 1.48, 1.35);
          g.add(nozzle);

          const pilot = new THREE.Mesh(new THREE.OctahedronGeometry(0.18, 0), flameGlow);
          pilot.position.set(side * 1.48, 1.48, 2.15);
          g.add(pilot);
        }

        // Reinforced colossal siege auger!
        const drillGroup = new THREE.Group();
        drillGroup.position.set(0, 1.05, 2.55);
        const cone = new THREE.Mesh(new THREE.ConeGeometry(1.3, 2.35, 8), drillSteel);
        cone.rotation.x = Math.PI / 2;
        drillGroup.add(cone);
        for (let i = 0; i < 4; i++) {
          const ring = new THREE.Mesh(
            new THREE.TorusGeometry(1.15 - i * 0.25, 0.11, 4, 8),
            copper
          );
          ring.position.z = -0.75 + i * 0.48;
          drillGroup.add(ring);
        }
        g.add(drillGroup);
        g.userData.drillCone = drillGroup;

        return g;
      }

      // ======================== VESP ========================
      case 'vesp_sapper': {
        const g = new THREE.Group();
        const chitin = flatMat(0x281e30, 0.44, 0.32);
        const olive = flatMat(0x5d6e4c, 0.55, 0.2);
        const acid = flatMat(0x66f062, 0.42, 0.1, 0x32b52f);
        const metal = flatMat(0x7c868f, 0.45, 0.35);
        const accent = flatMat(teamHighlight, 0.45, 0.2, teamHighlight);

        const legL = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.05, 0.72, 5), chitin);
        legL.position.set(-0.15, 0.36, 0);
        const legR = legL.clone();
        legR.position.x = 0.15;
        g.add(legL, legR);

        const torso = new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.76, 5), chitin);
        torso.rotation.x = Math.PI;
        torso.position.y = 1.05;
        g.add(torso);

        // Pressurized chemical/tool tank on back
        const canister = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.62, 6), olive);
        canister.position.set(0, 1.12, -0.32);
        g.add(canister);

        const gauge = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.14, 0.1), accent);
        gauge.position.set(0, 1.38, -0.32);
        g.add(gauge);

        const head = new THREE.Mesh(new THREE.OctahedronGeometry(0.21, 0), chitin);
        head.position.set(0, 1.56, 0.06);
        g.add(head);

        const visor = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.09, 0.12), acid);
        visor.position.set(0, 1.58, 0.23);
        g.add(visor);

        // Wire-cutter & gas projector nozzle
        const tool = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, 0.92), metal);
        tool.position.set(0.32, 1.05, 0.44);
        g.add(tool);

        return g;
      }

      case 'vesp_levy': {
        const g = new THREE.Group();
        const chitin = flatMat(0x281c2e, 0.42, 0.35);
        const crimson = flatMat(0xa31f42, 0.5, 0.2);
        const eyes = flatMat(0x63f068, 0.42, 0.1, 0x3ec745);
        const spearMat = flatMat(0x88999e, 0.42, 0.35);

        const legL = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.05, 0.78, 5), chitin);
        legL.position.set(-0.15, 0.39, 0);
        const legR = legL.clone();
        legR.position.x = 0.15;
        g.add(legL, legR);

        const torso = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.82, 5), chitin);
        torso.rotation.x = Math.PI;
        torso.position.y = 1.12;
        g.add(torso);

        const sash = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.24, 0.32), crimson);
        sash.position.y = 1.32;
        g.add(sash);

        const head = new THREE.Mesh(new THREE.OctahedronGeometry(0.22, 0), chitin);
        head.scale.set(0.85, 1.2, 1.1);
        head.position.set(0, 1.66, 0.06);
        g.add(head);

        const visor = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.08, 0.12), eyes);
        visor.position.set(0, 1.68, 0.24);
        g.add(visor);

        const spear = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.85, 5), spearMat);
        spear.rotation.x = Math.PI * 0.32;
        spear.position.set(0.32, 1.18, 0.45);
        g.add(spear);

        return g;
      }

      case 'vesp_elite': {
        const g = new THREE.Group();
        const obsidian = flatMat(0x201529, 0.42, 0.35);
        const crimson = flatMat(0xb51d46, 0.44, 0.22);
        const gold = flatMat(0xeab53f, 0.42, 0.35);
        const railGlow = flatMat(0x5ef572, 0.42, 0.1, 0x2ec741);
        const gunSteel = flatMat(0x4b5563, 0.45, 0.35);

        const legL = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.06, 0.85, 5), obsidian);
        legL.position.set(-0.18, 0.42, 0);
        const legR = legL.clone();
        legR.position.x = 0.18;
        g.add(legL, legR);

        const torso = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.78, 0.38), obsidian);
        torso.position.y = 1.18;
        g.add(torso);

        const cape = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.92, 0.1), crimson);
        cape.position.set(0, 1.05, -0.26);
        cape.rotation.x = 0.16;
        g.add(cape);

        const pauldrons = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.22, 0.4), gold);
        pauldrons.position.y = 1.5;
        g.add(pauldrons);

        const head = new THREE.Mesh(new THREE.OctahedronGeometry(0.24, 0), obsidian);
        head.scale.set(0.9, 1.15, 1.1);
        head.position.set(0, 1.78, 0.05);
        g.add(head);

        const crestL = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.48, 4), gold);
        crestL.position.set(-0.14, 2.08, -0.04);
        crestL.rotation.z = 0.25;
        const crestR = crestL.clone();
        crestR.position.x = 0.14;
        crestR.rotation.z = -0.25;
        g.add(crestL, crestR);

        const visor = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.09, 0.14), railGlow);
        visor.position.set(0, 1.8, 0.25);
        g.add(visor);

        const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.2, 0.85), gunSteel);
        receiver.position.set(0.32, 1.24, 0.45);
        g.add(receiver);

        const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.07, 1.85, 6), obsidian);
        barrel.rotation.x = Math.PI / 2;
        barrel.position.set(0.32, 1.26, 1.35);
        g.add(barrel);

        const coil = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.08, 1.1), railGlow);
        coil.position.set(0.32, 1.34, 1.12);
        g.add(coil);

        const muzzle = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.14, 0.22), gold);
        muzzle.position.set(0.32, 1.26, 2.25);
        g.add(muzzle);

        g.scale.setScalar(1.06);
        return g;
      }

      case 'vesp_celadora': {
        const g = new THREE.Group();
        const obsidian = flatMat(0x1b1222, 0.42, 0.35);
        const royalCrimson = flatMat(0xd41c44, 0.44, 0.25, 0x4a0616);
        const gold = flatMat(0xf0b840, 0.42, 0.35);
        const eyes = flatMat(0x7dff78, 0.42, 0.1, 0x45d649);

        const robe = new THREE.Mesh(new THREE.ConeGeometry(0.4, 1.15, 6), royalCrimson);
        robe.position.y = 0.58;
        g.add(robe);

        const chest = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.68, 0.4), obsidian);
        chest.position.y = 1.32;
        g.add(chest);

        const shoulders = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.2, 0.36), gold);
        shoulders.position.y = 1.62;
        g.add(shoulders);

        const head = new THREE.Mesh(new THREE.OctahedronGeometry(0.24, 0), obsidian);
        head.position.set(0, 1.88, 0.05);
        g.add(head);

        const crown = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.68, 4), gold);
        crown.position.set(0, 2.3, -0.02);
        g.add(crown);

        const visor = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.09, 0.14), eyes);
        visor.position.set(0, 1.88, 0.24);
        g.add(visor);

        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 2.5, 5), gold);
        pole.position.set(-0.22, 2.1, -0.28);
        g.add(pole);

        const banner = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.95, 0.06), royalCrimson);
        banner.position.set(-0.22, 2.85, -0.28);
        g.add(banner);

        const blade = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.9, 0.16), gold);
        blade.rotation.x = Math.PI * 0.35;
        blade.position.set(0.45, 1.4, 0.42);
        g.add(blade);

        return g;
      }

      case 'vesp_fumigador': {
        // Caminante Fumigador (matches user's concept blueprint: 6 spider legs, armored front cab + MG, huge pressurized green toxic tank abdomen + rear nozzles!)
        const g = new THREE.Group();
        const oliveArmor = flatMat(0x5c6e53, 0.52, 0.28);
        const darkMetal = flatMat(0x2f363d, 0.55, 0.35);
        const tankGreen = flatMat(0x6c8756, 0.48, 0.22);
        const brass = flatMat(0x9c7b46, 0.46, 0.35);
        const glassMat = flatMat(0x8bd4ff, 0.42, 0.2, 0x1d4f73);
        const toxicGlow = flatMat(0x63f560, 0.42, 0.1, 0x2ec736);

        // Armored front cockpit cab
        const cab = new THREE.Mesh(new THREE.BoxGeometry(1.35, 1.15, 1.45), oliveArmor);
        cab.position.set(0, 1.88, 1.25);
        g.add(cab);

        const cabSlant = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.55, 1.1), oliveArmor);
        cabSlant.position.set(0, 2.58, 1.05);
        cabSlant.rotation.x = 0.22;
        g.add(cabSlant);

        const windshield = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.36, 0.22), glassMat);
        windshield.position.set(0, 2.48, 1.62);
        windshield.rotation.x = -0.3;
        g.add(windshield);

        // Underslung heavy defensive MG
        const mgMount = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.34, 0.72), darkMetal);
        mgMount.position.set(0, 1.18, 1.72);
        g.add(mgMount);
        const mgBarrel = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 1.35, 6), darkMetal);
        mgBarrel.rotation.x = Math.PI / 2;
        mgBarrel.position.set(0, 1.15, 2.45);
        g.add(mgBarrel);

        // Huge bulbous pressurized toxic gas tank abdomen!
        const tank = new THREE.Mesh(new THREE.SphereGeometry(1.42, 9, 7), tankGreen);
        tank.scale.set(0.95, 0.88, 1.48);
        tank.position.set(0, 2.25, -1.15);
        g.add(tank);

        // Ribbed pressure bands around tank
        for (const zOff of [-0.25, -1.15, -2.05]) {
          const band = new THREE.Mesh(new THREE.TorusGeometry(1.26, 0.1, 5, 9), brass);
          band.position.set(0, 2.25, zOff);
          g.add(band);
        }

        // High-pressure hoses connecting cab to tank
        for (const side of [-1, 1]) {
          const hose = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 1.5, 5), darkMetal);
          hose.rotation.x = Math.PI / 2 - 0.18;
          hose.position.set(side * 0.92, 2.02, 0.12);
          g.add(hose);
        }

        // 4 rear gas dispersion valves/nozzles with eerie toxic glow
        const nozzleOffsets: Array<[number, number]> = [
          [-0.45, 2.55],
          [0.45, 2.55],
          [-0.45, 1.95],
          [0.45, 1.95],
        ];
        for (const [nx, ny] of nozzleOffsets) {
          const noz = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.22, 0.65, 6), darkMetal);
          noz.rotation.x = Math.PI / 2;
          noz.position.set(nx, ny, -3.15);
          g.add(noz);
          const tip = new THREE.Mesh(new THREE.OctahedronGeometry(0.14, 0), toxicGlow);
          tip.position.set(nx, ny, -3.52);
          g.add(tip);
        }

        // 6 articulated spider legs (3 per side)
        const legs: THREE.Group[] = [];
        const mounts: Array<[number, number, number]> = [
          [-0.9, 1.1, -0.55],
          [0.9, 1.1, 0.55],
          [-1.05, -0.1, -1.45],
          [1.05, -0.1, 1.45],
          [-0.95, -1.35, -2.15],
          [0.95, -1.35, 2.15],
        ];
        for (const [lx, lz, yaw] of mounts) {
          const pivot = new THREE.Group();
          pivot.position.set(lx, 1.55, lz);
          pivot.rotation.y = yaw;

          const upper = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.3, 1.25), darkMetal);
          upper.position.set(0, 0.22, 0.52);
          upper.rotation.x = -0.35;
          pivot.add(upper);

          const lower = new THREE.Mesh(new THREE.BoxGeometry(0.24, 1.85, 0.34), oliveArmor);
          lower.position.set(0, -0.62, 1.12);
          lower.rotation.x = 0.14;
          pivot.add(lower);

          g.add(pivot);
          legs.push(pivot);
        }
        g.userData.walkerLegs = legs;

        return g;
      }

      case 'vesp_hunter':
      case 'vesp_walker': {
        // Hunter (matches user's concept art: tall angular 4-legged ambush mech + glass cockpit + massive long top AT railgun!)
        const g = new THREE.Group();
        const darkSteel = flatMat(0x4a4d52, 0.46, 0.35);
        const crimson = flatMat(0xa32638, 0.48, 0.22);
        const gunMetal = flatMat(0x32373e, 0.44, 0.35);
        const canopyMat = flatMat(0xd9ba78, 0.42, 0.2, 0x5c4618);
        const railGlow = flatMat(0x63f560, 0.42, 0.1, 0x2ec736);

        // Angular raised chassis hull
        const hull = new THREE.Mesh(new THREE.BoxGeometry(1.55, 1.05, 2.15), darkSteel);
        hull.position.set(0, 2.08, -0.15);
        g.add(hull);

        // Crimson dynastic shoulder armor trim
        const trimL = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.52, 1.45), crimson);
        trimL.position.set(-0.85, 2.12, 0.15);
        const trimR = trimL.clone();
        trimR.position.x = 0.85;
        g.add(trimL, trimR);

        // Forward angled armored glass canopy cockpit
        const cockpit = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.92, 1.15), canopyMat);
        cockpit.position.set(0, 2.0, 1.05);
        cockpit.rotation.x = 0.28;
        g.add(cockpit);

        // Twin rear angled exhaust pipes + dynastic pennant antenna
        for (const side of [-0.45, 0.45]) {
          const ex = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 0.85, 6), gunMetal);
          ex.position.set(side, 2.65, -1.25);
          ex.rotation.x = -0.45;
          g.add(ex);
        }
        const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.4, 4), gunMetal);
        antenna.position.set(-0.55, 3.45, -0.95);
        g.add(antenna);
        const flag = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.32, 0.72), crimson);
        flag.position.set(-0.55, 3.92, -1.28);
        g.add(flag);

        // Underslung chin autocannon
        const chinGun = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 1.3, 6), gunMetal);
        chinGun.rotation.x = Math.PI / 2;
        chinGun.position.set(0, 1.32, 1.35);
        g.add(chinGun);

        // ICONIC Massive top-mounted Long-Barreled Anti-Tank Railgun!
        const breech = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.68, 2.1), gunMetal);
        breech.position.set(0, 3.05, -0.2);
        g.add(breech);

        const longBarrel = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.21, 3.9, 7), darkSteel);
        longBarrel.rotation.x = Math.PI / 2;
        longBarrel.position.set(0, 3.06, 2.55);
        g.add(longBarrel);

        const muzzleBrake = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.42, 0.65), gunMetal);
        muzzleBrake.position.set(0, 3.06, 4.45);
        g.add(muzzleBrake);

        const coil = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.12, 2.2), railGlow);
        coil.position.set(0, 3.3, 1.8);
        g.add(coil);

        // 4 tall wide-stanced angular spider legs
        const legs: THREE.Group[] = [];
        const legMounts: Array<[number, number, number]> = [
          [-0.95, 0.75, -0.68],
          [0.95, 0.75, 0.68],
          [-0.95, -0.85, -2.35],
          [0.95, -0.85, 2.35],
        ];
        for (const [lx, lz, yaw] of legMounts) {
          const legPivot = new THREE.Group();
          legPivot.position.set(lx, 1.85, lz);
          legPivot.rotation.y = yaw;

          const upper = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.34, 1.55), gunMetal);
          upper.position.set(0, 0.32, 0.65);
          upper.rotation.x = -0.42;
          legPivot.add(upper);

          const lower = new THREE.Mesh(new THREE.BoxGeometry(0.28, 2.35, 0.36), darkSteel);
          lower.position.set(0, -0.75, 1.38);
          lower.rotation.x = 0.16;
          legPivot.add(lower);

          const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.38, 0.28, 5), crimson);
          foot.position.set(0, -1.85, 1.58);
          legPivot.add(foot);

          g.add(legPivot);
          legs.push(legPivot);
        }
        g.userData.walkerLegs = legs;

        return g;
      }

      case 'vesp_scarab': {
        // Escarabajo de Mando y Asedio (matches user's concept art: heavy low thick-shelled hexapod + huge frontal siege barrel + glowing amber headlights + twin smoking exhausts + raised Celadora pulpit!)
        const g = new THREE.Group();
        const shellMat = flatMat(0x474240, 0.48, 0.35);
        const darkMetal = flatMat(0x28272a, 0.54, 0.35);
        const bronze = flatMat(0x8c5a32, 0.48, 0.35);
        const crimson = flatMat(0xb81d46, 0.45, 0.25);
        const headlightMat = flatMat(0xffd266, 0.42, 0.1, 0xffaa22);
        const gold = flatMat(0xf0b840, 0.42, 0.35);

        // Low, wide, thick-armored domed scarab carapace
        const dome = new THREE.Mesh(new THREE.DodecahedronGeometry(1.95, 1), shellMat);
        dome.scale.set(1.18, 0.72, 1.38);
        dome.position.set(0, 1.65, -0.2);
        g.add(dome);

        // Thick sloped front prow armor shield
        const prow = new THREE.Mesh(new THREE.BoxGeometry(2.45, 1.25, 1.25), shellMat);
        prow.position.set(0, 1.48, 1.55);
        prow.rotation.x = 0.38;
        g.add(prow);

        // Huge central frontal Siege Cannon!
        const siegeMantlet = new THREE.Mesh(new THREE.CylinderGeometry(0.68, 0.78, 0.9, 8), darkMetal);
        siegeMantlet.rotation.x = Math.PI / 2;
        siegeMantlet.position.set(0, 1.25, 2.05);
        g.add(siegeMantlet);

        const siegeBarrel = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.48, 2.25, 8), darkMetal);
        siegeBarrel.rotation.x = Math.PI / 2;
        siegeBarrel.position.set(0, 1.25, 3.05);
        g.add(siegeBarrel);

        // Glowing warm-amber twin headlights flanking prow!
        for (const side of [-1, 1]) {
          const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 0.36, 7), headlightMat);
          lamp.rotation.x = Math.PI / 2;
          lamp.position.set(side * 1.05, 1.72, 2.15);
          g.add(lamp);

          // Twin curved brass industrial exhaust pipes on flanks
          const pipe1 = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.16, 1.35, 6), bronze);
          pipe1.position.set(side * 1.65, 2.52, -0.45);
          pipe1.rotation.z = -side * 0.25;
          pipe1.rotation.x = -0.35;
          const pipe2 = pipe1.clone();
          pipe2.position.z = -1.15;
          g.add(pipe1, pipe2);
        }

        // Raised armored Command Pulpit on top!
        const pulpit = new THREE.Mesh(new THREE.CylinderGeometry(1.05, 1.32, 0.92, 6), shellMat);
        pulpit.position.set(0, 2.95, 0.15);
        g.add(pulpit);

        // Miniature elevated Celadora commander standing inside the pulpit!
        const celBody = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.95, 5), darkMetal);
        celBody.position.set(0, 3.65, 0.15);
        g.add(celBody);

        const celCape = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.72, 0.14), crimson);
        celCape.position.set(0, 3.7, -0.18);
        celCape.rotation.x = 0.45;
        g.add(celCape);

        const celCrown = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.48, 4), gold);
        celCrown.position.set(0, 4.35, 0.15);
        g.add(celCrown);

        // 6 massive armored beetle legs
        const legs: THREE.Group[] = [];
        const legMounts: Array<[number, number, number]> = [
          [-1.55, 1.15, -0.62],
          [1.55, 1.15, 0.62],
          [-1.75, -0.15, -1.52],
          [1.75, -0.15, 1.52],
          [-1.55, -1.45, -2.28],
          [1.55, -1.45, 2.28],
        ];
        for (const [lx, lz, yaw] of legMounts) {
          const pivot = new THREE.Group();
          pivot.position.set(lx, 1.38, lz);
          pivot.rotation.y = yaw;

          const femur = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.42, 1.25), darkMetal);
          femur.position.set(0, 0.18, 0.55);
          femur.rotation.x = -0.32;
          pivot.add(femur);

          const tibia = new THREE.Mesh(new THREE.BoxGeometry(0.36, 1.65, 0.46), shellMat);
          tibia.position.set(0, -0.58, 1.15);
          tibia.rotation.x = 0.14;
          pivot.add(tibia);

          g.add(pivot);
          legs.push(pivot);
        }
        g.userData.walkerLegs = legs;

        return g;
      }

      default: {
        const g = new THREE.Group();
        const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1.5, 1), flatMat(teamHighlight));
        box.position.y = 0.75;
        g.add(box);
        return g;
      }
    }
  }

  // ======================== BUILDINGS ========================
  private buildFelswandHQ(colorHex: number): THREE.Group {
    const g = new THREE.Group();
    const steel = flatMat(0x4f5b66, 0.5, 0.35);
    const darkIron = flatMat(0x303740, 0.6, 0.35);
    const copper = flatMat(0xd47624, 0.45, 0.35);
    const furnace = flatMat(0xff842b, 0.42, 0.1, 0xe85a10);
    const beaconColor = colorHex;
    const beaconMat = flatMat(beaconColor, 0.42, 0.2, beaconColor);

    const base = new THREE.Mesh(new THREE.CylinderGeometry(4.9, 5.8, 2.2, 8), darkIron);
    base.position.y = 1.1;
    g.add(base);

    const upper = new THREE.Mesh(new THREE.CylinderGeometry(3.6, 4.4, 2.1, 8), steel);
    upper.position.y = 3.1;
    g.add(upper);

    for (let i = 0; i < 4; i++) {
      const ang = (i * Math.PI) / 2 + Math.PI / 4;
      const buttress = new THREE.Mesh(new THREE.BoxGeometry(1.5, 3.0, 2.4), copper);
      buttress.position.set(Math.cos(ang) * 3.9, 1.5, Math.sin(ang) * 3.9);
      buttress.rotation.y = -ang;
      g.add(buttress);
    }

    const glow = new THREE.Mesh(new THREE.CylinderGeometry(3.7, 3.7, 0.45, 8), furnace);
    glow.position.y = 2.4;
    g.add(glow);

    const dome = new THREE.Mesh(new THREE.DodecahedronGeometry(1.8, 0), steel);
    dome.position.y = 4.6;
    g.add(dome);

    const chimney1 = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.55, 2.6, 6), darkIron);
    chimney1.position.set(-2.0, 4.9, -1.6);
    const chimney2 = chimney1.clone();
    chimney2.position.set(2.0, 4.9, -1.6);
    g.add(chimney1, chimney2);

    const beacon = new THREE.Mesh(new THREE.OctahedronGeometry(0.65, 0), beaconMat);
    beacon.position.y = 6.5;
    g.add(beacon);

    return g;
  }

  private buildVespHQ(colorHex: number): THREE.Group {
    const g = new THREE.Group();
    const chitin = flatMat(0x271930, 0.44, 0.35);
    const crimson = flatMat(0xa81d42, 0.45, 0.25);
    const toxicCore = flatMat(0x5ef062, 0.42, 0.1, 0x33bf38);
    const gold = flatMat(0xe6b43e, 0.42, 0.35);
    const beaconColor = colorHex;
    const beaconMat = flatMat(beaconColor, 0.42, 0.2, beaconColor);

    const plinth = new THREE.Mesh(new THREE.CylinderGeometry(5.1, 5.9, 1.4, 6), chitin);
    plinth.position.y = 0.7;
    g.add(plinth);

    const midTier = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 4.5, 2.6, 6), crimson);
    midTier.position.y = 2.6;
    g.add(midTier);

    const spire = new THREE.Mesh(new THREE.ConeGeometry(2.6, 5.2, 6), chitin);
    spire.position.y = 6.1;
    g.add(spire);

    for (let i = 0; i < 6; i++) {
      const ang = (i * Math.PI) / 3;
      const rib = new THREE.Mesh(new THREE.ConeGeometry(0.55, 4.6, 4), gold);
      rib.position.set(Math.cos(ang) * 4.2, 2.5, Math.sin(ang) * 4.2);
      rib.rotation.z = Math.cos(ang) * 0.28;
      rib.rotation.x = -Math.sin(ang) * 0.28;
      g.add(rib);
    }

    const core = new THREE.Mesh(new THREE.OctahedronGeometry(1.75, 0), toxicCore);
    core.position.y = 3.2;
    g.add(core);

    const beacon = new THREE.Mesh(new THREE.OctahedronGeometry(0.65, 0), beaconMat);
    beacon.position.y = 9.2;
    g.add(beacon);

    return g;
  }

  private buildFelswandTier2(colorHex: number): THREE.Group {
    // Barracón de Acero (F2)
    const g = new THREE.Group();
    const steel = flatMat(0x525e6a, 0.5, 0.35);
    const darkIron = flatMat(0x313840, 0.6, 0.35);
    const copper = flatMat(0xd47624, 0.45, 0.35);
    const glow = flatMat(0xff922b, 0.42, 0.1, 0xe85a10);
    const beacon = flatMat(colorHex, 0.42, 0.2, colorHex);

    const pad = new THREE.Mesh(new THREE.BoxGeometry(7.2, 0.7, 6.2), darkIron);
    pad.position.y = 0.35;
    g.add(pad);

    const hall = new THREE.Mesh(new THREE.BoxGeometry(6.0, 2.8, 4.8), steel);
    hall.position.y = 2.0;
    g.add(hall);

    for (const x of [-2.2, 0, 2.2]) {
      const rib = new THREE.Mesh(new THREE.BoxGeometry(0.65, 3.2, 5.2), copper);
      rib.position.set(x, 2.1, 0);
      g.add(rib);
    }

    const door = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1.7, 0.35), glow);
    door.position.set(3.0, 1.5, 0);
    g.add(door);

    const orb = new THREE.Mesh(new THREE.OctahedronGeometry(0.48, 0), beacon);
    orb.position.set(0, 4.4, 0);
    g.add(orb);
    return g;
  }

  private buildFelswandTier3(colorHex: number): THREE.Group {
    // Taller de Perforación (F3)
    const g = new THREE.Group();
    const steel = flatMat(0x4b5763, 0.5, 0.35);
    const darkIron = flatMat(0x2a3038, 0.6, 0.35);
    const copper = flatMat(0xd97320, 0.45, 0.35);
    const forgeGlow = flatMat(0xff7722, 0.42, 0.1, 0xe85510);
    const beacon = flatMat(colorHex, 0.42, 0.2, colorHex);

    const pad = new THREE.Mesh(new THREE.BoxGeometry(8.6, 0.7, 7.6), darkIron);
    pad.position.y = 0.35;
    g.add(pad);

    const bay = new THREE.Mesh(new THREE.BoxGeometry(6.8, 3.4, 5.8), steel);
    bay.position.set(-0.4, 2.3, 0);
    g.add(bay);

    // Glowing wide vehicle forge bay
    const gate = new THREE.Mesh(new THREE.BoxGeometry(0.4, 2.6, 3.8), forgeGlow);
    gate.position.set(3.05, 1.9, 0);
    g.add(gate);

    // Tall copper industrial gantry arch + twin chimneys
    const gantry = new THREE.Mesh(new THREE.BoxGeometry(1.0, 4.8, 6.8), copper);
    gantry.position.set(2.4, 2.6, 0);
    g.add(gantry);

    for (const z of [-2.1, 2.1]) {
      const stack = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.58, 3.6, 6), darkIron);
      stack.position.set(-2.6, 4.8, z);
      g.add(stack);
    }

    const orb = new THREE.Mesh(new THREE.OctahedronGeometry(0.55, 0), beacon);
    orb.position.set(2.4, 5.6, 0);
    g.add(orb);
    return g;
  }

  private buildFelswandArsenal(colorHex: number): THREE.Group {
    // Arsenal de Fragua (F4)
    const g = new THREE.Group();
    const steel = flatMat(0x5b6773, 0.48, 0.35);
    const copper = flatMat(0xd97d26, 0.45, 0.35);
    const glow = flatMat(0xffa438, 0.42, 0.1, 0xe86b10);
    const beacon = flatMat(colorHex, 0.42, 0.2, colorHex);

    const base = new THREE.Mesh(new THREE.CylinderGeometry(3.6, 4.2, 1.8, 8), steel);
    base.position.y = 0.9;
    g.add(base);

    const dome = new THREE.Mesh(new THREE.DodecahedronGeometry(2.5, 0), copper);
    dome.scale.y = 0.72;
    dome.position.y = 2.4;
    g.add(dome);

    const ring = new THREE.Mesh(new THREE.TorusGeometry(2.7, 0.25, 5, 10), glow);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 2.0;
    g.add(ring);

    const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.35, 2.8, 5), steel);
    spire.position.y = 4.5;
    g.add(spire);

    const orb = new THREE.Mesh(new THREE.OctahedronGeometry(0.48, 0), beacon);
    orb.position.y = 6.1;
    g.add(orb);
    return g;
  }

  private buildVespTier2(colorHex: number): THREE.Group {
    // Cámara Dinástica (F2)
    const g = new THREE.Group();
    const chitin = flatMat(0x281933, 0.44, 0.35);
    const crimson = flatMat(0xae1f45, 0.46, 0.22);
    const gold = flatMat(0xe6b43e, 0.44, 0.35);
    const toxic = flatMat(0x5ef062, 0.42, 0.1, 0x2ec736);
    const beacon = flatMat(colorHex, 0.42, 0.2, colorHex);

    const base = new THREE.Mesh(new THREE.CylinderGeometry(4.0, 4.6, 1.5, 6), chitin);
    base.position.y = 0.75;
    g.add(base);

    const chamber = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 3.6, 2.4, 6), crimson);
    chamber.position.y = 2.6;
    g.add(chamber);

    for (let i = 0; i < 3; i++) {
      const ang = (i * Math.PI * 2) / 3;
      const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 2.2, 6), toxic);
      pod.position.set(Math.cos(ang) * 3.1, 1.8, Math.sin(ang) * 3.1);
      g.add(pod);
    }

    const crown = new THREE.Mesh(new THREE.ConeGeometry(2.0, 2.6, 6), gold);
    crown.position.y = 4.9;
    g.add(crown);

    const orb = new THREE.Mesh(new THREE.OctahedronGeometry(0.48, 0), beacon);
    orb.position.y = 6.5;
    g.add(orb);
    return g;
  }

  private buildVespTier3(colorHex: number): THREE.Group {
    // Forja Quitina (F3)
    const g = new THREE.Group();
    const chitin = flatMat(0x24162d, 0.44, 0.35);
    const crimson = flatMat(0xa81d42, 0.46, 0.22);
    const gold = flatMat(0xe6b43e, 0.44, 0.35);
    const toxic = flatMat(0x63f560, 0.42, 0.1, 0x33bf38);
    const beacon = flatMat(colorHex, 0.42, 0.2, colorHex);

    const base = new THREE.Mesh(new THREE.CylinderGeometry(4.8, 5.4, 1.2, 6), chitin);
    base.position.y = 0.6;
    g.add(base);

    const dome = new THREE.Mesh(new THREE.DodecahedronGeometry(3.4, 0), crimson);
    dome.scale.set(1.15, 0.85, 1.05);
    dome.position.y = 2.5;
    g.add(dome);

    // 4 curved spider-rib gantry pylons
    for (let i = 0; i < 4; i++) {
      const ang = (i * Math.PI) / 2 + Math.PI / 4;
      const rib = new THREE.Mesh(new THREE.BoxGeometry(0.65, 4.6, 0.9), gold);
      rib.position.set(Math.cos(ang) * 3.8, 2.8, Math.sin(ang) * 3.8);
      rib.rotation.z = Math.cos(ang) * 0.32;
      rib.rotation.x = -Math.sin(ang) * 0.32;
      g.add(rib);
    }

    const vat = new THREE.Mesh(new THREE.OctahedronGeometry(1.3, 0), toxic);
    vat.position.y = 5.1;
    g.add(vat);

    const orb = new THREE.Mesh(new THREE.OctahedronGeometry(0.55, 0), beacon);
    orb.position.y = 6.9;
    g.add(orb);
    return g;
  }

  private buildVespArsenal(colorHex: number): THREE.Group {
    // Arsenal Dinástico (F4)
    const g = new THREE.Group();
    const chitin = flatMat(0x251730, 0.44, 0.35);
    const olive = flatMat(0x5e7850, 0.5, 0.22);
    const toxic = flatMat(0x70ff66, 0.42, 0.1, 0x35c237);
    const gold = flatMat(0xf0b840, 0.44, 0.35);
    const beacon = flatMat(colorHex, 0.42, 0.2, colorHex);

    const base = new THREE.Mesh(new THREE.CylinderGeometry(3.5, 4.1, 1.3, 6), chitin);
    base.position.y = 0.65;
    g.add(base);

    const spire = new THREE.Mesh(new THREE.ConeGeometry(1.8, 4.8, 6), chitin);
    spire.position.y = 3.5;
    g.add(spire);

    for (let i = 0; i < 3; i++) {
      const ang = (i * Math.PI * 2) / 3;
      const silo = new THREE.Mesh(new THREE.CylinderGeometry(0.72, 0.78, 2.5, 7), olive);
      silo.position.set(Math.cos(ang) * 2.2, 2.1, Math.sin(ang) * 2.2);
      g.add(silo);
      const cap = new THREE.Mesh(new THREE.SphereGeometry(0.65, 6, 5), toxic);
      cap.position.set(Math.cos(ang) * 2.2, 3.4, Math.sin(ang) * 2.2);
      g.add(cap);
    }

    const finial = new THREE.Mesh(new THREE.OctahedronGeometry(0.55, 0), gold);
    finial.position.y = 6.2;
    g.add(finial);

    const orb = new THREE.Mesh(new THREE.OctahedronGeometry(0.45, 0), beacon);
    orb.position.y = 7.1;
    g.add(orb);
    return g;
  }


  private buildXiscarsHQ(colorHex: number): THREE.Group {
    // Crashed colony ship landing module
    const g = new THREE.Group();
    const hull = flatMat(0xe4eaee, 0.4, 0.3);
    const dark = flatMat(0x2b3238, 0.5, 0.35);
    const glow = flatMat(0x4fd5ff, 0.4, 0.1, 0x2aa8d6);
    const beaconMat = flatMat(colorHex, 0.42, 0.2, colorHex);

    const base = new THREE.Mesh(new THREE.CylinderGeometry(5.6, 6.2, 1.2, 8), dark);
    base.position.y = 0.6;
    g.add(base);
    const body = new THREE.Mesh(new THREE.CylinderGeometry(3.6, 5.0, 3.4, 8), hull);
    body.position.y = 2.9;
    g.add(body);
    const nose = new THREE.Mesh(new THREE.ConeGeometry(3.0, 3.6, 8), hull);
    nose.position.y = 6.4;
    g.add(nose);
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2 + Math.PI / 4;
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.5, 3.6, 2.6), dark);
      fin.position.set(Math.cos(a) * 4.6, 2.6, Math.sin(a) * 4.6);
      fin.rotation.y = -a;
      g.add(fin);
    }
    const ring = new THREE.Mesh(new THREE.TorusGeometry(3.9, 0.18, 4, 8), glow);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 3.2;
    g.add(ring);
    const beacon = new THREE.Mesh(new THREE.OctahedronGeometry(0.6, 0), beaconMat);
    beacon.position.y = 8.9;
    g.add(beacon);
    return g;
  }

  private buildXiscarsBlock(colorHex: number, kind: 'tier2' | 'tier3' | 'arsenal'): THREE.Group {
    const g = new THREE.Group();
    const hull = flatMat(0xe4eaee, 0.42, 0.3);
    const dark = flatMat(0x2b3238, 0.5, 0.35);
    const glow = flatMat(0x4fd5ff, 0.4, 0.1, 0x2aa8d6);
    const beaconMat = flatMat(colorHex, 0.42, 0.2, colorHex);
    const w = kind === 'tier3' ? 7.4 : kind === 'tier2' ? 6.6 : 5.6;
    const h = kind === 'tier3' ? 3.6 : 2.8;
    const slab = new THREE.Mesh(new THREE.BoxGeometry(w, 0.5, w), dark);
    slab.position.y = 0.25;
    g.add(slab);
    const body = new THREE.Mesh(new THREE.BoxGeometry(w * 0.82, h, w * 0.82), hull);
    body.position.y = 0.5 + h / 2;
    g.add(body);
    const strip = new THREE.Mesh(new THREE.BoxGeometry(w * 0.86, 0.22, w * 0.86), glow);
    strip.position.y = 0.5 + h * 0.65;
    g.add(strip);
    if (kind === 'tier3') {
      const gantry = new THREE.Mesh(new THREE.BoxGeometry(w * 0.2, 4.4, w * 0.2), dark);
      gantry.position.set(w * 0.3, 0.5 + h + 2.2, 0);
      g.add(gantry);
    } else if (kind === 'arsenal') {
      const dish = new THREE.Mesh(new THREE.ConeGeometry(1.5, 0.9, 7), glow);
      dish.rotation.x = Math.PI;
      dish.position.set(0, 0.5 + h + 1.0, 0);
      g.add(dish);
    } else {
      const dome = new THREE.Mesh(new THREE.SphereGeometry(1.7, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2), hull);
      dome.position.set(0, 0.5 + h, 0);
      g.add(dome);
    }
    const beacon = new THREE.Mesh(new THREE.OctahedronGeometry(0.4, 0), beaconMat);
    beacon.position.set(-w * 0.3, 0.5 + h + 0.7, -w * 0.3);
    g.add(beacon);
    return g;
  }

  private buildPillbox(faction: FactionId, colorHex: number): THREE.Group {
    // Pitbox de Ametralladora (armored bunker with rotating MG turret!)
    const g = new THREE.Group();
    const isFels = faction === 'felswand';
    const isXis = faction === 'xiscars';
    const concrete = flatMat(isXis ? 0xdfe6ea : isFels ? 0x5c646c : 0x33243b, 0.65, 0.25);
    const trim = flatMat(isXis ? 0x4fd5ff : isFels ? 0xc97626 : 0xa81d42, 0.48, 0.3);
    const gunMat = flatMat(0x282d33, 0.45, 0.35);
    const lightMat = flatMat(colorHex, 0.42, 0.2, colorHex);

    const base = new THREE.Mesh(new THREE.CylinderGeometry(2.35, 2.85, 1.45, isFels ? 8 : 6), concrete);
    base.position.y = 0.72;
    g.add(base);

    const roof = new THREE.Mesh(new THREE.CylinderGeometry(2.05, 2.45, 0.55, isFels ? 8 : 6), trim);
    roof.position.y = 1.65;
    g.add(roof);

    // Rotatable heavy MG cupola turret!
    const turret = new THREE.Group();
    turret.position.set(0, 1.95, 0);

    const cupola = new THREE.Mesh(new THREE.CylinderGeometry(0.92, 1.12, 0.68, 6), concrete);
    cupola.position.y = 0.34;
    turret.add(cupola);

    const barrelL = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 1.85, 6), gunMat);
    barrelL.rotation.x = Math.PI / 2;
    barrelL.position.set(-0.22, 0.38, 1.25);
    const barrelR = barrelL.clone();
    barrelR.position.x = 0.22;
    turret.add(barrelL, barrelR);

    const lamp = new THREE.Mesh(new THREE.OctahedronGeometry(0.28, 0), lightMat);
    lamp.position.y = 0.95;
    turret.add(lamp);

    g.add(turret);
    g.userData.turret = turret;

    return g;
  }
}
