/**
 * Parametric car geometry.
 *
 * A car is not a tube with a cabin dropped on it, and it is not a stack of boxes.
 * It is a set of stamped panels meeting along creases: rocker, shoulder, beltline,
 * roof rail, arch lips, bumper splits. Those creases are what the eye uses to read
 * the form, so this file models the body as an explicit 18-point cross-section —
 * not a superellipse — swept through ~34 stations along the length.
 *
 *   P0  floor centre        P9  roof centre
 *   P1  floor edge          P10 roof edge (left)
 *   P2  rocker              P11 roof rail (left)
 *   P3  shoulder (widest)   P12 glass mid (left)
 *   P4  beltline            P13 belt lip (left)
 *   P5  belt lip            P14 beltline (left)
 *   P6  glass mid           P15 shoulder (left)
 *   P7  roof rail           P16 rocker (left)
 *   P8  roof edge           P17 floor edge (left)
 *
 * Quads 5..7 (and 10..12) form the side glass band. Quads 8,9 form the roof, and
 * become the windscreen/backlight wherever the roofline is steeply raked. Wheel
 * arches are cut into the same shell by lifting the lower edge along a circular
 * arc and dropping the floor quads inside it, so the arch is a hole in the
 * bodywork rather than a decal — with a dark liner behind it so the shell does not
 * read as hollow.
 */
import * as THREE from 'three';
import { makeRadialSprite } from '../render/textures.ts';

export interface Station {
  z: number;
  /** Half-width at the shoulder (the widest point of the section). */
  w: number;
  /** Floor / rocker height before the arch cut. */
  y0: number;
  /** Top of the section: the hood on the nose, the roofline over the cabin. */
  y1: number;
  /** Half-width at the very top of the section — this is the greenhouse taper. */
  wt?: number;
  /** > 0 marks a greenhouse station: the beltline exists and the band is glazed. */
  glassTop?: number;
}

export interface CarShape {
  id: string;
  body: Station[];
  /** Retained for authoring notes; the shell carries its own roofline now. */
  cabin: { z: number; w: number; y: number }[];
  wheelR: number;
  wheelW: number;
  wheelbase: number;
  track: number;
  spoiler: 'none' | 'lip' | 'wing' | 'gt';
  /** Extra body kit: splitter, skirts, diffuser. */
  aero: boolean;
  /** 0 = coupe, 1 = sedan (adds rear doors + taller cabin). */
  roofType: 'coupe' | 'sedan' | 'hatch';
}

/** Points per cross-section ring. Fixed so the loft grid stays indexable. */
const NP = 18;

/**
 * One mesh per material out of a group of meshes. The cabin is some thirty
 * separate boxes; as thirty draws — submitted again by the reflection pass —
 * they cost more than the whole exterior.
 */
function mergeByMaterial(group: THREE.Object3D): void {
  group.updateMatrixWorld(true);
  const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const toLocal = group.matrixWorld.clone().invert();
  const keep: THREE.Object3D[] = [];
  group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.updateWorldMatrix(true, false);
      const g = m.geometry.clone().applyMatrix4(toLocal.clone().multiply(m.matrixWorld));
      const mat = m.material as THREE.Material;
      const list = byMat.get(mat);
      if (list) list.push(g);
      else byMat.set(mat, [g]);
    } else if (o !== group) {
      keep.push(o);
    }
  });
  group.clear();
  let i = 0;
  for (const [mat, geos] of byMat) {
    const mesh = new THREE.Mesh(mergeGeos(geos), mat);
    mesh.name = `${group.name}_${i++}`;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    group.add(mesh);
  }
  for (const o of keep) group.add(o);
}

/**
 * Cabin furniture, in body space relative to the group it returns.
 *
 * A cockpit view with no cockpit is the single clearest "this is a demo" tell,
 * so every shape with a greenhouse gets a floor, seats, a dash and a wheel. The
 * same cabin goes under the lofted shell and under the Blender-built one.
 *
 * `shell` means the car brings its own inner shell (the modelled one does), so
 * the roof, pillars and door skins are real surfaces and the stand-in panels
 * are left out; what is added instead is the bulkhead that shell lacks.
 */
