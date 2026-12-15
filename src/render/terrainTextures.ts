import * as THREE from 'three';

export interface MapTexturePack {
  groundDiffuse: THREE.CanvasTexture;
  groundBump: THREE.CanvasTexture;
  groundRoughness: THREE.CanvasTexture;
  cliffDiffuse: THREE.CanvasTexture;
  cliffBump: THREE.CanvasTexture;
  concreteDiffuse: THREE.CanvasTexture;
  concreteBump: THREE.CanvasTexture;
  hazardMetalDiffuse: THREE.CanvasTexture;
  sandbagDiffuse: THREE.CanvasTexture;
  sandbagBump: THREE.CanvasTexture;
  contactShadow: THREE.CanvasTexture;
  dispose: () => void;
}

function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  repeatX: number,
  repeatY: number,
  isColor: boolean,
  anisotropy = 8
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = anisotropy;
  if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Draws a shape tiled across periodic borders so there are never any texture seams. */
function drawWrapped(
  size: number,
  x: number,
  y: number,
  radius: number,
  fn: (ox: number, oy: number) => void
): void {
  for (let dx = -1; dx <= 1; dx++) {
    const ox = x + dx * size;
    if (ox + radius < 0 || ox - radius > size) continue;
    for (let dy = -1; dy <= 1; dy++) {
      const oy = y + dy * size;
      if (oy + radius < 0 || oy - radius > size) continue;
      fn(ox, oy);
    }
  }
}

function createGroundTextures(anisotropy: number): {
  diffuse: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
  roughness: THREE.CanvasTexture;
} {
  const size = 512;
  const [cDiff, ctxD] = makeCanvas(size);
  const [cBump, ctxB] = makeCanvas(size);
  const [cRough, ctxR] = makeCanvas(size);
  const rng = makeRng(0x5a17e31);

  // Neutral-bright base so Three.js vertexColors drive biome hues cleanly without darkening
  ctxD.fillStyle = '#dcdad4';
  ctxD.fillRect(0, 0, size, size);
  ctxB.fillStyle = '#808080';
  ctxB.fillRect(0, 0, size, size);
  ctxR.fillStyle = '#dcdcdc';
  ctxR.fillRect(0, 0, size, size);

  // Soft soil patches & sedimentary mottling
  for (let i = 0; i < 220; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 14 + rng() * 52;
    const dark = rng() > 0.48;
    const alpha = 0.04 + rng() * 0.07;

    drawWrapped(size, x, y, r, (ox, oy) => {
      const gradD = ctxD.createRadialGradient(ox, oy, 2, ox, oy, r);
      gradD.addColorStop(0, dark ? `rgba(92,82,68,${alpha})` : `rgba(255,248,236,${alpha * 0.95})`);
      gradD.addColorStop(1, 'rgba(0,0,0,0)');
      ctxD.fillStyle = gradD;
      ctxD.beginPath();
      ctxD.arc(ox, oy, r, 0, Math.PI * 2);
      ctxD.fill();

      const gradB = ctxB.createRadialGradient(ox, oy, 2, ox, oy, r);
      gradB.addColorStop(0, dark ? `rgba(55,55,55,${alpha * 1.8})` : `rgba(215,215,215,${alpha * 1.8})`);
      gradB.addColorStop(1, 'rgba(128,128,128,0)');
      ctxB.fillStyle = gradB;
      ctxB.beginPath();
      ctxB.arc(ox, oy, r, 0, Math.PI * 2);
      ctxB.fill();

      if (dark && rng() > 0.4) {
        // Slightly damper patches have lower roughness
        const gradR = ctxR.createRadialGradient(ox, oy, 2, ox, oy, r * 0.85);
        gradR.addColorStop(0, `rgba(140,140,140,${alpha * 2.2})`);
        gradR.addColorStop(1, 'rgba(220,220,220,0)');
        ctxR.fillStyle = gradR;
        ctxR.beginPath();
        ctxR.arc(ox, oy, r * 0.85, 0, Math.PI * 2);
        ctxR.fill();
      }
    });
  }

  // Wind-swept erosion streaks & dry fissure lines
  ctxD.lineCap = 'round';
  ctxB.lineCap = 'round';
  for (let i = 0; i < 65; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const len = 18 + rng() * 44;
    const ang = (rng() - 0.5) * 0.55 + 0.15;
    const x2 = x + Math.cos(ang) * len;
    const y2 = y + Math.sin(ang) * len;
    const lw = 0.8 + rng() * 1.7;

    drawWrapped(size, (x + x2) * 0.5, (y + y2) * 0.5, len, (ox, oy) => {
      const dx = ox - (x + x2) * 0.5;
      const dy = oy - (y + y2) * 0.5;
      ctxD.strokeStyle = 'rgba(72,64,54,0.14)';
      ctxD.lineWidth = lw;
      ctxD.beginPath();
      ctxD.moveTo(x + dx, y + dy);
      ctxD.lineTo(x2 + dx, y2 + dy);
      ctxD.stroke();

      ctxB.strokeStyle = 'rgba(42,42,42,0.34)';
      ctxB.lineWidth = lw + 0.4;
      ctxB.beginPath();
      ctxB.moveTo(x + dx, y + dy);
      ctxB.lineTo(x2 + dx, y2 + dy);
      ctxB.stroke();
    });
  }

  // Fine gravel pebbles & mineral grit
  for (let i = 0; i < 1600; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 0.7 + rng() * 2.2;
    const bright = rng() > 0.52;
    drawWrapped(size, x, y, r + 1, (ox, oy) => {
      ctxD.fillStyle = bright ? 'rgba(255,250,240,0.22)' : 'rgba(62,56,48,0.26)';
      ctxD.beginPath();
      ctxD.arc(ox, oy, r, 0, Math.PI * 2);
      ctxD.fill();

      ctxB.fillStyle = bright ? 'rgba(235,235,235,0.45)' : 'rgba(55,55,55,0.4)';
      ctxB.beginPath();
      ctxB.arc(ox, oy, r, 0, Math.PI * 2);
      ctxB.fill();
    });
  }

  return {
    diffuse: finalizeTexture(cDiff, 18, 11, true, anisotropy),
    bump: finalizeTexture(cBump, 18, 11, false, anisotropy),
    roughness: finalizeTexture(cRough, 18, 11, false, anisotropy),
  };
}

