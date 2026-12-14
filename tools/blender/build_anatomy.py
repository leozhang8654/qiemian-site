# build_anatomy.py — the inside of the mannequin: a human anatomy, fitted into its shell and sat
# down in its pose, for the cut faces of the slices (src/stage/anatomy.js).
#
#   /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P tools/blender/build_anatomy.py -- \
#       --out public/models/anatomy.bin [--mh-cache FILE] [--review DIR]
#
# Needs assets-src/third_party/z-anatomy/{extract,curves}.npz (anat_extract.py, anat_curves.py) and
# the mannequin's own data (MakeHuman rest body, skeleton, pose: the same steps as build_figure2.py,
# or a cache of them made by a previous run with --mh-cache).
#
# The atlas stands in the anatomical position; the mannequin was built standing in MakeHuman's
# A-pose and then posed. So, in four steps:
#   1 fit     atlas -> the mannequin's rest body. Joint centres are found on the atlas's own bones
#             (femoral and humeral heads, knees, elbows, wrists, every finger bone, the vertebrae);
#             each limb segment is turned, stretched and moved onto the matching bone of the
#             mannequin's skeleton, the trunk and the skull are scaled into its torso and head.
#             Bones move rigidly with their segment; soft tissue blends the segments of the
#             nearest bones (organs and the brain only the trunk's and the head's).
#   2 weights every point of soft tissue takes the skin weights of the nearest points of the
#             mannequin's rest surface; every bone is bound to one bone of its skeleton by name.
#   3 pose    the same dual-quaternion skinning as the shell, plus what the shell's build did on top
#             of skinning (contacts with the seat, the folds of knees and elbows), carried inward.
#   4 shell   everything pushed inside the posed shell with room for skin, by a smooth field, bones
#             as rigid pieces; then whatever is still outside is pressed in.
# Vessels, nerves and the tubes of gut and airway travel as centre lines with a radius; the page
# makes closed tubes of them. Muscle fibres travel as a direction per vertex.
#
# Output (little-endian), read by src/stage/anatomy.js. Coordinates are the site's figure space:
# metres, +Y up, the figure facing +Z (glTF), the same space as public/models/figure.glb.
#   header  'ANAT' u32 version (2), u32 nStruct, u32 nVert, u32 nTri, u32 nLine, u32 nPoint, f32 min[3], f32 max[3],
#           f32 gut[15] (abdominal cavity: centre, three unit axes, three radii)
#   struct  u8 class[nStruct] (padded to 4)
#   verts   u16 pos[nVert*3] (quantised in the box), u16 struct[nVert], i8 fibre[nVert*4] (xyz, 0)
#   tris    u32 index[nTri*3]
#   lines   u32 start[nLine+1], u16 struct[nLine] (padded to 4)
#   points  u16 pos[nPoint*3], u16 radius[nPoint] (1/100 mm)
import bpy, sys, os, time, struct
import numpy as np
from mathutils import Vector
from mathutils.kdtree import KDTree
from mathutils.bvhtree import BVHTree

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
from anat_extract import REPRO, CHAMBER, BONE, CART, MUSCLE, DENSE, GREY, WHITE, FLUID, HEART, LUNG, ORGAN, HOLLOW, ARTERY, VEIN, NERVE, EYE, TOOTH, NAMES

ZA = os.path.join(ROOT, 'assets-src', 'third_party', 'z-anatomy')
args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
opt = lambda k, d=None: args[args.index(k) + 1] if k in args else d
OUT = opt('--out', os.path.join(ROOT, 'public', 'models', 'anatomy.bin'))
CACHE = opt('--mh-cache')
REVIEW = opt('--review')

SKIN = 0.0035          # room left between the shell and the outermost tissue (skin and a little fat), metres
SKIN_HEAD = 0.0045     # the scalp
CLASS_AXIAL = {GREY, WHITE, FLUID, HEART, LUNG, HOLLOW, EYE}


def log(*a):
    print('[anatomy]', *a, flush=True)


def unit(v):
    v = np.asarray(v, float)
    return v / np.linalg.norm(v, axis=-1, keepdims=True)


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


# ------------------------------------------------------------------------------------------
# the mannequin
# ------------------------------------------------------------------------------------------
def mannequin():
    if CACHE and os.path.exists(CACHE):
        log('mannequin from cache', CACHE)
        return dict(np.load(CACHE, allow_pickle=False))
    import fig2_base, fig2_pose, fig2_chair
    from fig2_carve import Subdiv
    R = fig2_base.build_rest(os.path.join(ZA, '..', 'makehuman'), log=lambda *a: None)
    Vp, q, D, P, info, body = fig2_pose.pose_body(R, fig2_chair.seat_z, log=lambda *a: None)
    sd = Subdiv(len(R['V']), R['F'])
    X1, W1, P1 = sd.apply(R['V']), sd.apply(R['W']), sd.apply(Vp)
    Xh, Nh, share = fig2_base.head_snap(R, X1, W1)
    hb = body.rig.col['head']
    Ph = (Xh - body.rig.head[hb]) @ D[hb].T + P[hb]
    P1 = P1 + share[:, None] * (Ph - P1)
    X1 = X1 + share[:, None] * (Xh - X1)
    P1 = fig2_pose.calm_subdivided(P1, sd.faces, W1, R['names'], keep=share)
    tri = lambda F: np.array([[f[0], f[i], f[i + 1]] for f in F for i in range(1, len(f) - 1)])
    M = dict(names=np.array(R['names']), head=body.rig.head, tail=body.rig.tail, D=D, P=P, X1=X1, P1=P1, W1=W1, F1=tri(sd.faces))
    if CACHE:
        np.savez_compressed(CACHE, **M)
    return M


# ------------------------------------------------------------------------------------------
# the atlas
# ------------------------------------------------------------------------------------------
class Atlas:
    def __init__(self):
        c = np.load(os.path.join(ZA, 'curves.npz'))
        lines = set(str(n) for n in c['names'])
        lite = os.path.join(ZA, 'extract_lite.npz')
        if os.path.exists(lite) and os.path.getmtime(lite) > os.path.getmtime(os.path.join(ZA, 'extract.npz')):
            d = np.load(lite)
        else:
            d = thin(np.load(os.path.join(ZA, 'extract.npz')), lines)
            np.savez_compressed(lite, **d)
        self.V = d['V'].astype(np.float64)
        self.F = d['F']
        self.names = [str(n) for n in d['names']]
        info = d['info']
        self.cls = info[:, 0].astype(int)
        self.v0, self.nv, self.nf = info[:, 1], info[:, 2], info[:, 3]
        self.f0 = np.r_[0, np.cumsum(self.nf)[:-1]]
        self.idx = {n: i for i, n in enumerate(self.names)}
        self.LP, self.LR = c['P'].astype(np.float64), c['R'].astype(np.float64)
        self.lnames = [str(n) for n in c['names']]
        li = c['info']
        self.lcls, self.l0, self.ln = li[:, 0].astype(int), li[:, 1], li[:, 2]
        # a few helper curves of the atlas sit away from the body (a ciliary body a metre off): out
        far = np.array([np.abs(self.LP[a:a + n, 0]).max() > 0.45 or any(k in nm.lower() for k in REPRO)
                        for a, n, nm in zip(self.l0, self.ln, self.lnames)])
        if far.any():
            keep = ~far
            P, R = [], []
            l0 = []
            k = 0
            for a, n in zip(self.l0[keep], self.ln[keep]):
                P.append(self.LP[a:a + n]); R.append(self.LR[a:a + n]); l0.append(k); k += n
            self.LP, self.LR = np.concatenate(P), np.concatenate(R)
            self.lnames = [n for n, f in zip(self.lnames, far) if not f]
            self.lcls, self.ln, self.l0 = self.lcls[keep], self.ln[keep], np.array(l0)

    def pts(self, name):
        i = self.idx[name]
        return self.V[self.v0[i]:self.v0[i] + self.nv[i]]

    def has(self, name):
        return name in self.idx


