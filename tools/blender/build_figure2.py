# build_figure2.py — the seated mannequin (second generation) and its chair for the QIEMIAN site.
#
# Reproduce everything from the project root with one command:
#   /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P tools/blender/build_figure2.py -- \
#       --blend assets-src/figure2.blend --glb public/models/figure.glb
# Review renders (Cycles), as a second run so that no single run is long:
#   ... -P tools/blender/build_figure2.py -- --open assets-src/figure2.blend --previews DIR \
#       [--views three_quarter,front,...] [--light studio|dramatic] [--res 1400] [--samples 96]
# Written for Blender 5.2 LTS; needs only numpy, which ships with Blender.
#
# What it makes
#   A faceless, sexless, segmented demonstration mannequin: off-white shell panels over a dark
#   under-layer, seated in the pose of Rodin's Thinker on a cantilevered tube chair. The face is
#   refilled with a calm patch (an egg-shaped head is available behind fig2_base.ROUND_HEAD), and the posed surface is smoothed once more
#   after subdivision, before the seams are cut (fig2_pose.calm_subdivided).
#   The body starts from the MakeHuman base mesh, rig and weights (CC0, read as plain data from
#   assets-src/third_party/makehuman; see assets-src/CREDITS.md). It is neutralised, posed with
#   its skeleton, and only then cut into shells, so the surfaces run through the pose like a
#   posed body. The chair is original to this project.
#
# Contract with the site (same as the first model)
#   metres; Blender Z up, floor z = 0, the figure faces -Y, its left is +X; origin = the floor
#   point under the centre of the seat. After glTF export (+Y up) the figure faces +Z.
#   Static meshes, transforms applied, normals exported, no UVs, no armature.
#   COLOR_0 on every mesh is baked ambient occlusion (grey, 1 = open), see fig2_ao.py.
#   Five materials: body, joint, chair_frame, chair_shell, chair_leather.
#   Objects: fig_body (one closed surface carrying both body and joint faces), chair_*.
#   (The .blend also holds a hidden collection 'source_rig': the rest body on its posed skeleton.)
#   Every object is a closed, outward-facing manifold (checked here and again on the GLB).
#
# The steps live in the helper modules beside this file:
#   fig2_mh.py      reads the MakeHuman data            fig2_carve.py   subdivision + seam cutter
#   fig2_base.py    the neutral rest body               fig2_layout.py  the seam design
#   fig2_rig.py     skeleton, IK, skinning              fig2_chair.py   the chair
#   fig2_pose.py    the pose and its contacts           fig2_render.py  review renders
#   fig2_geom.py    numeric tools                       fig2_ao.py      occlusion per vertex
import bpy, sys, os, time, json, struct
import numpy as np

sys.dont_write_bytecode = True          # no __pycache__ beside the scripts

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
import fig2_base, fig2_pose, fig2_layout, fig2_chair, fig2_render, fig2_ao
from fig2_carve import Subdiv, fan_tris

MH_DIR = os.path.join(ROOT, 'assets-src', 'third_party', 'makehuman')
MATERIALS = ('body', 'joint', 'chair_frame', 'chair_shell', 'chair_leather')


def log(*a):
    print('[figure2]', *a, flush=True)


