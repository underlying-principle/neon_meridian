/**
 * NEON MERIDIAN — sky.
 *
 * The procedural night sky (gradient, city glow, clouds, stars, moon and a
 * hazy far skyline that hides the edge of the map) is rendered ONCE into a
 * cubemap. That cubemap is then:
 *   - drawn as the background, last and depth-tested, so only sky pixels that
 *     survived the city are shaded (the old full-screen fbm dome was the most
 *     expensive thing in the frame for what it showed);
 *   - prefiltered into `scene.environment`, so every PBR surface is lit by this
 *     city's own sky instead of an unrelated photo of another city.
 *
 * Weather re-bakes the cube; the only per-frame work is one cube tap plus two
 * noise taps for drifting cloud wisps.
 */
import * as THREE from 'three';

const VERT = /* glsl */`
  varying vec3 vDir;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vDir = wp.xyz - cameraPosition;
    gl_Position = projectionMatrix * viewMatrix * wp;
    // Sit exactly on the far plane: drawn last, it only fills pixels nothing else wrote.
    gl_Position.z = gl_Position.w;
  }
`;

const DISPLAY_FRAG = /* glsl */`
  precision highp float;
  varying vec3 vDir;
  uniform samplerCube tSky;
  uniform float uTime;
  uniform float uCloud;
  uniform vec3 uCloudCol;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
               mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);
  }

  void main() {
    vec3 d = normalize(vDir);
    vec3 col = textureCube(tSky, d).rgb;

    // Slow wisps drifting through the baked cloud deck keep the sky alive.
    float h = max(d.y, 0.0);
    float az = atan(d.z, d.x);
    float c = vnoise(vec2(az * 3.0 + uTime * 0.010, h * 9.0 - uTime * 0.004));
    c += 0.5 * vnoise(vec2(az * 7.0 - uTime * 0.016, h * 17.0 + uTime * 0.006));
    c = smoothstep(0.62, 1.05, c) * smoothstep(0.55, 0.07, h);
    col += uCloudCol * c * uCloud;

    gl_FragColor = vec4(col, 1.0);
  }
`;

