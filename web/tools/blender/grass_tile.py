"""Builds the low-poly grass ground tile used by the web game and exports it as glTF.

Run with Blender (or the `bpy` Python module):
    blender --background --python tools/blender/grass_tile.py -- public/models/grass_tile.glb
The tile is 1 x 1 unit (the game scales it to one 100-unit grid cell): a flat
square of turf whose edges match any neighbour (so the ground looks seamless,
like a MOBA's map) and a few tufts of grass blades.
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


TURF = srgb(0x3B5E33)      # ground colour at the tile's edges (so neighbours join seamlessly)
TURF_LIGHT = srgb(0x456C3A)
TURF_DARK = srgb(0x34552E)
BLADE_DARK = srgb(0x3F6B2E)
BLADE_LIGHT = srgb(0x9BCB5E)

bm = bmesh.new()
colors = bm.loops.layers.float_color.new("Col")  # linear RGB


# ---------- turf: a flat 6x6 grid filling the whole tile ----------
# Edge vertices all have the same height and colour, so tiles placed side by side (in any
# rotation) meet without a visible seam, like one continuous field; the inside gets
# soft colour blotches so the ground doesn't look flat-painted.
N, half, top = 6, 0.5, 0.0
grid, vcol = [], {}
for i in range(N + 1):
    row = []
    for j in range(N + 1):
        v = bm.verts.new((-half + i / N, -half + j / N, top))
        edge = i in (0, N) or j in (0, N)
        t = 0.0 if edge else random.uniform(-1, 1)
        vcol[v] = [a + (b - a) * t if t > 0 else a + (a - c) * t
                   for a, b, c in zip(TURF, TURF_LIGHT, TURF_DARK)]
        row.append(v)
    grid.append(row)
for i in range(N):
    for j in range(N):
        f = bm.faces.new((grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]))
        for loop in f.loops:
            loop[colors] = (*vcol[loop.vert], 1.0)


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
# tufts scattered over the tile (kept away from the edges so no blade crosses into the next tile)
for _ in range(7):
    cx, cy = random.uniform(-0.38, 0.38), random.uniform(-0.38, 0.38)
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