# what of each tissue is kept for the page (of what anat_extract.py kept): a section needs
# outlines, not the atlas's surface detail
THIN = {CHAMBER: 0.4, BONE: 0.45, CART: 0.3, MUSCLE: 0.32, DENSE: 0.2, GREY: 0.3, WHITE: 0.18, FLUID: 0.5, HEART: 0.35, LUNG: 0.5,
        ORGAN: 0.35, HOLLOW: 0.3, ARTERY: 0.3, VEIN: 0.3, NERVE: 0.3, EYE: 0.25, TOOTH: 0.3}


# sheets of connective tissue: in the atlas they are thin shells or open surfaces wrapped round
# whole limbs and cavities; in a section they would fill everything they enclose
SHEETS = ('fascia', 'aponeuro', 'tract', 'septum', 'retinacul', 'linea alba', 'membrane', 'capsule', 'sheath', 'ligamenta flava')


CHAMBERS = {'Left ventricle': 0.010, 'Right ventricle': 0.0045, 'Left atrium': 0.003, 'Right atrium': 0.0028}


def offset_in(v, f, t):
    """Every vertex moved inward along its (smoothed) normal by t."""
    a, b, c = v[f[:, 0]], v[f[:, 1]], v[f[:, 2]]
    fn = np.cross(b - a, c - a)
    vn = np.zeros_like(v, dtype=np.float64)
    for k in range(3):
        np.add.at(vn, f[:, k], fn)
    E = np.concatenate([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]])
    for _ in range(4):                                  # smooth the normals so the offset does not fold
        acc = vn.copy()
        np.add.at(acc, E[:, 0], vn[E[:, 1]])
        np.add.at(acc, E[:, 1], vn[E[:, 0]])
        vn = acc
    vn /= np.maximum(np.linalg.norm(vn, axis=1, keepdims=True), 1e-12)
    return (v - vn * t).astype(np.float32)


def close_holes(v, f, force=False):
    """Close the small holes of a surface (mirror seams, decimation leftovers). A surface with a
    large opening is an open sheet: (v, f, False)."""
    import bmesh
    bm = bmesh.new()
    vs = [bm.verts.new(p) for p in v]
    for t in f:
        try:
            bm.faces.new([vs[k] for k in t])
        except ValueError:
            pass
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    ext = np.ptp(v, axis=0).max()
    loops = []
    seen = set()
    for e in bm.edges:
        if not e.is_boundary or e.index in seen:
            continue
        # walk the loop this edge belongs to
        length, cur, start, guard = 0.0, e, e.verts[0], 0
        vert = e.verts[1]
        seen.add(e.index)
        length += e.calc_length()
        while vert != start and guard < 100000:
            guard += 1
            nxt = next((x for x in vert.link_edges if x.is_boundary and x.index not in seen), None)
            if nxt is None:
                break
            seen.add(nxt.index)
            length += nxt.calc_length()
            vert = nxt.other_vert(vert)
        loops.append(length)
    if loops and max(loops) > 0.6 * ext and not force:
        bm.free()
        return v, f, False
    bmesh.ops.holes_fill(bm, edges=[e for e in bm.edges if e.is_boundary], sides=0)
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bm.verts.ensure_lookup_table()
    v2 = np.array([x.co[:] for x in bm.verts], dtype=np.float32)
    f2 = np.array([[x.index for x in t.verts] for t in bm.faces], dtype=np.int32)
    bm.free()
    return v2, f2, True


def thin(d, lines):
    """Drop the tube meshes that also came as centre lines, and thin every structure."""
    V, F, names, info, kind = d['V'], d['F'], [str(n) for n in d['names']], d['info'], [str(k) for k in d['kind']]
    f0 = np.r_[0, np.cumsum(info[:, 3])[:-1]]
    Vs, Fs, keep_n, keep_i = [], [], [], []
    dropped = []
    nv = 0
    t0 = time.time()
    for i, n in enumerate(names):
        c, v0, cnt, nf, nb = info[i]
        if kind[i] == 'CURVE' and n in lines:
            continue
        nl = n.lower()
        if (int(c) == DENSE and any(k in nl for k in SHEETS)) or any(k in nl for k in REPRO):
            dropped.append(n); continue
        v = V[v0:v0 + cnt]
        f = F[f0[i]:f0[i] + nf] - v0
        if nb:
            v, f, ok = close_holes(v, f, force=int(c) != DENSE)
            if not ok:
                dropped.append(n); continue
        nf = len(f)
        target = max(40, int(nf * THIN[int(c)]))
        if nf > target:
            me = bpy.data.meshes.new('t')
            me.from_pydata(v.tolist(), [], f.tolist())
            ob = bpy.data.objects.new('t', me)
            bpy.context.scene.collection.objects.link(ob)
            md = ob.modifiers.new('d', 'DECIMATE')
            md.ratio = target / nf
            md.use_collapse_triangulate = True
            dg = bpy.context.evaluated_depsgraph_get()
            ev = ob.evaluated_get(dg)
            m2 = ev.to_mesh()
            v = np.array([x.co[:] for x in m2.vertices], dtype=np.float32)
            f = np.array([p.vertices[:] for p in m2.polygons if len(p.vertices) == 3], dtype=np.int32)
            ev.to_mesh_clear()
            bpy.data.objects.remove(ob)
            bpy.data.meshes.remove(me)
        if len(f) == 0:
            continue
        # outward: the page tells inside from outside by which way the surfaces face
        a, b_, c_ = v[f[:, 0]], v[f[:, 1]], v[f[:, 2]]
        if np.einsum('ij,ij->i', a, np.cross(b_, c_)).sum() < 0:
            f = f[:, [0, 2, 1]]
        Vs.append(v); Fs.append(f + nv)
        keep_n.append(n); keep_i.append((c, nv, len(v), len(f), nb))
        nv += len(v)
        if n in CHAMBERS:
            # the blood inside: the chamber's own outline, taken in by the thickness of its wall
            vl = offset_in(v, f, CHAMBERS[n])
            Vs.append(vl); Fs.append(f + nv)
            keep_n.append(n + ' (cavity)'); keep_i.append((CHAMBER, nv, len(vl), len(f), 0))
            nv += len(vl)
    out = dict(V=np.concatenate(Vs), F=np.concatenate(Fs), names=np.array(keep_n), info=np.array(keep_i, dtype=np.int64))
    log(f'left out (open sheets): {len(dropped)}: ' + '; '.join(dropped))
    log(f'thinned to {len(keep_n)} structures, {len(out["V"])} vertices, {len(out["F"])} triangles in {time.time() - t0:.0f} s')
    return out


