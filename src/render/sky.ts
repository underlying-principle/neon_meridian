/**
 * Night sky dome: gradient, city glow, stars, moon and drifting haze.
 * The same dome is baked into a PMREM environment map so clearcoat paint and wet
 * asphalt reflect the city's colour instead of flat grey.
 */
import * as THREE from 'three';

const VERT = /* glsl */`
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
}
`;

const FRAG = /* glsl */`
precision highp float;
varying vec3 vDir;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uGlowA;
uniform vec3 uGlowB;
uniform vec3 uMoonDir;
uniform float uTime;
uniform float uStars;
uniform float uCloud;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { v += a * vnoise(p); p *= 2.03; a *= 0.5; }
  return v;
}

void main() {
  vec3 d = normalize(vDir);
  float h = d.y;

  // Vertical gradient: warm haze at the horizon into deep indigo overhead.
  float t = smoothstep(-0.05, 1.0, h);
  vec3 col = mix(uHorizon, uZenith, t);

  // Two-lobed city glow sitting on the horizon.
  float az = atan(d.z, d.x);
  float lobeA = exp(-pow((az - 0.6) * 1.15, 2.0));
  float lobeB = exp(-pow((az + 2.2) * 1.4, 2.0));
  float glow = exp(-max(h, 0.0) * 9.0);
  col += uGlowA * glow * (0.35 + 0.65 * lobeA) * 1.25;
  col += uGlowB * glow * (0.3 + 0.7 * lobeB) * 1.05;

  // Thin haze banding above the skyline.
  float band = fbm(vec2(az * 2.2 + uTime * 0.004, h * 9.0));
  col += mix(uGlowA, uGlowB, band) * smoothstep(0.18, 0.0, h) * 0.10 * uCloud;

  // Stars.
  if (h > 0.02) {
    vec2 sp = vec2(az * 1.6, h * 2.4) * 90.0;
    vec2 cell = floor(sp);
    vec2 f = fract(sp) - 0.5;
    float rnd = hash21(cell);
    float star = smoothstep(0.14, 0.0, length(f)) * step(0.982, rnd);
    float tw = 0.65 + 0.35 * sin(uTime * 1.7 + rnd * 40.0);
    col += vec3(0.85, 0.9, 1.0) * star * tw * uStars * smoothstep(0.02, 0.35, h);
  }

  // Moon: small disc with a soft halo.
  float md = dot(d, normalize(uMoonDir));
  float disc = smoothstep(0.99965, 0.99985, md);
  float halo = pow(max(md, 0.0), 220.0);
  col += vec3(0.95, 0.97, 1.0) * disc * 2.2;
  col += vec3(0.55, 0.65, 1.0) * halo * 0.35;

  // Clouds lit from below by the city.
  if (uCloud > 0.01) {
    float c = fbm(vec2(az * 2.6, h * 7.0) + vec2(uTime * 0.008, 0.0));
    c = smoothstep(0.52, 0.92, c) * smoothstep(0.55, 0.05, h);
    col += vec3(0.26, 0.15, 0.32) * c * uCloud * 1.25;
  }

  // Dither to kill banding in the gradient.
  float dither = (hash21(gl_FragCoord.xy) - 0.5) / 255.0;
  gl_FragColor = vec4(max(col + dither, 0.0), 1.0);
}
`;

export interface Sky {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  setWeather(rain: number, fog: number): void;
  update(dt: number, camera: THREE.Camera): void;
}

export function createSky(): Sky {
  const uniforms = {
    uZenith: { value: new THREE.Color(0x05060f) },
    uHorizon: { value: new THREE.Color(0x191b33) },
    uGlowA: { value: new THREE.Color(0x7a2566) },
    uGlowB: { value: new THREE.Color(0x14506a) },
    uMoonDir: { value: new THREE.Vector3(0.35, 0.28, -0.9).normalize() },
    uTime: { value: 0 },
    uStars: { value: 0.9 },
    uCloud: { value: 0.6 },
  };
  const material = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), material);
  mesh.scale.setScalar(1000);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1000;
  mesh.name = 'sky';

  return {
    mesh,
    material,
    setWeather(rain: number, fog: number) {
      // Rain flattens the gradient and kills the stars; fog lifts the horizon.
      uniforms.uStars.value = 0.9 * (1 - rain * 0.95);
      uniforms.uCloud.value = 0.55 + rain * 0.85;
      uniforms.uHorizon.value.setRGB(
        0.09 + rain * 0.04,
        0.10 + rain * 0.03,
        0.18 + rain * 0.02,
      );
      uniforms.uZenith.value.setRGB(0.016 + fog * 0.01, 0.016, 0.045);
    },
    update(dt: number, camera: THREE.Camera) {
      uniforms.uTime.value += dt;
      mesh.position.copy(camera.position);
    },
  };
}