# ----------------------------------------------------------------------------------------
# build
# ----------------------------------------------------------------------------------------
def build():
    t0 = time.time()
    log('rest body from the MakeHuman base')
    R = fig2_base.build_rest(MH_DIR, log=log)
    log('pose')
    Vp, q, D, P, info, body = fig2_pose.pose_body(R, fig2_chair.seat_z, log=log)
    log('shells and seams')
    sd = Subdiv(len(R['V']), R['F'])
    X1, W1, P1 = sd.apply(R['V']), sd.apply(R['W']), sd.apply(Vp)
    # the rigid head onto its fitted surface, carried by the head bone into the pose
    Xh, Nh, share = fig2_base.head_snap(R, X1, W1)
    hb = body.rig.col['head']
    Ph = (Xh - body.rig.head[hb]) @ D[hb].T + P[hb]
    log(f'  head on its surface: {int((share > 0).sum())} points, moved up to {np.abs(Ph - P1)[share > 0].max(initial=0) * 1000:.2f} mm')
    P1 = P1 + share[:, None] * (Ph - P1)
    X1 = X1 + share[:, None] * (Xh - X1)
    # the head is left out of the body-wide smoothing either way: rounded, it already lies on its surface;
    # not rounded (the default), it keeps the face it had
    P1 = fig2_pose.calm_subdivided(P1, sd.faces, W1, R['names'], keep=np.maximum(share, fig2_base.head_keep(R, W1)))
    V, N, faces, is_joint = fig2_layout.carve(X1, P1, sd.faces, W1, R['names'], body.rig, R['landmarks'], log=log,
                                              normals=(Nh @ D[hb].T, share))
    log('chair')
    press = [f for f in R['F'] if Vp[f, 2].min() > 0.33]
    chair, dent = fig2_chair.build_chair([fig2_chair.Mesh(Vp, press)])
    log(f'  seat cushion pressed in by up to {dent * 1000:.1f} mm')
    log(f'built in {time.time() - t0:.1f} s')
    return dict(R=R, Vp=Vp, q=q, D=D, P=P, info=info, body=body, V=V, N=N, faces=faces, is_joint=is_joint, chair=chair)


# ----------------------------------------------------------------------------------------
# scene
# ----------------------------------------------------------------------------------------
def to_scene(B):
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    for m in list(bpy.data.meshes):
        bpy.data.meshes.remove(m)
    for c in list(bpy.data.collections):
        bpy.data.collections.remove(c)
    mats = {n: fig2_render.material(n) for n in MATERIALS}
    cf = bpy.data.collections.new('figure')
    cc = bpy.data.collections.new('chair')
    bpy.context.scene.collection.children.link(cf)
    bpy.context.scene.collection.children.link(cc)
    me = bpy.data.meshes.new('fig_body')
    me.from_pydata(B['V'].tolist(), [], B['faces'])
    me.update()
    me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    me.materials.append(mats['body'])
    me.materials.append(mats['joint'])
    me.polygons.foreach_set('material_index', [1 if j else 0 for j in B['is_joint']])
    me.normals_split_custom_set_from_vertices(B['N'].tolist())
    ob = bpy.data.objects.new('fig_body', me)
    cf.objects.link(ob)
    objs_c = []
    for name, (m, mat) in B['chair'].items():
        cm = bpy.data.meshes.new(name)
        cm.from_pydata(m.v.tolist(), [], [list(f) for f in m.f])
        cm.update()
        cm.polygons.foreach_set('use_smooth', [True] * len(cm.polygons))
        cm.materials.append(mats[mat])
        co = bpy.data.objects.new(name, cm)
        cc.objects.link(co)
        objs_c.append(co)
    return [ob], objs_c


def add_source_rig(B):
    """Keep the working material in the .blend: the neutral rest body with its MakeHuman skin
    weights, bound to its skeleton, and the skeleton set to the solved pose (dual-quaternion
    deform, as in the build). Hidden from renders and not exported; it is there so the pose can
    be looked at and tried by hand in Blender. The shells are cut by the script, not here."""
    from mathutils import Matrix
    R, rig, D, P = B['R'], B['body'].rig, B['D'], B['P']
    coll = bpy.data.collections.new('source_rig')
    bpy.context.scene.collection.children.link(coll)
    arm = bpy.data.armatures.new('src_rig')
    ao = bpy.data.objects.new('src_rig', arm)
    coll.objects.link(ao)
    bpy.context.view_layer.objects.active = ao
    bpy.ops.object.mode_set(mode='EDIT')
    for b in rig.order:
        name = rig.names[b]
        eb = arm.edit_bones.new(name)
        h, t = rig.head[b], rig.tail[b]
        if np.linalg.norm(t - h) < 1e-4:
            t = h + np.array([0.0, 0.0, 0.01])
        eb.head, eb.tail = h.tolist(), t.tolist()
        if rig.parent[b] >= 0:
            eb.parent = arm.edit_bones[rig.names[rig.parent[b]]]
    bpy.ops.object.mode_set(mode='OBJECT')
    me = bpy.data.meshes.new('src_body')
    me.from_pydata(R['V'].tolist(), [], R['F'])
    me.update()
    me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    me.materials.append(fig2_render.material('body'))
    mo = bpy.data.objects.new('src_body', me)
    coll.objects.link(mo)
    W = R['W']
    for b, name in enumerate(rig.names):
        idx = np.flatnonzero(W[:, b] > 1e-5)
        if len(idx) == 0:
            continue
        vg = mo.vertex_groups.new(name=name)
        for i in idx:
            vg.add([int(i)], float(W[i, b]), 'REPLACE')
    md = mo.modifiers.new('rig', 'ARMATURE')
    md.object = ao
    md.use_deform_preserve_volume = True
    mo.parent = ao
    for b in rig.order:
        name = rig.names[b]
        rest = arm.bones[name].matrix_local.to_3x3()
        M3 = Matrix(D[b].tolist()) @ rest
        M = M3.to_4x4()
        M.translation = P[b].tolist()
        ao.pose.bones[name].matrix = M
        bpy.context.view_layer.update()
    for o in (ao, mo):
        o.hide_render = True
        o.hide_set(True)
    coll.hide_render = True
    return ao, mo


