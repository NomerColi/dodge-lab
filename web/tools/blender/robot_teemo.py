"""Builds the low-poly robot Teemo used by the web game and exports it as glTF.

Run with Blender (or the `bpy` Python module):
    blender --background --python tools/blender/robot_teemo.py -- public/models/robot_teemo.glb
The model faces +X, stands on z = 0 and is about 1.5 units tall; the game scales it.
"""
import math
import sys

import bpy
import bmesh
from mathutils import Vector

OUT = sys.argv[sys.argv.index("--") + 1] if "--" in sys.argv else "robot_teemo.glb"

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


SHELL = material("shell", srgb(0xE9D9B8), 0.1, 0.5)      # cream fur plating
GREEN = material("green", srgb(0x5C8C34), 0.1, 0.55)      # scout outfit
DARK = material("dark", srgb(0x3A4049), 0.3, 0.4)        # joints and frame
BROWN = material("brown", srgb(0x7A4E2A), 0.2, 0.7)       # belt and strap
INNER = material("inner", srgb(0xF08A6C), 0.2, 0.6)       # inside of the ears
GLOW = material("glow", srgb(0x7FE8FF), 0.0, 0.3, emit=srgb(0x3FD0FF))
LENS = material("lens", srgb(0xFFB347), 0.1, 0.2, emit=srgb(0xFF9A1F))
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


def ear(side):
    """Big flat triangular ear panel sticking out sideways and up, with an inner plate."""
    s = 1 if side > 0 else -1
    for mat, inset, thick, dx in ((SHELL, 0.0, 0.05, 0.0), (INNER, 0.05, 0.02, 0.03)):
        bm = bmesh.new()
        tip = Vector((-0.10, s * (0.78 - inset), 1.30 - inset * 0.3))
        a = Vector((0.0, s * (0.24 + inset * 0.6), 1.16 + inset * 0.6))
        b = Vector((-0.06, s * (0.26 + inset * 0.6), 0.88 + inset * 0.8))
        top, bot = [], []
        for p in (a, tip, b):
            top.append(bm.verts.new(p + Vector((thick / 2 + dx, 0, 0))))
            bot.append(bm.verts.new(p + Vector((-thick / 2 + dx, 0, 0))))
        bm.faces.new(top)
        bm.faces.new(list(reversed(bot)))
        for i in range(3):
            j = (i + 1) % 3
            bm.faces.new((top[i], bot[i], bot[j], top[j]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        me = bpy.data.meshes.new("ear")
        bm.to_mesh(me)
        o = bpy.data.objects.new("ear", me)
        bpy.context.collection.objects.link(o)
        add(o, mat)


# ---------- body ----------
for s in (1, -1):
    cyl(0.07, 0.26, (0, s * 0.13, 0.17), DARK)                                 # legs
    box((0.26, 0.14, 0.09), (0.04, s * 0.13, 0.045), GREEN)                    # boots
    ball(0.075, (0, s * 0.13, 0.30), DARK, 1)                                  # hips
cyl(0.28, 0.42, (0, 0, 0.52), SHELL, 8, r2=0.22)                               # torso
cyl(0.30, 0.06, (0, 0, 0.36), BROWN, 8)                                        # belt
box((0.06, 0.08, 0.06), (0.29, 0, 0.36), DARK)                                 # buckle
box((0.10, 0.34, 0.24), (0.20, 0, 0.55), GREEN)                                # vest plate
cyl(0.06, 0.03, (0.255, 0, 0.57), GLOW, 8, rot=(0, math.pi / 2, 0))           # chest core
box((0.18, 0.34, 0.30), (-0.25, 0, 0.58), GREEN)                               # backpack
for s in (1, -1):
    cyl(0.05, 0.12, (-0.30, s * 0.10, 0.40), DARK, 6)                          # thrusters
    cyl(0.035, 0.02, (-0.30, s * 0.10, 0.335), GLOW, 6)

# arms: shoulder ball, upper arm, forearm, blocky hand
for s in (1, -1):
    ball(0.075, (0, s * 0.29, 0.70), DARK, 1)
    cyl(0.05, 0.22, (0.02, s * 0.33, 0.58), SHELL, 6, rot=(s * 0.25, 0.15, 0))
    cyl(0.055, 0.18, (0.10, s * 0.35, 0.44), GREEN, 6, rot=(0, 0.9, 0))
    box((0.10, 0.09, 0.09), (0.19, s * 0.35, 0.40), DARK)
# blowgun in the right hand
cyl(0.022, 0.55, (0.25, -0.35, 0.47), BROWN, 6, rot=(0, math.radians(70), 0))
cyl(0.03, 0.05, (0.50, -0.35, 0.56), DARK, 6, rot=(0, math.radians(70), 0))

# ---------- head ----------
cyl(0.08, 0.10, (0, 0, 0.78), DARK, 8)                                         # neck
ball(0.30, (0.0, 0, 1.0), SHELL, 2, scale=(0.95, 1.05, 0.9))                   # head
ball(0.11, (0.24, 0, 0.94), SHELL, 1, scale=(1.0, 1.1, 0.8))                   # snout
ball(0.035, (0.34, 0, 0.96), DARK, 1)                                          # nose
for s in (1, -1):
    cyl(0.085, 0.05, (0.25, s * 0.13, 1.04), DARK, 8, rot=(0, math.pi / 2, 0))  # eye sockets
    cyl(0.060, 0.03, (0.28, s * 0.13, 1.04), GLOW, 8, rot=(0, math.pi / 2, 0))  # eyes
box((0.04, 0.16, 0.025), (0.30, 0, 0.87), DARK)                                # mouth grille
ear(1)
ear(-1)

# ---------- scout hat with goggles and an antenna ----------
cyl(0.36, 0.035, (0.02, 0, 1.20), GREEN, 10)                                   # brim
cyl(0.24, 0.20, (0.0, 0, 1.31), GREEN, 8, r2=0.19)                             # crown
cyl(0.245, 0.05, (0.0, 0, 1.25), BROWN, 8)                                     # hat band
for s in (1, -1):
    cyl(0.07, 0.06, (0.21, s * 0.09, 1.30), DARK, 8, rot=(0, math.pi / 2 - 0.3, 0))
    cyl(0.05, 0.02, (0.245, s * 0.09, 1.31), LENS, 8, rot=(0, math.pi / 2 - 0.3, 0))
cyl(0.012, 0.22, (-0.08, 0.10, 1.50), DARK, 5, rot=(0.25, -0.2, 0))            # antenna
ball(0.035, (-0.105, 0.128, 1.61), RED, 1)

# ---------- join, flat shading, export ----------
bpy.ops.object.select_all(action="DESELECT")
for o in parts:
    o.select_set(True)
bpy.context.view_layer.objects.active = parts[0]
bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
bpy.ops.object.join()
robot = bpy.context.object
robot.name = "RobotTeemo"
for poly in robot.data.polygons:
    poly.use_smooth = False
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

tris = sum(len(p.vertices) - 2 for p in robot.data.polygons)
print(f"robot: {len(robot.data.vertices)} verts, {tris} tris, {len(robot.data.materials)} materials")

bpy.ops.export_scene.gltf(filepath=OUT, export_format="GLB", use_selection=True, export_yup=True,
                          export_apply=True)
print("saved", OUT)
