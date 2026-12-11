/**
 * Headless handling test world: full Rapier physics + Vehicle at 120 Hz with
 * scripted driver inputs. Runs in Node (rapier3d-compat inlines its WASM),
 * so handling tests execute without a browser or GPU.
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { Vehicle, type VehicleTuning } from '../../src/physics/vehicle/Vehicle.ts';

export interface SimInput {
  throttle: number;
  brake: number;
  steer: number;
  handbrake: number;
  nitro: number;
}

export interface DriveSegment {
  /** Seconds to hold these inputs. */
  duration: number;
  input: Partial<SimInput>;
  /** Log state at end of segment (and any custom samples). */
  sample?: boolean;
  /** Sample every N seconds through the segment. */
  sampleEvery?: number;
}

export interface Sample {
  t: number;
  x: number; y: number; z: number;
  yaw: number;
  vx: number; vy: number; vz: number;
  speed: number;
  latG: number; longG: number;
  yawRate: number;
  slipRear: number;
  /** Body slip (drift) angle in degrees — heading vs velocity. */
  driftDeg: number;
  gear: number;
  rpm: number;
}

const DT = 1 / 120;

export class HandlingSim {
  world: RAPIER.World;
  vehicle: Vehicle;

  constructor(tuning: VehicleTuning, spawn = { x: 0, y: 1.0, z: 0 }) {
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.world.timestep = DT;
    // Flat ground plane (large cuboid).
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(2000, 0.5, 2000)
        .setTranslation(0, -0.5, 0)
        .setFriction(1.0)
        .setRestitution(0.0),
    );
    this.vehicle = new Vehicle(RAPIER, this.world, tuning, { pos: spawn, yaw: 0 });
  }

  /** Run a scripted drive; returns the sampled states. */
  drive(segments: DriveSegment[]): { samples: Sample[]; final: Sample } {
    const samples: Sample[] = [];
    let t = 0;
    for (const seg of segments) {
      const input = { throttle: 0, brake: 0, steer: 0, handbrake: 0, nitro: 0, ...seg.input };
      const steps = Math.round(seg.duration / DT);
      const sampleStride = seg.sampleEvery ? Math.max(1, Math.round(seg.sampleEvery / DT)) : 0;
      for (let s = 0; s < steps; s++) {
        const inp = this.vehicle.input;
        inp.throttle = input.throttle;
        inp.brake = input.brake;
        inp.steer = input.steer;
        inp.handbrake = input.handbrake;
        inp.nitro = input.nitro;
        this.vehicle.step(DT);
        this.world.step();
        t += DT;
        if (sampleStride > 0 && s % sampleStride === 0) samples.push(this.sample(t));
        if (seg.sample && s === steps - 1) samples.push(this.sample(t));
      }
    }
    samples.push(this.sample(t));
    return { samples, final: samples[samples.length - 1]! };
  }

  sample(t: number): Sample {
    const tr = this.vehicle.body.translation();
    const lv = this.vehicle.body.linvel();
    const av = this.vehicle.body.angvel();
    const yaw = this.yawOf();
    return {
      t,
      x: tr.x, y: tr.y, z: tr.z,
      yaw,
      vx: lv.x, vy: lv.y, vz: lv.z,
      speed: Math.hypot(lv.x, lv.z),
      latG: this.vehicle.telemetry.gForceLat,
      longG: this.vehicle.telemetry.gForceLong,
      yawRate: av.y,
      slipRear: (this.vehicle.wheels[2]!.slipAngle + this.vehicle.wheels[3]!.slipAngle) / 2,
      driftDeg: this.vehicle.telemetry.driftAngleDeg,
      gear: this.vehicle.gearbox.gear,
      rpm: this.vehicle.gearbox.rpm,
    };
  }

  yawOf(): number {
    const r = this.vehicle.body.rotation();
    // yaw from quaternion (rotation around Y)
    const sinp = 2 * (r.w * r.y + r.x * r.z);
    const cosp = 1 - 2 * (r.y * r.y + r.x * r.x);
    return Math.atan2(sinp, cosp);
  }

  /** Total distance driven so far (planar). */
  static distance(a: { x: number; z: number }, b: { x: number; z: number }): number {
    return Math.hypot(a.x - b.x, a.z - b.z);
  }

  dispose(): void {
    this.world.free();
  }
}

let initialized = false;
export async function ensureRapier(): Promise<void> {
  if (!initialized) {
    await RAPIER.init();
    initialized = true;
  }
}

export { DT };
