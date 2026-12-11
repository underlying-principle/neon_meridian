/**
 * Shared city materials. One material per surface family, reused by every chunk so
 * the renderer can batch state changes.
 *
 * These are built around photographic CC0 PBR sets (see `render/assets.ts`). The
 * important physical corrections over the first pass:
 *
 *  - Asphalt is a dielectric. The old material ran metalness 0.30, which turned the
 *    road into a tinted mirror of the sky and killed the diffuse aggregate. Wet
 *    tarmac gets its sheen from *roughness*, not metalness, so the Fresnel edge
 *    stays and the surface still reads as stone.
 *  - Every surface now carries a normal map at a real-world tile size, so the
 *    aggregate, paving joints and mortar courses have relief that catches the
 *    streetlights instead of being painted on.
 */
import * as THREE from 'three';
import type { TextureBundle, FacadeKind } from '../render/textures.ts';

export interface CityMaterials {
  road: THREE.MeshStandardMaterial;
  sidewalk: THREE.MeshStandardMaterial;
  marking: THREE.MeshBasicMaterial;
  body: THREE.MeshStandardMaterial;
  facades: Record<FacadeKind, THREE.MeshStandardMaterial>;
  storefront: THREE.MeshStandardMaterial;
  signs: THREE.MeshBasicMaterial;
  billboards: THREE.MeshBasicMaterial;
  propSolid: THREE.MeshStandardMaterial;
  propEmissive: THREE.MeshBasicMaterial;
  foliage: THREE.MeshStandardMaterial;
  pool: THREE.MeshBasicMaterial;
  glass: THREE.MeshStandardMaterial;
  dispose(): void;
}

/**
 * Road and pavement geometry carries world-space UVs measured in *tiles* of 7 m
 * (see `MeshBuilder.terrainQuad`). A photographic asphalt scan covers roughly
 * 2.5 m, so the texture has to repeat about 2.8x per geometry tile to keep the
 * aggregate at a believable physical size.
 */
const GEOM_TILE_M = 7;

function tiled(t: THREE.Texture, metresPerTile: number): THREE.Texture {
  const c = t.clone();
  const r = GEOM_TILE_M / metresPerTile;
  c.wrapS = c.wrapT = THREE.RepeatWrapping;
  c.repeat.set(r, r);
  c.needsUpdate = true;
  return c;
}