def sphere_fit(P):
    A = np.c_[2 * P, np.ones(len(P))]
    b = (P * P).sum(1)
    x = np.linalg.lstsq(A, b, rcond=None)[0]
    return x[:3]


def axis_ends(P, toward):
    """The two ends of a long bone along its main axis; the first is the one nearer `toward`."""
    c = P.mean(0)
    u = np.linalg.svd(P - c, full_matrices=False)[2][0]
    t = (P - c) @ u
    lo, hi = c + u * np.percentile(t, 1.5), c + u * np.percentile(t, 98.5)
    return (lo, hi) if np.linalg.norm(lo - toward) < np.linalg.norm(hi - toward) else (hi, lo)


ORD = ['first', 'second', 'third', 'fourth', 'fifth']


def atlas_joints(A):
    J = {}
    for s in ('l', 'r'):
        sg = 1 if s == 'l' else -1
        H = A.pts(f'Humerus.{s}')
        top = H[H[:, 2] > H[:, 2].max() - 0.045]
        top = top[sg * top[:, 0] < np.median(sg * top[:, 0])]
        J[f'shoulder.{s}'] = sphere_fit(top)
        J[f'elbow.{s}'] = H[H[:, 2] < H[:, 2].min() + 0.022].mean(0)
        J[f'wrist.{s}'] = A.pts(f'Lunate bone.{s}').mean(0)
        Fm = A.pts(f'Femur.{s}')
        top = Fm[Fm[:, 2] > Fm[:, 2].max() - 0.06]
        top = top[sg * top[:, 0] < np.percentile(sg * top[:, 0], 40)]
        J[f'hip.{s}'] = sphere_fit(top)
        Tb = A.pts(f'Tibia.{s}')
        J[f'knee.{s}'] = 0.5 * (Fm[Fm[:, 2] < Fm[:, 2].min() + 0.02].mean(0) + Tb[Tb[:, 2] > Tb[:, 2].max() - 0.015].mean(0))
        J[f'ankle.{s}'] = A.pts(f'Talus.{s}').mean(0)
        J[f'ball.{s}'] = axis_ends(A.pts(f'Second metatarsal bone.{s}'), J[f'ankle.{s}'])[1]
        C = A.pts(f'Clavicle.{s}')
        J[f'clav0.{s}'] = C[np.argmin(sg * C[:, 0])]
        J[f'clav1.{s}'] = C[np.argmax(sg * C[:, 0])]
        J[f'mc3.{s}'] = axis_ends(A.pts(f'Third metacarpal bone.{s}'), J[f'wrist.{s}'])[1]
        J[f'thumb.{s}'] = A.pts(f'First metacarpal bone.{s}').mean(0)
    for v in ['C3', 'C4', 'C5', 'C6', 'C7', 'T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9', 'T10', 'T11', 'T12', 'L1', 'L2', 'L3', 'L4', 'L5']:
        J[v] = A.pts(f'Vertebra {v}').mean(0)
    J['C1'] = A.pts('Atlas (C1)').mean(0)
    J['C2'] = A.pts('Axis (C2)').mean(0)
    J['sacrum'] = A.pts('Sacrum').mean(0)
    return J


# which bone of the mannequin each bone of the atlas rides on, and the segment it is fitted by
def bone_binding(name):
    n = name.lower()
    s = name[-1] if name[-2:] in ('.l', '.r') else None
    S = s.upper() if s else None
    if s:
        if n.startswith('humerus'):
            return f'uarm.{s}', f'upperarm01.{S}'
        if n.startswith(('radius', 'ulna')):
            return f'farm.{s}', f'lowerarm01.{S}'
        if n.startswith(('femur',)):
            return f'thigh.{s}', f'upperleg01.{S}'
        if n.startswith(('tibia', 'fibula', 'patella')):
            return f'shin.{s}', f'lowerleg01.{S}'
        if n.startswith(('talus', 'calcaneus', 'navicular', 'cuboid')) or 'cuneiform' in n or 'metatarsal' in n or 'sesamoid bones of foot' in n:
            return f'foot.{s}', f'foot.{S}'
        if 'of foot' in n and 'phalanx' in n:
            return f'foot.{s}', f'toecap.{S}'
        if n.startswith('clavicle'):
            return f'girdle.{s}', f'clavicle.{S}'
        if n.startswith('scapula'):
            return f'girdle.{s}', f'shoulder01.{S}'
        if n.startswith('hip bone'):
            return 'trunk', f'pelvis.{S}'
        for k, o in enumerate(ORD):
            if n.startswith(f'{o} metacarpal'):
                mh = f'finger1-1.{S}' if k == 0 else f'metacarpal{k}.{S}'
                return f'mc{k}.{s}', mh
            if 'of hand' in n and f'of {o} finger' in n:
                part = 'proximal' if n.startswith('proximal') else 'middle' if n.startswith('middle') else 'distal'
                if k == 0:
                    j = 2 if part == 'proximal' else 3
                else:
                    j = {'proximal': 1, 'middle': 2, 'distal': 3}[part]
                return f'ph{k}{part[0]}.{s}', f'finger{k + 1}-{j}.{S}'
        if any(c in n for c in ('scaphoid', 'lunate', 'triquetrum', 'pisiform', 'trapezium', 'trapezoid', 'capitate', 'hamate', 'sesamoid')):
            return f'hand.{s}', f'wrist.{S}'
    if n.startswith(('sacrum', 'coccyx')):
        return 'trunk', 'spine05'
    if n.startswith('mandible') or 'tooth' in n or 'incisor' in n or 'molar' in n or 'canine' in n:
        return 'head', 'jaw'
    if n.startswith('hyoid'):
        return 'neck', 'neck03'
    if n.startswith('atlas') or n.startswith('axis'):
        return 'neck', 'neck03'
    if n.startswith('vertebra c'):
        return 'neck', None              # by height
    if n.startswith(('vertebra', 'manubrium', 'body of sternum', 'xiphoid')) or 'rib' in n or 'costal' in n:
        return 'trunk', None             # by height / rib number
    return 'head', 'head'                # the skull


PARTS = ['axial', 'girdle.l', 'girdle.r', 'arm.l', 'arm.r', 'leg.l', 'leg.r']


def part_of_seg(key):
    if key in ('trunk', 'neck', 'head'):
        return 'axial'
    s = key[-1]
    if key.startswith('girdle'):
        return 'girdle.' + s
    if key.startswith(('thigh', 'shin', 'foot')):
        return 'leg.' + s
    return 'arm.' + s


def part_of_bone(n):
    s = n[-1].lower() if n[-2:] in ('.L', '.R') else None
    if s is None:
        return 'axial'
    if n.startswith(('clavicle', 'shoulder01')):
        return 'girdle.' + s
    if n.startswith(('upperarm', 'lowerarm', 'wrist', 'metacarpal', 'finger')):
        return 'arm.' + s
    if n.startswith(('upperleg', 'lowerleg', 'foot', 'toe')):
        return 'leg.' + s
    return 'axial'


RIBS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth']


