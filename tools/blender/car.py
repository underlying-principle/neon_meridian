"""
Blender car body generator.

The in-engine loft could not produce a convincing car: every surface is linear
between cross-sections, so the flanks stay flat, the silhouette is polygonal and
the greenhouse reads as a box dropped onto a wedge. Catmull-Clark subdivision is
the tool that fixes exactly that, and Blender is where it lives.

What this builds, for the Kestrel GT reference coupe:

  Body   subdivided shell, wheel arches cut with a boolean
  Glass  separate offset shell over the cabin band only
  Trim   sills, splitter, diffuser, mirrors, exhausts

Wheels, lights and underglow stay procedural in the engine — they are already
correct and they animate, so there is nothing to gain from baking them here.

Run:
  blender --background --python tools/blender/car.py
"""

import bpy
import bmesh
import math
import os
from mathutils import Vector

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "public", "models")
os.makedirs(OUT, exist_ok=True)

# ---------------------------------------------------------------------------
# Dimensions (metres, ground space: y = 0 is the road, -Z is forward)
# ---------------------------------------------------------------------------

LENGTH = 4.42
HALF_W = 0.925
WHEELBASE = 2.70
WHEEL_R = 0.368
WHEEL_W = 0.30
TRACK = 1.64

# [t, halfWidth(rel), floorY, topY, topHalfWidth(rel), glassTop]
# Same silhouette the engine uses, so handling and visuals agree.
PROFILE = [
    (0.000, 0.845, 0.300, 0.780, 0.700, 0.0),
    (0.020, 0.905, 0.260, 0.805, 0.820, 0.0),
    (0.050, 0.945, 0.225, 0.828, 0.890, 0.0),
    (0.100, 0.978, 0.220, 0.852, 0.910, 0.0),
    (0.200, 0.996, 0.190, 0.872, 0.920, 0.0),
    (0.280, 1.000, 0.180, 0.892, 0.920, 0.0),
    (0.340, 1.000, 0.175, 0.915, 0.900, 0.0),
    (0.380, 1.000, 0.170, 1.010, 0.860, 0.0),
    (0.440, 1.000, 0.170, 1.150, 0.780, 1.0),
    (0.500, 1.000, 0.170, 1.280, 0.700, 1.0),
    (0.560, 1.000, 0.170, 1.325, 0.660, 1.0),
    (0.660, 1.000, 0.170, 1.335, 0.660, 1.0),
    (0.730, 1.000, 0.180, 1.315, 0.650, 1.0),
    (0.780, 1.000, 0.200, 1.230, 0.680, 1.0),
    (0.830, 1.000, 0.230, 1.090, 0.760, 1.0),
    (0.870, 1.000, 0.260, 0.970, 0.840, 1.0),
    (0.910, 0.990, 0.280, 0.925, 0.900, 0.0),
    (0.965, 0.990, 0.300, 0.910, 0.915, 0.0),
    (1.000, 0.975, 0.315, 0.900, 0.905, 0.0),
]

STATIONS = 64          # along the length
RING = 28              # around each cross-section


def catmull(p0, p1, p2, p3, t):
    t2 = t * t
    t3 = t2 * t
    return 0.5 * ((2 * p1) + (-p0 + p2) * t
                  + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2
                  + (-p0 + 3 * p1 - 3 * p2 + p3) * t3)


def sample_profile(u):
    """Smoothly interpolate the control table at normalised position u."""
    n = len(PROFILE)
    xs = [p[0] for p in PROFILE]
    # Locate the span.
    i = 0
    while i < n - 2 and u > xs[i + 1]:
        i += 1
    span = max(1e-6, xs[i + 1] - xs[i])
    f = min(1.0, max(0.0, (u - xs[i]) / span))

    def col(c):
        a = PROFILE[max(0, i - 1)][c]
        b = PROFILE[i][c]
        cc = PROFILE[i + 1][c]
        d = PROFILE[min(n - 1, i + 2)][c]
        return catmull(a, b, cc, d, f)

    # glassTop is a flag, not a gradient: pick the nearer control point so a
    # window never smears halfway down the door.
    glass = 1.0 if f < 0.5 else 0.0
    if PROFILE[i][5] == 0.0 and PROFILE[i + 1][5] == 0.0:
        glass = 0.0
    elif PROFILE[i][5] == 1.0 and PROFILE[i + 1][5] == 1.0:
        glass = 1.0

    return col(1), col(2), col(3), col(4), glass


def arch_lift(z):
    """Raise the sill over the wheels so the arch opens into bodywork."""
    ra = WHEEL_R * 1.17
    lift = 0.0
    for za in (-WHEELBASE / 2, WHEELBASE / 2):
        dz = abs(z - za)
        if dz < ra:
            k = math.sqrt(max(0.0, 1.0 - (dz / ra) ** 2))
            lift = max(lift, WHEEL_R * 2.16 * k)
    return lift


