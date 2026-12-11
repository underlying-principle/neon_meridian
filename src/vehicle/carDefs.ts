/**
 * Car catalogue — eight original designs, each with its own silhouette, drivetrain
 * and handling character. No real brands, badges or model names.
 */
import type { VehicleTuning } from '../physics/vehicle/Vehicle.ts';
import { DEFAULT_GEARBOX } from '../physics/vehicle/drivetrain.ts';
import type { CarShape, Station } from './carMesh.ts';

export interface CarDef {
  id: string;
  name: string;
  class: 'street' | 'sport' | 'muscle' | 'super' | 'drift' | 'compact';
  drivetrain: 'RWD' | 'FWD' | 'AWD';
  price: number;
  paint: number;
  glow: number;
  wheelColor: number;
  shape: CarShape;
  tuning: VehicleTuning;
  stats: { top: number; accel: number; handling: number; drift: number };
  blurb: string;
}

/**
 * Body profiles. Each control point is
 *   [t, halfWidth, floorY, topY, topHalfWidth, glassTop]
 * where `t` runs 0 (nose) to 1 (tail). `topY` is the *silhouette*: the hood height
 * on the nose, the roofline over the cabin, the deck height at the tail. Because the
 * loft sweeps one continuous surface through those heights, the windscreen, roof
 * and rear glass emerge as part of the shell rather than as a cabin dropped on top.
 * `glassTop` is the fraction of the section height that is glazed (0 = bodywork).
 */
type Pt = [t: number, w: number, y0: number, y1: number, wt: number, glass: number];

function smooth(t: number): number { return t * t * (3 - 2 * t); }

function stationsFrom(points: Pt[], length: number, count = 34, wScale = 1): Station[] {
  const out: Station[] = [];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    let a = points[0]!, b = points[points.length - 1]!;
    for (let k = 0; k < points.length - 1; k++) {
      if (t >= points[k]![0] && t <= points[k + 1]![0]) { a = points[k]!; b = points[k + 1]!; break; }
    }
    const span = Math.max(1e-4, b[0] - a[0]);
    const f = smooth(Math.min(1, Math.max(0, (t - a[0]) / span)));
    // The glass band is a step, not a gradient — take the nearer control point so a
    // window never smears halfway onto the hood.
    const glass = f < 0.5 ? a[5] : b[5];
    out.push({
      z: -length / 2 + t * length,
      w: (a[1] + (b[1] - a[1]) * f) * wScale,
      y0: a[2] + (b[2] - a[2]) * f,
      y1: a[3] + (b[3] - a[3]) * f,
      wt: (a[4] + (b[4] - a[4]) * f) * wScale,
      glassTop: glass,
    });
  }

  return out;
}

function cabinFrom(points: [t: number, w: number, y: number][], length: number): { z: number; w: number; y: number }[] {
  return points.map(([t, w, y]) => ({ z: -length / 2 + t * length, w, y }));
}

// ---------------------------------------------------------------------------
// Silhouettes
// ---------------------------------------------------------------------------

/**
 * Body profiles.
 *
 * Columns: [t, halfWidth, floorY, topY, topHalfWidth, glassTop] — but the width
 * columns are RELATIVE: `shape()` rescales them so the widest section lands at
 * `track/2 + wheelW*0.42`, i.e. the tyre sits flush with the bodywork instead of
 * poking out past it. Authoring absolute metres here meant every wheelbase change
 * silently moved the wheels outside the arches.
 *
 * `topY` is the silhouette: the bonnet height on the nose, the roofline over the
 * cabin, the deck height at the tail. `floorY` is the rocker line — it stays low
 * through the middle so the wheel arches (cut from wheel geometry in carMesh) open
 * into bodywork rather than into a raised floor.
 *
 * Station positions matter as much as the numbers. A coupe is roughly 30 % nose
 * overhang, 60 % cabin, 10 % deck; the roof needs ~0.9 m of length or the
 * greenhouse reads as a bubble canopy on a hot rod.
 */
