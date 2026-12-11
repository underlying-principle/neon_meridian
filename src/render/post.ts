/**
 * Post-processing chain, hand-rolled.
 *
 * This deliberately does NOT use `postprocessing`'s EffectComposer. That chain
 * was the source of the "canvas goes black every second" bug: with BloomEffect
 * in the graph the composited canvas intermittently presented a fully black
 * frame (verified by bisect — zero black frames with the composer removed, ~18%
 * with it, and the count was unchanged by removing SMAA or by switching bloom to
 * Kawase blur).
 *
 * What the image needed to stop reading as "a game" was not more polygons. It was
 * the four things every offline-rendered frame has and a naive forward renderer
 * does not:
 *
 *   1. TAA          sub-pixel jitter + reprojected history. Kills the crawl on
 *                   every kerb, railing and neon edge, and the shimmer on
 *                   specular highlights, which MSAA cannot touch.
 *   2. SSAO         contact darkening in every corner, under every car, between
 *                   every prop. This is what makes objects look *placed* rather
 *                   than pasted onto a flat ambient term.
 *   3. Motion blur  per-pixel camera velocity from the depth buffer, so speed
 *                   reads as speed instead of as a sharp pan.
 *   4. Anamorphic   horizontal streak on the bright pass — the horizontal flare
 *                   that every night-city reference frame has.
 *
 *   scene (jittered) -> HDR + depth
 *     -> SSAO (half res, 8 taps) -> bilateral blur
 *     -> TAA resolve (history clamp) -> bloom bright pass -> 3x gaussian
 *     -> composite: scene + bloom + streaks, AO, motion blur, ACES, grain, sRGB
 */
import * as THREE from 'three';

export type Quality = 'low' | 'medium' | 'high' | 'ultra';

const VERT = /* glsl */`
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/* ------------------------------------------------------------------ */
/* Shared depth helpers                                                */
/* ------------------------------------------------------------------ */

const DEPTH_LIB = /* glsl */`
uniform sampler2D tDepth;
uniform mat4 uInvProj;
uniform mat4 uCamWorld;

vec3 viewFromDepth(vec2 uv, float d) {
  vec4 clip = vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  vec4 v = uInvProj * clip;
  return v.xyz / v.w;
}

vec3 worldFromDepth(vec2 uv, float d) {
  return (uCamWorld * vec4(viewFromDepth(uv, d), 1.0)).xyz;
}
`;

/* ------------------------------------------------------------------ */
/* SSAO                                                                */
/* ------------------------------------------------------------------ */

const SSAO_FRAG = /* glsl */`
precision highp float;
varying vec2 vUv;
${DEPTH_LIB}
uniform vec2 uTexel;
uniform vec2 uRes;
uniform float uRadius;
uniform float uIntensity;
uniform float uBias;
uniform float uFar;

// 12 taps on a hemisphere, golden-angle spiralled so 8-12 samples still look
// smooth instead of banded.
const int TAPS = 12;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}

