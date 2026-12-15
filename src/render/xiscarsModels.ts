import * as THREE from 'three';

interface XiscarsTextures {
  activoArmorDiff: THREE.CanvasTexture;
  activoArmorBump: THREE.CanvasTexture;
  nanofiberDiff: THREE.CanvasTexture;
  nanofiberBump: THREE.CanvasTexture;
  guardArmorDiff: THREE.CanvasTexture;
  hazardStripeDiff: THREE.CanvasTexture;
}

let cachedTextures: XiscarsTextures | null = null;

function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function getXiscarsTextures(): XiscarsTextures | null {
  if (cachedTextures) return cachedTextures;
  if (typeof document === 'undefined') return null;

  const makeTex = (canvas: HTMLCanvasElement, isColor: boolean, rx = 1, ry = 1): THREE.CanvasTexture => {
    const t = new THREE.CanvasTexture(canvas);
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(rx, ry);
    if (isColor) t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  };

  // 1) Activo Kharuun: scarred off-white corporate armor + rust grime + black barcode stencil
  const actC = document.createElement('canvas');
  actC.width = 256;
  actC.height = 256;
  const actCtx = actC.getContext('2d')!;
  const actB = document.createElement('canvas');
  actB.width = 256;
  actB.height = 256;
  const actBCtx = actB.getContext('2d')!;
  const rng1 = makeRng(0xac7170);

  actCtx.fillStyle = '#dad8d0';
  actCtx.fillRect(0, 0, 256, 256);
  actBCtx.fillStyle = '#848484';
  actBCtx.fillRect(0, 0, 256, 256);

  // Subtle brushed armor seam lines
  actCtx.strokeStyle = 'rgba(48, 44, 40, 0.45)';
  actCtx.lineWidth = 2;
  actCtx.strokeRect(8, 8, 240, 240);
  actBCtx.strokeStyle = '#363636';
  actBCtx.lineWidth = 3;
  actBCtx.strokeRect(8, 8, 240, 240);

  // Rust & dried mud grime blotches near lower & edge regions
  for (let i = 0; i < 65; i++) {
    const x = rng1() * 256;
    const y = rng1() * 256;
    const r = 6 + rng1() * 26;
    const grad = actCtx.createRadialGradient(x, y, 1, x, y, r);
    const isRust = rng1() > 0.35;
    grad.addColorStop(0, isRust ? 'rgba(116, 62, 34, 0.38)' : 'rgba(62, 54, 44, 0.32)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    actCtx.fillStyle = grad;
    actCtx.beginPath();
    actCtx.arc(x, y, r, 0, Math.PI * 2);
    actCtx.fill();
  }

  // Corporate BARCODE markings (front-chest / pauldron inventory tag!)
  const drawBarcode = (bx: number, by: number, bw: number, bh: number) => {
    actCtx.fillStyle = 'rgba(28, 30, 32, 0.85)';
    let cur = bx;
    let k = 0;
    while (cur < bx + bw) {
      const w = k % 3 === 0 ? 3 : k % 2 === 0 ? 1.5 : 2;
      actCtx.fillRect(cur, by, w, bh);
      cur += w + (k % 2 === 0 ? 2 : 3);
      k++;
    }
    // Small slanted hazard ticks below barcode
    for (let t = 0; t < 4; t++) {
      actCtx.fillRect(bx + t * 9, by + bh + 4, 5, 3);
    }
  };
  drawBarcode(138, 72, 62, 24);
  drawBarcode(56, 126, 48, 18);

  // Rivets & combat scratches
  for (const [rx, ry] of [
    [22, 22], [234, 22], [22, 234], [234, 234], [128, 20], [22, 128], [234, 128],
  ]) {
    actCtx.fillStyle = '#5a5650';
    actCtx.beginPath();
    actCtx.arc(rx, ry, 4.2, 0, Math.PI * 2);
    actCtx.fill();
    actCtx.fillStyle = '#f2efe8';
    actCtx.beginPath();
    actCtx.arc(rx - 1, ry - 1, 1.8, 0, Math.PI * 2);
    actCtx.fill();

    actBCtx.fillStyle = '#e0e0e0';
    actBCtx.beginPath();
    actBCtx.arc(rx, ry, 4.5, 0, Math.PI * 2);
    actBCtx.fill();
  }

  for (let i = 0; i < 95; i++) {
    const sx = rng1() * 256;
    const sy = rng1() * 256;
    const dx = (rng1() - 0.5) * 28;
    const dy = (rng1() - 0.5) * 18;
    actCtx.strokeStyle = rng1() > 0.45 ? 'rgba(54, 46, 38, 0.42)' : 'rgba(255, 252, 246, 0.35)';
    actCtx.lineWidth = 1.1;
    actCtx.beginPath();
    actCtx.moveTo(sx, sy);
    actCtx.lineTo(sx + dx, sy + dy);
    actCtx.stroke();

    actBCtx.strokeStyle = 'rgba(35,35,35,0.5)';
    actBCtx.lineWidth = 1.2;
    actBCtx.beginPath();
    actBCtx.moveTo(sx, sy);
    actBCtx.lineTo(sx + dx, sy + dy);
    actBCtx.stroke();
  }

  // 2) Guardia Humana: Crysis-style striated synthetic carbon nanofiber muscle weave
  const nanoC = document.createElement('canvas');
  nanoC.width = 256;
  nanoC.height = 256;
  const nanoCtx = nanoC.getContext('2d')!;
  const nanoB = document.createElement('canvas');
  nanoB.width = 256;
  nanoB.height = 256;
  const nanoBCtx = nanoB.getContext('2d')!;

  nanoCtx.fillStyle = '#1f2329';
  nanoCtx.fillRect(0, 0, 256, 256);
  nanoBCtx.fillStyle = '#404040';
  nanoBCtx.fillRect(0, 0, 256, 256);

  // Curved braided anatomical muscle fiber striations
  for (let y = -16; y < 272; y += 8) {
    nanoCtx.beginPath();
    nanoBCtx.beginPath();
    for (let x = 0; x <= 256; x += 8) {
      const wave = Math.sin((x / 256) * Math.PI * 2) * 10 + Math.sin((x / 128) * Math.PI * 2 + y * 0.05) * 3;
      if (x === 0) {
        nanoCtx.moveTo(x, y + wave);
        nanoBCtx.moveTo(x, y + wave);
      } else {
        nanoCtx.lineTo(x, y + wave);
        nanoBCtx.lineTo(x, y + wave);
      }
    }
    // Bright silver-graphite ridge highlight
    nanoCtx.strokeStyle = '#5c646e';
    nanoCtx.lineWidth = 3.2;
    nanoCtx.stroke();
    nanoCtx.strokeStyle = '#8b95a1';
    nanoCtx.lineWidth = 1.1;
    nanoCtx.stroke();

    // Deep groove shadow underneath
    nanoBCtx.strokeStyle = '#d8d8d8';
    nanoBCtx.lineWidth = 4.2;
    nanoBCtx.stroke();
  }

  // Micro diagonal cross-weave carbon texture
  nanoCtx.strokeStyle = 'rgba(12, 15, 20, 0.32)';
  nanoCtx.lineWidth = 1;
  for (let i = -256; i < 512; i += 6) {
    nanoCtx.beginPath();
    nanoCtx.moveTo(i, 0);
    nanoCtx.lineTo(i + 256, 256);
    nanoCtx.stroke();
  }

  // 3) Guardia Humana: crisp stark-white ceramic composite armor with subtle technical seams
  const grdC = document.createElement('canvas');
  grdC.width = 256;
  grdC.height = 256;
  const grdCtx = grdC.getContext('2d')!;
  grdCtx.fillStyle = '#eef2f5';
  grdCtx.fillRect(0, 0, 256, 256);
  grdCtx.strokeStyle = 'rgba(65, 76, 88, 0.35)';
  grdCtx.lineWidth = 2;
  grdCtx.strokeRect(10, 10, 236, 236);
  grdCtx.beginPath();
  grdCtx.moveTo(10, 128);
  grdCtx.lineTo(246, 128);
  grdCtx.moveTo(128, 10);
  grdCtx.lineTo(128, 246);
  grdCtx.stroke();

  // 4) Industrial hazard trim for Técnicos (labor Activo variant)
  const hazC = document.createElement('canvas');
  hazC.width = 128;
  hazC.height = 128;
  const hazCtx = hazC.getContext('2d')!;
  hazCtx.fillStyle = '#e0a224';
  hazCtx.fillRect(0, 0, 128, 128);
  hazCtx.fillStyle = '#1d2126';
  for (let x = -128; x < 256; x += 28) {
    hazCtx.beginPath();
    hazCtx.moveTo(x, 0);
    hazCtx.lineTo(x + 14, 0);
    hazCtx.lineTo(x - 18, 128);
    hazCtx.lineTo(x - 32, 128);
    hazCtx.closePath();
    hazCtx.fill();
  }

  cachedTextures = {
    activoArmorDiff: makeTex(actC, true),
    activoArmorBump: makeTex(actB, false),
    nanofiberDiff: makeTex(nanoC, true, 2, 2),
    nanofiberBump: makeTex(nanoB, false, 2, 2),
    guardArmorDiff: makeTex(grdC, true),
    hazardStripeDiff: makeTex(hazC, true, 2, 1),
  };
  return cachedTextures;
}

export interface BipedRig {
  legL: THREE.Group;
  legR: THREE.Group;
  torso: THREE.Group;
  armL: THREE.Group;
  armR: THREE.Group;
  baseTorsoPitch: number;
  style: 'lumber' | 'tactical';
}

/**
 * ACTIVO KHARUUN ("Unidad Lobotomizada") — also used for `xiscars_tech` (cheap lobotomized labor)
 * Faithful 3D sculpt based on concept art:
 * - Stocky hunched-forward Felswand mole-biped in dirty bolted white corporate armor with barcodes
 * - Shaved pinkish surgical scalp, glassy blind white eyes, dark mole fur, 14-tendril star-nosed pink snout
 * - Bolted steel cranial lobotomy arch with protruding hex bolts & neural prongs
 * - Dorsal pressurized canister pack + glowing amber stim-vial + curved CatmullRom pneumatic hoses
 * - Combat Activo holds a 2-handed white-steel pump shotgun; Técnico variant carries a yellow hazard trim + plasma arc-welder
 */
export function buildXiscarsActiveUnit(teamColorHex: number, isTech: boolean): THREE.Group {
  const g = new THREE.Group();
  const tex = getXiscarsTextures();

  // Materials
  const armorWhite = new THREE.MeshStandardMaterial({
    color: 0xe6e3dc,
    map: tex?.activoArmorDiff ?? null,
    bumpMap: tex?.activoArmorBump ?? null,
    bumpScale: 0.035,
    roughness: 0.54,
    metalness: 0.24,
  });
  const wornPlate = new THREE.MeshStandardMaterial({
    color: 0xc9c6be,
    map: tex?.activoArmorDiff ?? null,
    roughness: 0.62,
    metalness: 0.26,
  });
  const darkCloth = new THREE.MeshStandardMaterial({
    color: 0x35322b,
    roughness: 0.9,
    metalness: 0.04,
  });
  const pouchMat = new THREE.MeshStandardMaterial({
    color: 0x4b4437,
    roughness: 0.86,
    metalness: 0.06,
  });
  const darkMetal = new THREE.MeshStandardMaterial({
    color: 0x262a30,
    roughness: 0.42,
    metalness: 0.65,
  });
  const chromeMetal = new THREE.MeshStandardMaterial({
    color: 0xaab2ba,
    roughness: 0.34,
    metalness: 0.72,
  });
  const brassMat = new THREE.MeshStandardMaterial({
    color: 0x9b7a3d,
    roughness: 0.4,
    metalness: 0.7,
  });
  const furMat = new THREE.MeshStandardMaterial({
    color: 0x242223,
    roughness: 0.95,
    metalness: 0.02,
    flatShading: true,
  });
  const shavedSkinMat = new THREE.MeshStandardMaterial({
    color: 0xb58d8a,
    roughness: 0.78,
    metalness: 0.02,
  });
  const snoutPinkMat = new THREE.MeshStandardMaterial({
    color: 0xc97b84,
    roughness: 0.62,
    metalness: 0.04,
  });
  const blindEyeMat = new THREE.MeshStandardMaterial({
    color: 0xd9d6d0,
    emissive: 0x403e3a,
    emissiveIntensity: 0.28,
    roughness: 0.22,
    metalness: 0.1,
  });
  const amberLiquidMat = new THREE.MeshStandardMaterial({
    color: 0xe6881e,
    emissive: 0xb85808,
    emissiveIntensity: 0.85,
    roughness: 0.2,
    metalness: 0.1,
    transparent: true,
    opacity: 0.9,
  });
  const teamTrim = new THREE.MeshStandardMaterial({
    color: teamColorHex,
    emissive: teamColorHex,
    emissiveIntensity: 0.45,
    roughness: 0.4,
    metalness: 0.3,
  });
  const hazardMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: tex?.hazardStripeDiff ?? null,
    roughness: 0.55,
    metalness: 0.2,
  });

  // --- LEGS (wide stocky bent-knee stance) ---
  const buildLeg = (side: -1 | 1): THREE.Group => {
    const leg = new THREE.Group();
    leg.position.set(side * 0.22, 0.82, 0);

    // Thick thigh (angled slightly forward)
    const thigh = new THREE.Mesh(new THREE.CapsuleGeometry(0.145, 0.22, 5, 8), darkCloth);
    thigh.position.set(0, -0.18, 0.04);
    thigh.rotation.x = -0.22;
    leg.add(thigh);

    // Outer white-steel thigh armor plate
    const thighPlate = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.28, 0.22), wornPlate);
    thighPlate.position.set(side * 0.09, -0.18, 0.06);
    thighPlate.rotation.set(-0.22, 0, side * -0.12);
    leg.add(thighPlate);

    // Sculpted white angular kneepad
    const knee = new THREE.Mesh(new THREE.DodecahedronGeometry(0.125, 0), armorWhite);
    knee.scale.set(0.95, 1.08, 0.72);
    knee.position.set(0, -0.37, 0.15);
    leg.add(knee);

    // Lower leg / shin angled slightly back
    const calf = new THREE.Mesh(new THREE.CapsuleGeometry(0.125, 0.22, 5, 8), darkCloth);
    calf.position.set(0, -0.56, 0.03);
    calf.rotation.x = 0.16;
    leg.add(calf);

    // Heavy bolted shin greave
    const greave = new THREE.Mesh(new THREE.CylinderGeometry(0.135, 0.15, 0.34, 7), wornPlate);
    greave.position.set(0, -0.57, 0.06);
    greave.rotation.x = 0.12;
    leg.add(greave);

    // Chunky armored work/combat boot with steel toe cap
    const boot = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.16, 0.38), darkCloth);
    boot.position.set(0, -0.74, 0.1);
    leg.add(boot);
    const toeCap = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.12, 0.18), wornPlate);
    toeCap.position.set(0, -0.75, 0.21);
    leg.add(toeCap);

    return leg;
  };

  const legL = buildLeg(-1);
  const legR = buildLeg(1);
  g.add(legL, legR);

  // --- PELVIS & UTILITY BELT WITH POUCHES ---
  const pelvis = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.22, 0.38), darkCloth);
  pelvis.position.set(0, 0.85, 0.02);
  g.add(pelvis);

  const belt = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.11, 0.44), darkMetal);
  belt.position.set(0, 0.92, 0.03);
  g.add(belt);
  const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.12, 0.08), chromeMetal);
  buckle.position.set(0, 0.92, 0.25);
  g.add(buckle);

  for (const [px, pz, ry] of [
    [-0.31, 0.12, -0.35],
    [-0.33, -0.05, 0],
    [0.31, 0.12, 0.35],
    [0.33, -0.05, 0],
    [0, -0.22, 0],
  ] as Array<[number, number, number]>) {
    const pouch = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.17, 0.14), pouchMat);
    pouch.position.set(px, 0.91, pz);
    pouch.rotation.y = ry;
    g.add(pouch);
  }

  // --- HUNCHED TORSO GROUP (pitches forward for iconic mole posture) ---
  const torso = new THREE.Group();
  torso.position.set(0, 0.96, 0.04);
  torso.rotation.x = 0.22;
  g.add(torso);

  // Inner dark quilted body core
  const innerTorso = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.28, 0.64, 8), darkCloth);
  innerTorso.scale.set(1.18, 1.0, 0.82);
  innerTorso.position.set(0, 0.3, 0);
  torso.add(innerTorso);

  // Lower abdominal segmented white armor plate
  const abPlate = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.22, 0.34), wornPlate);
  abPlate.position.set(0, 0.16, 0.14);
  torso.add(abPlate);

  // Upper bulky corporate breastplate (displays barcode & rust weathering!)
  const chestMain = new THREE.Mesh(new THREE.BoxGeometry(0.64, 0.38, 0.38), armorWhite);
  chestMain.position.set(0, 0.43, 0.13);
  chestMain.rotation.x = -0.08;
  torso.add(chestMain);

  // Beveled chest trim ridge + subtle team color ID bar
  const chestRidge = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.08, 0.14), wornPlate);
  chestRidge.position.set(0, 0.56, 0.28);
  torso.add(chestRidge);
  const teamTag = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.045, 0.04), teamTrim);
  teamTag.position.set(-0.15, 0.56, 0.35);
  torso.add(teamTag);

  // Heavy circular bolted neck gorget / collar ring
  const gorget = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.068, 8, 14), armorWhite);
  gorget.rotation.x = Math.PI / 2 - 0.15;
  gorget.position.set(0, 0.62, 0.1);
  torso.add(gorget);

  // Brass hose connectors on front collar
  for (const sx of [-1, 1]) {
    const port = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.036, 0.08, 6), brassMat);
    port.rotation.x = Math.PI / 2;
    port.position.set(sx * 0.18, 0.57, 0.32);
    torso.add(port);
  }

  // --- DORSAL PRESSURIZED PACK, AMBER STIM-VIAL & PNEUMATIC HOSES ---
  const backHousing = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.48, 0.26), wornPlate);
  backHousing.position.set(0, 0.38, -0.25);
  torso.add(backHousing);

  // Top horizontal cylindrical pressurized sedative canister (iconic silhouette!)
  const topTank = new THREE.Mesh(new THREE.CylinderGeometry(0.135, 0.135, 0.56, 10), isTech ? hazardMat : armorWhite);
  topTank.rotation.z = Math.PI / 2;
  topTank.position.set(0, 0.66, -0.23);
  torso.add(topTank);
  for (const sx of [-1, 1]) {
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.145, 0.145, 0.06, 10), darkMetal);
    cap.rotation.z = Math.PI / 2;
    cap.position.set(sx * 0.28, 0.66, -0.23);
    torso.add(cap);
  }

  // Glowing Amber Liquid Stim-Vial mounted on left shoulder collar (just like concept art!)
  const vialGroup = new THREE.Group();
  vialGroup.position.set(0.26, 0.63, -0.04);
  vialGroup.rotation.set(0.45, 0, -0.35);
  const vialGlass = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.24, 8), amberLiquidMat);
  const vialCapT = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.045, 8), brassMat);
  vialCapT.position.y = 0.13;
  const vialCapB = vialCapT.clone();
  vialCapB.position.y = -0.13;
  vialGroup.add(vialGlass, vialCapT, vialCapB);
  torso.add(vialGroup);

  // Curved pneumatic hoses feeding from backpack & stim-vial into collar/head
  const hoseCurveR = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.24, 0.66, -0.22),
    new THREE.Vector3(0.35, 0.69, -0.02),
    new THREE.Vector3(0.28, 0.56, 0.24),
    new THREE.Vector3(0.18, 0.57, 0.32),
  ]);
  torso.add(new THREE.Mesh(new THREE.TubeGeometry(hoseCurveR, 12, 0.022, 6, false), chromeMetal));

  const hoseCurveL = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.24, 0.66, -0.22),
    new THREE.Vector3(-0.34, 0.68, -0.04),
    new THREE.Vector3(-0.22, 0.64, 0.16),
    new THREE.Vector3(-0.18, 0.57, 0.32),
  ]);
  torso.add(new THREE.Mesh(new THREE.TubeGeometry(hoseCurveL, 12, 0.022, 6, false), darkMetal));

  // --- SIGNATURE STAR-NOSED MOLE HEAD & CRANIAL LOBOTOMY CLAMP ---
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.69, 0.15);
  headGroup.rotation.x = -0.16; // counter-tilt so face looks straight ahead despite hunched spine
  torso.add(headGroup);

  // Dark coarse-furred cranium
  const cranium = new THREE.Mesh(new THREE.SphereGeometry(0.215, 10, 8), furMat);
  cranium.scale.set(0.95, 0.92, 1.12);
  cranium.position.set(0, 0.06, 0.04);
  headGroup.add(cranium);

  // Shaved pale pinkish-grey surgical scalp patch across top of head
  const scalp = new THREE.Mesh(
    new THREE.SphereGeometry(0.205, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.44),
    shavedSkinMat
  );
  scalp.scale.set(0.96, 0.94, 1.05);
  scalp.position.set(0, 0.085, 0.02);
  headGroup.add(scalp);

  // Recessed glassy milky-white blind lobotomized eyes + pale pink sockets
  for (const sx of [-1, 1]) {
    const lid = new THREE.Mesh(new THREE.SphereGeometry(0.045, 7, 6), shavedSkinMat);
    lid.scale.set(1.25, 0.85, 0.7);
    lid.position.set(sx * 0.115, 0.075, 0.2);
    headGroup.add(lid);

    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.032, 7, 6), blindEyeMat);
    eye.position.set(sx * 0.118, 0.078, 0.228);
    headGroup.add(eye);
  }

  // Protruding fleshy pink mole muzzle / snout
  const snout = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.125, 0.2, 8), snoutPinkMat);
  snout.rotation.x = Math.PI / 2 + 0.12;
  snout.position.set(0, 0.015, 0.26);
  headGroup.add(snout);

  // Dark grimacing lower jaw / mouth beneath snout
  const jaw = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.075, 0.14), furMat);
  jaw.position.set(0, -0.055, 0.19);
  headGroup.add(jaw);

  // 14 Radiating Star-Nosed Mole Fleshy Tentacles (iconic Kharuun / Felswand feature!)
  const starGroup = new THREE.Group();
  starGroup.position.set(0, 0.005, 0.355);
  const tendrilGeo = new THREE.ConeGeometry(0.018, 0.135, 5);
  tendrilGeo.translate(0, 0.065, 0);
  const tendrilCount = 14;
  for (let i = 0; i < tendrilCount; i++) {
    const ang = (i / tendrilCount) * Math.PI * 2;
    const tMesh = new THREE.Mesh(tendrilGeo, snoutPinkMat);
    const lenScale = i % 2 === 0 ? 1.05 : 0.82;
    tMesh.scale.set(1, lenScale, 1);
    tMesh.position.set(Math.cos(ang) * 0.042, Math.sin(ang) * 0.042, 0);
    tMesh.rotation.z = ang - Math.PI / 2;
    tMesh.rotation.x = 0.42; // fan slightly forward like real star-nosed mole!
    starGroup.add(tMesh);
  }
  headGroup.add(starGroup);

  // Bolted White-Steel Cranial Lobotomy Arch & Side Ear Clamps
  const arch = new THREE.Mesh(
    new THREE.TorusGeometry(0.225, 0.034, 6, 12, Math.PI * 1.08),
    armorWhite
  );
  arch.position.set(0, 0.075, 0.03);
  arch.rotation.z = -0.04 * Math.PI;
  headGroup.add(arch);

  // Two chunky protruding hex bolts on the upper sides of the cranial clamp
  for (const sx of [-1, 1]) {
    const boltStem = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.12, 6), chromeMetal);
    boltStem.position.set(sx * 0.15, 0.27, 0.03);
    boltStem.rotation.z = sx * -0.55;
    headGroup.add(boltStem);

    const boltHead = new THREE.Mesh(new THREE.CylinderGeometry(0.046, 0.046, 0.045, 6), chromeMetal);
    boltHead.position.set(sx * 0.185, 0.315, 0.03);
    boltHead.rotation.z = sx * -0.55;
    headGroup.add(boltHead);

    // Steel ear/temple clamp block
    const earClamp = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.14, 0.13), darkMetal);
    earClamp.position.set(sx * 0.215, 0.055, 0.01);
    headGroup.add(earClamp);

    // Curved neural probe prongs entering shaved forehead
    const prong = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.13, 5), darkMetal);
    prong.position.set(sx * 0.085, 0.235, 0.1);
    prong.rotation.x = 0.65;
    headGroup.add(prong);
  }

  // --- HEAVY PAULDRONS & ARTICULATED ARMS ---
  const buildArm = (side: -1 | 1): THREE.Group => {
    const arm = new THREE.Group();
    arm.position.set(side * 0.4, 0.5, 0.08);

    // Big rounded dirty-white layered pauldron
    const pauldron = new THREE.Mesh(
      new THREE.SphereGeometry(0.21, 9, 7, 0, Math.PI * 2, 0, Math.PI * 0.62),
      armorWhite
    );
    pauldron.scale.set(1.05, 1.0, 1.18);
    pauldron.position.set(side * 0.04, 0.05, 0);
    pauldron.rotation.z = side * -0.45;
    arm.add(pauldron);

    // Team/hazard shoulder trim band
    const padTrim = new THREE.Mesh(
      new THREE.BoxGeometry(0.06, 0.08, 0.34),
      isTech && side === 1 ? hazardMat : teamTrim
    );
    padTrim.position.set(side * 0.21, -0.02, 0);
    arm.add(padTrim);

    // Upper sleeve
    const upper = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.2, 4, 7), darkCloth);
    upper.position.set(side * 0.06, -0.17, 0.05);
    upper.rotation.x = -0.35;
    arm.add(upper);

    // White riveted forearm vambrace reaching forward to grip weapon tightly
    const forearm = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.088, 0.34, 7), wornPlate);
    forearm.position.set(side * -0.09, -0.3, 0.25);
    forearm.rotation.set(1.15, 0, side * 0.48);
    arm.add(forearm);

    // Dark-furred gripping hand closing around the shotgun / welder
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.078, 6, 5), furMat);
    hand.position.set(side * -0.24, -0.34, 0.41);
    arm.add(hand);

    return arm;
  };

  const armL = buildArm(-1);
  const armR = buildArm(1);
  torso.add(armL, armR);

  // --- WEAPON / LABOR TOOL ---
  if (!isTech) {
    // Two-handed Corporate White-Steel Tactical Pump Shotgun (matches concept art!)
    const shotgun = new THREE.Group();
    shotgun.position.set(0.05, 0.16, 0.49);
    shotgun.rotation.set(-0.22, -0.22, 0.04); // slight natural ready cant pointing forward (+Z)

    const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.14, 0.42), armorWhite);
    shotgun.add(receiver);

    const stock = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.13, 0.28), darkMetal);
    stock.position.set(0, -0.04, -0.3);
    stock.rotation.x = 0.16;
    shotgun.add(stock);

    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.036, 0.62, 7), darkMetal);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.035, 0.44);
    shotgun.add(barrel);

    // Perforated white-steel barrel shroud
    const shroud = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.075, 0.36), armorWhite);
    shroud.position.set(0, 0.045, 0.36);
    shotgun.add(shroud);

    // Under-barrel magazine tube & ribbed dark pump grip
    const magTube = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.5, 6), chromeMetal);
    magTube.rotation.x = Math.PI / 2;
    magTube.position.set(0, -0.03, 0.4);
    shotgun.add(magTube);

    const pump = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.052, 0.24, 7), darkMetal);
    pump.rotation.x = Math.PI / 2;
    pump.position.set(0, -0.03, 0.38);
    shotgun.add(pump);

    torso.add(shotgun);
  } else {
    // Labor Activo (Técnico): industrial plasma arc-welder / construction cutter
    const welder = new THREE.Group();
    welder.position.set(0.08, 0.18, 0.48);
    welder.rotation.set(-0.2, -0.15, 0);

    const housing = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.18, 0.38), hazardMat);
    welder.add(housing);

    const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.06, 0.32, 7), darkMetal);
    nozzle.rotation.x = Math.PI / 2;
    nozzle.position.set(0, 0, 0.32);
    welder.add(nozzle);

    const arcTip = new THREE.Mesh(
      new THREE.SphereGeometry(0.055, 7, 6),
      new THREE.MeshStandardMaterial({
        color: 0x66e6ff,
        emissive: 0x22bfff,
        emissiveIntensity: 1.5,
        roughness: 0.2,
      })
    );
    arcTip.position.set(0, 0, 0.49);
    welder.add(arcTip);

    torso.add(welder);
  }

  g.userData.bipedRig = {
    legL,
    legR,
    torso,
    armL,
    armR,
    baseTorsoPitch: 0.22,
    style: 'lumber',
  } satisfies BipedRig;

  return g;
}