const COUPE_BODY: Pt[] = [
  [0.00, 0.845, 0.30, 0.80, 0.70, 0],   // bumper face
  [0.02, 0.905, 0.26, 0.825, 0.82, 0],
  [0.05, 0.945, 0.225, 0.845, 0.89, 0],
  [0.10, 0.978, 0.22, 0.868, 0.91, 0],  // headlight line
  [0.20, 0.996, 0.19, 0.885, 0.92, 0],
  [0.28, 1.00, 0.18, 0.905, 0.92, 0],
  [0.34, 1.00, 0.175, 0.925, 0.90, 0],  // cowl
  [0.38, 1.00, 0.17, 1.02, 0.86, 0.97], // windscreen base
  [0.44, 1.00, 0.17, 1.16, 0.78, 0.95],
  [0.50, 1.00, 0.17, 1.29, 0.70, 0.88],
  [0.56, 1.00, 0.17, 1.335, 0.66, 0.85],// roof front
  [0.66, 1.00, 0.17, 1.345, 0.66, 0.85],// roof
  [0.73, 1.00, 0.18, 1.325, 0.65, 0.85],
  [0.78, 1.00, 0.20, 1.24, 0.68, 0.88], // rear glass
  [0.83, 1.00, 0.23, 1.10, 0.76, 0.94],
  [0.87, 1.00, 0.26, 0.98, 0.84, 0.96],
  [0.91, 0.99, 0.28, 0.93, 0.90, 0],    // deck
  // The last two stations hold their width and height. Tapering them into the
  // end cap is what produced the domed, bulbous tail of the first pass: the cap
  // is a triangle fan, so any narrowing at the very end is swept into a bubble.
  // Running the shell straight to a near-vertical panel reads as a boot lid and
  // a rear valance instead.
  [0.965, 0.99, 0.30, 0.915, 0.915, 0],
  [1.00, 0.975, 0.315, 0.905, 0.905, 0],   // tail panel
];

const SUPER_BODY: Pt[] = [
  [0.00, 0.91, 0.24, 0.66, 0.76, 0],
  [0.03, 0.96, 0.21, 0.70, 0.88, 0],
  [0.07, 0.99, 0.18, 0.735, 0.94, 0],
  [0.13, 1.00, 0.17, 0.755, 0.92, 0],
  [0.20, 1.01, 0.15, 0.78, 0.93, 0],
  [0.28, 1.01, 0.15, 0.80, 0.93, 0],
  [0.34, 1.01, 0.15, 0.815, 0.91, 0],   // cowl
  [0.38, 1.01, 0.15, 0.90, 0.87, 0.97],
  [0.43, 1.01, 0.15, 1.02, 0.80, 0.95],
  [0.48, 1.01, 0.15, 1.13, 0.72, 0.88],
  [0.53, 1.01, 0.15, 1.175, 0.67, 0.85],
  [0.63, 1.01, 0.15, 1.19, 0.67, 0.85], // roof
  [0.70, 1.01, 0.16, 1.175, 0.66, 0.85],
  [0.75, 1.01, 0.18, 1.09, 0.70, 0.88],
  [0.80, 1.00, 0.21, 0.96, 0.78, 0.94],
  [0.85, 0.99, 0.24, 0.88, 0.86, 0.96],
  [0.90, 0.97, 0.27, 0.845, 0.90, 0],  // deck
  [0.95, 0.99, 0.31, 0.82, 0.93, 0],
  [1.00, 0.935, 0.38, 0.79, 0.84, 0],
];

