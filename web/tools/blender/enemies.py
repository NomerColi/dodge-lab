"""Builds the three low-poly enemies (Archer, Mage, Witch) and exports each as glTF.

Run with Blender (or the `bpy` Python module):
    blender --background --python tools/blender/enemies.py -- public/models
This writes archer.glb, mage.glb and witch.glb. Each model faces +X, stands on z = 0
and is about 1.7 units tall; the game scales it. All shapes are original.
"""
import math
import os
import sys

import bpy

OUT = sys.argv[sys.argv.index("--") + 1] if "--" in sys.argv else "."
parts = []


def material(name, color, metal=0.1, rough=0.6, emit=None):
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


def rod(a, b, r, mat, verts=5):
    """Thin cylinder from point a to point b."""
    d = [b[i] - a[i] for i in range(3)]
    length = math.sqrt(sum(x * x for x in d))
    mid = [(a[i] + b[i]) / 2 for i in range(3)]
    pitch = math.acos(max(-1, min(1, d[2] / length)))
    yaw = math.atan2(d[1], d[0])
    return cyl(r, length, mid, mat, verts, rot=(0, pitch, yaw))


def start():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    parts.clear()


def finish(name):
    bpy.ops.object.select_all(action="DESELECT")
    for o in parts:
        o.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    bpy.ops.object.join()
    obj = bpy.context.object
    obj.name = name
    for poly in obj.data.polygons:
        poly.use_smooth = False
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    tris = sum(len(p.vertices) - 2 for p in obj.data.polygons)
    path = os.path.join(OUT, name.lower() + ".glb")
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=True, export_yup=True,
                              export_apply=True)
    print(f"{name}: {len(obj.data.vertices)} verts, {tris} tris -> {path}")


def archer():
    """Hooded ranger in gold and green holding a drawn bow, quiver on the back."""
    start()
    gold = material("gold", srgb(0xFFC94D), 0.3, 0.45)
    green = material("green", srgb(0x3F7D4E))
    leather = material("leather", srgb(0x6B4A2B))
    skin = material("skin", srgb(0xE8B98F))
    dark = material("dark", srgb(0x2A2F3A))
    glow = material("glow", srgb(0xFFF1A8), 0, 0.3, emit=srgb(0xFFD34D))
    for s in (1, -1):
        cyl(0.065, 0.50, (0, s * 0.11, 0.27), leather, 6)                      # legs
        box((0.24, 0.13, 0.08), (0.04, s * 0.11, 0.04), dark)                  # boots
    cyl(0.24, 0.50, (0, 0, 0.74), green, 8, r2=0.17)                           # tunic
    cyl(0.25, 0.06, (0, 0, 0.55), leather, 8)                                  # belt
    box((0.04, 0.08, 0.08), (0.24, 0, 0.55), gold)                             # buckle
    cyl(0.26, 0.12, (0, 0, 1.00), gold, 8, r2=0.20)                            # shoulder cape
    ball(0.15, (0.02, 0, 1.17), skin, 1)                                       # head
    cyl(0.21, 0.34, (-0.03, 0, 1.25), green, 7, r2=0.02, rot=(0, -0.35, 0))    # pointed hood
    box((0.03, 0.16, 0.035), (0.155, 0, 1.18), dark)                           # eyes
    # bow: an arc in the x-z plane in front of the body, bent away from it
    pts = [(0.46 - 0.16 * math.cos(a), 0.0, 0.86 + 0.50 * math.sin(a))
           for a in [math.radians(d) for d in (-90, -60, -30, 0, 30, 60, 90)]]
    pts = [(0.62 - (p[0] - 0.30), p[1], p[2]) for p in pts]                     # bulge points forward
    for a, b in zip(pts, pts[1:]):
        rod(a, b, 0.022, leather)
    rod(pts[0], (0.22, 0, 0.86), 0.006, dark, 4)                               # string, drawn back
    rod((0.22, 0, 0.86), pts[-1], 0.006, dark, 4)
    rod((0.20, 0, 0.86), (0.74, 0, 0.86), 0.012, glow, 5)                      # the arrow
    cyl(0.035, 0.09, (0.76, 0, 0.86), glow, 4, r2=0.0, rot=(0, math.pi / 2, 0))  # arrow head
    rod((0.02, 0.24, 0.92), (0.44, 0.03, 0.86), 0.045, green, 6)               # bow arm
    ball(0.055, (0.45, 0.02, 0.86), skin, 1)
    rod((0.02, -0.24, 0.92), (0.22, -0.04, 0.88), 0.045, green, 6)             # draw arm
    ball(0.055, (0.22, -0.02, 0.87), skin, 1)
    cyl(0.07, 0.42, (-0.21, 0.06, 0.86), leather, 6, rot=(0.35, 0, 0))         # quiver
    for k in range(3):
        rod((-0.21, -0.02 + 0.03 * k, 1.03), (-0.21, -0.07 + 0.03 * k, 1.16), 0.012, glow, 4)
    finish("Archer")