def ring_points(z, w, y0, y1, wt, glass):
    """
    One closed cross-section.

    The width curve is the whole game: a car flank is not a vertical wall. It
    tucks in hard at the sill, swells to the widest point at the shoulder, then
    falls away through the beltline into the greenhouse. Sampling that with a
    smooth function — rather than four straight segments — is what removes the
    slab-sided look.
    """
    sill = max(y0, arch_lift(z))
    span = max(0.05, y1 - sill)
    w_sill = w * 0.875
    w_belt = w * (0.962 if glass else 0.975)
    w_roof = wt if glass else w * 0.90

    # Control points up the half-section: (width fraction, height fraction).
    ctrl = [
        (0.00, 0.00),          # floor centre
        (0.60, 0.012),
        (0.875, 0.045),        # sill
        (0.985, 0.26),
        (1.000, 0.42),         # shoulder (widest)
        (0.962 if glass else 0.975, 0.63),   # beltline
        (0.93 if glass else 0.97, 0.80),
        (w_roof / w, 0.96),
        (w_roof / w * 0.97, 0.995),
        (0.00, 1.00),          # roof centre
    ]

    half = []
    for k in range(len(ctrl) - 1):
        w0, h0 = ctrl[k]
        w1, h1 = ctrl[k + 1]
        steps = 3 if k < len(ctrl) - 2 else 2
        for s in range(steps):
            f = s / steps
            # Smoothstep between control points, then the whole ring is smoothed
            # again by the subdivision modifier.
            fs = f * f * (3 - 2 * f)
            half.append((w0 + (w1 - w0) * fs, h0 + (h1 - h0) * fs))
    half.append((0.0, 1.0))

    pts = []
    for (wf, hf) in half:
        pts.append((wf * w, sill + span * hf))
    for (wf, hf) in reversed(half[1:-1]):
        pts.append((-wf * w, sill + span * hf))
    return pts, sill, span


def build_body():
    verts = []
    faces = []
    ring_len = None

    for i in range(STATIONS):
        t = i / (STATIONS - 1)
        w, y0, y1, wt, glass = sample_profile(t)
        z = -LENGTH / 2 + t * LENGTH
        pts, sill, span = ring_points(z, w * HALF_W, y0, y1, wt * HALF_W, glass)
        if ring_len is None:
            ring_len = len(pts)
        for (x, y) in pts:
            verts.append((x, y, z))

    n = ring_len
    for i in range(STATIONS - 1):
        for j in range(n):
            a = i * n + j
            b = i * n + (j + 1) % n
            c = (i + 1) * n + (j + 1) % n
            d = (i + 1) * n + j
            faces.append((a, b, c, d))

    mesh = bpy.data.meshes.new("BodyMesh")
    mesh.from_pydata(verts, [], faces)
    mesh.validate()
    mesh.update()

    obj = bpy.data.objects.new("Body", mesh)
    bpy.context.collection.objects.link(obj)

    # Weld the nose and tail fans: the loft leaves an open ring at each end.
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.verts.ensure_lookup_table()
    bm.edges.ensure_lookup_table()
    for idx in (0, (STATIONS - 1) * n):
        ring = [bm.verts[idx + k] for k in range(n)]
        seen = set()
        edges = []
        for v in ring:
            for e in v.link_edges:
                if len(e.link_faces) < 2 and e.index not in seen:
                    seen.add(e.index)
                    edges.append(e)
        if edges:
            bmesh.ops.holes_fill(bm, edges=edges)
    bm.to_mesh(mesh)
    bm.free()

    return obj


def add_subsurf(obj, levels=2):
    m = obj.modifiers.new("Subsurf", 'SUBSURF')
    m.levels = levels
    m.render_levels = levels
    return m


def cut_arches(obj):
    """Boolean the wheel wells out after subdivision so the arch edge stays crisp."""
    for sign in (-1, 1):
        z = sign * WHEELBASE / 2
        bpy.ops.mesh.primitive_cylinder_add(
            vertices=32, radius=WHEEL_R * 1.16, depth=HALF_W * 2.6,
            location=(0, WHEEL_R * 0.98, z), rotation=(0, math.pi / 2, 0),
        )
        cutter = bpy.context.object
        cutter.name = f"arch_{sign}"
        mod = obj.modifiers.new(f"arch_{sign}", 'BOOLEAN')
        mod.operation = 'DIFFERENCE'
        mod.object = cutter
        mod.solver = 'EXACT'
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier=mod.name)
        bpy.data.objects.remove(cutter, do_unlink=True)


