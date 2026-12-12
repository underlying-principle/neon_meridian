/**
 * Procedural texture library — every pixel is generated in code (no downloaded assets).
 *
 * The look targets a dense neon night city: dark blue-black masonry, thousands of
 * individually lit windows, hand-drawn abstract signage (never real brands), and
 * wet asphalt with puddles that reflect the street.
 *
 * All generators are seeded, so a build is reproducible.
 */
import * as THREE from 'three';
import { Mulberry32, hashSeed } from '../utils/rng.ts';
import type { PbrSet, RealAssets } from './assets.ts';

type Ctx2D = CanvasRenderingContext2D;

function cv(w: number, h: number): { c: HTMLCanvasElement; g: Ctx2D } {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d')!;
  return { c, g };
}

function tex(c: HTMLCanvasElement, srgb: boolean, repeat = 1): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 4;
  t.repeat.set(repeat, repeat);
  t.needsUpdate = true;
  return t;
}

function noiseFill(g: Ctx2D, w: number, h: number, base: number, amp: number, rng: Mulberry32): void {
  const img = g.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (rng.nextFloat() - 0.5) * amp;
    d[i] = Math.max(0, Math.min(255, base + n));
    d[i + 1] = Math.max(0, Math.min(255, base + n));
    d[i + 2] = Math.max(0, Math.min(255, base + n));
    d[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
}

// ---------------------------------------------------------------------------
// Asphalt
// ---------------------------------------------------------------------------

/** Tileable asphalt: dark aggregate, tar seams, cracks. Returns albedo/normal/rough. */
export function makeAsphalt(seed: number): {
  map: THREE.CanvasTexture; normal: THREE.CanvasTexture; rough: THREE.CanvasTexture;
} {
  const S = 512;
  const rng = new Mulberry32(seed);
  const { c, g } = cv(S, S);
  g.fillStyle = '#1b1c22';
  g.fillRect(0, 0, S, S);

  // Aggregate speckle.
  for (let i = 0; i < 26000; i++) {
    const x = rng.nextFloat() * S;
    const y = rng.nextFloat() * S;
    const r = rng.nextFloat() * 1.9 + 0.3;
    const v = 24 + rng.nextFloat() * 40;
    g.fillStyle = `rgba(${v},${v + 2},${v + 6},${0.25 + rng.nextFloat() * 0.5})`;
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  }
  // Tar patches.
  for (let i = 0; i < 26; i++) {
    const x = rng.nextFloat() * S, y = rng.nextFloat() * S;
    const r = 18 + rng.nextFloat() * 90;
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    grd.addColorStop(0, 'rgba(10,10,13,0.55)');
    grd.addColorStop(1, 'rgba(10,10,13,0)');
    g.fillStyle = grd;
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  }
  // Cracks.
  g.strokeStyle = 'rgba(8,8,10,0.7)';
  for (let i = 0; i < 14; i++) {
    g.lineWidth = 0.6 + rng.nextFloat() * 1.1;
    let x = rng.nextFloat() * S, y = rng.nextFloat() * S;
    g.beginPath(); g.moveTo(x, y);
    for (let s = 0; s < 8; s++) {
      x += (rng.nextFloat() - 0.5) * 46;
      y += (rng.nextFloat() - 0.5) * 46;
      g.lineTo(x, y);
    }
    g.stroke();
  }

  // Height field -> normal map (tileable sobel).
  const H = new Float32Array(S * S);
  for (let i = 0; i < H.length; i++) H[i] = rng.nextFloat() * 0.5;
  // Blur a few times to get clumps.
  for (let pass = 0; pass < 3; pass++) {
    const tmp = new Float32Array(H.length);
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        let acc = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            acc += H[((y + dy + S) % S) * S + ((x + dx + S) % S)]!;
          }
        }
        tmp[y * S + x] = acc / 9;
      }
    }
    H.set(tmp);
  }
  const { c: nc, g: ng } = cv(S, S);
  const nimg = ng.createImageData(S, S);
  const nd = nimg.data;
  const strength = 2.4;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const l = H[y * S + ((x - 1 + S) % S)]!;
      const r = H[y * S + ((x + 1) % S)]!;
      const u = H[((y - 1 + S) % S) * S + x]!;
      const d = H[((y + 1) % S) * S + x]!;
      let nx = (l - r) * strength, ny = (u - d) * strength, nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len; ny /= len; nz /= len;
      const o = (y * S + x) * 4;
      nd[o] = (nx * 0.5 + 0.5) * 255;
      nd[o + 1] = (ny * 0.5 + 0.5) * 255;
      nd[o + 2] = (nz * 0.5 + 0.5) * 255;
      nd[o + 3] = 255;
    }
  }
  ng.putImageData(nimg, 0, 0);

  // Roughness: mostly damp asphalt, with wetter streaks.
  const { c: rc, g: rg } = cv(S, S);
  rg.fillStyle = '#6e6e6e'; // ~0.43 roughness
  rg.fillRect(0, 0, S, S);
  for (let i = 0; i < 60; i++) {
    const x = rng.nextFloat() * S, y = rng.nextFloat() * S;
    const r = 20 + rng.nextFloat() * 120;
    const grd = rg.createRadialGradient(x, y, 0, x, y, r);
    grd.addColorStop(0, 'rgba(40,40,40,0.7)');
    grd.addColorStop(1, 'rgba(40,40,40,0)');
    rg.fillStyle = grd;
    rg.beginPath(); rg.arc(x, y, r, 0, Math.PI * 2); rg.fill();
  }

  return { map: tex(c, true), normal: tex(nc, false), rough: tex(rc, false) };
}

/** Puddle / wetness mask used by the reflective ground overlay. 0 = dry, 1 = mirror. */
export function makePuddleMask(seed: number): THREE.CanvasTexture {
  const S = 512;
  const rng = new Mulberry32(seed);
  const { c, g } = cv(S, S);
  g.fillStyle = '#000';
  g.fillRect(0, 0, S, S);

  const blob = (x: number, y: number, r: number, a: number) => {
    const grd = g.createRadialGradient(x, y, r * 0.15, x, y, r);
    grd.addColorStop(0, `rgba(255,255,255,${a})`);
    grd.addColorStop(0.55, `rgba(210,210,210,${a * 0.75})`);
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd;
    g.beginPath(); g.ellipse(x, y, r, r * (0.45 + rng.nextFloat() * 0.5), rng.nextFloat() * 3, 0, Math.PI * 2); g.fill();
  };
  for (let i = 0; i < 46; i++) blob(rng.nextFloat() * S, rng.nextFloat() * S, 22 + rng.nextFloat() * 120, 0.5 + rng.nextFloat() * 0.5);
  // Fine damp sheen everywhere.
  g.globalAlpha = 0.35;
  g.fillStyle = '#3a3a3a';
  g.fillRect(0, 0, S, S);
  g.globalAlpha = 1;

  const t = tex(c, false);
  return t;
}

