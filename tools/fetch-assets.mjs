/**
 * Downloads the CC0 art assets the renderer depends on.
 *
 * Everything fetched here is public-domain / CC0 and safe for commercial use:
 *   - Poly Haven HDRIs            (CC0)
 *   - ambientCG PBR materials     (CC0)
 *
 * Usage:  node tools/fetch-assets.mjs [--force]
 *
 * Output:
 *   public/tex/<slot>/color.jpg | normal.jpg | rough.jpg | ao.jpg
 *   public/hdr/<name>.hdr
 *   public/assets-manifest.json   (what actually landed, for the loader)
 *
 * The script is idempotent: an existing slot is skipped unless --force.
 */
import { mkdir, writeFile, readFile, rm, stat, readdir, copyFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const TMP = path.join(ROOT, '.asset-tmp');
const FORCE = process.argv.includes('--force');

/* ------------------------------------------------------------------ */
/* What we want                                                        */
/* ------------------------------------------------------------------ */

/**
 * `query` is the ambientCG search string. `pick` pins an exact asset id when the
 * top hit for a query is not the one we want.
 */
const PBR = [
  { slot: 'asphalt',   query: 'asphalt',        pick: 'Asphalt012' },
  { slot: 'paving',    query: 'paving stones',  pick: 'PavingStones070' },
  { slot: 'brick',     query: 'bricks',         pick: 'Bricks075' },
  { slot: 'concrete',  query: 'concrete wall',  pick: 'Concrete034' },
  { slot: 'plaster',   query: 'plaster',        pick: 'Plaster001' },
];

/** Poly Haven HDRI ids. 2k HDR is plenty for IBL and small enough to ship. */
const HDRI = [
  { id: 'shanghai_bund', res: '2k' },
];

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const UA = { 'User-Agent': 'NeonMeridian-AssetFetcher/1.0 (CC0 asset pipeline)' };

async function getJSON(url) {
  const r = await fetch(url, { headers: UA });
  if (!r.ok) throw new Error(`GET ${url} -> ${r.status}`);
  return r.json();
}

async function download(url, dest) {
  const r = await fetch(url, { headers: UA });
  if (!r.ok) throw new Error(`GET ${url} -> ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  await mkdir(path.dirname(dest), { recursive: true });
  await writeFile(dest, buf);
  return buf.length;
}

const mb = (n) => `${(n / 1048576).toFixed(2)} MB`;

/* ------------------------------------------------------------------ */
/* ambientCG                                                           */
/* ------------------------------------------------------------------ */

/** Find the download link for one asset at 1K JPG. */
async function resolvePbr(id) {
  const d = await getJSON(
    `https://ambientcg.com/api/v2/full_json?id=${encodeURIComponent(id)}&include=downloadData`,
  );
  const a = d?.foundAssets?.[0];
  if (!a) throw new Error(`ambientCG: asset ${id} not found`);
  for (const folder of Object.values(a.downloadFolders ?? {})) {
    const zips = folder?.downloadFiletypeCategories?.zip?.downloads ?? [];
    for (const z of zips) {
      if (z.attribute === '1K-JPG' && z.downloadLink) {
        return { id: a.assetId, url: z.downloadLink, name: z.fileName };
      }
    }
  }
  throw new Error(`ambientCG: no 1K-JPG zip for ${id}`);
}

/** Search ambientCG and return the most-downloaded asset id for a phrase. */
async function searchPbr(query) {
  const d = await getJSON(
    `https://ambientcg.com/api/v2/full_json?type=Material&q=${encodeURIComponent(query)}&limit=8&sort=Popular`,
  );
  const list = d?.foundAssets ?? [];
  if (!list.length) throw new Error(`ambientCG: nothing for "${query}"`);
  return list[0].assetId;
}

/**
 * ambientCG zips name their maps inconsistently across collections
 * (Color / BaseColor / Diffuse, NormalGL / Normal, etc). Match on the suffix
 * rather than on an exact filename.
 */
function classifyMap(file) {
  const f = file.toLowerCase();
  if (/_color\.|_basecolor\.|_diffuse\.|_albedo\./.test(f)) return 'color';
  if (/_normalgl\./.test(f)) return 'normal';
  if (/_normal\./.test(f) && !/_normaldx\./.test(f)) return 'normal';
  if (/_roughness\./.test(f)) return 'rough';
  if (/_ambientocclusion\.|_ao\./.test(f)) return 'ao';
  if (/_metallic\.|_metalness\./.test(f)) return 'metal';
  if (/_displacement\./.test(f)) return 'disp';
  return null;
}

async function fetchPbr(entry) {
  const outDir = path.join(PUBLIC, 'tex', entry.slot);
  const manifestPath = path.join(outDir, 'index.json');
  if (!FORCE && existsSync(manifestPath)) {
    const m = JSON.parse(await readFile(manifestPath, 'utf8'));
    console.log(`  ${entry.slot.padEnd(10)} cached (${m.id})`);
    return m;
  }

  let id = entry.pick;
  if (!id) id = await searchPbr(entry.query);

  let link;
  try {
    link = await resolvePbr(id);
  } catch {
    // The pinned id may have been retired; fall back to search.
    id = await searchPbr(entry.query);
    link = await resolvePbr(id);
  }

  const zipPath = path.join(TMP, link.name);
  const bytes = await download(link.url, zipPath);

  const exDir = path.join(TMP, entry.slot);
  await rm(exDir, { recursive: true, force: true });
  await mkdir(exDir, { recursive: true });
  execFileSync('unzip', ['-o', '-q', zipPath, '-d', exDir], { stdio: 'inherit' });

  const files = await readdir(exDir);
  await mkdir(outDir, { recursive: true });

  const found = {};
  for (const f of files) {
    const kind = classifyMap(f);
    if (!kind) continue;
    // First match wins; some zips carry both DX and GL normals and we already
    // filtered DX out in classifyMap.
    if (found[kind]) continue;
    found[kind] = `${kind}.jpg`;
    await copyFile(path.join(exDir, f), path.join(outDir, `${kind}.jpg`));
  }
  if (!found.color) throw new Error(`ambientCG ${id}: no colour map in zip`);

  const manifest = {
    id,
    slot: entry.slot,
    maps: Object.keys(found),
    /** Physical size of one tile, metres. Used to set texture repeat. */
    tileMetres: entry.tileMetres ?? 4,
  };
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  console.log(`  ${entry.slot.padEnd(10)} ${id.padEnd(20)} ${mb(bytes)} maps: ${manifest.maps.join(',')}`);
  return manifest;
}

/* ------------------------------------------------------------------ */
/* Poly Haven                                                          */
/* ------------------------------------------------------------------ */

async function fetchHdri(entry) {
  const dest = path.join(PUBLIC, 'hdr', `${entry.id}_${entry.res}.hdr`);
  if (!FORCE && existsSync(dest)) {
    const s = await stat(dest);
    console.log(`  ${entry.id.padEnd(28)} cached ${mb(s.size)}`);
    return { id: entry.id, file: path.basename(dest), bytes: s.size };
  }
  const d = await getJSON(`https://api.polyhaven.com/files/${entry.id}`);
  const url = d?.hdri?.[entry.res]?.hdr?.url;
  if (!url) throw new Error(`polyhaven ${entry.id}: no ${entry.res} hdr`);
  const bytes = await download(url, dest);
  console.log(`  ${entry.id.padEnd(28)} ${mb(bytes)}`);
  return { id: entry.id, file: path.basename(dest), bytes };
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

async function main() {
  await mkdir(TMP, { recursive: true });
  await mkdir(path.join(PUBLIC, 'tex'), { recursive: true });
  await mkdir(path.join(PUBLIC, 'hdr'), { recursive: true });

  console.log('\nPBR materials (ambientCG, CC0)');
  const pbr = [];
  for (const e of PBR) {
    try {
      pbr.push(await fetchPbr(e));
    } catch (err) {
      console.warn(`  ! ${e.slot}: ${err.message}`);
    }
  }

  console.log('\nHDRIs (Poly Haven, CC0)');
  const hdr = [];
  for (const e of HDRI) {
    try {
      hdr.push(await fetchHdri(e));
    } catch (err) {
      console.warn(`  ! ${e.id}: ${err.message}`);
    }
  }

  const manifest = { pbr, hdr, generated: new Date().toISOString() };
  await writeFile(path.join(PUBLIC, 'assets-manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`\nWrote public/assets-manifest.json (${pbr.length} materials, ${hdr.length} HDRIs)`);

  // Drop the download/unpack scratch. It holds ~120 MB of zips and extracted
  // source files that nothing reads after the copy, and leaving it behind is how
  // it ended up in the first commit. `.asset-tmp/` is gitignored as a backstop.
  await rm(TMP, { recursive: true, force: true });
  console.log('Removed .asset-tmp scratch directory');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
