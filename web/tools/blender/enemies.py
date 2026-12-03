"""Builds the three low-poly enemy robots and exports each as glTF.

Run with Blender (or the `bpy` Python module):
    blender --background --python tools/blender/enemies.py -- public/models
This writes laser_bot.glb, mortar_bot.glb and plasma_bot.glb. Each model faces +X, stands on z = 0
and is about 1.5 units tall; the game scales it. All shapes are original. The player's robot
(robot.py) is white and orange; the enemies are gray steel with one color each, matching
the color of their attack.
"""
import math
import os
import sys

import bpy

OUT = sys.argv[sys.argv.index("--") + 1] if "--" in sys.argv else "."
parts = []
# Moving parts (legs, wheels, arms) are exported as their own named objects, each with its
# origin at its joint, so the game can swing or spin them: {name: (pivot, [objects])}
moving = {}
current = None   # name of the moving part being built, or None for the body


def part(name, pivot):
    """Start a moving part: the shapes added until body() belong to it and turn around `pivot`."""
    global current
    current = name
    moving[name] = (pivot, [])


def body():
    global current
    current = None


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
    (moving[current][1] if current else parts).append(obj)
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
    global current
    bpy.ops.wm.read_factory_settings(use_empty=True)
    parts.clear()
    moving.clear()
    current = None


def join(objs, name, pivot=None):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    bpy.ops.object.join()
    obj = bpy.context.object
    obj.name = name
    for poly in obj.data.polygons:
        poly.use_smooth = False
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    if pivot:   # the part turns around its joint
        bpy.context.scene.cursor.location = pivot
        bpy.ops.object.origin_set(type="ORIGIN_CURSOR")
    return obj


def finish(name):
    objs = [join(parts, name)] + [join(o, n, pv) for n, (pv, o) in moving.items()]
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    tris = sum(len(p.vertices) - 2 for o in objs for p in o.data.polygons)
    path = os.path.join(OUT, name.lower().replace(" ", "_") + ".glb")
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=True, export_yup=True,
                              export_apply=True)
    print(f"{name}: {len(objs)} objects ({', '.join(moving) or 'no moving parts'}), {tris} tris -> {path}")


def steel():
    return (material("steel", srgb(0x9AA7AC), 0.1, 0.45), material("dark", srgb(0x4A5459), 0.1, 0.55),
            material("lens", srgb(0xFFFFFF), 0.0, 0.2, emit=srgb(0xFF4040)))


def laser_bot():
    """Walker: two backward-bent legs, a round body and a long gold laser barrel."""
    start()
    body_m, dark, lens = steel()
    gold = material("gold", srgb(0xF2B632), 0.1, 0.4)
    glow = material("glow", srgb(0xFFF1A8), 0.0, 0.3, emit=srgb(0xFFD34D))
    for s in (1, -1):                                                          # two walker legs
        hip, knee, ankle = (0, s * 0.17, 0.66), (-0.16, s * 0.22, 0.38), (0.02, s * 0.22, 0.10)
        part("leg_l" if s > 0 else "leg_r", hip)
        ball(0.08, hip, dark, 1)                                               # hip joint
        rod(hip, knee, 0.05, body_m, 6)                                        # thigh
        ball(0.065, knee, gold, 1)                                             # knee
        rod(knee, ankle, 0.04, dark, 6)                                        # shin
        box((0.30, 0.13, 0.06), (0.06, s * 0.22, 0.04), dark)                  # foot
        box((0.10, 0.14, 0.03), (0.19, s * 0.22, 0.075), gold)                 # toe cap
    body()
    cyl(0.12, 0.12, (0, 0, 0.64), dark, 8)                                     # hip joint
    ball(0.30, (0, 0, 0.92), body_m, 2, scale=(1.0, 1.0, 0.85))                # round body
    cyl(0.31, 0.06, (0, 0, 0.92), gold, 16)                                    # gold band
    cyl(0.08, 0.10, (0.27, 0, 1.02), dark, 8, rot=(0, math.pi / 2, 0))         # eye socket
    cyl(0.055, 0.03, (0.33, 0, 1.02), lens, 8, rot=(0, math.pi / 2, 0))        # red eye
    cyl(0.07, 0.62, (0.48, 0, 0.86), gold, 8, rot=(0, math.pi / 2, 0))         # barrel
    for x in (0.30, 0.46, 0.62):
        cyl(0.09, 0.03, (x, 0, 0.86), dark, 8, rot=(0, math.pi / 2, 0))        # cooling rings
    cyl(0.05, 0.03, (0.80, 0, 0.86), glow, 8, rot=(0, math.pi / 2, 0))         # muzzle glow
    cyl(0.015, 0.25, (-0.10, 0, 1.30), dark, 5)                                # antenna
    ball(0.035, (-0.10, 0, 1.43), gold, 1)
    finish("Laser bot")