/** Soft radial sprite — light pools, glows, dust. */
export function makeRadialSprite(hardness = 0.0): THREE.CanvasTexture {
  const S = 128;
  const { c, g } = cv(S, S);
  const grd = g.createRadialGradient(S / 2, S / 2, S * 0.02, S / 2, S / 2, S / 2);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.25 + hardness * 0.3, 'rgba(255,255,255,0.55)');
  grd.addColorStop(0.6, 'rgba(255,255,255,0.14)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, S, S);
  return tex(c, true);
}

// ---------------------------------------------------------------------------
// Concrete / sidewalks
// ---------------------------------------------------------------------------

export function makeConcrete(seed: number, paving: boolean): {
  map: THREE.CanvasTexture; normal: THREE.CanvasTexture;
} {
  const S = 512;
  const rng = new Mulberry32(seed);
  const { c, g } = cv(S, S);
  g.fillStyle = paving ? '#2c2d33' : '#26272c';
  g.fillRect(0, 0, S, S);
  if (paving) {
    const n = 8;
    const cell = S / n;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const v = 34 + rng.nextFloat() * 16;
        g.fillStyle = `rgb(${v},${v + 1},${v + 4})`;
        g.fillRect(x * cell + 1.2, y * cell + 1.2, cell - 2.4, cell - 2.4);
        if (rng.nextBool(0.15)) {
          g.fillStyle = 'rgba(0,0,0,0.25)';
          g.fillRect(x * cell + 3, y * cell + 3, cell - 6, cell - 6);
        }
      }
    }
    g.strokeStyle = 'rgba(8,9,12,0.9)';
    g.lineWidth = 2;
    for (let i = 0; i <= n; i++) {
      g.beginPath(); g.moveTo(i * cell, 0); g.lineTo(i * cell, S); g.stroke();
      g.beginPath(); g.moveTo(0, i * cell); g.lineTo(S, i * cell); g.stroke();
    }
  } else {
    noiseFill(g, S, S, 40, 26, rng);
    g.globalAlpha = 0.35;
    for (let i = 0; i < 40; i++) {
      g.strokeStyle = 'rgba(10,10,12,0.8)';
      g.lineWidth = 0.8;
      let x = rng.nextFloat() * S, y = rng.nextFloat() * S;
      g.beginPath(); g.moveTo(x, y);
      for (let k = 0; k < 5; k++) {
        x += (rng.nextFloat() - 0.5) * 60; y += rng.nextFloat() * 40;
        g.lineTo(x, y);
      }
      g.stroke();
    }
    g.globalAlpha = 1;
  }
  // Normal map derived from a height field rather than from per-pixel noise.
  //
  // This used to be `noiseFill(ng, S, S, 128, 90, rng)` — uncorrelated random
  // pixels as a normal map. Tiled every 3 m down a 200 m footway that is pure
  // aliasing: the surface sparkles white at any distance, which is exactly how it
  // looked from the driver's seat. A height field with the slab grooves pressed
  // into it produces the bevel the eye expects and filters correctly.
  const H = new Float32Array(S * S);
  if (paving) {
    const n = 8;
    const cellPx = S / n;
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const gx = Math.min(x % cellPx, cellPx - (x % cellPx));
        const gy = Math.min(y % cellPx, cellPx - (y % cellPx));
        const edge = Math.min(gx, gy);
        // Flat slab, then a 3 px chamfer down into the joint.
        H[y * S + x] = edge < 3 ? 0.15 + (edge / 3) * 0.55 : 1;
      }
    }
  } else {
    // Smooth low-amplitude undulation for poured concrete.
    const raw = new Float32Array(S * S);
    for (let i = 0; i < raw.length; i++) raw[i] = rng.nextFloat();
    const tmp = new Float32Array(S * S);
    for (let pass = 0; pass < 4; pass++) {
      for (let y = 0; y < S; y++) {
        for (let x = 0; x < S; x++) {
          let acc = 0;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              acc += raw[((y + dy + S) % S) * S + ((x + dx + S) % S)]!;
            }
          }
          tmp[y * S + x] = acc / 9;
        }
      }
      raw.set(tmp);
    }
    for (let i = 0; i < H.length; i++) H[i] = 0.4 + raw[i]! * 0.6;
  }

  const { c: nc, g: ng } = cv(S, S);
  const nimg = ng.createImageData(S, S);
  const nd = nimg.data;
  const strength = paving ? 3.2 : 1.1;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const l = H[y * S + ((x - 1 + S) % S)]!;
      const r2 = H[y * S + ((x + 1) % S)]!;
      const u = H[((y - 1 + S) % S) * S + x]!;
      const d2 = H[((y + 1) % S) * S + x]!;
      let nx = (l - r2) * strength, ny = (u - d2) * strength, nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len; ny /= len; nz /= len;
      const o = (y * S + x) * 4;
      nd[o] = (nx * 0.5 + 0.5) * 255;
      nd[o + 1] = (ny * 0.5 + 0.5) * 255;
      nd[o + 2] = (nz * 0.5 + 0.5) * 255;
      nd[o + 3] = 255;
    }
  }
  ng.putImageData(nimg, 0, 0);
  return { map: tex(c, true), normal: tex(nc, false) };
}

// ---------------------------------------------------------------------------
// Building facades
// ---------------------------------------------------------------------------

export type FacadeKind = 'office' | 'residential' | 'industrial' | 'glass';

export interface FacadeTex {
  map: THREE.CanvasTexture;
  emissive: THREE.CanvasTexture;
  /**
   * Relief for the window reveals. Painted shadow alone cannot make an opening
   * look recessed from an oblique angle — the reveal has to actually tilt its
   * normal away from the wall, or a tower stays a flat billboard with a picture
   * of windows on it.
   */
  normal: THREE.CanvasTexture;
  /** Per-texel roughness: masonry matte, glazing near-mirror. */
  rough: THREE.CanvasTexture;
  /** Metres covered by one full texture tile. */
  tileW: number;
  tileH: number;
}

/**
 * Greyscale height field -> tangent-space normal map.
 *
 * Sobel rather than forward difference: the 3x3 kernel keeps a single-pixel
 * reveal edge from aliasing into a dotted line when the facade is minified down
 * a 200 m street.
 */
