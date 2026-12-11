/**
 * M0 handling gate — objective pass/fail criteria run against the full physics
 * (Rapier + slip tires) at the real 120 Hz step. These are the tests that must
 * pass before any content is built.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { HandlingSim, ensureRapier, type Sample } from './SIM.ts';
import { getCarDef } from '../../src/vehicle/carDefs.ts';

let sim: HandlingSim;

beforeAll(async () => {
  await ensureRapier();
  sim = new HandlingSim(getCarDef('kestrel_gt').tuning);
});
afterAll(() => { sim.dispose(); });

function assertFinite(sim2: HandlingSim, samples: Sample[]): void {
  for (const s of samples) {
    expect(Number.isFinite(s.speed), `speed NaN at ${s.t.toFixed(2)}`).toBe(true);
    expect(Number.isFinite(s.y), 'y NaN').toBe(true);
    expect(Number.isFinite(s.yaw), 'yaw NaN').toBe(true);
  }
  expect(Number.isFinite(sim2.vehicle.body.translation().x)).toBe(true);
}

/** Hard-reset the shared sim car to the origin pose (tests are order-independent). */
function resetCar(): void {
  sim.vehicle.reset({ pos: { x: 0, y: 1.0, z: 0 }, yaw: 0 });
}

describe('M0 handling gate: Kestrel GT', () => {
  it('launches from standstill: >100 km/h in 9 s, stays within 4 m of the line', () => {
    resetCar();
    const { final, samples } = sim.drive([
      { duration: 9, input: { throttle: 1, steer: 0 }, sample: true },
    ]);
    assertFinite(sim, samples);
    expect(final.speed * 3.6).toBeGreaterThan(100);
    // Lateral deviation from the launch heading (yaw0 = 0: forward -z, right +x).
    expect(Math.abs(final.x), `drifted ${final.x.toFixed(1)} m off-line on launch`).toBeLessThan(4);
  }, 30000);

  it('climbs through the gearbox: at least gear 5 by 40 s and >190 km/h', () => {
    resetCar();
    const { final, samples } = sim.drive([
      { duration: 40, input: { throttle: 1, steer: 0 }, sample: true },
    ]);
    assertFinite(sim, samples);
    expect(final.gear).toBeGreaterThanOrEqual(5);
    expect(final.speed * 3.6).toBeGreaterThan(190);
    expect(final.rpm).toBeLessThan(7600);
  }, 60000);

  it('brakes from 100 km/h to 0 in under 42 m without flipping', () => {
    resetCar();
    sim.drive([{ duration: 0.5, input: {} }]);
    // Build up to ~100 km/h exactly (distance scales with v², so pin the entry speed).
    let guard = 0;
    while (sim.vehicle.telemetry.speedKmh < 99 && guard++ < 300) {
      sim.drive([{ duration: 0.25, input: { throttle: 1 } }]);
    }
    const v0 = sim.vehicle.telemetry.speedKmh;
    expect(v0).toBeGreaterThanOrEqual(99);
    const start = sim.vehicle.body.translation();
    const { samples } = sim.drive([
      { duration: 5, input: { throttle: 0, brake: 1 }, sampleEvery: 0.1 },
    ]);
    assertFinite(sim, samples);
    // The car must REACH a stop (auto-reverse may then creep backward — that is
    // by design; judge the braking phase at the moment of first stillness).
    const stopSample = samples.find((s) => s.speed < 1.0);
    expect(stopSample, 'never came to a stop').toBeDefined();
    const dist = HandlingSim.distance(start, stopSample!);
    expect(dist, `stopped in ${dist.toFixed(1)} m from ${v0.toFixed(0)} km/h`).toBeLessThan(42);
    const r = sim.vehicle.body.rotation();
    const upY = 1 - 2 * (r.x * r.x + r.z * r.z);
    expect(upY).toBeGreaterThan(0.85);
  }, 60000);

  it('holds a straight line hands-off for 10 s (lateral drift < 2 m, heading error < 5 deg)', () => {
    resetCar();
    sim.drive([{ duration: 5, input: { throttle: 1 } }]);
    const start = sim.vehicle.body.translation();
    const yaw0 = sim.yawOf();
    const { final, samples } = sim.drive([
      { duration: 10, input: { throttle: 0, brake: 0, steer: 0 }, sample: true },
    ]);
    assertFinite(sim, samples);
    let headingError = Math.abs(final.yaw - yaw0);
    while (headingError > Math.PI) headingError = Math.abs(headingError - 2 * Math.PI);
    expect(headingError * 180 / Math.PI).toBeLessThan(5);
    // Lateral deviation from the initial heading line (displacement minus its
    // projection onto the initial forward direction).
    const dx = final.x - start.x;
    const dz = final.z - start.z;
    const fwdX = -Math.sin(yaw0);
    const fwdZ = -Math.cos(yaw0);
    const along = dx * fwdX + dz * fwdZ;
    const lateral = Math.hypot(dx - fwdX * along, dz - fwdZ * along);
    expect(lateral, `lateral drift ${lateral.toFixed(2)} m`).toBeLessThan(2);
    expect(along).toBeGreaterThan(20); // actually covered ground
  }, 60000);

  it('corners at 80 km/h with 35% steer: lateral G in 0.5..1.35 and follows the turn', () => {
    resetCar();
    sim.drive([{ duration: 6.4, input: { throttle: 1 } }]);
    const speedBefore = sim.vehicle.telemetry.speed;
    expect(speedBefore).toBeGreaterThan(18);
    const { samples } = sim.drive([
      { duration: 2.4, input: { throttle: 0.35, steer: 0.35, brake: 0 }, sample: true },
    ]);
    assertFinite(sim, samples);
    const last = samples[samples.length - 1]!;
    const lat = Math.abs(last.latG);
    expect(lat).toBeGreaterThan(0.5);
    expect(lat).toBeLessThan(1.35);
    expect(Math.abs(last.yawRate)).toBeGreaterThan(0.15);
  }, 60000);

  it('initiates a drift with handbrake + steer and HOLDS it for 3 s without spinning', () => {
    resetCar();
    sim.drive([{ duration: 5.5, input: { throttle: 1 } }]);
    const yaw0 = sim.yawOf();
    const { samples } = sim.drive([
      // Flick: handbrake + steering into the turn to break the rear loose.
      { duration: 0.7, input: { throttle: 0.85, steer: 0.7, handbrake: 1 } },
      // Hold: power on, steering held into the slide; the assist counter-steers.
      { duration: 3.0, input: { throttle: 1.0, steer: 0.75, handbrake: 0 }, sampleEvery: 0.1 },
    ]);
    assertFinite(sim, samples);
    const holdSamples = samples.filter((s) => s.t > 0.9);
    // The car is genuinely sliding: drift angle inside the controllable band.
    // (A full-steer power hold stabilizes ~55-60 deg with the rescue
    // countersteer — that is a held show drift, not a spin.)
    const inBand = holdSamples.filter((s) => s.driftDeg > 10 && s.driftDeg < 62);
    const ratio = inBand.length / holdSamples.length;
    expect(ratio, `drift band ratio ${inBand.length}/${holdSamples.length}`).toBeGreaterThan(0.6);
    // It is a DRIFT, not a parking-lot crawl: speed and rotation both sustained.
    const meanSpeed = holdSamples.reduce((a, s) => a + s.speed, 0) / holdSamples.length;
    expect(meanSpeed, `mean drift speed ${meanSpeed.toFixed(1)} m/s`).toBeGreaterThan(9);
    let dYaw = Math.abs(samples[samples.length - 1]!.yaw - yaw0);
    while (dYaw > Math.PI) dYaw = Math.abs(dYaw - 2 * Math.PI);
    const dYawDeg = dYaw * 180 / Math.PI;
    expect(dYawDeg, 'car must keep rotating through the drift').toBeGreaterThan(50);
    expect(dYawDeg, `spun ${dYawDeg.toFixed(0)} deg — that is a spin, not a drift`).toBeLessThan(330);
  }, 90000);

  it('recovers from a slide with full countersteer inside 3 s', () => {
    resetCar();
    sim.drive([{ duration: 5.5, input: { throttle: 1 } }]);
    sim.drive([{ duration: 0.5, input: { throttle: 0.9, steer: 0.6, handbrake: 1 } }]);
    const { final, samples } = sim.drive([
      { duration: 3.0, input: { throttle: 0.5, steer: -0.5, handbrake: 0 }, sample: true },
    ]);
    assertFinite(sim, samples);
    expect(Math.abs(final.slipRear)).toBeLessThan(0.16);
    expect(final.speed).toBeGreaterThan(8);
  }, 90000);

  it('does not flip on a full-lock flick at 90 km/h', () => {
    resetCar();
    sim.drive([{ duration: 7.0, input: { throttle: 1 } }]);
    const { samples } = sim.drive([
      { duration: 1.6, input: { throttle: 0.2, steer: 1.0 }, sample: true },
    ]);
    assertFinite(sim, samples);
    const r = sim.vehicle.body.rotation();
    const upY = 1 - 2 * (r.x * r.x + r.z * r.z);
    expect(upY, `body up-vector dropped to ${upY.toFixed(2)}`).toBeGreaterThan(0.7);
  }, 90000);

  it('reverses when brake is held at standstill, then drives forward again', () => {
    resetCar();
    sim.drive([{ duration: 2, input: { brake: 1 } }]);
    sim.drive([{ duration: 2.0, input: { brake: 1, throttle: 0 } }]);
    expect(sim.vehicle.telemetry.gearDisplay).toBe('R');
    const { final } = sim.drive([{ duration: 2, input: { brake: 1 } }]);
    expect(final.speed).toBeGreaterThan(1.5);
    // Throttle from reverse: the car brakes its backward motion (~2 s), shifts
    // into gear 1, then accelerates — allow 4.5 s total.
    const { final: f2, samples } = sim.drive([{ duration: 4.5, input: { throttle: 0.8 } }]);
    assertFinite(sim, samples);
    expect(f2.gear).toBeGreaterThan(0);
    expect(f2.speed, `speed after forward engage: ${f2.speed.toFixed(1)} m/s`).toBeGreaterThan(4);
  }, 90000);

  it('is deterministic: identical runs produce identical trajectories', () => {
    const run = (): { x: number; z: number; yaw: number } => {
      const s2 = new HandlingSim(getCarDef('kestrel_gt').tuning);
      const r = s2.drive([
        { duration: 3, input: { throttle: 1 } },
        { duration: 1.0, input: { throttle: 0.6, steer: 0.4, handbrake: 1 } },
        { duration: 2.0, input: { throttle: 0.5, steer: -0.2 } },
      ]).final;
      const out = { x: r.x, z: r.z, yaw: r.yaw };
      s2.dispose();
      return out;
    };
    const a = run();
    const b = run();
    expect(Math.abs(a.x - b.x)).toBeLessThan(1e-9);
    expect(Math.abs(a.z - b.z)).toBeLessThan(1e-9);
    expect(Math.abs(a.yaw - b.yaw)).toBeLessThan(1e-9);
  }, 90000);

  it('steps faster than real time (headless sim throughput)', () => {
    const s2 = new HandlingSim(getCarDef('kestrel_gt').tuning);
    const t0 = performance.now();
    s2.drive([{ duration: 30, input: { throttle: 1, steer: 0.1 } }]);
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(30000);
    console.info('sim throughput: 30 s of physics in ' + ms.toFixed(0) + ' ms (' + (30000 / ms).toFixed(1) + 'x realtime)');
    s2.dispose();
  }, 120000);
});