def mortar_bot():
    """Squat tracked bot with a wide mortar tube angled up and a blue power cell."""
    start()
    body_m, dark, lens = steel()
    blue = material("blue", srgb(0x4F8FF0), 0.1, 0.4)
    glow = material("glow", srgb(0xBFE0FF), 0.0, 0.2, emit=srgb(0x6AA8FF))
    for s in (1, -1):                                                          # two tracks
        box((0.70, 0.16, 0.20), (0, s * 0.30, 0.12), dark)
        for j, x in enumerate((-0.25, 0, 0.25)):
            part(f"wheel_{'l' if s > 0 else 'r'}{j}", (x, s * 0.30, 0.12))
            cyl(0.075, 0.18, (x, s * 0.30, 0.12), body_m, 8, rot=(math.pi / 2, 0, 0))
            box((0.10, 0.19, 0.025), (x, s * 0.30, 0.12), dark)               # hub bar, shows the spin
            body()
    box((0.62, 0.48, 0.30), (0, 0, 0.38), body_m)                              # hull
    box((0.64, 0.50, 0.05), (0, 0, 0.54), blue)                                # blue deck plate
    box((0.04, 0.30, 0.10), (0.32, 0, 0.40), dark)                             # front visor
    for s in (1, -1):
        cyl(0.035, 0.02, (0.345, s * 0.08, 0.40), lens, 8, rot=(0, math.pi / 2, 0))  # two red eyes
    cyl(0.16, 0.14, (-0.02, 0, 0.62), dark, 10)                                # turret ring
    tube = (0.12, 0, 0.92)                                                     # mortar tube, angled forward-up
    cyl(0.13, 0.56, tube, blue, 10, rot=(0, 0.55, 0))
    cyl(0.15, 0.06, (0.24, 0, 1.15), dark, 10, rot=(0, 0.55, 0))               # muzzle lip
    cyl(0.09, 0.02, (0.255, 0, 1.18), glow, 10, rot=(0, 0.55, 0))              # glow inside the muzzle
    box((0.18, 0.22, 0.26), (-0.26, 0, 0.72), dark)                            # power cell on the back
    box((0.02, 0.14, 0.16), (-0.36, 0, 0.72), glow)
    finish("Mortar bot")


def plasma_bot():
    """Hovering drone: an egg-shaped body over a glowing ring, a purple plasma tank and a nozzle."""
    start()
    body_m, dark, lens = steel()
    purple = material("purple", srgb(0x9A5CF0), 0.1, 0.4)
    glow = material("glow", srgb(0xE2CCFF), 0.0, 0.2, emit=srgb(0xB06CFF))
    cyl(0.20, 0.04, (0, 0, 0.06), glow, 16)                                    # hover glow on the ground
    cyl(0.30, 0.08, (0, 0, 0.36), dark, 16)                                    # hover ring
    cyl(0.22, 0.04, (0, 0, 0.31), glow, 16)                                    # thruster glow
    ball(0.34, (0, 0, 0.72), body_m, 2, scale=(1.0, 1.0, 1.1))                 # egg body
    cyl(0.345, 0.07, (0, 0, 0.70), purple, 16)                                 # purple band
    box((0.10, 0.36, 0.12), (0.29, 0, 0.86), dark)                             # visor
    cyl(0.05, 0.03, (0.345, 0, 0.86), lens, 8, rot=(0, math.pi / 2, 0))        # one red eye
    ball(0.17, (-0.30, 0, 0.98), glow, 1, scale=(0.8, 0.8, 1.2))               # plasma tank (glass)
    cyl(0.13, 0.05, (-0.30, 0, 1.18), dark, 8)                                 # tank cap
    cyl(0.13, 0.05, (-0.30, 0, 0.78), dark, 8)                                 # tank base
    for s in (1, -1):                                                          # arm with a nozzle
        part("arm_l" if s > 0 else "arm_r", (0.05, s * 0.30, 0.74))
        rod((0.05, s * 0.30, 0.74), (0.32, s * 0.40, 0.56), 0.04, dark, 6)
        cyl(0.06, 0.14, (0.38, s * 0.40, 0.54), purple, 8, rot=(0, math.pi / 2, 0), r2=0.035)
        cyl(0.03, 0.02, (0.455, s * 0.40, 0.54), glow, 8, rot=(0, math.pi / 2, 0))
        body()
    cyl(0.012, 0.20, (0, 0, 1.15), dark, 5)                                    # antenna
    ball(0.035, (0, 0, 1.26), purple, 1)
    finish("Plasma bot")


laser_bot()
mortar_bot()
plasma_bot()