function createCliffTextures(anisotropy: number): {
  diffuse: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
} {
  const size = 512;
  const [cDiff, ctxD] = makeCanvas(size);
  const [cBump, ctxB] = makeCanvas(size);
  const rng = makeRng(0xc11ff99);

  ctxD.fillStyle = '#5a544c';
  ctxD.fillRect(0, 0, size, size);
  ctxB.fillStyle = '#808080';
  ctxB.fillRect(0, 0, size, size);

  // Horizontal sedimentary canyon rock strata bands
  let y = 0;
  while (y < size) {
    const h = 10 + rng() * 26;
    const tone = 72 + Math.floor(rng() * 44);
    const warm = Math.floor(rng() * 14);
    ctxD.fillStyle = `rgb(${tone + warm},${tone + Math.floor(warm * 0.5)},${tone - 4})`;
    ctxD.fillRect(0, y, size, h);

    // Dark recessed horizontal seam between strata
    ctxD.fillStyle = 'rgba(24,20,18,0.52)';
    ctxD.fillRect(0, y, size, 2.2);
    ctxD.fillStyle = 'rgba(200,188,168,0.22)';
    ctxD.fillRect(0, y + 2.2, size, 1.8);

    const bVal = 95 + Math.floor(rng() * 75);
    ctxB.fillStyle = `rgb(${bVal},${bVal},${bVal})`;
    ctxB.fillRect(0, y, size, h);
    ctxB.fillStyle = '#242424';
    ctxB.fillRect(0, y, size, 3);
    y += h;
  }

  // Vertical fracture cracks & angular mineral faces
  for (let i = 0; i < 85; i++) {
    let cx = rng() * size;
    let cy = rng() * size;
    const segs = 3 + Math.floor(rng() * 4);
    ctxD.strokeStyle = 'rgba(20,18,16,0.45)';
    ctxD.lineWidth = 1.1 + rng() * 1.8;
    ctxB.strokeStyle = 'rgba(25,25,25,0.7)';
    ctxB.lineWidth = 1.6 + rng() * 2.0;

    ctxD.beginPath();
    ctxB.beginPath();
    ctxD.moveTo(cx, cy);
    ctxB.moveTo(cx, cy);
    for (let s = 0; s < segs; s++) {
      cx += (rng() - 0.5) * 28;
      cy += 12 + rng() * 28;
      ctxD.lineTo(cx, cy);
      ctxB.lineTo(cx, cy);
    }
    ctxD.stroke();
    ctxB.stroke();
  }

  // Weathering dust & lichen speckles
  for (let i = 0; i < 700; i++) {
    const px = rng() * size;
    const py = rng() * size;
    const r = 1 + rng() * 3.5;
    ctxD.fillStyle = rng() > 0.6 ? 'rgba(165,152,130,0.16)' : 'rgba(35,34,30,0.22)';
    ctxD.fillRect(px, py, r, r * 0.8);
  }

  return {
    diffuse: finalizeTexture(cDiff, 2, 2, true, anisotropy),
    bump: finalizeTexture(cBump, 2, 2, false, anisotropy),
  };
}