function heightToNormal(src: HTMLCanvasElement, strength = 2.2): THREE.CanvasTexture {
  const w = src.width, h = src.height;
  const sctx = src.getContext('2d')!;
  const img = sctx.getImageData(0, 0, w, h).data;
  const { c, g } = cv(w, h);
  const out = g.createImageData(w, h);
  const at = (x: number, y: number): number => {
    const xx = x < 0 ? 0 : x >= w ? w - 1 : x;
    const yy = y < 0 ? 0 : y >= h ? h - 1 : y;
    return img[(yy * w + xx) * 4]! / 255;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const tl = at(x - 1, y - 1), t = at(x, y - 1), tr = at(x + 1, y - 1);
      const l = at(x - 1, y), r = at(x + 1, y);
      const bl = at(x - 1, y + 1), b = at(x, y + 1), br = at(x + 1, y + 1);
      const dx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const dy = (bl + 2 * b + br) - (tl + 2 * t + tr);
      let nx = -dx * strength, ny = -dy * strength, nz = 1;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      const i = (y * w + x) * 4;
      out.data[i] = Math.round((nx * 0.5 + 0.5) * 255);
      out.data[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      out.data[i + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      out.data[i + 3] = 255;
    }
  }
  g.putImageData(out, 0, 0);
  // Upload the *output* canvas, and never as sRGB: a normal map is vector data,
  // and a gamma decode on it bends every normal towards the viewer.
  const tex2 = new THREE.CanvasTexture(c);
  tex2.wrapS = THREE.RepeatWrapping;
  tex2.wrapT = THREE.RepeatWrapping;
  tex2.anisotropy = 4;
  tex2.needsUpdate = true;
  return tex2;
}

/**
 * Wall albedo is deliberately *not* near-black. Under the game's moonlight a
 * 0x1a1d25 wall resolves to roughly 18/255 after tone mapping, which is why a
 * night city built from "realistic" dark colours reads as flat black slabs. These
 * values sit two to three stops higher so the masonry, reveals and panel joints
 * stay legible while the windows and neon still carry the contrast.
 */
const FACADE_PALETTES: Record<FacadeKind, {
  wall: string; wall2: string; frame: string;
  lit: string[]; neon: string[]; dim: string; litProb: number;
}> = {
  office: {
    wall: '#7b8496', wall2: '#5f6779', frame: '#343a46',
    lit: ['#ffe6c0', '#fff2dc', '#ffd79c', '#e9eef8', '#ffeccd', '#f7f0e2'],
    neon: ['#4fe8ff', '#8f7bff', '#ff5fc8'],
    dim: '#141a23', litProb: 0.33,
  },
  residential: {
    wall: '#7d6b6d', wall2: '#61514f', frame: '#3a3033',
    lit: ['#ffc286', '#ffd9a8', '#ffab74', '#ffcf9e', '#f0dcc4', '#ffe8cc'],
    neon: ['#ff7a3c', '#ff4fa8', '#ffd45a'],
    dim: '#1b1519', litProb: 0.36,
  },
  industrial: {
    wall: '#6a6d76', wall2: '#51545c', frame: '#31343b',
    lit: ['#ffe2b4', '#ffcf94', '#dfe8f6'], neon: ['#ffb03a', '#5ad8ff'],
    dim: '#12161c', litProb: 0.19,
  },
  glass: {
    // Curtain walls are almost all glazing, so at distance the mip chain averages
    // the whole facade to one colour. Kept dark and sparsely lit: a bright palette
    // turned a far tower into a flat pale panel that read as a hole in the skyline.
    wall: '#3a4657', wall2: '#2e3745', frame: '#1d242e',
    lit: ['#b8d4e8', '#cfe4f4', '#f0d0a8', '#9cc4dc'],
    neon: ['#38e0ff', '#7a8cff'],
    dim: '#0c1219', litProb: 0.14,
  },
};

/**
 * Facade atlas: 8 bays x 8 floors per texture.
 * `map` is the lit/unlit glass + masonry, `emissive` is the same windows as pure light
 * so bloom picks up exactly the lit ones.
 */
export function makeFacade(kind: FacadeKind, seed: number, wallImg?: CanvasImageSource): FacadeTex {
  const S = 1024;
  // Architectural scale, not decorative scale. The old atlas packed 8 bays and 8
  // floors into 11.4 m x 15.6 m, i.e. a 1.42 m bay and a 1.95 m storey. Real
  // stock is a ~3.4 m bay and a ~3.2 m storey; at the old numbers a 60 m tower
  // carried 30 window rows instead of 18, which is exactly what makes a building
  // read as a dollhouse. Six bays per tile keeps the resolution usable
  // (1024 px / 20.4 m = 50 px per metre) while landing on real proportions.
  const BAYS = 6, FLOORS = 6;
  const BAY_M = 3.4, FLOOR_M = 3.3;
  const TILE_W = BAYS * BAY_M, TILE_H = FLOORS * FLOOR_M;
  const cw = S / BAYS, ch = S / FLOORS;
  const rng = new Mulberry32(seed);
  const pal = FACADE_PALETTES[kind];
  const { c, g } = cv(S, S);
  const { c: ec, g: eg } = cv(S, S);
  // Height field, drawn in lockstep with the albedo so the relief lines up with
  // the window rects exactly. Mid grey is the wall plane.
  const { c: hc, g: hg } = cv(S, S);
  hg.fillStyle = '#808080';
  hg.fillRect(0, 0, S, S);
  // Roughness canvas. This is what separates glass from masonry: the pane is
  // near-mirror, the wall is matte, the frame is in between. Without it every
  // window is a flat dark rectangle that never picks up a streetlight, which is
  // the single biggest reason a facade reads as a painted panel up close.
  const { c: rc, g: rg } = cv(S, S);
  rg.fillStyle = '#d8d8d8';
  rg.fillRect(0, 0, S, S);
  // Storey bands stand slightly proud of the wall.
  for (let fy = 0; fy < FLOORS; fy++) {
    hg.fillStyle = '#9a9a9a';
    hg.fillRect(0, fy * ch + ch - 14, S, 14);
  }

  // Wall base with subtle vertical panel variation.
  g.fillStyle = pal.wall;
  g.fillRect(0, 0, S, S);

  // Photographic wall. A painted gradient has no micro-surface, so the masonry
  // never catches light and every building reads as painted cardboard. Drawing a
  // real CC0 brick / concrete / plaster scan across the tile — then tinting it to
  // the district palette — gives the wall a grain that survives minification and
  // holds up when the camera passes within a few metres.
  if (wallImg) {
    const tileM = kind === 'residential' ? 2.6 : kind === 'industrial' ? 3.2 : 2.2;
    const reps = Math.max(1, Math.round(TILE_W / tileM));
    const cell = S / reps;
    g.save();
    g.globalAlpha = kind === 'glass' ? 0.28 : 0.82;
    for (let y = 0; y < reps; y++) {
      for (let x = 0; x < reps; x++) g.drawImage(wallImg, x * cell, y * cell, cell, cell);
    }
    // Tint back to the district palette so the photo reads as this building's
    // material rather than as a pasted-on swatch.
    g.globalCompositeOperation = 'multiply';
    g.globalAlpha = 0.72;
    g.fillStyle = pal.wall;
    g.fillRect(0, 0, S, S);
    // Lift the exposure back: multiply alone drops the wall two stops and the
    // facades go black at night.
    g.globalCompositeOperation = 'lighter';
    g.globalAlpha = 0.30;
    g.fillStyle = pal.wall;
    g.fillRect(0, 0, S, S);
    g.restore();

    // Same scan into the height field, compressed around mid-grey, so the Sobel
    // pass turns real mortar joints and panel seams into relief.
    hg.save();
    hg.globalAlpha = 0.30;
    for (let y = 0; y < reps; y++) {
      for (let x = 0; x < reps; x++) hg.drawImage(wallImg, x * cell, y * cell, cell, cell);
    }
    hg.globalAlpha = 0.55;
    hg.fillStyle = '#808080';
    hg.fillRect(0, 0, S, S);
    hg.restore();
  }

  for (let i = 0; i < 60; i++) {
    g.fillStyle = `rgba(${rng.nextInt(0, 12)},${rng.nextInt(0, 12)},${rng.nextInt(0, 16)},${rng.nextFloat() * 0.25})`;
    g.fillRect(rng.nextFloat() * S, 0, 6 + rng.nextFloat() * 40, S);
  }
  // Panel joints: vertical seams every bay keep the wall from reading as a slab.
  for (let bx = 0; bx <= BAYS; bx++) {
    g.fillStyle = 'rgba(0,0,0,0.28)';
    g.fillRect(bx * cw - 1, 0, 2, S);
    g.fillStyle = 'rgba(200,215,240,0.07)';
    g.fillRect(bx * cw + 1, 0, 1, S);
  }
  // Grime streaks.
  for (let i = 0; i < 80; i++) {
    const x = rng.nextFloat() * S;
    const w = 1 + rng.nextFloat() * 5;
    const grd = g.createLinearGradient(0, 0, 0, S);
    grd.addColorStop(0, 'rgba(0,0,0,0.35)');
    grd.addColorStop(0.5, 'rgba(0,0,0,0.12)');
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd;
    g.fillRect(x, 0, w, S);
  }

  eg.fillStyle = '#000';
  eg.fillRect(0, 0, S, S);

  for (let fy = 0; fy < FLOORS; fy++) {
    for (let bx = 0; bx < BAYS; bx++) {
      const x0 = bx * cw, y0 = fy * ch;
      // Floor slab band. A strong horizontal line every storey is what makes a
      // tower read as architecture instead of as a grid of coloured tiles.
      g.fillStyle = pal.wall2;
      g.fillRect(x0, y0 + ch - 14, cw, 14);
      g.fillStyle = 'rgba(190,205,230,0.16)';
      g.fillRect(x0, y0 + ch - 15, cw, 2);
      g.fillStyle = 'rgba(0,0,0,0.34)';
      g.fillRect(x0, y0 + ch - 1, cw, 2);

      const glassKind = kind === 'glass';
      const insetX = glassKind ? 6 : 28 + rng.nextFloat() * 5;
      const insetTop = glassKind ? 8 : 34 + rng.nextFloat() * 6;
      const wx = x0 + insetX;
      const wy = y0 + insetTop;
      const ww = cw - insetX * 2;
      const wh = ch - insetTop - (glassKind ? 14 : 46);

      // Relief: the frame lip is proud, the reveal slopes in, the glass sits
      // ~12 cm back. Three tones of grey are enough to give the Sobel pass a
      // real ledge, a chamfer and a floor.
      hg.fillStyle = '#c8c8c8';
      hg.fillRect(wx - 7, wy - 7, ww + 14, wh + 14);   // surround
      hg.fillStyle = '#6e6e6e';
      hg.fillRect(wx - 3, wy - 3, ww + 6, wh + 6);     // reveal chamfer
      hg.fillStyle = '#3a3a3a';
      hg.fillRect(wx, wy, ww, wh);                     // recessed pane
      hg.fillStyle = '#e2e2e2';
      hg.fillRect(wx - 7, wy + wh + 3, ww + 14, 5);    // sill ledge

      // Roughness: frame is satin, the pane is glass.
      rg.fillStyle = '#8c8c8c';
      rg.fillRect(wx - 6, wy - 6, ww + 12, wh + 12);
      rg.fillStyle = glassKind ? '#101010' : '#242424';
      rg.fillRect(wx, wy, ww, wh);

      // Reveal: the wall thickness around the opening. Two-tone so the opening
      // has a shadowed top and a lit bottom edge.
      g.fillStyle = pal.frame;
      g.fillRect(wx - 5, wy - 5, ww + 10, wh + 10);
      g.fillStyle = 'rgba(190,205,230,0.42)';
      g.fillRect(wx - 5, wy - 5, ww + 10, 2);
      g.fillStyle = 'rgba(0,0,0,0.45)';
      g.fillRect(wx - 5, wy - 5, 2, wh + 10);
      g.fillRect(wx + ww + 3, wy - 5, 2, wh + 10);

      const lit = rng.nextFloat() < pal.litProb;
      // A lit room is mostly a warm interior; only a minority are washed with the
      // colour of the neon sign outside. Making every other window a saturated
      // primary is what turned the old facades into a quilt.
      const neonWin = lit && rng.nextBool(0.032);
      const color = neonWin
        ? pal.neon[rng.nextInt(0, pal.neon.length - 1)]!
        : pal.lit[rng.nextInt(0, pal.lit.length - 1)]!;

      if (lit) {
        // Albedo: even a brightly lit room is mostly shadow at night. The pane is
        // built from a dark base, one narrow bright band where the ceiling fixture
        // hits, and a faint bounce off the sill.
        const grd = g.createLinearGradient(wx, wy, wx, wy + wh);
        grd.addColorStop(0, shade(color, -0.16));
        grd.addColorStop(0.30, shade(color, -0.52));
        grd.addColorStop(1, shade(color, -0.76));
        g.fillStyle = grd;
        g.fillRect(wx, wy, ww, wh);

        // Ceiling wash. Keeping it to the top fifth of the pane is what separates
        // "lit room" from "fluorescent light box".
        const ceilH = wh * (0.15 + rng.nextFloat() * 0.13);
        const ceil = g.createLinearGradient(wx, wy, wx, wy + ceilH);
        ceil.addColorStop(0, hexA(color, 0.42 + rng.nextFloat() * 0.14));
        ceil.addColorStop(0.5, hexA(color, 0.14));
        ceil.addColorStop(1, hexA(color, 0));
        g.fillStyle = ceil;
        g.fillRect(wx, wy, ww, ceilH);

        // Sill bounce.
        const sill = g.createLinearGradient(wx, wy + wh, wx, wy + wh * 0.74);
        sill.addColorStop(0, hexA(color, 0.11));
        sill.addColorStop(1, hexA(color, 0));
        g.fillStyle = sill;
        g.fillRect(wx, wy + wh * 0.74, ww, wh * 0.26);

        // Interior furniture / partitions, as dark blocks that break the pane up.
        if (rng.nextBool(0.55)) {
          g.fillStyle = 'rgba(0,0,0,0.52)';
          const bh = wh * (0.18 + rng.nextFloat() * 0.28);
          g.fillRect(wx, wy + wh - bh, ww, bh);
        }
        if (rng.nextBool(0.32)) {
          g.fillStyle = 'rgba(0,0,0,0.26)';
          for (let b = 0; b < 6; b++) g.fillRect(wx, wy + (b / 6) * wh, ww, 1.5);
        }
        if (rng.nextBool(0.22)) {
          g.fillStyle = 'rgba(0,0,0,0.55)';
          const px = wx + ww * (0.2 + rng.nextFloat() * 0.5);
          g.beginPath();
          g.ellipse(px, wy + wh * 0.66, ww * 0.11, wh * 0.2, 0, 0, Math.PI * 2);
          g.fill();
        }

        // Emissive pass. `shade()` returns an opaque colour, so it cannot dim
        // anything — every earlier attempt at a "low peak" was in fact painting
        // solid white and blowing the whole facade out. Intensity has to come from
        // alpha, hence hexA().
        const peak = (neonWin ? 0.62 : 0.30) + rng.nextFloat() * (neonWin ? 0.34 : 0.30);
        const band = eg.createLinearGradient(wx, wy, wx, wy + wh);
        band.addColorStop(0, hexA(color, peak));
        band.addColorStop(0.20, hexA(color, peak * 0.66));
        band.addColorStop(0.55, hexA(color, peak * 0.26));
        band.addColorStop(1, hexA(color, peak * 0.06));
        eg.fillStyle = band;
        eg.fillRect(wx, wy, ww, wh);

        // A brighter pool directly under the fixture, so the pane is not a
        // perfectly even band.
        const cx = wx + ww * (0.3 + rng.nextFloat() * 0.4);
        const cy = wy + wh * (0.10 + rng.nextFloat() * 0.12);
        const rr = Math.max(ww, wh) * (0.5 + rng.nextFloat() * 0.3);
        const rg = eg.createRadialGradient(cx, cy, 0, cx, cy, rr);
        rg.addColorStop(0, hexA(color, peak * 0.75));
        rg.addColorStop(0.5, hexA(color, peak * 0.22));
        rg.addColorStop(1, 'rgba(0,0,0,0)');
        eg.fillStyle = rg;
        eg.fillRect(wx, wy, ww, wh);

        // Half-drawn curtain: dims the top or bottom third of the pane.
        if (rng.nextBool(0.45)) {
          const ch2 = wh * (0.25 + rng.nextFloat() * 0.35);
          eg.fillStyle = 'rgba(0,0,0,0.66)';
          if (rng.nextBool()) eg.fillRect(wx, wy, ww, ch2);
          else eg.fillRect(wx, wy + wh - ch2, ww, ch2);
        }
      } else {
        // Dark glass still reflects the sky and the sign opposite, which is what
        // gives a facade its vertical sheen at night.
        const grd = g.createLinearGradient(wx, wy, wx + ww * 0.35, wy + wh);
        grd.addColorStop(0, pal.dim);
        grd.addColorStop(0.55, shade(pal.dim, 0.10));
        grd.addColorStop(1, '#04060a');
        g.fillStyle = grd;
        g.fillRect(wx, wy, ww, wh);
        // Sky reflection: bright at the top of the pane, dying out downward.
        const refl = g.createLinearGradient(wx, wy, wx, wy + wh);
        refl.addColorStop(0, 'rgba(120,150,200,0.20)');
        refl.addColorStop(0.42, 'rgba(90,120,170,0.05)');
        refl.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = refl;
        g.fillRect(wx, wy, ww, wh);
      }

      // Mullion: a hard break down the middle of the pane. Always present, because
      // at 60+ m a facade without one collapses into a field of blobs.
      g.fillStyle = pal.frame;
      g.fillRect(wx + ww / 2 - 1.5, wy, 3, wh);
      if (ww > 56) {
        g.fillStyle = 'rgba(0,0,0,0.28)';
        g.fillRect(wx + ww * 0.25 - 1, wy, 2, wh);
        g.fillRect(wx + ww * 0.75 - 1, wy, 2, wh);
      }

      // Neon sill strip under a fraction of the windows: a thin coloured line on
      // the floor slab, which is the cheapest way to add architectural neon that
      // also blooms and reflects on the wet road.
      if (rng.nextBool(0.10)) {
        const nc = pal.neon[rng.nextInt(0, pal.neon.length - 1)]!;
        eg.fillStyle = hexA(nc, 0.55);
        eg.fillRect(x0 + 2, y0 + ch - 9, cw - 4, 2);
        g.fillStyle = hexA(nc, 0.35);
        g.fillRect(x0 + 2, y0 + ch - 9, cw - 4, 2);
      }

      // Occasional AC unit under the window.
      if (!glassKind && rng.nextBool(0.18)) {
        g.fillStyle = '#3a3d42';
        g.fillRect(wx + ww * 0.6, wy + wh + 4, ww * 0.32, 12);
        g.fillStyle = 'rgba(0,0,0,0.5)';
        g.fillRect(wx + ww * 0.62, wy + wh + 6, ww * 0.28, 8);
      }
    }
  }


  return {
    map: tex(c, true),
    emissive: tex(ec, true),
    normal: heightToNormal(hc),
    rough: tex(rc, false),
    tileW: TILE_W,
    tileH: TILE_H,
  };
}

/** Ground-floor shop strip: bright interiors, awnings, abstract sign bands. */
export function makeStorefront(seed: number): { map: THREE.CanvasTexture; emissive: THREE.CanvasTexture } {
  const W = 1024, H = 256;
  const rng = new Mulberry32(seed);
  const { c, g } = cv(W, H);
  const { c: ec, g: eg } = cv(W, H);
  g.fillStyle = '#141216'; g.fillRect(0, 0, W, H);
  eg.fillStyle = '#000'; eg.fillRect(0, 0, W, H);

  const shops = 4;
  const sw = W / shops;
  const palettes = [
    ['#ffcf8a', '#ff8a3d'], ['#a9f4ff', '#3dd6ff'], ['#ffb0e8', '#ff4fd0'],
    ['#d8ffb0', '#7dff9a'], ['#ffe9a8', '#ffc23d'],
  ];
  for (let s = 0; s < shops; s++) {
    const x0 = s * sw;
    const pal = palettes[rng.nextInt(0, palettes.length - 1)]!;
    // Sign band.
    const bandH = 54;
    g.fillStyle = '#0d0c10'; g.fillRect(x0, 0, sw, bandH);
    eg.fillStyle = '#0d0c10'; eg.fillRect(x0, 0, sw, bandH);
    // Abstract lettering on the band.
    const col = pal[1]!;
    for (let i = 0; i < 4; i++) {
      drawGlyph(g, x0 + 26 + i * 44, 10, 34, col, rng, 0.9);
      drawGlyph(eg, x0 + 26 + i * 44, 10, 34, col, rng, 0.9);
    }
    // Awning.
    g.fillStyle = shade(col, -0.55);
    g.fillRect(x0 + 6, bandH, sw - 12, 16);
    for (let i = 0; i < 10; i++) {
      g.fillStyle = i % 2 ? shade(col, -0.2) : shade(col, -0.65);
      g.fillRect(x0 + 6 + i * (sw - 12) / 10, bandH, (sw - 12) / 10, 16);
    }
    // Shop window: a lit interior seen through glass, not a coloured rectangle.
    // A bright ceiling strip at the top and a falloff toward the floor is what makes
    // this read as a room rather than a lightbox.
    const wx = x0 + 14, wy = bandH + 26, ww = sw - 28, wh = H - wy - 14;
    const grd = g.createLinearGradient(wx, wy, wx, wy + wh);
    grd.addColorStop(0, shade(pal[0]!, -0.10));
    grd.addColorStop(0.18, shade(pal[0]!, -0.30));
    grd.addColorStop(0.65, shade(pal[1]!, -0.52));
    grd.addColorStop(1, shade(pal[1]!, -0.72));
    g.fillStyle = grd; g.fillRect(wx, wy, ww, wh);

    // Emissive: bright at the ceiling, fading down. Kept well under 1.0 so the
    // bloom pass glows it instead of clipping it to flat white.
    const egr = eg.createLinearGradient(wx, wy, wx, wy + wh);
    egr.addColorStop(0, shade(pal[0]!, -0.02));
    egr.addColorStop(0.22, shade(pal[0]!, -0.34));
    egr.addColorStop(0.70, shade(pal[1]!, -0.62));
    egr.addColorStop(1, shade(pal[1]!, -0.80));
    eg.fillStyle = egr; eg.fillRect(wx, wy, ww, wh);

    // Ceiling light strip.
    g.fillStyle = '#fff6e0'; g.fillRect(wx + 6, wy + 5, ww - 12, 5);
    eg.fillStyle = '#fff6e0'; eg.fillRect(wx + 6, wy + 5, ww - 12, 5);

    // Interior clutter, low contrast so it does not turn into a grid of black bars.
    g.fillStyle = 'rgba(0,0,0,0.30)';
    eg.fillStyle = 'rgba(0,0,0,0.30)';
    for (let i = 0; i < 3; i++) {
      const sy = wy + 34 + i * (wh / 3.4);
      g.fillRect(wx + 10, sy, ww - 20, 4);
      eg.fillRect(wx + 10, sy, ww - 20, 4);
      for (let k = 0; k < 5; k++) {
        const bw = 10 + rng.nextFloat() * 14;
        const bh = 10 + rng.nextFloat() * 20;
        g.fillRect(wx + 18 + k * (ww - 36) / 5, sy - bh, bw, bh);
        eg.fillRect(wx + 18 + k * (ww - 36) / 5, sy - bh, bw, bh);
      }
    }
    // Door recess.
    g.fillStyle = 'rgba(0,0,0,0.62)';
    eg.fillStyle = 'rgba(0,0,0,0.62)';
    g.fillRect(wx + ww - 46, wy + wh - 96, 34, 96);
    eg.fillRect(wx + ww - 46, wy + wh - 96, 34, 96);
    // Muntins.
    g.fillStyle = 'rgba(10,10,12,0.85)';
    eg.fillStyle = 'rgba(10,10,12,0.85)';
    for (let i = 1; i < 3; i++) {
      g.fillRect(wx + (i * ww) / 3, wy, 5, wh);
      eg.fillRect(wx + (i * ww) / 3, wy, 5, wh);
    }
    g.strokeStyle = 'rgba(10,10,12,0.95)'; g.lineWidth = 8;
    g.strokeRect(wx, wy, ww, wh);
    eg.strokeStyle = 'rgba(10,10,12,0.95)'; eg.lineWidth = 8;
    eg.strokeRect(wx, wy, ww, wh);
  }


  return { map: tex(c, true), emissive: tex(ec, true) };
}

// ---------------------------------------------------------------------------
// Neon signage
// ---------------------------------------------------------------------------

const NEON = ['#ff2fbe', '#22e6ff', '#ffb020', '#ff3355', '#8a5cff', '#2bffa8', '#ff7a1a'];

/** Pseudo-CJK glyph built from strokes — reads as signage, never a real word/brand. */
function drawGlyph(g: Ctx2D, x: number, y: number, s: number, color: string, rng: Mulberry32, alpha = 1): void {
  g.save();
  g.globalAlpha = alpha;
  g.strokeStyle = color;
  g.lineWidth = Math.max(2, s * 0.11);
  g.lineCap = 'round';
  g.lineJoin = 'round';
  const m = s * 0.12;
  const x0 = x + m, y0 = y + m, x1 = x + s - m, y1 = y + s - m;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const strokes = rng.nextInt(3, 6);
  for (let i = 0; i < strokes; i++) {
    const kind = rng.nextInt(0, 3);
    g.beginPath();
    if (kind === 0) {
      const yy = y0 + (y1 - y0) * (0.2 + rng.nextFloat() * 0.6);
      g.moveTo(x0, yy); g.lineTo(x1, yy);
    } else if (kind === 1) {
      const xx = x0 + (x1 - x0) * (0.2 + rng.nextFloat() * 0.6);
      g.moveTo(xx, y0); g.lineTo(xx, y1);
    } else if (kind === 2) {
      g.moveTo(x0 + (x1 - x0) * rng.nextFloat(), y0);
      g.lineTo(x0 + (x1 - x0) * rng.nextFloat(), y1);
    } else {
      g.moveTo(cx, y0); g.lineTo(x1, cy); g.lineTo(cx, y1); g.lineTo(x0, cy); g.closePath();
    }
    g.stroke();
  }
  g.restore();
}

export interface SignMeta {
  /** Cell grid. */
  cols: number; rows: number;
  /** Atlas sub-rectangle (UV space) the grid lives in. */
  u0: number; v0: number; uw: number; vh: number;
}

/** One texture holding every sign and billboard cell. */
export interface MergedSignAtlas {
  map: THREE.CanvasTexture;
  signs: { cols: number; rows: number };
  billboards: { cols: number; rows: number };
}

/** Draws one vertical neon signboard into the cell at (x0, y0) of size CW x CH. */
function paintSignCell(g: Ctx2D, x0: number, y0: number, CW: number, CH: number, rng: Mulberry32): void {
  const main = NEON[rng.nextInt(0, NEON.length - 1)]!;
  const accent = NEON[rng.nextInt(0, NEON.length - 1)]!;
  const dark = rng.nextBool(0.45);
  const style = rng.nextInt(0, 2);

  // Panel.
  g.fillStyle = dark ? '#07070a' : shade(main, -0.72);
  g.fillRect(x0 + 4, y0 + 4, CW - 8, CH - 8);

  // Neon border tubes.
  g.shadowColor = main;
  g.shadowBlur = 16;
  g.strokeStyle = main;
  g.lineWidth = 6;
  g.strokeRect(x0 + 10, y0 + 10, CW - 20, CH - 20);
  g.shadowBlur = 0;

  if (style === 0) {
    // Glyphs stacked vertically.
    const n = rng.nextInt(3, 5);
    const gs = Math.min(CW - 44, (CH - 70) / n - 12);
    for (let i = 0; i < n; i++) {
      const gy = y0 + 34 + i * (gs + 12);
      g.shadowColor = accent;
      g.shadowBlur = 12;
      drawGlyph(g, x0 + (CW - gs) / 2, gy, gs, accent, rng, 1);
      g.shadowBlur = 0;
    }
  } else if (style === 1) {
    // One large glyph over a pair of tubes: the "single character" shop sign.
    const gs = CW - 40;
    g.shadowColor = accent;
    g.shadowBlur = 14;
    drawGlyph(g, x0 + (CW - gs) / 2, y0 + 40, gs, accent, rng, 1);
    g.shadowBlur = 0;
    g.fillStyle = main;
    g.fillRect(x0 + 22, y0 + CH - 74, CW - 44, 7);
    g.fillRect(x0 + 22, y0 + CH - 52, CW - 44, 7);
  } else {
    // Ring emblem with a small glyph column beneath.
    g.strokeStyle = accent;
    g.lineWidth = 9;
    g.shadowColor = accent;
    g.shadowBlur = 18;
    g.beginPath();
    g.arc(x0 + CW / 2, y0 + 70, CW * 0.27, 0, Math.PI * 2);
    g.stroke();
    g.shadowBlur = 0;
    const gs = CW - 62;
    for (let i = 0; i < 2; i++) {
      g.shadowColor = main;
      g.shadowBlur = 10;
      drawGlyph(g, x0 + (CW - gs) / 2, y0 + 146 + i * (gs + 14), gs, main, rng, 1);
      g.shadowBlur = 0;
    }
  }
  // Small accent bar.
  g.fillStyle = main;
  g.fillRect(x0 + 24, y0 + CH - 26, CW - 48, 5);
}

/** Draws one horizontal billboard into the cell at (x0, y0) of size CW x CH. */
function paintBillboardCell(g: Ctx2D, x0: number, y0: number, CW: number, CH: number, rng: Mulberry32): void {
  const main = NEON[rng.nextInt(0, NEON.length - 1)]!;
  const accent = NEON[rng.nextInt(0, NEON.length - 1)]!;
  const style = rng.nextInt(0, 3);

  g.fillStyle = shade(main, -0.8);
  g.fillRect(x0 + 6, y0 + 6, CW - 12, CH - 12);
  g.shadowColor = main; g.shadowBlur = 24;
  g.strokeStyle = main; g.lineWidth = 8;
  g.strokeRect(x0 + 14, y0 + 14, CW - 28, CH - 28);
  g.shadowBlur = 0;

  if (style === 0) {
    // Big glyph pair + underline.
    for (let i = 0; i < 2; i++) {
      g.shadowColor = accent; g.shadowBlur = 20;
      drawGlyph(g, x0 + 90 + i * 170, y0 + 52, 150, accent, rng, 1);
      g.shadowBlur = 0;
    }
    g.fillStyle = main;
    g.fillRect(x0 + 70, y0 + 214, CW - 140, 6);
  } else if (style === 1) {
    // Abstract neon rings + bars.
    g.strokeStyle = accent; g.lineWidth = 10;
    g.shadowColor = accent; g.shadowBlur = 22;
    for (let i = 0; i < 3; i++) {
      g.beginPath();
      g.arc(x0 + 120 + i * 130, y0 + 128, 52 - i * 8, 0, Math.PI * 2);
      g.stroke();
    }
    g.shadowBlur = 0;
    g.fillStyle = main;
    g.fillRect(x0 + 40, y0 + 208, CW - 80, 8);
  } else if (style === 2) {
    // Speed stripes (racing signage, still abstract).
    g.fillStyle = accent;
    for (let i = 0; i < 5; i++) {
      g.save();
      g.translate(x0 + 60 + i * 82, y0 + 128);
      g.rotate(-0.35);
      g.fillRect(-14, -70, 28, 140);
      g.restore();
    }
    g.fillStyle = main;
    g.fillRect(x0 + 40, y0 + 30, CW - 80, 10);
  } else {
    // Four small glyphs on one line — the "row of shops" fascia.
    const gs = 120;
    for (let i = 0; i < 4; i++) {
      g.shadowColor = i % 2 ? accent : main; g.shadowBlur = 16;
      drawGlyph(g, x0 + 60 + i * 118, y0 + 68, gs, i % 2 ? accent : main, rng, 1);
      g.shadowBlur = 0;
    }
  }
}

/**
 * Every sign and billboard cell in ONE texture.
 *
 * Layout (2048 x 1536): billboards fill the top 512 px (4 x 2 cells of 512 x 256),
 * signboards the lower 1024 px (16 x 4 cells of 128 x 256). Cell aspect ratios are
 * the native ones, so nothing is stretched on the boards, and a 64-cell sign grid
 * gives four times the variety of the old 16-cell atlas. One material means one
 * draw call per chunk for all signage instead of two.
 */
export function makeMergedSignAtlas(seed: number): MergedSignAtlas {
  const W = 2048;
  const BB_H = 512;
  const SIG_W = 128, SIG_H = 256;
  const sigCols = 16, sigRows = 4;
  const H = BB_H + sigRows * SIG_H;
  const { c, g } = cv(W, H);
  const rng = new Mulberry32(seed);
  g.fillStyle = '#000';
  g.fillRect(0, 0, W, H);

  // Billboards: 4 x 2 cells of 512 x 256.
  for (let ry = 0; ry < 2; ry++) {
    for (let rx = 0; rx < 4; rx++) {
      paintBillboardCell(g, rx * 512, ry * 256, 512, 256, rng);
    }
  }
  for (let ry = 0; ry < sigRows; ry++) {
    for (let rx = 0; rx < sigCols; rx++) {
      paintSignCell(g, rx * SIG_W, BB_H + ry * SIG_H, SIG_W, SIG_H, rng);
    }
  }
  const t = tex(c, true);
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  t.anisotropy = 8;
  return {
    map: t,
    signs: { cols: sigCols, rows: sigRows },
    billboards: { cols: 4, rows: 2 },
  };
}

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------

/** Monochrome value noise used for shader distortion (rain ripples, reflections). */
/** One smoothed value-noise field, as raw bytes. */
function noiseField(seed: number, size: number): Uint8Array {
  const rng = new Mulberry32(seed);
  const { g } = cv(size, size);
  noiseFill(g, size, size, 128, 255, rng);
  // Smooth once so it is usable as a distortion field.
  const img = g.getImageData(0, 0, size, size);
  const src = new Uint8ClampedArray(img.data);
  const out = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let acc = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          acc += src[(((y + dy + size) % size) * size + ((x + dx + size) % size)) * 4]!;
        }
      }
      out[y * size + x] = acc / 9;
    }
  }
  return out;
}

