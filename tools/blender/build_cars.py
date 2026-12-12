"""
Blender car builder.

The engine's own car is a loft: cross-sections swept along the length. That keeps
every dimension tied to the physics, but a raw loft has flat flanks and a faceted
silhouette. So the same loft is rebuilt here as a control cage, subdivided, given
real wheel arches, flared over the tyres, and finished with the parts a car needs
before it reads as a car: a glazed canopy set into the shell, shut lines that lie
on the actual skin, light blades that follow the nose and tail, splitter, skirts,
diffuser, spoiler, mirrors, and a wheel with a dish and spokes.

Every dimension comes from tools/blender/cars.json, which export-cars.mjs writes
out of the game's car definitions, so the modelled body and the physics that
drive it cannot disagree.

The script works in the game's ground space (y = 0 is the road, -Z is forward,
+X is the car's right) and converts on the way into Blender.

Each car is written as src/assets/cars/<id>.nmc, a compact file of named meshes
(positions quantised to int16, triangles to uint16, no normals: the engine
rebuilds them). Materials are assigned by the engine from the mesh names:

    body glass cabin trim chrome head tail seam tyre rim ring

`cabin` is the inside of the greenhouse (cockpit view only). `tyre`, `rim` and
`ring` are one right-hand wheel in hub space (+X outboard);
the engine instances it four times. Named anchor points (lamps, exhausts) are
stored as single-vertex meshes.

Run (from the repo root):
    blender --background --python tools/blender/build_cars.py -- [id ...] [--preview]
"""

import bpy
import bmesh
import json
import math
import os
import struct
import sys
from mathutils import Matrix, Vector

ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
PREVIEW = '--preview' in ARGS
ONLY = {a for a in ARGS if not a.startswith('--')}

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
OUT_DIR = os.path.join(ROOT, 'src', 'assets', 'cars')
PREVIEW_DIR = os.path.join(HERE, 'preview')
os.makedirs(OUT_DIR, exist_ok=True)

with open(os.path.join(HERE, 'cars.json'), encoding='utf-8') as fh:
    CARS = json.load(fh)

# Preview colours only.
PALETTE = {
    'body': (0.75, 0.76, 0.80, 1), 'glass': (0.04, 0.07, 0.10, 1),
    'trim': (0.025, 0.028, 0.034, 1), 'chrome': (0.78, 0.80, 0.84, 1),
    'head': (0.92, 0.96, 1.0, 1), 'tail': (0.95, 0.06, 0.05, 1), 'seam': (0.0, 0.0, 0.0, 1),
    'tyre': (0.018, 0.018, 0.02, 1), 'rim': (0.52, 0.55, 0.60, 1), 'ring': (0.1, 0.9, 1.0, 1),
}
MATS = {}


# --------------------------------------------------------------------------- helpers

def material(name):
    if name not in MATS:
        m = bpy.data.materials.new(name)
        m.diffuse_color = PALETTE[name]
        MATS[name] = m
    return MATS[name]


def G(x, y, z):
    """Game ground space -> Blender."""
    return Vector((x, -z, y))


def mesh_object(name, bm, mat_name):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = True
    me.materials.append(material(mat_name))
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def eval_mesh(ob):
    """Replace the object's mesh with its modifiers applied, and drop the modifiers."""
    dg = bpy.context.evaluated_depsgraph_get()
    new = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    old = ob.data
    ob.data = new
    ob.modifiers.clear()
    if old.users == 0:
        bpy.data.meshes.remove(old)
    return new


def face_out(f, want_b):
    """Flip a face so its normal agrees with `want_b`."""
    f.normal_update()
    if f.normal.dot(want_b) < 0:
        f.normal_flip()


def smooth(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


def mix(a, b, t):
    return a + (b - a) * t


def catmull(p0, p1, p2, p3, t):
    return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t
                  + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t)


def resample(ctrl, counts):
    """Catmull-Rom through 2D control points; `counts[i]` spans between ctrl[i] and ctrl[i+1]."""
    pts = [ctrl[0]]
    n = len(ctrl)
    for i in range(n - 1):
        p0, p1, p2, p3 = ctrl[max(i - 1, 0)], ctrl[i], ctrl[i + 1], ctrl[min(i + 2, n - 1)]
        for k in range(1, counts[i] + 1):
            t = k / counts[i]
            pts.append((catmull(p0[0], p1[0], p2[0], p3[0], t), catmull(p0[1], p1[1], p2[1], p3[1], t)))
    return pts


def box(bm, centre, size, pitch=0.0):
    """Axis-aligned box in game space; `size` is full extent along game x, y, z."""
    m = Matrix.Translation(G(*centre)) @ Matrix.Diagonal((size[0], size[2], size[1], 1.0))
    if pitch:
        m = m @ Matrix.Rotation(pitch, 4, 'X')
    bmesh.ops.create_cube(bm, size=1.0, matrix=m)


def tube(bm, centre, radius, length, axis, segs=20):
    """Closed cylinder in game space along 'x' or 'z', centred on `centre`."""
    m = Matrix.Translation(G(*centre))
    if axis == 'x':
        m = m @ Matrix.Rotation(math.radians(90), 4, 'Y')
    else:
        m = m @ Matrix.Rotation(math.radians(90), 4, 'X')
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segs,
                          radius1=radius, radius2=radius, depth=length, matrix=m)


def ellipsoid(bm, centre, radii, segs=14, rings=8):
    """Smooth blob in game space; `radii` are half-extents along game x, y, z."""
    m = Matrix.Translation(G(*centre)) @ Matrix.Diagonal((radii[0], radii[2], radii[1], 1.0))
    bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=1.0, matrix=m)


def revolve_x(bm, profile, segs=28):
    """Surface of revolution about local X in Blender space; profile is (x, radius).

    A profile walked toward +x faces away from the axis, so an inside surface (a
    rim barrel) has to be listed from its outboard end.
    """
    rings = []
    for x, r in profile:
        rings.append([bm.verts.new((x, r * math.cos(2 * math.pi * j / segs), r * math.sin(2 * math.pi * j / segs)))
                      for j in range(segs)])
    for i in range(len(rings) - 1):
        for j in range(segs):
            bm.faces.new((rings[i][j], rings[i][(j + 1) % segs], rings[i + 1][(j + 1) % segs], rings[i + 1][j]))


