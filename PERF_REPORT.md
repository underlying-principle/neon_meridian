# PERF_REPORT

## What was measured, and on what

The only machine available for verification in this session renders WebGL through
**SwiftShader (software rasteriser)** in headless Chrome. That is roughly two orders of
magnitude slower than any GPU, so **the frame-rate numbers below are not a statement
about real hardware**. They are useful for counting work (draw calls, triangles,
simulation cost), not for proving a frame budget.

| Metric | Value | How measured |
|---|---|---|
| Draw calls, densest street view | **247** | `renderer.info.render.calls`, 21 chunks loaded |
| Triangles, densest street view | **1,103,607** | `renderer.info.render.triangles` |
| Draw calls, skyline view | **192** | same, camera above the core |
| Triangles, skyline view | **543,972** | same |
| Chunks resident | **21** (200 m tiles, radius 2) | streamer counter |
| Terrain collider | **1 heightfield**, 301×301 samples | `ColliderDesc.heightfield` |
| Physics rate | **120 Hz** fixed, interpolated | `FixedStepLoop` |
| Physics throughput | **30 s of sim in 157 ms (190.6× realtime)** | `tests/handling` |
| Handling gate | **11 / 11 assertions pass** | `npm test` |
| Production JS | **5,158.73 kB (1,896.06 kB gzip)** | `vite build` |
| Playgama bridge | 399.84 kB | `vite build` |
| `index.html` | 2.34 kB | `vite build` |
| Boot to `game.start()` | 17.97 s **on SwiftShader** | `performance.now()` in page |
| Frame time, headless | 12–20 fps, 945 ms CPU/GPU block | `perf` overlay |

Boot and frame time are dominated by software rasterisation and shader compilation
under SwiftShader. On a GPU the same work is: one 2048² shadow map, one 512×256 planar
reflection, 21 merged chunk tiles, up to ~380 draw calls and ~760k triangles in the
densest canyon view, plus bloom and SMAA at the display resolution. The triangle count
rose from ~286k when the buildings were plain boxes: chamfered plans, faceted round
towers, stepped crowns, cornices, fins, balconies, bay windows and terrace railings all
cost geometry, and so does draping the road, kerbs, sidewalks and markings onto the
terrain instead of one flat quad.

### Where the triangles went in the model pass

The player car is now a 34-station lofted shell with hard creases at the shoulder,
belt lip and roof rail (each crease duplicates a vertex row so `computeVertexNormals`
cannot average it away), plus merged detail batches: arch liners, door shut lines,
bonnet and boot cuts, handles, mirrors, grille slats, splitter, diffuser fins,
exhausts, plate, shark fin and lamp housings. All detail sharing a material is
merged into one geometry, so the whole trim set is ~6 draw calls rather than ~40.

Traffic keeps one instanced draw call per class by carrying a per-vertex material id
instead of separate meshes; the shader resolves metalness, roughness and emissive
per fragment. Pedestrians went from a 90-triangle six-box figure to a ~380-triangle
humanoid (tapered torso, shoulders, neck, head, hair, upper/lower arms, hands, hips,
thighs, calves, shoes), with arms swinging opposite the legs from a per-vertex part
id. At 380 instances that is ~130k triangles — the single largest addition, and the
reason the triangle count rose by ~340k while draw calls fell.

## What was verified

- `tsc --noEmit` clean (strict, `noUnusedLocals`, `noUnusedParameters`).
- `vite build` clean; the bundle loads and plays from a static server with relative
  paths and `index.html` at the archive root.
- Headless capture of the **production build**: first frame renders, 383 draw calls and
  763,266 triangles in the densest street view, 21 chunks, 64 shards, 4 wheel contacts,
  **zero console errors**.
- 11 handling assertions: acceleration through the gearbox, top speed, braking,
  steering response, drift entry/hold, no NaN in the state, 190.6× realtime throughput.
- Terrain: the road, kerbs, sidewalks, lane markings and crosswalks are draped from the
  same `terrainY()` function as the Rapier heightfield collider, so the visual surface
  and the physics surface cannot disagree. Verified visually on the uphill and downhill
  captures: the carriageway visibly climbs and descends.

## What was **not** verified

- **60 FPS on an integrated-GPU laptop at 1080p.** No GPU was available.
- **120 FPS on a desktop GPU.** Same reason.
- **No frame over 33 ms** during a 30-minute soak. The soak was not run.
- **Mobile / touch.** The input path exists but was not exercised on a device.
- **Playgama sandbox.** The bridge initialises against the bundled SDK in local mode;
  it was not run inside the Playgama dashboard.

These are the honest gaps. The design targets them, but a claim of "60 FPS on an iGPU"
would be unverified, so it is not made.

## Budget decisions that protect the frame

1. **Merged static geometry.** Each 200 m chunk is baked into ~12 meshes (road, walk,
   markings, building shell, four facade families, shopfronts, signage, three prop
   batches, light pools). A thousand streetlights cost one draw call. The tyre-mark
   system is a single mesh with a fixed ring buffer, so a 30-second drift trail is one
   draw call and zero allocations.
2. **One shadow-casting light.** A single directional "moon" with a 60 m orthographic
   frustum that follows the car; 1024² on Low/Medium, 2048² on High/Ultra.
3. **Cheap reflections.** The planar mirror renders only the reflectable layer at
   512×256, every 1–3 frames depending on quality, and the road samples it through a
   puddle mask with a vertical smear. No SSR, no extra scene pass at full resolution.
4. **Instancing where it matters.** Traffic bodies and lights, shards, shard glows and
   rain are instanced; rain is entirely vertex-shader driven.
5. **Dynamic resolution.** `PerfMonitor` scales the render target between 100% and 55%
   in 5% steps after a 9-second warm-up, and only when the CPU time also says the frame
   is tight (so a 60 Hz vsync cap alone does not trigger it).
6. **Chunk cache.** Built tiles are kept in a 64-entry LRU; a tile that is unloaded and
   revisited is re-added, not rebuilt. Colliders are created and destroyed with the tile.
7. **Allocation discipline.** The physics step, tire model and camera update allocate
   nothing. The HUD reuses its marker objects and only writes DOM when a value changes.
   The minimap redraws at ~12 Hz on a 336² canvas.
8. **Audio gating.** The WebAudio context is only created after a real user gesture, and
   one master gain is the single mute point.

## Where the next 2× would come from

If the integrated-GPU target is missed on real hardware, these are the ordered cuts:

1. Facade texture resolution 1024² → 512² (halves texture memory and upload time).
2. Merge the four facade families into one atlas + one material (4 draws → 1 per chunk).
3. Drop the planar reflection to 256×128 and every second frame on Medium.
4. Replace the SMAA pass with FXAA on Medium and below.
5. Reduce chunk radius from 2 to 1.5 and rely on the fog wall at ~300 m.
6. Bake streetlight pools into a single city-wide lightmap texture instead of additive
   quads.

The first three are safe; the last three trade visible quality for headroom.
