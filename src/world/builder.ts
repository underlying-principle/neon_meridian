/**
 * Static geometry accumulator. Everything in a chunk is baked into a handful of
 * merged meshes, which is what keeps draw calls low while the city stays dense.
 */
import * as THREE from 'three';

/** Raw typed-array output for the chunk worker (no THREE wrapper, transferable). */
export interface RawArrays {
  pos: Float32Array; nrm: Float32Array; uv: Float32Array; col: Float32Array;
  reg: Float32Array;
  /** Uint16 when the slot has fewer than 65536 vertices — halves index memory. */
  idx: Uint16Array | Uint32Array;
}

/** Box face selection for `MeshBuilder.box`, as a bit mask. */
export const F = { ZP: 1, ZN: 2, XP: 4, XN: 8, YP: 16, YN: 32 } as const;
/** Every face: the default for `box`. */
export const F_ALL = 0;

export class MeshBuilder {
  private pos: number[] = [];
  private nrm: number[] = [];
  private uv: number[] = [];
  private col: number[] = [];
  private reg: number[] = [];
  private idx: number[] = [];
  private vcount = 0;
  private hasRegion = false;

  /**
   * Added to the Y of every vertex pushed while it is set.
   *
   * Buildings are authored in local ground space (y = 0 is the pavement) but the
   * city sits on undulating terrain, so each building is built with this set to its
   * base height. It keeps `buildBuilding` free of a `+ baseY` on all forty of its
   * call sites.
   */
  yOffset = 0;

  /**
   * Atlas sub-rectangle `[u0, v0, uw, vh]` applied to every vertex pushed while
   * set. The facade shader wraps the interpolated world-scaled UV with `fract()`
   * inside this rectangle, so one material can hold several tileable facade
   * families (one draw call instead of four) without UV seam breakups.
   */
  region: [number, number, number, number] | null = null;

  get vertexCount(): number { return this.vcount; }
  get empty(): boolean { return this.vcount === 0; }

  /**
   * Quad with explicit UVs and colour. Vertices must be counter-clockwise when
   * viewed from the front face.
   */
  quad(
    a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3,
    ua: [number, number], ub: [number, number], uc: [number, number], ud: [number, number],
    color?: THREE.Color, normal?: THREE.Vector3,
  ): void {
    const n = normal ?? faceNormal(a, b, c);
    this.push(a, n, ua, color);
    this.push(b, n, ub, color);
    this.push(c, n, uc, color);
    this.push(d, n, ud, color);
    const i = this.vcount - 4;
    this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }

  /** Single triangle with explicit colour and normal (roof fans, gables). */
  tri(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, color?: THREE.Color, normal?: THREE.Vector3): void {
    const n = normal ?? faceNormal(a, b, c);
    this.push(a, n, [0, 0], color);
    this.push(b, n, [1, 0], color);
    this.push(c, n, [0, 1], color);
    const i = this.vcount - 3;
    this.idx.push(i, i + 1, i + 2);
  }

  /** Quad whose UVs are derived from world size (for tiling textures). */
  quadTiled(
    a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3,
    tileU: number, tileV: number, color?: THREE.Color, normal?: THREE.Vector3,
  ): void {
    const w = a.distanceTo(b);
    const h = a.distanceTo(d);
    this.quad(a, b, c, d, [0, 0], [w / tileU, 0], [w / tileU, h / tileV], [0, h / tileV], color, normal);
  }