def append(dst, src):
    """Add src's faces to dst (both bmeshes), sharing nothing."""
    vmap = {}
    for v in src.verts:
        vmap[v] = dst.verts.new(v.co)
    dst.verts.index_update()
    for f in src.faces:
        try:
            nf = dst.faces.new([vmap[v] for v in f.verts])
            nf.smooth = f.smooth
        except ValueError:
            pass  # duplicate face; skip
    src.free()


# --------------------------------------------------------------------------- the shell

# Half a cross-section: ten control points from floor centre to roof centre,
# given as (height fraction, width fraction). Hood and cabin stations use
# different heights for the same points: a door's beltline sits at 64 % of the
# way to the roof, a bonnet's edge at 82 %. Both are blended across the first
# and last three greenhouse stations so the cowl and the rear screen flow.
T_HOOD = [0.0, 0.0, 0.045, 0.50, 0.78, 0.82, 0.885, 0.927, 0.974, 1.0]
T_CABIN = [0.0, 0.0, 0.045, 0.46, 0.56, 0.64, 0.79, 0.93, 0.974, 1.0]
X_HOOD = [0.0, 0.74, 0.945, 1.0, 0.994, 0.992]
X_CABIN = [0.0, 0.74, 0.945, 1.0, 0.996, 0.982]
SPAN_COUNTS = [1, 1, 2, 1, 1, 2, 2, 1, 1]
BELT, RAIL, ROOF_EDGE, ROOF = 6, 10, 11, 12
RING = 24  # 13 points a side, sharing the floor and roof centres
BULGE_SEGS = 3
RAKE_GLASS = 0.30
RAKE_REAR = 0.50

SIDE_GLASS_R = {6, 7, 8, 9}
SIDE_GLASS_L = {14, 15, 16, 17}
ROOF_R = {10, 11}
ROOF_L = {12, 13}


def body_stations(stations, shape):
    """The visual pass over the physics loft.

    A chin under the nose and a valance under the tail bring the ends closer to
    the road (the loft keeps a flat floor at ride height all the way out), the
    bonnet falls away toward the nose, and the ends taper in plan so the car is
    not a bar of constant width. None of it moves a corner: the collider is a
    box around the wheels.
    """
    nose_z, tail_z = stations[0][0], stations[-1][0]
    out = []
    for s in stations:
        z = s[0]
        front = smooth(min(1.0, (nose_z + 0.95 - z) / 0.95))
        chin = 0.075 * front
        valance = 0.055 * smooth(min(1.0, (z - (tail_z - 0.75)) / 0.75))
        drop = 0.065 * smooth(min(1.0, (nose_z + 1.05 - z) / 1.05))
        taper = (1.0 - 0.09 * smooth(min(1.0, (nose_z + 0.55 - z) / 0.55))
                 - 0.06 * smooth(min(1.0, (z - (tail_z - 0.55)) / 0.55)))
        out.append([z, s[1] * taper, s[2] - chin - valance, s[3] - drop, s[4] * taper, s[5]])
    return out


def flare_at(z, shape):
    """(How far z is from both axles, 0 at an axle .. 1 in the door and at the ends)."""
    bumps = 0.0
    for axle in (-shape['wheelbase'] / 2, shape['wheelbase'] / 2):
        d = min(1.0, abs(z - axle) / 0.72)
        bumps += (1.0 - d * d) ** 2
    return 1.0 - min(1.0, bumps)


def half_section(st, k, flare, dish=0.0):
    """Right half of the ring, floor centre to roof centre, as (x, y) in ground space.

    `dish` lowers the centre of a bonnet or boot below its fender tops: the one
    trait every sports car nose has, and the thing that stops a hood reading as
    a swollen slab.
    """
    w, y0, y1 = st[1], st[2], st[3]
    wt = st[4] if st[4] > 0 else w * mix(0.90, 0.78, k)
    h = y1 - y0
    ctrl = []
    for i in range(10):
        t = mix(T_HOOD[i], T_CABIN[i], k)
        if i == 7:
            t += 0.45 * dish / h
            x = wt * 1.012
        elif i == 8:
            t -= 0.5 * dish / h
            x = wt * 0.965
        elif i == 9:
            t -= dish / h
            x = 0.0
        elif i == 0:
            x = 0.0
        elif i == 6:
            x = wt * mix(1.05, 1.005, k)
        else:
            x = w * mix(X_HOOD[i], X_CABIN[i], k)
        # Fender flare: full at the shoulder, gone by the beltline.
        x += flare * (1.0 - smooth((t - 0.42) / 0.26)) * (x / w)
        ctrl.append((t, x))
    return [(x, y0 + t * h) for t, x in resample(ctrl, SPAN_COUNTS)]


def full_ring(half, shrink=1.0, yc=None):
    if yc is None:
        yc = 0.5 * (half[0][1] + half[-1][1])
    right = [(x * shrink, yc + (y - yc) * shrink) for x, y in half]
    return right + [(-x, y) for x, y in reversed(right[1:-1])]


def crease_layer(bm):
    try:
        return bm.edges.layers.crease.verify()
    except (AttributeError, TypeError):
        layer = bm.edges.layers.float.get('crease_edge')
        return layer if layer else bm.edges.layers.float.new('crease_edge')


