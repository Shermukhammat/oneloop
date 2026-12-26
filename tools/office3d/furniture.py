"""The office's furniture, built from soft-edged boxes, turned shapes and swept tubes.

Every piece stands at its own origin on the floor and faces -Y, like the people. The colour's alpha
says who paints it: 1 keeps the colour given here, 0.5 is for the person at that desk and 0.25 for the
office, so the page multiplies those two with a colour of its own.
"""

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector
from mathutils.bvhtree import BVHTree

OAK, OAK_DARK, WALNUT = "#e0bf94", "#c79f70", "#7d5539"
WHITE, CREAM, STONE = "#f6f4ef", "#ece6da", "#cfc8bc"
COAL, STEEL, SILVER = "#2c2f36", "#6d737d", "#b9bec6"
SAGE, LEAF, LEAF_DARK, CLAY = "#9ab59d", "#5f9b63", "#3f7a4c", "#d18a66"
BRASS, SOIL, CORK = "#cda45a", "#4a382c", "#d9b483"
SAND, NIGHT, FELT = "#e5dccb", "#20242c", "#8d97a6"
YELLOW, ORANGE, RED, BLUE = "#f2c14b", "#e98a3a", "#d8574f", "#4f7fc4"

OWN, OFFICE = 0.5, 0.25  # alpha marks
TAU = 2 * np.pi


def linear(color):
    c = np.array([int(color[i : i + 2], 16) / 255 for i in (1, 3, 5)])
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


class Piece:
    """One object of the kit while it is being put together."""

    def __init__(self, name, ground=True):
        self.name, self.parts, self.ground = name, [], ground

    def _add(self, me, color, mark=1.0, at=(0, 0, 0), rot=(0, 0, 0), bevel=0.0, seg=2, smooth=True, angle=30):
        ob = bpy.data.objects.new(self.name, me)
        bpy.context.scene.collection.objects.link(ob)
        if bevel > 0:
            m = ob.modifiers.new("b", "BEVEL")
            m.width, m.segments, m.limit_method, m.angle_limit = bevel, seg, "ANGLE", np.radians(angle)
            m.harden_normals = True
        me.shade_smooth() if smooth else me.shade_flat()
        dg = bpy.context.evaluated_depsgraph_get()
        done = bpy.data.meshes.new_from_object(ob.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
        bpy.data.objects.remove(ob)
        done.transform(Matrix.Translation(Vector(at)) @ Euler(rot).to_matrix().to_4x4())
        self.parts.append((done, np.ones(3) if mark < 1 else linear(color), mark))
        return self

    def box(self, size, at, color, r=0.010, rot=(0, 0, 0), seg=2, mark=1.0, top=None):
        """at is the middle of the box; top scales its upper face."""
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1)
        for v in bm.verts:
            k = np.array(top) if top is not None and v.co.z > 0 else np.ones(2)
            v.co = Vector((v.co.x * size[0] * k[0], v.co.y * size[1] * k[1], v.co.z * size[2]))
        me = bpy.data.meshes.new("box")
        bm.to_mesh(me)
        bm.free()
        return self._add(me, color, mark, at, rot, min(r, min(size) * 0.49), seg, r > 0)

    def slab(self, w, d, h, at, color, corner=0.06, r=0.006, mark=1.0, rot=(0, 0, 0), n=6):
        """A flat board with round corners."""
        pts = []
        for cx, cy, a0 in ((1, 1, 0), (-1, 1, 1), (-1, -1, 2), (1, -1, 3)):
            for i in range(n + 1):
                a = (a0 + i / n) * np.pi / 2
                pts.append((cx * (w / 2 - corner) + corner * np.cos(a), cy * (d / 2 - corner) + corner * np.sin(a)))
        return self.prism(pts, h, at, color, r, mark, rot)

    def prism(self, pts, h, at, color, r=0.004, mark=1.0, rot=(0, 0, 0)):
        bm = bmesh.new()
        low = [bm.verts.new((x, y, -h / 2)) for x, y in pts]
        high = [bm.verts.new((x, y, h / 2)) for x, y in pts]
        bm.faces.new(low[::-1])
        bm.faces.new(high)
        for i in range(len(pts)):
            j = (i + 1) % len(pts)
            bm.faces.new((low[i], low[j], high[j], high[i]))
        me = bpy.data.meshes.new("prism")
        bm.to_mesh(me)
        bm.free()
        return self._add(me, color, mark, at, rot, r, 2, True, 40)

    def lathe(self, profile, at, color, n=24, rot=(0, 0, 0), mark=1.0, sharp=35):
        """A shape turned around Z from (radius, height) points, bottom to top."""
        bm = bmesh.new()
        rings = []
        for rad, z in profile:
            if rad < 1e-5:
                rings.append([bm.verts.new((0, 0, z))])
            else:
                rings.append([bm.verts.new((rad * np.cos(TAU * i / n), rad * np.sin(TAU * i / n), z)) for i in range(n)])
        for a, b in zip(rings, rings[1:]):
            for i in range(n):
                j = (i + 1) % n
                if len(a) == 1 and len(b) == 1:
                    continue
                if len(a) == 1:
                    bm.faces.new((a[0], b[j], b[i]))
                elif len(b) == 1:
                    bm.faces.new((a[i], a[j], b[0]))
                else:
                    bm.faces.new((a[i], a[j], b[j], b[i]))
        for e in bm.edges:
            e.smooth = not (e.is_manifold and e.calc_face_angle(0) > np.radians(sharp))
        me = bpy.data.meshes.new("lathe")
        bm.to_mesh(me)
        bm.free()
        return self._add(me, color, mark, at, rot)

    def rod(self, r, h, at, color, r2=None, n=16, rot=(0, 0, 0), mark=1.0, soft=0.004):
        """A cylinder standing on `at`."""
        r2 = r if r2 is None else r2
        s = min(soft, h * 0.4, r * 0.4)
        return self.lathe([(0, 0), (r - s, 0), (r, s), (r2, h - s), (r2 - s, h), (0, h)], at, color, n, rot, mark)

    def tube(self, points, r, color, n=8, mark=1.0, radii=None):
        """A round bar along points."""
        pts = [np.asarray(p, float) for p in points]
        bm = bmesh.new()
        rings = []
        up = np.array([0.0, 0, 1])
        for i, p in enumerate(pts):
            d = pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]
            d /= np.linalg.norm(d)
            side = np.cross(d, up if abs(d @ up) < 0.95 else np.array([1.0, 0, 0]))
            side /= np.linalg.norm(side)
            other = np.cross(side, d)
            rad = radii[i] if radii else r
            rings.append([bm.verts.new(p + rad * (np.cos(TAU * k / n) * side + np.sin(TAU * k / n) * other)) for k in range(n)])
        for a, b in zip(rings, rings[1:]):
            for k in range(n):
                j = (k + 1) % n
                bm.faces.new((a[j], a[k], b[k], b[j]))
        bm.faces.new(rings[0])
        bm.faces.new(rings[-1][::-1])
        for e in bm.edges:
            e.smooth = not (e.is_manifold and e.calc_face_angle(0) > np.radians(50))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        me = bpy.data.meshes.new("tube")
        bm.to_mesh(me)
        bm.free()
        return self._add(me, color, mark)

    def leaf(self, base, tip, width, color, bend=0.25, fold=0.18, n=5):
        """A pointed leaf seen from both sides."""
        base, tip = np.asarray(base, float), np.asarray(tip, float)
        along = tip - base
        length = np.linalg.norm(along)
        d = along / length
        side = np.cross(d, [0, 0, 1.0])
        side = side / np.linalg.norm(side) if np.linalg.norm(side) > 1e-3 else np.array([1.0, 0, 0])
        up = np.cross(side, d)
        bm = bmesh.new()
        rows = []
        for i in range(n + 1):
            t = i / n
            w = width * np.sin(np.pi * min(1.0, 0.06 + 0.94 * t) ** 0.72) if t < 1 else 0.0
            c = base + along * t + up * (bend * length * np.sin(np.pi * t * 0.5) ** 2 * -1 + bend * length * t * 0.55)
            rows.append([bm.verts.new(c + s * side * w / 2 + up * abs(s) * w * fold) for s in ((-1, 0, 1) if t < 1 else (0,))])
        for a, b in zip(rows, rows[1:]):
            if len(b) == 3:
                bm.faces.new((a[0], a[1], b[1], b[0]))
                bm.faces.new((a[1], a[2], b[2], b[1]))
            else:
                bm.faces.new((a[0], a[1], b[0]))
                bm.faces.new((a[1], a[2], b[0]))
        back = bmesh.ops.duplicate(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:])
        bmesh.ops.reverse_faces(bm, faces=[g for g in back["geom"] if isinstance(g, bmesh.types.BMFace)])
        me = bpy.data.meshes.new("leaf")
        bm.to_mesh(me)
        bm.free()
        return self._add(me, color)

    def screen(self, w, h, at, rot=(0, 0, 0)):
        """The lit face of a display: a separate object with texture coordinates."""
        me = bpy.data.meshes.new(self.name + "_screen")
        me.from_pydata([(-w / 2, 0, -h / 2), (w / 2, 0, -h / 2), (w / 2, 0, h / 2), (-w / 2, 0, h / 2)], [], [(0, 1, 2, 3)])
        uv = me.uv_layers.new(name="UVMap")
        for i, c in enumerate(((0, 0), (1, 0), (1, 1), (0, 1))):
            uv.data[i].uv = c
        me.transform(Matrix.Translation(Vector(at)) @ Euler(rot).to_matrix().to_4x4())
        ob = bpy.data.objects.new(self.name + "_screen", me)
        bpy.context.scene.collection.objects.link(ob)
        return self

    def finish(self, rays=64, reach=0.45, cell=0.22):
        """Joins the parts and paints how much light reaches every corner."""
        bm = bmesh.new()
        base = bm.loops.layers.float_color.new("Color")
        normals = []
        for me, color, mark in self.parts:
            start = len(bm.faces)
            me.calc_loop_triangles()
            corner = np.empty(len(me.loops) * 3)
            me.corner_normals.foreach_get("vector", corner)
            part = bmesh.new()
            part.from_mesh(me)
            layer = part.loops.layers.float_color.new("Color")
            keep = part.loops.layers.float_vector.new("n")
            k = 0
            for face in part.faces:
                for loop in face.loops:
                    loop[layer] = (*color, mark)
                    loop[keep] = corner[k * 3 : k * 3 + 3].tolist()
                    k += 1
            long = [e for e in part.edges if e.calc_length() > cell * 1.6]
            for _ in range(4):
                if not long:
                    break
                bmesh.ops.subdivide_edges(part, edges=long, cuts=1, use_grid_fill=True)
                long = [e for e in part.edges if e.calc_length() > cell * 1.6]
            bmesh.ops.triangulate(part, faces=part.faces)
            tmp = bpy.data.meshes.new("tmp")
            part.to_mesh(tmp)
            part.free()
            bm.from_mesh(tmp)
            bpy.data.meshes.remove(tmp)
        me = bpy.data.meshes.new(self.name)
        bm.to_mesh(me)
        tree = BVHTree.FromBMesh(bm)
        bm.free()
        nrm = np.empty(len(me.loops) * 3, np.float32)
        me.attributes["n"].data.foreach_get("vector", nrm)
        nrm = nrm.reshape(-1, 3)
        nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-6)
        rng = np.random.default_rng(7)
        u, v = rng.random(rays), rng.random(rays)
        local = np.stack([np.sqrt(u) * np.cos(TAU * v), np.sqrt(u) * np.sin(TAU * v), np.sqrt(1 - u)], 1)
        rgba = np.empty(len(me.loops) * 4, np.float32)
        me.attributes["Color"].data.foreach_get("color", rgba)
        rgba = rgba.reshape(-1, 4)
        cache = {}
        for poly in me.polygons:
            middle = np.array(poly.center)
            for i in poly.loop_indices:
                p = np.array(me.vertices[me.loops[i].vertex_index].co)
                n = nrm[i]
                key = (*np.round(p, 3), *np.round(n, 1))
                if key not in cache:
                    t = np.cross(n, [0, 0, 1.0] if abs(n[2]) < 0.9 else [1.0, 0, 0])
                    t /= np.linalg.norm(t)
                    b = np.cross(n, t)
                    o = p + n * 0.004 + (middle - p) * 0.04
                    dark = 0.0
                    for q in local:
                        d = q[0] * t + q[1] * b + q[2] * n
                        hit = tree.ray_cast(Vector(o), Vector(d), reach)[3]
                        if hit is None and self.ground and d[2] < -1e-3:
                            to_floor = -o[2] / d[2]
                            hit = to_floor if 0 < to_floor < reach else None
                        if hit is not None:
                            dark += 1 - hit / reach * 0.6
                    cache[key] = 1 - dark / rays
                rgba[i, :3] *= 0.36 + 0.64 * cache[key]
        me.attributes["Color"].data.foreach_set("color", rgba.ravel())
        me.shade_smooth()
        me.normals_split_custom_set([Vector(n) for n in nrm.tolist()])
        me.attributes.remove(me.attributes["n"])
        ob = bpy.data.objects.new(self.name, me)
        bpy.context.scene.collection.objects.link(ob)
        return ob


