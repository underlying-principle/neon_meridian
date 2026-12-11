# NEON MERIDIAN

A browser-based 3D night-city driving game: one continuous city, five districts, wet
neon streets, eight original cars, free roam, time trial and drift modes.

Built with TypeScript + Vite + Three.js (WebGL2) and Rapier (WASM) for vehicle physics.

**Geometry, audio and signage are generated in code.** Surface realism comes from a
small library of **CC0 photographic PBR materials** (ambientCG) and a **CC0 night-city
HDRI** (Poly Haven) used for image-based lighting — see `LICENSES.md`. There are no
downloaded models and no real-world brands in the build.

---

## Quick start

```bash
npm install
npm run assets     # fetch CC0 PBR maps + HDRI (~10 MB, once)
npm run dev        # http://127.0.0.1:5173
npm run build      # typecheck + production bundle into dist/
npm run preview    # serve the production build
npm test           # headless vehicle handling gate (11 assertions)
```

Requirements: Node 20+, a WebGL2 browser. Desktop keyboard or gamepad.

---

## Controls

| Action | Keyboard | Gamepad |
|---|---|---|
| Throttle | `W` / `↑` | RT (or left stick up) |
| Brake / reverse | `S` / `↓` | LT |
| Steer | `A` `D` / `←` `→` | Left stick (0.12 deadzone) |
| Handbrake | `Space` | A |
| Nitro | `Shift` | B |
| Reset car | `R` | LB |
| Camera distance | `C` | — |
| Pause | `P` / `Esc` | Start |
| Mute | `M` | — |
| Perf overlay | `F3` | — |

---

## What is in the game

**City** — `Meridian`, a 1.5 km × 1.5 km grid generated from a street graph: avenues,
streets and a dense alley network in Old Town. 1,786 buildings are placed on block
frontages (never scattered), in five districts with their own height range, facade
family, neon density and fog tint:

| District | Character |
|---|---|
| Meridian Core | glass towers, magenta/cyan signage |
| Midtown Strip | offices and apartments, amber accents |
| Old Town Alleys | low-rise, dense vertical signs, overhead cables |
| Dock Yards | warehouses, containers, sparse lighting |
| Harbor Front | waterfront towers, violet haze |

Street furniture is baked per tile: streetlights with light pools, traffic lights,
vending machines, bollards, planters, trees, bins, barriers, crates, awnings and
hanging cables.

**Cars** — eight original designs with distinct silhouettes and tuning:
Kestrel GT, Meridian RS, Nightjar, Kowloon 88, Harbor V8, Sprite EV, Aurora GT,
Dock Runner. The body is a lofted surface (cross-sections swept along the length) with
a separate glass canopy, lathed tires, multi-spoke rims, brake discs and calipers,
projector headlights, a full-width tail bar, diffuser, spoiler and underglow.

**Handling** — 120 Hz fixed simulation with interpolated rendering. Per-wheel slip
tires (combined-slip friction circle), load-sensitive grip, weight transfer from
contact-point forces, torque-curve engine, automatic gearbox, RWD/FWD/AWD, nitro,
anti-roll bars, ABS, TCS, stability control, anti-flip, and a drift assist that
counter-steers toward the velocity vector once the slip angle leaves a speed-dependent
envelope. Keyboard input is rate-limited and speed-shaped; the gamepad is analog.

**Modes**
- **Free roam** — collect 64 neon shards, explore the five districts.
- **Time trial** — six checkpoint gates, timer, best time saved.
- **Drift zones** — 60-second score attack.

**Meta** — garage with purchase, paint swatches and stat comparison; credits earned
from shards and runs; save through the Playgama bridge with a `localStorage` fallback;
settings for quality, weather, assists, audio and language.

**Presentation**
- Night-city **HDRI image-based lighting** (Poly Haven, CC0), prefiltered to a PMREM
  probe, so every PBR surface reflects a photographed sky rather than an invented
  gradient. The visible dome stays procedural — it is authored to sit behind this
  particular skyline.
- Photographic **PBR material library** (ambientCG, CC0) for asphalt, paving, brick,
  concrete and plaster: albedo, normal and roughness, tiled at real-world metre sizes.
  Asphalt is a dielectric (metalness 0) — its wet sheen comes from roughness, so the
  Fresnel edge survives and the surface still reads as stone.
- Facade atlases generated per district at **real architectural scale** (3.4 m bay,
  3.3 m storey) with individually lit windows, blinds, silhouettes and grime; a
  per-texel roughness map makes glazing near-mirror and masonry matte; separate
  emissive maps drive the bloom.
- Procedural night sky with city glow, stars and moon.
- Abstract neon signage drawn from stroke glyphs (no real text or brands).
- Wet street: a low-resolution planar mirror pass renders only the reflectable layer,
  then a puddle-masked additive overlay samples it with a vertical smear and ripple
  distortion.