# ------------------------------------------------------------------------------------------
# step 1: fit
# ------------------------------------------------------------------------------------------
class Seg:
    """An affine map atlas -> rest body: x' = M x + b."""

    def __init__(self, M, b):
        self.M, self.b = np.asarray(M, float), np.asarray(b, float)

    def __call__(self, X):
        return X @ self.M.T + self.b

    @staticmethod
    def between(hA, tA, refA, hM, tM, refM, radial=1.0):
        def frame(h, t, ref):
            a = unit(t - h)
            r = unit(ref - a * (ref @ a))
            return np.stack([a, r, np.cross(a, r)], 1)
        FA, FM = frame(hA, tA, refA), frame(hM, tM, refM)
        s = np.linalg.norm(tM - hM) / np.linalg.norm(tA - hA)
        M = FM @ np.diag([s, radial, radial]) @ FA.T
        return Seg(M, hM - M @ hA)


WIDTH_SET = ('intercostal', 'oblique', 'transversus', 'rectus abdominis', 'quadratus lumborum', 'iliocostalis', 'longissimus',
             'serratus posterior', 'gluteus', 'iliacus', 'psoas')
DEPTH_SET = WIDTH_SET + ('pectoralis', 'trapezius', 'latissimus', 'spinalis', 'multifid', 'rhomboid', 'serratus anterior', 'erector')


class TrunkMap:
    """The trunk, band by band up the body: each band of the atlas's torso is scaled across and
    from front to back onto the mannequin's torso at the same height, the bands blended smoothly.
    Width is read from the ribs, the trunk's own muscles and the pelvis (not the shoulders), depth
    from all of the trunk's muscles; the mannequin's torso is its skin weighted to the spine and pelvis."""

    def __init__(self, A, Mq, hipA, hipM, sz):
        names = list(Mq['names'])
        self.hipA, self.hipM, self.sz = hipA, hipM, sz
        X1, W1 = Mq['X1'], Mq['W1']
        torso = X1[W1[:, [i for i, n in enumerate(names) if n.startswith(('spine', 'pelvis', 'root'))]].sum(1) > 0.5]
        pick = lambda keys: np.concatenate([A.pts(n) for n in A.names
                                            if (A.cls[A.idx[n]] == MUSCLE and any(k in n.lower() for k in keys))
                                            or (A.cls[A.idx[n]] == BONE and bone_binding(n)[0] == 'trunk')])
        Pw, Pd = pick(WIDTH_SET), pick(DEPTH_SET)
        zs = np.arange(hipA[2] - 0.16, hipA[2] + 0.62, 0.02)
        rows = []
        for z in zs:
            w = Pw[np.abs(Pw[:, 2] - z) < 0.015]
            dd = Pd[(np.abs(Pd[:, 2] - z) < 0.015) & (np.abs(Pd[:, 0]) < 0.08)]
            zm = hipM[2] + (z - hipA[2]) * sz
            tm = torso[np.abs(torso[:, 2] - zm) < 0.015]
            tmc = tm[np.abs(tm[:, 0]) < 0.08 * max(1.0, 1.0)]
            if len(w) < 20 or len(dd) < 20 or len(tm) < 20 or len(tmc) < 10:
                rows.append([np.nan] * 5)
                continue
            hxA = np.percentile(np.abs(w[:, 0]), 99)
            hxM = np.percentile(np.abs(tm[:, 0]), 99) - SKIN
            rows.append([hxM / hxA, np.percentile(dd[:, 1], 1), np.percentile(dd[:, 1], 99),
                         np.percentile(tmc[:, 1], 1) + SKIN, np.percentile(tmc[:, 1], 99) - SKIN])
        R = np.array(rows)
        for j in range(5):                                  # fill gaps, then smooth over five bands
            ok = ~np.isnan(R[:, j])
            R[:, j] = np.interp(zs, zs[ok], R[ok, j])
            R[:, j] = np.convolve(np.pad(R[:, j], 2, mode='edge'), np.ones(5) / 5, mode='valid')
        # above the armpits the torso's width is no longer the ribcage's: hold the last good scale
        top = zs > hipA[2] + 0.42
        R[top, 0] = R[~top, 0][-1]
        R[:, 0] = np.clip(R[:, 0], 0.7, 1.3)
        self.zs, self.R = zs, R
        log('  trunk bands: width x' + ' '.join(f'{v:.2f}' for v in R[::4, 0]))

    def __call__(self, X):
        z = X[:, 2]
        g = lambda j: np.interp(z, self.zs, self.R[:, j])
        sx, yfA, ybA, yfM, ybM = g(0), g(1), g(2), g(3), g(4)
        out = np.empty_like(X)
        out[:, 0] = self.hipM[0] + sx * (X[:, 0] - self.hipA[0])
        out[:, 1] = yfM + (X[:, 1] - yfA) * (ybM - yfM) / (ybA - yfA)
        out[:, 2] = self.hipM[2] + (z - self.hipA[2]) * self.sz
        return out


def fit_segments(A, J, Mq):
    names = list(Mq['names'])
    col = {n: i for i, n in enumerate(names)}
    H, T = Mq['head'], Mq['tail']
    h = lambda b: H[col[b]]
    X1, W1 = Mq['X1'], Mq['W1']
    segs = {}
    # trunk: scaled per axis so that hips and shoulders land on the mannequin's
    hipA = 0.5 * (J['hip.l'] + J['hip.r']); hipM = 0.5 * (h('upperleg01.L') + h('upperleg01.R'))
    shA = 0.5 * (J['shoulder.l'] + J['shoulder.r']); shM = 0.5 * (h('upperarm01.L') + h('upperarm01.R'))
    sz = (shM[2] - hipM[2]) / (shA[2] - hipA[2])
    segs['trunk'] = TrunkMap(A, Mq, hipA, hipM, sz)
    # head: the skull into the mannequin's head, less the scalp
    skull = np.concatenate([A.pts(n) for n in A.names if A.cls[A.idx[n]] == BONE and bone_binding(n)[0] == 'head'])
    face = [i for i, n in enumerate(names) if n in ('head', 'jaw') or n.startswith(('oris', 'levator', 'oculi', 'orbicularis', 'risorius', 'temporalis', 'special', 'tongue', 'eye'))]
    headM = X1[W1[:, face].sum(1) > 0.6]
    lo, hi = skull.min(0), skull.max(0)
    loM, hiM = headM.min(0) + SKIN_HEAD, headM.max(0) - SKIN_HEAD
    # nearly the same scale every way (a skull keeps its shape); the top and the back of the head
    # set it in place, the face of the mannequin being only a smooth mask
    sh = (hiM - loM) / (hi - lo)
    si = min(sh[0], sh[2])
    sh = np.array([si, min(sh[1], si * 1.04), si])
    Sh = np.diag(sh)
    bh = np.array([0.5 * (loM[0] + hiM[0]), hiM[1], hiM[2]]) - Sh @ np.array([0.5 * (lo[0] + hi[0]), hi[1], hi[2]])
    segs['head'] = Seg(Sh, bh)
    log(f'  skull scaled {np.round(sh, 3)}')
    fwd = np.array([0.0, -1.0, 0.0])
    up = np.array([0.0, 0.0, 1.0])
    segs['neck'] = Seg.between(J['T1'], J['C1'], fwd, h('neck01'), h('head'), fwd)
    for s, S_ in (('l', 'L'), ('r', 'R')):
        segs[f'uarm.{s}'] = Seg.between(J[f'shoulder.{s}'], J[f'elbow.{s}'], fwd, h(f'upperarm01.{S_}'), h(f'lowerarm01.{S_}'), fwd)
        # forearm and hand: turned so the thumb side matches
        thA = J[f'thumb.{s}'] - J[f'wrist.{s}']
        thM = h(f'finger1-1.{S_}') - h(f'wrist.{S_}')
        segs[f'farm.{s}'] = Seg.between(J[f'elbow.{s}'], J[f'wrist.{s}'], thA, h(f'lowerarm01.{S_}'), h(f'wrist.{S_}'), thM)
        segs[f'hand.{s}'] = Seg.between(J[f'wrist.{s}'], J[f'mc3.{s}'], thA, h(f'wrist.{S_}'), h(f'finger3-1.{S_}'), thM)
        segs[f'thigh.{s}'] = Seg.between(J[f'hip.{s}'], J[f'knee.{s}'], fwd, h(f'upperleg01.{S_}'), h(f'lowerleg01.{S_}'), fwd)
        segs[f'shin.{s}'] = Seg.between(J[f'knee.{s}'], J[f'ankle.{s}'], fwd, h(f'lowerleg01.{S_}'), h(f'foot.{S_}'), fwd)
        segs[f'foot.{s}'] = Seg.between(J[f'ankle.{s}'], J[f'ball.{s}'], up, h(f'foot.{S_}'), h(f'toecap.{S_}'), up)
        # each finger bone onto its own bone of the mannequin
        for n in A.names:
            if A.cls[A.idx[n]] != BONE or not n.endswith('.' + s):
                continue
            seg, mh = bone_binding(n)
            if seg.startswith(('mc', 'ph')) and seg not in segs:
                a0, a1 = axis_ends(A.pts(n), J[f'wrist.{s}'])
                i = col[mh]
                segs[seg] = Seg.between(a0, a1, thA, H[i], T[i], thM, radial=np.linalg.norm(T[i] - H[i]) / np.linalg.norm(a1 - a0))
    return segs