/**
 * GUARDIA HUMANA ("Los del Arca" — Combat Nanofiber Exosuit)
 * Faithful 3D sculpt based on concept art:
 * - Tall, athletic, upright elite supersoldier (~1.16x taller than hunched Activo)
 * - Dark carbon-graphite striated synthetic muscle weave (Crysis-style CanvasTexture + bump map)
 * - Sculpted stark-white composite armor overlays: sternum Y-plate, shoulder yoke, forearm gauntlets,
 *   codpiece, kneecaps, tapered front shin blades
 * - Smooth aerodynamic white full-face helmet with large angular V-shaped dark mirror visor
 * - Tactical belt pouches + right thigh pistol holster
 * - Sleek futuristic white-and-gunmetal Arca Lasgun with cyan thermal-focus emitter
 */
export function buildXiscarsGuardUnit(teamColorHex: number): THREE.Group {
  const g = new THREE.Group();
  const tex = getXiscarsTextures();

  const nanofiberMat = new THREE.MeshStandardMaterial({
    color: 0x8e96a0,
    map: tex?.nanofiberDiff ?? null,
    bumpMap: tex?.nanofiberBump ?? null,
    bumpScale: 0.045,
    roughness: 0.42,
    metalness: 0.48,
  });
  const whiteCeramic = new THREE.MeshStandardMaterial({
    color: 0xf2f6f9,
    map: tex?.guardArmorDiff ?? null,
    roughness: 0.3,
    metalness: 0.22,
  });
  const darkTactical = new THREE.MeshStandardMaterial({
    color: 0x252b32,
    roughness: 0.56,
    metalness: 0.38,
  });
  const gunmetal = new THREE.MeshStandardMaterial({
    color: 0x2d343d,
    roughness: 0.36,
    metalness: 0.68,
  });
  const obsidianVisor = new THREE.MeshStandardMaterial({
    color: 0x101620,
    emissive: 0x0a2233,
    emissiveIntensity: 0.45,
    roughness: 0.08,
    metalness: 0.9,
  });
  const cyanLens = new THREE.MeshStandardMaterial({
    color: 0x5ce2ff,
    emissive: 0x25c4ff,
    emissiveIntensity: 1.4,
    roughness: 0.15,
  });
  const teamAccent = new THREE.MeshStandardMaterial({
    color: teamColorHex,
    emissive: teamColorHex,
    emissiveIntensity: 0.65,
    roughness: 0.32,
    metalness: 0.35,
  });

  // --- SLEEK ATHLETIC LEGS (nanofiber muscle + white knee/shin strips + thigh holster) ---
  const buildLeg = (side: -1 | 1): THREE.Group => {
    const leg = new THREE.Group();
    leg.position.set(side * 0.18, 1.04, 0);

    // Muscular striated nanofiber thigh
    const thigh = new THREE.Mesh(new THREE.CapsuleGeometry(0.118, 0.34, 6, 10), nanofiberMat);
    thigh.position.set(0, -0.24, 0.01);
    leg.add(thigh);

    // Right thigh pistol holster & straps (matches concept art!)
    if (side === -1) {
      const strap = new THREE.Mesh(new THREE.TorusGeometry(0.125, 0.018, 5, 10), darkTactical);
      strap.rotation.x = Math.PI / 2;
      strap.position.set(0, -0.22, 0.01);
      leg.add(strap);

      const holster = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.22, 0.14), whiteCeramic);
      holster.position.set(-0.135, -0.22, 0.02);
      leg.add(holster);

      const grip = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.09, 0.075), darkTactical);
      grip.position.set(-0.14, -0.09, -0.02);
      grip.rotation.x = -0.35;
      leg.add(grip);
    }

    // Sculpted stark-white angular kneecap
    const knee = new THREE.Mesh(new THREE.OctahedronGeometry(0.105, 1), whiteCeramic);
    knee.scale.set(0.95, 1.15, 0.72);
    knee.position.set(0, -0.49, 0.08);
    leg.add(knee);

    // Muscular striated calf
    const calf = new THREE.Mesh(new THREE.CapsuleGeometry(0.096, 0.34, 6, 10), nanofiberMat);
    calf.position.set(0, -0.74, -0.01);
    leg.add(calf);

    // Tapered stark-white front tibia/shin armor strip
    const shinBlade = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.36, 0.07), whiteCeramic);
    shinBlade.position.set(0, -0.73, 0.085);
    leg.add(shinBlade);

    // Sleek armored combat boot
    const boot = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.14, 0.34), darkTactical);
    boot.position.set(0, -0.97, 0.07);
    leg.add(boot);
    const bootGuard = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.07, 0.16), whiteCeramic);
    bootGuard.position.set(0, -0.93, 0.11);
    leg.add(bootGuard);

    return leg;
  };

  const legL = buildLeg(-1);
  const legR = buildLeg(1);
  g.add(legL, legR);

  // --- ATHLETIC PELVIS, WHITE CODPIECE & TACTICAL BELT POUCHES ---
  const pelvis = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.19, 0.22, 10), nanofiberMat);
  pelvis.scale.set(1.18, 1.0, 0.84);
  pelvis.position.set(0, 1.08, 0);
  g.add(pelvis);

  const codpiece = new THREE.Mesh(new THREE.ConeGeometry(0.13, 0.24, 5), whiteCeramic);
  codpiece.rotation.x = Math.PI;
  codpiece.scale.set(1.0, 1.0, 0.65);
  codpiece.position.set(0, 1.04, 0.14);
  g.add(codpiece);

  const belt = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.095, 0.36), darkTactical);
  belt.position.set(0, 1.15, 0);
  g.add(belt);
  for (const px of [-0.21, -0.1, 0.1, 0.21]) {
    const p = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.13, 0.09), darkTactical);
    p.position.set(px, 1.16, 0.19);
    g.add(p);
  }

  // --- UPRIGHT V-TAPERED ATHLETIC TORSO ---
  const torso = new THREE.Group();
  torso.position.set(0, 1.18, 0);
  torso.rotation.x = 0.04;
  g.add(torso);

  // Sculpted V-tapered striated nanofiber torso
  const absCore = new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.2, 0.34, 10), nanofiberMat);
  absCore.scale.set(1.16, 1.0, 0.78);
  absCore.position.set(0, 0.17, 0);
  torso.add(absCore);

  const chestMuscle = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.26, 0.34, 10), nanofiberMat);
  chestMuscle.scale.set(1.22, 1.0, 0.8);
  chestMuscle.position.set(0, 0.46, 0.01);
  torso.add(chestMuscle);

  // Sculpted dark striated pec pads for anatomical depth
  for (const sx of [-1, 1]) {
    const pec = new THREE.Mesh(new THREE.SphereGeometry(0.15, 8, 7), nanofiberMat);
    pec.scale.set(1.15, 0.85, 0.65);
    pec.position.set(sx * 0.145, 0.48, 0.16);
    torso.add(pec);
  }

  // Iconic White Ceramic Sternum Y-Plate & Abdominal Rib Strip (straight from concept art!)
  const sternum = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.44, 0.07), whiteCeramic);
  sternum.position.set(0, 0.36, 0.22);
  torso.add(sternum);

  const sternumBridge = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.095, 0.08), whiteCeramic);
  sternumBridge.position.set(0, 0.24, 0.21);
  torso.add(sternumBridge);

  // Sleek White Shoulder/Collarbone Yoke arching across upper chest & back
  const yoke = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.12, 0.32), whiteCeramic);
  yoke.position.set(0, 0.61, 0.0);
  torso.add(yoke);

  // White armored spine ridge down the back
  const backSpine = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.52, 0.1), whiteCeramic);
  backSpine.position.set(0, 0.35, -0.2);
  torso.add(backSpine);
  const backCore = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.26, 0.09), whiteCeramic);
  backCore.position.set(0, 0.46, -0.22);
  torso.add(backCore);

  // Subtle glowing team accent strips on upper shoulder yoke (crisp PvP readability!)
  for (const sx of [-1, 1]) {
    const strip = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.04, 0.22), teamAccent);
    strip.position.set(sx * 0.29, 0.675, 0);
    torso.add(strip);
  }

  // --- SIGNATURE ARCA FULL-FACE HELMET WITH LARGE V-SHAPED OBSIDIAN VISOR ---
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.72, 0.02);
  torso.add(headGroup);

  // Ribbed dark nanofiber neck seal
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.115, 0.14, 8), nanofiberMat);
  neck.position.y = -0.02;
  headGroup.add(neck);

  // Smooth aerodynamic white ceramic helmet shell
  const dome = new THREE.Mesh(new THREE.SphereGeometry(0.185, 14, 12), whiteCeramic);
  dome.scale.set(0.92, 1.05, 1.08);
  dome.position.set(0, 0.15, 0);
  headGroup.add(dome);

  // Sculpted angular white cheek guards & chin jaw piece
  const jaw = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.11, 0.18), whiteCeramic);
  jaw.position.set(0, 0.04, 0.095);
  headGroup.add(jaw);

  for (const sx of [-1, 1]) {
    const cheek = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.14, 0.22), whiteCeramic);
    cheek.position.set(sx * 0.125, 0.1, 0.06);
    cheek.rotation.y = sx * -0.22;
    headGroup.add(cheek);
  }

  // Brow crest overhanging the visor
  const brow = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.055, 0.14), whiteCeramic);
  brow.position.set(0, 0.24, 0.13);
  brow.rotation.x = 0.22;
  headGroup.add(brow);

  // Large angular dark obsidian mirror V-visor (signature Arca combat helmet!)
  const visorMain = new THREE.Mesh(new THREE.SphereGeometry(0.165, 12, 10, -Math.PI * 0.34, Math.PI * 0.68, Math.PI * 0.28, Math.PI * 0.44), obsidianVisor);
  visorMain.position.set(0, 0.155, 0.048);
  visorMain.rotation.y = Math.PI / 2;
  headGroup.add(visorMain);

  // Lower V-point of the visor
  const visorPoint = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.15, 4), obsidianVisor);
  visorPoint.rotation.x = Math.PI;
  visorPoint.rotation.y = Math.PI / 4;
  visorPoint.scale.set(1.15, 1.0, 0.42);
  visorPoint.position.set(0, 0.095, 0.175);
  headGroup.add(visorPoint);

  // Subtle recessed cyan optical HUD slit shimmer across front of obsidian visor
  const hudSlit = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.018, 0.02), cyanLens);
  hudSlit.position.set(0, 0.175, 0.216);
  headGroup.add(hudSlit);

  // --- MUSCULAR NANOFIBER ARMS & SLEEK WHITE FOREARM GAUNTLETS ---
  const buildArm = (side: -1 | 1): THREE.Group => {
    const arm = new THREE.Group();
    arm.position.set(side * 0.37, 0.56, 0.02);

    // Striated rounded deltoid shoulder muscle + crisp white upper-shoulder cap
    const deltoid = new THREE.Mesh(new THREE.SphereGeometry(0.135, 9, 8), nanofiberMat);
    deltoid.scale.set(1.0, 1.08, 0.96);
    arm.add(deltoid);

    const shoulderStrip = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.14, 0.12), whiteCeramic);
    shoulderStrip.position.set(side * 0.08, 0.05, 0);
    shoulderStrip.rotation.z = side * -0.4;
    arm.add(shoulderStrip);

    // Muscular striated bicep
    const bicep = new THREE.Mesh(new THREE.CapsuleGeometry(0.088, 0.22, 5, 8), nanofiberMat);
    bicep.position.set(side * 0.03, -0.2, 0.05);
    bicep.rotation.x = -0.32;
    arm.add(bicep);

    // Angled sleek white forearm gauntlet reaching forward to lasgun grip/forend
    const forearm = new THREE.Mesh(new THREE.CylinderGeometry(0.078, 0.068, 0.36, 8), whiteCeramic);
    forearm.position.set(side * -0.11, -0.31, 0.25);
    forearm.rotation.set(1.18, 0, side * 0.5);
    arm.add(forearm);

    // Armored dark-and-white hand gripping pistol grip (R) and forward handguard (L)
    const hand = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.085, 0.11), darkTactical);
    hand.position.set(side === -1 ? 0.31 : -0.26, -0.34, side === -1 ? 0.48 : 0.37);
    arm.add(hand);

    return arm;
  };

  const armL = buildArm(-1);
  const armR = buildArm(1);
  torso.add(armL, armR);

  // --- SLEEK WHITE ARCA LASGUN RIFLE (matches concept art!) ---
  const rifle = new THREE.Group();
  rifle.position.set(0.08, 0.24, 0.45);
  rifle.rotation.set(-0.08, -0.18, 0.02);

  // Skeletonized white stock
  const stockTop = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.055, 0.28), whiteCeramic);
  stockTop.position.set(0, 0.035, -0.26);
  const stockBot = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.04, 0.24), whiteCeramic);
  stockBot.position.set(0, -0.045, -0.26);
  stockBot.rotation.x = -0.18;
  const stockButt = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.14, 0.05), darkTactical);
  stockButt.position.set(0, -0.01, -0.4);
  rifle.add(stockTop, stockBot, stockButt);

  // Crisp white upper receiver & vented shroud
  const upperRec = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.115, 0.58), whiteCeramic);
  upperRec.position.set(0, 0.035, 0.12);
  rifle.add(upperRec);

  // Dark gunmetal lower receiver, pistol grip & angled power-cell magazine
  const lowerRec = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.075, 0.34), gunmetal);
  lowerRec.position.set(0, -0.045, 0.04);
  const mag = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.16, 0.1), darkTactical);
  mag.position.set(0, -0.13, 0.12);
  mag.rotation.x = 0.22;
  const pistolGrip = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.13, 0.075), darkTactical);
  pistolGrip.position.set(0, -0.12, -0.08);
  pistolGrip.rotation.x = -0.32;
  rifle.add(lowerRec, mag, pistolGrip);

  // Precision thermal-focus lasgun barrel & glowing cyan lens
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.028, 0.44, 8), gunmetal);
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(0, 0.035, 0.56);
  rifle.add(barrel);

  const shroudRail = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.08, 0.26), whiteCeramic);
  shroudRail.position.set(0, 0.02, 0.46);
  rifle.add(shroudRail);

  const focusLens = new THREE.Mesh(
    new THREE.CylinderGeometry(0.034, 0.034, 0.09, 8),
    new THREE.MeshStandardMaterial({
      color: 0xff2a3c,
      emissive: 0xff1828,
      emissiveIntensity: 1.6,
      roughness: 0.15,
    })
  );
  focusLens.rotation.x = Math.PI / 2;
  focusLens.position.set(0, 0.035, 0.78);
  rifle.add(focusLens);

  // Low-profile top holo optic
  const optic = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.055, 0.14), darkTactical);
  optic.position.set(0, 0.115, 0.04);
  rifle.add(optic);

  torso.add(rifle);

  g.userData.bipedRig = {
    legL,
    legR,
    torso,
    armL,
    armR,
    baseTorsoPitch: 0.04,
    style: 'tactical',
  } satisfies BipedRig;

  return g;
}