void main() {
  float d = texture2D(tDepth, vUv).x;
  if (d >= 0.99999) { gl_FragColor = vec4(1.0); return; }

  vec3 p = viewFromDepth(vUv, d);
  // Reconstruct the normal from two extra depth taps rather than dFdx: the
  // derivative of a reconstructed position is noisy across depth discontinuities
  // and this is only two taps more.
  vec3 px = viewFromDepth(vUv + vec2(uTexel.x, 0.0), texture2D(tDepth, vUv + vec2(uTexel.x, 0.0)).x);
  vec3 py = viewFromDepth(vUv + vec2(0.0, uTexel.y), texture2D(tDepth, vUv + vec2(0.0, uTexel.y)).x);
  vec3 n = normalize(cross(px - p, py - p));

  // Rotate the hemisphere per pixel so the sample pattern does not tile.
  float ang = hash(vUv * uRes) * 6.2831853;
  float ca = cos(ang), sa = sin(ang);
  vec3 tangent = normalize(vec3(ca, sa, 0.0) - n * dot(vec3(ca, sa, 0.0), n));
  vec3 bitangent = cross(n, tangent);

  float occ = 0.0;
  for (int i = 0; i < TAPS; i++) {
    float fi = float(i);
    // Cosine-ish hemisphere direction.
    float phi = fi * 2.39996323;
    float r = sqrt((fi + 0.5) / float(TAPS));
    vec3 dir = tangent * (cos(phi) * r) + bitangent * (sin(phi) * r) + n * sqrt(max(0.0, 1.0 - r * r));
    vec3 sp = p + dir * uRadius;
    vec4 clip = uInvProj * vec4(sp, 1.0);
    vec2 suv = (clip.xy / clip.w) * 0.5 + 0.5;
    if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) continue;
    float sd = texture2D(tDepth, suv).x;
    float sampleZ = viewFromDepth(suv, sd).z;
    float rangeCheck = smoothstep(0.0, 1.0, uRadius / max(0.001, abs(p.z - sampleZ)));
    occ += (sampleZ >= sp.z + uBias ? 1.0 : 0.0) * rangeCheck;
  }
  float ao = 1.0 - (occ / float(TAPS)) * uIntensity;
  gl_FragColor = vec4(clamp(ao, 0.0, 1.0));
}
`;

const SSAO_BLUR_FRAG = /* glsl */`
precision highp float;
varying vec2 vUv;
uniform sampler2D tAO;
uniform sampler2D tDepth;
uniform vec2 uTexel;
uniform float uFar;

void main() {
  float d0 = texture2D(tDepth, vUv).x;
  float sum = 0.0;
  float wsum = 0.0;
  // Depth-aware 3x3: taps on the far side of a silhouette are rejected so the
  // occlusion does not bleed across object boundaries.
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 o = vec2(float(x), float(y)) * uTexel;
      float d = texture2D(tDepth, vUv + o).x;
      float w = 1.0 / (1.0 + abs(d - d0) * 900.0);
      sum += texture2D(tAO, vUv + o).r * w;
      wsum += w;
    }
  }
  gl_FragColor = vec4(sum / max(wsum, 1e-4));
}
`;

/* ------------------------------------------------------------------ */
/* TAA resolve                                                         */
/* ------------------------------------------------------------------ */

const TAA_FRAG = /* glsl */`
precision highp float;
varying vec2 vUv;
${DEPTH_LIB}
uniform sampler2D tCurrent;
uniform sampler2D tHistory;
uniform mat4 uPrevViewProj;
uniform vec2 uTexel;
uniform float uBlend;
uniform float uReset;

void main() {
  vec3 cur = texture2D(tCurrent, vUv).rgb;

  if (uReset > 0.5) { gl_FragColor = vec4(cur, 1.0); return; }

  // Reproject this pixel into the previous frame.
  float d = texture2D(tDepth, vUv).x;
  vec3 world = worldFromDepth(vUv, d);
  vec4 prev = uPrevViewProj * vec4(world, 1.0);
  vec2 prevUv = (prev.xy / max(prev.w, 1e-4)) * 0.5 + 0.5;

  if (prevUv.x < 0.0 || prevUv.x > 1.0 || prevUv.y < 0.0 || prevUv.y > 1.0) {
    gl_FragColor = vec4(cur, 1.0);
    return;
  }

  // Neighbourhood bounds of the CURRENT frame. Anything in the history outside
  // them is a disocclusion or a moving object, and must not be blended in — that
  // is what causes the classic smeared ghost.
  vec3 mn = cur;
  vec3 mx = cur;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      if (x == 0 && y == 0) continue;
      vec3 s = texture2D(tCurrent, vUv + vec2(float(x), float(y)) * uTexel).rgb;
      mn = min(mn, s);
      mx = max(mx, s);
    }
  }
  vec3 hist = texture2D(tHistory, prevUv).rgb;
  vec3 clamped = clamp(hist, mn, mx);

  // Reject history that had to be clamped hard: that pixel changed, so trust the
  // new frame more.
  float dev = length(hist - clamped) / (length(cur) + 0.02);
  float w = mix(uBlend, 0.85, clamp(dev * 3.0, 0.0, 1.0));

  gl_FragColor = vec4(mix(clamped, cur, w), 1.0);
}
`;

/* ------------------------------------------------------------------ */
/* Bloom                                                               */
/* ------------------------------------------------------------------ */

const BRIGHT_FRAG = /* glsl */`
precision highp float;
varying vec2 vUv;
uniform sampler2D tDiffuse;
uniform vec2 uTexel;
uniform float uThreshold;
uniform float uKnee;