def build_body(stations, shape):
    """The shell as one mesh: glass faces carry material slot 1."""
    n = len(stations)
    cabin = [i for i, s in enumerate(stations) if s[5] > 0]
    lo, hi = cabin[0], cabin[-1]
    wmax = max(s[1] for s in stations)
    # The tyres sit a couple of centimetres proud of the widest section. Flare the
    # body over them instead of tucking the wheels inboard of their own track.
    poke = shape['track'] / 2 + shape['wheelW'] / 2 - wmax
    amount = max(0.0, poke) + 0.022
    kc = []
    for i in range(n):
        kc.append(smooth(min(1.0, min(i - lo, hi - i) / 3.0)) if lo <= i <= hi else 0.0)
    # Where the roof climbs: the stations whose top faces are the windscreen and
    # the backlight. The bands beside them are the pillars. A screen ends at the
    # first station after which the roof stays flat for good: testing each
    # station on its own split the screen wherever one station rose gently.
    def rise(i):
        return abs(stations[i + 1][3] - stations[i][3]) / max(1e-5, abs(stations[i + 1][0] - stations[i][0]))

    def flat(i):
        return rise(i) <= RAKE_GLASS and (i + 1 >= hi or rise(i + 1) <= RAKE_GLASS)

    a_end = next((j for j in range(lo + 1, hi) if flat(j)), hi)
    c_start = hi
    # A fastback's roof falls gently for half a metre before the real screen
    # starts, so the rear test wants a steeper slope than the front one.
    while c_start > lo and rise(c_start - 1) > RAKE_REAR:
        c_start -= 1
    cowl_z, deck_z = stations[lo][0], stations[hi][0]
    dish = []
    for i, s in enumerate(stations):
        z = s[0]
        front = smooth(min(1.0, (cowl_z - 0.30 - z) / 0.45))
        rear = smooth(min(1.0, (z - deck_z - 0.25) / 0.45))
        dish.append((0.06 * front + 0.03 * rear) * (1.0 - kc[i]))
    # Swelled over each axle, and pinched 2 % at the door while it is at it:
    # the coke-bottle waist every supercar has and no loft gives you for free.
    flares = [amount * (1.0 - flare_at(s[0], shape)) - 0.024 * s[1] * flare_at(s[0], shape) for s in stations]

    first, last = stations[0], stations[-1]
    z_mid = 0.5 * (first[0] + last[0])
    half_len = 0.5 * (last[0] - first[0])
    hn = half_section(first, kc[0], flares[0], dish[0])
    ht = half_section(last, kc[-1], flares[-1], dish[-1])
    yc0, ycn = 0.5 * (hn[0][1] + hn[-1][1]), 0.5 * (ht[0][1] + ht[-1][1])
    nose = 0.085 + 0.05 * min(first[1], 0.5 * (first[3] - first[2]))
    tail = 0.045 + 0.03 * min(last[1], 0.5 * (last[3] - last[2]))
    # Rounded caps take depth, so the straight part is shortened to keep the
    # nose and tail exactly where the physics puts them.
    squeeze = (half_len - nose - tail) / half_len

    def Z(z):
        return z_mid + (z - z_mid) * squeeze

    def cap(k, fullness):
        """Position and scale of cap ring k: a superellipse, so the ends are
        full with rounded corners rather than pointed like an ellipsoid."""
        u = math.sin((k + 1) / (BULGE_SEGS + 1) * math.pi / 2)
        return u, (1.0 - u ** fullness) ** (1.0 / fullness)

    bm = bmesh.new()
    crease = crease_layer(bm)
    rings = []  # (verts, station index)

    def add_ring(half, z, shrink=1.0, yc=None, si=0):
        rings.append(([bm.verts.new(G(x, y, z)) for x, y in full_ring(half, shrink, yc)], si))

    for k in range(BULGE_SEGS):
        u, shrink = cap(k, 2.6)
        add_ring(hn, Z(first[0]) - nose * u, shrink, yc0, 0)
    for i, s in enumerate(stations):
        add_ring(half_section(s, kc[i], flares[i], dish[i]), Z(s[0]), 1.0, None, i)
    for k in range(BULGE_SEGS):
        u, shrink = cap(k, 3.5)
        add_ring(ht, Z(last[0]) + tail * u, shrink, ycn, n - 1)
    pole_f = bm.verts.new(G(0, yc0, first[0]))
    pole_b = bm.verts.new(G(0, ycn, last[0]))

    def is_glass(sa, sb, j):
        if stations[sa][5] <= 0 or stations[sb][5] <= 0:
            return False
        # The whole band between beltline and roof rail is tagged. The pillars
        # are cut out of it afterwards, on the smooth skin, where a diagonal
        # edge can actually be diagonal.
        if j in SIDE_GLASS_R or j in SIDE_GLASS_L:
            return True
        # A steeply raked top surface is the windscreen or the backlight.
        return (sa < a_end or sa >= c_start) and (j in ROOF_R or j in ROOF_L)

    for ri in range(len(rings) - 1):
        (a, sa), (b, sb) = rings[ri], rings[ri + 1]
        for j in range(RING):
            f = bm.faces.new((a[j], a[(j + 1) % RING], b[(j + 1) % RING], b[j]))
            f.material_index = 1 if is_glass(sa, sb, j) else 0
    for ring, vert, tip in ((rings[0][0], pole_f, -1), (rings[-1][0], pole_b, 1)):
        for j in range(RING):
            f = bm.faces.new((ring[j], ring[(j + 1) % RING], vert))
            face_out(f, Vector((0, tip, 0)))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])

    # Character lines run the length of the car, so it is the station-to-station
    # edges that carry the crease, not the ring edges.
    for (ra, sa), (rb, sb) in zip(rings, rings[1:]):
        k = 0.5 * (kc[sa] + kc[sb])
        for p, val in ((1, 0.4), (4, 0.55), (6, 0.85 * k), (10, 0.25 + 0.4 * k)):
            if val <= 0:
                continue
            for q in (p, RING - 1 - p):
                e = bm.edges.get((ra[q], rb[q]))
                if e is not None:
                    e[crease] = val

    body = mesh_object('body', bm, 'body')
    body.data.materials.append(material('glass'))
    sub = body.modifiers.new('subsurf', 'SUBSURF')
    sub.levels = 1
    eval_mesh(body)
    cut_pillars(body, stations, shape, lo, a_end, c_start)
    return body, (kc, cabin, amount)


