/**
 * Tyre marks.
 *
 * Every frame each rear (and, at high slip, front) wheel that is both on the
 * ground and sliding stamps one quad connecting its previous contact point to its
 * current one. Quads go into a fixed ring buffer that is uploaded to the GPU as a
 * single buffer — no allocation, no new geometry, no draw call growth, and one
 * draw for the whole trail.
 *
 * Fading is done entirely in the shader from a per-vertex birth time, so an
 * existing mark costs nothing to keep alive: the CPU never revisits it.
 */
import * as THREE from 'three';
import type { Vehicle } from '../physics/vehicle/Vehicle.ts';

/** Ring-buffer capacity in quads (each quad is one wheel-step). */
const MAX_QUADS = 1500;
/** Seconds a mark takes to fade out completely. */
const LIFE = 30;
/** Below this combined slip a wheel is gripping and lays no rubber. */
const MIN_SLIP = 0.13;
/** Half track width of a mark, in metres. */
const HALF_W = 0.155;

const VERT = /* glsl */`
precision highp float;
attribute float aBirth;
attribute float aStrength;
uniform float uTime;
uniform float uLife;
varying float vA;
void main() {
  float age = uTime - aBirth;
  float k = clamp(1.0 - age / uLife, 0.0, 1.0);
  // Older rubber is fainter, and the first fraction of a second fades in so a
  // new mark does not pop into existence.
  vA = k * k * aStrength * clamp(age * 12.0, 0.0, 1.0);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FRAG = /* glsl */`
precision highp float;
uniform vec3 uColor;
varying float vA;
void main() {
  if (vA <= 0.004) discard;
  gl_FragColor = vec4(uColor, vA);
}
`;

interface Track { x: number; y: number; z: number; on: boolean }

export class SkidMarks {
  readonly mesh: THREE.Mesh;
  private positions: Float32Array;
  private births: Float32Array;
  private strengths: Float32Array;
  private posAttr: THREE.BufferAttribute;
  private birthAttr: THREE.BufferAttribute;
  private strengthAttr: THREE.BufferAttribute;
  private material: THREE.ShaderMaterial;
  private head = 0;
  private dirty = false;
  private time = 0;
  private tracks: Track[] = [
    { x: 0, y: 0, z: 0, on: false },
    { x: 0, y: 0, z: 0, on: false },
    { x: 0, y: 0, z: 0, on: false },
    { x: 0, y: 0, z: 0, on: false },
  ];
  /** Segment direction scratch. */
  private dir = new THREE.Vector3();
  private side = new THREE.Vector3();
  private up = new THREE.Vector3(0, 1, 0);

  constructor(scene: THREE.Scene) {
    const verts = MAX_QUADS * 4;
    this.positions = new Float32Array(verts * 3);
    this.births = new Float32Array(verts).fill(-1e6);
    this.strengths = new Float32Array(verts);

    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.positions, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.birthAttr = new THREE.BufferAttribute(this.births, 1);
    this.birthAttr.setUsage(THREE.DynamicDrawUsage);
    this.strengthAttr = new THREE.BufferAttribute(this.strengths, 1);
    this.strengthAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('aBirth', this.birthAttr);
    geo.setAttribute('aStrength', this.strengthAttr);

    const index = new Uint32Array(MAX_QUADS * 6);
    for (let q = 0; q < MAX_QUADS; q++) {
      const b = q * 4;
      index[q * 6 + 0] = b;
      index[q * 6 + 1] = b + 1;
      index[q * 6 + 2] = b + 2;
      index[q * 6 + 3] = b;
      index[q * 6 + 4] = b + 2;
      index[q * 6 + 5] = b + 3;
    }
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    // A fixed huge bounding sphere: the trail follows the player, so culling it
    // per-frame would cost more than just always drawing one small mesh.
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);

    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        uTime: { value: 0 },
        uLife: { value: LIFE },
        uColor: { value: new THREE.Color(0.020, 0.020, 0.025) },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
      fog: false,
    });

    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    this.mesh.name = 'skidmarks';
    scene.add(this.mesh);
  }

  /**
   * Stamp new segments. `time` is a monotonic clock in seconds (the game's own
   * elapsed time), used for the fade so a paused game does not age the marks.
   */
  update(dt: number, time: number, vehicle: Vehicle): void {
    this.time = time;
    (this.material.uniforms.uTime!.value as number) = time;

    const wheels = vehicle.wheels;
    const moving = vehicle.telemetry.speedKmh > 2.5;
    for (let i = 0; i < wheels.length && i < this.tracks.length; i++) {
      const w = wheels[i]!;
      const t = this.tracks[i]!;
      const slip = Math.max(
        Math.abs(w.slipAngle),
        Math.abs(w.slipRatio) * 0.35,
        w.burnout * 1.4,
      );
      // Front wheels only leave rubber when they are genuinely scrubbing; the
      // rears are the ones that paint the road.
      const threshold = w.steered ? MIN_SLIP * 2.2 : MIN_SLIP;
      if (!w.contact || !moving || slip < threshold) {
        t.on = false;
        continue;
      }

      const p = w.contactPoint;
      if (!t.on) {
        t.x = p.x; t.y = p.y; t.z = p.z; t.on = true;
        continue;
      }
      const dx = p.x - t.x, dz = p.z - t.z;
      const len2 = dx * dx + dz * dz;
      // Ignore micro-steps (< 4 cm) and teleports (> 6 m in one frame).
      if (len2 < 0.0016) continue;
      if (len2 > 36) {
        t.x = p.x; t.y = p.y; t.z = p.z;
        continue;
      }

      this.dir.set(dx, 0, dz).normalize();
      this.side.crossVectors(this.dir, this.up).normalize().multiplyScalar(HALF_W);
      const strength = Math.min(1.0, 0.34 + slip * 0.9);
      this.emit(t.x, t.y, t.z, p.x, p.y, p.z, strength);
      t.x = p.x; t.y = p.y; t.z = p.z;
    }

    if (this.dirty) {
      this.posAttr.needsUpdate = true;
      this.birthAttr.needsUpdate = true;
      this.strengthAttr.needsUpdate = true;
      this.dirty = false;
    }
    void dt;
  }

  /** Write one quad between the previous and current contact points. */
  private emit(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    strength: number,
  ): void {
    const sx = this.side.x, sz = this.side.z;
    const y0 = ay + 0.028;
    const y1 = by + 0.028;
    const v = this.head * 12;
    const p = this.positions;

    // a = A - side, b = A + side, c = B + side, d = B - side  ->  front face is +Y.
    p[v + 0] = ax - sx; p[v + 1] = y0; p[v + 2] = az - sz;
    p[v + 3] = ax + sx; p[v + 4] = y0; p[v + 5] = az + sz;
    p[v + 6] = bx + sx; p[v + 7] = y1; p[v + 8] = bz + sz;
    p[v + 9] = bx - sx; p[v + 10] = y1; p[v + 11] = bz - sz;

    const vi = this.head * 4;
    const t = this.time;
    this.births[vi] = t; this.births[vi + 1] = t;
    this.births[vi + 2] = t; this.births[vi + 3] = t;
    this.strengths[vi] = strength; this.strengths[vi + 1] = strength;
    this.strengths[vi + 2] = strength; this.strengths[vi + 3] = strength;

    this.head = (this.head + 1) % MAX_QUADS;
    this.dirty = true;
  }

  /** Break the trail (on respawn / teleport) so it does not draw a long streak. */
  breakTrail(): void {
    for (const t of this.tracks) t.on = false;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.mesh.removeFromParent();
  }
}
