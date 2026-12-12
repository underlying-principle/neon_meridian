/**
 * Modelled car bodies.
 *
 * The shells are built in Blender (tools/blender/build_cars.py) from the same
 * definitions the physics uses, and stored one file per car in a form small
 * enough to ship the whole roster inside a single-file build: named meshes
 * with int16 positions quantised into each mesh's own bounding box, uint16
 * triangles, and nothing else. No normals — they are rebuilt on load, which is
 * exact once the hard edges are split — and no UVs, because the paint is
 * shaded rather than textured. A car is about 110 KB.
 *
 * File layout, little-endian:
 *   'NMC1'  version:u8  meshCount:u8  pointCount:u8  flags:u8
 *   meshCount × { nameLen:u8  name[the two padded to an even length]
 *                  minX minY minZ extX extY extZ: f32
 *                  vertCount:u32  triCount:u32  reserved:u32
 *                  x y z:i16 × vertCount   a b c:u16 × triCount }
 *   pointCount × { name   x y z: f32 }
 *
 * Points are anchors in ground space (lamps, exhaust tips), so the lights sit
 * on the modelled light bars instead of being guessed from the body profile.
 */
export interface CarModelMesh {
  name: string;
  /** Ground space: y = 0 is the road, -Z is forward. Wheel meshes are in hub space. */
  positions: Float32Array;
  indices: Uint16Array;
}

export interface CarModel {
  meshes: CarModelMesh[];
  points: Record<string, [number, number, number]>;
}

const MAGIC = 0x31434d4e; // 'NMC1'
const VERSION = 1;

const files = import.meta.glob<string>('../assets/cars/*.nmc', { query: '?url', import: 'default', eager: true });

const cache = new Map<string, Promise<CarModel | null>>();

export function parseCarModel(buf: ArrayBuffer): CarModel {
  const dv = new DataView(buf);
  if (buf.byteLength < 8 || dv.getUint32(0, true) !== MAGIC || dv.getUint8(4) !== VERSION) {
    throw new Error('not a car model');
  }
  const meshCount = dv.getUint8(5)!;
  const pointCount = dv.getUint8(6)!;
  const bytes = new Uint8Array(buf);
  let o = 8;
  // Length byte + name is padded to an even count, so the buffers that follow
  // sit on a 2-byte boundary and can be viewed without copying.
  const name = (): string => {
    const n = bytes[o++]!;
    const s = String.fromCharCode(...bytes.subarray(o, o + n));
    o += n + (n % 2 === 0 ? 1 : 0);
    return s;
  };

  const meshes: CarModelMesh[] = [];
  for (let i = 0; i < meshCount; i++) {
    const meshName = name();
    const lo = [dv.getFloat32(o, true)!, dv.getFloat32(o + 4, true)!, dv.getFloat32(o + 8, true)!];
    const ext = [dv.getFloat32(o + 12, true)!, dv.getFloat32(o + 16, true)!, dv.getFloat32(o + 20, true)!];
    const verts = dv.getUint32(o + 24, true)!;
    const tris = dv.getUint32(o + 28, true)!;
    o += 36;
    const q = new Int16Array(buf, o, verts * 3);
    o += verts * 6;
    const indices = new Uint16Array(buf, o, tris * 3);
    o += tris * 6;
    const positions = new Float32Array(verts * 3);
    for (let v = 0; v < positions.length; v++) {
      const a = v % 3;
      positions[v] = lo[a]! + ((q[v]! + 32768) / 65535) * ext[a]!;
    }
    meshes.push({ name: meshName, positions, indices });
  }

  const points: Record<string, [number, number, number]> = {};
  for (let i = 0; i < pointCount; i++) {
    const pointName = name();
    points[pointName] = [dv.getFloat32(o, true)!, dv.getFloat32(o + 4, true)!, dv.getFloat32(o + 8, true)!];
    o += 12;
  }
  return { meshes, points };
}

/**
 * Fetch and decode a car's model. Each car is fetched once and remembered.
 * Resolves to null when the car has no model or it cannot be read, so callers
 * fall back to the lofted shell instead of failing to boot.
 */
export function loadCarModel(id: string): Promise<CarModel | null> {
  let pending = cache.get(id);
  if (!pending) {
    const url = Object.entries(files).find(([path]) => path.endsWith(`/${id}.nmc`))?.[1];
    pending = url
      ? fetch(url)
        .then((r) => {
          if (!r.ok) throw new Error(`car model "${id}": HTTP ${r.status}`);
          return r.arrayBuffer();
        })
        .then(parseCarModel)
        .catch((e: unknown) => {
          cache.delete(id);
          console.warn('[car] falling back to the lofted shell for', id, e);
          return null;
        })
      : Promise.resolve(null);
    cache.set(id, pending);
  }
  return pending;
}