# ---- at the desks ----


def desk():
    p = Piece("desk")
    p.slab(1.34, 0.64, 0.026, (0, -0.54, 0.587), OAK, 0.05, 0.007)
    for s in (-1, 1):
        x = s * 0.59
        p.box((0.045, 0.52, 0.022), (x, -0.54, 0.563), WHITE, 0.006)
        p.box((0.042, 0.042, 0.545), (x, -0.335, 0.285), WHITE, 0.008, (0.05, 0, 0))
        p.box((0.042, 0.042, 0.545), (x, -0.745, 0.285), WHITE, 0.008, (-0.05, 0, 0))
        p.box((0.042, 0.50, 0.026), (x, -0.54, 0.030), WHITE, 0.008)
    p.box((1.14, 0.030, 0.050), (0, -0.66, 0.545), WHITE, 0.006)
    p.box((0.62, 0.11, 0.045), (0, -0.70, 0.545), STONE, 0.010)
    return p.finish()


def divider():
    """The felt screen between two desks that face each other."""
    p = Piece("divider", False)
    p.slab(1.22, 0.30, 0.024, (0, -0.86, 0.735), FELT, 0.05, 0.008, OWN, (np.pi / 2, 0, 0))
    for s in (-1, 1):
        p.box((0.03, 0.05, 0.05), (s * 0.45, -0.86, 0.595), SILVER, 0.006)
    return p.finish()


def pm_desk():
    """The lead's desk: wider, with drawers and a wooden front."""
    p = Piece("pm_desk")
    p.slab(1.66, 0.72, 0.030, (0, -0.56, 0.587), WALNUT, 0.06, 0.008)
    p.box((0.40, 0.56, 0.50), (0.56, -0.55, 0.310), WHITE, 0.014)
    for i, z in enumerate((0.460, 0.320, 0.155)):
        h = 0.125 if i < 2 else 0.185
        p.box((0.360, 0.016, h), (0.56, -0.270, z), CREAM, 0.006)
        p.box((0.110, 0.014, 0.012), (0.56, -0.256, z + h * 0.30), BRASS, 0.004)
    for y in (-0.30, -0.82):
        p.box((0.044, 0.044, 0.56), (-0.76, y, 0.285), COAL, 0.008)
    p.box((0.044, 0.52, 0.030), (-0.76, -0.56, 0.030), COAL, 0.008)
    for i in range(16):
        p.box((0.058, 0.018, 0.40), (-0.705 + i * 0.0705, -0.870, 0.350), WALNUT if i % 2 else "#8b6144", 0.005)
    return p.finish()