def mage():
    """Robed wizard in blue with a long beard and a staff topped by a glowing crystal."""
    start()
    blue = material("blue", srgb(0x4E86E0))
    navy = material("navy", srgb(0x26386B))
    white = material("white", srgb(0xE9EDF5))
    skin = material("skin", srgb(0xE8B98F))
    wood = material("wood", srgb(0x6B4A2B))
    glow = material("glow", srgb(0xBFE0FF), 0, 0.2, emit=srgb(0x6AA8FF))
    cyl(0.34, 0.95, (0, 0, 0.475), blue, 8, r2=0.17)                           # long robe
    cyl(0.345, 0.07, (0, 0, 0.035), navy, 8)                                   # hem
    box((0.03, 0.10, 0.80), (0.235, 0, 0.50), navy, rot=(0, -0.18, 0))         # front stripe
    cyl(0.27, 0.14, (0, 0, 0.98), navy, 8, r2=0.21)                            # mantle
    ball(0.15, (0.02, 0, 1.17), skin, 1)                                       # head
    cyl(0.11, 0.34, (0.11, 0, 0.98), white, 6, r2=0.0, rot=(math.pi, 0, 0))    # beard, tip down
    box((0.03, 0.16, 0.035), (0.155, 0, 1.20), navy)                           # eyes
    cyl(0.30, 0.03, (0, 0, 1.28), navy, 10)                                    # hat brim
    cyl(0.17, 0.26, (0, 0, 1.42), blue, 8, r2=0.13)                            # flat-topped hat
    cyl(0.175, 0.05, (0, 0, 1.32), white, 8)                                   # hat band
    ball(0.05, (0, 0, 1.58), glow, 1)                                          # hat gem
    rod((0.30, 0.30, 0.0), (0.30, 0.30, 1.52), 0.025, wood, 6)                 # staff
    for a in range(3):                                                         # three prongs hold the crystal
        x, y = 0.30 + 0.07 * math.cos(a * 2.1), 0.30 + 0.07 * math.sin(a * 2.1)
        rod((0.30, 0.30, 1.50), (x, y, 1.66), 0.014, wood, 4)
    cyl(0.075, 0.12, (0.30, 0.30, 1.72), glow, 6, r2=0.0)                      # crystal: two cones
    cyl(0.075, 0.07, (0.30, 0.30, 1.625), glow, 6, r2=0.0, rot=(math.pi, 0, 0))
    rod((0.02, 0.25, 0.94), (0.29, 0.30, 0.86), 0.05, blue, 6)                 # staff arm
    ball(0.055, (0.30, 0.30, 0.86), skin, 1)
    rod((0.02, -0.25, 0.94), (0.30, -0.22, 1.02), 0.05, blue, 6)               # casting arm, raised
    ball(0.055, (0.32, -0.22, 1.03), skin, 1)
    ball(0.07, (0.40, -0.22, 1.12), glow, 1)                                   # spark over the hand
    finish("Mage")


def witch():
    """Witch in purple with a wide bent hat, holding a bubbling green flask."""
    start()
    purple = material("purple", srgb(0x8A4FD0))
    plum = material("plum", srgb(0x3D2460))
    skin = material("skin", srgb(0xCFE0B0))
    hair = material("hair", srgb(0xE56B3A))
    glass = material("glass", srgb(0xC8F5C0), 0, 0.2)
    glow = material("glow", srgb(0x9BFF7A), 0, 0.3, emit=srgb(0x5CFF4A))
    cyl(0.36, 0.80, (0, 0, 0.40), plum, 7, r2=0.15)                            # dress
    for k in range(7):                                                         # ragged hem
        a = k * 2 * math.pi / 7
        cyl(0.07, 0.16, (0.33 * math.cos(a), 0.33 * math.sin(a), 0.07), plum, 3, r2=0.0, rot=(math.pi, 0, a))
    cyl(0.20, 0.34, (0, 0, 0.88), purple, 7, r2=0.15)                          # bodice
    cyl(0.21, 0.05, (0, 0, 0.72), glow, 7)                                     # sash
    ball(0.15, (0.02, 0, 1.17), skin, 1)                                       # head
    box((0.03, 0.16, 0.035), (0.155, 0, 1.19), plum)                           # eyes
    cyl(0.03, 0.10, (0.19, 0, 1.13), skin, 4, r2=0.0, rot=(0, math.pi / 2, 0))  # pointed nose
    box((0.14, 0.34, 0.42), (-0.10, 0, 1.02), hair)                            # long hair
    cyl(0.40, 0.03, (0, 0, 1.28), plum, 10)                                    # wide brim
    cyl(0.18, 0.26, (-0.02, 0, 1.41), purple, 7, r2=0.09, rot=(0, -0.15, 0))   # hat, lower part
    cyl(0.09, 0.26, (-0.10, 0, 1.60), purple, 6, r2=0.0, rot=(0, -0.75, 0))    # bent tip
    cyl(0.185, 0.05, (-0.01, 0, 1.31), glow, 7)                                # hat band
    rod((0.02, 0.22, 0.98), (0.34, 0.16, 0.92), 0.045, purple, 6)              # flask arm
    ball(0.05, (0.35, 0.16, 0.92), skin, 1)
    ball(0.11, (0.40, 0.16, 1.05), glass, 1)                                   # round flask
    ball(0.085, (0.40, 0.16, 1.03), glow, 1)                                   # the poison inside
    cyl(0.035, 0.10, (0.40, 0.16, 1.18), glass, 6)                             # flask neck
    for k, (dx, dz, r) in enumerate([(0.0, 1.30, 0.035), (0.05, 1.40, 0.028), (-0.03, 1.48, 0.02)]):
        ball(r, (0.40 + dx, 0.16, dz), glow, 1)                                # bubbles
    rod((0.02, -0.22, 0.98), (0.20, -0.30, 0.78), 0.045, purple, 6)            # other arm, lowered
    ball(0.05, (0.21, -0.30, 0.77), skin, 1)
    finish("Witch")


archer()
mage()
witch()
