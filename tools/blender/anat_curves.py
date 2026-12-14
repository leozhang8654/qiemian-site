# anat_curves.py — step 1b: vessels, nerves and the tubes of the gut and airway as centre lines.
#
#   Blender -b --factory-startup assets-src/third_party/z-anatomy/Startup.blend \
#       -P tools/blender/anat_curves.py -- assets-src/third_party/z-anatomy/curves.npz
#
# In Z-Anatomy these are bevelled curves: open tubes, far denser than a section needs. Here each
# is evaluated (hooks included) with the bevel cut down to four points round, so every four
# vertices are one ring: their mean is a point on the centre line, their spread its radius.
# build_anatomy.py sits the lines down with the body and only then makes closed tubes of them.
import bpy, sys, os
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from anat_extract import classify, NAMES

OUT = sys.argv[sys.argv.index('--') + 1]
dg = bpy.context.evaluated_depsgraph_get()
P, R, meta = [], [], []
n0 = 0
for coll in bpy.context.scene.collection.children:
    if not coll.name[:1] in '578':
        continue
    for ob in coll.objects:
        if ob.type != 'CURVE' or ob.data.bevel_object is not None:
            continue
        c = classify(coll.name, ob.name, 'CURVE')
        if c is None:
            continue
        cu = ob.data
        cu.bevel_resolution = 0
        cu.use_fill_caps = False
        cu.extrude = 0
        dg.update()
        ev = ob.evaluated_get(dg)
        me = ev.to_mesh()
        V = np.array([v.co[:] for v in me.vertices], dtype=np.float64)
        ev.to_mesh_clear()
        M = np.array(ob.matrix_world)
        V = V @ M[:3, :3].T + M[:3, 3]
        lines = []
        k = 0
        for sp in cu.splines:
            npt = len(sp.bezier_points) if sp.type == 'BEZIER' else len(sp.points)
            res = sp.resolution_u if sp.type == 'BEZIER' else 1
            nr = 0 if npt < 2 else (npt * res if sp.use_cyclic_u else (npt - 1) * res + 1)
            lines.append(V[k:k + nr * 4])
            k += nr * 4
        if k != len(V):
            # a modifier (mirror, array) changed the count: read the rings in order and break the
            # line wherever the next ring is far from the last
            if len(V) % 4:
                print(f'[curves] {ob.name}: {len(V)} vertices, not in rings; left out')
                continue
            cen = V.reshape(-1, 4, 3).mean(axis=1)
            step = np.linalg.norm(np.diff(cen, axis=0), axis=1)
            cut = np.flatnonzero(step > 4 * np.median(step) + 1e-4) + 1
            lines = [V[a * 4:b * 4] for a, b in zip(np.r_[0, cut], np.r_[cut, len(cen)])]
            print(f'[curves] {ob.name}: read as {len(lines)} lines')
        for ring in lines:
            if len(ring) < 8:
                continue
            ring = ring.reshape(-1, 4, 3)
            cen = ring.mean(axis=1)
            rad = np.linalg.norm(ring - cen[:, None], axis=2).mean(axis=1)
            P.append(cen); R.append(rad)
            meta.append((ob.name, c, n0, len(cen)))
            n0 += len(cen)
np.savez_compressed(OUT, P=np.concatenate(P).astype(np.float32), R=np.concatenate(R).astype(np.float32),
                    names=np.array([m[0] for m in meta]), info=np.array([m[1:] for m in meta], dtype=np.int64))
for c in sorted(set(m[1] for m in meta)):
    m = [x for x in meta if x[1] == c]
    print(f'[curves] {NAMES[c]:7s} {len(m):4d} lines {sum(x[3] for x in m):7d} points')
