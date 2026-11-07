"""Builds the low-poly robot used by the web game and exports it as glTF.

Run with Blender (or the `bpy` Python module):
    blender --background --python tools/blender/robot.py -- public/models/robot.glb
The model faces +X, stands on z = 0 and is about 1.6 units tall; the game scales it.
"""
import math
import sys

import bpy
from mathutils import Vector

OUT = sys.argv[sys.argv.index("--") + 1] if "--" in sys.argv else "robot.glb"

bpy.ops.wm.read_factory_settings(use_empty=True)


# ---------- materials ----------
def material(name, color, metal=0.6, rough=0.45, emit=None):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes["Principled BSDF"]
    p.inputs["Base Color"].default_value = (*color, 1)
    p.inputs["Metallic"].default_value = metal
    p.inputs["Roughness"].default_value = rough
    if emit:
        p.inputs["Emission Color"].default_value = (*emit, 1)
        p.inputs["Emission Strength"].default_value = 2.0
    return m


def srgb(h):
    c = [((h >> s) & 255) / 255 for s in (16, 8, 0)]
    return tuple(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c)


SHELL = material("shell", srgb(0xEDEFF2), 0.3, 0.35)      # white plating
ACCENT = material("accent", srgb(0xF29A2E), 0.2, 0.45)    # orange panels
DARK = material("dark", srgb(0x343A44), 0.4, 0.4)         # joints and frame
GLOW = material("glow", srgb(0x7FE8FF), 0.0, 0.3, emit=srgb(0x3FD0FF))
RED = material("red", srgb(0xE04040), 0.2, 0.4, emit=srgb(0xFF3030))

parts = []


def add(obj, mat):
    obj.data.materials.append(mat)
    parts.append(obj)
    return obj


def box(size, loc, mat, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc, rotation=rot)
    o = bpy.context.object
    o.scale = size
    return add(o, mat)


def cyl(r, depth, loc, mat, verts=8, rot=(0, 0, 0), r2=None):
    if r2 is None:
        bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=r, depth=depth, location=loc, rotation=rot)
    else:
        bpy.ops.mesh.primitive_cone_add(vertices=verts, radius1=r, radius2=r2, depth=depth, location=loc, rotation=rot)
    return add(bpy.context.object, mat)


def ball(r, loc, mat, sub=1, scale=(1, 1, 1)):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=sub, radius=r, location=loc)
    o = bpy.context.object
    o.scale = scale
    return add(o, mat)


# ---------- body ----------
for s in (1, -1):
    cyl(0.07, 0.26, (0, s * 0.14, 0.17), DARK)                                 # legs
    box((0.28, 0.16, 0.09), (0.04, s * 0.14, 0.045), ACCENT)                   # feet
    ball(0.075, (0, s * 0.14, 0.30), DARK, 1)                                  # hips
box((0.44, 0.50, 0.44), (0, 0, 0.55), SHELL)                                   # boxy torso
box((0.04, 0.36, 0.26), (0.225, 0, 0.56), ACCENT)                              # chest panel
cyl(0.065, 0.03, (0.25, 0, 0.58), GLOW, 8, rot=(0, math.pi / 2, 0))           # chest core
box((0.46, 0.52, 0.05), (0, 0, 0.35), DARK)                                    # waist band
box((0.14, 0.34, 0.30), (-0.28, 0, 0.58), DARK)                                # battery pack
for s in (1, -1):
    cyl(0.05, 0.12, (-0.32, s * 0.10, 0.40), DARK, 6)                          # thrusters
    cyl(0.035, 0.02, (-0.32, s * 0.10, 0.335), GLOW, 6)

# arms: shoulder ball, upper arm, forearm, round hand
for s in (1, -1):
    ball(0.085, (0, s * 0.31, 0.72), ACCENT, 1)
    cyl(0.05, 0.22, (0.02, s * 0.34, 0.58), DARK, 6, rot=(s * 0.25, 0.15, 0))
    cyl(0.055, 0.18, (0.10, s * 0.36, 0.44), SHELL, 6, rot=(0, 0.9, 0))
    ball(0.06, (0.19, s * 0.36, 0.40), DARK, 1)

# ---------- head: rounded box with a visor and one antenna ----------
cyl(0.08, 0.10, (0, 0, 0.82), DARK, 8)                                         # neck
box((0.46, 0.50, 0.36), (0.0, 0, 1.05), SHELL)                                 # head
box((0.05, 0.42, 0.16), (0.235, 0, 1.08), DARK)                                # visor
for s in (1, -1):
    cyl(0.05, 0.03, (0.265, s * 0.11, 1.08), GLOW, 8, rot=(0, math.pi / 2, 0))  # eyes
    cyl(0.07, 0.06, (0, s * 0.27, 1.05), ACCENT, 8, rot=(math.pi / 2, 0, 0))  # ear discs
box((0.02, 0.18, 0.025), (0.235, 0, 0.94), DARK)                               # mouth grille
box((0.40, 0.44, 0.03), (0.0, 0, 1.245), ACCENT)                               # top stripe
cyl(0.012, 0.26, (-0.05, 0, 1.38), DARK, 5)                                    # antenna
ball(0.04, (-0.05, 0, 1.52), RED, 1)

# ---------- join, flat shading, export ----------
bpy.ops.object.select_all(action="DESELECT")
for o in parts:
    o.select_set(True)
bpy.context.view_layer.objects.active = parts[0]
bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
bpy.ops.object.join()
robot = bpy.context.object
robot.name = "Robot"
for poly in robot.data.polygons:
    poly.use_smooth = False
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

tris = sum(len(p.vertices) - 2 for p in robot.data.polygons)
print(f"robot: {len(robot.data.vertices)} verts, {tris} tris, {len(robot.data.materials)} materials")

bpy.ops.export_scene.gltf(filepath=OUT, export_format="GLB", use_selection=True, export_yup=True,
                          export_apply=True)
print("saved", OUT)
