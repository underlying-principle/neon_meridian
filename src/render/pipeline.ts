/**
 * NEON MERIDIAN — post pipeline.
 *
 *   scene (HDR) → bright/downsample → bloom pyramid (down, then tent upsample
 *   accumulated additively) → composite (bloom + anamorphic streak + speed
 *   smear + ACES + grade + vignette + grain) → FXAA / upscale to the canvas.
 *
 * Every pass except the composite runs at half resolution or lower, so the wide
 * neon halo costs about one full-rate pass in total. The composite always runs
 * at the internal resolution; only the cheap FXAA pass touches every canvas
 * pixel, so dynamic resolution actually saves fill.
 */
import * as THREE from 'three';

export type Quality = 'low' | 'medium' | 'high' | 'ultra';

interface Preset {
  /** Bloom pyramid depth (half-res is level 0). */
  mips: number;
  aa: boolean;
  streak: number;
  bloom: number;
  threshold: number;
  knee: number;
  exposure: number;
  saturation: number;
  contrast: number;
  grain: number;
  vignette: number;
  aberration: number;
}

const PRESETS: Record<Quality, Preset> = {
  low: { mips: 4, aa: false, streak: 0, bloom: 0.95, threshold: 0.72, knee: 0.35, exposure: 1.0, saturation: 1.14, contrast: 1.06, grain: 0.016, vignette: 0.5, aberration: 0 },
  medium: { mips: 4, aa: true, streak: 0.22, bloom: 1.05, threshold: 0.72, knee: 0.35, exposure: 1.0, saturation: 1.14, contrast: 1.06, grain: 0.018, vignette: 0.5, aberration: 0 },
  high: { mips: 5, aa: true, streak: 0.30, bloom: 1.1, threshold: 0.72, knee: 0.35, exposure: 1.0, saturation: 1.14, contrast: 1.06, grain: 0.02, vignette: 0.5, aberration: 0.0015 },
  ultra: { mips: 6, aa: true, streak: 0.36, bloom: 1.15, threshold: 0.70, knee: 0.38, exposure: 1.0, saturation: 1.14, contrast: 1.06, grain: 0.02, vignette: 0.5, aberration: 0.002 },
};

const VERT = /* glsl */`
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/** 13-tap downsample (Jimenez, "Next Generation Post Processing in Call of Duty: AW"). */
const DOWN_FRAG = /* glsl */`
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D tDiffuse;
  uniform vec2 uTexel;
  uniform float uThreshold;
  uniform float uKnee;

  vec3 tap(vec2 uv) {
    // Clamp fireflies so one hot pixel cannot smear across the whole halo.
    return min(texture2D(tDiffuse, uv).rgb, vec3(48.0));
  }

  void main() {
    vec2 t = uTexel;
    vec3 a = tap(vUv + t * vec2(-2.0,  2.0));
    vec3 b = tap(vUv + t * vec2( 0.0,  2.0));
    vec3 c = tap(vUv + t * vec2( 2.0,  2.0));
    vec3 d = tap(vUv + t * vec2(-2.0,  0.0));
    vec3 e = tap(vUv);
    vec3 f = tap(vUv + t * vec2( 2.0,  0.0));
    vec3 g = tap(vUv + t * vec2(-2.0, -2.0));
    vec3 h = tap(vUv + t * vec2( 0.0, -2.0));
    vec3 i = tap(vUv + t * vec2( 2.0, -2.0));
    vec3 j = tap(vUv + t * vec2(-1.0,  1.0));
    vec3 k = tap(vUv + t * vec2( 1.0,  1.0));
    vec3 l = tap(vUv + t * vec2(-1.0, -1.0));
    vec3 m = tap(vUv + t * vec2( 1.0, -1.0));
    vec3 col = e * 0.125;
    col += (a + c + g + i) * 0.03125;
    col += (b + d + f + h) * 0.0625;
    col += (j + k + l + m) * 0.125;
    col = max(col, vec3(0.0));

    if (uThreshold > 0.0) {
      float br = max(col.r, max(col.g, col.b));
      float soft = clamp(br - uThreshold + uKnee, 0.0, 2.0 * uKnee);
      soft = soft * soft / (4.0 * uKnee + 1e-4);
      float w = max(soft, br - uThreshold) / max(br, 1e-4);
      col *= w;
    }
    gl_FragColor = vec4(col, 1.0);
  }
