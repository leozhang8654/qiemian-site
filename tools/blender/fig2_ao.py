"""Ambient occlusion per vertex, stored as the colour attribute 'ao' and exported as COLOR_0.

The site has no lightmaps and the model has no UVs, so the soft darkening where a limb lies on a
limb, where the body presses the cushion and where a seam is cut into a shell rides on the vertices.
The site multiplies it into the indirect light of the room figure and into the giant's shading.

No render engine is involved: rays are cast with Blender's own BVH, in cosine-weighted directions
around each vertex normal. A hit closer than REACH darkens the vertex, a nearer hit more.
"""
import math
import random

import numpy as np
from mathutils.bvhtree import BVHTree

REACH = 0.42    # metres: a surface further away than this no longer darkens the vertex
RAYS = 64       # directions per vertex
LIFT = 0.0012   # metres the ray starts above the surface
SMOOTH = 2      # passes of averaging with the neighbours (takes the sampling noise out)
NAME = 'ao'


def _directions(n):
    """Cosine-weighted directions around +Z, evenly spread (golden-ratio sequence)."""
    out = np.empty((n, 3))
    for i in range(n):
        u, v = (i + 0.5) / n, (i * 0.6180339887498949) % 1.0
        r, ph = math.sqrt(u), 2.0 * math.pi * v
        out[i] = (r * math.cos(ph), r * math.sin(ph), math.sqrt(max(0.0, 1.0 - u)))
    return out


def bake(objs, floor_z=0.0, log=print):
    """Write the attribute on every mesh in objs. The objects must carry no transforms."""
    verts, polys, base = [], [], 0
    for ob in objs:
        me = ob.data
        verts += [v.co[:] for v in me.vertices]
        polys += [[i + base for i in p.vertices] for p in me.polygons]
        base += len(me.vertices)
    s = 8.0   # the floor the chair and the feet stand on
    verts += [(-s, -s, floor_z), (s, -s, floor_z), (s, s, floor_z), (-s, s, floor_z)]
    polys.append([base, base + 1, base + 2, base + 3])
    tree = BVHTree.FromPolygons(verts, polys, all_triangles=False, epsilon=0.0)
    cast = tree.ray_cast

    D = _directions(RAYS)
    rnd = random.Random(7)
    lo_all, n_all = 1.0, 0
    for ob in objs:
        me = ob.data
        n = len(me.vertices)
        ao = np.ones(n, dtype=np.float64)
        for i, v in enumerate(me.vertices):
            nz = np.array(v.normal[:])
            ln = np.linalg.norm(nz)
            if ln < 1e-9:
                continue
            nz /= ln
            a = (1.0, 0.0, 0.0) if abs(nz[0]) < 0.9 else (0.0, 1.0, 0.0)
            tx = np.cross(a, nz)
            tx /= np.linalg.norm(tx)
            ty = np.cross(nz, tx)
            # every vertex turns the same set of directions by its own angle, so neighbours do not share a pattern
            ang = rnd.random() * 2.0 * math.pi
            c, sn = math.cos(ang), math.sin(ang)
            frame = np.stack((c * tx + sn * ty, -sn * tx + c * ty, nz))
            o = (v.co[0] + nz[0] * LIFT, v.co[1] + nz[1] * LIFT, v.co[2] + nz[2] * LIFT)
            occ = 0.0
            for d in (D @ frame).tolist():
                hit = cast(o, d, REACH)
                if hit[0] is not None:
                    occ += 1.0 - hit[3] / REACH
            ao[i] = 1.0 - occ / RAYS
        # average with the neighbours along the edges
        if SMOOTH and len(me.edges):
            E = np.empty(len(me.edges) * 2, dtype=np.int64)
            me.edges.foreach_get('vertices', E)
            E = E.reshape(-1, 2)
            deg = np.zeros(n)
            np.add.at(deg, E[:, 0], 1.0)
            np.add.at(deg, E[:, 1], 1.0)
            deg = np.maximum(deg, 1.0)
            for _ in range(SMOOTH):
                acc = np.zeros(n)
                np.add.at(acc, E[:, 0], ao[E[:, 1]])
                np.add.at(acc, E[:, 1], ao[E[:, 0]])
                ao = 0.5 * ao + 0.5 * acc / deg
        ao = np.clip(ao, 0.0, 1.0)
        attr = me.color_attributes.get(NAME) or me.color_attributes.new(NAME, 'FLOAT_COLOR', 'POINT')
        col = np.ones((n, 4), dtype=np.float32)
        col[:, :3] = ao[:, None]
        attr.data.foreach_set('color', col.ravel())
        me.color_attributes.active_color = attr
        me.color_attributes.render_color_index = list(me.color_attributes).index(attr)
        me.update()
        lo_all, n_all = min(lo_all, float(ao.min())), n_all + n
        if ob.name.startswith('fig_'):
            log(f'  ao {ob.name}: {n} vertices, min {ao.min():.2f}, mean {ao.mean():.2f}')
    log(f'  ao baked on {n_all} vertices of {len(objs)} objects ({RAYS} rays, reach {REACH} m), darkest {lo_all:.2f}')