- Rain (5,200 GPU streaks), exponential fog, ACES tone mapping, bloom, SMAA, vignette,
  film grain.
- HUD: SVG speedometer arc, live minimap drawn from the street graph, objective panel,
  drift readout, toasts.
- Audio is synthesised with WebAudio: RPM-layered engine, tire squeal, wind, rain and a
  96 BPM synthwave loop. The context is created only after the first user gesture.

**i18n** — EN, RU, ES, PT, TR, DE, FR, ID, AR (RTL) and BN.

---

## Playgama packaging

- `index.html` sits at the archive root; all asset URLs are relative (`base: './'`).
- The Bridge SDK is bundled locally by `@playgama/bridge/vite` and injected as the
  first script in `<head>`; `main.ts` awaits `bridge.initialize()` before the game
  constructs anything.
- Loading progress is reported with `setGameLoadingProgress`; `game_ready` is sent
  after the first presented frame.
- Platform pause, visibility change, audio state and ad state all pause the simulation
  and mute the single master gain. Input is cleared on pause so nothing sticks.
- Interstitials are only requested from the results screen / return to title, never
  during a drive, and never more than once every three minutes.
- No external links, no trackers, no third-party requests at runtime.

The built `dist/` folder is the upload payload.

---

## Architecture

```
src/
  main.ts                 boot order, progress, game_ready
  core/
    Game.ts               orchestrator: loop, streaming, modes, save, lifecycle
    fixedStep.ts          120 Hz accumulator + interpolation
    input.ts              keyboard / gamepad / touch → one drive struct
    camera.ts             chase camera with travel-direction framing and collision
    perf.ts               frame histogram, spike counting, dynamic resolution
  physics/vehicle/
    Vehicle.ts            raycast wheels, suspension, tire forces, assists
    tire.ts               slip curves + friction circle
    drivetrain.ts         torque curve, gearbox, torque split
  world/
    layout.ts             street graph, blocks, lots, districts, props
    buildChunk.ts         merges a 200 m tile into ~12 meshes
    builder.ts            geometry accumulator
    props.ts              street furniture
    materials.ts          shared PBR materials
    streamer.ts           chunk load/unload, colliders, LRU cache
  render/
    assets.ts             CC0 PBR + HDRI loader (procedural fallback)
    textures.ts           facades, signage, puddle masks, roughness atlases
    sky.ts                sky dome + PMREM environment
    reflection.ts         planar mirror + wet overlay
    rain.ts               GPU rain
    post.ts               bloom / ACES / SMAA / vignette / grain
    carVisual.ts          lights, wheels, underglow
  vehicle/
    carMesh.ts            lofted body, wheels, aero, lights
    carDefs.ts            eight cars + tuning
  game/
    content.ts            shards, gates, drift zones
    traffic.ts            instanced traffic with kinematic colliders
    save.ts               bridge storage + localStorage fallback
  ui/
    hud.ts                speedometer, minimap, objectives, toasts
    menu.ts               title, garage, settings, pause, results, credits
  audio/audio.ts          procedural engine, tires, weather, music
  i18n/i18n.ts            ten languages
```

---

## Known limitations

These are deliberate scope cuts, listed so nobody is surprised:

- **One city, not three.** The district system and per-district palettes are in place,
  but only Meridian ships.
- **No ghost replay and no photo mode** yet.
- **Traffic is simple**: it follows the grid and slows near the player; it does not
  negotiate intersections with other traffic.
- **No OSM data.** The street graph is generated procedurally rather than imported from
  OpenStreetMap, so there is no ODbL obligation.
- **Single LOD per car and building.** Distance is handled by fog and chunk streaming.
- **Facades are flat panels with per-texel relief.** Windows read as recessed through a
  normal map, a height-derived reveal and a per-texel roughness split (glazing is
  near-mirror, masonry matte) — but there is no real geometric window reveal. Genuine
  recessed openings need an instanced window module per building, which is the next
  step and the main remaining gap against a modern AAA street.
- **One car body family per class.** The eight cars differ in silhouette, glasshouse,
  aero and wheels, but they share a lofted-shell construction, so they cannot reach the
  panel-level detail of a hand-modelled hero car.
- **No Web Workers.** Texture generation and chunk building run on the main thread
  during load and one tile per frame while driving.
- **Cloud save** is whatever the Playgama bridge storage provides; there is no custom
  account system.
- The measured performance numbers in `PERF_REPORT.md` come from a software rasteriser
  (headless SwiftShader), not from an integrated GPU. See that file for the honest
  breakdown.

---

## Credits

Design, code, procedural art and audio: generated for this project.
Libraries and their licences are listed in `LICENSES.md`.
"# neon_meridian" 