def build_glass():
    """
    A thin shell over the cabin band only.

    The band has to be built as two separate strips, one per flank. Taking every
    ring point whose height falls in the glazed range and stitching them in ring
    order connects the left side to the right side straight across the cabin —
    which produced a glass roof spanning the whole car.
    """
    rows = []
    for i in range(STATIONS):
        t = i / (STATIONS - 1)
        w, y0, y1, wt, glass = sample_profile(t)
        if glass < 0.5:
            continue
        z = -LENGTH / 2 + t * LENGTH
        pts, sill, span = ring_points(z, w * HALF_W, y0, y1, wt * HALF_W, glass)
        hf = [(y - sill) / max(1e-4, span) for (x, y) in pts]

        # Two contiguous runs, one per flank.
        runs = []
        cur = []
        for k, (x, y) in enumerate(pts):
            ok = 0.60 <= hf[k] <= 0.985 and abs(x) > 1e-4
            if ok:
                cur.append((k, x, y))
            elif cur:
                runs.append(cur)
                cur = []
        if cur:
            runs.append(cur)
        if len(runs) != 2:
            continue
        rows.append((z, runs))

    if len(rows) < 3:
        return None

    verts = []
    faces = []
    for side in (0, 1):
        counts = {len(r[1][side]) for r in rows}
        if len(counts) != 1:
            continue
        n = counts.pop()
        base0 = len(verts)
        for (z, runs) in rows:
            for (_, x, y) in runs[side]:
                verts.append((x * 1.012, y + 0.004, z))
        for r in range(len(rows) - 1):
            for j in range(n - 1):
                a = base0 + r * n + j
                b = base0 + r * n + j + 1
                c = base0 + (r + 1) * n + j + 1
                d = base0 + (r + 1) * n + j
                if side == 0:
                    faces.append((a, b, c, d))
                else:
                    faces.append((d, c, b, a))

    if not faces:
        return None
    mesh = bpy.data.meshes.new("GlassMesh")
    mesh.from_pydata(verts, [], faces)
    mesh.validate()
    mesh.update()
    obj = bpy.data.objects.new("Glass", mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def make_material(name, base, metallic, roughness, alpha=1.0, emission=None):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*base, 1.0)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if "Alpha" in bsdf.inputs:
        bsdf.inputs["Alpha"].default_value = alpha
    if alpha < 1.0:
        mat.blend_method = 'BLEND'
    if emission is not None:
        if "Emission Color" in bsdf.inputs:
            bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
            bsdf.inputs["Emission Strength"].default_value = 1.0
    return mat


def add_trim(body):
    """Sills, splitter and diffuser — the parts that stop the shell floating."""
    parts = []
    for sign in (-1, 1):
        bpy.ops.mesh.primitive_cube_add(size=1, location=(sign * HALF_W * 0.93, 0.20, 0))
        s = bpy.context.object
        s.scale = (0.055, 0.075, LENGTH * 0.40)
        parts.append(s)

    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0.155, -LENGTH * 0.47))
    sp = bpy.context.object
    sp.scale = (HALF_W * 1.55, 0.045, 0.30)
    parts.append(sp)

    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0.24, LENGTH * 0.465))
    df = bpy.context.object
    df.scale = (HALF_W * 1.45, 0.075, 0.26)
    parts.append(df)

    for p in parts:
        p.rotation_euler = (0, 0, 0)
        bpy.context.view_layer.objects.active = p
        bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)

    bpy.ops.object.select_all(action='DESELECT')
    for p in parts:
        p.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    trim = bpy.context.object
    trim.name = "Trim"
    return trim


def main():
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete()

    body = build_body()
    bpy.context.view_layer.objects.active = body
    add_subsurf(body, 2)
    bpy.ops.object.modifier_apply(modifier="Subsurf")

    cut_arches(body)

    # Smooth shading with a sharp angle so the arch lips stay defined.
    for p in body.data.polygons:
        p.use_smooth = True
    body.data.update()

    glass = build_glass()

    paint = make_material("CarPaint", (0.055, 0.14, 0.24), 0.35, 0.18)
    glassmat = make_material("CarGlass", (0.03, 0.05, 0.07), 0.65, 0.04, alpha=0.55)
    body.data.materials.clear()
    body.data.materials.append(paint)
    for p in body.data.polygons:
        p.material_index = 0
    print("BODY MATS:", [m.name for m in body.data.materials])
    if glass:
        glass.data.materials.append(glassmat)
        for p in glass.data.polygons:
            p.use_smooth = True

    trim = add_trim(body)
    trim.data.materials.append(make_material("CarTrim", (0.02, 0.022, 0.028), 0.4, 0.55))

    bpy.ops.object.select_all(action='DESELECT')
    for o in (body, trim) + ((glass,) if glass else ()):
        o.select_set(True)
    bpy.context.view_layer.objects.active = body

    path = os.path.join(OUT, "car_body.glb")
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format='GLB',
        use_selection=True,
        export_apply=True,
        export_yup=True,
    )
    tris = sum(len(p.vertices) - 2 for p in body.data.polygons)
    print(f"WROTE {path}  body_faces={len(body.data.polygons)} tris≈{tris}")


main()
