/**
 * Chase camera. Follows the car's *travel* direction (not just its nose) so a
 * drift is readable, adds a small lateral lead into the corner, pulls back with
 * speed, and never allocates in the update path.
 */
import * as THREE from 'three';

/** Shared scratch matrix for the first-person look-at. */
const MAT = new THREE.Matrix4();

export interface CameraCollision {
  /** Distance from `from` toward `to` before something solid; Infinity if clear. */
  (from: THREE.Vector3, to: THREE.Vector3): number;
}

export class ChaseCamera {
  private target = new THREE.Vector3();
  private desired = new THREE.Vector3();
  private lookAt = new THREE.Vector3();
  private fwd = new THREE.Vector3();
  private velDir = new THREE.Vector3();
  private up = new THREE.Vector3(0, 1, 0);
  private quat = new THREE.Quaternion();
  private smoothedLook = new THREE.Vector3();
  private shake = 0;
  private shakeOffset = new THREE.Vector3();

  // First-person scratch.
  private fpEye = new THREE.Vector3();
  private fpLook = new THREE.Vector3();
  private fpQuat = new THREE.Quaternion();
  private fpSmooth = new THREE.Quaternion();
  private fpInit = false;

  followDist = 7.3;
  followHeight = 2.05;
  lookAhead = 7.2;
  baseFov = 67;
  collision: CameraCollision | null = null;
  /** 0 = menu orbit, 1 = driving. */
  blend = 1;
  private orbitAngle = 0;

  constructor(private camera: THREE.PerspectiveCamera) {}

  /**
   * First-person view. `eye` is the camera origin in the car's own space
   * (x right, y up, -z forward) measured from the rigid-body origin, and
   * `lookHeight` is how far below the eye the horizon sits (a little negative
   * pitch keeps the road in frame instead of the skyline).
   *
   * The position is driven straight off the interpolated car pose — no smoothing,
   * because any lag between the car and the driver's head reads as nausea — while
   * the ORIENTATION is critically damped so a wheel catching a kerb does not snap
   * the view.
   */
  updateFirstPerson(
    carPos: THREE.Vector3, carQuat: THREE.Quaternion,
    eye: THREE.Vector3, speedKmh: number, dt: number, shake = 0,
  ): void {
    this.fpEye.copy(eye).applyQuaternion(carQuat).add(carPos);
    this.camera.position.copy(this.fpEye);

    // Aim 30 m down the car's own axis, tilted slightly toward the road.
    const speedN = THREE.MathUtils.clamp(speedKmh / 240, 0, 1);
    this.fpLook.set(0, -0.045 - speedN * 0.02, -30).applyQuaternion(carQuat).add(this.fpEye);

    this.fpQuat.setFromRotationMatrix(
      MAT.lookAt(this.fpEye, this.fpLook, this.up),
    );
    if (!this.fpInit) { this.fpSmooth.copy(this.fpQuat); this.fpInit = true; }
    // 26/s is tight enough to feel locked to the car but kills kerb jitter.
    this.fpSmooth.slerp(this.fpQuat, 1 - Math.exp(-26 * dt));
    this.camera.quaternion.copy(this.fpSmooth);

    // Road/engine vibration, scaled by speed. Tiny — this is a cockpit, not a rally car.
    if (shake > 0) this.shake = Math.max(this.shake, shake);
    this.shake = Math.max(0, this.shake - dt * 2.6);
    const vib = (0.0007 + speedN * 0.0016) + this.shake * this.shake * 0.010;
    if (vib > 0.0002) {
      this.camera.rotateX((Math.random() - 0.5) * vib);
      this.camera.rotateY((Math.random() - 0.5) * vib);
    }

    // Wider lens than the chase cam: it sells speed and shows both kerbs.
    const fovTarget = 74 + speedN * 12;
    this.camera.fov += (fovTarget - this.camera.fov) * Math.min(1, 5 * dt);
    this.camera.updateProjectionMatrix();
    this.blend = 1;
  }

  /** Reset the first-person orientation so a view switch does not interpolate. */
  resetFirstPerson(): void { this.fpInit = false; }

