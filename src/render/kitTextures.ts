/**
 * Kit textures — everything the street-level detail kit (`world/kit.ts`) samples.
 *
 *   - shop interiors: an atlas of lit interiors seen straight on, so a shop unit
 *     can have a real room behind its glass instead of a painted shopfront
 *   - neon signage: legible signs (vertical blade boards and horizontal
 *     billboards) drawn with glow, replacing the abstract-glyph atlas
 *
 * Everything is drawn on 2D canvases at boot, deterministically.
 */
import * as THREE from 'three';
import type { TextureBundle, SignTex } from './textures.ts';
import { Mulberry32 } from '../utils/rng.ts';

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  return [c, ctx];
}

function tex(c: HTMLCanvasElement, srgb = true): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 4;
  return t;
}

// ---------------------------------------------------------------------------
// Shop interiors: 4 x 2 cells of 512 x 512, in the lower half of the atlas
// ---------------------------------------------------------------------------

export const SHOP_COLS = 4;
export const SHOP_ROWS = 2;
export const SHOP_KINDS = SHOP_COLS * SHOP_ROWS;

/** UV rect of one interior cell. */
export function shopCell(kind: number): { u0: number; u1: number; v0: number; v1: number } {
  const col = kind % SHOP_COLS;
  const row = Math.floor(kind / SHOP_COLS) % SHOP_ROWS;
  return {
    u0: col / SHOP_COLS,
    u1: (col + 1) / SHOP_COLS,
    v1: 0.5 - (row / SHOP_ROWS) * 0.5,
    v0: 0.5 - ((row + 1) / SHOP_ROWS) * 0.5,
  };
}

type Rng = () => number;

