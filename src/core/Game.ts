/**
 * NEON MERIDIAN — game orchestrator.
 *
 * Fixed 120 Hz simulation with interpolated rendering, chunked city streaming,
 * planar wet-road reflections, bloom + ACES post chain, procedural audio and the
 * Playgama bridge lifecycle.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { FixedStepLoop } from './fixedStep.ts';
import { InputManager } from './input.ts';
import { PerfMonitor } from './perf.ts';
import { ChaseCamera } from './camera.ts';
import { Vehicle } from '../physics/vehicle/Vehicle.ts';
import { getCarDef, CAR_DEFS, carLook, type CarDef } from '../vehicle/carDefs.ts';
import { CarVisual } from '../render/carVisual.ts';
import { loadCarModel, type CarModel } from '../vehicle/carModel.ts';
import { HUD, type MapMarker } from '../ui/hud.ts';
import { Menu, type MenuState, type Screen } from '../ui/menu.ts';
import { Bridge } from '../platform/bridge.ts';
import { buildTextures, type TextureBundle } from '../render/textures.ts';
import { buildKitTextures, type KitTextures } from '../render/kitTextures.ts';
import { loadRealAssets, type RealAssets } from '../render/assets.ts';
import { createSky, createNeonEnvironment, type Sky } from '../render/skyv2.ts';
import { createCityMaterials, type CityMaterials } from '../world/materials.ts';
import { generateLayout, DISTRICTS, type CityLayout } from '../world/layout.ts';
import { buildTerrainMesh, terrainY } from '../world/terrain.ts';
import { CityStreamer } from '../world/streamer.ts';
import { FarCity } from '../world/farCity.ts';
import { Lift } from '../world/lift.ts';
import { WetGround, REFLECT_LAYER } from '../render/reflection.ts';
import { Rain } from '../render/rain.ts';
import { SkidMarks } from '../render/skidmarks.ts';
import { PostFX, type Quality } from '../render/pipeline.ts';
import { WorldContent } from '../game/content.ts';
import { Traffic } from '../game/traffic.ts';
import { Crowd } from '../game/crowd.ts';
import { SaveManager, type SaveData } from '../game/save.ts';
import { AudioEngine } from '../audio/audio.ts';
import { setLanguage, t } from '../i18n/i18n.ts';

const PHYSICS_HZ = 120;
const PHYSICS_DT = 1 / PHYSICS_HZ;

type GpuTier = 'discrete' | 'integrated' | 'software';

/**
 * What class of GPU is driving the frame. "Auto" quality has to start from
 * something, and a preset tuned on a discrete card is unplayable on graphics
 * built into a laptop CPU: the regulator can scale resolution down, but it
 * cannot take away bloom passes or shadow-map pixels.
 */
function detectGpuTier(renderer: THREE.WebGLRenderer): GpuTier {
  const gl = renderer.getContext();
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const name = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
  if (/swiftshader|llvmpipe|software/i.test(name)) return 'software';
  if (/nvidia|geforce|rtx|quadro|radeon rx|radeon pro|apple m[1-9]|arc\(tm\)|arc\(a\)|firepro/i.test(name)) {
    return 'discrete';
  }
  if (/intel|iris|radeon\(tm\) graphics|vega|mali|adreno|apple gpu/i.test(name)) return 'integrated';
  // Unknown: assume it can carry the full preset. The regulator scales back if not.
  return 'discrete';
}

type Mode = 'free' | 'time' | 'drift';
type Phase = 'title' | 'driving' | 'paused' | 'results';

export class Game {
  private bridge: Bridge;
  private canvas: HTMLCanvasElement;

  private renderer!: THREE.WebGLRenderer;
  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;
  private loop!: FixedStepLoop;
  private input!: InputManager;
  private perf!: PerfMonitor;
  private chase!: ChaseCamera;
  private hud!: HUD;
  private menu!: Menu;
  private audio = new AudioEngine();
  private post!: PostFX;
  private sky!: Sky;
  private wet!: WetGround;
  private rain!: Rain;
  private skid!: SkidMarks;
  /** QA-only: overrides sampled input so the capture harness can provoke a slide. */
  private forcedInput: { throttle: number; brake: number; steer: number; handbrake: number } | null = null;

  private world!: RAPIER.World;
  private vehicle!: Vehicle;
  private carVisual!: CarVisual;
  private carFill!: THREE.PointLight;
  private carDef!: CarDef;
  /** Blender-built shells by car id; a car missing from here uses its lofted shell. */
  private carModels = new Map<string, CarModel>();
  private carEnv: THREE.Texture | null = null;
  private kit!: KitTextures;
  private gpuTier: GpuTier = 'discrete';
  private layout!: CityLayout;
  /** Photographic CC0 material + HDRI. Empty when the fetch step was skipped. */
  private assets!: RealAssets;
  private tex!: TextureBundle;
  private mats!: CityMaterials;
  private streamer!: CityStreamer;
  private farCity!: FarCity;
  private lifts: Lift[] = [];
  private content!: WorldContent;
  private traffic!: Traffic;
  private crowd!: Crowd;
  private save!: SaveManager;

  private phase: Phase = 'title';
  private mode: Mode = 'free';
  private platformPaused = false;
  private paused = false;
  private elapsed = 0;

  private renderPos = new THREE.Vector3();
  private renderQuat = new THREE.Quaternion();
  private prevPos = new THREE.Vector3();
  /** Car centre at the previous rendered frame, for the crowd's swept hit test. */
  private prevCarPos = new THREE.Vector3();
  private prevQuat = new THREE.Quaternion();
  private vel = new THREE.Vector3();

  private mapMarkers: MapMarker[] = [];
  private markerPool: MapMarker[] = [];
  private shardsThisRun = 0;
  private gateIndex = 0;
  private runTime = 0;
  private countdown = 0;
  private driftScore = 0;
  private driftTimer = 0;
  private lastAd = 0;
  private hintTimer = 0;
  private rafReady = false;
  private freeCam: { p: THREE.Vector3; t: THREE.Vector3 } | null = null;
  /**
   * 0 chase · 1 close chase · 2 far chase · 3 hood (1st person) · 4 cockpit.
   * The first-person eyes are in car space (x right, y up, -z forward) measured
   * from the rigid-body origin, so they track the chassis pitch and roll.
   */
  private viewMode = 0;
  private static readonly VIEWS = ['CHASE', 'CLOSE', 'FAR', 'HOOD CAM', 'COCKPIT'] as const;
  private fpEye = new THREE.Vector3();

  private dbgNoPost = false;
  private dbgNoHud = false;
  private quality: Quality | 'auto' = 'high';
  private lastAppliedScale = 1;