const MUSCLE_BODY: Pt[] = [
  [0.00, 0.92, 0.32, 0.86, 0.76, 0],
  [0.03, 0.965, 0.28, 0.885, 0.88, 0],
  [0.07, 0.995, 0.235, 0.905, 0.94, 0],
  [0.14, 1.00, 0.21, 0.925, 0.93, 0],
  [0.22, 1.01, 0.19, 0.945, 0.94, 0],
  [0.30, 1.01, 0.185, 0.96, 0.94, 0],
  [0.37, 1.01, 0.18, 0.975, 0.92, 0],   // long bonnet
  [0.41, 1.01, 0.18, 1.06, 0.87, 0.97],
  [0.47, 1.01, 0.18, 1.20, 0.79, 0.95],
  [0.52, 1.01, 0.18, 1.29, 0.71, 0.88],
  [0.57, 1.01, 0.18, 1.325, 0.67, 0.85],
  [0.67, 1.01, 0.18, 1.335, 0.67, 0.85],// roof
  [0.74, 1.01, 0.19, 1.315, 0.66, 0.85],
  [0.79, 1.01, 0.21, 1.24, 0.69, 0.88],
  [0.84, 1.00, 0.24, 1.11, 0.77, 0.94],
  [0.88, 1.00, 0.27, 1.00, 0.85, 0.96],
  [0.92, 0.99, 0.29, 0.955, 0.90, 0],   // deck
  [0.96, 0.995, 0.33, 0.93, 0.92, 0],
  [1.00, 0.95, 0.41, 0.90, 0.85, 0],
];

const SEDAN_BODY: Pt[] = [
  [0.00, 0.90, 0.30, 0.82, 0.74, 0],
  [0.03, 0.955, 0.27, 0.845, 0.87, 0],
  [0.07, 0.988, 0.225, 0.878, 0.93, 0],
  [0.14, 1.00, 0.20, 0.895, 0.93, 0],
  [0.22, 1.00, 0.185, 0.915, 0.93, 0],
  [0.30, 1.00, 0.18, 0.935, 0.92, 0],
  [0.36, 1.00, 0.18, 0.95, 0.90, 0],    // cowl
  [0.40, 1.00, 0.18, 1.04, 0.86, 0.97],
  [0.46, 1.00, 0.18, 1.18, 0.78, 0.95],
  [0.52, 1.00, 0.18, 1.285, 0.70, 0.88],
  [0.57, 1.00, 0.18, 1.32, 0.67, 0.85],
  [0.68, 1.00, 0.18, 1.33, 0.67, 0.85], // roof — long, this is a four-door
  [0.75, 1.00, 0.19, 1.315, 0.66, 0.85],
  [0.80, 1.00, 0.21, 1.23, 0.69, 0.88],
  [0.85, 1.00, 0.24, 1.10, 0.77, 0.94],
  [0.89, 0.99, 0.27, 1.00, 0.85, 0.96],
  [0.93, 0.98, 0.29, 0.955, 0.90, 0],   // boot lid
  [0.97, 0.992, 0.33, 0.93, 0.92, 0],
  [1.00, 0.945, 0.39, 0.89, 0.85, 0],
];

const HATCH_BODY: Pt[] = [
  [0.00, 0.89, 0.31, 0.82, 0.73, 0],
  [0.03, 0.95, 0.275, 0.845, 0.86, 0],
  [0.07, 0.985, 0.235, 0.878, 0.93, 0],
  [0.13, 0.99, 0.21, 0.90, 0.92, 0],
  [0.20, 1.00, 0.19, 0.925, 0.93, 0],
  [0.28, 1.00, 0.185, 0.945, 0.92, 0],
  [0.34, 1.00, 0.18, 0.96, 0.90, 0],    // short bonnet
  [0.38, 1.00, 0.18, 1.06, 0.86, 0.97],
  [0.44, 1.00, 0.18, 1.21, 0.78, 0.95],
  [0.50, 1.00, 0.18, 1.31, 0.70, 0.88],
  [0.55, 1.00, 0.18, 1.345, 0.67, 0.85],
  [0.68, 1.00, 0.18, 1.355, 0.67, 0.85],// tall roof carried right to the back
  [0.76, 1.00, 0.19, 1.345, 0.66, 0.85],
  [0.82, 1.00, 0.21, 1.28, 0.68, 0.87],
  [0.88, 1.00, 0.23, 1.16, 0.75, 0.93], // hatch glass
  [0.93, 0.99, 0.26, 1.03, 0.83, 0.96],
  [0.97, 0.995, 0.30, 0.95, 0.92, 0],
  [1.00, 0.95, 0.38, 0.90, 0.85, 0],
];