`;

/** Cheap 4-tap box for the smaller mips. */
const DOWN_SMALL_FRAG = /* glsl */`
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D tDiffuse;
  uniform vec2 uTexel;
  void main() {
    vec2 t = uTexel * 0.5;
    vec3 col = min(texture2D(tDiffuse, vUv + vec2(-t.x, -t.y)).rgb, vec3(48.0));
    col += min(texture2D(tDiffuse, vUv + vec2( t.x, -t.y)).rgb, vec3(48.0));
    col += min(texture2D(tDiffuse, vUv + vec2(-t.x,  t.y)).rgb, vec3(48.0));
    col += min(texture2D(tDiffuse, vUv + vec2( t.x,  t.y)).rgb, vec3(48.0));
    gl_FragColor = vec4(col * 0.25, 1.0);
  }
`;

/** 3x3 tent expressed as four bilinear taps; drawn additively into the next larger mip. */
const UP_FRAG = /* glsl */`
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D tDiffuse;
  uniform vec2 uTexel;
  void main() {
    vec2 t = uTexel;
    vec3 col = texture2D(tDiffuse, vUv + vec2(-t.x, -t.y)).rgb;
    col += texture2D(tDiffuse, vUv + vec2( t.x, -t.y)).rgb;
    col += texture2D(tDiffuse, vUv + vec2(-t.x,  t.y)).rgb;
    col += texture2D(tDiffuse, vUv + vec2( t.x,  t.y)).rgb;
    gl_FragColor = vec4(col * 0.25, 1.0);
  }
`;

const COMPOSITE_FRAG = /* glsl */`
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D tScene;
  uniform sampler2D tBloom;
  uniform vec2 uTexel;
  uniform vec2 uAspect;
  uniform float uTime;
  uniform float uExposure;
  uniform float uBloom;
  uniform float uStreak;
  uniform float uSaturation;
  uniform float uContrast;
  uniform float uGrain;
  uniform float uVignette;
  uniform float uAberration;
  uniform float uSpeed;
  uniform float uFlash;

  vec3 aces(vec3 x) {
    // Narkowicz fit: cheap, and with the grade below it keeps neon saturated.
    const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
  }

  vec3 toSRGB(vec3 c) {
    return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055,
               step(vec3(0.0031308), c));
  }

  void main() {
    vec2 uv = vUv;
    vec2 fromC = uv - 0.5;
    vec2 q = fromC * uAspect;
    float r2 = dot(q, q);

    // Chromatic aberration grows towards the frame edge and with speed.
    vec2 ca = fromC * uAberration * (0.6 + uSpeed * 2.5) * r2 * 4.0;
    vec3 col;
    col.r = texture2D(tScene, uv - ca).r;
    col.g = texture2D(tScene, uv).g;
    col.b = texture2D(tScene, uv + ca).b;

    // Radial smear at speed / nitro: strongest at the edges, the centre stays sharp.
    if (uSpeed > 0.002) {
      vec3 acc = col;
      float wsum = 1.0;
      for (int i = 1; i <= 4; i++) {
        float k = float(i) / 4.0;
        float w = 1.0 - k * 0.55;
        acc += texture2D(tScene, uv - fromC * k * (0.012 + uSpeed * 0.05)).rgb * w;
        wsum += w;
      }
      col = mix(col, acc / wsum, clamp(uSpeed * (0.25 + r2 * 2.2), 0.0, 0.7));
    }

    // Wide halo plus a horizontal anamorphic streak, tinted cool.
    vec3 bloom = texture2D(tBloom, uv).rgb;
    vec3 streak = vec3(0.0);
    if (uStreak > 0.001) {
      vec2 sx = vec2(uTexel.x * 16.0, 0.0);
      streak += texture2D(tBloom, uv + sx).rgb + texture2D(tBloom, uv - sx).rgb;
      streak += (texture2D(tBloom, uv + sx * 2.6).rgb + texture2D(tBloom, uv - sx * 2.6).rgb) * 0.55;
      streak *= 0.5;
    }

    col += bloom * uBloom + streak * uStreak * vec3(0.55, 0.76, 1.25);
    col = max(col + uFlash, vec3(0.0));
    col *= uExposure;
    col = aces(col);

    // Grade: keep the neon saturated through the tone curve, deepen the shadows.
    float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = mix(vec3(l), col, uSaturation);
    col = clamp((col - 0.5) * uContrast + 0.5, 0.0, 1.0);
    // A whisper of blue in the blacks reads as film rather than crush.
    col += (1.0 - smoothstep(0.0, 0.30, l)) * vec3(0.004, 0.007, 0.016);

    // Vignette (tightens with speed) and grain.
    float vig = smoothstep(1.05, 0.28, sqrt(r2) * 1.18);
    col *= mix(1.0, vig, clamp(uVignette + uSpeed * 0.35, 0.0, 0.9));
    // Grain goes on AFTER the gamma encode: added in linear it was roughly ten
    // times stronger in the shadows than in the lights.
    vec3 outCol = toSRGB(max(col, vec3(0.0)));
    float g1 = fract(sin(dot(uv * uAspect + uTime, vec2(12.9898, 78.233))) * 43758.5453);
    float g2 = fract(sin(dot(uv * uAspect + uTime * 1.7, vec2(39.3467, 11.135))) * 24634.6345);
    outCol += (g1 + g2 - 1.0) * uGrain;

    gl_FragColor = vec4(clamp(outCol, vec3(0.0), vec3(1.0)), 1.0);
  }
