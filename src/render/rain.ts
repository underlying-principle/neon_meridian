/**
 * Rain — GPU-driven streaks that wrap around the camera. No CPU per-frame work,
 * no allocations, one draw call.
 */
import * as THREE from 'three';

const COUNT = 5200;

const VERT = /* glsl */`
precision highp float;
attribute vec3 aOffset;
attribute float aSpeed;
attribute float aLen;
uniform float uTime;
uniform vec3 uCam;
uniform vec3 uBox;
uniform float uIntensity;
varying float vFade;

void main() {
  vec3 p = aOffset;
  p.y -= uTime * aSpeed;
  p.x += uTime * 2.4;
  p.z += uTime * 0.6;
  // Wrap into a box that follows the camera.
  vec3 rel = mod(p - uCam + uBox * 0.5, uBox) - uBox * 0.5;
  vec3 world = uCam + rel;

  vec4 mv = modelViewMatrix * vec4(world, 1.0);
  // Screen-aligned streak: offset in view space.
  mv.xy += vec2(position.x * 0.018, position.y * aLen);
  gl_Position = projectionMatrix * mv;

  float dist = length(rel);
  vFade = smoothstep(34.0, 6.0, dist) * uIntensity;
}
`;

const FRAG = /* glsl */`
precision highp float;
varying float vFade;
uniform vec3 uColor;
void main() {
  if (vFade <= 0.001) discard;
  gl_FragColor = vec4(uColor, vFade * 0.42);
}
`;

export class Rain {
  readonly mesh: THREE.Mesh;
  private material: THREE.ShaderMaterial;
  private geo: THREE.InstancedBufferGeometry;

  constructor(scene: THREE.Scene) {
    const base = new THREE.PlaneGeometry(1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = base.index;
    geo.setAttribute('position', base.getAttribute('position'));
    geo.setAttribute('uv', base.getAttribute('uv'));

    const offsets = new Float32Array(COUNT * 3);
    const speeds = new Float32Array(COUNT);
    const lens = new Float32Array(COUNT);
    for (let i = 0; i < COUNT; i++) {
      offsets[i * 3] = (Math.random() - 0.5) * 64;
      offsets[i * 3 + 1] = Math.random() * 26;
      offsets[i * 3 + 2] = (Math.random() - 0.5) * 64;
      speeds[i] = 14 + Math.random() * 12;
      lens[i] = 0.35 + Math.random() * 0.85;
    }
    geo.setAttribute('aOffset', new THREE.InstancedBufferAttribute(offsets, 3));
    geo.setAttribute('aSpeed', new THREE.InstancedBufferAttribute(speeds, 1));
    geo.setAttribute('aLen', new THREE.InstancedBufferAttribute(lens, 1));
    geo.instanceCount = COUNT;
    this.geo = geo;

    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        uTime: { value: 0 },
        uCam: { value: new THREE.Vector3() },
        uBox: { value: new THREE.Vector3(64, 26, 64) },
        uIntensity: { value: 1 },
        uColor: { value: new THREE.Color(0xbcd4ff) },
      },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
      fog: false,
    });

    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    this.mesh.name = 'rain';
    scene.add(this.mesh);
  }

  setIntensity(v: number): void {
    this.material.uniforms.uIntensity!.value = v;
    this.mesh.visible = v > 0.01;
  }

  update(dt: number, camera: THREE.Camera): void {
    this.material.uniforms.uTime!.value += dt;
    (this.material.uniforms.uCam!.value as THREE.Vector3).copy(camera.position);
  }

  dispose(): void {
    this.geo.dispose();
    this.material.dispose();
    this.mesh.removeFromParent();
  }
}
