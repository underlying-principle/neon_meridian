/**
 * Real art assets.
 *
 * The renderer originally built every pixel procedurally, which is why the city
 * read as a painted illustration rather than a place: a flat albedo plus a
 * hand-drawn window grid has no micro-surface for light to catch on.
 *
 * This module pulls in photographic CC0 material:
 *   - ambientCG PBR sets (albedo / normal / roughness / AO / metalness)
 *   - Poly Haven HDRIs (equirectangular radiance, used for both sky and IBL)
 *
 * Everything is optional. If the manifest or a file is missing the caller falls
 * back to the procedural generators, so a checkout without the fetch step still
 * boots.
 */
import * as THREE from 'three';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';

/** Off: the game's own baked sky is the light probe (see render/skyv2.ts). */
const LOAD_HDRI = false;

export interface PbrSet {
  color: THREE.Texture;
  normal: THREE.Texture | null;
  rough: THREE.Texture | null;
  ao: THREE.Texture | null;
  metal: THREE.Texture | null;
  /** Physical size of one texture tile, in metres. */
  tileMetres: number;
  id: string;
}

export interface RealAssets {
  pbr: Record<string, PbrSet>;
  /** Equirectangular radiance map, already tone-mapping friendly. */
  hdri: THREE.Texture | null;
  /** Prefiltered radiance for `scene.environment`. */
  env: THREE.Texture | null;
  /** Background sphere texture (may be the same as hdri). */
  background: THREE.Texture | null;
  /** True when at least the material library loaded. */
  ok: boolean;
  dispose(): void;
}

interface ManifestPbr {
  slot: string;
  id: string;
  maps: string[];
  tileMetres: number;
}
interface Manifest {
  pbr: ManifestPbr[];
  hdr: { id: string; file: string }[];
}

const BASE = import.meta.env.BASE_URL || '/';

function url(rel: string): string {
  return `${BASE}${rel}`.replace(/([^:]\/)\/+/g, '$1');
}

let anisotropy = 8;
export function setMaxAnisotropy(n: number): void {
  anisotropy = n;
}

/** Configure a texture for a tiling PBR slot. */
function prep(tex: THREE.Texture, srgb: boolean): THREE.Texture {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = anisotropy;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

async function loadManifest(): Promise<Manifest | null> {
  try {
    const res = await fetch(url('assets-manifest.json'), { cache: 'no-cache' });
    if (!res.ok) return null;
    return (await res.json()) as Manifest;
  } catch {
    return null;
  }
}

async function loadPbrSet(
  loader: THREE.TextureLoader,
  entry: ManifestPbr,
): Promise<PbrSet | null> {
  const dir = `tex/${entry.slot}`;
  const has = (k: string) => entry.maps.includes(k);
  const grab = async (k: string, srgb: boolean) => {
    if (!has(k)) return null;
    try {
      return prep(await loader.loadAsync(url(`${dir}/${k}.jpg`)), srgb);
    } catch {
      return null;
    }
  };

  const color = await grab('color', true);
  if (!color) return null;
  const [normal, rough, ao, metal] = await Promise.all([
    grab('normal', false),
    grab('rough', false),
    grab('ao', false),
    grab('metal', false),
  ]);

  return {
    color,
    normal,
    rough,
    ao,
    metal,
    tileMetres: entry.tileMetres ?? 4,
    id: entry.id,
  };
}

/**
 * Load everything. Never throws: a failure leaves that slot absent and the
 * caller's procedural fallback stands in.
 */
export async function loadRealAssets(
  renderer: THREE.WebGLRenderer,
  onProgress?: (pct: number) => void,
): Promise<RealAssets> {
  setMaxAnisotropy(Math.min(8, renderer.capabilities.getMaxAnisotropy()));
  const empty: RealAssets = {
    pbr: {}, hdri: null, env: null, background: null, ok: false,
    dispose() { /* nothing loaded */ },
  };

  const manifest = await loadManifest();
  if (!manifest) return empty;

  const loader = new THREE.TextureLoader();
  const pbr: Record<string, PbrSet> = {};

  // The sky module bakes its own light probe from the game's sky, so the
  // downloaded panorama is not loaded (6.5 MB less to ship and decode).
  const hdrEntries = LOAD_HDRI ? manifest.hdr : [];
  let done = 0;
  const total = manifest.pbr.length + hdrEntries.length;
  const tick = () => {
    done++;
    onProgress?.(Math.min(1, done / Math.max(1, total)));
  };

  await Promise.all(manifest.pbr.map(async (e) => {
    const set = await loadPbrSet(loader, e);
    if (set) pbr[e.slot] = set;
    tick();
  }));

  // HDRI: prefer the first entry that loads.
  let hdri: THREE.Texture | null = null;
  const rgbe = new RGBELoader();
  for (const e of hdrEntries) {
    try {
      const t = await rgbe.loadAsync(url(`hdr/${e.file}`));
      t.mapping = THREE.EquirectangularReflectionMapping;
      t.colorSpace = THREE.LinearSRGBColorSpace;
      hdri = t;
      tick();
      break;
    } catch {
      tick();
    }
  }

  let env: THREE.Texture | null = null;
  if (hdri) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();
    env = pmrem.fromEquirectangular(hdri).texture;
    pmrem.dispose();
  }

  const textures = Object.values(pbr).flatMap((s) =>
    [s.color, s.normal, s.rough, s.ao, s.metal].filter(Boolean) as THREE.Texture[]);

  return {
    pbr,
    hdri,
    env,
    background: hdri,
    ok: Object.keys(pbr).length > 0 || !!hdri,
    dispose() {
      for (const t of textures) t.dispose();
      hdri?.dispose();
      env?.dispose();
    },
  };
}
