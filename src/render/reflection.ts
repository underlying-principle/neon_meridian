/**
 * Wet street reflections.
 *
 * A low-resolution planar mirror pass renders only the "reflectable" layer
 * (neon, windows, signage, car lights) into a 512x256 target. A puddle-masked
 * additive overlay then samples it projectively with a vertical smear, which is
 * what makes the asphalt read as wet without a full SSR cost.
 */
import * as THREE from 'three';
import { MeshBuilder } from '../world/builder.ts';
import { terrainY, TERRAIN_EXTENT } from '../world/terrain.ts';

export const REFLECT_LAYER = 2;

const VERT = /* glsl */`
precision highp float;
uniform mat4 uTexMatrix;
varying vec4 vProj;
varying vec3 vWorld;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  vProj = uTexMatrix * wp;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const FRAG = /* glsl */`
precision highp float;
uniform sampler2D tReflect;
uniform sampler2D tMask;
uniform sampler2D tNoise;
uniform vec3 uCamPos;
uniform vec3 uFogColor;
uniform float uTime;
uniform float uIntensity;
uniform float uWetness;
varying vec4 vProj;
varying vec3 vWorld;

void main() {
  vec2 uv = vProj.xy / max(vProj.w, 0.0001);

  // Ripple distortion from a slow noise field.
  float n1 = texture2D(tNoise, vWorld.xz * 0.045 + vec2(uTime * 0.012, 0.0)).r;
  float n2 = texture2D(tNoise, vWorld.xz * 0.11 - vec2(0.0, uTime * 0.018)).r;
  float n3 = texture2D(tNoise, vWorld.xz * 0.29).r;
  vec2 warp = vec2(n1, n2) - 0.5;
  uv += warp * 0.0055;

  // Vertical smear: four taps stacked along V, like a wet-road streak.
  vec3 refl = texture2D(tReflect, uv).rgb * 0.40;
  refl += texture2D(tReflect, uv + vec2(0.0, 0.0034)).rgb * 0.24;
  refl += texture2D(tReflect, uv + vec2(0.0, 0.0076)).rgb * 0.18;
  refl += texture2D(tReflect, uv + vec2(0.0, 0.0130)).rgb * 0.11;
  refl += texture2D(tReflect, uv + vec2(0.0, 0.0196)).rgb * 0.07;

  // Puddles: broad blobs plus a fine damp sheen.
  float m = texture2D(tMask, vWorld.xz * 0.0055).r;
  float m2 = texture2D(tMask, vWorld.xz * 0.021 + 0.37).r;
  float mask = smoothstep(0.12, 0.52, m * 0.75 + m2 * 0.45);
  // Even the "dry" tarmac is damp at night, so keep a floor rather than letting
  // the reflection switch off completely between puddles.
  mask = clamp(mask * 0.80 + 0.13, 0.0, 1.0) * uWetness;
  // Fine grain break-up stops the surface reading as a flawless mirror.
  mask *= 0.72 + 0.28 * n3;

  // Distance fade so the mirror never fights the fog.
  float d = length(vWorld - uCamPos);
  float fade = exp(-d * 0.0038);
  fade *= smoothstep(1.0, 8.0, d);

  // Grazing angles reflect more.
  vec3 viewDir = normalize(uCamPos - vWorld);
  float fres = pow(1.0 - clamp(viewDir.y, 0.0, 1.0), 2.0);
  // The base term is low on purpose: additive blending over a road that already
  // carries a specular lobe doubles the energy. Fresnel does the work at grazing
  // angles, which is where a wet street actually goes mirror-like.
  float amount = mask * (0.16 + 0.72 * fres) * fade * uIntensity;

  vec3 col = refl * amount * 1.9;
  gl_FragColor = vec4(col, clamp(amount, 0.0, 1.0));
}
`;

export class WetGround {
  readonly mesh: THREE.Mesh;
  private material: THREE.ShaderMaterial;
  private rt: THREE.WebGLRenderTarget;
  private virtualCam = new THREE.PerspectiveCamera();
  private texMatrix = new THREE.Matrix4();
  private bias = new THREE.Matrix4().set(
    0.5, 0, 0, 0.5,
    0, 0.5, 0, 0.5,
    0, 0, 0.5, 0.5,
    0, 0, 0, 1,
  );
  private view = new THREE.Vector3();
  private target = new THREE.Vector3();
  private lookAt = new THREE.Vector3();
  private rot = new THREE.Matrix4();
  private frame = 0;
  /** Render the mirror every N frames (1 = every frame). */
  everyNFrames = 1;
  enabled = true;

  constructor(
    private renderer: THREE.WebGLRenderer,
    maskTex: THREE.Texture,
    noiseTex: THREE.Texture,
    private scene: THREE.Scene,
  ) {
    const w = Math.min(640, Math.floor(window.innerWidth * 0.5));
    const h = Math.min(360, Math.floor(window.innerHeight * 0.5));
    this.rt = new THREE.WebGLRenderTarget(Math.max(256, w), Math.max(144, h), {
      type: THREE.HalfFloatType,
      depthBuffer: true,
      stencilBuffer: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    this.rt.texture.generateMipmaps = false;

    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        tReflect: { value: this.rt.texture },
        tMask: { value: maskTex },
        tNoise: { value: noiseTex },
        uTexMatrix: { value: this.texMatrix },
        uCamPos: { value: new THREE.Vector3() },
        uFogColor: { value: new THREE.Color(0x0b0d18) },
        uTime: { value: 0 },
        uIntensity: { value: 0.95 },
        uWetness: { value: 1.0 },
      },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
      fog: false,
    });

    // The overlay is draped over the terrain rather than being a flat plate: a
    // single plane spanning the city would sink into the Old Town hill and float
    // over the dock ramp. Coarse cells are enough because the shader's smear and
    // puddle mask hide any sub-decimetre error.
    const geo = new THREE.BufferGeometry();
    {
      const b = new MeshBuilder();
      const size = TERRAIN_EXTENT * 2;
      b.terrainQuad(0, 0, size, size, 0.05, terrainY, { cell: 12, uv: 'unit' });
      const built = b.build();
      geo.setAttribute('position', built.getAttribute('position'));
      geo.setAttribute('normal', built.getAttribute('normal'));
      geo.setAttribute('uv', built.getAttribute('uv'));
      geo.setIndex(built.getIndex());
      built.dispose();
    }
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.name = 'wet-overlay';
    scene.add(this.mesh);
  }

  setWeather(wetness: number, intensity: number): void {
    this.material.uniforms.uWetness!.value = wetness;
    this.material.uniforms.uIntensity!.value = intensity;
  }

  setFogColor(c: THREE.Color): void {
    (this.material.uniforms.uFogColor!.value as THREE.Color).copy(c);
  }

  setResolution(width: number, height: number): void {
    this.rt.setSize(Math.max(256, Math.floor(width * 0.5)), Math.max(144, Math.floor(height * 0.5)));
  }

  update(dt: number, camera: THREE.PerspectiveCamera): void {
    this.material.uniforms.uTime!.value += dt;
    (this.material.uniforms.uCamPos!.value as THREE.Vector3).copy(camera.position);

    if (!this.enabled) return;
    this.frame++;
    if (this.frame % this.everyNFrames !== 0) return;

    // ---- Mirror camera ---------------------------------------------------
    // The mirror plane is the ground under the camera, not y = 0: the city has
    // grades, and reflecting about a plane five metres below the car makes every
    // neon sign appear to hang off the road.
    const camPos = camera.position;
    const planeY = terrainY(camPos.x, camPos.z);
    this.view.set(camPos.x, planeY * 2 - camPos.y, camPos.z);
    this.rot.extractRotation(camera.matrixWorld);
    this.lookAt.set(0, 0, -1).applyMatrix4(this.rot).add(camPos);
    this.target.set(this.lookAt.x, planeY * 2 - this.lookAt.y, this.lookAt.z);

    this.virtualCam.position.copy(this.view);
    this.virtualCam.up.set(0, 1, 0).applyMatrix4(this.rot);
    this.virtualCam.up.y *= -1;
    this.virtualCam.lookAt(this.target);
    this.virtualCam.near = camera.near;
    this.virtualCam.far = camera.far;
    this.virtualCam.fov = camera.fov;
    this.virtualCam.aspect = camera.aspect;
    this.virtualCam.updateProjectionMatrix();
    this.virtualCam.updateMatrixWorld(true);
    this.virtualCam.layers.set(REFLECT_LAYER);

    this.texMatrix.copy(this.bias)
      .multiply(this.virtualCam.projectionMatrix)
      .multiply(this.virtualCam.matrixWorldInverse);

    // ---- Render ----------------------------------------------------------
    const prevTarget = this.renderer.getRenderTarget();
    const prevXr = this.renderer.xr.enabled;
    this.renderer.xr.enabled = false;
    this.mesh.visible = false;
    this.renderer.setRenderTarget(this.rt);
    this.renderer.clear(true, true, false);
    this.renderer.render(this.scene, this.virtualCam);
    this.renderer.setRenderTarget(prevTarget);
    this.renderer.xr.enabled = prevXr;
    this.mesh.visible = true;
  }

  dispose(): void {
    this.rt.dispose();
    this.material.dispose();
    this.mesh.geometry.dispose();
    this.scene.remove(this.mesh);
  }
}
