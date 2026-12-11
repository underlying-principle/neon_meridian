/**
 * Hover flight for the player car.
 *
 * This is not "set position" or "add upward force until it stops". It is two
 * controllers on the same rigid body Rapier is already integrating:
 *
 *   Translation — a PD (proportional-derivative) altitude hold that supplies the
 *   vertical force, plus body-frame thrust for horizontal motion. The gains are
 *   picked from a target natural frequency rather than eyeballed: for a
 *   second-order system a = -ω²e - 2ζωv, so kp = ω² and kd = 2ζω. ζ = 1 is
 *   critical damping; slightly under (0.85) keeps a hint of bounce so the car
 *   settles like a vehicle on suspension instead of a snapping to a height.
 *
 *   Rotation — velocity-level attitude control. The orientation error is taken as
 *   an axis-angle from the quaternion product, converted to a target angular
 *   velocity, and applied as an angular IMPULSE of L = I·Δω. The inertia tensor is
 *   the same diagonal one Rapier was given in the vehicle constructor, rotated
 *   into body space before the multiply and back out afterwards, so a car that is
 *   long and narrow yaws faster than it rolls — which is what actually happens.
 *
 * Everything here is force- and impulse-based: the body is never teleported, so
 * landings, roof contacts and collisions are all resolved by the same solver that
 * handles the wheels on the road.
 */
import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';

export interface FlightInput {
  /** 0..1 vertical thrust up. */
  ascend: number;
  /** 0..1 vertical thrust down. */
  descend: number;
  /** 0..1 forward thrust. */
  throttle: number;
  /** 0..1 reverse thrust. */
  brake: number;
  /** -1..1 yaw. */
  steer: number;
}

export interface FlightConfig {
  mass: number;
  /** Principal moments of inertia in body space (roll, yaw, pitch). */
  inertia: { x: number; y: number; z: number };
  /** Half-extents of the chassis, for the lateral damping reference. */
  halfWidth: number;
  halfLength: number;
}

const G = 9.81;

/**
 * Altitude control is a CASCADE, not a single PD.
 *
 * A single PD on altitude with ω = 2.6 asks for 6.8 m/s² per metre of error — a
 * 70 m climb command demanded 48 g, the car shot past the target at 60 m/s and
 * the damping term could not pull it back. Capping the *velocity* first is what
 * makes it behave: the position loop produces a desired climb rate, and the
 * velocity loop produces acceleration, which is then clipped to a thrust
 * envelope the car can actually deliver.
 */
const KP_POS = 2.6;      // 1/s — metres of error to metres/second of demand
const MAX_CLIMB = 15;    // m/s
const KP_VEL = 4.2;      // 1/s
/** Thrust envelope, in g. Up is limited by the "thrusters", down by gravity. */
const THRUST_UP_G = 1.75;
const THRUST_DOWN_G = 0.95;

/** Attitude bandwidth, rad/s. Higher than altitude: orientation must feel locked. */
const OMEGA_A = 6.0;

/** Horizontal thrust, m/s². Enough to climb a skyline, not enough to be a rocket. */
const THRUST_ACCEL = 12.0;
const REVERSE_ACCEL = 9.0;
/** Vertical speed the altitude target moves at while ascend/descend is held. */
const CLIMB_RATE = 11.0;
const MAX_ALTITUDE = 340;

export class FlightController {
  /** True while the car is flying. */
  active = false;
  /** Altitude the PD controller is holding. */
  targetY = 0;
  /** Heading the attitude controller is holding, radians. */
  yawTarget = 0;
  /** Signed vertical speed, for the HUD. */
  climbRate = 0;

  private quat = new THREE.Quaternion();
  private invQuat = new THREE.Quaternion();
  private fwd = new THREE.Vector3();
  private right = new THREE.Vector3();
  private up = new THREE.Vector3();
  private v = new THREE.Vector3();
  private omega = new THREE.Vector3();
  private desired = new THREE.Quaternion();
  private err = new THREE.Quaternion();
  private axis = new THREE.Vector3();
  private tmpV = new THREE.Vector3();
  private tmpL = new THREE.Vector3();
  private force = { x: 0, y: 0, z: 0 };
  private impulse = { x: 0, y: 0, z: 0 };

  /** Engage flight at the body's current pose. */
  engage(pos: THREE.Vector3, quat: THREE.Quaternion): void {
    this.active = true;
    // Start a touch above the current height so the car visibly lifts off
    // instead of sitting with the controller fighting the ground.
    this.targetY = pos.y + 0.9;
    const e = new THREE.Euler().setFromQuaternion(quat, 'YXZ');
    this.yawTarget = e.y;
    this.climbRate = 0;
  }

  disengage(): void {
    this.active = false;
    this.climbRate = 0;
  }