function noiseTexture(fields: Uint8Array[], size: number): THREE.CanvasTexture {
  const { c, g } = cv(size, size);
  const img = g.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    for (let ch = 0; ch < 3; ch++) img.data[i * 4 + ch] = fields[Math.min(ch, fields.length - 1)]![i]!;
    img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return tex(c, false);
}

export function makeNoise(seed: number, size = 256): THREE.CanvasTexture {
  const f = noiseField(seed, size);
  return noiseTexture([f], size);
}

/**
 * The same noise with an independent field in each channel: a shader that
 * needs a warp vector and a grain term gets them from one tap instead of three.
 */
export function makeNoiseRGB(seed: number, size = 256): THREE.CanvasTexture {
  return noiseTexture([
    noiseField(seed, size), noiseField(seed ^ 0x9e37, size), noiseField(seed ^ 0x51f1, size),
  ], size);
}

/** Vertical gradient for light shafts / fog planes. */
export function makeShaftTexture(): THREE.CanvasTexture {
  const { c, g } = cv(64, 256);
  const grd = g.createLinearGradient(0, 0, 0, 256);
  grd.addColorStop(0, 'rgba(255,255,255,0.55)');
  grd.addColorStop(0.35, 'rgba(255,255,255,0.18)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd; g.fillRect(0, 0, 64, 256);
  const t = tex(c, true);
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

// ---------------------------------------------------------------------------
// Colour helpers
// ---------------------------------------------------------------------------

export function shade(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16);
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  if (amount >= 0) {
    r = r + (255 - r) * amount; g = g + (255 - g) * amount; b = b + (255 - b) * amount;
  } else {
    r *= 1 + amount; g *= 1 + amount; b *= 1 + amount;
  }
  return `rgb(${r | 0},${g | 0},${b | 0})`;
}

export function hexA(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

// ---------------------------------------------------------------------------
// Bundle
// ---------------------------------------------------------------------------

/** A signage material source: the atlas texture plus the cell grid inside it. */
export interface SignTex extends SignMeta {
  map: THREE.CanvasTexture;
}

/** A tiling surface set. `rough` is absent for the procedural concrete fallback. */
export interface SurfaceTex {
  map: THREE.Texture;
  normal: THREE.Texture;
  rough?: THREE.Texture;
}

export interface TextureBundle {
  asphalt: SurfaceTex;
  puddle: THREE.CanvasTexture;
  concrete: SurfaceTex;
  paving: SurfaceTex;
  /** One tileable facade set per family, with its metre-space tile size. */
  facades: Record<FacadeKind, FacadeTex>;
  storefront: ReturnType<typeof makeStorefront>;
  /** Signboard cells (vertical) and billboard cells (horizontal), same atlas. */
  signs: SignTex;
  billboards: SignTex;
  glow: THREE.CanvasTexture;
  noise: THREE.CanvasTexture;
  shaft: THREE.CanvasTexture;
  /** Short fascia boards in the sign atlas (same kit). */
  fascia?: SignTex;
}

export function buildTextures(
  seed = hashSeed('neon-meridian'),
  assets?: RealAssets,
): TextureBundle {
  const atlas = makeMergedSignAtlas(seed ^ 0xaa);
  // One texture, two cell grids: the billboards occupy the top block of the
  // canvas and the vertical signboards the rest. Both materials share the map so
  // only the UV rectangle differs.
  const bbVh = 512 / 1536;
  const signs: SignTex = {
    map: atlas.map,
    cols: atlas.signs.cols, rows: atlas.signs.rows,
    u0: 0, v0: 0, uw: 1, vh: 1 - bbVh,
  };
  const billboards: SignTex = {
    map: atlas.map,
    cols: atlas.billboards.cols, rows: atlas.billboards.rows,
    u0: 0, v0: 1 - bbVh, uw: 1, vh: bbVh,
  };

  const wallFor = (kind: FacadeKind): CanvasImageSource | undefined => {
    const p = assets?.pbr;
    if (!p) return undefined;
    const pick = kind === 'residential' ? (p.brick ?? p.plaster ?? p.concrete)
      : kind === 'industrial' ? (p.concrete ?? p.metal)
        : kind === 'glass' ? p.concrete
          : (p.plaster ?? p.concrete ?? p.brick);
    return (pick?.color?.image ?? undefined) as CanvasImageSource | undefined;
  };

  const bundle: TextureBundle = {
    asphalt: assets?.pbr.asphalt ? realSurface(assets.pbr.asphalt) : makeAsphalt(seed ^ 0x11),
    puddle: makePuddleMask(seed ^ 0x22),
    concrete: assets?.pbr.concrete ? realSurface(assets.pbr.concrete) : makeConcrete(seed ^ 0x33, false),
    paving: assets?.pbr.paving ? realSurface(assets.pbr.paving) : makeConcrete(seed ^ 0x44, true),
    facades: {
      office: makeFacade('office', seed ^ 0x55, wallFor('office')),
      residential: makeFacade('residential', seed ^ 0x66, wallFor('residential')),
      industrial: makeFacade('industrial', seed ^ 0x77, wallFor('industrial')),
      glass: makeFacade('glass', seed ^ 0x88, wallFor('glass')),
    },
    storefront: makeStorefront(seed ^ 0x99),
    signs,
    billboards,
    glow: makeRadialSprite(),
    noise: makeNoiseRGB(seed ^ 0xcc),
    shaft: makeShaftTexture(),
  };
  return bundle;
}

/**
 * Adapt a photographic PBR set to the shape the city materials expect.
 *
 * `repeat` is left at 1: the geometry already carries world-space UVs in tiles,
 * so the metre-per-tile scale is applied per material instead of mutating a
 * texture shared by several of them.
 */
function realSurface(set: PbrSet): { map: THREE.Texture; normal: THREE.Texture; rough: THREE.Texture } {
  const map = set.color;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  const normal = set.normal ?? set.color;
  normal.wrapS = normal.wrapT = THREE.RepeatWrapping;
  const rough = set.rough ?? set.color;
  rough.wrapS = rough.wrapT = THREE.RepeatWrapping;
  return { map, normal, rough };
}

// ---------------------------------------------------------------------------
// Chunk metadata (plain data, safe to postMessage to the worker)
// ---------------------------------------------------------------------------

/** Sub-rectangle of an atlas that one tileable family occupies. */
export interface AtlasMeta {
  /** u0/v0 are the top-left of the inset region; uw/vh its span. */
  u0: number; v0: number; uw: number; vh: number;
}

/** Everything the chunk builder needs from the texture set, as plain data (worker-safe). */
export interface ChunkTexMeta {
  facades: Record<FacadeKind, AtlasMeta & { tileW: number; tileH: number }>;
  signs: SignMeta;
  billboards: SignMeta;
}

const FULL: AtlasMeta = { u0: 0, v0: 0, uw: 1, vh: 1 };

/** Plain-data texture metadata for the chunk builder (runs in a Web Worker). */
export function buildChunkTexMeta(tex: TextureBundle): ChunkTexMeta {
  const facades = {} as ChunkTexMeta['facades'];
  for (const k of ['office', 'residential', 'industrial', 'glass'] as FacadeKind[]) {
    facades[k] = { tileW: tex.facades[k].tileW, tileH: tex.facades[k].tileH, ...FULL };
  }
  const { map: _s, ...signs } = tex.signs;
  const { map: _b, ...billboards } = tex.billboards;
  void _s; void _b;
  return { facades, signs, billboards };
}