const BAKE_FRAG = /* glsl */`
  precision highp float;
  varying vec3 vDir;
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform vec3 uGlowA;
  uniform vec3 uGlowB;
  uniform vec3 uCloudCol;
  uniform vec3 uMoonDir;
  uniform float uStars;
  uniform float uCloud;
  uniform float uHaze;
  uniform vec3 uFloor;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float hash11(float p) {
    p = fract(p * 0.1031);
    p *= p + 33.33;
    p *= p + p;
    return fract(p);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
               mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float fbm(vec2 p) {
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 5; i++) { v += a * vnoise(p); p *= 2.03; a *= 0.5; }
    return v;
  }

  // One ring of far towers keyed by azimuth. Returns 1 inside a tower.
  // h is the tower's top height, id its per-building random, and across its
  // local position from one edge (0) to the other (1).
  float towers(vec3 d, float cells, float seed, out float h, out float id, out float across) {
    float u = atan(d.z, d.x) * cells + seed;
    float ci = floor(u);
    id = hash11(ci);
    // Heights come in clusters along the horizon and part of the ring is left
    // empty: an unbroken row of equal bars reads as a fence, not as a city.
    float cluster = 0.4 + 0.6 * vnoise(vec2(atan(d.z, d.x) * 2.6 + seed, seed * 0.37));
    h = (0.008 + 0.062 * pow(id, 2.4)) * cluster;
    float w = 0.26 + 0.46 * hash11(ci + 17.1);
    float f = fract(u);
    across = clamp((f - (0.5 - w * 0.5)) / max(w, 1e-3), 0.0, 1.0);
    // The crown of most towers steps in, so the ring is not a row of slabs.
    float shoulder = h * (0.66 + 0.22 * hash11(ci + 5.3));
    float wid = d.y < shoulder ? w : w * (0.42 + 0.3 * hash11(ci + 9.1));
    float inside = step(0.3, hash11(ci + 3.7)) * step(abs(f - 0.5), wid * 0.5);
    return inside * step(d.y, h);
  }

  void main() {
    vec3 d = normalize(vDir);
    float h = d.y;

    // Base gradient: warm city haze at the horizon into deep indigo overhead.
    float t = smoothstep(-0.06, 1.0, h);
    // Light pollution: the sky is never black over a city. This floor is also what
    // gives every PBR surface its ambient term and its specular sky reflection.
    vec3 col = max(mix(uHorizon, uZenith, t), uFloor);

    // City glow: three lobes on the horizon, the brightest over the core.
    float az = atan(d.z, d.x);
    float lobeA = exp(-pow((az - 0.6) * 1.15, 2.0));
    float lobeB = exp(-pow((az + 2.2) * 1.4, 2.0));
    float lobeC = exp(-pow((az + 0.9) * 2.2, 2.0));
    float glow = exp(-max(h, 0.0) * 11.0);
    col += uGlowA * glow * (0.30 + 0.70 * lobeA) * 1.35;
    col += uGlowB * glow * (0.26 + 0.74 * lobeB) * 1.15;
    col += uGlowB * glow * lobeC * 0.55;

    // Far skyline, two rings deep. It is a silhouette: no window speckle,
    // because at the cube's resolution it aliases into streaks. Each tower is
    // lit from below by the city and shaded across its width, so it reads as a
    // mass with a lit side, and the taller ones carry a neon crown band.
    float h1, id1, x1, h2, id2, x2;
    float farT = towers(d, 61.0, 31.0, h2, id2, x2);
    float nearT = towers(d, 34.0, 0.0, h1, id1, x1);
    {
      vec3 haze = uHorizon * 1.7;
      vec3 farCol = mix(haze, uZenith * 2.0 + uHorizon * 0.9, 0.45 * x2);
      col = mix(col, mix(haze, farCol, 0.5), farT * 0.80);
      // The near ring is a silhouette against its own glow: darker than the
      // haze, with one side catching the light.
      vec3 nearCol = mix(haze * 0.42, uZenith * 2.2, smoothstep(0.0, max(h1, 1e-3), d.y) * 0.8);
      nearCol *= 0.72 + 0.56 * x1;
      float crown = step(0.62, id1) * step(h1 - 0.0045, d.y);
      vec3 crownCol = mix(vec3(0.35, 1.6, 2.2), vec3(2.2, 0.5, 1.9), step(0.5, hash11(floor(id1 * 97.0))));
      nearCol += crownCol * crown * 0.8;
      col = mix(col, mix(haze, nearCol, 0.72), nearT * 0.92);
    }

    // Cloud deck lit from below by the city, with a thin haze band above the skyline.
    float band = fbm(vec2(az * 2.2, h * 9.0));
    col += mix(uGlowA, uGlowB, band) * smoothstep(0.16, 0.0, h) * 0.12 * uHaze;
    float c = fbm(vec2(az * 2.6, h * 7.0) + 4.7);
    c = smoothstep(0.50, 0.92, c) * smoothstep(0.62, 0.05, h);
    col += uCloudCol * c * uCloud;

    // Stars, thinned by cloud and by the glow near the horizon.
    if (h > 0.02) {
      vec2 sp = vec2(az * 1.6, h * 2.4) * 90.0;
      vec2 f = fract(sp) - 0.5;
      float star = smoothstep(0.16, 0.0, length(f)) * step(0.982, hash21(floor(sp)));
      col += vec3(0.85, 0.9, 1.0) * star * uStars * smoothstep(0.02, 0.35, h) * (1.0 - c * 0.9);
    }

    // Moon: a small disc with a soft halo.
    float md = dot(d, normalize(uMoonDir));
    col += vec3(0.95, 0.97, 1.0) * smoothstep(0.99965, 0.99985, md) * 2.2;
    col += vec3(0.55, 0.65, 1.0) * pow(max(md, 0.0), 220.0) * 0.35;

    col += (hash21(gl_FragCoord.xy) - 0.5) / 255.0;
    gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
  }
`;