  // Scratch for camera collision.
  private rayFrom = new THREE.Vector3();
  private rayDir = new THREE.Vector3();
  private ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });

  constructor(canvas: HTMLCanvasElement, bridge: Bridge) {
    this.canvas = canvas;
    this.bridge = bridge;
  }

  // -------------------------------------------------------------------------
  // Boot
  // -------------------------------------------------------------------------

  async init(onProgress: (pct: number) => void): Promise<void> {
    await RAPIER.init();
    onProgress(12);

    // QA switches used by the flicker bisect harness (no effect in normal play).
    const qs = new URLSearchParams(location.search);
    const dbgNoMirror = qs.get('nomirror') === '1';
    const dbgNoPost = qs.get('nopost') === '1';
    const dbgNoHud = qs.get('nohud') === '1';
    const dbgNoShadow = qs.get('noshadow') === '1';

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: false,
      powerPreference: 'high-performance',
      stencil: false,
      alpha: false,
      // REQUIRED. The HUD mutates the DOM every frame (speed, rpm, minimap), and a
      // DOM mutation can make the compositor produce an extra frame between two
      // rAF callbacks. Without a preserved drawing buffer that second composite
      // reads the already-cleared back buffer and presents a fully BLACK canvas —
      // the "screen goes black every second" bug. Preserving costs one buffer copy
      // and makes the presented frame immune to compositor scheduling.
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.gpuTier = detectGpuTier(this.renderer);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.shadowMap.enabled = !dbgNoShadow;
    // r187 removed PCFSoftShadowMap; PCFShadowMap is the supported soft variant.
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.info.autoReset = false;
    onProgress(18);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.12, 1400);
    this.scene.add(this.camera);

    // Photographic CC0 material first: everything downstream (materials, sky IBL,
    // facade atlases) can then be built around real surface data instead of
    // invented colour.
    this.assets = await loadRealAssets(this.renderer, (p) => onProgress(18 + p * 22));
    onProgress(40);

    // Textures are the heaviest synchronous step (canvas generation).
    this.tex = buildTextures(undefined, this.assets);
    // Street-level kit: lit shop interiors and legible neon signage. It
    // re-points the bundle's sign atlases, so it runs before the city materials.
    this.kit = buildKitTextures(this.tex);
    onProgress(50);

    this.sky = createSky(this.renderer);
    this.sky.mesh.layers.enable(REFLECT_LAYER);
    this.scene.add(this.sky.mesh);
    // The visible dome stays procedural — it is authored to sit behind this
    // skyline. The *lighting* probe comes from the HDRI, so every PBR surface
    // reflects a real photographed night sky instead of an invented gradient.
    // The sky is its own light probe: baked once, prefiltered, shared by every PBR
    // material. It replaces the downloaded panorama of an unrelated city.
    const env = this.sky.env;
    this.scene.environment = env;
    // A second probe for the car only: the sky is nearly black, so paint needs a
    // canyon of neon to reflect or it reads as flat plastic.
    this.carEnv = createNeonEnvironment(this.renderer, env);
    // Fog colour has to sit well above the masonry albedo or the far end of every
    // street reads as a black hole instead of glowing haze. The density is set so
    // ~200 m is half-veiled and ~450 m is fully veiled: dense enough for aerial
    // perspective, thin enough that you can still read the road and the skyline
    // ahead, which is what a racing game actually needs.
    this.scene.fog = new THREE.FogExp2(0x0e1220, 0.0033);
    onProgress(54);

    this.mats = createCityMaterials(this.tex, env);
    onProgress(58);

    // Ground: the base terrain surface, draped from the same height function the
    // road mesh and the physics heightfield use. It fills block interiors and
    // everything past the street grid, so the city never shows a hole.
    const groundMat = new THREE.MeshStandardMaterial({
      map: this.tex.asphalt.map,
      normalMap: this.tex.asphalt.normal,
      roughness: 0.92,
      metalness: 0.1,
      color: 0x24262d,
      envMap: env,
      envMapIntensity: 0.25,
    });
    // Draw the terrain after everything that stands on it. Shaded first, it was
    // fully lit and then covered by road, pavement and foundations: a wasted
    // full-screen pass of the most expensive material in the frame.
    const ground = new THREE.Mesh(buildTerrainMesh(), groundMat);
    ground.renderOrder = 500;
    ground.receiveShadow = true;
    ground.name = 'ground';
    ground.matrixAutoUpdate = false;
    ground.updateMatrix();
    this.scene.add(ground);

    this.layout = generateLayout();
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.world.timestep = PHYSICS_DT;
    this.streamer = new CityStreamer(this.layout, this.scene, RAPIER, this.world, this.mats, this.tex);
    // Everything outside the streamed disc, as plain boxes: from the air the
    // city has to continue past the edge of the fully built tiles.
    this.farCity = new FarCity(this.scene, this.layout, this.mats, 2, 4);
    this.lifts = this.layout.towers.map((t) => new Lift(RAPIER, this.world, t));
    onProgress(64);

    // The whole roster is about 900 KB and decode is trivial, so it is all in
    // memory before the garage can be opened: switching cars stays synchronous.
    await Promise.all(CAR_DEFS.map(async (d) => {
      const model = await loadCarModel(d.id);
      if (model) this.carModels.set(d.id, model);
    }));
    this.carDef = getCarDef('kestrel_gt');
    this.vehicle = new Vehicle(RAPIER, this.world, this.carDef.tuning, {
      pos: { x: this.layout.spawn.x, y: this.layout.spawn.y + 1.15, z: this.layout.spawn.z },
      yaw: this.layout.spawn.yaw,
    });
    this.carVisual = new CarVisual(
      this.scene, this.carDef.shape, carLook(this.carDef, undefined, this.carEnv), this.carModels.get(this.carDef.id) ?? null,
    );
    // Soft fill that follows the car so the paint reads at night (cheaper than
    // lighting every streetlight for real).
    this.carFill = new THREE.PointLight(0xffe3c4, 20, 16, 1.5);
    this.scene.add(this.carFill);
    onProgress(72);

    this.content = new WorldContent(this.layout, this.scene);
    this.content.setActiveGate(0);
    const noTraffic = new URLSearchParams(location.search).get('notraffic') === '1';
    this.traffic = new Traffic(this.layout, this.scene, RAPIER, this.world, 1234, noTraffic, this.carEnv);
    this.crowd = new Crowd(this.layout, this.scene, RAPIER, this.world, 991);
    onProgress(80);

    this.buildLights();
    onProgress(84);

    this.rain = new Rain(this.scene);
    this.skid = new SkidMarks(this.scene);
    this.wet = new WetGround(this.renderer, this.tex.puddle, this.tex.noise, this.scene);
    this.wet.setFogColor(new THREE.Color(0x241a34));
    if (dbgNoMirror) this.wet.enabled = false;
    onProgress(88);

    this.post = new PostFX(this.renderer, this.scene, this.camera);
    this.dbgNoPost = dbgNoPost;
    this.dbgNoHud = dbgNoHud;
    onProgress(92);

    this.chase = new ChaseCamera(this.camera);
    this.chase.collision = (from, to) => this.cameraRay(from, to);
    this.chase.reset(
      new THREE.Vector3(this.layout.spawn.x, this.layout.spawn.y + 1, this.layout.spawn.z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0, this.layout.spawn.yaw, 0)),
    );

    this.input = new InputManager(this.bridge);
    this.perf = new PerfMonitor();
    this.perf.minResScale = 0.55;
    this.hud = new HUD(this.layout);
    this.save = new SaveManager(this.bridge);
    const saved = await this.save.load();
    this.buildMenu();
    this.applySave(saved);
    onProgress(96);

    // Stream the spawn tiles before the first frame so nothing pops in.
    const spawn = new THREE.Vector3(this.layout.spawn.x, 0, this.layout.spawn.z);
    this.streamer.prime(spawn, 40);
    this.hud.setVisible(false);
    this.menu.show('title');
    onProgress(99);

    this.wireLifecycle();
    // Dev/QA hooks (harmless in production, used by the headless capture harness).
    const w = window as unknown as Record<string, unknown>;
    w.__play = (mode: string = 'free') => this.startRun(mode as Mode);
    w.__setQuality = (q: Quality | 'auto') => {
      this.quality = q;
      this.save.save({ quality: q });
      this.post.setQuality(q === 'auto' ? this.autoPreset() : q);
      this.applyQualitySideEffects(q);
      this.renderMenu();
    };
    w.__scene = this.scene;
    // QA: the live instance, so a harness can time or toggle individual subsystems.
    w.__game = this;
    /**
     * QA: mean cost of one rendered frame in ms, measured back-to-back with a GPU
     * sync at the end. Unlike an FPS reading this is independent of the display's
     * refresh cap, so it answers "could this frame fit in 120 Hz?" (8.3 ms).
     */
    w.__bench = (frames = 30) => {
      this.loop.stop();
      const gl = this.renderer.getContext();
      const px = new Uint8Array(4);
      this.render(1, 1 / 60);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const t0 = performance.now();
      for (let i = 0; i < frames; i++) this.render(1, 1 / 60);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const ms = (performance.now() - t0) / frames;
      this.loop.start();
      return +ms.toFixed(2);
    };
    /** QA: switch expensive stages at runtime so their cost can be isolated. */
    w.__toggle = (name: string, on: boolean) => {
      if (name === 'post') this.dbgNoPost = !on;
      else if (name === 'mirror') this.wet.enabled = on;
      else if (name === 'shadow') {
        const moon = this.scene.userData.moon as THREE.DirectionalLight;
        if (moon) moon.castShadow = on;
      }
    };
    w.__hud = (on: boolean) => this.hud.setVisible(on);
    w.__boost = (v: number) => {
      const f = new THREE.Vector3(0, 0, -1).applyQuaternion(this.vehicle.renderCur.quat);
      this.vehicle.body.setLinvel({ x: f.x * v, y: 0, z: f.z * v }, true);
    };
    w.__teleport = (x: number, z: number, yaw = 0) => {
      this.vehicle.reset({ pos: { x, y: terrainY(x, z) + 1.15, z }, yaw });
      this.skid.breakTrail();
      this.settleCar(40);
    };
    w.__probe = () => {
      const t = this.vehicle.body.translation();
      const ray = new RAPIER.Ray({ x: t.x, y: t.y + 4, z: t.z }, { x: 0, y: -1, z: 0 });
      const hit = this.world.castRay(ray, 30, true, undefined, undefined, undefined, this.vehicle.body);
      const down = this.world.castRay(new RAPIER.Ray({ x: t.x, y: t.y, z: t.z }, { x: 0, y: -1, z: 0 }), 30, true, undefined, undefined, undefined, this.vehicle.body);
      return {
        body: { x: +t.x.toFixed(2), y: +t.y.toFixed(2), z: +t.z.toFixed(2) },
        vel: this.vehicle.body.linvel(),
        colliders: this.world.colliders.len(),
        bodies: this.world.bodies.len(),
        hitAbove: hit ? +hit.timeOfImpact.toFixed(2) : null,
        hitBelow: down ? +down.timeOfImpact.toFixed(2) : null,
        hitCollider: down ? down.collider.handle : null,
        gravity: this.world.gravity,
        timestep: this.world.timestep,
      };
    };
    w.__freecam = (x: number, y: number, z: number, tx: number, ty: number, tz: number) => {
      this.freeCam = { p: new THREE.Vector3(x, y, z), t: new THREE.Vector3(tx, ty, tz) };
    };
    /**
     * Park the camera on a sphere around the car, in car space, so a capture can
     * frame the body from any angle without knowing where the car ended up.
     */
    w.__orbit = (dx: number, dy: number, dz: number, lookY = 0.75) => {
      const t = this.vehicle.body.translation();
      const q = this.vehicle.body.rotation();
      const quat = new THREE.Quaternion(q.x, q.y, q.z, q.w);
      const off = new THREE.Vector3(dx, dy, dz).applyQuaternion(quat);
      const p = new THREE.Vector3(t.x, t.y, t.z).add(off);
      const look = new THREE.Vector3(0, lookY, 0).applyQuaternion(quat)
        .add(new THREE.Vector3(t.x, t.y, t.z));
      this.freeCam = { p, t: look };
    };
    w.__nofreecam = () => { this.freeCam = null; };
    w.__drive = (throttle = 0, steer = 0, handbrake = 0, brake = 0) => {
      this.forcedInput = throttle === 0 && steer === 0 && handbrake === 0 && brake === 0
        ? null
        : { throttle, steer, handbrake, brake };
    };
    w.__flight = (on: boolean) => { if (on) this.vehicle.startFlight(); else this.vehicle.stopFlight(); };
    w.__alt = (y: number) => { if (this.vehicle.flight.active) this.vehicle.flight.targetY = y; };
    // Place the car at an exact pose (used to stage a rooftop landing without
    // dropping it inside the building it is about to land on).
    w.__place = (x: number, y: number, z: number, yaw = 0) => {
      this.vehicle.body.setTranslation({ x, y, z }, true);
      this.vehicle.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
      this.vehicle.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this.vehicle.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      this.vehicle.reset({ pos: { x, y, z }, yaw });
      this.vehicle.body.setTranslation({ x, y, z }, true);
    };
    /**
     * Advance the simulation synchronously, without rendering.
     *
     * The headless harness renders at 2-4 fps and the fixed-step loop is capped
     * at 5 catch-up steps per frame, so a "wait 40 frames" test only simulates
     * ~1.7 s. That makes controller settling tests either crawl or lie. This runs
     * the real fixed step in a tight loop instead.
     */
    w.__advance = (seconds: number) => {
      const dt = PHYSICS_DT;
      const n = Math.min(4000, Math.max(1, Math.round(seconds / dt)));
      for (let i = 0; i < n; i++) {
        this.stepPhysics(dt);
      }
      return n;
    };
    w.__interact = () => this.interact();
    w.__breakables = () => this.streamer.breakables.stats();
    w.__lift = () => this.lifts.map((l) => ({ x: l.spec.x, z: l.spec.z, floor: l.floorIndex, aboard: l.aboard, top: +l.topY.toFixed(2) }));
    w.__layout = this.layout;
    w.__stats = () => {
      const names: Record<string, number> = {};
      let meshes = 0;
      this.scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) {
          meshes++;
          const k = m.name || 'unnamed';
          names[k] = (names[k] ?? 0) + 1;
        }
      });
      return { meshes, names, props: this.layout.props.length, buildings: this.layout.buildings.length };
    };
    this.applyCanvas();
    this.render(1, 1 / 60);
    onProgress(100);
  }

  private buildLights(): void {
    // A night city is lit by thousands of windows and signs bouncing off haze,
    // not by a moon. The sky is the light probe (render/skyv2.ts) and a night sky
    // is nearly black, so the hemisphere term carries the city's own glow: it is
    // what keeps masonry legible, and what the wet road reflects. The sky colour
    // is a blue-grey and the ground colour a dim warm violet, so surfaces are
    // modelled by two directions of light instead of one flat purple fill.
    const hemi = new THREE.HemisphereLight(0x8fa0cf, 0x5a3652, 3.4);
    this.scene.add(hemi);

    // Omnidirectional lift with a slight violet bias — stands in for the sign
    // glow a street canyon bounces back onto every surface.
    const bounce = new THREE.AmbientLight(0x8a7aa6, 0.85);
    this.scene.add(bounce);

    // The "moon" is a soft key from above: it is what gives sills, mullions,
    // awnings and kerbs a shadowed side now that the street has relief.
    const moon = new THREE.DirectionalLight(0xbfd0ff, 1.15);
    moon.position.set(-90, 130, -60);
    moon.castShadow = true;
    moon.shadow.mapSize.set(2048, 2048);
    moon.shadow.camera.near = 1;
    moon.shadow.camera.far = 320;
    moon.shadow.camera.left = -60;
    moon.shadow.camera.right = 60;
    moon.shadow.camera.top = 60;
    moon.shadow.camera.bottom = -60;
    moon.shadow.bias = -0.0006;
    moon.shadow.normalBias = 0.035;
    this.scene.add(moon);
    this.scene.add(moon.target);
    this.scene.userData.moon = moon;

    // Cyan rim from the opposite side keeps building edges readable and gives
    // the cool/warm split the neon palette is built on.
    const rim = new THREE.DirectionalLight(0x6fd0ff, 0.7);
    rim.position.set(70, 40, 80);
    this.scene.add(rim);
  }

  private applySave(s: SaveData): void {
    setLanguage(s.language);
    this.quality = s.quality;
    this.post.setQuality(s.quality === 'auto' ? this.autoPreset() : s.quality);
    this.applyQualitySideEffects(s.quality);
    this.audio.setMuted(s.muted);
    this.vehicle.assistsEnabled = s.assists;
    this.applyWeather(s.weather);
    this.setCar(s.selected, s.paint, false);
  }

  private buildMenu(): void {
    this.menu = new Menu({
      onPlay: () => this.startRun('free'),
      onRace: (m) => this.startRun(m === 'time' ? 'time' : 'drift'),
      onGarage: () => this.openMenu('garage'),
      onSettings: () => this.openMenu('settings'),
      onCredits: () => this.openMenu('credits'),
      onBack: () => {
        if (this.phase === 'paused') this.openMenu('pause');
        else this.openMenu('title');
      },
      onResume: () => this.resume(),
      onRestart: () => this.startRun(this.mode),
      onQuit: () => this.quitToTitle(),
      onSelectCar: (id) => this.setCar(id, this.save.current.paint, true),
      onBuyCar: (id) => this.buyCar(id),
      onPaint: (c) => {
        this.save.save({ paint: c });
        this.setCar(this.save.current.selected, c, false);
      },
      onQuality: (q) => {
        this.quality = q;
        this.save.save({ quality: q });
        this.post.setQuality(q === 'auto' ? this.autoPreset() : q);
        this.applyQualitySideEffects(q);
      },
      onAssists: (on) => {
        this.vehicle.assistsEnabled = on;
        this.save.save({ assists: on });
        this.renderMenu();
      },
      onLanguage: (l) => {
        setLanguage(l);
        this.save.save({ language: l });
        this.renderMenu();
        this.hud.dispose();
        this.hud = new HUD(this.layout);
      },
      onMute: (m) => {
        this.audio.setMuted(m);
        this.save.save({ muted: m });
        this.renderMenu();
      },
      onWeather: (w) => {
        this.applyWeather(w);
        this.save.save({ weather: w });
        this.renderMenu();
      },
    });
  }

  private renderMenu(): void {
    const s = this.save.current;
    const state: MenuState = {
      cars: CAR_DEFS,
      owned: s.owned,
      selected: s.selected,
      currency: s.currency,
      paints: [0xe8ecf2, 0x14161c, 0xff2fbe, 0x22e6ff, 0x8a5cff, 0xff7a2a, 0x2bffa8, 0xffb020],
      paint: s.paint >= 0 ? s.paint : this.carDef.paint,
      quality: s.quality,
      assists: s.assists,
      language: s.language,
      muted: s.muted,
      weather: s.weather,
      shards: s.shards.length,
      shardTotal: this.content.shards.length,
      bestTime: s.bestTime,
      bestDrift: s.bestDrift,
    };
    this.menu.render(state);
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  private wireLifecycle(): void {
    this.bridge.onPauseChanged = (reason, paused) => {
      if (reason === 'platform' || reason === 'visibility') {
        this.platformPaused = paused;
        if (paused) this.input.clearAll();
      }
      if (reason === 'audio') {
        this.audio.setMuted(paused);
      }
      if (reason === 'ad') {
        this.paused = paused;
        this.audio.setMuted(paused || this.save.current.muted);
        if (!paused) this.audio.resume();
      }
    };
    this.bridge.onAdState('interstitial_state_changed', (state) => {
      const open = state === 'opened';
      this.paused = open;
      this.audio.setMuted(open || this.save.current.muted);
      if (!open) this.audio.resume();
    });

    this.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      const status = document.getElementById('boot-status');
      if (status) status.textContent = 'Graphics context lost — please refresh';
    });

    window.addEventListener('resize', this.onResize);

    // First real gesture unlocks audio.
    const unlock = () => { void this.audio.start(); };
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });

    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape') {
        e.preventDefault();
        if (this.phase === 'driving') this.pause();
        else if (this.phase === 'paused') this.resume();
      }
      if (e.code === 'F3') { e.preventDefault(); this.hud.togglePerf(); }
    });

    this.input.setOnAction((a) => {
      if (a === 'pause' && this.phase === 'driving') this.pause();
      if (a === 'resetCar' && this.phase === 'driving') this.resetCar();
      if (a === 'mute') {
        const m = !this.audio.isMuted;
        this.audio.setMuted(m);
        this.save.save({ muted: m });
        this.hud.toast(m ? t('muted') : t('audio'));
      }
      if (a === 'camera') this.cycleCamera();
      if (a === 'flight' && this.phase === 'driving') this.toggleFlight();
      if (a === 'interact' && this.phase === 'driving') this.interact();
    });

    // Platform ad break at a natural stop: only when returning to the title.
    this.bridge.onAdState('rewarded_state_changed', () => { /* reserved */ });
  }

  private openMenu(screen: Screen): void {
    this.menu.show(screen);
    this.renderMenu();
    this.input.enabled = false;
    this.input.clearAll();
    if (screen !== 'pause') {
      this.hud.setVisible(false);
    }
  }

  private closeMenu(): void {
    this.menu.show('none');
    this.input.enabled = true;
  }

  private startRun(mode: Mode): void {
    this.mode = mode;
    this.closeMenu();
    this.phase = 'driving';
    this.paused = false;
    this.hud.setVisible(true);
    this.hud.setMode(mode === 'time' ? t('timeTrial') : mode === 'drift' ? `${t('drift')} ZONE` : t('freeRoam'));
    this.hud.setObjective(t('collect'), t('freeRoam'), '');
    this.hud.setProgress(0);
    this.content.reset();
    this.shardsThisRun = 0;
    this.gateIndex = 0;
    this.runTime = 0;
    this.driftScore = 0;
    this.driftTimer = 0;
    this.hintTimer = 0;
    this.resetCar();

    if (mode === 'time') {
      this.content.showGates(true);
      this.content.setActiveGate(0);
      this.countdown = 3.4;
      this.hud.setObjective(t('timeTrial'), t('reach'), `0 / ${this.content.gates.length}`);
    } else if (mode === 'drift') {
      this.driftTimer = 60;
      this.countdown = 2.2;
      this.hud.setObjective(`${t('drift')} ZONE`, 'Hold the slide', '60.0s');
    } else {
      this.countdown = 0;
      this.hud.setObjective(t('objective'), t('collect'), `0 / ${this.content.shards.length}`);
    }
    this.audio.start().catch(() => { /* audio is optional */ });
    this.bridge.levelStarted(mode);
    this.chase.reset(this.renderPos, this.renderQuat);
    this.applyViewMode();
  }

  private pause(): void {
    this.phase = 'paused';
    this.paused = true;
    this.openMenu('pause');
    this.audio.suspend();
  }

  private resume(): void {
    this.phase = 'driving';
    this.paused = false;
    this.closeMenu();
    this.hud.setVisible(true);
    this.audio.resume();
  }

  private quitToTitle(): void {
    this.phase = 'title';
    this.paused = false;
    this.hud.setVisible(false);
    this.openMenu('title');
    this.audio.resume();
    this.maybeAd();
  }

  private finishRun(): void {
    this.phase = 'results';
    this.paused = true;
    this.hud.setVisible(false);
    const s = this.save.current;
    const reward = this.mode === 'time' ? 900 : Math.round(this.driftScore * 0.2);
    const patch: Partial<SaveData> = { currency: s.currency + reward };
    if (this.mode === 'time' && (s.bestTime == null || this.runTime < s.bestTime)) {
      patch.bestTime = this.runTime;
    }
    if (this.mode === 'drift' && this.driftScore > s.bestDrift) patch.bestDrift = Math.round(this.driftScore);
    this.save.save(patch);
    this.openMenu('results');
    this.renderMenu();
    this.bridge.levelCompleted(this.mode);
    this.maybeAd();
  }

  private maybeAd(): void {
    const now = performance.now();
    if (now - this.lastAd < 180000) return;
    if (!this.bridge.ads.interstitial) return;
    this.lastAd = now;
    this.audio.setMuted(true);
    this.bridge.showInterstitial('run_end');
    window.setTimeout(() => {
      if (!this.save.current.muted) this.audio.setMuted(false);
    }, 4000);
  }

  /**
   * Settle the suspension before the first visible frame. Without this the car
   * visibly drops on spawn (and a slow first frame can leave it mid-air).
   */
  private settleCar(steps = 70): void {
    this.vehicle.input.throttle = 0;
    this.vehicle.input.brake = 0;
    this.vehicle.input.steer = 0;
    this.vehicle.input.handbrake = 0;
    this.vehicle.input.nitro = 0;
    for (let i = 0; i < steps; i++) {
      this.vehicle.step(PHYSICS_DT);
      this.world.step();
    }
    this.vehicle.snapshotForRender();
    this.vehicle.snapshotForRender();
  }

  private resetCar(): void {
    this.vehicle.stopFlight();
    const spawn = this.layout.spawn;
    this.vehicle.reset({ pos: { x: spawn.x, y: spawn.y + 1.15, z: spawn.z }, yaw: spawn.yaw });
    this.skid?.breakTrail();
    this.settleCar();
    this.chase.reset(
      new THREE.Vector3(spawn.x, spawn.y + 1, spawn.z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0, spawn.yaw, 0)),
    );
  }

  /** Context action: ride the lift if the car is on the platform. */
  private interact(): void {
    const p = this.vehicle.body.translation();
    const lift = this.lifts.find((l) => l.aboard) ?? Lift.nearest(this.lifts, p.x, p.z, 14);
    if (!lift) return;
    if (lift.aboard) lift.request(1);
    else this.hud.toast(t('liftAboard'));
  }

  /** Engage or cut hover flight. */
  private toggleFlight(): void {
    if (this.vehicle.flight.active) {
      this.vehicle.stopFlight();
      this.hud.toast(t('flightOff'));
    } else {
      this.vehicle.startFlight();
      this.hud.toast(t('flightOn'));
    }
  }

  private cycleCamera(): void {
    this.viewMode = (this.viewMode + 1) % Game.VIEWS.length;
    this.applyViewMode();
    this.hud.toast(`VIEW · ${Game.VIEWS[this.viewMode]}`);
  }

  private applyViewMode(): void {
    const firstPerson = this.viewMode >= 3;
    switch (this.viewMode) {
      case 0: this.chase.followDist = 6.4; this.chase.followHeight = 2.45; this.chase.lookAhead = 7.2; break;
      case 1: this.chase.followDist = 4.6; this.chase.followHeight = 1.95; this.chase.lookAhead = 6.0; break;
      case 2: this.chase.followDist = 10.8; this.chase.followHeight = 4.1; this.chase.lookAhead = 9.5; break;
      default: break;
    }
    // First person gets a narrower lens than the chase cameras, not a wider
    // one: at 74° the cabin's frame shrinks to a letterbox and the road bends.
    this.chase.baseFov = firstPerson ? 64 : 67;
    this.chase.resetFirstPerson();
    // The hood cam keeps the whole car: the bonnet in frame is what makes the
    // view read as "sitting in the car". The cockpit hides the outer shell and
    // glass only — the cabin furniture is the point of that view.
    this.carVisual?.setBodyVisible(true);
    this.carVisual?.setVisible(true);
    this.carVisual?.setCockpitMode(this.viewMode === 4);
  }

  private setCar(id: string, paint: number, persist: boolean): void {
    const def = getCarDef(id);
    if (!this.save.current.owned.includes(id)) return;
    const bodyPaint = paint >= 0 ? paint : def.paint;
    this.carDef = def;
    this.carVisual?.dispose();
    this.vehicle?.dispose();
    this.vehicle = new Vehicle(RAPIER, this.world, def.tuning, {
      pos: { x: this.layout.spawn.x, y: this.layout.spawn.y + 1.15, z: this.layout.spawn.z },
      yaw: this.layout.spawn.yaw,
    });
    this.vehicle.assistsEnabled = this.save.current.assists;
    this.carVisual = new CarVisual(
      this.scene, def.shape, carLook(def, bodyPaint, this.carEnv), this.carModels.get(id) ?? null,
    );
    if (persist) {
      this.save.save({ selected: id, paint });
    }
    this.chase?.reset(
      new THREE.Vector3(this.layout.spawn.x, this.layout.spawn.y + 1, this.layout.spawn.z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0, this.layout.spawn.yaw, 0)),
    );
    this.renderMenu();
  }

  private buyCar(id: string): void {
    const def = getCarDef(id);
    const s = this.save.current;
    if (s.owned.includes(id) || s.currency < def.price) return;
    this.save.save({ currency: s.currency - def.price, owned: [...s.owned, id], selected: id });
    this.setCar(id, s.paint, false);
    this.hud.toast(`${def.name} UNLOCKED`, true);
    this.renderMenu();
  }

  private applyWeather(w: 'clear' | 'rain' | 'fog'): void {
    const fog = this.scene.fog as THREE.FogExp2;
    if (w === 'rain') {
      fog.density = 0.0055;
      fog.color.setHex(0x161c2c);
      this.rain.setIntensity(1);
      this.wet.setWeather(1.35, 1.75);
      this.sky.setWeather(1, 0.4);
      this.renderer.toneMappingExposure = 1;
    } else if (w === 'fog') {
      fog.density = 0.0125;
      fog.color.setHex(0x232840);
      this.rain.setIntensity(0);
      this.wet.setWeather(1.1, 1.3);
      this.sky.setWeather(0.15, 1);
      this.renderer.toneMappingExposure = 1;
    } else {
      fog.density = 0.0033;
      // The fog is the city's own haze: a luminous violet, the family of the
      // horizon glow. Distance has to get brighter than the masonry, not
      // blacker, or every long street ends in a hole.
      fog.color.setHex(0x352752);
      this.rain.setIntensity(0);
      this.wet.setWeather(0.85, 1.35);
      this.sky.setWeather(0, 0.3);
    }
    // Humid air scatters more light, so the lamps' cones grow with the weather.
    this.mats.shaft.uniforms.uDensity.value = w === 'rain' ? 3.4 : w === 'fog' ? 4.2 : 2.2;
    this.wet?.setFogColor(fog.color);
  }

  /** The preset "auto" starts from on this machine; the regulator only scales from there. */
  private autoPreset(): Quality {
    return this.gpuTier === 'integrated' ? 'medium' : this.gpuTier === 'software' ? 'low' : 'high';
  }

  private applyQualitySideEffects(q: Quality | 'auto'): void {
    const isAuto = q === 'auto';
    const eff: Quality = isAuto ? this.autoPreset() : q;
    this.perf.autoRegulate = isAuto;
    if (!isAuto) this.perf.resScale = 1;
    else this.perf.minResScale = this.gpuTier === 'integrated' ? 0.5 : 0.7;
    const moon = this.scene.userData.moon as THREE.DirectionalLight;
    if (moon) {
      const size = q === 'low' ? 1024 : q === 'medium' ? 1024 : q === 'ultra' ? 2048 : 1024;
      if (moon.shadow.mapSize.x !== size) {
        moon.shadow.mapSize.set(size, size);
        moon.shadow.map?.dispose();
        moon.shadow.map = null as unknown as THREE.WebGLRenderTarget;
      }
    }
    // The planar mirror is a full extra scene pass: every second frame is
    // indistinguishable at speed and buys back real GPU time on iGPUs.
    this.wet.everyNFrames = eff === 'low' || eff === 'medium' ? 3 : eff === 'ultra' ? 1 : 2;
    // Pixel-ratio changes recreate the drawing buffer, so they only happen
    // through applyCanvas (one-shot, user-initiated from the menu).
    this.applyCanvas();
  }

  // -------------------------------------------------------------------------
  // Loop
  // -------------------------------------------------------------------------

  start(): void {
    this.loop = new FixedStepLoop(PHYSICS_HZ, {
      step: (dt) => this.stepPhysics(dt),
      render: (alpha, frameDt) => this.render(alpha, frameDt),
      isPaused: () => this.platformPaused || this.paused,
    });
    this.loop.start();
  }

  private stepPhysics(dt: number): void {
    this.input.speedForSteering = this.vehicle.telemetry.speed;
    this.input.sample(dt);
    for (const l of this.lifts) l.update(dt, this.vehicle);

    if (this.phase === 'driving' && this.countdown <= 0) {
      const d = this.input.drive;
      this.vehicle.input.throttle = d.throttle;
      this.vehicle.input.brake = d.brake;
      this.vehicle.input.steer = d.steer;
      this.vehicle.input.handbrake = d.handbrake;
      this.vehicle.input.nitro = d.nitro;
      // In the air, Space and Shift are the throttles: handbrake and nitro mean
      // nothing without wheels, and reusing them avoids new bindings.
      const flying = this.vehicle.flight.active;
      this.vehicle.input.ascend = flying ? d.handbrake : 0;
      this.vehicle.input.descend = flying ? d.nitro : 0;
      if (this.forcedInput) {
        this.vehicle.input.throttle = this.forcedInput.throttle;
        this.vehicle.input.brake = this.forcedInput.brake;
        this.vehicle.input.steer = this.forcedInput.steer;
        this.vehicle.input.handbrake = this.forcedInput.handbrake;
      }
    } else {
      this.vehicle.input.throttle = 0;
      this.vehicle.input.brake = this.phase === 'driving' ? 0.0 : 0;
      this.vehicle.input.steer = 0;
      this.vehicle.input.handbrake = 0;
      this.vehicle.input.nitro = 0;
    }

    if (this.phase === 'driving' && this.countdown > 0) {
      const before = Math.ceil(this.countdown);
      this.countdown -= dt;
      const after = Math.ceil(this.countdown);
      if (after !== before && after >= 0 && after <= 3) {
        this.hud.showCountdown(after === 0 ? 'GO' : String(after));
      }
    }

    this.vehicle.step(dt);
    this.world.step();
    this.vehicle.snapshotForRender();

    // Crash-through: breakable props are pulled out of the merged chunk mesh and
    // owned by the streamer, so they can be removed one at a time.
    {
      const lv = this.vehicle.body.linvel();
      const speed = Math.hypot(lv.x, lv.z);
      if (speed > 5) {
        const t = this.vehicle.body.translation();
        const r = this.vehicle.body.rotation();
        const yaw = Math.atan2(2 * (r.w * r.y + r.x * r.z), 1 - 2 * (r.y * r.y + r.x * r.x));
        this.streamer.breakables.smash(t.x, t.z, speed, yaw);
      }
      this.streamer.breakables.update(dt);
    }

    const pos = this.vehicle.renderCur.pos;
    this.streamer.update(pos);
    this.farCity.update(pos.x, pos.z);

    if (this.phase === 'driving') {
      this.traffic.update(dt, pos);
      const picked = this.content.update(dt, pos);
      for (const s of picked) {
        this.shardsThisRun++;
        const save = this.save.current;
        if (!save.shards.includes(s.id)) {
          this.save.save({
            shards: [...save.shards, s.id],
            currency: save.currency + 25,
          });
        }
        this.hud.toast(`+25 CR · ${t('shards')} ${this.shardsThisRun}`, true);
      }
      this.updateMode(dt, pos);
      this.audio.update(
        this.vehicle.telemetry.rpm,
        this.vehicle.input.throttle,
        this.vehicle.telemetry.speedKmh,
        this.vehicle.telemetry.wheelSlipMax + (this.vehicle.telemetry.drifting ? 0.6 : 0),
        this.vehicle.telemetry.nitroActive,
        this.rain.mesh.visible ? 1 : 0,
        dt,
        true,
      );
    } else {
      this.content.update(dt, pos);
      this.audio.update(900, 0, 0, 0, false, 0, dt, false);
    }

    const actions = this.input.consumeActions();
    if (actions.has('resetCar') && this.phase === 'driving') this.resetCar();
    actions.clear();
  }

  private updateMode(dt: number, pos: THREE.Vector3): void {
    if (this.countdown > 0) return;
    this.runTime += dt;

    if (this.mode === 'free') {
      const total = this.content.shards.length;
      this.hud.setShards(this.shardsThisRun, total);
      this.hud.setProgress(this.shardsThisRun / total);
      this.hud.setObjective(t('collect'), t('freeRoam'), '');
      this.hintTimer += dt;
      if (this.hintTimer > 14 && this.shardsThisRun === 0) {
        this.hintTimer = 0;
        this.hud.toast(t('freeRoamHint'));
      }
    } else if (this.mode === 'time') {
      const gate = this.content.currentGate;
      const d = Math.hypot(pos.x - gate.pos.x, pos.z - gate.pos.z);
      this.hud.setObjective(t('timeTrial'), t('reach'), `${this.gateIndex} / ${this.content.gates.length}`);
      this.hud.setProgress(this.gateIndex / this.content.gates.length);
      if (d < gate.radius) {
        this.gateIndex++;
        this.hud.toast(`CHECKPOINT ${this.gateIndex}`, true);
        if (this.gateIndex >= this.content.gates.length) {
          this.finishRun();
        } else {
          this.content.setActiveGate(this.gateIndex);
        }
      }
    } else if (this.mode === 'drift') {
      this.driftTimer -= dt;
      if (this.vehicle.telemetry.drifting) {
        this.driftScore += this.vehicle.telemetry.driftAngleDeg * this.vehicle.telemetry.speedKmh * dt * 0.06;
      }
      this.hud.setObjective(`${t('drift')} ZONE`, 'Hold the slide', `${Math.max(0, this.driftTimer).toFixed(1)}s`);
      this.hud.setProgress(1 - Math.max(0, this.driftTimer) / 60);
      if (this.driftTimer <= 0) this.finishRun();
    }
  }

  private render(alpha: number, frameDt: number): void {
    const t0 = performance.now();
    this.elapsed += frameDt;
    const vehicle = this.vehicle;

    this.prevCarPos.copy(this.prevPos);
    this.prevPos.lerpVectors(vehicle.renderPrev.pos, vehicle.renderCur.pos, alpha);
    this.prevQuat.copy(vehicle.renderPrev.quat).slerp(vehicle.renderCur.quat, alpha);
    this.renderPos.copy(this.prevPos);
    this.renderQuat.copy(this.prevQuat);

    this.vel.copy(vehicle.renderCur.pos).sub(vehicle.renderPrev.pos).multiplyScalar(PHYSICS_HZ);

    this.carVisual.update(this.prevPos, this.prevQuat, vehicle, frameDt);
    // Tyre marks are stamped at render rate from the live contact points.
    this.skid.update(frameDt, this.elapsed, vehicle);
    this.carFill.position.set(this.prevPos.x + 3.5, this.prevPos.y + 7.5, this.prevPos.z + 3.0);

    if (this.freeCam) {
      this.camera.position.copy(this.freeCam.p);
      this.camera.lookAt(this.freeCam.t);
    } else if (this.phase === 'title') {
      this.chase.updateOrbit(this.prevPos, frameDt, 14.5, 8.2);
    } else if (this.viewMode >= 3) {
      // Hood cam sits over the bonnet; cockpit sits just behind the screen base.
      // Hood cam sits over the bonnet, ahead of the screen; cockpit sits just
      // behind the screen base. The hood point comes from the car: it has to
      // clear the cabin furniture, and where the bonnet is differs per model.
      if (this.viewMode === 4) {
        this.fpEye.copy(this.carVisual.cockpitEye);
      } else {
        this.fpEye.copy(this.carVisual.hoodEye);
      }
      this.chase.updateFirstPerson(
        this.prevPos, this.prevQuat, this.fpEye, vehicle.telemetry.speedKmh, frameDt,
      );
    } else {
      this.chase.update(this.prevPos, this.prevQuat, this.vel, vehicle.telemetry.speedKmh, frameDt, true);
    }

    // Shadow frustum follows the car.
    const moon = this.scene.userData.moon as THREE.DirectionalLight | undefined;
    if (moon) {
      moon.target.position.copy(this.prevPos);
      moon.position.set(this.prevPos.x - 70, 110, this.prevPos.z - 50);
      moon.target.updateMatrixWorld();
    }

    // Crowd runs once per rendered frame, not per 120 Hz step. The car pose is
    // handed over so pedestrians can be knocked down; the impulse uses the real
    // body velocity, not the render interpolation.
    {
      const lv = this.vehicle.body.linvel();
      const e = new THREE.Euler().setFromQuaternion(this.vehicle.renderCur.quat, 'YXZ');
      this.crowd.update(frameDt, this.prevPos, {
        x: this.prevPos.x,
        z: this.prevPos.z,
        px: this.prevCarPos.x,
        pz: this.prevCarPos.z,
        yaw: e.y,
        vx: lv.x,
        vz: lv.z,
        speed: Math.hypot(lv.x, lv.z),
        hx: 0.95,
        hz: 2.2,
      });
    }
    this.sky.update(frameDt, this.camera);
    this.rain.update(frameDt, this.camera);
    this.wet.update(frameDt, this.camera);

    // HUD markers (reused array, no per-frame allocation).
    if (this.phase === 'driving') {
      this.mapMarkers.length = 0;
      const px = this.prevPos.x, pz = this.prevPos.z;
      let count = 0;
      for (const s of this.content.shards) {
        if (s.taken || count >= 14) continue;
        if (Math.abs(s.pos.x - px) > 240 || Math.abs(s.pos.z - pz) > 240) continue;
        this.mapMarkers.push(this.marker(count, s.pos.x, s.pos.z, 'shard'));
        count++;
      }
      if (this.mode === 'time') {
        const g = this.content.currentGate;
        this.mapMarkers.push(this.marker(20, g.pos.x, g.pos.z, 'finish'));
      }
      const district = this.districtAt(px, pz);
      if (!this.dbgNoHud) this.hud.update(
        vehicle.telemetry, this.perf, px, pz,
        Math.atan2(2 * (this.prevQuat.w * this.prevQuat.y), 1 - 2 * this.prevQuat.y * this.prevQuat.y),
        this.mapMarkers, district, frameDt,
      );
    }

    this.renderer.info.reset();
    if (this.dbgNoPost) {
      this.renderer.setRenderTarget(null);
      this.renderer.render(this.scene, this.camera);
    } else {
      this.post.render(frameDt);
    }
    const cpuMs = performance.now() - t0;
    this.perf.onFrame(
      frameDt * 1000, cpuMs,
      this.renderer.info.render.calls, this.renderer.info.render.triangles, this.elapsed,
    );

    // Dynamic resolution (auto quality only) — composer-internal, never the canvas.
    if (this.perf.autoRegulate && Math.abs(this.perf.resScale - this.lastAppliedScale) > 0.03) {
      this.applyRenderScale(this.perf.resScale);
    }

    if (!this.rafReady) {
      this.rafReady = true;
      this.exposeDiag();
    }
  }

  private marker(slot: number, x: number, z: number, kind: MapMarker['kind']): MapMarker {
    let m = this.markerPool[slot];
    if (!m) {
      m = { x, z, kind };
      this.markerPool[slot] = m;
    } else {
      m.x = x; m.z = z; m.kind = kind;
    }
    return m;
  }

  private districtAt(x: number, z: number): string {
    const r = Math.hypot(x, z * 1.12);
    if (z < -430) return DISTRICTS.waterfront.name;
    if (r < 210) return DISTRICTS.core.name;
    if (r < 400) return DISTRICTS.midtown.name;
    if (x < -250 && z > -100) return DISTRICTS.oldtown.name;
    if (z > 380 || x > 420) return DISTRICTS.industrial.name;
    return DISTRICTS.midtown.name;
  }

  private cameraRay(from: THREE.Vector3, to: THREE.Vector3): number {
    this.rayFrom.copy(from).addScaledVector(new THREE.Vector3(0, 1, 0), 1.1);
    this.rayDir.copy(to).sub(this.rayFrom);
    const len = this.rayDir.length();
    if (len < 0.01) return Infinity;
    this.rayDir.divideScalar(len);
    this.ray.origin.x = this.rayFrom.x;
    this.ray.origin.y = this.rayFrom.y;
    this.ray.origin.z = this.rayFrom.z;
    this.ray.dir.x = this.rayDir.x;
    this.ray.dir.y = this.rayDir.y;
    this.ray.dir.z = this.rayDir.z;
    const hit = this.world.castRay(this.ray, len, true, undefined, undefined, undefined, this.vehicle.body);
    return hit ? hit.timeOfImpact : Infinity;
  }

  /**
   * Canvas + swapchain size. Called ONLY at init, on a real window resize, or
   * when the user changes the quality preset in the menu — never during
   * gameplay. Resizing the drawing buffer at runtime recreates the ANGLE/D3D11
   * swapchain, which presents a black frame on Intel drivers: that was the
   * periodic "black flash every second" while driving.
   */
  private applyCanvas(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const pr = Math.min(window.devicePixelRatio, this.quality === 'low' ? 1 : this.quality === 'medium' ? 1.25 : 1.5);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.wet.setResolution(w, h);
    this.applyRenderScale(this.perf.autoRegulate ? this.perf.resScale : 1);
  }

  /**
   * Dynamic resolution WITHOUT touching the canvas: only the composer's
   * internal render targets shrink; the final pass upscales into the fixed
   * swapchain. No swapchain recreation, no black frame, and the cost is still
   * bounded because every heavy pass (scene render, bloom, SMAA) runs at the
   * internal size.
   */
  private applyRenderScale(scale: number): void {
    const rw = Math.max(480, Math.floor(window.innerWidth * scale));
    const rh = Math.max(270, Math.floor(window.innerHeight * scale));
    this.post.setInternalSize(rw, rh);
    this.lastAppliedScale = scale;
  }

  private onResize = (): void => {
    // Real user/browser resize only. One swapchain recreation is expected and
    // acceptable here; the dynamic-res scale is preserved.
    this.applyCanvas();
    this.applyRenderScale(this.perf.autoRegulate ? this.perf.resScale : 1);
  };

  private exposeDiag(): void {
    const g = window as unknown as Record<string, unknown>;
    g.__diag = () => ({
      phase: this.phase,
      mode: this.mode,
      x: Number(this.prevPos.x.toFixed(1)),
      z: Number(this.prevPos.z.toFixed(1)),
      speed: Number(this.vehicle.telemetry.speedKmh.toFixed(1)),
      y: Number(this.prevPos.y.toFixed(2)),
      vy: Number(this.vehicle.body.linvel().y.toFixed(2)),
      contacts: this.vehicle.telemetry.wheelContacts,
      throttle: +this.input.drive.throttle.toFixed(2),
      vin: +this.vehicle.input.throttle.toFixed(2),
      gear: this.vehicle.telemetry.gearDisplay,
      rpm: Math.round(this.vehicle.telemetry.rpm),
      vis: document.visibilityState,
      paused: this.paused,
      platformPaused: this.platformPaused,
      fps: Number(this.perf.emaFps.toFixed(1)),
      cpu: Number(this.perf.currentCpuMs.toFixed(2)),
      draws: this.perf.drawCalls,
      tris: this.perf.triangles,
      res: Number(this.perf.resScale.toFixed(2)),
      auto: this.perf.autoRegulate,
      slowMs: Number(this.perf.slowEma.toFixed(1)),
      internalRes: this.post.internalSize,
      chunks: this.streamer.loadedChunks,
      shards: this.content.remaining,
      driving: this.phase === 'driving',
    });
    g.__ready = true;
  }

  dispose(): void {
    this.loop?.stop();
    this.input?.dispose();
    this.streamer?.dispose();
    this.farCity?.dispose();
    this.content?.dispose();
    this.traffic?.dispose();
    this.crowd?.dispose();
    this.rain?.dispose();
    this.wet?.dispose();
    this.skid?.dispose();
    this.post?.dispose();
    this.carVisual?.dispose();
    this.audio.dispose();
    this.hud?.dispose();
    this.mats?.dispose();
    this.kit?.dispose();
    this.renderer.dispose();
    window.removeEventListener('resize', this.onResize);
  }
}