void main() {
  vec3 c = texture2D(tDiffuse, vUv).rgb * 0.4;
  c += texture2D(tDiffuse, vUv + vec2(uTexel.x, 0.0)).rgb * 0.15;
  c += texture2D(tDiffuse, vUv - vec2(uTexel.x, 0.0)).rgb * 0.15;
  c += texture2D(tDiffuse, vUv + vec2(0.0, uTexel.y)).rgb * 0.15;
  c += texture2D(tDiffuse, vUv - vec2(0.0, uTexel.y)).rgb * 0.15;

  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float soft = clamp(lum - uThreshold + uKnee, 0.0, 2.0 * uKnee);
  soft = soft * soft / (4.0 * uKnee + 1e-4);
  float contrib = max(soft, lum - uThreshold) / max(lum, 1e-4);
  gl_FragColor = vec4(c * contrib, 1.0);
}
`;

const BLUR_FRAG = /* glsl */`
precision highp float;
varying vec2 vUv;
uniform sampler2D tDiffuse;
uniform vec2 uDir;

void main() {
  vec3 s = texture2D(tDiffuse, vUv).rgb * 0.227027;
  vec2 d1 = uDir * 1.3846153846;
  vec2 d2 = uDir * 3.2307692308;
  s += (texture2D(tDiffuse, vUv + d1).rgb + texture2D(tDiffuse, vUv - d1).rgb) * 0.3162162162;
  s += (texture2D(tDiffuse, vUv + d2).rgb + texture2D(tDiffuse, vUv - d2).rgb) * 0.0702702703;
  gl_FragColor = vec4(s, 1.0);
}
`;

/* ------------------------------------------------------------------ */
/* Composite                                                           */
/* ------------------------------------------------------------------ */

const COMPOSITE_FRAG = /* glsl */`
precision highp float;
varying vec2 vUv;
${DEPTH_LIB}
uniform sampler2D tScene;
uniform sampler2D tBloom;
uniform sampler2D tAO;
uniform vec2 uTexel;
uniform float uBloom;
uniform float uStreak;
uniform float uExposure;
uniform float uVignette;
uniform float uGrain;
uniform float uTime;
uniform float uAO;
uniform float uBlur;
uniform float uReset;
uniform vec3 uLift;
uniform vec2 uAspect;
uniform mat4 uPrevViewProj;

vec3 aces(vec3 x) {
  const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

vec3 toSRGB(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055,
             step(vec3(0.0031308), c));
}