const BAKE_VERT = /* glsl */`
  varying vec3 vDir;
  void main() {
    vDir = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export interface Sky {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  /** Prefiltered radiance of the baked sky, for `scene.environment`. */
  env: THREE.Texture;
  setWeather(rain: number, fog: number): void;
  update(dt: number, camera: THREE.Camera): void;
  dispose(): void;
  /** Look-development hook: the bake uniforms and a manual re-bake. */
  probe: { uniforms: Record<string, THREE.IUniform>; rebake(): void };
}

export function createSky(renderer: THREE.WebGLRenderer): Sky {
  const CUBE = 512;
  const bakeUniforms = {
    uZenith: { value: new THREE.Color(0x04050d) },
    uHorizon: { value: new THREE.Color(0x1a1030) },
    uGlowA: { value: new THREE.Color(0xd42a86) },
    uGlowB: { value: new THREE.Color(0x1f8fae) },
    uCloudCol: { value: new THREE.Color(0x3a1638) },
    uMoonDir: { value: new THREE.Vector3(0.35, 0.28, -0.9).normalize() },
    uStars: { value: 1.0 },
    uCloud: { value: 0.75 },
    uHaze: { value: 1.0 },
    uFloor: { value: new THREE.Color(0x2a3260) },
  };
  const bakeMat = new THREE.ShaderMaterial({
    vertexShader: BAKE_VERT,
    fragmentShader: BAKE_FRAG,
    uniforms: bakeUniforms,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
  });
  const bakeGeo = new THREE.SphereGeometry(10, 48, 24);
  const bakeScene = new THREE.Scene();
  bakeScene.add(new THREE.Mesh(bakeGeo, bakeMat));

  const cubeRT = new THREE.WebGLCubeRenderTarget(CUBE, {
    type: THREE.HalfFloatType,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
  });
  const cubeCam = new THREE.CubeCamera(0.1, 100, cubeRT);
  const pmrem = new THREE.PMREMGenerator(renderer);

  const displayUniforms = {
    tSky: { value: cubeRT.texture },
    uTime: { value: 0 },
    uCloud: { value: 0.5 },
    uCloudCol: { value: new THREE.Color(0x5a2050) },
  };
  const material = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: DISPLAY_FRAG,
    uniforms: displayUniforms,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
    fog: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 16), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1000; // opaque pass: after everything else, so depth rejects hidden sky
  mesh.name = 'sky';

  let env: THREE.Texture | null = null;
  const bake = () => {
    const prev = renderer.getRenderTarget();
    cubeCam.update(renderer, bakeScene);
    renderer.setRenderTarget(prev);
    if (env) env.dispose();
    env = pmrem.fromCubemap(cubeRT.texture).texture;
  };
  bake();

  return {
    mesh,
    material,
    get env() { return env!; },
    /** Look-development hook: the bake uniforms and a manual re-bake. */
    probe: { uniforms: bakeUniforms, rebake: bake },
    setWeather(rain: number, fog: number) {
      // Rain kills the stars and swells the cloud deck; fog lifts and cools the horizon.
      bakeUniforms.uStars.value = 1.0 * (1 - rain * 0.95);
      bakeUniforms.uCloud.value = 0.65 + rain * 1.3;
      bakeUniforms.uHaze.value = 0.8 + fog * 0.8;
      bakeUniforms.uHorizon.value.setHex(0x1a1030).lerp(new THREE.Color(0x1c2436), fog);
      bakeUniforms.uZenith.value.setHex(0x04050d).lerp(new THREE.Color(0x070b14), fog);
      displayUniforms.uCloud.value = 0.25 + rain * 0.8;
      displayUniforms.uCloudCol.value.setHex(0x5a2050).lerp(new THREE.Color(0x2a2436), fog);
      bake();
    },
    update(dt: number, camera: THREE.Camera) {
      displayUniforms.uTime.value += dt;
      mesh.position.copy(camera.position);
    },
    dispose() {
      cubeRT.dispose();
      env?.dispose();
      pmrem.dispose();
      bakeGeo.dispose();
      bakeMat.dispose();
      mesh.geometry.dispose();
      material.dispose();
    },
  };
}

/**
 * Reflection probe for the car only. The city sky plus a canyon of neon strips
 * and warm shopfronts around the probe, so paint has shaped highlights to
 * reflect instead of a flat night sky.
 */
export function createNeonEnvironment(renderer: THREE.WebGLRenderer, skyEnv: THREE.Texture | null): THREE.Texture {
  const scene = new THREE.Scene();
  const add = (w: number, h: number, color: number, intensity: number, radius: number, y: number, a: number, count: number, i: number) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide }),
    );
    const ang = a + (i / count) * Math.PI * 2;
    m.position.set(Math.cos(ang) * radius, y, Math.sin(ang) * radius);
    // Face the probe at the origin (panels used to face outward and were back-face culled).
    m.lookAt(0, y, 0);
    scene.add(m);
  };
  const base = new THREE.Mesh(
    new THREE.SphereGeometry(40, 16, 12),
    new THREE.MeshBasicMaterial({ color: 0x06070e, side: THREE.BackSide }),
  );
  scene.add(base);
  const NEON = [0xff2fbe, 0x22e6ff, 0x8a5cff, 0xff7a2a, 0x2bffa8, 0xff3355];
  for (let i = 0; i < 12; i++) add(6, 3.4, NEON[i % NEON.length]!, 2.2, 14, 4 + (i % 3) * 4, 0, 12, i);
  for (let i = 0; i < 8; i++) add(7, 1.6, 0xffb066, 1.1, 12, 1.2, 0.35, 8, i);
  const top = new THREE.Mesh(
    new THREE.PlaneGeometry(60, 60),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0x2a2350).multiplyScalar(0.6), side: THREE.DoubleSide }),
  );
  top.position.y = 26;
  top.rotation.x = Math.PI / 2;
  scene.add(top);
  for (let i = 0; i < 4; i++) add(0.55, 9, 0xdfe9ff, 3.2, 9, 8, i * (Math.PI / 2), 1, 0);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(scene, 0.04, 0.1, 120);
  pmrem.dispose();
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); }
  });
  void skyEnv;
  return rt.texture;
}