function shape(
  id: string, body: Pt[], length: number, cabin: [number, number, number][],
  wheelbase: number, track: number, wheelR: number, wheelW: number,
  spoiler: CarShape['spoiler'], aero: boolean, roofType: CarShape['roofType'],
): CarShape {
  // Bodywork is authored in relative widths and normalised here, so the widest
  // section always lands just outside the tyre's outer sidewall. Absolute widths
  // made the wheels stick out past the arches on every wide-track car.
  const halfW = track / 2 + wheelW * 0.42;
  const wMax = Math.max(...body.map((p) => p[1]));
  return {
    id,
    body: stationsFrom(body, length, 34, halfW / wMax),
    cabin: cabinFrom(cabin, length),
    wheelR, wheelW, wheelbase, track, spoiler, aero, roofType,
  };
}

// ---------------------------------------------------------------------------
// Tuning
// ---------------------------------------------------------------------------

const curve = (peak: number, redline = 7600) => [
  { rpm: 800, nm: peak * 0.40 },
  { rpm: 1800, nm: peak * 0.70 },
  { rpm: 2800, nm: peak * 0.88 },
  { rpm: 4300, nm: peak },
  { rpm: 5600, nm: peak * 0.96 },
  { rpm: 6600, nm: peak * 0.86 },
  { rpm: 7200, nm: peak * 0.70 },
  { rpm: redline, nm: peak * 0.38 },
] as const;

interface TuneOpts {
  mass: number;
  power: number;
  layout: 'RWD' | 'FWD' | 'AWD';
  grip: number;
  drift: number;
  topSpeed: number;
  brake: number;
}

function tuning(o: TuneOpts): VehicleTuning {
  const wb = 2.62;
  return {
    mass: o.mass,
    chassis: { hx: 0.94, hy: 0.5, hz: 2.15 },
    comOffset: { x: 0, y: -0.24, z: 0.08 },
    inertiaScale: { x: 1.1, y: 1.06, z: 0.96 },
    wheels: [
      { offset: { x: -0.8, y: -0.22, z: -wb / 2 }, radius: 0.34, steered: true, latGripMult: 1.0, longGripMult: 1.0 },
      { offset: { x: 0.8, y: -0.22, z: -wb / 2 }, radius: 0.34, steered: true, latGripMult: 1.0, longGripMult: 1.0 },
      { offset: { x: -0.82, y: -0.22, z: wb / 2 }, radius: 0.35, steered: false, latGripMult: 1 - o.drift * 0.14, longGripMult: 1.02 },
      { offset: { x: 0.82, y: -0.22, z: wb / 2 }, radius: 0.35, steered: false, latGripMult: 1 - o.drift * 0.14, longGripMult: 1.02 },
    ],
    suspension: {
      restLength: 0.3,
      springRate: 52000 + o.mass * 6,
      damperRate: 4800 + o.mass * 0.6,
      maxTravel: 0.26,
      antiRollRate: 17000,
    },
    engine: {
      curve: curve(o.power),
      nitroMult: 1.32,
      nitroBoostForce: 3600 + o.power * 4.2,
    },
    // Longer-legged final drive for the faster cars, shorter for the hatch.
    gearbox: { ...DEFAULT_GEARBOX, finalDrive: 3.9 * (80 / o.topSpeed) },
    layout: o.layout,
    brakes: { maxTorque: o.brake, frontBias: 0.62 },
    aero: { dragArea: 0.6, downforce: 0.35 },
    grip: { mu: o.grip, latForceHeight: 0.45 },
    assists: {
      tcs: 0.6,
      abs: true,
      steerAssist: 0.45,
      stability: 0.5,
      antiFlip: 0.55,
      driftingGripHold: 0.2 + o.drift * 0.15,
    },
    wheelInertia: 2.4,
  };
}

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------

