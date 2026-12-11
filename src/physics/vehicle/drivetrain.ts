/**
 * Engine torque curve + gearbox (pure math — unit tested).
 * RPM and torque flows are per-driven-axle; wheel angular velocity is integrated
 * in Vehicle.ts and fed back here to compute engine RPM.
 */

export interface TorqueCurvePoint { rpm: number; nm: number }

/** Smooth torque curve lookup with linear interpolation between points. */
export function torqueAt(curve: readonly TorqueCurvePoint[], rpm: number): number {
  const n = curve.length;
  if (n === 0) return 0;
  if (rpm <= curve[0]!.rpm) return curve[0]!.nm;
  for (let i = 1; i < n; i++) {
    const p = curve[i]!;
    if (rpm <= p.rpm) {
      const prev = curve[i - 1]!;
      const t = (rpm - prev.rpm) / Math.max(1, p.rpm - prev.rpm);
      return prev.nm + (p.nm - prev.nm) * t;
    }
  }
  const last = curve[n - 1]!;
  // Beyond redline: hard falloff so the limiter bites.
  const over = (rpm - last.rpm) / 700;
  return last.nm * Math.max(0, 1 - over * 0.65);
}

export type DrivetrainLayout = 'RWD' | 'FWD' | 'AWD';

export interface GearboxState {
  gear: number;          // 0 = reverse, 1..n forward
  rpm: number;
  shiftTimer: number;    // >0 while shifting (torque cut)
  lastShiftUp: boolean;
}

export interface GearboxTuning {
  ratios: readonly number[];   // forward gears, index 0 = 1st
  reverseRatio: number;
  finalDrive: number;
  shiftUpRpm: number;
  shiftDownRpm: number;
  shiftTime: number;           // s of torque cut
  idleRpm: number;
  maxRpm: number;
  /** Scales RPM smoothing (engine inertia feel). */
  rpmInertia: number;
}

export const DEFAULT_GEARBOX: GearboxTuning = {
  ratios: [3.2, 2.15, 1.6, 1.25, 1.0, 0.84],
  reverseRatio: 3.4,
  finalDrive: 3.9,
  shiftUpRpm: 6500,
  shiftDownRpm: 2600,
  shiftTime: 0.14,
  idleRpm: 900,
  maxRpm: 7400,
  rpmInertia: 4.2,
};

/**
 * Advance the gearbox one fixed step.
 * `wheelOmega` = average driven-wheel angular velocity (rad/s), `wheelRadius` in meters.
 * `throttle` is the accelerator input in the CURRENT direction of travel.
 * `reverseRequest` engages reverse at near-standstill; `forwardEngage` re-engages
 * forward from reverse. Returns engine torque demand (Nm, before axle split).
 */
export function updateGearbox(
  state: GearboxState,
  tuning: GearboxTuning,
  curve: readonly TorqueCurvePoint[],
  wheelOmega: number,
  _wheelRadius: number,
  throttle: number,
  reverseRequest: boolean,
  forwardEngage: boolean,
  dt: number,
): number {
  const ratio = state.gear === 0
    ? tuning.reverseRatio
    : tuning.ratios[Math.min(tuning.ratios.length, state.gear) - 1]!;
  const totalRatio = ratio * tuning.finalDrive;
  const rawRpm = Math.abs(wheelOmega) * totalRatio * 60 / (2 * Math.PI);
  // Engine inertia: rpm chases the wheel-driven rpm (smooths shifts and clutch dumps).
  const target = Math.max(tuning.idleRpm, Math.min(rawRpm, tuning.maxRpm + 400));
  state.rpm += (target - state.rpm) * Math.min(1, tuning.rpmInertia * dt);

  if (state.shiftTimer > 0) state.shiftTimer -= dt;

  // Auto shifts (only while driving forward with throttle, or coasting under load).
  if (state.shiftTimer <= 0 && state.gear > 0) {
    if (state.rpm > tuning.shiftUpRpm && state.gear < tuning.ratios.length && throttle > 0.25) {
      state.gear++;
      state.shiftTimer = tuning.shiftTime;
      state.lastShiftUp = true;
    } else if (state.rpm < tuning.shiftDownRpm && state.gear > 1) {
      state.gear--;
      state.shiftTimer = tuning.shiftTime * 0.7;
      state.lastShiftUp = false;
    }
  }

  // Direction changes at near-standstill only.
  if (reverseRequest && state.gear > 0 && Math.abs(wheelOmega) < 1.2 && state.shiftTimer <= 0) {
    state.gear = 0;
    state.shiftTimer = tuning.shiftTime;
  } else if (forwardEngage && state.gear === 0 && Math.abs(wheelOmega) < 1.2 && state.shiftTimer <= 0) {
    state.gear = 1;
    state.shiftTimer = tuning.shiftTime;
  }

  let t = torqueAt(curve, state.rpm) * throttle;
  // Torque cut during shifts and past the limiter.
  if (state.shiftTimer > 0) t *= 0.1;
  if (state.rpm > tuning.maxRpm) t *= Math.max(0, 1 - (state.rpm - tuning.maxRpm) / 300);
  return t;
}

/** Split engine torque across driven wheels, per layout. */
export function splitTorque(layout: DrivetrainLayout, engineTorque: number, out: Float32Array): void {
  switch (layout) {
    case 'RWD':
      out[2] = engineTorque * 0.5; out[3] = engineTorque * 0.5; out[0] = 0; out[1] = 0;
      break;
    case 'FWD':
      out[0] = engineTorque * 0.5; out[1] = engineTorque * 0.5; out[2] = 0; out[3] = 0;
      break;
    case 'AWD':
      out[0] = engineTorque * 0.36; out[1] = engineTorque * 0.36;
      out[2] = engineTorque * 0.14; out[3] = engineTorque * 0.14; // rear-biased AWD
      break;
  }
}