def chair():
    p = Piece("chair")
    for i in range(5):
        a = TAU * i / 5 + 0.3
        c, s = np.cos(a), np.sin(a)
        p.tube([(0.02 * c, 0.02 * s, 0.074), (0.13 * c, 0.13 * s, 0.066), (0.215 * c, 0.215 * s, 0.052)], 0.015, COAL, 8, radii=[0.022, 0.016, 0.012])
        p.lathe([(0, -0.013), (0.022, -0.013), (0.026, -0.008), (0.026, 0.008), (0.022, 0.013), (0, 0.013)], (0.218 * c, 0.218 * s, 0.026), COAL, 12, (np.pi / 2, 0, a))
    p.rod(0.022, 0.20, (0, 0, 0.07), STEEL, n=14)
    p.box((0.20, 0.20, 0.024), (0, 0.01, 0.283), COAL, 0.010)
    p.slab(0.42, 0.41, 0.060, (0, 0.005, 0.322), FELT, 0.11, 0.024, OWN)
    p.tube([(0, 0.16, 0.285), (0, 0.235, 0.31), (0, 0.245, 0.42), (0, 0.225, 0.52)], 0.016, COAL)
    p.slab(0.385, 0.36, 0.045, (0, 0.205, 0.625), FELT, 0.12, 0.018, OWN, (np.pi / 2 - 0.10, 0, 0))
    return p.finish()


def monitor():
    p = Piece("monitor", False)
    z0 = 0.600
    p.slab(0.20, 0.15, 0.010, (0, -0.720, z0 + 0.005), COAL, 0.04, 0.003)
    p.tube([(0, -0.735, z0 + 0.008), (0, -0.745, z0 + 0.12), (0, -0.725, z0 + 0.26)], 0.013, COAL)
    p.slab(0.600, 0.350, 0.016, (0, -0.700, z0 + 0.315), COAL, 0.016, 0.004, rot=(np.pi / 2 + 0.06, 0, 0))
    p.box((0.24, 0.020, 0.16), (0, -0.718, z0 + 0.300), COAL, 0.010, (0.06, 0, 0))
    p.screen(0.578, 0.326, (0, -0.6905, z0 + 0.316), (-0.06, 0, np.pi))
    return p.finish()


def monitor_light():
    """A strip on the back of a monitor that shows its owner's state."""
    p = Piece("monitor_light", False)
    p.box((0.30, 0.008, 0.012), (0, -0.7175, 0.795), WHITE, 0.003, (0.06, 0, 0), mark=OWN)
    return p.finish()


def keyboard():
    p = Piece("keyboard", False)
    z = 0.600
    p.slab(0.355, 0.118, 0.012, (0, -0.335, z + 0.006), WHITE, 0.014, 0.004)
    for r in range(4):
        n = 13
        for i in range(n):
            if r == 3 and 3 <= i <= 8:
                if i == 3:
                    p.box((0.146, 0.021, 0.007), (0.0, -0.335 + 0.040 - r * 0.0265, z + 0.0145), STONE, 0, top=(0.97, 0.82))
                continue
            p.box((0.0225, 0.021, 0.007), ((i - 6) * 0.0262, -0.335 + 0.040 - r * 0.0265, z + 0.0145), CREAM if (r, i) != (0, 0) else ORANGE, 0, top=(0.82, 0.82))
    return p.finish(rays=16)


def mouse():
    p = Piece("mouse", False)
    p.slab(0.190, 0.165, 0.004, (-0.265, -0.335, 0.602), FELT, 0.016, 0.0015, OWN)
    p.lathe([(0, 0.0), (0.027, 0.0), (0.030, 0.006), (0.026, 0.017), (0.014, 0.023), (0, 0.024)], (0, 0, 0), WHITE, 14)
    me, color, mark = p.parts.pop()
    me.transform(Matrix.Translation((-0.250, -0.330, 0.604)) @ Matrix.Diagonal((0.86, 1.42, 1, 1)))
    p.parts.append((me, color, mark))
    return p.finish()


def lamp():
    p = Piece("desk_lamp", False)
    x, y, z = 0.545, -0.735, 0.600
    p.rod(0.052, 0.012, (x, y, z), COAL)
    p.tube([(x, y, z + 0.01), (x + 0.02, y + 0.005, z + 0.20), (x - 0.055, y + 0.05, z + 0.36)], 0.0065, COAL)
    p.tube([(x - 0.055, y + 0.05, z + 0.36), (x - 0.135, y + 0.115, z + 0.335)], 0.0065, COAL)
    p.lathe([(0.014, 0.042), (0.024, 0.040), (0.058, 0.0), (0.054, 0.0), (0.020, 0.034), (0, 0.034)], (x - 0.150, y + 0.128, z + 0.285), BRASS, 18, (0.25, 0.22, 0))
    return p.finish()


def desk_plant():
    p = Piece("desk_plant", False)
    at = np.array([-0.545, -0.725, 0.600])
    p.lathe([(0, 0), (0.040, 0), (0.048, 0.010), (0.054, 0.070), (0.050, 0.074), (0.046, 0.066), (0, 0.064)], at, WHITE, 18)
    p.rod(0.045, 0.004, at + (0, 0, 0.062), SOIL, n=14)
    rng = np.random.default_rng(3)
    for i in range(13):
        a = TAU * i / 13 * 2.4
        up = 0.10 + 0.07 * rng.random()
        out = 0.045 + 0.05 * rng.random()
        p.leaf(at + (0.008 * np.cos(a), 0.008 * np.sin(a), 0.062), at + (out * np.cos(a), out * np.sin(a), 0.062 + up), 0.034, LEAF if i % 3 else LEAF_DARK, 0.3)
    return p.finish(rays=32)


def desk_mug():
    p = Piece("desk_mug", False)
    at = np.array([0.335, -0.420, 0.600])
    p.lathe([(0, 0), (0.026, 0), (0.031, 0.004), (0.032, 0.064), (0.0295, 0.066), (0.0275, 0.062), (0.027, 0.050), (0, 0.050)], at, WHITE, 18, mark=OWN)
    p.rod(0.0268, 0.002, at + (0, 0, 0.050), "#5b3a26", n=16)
    p.tube([at + (0.030, 0, 0.052), at + (0.050, 0, 0.048), at + (0.052, 0, 0.026), at + (0.031, 0, 0.016)], 0.0048, WHITE, 8, OWN)
    return p.finish(rays=32)


def books():
    p = Piece("desk_books", False)
    x, y, z = -0.52, -0.55, 0.600
    for i, (w, d, h, c, a) in enumerate(((0.165, 0.225, 0.026, BLUE, 0.05), (0.155, 0.215, 0.020, CREAM, -0.08), (0.150, 0.205, 0.030, CLAY, 0.12))):
        p.box((w, d, h), (x, y, z + h / 2), c, 0.004, (0, 0, a))
        p.box((w - 0.008, d - 0.006, h - 0.010), (x + 0.006, y, z + h / 2), WHITE, 0.001, (0, 0, a), 1)
        z += h
    return p.finish(rays=32)


def tablet():
    """The designer's drawing tablet and colour chips."""
    p = Piece("desk_tablet", False)
    z = 0.600
    p.slab(0.30, 0.205, 0.010, (0.375, -0.360, z + 0.005), COAL, 0.014, 0.003, rot=(0, 0, -0.10))
    p.slab(0.262, 0.166, 0.002, (0.375, -0.360, z + 0.011), "#e9edf6", 0.006, 0.0005, rot=(0, 0, -0.10))
    p.slab(0.090, 0.090, 0.001, (0.345, -0.350, z + 0.0125), "#8f7be0", 0.045, 0, rot=(0, 0, -0.10))
    p.slab(0.070, 0.070, 0.001, (0.415, -0.375, z + 0.0125), "#f2a65a", 0.010, 0, rot=(0, 0, 0.4))
    p.tube([(0.50, -0.300, z + 0.016), (0.535, -0.415, z + 0.016)], 0.0045, WHITE)
    for i, c in enumerate((RED, ORANGE, YELLOW, "#6fb38a", BLUE, "#8f7be0")):
        p.slab(0.040, 0.105, 0.0025, (-0.455 + i * 0.012, -0.430 + 0.004 * i, z + 0.002 + i * 0.0026), c, 0.004, 0.0005, rot=(0, 0, 0.50 - i * 0.20))
    return p.finish(rays=32)