export function buildInterior(
  shape: CarShape,
  ride: number,
  shell = false,
  accentColor = 0x35e8ff,
): { interior: THREE.Group; hasInterior: boolean; cockpitEye: THREE.Vector3 } {
  const interior = new THREE.Group();
  interior.name = 'interior';
  const cockpitEye = new THREE.Vector3(0, 0.3, 0);
  const cabinSt = shape.body.filter((st) => (st.glassTop ?? 0) > 0);
  const hasInterior = cabinSt.length >= 2;
  if (hasInterior) {
    const zFront = cabinSt[0]!.z;
    const zBack = cabinSt[cabinSt.length - 1]!.z;
    const roofYc = Math.max(...cabinSt.map((st) => st.y1));
    const floorY = Math.min(...cabinSt.map((st) => st.y0)) + 0.22;
    const halfWc = Math.max(...cabinSt.map((st) => st.wt ?? st.w * 0.78)) * 0.94;

    const eyeZ = zFront + (zBack - zFront) * 0.34;
    const eyeY = floorY + 0.74;
    const dashZ = eyeZ - 0.60;
    const wheelZ = eyeZ - 0.45;
    // The driver sits behind the wheel, which is on the left; from the centre
    // line the eye is over the transmission tunnel, between the seats.
    cockpitEye.set(-0.36, eyeY - ride, eyeZ);

    const trim = new THREE.MeshStandardMaterial({ color: 0x252a34, roughness: 0.7, metalness: 0.16 });
    const carpet = new THREE.MeshStandardMaterial({ color: 0x111318, roughness: 0.96, metalness: 0.0 });
    const soft = new THREE.MeshStandardMaterial({ color: 0x2e3340, roughness: 0.84, metalness: 0.06 });
    const wheelRim = new THREE.MeshStandardMaterial({ color: 0x1a1d25, roughness: 0.5, metalness: 0.4 });
    const display = new THREE.MeshBasicMaterial({ color: 0x2fb9d8, toneMapped: false });
    const amber = new THREE.MeshBasicMaterial({ color: 0xff8a3d, toneMapped: false });
    // Cabin neon, in the car's own glow colour.
    const accent = new THREE.MeshBasicMaterial({ color: accentColor, toneMapped: false });
    // The glass is opaque and the shell encloses the cabin, so nothing from the
    // street reaches it: it carries its own light, or the dash is a black mass.
    const cabinFill = new THREE.PointLight(0xd9e8ff, 7.5, 3.0, 1.9);
    cabinFill.position.set(0, eyeY + 0.06, eyeZ + 0.16);
    interior.add(cabinFill);

    // The dash spans to the doors. (The roof is far narrower than the doors;
    // sizing the dash to it left a gap at either A-pillar.)
    const belt = atZ(shape.body, eyeZ, (st) => st.y0 + (st.y1 - st.y0) * 0.64);
    const halfDash = shell ? atZ(shape.body, dashZ, (st) => st.w) * 0.965 : halfWc;
    const midZ = (zFront + zBack) / 2;

    const floor = new THREE.Mesh(new THREE.BoxGeometry(halfDash * 2, 0.06, zBack - zFront), carpet);
    floor.position.set(0, floorY, midZ);
    interior.add(floor);
    const tunnel = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.2, zBack - zFront - 0.2), trim);
    tunnel.position.set(0, floorY + 0.13, midZ);
    interior.add(tunnel);

    if (!shell) {
      for (const sgn of [-1, 1]) {
        const card = new THREE.Mesh(new THREE.BoxGeometry(0.05, roofYc - floorY - 0.16, zBack - zFront - 0.1), soft);
        card.position.set(sgn * (halfWc - 0.03), (floorY + roofYc) / 2 - 0.02, midZ);
        interior.add(card);
        const arm = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.07, 0.5), trim);
        arm.position.set(sgn * (halfWc - 0.09), floorY + 0.34, eyeZ - 0.1);
        interior.add(arm);
      }
    } else {
      // The shell's cabin starts a hand's width under the beltline and is open
      // at the cowl: without these the view under the dash and below the doors
      // runs straight out through the wheel wells.
      const scuttle = cabinSt[0]!.y1;
      const bulkhead = new THREE.Mesh(new THREE.BoxGeometry(halfDash * 2, scuttle - floorY, 0.06), carpet);
      bulkhead.position.set(0, (floorY + scuttle) / 2, zFront + 0.06);
      interior.add(bulkhead);
      const lowTop = belt - 0.28;
      for (const sgn of [-1, 1]) {
        const low = new THREE.Mesh(new THREE.BoxGeometry(0.05, lowTop - floorY, zBack - zFront - 0.1), soft);
        low.position.set(sgn * (halfDash - 0.02), (floorY + lowTop) / 2, midZ);
        interior.add(low);
        const arm = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.05, 0.5), trim);
        arm.position.set(sgn * (halfDash - 0.07), lowTop - 0.04, eyeZ - 0.1);
        interior.add(arm);
        // Neon along the door top.
        const strip = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.014, (zBack - zFront) * 0.62), accent);
        strip.position.set(sgn * (halfDash - 0.035), belt - 0.09, midZ);
        interior.add(strip);
      }
    }

    const dash = new THREE.Mesh(new THREE.BoxGeometry(halfDash * 2, 0.30, 0.44), soft);
    dash.position.set(0, floorY + 0.36, dashZ);
    dash.rotation.x = -0.14;
    interior.add(dash);
    // Neon across the dash top, just behind the cluster, where the driver sees it.
    const dashStrip = new THREE.Mesh(new THREE.BoxGeometry(halfDash * 1.92, 0.012, 0.012), accent);
    dashStrip.position.set(0, floorY + 0.542, dashZ + 0.187);
    interior.add(dashStrip);
    const cowl = new THREE.Mesh(new THREE.BoxGeometry(halfDash * 1.96, 0.08, 0.30), trim);
    cowl.position.set(0, floorY + 0.52, dashZ - 0.14);
    interior.add(cowl);

    // A wide digital cluster behind the wheel, and a centre display.
    const binnacle = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.17, 0.20), trim);
    binnacle.position.set(-0.36, floorY + 0.52, dashZ + 0.02);
    interior.add(binnacle);
    const cluster = new THREE.Mesh(new THREE.PlaneGeometry(0.46, 0.105), display);
    cluster.position.set(-0.36, floorY + 0.525, dashZ + 0.125);
    interior.add(cluster);

    const stack = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.24, 0.14), trim);
    stack.position.set(0.14, floorY + 0.47, dashZ + 0.09);
    stack.rotation.x = -0.2;
    interior.add(stack);
    const centre = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.13), amber);
    centre.position.set(0.14, floorY + 0.475, dashZ + 0.165);
    centre.rotation.x = -0.2;
    interior.add(centre);

    const wheelGrp = new THREE.Group();
    wheelGrp.position.set(-0.36, floorY + 0.50, wheelZ);
    wheelGrp.rotation.x = -0.40;
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.165, 0.019, 8, 26), wheelRim);
    wheelGrp.add(rim);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.035, 12), trim);
    hub.rotation.x = Math.PI / 2;
    wheelGrp.add(hub);
    for (const a of [0, 2.2, -2.2]) {
      const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.15, 0.018), wheelRim);
      spoke.position.set(Math.sin(a) * 0.075, Math.cos(a) * 0.075, 0);
      spoke.rotation.z = -a;
      wheelGrp.add(spoke);
    }
    interior.add(wheelGrp);

    for (const sx of [-0.36, 0.36]) {
      const cushion = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.10, 0.46), trim);
      cushion.position.set(sx, floorY + 0.10, eyeZ + 0.26);
      interior.add(cushion);
      const backrest = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.58, 0.11), trim);
      backrest.position.set(sx, floorY + 0.40, eyeZ + 0.50);
      backrest.rotation.x = 0.18;
      interior.add(backrest);
      const headrest = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.16, 0.09), trim);
      headrest.position.set(sx, floorY + 0.76, eyeZ + 0.54);
      interior.add(headrest);
    }

    if (!shell) {
      // Stand-ins for the roof and pillars a single-surface shell cannot show
      // from the inside.
      for (const sgn of [-1, 1]) {
        const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.5, 0.07), soft);
        pillar.position.set(sgn * (halfWc - 0.07), floorY + 0.52, zFront + 0.04);
        pillar.rotation.z = sgn * 0.16;
        interior.add(pillar);
      }
      const liner = new THREE.Mesh(new THREE.BoxGeometry(halfWc * 1.9, 0.04, zBack - zFront - 0.2), soft);
      liner.position.set(0, roofYc - 0.03, midZ);
      interior.add(liner);
    }

    const mirrorStalk = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.09, 0.02), trim);
    mirrorStalk.position.set(0, roofYc - 0.16, zFront + 0.10);
    interior.add(mirrorStalk);
    const rearMirror = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.055, 0.03), trim);
    rearMirror.position.set(0, roofYc - 0.21, zFront + 0.10);
    interior.add(rearMirror);
  }
  interior.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) { m.castShadow = false; m.receiveShadow = false; }
  });

  mergeByMaterial(interior);
  return { interior, hasInterior, cockpitEye };
}

