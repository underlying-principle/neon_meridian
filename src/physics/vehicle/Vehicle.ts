/**
 * Vehicle physics — Rapier rigid body + 4 raycast wheels with per-wheel slip tires,
 * suspension, weight transfer (emergent from contact-point forces), torque-curve
 * engine, auto gearbox, RWD/FWD/AWD, nitro and driver assists.
 *
 * Runs at the fixed 120 Hz step. Force accumulation order (Rapier contract):
 * resetForces() at the start of each vehicle step → add forces → the game calls
 * world.step() afterwards. All vectors are preallocated.
 */
import * as THREE from 'three';
import { FlightController } from './flight.ts';
import type RAPIER from '@dimforge/rapier3d-compat';
import { longForceNorm, latForceNorm, combineGrip, LONG_CURVE } from './tire.ts';
import {
  updateGearbox, splitTorque,
  type GearboxState, type GearboxTuning, type DrivetrainLayout, type TorqueCurvePoint,
} from './drivetrain.ts';

export interface WheelSetup {
  /** Mount point in body space (x right, y up, -z forward). */
  offset: { x: number; y: number; z: number };
  radius: number;
  steered: boolean;
  /** Lateral grip multiplier (front 1.0, rear <1 for gentle oversteer). */
  latGripMult: number;
  /** Longitudinal grip multiplier. */
  longGripMult: number;
}

export interface VehicleTuning {
  mass: number;
  chassis: { hx: number; hy: number; hz: number }; // half extents
  comOffset: { x: number; y: number; z: number };
  inertiaScale: { x: number; y: number; z: number }; // yaw, pitch, roll multipliers
  wheels: [WheelSetup, WheelSetup, WheelSetup, WheelSetup]; // FL FR RL RR
  suspension: {
    restLength: number;
    springRate: number;
    damperRate: number;
    maxTravel: number;
    antiRollRate: number;
  };
  engine: {
    curve: readonly TorqueCurvePoint[];
    nitroMult: number;
    nitroBoostForce: number;
    /**
     * Closed-throttle drag through the driveline (Nm at the crank at redline).
     * Without it a car coasts like it is in neutral, which is the single biggest
     * difference between "arcade" and "sim" on corner entry: real cars slow hard
     * when you lift, and that is what makes trail-braking feel like anything.
     */
    engineBrakeTorque?: number;
  };
  gearbox: GearboxTuning;
  layout: DrivetrainLayout;
  brakes: { maxTorque: number; frontBias: number };
  aero: { dragArea: number; downforce: number };
  grip: { mu: number; latForceHeight: number };
  assists: {
    tcs: number;
    abs: boolean;
    steerAssist: number;
    stability: number;
    antiFlip: number;
    driftingGripHold: number;
  };
  wheelInertia: number;
}

const enum WheelIdx { FL = 0, FR = 1, RL = 2, RR = 3 }

interface WheelRuntime {
  mountBody: THREE.Vector3;
  worldMount: THREE.Vector3;
  contactPoint: THREE.Vector3;
  contactNormal: THREE.Vector3;
  forward: THREE.Vector3;
  right: THREE.Vector3;
  radius: number;
  steered: boolean;
  latGripMult: number;
  longGripMult: number;
  compression: number;
  compressionVel: number;
  prevCompression: number;
  load: number;
  omega: number;
  spinAngle: number;
  steerAngle: number;
  slipRatio: number;
  slipAngle: number;
  contact: boolean;
  contactDist: number;
  burnout: number;
}

export interface VehicleTelemetry {
  speed: number;
  speedKmh: number;
  rpm: number;
  gear: number;
  gearDisplay: string;
  engineLoad: number;
  wheelSlipMax: number;
  drifting: boolean;
  driftAngleDeg: number;
  driftScoreAccum: number;
  nitro: number;
  nitroActive: boolean;
  surface: string;
  airborne: boolean;
  wheelContacts: number;
  gForceLat: number;
  gForceLong: number;
}

export class Vehicle {
  readonly tuning: VehicleTuning;
  body: RAPIER.RigidBody;
  private world: RAPIER.World;
  private RAPIER_NS: typeof RAPIER;

  readonly wheels: WheelRuntime[];
  private torqueSplit = new Float32Array(4);
  private gearboxState: GearboxState;
  private drivenIdx: readonly number[];
  private rayObjs: RAPIER.Ray[] = [];

  // Persistent plain objects for Rapier calls (mutated in place, never reallocated).
  private fVec = { x: 0, y: 0, z: 0 };
  private pVec = { x: 0, y: 0, z: 0 };

  // Preallocated math temps.
  private t1 = new THREE.Vector3();
  private t2 = new THREE.Vector3();
  private t3 = new THREE.Vector3();
  private t4 = new THREE.Vector3();
  private bodyQuat = new THREE.Quaternion();
  private bodyPos = new THREE.Vector3();
  private fwd = new THREE.Vector3();
  private right = new THREE.Vector3();
  private up = new THREE.Vector3();
  private linvel = new THREE.Vector3();
  private angvel = new THREE.Vector3();
  private prevVel = new THREE.Vector3();
  private lastLatAccel = 0;
  private lastLongAccel = 0;