def phones():
    """The mobile developer's test phones on a stand."""
    p = Piece("desk_phones", False)
    z = 0.600
    p.slab(0.27, 0.085, 0.020, (0.385, -0.560, z + 0.010), OAK_DARK, 0.016, 0.004)
    for i, (x, c) in enumerate(((0.315, "#8fd0c4"), (0.385, "#f3b562"), (0.455, "#8fb3ee"))):
        p.slab(0.058, 0.118, 0.008, (x, -0.566, z + 0.075), COAL, 0.010, 0.0025, rot=(np.pi / 2 + 0.26, 0, 0))
        p.slab(0.050, 0.106, 0.001, (x, -0.5605, z + 0.0762), c, 0.007, 0, rot=(np.pi / 2 + 0.26, 0, 0))
    return p.finish(rays=32)


def duck():
    """Every backend has somebody to explain the bug to."""
    p = Piece("desk_duck", False)
    at = np.array([0.40, -0.50, 0.600])
    p.lathe([(0, 0), (0.030, 0.002), (0.040, 0.016), (0.034, 0.036), (0.016, 0.046), (0, 0.047)], at, YELLOW, 18, sharp=80)
    p.lathe([(0, 0), (0.016, 0.004), (0.0235, 0.020), (0.018, 0.036), (0, 0.044)], at + (0, 0.012, 0.036), YELLOW, 16, sharp=80)
    p.box((0.020, 0.018, 0.007), at + (0, 0.040, 0.054), ORANGE, 0.003)
    for s in (-1, 1):
        p.lathe([(0, 0), (0.0032, 0.0016), (0, 0.003)], at + (s * 0.0125, 0.0310, 0.062), COAL, 8, (-np.pi / 2, 0, 0))
        p.leaf(at + (s * 0.030, 0.008, 0.024), at + (s * 0.036, -0.036, 0.036), 0.026, "#e8b23a", 0.1)
    p.leaf(at + (0, -0.030, 0.026), at + (0, -0.052, 0.050), 0.024, YELLOW, 0.1)
    return p.finish(rays=32)


def checklist():
    """The tester's clipboard and magnifier."""
    p = Piece("desk_checklist", False)
    z = 0.600
    p.slab(0.165, 0.225, 0.007, (0.385, -0.400, z + 0.0035), OAK_DARK, 0.010, 0.002, rot=(0, 0, -0.18))
    p.slab(0.145, 0.195, 0.002, (0.386, -0.406, z + 0.008), WHITE, 0.003, 0, rot=(0, 0, -0.18))
    p.box((0.070, 0.022, 0.012), (0.402, -0.300, z + 0.012), SILVER, 0.004, (0, 0, -0.18))
    c, s = np.cos(-0.18), np.sin(-0.18)
    for i in range(5):
        for dx, w, col in ((-0.050, 0.012, "#5aa873" if i < 3 else STONE), (0.014, 0.080, STONE)):
            lx, ly = dx, 0.055 - i * 0.030
            p.box((w, 0.010, 0.001), (0.386 + c * lx - s * ly, -0.406 + s * lx + c * ly, z + 0.0096), col, 0, (0, 0, -0.18), 1)
    ring = [(0.505 + 0.036 * np.cos(TAU * i / 20), -0.520 + 0.036 * np.sin(TAU * i / 20), z + 0.010) for i in range(21)]
    p.tube(ring, 0.0045, COAL)
    p.tube([(0.528, -0.492, z + 0.010), (0.566, -0.446, z + 0.010)], 0.0065, RED)
    return p.finish(rays=32)


# ---- lounge, coffee and walls ----


def sofa():
    p = Piece("sofa")
    p.box((1.86, 0.74, 0.150), (0, 0.10, 0.165), SAGE, 0.045, seg=4, mark=OFFICE)
    for s in (-1, 1):
        p.box((0.17, 0.76, 0.335), (s * 0.900, 0.10, 0.285), SAGE, 0.065, seg=5, mark=OFFICE)
        p.box((0.790, 0.60, 0.135), (s * 0.405, 0.030, 0.300), SAGE, 0.050, seg=5, mark=OFFICE)
        p.box((0.780, 0.165, 0.370), (s * 0.405, 0.335, 0.500), SAGE, 0.070, (-0.16, 0, 0), 5, OFFICE)
        for y in (-0.20, 0.40):
            p.rod(0.017, 0.10, (s * 0.84, y, 0), OAK_DARK, 0.022, 12)
    p.box((0.34, 0.12, 0.32), (0.640, 0.180, 0.500), CLAY, 0.055, (-0.30, 0.10, 0.12), 5)
    p.box((0.30, 0.11, 0.28), (-0.660, 0.180, 0.480), CREAM, 0.050, (-0.30, -0.12, -0.15), 5)
    return p.finish()


def coffee_table():
    p = Piece("coffee_table")
    p.lathe([(0, 0.300), (0.335, 0.300), (0.345, 0.306), (0.345, 0.322), (0.335, 0.328), (0, 0.328)], (0, 0, 0), OAK, 36)
    for i in range(3):
        a = TAU * i / 3 + 0.5
        p.tube([(0.16 * np.cos(a), 0.16 * np.sin(a), 0.30), (0.265 * np.cos(a), 0.265 * np.sin(a), 0.0)], 0.017, OAK_DARK, 10, radii=[0.020, 0.013])
    p.box((0.19, 0.25, 0.016), (-0.11, 0.05, 0.336), BLUE, 0.003, (0, 0, 0.35))
    p.box((0.18, 0.24, 0.014), (-0.105, 0.055, 0.351), CREAM, 0.003, (0, 0, 0.15))
    p.lathe([(0, 0), (0.030, 0), (0.044, 0.030), (0.040, 0.062), (0.026, 0.080), (0.029, 0.092), (0.024, 0.090), (0, 0.070)], (0.14, -0.05, 0.328), CLAY, 20)
    for i in range(7):
        a = TAU * i / 7
        p.leaf((0.14, -0.05, 0.40), (0.14 + 0.085 * np.cos(a), -0.05 + 0.085 * np.sin(a), 0.52 + 0.03 * (i % 2)), 0.026, SAGE if i % 2 else LEAF, 0.35)
    return p.finish()


def rug():
    p = Piece("rug")
    p.lathe([(0, 0.0), (1.22, 0.0), (1.24, 0.004), (1.235, 0.012), (0, 0.012)], (0, 0, 0), SAND, 56)
    for r, w, c in ((1.10, 0.035, CLAY), (0.96, 0.020, SAGE)):
        p.lathe([(r, 0.0110), (r, 0.0145), (r - w, 0.0145), (r - w, 0.0110)], (0, 0, 0), c, 56, mark=OFFICE if c == SAGE else 1.0)
    return p.finish(rays=8)


def floor_lamp():
    p = Piece("floor_lamp")
    p.rod(0.135, 0.018, (0, 0, 0), COAL, n=28)
    p.tube([(0, 0, 0.015), (0, 0, 1.20), (-0.03, 0, 1.42), (-0.12, 0, 1.55), (-0.25, 0, 1.58)], 0.010, COAL)
    p.lathe([(0.018, 0.150), (0.060, 0.146), (0.150, 0.0), (0.144, 0.0), (0.056, 0.138), (0, 0.138)], (-0.25, 0, 1.425), CREAM, 28)
    return p.finish()