# ----------------------------------------------------------------------------------------
# validation
# ----------------------------------------------------------------------------------------
def closed_report(P, tris):
    """Weld by position, then: every edge used by exactly two triangles, in opposite directions;
    positive signed volume. Returns (ok, text)."""
    key = np.ascontiguousarray(P).view([('', P.dtype)] * 3).ravel()
    _, inv = np.unique(key, return_inverse=True)
    t = inv[tris]
    t = t[(t[:, 0] != t[:, 1]) & (t[:, 1] != t[:, 2]) & (t[:, 0] != t[:, 2])]
    e = np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]])
    lo, hi = e.min(axis=1), e.max(axis=1)
    und = lo.astype(np.int64) * (int(inv.max()) + 1) + hi
    _, cnt = np.unique(und, return_counts=True)
    dirk = e[:, 0].astype(np.int64) * (int(inv.max()) + 1) + e[:, 1]
    _, dcnt = np.unique(dirk, return_counts=True)
    open_e, multi, dup = int((cnt == 1).sum()), int((cnt > 2).sum()), int((dcnt > 1).sum())
    Pd = P.astype(np.float64)
    vol = float(np.einsum('ij,ij->i', Pd[tris[:, 0]], np.cross(Pd[tris[:, 1]], Pd[tris[:, 2]])).sum() / 6.0)
    ok = open_e == 0 and multi == 0 and dup == 0 and vol > 0
    return ok, f'{len(tris)} tris, open edges {open_e}, edges with >2 faces {multi}, repeated directed edges {dup}, volume {vol * 1000:.2f} l'


def validate_scene(objs):
    ok_all, tris_all = True, 0
    for ob in objs:
        me = ob.data
        me.calc_loop_triangles()
        P = np.array([v.co[:] for v in me.vertices], dtype=np.float32)
        T = np.array([t.vertices[:] for t in me.loop_triangles], dtype=np.int64)
        ok, txt = closed_report(P, T)
        tris_all += len(T)
        if not ok or ob.name.startswith('fig_'):
            log(f'  {"ok " if ok else "BAD"} {ob.name}: {txt}')
        ok_all &= ok
    return ok_all, tris_all


def read_glb(path):
    with open(path, 'rb') as fh:
        data = fh.read()
    magic, ver, length = struct.unpack_from('<III', data, 0)
    assert magic == 0x46546C67
    off = 12
    js, bn = None, None
    while off < length:
        clen, ctype = struct.unpack_from('<II', data, off)
        chunk = data[off + 8: off + 8 + clen]
        if ctype == 0x4E4F534A:
            js = json.loads(chunk.decode('utf-8'))
        elif ctype == 0x004E4942:
            bn = chunk
        off += 8 + clen
    return js, bn


def accessor(js, bn, i):
    a = js['accessors'][i]
    bv = js['bufferViews'][a['bufferView']]
    comp = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}[a['componentType']]
    n = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[a['type']]
    start = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    stride = bv.get('byteStride', 0)
    if stride and stride != np.dtype(comp).itemsize * n:
        raw = np.frombuffer(bn, dtype=np.uint8, count=stride * a['count'], offset=start).reshape(a['count'], stride)
        arr = raw[:, :np.dtype(comp).itemsize * n].copy().view(comp).reshape(a['count'], n)
    else:
        arr = np.frombuffer(bn, dtype=comp, count=a['count'] * n, offset=start).reshape(a['count'], n)
    return arr