def cut_pillars(body, stations, shape, lo, a_end, c_start):
    """Give the side glass diagonal ends by slicing the tagged band along each pillar.

    Glass is picked per face on a 13 cm grid, so a slanted pillar edge drawn
    that way comes out a staircase. Slicing the subdivided skin with a plane
    leaves one straight edge from the beltline to the roof rail instead.
    """
    def at(z, t):
        """Height of the section at z, at fraction `t` of the way from floor to top."""
        for a, b in zip(stations, stations[1:]):
            if a[0] <= z <= b[0]:
                f = (z - a[0]) / max(1e-6, b[0] - a[0])
                return mix(a[2], b[2], f) + (mix(a[3], b[3], f) - mix(a[2], b[2], f)) * t
        s = stations[0] if z < stations[0][0] else stations[-1]
        return s[2] + (s[3] - s[2]) * t

    cowl, ramp = stations[lo][0], stations[c_start][0]
    if shape['roofType'] == 'sedan':
        sail = (ramp + 0.14, ramp - 0.16)
    elif shape['roofType'] == 'hatch':
        sail = (ramp + 0.20, ramp - 0.02)
    else:
        # A fastback carries a broad triangular sail panel.
        sail = (ramp + 0.25, ramp - 0.02)
    # (z where the edge meets the beltline, z where it meets the roof rail, is
    # the glass behind the line). The A-pillar leans back from the cowl; the
    # screen's own side edge runs from the cowl corner to the roof, and the
    # wedge between the two is the pillar.
    lines = [(cowl - 0.06, stations[a_end][0], True), (sail[0], sail[1], False)]
    for z_b, z_r, behind in lines:
        y_b, y_r = at(z_b, T_CABIN[5]), at(z_r, T_CABIN[7])
        ny, nz = -(z_r - z_b), (y_r - y_b)
        bm = bmesh.new()
        bm.from_mesh(body.data)
        bm.normal_update()
        tagged = [f for f in bm.faces if f.material_index == 1]
        edges, verts = set(), set()
        for f in tagged:
            edges.update(f.edges)
            verts.update(f.verts)
        bmesh.ops.bisect_plane(
            bm, geom=list(verts) + list(edges) + tagged, dist=1e-5,
            plane_co=Vector((0, -z_b, y_b)), plane_no=Vector((0, -nz, ny)),
            clear_outer=False, clear_inner=False)
        bm.normal_update()
        for f in bm.faces:
            if f.material_index != 1 or abs(f.normal.x) < 0.5:
                continue  # the screens face up; they keep their glass
            c = f.calc_center_median()
            if ((c.z - y_b) * ny + (-c.y - z_b) * nz > 0) != behind:
                f.material_index = 0
        bm.to_mesh(body.data)
        bm.free()


def split_glass(body):
    """Move the canopy faces into their own object.

    The middle of each pane lifts 6 mm off the shell so it reads as a surface
    of its own, but the rim stays flush: pushed out along per-vertex normals the
    rim zigzags (neighbouring boundary vertices average different faces) and a
    diagonal edge comes out looking torn.
    """
    bm = bmesh.new()
    bm.from_mesh(body.data)
    bm.verts.index_update()
    canopy = [f for f in bm.faces if f.material_index == 1]
    gb = bmesh.new()
    vmap = {}
    for f in canopy:
        verts = []
        for v in f.verts:
            if v not in vmap:
                vmap[v] = gb.verts.new(v.co)
            verts.append(vmap[v])
        gb.faces.new(verts)
    bmesh.ops.delete(bm, geom=canopy, context='FACES')
    loose = [e for e in bm.edges if not e.link_faces]
    if loose:
        bmesh.ops.delete(bm, geom=loose, context='EDGES')
    bm.to_mesh(body.data)
    bm.free()
    while len(body.data.materials) > 1:
        body.data.materials.pop(index=1)
    gb.normal_update()
    rim = set()
    for e in gb.edges:
        if len(e.link_faces) < 2:
            rim.update(e.verts)
    for v in gb.verts:
        if v not in rim:
            v.co += v.normal * 0.006
    glass = mesh_object('glass', gb, 'glass')
    return glass


def arch_solid(bm, x0, x1, hub_y, z, radius, y_cap, segs=40):
    """A wheel-well solid: a bar about the hub, clipped flat at `y_cap`, extruded from x0 to x1.

    A plain cylinder of 1.16 wheel radii reaches 76 cm up on these cars. On a
    low-bonneted one that is above the dished centre of the bonnet, and the cut
    opened two holes straight through it. Clipping the cutter just under the
    lowest bonnet line keeps the arch a wheel well.
    """
    if y_cap >= hub_y + radius:
        y_cap = hub_y + radius - 1e-4
    t_cap = math.acos(max(-1.0, min(1.0, (y_cap - hub_y) / radius)))
    prof = [(z + radius * math.sin(t_cap + (2 * math.pi - 2 * t_cap) * i / segs),
             hub_y + radius * math.cos(t_cap + (2 * math.pi - 2 * t_cap) * i / segs)) for i in range(segs + 1)]
    a = [bm.verts.new(G(x0, y, zz)) for zz, y in prof]
    b = [bm.verts.new(G(x1, y, zz)) for zz, y in prof]
    for i in range(segs):
        bm.faces.new((a[i], a[i + 1], b[i + 1], b[i]))
    bm.faces.new(a)
    bm.faces.new(b)
    bm.faces.new((a[0], a[-1], b[-1], b[0]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])


def cut_arches(body, stations, shape):
    R, W, track, wb = shape['wheelR'], shape['wheelW'], shape['track'], shape['wheelbase']
    reach = R * 1.16
    for z in (-wb / 2, wb / 2):
        y_cap = min(s[3] for s in stations if abs(s[0] - z) < reach * 1.02) - 0.055
        for sx in (-1, 1):
            # From just inboard of the tyre's inner sidewall to well outboard of the body.
            x0 = sx * (track / 2 - W / 2 - 0.015)
            x1 = sx * (abs(x0) + 1.2)
            bm = bmesh.new()
            arch_solid(bm, x0, x1, R, z, reach, y_cap)
            cutter = mesh_object('cutter', bm, 'trim')
            mod = body.modifiers.new('arch', 'BOOLEAN')
            mod.operation = 'DIFFERENCE'
            mod.object = cutter
            mod.solver = 'EXACT'
            bpy.context.view_layer.update()
            eval_mesh(body)
            bpy.data.objects.remove(cutter, do_unlink=True)