def plant_big():
    """A tall fiddle-leaf plant in a clay pot."""
    p = Piece("plant_big")
    p.lathe([(0, 0), (0.130, 0), (0.150, 0.012), (0.185, 0.300), (0.178, 0.318), (0.166, 0.312), (0.160, 0.285), (0, 0.285)], (0, 0, 0), CLAY, 28)
    p.rod(0.160, 0.006, (0, 0, 0.280), SOIL, n=20)
    rng = np.random.default_rng(11)
    for (bx, by, top) in ((0.02, 0.0, 1.42), (-0.05, 0.04, 1.12), (0.04, -0.05, 0.92)):
        pts = [np.array([bx, by, 0.28]) + np.array([bx * 1.8, by * 1.8, 0]) * t + np.array([0, 0, (top - 0.28) * t]) for t in np.linspace(0, 1, 5)]
        p.tube(pts, 0.012, WALNUT, 7, radii=[0.016, 0.014, 0.012, 0.010, 0.007])
        n = int(9 + 8 * (top - 0.9))
        for i in range(n):
            t = 0.32 + 0.68 * i / (n - 1)
            c = pts[0] + (pts[-1] - pts[0]) * t
            a = i * 2.4 + bx * 40
            size = (0.30 - 0.10 * t) * (0.85 + 0.3 * rng.random())
            lift = 0.05 + 0.20 * t
            p.leaf(c, c + np.array([size * np.cos(a), size * np.sin(a), lift]), size * 0.62, LEAF if i % 3 else LEAF_DARK, 0.55, 0.14)
    return p.finish(rays=32, reach=0.35)


def plant_snake():
    p = Piece("plant_snake")
    p.lathe([(0, 0.10), (0.105, 0.10), (0.118, 0.112), (0.130, 0.320), (0.124, 0.330), (0.116, 0.322), (0, 0.300)], (0, 0, 0), WHITE, 24)
    for i in range(3):
        a = TAU * i / 3 + 0.4
        p.tube([(0.085 * np.cos(a), 0.085 * np.sin(a), 0.13), (0.120 * np.cos(a), 0.120 * np.sin(a), 0)], 0.011, OAK_DARK)
    p.rod(0.112, 0.005, (0, 0, 0.300), SOIL, n=18)
    for i in range(12):
        a = i * 2.4
        r = 0.018 + 0.0065 * i
        h = 0.62 - 0.026 * i
        base = np.array([r * np.cos(a), r * np.sin(a), 0.30])
        p.leaf(base, base + (0.5 * r * np.cos(a) + 0.02, 0.5 * r * np.sin(a), h), 0.062, LEAF_DARK if i % 2 else "#6fa56b", 0.05, 0.22, 6)
    return p.finish(rays=32)


def shelf():
    """Open shelves with books, boxes and a trailing plant."""
    p = Piece("shelf")
    for x in (-0.50, 0.50):
        for y in (-0.13, 0.13):
            p.box((0.026, 0.026, 1.62), (x, y, 0.81), COAL, 0.005)
    levels = (0.16, 0.52, 0.88, 1.24, 1.59)
    for z in levels:
        p.box((1.02, 0.30, 0.026), (0, 0, z), OAK, 0.006)
    colors = [BLUE, CREAM, CLAY, SAGE, YELLOW, WHITE, "#8f7be0", STONE, RED]
    rng = np.random.default_rng(5)
    for z, x0, n in ((0.52, -0.46, 9), (0.88, 0.04, 8), (1.24, -0.46, 6)):
        x = x0
        for i in range(n):
            w, h = 0.026 + 0.022 * rng.random(), 0.19 + 0.07 * rng.random()
            p.box((w, 0.17, h), (x + w / 2, 0.02, z + 0.013 + h / 2), colors[int(rng.integers(len(colors)))], 0.003, seg=1)
            x += w + 0.002
    for x, z, w, c in ((0.27, 0.52, 0.32, CORK), (-0.30, 0.16, 0.38, STONE), (0.24, 0.16, 0.40, CORK)):
        p.box((w, 0.24, 0.20), (x, 0, z + 0.115), c, 0.012)
        p.box((0.09, 0.006, 0.030), (x, -0.123, z + 0.135), COAL, 0.004)
    p.lathe([(0, 0), (0.05, 0), (0.066, 0.05), (0.060, 0.10), (0.036, 0.13), (0.040, 0.145), (0, 0.13)], (-0.26, 0, 0.893), CLAY, 20)
    p.lathe([(0, 0), (0.055, 0), (0.070, 0.095), (0.064, 0.100), (0, 0.085)], (0.32, 0, 1.253), WHITE, 20)
    for i in range(12):
        a = TAU * i / 12
        drop = -0.10 if i % 2 else 0.10
        p.leaf((0.32, 0, 1.345), (0.32 + 0.15 * np.cos(a), 0.12 * np.sin(a) - 0.03, 1.36 + drop), 0.050, LEAF if i % 3 else SAGE, 0.6)
    for i, (h, c) in enumerate(((0.16, BRASS), (0.11, WHITE))):
        p.lathe([(0, 0), (0.035, 0), (0.012, 0.02), (0.010, h * 0.6), (0.030, h), (0, h * 0.94)], (-0.30 + i * 0.12, 0, 1.603), c, 16)
    return p.finish()


