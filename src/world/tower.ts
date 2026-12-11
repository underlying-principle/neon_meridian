/**
 * Enterable tower: a hollow building with real floors and a lift.
 *
 * The whole structure is described ONCE, as a list of boxes, and both the render
 * mesh and the physics colliders are derived from that list. That is deliberate:
 * the failure mode for hand-built interiors is a wall you can see and drive
 * through, or a floor you stand on and fall through, and that only happens when
 * the two descriptions drift apart.
 *
 * Layout (local space, y = 0 at the ground):
 *   - 26 x 26 m footprint, 8 storeys at 3.6 m.
 *   - A 7 x 4.4 m drive-in opening in the -Z wall at street level.
 *   - Floor slabs with a square hole in the middle for the lift shaft.
 *   - A shaft open on the -Z side so a car can drive straight onto the platform.
 */
import * as THREE from 'three';

export interface Box {
  cx: number; cy: number; cz: number;
  sx: number; sy: number; sz: number;
}

export const TOWER = {
  size: 26,
  wall: 0.7,
  floors: 8,
  floorH: 3.6,
  shaft: 5.4,
  shaftWall: 0.4,
  openingW: 7.0,
  openingH: 4.4,
  slab: 0.32,
} as const;

/** Platform top surface sits at this height for storey `f`. */
export function floorY(f: number): number {
  return f * TOWER.floorH;
}

export interface TowerSpec {
  x: number; z: number; baseY: number;
}

/**
 * Solid boxes in LOCAL space (y from 0). The streamer turns every one of these
 * into a static collider; the mesh builder draws every one of them.
 */
export function towerSolids(): Box[] {
  const out: Box[] = [];
  const S = TOWER.size;
  const H = TOWER.size / 2;
  const w = TOWER.wall;
  const sh = TOWER.shaft / 2;
  const top = TOWER.floors * TOWER.floorH;

  // Foundation, sunk below grade so the lobby floor is flush with the road. A
  // 30 cm lip here was a step the car had to climb to get through its own door.
  out.push({ cx: 0, cy: -0.09, cz: 0, sx: S, sy: 0.18, sz: S });

  // Perimeter walls. The -Z wall is split around the drive-in opening.
  out.push({ cx: 0, cy: top / 2, cz: H - w / 2, sx: S, sy: top, sz: w });      // +Z
  out.push({ cx: H - w / 2, cy: top / 2, cz: 0, sx: w, sy: top, sz: S });      // +X
  out.push({ cx: -(H - w / 2), cy: top / 2, cz: 0, sx: w, sy: top, sz: S });   // -X
  const sideW = (S - TOWER.openingW) / 2;
  for (const s of [-1, 1]) {
    out.push({
      cx: s * (TOWER.openingW / 2 + sideW / 2), cy: top / 2, cz: -(H - w / 2),
      sx: sideW, sy: top, sz: w,
    });
  }
  // Lintel over the opening.
  const lintelH = top - TOWER.openingH;
  out.push({
    cx: 0, cy: TOWER.openingH + lintelH / 2, cz: -(H - w / 2),
    sx: TOWER.openingW, sy: lintelH, sz: w,
  });

  // Floor slabs, each as four strips around the shaft hole.
  for (let f = 1; f <= TOWER.floors; f++) {
    const y = floorY(f) - TOWER.slab / 2;
    const outer = H - w;
    const stripZ = (outer - sh) / 2;
    const zc = (outer + sh) / 2;
    out.push({ cx: 0, cy: y, cz: zc, sx: S - w * 2, sy: TOWER.slab, sz: stripZ });
    out.push({ cx: 0, cy: y, cz: -zc, sx: S - w * 2, sy: TOWER.slab, sz: stripZ });
    out.push({ cx: zc, cy: y, cz: 0, sx: stripZ, sy: TOWER.slab, sz: TOWER.shaft });
    out.push({ cx: -zc, cy: y, cz: 0, sx: stripZ, sy: TOWER.slab, sz: TOWER.shaft });
  }

  // Shaft: three walls (the -Z side is left open so the car can drive on).
  const sw = TOWER.shaftWall;
  out.push({ cx: 0, cy: top / 2, cz: sh + sw / 2, sx: TOWER.shaft + sw * 2, sy: top, sz: sw });
  out.push({ cx: sh + sw / 2, cy: top / 2, cz: 0, sx: sw, sy: top, sz: TOWER.shaft });
  out.push({ cx: -(sh + sw / 2), cy: top / 2, cz: 0, sx: sw, sy: top, sz: TOWER.shaft });

  // Parapet around the roof.
  const ph = 1.1;
  out.push({ cx: 0, cy: top + ph / 2, cz: H - w / 2, sx: S, sy: ph, sz: w });
  out.push({ cx: 0, cy: top + ph / 2, cz: -(H - w / 2), sx: S, sy: ph, sz: w });
  out.push({ cx: H - w / 2, cy: top + ph / 2, cz: 0, sx: w, sy: ph, sz: S });
  out.push({ cx: -(H - w / 2), cy: top + ph / 2, cz: 0, sx: w, sy: ph, sz: S });

  return out;
}

