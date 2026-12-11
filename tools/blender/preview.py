"""Render a turntable preview of an exported GLB so the shape can be checked
without booting the whole game.

Usage:
  blender --background --python tools/blender/preview.py -- <in.glb> <out.png>
"""
import bpy
import sys
import math
import os
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
src = argv[0] if argv else "public/models/car_body.glb"
out = argv[1] if len(argv) > 1 else "shots/car_preview.png"

bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.delete()

bpy.ops.import_scene.gltf(filepath=os.path.abspath(src))

# Frame the model.
objs = [o for o in bpy.context.scene.objects if o.type == 'MESH']
# The GLB arrives Y-up. Rotate to Z-up before framing, otherwise the camera's
# "up" offset is applied along the car's length and the shot lands inside the
# rear bumper.
from mathutils import Matrix
R = Matrix.Rotation(math.radians(90), 4, 'X')
for o in objs:
    # Assign the world matrix directly: transform_apply works through the
    # selection context and silently does nothing for parented glTF nodes.
    o.matrix_world = R @ o.matrix_world
bpy.context.view_layer.update()

mn = Vector((1e9, 1e9, 1e9))
mx = Vector((-1e9, -1e9, -1e9))
for o in objs:
    # Walk real vertices, not bound_box: a stale bound (or an unapplied scale)
    # makes the camera framing silently wrong.
    for v in o.data.vertices:
        w = o.matrix_world @ v.co
        mn = Vector((min(mn[i], w[i]) for i in range(3)))
        mx = Vector((max(mx[i], w[i]) for i in range(3)))
ctr = (mn + mx) / 2
size = max((mx - mn).x, (mx - mn).y, (mx - mn).z)
print("BOUNDS", tuple(round(v, 3) for v in mn), tuple(round(v, 3) for v in mx), "size", round(size, 3))

# Studio floor.
bpy.ops.mesh.primitive_plane_add(size=size * 12, location=(ctr.x, ctr.y, mn.z))
floor = bpy.context.object
mat = bpy.data.materials.new("floor")
mat.use_nodes = True
mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.05, 0.05, 0.06, 1)
mat.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.25
floor.data.materials.append(mat)

# Three-point lighting, tuned for reading surface curvature.
def area(loc, energy, size_, rot):
    bpy.ops.object.light_add(type='AREA', location=loc)
    l = bpy.context.object
    l.data.energy = energy
    l.data.size = size_
    l.rotation_euler = rot
    return l

area((ctr.x + size * 2.2, ctr.y - size * 1.6, ctr.z + size * 2.0), 900, size * 2.4,
     (math.radians(48), 0, math.radians(52)))
area((ctr.x - size * 2.4, ctr.y - size * 1.2, ctr.z + size * 1.4), 420, size * 2.0,
     (math.radians(60), 0, math.radians(-58)))
area((ctr.x, ctr.y + size * 2.6, ctr.z + size * 1.8), 600, size * 2.2,
     (math.radians(-56), 0, 0))

world = bpy.data.worlds.new("w")
bpy.context.scene.world = world
world.use_nodes = True
world.node_tree.nodes["Background"].inputs[0].default_value = (0.02, 0.025, 0.04, 1)
world.node_tree.nodes["Background"].inputs[1].default_value = 1.0

cam_data = bpy.data.cameras.new("cam")
cam_data.lens = 68
cam = bpy.data.objects.new("cam", cam_data)
bpy.context.collection.objects.link(cam)
# Front three-quarter, slightly above the beltline.
ang = math.radians(52)
dist = size * 1.85
cam.location = (ctr.x + math.sin(ang) * dist, ctr.y - math.cos(ang) * dist, ctr.z + size * 0.42)
d = (ctr - cam.location).normalized()
cam.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
bpy.context.scene.camera = cam

sc = bpy.context.scene
sc.render.engine = 'BLENDER_EEVEE_NEXT' if 'BLENDER_EEVEE_NEXT' in \
    [i.identifier for i in sc.render.bl_rna.properties['engine'].enum_items] else 'BLENDER_EEVEE'
sc.render.resolution_x = 1100
sc.render.resolution_y = 700
sc.render.film_transparent = False
sc.render.filepath = os.path.abspath(out)
sc.view_settings.view_transform = 'AgX'
sc.view_settings.look = 'AgX - Punchy'

bpy.ops.render.render(write_still=True)
print("WROTE", sc.render.filepath)