  /**
   * Apply one physics step of flight. Called instead of the ground vehicle step,
   * so tyre and drivetrain forces are not fighting the thrusters.
   */
  update(
    dt: number, body: RAPIER.RigidBody, input: FlightInput, cfg: FlightConfig,
  ): void {
    const t = body.translation();
    const r = body.rotation();
    this.quat.set(r.x, r.y, r.z, r.w);
    this.invQuat.copy(this.quat).invert();
    this.fwd.set(0, 0, -1).applyQuaternion(this.quat);
    this.right.set(1, 0, 0).applyQuaternion(this.quat);
    this.up.set(0, 1, 0).applyQuaternion(this.quat);
    const lv = body.linvel();
    this.v.set(lv.x, lv.y, lv.z);
    const av = body.angvel();
    this.omega.set(av.x, av.y, av.z);

    // ---- Altitude -------------------------------------------------------
    this.targetY += (input.ascend - input.descend) * CLIMB_RATE * dt;
    if (this.targetY > MAX_ALTITUDE) this.targetY = MAX_ALTITUDE;
    if (this.targetY < 0.5) this.targetY = 0.5;

    const errY = this.targetY - t.y;
    // Position -> desired climb rate, then velocity -> acceleration.
    const vDesired = THREE.MathUtils.clamp(KP_POS * errY, -MAX_CLIMB, MAX_CLIMB);
    let accelY = KP_VEL * (vDesired - this.v.y);
    accelY = THREE.MathUtils.clamp(accelY, -G * THRUST_DOWN_G, G * THRUST_UP_G);
    // Thrust can only push. A negative command means "let go" and gravity does
    // the rest, which is what makes a descent feel like falling rather than being
    // pulled down.
    const thrustAccel = Math.max(0, G + accelY);
    this.climbRate = this.v.y;
    this.force.x = 0;
    this.force.y = cfg.mass * thrustAccel;
    this.force.z = 0;
    body.addForce(this.force, true);

    // ---- Horizontal thrust ----------------------------------------------
    const fwdSpeed = this.v.dot(this.fwd);
    const latSpeed = this.v.dot(this.right);
    const drive = input.throttle > input.brake
      ? input.throttle * THRUST_ACCEL
      : -input.brake * REVERSE_ACCEL;

    // Thrust tapers as forward speed rises, so there is a terminal velocity
    // instead of runaway acceleration.
    const taper = 1 - THREE.MathUtils.clamp(Math.abs(fwdSpeed) / 62, 0, 1);
    this.force.x = this.fwd.x * drive * cfg.mass * taper;
    this.force.y = 0;
    this.force.z = this.fwd.z * drive * cfg.mass * taper;
    body.addForce(this.force, true);

    // Lateral damping: a car in the air does not drift sideways like a puck, it
    // weathervanes into the airflow. Kill sideways velocity with a force, not a
    // velocity write, so it still participates in collisions.
    const latKill = -latSpeed * cfg.mass * 3.2;
    this.force.x = this.right.x * latKill;
    this.force.y = 0;
    this.force.z = this.right.z * latKill;
    body.addForce(this.force, true);

    // Quadratic drag on all axes — this is what caps the top speed and makes
    // a dive feel heavier than level flight.
    // F = ½·ρ·Cd·A·v² with air at 1.2 kg/m³, Cd 0.34 and 2.4 m² of frontal area.
    const sp = this.v.length();
    if (sp > 0.01) {
      const dragMag = 0.5 * 1.2 * 0.34 * 2.4 * sp * sp;
      this.tmpV.copy(this.v).multiplyScalar(-dragMag / sp);
      this.force.x = this.tmpV.x;
      this.force.y = this.tmpV.y;
      this.force.z = this.tmpV.z;
      body.addForce(this.force, true);
    }

    // ---- Attitude --------------------------------------------------------
    // Yaw is driven by steering; the desired attitude also banks into the turn,
    // because a hovering vehicle that slides sideways without rolling looks wrong.
    this.yawTarget += input.steer * 1.5 * dt;
    const bank = THREE.MathUtils.clamp(-input.steer * 0.34 - latSpeed * 0.012, -0.42, 0.42);
    const pitch = THREE.MathUtils.clamp(-drive * 0.004, -0.10, 0.10);

    this.desired.setFromEuler(new THREE.Euler(pitch, this.yawTarget, bank, 'YXZ'));

    // Error quaternion: desired * current⁻¹, expressed as axis-angle.
    this.err.copy(this.desired).multiply(this.invQuat);
    if (this.err.w < 0) { this.err.x = -this.err.x; this.err.y = -this.err.y; this.err.z = -this.err.z; this.err.w = -this.err.w; }
    const angle = 2 * Math.acos(Math.min(1, Math.max(-1, this.err.w)));
    const sinHalf = Math.sqrt(Math.max(1e-9, 1 - this.err.w * this.err.w));
    if (sinHalf > 1e-4) this.axis.set(this.err.x / sinHalf, this.err.y / sinHalf, this.err.z / sinHalf);
    else this.axis.set(0, 0, 0);

    // Target angular velocity from the error, then an impulse of L = I·Δω.
    this.tmpV.copy(this.axis).multiplyScalar(Math.min(angle, 1.2) * OMEGA_A);
    this.tmpV.sub(this.omega).multiplyScalar(0.55);

    // Into body space, scale by the diagonal inertia, back to world.
    this.tmpL.copy(this.tmpV).applyQuaternion(this.invQuat);
    this.tmpL.set(this.tmpL.x * cfg.inertia.x, this.tmpL.y * cfg.inertia.y, this.tmpL.z * cfg.inertia.z);
    this.tmpL.applyQuaternion(this.quat);
    this.impulse.x = this.tmpL.x;
    this.impulse.y = this.tmpL.y;
    this.impulse.z = this.tmpL.z;
    body.applyTorqueImpulse(this.impulse, true);

    void cfg.halfWidth;
    void cfg.halfLength;
  }
}