/**
 * Interior lining. The perimeter walls carry the facade texture so the tower
 * reads as a building from the street, but from inside that is a wall of glowing
 * window dots. A thin plain panel on the inner face fixes it — visual only, no
 * colliders, because the wall behind it already has one.
 */
export function towerLining(): Box[] {
  const out: Box[] = [];
  const S = TOWER.size;
  const H = S / 2;
  const w = TOWER.wall;
  const top = TOWER.floors * TOWER.floorH;
  const t = 0.06;
  const inner = H - w - t / 2;
  const span = S - w * 2;
  out.push({ cx: 0, cy: top / 2, cz: inner, sx: span, sy: top, sz: t });
  out.push({ cx: 0, cy: top / 2, cz: -inner, sx: span, sy: top, sz: t });
  out.push({ cx: inner, cy: top / 2, cz: 0, sx: t, sy: top, sz: span });
  out.push({ cx: -inner, cy: top / 2, cz: 0, sx: t, sy: top, sz: span });
  return out;
}

/**
 * Emissive strips. Two separate jobs:
 *   - a dim band per storey on the outside, so the tower reads as a lit building
 *     rather than a black box with white stripes across it;
 *   - a bright frame around the drive-in opening, which is the only way a player
 *     finds the entrance at night.
 */
export function towerBands(): Box[] {
  const out: Box[] = [];
  const H = TOWER.size / 2;
  const top = TOWER.floors * TOWER.floorH;
  for (let f = 0; f < TOWER.floors; f++) {
    const y = floorY(f);
    // Exterior window band — low intensity. At 1.15 the bands blazed as neon
    // bars and the building read as a light fixture, not as architecture.
    for (const s of [-1, 1]) {
      out.push({ cx: s * (H + 0.04), cy: y + 1.60, cz: 0, sx: 0.06, sy: 0.55, sz: TOWER.size - 5 });
      out.push({ cx: 0, cy: y + 1.60, cz: s * (H + 0.04), sx: TOWER.size - 5, sy: 0.55, sz: 0.06 });
    }
    // Ceiling strip inside, on the floors a car can actually reach.
    out.push({ cx: 0, cy: y + 3.05, cz: (H + TOWER.shaft / 2) / 2, sx: 8, sy: 0.10, sz: 0.26 });
    out.push({ cx: 0, cy: y + 3.05, cz: -(H + TOWER.shaft / 2) / 2, sx: 8, sy: 0.10, sz: 0.26 });
  }

  // Roof beacon.
  out.push({ cx: 0, cy: top + 2.0, cz: 0, sx: 0.35, sy: 1.7, sz: 0.35 });
  return out;
}

/**
 * Entrance frame. Kept separate from the storey bands because they need wildly
 * different intensities: the frame is the one thing that has to be findable from
 * a moving car at night, and everything else has to stay background.
 */
export function towerEntrance(): Box[] {
  const out: Box[] = [];
  const H = TOWER.size / 2;
  const oz = -(H - TOWER.wall / 2) - 0.10;
  const ow = TOWER.openingW / 2;
  out.push({ cx: 0, cy: TOWER.openingH + 0.12, cz: oz, sx: TOWER.openingW + 0.7, sy: 0.26, sz: 0.16 });
  for (const s of [-1, 1]) {
    out.push({ cx: s * (ow + 0.18), cy: TOWER.openingH / 2, cz: oz, sx: 0.26, sy: TOWER.openingH, sz: 0.16 });
  }
  return out;
}

/** Platform box in local space for storey `f`. */
export function platformBox(f: number): Box {
  return {
    cx: 0,
    cy: floorY(f) - 0.19,
    cz: 0,
    sx: TOWER.shaft - 0.2,
    sy: 0.38,
    sz: TOWER.shaft - 0.2,
  };
}

/** Local -> world for a box. */
export function toWorld(b: Box, spec: TowerSpec): Box {
  return { ...b, cx: b.cx + spec.x, cy: b.cy + spec.baseY, cz: b.cz + spec.z };
}

export function towerColor(kind: 'wall' | 'slab' | 'shaft'): THREE.Color {
  if (kind === 'slab') return new THREE.Color(0x2a2f38);
  if (kind === 'shaft') return new THREE.Color(0x1a1e26);
  return new THREE.Color(0x3a4150);
}