def cabin_shell(body, stations, cabin):
    """The inside of the greenhouse: the shell's own cabin faces, turned around.

    The body is a single surface, so from the driver's seat it is invisible and
    a cockpit view has no roof and no pillars. This is that surface copied,
    reversed and pulled 2 cm inward, with the glass openings left open: roof,
    A-pillars, sail panel and door tops exactly where the outside has them.
    """
    z0, z1 = stations[cabin[0]][0] - 0.02, stations[cabin[-1]][0] + 0.02
    belt = min(stations[i][2] + (stations[i][3] - stations[i][2]) * T_CABIN[5] for i in cabin) - 0.30
    bm = bmesh.new()
    bm.from_mesh(body.data)
    bm.normal_update()
    keep = [f for f in bm.faces
            if z0 <= -f.calc_center_median().y <= z1 and f.calc_center_median().z >= belt]
    cb = bmesh.new()
    vmap = {}
    for f in keep:
        verts = []
        for v in f.verts:
            if v not in vmap:
                vmap[v] = cb.verts.new(v.co - v.normal * 0.02)
            verts.append(vmap[v])
        cb.faces.new(verts).normal_flip()
    cb.normal_update()
    if not cb.faces:
        cb.free()
        return None
    return mesh_object('cabin', cb, 'trim')


# --------------------------------------------------------------------------- skin fittings

def skin(body, origin, direction):
    """Ray cast onto the shell in game space -> (point, normal), or None."""
    ok, loc, nrm, _ = body.ray_cast(G(*origin), G(*direction))
    if not ok:
        return None
    return Vector((loc.x, loc.z, -loc.y)), Vector((nrm.x, nrm.z, -nrm.y))


def ribbon(bm, samples, half_width, lift=0.0015):
    """A strip lying on the skin along a path of (point, normal) samples."""
    rows = []
    for i, (p, nrm) in enumerate(samples):
        a = samples[max(0, i - 1)][0]
        b = samples[min(len(samples) - 1, i + 1)][0]
        lat = (b - a).cross(nrm)
        lat = Vector((0, 0, 1)) if lat.length < 1e-6 else lat.normalized()
        q = p + nrm * lift
        rows.append((bm.verts.new(G(*(q + lat * half_width))), bm.verts.new(G(*(q - lat * half_width)))))
    for i in range(len(rows) - 1):
        a0, a1 = rows[i]
        b0, b1 = rows[i + 1]
        f = bm.faces.new((a0, b0, b1, a1))
        face_out(f, G(*samples[i][1]))