/**
 * Merge a batch of geometries that share a material into one buffer, so forty
 * detail parts (seams, handles, slats, badges) cost one draw call instead of forty.
 * Everything is converted to non-indexed first — these parts are tiny, and it
 * removes any index-offset bookkeeping.
 */
export function mergeGeos(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  for (const g of geos) {
    const ng = g.index ? g.toNonIndexed() : g;
    const p = ng.getAttribute('position');
    const n = ng.getAttribute('normal');
    const u = ng.getAttribute('uv');
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      nor.push(n ? n.getX(i) : 0, n ? n.getY(i) : 1, n ? n.getZ(i) : 0);
      uv.push(u ? u.getX(i) : 0, u ? u.getY(i) : 0);
    }
    if (ng !== g) ng.dispose();
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  out.computeBoundingSphere();
  return out;
}

/** Collects detail parts per material, then emits one mesh per material. */
class PartBag {
  private byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();

  add(geo: THREE.BufferGeometry, mat: THREE.Material, m?: THREE.Matrix4): void {
    if (m) geo.applyMatrix4(m);
    const list = this.byMat.get(mat);
    if (list) list.push(geo);
    else this.byMat.set(mat, [geo]);
  }

  build(target: THREE.Object3D, name: string): void {
    let i = 0;
    for (const [mat, geos] of this.byMat) {
      const mesh = new THREE.Mesh(mergeGeos(geos), mat);
      mesh.name = `${name}_${i++}`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      target.add(mesh);
    }
    this.byMat.clear();
  }
}

/** Box helper: half-extents, centre, optional euler. */
function box(
  hx: number, hy: number, hz: number,
  x: number, y: number, z: number,
  rx = 0, ry = 0, rz = 0,
): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(hx * 2, hy * 2, hz * 2);
  const m = new THREE.Matrix4()
    .makeRotationFromEuler(new THREE.Euler(rx, ry, rz))
    .setPosition(x, y, z);
  g.applyMatrix4(m);
  return g;
}

/** Smoothly interpolated station property at an arbitrary z. */
function atZ(stations: Station[], z: number, pick: (s: Station) => number): number {
  const n = stations.length;
  if (z <= stations[0]!.z) return pick(stations[0]!);
  if (z >= stations[n - 1]!.z) return pick(stations[n - 1]!);
  for (let i = 0; i < n - 1; i++) {
    const a = stations[i]!, b = stations[i + 1]!;
    if (z >= a.z && z <= b.z) {
      const t = (z - a.z) / Math.max(1e-6, b.z - a.z);
      return pick(a) + (pick(b) - pick(a)) * t;
    }
  }
  return pick(stations[n - 1]!);
}

/**
 * Height of the wheel-arch opening at z, as a half-ellipse that blends into the
 * rocker at both ends. Using a circle instead would leave a step where the arch
 * meets the sill, because the axle centre is well above the rocker.
 */
function archHeight(z: number, sillBase: number, shape: CarShape): number {
  const ra = shape.wheelR * 1.17;
  let h = sillBase;
  for (const zA of [-shape.wheelbase / 2, shape.wheelbase / 2]) {
    const dz = Math.abs(z - zA);
    if (dz >= ra) continue;
    const k = Math.sqrt(1 - (dz / ra) * (dz / ra));
    h = Math.max(h, sillBase + (shape.wheelR * 2.16 - sillBase) * k);
  }
  return h;
}

interface RingPoint { x: number; y: number }

function sectionRing(st: Station, shape: CarShape): { pts: RingPoint[]; sill: number; cabin: boolean; openBottom: boolean } {
  const cabin = (st.glassTop ?? 0) > 0;
  const sillBase = st.y0;
  const sill = archHeight(st.z, sillBase, shape);
  const openBottom = sill > sillBase + 0.004;
  const w = st.w;
  const y1 = st.y1;
  const span = Math.max(0.05, y1 - sill);
  // A door skin is nearly vertical: the sill tucks in ~5 %, the shoulder is the
  // widest point at just under half height, and the beltline steps in 1.5 %. A
  // bigger tuck than this turns the whole flank into a smooth bulge, which is what
  // makes a procedural car read as a bar of soap.
  const wSill = w * 0.945;
  const wBelt = w * (cabin ? 0.984 : 0.992);
  const wRoof = st.wt ?? w * (cabin ? 0.78 : 0.90);
  const ySho = sill + span * (cabin ? 0.46 : 0.50);
  const belt = sill + span * (cabin ? 0.64 : 0.82);

  const half: RingPoint[] = [
    { x: 0, y: sill },
    { x: wSill * 0.56, y: sill + 0.004 },
    { x: wSill, y: sill + 0.020 },
    { x: w, y: ySho },
    { x: wBelt, y: belt - 0.020 },
    { x: wBelt * 0.985, y: belt + 0.018 },
    { x: wBelt * 0.972, y: belt + (y1 - belt) * 0.55 },
    // Top of the glass. The band has to stop well below the roof, otherwise the
    // whole greenhouse — roof included — is one dark pane and reads as a hole
    // cut in the car rather than as windows with a roof above them.
    { x: wRoof * 1.012, y: y1 - 0.085 },
    { x: wRoof * 0.965, y: y1 - 0.030 },
    { x: 0, y: y1 },
  ];
  const pts: RingPoint[] = half.slice(0, 10);
  for (let i = 8; i >= 1; i--) pts.push({ x: -half[i]!.x, y: half[i]!.y });
  return { pts, sill, cabin, openBottom };
}