def girdle_fn(segs, J, Mq, s):
    """Clavicle and scapula: the trunk's map, slid out toward the mannequin's shoulder joint,
    more the further from the breastbone."""
    col = {n: i for i, n in enumerate(Mq['names'])}
    S_ = s.upper()
    tr = segs['trunk']
    delta = Mq['head'][col[f'upperarm01.{S_}']] - tr(J[f'shoulder.{s}'][None])[0]
    delta[2] = min(delta[2], 0.01)
    x0, x1 = abs(J[f'clav0.{s}'][0]), abs(J[f'shoulder.{s}'][0])
    return lambda X: tr(X) + delta[None] * smoothstep(x0, x1, np.abs(X[:, 0]))[:, None], delta


# ------------------------------------------------------------------------------------------
# small tools
# ------------------------------------------------------------------------------------------
def kd(P):
    t = KDTree(len(P))
    for i, p in enumerate(P):
        t.insert(p, i)
    t.balance()
    return t


def knn(tree, Q, k):
    """k nearest for every row of Q: indices and distances (k x n arrays), deduplicated on a 2 mm grid."""
    key = np.round(Q / 0.002).astype(np.int64)
    uk, inv = np.unique(key, axis=0, return_inverse=True)
    inv = inv.ravel()
    rep = np.zeros(len(uk), dtype=np.int64)
    rep[inv] = np.arange(len(Q))
    I = np.zeros((len(uk), k), dtype=np.int64)
    Dd = np.zeros((len(uk), k))
    for j, q in enumerate(Q[rep]):
        r = tree.find_n(q, k)
        for m, (co, i, d) in enumerate(r):
            I[j, m] = i
            Dd[j, m] = d
        for m in range(len(r), k):
            I[j, m], Dd[j, m] = I[j, 0], 1e9
    return I[inv], Dd[inv]


def quat(Rm):
    w = np.sqrt(max(1e-12, 1 + Rm[0, 0] + Rm[1, 1] + Rm[2, 2])) / 2
    if w > 1e-3:
        return np.array([w, (Rm[2, 1] - Rm[1, 2]) / (4 * w), (Rm[0, 2] - Rm[2, 0]) / (4 * w), (Rm[1, 0] - Rm[0, 1]) / (4 * w)])
    from mathutils import Matrix
    q = Matrix(Rm.tolist()).to_quaternion()
    return np.array([q.w, q.x, q.y, q.z])


def qmul(a, b):
    aw, ax, ay, az = a[..., 0], a[..., 1], a[..., 2], a[..., 3]
    bw, bx, by, bz = b[..., 0], b[..., 1], b[..., 2], b[..., 3]
    return np.stack([aw * bw - ax * bx - ay * by - az * bz, aw * bx + ax * bw + ay * bz - az * by,
                     aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw], -1)


def dqs(X, I, Wt, D, P, head):
    """Dual-quaternion skinning with the k strongest bones of every point (I, Wt: n x k)."""
    nb = len(D)
    qr = np.array([quat(D[b]) for b in range(nb)])
    t = P - np.einsum('bij,bj->bi', D, head)
    qd = 0.5 * qmul(np.c_[np.zeros(nb), t], qr)
    sign = np.sign((qr[I] * qr[I[:, :1]]).sum(-1))
    sign[sign == 0] = 1
    w = Wt * sign
    Qr = (w[..., None] * qr[I]).sum(1)
    Qd = (w[..., None] * qd[I]).sum(1)
    n = np.linalg.norm(Qr, axis=1, keepdims=True)
    Qr, Qd = Qr / n, Qd / n
    conj = Qr * np.array([1.0, -1, -1, -1])
    tv = 2 * qmul(Qd, conj)[:, 1:]
    w_, x, y, z = Qr.T
    R = np.empty((len(X), 3, 3))
    R[:, 0, 0] = 1 - 2 * (y * y + z * z); R[:, 0, 1] = 2 * (x * y - w_ * z); R[:, 0, 2] = 2 * (x * z + w_ * y)
    R[:, 1, 0] = 2 * (x * y + w_ * z); R[:, 1, 1] = 1 - 2 * (x * x + z * z); R[:, 1, 2] = 2 * (y * z - w_ * x)
    R[:, 2, 0] = 2 * (x * z - w_ * y); R[:, 2, 1] = 2 * (y * z + w_ * x); R[:, 2, 2] = 1 - 2 * (x * x + y * y)
    return np.einsum('nij,nj->ni', R, X) + tv


def topk(Wfull, k=4):
    I = np.argsort(-Wfull, axis=1)[:, :k]
    Wt = np.take_along_axis(Wfull, I, 1)
    Wt = Wt / np.maximum(Wt.sum(1, keepdims=True), 1e-9)
    return I, Wt