def validate_glb(path):
    """Parse the exported file and repeat the closed-surface test on what the site will load."""
    js, bn = read_glb(path)
    ok_all = True
    tri_fig = tri_chair = 0
    mats = [m['name'] for m in js.get('materials', [])]
    names = []
    box = {'fig': [np.full(3, 1e9), np.full(3, -1e9)], 'chair': [np.full(3, 1e9), np.full(3, -1e9)]}
    has_normals = has_ao = True
    for node in js['nodes']:
        if 'mesh' not in node:
            continue
        if any(k in node for k in ('translation', 'rotation', 'scale', 'matrix')):
            log(f"  BAD node {node['name']} carries a transform")
            ok_all = False
        mesh = js['meshes'][node['mesh']]
        Ps, Ts, base = [], [], 0
        for pr in mesh['primitives']:
            P = accessor(js, bn, pr['attributes']['POSITION'])
            I = accessor(js, bn, pr['indices']).astype(np.int64).reshape(-1, 3)
            has_normals &= 'NORMAL' in pr['attributes']
            has_ao &= 'COLOR_0' in pr['attributes']
            Ps.append(P)
            Ts.append(I + base)
            base += len(P)
        P, T = np.vstack(Ps), np.vstack(Ts)
        ok, txt = closed_report(P, T)
        kind = 'chair' if node['name'].startswith('chair') else 'fig'
        box[kind][0] = np.minimum(box[kind][0], P.min(axis=0))
        box[kind][1] = np.maximum(box[kind][1], P.max(axis=0))
        if kind == 'chair':
            tri_chair += len(T)
        else:
            tri_fig += len(T)
        names.append(node['name'])
        if not ok or kind == 'fig':
            log(f'  GLB {"ok " if ok else "BAD"} {node["name"]}: {txt}')
        ok_all &= ok
    extra = [k for k in ('skins', 'animations', 'textures', 'images') if js.get(k)]
    size = os.path.getsize(path)
    log(f'  GLB: {size / 1e6:.2f} MB, figure {tri_fig} tris, chair {tri_chair} tris, materials {sorted(set(mats))}, '
        f'normals {"yes" if has_normals else "NO"}, occlusion (COLOR_0) {"yes" if has_ao else "NO"}, extras {extra or "none"}')
    for k in box:
        log(f'  GLB bounds {k} (x, y up, z front): {np.round(box[k][0], 3)} .. {np.round(box[k][1], 3)}')
    ok_all &= has_normals and has_ao and not extra and set(mats) <= set(MATERIALS) and tri_fig <= 260000 and tri_chair <= 45000 and size <= 6e6
    return ok_all, dict(size=size, tri_fig=tri_fig, tri_chair=tri_chair, names=names, box=box)


def export_glb(path, objs):
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=os.path.abspath(path), export_format='GLB', use_selection=True, export_yup=True,
                              export_apply=True, export_normals=True, export_texcoords=False, export_materials='EXPORT',
                              export_animations=False, export_skins=False, export_morph=False, export_cameras=False,
                              export_lights=False, export_draco_mesh_compression_enable=False,
                              export_vertex_color='ACTIVE', export_all_vertex_colors=False)   # COLOR_0 = the baked occlusion (fig2_ao.py)


# ----------------------------------------------------------------------------------------
# landmarks for the report (glTF frame: x = figure's left, y up, z = front)
# ----------------------------------------------------------------------------------------
def gl(p):
    p = np.asarray(p, float)
    return np.array([p[0], p[2], -p[1]])