function createConcreteTextures(anisotropy: number): {
  diffuse: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
} {
  const size = 256;
  const [cDiff, ctxD] = makeCanvas(size);
  const [cBump, ctxB] = makeCanvas(size);
  const rng = makeRng(0x9014c0de);

  ctxD.fillStyle = '#7b7f84';
  ctxD.fillRect(0, 0, size, size);
  ctxB.fillStyle = '#828282';
  ctxB.fillRect(0, 0, size, size);

  // Brutalist panel seams
  ctxD.strokeStyle = 'rgba(32,36,42,0.52)';
  ctxD.lineWidth = 2;
  ctxB.strokeStyle = '#303030';
  ctxB.lineWidth = 2.5;
  for (let p = 64; p < size; p += 64) {
    ctxD.beginPath();
    ctxD.moveTo(0, p);
    ctxD.lineTo(size, p);
    ctxD.moveTo(p, 0);
    ctxD.lineTo(p, size);
    ctxD.stroke();

    ctxB.beginPath();
    ctxB.moveTo(0, p);
    ctxB.lineTo(size, p);
    ctxB.moveTo(p, 0);
    ctxB.lineTo(p, size);
    ctxB.stroke();
  }

  // Formwork bolt holes & rust streaks
  for (let gx = 16; gx < size; gx += 64) {
    for (let gy = 16; gy < size; gy += 64) {
      for (const [ox, oy] of [
        [0, 0],
        [32, 0],
        [0, 32],
        [32, 32],
      ]) {
        const bx = gx + ox;
        const by = gy + oy;
        ctxD.fillStyle = 'rgba(38,40,44,0.7)';
        ctxD.beginPath();
        ctxD.arc(bx, by, 2.2, 0, Math.PI * 2);
        ctxD.fill();

        // Subtle rust drip below bolt
        const drip = ctxD.createLinearGradient(bx, by, bx, by + 18);
        drip.addColorStop(0, 'rgba(130,72,34,0.34)');
        drip.addColorStop(1, 'rgba(130,72,34,0)');
        ctxD.fillStyle = drip;
        ctxD.fillRect(bx - 1.5, by, 3, 18);

        ctxB.fillStyle = '#252525';
        ctxB.beginPath();
        ctxB.arc(bx, by, 2.4, 0, Math.PI * 2);
        ctxB.fill();
      }
    }
  }

  // Pitting & scorch noise
  for (let i = 0; i < 650; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 0.8 + rng() * 2.5;
    ctxD.fillStyle = rng() > 0.5 ? 'rgba(220,224,230,0.12)' : 'rgba(35,38,42,0.18)';
    ctxD.fillRect(x, y, r, r);
    ctxB.fillStyle = rng() > 0.5 ? 'rgba(190,190,190,0.22)' : 'rgba(55,55,55,0.28)';
    ctxB.fillRect(x, y, r, r);
  }

  return {
    diffuse: finalizeTexture(cDiff, 2, 2, true, anisotropy),
    bump: finalizeTexture(cBump, 2, 2, false, anisotropy),
  };
}