class Field:
    """A displacement field on a 5 mm grid: splat, blur, read back."""

    def __init__(self, lo, hi, h=0.005):
        self.lo, self.h = lo - 4 * h, h
        self.n = np.ceil((hi - lo) / h).astype(int) + 9

    def cells(self, X):
        g = (X - self.lo) / self.h
        return np.clip(np.floor(g).astype(int), 0, self.n - 2), g

    def build(self, X, U, rad=3):
        num = np.zeros(tuple(self.n) + (3,))
        wt = np.zeros(tuple(self.n))
        c, _ = self.cells(X)
        np.add.at(num, (c[:, 0], c[:, 1], c[:, 2]), U)
        np.add.at(wt, (c[:, 0], c[:, 1], c[:, 2]), 1.0)
        for _ in range(3):
            for ax in range(3):
                num = box(num, rad, ax)
                wt = box(wt, rad, ax)
        one = np.zeros((2 * rad * 3 + 3,) * 3)
        one[(3 * rad + 1,) * 3] = 1
        for _ in range(3):
            for ax in range(3):
                one = box(one, rad, ax)
        peak = one.max()
        self.U = num / np.maximum(wt, peak)[..., None]

    def __call__(self, X):
        c, g = self.cells(X)
        f = g - c
        out = np.zeros((len(X), 3))
        for dx in (0, 1):
            for dy in (0, 1):
                for dz in (0, 1):
                    w = (f[:, 0] if dx else 1 - f[:, 0]) * (f[:, 1] if dy else 1 - f[:, 1]) * (f[:, 2] if dz else 1 - f[:, 2])
                    out += w[:, None] * self.U[c[:, 0] + dx, c[:, 1] + dy, c[:, 2] + dz]
        return out


def box(a, r, ax):
    c = np.cumsum(np.pad(a, [(r + 1, r) if i == ax else (0, 0) for i in range(a.ndim)]), axis=ax)
    n = a.shape[ax]
    hi = np.take(c, np.arange(2 * r + 1, 2 * r + 1 + n), axis=ax)
    lo = np.take(c, np.arange(0, n), axis=ax)
    return (hi - lo) / (2 * r + 1)