  // Assist / gameplay state.
  private handbrakeTimer = 0;
  /** Whether continuous collision detection is on (see `step`). */
  private ccdOn = false;
  private driftingHold = 0;
  private nitroTank = 1;
  private nitroActive = false;
  private airTime = 0;
  private flipTimer = 0;
  private surfaceKey = 'asphalt';
  private tcsFactor = 1;
  private reverseHoldTimer = 0;
  private prevBodySlip = 0;
  private bodySlipRate = 0;
  private driftEngage = 0;
  private prevSteerOut = 0;

  renderPrev = { pos: new THREE.Vector3(), quat: new THREE.Quaternion() };
  renderCur = { pos: new THREE.Vector3(), quat: new THREE.Quaternion() };

  readonly telemetry: VehicleTelemetry = {
    speed: 0, speedKmh: 0, rpm: 0, gear: 1, gearDisplay: '1', engineLoad: 0,
    wheelSlipMax: 0, drifting: false, driftAngleDeg: 0, driftScoreAccum: 0,
    nitro: 1, nitroActive: false, surface: 'asphalt', airborne: false,
    wheelContacts: 4, gForceLat: 0, gForceLong: 0,
  };

  /** Driver input, filled from InputManager each step by the game. */
  readonly input = { throttle: 0, brake: 0, steer: 0, handbrake: 0, nitro: 0, ascend: 0, descend: 0 };
  assistsEnabled = true;

  /** Hover flight. Physics lives in flight.ts; this is only the wiring. */
  readonly flight = new FlightController();
  private inertia = { x: 1, y: 1, z: 1 };