function createHazardMetalTexture(anisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size);
  const rng = makeRng(0x4a2a8d);

  // Dark weathered gunmetal armor plate with bottom yellow-amber industrial hazard stripe
  ctx.fillStyle = '#4c5661';
  ctx.fillRect(0, 0, size, size);

  // Riveted horizontal armor bands
  ctx.fillStyle = '#3b434c';
  ctx.fillRect(0, 0, size, 28);
  ctx.fillRect(0, 178, size, 16);

  // Diagonal caution stripes band
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 194, size, 42);
  ctx.clip();
  ctx.fillStyle = '#d48a28';
  ctx.fillRect(0, 194, size, 42);
  ctx.fillStyle = '#1e2228';
  for (let x = -size; x < size * 2; x += 36) {
    ctx.beginPath();
    ctx.moveTo(x, 194);
    ctx.lineTo(x + 18, 194);
    ctx.lineTo(x - 6, 236);
    ctx.lineTo(x - 24, 236);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // Rivets & battle scratches
  for (let x = 16; x < size; x += 32) {
    for (const ry of [14, 186]) {
      ctx.fillStyle = '#7e8a96';
      ctx.beginPath();
      ctx.arc(x, ry, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#20252b';
      ctx.beginPath();
      ctx.arc(x + 1, ry + 1, 1.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  for (let i = 0; i < 120; i++) {
    const sx = rng() * size;
    const sy = rng() * size;
    ctx.strokeStyle = rng() > 0.5 ? 'rgba(210,220,230,0.18)' : 'rgba(20,22,25,0.28)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(sx + (rng() - 0.5) * 26, sy + (rng() - 0.5) * 14);
    ctx.stroke();
  }

  return finalizeTexture(c, 2, 1, true, anisotropy);
}

function createSandbagTextures(anisotropy: number): {
  diffuse: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
} {
  const size = 128;
  const [cDiff, ctxD] = makeCanvas(size);
  const [cBump, ctxB] = makeCanvas(size);
  const rng = makeRng(0x5a4dba9);

  ctxD.fillStyle = '#a39171';
  ctxD.fillRect(0, 0, size, size);
  ctxB.fillStyle = '#808080';
  ctxB.fillRect(0, 0, size, size);

  // Burlap crosshatch weave
  for (let i = 0; i < size; i += 4) {
    ctxD.fillStyle = i % 8 === 0 ? 'rgba(78,64,46,0.22)' : 'rgba(230,214,184,0.16)';
    ctxD.fillRect(0, i, size, 2);
    ctxD.fillRect(i, 0, 2, size);

    ctxB.fillStyle = i % 8 === 0 ? 'rgba(50,50,50,0.36)' : 'rgba(205,205,205,0.34)';
    ctxB.fillRect(0, i, size, 2);
    ctxB.fillRect(i, 0, 2, size);
  }

  // Dust & dirt smudges
  for (let i = 0; i < 90; i++) {
    ctxD.fillStyle = rng() > 0.5 ? 'rgba(65,54,40,0.14)' : 'rgba(215,198,165,0.12)';
    ctxD.beginPath();
    ctxD.arc(rng() * size, rng() * size, 3 + rng() * 10, 0, Math.PI * 2);
    ctxD.fill();
  }

  return {
    diffuse: finalizeTexture(cDiff, 1, 1, true, anisotropy),
    bump: finalizeTexture(cBump, 1, 1, false, anisotropy),
  };
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const [c, ctx] = makeCanvas(size);
  const grad = ctx.createRadialGradient(size / 2, size / 2, 6, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(6, 9, 14, 0.58)');
  grad.addColorStop(0.55, 'rgba(6, 9, 14, 0.28)');
  grad.addColorStop(1, 'rgba(6, 9, 14, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

export function createMapTexturePack(maxAnisotropy = 8): MapTexturePack {
  const aniso = Math.min(8, Math.max(1, maxAnisotropy));
  const ground = createGroundTextures(aniso);
  const cliff = createCliffTextures(aniso);
  const concrete = createConcreteTextures(aniso);
  const hazard = createHazardMetalTexture(aniso);
  const sandbag = createSandbagTextures(aniso);
  const contactShadow = createContactShadowTexture();

  const all = [
    ground.diffuse,
    ground.bump,
    ground.roughness,
    cliff.diffuse,
    cliff.bump,
    concrete.diffuse,
    concrete.bump,
    hazard,
    sandbag.diffuse,
    sandbag.bump,
    contactShadow,
  ];

  return {
    groundDiffuse: ground.diffuse,
    groundBump: ground.bump,
    groundRoughness: ground.roughness,
    cliffDiffuse: cliff.diffuse,
    cliffBump: cliff.bump,
    concreteDiffuse: concrete.diffuse,
    concreteBump: concrete.bump,
    hazardMetalDiffuse: hazard,
    sandbagDiffuse: sandbag.diffuse,
    sandbagBump: sandbag.bump,
    contactShadow,
    dispose: () => {
      for (const t of all) t.dispose();
    },
  };
}