function paintInterior(ctx: CanvasRenderingContext2D, x: number, y: number, kind: number, rnd: Rng): void {
  const S = 256;
  const r = (a: number, b: number) => a + rnd() * (b - a);
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.rect(0, 0, S, S);
  ctx.clip();

  const wall = ctx.createLinearGradient(0, 0, 0, S);
  const vGrad = (top: string, bottom: string) => { wall.addColorStop(0, top); wall.addColorStop(1, bottom); return wall; };
  const round = (x0: number, y0: number, w: number, h: number, rad: number) => {
    ctx.beginPath();
    ctx.moveTo(x0 + rad, y0);
    ctx.arcTo(x0 + w, y0, x0 + w, y0 + h, rad);
    ctx.arcTo(x0 + w, y0 + h, x0, y0 + h, rad);
    ctx.arcTo(x0, y0 + h, x0, y0, rad);
    ctx.arcTo(x0, y0, x0 + w, y0, rad);
    ctx.closePath();
  };
  const glowDot = (cx: number, cy: number, rad: number, color: string) => {
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    g.addColorStop(0, color);
    g.addColorStop(0.25, color);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
  };
  const strokes = (cx: number, cy: number, w: number, h: number, n: number, color: string, lw: number) => {
    // Pseudo-lettering: a few confident strokes read as text at street distance.
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    for (let i = 0; i < n; i++) {
      const sx = cx + r(0.1, 0.85) * w, sy = cy + r(0.1, 0.85) * h;
      const ex = sx + r(-0.35, 0.35) * w, ey = sy + r(-0.3, 0.3) * h;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(ex, ey);
      ctx.stroke();
    }
  };
  /** Floor from `y0` down, with a few perspective joints. */
  const floor = (y0: number, color: string, joint: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(0, y0, S, S - y0);
    ctx.strokeStyle = joint;
    ctx.lineWidth = 1.5;
    for (let i = -4; i <= 4; i++) {
      ctx.beginPath();
      ctx.moveTo(S / 2 + i * 14, y0);
      ctx.lineTo(S / 2 + i * 46, S);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(0, y0 + (S - y0) * 0.45);
    ctx.lineTo(S, y0 + (S - y0) * 0.45);
    ctx.stroke();
  };
  /** Ceiling band with light strips. */
  const ceiling = (color: string, strips: number, light: string, y0 = 0, h = 34) => {
    ctx.fillStyle = color;
    ctx.fillRect(0, y0, S, h);
    for (let i = 0; i < strips; i++) {
      const w = S / strips;
      ctx.fillStyle = light;
      ctx.shadowColor = light;
      ctx.shadowBlur = 16;
      ctx.fillRect(i * w + w * 0.16, y0 + h * 0.36, w * 0.68, 7);
      ctx.shadowBlur = 0;
    }
  };

  switch (kind) {
    case 0: {
      // Ramen bar: noren curtains, menu boards, pendant lamps, a long counter.
      ctx.fillStyle = vGrad('#4a2c18', '#1a0e07');
      ctx.fillRect(0, 0, S, S);
      ceiling('#120a05', 1, '#ffd9a0');
      for (let i = 0; i < 5; i++) {
        ctx.fillStyle = i % 2 ? '#a51d27' : '#8c1620';
        ctx.fillRect(10 + i * 48, 34, 40, 62);
        strokes(14 + i * 48, 40, 32, 44, 2, 'rgba(255,240,220,.85)', 3);
      }
      for (let i = 0; i < 3; i++) {
        ctx.fillStyle = '#efe3c6';
        ctx.fillRect(150 + i * 34, 104, 30, 50);
        strokes(153 + i * 34, 108, 24, 40, 4, '#3a1d10', 2);
      }
      for (const lx of [64, 128, 192]) glowDot(lx, 110, 34, 'rgba(255,205,130,.95)');
      ctx.fillStyle = '#2a1509';
      ctx.fillRect(0, 150, S, 10);
      ctx.fillStyle = vGrad('#8a5528', '#4a2a10');
      ctx.fillRect(0, 160, S, 50);
      ctx.fillStyle = 'rgba(255,190,110,.35)';
      ctx.fillRect(0, 160, S, 4);
      floor(210, '#2b1a10', 'rgba(0,0,0,.5)');
      break;
    }
    case 1: {
      // Convenience store: cool white light, rows of shelves with product colour.
      ctx.fillStyle = vGrad('#d6e2e8', '#93a8b2');
      ctx.fillRect(0, 0, S, S);
      ceiling('#eef6f9', 3, '#ffffff');
      for (let row = 0; row < 3; row++) {
        const sy = 62 + row * 50;
        ctx.fillStyle = '#f3f8fa';
        ctx.fillRect(12, sy + 30, S - 24, 5);
        ctx.fillStyle = 'rgba(40,60,70,.35)';
        ctx.fillRect(12, sy + 35, S - 24, 3);
        for (let i = 0; i < 30; i++) {
          ctx.fillStyle = `hsl(${Math.floor(r(0, 360))}, ${Math.floor(r(55, 95))}%, ${Math.floor(r(45, 68))}%)`;
          const w = r(5, 11), h = r(14, 28);
          ctx.fillRect(14 + i * 7.6, sy + 30 - h, w, h);
        }
      }
      ctx.fillStyle = '#e8412f';
      ctx.fillRect(6, 46, 30, 54);
      ctx.fillStyle = '#fff';
      strokes(10, 52, 22, 40, 3, '#ffffff', 3);
      floor(212, '#b9c4c9', 'rgba(70,90,100,.45)');
      break;
    }
    case 2: {
      // Street kitchen: hanging lanterns, roasted skewers, a steel counter.
      ctx.fillStyle = vGrad('#5a2c0a', '#1e0e04');
      ctx.fillRect(0, 0, S, S);
      ceiling('#160a03', 2, '#ffb347');
      for (const lx of [46, 128, 210]) {
        glowDot(lx, 72, 40, 'rgba(255,120,60,.75)');
        ctx.fillStyle = '#d42a1e';
        ctx.beginPath();
        ctx.ellipse(lx, 72, 15, 20, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#f5d08a';
        ctx.fillRect(lx - 15, 70, 30, 3);
      }
      ctx.fillStyle = '#c9a15a';
      ctx.fillRect(20, 110, S - 40, 4);
      for (let i = 0; i < 8; i++) {
        ctx.fillStyle = i % 2 ? '#7a3d12' : '#9a5520';
        ctx.beginPath();
        ctx.ellipse(32 + i * 27, 130, 7, 17, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = vGrad('#a9b2b8', '#5d676e');
      ctx.fillRect(0, 158, S, 52);
      ctx.fillStyle = 'rgba(255,170,90,.4)';
      ctx.fillRect(0, 158, S, 5);
      floor(210, '#2a1a12', 'rgba(0,0,0,.5)');
      break;
    }
    case 3: {
      // Arcade: a dark room with a wall of bright cabinets.
      ctx.fillStyle = '#08060f';
      ctx.fillRect(0, 0, S, S);
      ceiling('#05040a', 1, '#b26bff', 0, 22);
      for (let row = 0; row < 2; row++) {
        for (let col = 0; col < 4; col++) {
          const x0 = 12 + col * 60, y0 = 34 + row * 88;
          const hue = Math.floor(r(0, 360));
          ctx.fillStyle = '#15121f';
          ctx.fillRect(x0, y0, 54, 84);
          const g = ctx.createLinearGradient(x0, y0, x0 + 48, y0 + 62);
          g.addColorStop(0, `hsl(${hue},100%,62%)`);
          g.addColorStop(1, `hsl(${(hue + 90) % 360},100%,45%)`);
          ctx.fillStyle = g;
          ctx.shadowColor = `hsl(${hue},100%,60%)`;
          ctx.shadowBlur = 18;
          ctx.fillRect(x0 + 4, y0 + 4, 46, 58);
          ctx.shadowBlur = 0;
          ctx.fillStyle = 'rgba(0,0,0,.45)';
          for (let l = 0; l < 6; l++) ctx.fillRect(x0 + 4, y0 + 8 + l * 9, 46, 2);
          ctx.fillStyle = `hsl(${(hue + 180) % 360},100%,70%)`;
          ctx.beginPath();
          ctx.arc(x0 + 18, y0 + 74, 4, 0, Math.PI * 2);
          ctx.arc(x0 + 38, y0 + 74, 4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      floor(212, '#0c0a16', 'rgba(80,220,255,.35)');
      break;
    }
    case 4: {
      // Boutique: backlit panels and pale mannequins on a glossy floor.
      ctx.fillStyle = vGrad('#3a1d40', '#120916');
      ctx.fillRect(0, 0, S, S);
      ceiling('#160a1a', 2, '#ffc6ea');
      for (let i = 0; i < 3; i++) {
        const g = ctx.createLinearGradient(0, 44, 0, 200);
        g.addColorStop(0, 'rgba(255,214,240,.95)');
        g.addColorStop(1, 'rgba(255,150,210,.35)');
        ctx.fillStyle = g;
        ctx.fillRect(14 + i * 80, 44, 62, 158);
        ctx.fillStyle = 'rgba(40,14,36,.85)';
        ctx.beginPath();
        ctx.arc(45 + i * 80, 92, 10, 0, Math.PI * 2);
        ctx.fill();
        ctx.moveTo(30 + i * 80, 170);
        ctx.lineTo(45 + i * 80, 104);
        ctx.lineTo(60 + i * 80, 170);
        ctx.closePath();
        ctx.fill();
      }
      floor(204, '#1a0f1c', 'rgba(255,190,230,.3)');
      break;
    }
    case 5: {
      // Workshop: pegboard tool wall, hazard stripes, a lift silhouette.
      ctx.fillStyle = vGrad('#34373d', '#16181c');
      ctx.fillRect(0, 0, S, S);
      ceiling('#101216', 2, '#ffe2a8');
      ctx.fillStyle = '#3f434b';
      ctx.fillRect(16, 44, S - 32, 104);
      ctx.fillStyle = 'rgba(0,0,0,.5)';
      for (let gy = 0; gy < 9; gy++) for (let gx = 0; gx < 22; gx++) ctx.fillRect(22 + gx * 10, 50 + gy * 11, 2, 2);
      for (let i = 0; i < 12; i++) {
        ctx.fillStyle = `hsl(${Math.floor(r(0, 40))}, ${Math.floor(r(30, 70))}%, ${Math.floor(r(25, 55))}%)`;
        ctx.fillRect(28 + i * 16, 58 + r(0, 30), 7, r(18, 40));
      }
      ctx.fillStyle = '#0d0e11';
      round(40, 132, 176, 40, 8);
      ctx.fill();
      for (const lx of [70, 186]) glowDot(lx, 150, 30, 'rgba(255,210,140,.9)');
      ctx.fillStyle = '#d8b21e';
      for (let i = 0; i < 10; i++) {
        ctx.save();
        ctx.translate(i * 26, 152);
        ctx.rotate(-0.6);
        ctx.fillRect(0, 0, 12, 52);
        ctx.restore();
      }
      ctx.fillStyle = 'rgba(0,0,0,.55)';
      ctx.fillRect(0, 152, S, 52);
      floor(206, '#24262b', 'rgba(0,0,0,.6)');
      break;
    }
    case 6: {
      // Bar: a long back bar of bottles under warm pendant lamps.
      ctx.fillStyle = vGrad('#3c2012', '#120906');
      ctx.fillRect(0, 0, S, S);
      ceiling('#0e0704', 1, '#ffcf8f');
      for (const lx of [70, 128, 186]) glowDot(lx, 66, 36, 'rgba(255,196,120,.95)');
      for (let row = 0; row < 2; row++) {
        const sy = 86 + row * 46;
        ctx.fillStyle = '#5a3418';
        ctx.fillRect(20, sy + 34, S - 40, 5);
        for (let i = 0; i < 24; i++) {
          ctx.fillStyle = `hsl(${[36, 12, 110, 200, 320, 0][i % 6]!}, ${r(50, 90)}%, ${r(35, 58)}%)`;
          const h = r(18, 30);
          ctx.fillRect(26 + i * 8.6, sy + 34 - h, 5, h);
          ctx.fillStyle = 'rgba(255,255,255,.5)';
          ctx.fillRect(27 + i * 8.6, sy + 34 - h + 3, 1.5, h * 0.5);
        }
      }
      ctx.fillStyle = vGrad('#6b3d1c', '#2e1809');
      ctx.fillRect(0, 182, S, 30);
      ctx.fillStyle = 'rgba(255,200,130,.35)';
      ctx.fillRect(0, 182, S, 3);
      floor(212, '#1d110b', 'rgba(0,0,0,.5)');
      break;
    }
    default: {
      // Clinic / lab: clean mint light and a glowing holo cross.
      ctx.fillStyle = vGrad('#e6f4f0', '#9cc8bd');
      ctx.fillRect(0, 0, S, S);
      ceiling('#f6fffc', 3, '#ffffff');
      ctx.fillStyle = 'rgba(255,255,255,.9)';
      ctx.fillRect(14, 46, 70, 140);
      ctx.fillRect(172, 46, 70, 140);
      ctx.shadowColor = '#27e6c8';
      ctx.shadowBlur = 24;
      ctx.fillStyle = '#3df0d4';
      ctx.fillRect(116, 74, 24, 84);
      ctx.fillRect(86, 104, 84, 24);
      ctx.shadowBlur = 0;
      ctx.fillStyle = 'rgba(20,80,70,.85)';
      round(56, 150, 144, 56, 10);
      ctx.fill();
      ctx.fillStyle = 'rgba(90,240,220,.7)';
      ctx.fillRect(66, 158, 60, 5);
      floor(208, '#bcd9d1', 'rgba(60,110,100,.4)');
      break;
    }
  }
  ctx.restore();
}

/** Paint the eight interiors into the lower half of the kit atlas, 512 px a cell. */
function paintShopInteriors(ctx: CanvasRenderingContext2D): void {
  const rnd = new Mulberry32(0x5a0b);
  for (let k = 0; k < SHOP_KINDS; k++) {
    ctx.save();
    ctx.translate((k % SHOP_COLS) * 512, 1024 + Math.floor(k / SHOP_COLS) * 512);
    // The painter works in a 256 px cell; drawn at 2x for crisper shelving.
    ctx.scale(2, 2);
    paintInterior(ctx, 0, 0, k, () => rnd.nextFloat());
    ctx.restore();
  }
}

// ---------------------------------------------------------------------------
// Neon signage, one 2048 x 1024 atlas:
//   y    0..512  4 x 2 horizontal billboards (512 x 256)
//   y  512..768  16 x 1 vertical blade boards (128 x 256)
//   y  768..1024 8 x 4 shop fascia boards (256 x 64)
// ---------------------------------------------------------------------------

const NEON = ['#ff3df0', '#35e8ff', '#ffb020', '#8a5cff', '#2bffa8', '#ff3355', '#ff7a2a', '#f4f7ff'];

const BILLBOARD_WORDS: [string, string][] = [
  ['NEON DOCK', 'HOTEL · BAR · 24H'],
  ['ORBIT', 'MERIDIAN CORE'],
  ['SYNTH', 'NIGHT RADIO'],
  ['HALO MART', 'OPEN ALL NIGHT'],
  ['VOLT', 'GARAGE'],
  ['RAMEN', 'NOODLES · BEER'],
  ['ZERO G', 'ARCADE'],
  ['MERIDIAN', 'SIGNAL CITY'],
];

const BLADE_WORDS = [
  'RAMEN', 'SUSHI', 'NOODLE', 'BAR', 'CAFE', 'MOTEL', 'CLUB', 'PAWN', 'ARCADE', 'TOFU', 'TEA',
  'KARAOKE', 'VOLT', 'DRIFT', 'ZEN', 'PIXEL',
];

const FASCIA_WORDS = [
  'RAMEN', 'SUSHI', 'MART', 'CAFE', 'BAR', '24H', 'CLINIC', 'GARAGE', 'ARCADE', 'NOODLE', 'BOOKS',
  'DELI', 'LAUNDRY', 'CYBER', 'TECH', 'STUDIO', 'GAMES', 'BISTRO', 'LOFT', 'PAWN', 'TATTOO',
  'RECORDS', 'DINER', 'KIOSK', 'OPTIC', 'LAB', 'TERMINAL', 'CHARGE', 'DEPOT', 'HOTEL', 'NOVA',
];

/** CJK-flavoured glyph built from strokes, so vertical boards do not all read as Latin. */
function glyph(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, rnd: Rng): void {
  const n = 2 + Math.floor(rnd() * 3);
  ctx.lineWidth = size * 0.11;
  ctx.lineCap = 'square';
  for (let i = 0; i < n; i++) {
    const y = cy - size * 0.4 + (i + 0.5) * (size * 0.8 / n);
    ctx.beginPath();
    ctx.moveTo(cx - size * 0.4, y);
    ctx.lineTo(cx + size * 0.4, y);
    ctx.stroke();
  }
  const v = Math.floor(rnd() * 2) + 1;
  for (let i = 0; i < v; i++) {
    const x = cx + (rnd() - 0.5) * size * 0.6;
    ctx.beginPath();
    ctx.moveTo(x, cy - size * 0.45);
    ctx.lineTo(x + (rnd() - 0.5) * size * 0.2, cy + size * 0.45);
    ctx.stroke();
  }
  if (rnd() < 0.5) {
    ctx.beginPath();
    ctx.moveTo(cx - size * 0.36, cy - size * 0.38);
    ctx.lineTo(cx + size * 0.34, cy + size * 0.36);
    ctx.stroke();
  }
}

function neonText(
  ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, color: string,
  font: string, maxWidth = 460,
): void {
  ctx.font = `${font} ${size}px "Arial Black", "Segoe UI", Impact, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let s = size;
  while (s > 10 && ctx.measureText(text).width > maxWidth) {
    s -= 2;
    ctx.font = `${font} ${s}px "Arial Black", "Segoe UI", Impact, sans-serif`;
  }
  ctx.shadowColor = color;
  ctx.shadowBlur = size * 0.55;
  ctx.fillStyle = color;
  for (let i = 0; i < 3; i++) ctx.fillText(text, x, y);
  ctx.shadowBlur = size * 0.18;
  ctx.fillStyle = '#ffffff';
  ctx.globalAlpha = 0.82;
  ctx.fillText(text, x, y);
  ctx.globalAlpha = 1;
  ctx.shadowBlur = 0;
}

function paintBillboard(ctx: CanvasRenderingContext2D, x: number, y: number, i: number, rnd: Rng): void {
  const W = 512, H = 256;
  const color = NEON[i % NEON.length]!;
  ctx.save();
  ctx.translate(x, y);
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#0b0c14');
  g.addColorStop(1, '#04040a');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  // Panel frame + neon tube border.
  ctx.strokeStyle = '#1b1d27';
  ctx.lineWidth = 14;
  ctx.strokeRect(7, 7, W - 14, H - 14);
  ctx.strokeStyle = color;
  ctx.lineWidth = 4;
  ctx.shadowColor = color;
  ctx.shadowBlur = 16;
  ctx.strokeRect(20, 20, W - 40, H - 40);
  ctx.shadowBlur = 0;
  const [word, sub] = BILLBOARD_WORDS[i % BILLBOARD_WORDS.length]!;
  neonText(ctx, word, W / 2, H * 0.46, 96, color, '900');
  ctx.font = '700 20px Consolas, "Segoe UI", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(235,240,255,.8)';
  ctx.fillText(sub, W / 2, H * 0.78);
  // Corner ticks and a small tech block, so the panel reads as built hardware.
  ctx.fillStyle = color;
  for (const [tx, ty] of [[20, 20], [W - 44, 20], [20, H - 26], [W - 44, H - 26]]) ctx.fillRect(tx, ty, 24, 6);
  ctx.globalAlpha = 0.5;
  for (let k = 0; k < 6; k++) ctx.fillRect(W - 92 + (k % 3) * 12, H - 58 + Math.floor(k / 3) * 10, 8, 6);
  ctx.globalAlpha = 1;
  void rnd;
  ctx.restore();
}

function paintBlade(ctx: CanvasRenderingContext2D, x: number, y: number, i: number, rnd: Rng): void {
  const W = 128, H = 256;
  const color = NEON[(i * 3 + 1) % NEON.length]!;
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = i % 5 === 0 ? '#0d0d12' : '#06060b';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.shadowColor = color;
  ctx.shadowBlur = 12;
  ctx.strokeRect(8, 8, W - 16, H - 16);
  ctx.shadowBlur = 0;
  if (i < BLADE_WORDS.length) {
    const word = BLADE_WORDS[i]!;
    // Stacked letters: the vertical sign convention for Latin text in Asia.
    const n = word.length;
    const size = Math.min(54, (H - 44) / n * 0.82);
    ctx.font = `900 ${size}px "Arial Black", "Segoe UI", Impact, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = color;
    ctx.shadowBlur = size * 0.5;
    for (let pass = 0; pass < 3; pass++) {
      ctx.fillStyle = color;
      for (let k = 0; k < n; k++) ctx.fillText(word[k]!, W / 2, 30 + (k + 0.5) * ((H - 48) / n));
    }
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(255,255,255,.78)';
    for (let k = 0; k < n; k++) ctx.fillText(word[k]!, W / 2, 30 + (k + 0.5) * ((H - 48) / n));
  } else {
    // Glyph boards: 2-3 large marks.
    ctx.strokeStyle = color;
    ctx.shadowColor = color;
    ctx.shadowBlur = 14;
    const n = 2 + Math.floor(rnd() * 2);
    for (let k = 0; k < n; k++) glyph(ctx, W / 2, 56 + k * (150 / n), 70, rnd);
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(255,255,255,.75)';
    ctx.font = '700 13px Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('OPEN', W / 2, H - 24);
  }
  ctx.restore();
}

function paintFascia(ctx: CanvasRenderingContext2D, x: number, y: number, i: number): void {
  const W = 256, H = 64;
  const color = NEON[(i * 5 + 3) % NEON.length]!;
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = '#07070c';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.shadowColor = color;
  ctx.shadowBlur = 10;
  ctx.strokeRect(5, 5, W - 10, H - 10);
  ctx.shadowBlur = 0;
  neonText(ctx, FASCIA_WORDS[i % FASCIA_WORDS.length]!, W / 2, H / 2 + 1, 38, color, '900', W - 34);
  ctx.restore();
}

export interface KitTextures {
  /** The whole kit atlas: signage on top, shop interiors underneath. */
  atlas: THREE.CanvasTexture;
  signs: SignTex;
  billboards: SignTex;
  fascia: SignTex;
  dispose(): void;
}

/**
 * Build the kit textures and re-point the base bundle's signage at the new atlas,
 * so every sign already placed by the world code picks up the new look.
 */
export function buildKitTextures(texBundle: TextureBundle): KitTextures {
  const [c, ctx] = canvas(2048, 2048);
  const rnd = new Mulberry32(0x51a9);
  for (let i = 0; i < 8; i++) paintBillboard(ctx, (i % 4) * 512, Math.floor(i / 4) * 256, i, () => rnd.nextFloat());
  for (let i = 0; i < 16; i++) paintBlade(ctx, i * 128, 512, i, () => rnd.nextFloat());
  for (let i = 0; i < 32; i++) paintFascia(ctx, (i % 8) * 256, 768 + Math.floor(i / 8) * 64, i);
  paintShopInteriors(ctx);
  const atlas = tex(c);
  atlas.anisotropy = 8;
  // One texture, three cell grids. Interiors and signs therefore share a
  // material, and a chunk draws all of its lit flatwork in one call.
  const billboards: SignTex = { map: atlas, cols: 4, rows: 2, u0: 0, v0: 0.5, uw: 1, vh: 0.5 };
  const signs: SignTex = { map: atlas, cols: 16, rows: 1, u0: 0, v0: 0.25, uw: 1, vh: 0.25 };
  const fascia: SignTex = { map: atlas, cols: 8, rows: 4, u0: 0, v0: 0, uw: 1, vh: 0.25 };
  texBundle.signs = signs;
  texBundle.billboards = billboards;
  texBundle.fascia = fascia;
  return {
    atlas, signs, billboards, fascia,
    dispose() { atlas.dispose(); },
  };
}