  update(
    carPos: THREE.Vector3, carQuat: THREE.Quaternion, velocity: THREE.Vector3,
    speedKmh: number, dt: number, driving = true,
  ): void {
    this.quat.copy(carQuat);
    this.fwd.set(0, 0, -1).applyQuaternion(this.quat);

    const speedN = THREE.MathUtils.clamp(speedKmh / 220, 0, 1);
    const speed = velocity.length();

    // Travel direction: at speed the camera sits behind where the car is GOING.
    if (speed > 3) {
      this.velDir.copy(velocity).setY(0).normalize();
      const t = THREE.MathUtils.clamp((speed - 3) / 14, 0, 0.75);
      this.fwd.lerp(this.velDir, t).normalize();
    }

    const dist = this.followDist + speedN * 2.6;
    const height = this.followHeight + speedN * 0.55;
    const ahead = this.lookAhead + speedN * 4.5;

    this.target.copy(carPos).addScaledVector(this.fwd, ahead);
    this.desired.copy(carPos)
      .addScaledVector(this.fwd, -dist)
      .addScaledVector(this.up, height);

    if (this.collision) {
      const d = this.collision(carPos, this.desired);
      if (d < dist) {
        this.desired.copy(carPos).addScaledVector(this.fwd, -Math.max(2.6, d - 0.35))
          .addScaledVector(this.up, height * (0.75 + 0.25 * (d / dist)));
      }
    }

    // Critically damped follow: position lags, aim leads.
    const posT = 1 - Math.exp(-9.5 * dt);
    const aimT = 1 - Math.exp(-13 * dt);
    this.camera.position.lerp(this.desired, posT);
    this.smoothedLook.lerp(this.target, aimT);

    // Impact shake.
    this.shake = Math.max(0, this.shake - dt * 2.6);
    if (this.shake > 0.001) {
      const s = this.shake * this.shake * 0.32;
      this.shakeOffset.set(
        (Math.random() - 0.5) * s,
        (Math.random() - 0.5) * s,
        (Math.random() - 0.5) * s,
      );
      this.camera.position.add(this.shakeOffset);
    }

    this.lookAt.copy(this.smoothedLook);
    this.camera.lookAt(this.lookAt);
    this.camera.rotateZ(-this.bankAngle(speedKmh, dt));

    const fovTarget = this.baseFov + speedN * 16;
    this.camera.fov += (fovTarget - this.camera.fov) * Math.min(1, 4 * dt);
    this.camera.updateProjectionMatrix();
    this.blend = driving ? 1 : 0;
  }

  /**
   * Title-screen camera.
   *
   * Not a full orbit: a full circle drives the camera through the buildings, and
   * a procedural city has no interiors, so half the loop reads as flat panels.
   * This is a slow ±25° arc from behind and above the car, always aimed down the
   * avenue, which keeps the street canyon and the skyline in frame behind the
   * logo at every moment.
   */
  updateOrbit(center: THREE.Vector3, dt: number, radius = 20, height = 7.5): void {
    this.orbitAngle += dt * 0.055;
    const a = Math.sin(this.orbitAngle) * 0.44;
    this.desired.set(
      center.x + Math.sin(a) * radius,
      center.y + height,
      center.z + Math.cos(a) * radius,
    );
    this.camera.position.lerp(this.desired, 1 - Math.exp(-2.2 * dt));
    // Aim at the road well ahead of the car, not at the car: the vista is the point.
    this.lookAt.set(center.x - Math.sin(a) * radius * 0.28, center.y + height * 0.30, center.z - radius * 0.55);
    this.camera.lookAt(this.lookAt);
    const fovTarget = 54;
    this.camera.fov += (fovTarget - this.camera.fov) * Math.min(1, 2 * dt);
    this.camera.updateProjectionMatrix();
  }

  private bankAngle(speedKmh: number, dt: number): number {
    // Tiny roll into corners from the lateral G felt by the camera target.
    const target = THREE.MathUtils.clamp((this.camera.position.x - this.target.x) * 0.0008, -0.02, 0.02);
    return target * Math.min(1, speedKmh / 120) * dt * 8;
  }

  addShake(amount: number): void {
    this.shake = Math.min(1.4, this.shake + amount);
  }

  getPosition(): THREE.Vector3 {
    return this.camera.position;
  }

  reset(carPos: THREE.Vector3, carQuat: THREE.Quaternion): void {
    this.quat.copy(carQuat);
    this.fwd.set(0, 0, -1).applyQuaternion(this.quat);
    this.camera.position.copy(carPos).addScaledVector(this.fwd, -this.followDist);
    this.camera.position.y += this.followHeight;
    this.smoothedLook.copy(carPos);
  }
}