/** Bake the sky (plus a dim ground disc) into an environment map for PBR. */
export function createEnvironment(renderer: THREE.WebGLRenderer, sky: Sky): THREE.Texture {
  const scene = new THREE.Scene();
  const dome = new THREE.Mesh(sky.mesh.geometry, sky.material.clone());
  dome.scale.setScalar(50);
  scene.add(dome);

  // A dark reflective "street" so the lower hemisphere is not pure black.
  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(60, 32),
    new THREE.MeshBasicMaterial({ color: 0x0a0b10, side: THREE.DoubleSide }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -2;
  scene.add(ground);

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const rt = pmrem.fromScene(scene, 0.02, 0.1, 200);
  pmrem.dispose();
  dome.geometry.dispose();
  (dome.material as THREE.Material).dispose();
  ground.geometry.dispose();
  (ground.material as THREE.Material).dispose();
  return rt.texture;
}

/**
 * A second environment probe, baked from a "neon box" rather than the sky.
 *
 * The sky PMREM is almost black, so car paint reflects nothing and reads as flat
 * plastic. This box surrounds the probe origin with coloured panels approximating
 * a street canyon at night — magenta and cyan signage, warm shopfronts, a dim
 * band of sky — so clearcoat picks up plausible city light. It is baked once.
 */
export function createNeonEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const scene = new THREE.Scene();
  const panel = (
    w: number, h: number, color: number, intensity: number,
    x: number, y: number, z: number, rx: number, ry: number,
  ) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity) }),
    );
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, 0);
    scene.add(m);
  };

  // Dark base so the lower hemisphere is not pure black.
  const base = new THREE.Mesh(
    new THREE.SphereGeometry(40, 16, 8),
    new THREE.MeshBasicMaterial({ color: 0x05060c, side: THREE.BackSide }),
  );
  scene.add(base);

  // Side walls of the canyon: alternating neon signage.
  const signs = [0xff2fbe, 0x22e6ff, 0xffb020, 0x8a5cff, 0xff3355, 0x2bffa8];
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    const r = 14;
    panel(6, 3.4, signs[i % signs.length]!, 1.6,
      Math.cos(a) * r, 1.4 + (i % 3) * 2.2, Math.sin(a) * r,
      0, -a + Math.PI / 2);
  }
  // Warm shopfront band at eye level, all the way round.
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + 0.3;
    panel(7, 1.5, 0xffb066, 0.9, Math.cos(a) * 12, 0.2, Math.sin(a) * 12, 0, -a + Math.PI / 2);
  }
  // Sky strip overhead, faintly lit by the city below.
  panel(60, 60, 0x2a2350, 0.35, 0, 26, 0, Math.PI / 2, 0);

  // Studio strips. A clearcoat needs a *shaped* source to produce the long
  // highlight that runs down a car's flank — without them the paint only ever
  // picks up a uniform wash and reads as flat plastic. These are narrow, bright
  // and high, which is what a street lamp above a wet road actually looks like
  // from the car's point of view.
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    // Narrow and moderate, not wide and blinding: at intensity 6 with a 1.1 m
    // width the strip mirrored straight off the bonnet as a solid white plate.
    panel(0.55, 9, 0xdfe9ff, 2.6,
      Math.cos(a) * 9, 8, Math.sin(a) * 9, 0.30, -a + Math.PI / 2);
  }
  // Two long horizontal kickers low on the flanks: these draw the shoulder line.
  for (const sgn of [-1, 1]) {
    panel(16, 0.40, 0x9fc4ff, 1.7, sgn * 8, 1.9, 0, 0, sgn > 0 ? -Math.PI / 2 : Math.PI / 2);
  }

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const rt = pmrem.fromScene(scene, 0.04, 0.1, 120);
  pmrem.dispose();
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); }
  });
  return rt.texture;
}