`;

/** Classic FXAA (9 taps) on the tone-mapped image; also performs the final upscale. */
const FXAA_FRAG = /* glsl */`
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D tDiffuse;
  uniform vec2 uTexel;

  float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

  void main() {
    vec3 rgbM = texture2D(tDiffuse, vUv).rgb;
    vec3 rgbNW = texture2D(tDiffuse, vUv + vec2(-1.0, -1.0) * uTexel).rgb;
    vec3 rgbNE = texture2D(tDiffuse, vUv + vec2( 1.0, -1.0) * uTexel).rgb;
    vec3 rgbSW = texture2D(tDiffuse, vUv + vec2(-1.0,  1.0) * uTexel).rgb;
    vec3 rgbSE = texture2D(tDiffuse, vUv + vec2( 1.0,  1.0) * uTexel).rgb;
    float lM = luma(rgbM);
    float lNW = luma(rgbNW), lNE = luma(rgbNE), lSW = luma(rgbSW), lSE = luma(rgbSE);
    float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
    float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
    if (lMax - lMin < 0.045) {
      gl_FragColor = vec4(rgbM, 1.0);
      return;
    }
    vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), ((lNW + lSW) - (lNE + lSE)));
    float dirReduce = max((lNW + lNE + lSW + lSE) * 0.03125, 1.0 / 128.0);
    float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
    dir = clamp(dir * rcpDirMin, vec2(-8.0), vec2(8.0)) * uTexel;
    vec3 rgbA = 0.5 * (texture2D(tDiffuse, vUv + dir * (1.0 / 3.0 - 0.5)).rgb
                     + texture2D(tDiffuse, vUv + dir * (2.0 / 3.0 - 0.5)).rgb);
    vec3 rgbB = rgbA * 0.5 + 0.25 * (texture2D(tDiffuse, vUv + dir * -0.5).rgb
                                   + texture2D(tDiffuse, vUv + dir * 0.5).rgb);
    float lB = luma(rgbB);
    gl_FragColor = vec4((lB < lMin || lB > lMax) ? rgbA : rgbB, 1.0);
  }
