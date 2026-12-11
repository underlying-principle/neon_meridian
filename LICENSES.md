# LICENSES

## Game content

Geometry, audio, interface text and all signage are generated at runtime by the
project's own source code. Photographic **surface materials and one light probe** are
downloaded CC0 assets (see "CC0 art assets" below).

- **3D geometry** — buildings, roads, street furniture, cars, wheels, signage and
  collectibles are constructed procedurally in TypeScript (`src/world`, `src/vehicle`).
  No glTF, OBJ or FBX files are shipped at runtime. `assets-src/models/car_body.glb` is
  an offline Blender experiment kept out of the build.
- **Textures** — facade atlases, shopfronts, neon sign atlases, puddle masks, glow
  sprites, per-texel facade roughness maps and noise fields are drawn into `<canvas>`
  elements at boot (`src/render/textures.ts`). Photographic albedo / normal / roughness
  maps for asphalt, paving, brick, concrete and plaster are CC0 downloads layered into
  those atlases.
- **Audio** — the engine, tires, wind, rain and music are synthesised with WebAudio
  oscillators, noise buffers and filters (`src/audio/audio.ts`). No WAV/MP3/OGG files
  are shipped.
- **Text** — all interface strings are original and translated in `src/i18n/i18n.ts`.

No real-world vehicle manufacturer, brand, logo, model name or trademark is reproduced.
Car names, district names and all signage glyphs are original. Signage uses abstract
stroke patterns, not real writing systems' words.

No OpenStreetMap data is included. The city street graph is generated procedurally, so
the ODbL share-alike obligation does not apply to this build.

## CC0 art assets

Both sources release their libraries under **CC0 1.0 Universal (public domain
dedication)**, which permits commercial use, modification and redistribution without
attribution. Attribution is given here as a courtesy.

| Asset | Source | Licence | Use |
|---|---|---|---|
| `Asphalt012` | [ambientCG](https://ambientcg.com) | CC0 1.0 | Road albedo / normal / roughness |
| `PavingStones070` | [ambientCG](https://ambientcg.com) | CC0 1.0 | Footway paving |
| `Bricks113A` | [ambientCG](https://ambientcg.com) | CC0 1.0 | Residential facade masonry |
| `Concrete034` | [ambientCG](https://ambientcg.com) | CC0 1.0 | Office / industrial facade |
| `Plaster001` | [ambientCG](https://ambientcg.com) | CC0 1.0 | Rendered facade |
| `shanghai_bund` (2K HDR) | [Poly Haven](https://polyhaven.com) | CC0 1.0 | Night-city image-based lighting probe |

These files are **not** bundled in the repository. `node tools/fetch-assets.mjs`
downloads them into `public/tex` and `public/hdr`; the game degrades to its procedural
generators if they are absent.

## Third-party libraries

| Library | Version | Licence | Use |
|---|---|---|---|
| [three.js](https://threejs.org) | 0.187.0 | MIT | WebGL renderer, scene graph, math |
| [@dimforge/rapier3d-compat](https://rapier.rs) | 0.21.0 | Apache-2.0 | Rigid bodies, raycasts, colliders (WASM) |
| [postprocessing](https://github.com/pmndrs/postprocessing) | 6.39.6 | Zlib | Bloom, SMAA, tone mapping, vignette, grain |
| [@playgama/bridge](https://wiki.playgama.com) | 2.5.1 | Playgama SDK licence | Platform integration (loading, storage, ads, lifecycle) |
| [Vite](https://vite.dev) | 8.4.1 | MIT | Build tool (development only) |
| [TypeScript](https://www.typescriptlang.org) | 7.0.2 | Apache-2.0 | Compiler (development only) |
| [Vitest](https://vitest.dev) | 4.1.8 | MIT | Test runner (development only) |
| [puppeteer-core](https://pptr.dev) | 26.0.0 | Apache-2.0 | Headless capture harness (development only) |

Full licence texts are available in each package under `node_modules/<package>/LICENSE`.

## Fonts

The interface uses locally installed system fonts via a CSS font stack
("Bahnschrift", "DIN Alternate", "Segoe UI", system-ui). No font files are bundled and
no webfont is requested at runtime.