def report(B, objs_f, objs_c):
    rig, D, P, info, body = B['body'].rig, B['D'], B['P'], B['info'], B['body']
    R, Vp = B['R'], B['Vp']
    pt = lambda bone: P[rig.col[bone]]
    hm = body.w_head > 0.8
    rows = [('head centre', 0.5 * (Vp[hm].min(axis=0) + Vp[hm].max(axis=0))),
            ('chin', Vp[body.chin_i]),
            ('chest centre', 0.5 * (pt('spine01') + pt('neck01'))),
            ('pelvis centre', 0.5 * (pt('upperleg01.L') + pt('upperleg01.R')))]
    for nm, bone in (('shoulder', 'upperarm01'), ('elbow', 'lowerarm01'), ('wrist', 'wrist'), ('knee', 'lowerleg01'), ('ankle', 'foot')):
        for sfx, side in (('.L', 'left'), ('.R', 'right')):
            rows.append((f'{side} {nm}', pt(bone + sfx)))
    log('landmarks, glTF frame (x left, y up, z front), metres:')
    for nm, p in rows:
        g = gl(p)
        log(f'  {nm:14s} {g[0]:+.3f} {g[1]:+.3f} {g[2]:+.3f}')
    seat = B['chair']['chair_seat_cushion'][0].v
    log(f'  seat top: {seat[:, 2].max():.3f} at the rim, {fig2_chair.SEAT_TOP:.3f} nominal at the centre, '
        f'{Vp[(Vp[:, 1] > -0.25) & (Vp[:, 2] > 0.3), 2].min():.3f} under the body')
    log('pose: ' + ', '.join(f'{k}={np.round(v, 3).tolist() if isinstance(v, (tuple, list)) else round(v, 4)}'
                            for k, v in B['q'].items() if k in ('chest', 'pelvis', 'neck_rel', 'head_rel', 'lean_heading', 'r_elbow_u', 'r_hand_el', 'hip_z')))


VIEWS = {
    # name: (target, distance, azimuth toward the figure's left, elevation, lens)
    'three_quarter': ((0.02, -0.28, 0.56), 4.7, 40, 12, 100),
    'front':         ((0.02, -0.28, 0.56), 4.7, 0, 6, 100),
    'side':          ((0.02, -0.28, 0.56), 4.7, 90, 5, 100),
    'right':         ((0.02, -0.28, 0.56), 4.7, -90, 5, 100),
    'back':          ((0.02, -0.20, 0.56), 4.7, 180, 8, 100),
    'back_quarter':  ((0.02, -0.25, 0.56), 4.7, 140, 14, 100),
    'top':           ((0.02, -0.25, 0.55), 4.7, 0, 82, 100),
    'head_hand':     ((0.09, -0.56, 0.88), 1.75, 42, 8, 100),
    'head_front':    ((0.09, -0.56, 0.90), 1.75, -12, 2, 100),
    'left_hand':     ((0.13, -0.62, 0.50), 1.45, 52, 20, 100),
    'feet':          ((0.00, -0.36, 0.09), 1.9, 35, 16, 100),
    'hips':          ((0.03, -0.12, 0.52), 2.3, 90, 8, 100),
    'elbow':         ((0.11, -0.49, 0.60), 1.45, 78, 10, 100),
    'shoulder_neck': ((0.05, -0.42, 0.88), 1.9, 150, 28, 100),
    'back_detail':   ((0.00, -0.20, 0.72), 2.6, 165, 18, 100),
    # close inspection
    'knee_back':     ((0.13, -0.50, 0.45), 1.1, 150, -5, 100),
    'knee_inner':    ((0.00, -0.50, 0.46), 1.2, -60, 0, 100),
    'r_elbow':       ((0.11, -0.49, 0.60), 0.9, 20, 5, 100),
    'r_elbow_back':  ((0.11, -0.47, 0.62), 0.9, 200, 25, 100),
    'l_elbow':       ((0.20, -0.48, 0.68), 0.9, 110, 10, 100),
    'armpit_r':      ((-0.06, -0.47, 0.74), 1.0, -50, -10, 100),
    'right_hand':    ((0.10, -0.63, 0.80), 0.62, 55, 0, 100),
    'right_hand_b':  ((0.10, -0.63, 0.80), 0.62, -35, -15, 100),
    'left_hand_c':   ((0.11, -0.63, 0.50), 0.62, 30, 15, 100),
    'left_hand_d':   ((0.11, -0.63, 0.50), 0.62, 120, 5, 100),
    'face':          ((0.10, -0.62, 0.95), 0.75, 25, -8, 100),
    'toes':          ((0.02, -0.42, 0.04), 0.9, 20, 28, 100),
    'neck_back':     ((0.07, -0.50, 0.92), 0.9, 160, 15, 100),
    'groin':         ((0.00, -0.25, 0.55), 1.2, 0, 35, 100),
    # the head alone, all round (it is bowed and turned, so these aim at the skull itself)
    'head_l34':      ((0.10, -0.63, 0.93), 0.80, 45, 10, 100),
    'head_side':     ((0.10, -0.63, 0.93), 0.80, 90, 4, 100),
    'head_down':     ((0.10, -0.65, 0.90), 0.80, 10, -14, 100),
    'head_r34':      ((0.10, -0.63, 0.93), 0.80, -40, 8, 100),
    'head_top':      ((0.10, -0.63, 0.93), 0.80, 20, 48, 100),
    'chin_l':        ((0.10, -0.62, 0.85), 0.45, 70, 0, 100),
    'chin_r':        ((0.10, -0.62, 0.85), 0.45, -60, 5, 100),
    'chin_touch':    ((0.10, -0.615, 0.842), 0.22, 42, 8, 100),
    'chin_side':     ((0.10, -0.615, 0.850), 0.30, 90, 0, 100),
    # surface checks round the joints (bumps and creases show best in a grazing light)
    'chest':         ((0.05, -0.42, 0.86), 0.80, 35, 15, 100),
    'collar':        ((0.04, -0.44, 0.93), 0.60, 20, 35, 100),
    'r_shoulder':    ((-0.07, -0.48, 0.78), 0.80, -70, 15, 100),
    'l_shoulder':    ((0.24, -0.38, 0.90), 0.80, 70, 20, 100),
    'l_knee':        ((0.11, -0.54, 0.49), 0.80, 30, 25, 100),
    'r_knee':        ((-0.12, -0.55, 0.48), 0.80, -40, 25, 100),
    'hip_l':         ((0.14, -0.20, 0.52), 1.00, 80, 10, 100),
    'hip_r':         ((-0.14, -0.20, 0.52), 1.00, -80, 10, 100),
    'r_toe':         ((-0.10, -0.38, 0.05), 0.50, -25, 30, 100),
    'l_toe':         ((0.11, -0.44, 0.04), 0.50, 25, 30, 100),
}