def coffee_bar():
    p = Piece("coffee_bar")
    p.box((1.62, 0.50, 0.70), (0, 0, 0.375), WHITE, 0.012)
    p.box((1.56, 0.44, 0.05), (0, 0.01, 0.026), COAL, 0.004)
    for i in range(4):
        p.box((0.385, 0.014, 0.62), (-0.594 + i * 0.396, -0.252, 0.390), CREAM if i != 1 else OAK, 0.006)
        p.box((0.012, 0.016, 0.110), (-0.594 + i * 0.396 + (0.15 if i % 2 else -0.15), -0.262, 0.600), BRASS, 0.004)
    p.slab(1.70, 0.56, 0.030, (0, -0.01, 0.740), WALNUT, 0.020, 0.007)
    m = np.array([-0.42, 0.03, 0.755])
    p.box((0.33, 0.30, 0.075), m + (0, 0, 0.0375), COAL, 0.014)
    p.box((0.33, 0.13, 0.215), m + (0, 0.085, 0.180), COAL, 0.014)
    p.box((0.34, 0.31, 0.095), m + (0, 0, 0.330), RED, 0.020, seg=4, mark=OFFICE)
    p.box((0.26, 0.20, 0.010), m + (0, -0.03, 0.080), SILVER, 0.003)
    for s in (-1, 1):
        p.rod(0.022, 0.030, m + (s * 0.065, -0.050, 0.252), SILVER, n=14)
        p.tube([m + (s * 0.065, -0.055, 0.262), m + (s * 0.065, -0.165, 0.250)], 0.009, COAL)
        p.lathe([(0, 0), (0.018, 0), (0.024, 0.040), (0.021, 0.040), (0, 0.030)], m + (s * 0.065, -0.050, 0.085), WHITE, 14)
    for i in range(5):
        p.lathe([(0, 0), (0.022, 0), (0.031, 0.045), (0.028, 0.045), (0, 0.032)], (0.02 + (i % 3) * 0.082, 0.10 - (i // 3) * 0.085, 0.755), WHITE if i % 2 else SAGE, 16)
    p.lathe([(0, 0), (0.050, 0), (0.056, 0.010), (0.056, 0.140), (0.040, 0.160), (0.040, 0.180), (0, 0.182)], (0.36, 0.09, 0.755), "#caa27a", 20)
    p.lathe([(0, 0), (0.105, 0.004), (0.150, 0.050), (0.144, 0.052), (0.100, 0.012), (0, 0.010)], (0.62, -0.02, 0.755), OAK, 28)
    for i, (x, y, c) in enumerate(((0.58, 0.01, ORANGE), (0.66, -0.05, "#d8574f"), (0.66, 0.04, YELLOW), (0.60, -0.07, "#9cbf5a"))):
        p.lathe([(0, 0), (0.022, 0.006), (0.034, 0.030), (0.024, 0.056), (0, 0.060)], (x, y, 0.772), c, 14)
    return p.finish()


def bar_shelf():
    """Cups and jars on the wall above the coffee bar."""
    p = Piece("bar_shelf", False)
    p.box((1.30, 0.20, 0.026), (0, -0.10, 0), OAK, 0.006)
    for s in (-1, 1):
        p.box((0.020, 0.16, 0.020), (s * 0.48, -0.09, -0.022), BRASS, 0.004)
        p.box((0.020, 0.016, 0.12), (s * 0.48, -0.012, -0.068), BRASS, 0.004)
    for i in range(6):
        c = [WHITE, SAGE, WHITE, CLAY, WHITE, YELLOW][i]
        p.lathe([(0, 0), (0.026, 0), (0.034, 0.060), (0.030, 0.060), (0, 0.046)], (-0.55 + i * 0.090, -0.10, 0.013), c, 16)
    for i, c in enumerate(("#8a5a3a", "#caa27a", "#5b3a26")):
        p.lathe([(0, 0), (0.045, 0), (0.048, 0.008), (0.048, 0.110), (0.044, 0.116), (0, 0.116)], (0.13 + i * 0.12, -0.10, 0.013), c, 18)
        p.rod(0.040, 0.022, (0.13 + i * 0.12, -0.10, 0.128), OAK_DARK, n=16)
    for i in range(9):
        a = TAU * i / 9
        p.leaf((0.54, -0.10, 0.09), (0.54 + 0.085 * np.cos(a), -0.10 + 0.075 * np.sin(a), 0.10 + (0.11 if i % 2 else -0.05)), 0.036, LEAF, 0.5)
    p.lathe([(0, 0), (0.042, 0), (0.052, 0.082), (0.047, 0.085), (0, 0.070)], (0.54, -0.10, 0.013), WHITE, 18)
    return p.finish(rays=40)


def water_cooler():
    p = Piece("water_cooler")
    p.box((0.29, 0.29, 0.80), (0, 0, 0.41), WHITE, 0.024, seg=3)
    p.box((0.20, 0.03, 0.20), (0, -0.135, 0.63), STONE, 0.010)
    for s, c in ((-1, BLUE), (1, RED)):
        p.box((0.026, 0.050, 0.022), (s * 0.045, -0.155, 0.675), c, 0.006)
    p.lathe([(0.055, 0), (0.058, 0.030), (0.120, 0.080), (0.130, 0.110), (0.126, 0.150), (0.130, 0.190), (0.126, 0.230), (0.130, 0.270), (0.118, 0.320), (0, 0.330)], (0, 0, 0.805), "#a9d3ee", 26)
    return p.finish()


def whiteboard():
    p = Piece("whiteboard")
    for s in (-1, 1):
        p.box((0.032, 0.036, 1.60), (s * 0.80, 0, 0.84), STEEL, 0.008)
        p.box((0.040, 0.46, 0.030), (s * 0.80, 0, 0.060), STEEL, 0.010)
        for y in (-0.20, 0.20):
            p.lathe([(0, -0.014), (0.026, -0.014), (0.028, 0), (0.026, 0.014), (0, 0.014)], (s * 0.80, y, 0.028), COAL, 14, (0, np.pi / 2, 0))
    p.box((1.60, 0.030, 1.02), (0, 0, 1.13), SILVER, 0.012)
    p.box((1.54, 0.034, 0.96), (0, 0, 1.13), WHITE, 0.006)
    p.box((0.60, 0.060, 0.016), (0, -0.045, 0.605), SILVER, 0.005)
    for i, c in enumerate((RED, BLUE, COAL)):
        p.tube([(-0.20 + i * 0.14, -0.050, 0.620), (-0.11 + i * 0.14, -0.050, 0.620)], 0.0070, c)
    p.screen(1.50, 0.92, (0, -0.0185, 1.13))
    return p.finish()


def task_wall():
    """The frame of the big board; the page draws the real tasks on its face."""
    p = Piece("task_wall", False)
    w, h, z = 3.40, 1.52, 1.36
    p.box((w + 0.10, 0.050, h + 0.10), (0, 0.0, z), OAK, 0.014)
    p.box((w, 0.056, h), (0, 0.0, z), "#f3f1ec", 0.006)
    p.box((w + 0.02, 0.070, 0.026), (0, -0.040, z - h / 2 - 0.040), OAK_DARK, 0.006)
    p.screen(w - 0.02, h - 0.02, (0, -0.0295, z))
    return p.finish()


def sign_wall():
    """Vertical slats behind the office's name; the page repeats this 0.48 m wide piece."""
    p = Piece("sign_wall", False)
    p.box((0.480, 0.020, 2.69), (0, 0.030, 1.345), "#3b2c22", 0.0)
    for i in range(6):
        p.box((0.046, 0.046, 2.69), (-0.20 + i * 0.080, 0, 1.345), WALNUT if i % 3 else "#87603f", 0.007)
    return p.finish(cell=0.3)


def window():
    """A tall window frame, 1.30 m wide; the page puts the sky behind it."""
    p = Piece("window", False)
    w, h, z = 1.30, 1.62, 1.36
    f = 0.050
    for s in (-1, 1):
        p.box((f, 0.13, h), (s * (w - f) / 2, 0, z), WHITE, 0.008)
        p.box((w, 0.13, f), (0, 0, z + s * (h - f) / 2), WHITE, 0.008)
    p.box((0.034, 0.05, h - 0.06), (0, 0.01, z), WHITE, 0.006)
    p.box((w - 0.06, 0.05, 0.034), (0, 0.01, z + 0.26), WHITE, 0.006)
    p.box((w + 0.12, 0.20, 0.030), (0, -0.055, z - h / 2 - 0.010), OAK, 0.008)
    p.screen(w - 0.06, h - 0.06, (0, 0.045, z))
    return p.finish()


def clock():
    p = Piece("clock", False)
    p.lathe([(0, 0), (0.165, 0), (0.172, 0.006), (0.172, 0.030), (0.162, 0.034), (0.156, 0.024), (0, 0.024)], (0, 0, 0), OAK, 40, (np.pi / 2, 0, 0))
    p.lathe([(0, 0.0245), (0.155, 0.0245), (0.155, 0.0252), (0, 0.0252)], (0, 0, 0), WHITE, 40, (np.pi / 2, 0, 0))
    for i in range(12):
        a = TAU * i / 12
        long = i % 3 == 0
        p.box((0.008 if long else 0.005, 0.003, 0.026 if long else 0.014), (0.130 * np.sin(a), -0.027, 0.130 * np.cos(a)), COAL, 0, (0, a, 0), 1)
    return p.finish()


def clock_hour():
    p = Piece("clock_hour", False)
    p.box((0.012, 0.003, 0.090), (0, -0.030, 0.032), COAL, 0.001, seg=1)
    return p.finish(rays=4)


def clock_minute():
    p = Piece("clock_minute", False)
    p.box((0.008, 0.003, 0.130), (0, -0.034, 0.050), COAL, 0.001, seg=1)
    p.rod(0.010, 0.006, (0, -0.032, 0), BRASS, rot=(np.pi / 2, 0, 0))
    return p.finish(rays=4)


def pad():
    """Where people appear: a low stone disc with a groove for its light."""
    p = Piece("pad")
    p.lathe([(0, 0), (0.52, 0), (0.545, 0.008), (0.545, 0.022), (0.530, 0.028), (0.455, 0.028), (0.450, 0.020), (0.425, 0.020), (0.420, 0.028), (0, 0.028)], (0, 0, 0), STONE, 56)
    return p.finish(rays=24)


def pad_ring():
    p = Piece("pad_ring", False)
    p.lathe([(0.451, 0.0205), (0.451, 0.026), (0.424, 0.026), (0.424, 0.0205)], (0, 0, 0), "#ffffff", 56)
    return p.finish(rays=1)


def bin_():
    p = Piece("bin")
    p.lathe([(0, 0), (0.092, 0), (0.098, 0.008), (0.118, 0.290), (0.112, 0.292), (0.092, 0.014), (0, 0.012)], (0, 0, 0), SILVER, 24)
    for i, (x, y, z) in enumerate(((0.02, 0.01, 0.16), (-0.04, 0.02, 0.15), (0.01, -0.045, 0.17))):
        p.lathe([(0, -0.035), (0.030, -0.018), (0.034, 0.012), (0.014, 0.034), (0, 0.036)], (x, y, z), WHITE, 7, (0.4 * i, 0.7 * i, 0))
    return p.finish()


def meeting_table():
    """Long side along Y, with room for three people on each."""
    p = Piece("meeting_table")
    p.slab(1.06, 2.36, 0.030, (0, 0, 0.592), OAK, 0.20, 0.008)
    p.slab(0.90, 2.18, 0.026, (0, 0, 0.564), OAK_DARK, 0.16, 0.004)
    for s in (-1, 1):
        p.box((0.50, 0.075, 0.54), (0, s * 0.68, 0.290), COAL, 0.012, top=(0.72, 1))
        p.slab(0.72, 0.16, 0.022, (0, s * 0.68, 0.011), COAL, 0.05, 0.006)
    p.box((0.055, 1.30, 0.055), (0, 0, 0.420), COAL, 0.010)
    p.slab(0.13, 0.36, 0.006, (0, 0, 0.609), COAL, 0.02, 0.002)
    for x, y, turn, color in ((-0.27, -0.62, 0.10, WHITE), (0.29, 0.10, -0.16, WHITE), (0.27, -0.70, -0.06, "#dfe8f4")):
        p.box((0.19, 0.26, 0.004), (x, y, 0.609), color, 0, (0, 0, turn), 1)
    p.box((0.17, 0.24, 0.014), (-0.28, 0.52, 0.614), "#46546b", 0.004, (0, 0, 0.14))
    for x, y in ((-0.13, -0.38), (0.15, 0.40), (0.14, -0.98)):
        p.lathe([(0, 0), (0.024, 0), (0.032, 0.052), (0.029, 0.052), (0.026, 0.040), (0, 0.040)], (x, y, 0.607), WHITE, 18)
    return p.finish()


def tv_stand():
    p = Piece("tv_stand")
    p.box((1.36, 0.036, 0.800), (0, 0, 1.160), COAL, 0.012, seg=3)
    p.box((0.56, 0.050, 0.420), (0, 0.038, 1.140), NIGHT, 0.012)
    for s in (-1, 1):
        p.box((0.050, 0.045, 1.020), (s * 0.24, 0.060, 0.570), COAL, 0.010)
        p.box((0.055, 0.620, 0.040), (s * 0.34, 0.030, 0.062), COAL, 0.014)
        for y in (-0.24, 0.30):
            p.lathe([(0, -0.012), (0.026, -0.012), (0.030, 0), (0.026, 0.012), (0, 0.012)], (s * 0.34, y, 0.030), NIGHT, 14, (0, np.pi / 2, 0))
    p.box((0.74, 0.045, 0.045), (0, 0.055, 0.080), COAL, 0.010)
    p.slab(0.70, 0.30, 0.024, (0, 0.020, 0.480), OAK, 0.03, 0.006)
    p.box((0.250, 0.170, 0.048), (-0.12, 0.010, 0.516), WHITE, 0.014, seg=3)
    p.box((0.060, 0.004, 0.006), (-0.16, -0.076, 0.516), BLUE, 0)
    p.screen(1.300, 0.740, (0, -0.0190, 1.160))
    return p.finish()


def table_tennis():
    """Long side along Y; the players stand at both ends."""
    p = Piece("table_tennis")
    wide, long, high, top = 1.26, 2.32, 0.620, "#2f6d9c"
    for s in (-1, 1):
        p.box((wide, long / 2 - 0.003, 0.024), (0, s * long / 4, high), top, 0.005)
        p.box((wide - 0.10, long / 2 - 0.10, 0.045), (0, s * long / 4, high - 0.034), COAL, 0.006)
        for x in (-1, 1):
            p.tube([(x * 0.50, s * 0.30, high - 0.05), (x * 0.50, s * 0.30, 0.045)], 0.020, STEEL, 10)
            p.tube([(x * 0.50, s * 0.92, high - 0.05), (x * 0.50, s * 0.92, 0.045)], 0.020, STEEL, 10)
            p.lathe([(0, -0.014), (0.030, -0.014), (0.034, 0), (0.030, 0.014), (0, 0.014)], (x * 0.50, s * 0.30, 0.034), COAL, 14, (0, np.pi / 2, 0))
            p.rod(0.026, 0.045, (x * 0.50, s * 0.92, 0), COAL, 0.022, 12)
        p.tube([(-0.50, s * 0.30, 0.20), (0.50, s * 0.30, 0.20)], 0.013, STEEL, 8)
        p.tube([(-0.50, s * 0.92, 0.20), (0.50, s * 0.92, 0.20)], 0.013, STEEL, 8)
        p.box((wide - 0.02, 0.018, 0.0012), (0, s * (long / 2 - 0.014), high + 0.0124), WHITE, 0)
        for x in (-1, 1):
            p.box((0.018, long / 2 - 0.012, 0.0012), (x * (wide / 2 - 0.014), s * long / 4, high + 0.0124), WHITE, 0)
    p.box((0.007, long - 0.03, 0.0012), (0, 0, high + 0.0124), WHITE, 0)
    p.box((wide + 0.13, 0.006, 0.104), (0, 0, high + 0.066), "#c9d3da", 0, seg=1)
    p.box((wide + 0.13, 0.010, 0.016), (0, 0, high + 0.122), WHITE, 0.003)
    for x in (-1, 1):
        p.rod(0.010, 0.150, (x * (wide / 2 + 0.065), 0, high - 0.014), COAL, n=10)
        p.box((0.090, 0.040, 0.020), (x * (wide / 2 + 0.030), 0, high - 0.016), COAL, 0.005)
    return p.finish()


def arcade():
    """A game machine; the player stands in front of its stick and buttons."""
    p = Piece("arcade")
    side = [(-0.27, 0.00), (0.33, 0.00), (0.33, 1.62), (-0.24, 1.62), (-0.30, 1.56), (-0.28, 1.42), (-0.05, 1.36), (-0.15, 0.94), (-0.40, 0.86), (-0.41, 0.75), (-0.27, 0.66)]
    stand = (np.pi / 2, 0, np.pi / 2)
    for s in (-1, 1):
        p.prism(side, 0.030, (s * 0.315, 0, 0), RED, 0.006, OFFICE, stand)
    inner = [(-0.24, 0.02), (0.30, 0.02), (0.30, 1.58), (-0.22, 1.58), (-0.27, 1.54), (-0.255, 1.44), (-0.02, 1.38), (-0.12, 0.945), (-0.375, 0.862), (-0.385, 0.765), (-0.24, 0.67)]
    p.prism(inner, 0.604, (0, 0, 0), COAL, 0.004, 1.0, stand)
    # the lit name, the frame of the screen and the controls
    p.box((0.560, 0.016, 0.100), (0, -0.270, 1.492), "#ffd772", 0.005, (0.10, 0, 0))
    for i, color in enumerate((RED, BLUE, "#5aa86f", ORANGE)):
        p.box((0.060, 0.010, 0.044), (-0.150 + i * 0.100, -0.280, 1.492), color, 0.004, (0.10, 0, 0))
    tilt = -np.arctan2(0.10, 0.435)
    p.box((0.560, 0.014, 0.430), (0, -0.082, 1.158), NIGHT, 0.006, (tilt, 0, 0))
    p.screen(0.470, 0.352, (0, -0.0915, 1.160), (tilt, 0, 0))
    slope = np.arctan2(0.083, 0.255)
    at = lambda x, y: (x, -0.248 + y, 0.9085 + y * np.tan(slope))
    p.rod(0.007, 0.062, at(-0.150, 0), STEEL, n=8, rot=(slope, 0, 0))
    top = np.array(at(-0.150, 0)) + (0, -0.060 * np.sin(slope), 0.060 * np.cos(slope))
    p.lathe([(0, -0.021), (0.015, -0.015), (0.021, 0), (0.015, 0.015), (0, 0.021)], top, RED, 14)
    for i, color in enumerate((YELLOW, RED, BLUE, "#5aa86f", WHITE, ORANGE)):
        p.lathe([(0.021, 0), (0.021, 0.008), (0.015, 0.013), (0, 0.013)], at(0.060 + (i % 3) * 0.066, 0.028 - (i // 3) * 0.062), color, 14, (slope, 0, 0))
    p.box((0.300, 0.010, 0.240), (0, -0.244, 0.330), NIGHT, 0.006)
    for x in (-0.060, 0.060):
        p.box((0.050, 0.012, 0.076), (x, -0.250, 0.360), STEEL, 0.004)
        p.box((0.030, 0.008, 0.010), (x, -0.256, 0.372), YELLOW, 0)
    return p.finish()


def bean_bag():
    p = Piece("bean_bag")
    p.lathe([(0, 0.004), (0.300, 0.004), (0.395, 0.050), (0.425, 0.130), (0.400, 0.220), (0.330, 0.300), (0.225, 0.352), (0.110, 0.378), (0, 0.384)], (0, 0, 0), FELT, 40, mark=OWN, sharp=80)
    me = p.parts[-1][0]
    for v in me.vertices:
        x, y, z = v.co
        back = np.clip((y + 0.06) / 0.42, 0, 1)
        lift = back * back * (3 - 2 * back)
        dent = 0.125 * np.exp(-(x * x / 0.050 + (y + 0.075) ** 2 / 0.042)) * np.clip((z - 0.16) / 0.12, 0, 1)
        folds = 0.007 * np.sin(7 * np.arctan2(y, x)) * np.clip(z / 0.12, 0, 1) * np.clip((0.40 - z) / 0.1, 0, 1)
        v.co = (x * (1 + folds * 3), y * (1 + folds * 3) + 0.10 * lift * z / 0.38, max(0.004, z * (1 + 0.72 * lift) - dent))
    top = max(me.vertices, key=lambda v: v.co.z).co
    p.tube([(-0.050, top[1] - 0.005, top[2] - 0.012), (-0.030, top[1] + 0.005, top[2] + 0.034), (0.030, top[1] + 0.005, top[2] + 0.034), (0.050, top[1] - 0.005, top[2] - 0.012)], 0.012, FELT, 8, OWN)
    return p.finish()


def high_table():
    p = Piece("high_table")
    p.lathe([(0, 0), (0.352, 0), (0.360, 0.008), (0.360, 0.024), (0.352, 0.032), (0, 0.032)], (0, 0, 0.880), OAK, 44)
    p.lathe([(0, 0), (0.260, 0), (0.262, 0.010), (0.080, 0.028), (0.030, 0.050), (0.026, 0.860), (0.090, 0.880), (0, 0.880)], (0, 0, 0), COAL, 32)
    p.lathe([(0, 0), (0.044, 0), (0.056, 0.070), (0.050, 0.070), (0.046, 0.056), (0, 0.056)], (0.06, 0.10, 0.912), CLAY, 20)
    rng = np.random.default_rng(5)
    for i in range(14):
        a, tall = i * 2.4, 0.07 + rng.random() * 0.05
        base = np.array([0.06, 0.10, 0.962]) + 0.018 * np.array([np.cos(a), np.sin(a), 0])
        p.leaf(base, base + np.array([np.cos(a) * 0.055, np.sin(a) * 0.055, tall]), 0.030, LEAF if i % 2 else LEAF_DARK, 0.2, 0.2, 3)
    return p.finish(reach=0.30)


def stool():
    p = Piece("stool")
    p.lathe([(0, 0), (0.150, 0), (0.168, 0.012), (0.170, 0.030), (0.155, 0.046), (0, 0.052)], (0, 0, 0.565), WALNUT, 28)
    for i in range(4):
        a = np.pi / 4 + i * np.pi / 2
        p.tube([(np.cos(a) * 0.105, np.sin(a) * 0.105, 0.568), (np.cos(a) * 0.185, np.sin(a) * 0.185, 0.004)], 0.0115, COAL, 8)
    ring = [(np.cos(a) * 0.158, np.sin(a) * 0.158, 0.205) for a in np.linspace(0, TAU, 25)]
    p.tube(ring, 0.0085, COAL, 6)
    return p.finish(reach=0.30)


def fridge():
    p = Piece("fridge")
    p.box((0.660, 0.560, 1.560), (0, 0.040, 0.830), SAGE, 0.040, seg=5)
    p.box((0.560, 0.460, 0.060), (0, 0.040, 0.030), COAL, 0.006)
    for z, h in ((0.610, 1.050), (1.372, 0.440)):
        p.box((0.650, 0.060, h), (0, -0.262, z), SAGE, 0.026, seg=5)
    for z, h in ((0.900, 0.300), (1.260, 0.150)):
        p.tube([(-0.255, -0.290, z - h / 2), (-0.255, -0.330, z - h / 2 + 0.02), (-0.255, -0.330, z + h / 2 - 0.02), (-0.255, -0.290, z + h / 2)], 0.011, SILVER, 10)
    p.box((0.110, 0.004, 0.130), (0.090, -0.2935, 0.960), WHITE, 0, (0, 0.06, 0), 1)
    p.box((0.095, 0.004, 0.095), (0.200, -0.2935, 1.060), YELLOW, 0, (0, -0.10, 0), 1)
    p.box((0.085, 0.004, 0.085), (0.060, -0.2935, 1.090), "#f0a7a0", 0, (0, 0.12, 0), 1)
    for x, z, color in ((0.090, 1.012, RED), (0.200, 1.096, BLUE), (0.060, 1.122, COAL), (0.180, 1.440, ORANGE)):
        p.lathe([(0.012, 0), (0.012, 0.007), (0, 0.009)], (x, -0.2935, z), color, 12, (np.pi / 2, 0, 0))
    return p.finish()


def daybed():
    """A low bed along X, the pillow at -X."""
    p = Piece("daybed")
    p.slab(1.96, 0.84, 0.070, (0, 0, 0.165), OAK, 0.06, 0.010)
    for x in (-0.84, 0.84):
        for y in (-0.32, 0.32):
            p.rod(0.020, 0.132, (x, y, 0), OAK_DARK, 0.026, 12)
    p.box((0.060, 0.820, 0.330), (-0.960, 0, 0.300), OAK, 0.020, seg=3)
    p.box((1.840, 0.760, 0.150), (0.030, 0, 0.272), CREAM, 0.055, seg=5)
    p.box((0.330, 0.560, 0.110), (-0.720, 0, 0.385), WHITE, 0.050, (0, -0.16, 0), 5)
    p.box((0.560, 0.790, 0.050), (0.640, 0, 0.342), SAGE, 0.022, seg=4, mark=OFFICE)
    p.box((0.060, 0.800, 0.056), (0.370, 0, 0.345), WHITE, 0.022, seg=3)
    return p.finish()


def planter():
    """A long box of leaves that parts one place from another."""
    p = Piece("planter")
    p.box((1.160, 0.270, 0.440), (0, 0, 0.240), WHITE, 0.014, seg=3)
    p.box((1.060, 0.200, 0.030), (0, 0, 0.018), COAL, 0.004)
    p.box((1.110, 0.220, 0.020), (0, 0, 0.456), SOIL, 0)
    rng = np.random.default_rng(11)
    for i in range(46):
        x, y = -0.52 + 1.04 * ((i * 0.618) % 1), (rng.random() - 0.5) * 0.15
        a, tall, lean = rng.random() * TAU, 0.24 + rng.random() * 0.22, 0.09 + rng.random() * 0.10
        base = np.array([x, y, 0.455])
        p.leaf(base, base + np.array([np.cos(a) * lean, np.sin(a) * lean * 0.7, tall]), 0.070 + rng.random() * 0.030, (LEAF, LEAF_DARK, "#7db06b")[i % 3], 0.22, 0.2, 4)
    return p.finish(rays=48)


ALL = [
    desk, divider, pm_desk, chair, monitor, monitor_light, keyboard, mouse, lamp, desk_plant, desk_mug, books, tablet, phones, duck, checklist,
    sofa, coffee_table, rug, floor_lamp, plant_big, plant_snake, shelf, coffee_bar, bar_shelf, water_cooler, whiteboard, task_wall, sign_wall,
    window, clock, clock_hour, clock_minute, pad, pad_ring, bin_,
    meeting_table, tv_stand, table_tennis, arcade, bean_bag, high_table, stool, fridge, daybed, planter,
]
