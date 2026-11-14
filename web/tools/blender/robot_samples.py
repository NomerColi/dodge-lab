"""Sample designs for the player's robot: simple shapes, white with mint.

Run with Blender (or the `bpy` Python module):
    blender --background --python tools/blender/robot_samples.py -- <out folder>
Writes robot_a.glb ... robot_d.glb. Like robot.py, each faces +X, stands on z = 0 and is
about 1.5 units tall. Cho picked robot_b (the screen cube) on 2026-11-14; it is copied to
public/models/robot.glb. The others stay in public/samples/, with the first robot (robot.py)
as robot_original.glb.
"""
import math
import os
import sys

import bpy

OUT = sys.argv[sys.argv.index("--") + 1] if "--" in sys.argv else "."
parts = []


def material(name, color, metal=0.05, rough=0.45, emit=None):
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


def mats():
    return dict(white=material("white", srgb(0xF2F5F4), 0.05, 0.35),
                mint=material("mint", srgb(0x3DDBB1), 0.05, 0.4),
                ink=material("ink", srgb(0x17302B), 0.1, 0.4),
                eye=material("eye", srgb(0xE9FFF8), 0.0, 0.2, emit=srgb(0x7FFFE0)))


def add(obj, mat):
    obj.data.materials.append(mat)
    parts.append(obj)
    return obj


def box(size, loc, mat, bevel=0.0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    o = bpy.context.object
    o.scale = size
    if bevel:
        bpy.ops.object.transform_apply(scale=True)
        mod = o.modifiers.new("bevel", "BEVEL")
        mod.width, mod.segments = bevel, 3
        bpy.ops.object.modifier_apply(modifier="bevel")
    return add(o, mat)


def cyl(r, depth, loc, mat, verts=24, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=r, depth=depth, location=loc, rotation=rot)
    return add(bpy.context.object, mat)


def ball(r, loc, mat, scale=(1, 1, 1), sub=3):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=12, radius=r, location=loc)
    o = bpy.context.object
    o.scale = scale
    return add(o, mat)


def start():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    parts.clear()
    return mats()


def finish(name):
    bpy.ops.object.select_all(action="DESELECT")
    for o in parts:
        o.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    bpy.ops.object.join()
    obj = bpy.context.object
    for poly in obj.data.polygons:
        poly.use_smooth = True
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    path = os.path.join(OUT, name + ".glb")
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=True, export_yup=True, export_apply=True)
    print(name, len(obj.data.vertices), "verts ->", path)


def robot_a():
    """Capsule: one white pill with a mint visor band and two stubby feet."""
    m = start()
    cyl(0.34, 0.70, (0, 0, 0.62), m["white"], 32)
    ball(0.34, (0, 0, 0.97), m["white"])
    ball(0.34, (0, 0, 0.27), m["white"])
    box((0.30, 0.52, 0.17), (0.20, 0, 0.96), m["ink"], bevel=0.07)                 # visor
    for s in (1, -1):
        cyl(0.045, 0.02, (0.355, s * 0.11, 0.96), m["eye"], 16, rot=(0, math.pi / 2, 0))
        box((0.22, 0.13, 0.10), (0.04, s * 0.15, 0.05), m["mint"], bevel=0.04)    # feet
    cyl(0.345, 0.06, (0, 0, 0.62), m["mint"], 32)                                 # waist stripe
    finish("robot_a")


def robot_b():
    """Cube: a rounded white box with a dark screen face, a mint base and a short antenna."""
    m = start()
    box((0.70, 0.70, 0.66), (0, 0, 0.73), m["white"], bevel=0.12)                 # head-body
    box((0.06, 0.52, 0.38), (0.33, 0, 0.78), m["ink"], bevel=0.05)                # screen
    for s in (1, -1):
        box((0.02, 0.07, 0.12), (0.365, s * 0.11, 0.80), m["eye"], bevel=0.01)    # tall eyes
    cyl(0.30, 0.20, (0, 0, 0.30), m["mint"], 32)                                  # base
    cyl(0.18, 0.12, (0, 0, 0.10), m["ink"], 24)                                   # wheel hub
    cyl(0.018, 0.22, (0, 0, 1.16), m["ink"], 8)                                   # antenna
    ball(0.05, (0, 0, 1.29), m["mint"])
    finish("robot_b")


def robot_c():
    """Orb: a white ball with one big mint eye, floating over a mint hover ring."""
    m = start()
    ball(0.42, (0, 0, 0.82), m["white"])
    cyl(0.17, 0.08, (0.37, 0, 0.88), m["ink"], 32, rot=(0, math.pi / 2, 0))       # eye socket
    cyl(0.11, 0.03, (0.42, 0, 0.88), m["eye"], 32, rot=(0, math.pi / 2, 0))       # big eye
    bpy.ops.mesh.primitive_torus_add(major_radius=0.30, minor_radius=0.05, location=(0, 0, 0.30))
    add(bpy.context.object, m["mint"])                                           # hover ring
    cyl(0.22, 0.02, (0, 0, 0.02), m["mint"], 32)                                  # glow on the floor
    for s in (1, -1):
        ball(0.09, (0, s * 0.43, 0.78), m["mint"], scale=(0.7, 0.5, 1.0))        # ear pods
    finish("robot_c")


def robot_d():
    """Bean: a tall rounded body with a mint lid, a wide eye strip and two little arms."""
    m = start()
    cyl(0.30, 0.80, (0, 0, 0.62), m["white"], 32)
    ball(0.30, (0, 0, 0.22), m["white"], scale=(1, 1, 0.6))
    ball(0.31, (0, 0, 1.02), m["mint"], scale=(1, 1, 0.55))                       # mint lid
    cyl(0.312, 0.05, (0, 0, 1.02), m["ink"], 32)                                  # seam under the lid
    box((0.10, 0.40, 0.11), (0.27, 0, 0.84), m["ink"], bevel=0.05)               # eye strip
    for s in (1, -1):
        ball(0.04, (0.32, s * 0.09, 0.84), m["eye"])
        ball(0.08, (0.02, s * 0.33, 0.58), m["mint"], scale=(0.8, 0.6, 1.4))     # arms
    finish("robot_d")


robot_a()
robot_b()
robot_c()
robot_d()
