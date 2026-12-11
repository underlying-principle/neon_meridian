/**
 * Slip-based tire model (pure math, no three/Rapier dependencies — unit tested).
 *
 * Longitudinal: slip-ratio curve with a stable linearized peak.
 * Lateral: slip-angle curve — linear near 0, saturating beyond the peak.
 * Combined: friction-circle scaling when the sum of demands exceeds available grip.
 */

export interface TireCurve {
  /** Slope of force rise (per unit slip) before the peak. */
  stiffness: number;
  /** Slip value where peak force occurs (ratio for longitudinal, rad for lateral). */
  peakSlip: number;
  /** Force beyond the peak, as a fraction of the peak (sliding grip). */
  slideFraction: number;
}

export const LONG_CURVE: TireCurve = {
  stiffness: 11.0,     // per unit slip ratio
  peakSlip: 0.09,      // ~9% slip = peak longitudinal force
  slideFraction: 0.72,
};

export const LAT_CURVE: TireCurve = {
  stiffness: 8.5,      // per rad slip angle... scaled by peak below
  peakSlip: 0.145,     // ~8.3 deg slip angle peak (radians)
  slideFraction: 0.78,
};

/** Normalized longitudinal tire force [-1..1] for slip ratio [-1..1]. */
export function longForceNorm(slipRatio: number): number {
  const c = LONG_CURVE;
  const s = slipRatio;
  if (Math.abs(s) <= c.peakSlip) {
    return (s / c.peakSlip);
  }
  const over = Math.abs(s) - c.peakSlip;
  const falloff = Math.exp(-over * 6.0); // smooth transition into sliding
  return Math.sign(s) * (c.slideFraction + (1 - c.slideFraction) * falloff);
}

/** Normalized lateral tire force [-1..1] for slip angle (radians). */
export function latForceNorm(slipAngle: number): number {
  const c = LAT_CURVE;
  const a = Math.abs(slipAngle);
  if (a <= c.peakSlip) {
    return Math.sign(slipAngle) * (a / c.peakSlip);
  }
  const over = a - c.peakSlip;
  const falloff = Math.exp(-over * 4.2);
  return Math.sign(slipAngle) * (c.slideFraction + (1 - c.slideFraction) * falloff);
}

export interface GripSplit {
  long: number;  // -1..1 normalized after combined limiting
  lat: number;   // -1..1
  /** 0..1 — how saturated the tire is (for skid marks/smoke/sound). */
  saturation: number;
}

/**
 * Friction-circle combination: if sqrt(lat² + long²) > 1, scale both demands down.
 * Uses an elliptical limit that preserves lateral grip slightly better under
 * power (typical tire behavior) — tuned for easy but controlled drifting.
 */
export function combineGrip(longDemand: number, latDemand: number, longBias = 0.92): GripSplit {
  const l = Math.abs(longDemand);
  const t = Math.abs(latDemand);
  const combined = Math.sqrt((l / longBias) * (l / longBias) + t * t);
  if (combined <= 1) {
    return { long: longDemand, lat: latDemand, saturation: combined };
  }
  const k = 1 / combined;
  return {
    long: longDemand * k,
    lat: latDemand * k,
    saturation: Math.min(1, combined),
  };
}

/** Road surface grip multipliers. */
export const SURFACE_GRIP = {
  asphalt: 1.0,
  asphaltWet: 0.78,
  asphaltPuddle: 0.62,
  dirt: 0.62,
  curb: 0.85,
} as const;
export type SurfaceKey = keyof typeof SURFACE_GRIP;