export const CAR_DEFS: CarDef[] = [
  {
    id: 'kestrel_gt',
    name: 'Kestrel GT',
    class: 'sport',
    drivetrain: 'RWD',
    price: 0,
    paint: 0x2c5c78,
    glow: 0x35e8ff,
    wheelColor: 0x767c88,
    shape: shape('kestrel', COUPE_BODY, 4.42,
      [[0.32, 0.70, 0.80], [0.40, 0.76, 1.12], [0.56, 0.74, 1.30], [0.72, 0.70, 1.26], [0.84, 0.62, 0.98]],
      2.70, 1.64, 0.368, 0.30, 'wing', true, 'coupe'),
    tuning: tuning({ mass: 1250, power: 292, layout: 'RWD', grip: 1.12, drift: 0.9, topSpeed: 78, brake: 2600 }),
    stats: { top: 7, accel: 7, handling: 8, drift: 9 },
    blurb: 'Balanced rear-drive coupe. The reference for every other car.',
  },
  {
    id: 'meridian_rs',
    name: 'Meridian RS',
    class: 'super',
    drivetrain: 'AWD',
    price: 42000,
    paint: 0x2e4c80,
    glow: 0xff2fbe,
    wheelColor: 0xc8a24e,
    shape: shape('meridian', SUPER_BODY, 4.58,
      [[0.34, 0.74, 0.72], [0.42, 0.80, 1.04], [0.58, 0.76, 1.20], [0.74, 0.70, 1.16], [0.86, 0.60, 0.92]],
      2.70, 1.66, 0.35, 0.30, 'gt', true, 'coupe'),
    tuning: tuning({ mass: 1480, power: 430, layout: 'AWD', grip: 1.26, drift: 0.5, topSpeed: 92, brake: 3200 }),
    stats: { top: 10, accel: 10, handling: 9, drift: 6 },
    blurb: 'Wide-body all-wheel-drive flagship. Launches like a rail gun.',
  },
  {
    id: 'nightjar',
    name: 'Nightjar',
    class: 'drift',
    drivetrain: 'RWD',
    price: 18500,
    paint: 0x4c2458,
    glow: 0xff7a2a,
    wheelColor: 0x60656e,
    shape: shape('nightjar', COUPE_BODY, 4.36,
      [[0.32, 0.68, 0.82], [0.40, 0.74, 1.12], [0.56, 0.72, 1.28], [0.72, 0.68, 1.24], [0.84, 0.60, 0.96]],
      2.58, 1.60, 0.335, 0.26, 'gt', true, 'coupe'),
    tuning: tuning({ mass: 1180, power: 310, layout: 'RWD', grip: 1.02, drift: 1.0, topSpeed: 76, brake: 2500 }),
    stats: { top: 7, accel: 8, handling: 9, drift: 10 },
    blurb: 'Loose rear end, long wheelbase. Built to hold a slide all night.',
  },
  {
    id: 'kowloon_88',
    name: 'Kowloon 88',
    class: 'street',
    drivetrain: 'RWD',
    price: 9500,
    paint: 0x1e4a44,
    glow: 0x2bffa8,
    wheelColor: 0x8a8f98,
    shape: shape('kowloon', SEDAN_BODY, 4.76,
      [[0.28, 0.70, 0.82], [0.36, 0.76, 1.12], [0.52, 0.76, 1.28], [0.70, 0.74, 1.28], [0.84, 0.66, 1.06], [0.90, 0.58, 0.90]],
      2.78, 1.60, 0.34, 0.25, 'lip', false, 'sedan'),
    tuning: tuning({ mass: 1420, power: 250, layout: 'RWD', grip: 1.08, drift: 0.7, topSpeed: 72, brake: 2400 }),
    stats: { top: 6, accel: 6, handling: 7, drift: 8 },
    blurb: 'Four-door street sedan. Cheap, forgiving, endlessly sideways.',
  },
  {
    id: 'harbor_v8',
    name: 'Harbor V8',
    class: 'muscle',
    drivetrain: 'RWD',
    price: 22000,
    paint: 0x8e2222,
    glow: 0xffb020,
    wheelColor: 0x6e7480,
    shape: shape('harbor', MUSCLE_BODY, 4.88,
      [[0.30, 0.72, 0.84], [0.38, 0.78, 1.12], [0.54, 0.78, 1.26], [0.72, 0.76, 1.26], [0.86, 0.68, 1.02]],
      2.84, 1.64, 0.36, 0.29, 'lip', true, 'coupe'),
    tuning: tuning({ mass: 1620, power: 380, layout: 'RWD', grip: 1.04, drift: 0.85, topSpeed: 82, brake: 2700 }),
    stats: { top: 8, accel: 9, handling: 6, drift: 9 },
    blurb: 'Long hood, big torque. Steer with the throttle.',
  },
  {
    id: 'sprite_ev',
    name: 'Sprite EV',
    class: 'compact',
    drivetrain: 'FWD',
    price: 6500,
    paint: 0x2e608e,
    glow: 0x8a5cff,
    wheelColor: 0x9aa0aa,
    shape: shape('sprite', HATCH_BODY, 3.92,
      [[0.26, 0.70, 0.86], [0.36, 0.76, 1.14], [0.52, 0.76, 1.32], [0.70, 0.74, 1.32], [0.84, 0.66, 1.14], [0.92, 0.60, 0.96]],
      2.46, 1.56, 0.32, 0.23, 'none', false, 'hatch'),
    tuning: tuning({ mass: 1050, power: 210, layout: 'FWD', grip: 1.06, drift: 0.25, topSpeed: 64, brake: 2100 }),
    stats: { top: 5, accel: 6, handling: 8, drift: 4 },
    blurb: 'Tiny front-drive hatch. Threads alleys nothing else fits through.',
  },
  {
    id: 'aurora_gt',
    name: 'Aurora GT',
    class: 'sport',
    drivetrain: 'AWD',
    price: 31000,
    paint: 0x5c4674,
    glow: 0x22e6ff,
    wheelColor: 0xb8bcc4,
    shape: shape('aurora', COUPE_BODY, 4.62,
      [[0.31, 0.72, 0.82], [0.39, 0.78, 1.12], [0.55, 0.76, 1.30], [0.73, 0.72, 1.26], [0.86, 0.62, 0.98]],
      2.72, 1.64, 0.35, 0.28, 'wing', true, 'coupe'),
    tuning: tuning({ mass: 1390, power: 340, layout: 'AWD', grip: 1.18, drift: 0.6, topSpeed: 84, brake: 2900 }),
    stats: { top: 9, accel: 8, handling: 9, drift: 7 },
    blurb: 'Grand tourer. All-weather grip with a rear-drive bias.',
  },
  {
    id: 'dock_runner',
    name: 'Dock Runner',
    class: 'street',
    drivetrain: 'RWD',
    price: 12500,
    paint: 0x4c5430,
    glow: 0x2bffa8,
    wheelColor: 0x6a6f78,
    shape: shape('dockrunner', SEDAN_BODY, 4.70,
      [[0.28, 0.70, 0.84], [0.36, 0.76, 1.14], [0.52, 0.76, 1.30], [0.70, 0.74, 1.28], [0.84, 0.66, 1.04], [0.90, 0.58, 0.88]],
      2.76, 1.60, 0.34, 0.26, 'lip', true, 'sedan'),
    tuning: tuning({ mass: 1380, power: 265, layout: 'RWD', grip: 1.1, drift: 0.75, topSpeed: 74, brake: 2450 }),
    stats: { top: 6, accel: 7, handling: 7, drift: 8 },
    blurb: 'Ex-delivery sedan with a rebuilt diff. Honest speed.',
  },
];

export function getCarDef(id: string): CarDef {
  const def = CAR_DEFS.find((c) => c.id === id);
  if (!def) throw new Error(`Unknown car: ${id}`);
  return def;
}

export function carLook(def: CarDef, paintOverride?: number, envMap?: import('three').Texture | null) {
  return {
    paint: paintOverride ?? def.paint,
    wheelColor: def.wheelColor,
    glow: def.glow,
    envMap: envMap ?? null,
  };
}