export function createCityMaterials(tex: TextureBundle, envMap: THREE.Texture | null): CityMaterials {
  const env = envMap;

  const road = new THREE.MeshStandardMaterial({
    map: tiled(tex.asphalt.map, 2.6),
    normalMap: tiled(tex.asphalt.normal, 2.6),
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughnessMap: tex.asphalt.rough ? tiled(tex.asphalt.rough, 2.6) : null,
    // 0.55 multiplies the scanned roughness down: a film of water fills the
    // aggregate pores, so the road is smoother than dry tarmac everywhere, not
    // only in the painted puddles.
    roughness: 0.60,
    metalness: 0.0,
    // Asphalt albedo is genuinely dark (~0.06 linear). The scan comes out of the
    // camera around 0.30, so it has to be pulled down or the road reads as poured
    // concrete under the HDRI.
    color: 0x34383e,
    envMap: env,
    // Deliberately low: the planar mirror pass below supplies the real street
    // reflection. Letting the material also mirror the HDRI at full strength gave
    // the road two reflections and turned it into wet sand.
    envMapIntensity: 0.26,
  });

  const sidewalk = new THREE.MeshStandardMaterial({
    map: tiled(tex.paving.map, 1.8),
    normalMap: tiled(tex.paving.normal, 1.8),
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughness: 0.84,
    metalness: 0.0,
    color: 0x8d939d,
    envMap: env,
    envMapIntensity: 0.34,
  });

  const marking = new THREE.MeshBasicMaterial({
    // Worn road paint: never pure white, and it sinks into the wet surface.
    // Vertex colour carries the white/yellow distinction (centre lines are yellow).
    color: 0xffffff, vertexColors: true, toneMapped: true, transparent: true, opacity: 0.62,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });

  const body = new THREE.MeshStandardMaterial({
    vertexColors: true,
    // Parapets, fins, cornices and kerbs all go through this. A concrete normal
    // at a 2 m tile gives those small boxes a grain instead of a flat fill.
    normalMap: tiled(tex.concrete.normal, 2.0),
    normalScale: new THREE.Vector2(0.30, 0.30),
    roughness: 0.90,
    metalness: 0.0,
    envMap: env,
    // Masonry has to pick up the city's own glow, otherwise every parapet, fin and
    // cornice silhouettes as a black hole against the sky.
    envMapIntensity: 0.46,
  });

  const facadeMat = (kind: FacadeKind) => new THREE.MeshStandardMaterial({
    map: tex.facades[kind].map,
    normalMap: tex.facades[kind].normal,
    normalScale: new THREE.Vector2(kind === 'glass' ? 0.45 : 0.95, kind === 'glass' ? 0.45 : 0.95),
    emissiveMap: tex.facades[kind].emissive,
    emissive: new THREE.Color(0xffffff),
    // Interior light is a real emitter: keep it high enough that the bloom pass
    // picks the lit windows out of the wall instead of merely brightening them.
    emissiveIntensity: kind === 'glass' ? 1.45 : 1.30,
    // The roughness map carries the material split per texel: masonry at ~0.85,
    // glazing at ~0.07. Driving `roughness` to 1 leaves the map unmodified.
    roughnessMap: tex.facades[kind].rough,
    roughness: 1.0,
    metalness: kind === 'glass' ? 0.55 : 0.0,
    envMap: env,
    envMapIntensity: kind === 'glass' ? 1.25 : 0.85,
    color: 0xffffff,
  });

  const facades: Record<FacadeKind, THREE.MeshStandardMaterial> = {
    office: facadeMat('office'),
    residential: facadeMat('residential'),
    industrial: facadeMat('industrial'),
    glass: facadeMat('glass'),
  };

  const storefront = new THREE.MeshStandardMaterial({
    map: tex.storefront.map,
    emissiveMap: tex.storefront.emissive,
    emissive: new THREE.Color(0xffffff),
    // Under 1.0 so the bloom pass glows the shop windows instead of flattening them.
    emissiveIntensity: 1.55,
    roughness: 0.22,
    metalness: 0.35,
    envMap: env,
    envMapIntensity: 0.48,
  });

  const signs = new THREE.MeshBasicMaterial({
    map: tex.signs.map,
    toneMapped: false,
    side: THREE.DoubleSide,
    transparent: false,
  });
  signs.color.setRGB(1.0, 1.0, 1.0);

  const billboards = new THREE.MeshBasicMaterial({
    map: tex.billboards.map,
    toneMapped: false,
    side: THREE.DoubleSide,
  });
  billboards.color.setRGB(0.92, 0.92, 0.92);

  const propSolid = new THREE.MeshStandardMaterial({
    vertexColors: true,
    normalMap: tiled(tex.concrete.normal, 1.2),
    normalScale: new THREE.Vector2(0.22, 0.22),
    roughness: 0.58,
    metalness: 0.35,
    envMap: env,
    envMapIntensity: 0.9,
  });

  const propEmissive = new THREE.MeshBasicMaterial({
    vertexColors: true,
    toneMapped: false,
    side: THREE.DoubleSide,
  });
  propEmissive.color.setRGB(0.95, 0.95, 0.95);

  const foliage = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.95,
    metalness: 0.0,
    flatShading: true,
    envMap: env,
    envMapIntensity: 0.1,
  });

  const pool = new THREE.MeshBasicMaterial({
    map: tex.glow,
    side: THREE.DoubleSide,
    vertexColors: true,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  pool.color.setRGB(1, 1, 1);

  const glass = new THREE.MeshStandardMaterial({
    color: 0x0d1720,
    roughness: 0.05,
    metalness: 0.95,
    envMap: env,
    envMapIntensity: 1.05,
  });

  return {
    road, sidewalk, marking, body, facades, storefront, signs, billboards,
    propSolid, propEmissive, foliage, pool, glass,
    dispose() {
      for (const m of [road, sidewalk, marking, body, storefront, signs, billboards,
        propSolid, propEmissive, foliage, pool, glass, ...Object.values(facades)]) m.dispose();
    },
  };
}