  constructor(
    RAPIER_NS: typeof RAPIER,
    world: RAPIER.World,
    tuning: VehicleTuning,
    spawn: { pos: { x: number; y: number; z: number }; yaw: number },
  ) {
    this.RAPIER_NS = RAPIER_NS;
    this.world = world;
    this.tuning = tuning;

    const c = tuning.chassis;
    const bd = RAPIER_NS.RigidBodyDesc.dynamic()
      .setTranslation(spawn.pos.x, spawn.pos.y, spawn.pos.z)
      .setRotation(quatFromYaw(spawn.yaw))
      // No linear damping: drag is modeled explicitly (aero). Hidden damping
      // here silently capped top speed.
      .setAngularDamping(0.05)
      // CCD is switched on by speed in step(): it costs a shape cast against
      // every collider in the world, every step.
      .setCcdEnabled(false);
    this.body = world.createRigidBody(bd);

    // Mass comes from setAdditionalMassProperties below (explicit CoM + inertia),
    // so the collider density is set near-zero to avoid doubling the mass.
    const cd = RAPIER_NS.ColliderDesc.cuboid(c.hx, c.hy, c.hz)
      .setDensity(1e-4)
      .setFriction(0.35)
      .setRestitution(0.08);
    world.createCollider(cd, this.body);

    const m = tuning.mass;
    const L = 2 * c.hz, W = 2 * c.hx, H = 2 * c.hy;
    const roll = (m / 12) * (W * W + H * H) * tuning.inertiaScale.z;
    const yaw = (m / 12) * (L * L + W * W) * tuning.inertiaScale.x;
    const pitch = (m / 12) * (L * L + H * H) * tuning.inertiaScale.y;
    this.body.setAdditionalMassProperties(
      m,
      { x: tuning.comOffset.x, y: tuning.comOffset.y, z: tuning.comOffset.z },
      { x: roll, y: yaw, z: pitch },
      IDENTITY_ROT,
      true,
    );
    // The flight controller needs the same principal moments the solver uses, or
    // its angular impulses are the wrong size and the car snaps or wobbles.
    this.inertia.x = roll;
    this.inertia.y = yaw;
    this.inertia.z = pitch;

    this.wheels = tuning.wheels.map((w) => ({
      mountBody: new THREE.Vector3(w.offset.x, w.offset.y, w.offset.z),
      worldMount: new THREE.Vector3(),
      contactPoint: new THREE.Vector3(),
      contactNormal: new THREE.Vector3(0, 1, 0),
      forward: new THREE.Vector3(0, 0, -1),
      right: new THREE.Vector3(1, 0, 0),
      radius: w.radius,
      steered: w.steered,
      latGripMult: w.latGripMult,
      longGripMult: w.longGripMult,
      compression: 0, compressionVel: 0, prevCompression: 0,
      load: 0, omega: 0, spinAngle: 0, steerAngle: 0,
      slipRatio: 0, slipAngle: 0, contact: false,
      contactDist: 1e9, burnout: 0,
    }));
    for (let i = 0; i < 4; i++) {
      this.rayObjs.push(new RAPIER_NS.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 }));
    }
    this.gearboxState = { gear: 1, rpm: tuning.gearbox.idleRpm, shiftTimer: 0, lastShiftUp: false };
    this.drivenIdx = tuning.layout === 'FWD'
      ? [WheelIdx.FL, WheelIdx.FR]
      : tuning.layout === 'AWD'
        ? [WheelIdx.FL, WheelIdx.FR, WheelIdx.RL, WheelIdx.RR]
        : [WheelIdx.RL, WheelIdx.RR];

    this.syncBodyTransform();
    this.renderPrev.pos.copy(this.bodyPos);
    this.renderCur.pos.copy(this.bodyPos);
    this.renderPrev.quat.copy(this.bodyQuat);
    this.renderCur.quat.copy(this.bodyQuat);
  }

  /**
   * One physics step of hover flight.
   *
   * Tyres, drivetrain and aero drag are all skipped: the flight controller owns
   * the body while it is airborne. Wheels still spin down for the visual, and the
   * telemetry is kept coherent so the HUD does not show a stopped engine at 200
   * km/h.
   */
  private stepFlight(dt: number): void {
    const T = this.tuning;
    this.flight.update(dt, this.body, {
      ascend: this.input.ascend,
      descend: this.input.descend,
      throttle: this.input.throttle,
      brake: this.input.brake,
      steer: this.input.steer,
    }, {
      mass: T.mass,
      inertia: this.inertia,
      halfWidth: T.chassis.hx,
      halfLength: T.chassis.hz,
    });

    // Visual wheel spin only — no traction is being generated. The raycasts are
    // still worth doing: they are how the car knows it has arrived somewhere.
    let contacts = 0;
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i]!;
      const ray = this.rayObjs[i]!;
      w.worldMount.copy(w.mountBody).applyQuaternion(this.bodyQuat).add(this.bodyPos);
      ray.origin.x = w.worldMount.x; ray.origin.y = w.worldMount.y; ray.origin.z = w.worldMount.z;
      ray.dir.x = -this.up.x; ray.dir.y = -this.up.y; ray.dir.z = -this.up.z;
      const hit = this.world.castRayAndGetNormal(
        ray, T.suspension.restLength + w.radius + 0.10, true, undefined, undefined, undefined, this.body,
      );
      if (hit) contacts++;
      w.contact = hit !== null;
      w.load = 0;
      w.compression *= 1 - Math.min(1, 6 * dt);
      w.spinAngle += w.omega * dt;
    }

    // Touchdown: descending onto a surface with the wheels on it hands control
    // back to the suspension. Without this the car settles on its belly plate,
    // because the altitude controller keeps pushing down into the collider.
    if (contacts >= 2 && this.flight.targetY < this.bodyPos.y - 0.22 && this.linvel.y < 0.6) {
      this.flight.disengage();
    }

    const speed = this.linvel.length();
    const tm = this.telemetry;
    tm.speed = speed;
    tm.speedKmh = speed * 3.6;
    tm.rpm = T.gearbox.idleRpm + Math.min(1, speed / 40) * 2600;
    tm.gear = 1;
    tm.gearDisplay = 'F';
    tm.engineLoad = this.input.throttle;
    tm.airborne = true;
    tm.wheelContacts = 0;
    tm.drifting = false;
    tm.driftAngleDeg = 0;
    tm.wheelSlipMax = 0;
    tm.gForceLat = this.lastLatAccel;
    tm.gForceLong = this.lastLongAccel;
    tm.surface = 'air';
  }

  /** Engage hover at the current pose. */
  startFlight(): void {
    this.syncBodyTransform();
    this.flight.engage(this.bodyPos, this.bodyQuat);
  }

  /** Cut the thrusters; the car falls and the normal vehicle step resumes. */
  stopFlight(): void {
    this.flight.disengage();
  }

  private syncBodyTransform(): void {
    const t = this.body.translation();
    this.bodyPos.set(t.x, t.y, t.z);
    const r = this.body.rotation();
    this.bodyQuat.set(r.x, r.y, r.z, r.w);
    this.fwd.set(0, 0, -1).applyQuaternion(this.bodyQuat);
    this.right.set(1, 0, 0).applyQuaternion(this.bodyQuat);
    this.up.set(0, 1, 0).applyQuaternion(this.bodyQuat);
  }

  private applyForceAt(
    fx: number, fy: number, fz: number,
    px: number, py: number, pz: number,
  ): void {
    this.fVec.x = fx; this.fVec.y = fy; this.fVec.z = fz;
    this.pVec.x = px; this.pVec.y = py; this.pVec.z = pz;
    this.body.addForceAtPoint(this.fVec, this.pVec, true);
  }

  /**
   * Drift-assist steering (the "easy to start and hold" assist).
   *
   * Envelope-damper design: the driver is left alone while body slip stays
   * inside a speed-dependent envelope (~26 deg at street speeds, ~17 deg fast —
   * hard corners sit at 10-20 deg and keep working). Past the envelope the
   * assist steers the wheels toward the car's ACTUAL velocity direction (the
   * counter-steer a skilled driver applies), with a slip-rate damping term, and
   * past 50 deg it overrides toward full opposite lock to stop a spin.
   *
   * Returns the final steering command in [-1, 1] (+ = right).
   */
  private computeSteerWithAssist(dt: number, _maxSteer: number): number {
    const T = this.tuning;
    const player = this.input.steer;
    const vFwd = this.linvel.dot(this.fwd);
    const vRight = this.linvel.dot(this.right);
    const forward = vFwd > 6;
    const bodySlip = forward ? Math.atan2(vRight, vFwd) : 0; // + = velocity right of heading
    const absSlip = Math.abs(bodySlip);

    // Smoothed slip rate (rad/s) for controller damping.
    const rawRate = (bodySlip - this.prevBodySlip) / dt;
    this.prevBodySlip = bodySlip;
    this.bodySlipRate += (rawRate - this.bodySlipRate) * Math.min(1, 18 * dt);

    if (!this.assistsEnabled || T.assists.steerAssist <= 0 || !forward) {
      this.driftEngage = 0;
      return player;
    }

    // Engagement: fades in past ~8 deg of slip, or held briefly by a handbrake
    // pull so the controller is live the moment the rear steps out.
    const slipEngage = THREE.MathUtils.smoothstep(absSlip, 0.14, 0.30);
    const engage = Math.max(slipEngage, this.handbrakeTimer > 0 && absSlip > 0.03 ? 1 : 0);
    this.driftEngage = engage;
    if (engage <= 0) return player;
    this.driftingHold = 1;

    const speed = vFwd;
    const envelope = THREE.MathUtils.lerp(0.48, 0.30, THREE.MathUtils.clamp(speed / 55, 0, 1));
    let assist = 0;
    const excess = absSlip - envelope;
    if (excess > 0) {
      // Wheels toward the velocity direction: positive gain on slip angle,
      // plus rate damping to kill the pendulum swing after a recovery.
      assist = THREE.MathUtils.clamp(bodySlip * 2.2 + this.bodySlipRate * 0.30, -1, 1);
    }
    // Hard safety past ~50 deg: full steer toward the velocity direction.
    const rescue = THREE.MathUtils.smoothstep(absSlip, 0.85, 1.15) * Math.sign(bodySlip);
    const assisted = player + engage * T.assists.steerAssist * assist + rescue;
    // Slew-limit the final command so the assist never snaps the rack.
    const maxDelta = 7.5 * dt;
    const out = THREE.MathUtils.clamp(assisted, -1, 1);
    const limited = THREE.MathUtils.clamp(out, this.prevSteerOut - maxDelta, this.prevSteerOut + maxDelta);
    this.prevSteerOut = limited;
    return limited;
  }

  /** One fixed physics step. The game calls world.step() after all vehicles stepped. */
  step(dt: number): void {
    const T = this.tuning;
    this.body.resetForces(true);
    this.body.resetTorques(true);
    this.syncBodyTransform();
    this.readBodyVelocities();

    // Continuous collision detection is a shape cast against every collider in
    // the world, and at 120 Hz that was a third of the physics budget. It only
    // matters once the car covers more ground per step than a bollard is thick:
    // 30 m/s is a quarter of a metre per step.
    const fast = this.linvel.lengthSq() > 900;
    if (fast !== this.ccdOn) {
      this.ccdOn = fast;
      this.body.enableCcd(fast);
    }

    // G-forces (HUD + drift scoring).
    this.t1.copy(this.linvel).sub(this.prevVel).divideScalar(dt);
    this.lastLatAccel = this.t1.dot(this.right) / 9.81;
    this.lastLongAccel = this.t1.dot(this.fwd) / 9.81;
    this.prevVel.copy(this.linvel);

    if (this.flight.active) {
      this.stepFlight(dt);
      return;
    }

    // Reverse logic: in reverse gear, brake input is the accelerator and vice versa.
    const isReverse = this.gearboxState.gear === 0;
    const accelInput = isReverse ? this.input.brake : this.input.throttle;
    const brakeInput = isReverse ? this.input.throttle : this.input.brake;

    // ---- Steering (input convention: +1 = turn RIGHT) ----
    // Rotation about +Y is a LEFT turn, so a right input negates the wheel angle.
    const kmh = Math.abs(this.telemetry.speed) * 3.6;
    const maxSteer = THREE.MathUtils.lerp(0.62, 0.30, THREE.MathUtils.clamp(kmh / 170, 0, 1));
    const steerInput = this.computeSteerWithAssist(dt, maxSteer);
    const steerAngle = -steerInput * maxSteer;
    if (this.input.handbrake > 0.1) this.handbrakeTimer = 0.55;
    else this.handbrakeTimer = Math.max(0, this.handbrakeTimer - dt);

    // Drivetrain torque for this step.
    const totalDriveTorque = this.updateDrivetrain(dt, accelInput, isReverse);
    splitTorque(T.layout, totalDriveTorque, this.torqueSplit);

    let grounded = 0;
    let maxBurnout = 0;
    let rearSlipSum = 0;
    let rearCount = 0;

    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i]!;
      const ray = this.rayObjs[i]!;

      w.worldMount.copy(w.mountBody).applyQuaternion(this.bodyQuat).add(this.bodyPos);
      ray.origin.x = w.worldMount.x; ray.origin.y = w.worldMount.y; ray.origin.z = w.worldMount.z;
      ray.dir.x = -this.up.x; ray.dir.y = -this.up.y; ray.dir.z = -this.up.z;
      const maxToi = T.suspension.restLength + w.radius + 0.08;
      const hit = this.world.castRayAndGetNormal(
        ray, maxToi, true, undefined, undefined, undefined, this.body,
      );

      if (hit === null) {
        // Airborne wheel: free spin with drive torque, decay toward standstill.
        w.contact = false;
        w.contactDist = 1e9;
        w.load = 0;
        w.slipRatio = 0; w.slipAngle = 0;
        w.burnout *= 0.85;
        w.compression = THREE.MathUtils.lerp(w.compression, 0, Math.min(1, 9 * dt));
        w.compressionVel = 0;
        w.prevCompression = w.compression;
        w.omega += (this.torqueSplit[i]! * dt) / T.wheelInertia * 0.4;
        w.omega *= 1 - Math.min(0.9, 0.55 * dt);
        w.spinAngle += w.omega * dt;
        continue;
      }

      grounded++;
      w.contact = true;
      w.contactDist = hit.timeOfImpact;
      w.contactNormal.set(hit.normal.x, hit.normal.y, hit.normal.z).normalize();
      if (w.contactNormal.y < 0) w.contactNormal.negate();

      // Suspension: compression from mount-to-ground distance minus wheel radius.
      const suspLen = hit.timeOfImpact - w.radius;
      const x = THREE.MathUtils.clamp(T.suspension.restLength - suspLen, -0.06, T.suspension.maxTravel);
      // Damper velocity from the mount point's ACTUAL velocity along the
      // suspension axis (v = linvel + ω×r, projected). A differenced/low-passed
      // rate has phase lag that turns strong damping into a limit cycle.
      this.t4.copy(w.worldMount).sub(this.bodyPos);
      this.t1.copy(this.angvel).cross(this.t4).add(this.linvel);
      const compVel = -this.t1.dot(this.up);
      w.prevCompression = w.compression;
      w.compression = x;
      w.compressionVel = compVel;

      let fz = T.suspension.springRate * x + T.suspension.damperRate * w.compressionVel;
      if (x > T.suspension.maxTravel * 0.92) {
        fz += T.suspension.springRate * 3.5 * (x - T.suspension.maxTravel * 0.92);
      }
      fz = Math.max(0, fz);
      w.load = fz;

      // Contact frame: steer-rotated body axes projected onto the contact plane.
      const steer = w.steered ? steerAngle : 0;
      w.steerAngle = steer;
      const bodyFwd = this.t2.set(0, 0, -1).applyQuaternion(this.bodyQuat);
      const bodyRight = this.t3.set(1, 0, 0).applyQuaternion(this.bodyQuat);
      if (steer !== 0) {
        bodyFwd.applyAxisAngle(this.up, steer);
        bodyRight.applyAxisAngle(this.up, steer);
      }
      const n = w.contactNormal;
      w.forward.copy(bodyFwd).addScaledVector(n, -bodyFwd.dot(n)).normalize();
      w.right.copy(bodyRight).addScaledVector(n, -bodyRight.dot(n)).normalize();

      // Contact-point velocity.
      w.contactPoint.copy(w.worldMount).addScaledVector(this.up, -hit.timeOfImpact);
      this.t4.copy(w.contactPoint).sub(this.bodyPos);                 // r
      this.t1.copy(this.angvel).cross(this.t4).add(this.linvel);      // v = ω×r + v
      const longSpeed = this.t1.dot(w.forward);
      const latSpeed = this.t1.dot(w.right);

      // ---- Tire forces (slip-based, friction circle) ----
      const mu = T.grip.mu;
      const fzGrip = Math.max(60, fz);
      const r = w.radius;
      const denomSpd = Math.max(Math.abs(longSpeed), 1.35);

      // Brake torques for this wheel (rear also carries the handbrake).
      const brakeTorqueFront = brakeInput * T.brakes.maxTorque * T.brakes.frontBias;
      const brakeTorqueRear = brakeInput * T.brakes.maxTorque * (1 - T.brakes.frontBias)
        + this.input.handbrake * T.brakes.maxTorque * 1.2;
      const brakeTorque = w.steered ? brakeTorqueFront : brakeTorqueRear;
      const driveTorque = this.torqueSplit[i]!;

      // --- Wheel spin: semi-implicit integration against the linearized tire
      // slope. The explicit form is numerically unstable at 120 Hz (tire
      // stiffness vs wheel inertia), which shows up as ±slip oscillation and
      // zero net force. Solving ω implicitly with the linear-region slope is
      // unconditionally stable and still produces wheelspin under power.
      const kLong = LONG_CURVE.stiffness * fzGrip * mu;
      const implicit = 1 + (dt * kLong * r * r) / (denomSpd * T.wheelInertia);
      let omegaNew = (w.omega + (dt * (driveTorque + kLong * r * longSpeed / denomSpd)) / T.wheelInertia) / implicit;
      // Brake after the solve: bounded subtraction, can lock the wheel to zero.
      const brakeStep = (brakeTorque * dt) / T.wheelInertia;
      if (brakeStep > 0) {
        omegaNew = Math.sign(omegaNew) * Math.max(0, Math.abs(omegaNew) - brakeStep);
      }
      // ABS: relax the wheel speed toward just past the tire's peak slip
      // (slip ≈ -0.12 → ~95% of peak force) when over-slid, so braking stays
      // near maximum instead of locking (pedal only — the handbrake must stay
      // free to lock the rear for drifts).
      if (this.assistsEnabled && T.assists.abs && brakeInput > 0.2
        && this.input.handbrake < 0.5 && Math.abs(longSpeed) > 2.5) {
        const slipNow = (omegaNew * r - longSpeed) / denomSpd;
        if (slipNow < -0.18) {
          omegaNew += ((longSpeed / r) * 0.88 - omegaNew) * 0.75;
        }
      }
      // Rolling resistance.
      omegaNew *= 1 - Math.min(0.5, 0.10 * dt);
      w.omega = omegaNew;
      w.spinAngle += w.omega * dt;

      // Slip values from the post-integration wheel speed (consistent forces).
      const slipRatio = THREE.MathUtils.clamp((w.omega * r - longSpeed) / denomSpd, -1.8, 1.8);
      w.slipRatio = slipRatio;
      const slipAngle = Math.atan2(latSpeed, Math.abs(longSpeed) + 1.1);
      w.slipAngle = slipAngle;

      let rearLatBonus = 1;
      if (this.driftingHold > 0 && !w.steered && this.assistsEnabled) {
        rearLatBonus = 1 + T.assists.driftingGripHold
          * Math.min(1, Math.abs(slipAngle) / 0.5) * this.driftingHold;
      }
      // Lateral force OPPOSES the slip: positive slipAngle (patch sliding
      // right) must push the car LEFT. The force enters as -latNorm so the
      // friction-circle math still uses magnitudes.
      const longNorm = longForceNorm(slipRatio) * w.longGripMult;
      const latNorm = -latForceNorm(slipAngle) * w.latGripMult * rearLatBonus;
      const grip = combineGrip(longNorm, latNorm, 0.94);
      const fLong = grip.long * fzGrip * mu;
      const fLat = grip.lat * fzGrip * mu;
      w.burnout = grip.saturation > 0.86 ? (grip.saturation - 0.86) / 0.14 : 0;
      const sliding = Math.abs(slipRatio) > 0.14 || Math.abs(slipAngle) > 0.2;
      maxBurnout = Math.max(maxBurnout, sliding ? w.burnout : w.burnout * 0.35);

      // Apply tire forces: longitudinal at contact height (weight transfer),
      // lateral blended toward CoM height (arcade roll-center).
      const latY = THREE.MathUtils.lerp(w.contactPoint.y, this.bodyPos.y + T.comOffset.y, T.grip.latForceHeight);
      this.applyForceAt(
        w.forward.x * fLong + w.right.x * fLat,
        w.forward.y * fLong + w.right.y * fLat,
        w.forward.z * fLong + w.right.z * fLat,
        w.contactPoint.x, latY, w.contactPoint.z,
      );

      // Suspension force along body up at the mount.
      this.applyForceAt(
        this.up.x * fz, this.up.y * fz, this.up.z * fz,
        w.worldMount.x, w.worldMount.y, w.worldMount.z,
      );

      if (!w.steered) { rearSlipSum += slipAngle; rearCount++; }
    }

    // Anti-roll bars.
    this.applyAntiRoll(WheelIdx.FL, WheelIdx.FR, T.suspension.antiRollRate);
    this.applyAntiRoll(WheelIdx.RL, WheelIdx.RR, T.suspension.antiRollRate * 1.1);

    // Aero drag + mild speed-scaled downforce (front/rear split).
    const speed = this.linvel.length();
    if (speed > 0.1) {
      const dragMag = 0.5 * 1.2 * T.aero.dragArea * speed * speed;
      this.t1.copy(this.linvel).normalize().multiplyScalar(-dragMag);
      this.body.addForce(this.t1, true);
      const down = Math.min(speed * speed * T.aero.downforce, 6000);
      this.applyForceAt(
        this.up.x * -down * 0.55, this.up.y * -down * 0.55, this.up.z * -down * 0.55,
        this.bodyPos.x + this.fwd.x * -1.1, this.bodyPos.y, this.bodyPos.z + this.fwd.z * -1.1,
      );
      this.applyForceAt(
        this.up.x * -down * 0.45, this.up.y * -down * 0.45, this.up.z * -down * 0.45,
        this.bodyPos.x + this.fwd.x * 1.1, this.bodyPos.y, this.bodyPos.z + this.fwd.z * 1.1,
      );
    }

    // Nitro.
    this.nitroActive = this.input.nitro > 0.2 && this.nitroTank > 0.01 && grounded >= 3;
    if (this.nitroActive) {
      this.nitroTank = Math.max(0, this.nitroTank - 0.30 * dt);
      this.t1.copy(this.fwd).multiplyScalar(T.engine.nitroBoostForce);
      this.body.addForce(this.t1, true);
    } else {
      this.nitroTank = Math.min(1, this.nitroTank + 0.045 * dt);
    }

    this.applyAssists(dt);

    // ---- Telemetry ----
    const fwdSpeed = this.linvel.dot(this.fwd);
    const avgRearSlip = rearCount > 0 ? rearSlipSum / rearCount : 0;
    // Drift angle = body slip (angle between heading and velocity), the quantity
    // drift games score. Falls back to the rear tire slip angle if unavailable.
    const bodySlipNow = fwdSpeed > 6
      ? Math.abs(Math.atan2(this.linvel.dot(this.right), fwdSpeed))
      : Math.abs(avgRearSlip);
    this.telemetry.speed = fwdSpeed;
    this.telemetry.speedKmh = Math.abs(fwdSpeed) * 3.6;
    this.telemetry.rpm = this.gearboxState.rpm;
    this.telemetry.gear = this.gearboxState.gear;
    this.telemetry.gearDisplay = this.gearboxState.gear === 0 ? 'R' : String(this.gearboxState.gear);
    this.telemetry.engineLoad = accelInput;
    this.telemetry.wheelSlipMax = maxBurnout;
    this.telemetry.driftAngleDeg = THREE.MathUtils.radToDeg(bodySlipNow);
    this.telemetry.drifting = bodySlipNow > 0.15 && fwdSpeed > 7;
    this.telemetry.nitro = this.nitroTank;
    this.telemetry.nitroActive = this.nitroActive;
    this.telemetry.airborne = grounded === 0;
    this.telemetry.wheelContacts = grounded;
    this.telemetry.surface = this.surfaceKey;
    this.telemetry.gForceLat = this.lastLatAccel;
    this.telemetry.gForceLong = this.lastLongAccel;
    if (this.telemetry.drifting && Math.abs(fwdSpeed) > 8) {
      const gain = THREE.MathUtils.clamp(Math.abs(avgRearSlip) * Math.abs(fwdSpeed) * 0.045, 0, 1);
      this.telemetry.driftScoreAccum += gain * dt * 120;
    }
    this.driftingHold = Math.max(0, this.driftingHold - dt * 0.5);
    this.airTime = grounded === 0 ? this.airTime + dt : 0;
  }

  private applyAntiRoll(a: WheelIdx, b: WheelIdx, rate: number): void {
    const wa = this.wheels[a]!;
    const wb = this.wheels[b]!;
    if (!wa.contact && !wb.contact) return;
    // Resists roll: the more-compressed wheel is pushed UP, the other DOWN.
    const f = (wa.compression - wb.compression) * rate;
    if (wa.contact) {
      this.applyForceAt(this.up.x * f, this.up.y * f, this.up.z * f,
        wa.worldMount.x, wa.worldMount.y, wa.worldMount.z);
    }
    if (wb.contact) {
      this.applyForceAt(-this.up.x * f, -this.up.y * f, -this.up.z * f,
        wb.worldMount.x, wb.worldMount.y, wb.worldMount.z);
    }
  }

  private applyAssists(dt: number): void {
    const T = this.tuning;
    if (!this.assistsEnabled) return;
    const yawRate = this.angvel.dot(this.up);
    const speed = Math.abs(this.telemetry.speed);

    // Stability: damp uncommanded yaw beyond a limit (not while drifting).
    if (T.assists.stability > 0 && speed > 6 && !this.telemetry.drifting) {
      const excess = Math.max(0, Math.abs(yawRate) - 1.25) * Math.sign(yawRate);
      const torque = THREE.MathUtils.clamp(-excess * T.assists.stability * 5200, -3200, 3200);
      this.t1.copy(this.up).multiplyScalar(torque);
      this.body.addTorque(this.t1, true);
    }
    // Drift yaw damping: resists the spin rate that outruns the drift-angle
    // controller while it is engaged (sign-free — always opposes excess yaw).
    if (T.assists.steerAssist > 0 && this.driftEngage > 0) {
      const excess = Math.max(0, Math.abs(yawRate) - 1.9) * Math.sign(yawRate);
      const torque = THREE.MathUtils.clamp(-excess * T.assists.steerAssist * 4200, -2600, 2600);
      this.t1.copy(this.up).multiplyScalar(torque * this.driftEngage);
      this.body.addTorque(this.t1, true);
    }
    // Anti-flip: gentle corrective torque when the body tips well past 60 deg.
    if (this.up.y < 0.5 && speed > 0.5) {
      this.flipTimer += dt;
      this.t1.copy(this.up).cross(UP_VECTOR);
      if (this.t1.lengthSq() > 1e-6) {
        const strength = THREE.MathUtils.smoothstep(0.5 - this.up.y, 0, 0.4);
        this.t1.normalize().multiplyScalar(T.assists.antiFlip * 4500 * strength);
        this.body.addTorque(this.t1, true);
        this.t1.copy(this.angvel).multiplyScalar(-0.25 * T.assists.antiFlip * strength);
        this.body.addTorque(this.t1, true);
      }
    } else {
      this.flipTimer = 0;
    }
    // Mid-air attitude damping during long jumps.
    if (this.airTime > 0.6) {
      this.t1.copy(this.angvel).multiplyScalar(-0.9);
      this.body.addTorque(this.t1, true);
    }
  }

  private updateDrivetrain(dt: number, accelInput: number, isReverse: boolean): number {
    const T = this.tuning;
    const rearOmega = (this.wheels[WheelIdx.RL]!.omega + this.wheels[WheelIdx.RR]!.omega) * 0.5;
    const frontOmega = (this.wheels[WheelIdx.FL]!.omega + this.wheels[WheelIdx.FR]!.omega) * 0.5;
    const drivenOmega = T.layout === 'FWD' ? frontOmega
      : T.layout === 'AWD' ? (frontOmega + rearOmega) * 0.5 : rearOmega;
    const radius = T.wheels[WheelIdx.FL]!.radius;
    // Reverse needs a deliberate hold: brake at near-standstill for 0.25 s
    // before engaging, so a full brake from speed settles to a STOP instead of
    // flipping into reverse drive at the last meters.
    const nearStopped = this.telemetry.speed < 0.5 && this.input.throttle < 0.1;
    if (nearStopped && this.input.brake > 0.3) this.reverseHoldTimer += dt;
    else this.reverseHoldTimer = 0;
    const reverseRequest = !isReverse
      && this.input.brake > 0.5
      && this.reverseHoldTimer > 0.25;
    const forwardEngage = isReverse
      && this.input.throttle > 0.15
      && Math.abs(drivenOmega) < 1.5;

    let torque = updateGearbox(
      this.gearboxState, T.gearbox, T.engine.curve,
      drivenOmega, radius, accelInput, reverseRequest, forwardEngage, dt,
    );
    if (isReverse) torque = -torque;
    // Multiply engine torque by the total ratio (gear × final drive) — the
    // gearbox returns crankshaft torque, the wheels see axle torque.
    const gearIdx = this.gearboxState.gear;
    const ratio = gearIdx === 0
      ? T.gearbox.reverseRatio
      : T.gearbox.ratios[Math.min(T.gearbox.ratios.length, gearIdx) - 1]!;
    torque *= ratio * T.gearbox.finalDrive;

    // TCS: smooth (low-passed) torque cut when driven wheels overpower grip —
    // a hard bang-bang cut oscillates the slip and destabilizes launches.
    if (this.assistsEnabled && T.assists.tcs > 0) {
      let worst = 0;
      for (let k = 0; k < this.drivenIdx.length; k++) {
        const sr = Math.abs(this.wheels[this.drivenIdx[k]!]!.slipRatio);
        if (sr > 0.3 && sr > worst) worst = sr;
      }
      const target = worst > 0.3 ? Math.max(0, 1 - (worst - 0.3) * 1.6 * T.assists.tcs) : 1;
      this.tcsFactor += (target - this.tcsFactor) * Math.min(1, 7 * dt);
    } else {
      this.tcsFactor = 1;
    }
    // Engine braking. Ramps in as the throttle closes and scales with rpm, so it
    // is strongest in a low gear and almost absent at idle.
    const ebBase = T.engine.engineBrakeTorque ?? 62;
    if (ebBase > 0 && accelInput < 0.12 && Math.abs(drivenOmega) > 2.5) {
      const fade = 1 - accelInput / 0.12;
      const rpmN = THREE.MathUtils.clamp(this.gearboxState.rpm / T.gearbox.maxRpm, 0.2, 1.2);
      torque -= ebBase * fade * rpmN * ratio * T.gearbox.finalDrive * 0.5;
    }

    if (this.tcsFactor < 1) torque *= this.tcsFactor;
    if (this.nitroActive) torque *= T.engine.nitroMult;
    return torque;
  }

  snapshotForRender(): void {
    this.renderPrev.pos.copy(this.renderCur.pos);
    this.renderPrev.quat.copy(this.renderCur.quat);
    this.renderCur.pos.copy(this.bodyPos);
    this.renderCur.quat.copy(this.bodyQuat);
  }

  getRenderTransform(alpha: number, outPos: THREE.Vector3, outQuat: THREE.Quaternion): void {
    outPos.lerpVectors(this.renderPrev.pos, this.renderCur.pos, alpha);
    outQuat.copy(this.renderPrev.quat).slerp(this.renderCur.quat, alpha);
  }

  /** Instant reset to a safe pose (R key / anti-stuck). */
  reset(fallback: { pos: { x: number; y: number; z: number }; yaw: number }): void {
    const ray = new this.RAPIER_NS.Ray(
      { x: fallback.pos.x, y: fallback.pos.y + 6, z: fallback.pos.z },
      { x: 0, y: -1, z: 0 },
    );
    const hit = this.world.castRay(ray, 40, true, undefined, undefined, undefined, this.body);
    const groundY = hit ? fallback.pos.y + 6 - hit.timeOfImpact : fallback.pos.y;
    this.body.setTranslation({ x: fallback.pos.x, y: Math.max(groundY, 0) + 0.95, z: fallback.pos.z }, true);
    this.body.setRotation(quatFromYaw(fallback.yaw), true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    for (const w of this.wheels) {
      w.omega = 0; w.spinAngle = 0; w.compression = 0; w.prevCompression = 0; w.burnout = 0;
    }
    this.gearboxState.gear = 1;
    this.gearboxState.rpm = this.tuning.gearbox.idleRpm;
    this.gearboxState.shiftTimer = 0.2;
    this.syncBodyTransform();
    this.readBodyVelocities();
    this.prevVel.set(0, 0, 0);
    this.renderCur.pos.copy(this.bodyPos);
    this.renderCur.quat.copy(this.bodyQuat);
    this.renderPrev.pos.copy(this.bodyPos);
    this.renderPrev.quat.copy(this.bodyQuat);
  }

  private readBodyVelocities(): void {
    const lv = this.body.linvel();
    this.linvel.set(lv.x, lv.y, lv.z);
    const av = this.body.angvel();
    this.angvel.set(av.x, av.y, av.z);
  }

  setSurface(key: string): void { this.surfaceKey = key; }
  get nitroLevel(): number { return this.nitroTank; }
  get gearbox(): GearboxState { return this.gearboxState; }
  get flipRiskSeconds(): number { return this.flipTimer; }

  /** Returns the main chassis collider handle for collectible pickup detection. */
  getCollider(): RAPIER.Collider | null {
    // The first collider attached to the body is our chassis cuboid.
    if (this.body.numColliders() > 0) {
      return this.body.collider(0);
    }
    return null;
  }

  /** Remove the rigid body from the world (car swap / teardown). */
  dispose(): void {
    this.world.removeRigidBody(this.body);
  }
}

const UP_VECTOR = new THREE.Vector3(0, 1, 0);
const IDENTITY_ROT = { x: 0, y: 0, z: 0, w: 1 };

function quatFromYaw(yaw: number): { x: number; y: number; z: number; w: number } {
  const half = yaw * 0.5;
  return { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) };
}