interface Shell {
  paint: THREE.BufferGeometry;
  glass: THREE.BufferGeometry | null;
  /** Per-station sill after the arch cut, for placing trim. */
  sills: number[];
}

/**
 * Profile points that must read as a hard crease rather than a smooth roll:
 * shoulder, belt lip, roof rail — and their mirrors. Duplicating the vertex row
 * at each of these is what stops `computeVertexNormals` averaging the crease into
 * a soft bulge; the highlight line along the shoulder is most of what makes a car
 * body read as stamped steel instead of as a bar of soap.
 */
const CREST = [3, 4, 7, 11, 14, 15];

function buildShell(stations: Station[], shape: CarShape): Shell {
  const rows = stations.length;
  const pos: number[] = [];
  const uv: number[] = [];
  const idxPaint: number[] = [];
  const idxGlass: number[] = [];
  const rings: ReturnType<typeof sectionRing>[] = [];

  for (let i = 0; i < rows; i++) {
    const r = sectionRing(stations[i]!, shape);
    rings.push(r);
    for (let j = 0; j < NP; j++) {
      pos.push(r.pts[j]!.x, r.pts[j]!.y, stations[i]!.z);
      // UV: u around the section, v along the length. Panel paint is flat colour
      // here, so this only has to be monotonic.
      uv.push(j / NP, i / (rows - 1));
    }
  }

  // One duplicated copy of the whole grid per crease, so a quad below a crease
  // and a quad above it never share a vertex (and therefore never share a normal).
  const crestBase = CREST.map(() => {
    const base = pos.length / 3;
    for (let i = 0; i < rows; i++) {
      for (let j = 0; j < NP; j++) {
        const src = i * NP + j;
        pos.push(pos[src * 3]!, pos[src * 3 + 1]!, pos[src * 3 + 2]!);
        uv.push(j / NP, i / (rows - 1));
      }
    }
    return base;
  });

  /** Which crease copy a profile point belongs to (-1 = the base grid). */
  const copyOf = (j: number): number => {
    let c = -1;
    for (let k = 0; k < CREST.length; k++) if (j >= CREST[k]!) c = k;
    return c;
  };
  const vIndex = (i: number, j: number): number => {
    const c = copyOf(j);
    return c < 0 ? i * NP + j : crestBase[c]! + i * NP + j;
  };

  // Ring index -> quad band. The right flank runs 0 (floor centre) up to 9 (roof
  // centre); the left flank is mirrored and runs 10 (just below the roof rail)
  // back down to 17 (floor). The glazed side band is therefore 5..6 on the right
  // and 11..12 on the left — the previous set was {5,6,10,11}, which glazed the
  // roof rail on one side and left the lower half of the window painted as
  // bodywork on the other. That asymmetry is why the cabin read as a solid lump.
  const GLASS_SIDE = new Set([5, 6, 11, 12]);
  const cabinIdx: number[] = [];
  for (let i = 0; i < rows; i++) if ((stations[i]!.glassTop ?? 0) > 0) cabinIdx.push(i);
  const firstCabin = cabinIdx.length ? cabinIdx[0]! : -1;
  const lastCabin = cabinIdx.length ? cabinIdx[cabinIdx.length - 1]! : -1;

  for (let i = 0; i < rows - 1; i++) {
    const a = stations[i]!, b = stations[i + 1]!;
    const ra = rings[i]!, rb = rings[i + 1]!;
    const dz = Math.max(1e-5, Math.abs(b.z - a.z));
    const rake = Math.abs(b.y1 - a.y1) / dz;
    // A steeply raked top surface between two greenhouse stations is the
    // windscreen or the backlight, not the roof.
    const topGlass = ra.cabin && rb.cabin && rake > 0.30;
    // Leave the first and last two greenhouse stations unglazed on the flanks:
    // that is the A- and C-pillar, and without it the whole cabin is one dark
    // pane with nothing holding the roof up.
    const sideGlass = ra.cabin && rb.cabin
      && i >= firstCabin + 1 && i + 1 <= lastCabin - 1;
    for (let j = 0; j < NP; j++) {
      // Floor quads are dropped inside an arch so the wheel sits in a well.
      if ((j === 0 || j === 17) && (ra.openBottom || rb.openBottom)) continue;
      const j2 = (j + 1) % NP;
      const p = vIndex(i, j);
      const q = vIndex(i, j2);
      const r = vIndex(i + 1, j);
      const s2 = vIndex(i + 1, j2);
      const glass = (sideGlass && GLASS_SIDE.has(j)) || (topGlass && (j === 8 || j === 9));
      const target = glass ? idxGlass : idxPaint;
      target.push(p, q, r, q, s2, r);
    }
  }

  // End caps. The nose faces -Z and the tail faces +Z, so they wind opposite ways.
  for (const end of [0, rows - 1]) {
    const st = stations[end]!;
    const base = pos.length / 3;
    pos.push(0, (st.y0 + st.y1) / 2, st.z);
    uv.push(0.5, 0.5);
    const start = end * NP;
    for (let j = 0; j < NP; j++) {
      const a = start + j;
      const b = start + ((j + 1) % NP);
      if (end === 0) idxPaint.push(base, b, a);
      else idxPaint.push(base, a, b);
    }
  }

  const mk = (idx: number[]): THREE.BufferGeometry => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos.slice(), 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv.slice(), 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  };

  return {
    paint: mk(idxPaint),
    glass: idxGlass.length ? mk(idxGlass) : null,
    sills: rings.map((r) => r.sill),
  };
}