# ------------------------------------------------------------------------------------------
# the build
# ------------------------------------------------------------------------------------------
def build():
    t0 = time.time()
    Mq = mannequin()
    names = list(Mq['names'])
    col = {n: i for i, n in enumerate(names)}
    A = Atlas()
    log(f'atlas: {len(A.names)} structures, {len(A.V)} vertices, {len(A.LP)} centre-line points; mannequin ready in {time.time() - t0:.0f} s')

    # every point we move: mesh vertices, then centre-line points
    nV = len(A.V)
    X = np.concatenate([A.V, A.LP])
    sid = np.concatenate([np.repeat(np.arange(len(A.names)), A.nv), len(A.names) + np.repeat(np.arange(len(A.lnames)), A.ln)])
    cls_s = np.concatenate([A.cls, A.lcls])                          # class per structure (meshes, then lines)
    snames = A.names + A.lnames
    cls = cls_s[sid]

    # ---- 1 fit
    J = atlas_joints(A)
    segs = fit_segments(A, J, Mq)
    gfn = {}
    for s in ('l', 'r'):
        gfn[s], dl = girdle_fn(segs, J, Mq, s)
        log(f'  shoulder girdle {s}: slid {np.round(dl * 1000)} mm')
    seg_of = {}
    mh_of = {}
    for i, n in enumerate(A.names):
        if A.cls[i] in (BONE, TOOTH):
            seg_of[i], mh_of[i] = bone_binding(n)
    # bones that ride on a spine bone by their height: decided once they are in the rest body
    seg_keys = sorted(set(seg_of.values()))
    apply_seg = lambda key, P: gfn[key[-1]](P) if key.startswith('girdle') else segs[key](P)

    Xr = np.zeros_like(X)
    isbone = np.isin(sid, [i for i in seg_of])
    for i, key in seg_of.items():
        a, b = A.v0[i], A.v0[i] + A.nv[i]
        Xr[a:b] = apply_seg(key, X[a:b])
    # soft tissue: blend of the segments of the nearest bones
    bone_ids = [i for i in seg_of]
    BP = np.concatenate([A.pts(A.names[i])[::2] for i in bone_ids])
    Bseg = np.concatenate([np.full(len(A.pts(A.names[i])[::2]), seg_keys.index(seg_of[i])) for i in bone_ids])
    axial_keys = [k for k in seg_keys if k in ('trunk', 'neck', 'head')]
    ax_mask = np.isin(Bseg, [seg_keys.index(k) for k in axial_keys])
    tree_all, tree_ax = kd(BP), kd(BP[ax_mask])
    Bseg_ax = Bseg[ax_mask]
    soft = ~isbone
    axial_s = np.array([(c in CLASS_AXIAL) or (c == ORGAN and i < len(A.names) and not snames[i].lower().endswith(('nodes', 'node', 'node)', 'nodes)')))
                        or (c in (GREY, WHITE, DENSE) and ('spinal' in snames[i].lower() or 'falx' in snames[i].lower()))
                        for i, c in enumerate(cls_s)])
    sig = 0.012
    share = np.zeros((len(X), len(PARTS)))                           # how much of each body part a point belongs to
    for i, key in seg_of.items():
        share[A.v0[i]:A.v0[i] + A.nv[i], PARTS.index(part_of_seg(key))] = 1
    for mask, tree, lab in ((soft & ~axial_s[sid], tree_all, Bseg), (soft & axial_s[sid], tree_ax, Bseg_ax)):
        Q = X[mask]
        I, Dd = knn(tree, Q, 6)
        L = lab[I]
        w = np.exp(-(Dd - Dd[:, :1]) / sig)
        out = np.zeros_like(Q)
        tot = np.zeros(len(Q))
        for k in np.unique(L):
            wk = (w * (L == k)).sum(1)
            sel = wk > 1e-4
            if sel.any():
                out[sel] += wk[sel, None] * apply_seg(seg_keys[k], Q[sel])
                tot[sel] += wk[sel]
                sh = np.zeros(len(Q)); sh[sel] = wk[sel]
                share[np.flatnonzero(mask), PARTS.index(part_of_seg(seg_keys[k]))] += sh
        Xr[mask] = out / tot[:, None]
    share /= np.maximum(share.sum(1, keepdims=True), 1e-9)
    log(f'1 fit done ({time.time() - t0:.0f} s)')

    # spine bones by height in the rest body; ribs by the vertebra they meet
    spine = ['spine05', 'spine04', 'spine03', 'spine02', 'spine01', 'neck01', 'neck02', 'neck03']
    def spine_bone(z):
        for b in spine[::-1]:
            if z >= Mq['head'][col[b]][2]:
                return b
        return 'spine05'
    vz = {}
    for i, n in enumerate(A.names):
        if i in mh_of and mh_of[i] is None:
            a, b = A.v0[i], A.v0[i] + A.nv[i]
            if n.startswith('Vertebra'):
                mh_of[i] = spine_bone(Xr[a:b, 2].mean())
                vz[n.split()[-1]] = mh_of[i]
    for i, n in enumerate(A.names):
        if i in mh_of and mh_of[i] is None:
            nl = n.lower()
            k = next((j for j, r in enumerate(RIBS) if nl.startswith(r + ' rib') or f'of {r} rib' in nl), None)
            mh_of[i] = vz.get(f'T{k + 1}', 'spine01') if k is not None else 'spine01'

    # ---- 2 weights: soft tissue from the rest surface of the mannequin
    X1, W1 = Mq['X1'], Mq['W1']
    tree_s = kd(X1)
    Is, Ds = knn(tree_s, Xr[soft], 12)
    w = np.exp(-(Ds - Ds[:, :1]) / 0.015)
    w /= w.sum(1, keepdims=True)
    Wsoft = np.einsum('nk,nkb->nb', w, W1[Is])
    # a point keeps the skin weights of the body parts it belongs to: the inside of the pelvis
    # rides on the pelvis, not on the thigh whose skin happens to be nearest
    bpart = np.array([PARTS.index(part_of_bone(n)) for n in names])
    keep = share[soft][:, bpart] + 0.02
    Wc = Wsoft * keep
    ok = Wc.sum(1) > 1e-6
    Wsoft[ok] = Wc[ok] / Wc[ok].sum(1, keepdims=True)
    Iw = np.zeros((len(X), 4), dtype=np.int64)
    Ww = np.zeros((len(X), 4))
    Iw[soft], Ww[soft] = topk(Wsoft, 4)
    for i, b in mh_of.items():
        a, e = A.v0[i], A.v0[i] + A.nv[i]
        Iw[a:e, 0], Ww[a:e] = col[b], [1, 0, 0, 0]
    log(f'2 weights done ({time.time() - t0:.0f} s)')

    # ---- 3 pose
    D, P, head = Mq['D'], Mq['P'], Mq['head']
    Xp = dqs(Xr, Iw, Ww, D, P, head)
    # what the shell's build did on top of skinning, carried inward
    I1, W1t = topk(W1, 4)
    S1 = dqs(X1, I1, W1t, D, P, head)
    P1 = Mq['P1']
    delta = P1 - S1
    tree_p = kd(S1)
    Ip, Dp = knn(tree_p, Xp, 8)
    w = np.exp(-(Dp - Dp[:, :1]) / 0.01)
    w /= w.sum(1, keepdims=True)
    fall = np.exp(-Dp[:, 0] / 0.03)
    corr = np.einsum('nk,nkj->nj', w, delta[Ip]) * fall[:, None]
    # bones take the mean of it, as a whole
    for i in mh_of:
        a, e = A.v0[i], A.v0[i] + A.nv[i]
        corr[a:e] = corr[a:e].mean(0)
    Xp += corr
    log(f'3 pose done, shell corrections up to {np.linalg.norm(delta, axis=1).max() * 1000:.0f} mm ({time.time() - t0:.0f} s)')

    if opt('--dump'):
        np.savez(opt('--dump') + '.pose.npz', X=X, Xr=Xr, Xp=Xp, sid=sid, cls=cls_s, names=np.array(snames), P1=Mq['P1'], F1=Mq['F1'], X1=Mq['X1'], Fmesh=A.F, vstruct=sid[:nV])
        log('dumped')
        if opt('--dump-stop'): return
    # ---- 4 inside the shell
    F1 = Mq['F1']
    bvh = BVHTree.FromPolygons([tuple(p) for p in P1], [tuple(f) for f in F1])
    headw = W1[:, col['head']] + W1[:, col['jaw']]

    def depth(Q, only=None):
        """signed depth below the shell (positive inside), the inward normal there, and the margin wanted"""
        d = np.full(len(Q), 1.0); n = np.zeros((len(Q), 3)); m = np.full(len(Q), SKIN)
        for j in (range(len(Q)) if only is None else np.flatnonzero(only)):
            q = Q[j]
            co, no, fi, dist = bvh.find_nearest(Vector(q))
            if co is None:
                d[j] = 1; continue
            inside = parity(q)
            nn = np.array(no)
            d[j] = dist if inside else -dist
            # the way in: along the surface's normal from inside; from outside, to the nearest point first
            n[j] = -nn if inside else unit(np.array(co) - q) if dist > 1e-6 else -nn
            if headw[F1[fi][0]] > 0.5:
                m[j] = SKIN_HEAD
        return d, n, m

    RAY = Vector(unit(np.array([0.17, 0.96, 0.22])))

    def parity(q):
        o, k = Vector(q), 0
        while k < 40:
            hit = bvh.ray_cast(o, RAY)
            if hit[0] is None:
                break
            k += 1
            o = hit[0] + RAY * 1e-5
        return k % 2 == 1

    lo, hi = Xp.min(0) - 0.05, Xp.max(0) + 0.05
    near = None
    for it in range(9):
        d, n, m = depth(Xp, near)
        near = d < 0.06
        pen = np.maximum(0, m - d)
        out = pen > 1e-5
        log(f'  shell pass {it}: {out.sum()} points too close or outside, deepest {pen.max() * 1000:.1f} mm')
        if not out.any():
            break
        U = n[out] * np.where(d[out] < 0, -d[out] + m[out], pen[out])[:, None] * 1.05
        fld = Field(lo, hi)
        fld.build(Xp[out], U, rad=4)
        mv = fld(Xp)
        mv[out] = np.where((np.einsum('ij,ij->i', mv[out], n[out]) < pen[out])[:, None], U, mv[out])
        # rigid pieces: best similarity to where their points want to go
        for i in mh_of:
            a, e = A.v0[i], A.v0[i] + A.nv[i]
            src, dst = Xp[a:e], Xp[a:e] + mv[a:e]
            cs, cd = src.mean(0), dst.mean(0)
            s = np.sqrt(((dst - cd) ** 2).sum() / max(((src - cs) ** 2).sum(), 1e-12))
            s = min(1.0, max(0.9, s))
            mv[a:e] = cd + s * (src - cs) - src
        Xp += mv
    # what is left outside is pressed in, point by point
    d, n, m = depth(Xp, near)
    pen = np.where(d < 0, -d + 0.6 * m, np.maximum(0, 0.6 * m - d))
    Xp += n * pen[:, None]
    log(f'4 shell done: {int((pen > 0).sum())} points pressed in at the end, deepest {pen.max() * 1000:.1f} mm ({time.time() - t0:.0f} s)')

    # ---- fibres: the atlas's long axis of every muscle, carried through the deformation by its edges
    fib = np.zeros((nV, 3))
    Fm = A.F
    for i in np.flatnonzero(A.cls == MUSCLE):
        a, e = A.v0[i], A.v0[i] + A.nv[i]
        Pm = A.V[a:e]
        u = np.linalg.svd(Pm - Pm.mean(0), full_matrices=False)[2][0]
        f = Fm[A.f0[i]:A.f0[i] + A.nf[i]]
        Ed = np.concatenate([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]])
        c = (A.V[Ed[:, 1]] - A.V[Ed[:, 0]]) @ u
        g = (Xp[Ed[:, 1]] - Xp[Ed[:, 0]]) * c[:, None]
        np.add.at(fib, Ed[:, 0], g)
        np.add.at(fib, Ed[:, 1], g)
    nrm = np.linalg.norm(fib, axis=1)
    fib[nrm > 0] /= nrm[nrm > 0, None]

    if opt('--dump'):
        np.savez(opt('--dump') + '.final.npz', X=X, Xp=Xp, sid=sid, cls=cls_s, names=np.array(snames), P1=Mq['P1'], F1=Mq['F1'], X1=Mq['X1'], Fmesh=A.F, vstruct=sid[:nV],
                 nV=nV, LR=A.LR, l0=A.l0, ln=A.ln)
    write(A, Xp, sid, cls_s, fib, nV)
    if REVIEW:
        review(A, Xp, nV, Mq)
    log(f'built in {time.time() - t0:.0f} s')