    /**
   * Axis-aligned box (optionally yaw-rotated) with world-scaled UVs.
   *
   * `faces` is a mask of `F` selecting which faces to emit. Kit geometry is
   * mostly slabs bolted onto a wall — a sill, a sign box, a pier — and only
   * three of a slab's six faces are ever seen. 0 emits every face (minus the
   * bottom unless `skipBottom` is false).
   */
  box(
    cx: number, cy: number, cz: number, sx: number, sy: number, sz: number,
    rotY: number, color: THREE.Color, tile = 0, skipBottom = true, faces = F_ALL,
  ): void {
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    const cos = Math.cos(rotY), sin = Math.sin(rotY);
    const p = (x: number, y: number, z: number) => new THREE.Vector3(
      cx + x * cos - z * sin, cy + y, cz + x * sin + z * cos,
    );
    const tu = tile > 0 ? tile : Math.max(1, sx);
    const tv = tile > 0 ? tile : Math.max(1, sy);
    const want = (bit: number) => faces === F_ALL || (faces & bit) !== 0;
    type UV = [number, number];
    const o: UV = [0, 0];
    const w: UV = [sx / tu, 0], wt: UV = [sx / tu, sy / tv], t: UV = [0, sy / tv];
    const d: UV = [sz / tu, 0], dt: UV = [sz / tu, sy / tv];
    const ft: UV = [sx / tu, sz / tu], fb: UV = [0, sz / tu];

    if (want(F.ZP)) {
      this.quad(p(-hx, -hy, hz), p(hx, -hy, hz), p(hx, hy, hz), p(-hx, hy, hz), o, w, wt, t, color);
    }
    if (want(F.ZN)) {
      this.quad(p(hx, -hy, -hz), p(-hx, -hy, -hz), p(-hx, hy, -hz), p(hx, hy, -hz), o, w, wt, t, color);
    }
    // The two ends are measured along depth, not width.
    if (want(F.XP)) {
      this.quad(p(hx, -hy, hz), p(hx, -hy, -hz), p(hx, hy, -hz), p(hx, hy, hz), o, d, dt, t, color);
    }
    if (want(F.XN)) {
      this.quad(p(-hx, -hy, -hz), p(-hx, -hy, hz), p(-hx, hy, hz), p(-hx, hy, -hz), o, d, dt, t, color);
    }
    if (want(F.YP)) {
      this.quad(p(-hx, hy, hz), p(hx, hy, hz), p(hx, hy, -hz), p(-hx, hy, -hz), o, w, ft, fb, color);
    }
    if (faces === F_ALL ? !skipBottom : want(F.YN)) {
      this.quad(p(-hx, -hy, -hz), p(hx, -hy, -hz), p(hx, -hy, hz), p(-hx, -hy, hz), o, w, ft, fb, color);
    }
  }

/** Vertical cylinder (poles, bollards, tanks). */
  cylinder(
    cx: number, cy: number, cz: number, r: number, h: number, seg: number,
    color: THREE.Color, capTop = true, rTop = r,
  ): void {
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2;
      const a1 = ((i + 1) / seg) * Math.PI * 2;
      const x0 = cx + Math.cos(a0) * r, z0 = cz + Math.sin(a0) * r;
      const x1 = cx + Math.cos(a1) * r, z1 = cz + Math.sin(a1) * r;
      const x0t = cx + Math.cos(a0) * rTop, z0t = cz + Math.sin(a0) * rTop;
      const x1t = cx + Math.cos(a1) * rTop, z1t = cz + Math.sin(a1) * rTop;
      this.quad(
        new THREE.Vector3(x0, cy, z0), new THREE.Vector3(x1, cy, z1),
        new THREE.Vector3(x1t, cy + h, z1t), new THREE.Vector3(x0t, cy + h, z0t),
        [i / seg, 0], [(i + 1) / seg, 0], [(i + 1) / seg, h / 2], [i / seg, h / 2], color,
        new THREE.Vector3(Math.cos(a0), 0, Math.sin(a0)),
      );
      if (capTop) {
        this.quad(
          new THREE.Vector3(cx, cy + h, cz),
          new THREE.Vector3(x0t, cy + h, z0t),
          new THREE.Vector3(x1t, cy + h, z1t),
          new THREE.Vector3(cx, cy + h, cz),
          [0.5, 0.5], [0, 0], [1, 0], [0.5, 0.5], color,
          new THREE.Vector3(0, 1, 0),
        );
      }
    }
  }

  /** Thin tube between two points (cables, pipes). */
  tube(a: THREE.Vector3, b: THREE.Vector3, r: number, sides: number, color: THREE.Color, sag = 0): void {
    const dir = new THREE.Vector3().subVectors(b, a);
    const len = dir.length();
    if (len < 0.01) return;
    dir.normalize();
    const up = Math.abs(dir.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const side = new THREE.Vector3().crossVectors(dir, up).normalize();
    const up2 = new THREE.Vector3().crossVectors(side, dir).normalize();
    const segs = Math.max(2, Math.ceil(len / 2));
    const pt = (t: number, ang: number) => {
      const c = new THREE.Vector3().lerpVectors(a, b, t);
      c.y -= Math.sin(t * Math.PI) * sag;
      return c.addScaledVector(side, Math.cos(ang) * r).addScaledVector(up2, Math.sin(ang) * r);
    };
    for (let s = 0; s < segs; s++) {
      const t0 = s / segs, t1 = (s + 1) / segs;
      for (let i = 0; i < sides; i++) {
        const a0 = (i / sides) * Math.PI * 2, a1 = ((i + 1) / sides) * Math.PI * 2;
        this.quad(
          pt(t0, a0), pt(t1, a0), pt(t1, a1), pt(t0, a1),
          [0, 0], [1, 0], [1, 1], [0, 1], color,
        );
      }
    }
  }

  /** Flat ground quad facing up, for light pools and decals. */
  groundQuad(cx: number, cz: number, sx: number, sz: number, y: number, color: THREE.Color, rot = 0): void {
    const c = Math.cos(rot), s = Math.sin(rot);
    const p = (x: number, z: number) => new THREE.Vector3(cx + x * c - z * s, y, cz + x * s + z * c);
    // Counter-clockwise seen from above so the front face points +Y.
    this.quad(p(-sx / 2, -sz / 2), p(-sx / 2, sz / 2), p(sx / 2, sz / 2), p(sx / 2, -sz / 2),
      [0, 0], [0, 1], [1, 1], [1, 0], color, new THREE.Vector3(0, 1, 0));
  }

  /**
   * Upward-facing quad subdivided into a grid and draped over the terrain.
   *
   * A single quad spanning a whole 200 m tile would be flat while the ground rolls
   * underneath it, so road surfaces, sidewalks, decals and light pools all use this
   * with a cell size small enough that the seams stay invisible. Normals come from
   * finite differences of `yFn` so lighting follows the slope.
   */
  terrainQuad(
    cx: number, cz: number, sx: number, sz: number, yOff: number,
    yFn: (x: number, z: number) => number,
    opts: {
      cell?: number; tileU?: number; tileV?: number; color?: THREE.Color;
      /** 'world' tiles the UVs by world position; 'unit' spans 0..1 across the quad. */
      uv?: 'world' | 'unit';
    } = {},
  ): void {
    const cell = opts.cell ?? 4;
    const tileU = opts.tileU ?? 7;
    const tileV = opts.tileV ?? 7;
    const unit = opts.uv === 'unit';
    const nx = Math.max(1, Math.ceil(sx / cell));
    const nz = Math.max(1, Math.ceil(sz / cell));
    const hx = sx / 2, hz = sz / 2;
    const base = this.vcount;
    const n = new THREE.Vector3();
    const e = 1.5;

    for (let j = 0; j <= nz; j++) {
      const z = cz - hz + (j / nz) * sz;
      for (let i = 0; i <= nx; i++) {
        const x = cx - hx + (i / nx) * sx;
        this.pos.push(x, yFn(x, z) + yOff, z);
        const dyx = (yFn(x + e, z) - yFn(x - e, z)) / (2 * e);
        const dyz = (yFn(x, z + e) - yFn(x, z - e)) / (2 * e);
        n.set(-dyx, 1, -dyz).normalize();
        this.nrm.push(n.x, n.y, n.z);
        if (unit) this.uv.push(i / nx, j / nz);
        else this.uv.push(x / tileU, z / tileV);
        if (opts.color) this.col.push(opts.color.r, opts.color.g, opts.color.b);
        else this.col.push(1, 1, 1);
        this.vcount++;
      }
    }
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const a = base + j * (nx + 1) + i;
        const b = a + 1;
        const c = a + nx + 1;
        const d = c + 1;
        // (a, c, d) and (a, d, b) matches groundQuad's winding: front face is +Y.
        this.idx.push(a, c, d, a, d, b);
      }
    }
  }

  private push(p: THREE.Vector3, n: THREE.Vector3, uv: [number, number], color?: THREE.Color): void {
    this.pos.push(p.x, p.y + this.yOffset, p.z);
    this.nrm.push(n.x, n.y, n.z);
    this.uv.push(uv[0], uv[1]);
    if (color) this.col.push(color.r, color.g, color.b);
    else this.col.push(1, 1, 1);
    if (this.region) {
      this.reg.push(this.region[0], this.region[1], this.region[2], this.region[3]);
      this.hasRegion = true;
    }
    this.vcount++;
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    if (this.hasRegion) {
      // Pad the attribute up to the vertex count with identity regions so the
      // buffer stays consistent if a builder mixes region and non-region pushes.
      while (this.reg.length < this.vcount * 4) this.reg.push(0, 0, 1, 1);
      g.setAttribute('aRegion', new THREE.Float32BufferAttribute(this.reg, 4));
    }
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }

  /**
   * Raw typed-array output for the chunk worker: same data as `build()` without
   * the THREE wrapper, so it can be transferred between threads.
   */
  buildArrays(): RawArrays {
    // Small slots (markings, pools, foliage...) never exceed 65k vertices, and a
    // 16-bit index halves what has to be transferred, stored and uploaded.
    const idx = this.vcount <= 65535
      ? new Uint16Array(this.idx)
      : new Uint32Array(this.idx);
    return {
      pos: new Float32Array(this.pos),
      nrm: new Float32Array(this.nrm),
      uv: new Float32Array(this.uv),
      col: new Float32Array(this.col),
      reg: this.hasRegion ? new Float32Array(this.reg) : new Float32Array(0),
      idx,
    };
  }

  /**
   * Merge a geometry that carries its OWN vertex colours, multiplied by `tint`.
   *
   * Used for street furniture that is too detailed to author with box/quad calls
   * (parked cars): the source mesh keeps its paint/glass/rubber distinction and the
   * tint lets each stamped copy be a different body colour, all baked into the
   * chunk's existing batch.
   */
  addTinted(geo: THREE.BufferGeometry, matrix: THREE.Matrix4, tint: THREE.Color): void {
    const p = geo.getAttribute('position') as THREE.BufferAttribute;
    const n = geo.getAttribute('normal') as THREE.BufferAttribute | undefined;
    const c = geo.getAttribute('color') as THREE.BufferAttribute | undefined;
    const nm = new THREE.Matrix3().getNormalMatrix(matrix);
    const base = this.vcount;
    const v = new THREE.Vector3();
    const vn = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(matrix);
      this.pos.push(v.x, v.y + this.yOffset, v.z);
      if (n) {
        vn.fromBufferAttribute(n, i).applyMatrix3(nm).normalize();
        this.nrm.push(vn.x, vn.y, vn.z);
      } else this.nrm.push(0, 1, 0);
      this.uv.push(0, 0);
      if (c) this.col.push(c.getX(i) * tint.r, c.getY(i) * tint.g, c.getZ(i) * tint.b);
      else this.col.push(tint.r, tint.g, tint.b);
      this.vcount++;
    }
    const index = geo.getIndex();
    if (index) {
      for (let i = 0; i < index.count; i++) this.idx.push(base + index.getX(i));
    } else {
      for (let i = 0; i < p.count; i++) this.idx.push(base + i);
    }
  }

  /** Merge an existing geometry (with transform) into this builder. */
  addGeometry(geo: THREE.BufferGeometry, matrix: THREE.Matrix4, color: THREE.Color): void {
    const p = geo.getAttribute('position') as THREE.BufferAttribute;
    const n = geo.getAttribute('normal') as THREE.BufferAttribute | undefined;
    const uv = geo.getAttribute('uv') as THREE.BufferAttribute | undefined;
    const nm = new THREE.Matrix3().getNormalMatrix(matrix);
    const base = this.vcount;
    const v = new THREE.Vector3();
    const vn = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(matrix);
      this.pos.push(v.x, v.y + this.yOffset, v.z);
      if (n) {
        vn.fromBufferAttribute(n, i).applyMatrix3(nm).normalize();
        this.nrm.push(vn.x, vn.y, vn.z);
      } else this.nrm.push(0, 1, 0);
      if (uv) this.uv.push(uv.getX(i), uv.getY(i));
      else this.uv.push(0, 0);
      this.col.push(color.r, color.g, color.b);
      this.vcount++;
    }
    const index = geo.getIndex();
    if (index) {
      for (let i = 0; i < index.count; i++) this.idx.push(base + index.getX(i));
    } else {
      for (let i = 0; i < p.count; i++) this.idx.push(base + i);
    }
  }
}

function faceNormal(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3): THREE.Vector3 {
  const ab = new THREE.Vector3().subVectors(b, a);
  const ac = new THREE.Vector3().subVectors(c, a);
  return new THREE.Vector3().crossVectors(ab, ac).normalize();
}

export const C = {
  concrete: new THREE.Color(0x3c3e47),
  concreteDark: new THREE.Color(0x2a2c33),
  metal: new THREE.Color(0x4a4e58),
  metalDark: new THREE.Color(0x2e3138),
  plastic: new THREE.Color(0x2b2b31),
  rubber: new THREE.Color(0x121214),
  white: new THREE.Color(0xd8dbe2),
  warm: new THREE.Color(0xffd7a0),
  cyan: new THREE.Color(0x8ff4ff),
  magenta: new THREE.Color(0xff8ae0),
  amber: new THREE.Color(0xffb347),
  red: new THREE.Color(0xff4a4a),
  green: new THREE.Color(0x7dff9a),
  foliage: new THREE.Color(0x1d3a26),
  asphalt: new THREE.Color(0xffffff),
};