function latheTire(r: number, width: number): THREE.BufferGeometry {
  const hw = width / 2;
  // A real sidewall: bead, bulge, shoulder radius, then a flat tread band with
  // slightly rounded shoulders. The bulge is what makes a tyre read as rubber
  // rather than as a black disc.
  const pts = [
    new THREE.Vector2(r * 0.70, -hw * 0.86),
    new THREE.Vector2(r * 0.80, -hw),
    new THREE.Vector2(r * 0.90, -hw * 1.02),
    new THREE.Vector2(r * 0.965, -hw * 0.94),
    new THREE.Vector2(r * 0.995, -hw * 0.70),
    new THREE.Vector2(r, -hw * 0.30),
    new THREE.Vector2(r, hw * 0.30),
    new THREE.Vector2(r * 0.995, hw * 0.70),
    new THREE.Vector2(r * 0.965, hw * 0.94),
    new THREE.Vector2(r * 0.90, hw * 1.02),
    new THREE.Vector2(r * 0.80, hw),
    new THREE.Vector2(r * 0.70, hw * 0.86),
  ];
  const geo = new THREE.LatheGeometry(pts, 30);
  geo.rotateZ(Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Wheel assembly. The rim face is built as a single merged geometry (barrel, ten
 * tapered spokes, hub, centre cap, lip ring) so a wheel is two draw calls.
 */
function buildWheel(
  r: number, width: number, rimColor: number,
  rubber: THREE.Material, metal: THREE.Material, dark: THREE.Material,
): THREE.Group {
  const g = new THREE.Group();

  const tire = new THREE.Mesh(latheTire(r, width), rubber);
  tire.castShadow = true;
  g.add(tire);

  const parts: THREE.BufferGeometry[] = [];
  const face = r * 0.755;
  // Barrel: the visible inner surface of the rim.
  {
    const barrel = new THREE.CylinderGeometry(face, face * 0.96, width * 0.94, 26, 1, true);
    barrel.rotateZ(Math.PI / 2);
    parts.push(barrel);
  }
  // Ten spokes, tapered from the hub outward, with a slight concave dish.
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    const len = face * 0.94;
    const spoke = new THREE.BoxGeometry(width * 0.10, len, r * 0.062);
    const m = new THREE.Matrix4()
      .makeRotationX(-a)
      .setPosition(width * 0.22, Math.cos(a) * len * 0.5, Math.sin(a) * len * 0.5);
    spoke.applyMatrix4(m);
    parts.push(spoke);
  }
  // Hub + centre cap.
  {
    const hub = new THREE.CylinderGeometry(r * 0.20, r * 0.22, width * 0.5, 18);
    hub.rotateZ(Math.PI / 2);
    hub.translate(width * 0.26, 0, 0);
    parts.push(hub);
    const cap = new THREE.CylinderGeometry(r * 0.115, r * 0.115, 0.02, 14);
    cap.rotateZ(Math.PI / 2);
    cap.translate(width * 0.50, 0, 0);
    parts.push(cap);
  }
  // Lip ring: catches the environment and draws the wheel's outline at night.
  {
    const lip = new THREE.TorusGeometry(face * 0.99, r * 0.030, 6, 30);
    lip.rotateY(Math.PI / 2);
    lip.translate(width * 0.40, 0, 0);
    parts.push(lip);
  }
  const rimMesh = new THREE.Mesh(mergeGeos(parts), metal);
  rimMesh.castShadow = true;
  g.add(rimMesh);

  // Brake disc + caliper, seen through the spokes.
  const discParts: THREE.BufferGeometry[] = [];
  {
    const disc = new THREE.CylinderGeometry(r * 0.60, r * 0.60, 0.026, 24);
    disc.rotateZ(Math.PI / 2);
    disc.translate(width * 0.06, 0, 0);
    discParts.push(disc);
    const caliper = new THREE.BoxGeometry(0.055, 0.17, 0.10);
    caliper.translate(width * 0.09, r * 0.30, -0.06);
    discParts.push(caliper);
  }
  const discMesh = new THREE.Mesh(mergeGeos(discParts), dark);
  g.add(discMesh);

  void rimColor;
  return g;
}

export interface CarMeshes {
  group: THREE.Group;
  /** Everything that should rotate with the chassis (body-space, not ground-space). */
  bodyGroup: THREE.Group;
  body: THREE.Mesh;
  glass: THREE.Mesh;
  wheels: THREE.Group[];
  brakeMat: THREE.MeshStandardMaterial;
  headMat: THREE.MeshStandardMaterial;
  underglow: THREE.Mesh;
  exhausts: THREE.Vector3[];
  /** Cabin furniture, only ever seen from the cockpit view. */
  interior: THREE.Group;
  /** True once the cabin has been built (sports shapes get one, vans do not). */
  hasInterior: boolean;
  /** Driver eye point in body space, derived from the cabin dimensions. */
  cockpitEye: THREE.Vector3;
  /** Where the hood cam sits, in body space. */
  hoodEye: THREE.Vector3;
  /** Inner surface of the greenhouse, shown only in the cockpit view (modelled car). */
  cabin?: THREE.Mesh;
  /** Exterior pieces the cockpit view hides along with the shell and the glass. */
  cockpitHidden?: THREE.Object3D[];
  /** Neon that follows the underglow's colour — the rim rings on a modelled car. */
  accentMat?: THREE.MeshBasicMaterial;
}

export interface CarLook {
  paint: number;
  wheelColor: number;
  glow: number;
  /** Neon-canyon reflection probe; without it the paint reflects a black sky. */
  envMap?: THREE.Texture | null;
}

/**
 * Where the hood cam sits, in body space: over the bonnet, clear of the screen.
 * Anywhere behind the cowl puts the camera among the cabin furniture, and the
 * rear-view mirror a hand's width in front of the lens.
 */
export function hoodEyePoint(shape: CarShape, ride: number): THREE.Vector3 {
  const S = shape.body;
  const cowl = S.find((st) => (st.glassTop ?? 0) > 0);
  if (!cowl) return new THREE.Vector3(0, 0.44, -0.24);
  const z = cowl.z - 0.34;
  return new THREE.Vector3(0, atZ(S, z, (s) => s.y1) - ride + 0.12, z);
}

export function buildCarMesh(shape: CarShape, look: CarLook): CarMeshes {
  const group = new THREE.Group();
  group.name = `car_${shape.id}`;

  // The shell is authored in ground space (y = 0 is the road). The physics body
  // sits at ride height, so all chassis geometry is shifted down inside a child
  // group; the outer group is then the rigid-body transform.
  const RIDE = shape.wheelR + 0.435;
  const inner = new THREE.Group();
  inner.position.y = -RIDE;
  group.add(inner);

  // ---- Paint --------------------------------------------------------------
  // Base coat plus clearcoat: metalness stays low because the *clearcoat* is what
  // produces the sharp highlight. Driving metalness up to 0.45 with a dark base
  // removed the diffuse term entirely, which is why the car read as black plastic.
  const paint = new THREE.MeshPhysicalMaterial({
    color: look.paint,
    metalness: 0.26,
    roughness: 0.34,
    clearcoat: 1.0,
    clearcoatRoughness: 0.055,
    envMap: look.envMap ?? null,
    envMapIntensity: 1.25,
    // No sheen. Sheen is a cloth retroreflection; on a near-flat horizontal panel
    // viewed at a shallow angle it added a pale blue-grey wash across the whole
    // bonnet, which is what turned the car's nose into a white plate.
  });
  // Grazing-angle sheen. Without it a dark car at night is a silhouette no matter
  // how good the geometry is: the silhouette is the only place the eye can read
  // the form, so it has to be lifted off the background.
  paint.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      /* glsl */`
      #include <emissivemap_fragment>
      {
        vec3 Vv = normalize( vViewPosition );
        // Power 5 confines this to the actual silhouette. At 3.2 it was still
        // strong on a bonnet seen from a low camera, and the whole nose glowed.
        float fres = pow( 1.0 - clamp( dot( normal, Vv ), 0.0, 1.0 ), 5.0 );
        totalEmissiveRadiance += vec3( 0.30, 0.36, 0.48 ) * fres * 0.40;
      }
      `,
    );
  };

  const carbon = new THREE.MeshPhysicalMaterial({
    color: 0x14161b, metalness: 0.5, roughness: 0.44, clearcoat: 0.7, clearcoatRoughness: 0.22,
  });
  const rubber = new THREE.MeshStandardMaterial({ color: 0x17181c, roughness: 0.74, metalness: 0.06, envMap: look.envMap ?? null, envMapIntensity: 0.9 });
  const chrome = new THREE.MeshStandardMaterial({
    color: 0xd6dbe4, metalness: 1.0, roughness: 0.14, envMap: look.envMap ?? null, envMapIntensity: 1.6,
  });
  const darkTrim = new THREE.MeshStandardMaterial({
    color: 0x0e1014, metalness: 0.35, roughness: 0.62, envMap: look.envMap ?? null, envMapIntensity: 0.8,
  });
  const seamMat = new THREE.MeshStandardMaterial({ color: 0x05060a, metalness: 0.2, roughness: 0.9 });
  const wheelMetal = new THREE.MeshStandardMaterial({
    // Metalness 0.92 in a dark canyon reflects a dark canyon. 0.78 with a bit
    // more roughness keeps the rim reading as metal under a single street lamp.
    color: look.wheelColor, metalness: 0.58, roughness: 0.30,
    envMap: look.envMap ?? null, envMapIntensity: 2.6,
  });
  const discMat = new THREE.MeshStandardMaterial({ color: 0x6a6e76, metalness: 0.9, roughness: 0.34 });

  // ---- Body shell ---------------------------------------------------------
  const shell = buildShell(shape.body, shape);
  const body = new THREE.Mesh(shell.paint, paint);
  body.name = 'carPaint';
  body.castShadow = true;
  body.receiveShadow = true;
  inner.add(body);

  // Metalness tints the reflection by the base colour, so a near-black base makes
  // a mirror that reflects nothing — the greenhouse went to a flat void. A mid
  // slate base with a very low roughness reads as tinted glass that still catches
  // every lamp down the street.
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x2b3a4a,
    metalness: 0.62,
    roughness: 0.045,
    clearcoat: 1.0,
    clearcoatRoughness: 0.01,
    envMap: look.envMap ?? null,
    envMapIntensity: 3.2,
    // A very dim self-illumination stands in for the cabin light bouncing off the
    // inside of the screen. Without it the rear window is a black rectangle when
    // seen from directly behind, which is the default chase-cam angle.
    emissive: 0x0b141c,
    emissiveIntensity: 0.55,
    side: THREE.DoubleSide,
  });
  const glass = new THREE.Mesh(shell.glass ?? new THREE.BufferGeometry(), glassMat);
  inner.add(glass);

  const S = shape.body;
  const noseZ = S[0]!.z;
  const tailZ = S[S.length - 1]!.z;
  const length = tailZ - noseZ;
  const axleF = -shape.wheelbase / 2;
  const axleR = shape.wheelbase / 2;
  const halfW = Math.max(...S.map((s) => s.w));
  const roofY = Math.max(...S.map((s) => s.y1));
  const wheelR = shape.wheelR;

  const parts = new PartBag();

  // ---- Arch liners --------------------------------------------------------
  // The shell is single-sided, so without these you look straight through an arch
  // into the car's interior and out the other side.
  const linerMat = new THREE.MeshStandardMaterial({
    color: 0x0b0c10, roughness: 0.92, metalness: 0.0, side: THREE.DoubleSide,
  });
  for (const zA of [axleF, axleR]) {
    for (const sx of [-1, 1]) {
      // A tube along the wheel axis. Open-ended and double-sided, because the
      // inside of the well is exactly what you are looking at through the arch.
      const g2 = new THREE.CylinderGeometry(
        wheelR * 1.02, wheelR * 1.02, shape.wheelW * 2.4, 18, 1, true,
      );
      g2.rotateZ(Math.PI / 2);
      g2.translate(sx * (shape.track / 2 - shape.wheelW * 0.30), wheelR, zA);
      parts.add(g2, linerMat);
      // Inner wall, so the well is closed at the back.
      const wall = new THREE.CircleGeometry(wheelR * 1.02, 18);
      wall.rotateY(Math.PI / 2);
      wall.translate(sx * (shape.track / 2 - shape.wheelW * 1.5), wheelR, zA);
      parts.add(wall, linerMat);
    }
  }

  // ---- Panel shut lines ---------------------------------------------------
  // Four vertical seams per side plus a bonnet and boot cut. Each is a hairline
  // of near-black sitting 2 mm proud of the skin: at chase distance that is the
  // difference between "car" and "smooth blue lump".
  const seamZ = shape.roofType === 'sedan'
    ? [noseZ + length * 0.36, noseZ + length * 0.53, noseZ + length * 0.66]
    : [noseZ + length * 0.40, noseZ + length * 0.66];
  for (const sz of seamZ) {
    const wHere = atZ(S, sz, (s) => s.w);
    const sillHere = Math.max(
      atZ(S, sz, (s) => s.y0),
      archHeight(sz, atZ(S, sz, (s) => s.y0), shape),
    );
    const beltHere = atZ(S, sz, (s) => {
      const cab = (s.glassTop ?? 0) > 0;
      const span = s.y1 - s.y0;
      return s.y0 + span * (cab ? 0.58 : 0.80);
    });
    for (const sx of [-1, 1]) {
      const h = beltHere - sillHere - 0.03;
      parts.add(
        box(0.005, h / 2, 0.0035, sx * (wHere * 1.004), sillHere + 0.02 + h / 2, sz),
        seamMat,
      );
    }
  }
  // Bonnet cut: follows the hood surface across the car at the cowl, and along
  // both fender tops.
  {
    const zCowl = noseZ + length * (shape.roofType === 'sedan' ? 0.40 : 0.42);
    const yCowl = atZ(S, zCowl, (s) => s.y1);
    const wCowl = atZ(S, zCowl, (s) => s.wt ?? s.w * 0.8);
    parts.add(box(wCowl * 0.94, 0.004, 0.004, 0, yCowl + 0.004, zCowl), seamMat);
    for (const sx of [-1, 1]) {
      const z0 = noseZ + length * 0.09;
      const len = zCowl - z0;
      parts.add(
        box(0.004, 0.004, len / 2, sx * (wCowl * 1.03), yCowl - 0.02, z0 + len / 2),
        seamMat,
      );
    }
  }
  // Boot / hatch cut.
  {
    const zBoot = tailZ - length * (shape.roofType === 'hatch' ? 0.10 : 0.20);
    const yBoot = atZ(S, zBoot, (s) => s.y1);
    const wBoot = atZ(S, zBoot, (s) => s.wt ?? s.w * 0.8);
    parts.add(box(wBoot * 0.90, 0.004, 0.004, 0, yBoot + 0.004, zBoot), seamMat);
  }

  // ---- Door handles, mirrors, trim ---------------------------------------
  for (const sx of [-1, 1]) {
    // Flush handle: a shallow recess plus a chrome bar.
    for (const t of shape.roofType === 'sedan' ? [0.47, 0.60] : [0.50]) {
      const hz = noseZ + length * t;
      const hw2 = atZ(S, hz, (s) => s.w);
      const hy = atZ(S, hz, (s) => s.y0 + (s.y1 - s.y0) * 0.56);
      parts.add(box(0.012, 0.022, 0.085, sx * (hw2 * 0.995), hy, hz), darkTrim);
      parts.add(box(0.008, 0.011, 0.070, sx * (hw2 * 1.001), hy + 0.004, hz), chrome);
    }
    // Side skirt.
    if (shape.aero) {
      parts.add(
        box(0.035, 0.045, shape.wheelbase * 0.42, sx * (halfW * 0.90), 0.155, 0),
        carbon,
      );
    }
    // Mirror: stalk, housing, glass, indicator.
    {
      const mz = noseZ + length * (shape.roofType === 'sedan' ? 0.40 : 0.42);
      const mw = atZ(S, mz, (s) => s.w);
      const my = atZ(S, mz, (s) => {
        const cab = (s.glassTop ?? 0) > 0;
        return s.y0 + (s.y1 - s.y0) * (cab ? 0.62 : 0.80);
      });
      parts.add(box(0.075, 0.020, 0.028, sx * (mw + 0.055), my + 0.02, mz), darkTrim);
      parts.add(box(0.058, 0.052, 0.078, sx * (mw + 0.115), my + 0.05, mz - 0.01), carbon);
      parts.add(box(0.004, 0.044, 0.066, sx * (mw + 0.172), my + 0.05, mz - 0.01), chrome);
    }
  }

  // ---- Grille / front fascia ---------------------------------------------
  {
    const gz = noseZ - 0.010;
    const gy = S[0]!.y0 + (S[0]!.y1 - S[0]!.y0) * 0.30;
    const gw = S[0]!.w * 0.62;
    parts.add(box(gw, 0.085, 0.030, 0, gy, gz + 0.020), darkTrim);
    // Horizontal slats.
    for (let i = -2; i <= 2; i++) {
      parts.add(box(gw * 0.94, 0.007, 0.012, 0, gy + i * 0.026, gz), chrome);
    }
    // Lower intake + splitter.
    parts.add(box(gw * 1.16, 0.050, 0.03, 0, gy - 0.135, gz + 0.014), darkTrim);
    if (shape.aero) {
      parts.add(box(halfW * 0.88, 0.016, 0.135, 0, 0.125, noseZ + 0.10), carbon);
      for (const sx of [-1, 1]) {
        parts.add(box(0.045, 0.05, 0.16, sx * gw * 0.82, gy - 0.10, gz + 0.05), carbon);
      }
    }
  }

  // ---- Lamps --------------------------------------------------------------
  const headMat = new THREE.MeshStandardMaterial({
    color: 0x0a0c10, emissive: 0xcfeaff, emissiveIntensity: 2.4, toneMapped: false,
  });
  const drlMat = new THREE.MeshStandardMaterial({
    color: 0x0a0c10, emissive: 0xaadcff, emissiveIntensity: 2.2, toneMapped: false,
  });
  const brakeMat = new THREE.MeshStandardMaterial({
    color: 0x180406, emissive: 0xff1a24, emissiveIntensity: 1.45, toneMapped: false,
  });
  // The cover sits in FRONT of the bulbs, so an opaque one hides them completely —
  // which is exactly what happened: the car had headlight housings and no light.
  const lensMat = new THREE.MeshPhysicalMaterial({
    color: 0x223040, metalness: 0.5, roughness: 0.05,
    envMap: look.envMap ?? null, envMapIntensity: 2.4,
    transparent: true, opacity: 0.30, depthWrite: false,
  });

  const lampParts = new PartBag();
  {
    // Anchor the lamps to the ACTUAL nose and tail sections and push them out
    // past the end cap. Placing them at `noseZ + 0.075` put them inside the
    // bodywork: the car had no visible headlights or tail lights at all, only a
    // glow bleeding through the panels.
    const n0 = S[0]!;
    const r0 = S[S.length - 1]!;
    const fY0 = n0.y0, fY1 = n0.y1, fW = n0.w;
    const lz = noseZ - 0.014;
    const ly = fY0 + (fY1 - fY0) * 0.68;
    for (const sx of [-1, 1]) {
      const lx = sx * fW * 0.58;
      // Housing, recessed into the fascia.
      lampParts.add(box(0.215, 0.062, 0.030, lx, ly, lz + 0.030), carbon);
      // Two projector lenses.
      for (const dx of [-0.066, 0.066]) {
        const p = new THREE.CylinderGeometry(0.041, 0.041, 0.030, 14);
        p.rotateX(Math.PI / 2);
        p.translate(lx + dx, ly, lz + 0.012);
        lampParts.add(p, chrome);
        const bulb = new THREE.CylinderGeometry(0.027, 0.027, 0.016, 12);
        bulb.rotateX(Math.PI / 2);
        bulb.translate(lx + dx, ly, lz + 0.004);
        lampParts.add(bulb, headMat);
      }
      // DRL blade along the top edge of the lamp.
      lampParts.add(box(0.190, 0.009, 0.012, lx, ly + 0.050, lz + 0.006), drlMat);
      // Clear cover, slightly proud.
      lampParts.add(box(0.220, 0.068, 0.008, lx, ly, lz - 0.004), lensMat);
    }

    // Tail: full-width light guide, proud of the rear cap.
    const tz = tailZ + 0.012;
    const ty = r0.y0 + (r0.y1 - r0.y0) * 0.72;
    const tw = r0.w;
    lampParts.add(box(tw * 0.94, 0.058, 0.026, 0, ty, tz - 0.004), carbon);
    lampParts.add(box(tw * 0.88, 0.019, 0.014, 0, ty, tz + 0.020), brakeMat);
    for (const sx of [-1, 1]) {
      lampParts.add(box(0.050, 0.055, 0.014, sx * tw * 0.74, ty - 0.004, tz + 0.020), brakeMat);
    }
    lampParts.add(box(tw * 0.92, 0.062, 0.007, 0, ty, tz + 0.030), lensMat);
  }
  lampParts.build(inner, 'lamps');

  // ---- Aero ---------------------------------------------------------------
  if (shape.spoiler !== 'none') {
    const wingW = shape.spoiler === 'gt' ? halfW * 1.48 : halfW * 1.36;
    const wingY = shape.spoiler === 'gt' ? roofY - 0.20 : roofY - 0.28;
    const wingZ = tailZ - 0.24;
    parts.add(
      box(wingW / 2, 0.020, shape.spoiler === 'lip' ? 0.075 : 0.115, 0, wingY, wingZ, -0.06),
      carbon,
    );
    if (shape.spoiler !== 'lip') {
      for (const sx of [-1, 1]) {
        parts.add(box(0.020, 0.070, 0.115, sx * wingW / 2, wingY, wingZ), carbon);
        parts.add(box(0.022, (wingY - roofY + 0.28) / 2, 0.040, sx * wingW * 0.32, (wingY + roofY - 0.28) / 2, wingZ + 0.03), carbon);
      }
    }
  }
  // Rear diffuser + fins + exhausts.
  const exhausts: THREE.Vector3[] = [];
  {
    const dz = tailZ - 0.10;
    parts.add(box(halfW * 0.78, 0.070, 0.16, 0, 0.20, dz), carbon);
    for (let i = -2; i <= 2; i++) {
      parts.add(box(0.014, 0.055, 0.15, i * halfW * 0.26, 0.20, dz), carbon);
    }
    for (const sx of [-1, 1]) {
      const tip = new THREE.CylinderGeometry(0.055, 0.062, 0.10, 14);
      tip.rotateX(Math.PI / 2);
      tip.translate(sx * halfW * 0.34, 0.235, tailZ - 0.02);
      parts.add(tip, chrome);
      const bore = new THREE.CylinderGeometry(0.046, 0.046, 0.02, 12);
      bore.rotateX(Math.PI / 2);
      bore.translate(sx * halfW * 0.34, 0.235, tailZ + 0.028);
      parts.add(bore, seamMat);
      exhausts.push(new THREE.Vector3(sx * halfW * 0.34, 0.235, tailZ + 0.02));
    }
  }
  // Plate + badge.
  {
    const pz = tailZ - 0.028;
    parts.add(box(0.26, 0.058, 0.010, 0, 0.42, pz), new THREE.MeshStandardMaterial({ color: 0xb9bcc2, roughness: 0.7, metalness: 0.1 }));
    parts.add(box(0.03, 0.03, 0.008, 0, S[0]!.y1 - 0.035, noseZ - 0.022), chrome);
  }
  // Shark fin.
  parts.add(box(0.012, 0.026, 0.075, 0, roofY + 0.024, tailZ - length * 0.26), carbon);

  parts.build(inner, 'trim');

  // ---- Wheels -------------------------------------------------------------
  const wheels: THREE.Group[] = [];
  const wheelPositions: [number, number][] = [
    [-shape.track / 2, axleF], [shape.track / 2, axleF],
    [-shape.track / 2, axleR], [shape.track / 2, axleR],
  ];
  for (let i = 0; i < 4; i++) {
    const [x, z] = wheelPositions[i]!;
    const wg = buildWheel(wheelR, shape.wheelW, look.wheelColor, rubber, wheelMetal, discMat);
    wg.position.set(x, wheelR, z);
    wg.rotation.order = 'YXZ';
    // Mirror the rim so the dish faces out on both sides.
    if (x < 0) wg.scale.x = -1;
    inner.add(wg);
    wheels.push(wg);
  }

  // ---- Interior -----------------------------------------------------------
  const { interior, hasInterior, cockpitEye } = buildInterior(shape, RIDE, false, look.glow);
  inner.add(interior);

  // ---- Underglow ----------------------------------------------------------
  const glowMat = new THREE.MeshBasicMaterial({
    color: look.glow, transparent: true, opacity: 0.34, map: makeRadialSprite(),
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  });
  const underglow = new THREE.Mesh(new THREE.PlaneGeometry(2.1, 3.9), glowMat);
  underglow.rotation.x = -Math.PI / 2;
  underglow.position.y = -RIDE + 0.03;
  group.add(underglow);

  group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) m.layers.enable(2);
  });
  // Nothing of the cabin shows in a road reflection; take its draws back out of that pass.
  interior.traverse((o) => o.layers.disable(2));

  return {
    group, bodyGroup: inner, body, glass, wheels, brakeMat, headMat,
    underglow, exhausts, interior, hasInterior, cockpitEye, hoodEye: hoodEyePoint(shape, RIDE),
  };
}