def to_site(P):
    """Blender (Z up, facing -Y) -> the site's figure space (glTF: Y up, facing +Z)"""
    return np.stack([P[:, 0], P[:, 2], -P[:, 1]], 1)


def simplify_lines(A, L):
    """Fewer centre-line points: drop those a straight run would pass within a fraction of the radius."""
    keep = np.zeros(len(L), bool)
    for a, n in zip(A.l0, A.ln):
        P, R = L[a:a + n], A.LR[a:a + n]
        k = np.zeros(n, bool); k[0] = k[-1] = True
        stack = [(0, n - 1)]
        while stack:
            i, j = stack.pop()
            if j <= i + 1:
                continue
            d = P[j] - P[i]
            ll = np.linalg.norm(d)
            seg = P[i + 1:j] - P[i]
            if ll < 1e-9:
                dist = np.linalg.norm(seg, axis=1)
            else:
                dist = np.linalg.norm(np.cross(seg, d / ll), axis=1)
            tol = np.maximum(0.00025, 0.3 * R[i + 1:j]) + 0.25 * np.abs(R[i + 1:j] - (R[i] + R[j]) / 2) * 0
            m = np.argmax(dist - tol)
            if dist[m] > tol[m] or np.abs(R[i + 1 + m] - (R[i] + R[j]) / 2) > 0.3 * max(R[i], R[j]):
                k[i + 1 + m] = True
                stack += [(i, i + 1 + m), (i + 1 + m, j)]
        keep[a:a + n] = k
    return keep


def gut_space(A, Xp, nV, snames):
    """The abdominal cavity as an oriented ellipsoid round the posed colon, small intestine and
    bladder: the page packs it with loops of bowel (the atlas has the small intestine only as one line)."""
    keys = ('Ascending colon', 'Transverse colon', 'Descending colon', 'Sigmoid colon', 'Jejunum', 'Ileum', 'Caecum', 'Urinary bladder')
    pts = []
    for i, n in enumerate(A.names):
        if n.startswith(keys):
            pts.append(Xp[A.v0[i]:A.v0[i] + A.nv[i]])
    for j, n in enumerate(A.lnames):
        if n.startswith(keys):
            pts.append(Xp[nV + A.l0[j]:nV + A.l0[j] + A.ln[j]])
    P = to_site(np.concatenate(pts))
    c = P.mean(0)
    U = np.linalg.svd(P - c, full_matrices=False)[2]
    loc = (P - c) @ U.T
    r = (np.percentile(loc, 96, axis=0) - np.percentile(loc, 4, axis=0)) / 2 * 0.95
    r[2] = max(r[2], 0.62 * r[1])               # the colon frames a flat ring; the cavity is deeper than that
    c = c + U.T @ ((np.percentile(loc, 96, axis=0) + np.percentile(loc, 4, axis=0)) / 2)
    log(f'  abdominal cavity: centre {np.round(c, 3)}, radii {np.round(r * 1000)} mm')
    return np.concatenate([c, U.ravel(), r]).astype('<f4')


def write(A, Xp, sid, cls_s, fib, nV):
    gut = gut_space(A, Xp, nV, None)
    keep = simplify_lines(A, Xp[nV:])
    ln = np.array([keep[a:a + n].sum() for a, n in zip(A.l0, A.ln)])
    A.LR = A.LR[keep]
    A.ln, A.l0 = ln, np.r_[0, np.cumsum(ln)[:-1]]
    Xp = np.concatenate([Xp[:nV], Xp[nV:][keep]])
    V = to_site(Xp[:nV])
    L = to_site(Xp[nV:])
    fib = to_site(fib)
    lo = np.minimum(V.min(0), L.min(0)) - 1e-3
    hi = np.maximum(V.max(0), L.max(0)) + 1e-3
    q = lambda P: np.round((P - lo) / (hi - lo) * 65535).astype('<u2')
    ns = len(cls_s)
    tris = A.F.astype('<u4')
    starts = np.r_[A.l0, A.l0[-1] + A.ln[-1]].astype('<u4')
    lstruct = (len(A.names) + np.arange(len(A.lnames))).astype('<u2')
    rad = np.round(A.LR * 1e5).clip(0, 65535).astype('<u2')
    pad = lambda b: b + b'\0' * (-len(b) % 4)
    with open(OUT, 'wb') as fh:
        fh.write(b'ANAT' + struct.pack('<6I', 2, ns, nV, len(tris), len(A.lnames), len(L)) + struct.pack('<6f', *lo, *hi))
        fh.write(gut.tobytes())
        fh.write(pad(cls_s.astype('u1').tobytes()))
        fh.write(pad(q(V).tobytes()))
        fh.write(pad(sid[:nV].astype('<u2').tobytes()))
        f8 = np.c_[np.round(fib * 127).astype('i1'), np.zeros(nV, 'i1')]
        fh.write(f8.tobytes())
        fh.write(tris.tobytes())
        fh.write(starts.tobytes())
        fh.write(pad(lstruct.tobytes()))
        fh.write(pad(q(L).tobytes()))
        fh.write(pad(rad.tobytes()))
    log(f'wrote {OUT}: {os.path.getsize(OUT) / 1e6:.1f} MB, {nV} vertices, {len(tris)} triangles, {len(L)} line points')


def review(A, Xp, nV, Mq):
    """A quick look in Blender: the posed anatomy by tissue, inside the shell."""
    import bpy
    os.makedirs(REVIEW, exist_ok=True)
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    cols = {BONE: (0.85, 0.85, 0.8), MUSCLE: (0.6, 0.25, 0.22), DENSE: (0.8, 0.8, 0.7), GREY: (0.6, 0.55, 0.55), WHITE: (0.9, 0.88, 0.85),
            HEART: (0.6, 0.1, 0.1), LUNG: (0.8, 0.6, 0.6), ORGAN: (0.5, 0.3, 0.2), HOLLOW: (0.8, 0.6, 0.4), CART: (0.6, 0.8, 0.9)}
    for c, rgb in cols.items():
        ids = np.flatnonzero(A.cls == c)
        if not len(ids):
            continue
        F = np.concatenate([A.F[A.f0[i]:A.f0[i] + A.nf[i]] for i in ids])
        used = np.unique(F)
        remap = np.full(nV, -1)
        remap[used] = np.arange(len(used))
        me = bpy.data.meshes.new(NAMES[c])
        me.from_pydata(Xp[used].tolist(), [], remap[F].tolist())
        mat = bpy.data.materials.new(NAMES[c])
        mat.diffuse_color = (*rgb, 1)
        me.materials.append(mat)
        ob = bpy.data.objects.new(NAMES[c], me)
        bpy.context.scene.collection.objects.link(ob)
    me = bpy.data.meshes.new('shell')
    me.from_pydata(Mq['P1'].tolist(), [], Mq['F1'].tolist())
    ob = bpy.data.objects.new('shell', me)
    bpy.context.scene.collection.objects.link(ob)
    ob.display_type = 'WIRE'
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(REVIEW, 'anatomy_review.blend'))


build()
