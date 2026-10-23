"""Builds the low-poly grass ground tile used by the web game and exports it as glTF.

Run with Blender (or the `bpy` Python module):
    blender --background --python tools/blender/grass_tile.py -- public/models/grass_tile.glb
The tile is 1 x 1 unit (the game scales it to one 100-unit grid cell): a flat
turf square with a slightly raised, bumpy top and a few tufts of grass blades.
Colors are vertex colors, so the whole tile is one mesh with one material and
the game can draw hundreds of copies in one call.
"""
import math
import random
import sys

import bpy
import bmesh
from mathutils import Vector

OUT = sys.argv[sys.argv.index("--") + 1] if "--" in sys.argv else "grass_tile.glb"
random.seed(4210)

bpy.ops.wm.read_factory_settings(use_empty=True)


def srgb(h):
    c = [((h >> s) & 255) / 255 for s in (16, 8, 0)]
    return tuple(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c)


SOIL = srgb(0x2A3F25)      # tile edge
TURF = srgb(0x3B5E33)      # tile top
TURF2 = srgb(0x436A39)
BLADE_DARK = srgb(0x3F6B2E)
BLADE_LIGHT = srgb(0x9BCB5E)

bm = bmesh.new()
colors = bm.loops.layers.float_color.new("Col")  # linear RGB


def paint(face, col):
    for loop in face.loops:
        loop[colors] = (*col, 1.0)


# ---------- turf square: a 4x4 grid top with small bumps, bevelled down to the soil ----------
N, half, inset, top = 4, 0.5, 0.035, 0.012
grid = []
for i in range(N + 1):
    row = []
    for j in range(N + 1):
        x = -half + inset + (1 - 2 * inset) * i / N
        y = -half + inset + (1 - 2 * inset) * j / N
        edge = i in (0, N) or j in (0, N)
        z = top + (0 if edge else random.uniform(-0.004, 0.006))
        row.append(bm.verts.new((x, y, z)))
    grid.append(row)
for i in range(N):
    for j in range(N):
        f = bm.faces.new((grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]))
        paint(f, random.choice((TURF, TURF2)))
# sloped sides from the top's rim down to the full-size square at z = 0
rim = ([grid[i][0] for i in range(N)] + [grid[N][j] for j in range(N)]
       + [grid[i][N] for i in range(N, 0, -1)] + [grid[0][j] for j in range(N, 0, -1)])
base = []
for v in rim:
    x, y = v.co.x, v.co.y
    sx = half if abs(x) > half - inset - 1e-6 else x
    sy = half if abs(y) > half - inset - 1e-6 else y
    sx = math.copysign(half, x) if abs(x) >= half - inset - 1e-6 else sx
    sy = math.copysign(half, y) if abs(y) >= half - inset - 1e-6 else sy
    base.append(bm.verts.new((sx, sy, 0.0)))
for k in range(len(rim)):
    a, b = rim[k], rim[(k + 1) % len(rim)]
    f = bm.faces.new((base[k], base[(k + 1) % len(rim)], b, a))
    paint(f, SOIL)


# ---------- grass tufts: 3-5 bent, tapered blades each ----------
def blade(cx, cy, angle, height, lean, width):
    """One blade: a thin 2-segment strip that bends over, darker at the root."""
    d = Vector((math.cos(angle), math.sin(angle), 0))      # lean direction
    side = Vector((-d.y, d.x, 0)) * width / 2
    root = Vector((cx, cy, top))
    mid = root + Vector((0, 0, height * 0.55)) + d * lean * 0.35
    tip = root + Vector((0, 0, height)) + d * lean
    v = [bm.verts.new(root - side), bm.verts.new(root + side),
         bm.verts.new(mid + side * 0.6), bm.verts.new(mid - side * 0.6), bm.verts.new(tip)]
    f1 = bm.faces.new((v[0], v[1], v[2], v[3]))
    f2 = bm.faces.new((v[3], v[2], v[4]))
    for loop in f1.loops:
        t = (loop.vert.co.z - top) / height
        c = [a + (b - a) * t for a, b in zip(BLADE_DARK, BLADE_LIGHT)]
        loop[colors] = (*c, 1.0)
    for loop in f2.loops:
        t = (loop.vert.co.z - top) / height
        c = [a + (b - a) * t for a, b in zip(BLADE_DARK, BLADE_LIGHT)]
        loop[colors] = (*c, 1.0)


tufts = 0
spots = [(-0.28, -0.22), (0.2, -0.3), (0.05, 0.12), (-0.3, 0.3), (0.32, 0.25)]
for cx, cy in spots:
    cx += random.uniform(-0.06, 0.06)
    cy += random.uniform(-0.06, 0.06)
    for _ in range(random.randint(3, 5)):
        blade(cx + random.uniform(-0.03, 0.03), cy + random.uniform(-0.03, 0.03),
              random.uniform(0, 2 * math.pi), random.uniform(0.14, 0.24),
              random.uniform(0.03, 0.08), random.uniform(0.03, 0.045))
    tufts += 1

me = bpy.data.meshes.new("GrassTile")
bm.to_mesh(me)
bm.free()
me.color_attributes.active_color = me.color_attributes["Col"]
me.color_attributes.render_color_index = me.color_attributes.active_color_index
for poly in me.polygons:
    poly.use_smooth = False
obj = bpy.data.objects.new("GrassTile", me)
bpy.context.collection.objects.link(obj)
mat = bpy.data.materials.new("grass")
mat.use_nodes = True
mat.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.9
mat.use_backface_culling = False          # blades are single-sided strips
me.materials.append(mat)
bpy.context.view_layer.objects.active = obj
obj.select_set(True)

tris = sum(len(p.vertices) - 2 for p in me.polygons)
print(f"grass tile: {len(me.vertices)} verts, {tris} tris, {tufts} tufts")
bpy.ops.export_scene.gltf(filepath=OUT, export_format="GLB", use_selection=True, export_yup=True,
                          export_apply=True, export_vertex_color="ACTIVE",
                          export_all_vertex_colors=False)
print("saved", OUT)