def previews(outdir, views, light, res, samples):
    fig2_render.setup(res=res, samples=samples)
    (fig2_render.dramatic if light == 'dramatic' else fig2_render.studio)(center=(0, -0.25, 0.7))
    paths = []
    for name in views:
        tg, dist, az, el, lens = VIEWS[name]
        fig2_render.camera(fig2_render.orbit(tg, dist, az, el), tg, lens=lens)
        p = os.path.join(outdir, name + ('' if light == 'studio' else '_' + light) + '.png')
        t0 = time.time()
        fig2_render.render(p)
        log(f'rendered {p} in {time.time() - t0:.1f} s')
        paths.append(p)
    return paths


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []

    def opt(key, default=None):
        return argv[argv.index(key) + 1] if key in argv else default

    if opt('--open'):
        bpy.ops.wm.open_mainfile(filepath=os.path.abspath(opt('--open')))
    else:
        B = build()
        objs_f, objs_c = to_scene(B)
        ok, tris = validate_scene(objs_f + objs_c)
        log(f'scene: {"all closed" if ok else "NOT CLOSED"}; figure {sum(len(o.data.loop_triangles) for o in objs_f)} tris, '
            f'chair {sum(len(o.data.loop_triangles) for o in objs_c)} tris')
        report(B, objs_f, objs_c)
        log('ambient occlusion')
        fig2_ao.bake(objs_f + objs_c, log=log)
        if opt('--blend'):
            add_source_rig(B)
            path = os.path.abspath(opt('--blend'))
            os.makedirs(os.path.dirname(path), exist_ok=True)
            bpy.context.preferences.filepaths.save_version = 0
            bpy.ops.wm.save_as_mainfile(filepath=path, compress=True)
            log('saved', path)
        if opt('--glb'):
            assert ok, 'validation failed: not exporting'
            export_glb(opt('--glb'), objs_f + objs_c)
            ok2, _ = validate_glb(opt('--glb'))
            assert ok2, 'the exported GLB failed validation'
            log('exported', os.path.abspath(opt('--glb')))
    if opt('--previews'):
        views = opt('--views', ','.join(VIEWS)).split(',')
        previews(os.path.abspath(opt('--previews')), views, opt('--light', 'studio'), int(opt('--res', '1400')), int(opt('--samples', '96')))


if __name__ == '__main__':
    main()