def blade(bm, body, z_face, y, half_h, half_w, forward, proud=0.002, depth=0.03, count=26):
    """A light bar across the nose or tail, following the rounded cap.

    `forward` is -1 at the nose (the bar faces -Z) and +1 at the tail. The bar is
    a slab: its lit face sits `proud` of the skin, the rest is buried. Returns
    the centre of the lit face, or None if the skin could not be found.
    """
    rows = []
    for i in range(count + 1):
        x = -half_w + 2 * half_w * i / count
        hit = skin(body, (x, y, z_face - forward * 1.0), (0, 0, forward))
        if hit is not None:
            z = hit[0].z + forward * proud
            rows.append((x, z, z - forward * depth))
    if len(rows) < count // 2:
        return None

    def v(x, yy, z):
        return bm.verts.new(G(x, yy, z))

    want = G(0, 0, forward)
    for (x0, z0, in0), (x1, z1, in1) in zip(rows, rows[1:]):
        top0, bot0 = v(x0, y + half_h, z0), v(x0, y - half_h, z0)
        bot1, top1 = v(x1, y - half_h, z1), v(x1, y + half_h, z1)
        face_out(bm.faces.new((top0, bot0, bot1, top1)), want)
        # Lips where the slab leaves the skin; the buried part is never seen.
        face_out(bm.faces.new((top0, top1, v(x1, y + half_h, in1), v(x0, y + half_h, in0))), Vector((0, 0, 1)))
        face_out(bm.faces.new((bot0, bot1, v(x1, y - half_h, in1), v(x0, y - half_h, in0))), Vector((0, 0, -1)))
    return Vector((half_w * 0.55, y, rows[len(rows) // 2][1]))


def build_fittings(body, stations, shape, meta, parts):
    """Shut lines, handles, mirrors, aero, lamps. Fills the `parts` bmeshes; returns anchors."""
    kc, cabin, amount = meta
    R, W, track, wb = shape['wheelR'], shape['wheelW'], shape['track'], shape['wheelbase']
    first, last = stations[0], stations[-1]
    nose_z, tail_z = first[0], last[0]
    length = tail_z - nose_z
    wmax = max(s[1] for s in stations)
    roof_y = max(s[3] for s in stations)
    sedan = shape['roofType'] == 'sedan'
    hatch = shape['roofType'] == 'hatch'
    seam, trim, chrome, head, tail_l = (parts[k] for k in ('seam', 'trim', 'chrome', 'head', 'tail'))
    # Body-coloured fittings join the shell itself, so the car stays one paint draw.
    body_extra = bmesh.new()
    anchors = {}

    def at(z):
        """Interpolated station at z."""
        for a, b in zip(stations, stations[1:]):
            if a[0] <= z <= b[0]:
                t = (z - a[0]) / max(1e-6, b[0] - a[0])
                return [mix(a[i], b[i], t) for i in range(6)]
        return list(stations[0] if z < stations[0][0] else stations[-1])

    def cab_at(z):
        """How cabin-like the station at z is (0 bonnet .. 1 door)."""
        for i in range(len(stations) - 1):
            if stations[i][0] <= z <= stations[i + 1][0]:
                t = (z - stations[i][0]) / max(1e-6, stations[i + 1][0] - stations[i][0])
                return mix(kc[i], kc[i + 1], t)
        return 0.0

    def side_hit(z, y):
        out = []
        for sx in (-1, 1):
            h = skin(body, (sx * 3.0, y, z), (-sx, 0, 0))
            out.append(h)
        return out

    # -- Shut lines ---------------------------------------------------------
    door_z = [nose_z + length * f for f in ((0.36, 0.53, 0.66) if sedan else (0.40, 0.66))]
    for z in door_z:
        st = at(z)
        k = cab_at(z)
        y_top = st[2] + (st[3] - st[2]) * mix(0.82, 0.64, k) - 0.03
        for sx in (-1, 1):
            samples = []
            for i in range(14):
                y = mix(st[2] + 0.035, y_top, i / 13)
                h = skin(body, (sx * 3.0, y, z), (-sx, 0, 0))
                if h is None:
                    continue  # inside a wheel arch
                samples.append(h)
            if len(samples) > 2:
                ribbon(seam, samples, 0.0035)
    # Bonnet: a cut across the cowl is the windscreen's own edge, so only the
    # two fender-top lines are needed.
    cowl_z = stations[cabin[0]][0] + 0.02
    for sx in (-1, 1):
        samples = []
        for i in range(16):
            z = mix(nose_z + length * 0.16, cowl_z - 0.05, i / 15)
            st = at(z)
            wt = st[4] if st[4] > 0 else st[1] * 0.9
            h = skin(body, (sx * wt * 0.84, 3.0, z), (0, -1, 0))
            if h is not None:
                samples.append(h)
        if len(samples) > 2:
            ribbon(seam, samples, 0.0035)
    # Boot / hatch cut across the deck.
    boot_z = tail_z - length * (0.08 if hatch else (0.17 if sedan else 0.21))
    samples = []
    for i in range(16):
        x = mix(-0.84, 0.84, i / 15)
        st = at(boot_z)
        wt = st[4] if st[4] > 0 else st[1] * 0.9
        h = skin(body, (x * wt, 3.0, boot_z), (0, -1, 0))
        if h is not None:
            samples.append(h)
    if len(samples) > 2:
        ribbon(seam, samples, 0.0035)

    # -- Flush door handles and mirrors, seated on the skin ------------------
    for z in ([nose_z + length * 0.455, nose_z + length * 0.585] if sedan else [nose_z + length * 0.535]):
        st = at(z)
        y = st[2] + (st[3] - st[2]) * mix(0.80, 0.60, cab_at(z))
        for h in side_hit(z, y):
            if h is None:
                continue
            p, nrm = h
            box(chrome, (p.x + nrm.x * 0.002, y, z), (0.012, 0.022, 0.085))
    mirror_z = stations[cabin[0]][0] + 0.07
    st = at(mirror_z)
    mirror_y = st[2] + (st[3] - st[2]) * 0.70
    for h in side_hit(mirror_z, mirror_y):
        if h is None:
            continue
        p, nrm = h
        sx = 1 if p.x > 0 else -1
        # Stalk and housing are body-coloured; the facing glass is chrome.
        hx, hy, hz = abs(p.x) + 0.115, mirror_y + 0.045, mirror_z + 0.012
        tmp = bmesh.new()
        box(tmp, (sx * (abs(p.x) + 0.045), mirror_y - 0.005, mirror_z), (0.09, 0.016, 0.028))
        ellipsoid(tmp, (sx * hx, hy, hz), (0.085, 0.045, 0.040))
        append(body_extra, tmp)
        ellipsoid(chrome, (sx * hx, hy, hz + 0.022), (0.070, 0.035, 0.022))

    # -- Lamps ---------------------------------------------------------------
    hn, ht = first[3] - first[2], last[3] - last[2]
    y_head = first[2] + 0.64 * hn
    y_drl = first[2] + 0.84 * hn
    y_intake = first[2] + 0.26 * hn
    y_tail = last[2] + 0.72 * ht
    c = blade(head, body, nose_z, y_head, 0.014, first[1] * 0.80, -1)
    if c is not None:
        anchors['head_l'] = (-c.x, c.y, c.z)
        anchors['head_r'] = (c.x, c.y, c.z)
    blade(head, body, nose_z, y_drl, 0.006, first[1] * 0.88, -1)
    blade(trim, body, nose_z, y_intake, 0.045, first[1] * 0.62, -1, 0.001)
    c = blade(tail_l, body, tail_z, y_tail, 0.018, last[1] * 0.88, 1)
    if c is not None:
        anchors['tail'] = (0.0, c.y, c.z)
    # Dark housing strip the tail bar sits in.
    blade(trim, body, tail_z, y_tail - 0.034, 0.011, last[1] * 0.90, 1, 0.001)

    # -- Aero ----------------------------------------------------------------
    # The splitter hangs under the chin, the diffuser under the valance.
    box(trim, (0, last[2] - 0.014, tail_z - 0.11), (2 * last[1] * 0.80, 0.05, 0.22))
    for i in range(-2, 3):
        box(trim, (i * last[1] * 0.30, last[2] - 0.05, tail_z - 0.11), (0.012, 0.06, 0.19))
    if shape['aero']:
        box(trim, (0, first[2] - 0.014, nose_z + 0.17), (2 * first[1] * 0.96, 0.028, 0.44))
        sill = wb - 2 * R - 0.06
        st_mid = at(0)
        for sx in (-1, 1):
            box(trim, (sx * (st_mid[1] * 0.945 - 0.006), st_mid[2] - 0.022, 0), (0.052, 0.055, sill))
    kind = shape['spoiler']
    if kind == 'lip':
        st = at(tail_z - 0.07)
        box(trim, (0, st[3] + 0.012, tail_z - 0.07), (2 * st[4] * 0.86, 0.014, 0.09))
    elif kind in ('wing', 'gt'):
        dz = tail_z - 0.26
        deck = at(dz)[3]
        tall = 0.19 if kind == 'wing' else 0.28
        half_span = wmax * (0.90 if kind == 'wing' else 0.94)
        chord = 0.24 if kind == 'wing' else 0.30
        wy = deck + tall
        airfoil(trim, (0, wy, dz), half_span, chord, 0.11, 11)
        for sx in (-1, 1):
            # Upright, and an endplate tall enough to read as one.
            box(trim, (sx * wmax * 0.58, deck + tall * 0.5 - 0.03, dz + 0.02), (0.016, tall + 0.04, 0.085))
            box(trim, (sx * half_span, wy - 0.035, dz), (0.010, 0.13, chord * 1.14), pitch=math.radians(11))
    # Shark fin antenna.
    box(trim, (0, roof_y + 0.028, tail_z - length * 0.27), (0.014, 0.05, 0.11))
    # Exhaust tips.
    for sx in (-1, 1):
        tube(chrome, (sx * last[1] * 0.44, last[2] + 0.085, tail_z - 0.02), 0.048, 0.10, 'z', 16)
        anchors['exhaust_l' if sx < 0 else 'exhaust_r'] = (sx * last[1] * 0.44, last[2] + 0.085, tail_z + 0.03)
    # Arch liners: a drum inboard of each tyre so an arch never looks into the
    # car. Same clipped profile as the cut, so it fits the well exactly.
    reach = R * 1.16
    for z in (-wb / 2, wb / 2):
        y_cap = min(s[3] for s in stations if abs(s[0] - z) < reach * 1.02) - 0.055
        for sx in (-1, 1):
            xa = sx * (track / 2 - W / 2 - 0.012)
            xb = sx * (track / 2 - W * 1.62)
            arch_solid(trim, xa, xb, R, z, R * 1.12, y_cap, 28)
    anchors['plate'] = (0.0, last[2] + 0.16, tail_z)
    if len(body_extra.faces):
        shell = bmesh.new()
        shell.from_mesh(body.data)
        append(shell, body_extra)
        shell.to_mesh(body.data)
        shell.free()
    body_extra.free()
    return anchors


def airfoil(bm, centre, half_span, chord, thickness, pitch_deg):
    """A wing element in game space: a NACA-style section extruded along X.

    The leading edge faces -Z; a positive pitch raises it.
    """
    def yt(s, tail):
        return 5 * thickness * (0.2969 * math.sqrt(s) - 0.1260 * s - 0.3516 * s * s
                                + 0.2843 * s ** 3 - (0.1015 if not tail else 0.1036) * s ** 4)

    n = 12
    prof = [(i / n, yt(i / n, False)) for i in range(n + 1)]
    prof += [(i / n, -yt(i / n, True)) for i in range(n - 1, 0, -1)]
    a = math.radians(pitch_deg)
    rings = []
    for x in (-half_span, half_span):
        ring = []
        for s, yf in prof:
            dz = (s - 0.5) * chord
            dy = yf * chord
            ring.append(bm.verts.new(G(centre[0] + x,
                                       centre[1] + dy * math.cos(a) - dz * math.sin(a),
                                       centre[2] + dy * math.sin(a) + dz * math.cos(a))))
        rings.append(ring)
    m = len(prof)
    for j in range(m):
        f = bm.faces.new((rings[0][j], rings[0][(j + 1) % m], rings[1][(j + 1) % m], rings[1][j]))
        face_out(f, Vector((0, 0, 1)) if j < n else Vector((0, 0, -1)))
    face_out(bm.faces.new(rings[0]), Vector((-1, 0, 0)))
    face_out(bm.faces.new(rings[1]), Vector((1, 0, 0)))


# --------------------------------------------------------------------------- wheels

def build_wheel(shape, parts):
    """One right-hand wheel in hub space: +X is outboard, the axle is X."""
    R, W = shape['wheelR'], shape['wheelW']
    hw = W / 2

    bm = bmesh.new()
    revolve_x(bm, [(-hw, 0.70 * R), (-hw, 0.90 * R), (-hw + 0.012, 0.975 * R), (-hw + 0.05, R),
                   (hw - 0.05, R), (hw - 0.012, 0.975 * R), (hw, 0.90 * R), (hw, 0.70 * R)], 30)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    parts['tyre'] = bm

    bm = bmesh.new()
    lip = hw - 0.012
    # Barrel (seen from inside, so it is walked toward -x), outer lip, and a
    # shallow dish that closes the wheel.
    revolve_x(bm, [(hw - 0.070, 0.705 * R), (-hw + 0.02, 0.705 * R)])
    revolve_x(bm, [(hw - 0.078, 0.700 * R), (hw - 0.046, 0.745 * R), (lip, 0.732 * R), (lip, 0.690 * R)])
    face_x = hw - 0.086
    revolve_x(bm, [(face_x, 0.150 * R), (hw - 0.078, 0.700 * R)])
    # Seven turbine spokes standing proud of the dish, and a hub cap.
    for k in range(7):
        ang = k * 2 * math.pi / 7
        m = (Matrix.Translation(Vector((face_x + 0.012, 0, 0)))
             @ Matrix.Rotation(ang, 4, 'X')
             @ Matrix.Translation(Vector((0.0, 0.43 * R, 0)))
             @ Matrix.Rotation(math.radians(20), 4, 'X')
             @ Matrix.Diagonal((0.020, 0.56 * R, 0.040, 1.0)))
        bmesh.ops.create_cube(bm, size=1.0, matrix=m)
    revolve_x(bm, [(face_x - 0.004, 0.170 * R), (face_x + 0.020, 0.170 * R), (face_x + 0.026, 0.115 * R), (face_x + 0.026, 0.0)])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    parts['rim'] = bm

    bm = bmesh.new()
    revolve_x(bm, [(lip + 0.004, 0.712 * R), (lip + 0.004, 0.726 * R)], 40)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    parts['ring'] = bm


# --------------------------------------------------------------------------- output

def pack(ob, name):
    """Mesh -> (name, bbox, quantised positions, triangles) in game axes."""
    me = ob.data
    me.calc_loop_triangles()
    co = [(v.co.x, v.co.z, -v.co.y) for v in me.vertices]
    if not co:
        return None
    lo = [min(c[i] for c in co) for i in range(3)]
    ext = [max(max(c[i] for c in co) - lo[i], 1e-3) for i in range(3)]
    q = []
    for c in co:
        for i in range(3):
            q.append(max(-32768, min(32767, round((c[i] - lo[i]) / ext[i] * 65535 - 32768))))
    idx = [int(v) for t in me.loop_triangles for v in t.vertices]
    return name, lo, ext, q, idx


def write_nmc(path, blocks, anchors):
    out = bytearray(struct.pack('<4sBBBB', b'NMC1', 1, len(blocks), len(anchors), 0))

    def put_name(s):
        raw = s.encode('utf-8')
        out.extend(struct.pack('<B', len(raw)))
        out.extend(raw)
        if not len(raw) & 1:
            out.append(0)  # length byte + name must be even: the buffers after it need 2-byte alignment

    tris = 0
    for name, lo, ext, q, idx in blocks:
        put_name(name)
        out.extend(struct.pack('<9I', 0, 0, 0, 0, 0, 0, len(q) // 3, len(idx) // 3, 0))
        head = len(out) - 36
        out[head:head + 24] = struct.pack('<6f', *(lo + ext))
        out.extend(struct.pack('<%dh' % len(q), *q))
        out.extend(struct.pack('<%dH' % len(idx), *idx))
        tris += len(idx) // 3
    for name, (x, y, z) in sorted(anchors.items()):
        put_name(name)
        out.extend(struct.pack('<3f', x, y, z))
    with open(path, 'wb') as fh:
        fh.write(out)
    return tris, len(out)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    MATS.clear()


def build_car(car):
    shape = car['shape']
    stations = body_stations(shape['body'], shape)
    reset()
    body, meta = build_body(stations, shape)
    glass = split_glass(body)
    cut_arches(body, stations, shape)

    parts = {k: bmesh.new() for k in ('seam', 'trim', 'chrome', 'head', 'tail')}
    anchors = build_fittings(body, stations, shape, meta, parts)
    wheels = {}
    build_wheel(shape, wheels)

    objects = [('body', body), ('glass', glass)]
    cabin = cabin_shell(body, stations, meta[1])
    if cabin is not None:
        objects.append(('cabin', cabin))
    for name, bm in list(parts.items()) + list(wheels.items()):
        if len(bm.faces):
            objects.append((name, mesh_object(name, bm, name)))
        else:
            bm.free()

    # Hard edges are split here so the engine can rebuild normals with nothing
    # but a smooth-average and still get stamped panels and box corners right.
    blocks = []
    for name, ob in objects:
        ob.name = name
        ob.data.name = name
        split = ob.modifiers.new('edgesplit', 'EDGE_SPLIT')
        split.use_edge_sharp = False
        split.use_edge_angle = True
        split.split_angle = math.radians(38)
        bpy.context.view_layer.update()
        eval_mesh(ob)
        blocks.append(pack(ob, name))

    tris, size = write_nmc(os.path.join(OUT_DIR, car['id'] + '.nmc'), blocks, anchors)
    counts = ' '.join('%s:%d' % (b[0], len(b[4]) // 3) for b in blocks)
    print('CAR %s: %d tris, %d KB | %s | anchors %s' % (car['id'], tris, size // 1024, counts, sorted(anchors)))
    if PREVIEW:
        render_preview(car['id'], objects, shape)


def render_preview(car_id, objects, shape):
    scene = bpy.context.scene
    ground = bpy.data.meshes.new('ground')
    import bmesh as _bm
    g = _bm.new()
    bmesh.ops.create_grid(g, x_segments=1, y_segments=1, size=8.0)
    g.to_mesh(ground)
    g.free()
    gm = bpy.data.materials.new('ground')
    gm.diffuse_color = (0.10, 0.10, 0.12, 1)
    ground.materials.append(gm)
    gob = bpy.data.objects.new('ground', ground)
    scene.collection.objects.link(gob)

    # Wheel meshes are stored in hub space; stand four of them on the car.
    R, track, wb = shape['wheelR'], shape['track'], shape['wheelbase']
    extras = []
    for name, ob in objects:
        if name not in ('tyre', 'rim', 'ring'):
            continue
        for tag, sx, z in (('fr', 1, -wb / 2), ('fl', -1, -wb / 2), ('rr', 1, wb / 2), ('rl', -1, wb / 2)):
            dup = ob if tag == 'fr' else ob.copy()
            if tag != 'fr':
                scene.collection.objects.link(dup)
                extras.append(dup)
            dup.location = G(sx * track / 2, R, z)
            dup.scale = (sx, 1, 1)

    cam = bpy.data.cameras.new('cam')
    cam.lens = 50
    cam_ob = bpy.data.objects.new('cam', cam)
    scene.collection.objects.link(cam_ob)
    scene.camera = cam_ob
    scene.render.engine = 'BLENDER_WORKBENCH'
    scene.display.shading.light = 'STUDIO'
    scene.display.shading.color_type = 'MATERIAL'
    scene.display.shading.show_cavity = True
    scene.display.shading.cavity_type = 'BOTH'
    scene.display.shading.show_shadows = True
    scene.display.shading.show_specular_highlight = True
    scene.display.render_aa = '16'
    scene.render.resolution_x = 1120
    scene.render.resolution_y = 630
    world = bpy.data.worlds.new('w')
    scene.world = world
    world.color = (0.09, 0.09, 0.11)
    wb = shape['wheelbase']
    views = {
        'front': (G(4.3, 1.5, -6.0), G(0, 0.55, -0.3)),
        'rear': (G(-4.4, 1.6, 6.2), G(0, 0.55, 0.3)),
        'side': (G(9.5, 1.0, 0.0), G(0, 0.6, 0.0)),
        'close': (G(3.4, 1.5, 3.4), G(0.45, 0.98, 1.25)),
    }
    for tag, (eye, target) in views.items():
        cam_ob.location = eye
        cam_ob.rotation_euler = (target - eye).to_track_quat('-Z', 'Y').to_euler()
        scene.render.filepath = os.path.join(PREVIEW_DIR, '%s_%s.png' % (car_id, tag))
        bpy.ops.render.render(write_still=True)
    for ob in [gob, cam_ob] + extras:
        bpy.data.objects.remove(ob, do_unlink=True)


for car in CARS:
    if ONLY and car['id'] not in ONLY:
        continue
    build_car(car)