`;

export class PostFX {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.Camera;

  private quality: Quality = 'high';
  private width = 2;
  private height = 2;

  private quadScene = new THREE.Scene();
  private quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private quad: THREE.Mesh<THREE.PlaneGeometry, THREE.Material>;

  private sceneRT!: THREE.WebGLRenderTarget;
  private ldrRT!: THREE.WebGLRenderTarget;
  private mips: THREE.WebGLRenderTarget[] = [];

  private downMat: THREE.ShaderMaterial;
  private downSmallMat: THREE.ShaderMaterial;
  private upMat: THREE.ShaderMaterial;
  private compositeMat: THREE.ShaderMaterial;
  private fxaaMat: THREE.ShaderMaterial;

  private time = 0;
  /** 0..1.2, drives the radial smear, extra vignette and aberration. */
  speed = 0;
  /** Additive full-frame flash (impacts, pickups). Decays in game code. */
  flash = 0;
  /** Extra exposure multiplier on top of the preset (weather, tunnels). */
  exposureScale = 1;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;

    const mk = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>, extra: THREE.ShaderMaterialParameters = {}) =>
      new THREE.ShaderMaterial({
        vertexShader: VERT,
        fragmentShader,
        uniforms,
        depthTest: false,
        depthWrite: false,
        ...extra,
      });

    this.downMat = mk(DOWN_FRAG, {
      tDiffuse: { value: null }, uTexel: { value: new THREE.Vector2() }, uThreshold: { value: 0.72 }, uKnee: { value: 0.35 },
    });
    this.downSmallMat = mk(DOWN_SMALL_FRAG, { tDiffuse: { value: null }, uTexel: { value: new THREE.Vector2() } });
    this.upMat = mk(UP_FRAG, { tDiffuse: { value: null }, uTexel: { value: new THREE.Vector2() } }, {
      transparent: true, blending: THREE.AdditiveBlending,
    });
    this.compositeMat = mk(COMPOSITE_FRAG, {
      tScene: { value: null }, tBloom: { value: null },
      uTexel: { value: new THREE.Vector2() }, uAspect: { value: new THREE.Vector2(1, 1) },
      uTime: { value: 0 }, uExposure: { value: 1 }, uBloom: { value: 1 }, uStreak: { value: 0 },
      uSaturation: { value: 1.14 }, uContrast: { value: 1.06 }, uGrain: { value: 0.02 },
      uVignette: { value: 0.5 }, uAberration: { value: 0 }, uSpeed: { value: 0 }, uFlash: { value: 0 },
    });
    this.fxaaMat = mk(FXAA_FRAG, { tDiffuse: { value: null }, uTexel: { value: new THREE.Vector2() } });

    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.compositeMat);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);

    const w = Math.max(2, window.innerWidth);
    const h = Math.max(2, window.innerHeight);
    this.setInternalSize(w, h);
    this.setQuality('high');
  }

  setQuality(q: Quality): void {
    this.quality = q;
    const p = PRESETS[q];
    const u = this.compositeMat.uniforms;
    u.uExposure!.value = p.exposure;
    u.uBloom!.value = p.bloom;
    u.uStreak!.value = p.streak;
    u.uSaturation!.value = p.saturation;
    u.uContrast!.value = p.contrast;
    u.uGrain!.value = p.grain;
    u.uVignette!.value = p.vignette;
    u.uAberration!.value = p.aberration;
    this.downMat.uniforms.uThreshold!.value = p.threshold;
    this.downMat.uniforms.uKnee!.value = p.knee;
    this.rebuildMips();
  }

  get currentQuality(): Quality { return this.quality; }

  /** [width, height] of the scene / composite resolution. */
  get internalSize(): [number, number] { return [this.width, this.height]; }

  setSize(w: number, h: number): void { this.setInternalSize(w, h); }

  setInternalSize(w: number, h: number): void {
    const nw = Math.max(320, Math.floor(w));
    const nh = Math.max(180, Math.floor(h));
    if (nw === this.width && nh === this.height) return;
    this.width = nw;
    this.height = nh;
    this.disposeTargets();
    this.sceneRT = new THREE.WebGLRenderTarget(nw, nh, {
      type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      depthBuffer: true, stencilBuffer: false, generateMipmaps: false,
    });
    this.ldrRT = new THREE.WebGLRenderTarget(nw, nh, {
      type: THREE.UnsignedByteType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      depthBuffer: false, stencilBuffer: false, generateMipmaps: false,
    });
    const u = this.compositeMat.uniforms;
    u.uTexel!.value.set(1 / nw, 1 / nh);
    u.uAspect!.value.set(nw / Math.max(1, nh), 1);
    this.rebuildMips();
  }

  private disposeTargets(): void {
    this.sceneRT?.dispose();
    this.ldrRT?.dispose();
    for (const m of this.mips) m.dispose();
    this.mips = [];
  }

  private rebuildMips(): void {
    const n = PRESETS[this.quality].mips;
    if (this.mips.length === n) return;
    for (const m of this.mips) m.dispose();
    this.mips = [];
    for (let i = 0; i < n; i++) {
      const mw = Math.max(2, this.width >> (i + 1));
      const mh = Math.max(2, this.height >> (i + 1));
      this.mips.push(new THREE.WebGLRenderTarget(mw, mh, {
        type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
        depthBuffer: false, stencilBuffer: false, generateMipmaps: false,
      }));
    }
  }

  private blit(mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null): void {
    this.quad.material = mat;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.quadScene, this.quadCam);
  }

  render(dt: number): void {
    this.time += dt;
    const r = this.renderer;
    const prevTarget = r.getRenderTarget();
    const p = PRESETS[this.quality];
    const n = this.mips.length;
    if (n === 0) { r.setRenderTarget(prevTarget); return; }

    // ---- Scene into HDR --------------------------------------------------
    r.setRenderTarget(this.sceneRT);
    r.clear(true, true, false);
    r.render(this.scene, this.camera);

    // ---- Bloom pyramid ---------------------------------------------------
    this.downMat.uniforms.tDiffuse!.value = this.sceneRT.texture;
    this.downMat.uniforms.uTexel!.value.set(1 / this.width, 1 / this.height);
    this.blit(this.downMat, this.mips[0]!);
    for (let i = 1; i < n; i++) {
      const src = this.mips[i - 1]!;
      this.downSmallMat.uniforms.tDiffuse!.value = src.texture;
      this.downSmallMat.uniforms.uTexel!.value.set(1 / src.width, 1 / src.height);
      this.blit(this.downSmallMat, this.mips[i]!);
    }
    for (let i = n - 1; i > 0; i--) {
      const src = this.mips[i]!;
      this.upMat.uniforms.tDiffuse!.value = src.texture;
      this.upMat.uniforms.uTexel!.value.set(1 / src.width, 1 / src.height);
      this.blit(this.upMat, this.mips[i - 1]!);
    }

    // ---- Composite -------------------------------------------------------
    const u = this.compositeMat.uniforms;
    u.tScene!.value = this.sceneRT.texture;
    u.tBloom!.value = this.mips[0]!.texture;
    u.uTime!.value = this.time;
    u.uExposure!.value = p.exposure * this.exposureScale;
    u.uSpeed!.value = this.speed;
    u.uFlash!.value = this.flash;
    if (p.aa) {
      this.blit(this.compositeMat, this.ldrRT);
      this.fxaaMat.uniforms.tDiffuse!.value = this.ldrRT.texture;
      this.fxaaMat.uniforms.uTexel!.value.set(1 / this.width, 1 / this.height);
      this.blit(this.fxaaMat, null);
    } else {
      this.blit(this.compositeMat, null);
    }
    r.setRenderTarget(prevTarget);
  }

  dispose(): void {
    this.disposeTargets();
    this.quad.geometry.dispose();
    for (const m of [this.downMat, this.downSmallMat, this.upMat, this.compositeMat, this.fxaaMat]) m.dispose();
  }
}
