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
  /** Glazing in front of the interiors. */
  shopGlass: THREE.MeshStandardMaterial;
  signs: THREE.MeshBasicMaterial;
  billboards: THREE.MeshBasicMaterial;
  propSolid: THREE.MeshStandardMaterial;
  propEmissive: THREE.MeshBasicMaterial;
  foliage: THREE.MeshStandardMaterial;
  pool: THREE.MeshBasicMaterial;
  glass: THREE.MeshStandardMaterial;
  /** Additive haze in the light cone under each streetlamp. */
  shaft: THREE.ShaderMaterial;
  dispose(): void;
}

const SHAFT_VERT = /* glsl */`
  varying vec2 vUv;
  varying vec3 vN;
  varying vec3 vV;
  varying vec3 vC;
  void main() {
    vUv = uv;
    vN = normalMatrix * normal;
    vC = color;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vV = -mv.xyz;
    gl_Position = projectionMatrix * mv;
  }
`;

const SHAFT_FRAG = /* glsl */`
  precision highp float;
  varying vec2 vUv;
  varying vec3 vN;
  varying vec3 vV;
  varying vec3 vC;
  uniform float uDensity;
  void main() {
    // Looking through the middle of the cone there is the most lit haze along
    // the ray; at the silhouette there is none. That is what makes a shell of
    // quads read as a volume instead of a grey triangle.
    float body = abs(dot(normalize(vN), normalize(vV)));
    body *= body;
    // v runs 0 at the lamp head to 1 on the ground.
    float fall = smoothstep(0.0, 0.10, vUv.y) * pow(clamp(1.0 - vUv.y * 0.8, 0.0, 1.0), 2.2);
    float fade = 1.0 - smoothstep(70.0, 170.0, length(vV));
    gl_FragColor = vec4(vC * uDensity * body * fall * fade * 0.11, 1.0);
  }
`;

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
    color: 0x4a5058,
    envMap: env,
    // Deliberately low: the planar mirror pass below supplies the real street
    // reflection. Letting the material also mirror the HDRI at full strength gave
    // the road two reflections and turned it into wet sand.
    envMapIntensity: 0.34,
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
    emissiveIntensity: kind === 'glass' ? 1.7 : 1.55,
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

  const shopGlass = new THREE.MeshStandardMaterial({
    color: 0x0a1016,
    roughness: 0.05,
    metalness: 0.7,
    envMap: env,
    envMapIntensity: 2.2,
    transparent: true,
    opacity: 0.17,
    depthWrite: false,
  });

  const signs = new THREE.MeshBasicMaterial({
    map: tex.signs.map,
    // Shop interiors ride in this batch with their own tint per quad.
    vertexColors: true,
    toneMapped: false,
    side: THREE.DoubleSide,
    transparent: false,
  });
  signs.color.setRGB(1.55, 1.55, 1.55);

  const billboards = new THREE.MeshBasicMaterial({
    map: tex.billboards.map,
    toneMapped: false,
    side: THREE.DoubleSide,
  });
  billboards.color.setRGB(1.45, 1.45, 1.45);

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

  const shaft = new THREE.ShaderMaterial({
    vertexShader: SHAFT_VERT,
    fragmentShader: SHAFT_FRAG,
    uniforms: { uDensity: { value: 1 } },
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
  });

  return {
    road, sidewalk, marking, body, facades, shopGlass, signs, billboards,
    propSolid, propEmissive, foliage, pool, glass, shaft,
    dispose() {
      for (const m of [road, sidewalk, marking, body, shopGlass, signs, billboards,
        propSolid, propEmissive, foliage, pool, glass, shaft, ...Object.values(facades)]) m.dispose();
    },
  };
}