void main() {
  vec2 uv = vUv;
  vec3 sceneCol = texture2D(tScene, uv).rgb;

  // ---- Camera motion blur ------------------------------------------------
  // Per-pixel velocity from reprojecting the world position through the previous
  // frame's view-projection. A static shot reprojects to itself and is untouched;
  // at 200 km/h every pixel smears along its own path.
  if (uBlur > 0.001 && uReset < 0.5) {
    float d = texture2D(tDepth, uv).x;
    vec3 world = worldFromDepth(uv, d);
    vec4 prev = uPrevViewProj * vec4(world, 1.0);
    vec2 prevUv = (prev.xy / max(prev.w, 1e-4)) * 0.5 + 0.5;
    vec2 vel = (uv - prevUv) * uBlur;
    float len = length(vel);
    // Cap the smear so a dropped frame cannot turn the image into a streak.
    len = min(len, 0.022);
    if (len > 0.0005) {
      vec2 dir = vel / max(length(vel), 1e-5);
      vec3 acc = vec3(0.0);
      float wsum = 0.0;
      for (int i = 0; i < 6; i++) {
        float t = (float(i) / 5.0 - 0.5) * len;
        float w = 1.0 - abs(t) / len * 0.6;
        acc += texture2D(tScene, clamp(uv + dir * t, vec2(0.001), vec2(0.999))).rgb * w;
        wsum += w;
      }
      float amt = clamp(len * 34.0, 0.0, 0.62);
      sceneCol = mix(sceneCol, acc / max(wsum, 1e-4), amt);
    }
  }

  // ---- Bloom + anamorphic streak ----------------------------------------
  vec3 bloom = texture2D(tBloom, uv).rgb;
  vec3 streak = vec3(0.0);
  if (uStreak > 0.001) {
    // Wide horizontal taps: this is the horizontal flare that night-city frames
    // have and a plain radial bloom does not.
    vec2 sx = vec2(uTexel.x * 9.0, 0.0);
    streak += texture2D(tBloom, uv + sx * 1.0).rgb * 0.28;
    streak += texture2D(tBloom, uv - sx * 1.0).rgb * 0.28;
    streak += texture2D(tBloom, uv + sx * 2.6).rgb * 0.16;
    streak += texture2D(tBloom, uv - sx * 2.6).rgb * 0.16;
    streak += texture2D(tBloom, uv + sx * 4.4).rgb * 0.06;
    streak += texture2D(tBloom, uv - sx * 4.4).rgb * 0.06;
  }

  float ao = mix(1.0, texture2D(tAO, uv).r, uAO);

  vec3 col = sceneCol * ao + bloom * uBloom + streak * uStreak * vec3(0.62, 0.78, 1.15);
  col *= uExposure;
  col += uLift * (1.0 - smoothstep(0.0, 0.35, dot(col, vec3(0.333))));
  col = aces(col);

  vec2 q = (uv - 0.5) * uAspect;
  float r = length(q) * 1.28;
  col *= mix(1.0, smoothstep(0.92, 0.22, r), uVignette);

  float g1 = fract(sin(dot(uv * uAspect + uTime, vec2(12.9898, 78.233))) * 43758.5453);
  float g2 = fract(sin(dot(uv * uAspect + uTime * 1.7, vec2(39.3467, 11.135))) * 24634.6345);
  col += (g1 + g2 - 1.0) * uGrain;

  gl_FragColor = vec4(toSRGB(col), 1.0);
}
`;

interface Preset {
  /** Temporal AA strength; 0 disables TAA entirely. */
  taa: number;
  ssao: number;
  blur: number;
  streak: number;
  blurPasses: number;
  bloomIntensity: number;
  threshold: number;
  knee: number;
  grain: number;
  vignette: number;
  exposure: number;
}

const PRESETS: Record<Quality, Preset> = {
  low: { taa: 0, ssao: 0, blur: 0, streak: 0, blurPasses: 2, bloomIntensity: 0.72, threshold: 1.05, knee: 0.45, grain: 0.006, vignette: 0.44, exposure: 1.02 },
  medium: { taa: 0.14, ssao: 0.55, blur: 0.20, streak: 0.25, blurPasses: 3, bloomIntensity: 0.85, threshold: 0.95, knee: 0.50, grain: 0.008, vignette: 0.48, exposure: 1.04 },
  high: { taa: 0.11, ssao: 0.8, blur: 0.32, streak: 0.5, blurPasses: 3, bloomIntensity: 0.95, threshold: 0.88, knee: 0.55, grain: 0.009, vignette: 0.50, exposure: 1.05 },
  ultra: { taa: 0.09, ssao: 0.95, blur: 0.40, streak: 0.65, blurPasses: 4, bloomIntensity: 1.12, threshold: 0.80, knee: 0.60, grain: 0.011, vignette: 0.54, exposure: 1.06 },
};

/** Halton(2,3) sub-pixel offsets — the standard 8-tap TAA jitter sequence. */
const HALTON: [number, number][] = [
  [0.5, 0.333333], [0.25, 0.666667], [0.75, 0.111111], [0.125, 0.444444],
  [0.625, 0.777778], [0.375, 0.222222], [0.875, 0.555556], [0.0625, 0.888889],
];

export class PostFX {
  private sceneRT: THREE.WebGLRenderTarget;
  private taaA: THREE.WebGLRenderTarget;
  private taaB: THREE.WebGLRenderTarget;
  private bloomA: THREE.WebGLRenderTarget;
  private bloomB: THREE.WebGLRenderTarget;
  private ssaoRT: THREE.WebGLRenderTarget;
  private ssaoBlurRT: THREE.WebGLRenderTarget;

  private quadScene: THREE.Scene;
  private quadCam: THREE.OrthographicCamera;
  private quad: THREE.Mesh;

  private brightMat: THREE.ShaderMaterial;
  private blurMat: THREE.ShaderMaterial;
  private taaMat: THREE.ShaderMaterial;
  private ssaoMat: THREE.ShaderMaterial;
  private ssaoBlurMat: THREE.ShaderMaterial;
  private compositeMat: THREE.ShaderMaterial;

  private quality: Quality = 'high';
  private width = 1;
  private height = 1;
  private time = 0;
  private frame = 0;
  private historyValid = false;

  private prevViewProj = new THREE.Matrix4();
  private viewProj = new THREE.Matrix4();
  private savedProj = new THREE.Matrix4();

  constructor(
    private renderer: THREE.WebGLRenderer,
    private scene: THREE.Scene,
    private camera: THREE.PerspectiveCamera,
  ) {
    this.width = Math.max(2, window.innerWidth);
    this.height = Math.max(2, window.innerHeight);

    const depthTex = new THREE.DepthTexture(this.width, this.height);
    depthTex.type = THREE.UnsignedIntType;

    this.sceneRT = new THREE.WebGLRenderTarget(this.width, this.height, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      depthTexture: depthTex,
      // No MSAA: TAA resolves edges in time, and MSAA would fight the jitter.
      samples: 0,
    });
    this.sceneRT.texture.generateMipmaps = false;

    const hdr = () => {
      const t = new THREE.WebGLRenderTarget(this.width, this.height, {
        type: THREE.HalfFloatType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        stencilBuffer: false,
      });
      t.texture.generateMipmaps = false;
      return t;
    };
    this.taaA = hdr();
    this.taaB = hdr();

    const half = (type: THREE.TextureDataType = THREE.HalfFloatType) => {
      const t = new THREE.WebGLRenderTarget(
        Math.max(1, Math.floor(this.width / 2)),
        Math.max(1, Math.floor(this.height / 2)),
        {
          type, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
          depthBuffer: false, stencilBuffer: false,
        },
      );
      t.texture.generateMipmaps = false;
      return t;
    };
    this.bloomA = half();
    this.bloomB = half();
    this.ssaoRT = half(THREE.UnsignedByteType);
    this.ssaoBlurRT = half(THREE.UnsignedByteType);

    const depthUniforms = () => ({
      tDepth: { value: this.sceneRT.depthTexture },
      uInvProj: { value: new THREE.Matrix4() },
      uCamWorld: { value: new THREE.Matrix4() },
    });

    this.ssaoMat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: SSAO_FRAG,
      uniforms: {
        ...depthUniforms(),
        uTexel: { value: new THREE.Vector2(1 / this.width, 1 / this.height) },
        uRes: { value: new THREE.Vector2(this.width, this.height) },
        uRadius: { value: 0.62 },
        uIntensity: { value: 1.0 },
        uBias: { value: 0.018 },
        uFar: { value: 400 },
      },
      depthTest: false, depthWrite: false,
    });

    this.ssaoBlurMat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: SSAO_BLUR_FRAG,
      uniforms: {
        tAO: { value: this.ssaoRT.texture },
        tDepth: { value: this.sceneRT.depthTexture },
        uTexel: { value: new THREE.Vector2(2 / this.width, 2 / this.height) },
        uFar: { value: 400 },
      },
      depthTest: false, depthWrite: false,
    });

    this.taaMat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: TAA_FRAG,
      uniforms: {
        ...depthUniforms(),
        tCurrent: { value: this.sceneRT.texture },
        tHistory: { value: this.taaA.texture },
        uPrevViewProj: { value: new THREE.Matrix4() },
        uTexel: { value: new THREE.Vector2(1 / this.width, 1 / this.height) },
        uBlend: { value: PRESETS.high.taa },
        uReset: { value: 1 },
      },
      depthTest: false, depthWrite: false,
    });

    this.brightMat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: BRIGHT_FRAG,
      uniforms: {
        tDiffuse: { value: this.taaA.texture },
        uTexel: { value: new THREE.Vector2(1 / this.width, 1 / this.height) },
        uThreshold: { value: PRESETS.high.threshold },
        uKnee: { value: PRESETS.high.knee },
      },
      depthTest: false, depthWrite: false,
    });

    this.blurMat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: BLUR_FRAG,
      uniforms: {
        tDiffuse: { value: this.bloomA.texture },
        uDir: { value: new THREE.Vector2() },
      },
      depthTest: false, depthWrite: false,
    });

    this.compositeMat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: COMPOSITE_FRAG,
      uniforms: {
        ...depthUniforms(),
        tScene: { value: this.taaA.texture },
        tBloom: { value: this.bloomA.texture },
        tAO: { value: this.ssaoBlurRT.texture },
        uTexel: { value: new THREE.Vector2(1 / this.width, 1 / this.height) },
        uBloom: { value: PRESETS.high.bloomIntensity },
        uStreak: { value: PRESETS.high.streak },
        uExposure: { value: PRESETS.high.exposure },
        uVignette: { value: PRESETS.high.vignette },
        uGrain: { value: PRESETS.high.grain },
        uTime: { value: 0 },
        uAO: { value: PRESETS.high.ssao },
        uBlur: { value: PRESETS.high.blur },
        uReset: { value: 1 },
        uLift: { value: new THREE.Vector3(0.006, 0.010, 0.022) },
        uAspect: { value: new THREE.Vector2(1, 1) },
        uPrevViewProj: { value: new THREE.Matrix4() },
      },
      depthTest: false, depthWrite: false,
    });

    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.compositeMat);
    this.quad.frustumCulled = false;
    this.quadScene = new THREE.Scene();
    this.quadScene.add(this.quad);
    this.quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    this.applyAspect();
    this.setQuality('high');
  }

  setQuality(q: Quality): void {
    this.quality = q;
    const p = PRESETS[q];
    this.brightMat.uniforms.uThreshold!.value = p.threshold;
    this.brightMat.uniforms.uKnee!.value = p.knee;
    this.compositeMat.uniforms.uBloom!.value = p.bloomIntensity;
    this.compositeMat.uniforms.uExposure!.value = p.exposure;
    this.compositeMat.uniforms.uVignette!.value = p.vignette;
    this.compositeMat.uniforms.uGrain!.value = p.grain;
    this.compositeMat.uniforms.uAO!.value = p.ssao;
    this.compositeMat.uniforms.uBlur!.value = p.blur;
    this.compositeMat.uniforms.uStreak!.value = p.streak;
    this.taaMat.uniforms.uBlend!.value = Math.max(0.06, p.taa);
    // A quality change invalidates the history: the new frame may differ in
    // exposure or AO, and blending across that would ghost.
    this.historyValid = false;
  }

  get currentQuality(): Quality { return this.quality; }
  get internalSize(): [number, number] { return [this.width, this.height]; }
  setSize(w: number, h: number): void { this.setInternalSize(w, h); }

  setInternalSize(w: number, h: number): void {
    const nw = Math.max(320, Math.floor(w));
    const nh = Math.max(180, Math.floor(h));
    if (nw === this.width && nh === this.height) return;
    this.width = nw;
    this.height = nh;
    this.sceneRT.setSize(nw, nh);
    this.taaA.setSize(nw, nh);
    this.taaB.setSize(nw, nh);
    const bw = Math.max(1, Math.floor(nw / 2));
    const bh = Math.max(1, Math.floor(nh / 2));
    this.bloomA.setSize(bw, bh);
    this.bloomB.setSize(bw, bh);
    this.ssaoRT.setSize(bw, bh);
    this.ssaoBlurRT.setSize(bw, bh);
    (this.brightMat.uniforms.uTexel!.value as THREE.Vector2).set(1 / nw, 1 / nh);
    (this.ssaoMat.uniforms.uTexel!.value as THREE.Vector2).set(1 / nw, 1 / nh);
    (this.ssaoMat.uniforms.uRes!.value as THREE.Vector2).set(nw, nh);
    (this.ssaoBlurMat.uniforms.uTexel!.value as THREE.Vector2).set(2 / nw, 2 / nh);
    (this.taaMat.uniforms.uTexel!.value as THREE.Vector2).set(1 / nw, 1 / nh);
    (this.compositeMat.uniforms.uTexel!.value as THREE.Vector2).set(1 / nw, 1 / nh);
    this.applyAspect();
    this.historyValid = false;
  }

  private applyAspect(): void {
    const a = this.width / Math.max(1, this.height);
    (this.compositeMat.uniforms.uAspect!.value as THREE.Vector2).set(a, 1);
  }

  private blit(mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null, clear: boolean): void {
    this.quad.material = mat;
    this.renderer.setRenderTarget(target);
    if (clear) this.renderer.clear(true, false, false);
    this.renderer.render(this.quadScene, this.quadCam);
  }

  render(dt: number): void {
    this.time += dt;
    const r = this.renderer;
    const prevTarget = r.getRenderTarget();
    const p = PRESETS[this.quality];
    const useTaa = p.taa > 0;

    // ---- Camera matrices + sub-pixel jitter ------------------------------
    this.camera.updateMatrixWorld();
    this.viewProj.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);

    const invProj = this.camera.projectionMatrixInverse;
    const camWorld = this.camera.matrixWorld;
    const setDepthUniforms = (m: THREE.ShaderMaterial) => {
      (m.uniforms.uInvProj!.value as THREE.Matrix4).copy(invProj);
      (m.uniforms.uCamWorld!.value as THREE.Matrix4).copy(camWorld);
    };
    setDepthUniforms(this.ssaoMat);
    setDepthUniforms(this.taaMat);
    setDepthUniforms(this.compositeMat);

    if (useTaa) {
      this.savedProj.copy(this.camera.projectionMatrix);
      const j = HALTON[this.frame % HALTON.length]!;
      const e = this.camera.projectionMatrix.elements;
      // A half-pixel jitter in NDC is 2/res in NDC units.
      e[8] = this.savedProj.elements[8]! + (j[0] * 2 - 1) * (1 / this.width);
      e[9] = this.savedProj.elements[9]! + (j[1] * 2 - 1) * (1 / this.height);
      this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
    }

    // ---- Scene -----------------------------------------------------------
    r.setRenderTarget(this.sceneRT);
    r.clear(true, true, false);
    r.render(this.scene, this.camera);

    if (useTaa) {
      this.camera.projectionMatrix.copy(this.savedProj);
      this.camera.projectionMatrixInverse.copy(this.savedProj).invert();
    }

    // ---- SSAO ------------------------------------------------------------
    const useAO = p.ssao > 0;
    if (useAO) {
      this.blit(this.ssaoMat, this.ssaoRT, true);
      this.blit(this.ssaoBlurMat, this.ssaoBlurRT, true);
    }

    // ---- TAA -------------------------------------------------------------
    let sceneTex = this.sceneRT.texture;
    if (useTaa) {
      const reset = this.historyValid ? 0 : 1;
      this.taaMat.uniforms.tCurrent!.value = this.sceneRT.texture;
      this.taaMat.uniforms.tHistory!.value = this.taaA.texture;
      (this.taaMat.uniforms.uPrevViewProj!.value as THREE.Matrix4).copy(this.prevViewProj);
      this.taaMat.uniforms.uReset!.value = reset;
      this.blit(this.taaMat, this.taaB, true);
      // taaB now holds the resolved frame; copy it into taaA for next frame's
      // history and use it as this frame's scene input.
      this.blitCopy(this.taaB, this.taaA);
      sceneTex = this.taaA.texture;
      this.historyValid = true;
    }

    // ---- Bloom -----------------------------------------------------------
    this.brightMat.uniforms.tDiffuse!.value = sceneTex;
    this.blit(this.brightMat, this.bloomA, true);

    const passes = p.blurPasses;
    const bw = this.bloomA.width;
    const bh = this.bloomA.height;
    const uDir = this.blurMat.uniforms.uDir!.value as THREE.Vector2;
    let src = this.bloomA;
    let dst = this.bloomB;
    for (let i = 0; i < passes; i++) {
      const spread = 1 + i * 0.85;
      uDir.set(spread / bw, 0);
      this.blurMat.uniforms.tDiffuse!.value = src.texture;
      this.blit(this.blurMat, dst, true);
      uDir.set(0, spread / bh);
      this.blurMat.uniforms.tDiffuse!.value = dst.texture;
      this.blit(this.blurMat, src, true);
    }

    // ---- Composite -------------------------------------------------------
    this.compositeMat.uniforms.tScene!.value = sceneTex;
    this.compositeMat.uniforms.tBloom!.value = this.bloomA.texture;
    this.compositeMat.uniforms.tAO!.value = useAO ? this.ssaoBlurRT.texture : this.ssaoBlurRT.texture;
    this.compositeMat.uniforms.uTime!.value = this.time;
    this.compositeMat.uniforms.uAO!.value = useAO ? p.ssao : 0;
    this.compositeMat.uniforms.uReset!.value = this.historyValid ? 0 : 1;
    (this.compositeMat.uniforms.uPrevViewProj!.value as THREE.Matrix4).copy(this.prevViewProj);
    this.blit(this.compositeMat, null, true);

    this.prevViewProj.copy(this.viewProj);
    this.frame++;
    r.setRenderTarget(prevTarget);
  }

  /** Straight texture-to-texture copy (no shader), used to rotate the TAA history. */
  private blitCopy(from: THREE.WebGLRenderTarget, to: THREE.WebGLRenderTarget): void {
    const r = this.renderer;
    const prev = r.getRenderTarget();
    this.quad.material = this.copyMat;
    this.copyMat.uniforms.tDiffuse!.value = from.texture;
    r.setRenderTarget(to);
    r.render(this.quadScene, this.quadCam);
    r.setRenderTarget(prev);
  }

  private copyMat = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: /* glsl */`
      precision highp float;
      varying vec2 vUv;
      uniform sampler2D tDiffuse;
      void main() { gl_FragColor = texture2D(tDiffuse, vUv); }
    `,
    uniforms: { tDiffuse: { value: null } },
    depthTest: false, depthWrite: false,
  });

  dispose(): void {
    this.sceneRT.dispose();
    this.taaA.dispose();
    this.taaB.dispose();
    this.bloomA.dispose();
    this.bloomB.dispose();
    this.ssaoRT.dispose();
    this.ssaoBlurRT.dispose();
    this.quad.geometry.dispose();
    for (const m of [this.brightMat, this.blurMat, this.taaMat, this.ssaoMat, this.ssaoBlurMat, this.compositeMat, this.copyMat]) m.dispose();
  }
}
