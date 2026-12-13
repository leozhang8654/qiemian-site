# fig2_base.py — the neutral rest body of the mannequin.
#
# Starts from the MakeHuman base (see fig2_mh.py), an even female/male mix, and removes what
# makes it a particular person: eyes, nose, mouth and ears are taken out and refilled with
# calm patches (optionally the whole head becomes one smooth egg-like surface: round_head and
# head_snap, off by default, see ROUND_HEAD), the chest
# is flattened, navel and groin are closed over, nails are smoothed away, the five toes are
# replaced by a single toe cap with a round nose, and the trunk is calmed (small anatomy out,
# large forms kept). Topology stays one closed, all-polygon surface, and every vertex keeps
# skin weights so the body can be posed afterwards.
import bpy, bmesh, math
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
import fig2_mh as mh
from fig2_geom import Topo, unit, smoothstep, smooth, taubin, taubin_normal, smooth_normal_cot, fair

HEIGHT = 1.78             # standing height, metres
MALE_SHARE = 0.62         # of the shape mix: narrow hips and level shoulders, neither sex's chest or pelvis
# The build: a young person's frame, slender but not gaunt (lean, light limbs, little muscle
# bulk). MakeHuman's scales, 0.5 = average, 0 = least. Below about 0.10 / 0.02 the waist pinches in and the pelvis
# starts to show.
MUSCLE = 0.12
WEIGHT = 0.04
TOE_STEPS = (0.13, 0.26, 0.39, 0.52, 0.64, 0.75, 0.84)   # sections of the toes' hull the toe cap follows (share of their reach)
TOE_NOSE = (1.0, 7, 2.5)  # ... then a round nose out to this share of the reach, in this many rings, this square
TRUNK_CALM = 40           # steps of smoothing across the trunk's surface (small anatomy out, large forms kept)
HEAD_SCALE = 0.955        # the head a little smaller than the average head: about 7.8 heads tall
FACE_HALF_WIDTH = 0.052   # the opening cut for the face patch: half width, and how far above the eyes
FACE_TOP = 0.017          # ... and below the mouth it reaches (metres on the unscaled head)
FACE_BOTTOM = 0.084
# The rounded head (round_head): seen from a centre this far (y, z) from the middle of the ears,
# the head's radius is a smooth function up to this degree, bent this little; the face window
# (half width in degrees round the front, and its lower and upper edge) is left out of the fit.
# The head keeps its refilled face, with brow and jaw: the fully rounded egg head reads too blank.
# ROUND_HEAD = True switches the egg head on.
ROUND_HEAD = False
# Softening the head without changing its shape (when ROUND_HEAD is off): only where the surface
# bends sharply (the ridge above the face plate, the corners of the face front, the chin point) is
# it smoothed along the normal; it moves points by a few millimetres at most (up to ~9 mm on the
# brow ridge). (iterations, sharpness at which softening starts, where it is full)
HEAD_SOFTEN = (160, 0.008, 0.035)
HEAD_C = (-0.006, 0.010)
HEAD_SH = 8
HEAD_SMOOTH = 0.3
FACE_WINDOW = (60.0, -42.0, 38.0)
HEAD_BLEND = (0.12, 0.65)       # head weight over which the rounding fades out down the neck
HEAD_JOIN = (0.02, 0.95, 40, 40)   # ... the band whose radius is let settle afterwards, how long, and how long it is smoothed across
HEAD_RIGID = (0.955, 0.995)     # head weight from which the head is rigid: it lies on the fitted surface

FACE_BONES = ('oris', 'levator', 'oculi', 'orbicularis', 'risorius', 'temporalis', 'special', 'tongue', 'eye.', 'jaw')


def _bm_arrays(bm):
    bm.verts.ensure_lookup_table()
    bm.verts.index_update()
    bm.faces.ensure_lookup_table()
    V = np.array([v.co[:] for v in bm.verts], dtype=np.float64)
    F = [[v.index for v in f.verts] for f in bm.faces]
    return V, F


def _boundary_loops(bm):
    """Ordered vertex loops along boundary edges."""
    bedges = [e for e in bm.edges if e.is_boundary]
    nxt = {}
    for e in bedges:
        # direction: opposite to the winding of the one face using this edge
        f = e.link_faces[0]
        vs = list(f.verts)
        a, b = e.verts
        ia = vs.index(a)
        if vs[(ia + 1) % len(vs)] == b:
            a, b = b, a          # face goes a->b, so the hole (seen from outside) goes b->a
        nxt.setdefault(a, []).append(b)
    loops, seen = [], set()
    for start in list(nxt.keys()):
        if start in seen:
            continue
        loop, cur = [], start
        while cur not in seen:
            seen.add(cur)
            loop.append(cur)
            cur = nxt[cur][0]
        loops.append(loop)
    return loops


def _coons_fill(bm, loop, tag_layer, tag):
    """Fill a closed boundary loop with a quad grid (a Coons patch through its four 'sides')."""
    n = len(loop)
    oid_layer = bm.verts.layers.int.get('oid')

    def mark(v_):
        v_[tag_layer] = tag
        if oid_layer is not None:
            v_[oid_layer] = -1
    if n % 2 == 1:
        # make the count even: split the longest boundary edge
        best, bi = -1.0, 0
        for i in range(n):
            d = (loop[i].co - loop[(i + 1) % n].co).length
            if d > best:
                best, bi = d, i
        a, b = loop[bi], loop[(bi + 1) % n]
        e = bm.edges.get((a, b))
        ne, nv = bmesh.utils.edge_split(e, a, 0.5)
        mark(nv)
        loop = loop[:bi + 1] + [nv] + loop[bi + 1:]
        n += 1
    P = np.array([v.co[:] for v in loop])
    a = max(1, n // 4)
    b = n // 2 - a
    # pick the rotation whose opposite sides are closest in length
    seg = np.linalg.norm(P - np.roll(P, -1, axis=0), axis=1)
    cs = np.concatenate([[0.0], np.cumsum(np.concatenate([seg, seg]))])

    def side_len(i0, k):
        return cs[i0 + k] - cs[i0]
    best, s = 1e18, 0
    for r in range(a + b):
        la, lb, lc, ld = side_len(r, a), side_len(r + a, b), side_len(r + a + b, a), side_len(r + 2 * a + b, b)
        cost = abs(la - lc) + abs(lb - ld)
        if cost < best:
            best, s = cost, r
    idx = lambda k: (s + k) % n
    grid = [[None] * (b + 1) for _ in range(a + 1)]
    for i in range(a + 1):
        grid[i][0] = loop[idx(i)]
        grid[i][b] = loop[idx(2 * a + b - i)]
    for j in range(b + 1):
        grid[a][j] = loop[idx(a + j)]
        grid[0][j] = loop[idx(n - j)]
    P00, P10, P11, P01 = P[idx(0)], P[idx(a)], P[idx(a + b)], P[idx(2 * a + b)]
    for i in range(1, a):
        u = i / a
        for j in range(1, b):
            v = j / b
            bot, top = P[idx(i)], P[idx(2 * a + b - i)]
            lef, rig = P[idx(n - j)], P[idx(a + j)]
            x = (1 - v) * bot + v * top + (1 - u) * lef + u * rig - ((1 - u) * (1 - v) * P00 + u * (1 - v) * P10 + (1 - u) * v * P01 + u * v * P11)
            nv = bm.verts.new(x)
            mark(nv)
            grid[i][j] = nv
    for i in range(a):
        for j in range(b):
            q = [grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]]
            if len(set(q)) == 4:
                try:
                    bm.faces.new(q)
                except ValueError:
                    pass
            elif len(set(q)) == 3:
                u = []
                for x in q:
                    if x not in u:
                        u.append(x)
                try:
                    bm.faces.new(u)
                except ValueError:
                    pass


def _zip_close(bm, ring, axis):
    """Close a flat ring by zipping its two long sides together (a strip of quads across it, a
    triangle at each end): the end of a flat tube, with no patch and no corners to dent it."""
    P = np.array([v.co[:] for v in ring])
    s = (P - P.mean(axis=0)) @ np.asarray(axis, float)
    n = len(ring)
    a, b = int(np.argmax(s)), int(np.argmin(s))
    top = [ring[(a + k) % n] for k in range((b - a) % n + 1)]
    bot = [ring[(a - k) % n] for k in range((a - b) % n + 1)]
    i = j = 0
    while i < len(top) - 1 or j < len(bot) - 1:
        left_t, left_b = len(top) - 1 - i, len(bot) - 1 - j
        if left_t > 0 and left_b > 0 and left_t == left_b:
            q = [top[i], top[i + 1], bot[j + 1], bot[j]]
            i += 1
            j += 1
        elif left_t > left_b:
            q = [top[i], top[i + 1], bot[j]]
            i += 1
        else:
            q = [top[i], bot[j + 1], bot[j]]
            j += 1
        u = []
        for x in q:
            if x not in u:
                u.append(x)
        if len(u) >= 3:
            bm.faces.new(u)


def _delete_fill(bm, mask, tag_layer, tag, log):
    """Remove the faces touching masked vertices, drop any island left floating, fill the hole(s)."""
    bm.verts.ensure_lookup_table()
    bm.verts.index_update()
    faces = [f for f in bm.faces if any(mask[v.index] for v in f.verts)]
    bmesh.ops.delete(bm, geom=faces, context='FACES')
    # keep the largest connected piece
    bm.verts.ensure_lookup_table()
    bm.verts.index_update()
    seen = np.zeros(len(bm.verts), dtype=bool)
    comps = []
    for v in bm.verts:
        if seen[v.index]:
            continue
        comp, stack = [v], [v]
        seen[v.index] = True
        while stack:
            x = stack.pop()
            for e in x.link_edges:
                y = e.other_vert(x)
                if not seen[y.index]:
                    seen[y.index] = True
                    comp.append(y)
                    stack.append(y)
        comps.append(comp)
    comps.sort(key=len, reverse=True)
    for comp in comps[1:]:
        bmesh.ops.delete(bm, geom=comp, context='VERTS')
    loops = _boundary_loops(bm)
    log(f'    removed {len(faces)} faces, {len(comps) - 1} islands dropped, {len(loops)} hole(s) of {[len(l) for l in loops]} edges')
    for loop in loops:
        _coons_fill(bm, loop, tag_layer, tag)
    bm.verts.ensure_lookup_table()
    bm.verts.index_update()


def sh_basis(dirs, L):
    """Real spherical harmonics up to degree L at unit directions (n, 3); returns the (n, k)
    basis and the degree of every column."""
    from math import factorial, sqrt, pi
    ct = np.clip(dirs[:, 2], -1.0, 1.0)
    st = np.sqrt(np.maximum(1.0 - ct * ct, 0.0))
    phi = np.arctan2(dirs[:, 1], dirs[:, 0])
    P = {}
    for m in range(L + 1):
        pmm = np.ones_like(ct)
        f = 1.0
        for _ in range(m):
            pmm = -pmm * f * st
            f += 2.0
        P[(m, m)] = pmm
        if m < L:
            P[(m + 1, m)] = ct * (2 * m + 1) * pmm
        for l in range(m + 2, L + 1):
            P[(l, m)] = ((2 * l - 1) * ct * P[(l - 1, m)] - (l + m - 1) * P[(l - 2, m)]) / (l - m)
    cols, deg = [], []
    for l in range(L + 1):
        for m in range(-l, l + 1):
            a = abs(m)
            N = sqrt((2 * l + 1) / (4 * pi) * factorial(l - a) / factorial(l + a))
            if m == 0:
                cols.append(N * P[(l, 0)])
            elif m > 0:
                cols.append(sqrt(2.0) * N * P[(l, a)] * np.cos(a * phi))
            else:
                cols.append(sqrt(2.0) * N * P[(l, a)] * np.sin(a * phi))
            deg.append(l)
    return np.stack(cols, axis=1), np.array(deg)


def round_head(V, topo, wh, E0, ear_l, ear_r, log=print):
    """Give the head one calm, egg-like surface: its radius, seen from a point in the middle of
    the skull, is replaced by a smooth fit (spherical harmonics, with a penalty on bending) to the
    skull, the sides and the jaw. The front of the face is left out of the fit, so it is not a
    patch of its own but the skull and the jaw carried on round to meet each other: no brow, no
    flat plane, no hollows. The neck keeps its own surface; the change fades out down it."""
    ear_y, ear_z = 0.5 * (ear_l[1] + ear_r[1]), 0.5 * (ear_l[2] + ear_r[2])
    c = np.array([0.0, ear_y + HEAD_C[0], ear_z + HEAD_C[1]])
    rel = V - c
    r = np.linalg.norm(rel, axis=1)
    d = rel / np.maximum(r, 1e-9)[:, None]
    # direction in the head's terms: az 0 = straight ahead (-y), el 0 = level with the centre
    az = np.degrees(np.arctan2(d[:, 0], -d[:, 1]))
    el = np.degrees(np.arcsin(np.clip(d[:, 2], -1, 1)))
    act = wh > 0.02
    # the face window: an oval of directions in front, left out of the fit
    fa, fe0, fe1 = FACE_WINDOW
    q = np.sqrt((az / fa) ** 2 + ((el - 0.5 * (fe0 + fe1)) / (0.5 * (fe1 - fe0))) ** 2)
    keep = smoothstep(0.80, 1.10, q)
    wdat = smoothstep(0.08, 0.45, wh) * keep
    # basis with the pole pointing straight back, away from everything that matters
    dd = np.stack([d[:, 0], d[:, 2], d[:, 1]], axis=1)
    B, deg = sh_basis(dd[act], HEAD_SH)
    w = wdat[act]
    A = (B * w[:, None]).T @ B
    pen = (deg * (deg + 1.0)) ** 2
    A[np.diag_indices_from(A)] += HEAD_SMOOTH * pen * w.sum() / 1000.0 + 1e-9
    coef = np.linalg.solve(A, (B * w[:, None]).T @ r[act])
    rt = r.copy()
    rt[act] = B @ coef
    # blend: all of the head, fading out down the neck
    b = smoothstep(HEAD_BLEND[0], HEAD_BLEND[1], wh)
    rf = r + b * (rt - r)
    # where the head meets the neck (under the jaw, behind the ears, the nape) the radius is let
    # settle (a scalar, so nothing slides sideways): no ridge or ripple where the two shapes meet
    wj = smoothstep(HEAD_JOIN[0], HEAD_JOIN[0] + 0.08, wh) * (1.0 - smoothstep(HEAD_JOIN[1] - 0.15, HEAD_JOIN[1], wh))
    wj = 0.5 * wj * act
    for _ in range(HEAD_JOIN[2]):
        rf = rf + wj * (topo.mean_nb(rf) - rf)
        rf = rf - 1.04 * wj * (topo.mean_nb(rf) - rf)
    Vn = V.copy()
    Vn[act] = (c + d * rf[:, None])[act]
    dr = (rf - r)[act]
    # under the jaw the rays from the centre run almost along the throat, so the settling above
    # cannot reach the small folds there; the join is smoothed once more, across the surface
    wn = smoothstep(0.0, 0.10, wh) * (1.0 - smoothstep(0.85, 0.97, wh))
    Vn = taubin_normal(Vn, topo, HEAD_JOIN[3], 0.5, -0.53, weight=wn)
    log(f'    head rounded: centre {np.round(c, 3)}, radius changed by {dr.min() * 1000:+.1f} .. {dr.max() * 1000:+.1f} mm, '
        f'fit to the kept skull {np.sqrt((w * (rt[act] - r[act]) ** 2).sum() / w.sum()) * 1000:.2f} mm rms')
    return Vn, c, coef


def head_surface(hs, e):
    """Points of the fitted head surface in the unit directions e (seen from its centre)."""
    B = sh_basis(np.stack([e[:, 0], e[:, 2], e[:, 1]], axis=1), HEAD_SH)[0]
    return hs['c'] + e * (B @ hs['coef'])[:, None]


def soften_head(V, topo, wh, log=print):
    """Take the sharp bits off the head and keep everything else: sharpness is how far a point
    sticks out of the plane of its neighbours, relative to its edge length. Only the head (by
    skin weight) and only sharp places are smoothed, along the normal, so the head and face keep
    their proportions and nothing slides."""
    it, k0, k1 = HEAD_SOFTEN
    n = topo.normals(V)
    lap = topo.mean_nb(V) - V
    edge = np.linalg.norm(V[topo.nb_safe] - V[:, None, :], axis=2)
    edge = (edge * topo.nb_mask).sum(axis=1) / np.maximum(topo.deg, 1)
    sharp = np.abs(np.einsum('ij,ij->i', lap, n)) / np.maximum(edge, 1e-6)
    w = smoothstep(k0, k1, sharp) * smoothstep(0.35, 0.75, wh)
    for _ in range(3):                     # spread a little, so the softened patch has no edge
        w = np.maximum(w, 0.6 * topo.mean_nb(w))
    w *= smoothstep(0.35, 0.75, wh)
    V2 = taubin_normal(V, topo, it, 0.5, -0.53, weight=w)
    d = np.linalg.norm(V2 - V, axis=1)
    log(f'  head softened: {int((w > 0.05).sum())} points, moved up to {d.max() * 1000:.2f} mm (mean {d[w > 0.05].mean() * 1000 if (w > 0.05).any() else 0:.2f})')
    return V2


def head_keep(R, W):
    """How much of each point belongs to the rigid head (0..1). The body-wide smoothing after
    subdivision leaves these alone, so the face keeps the shape it was given in build_rest."""
    cols = [R['names'].index(n) for n in R['head_fam']]
    return smoothstep(HEAD_RIGID[0], HEAD_RIGID[1], W[:, cols].sum(axis=1))


def head_snap(R, X, W):
    """After subdivision: the rigid part of the head put exactly onto the fitted surface, with
    that surface's own normals. Subdividing an uneven grid (the face patch is finer than the
    skull) leaves faint lines in the shading; the fitted surface has none.
    X, W: rest positions and weights at any resolution. Returns (X', N, share), where share
    (0..1) says how much of X' and N to take."""
    hs = R.get('head_sh')
    if hs is None:
        return X.copy(), np.zeros_like(X), np.zeros(len(X))   # no rounded head: nothing to snap
    cols = [R['names'].index(n) for n in hs['fam']]
    wh = W[:, cols].sum(axis=1)
    share = smoothstep(HEAD_RIGID[0], HEAD_RIGID[1], wh)
    idx = np.flatnonzero(share > 0)
    e = unit(X[idx] - hs['c'])
    hint = np.where(np.abs(e[:, 2:3]) > 0.9, np.array([[1.0, 0.0, 0.0]]), np.array([[0.0, 0.0, 1.0]]))
    t1 = unit(np.cross(e, hint))
    t2 = np.cross(e, t1)
    dl = 1.5e-3
    n = np.cross(head_surface(hs, unit(e + dl * t1)) - head_surface(hs, unit(e - dl * t1)),
                 head_surface(hs, unit(e + dl * t2)) - head_surface(hs, unit(e - dl * t2)))
    n = unit(n)
    n *= np.sign(np.einsum('ij,ij->i', n, e))[:, None]
    Xn, N = X.copy(), np.zeros_like(X)
    Xn[idx] = head_surface(hs, e)
    N[idx] = n
    return Xn, N, share


def build_rest(root, log=print):
    H = mh.load_human(root, mh.mix(MALE_SHARE, MUSCLE, WEIGHT))
    ground = H['joints']['joint-ground'][2]
    shift = np.array([0.0, 0.0, -ground])
    V = H['verts'] + shift
    allV = H['all_verts'] + shift
    joints = {k: p + shift for k, p in H['joints'].items()}
    bones = {k: dict(head=b['head'] + shift, tail=b['tail'] + shift, parent=b['parent']) for k, b in H['bones'].items()}
    names = list(bones.keys())
    col = {n: i for i, n in enumerate(names)}
    nV0 = len(V)
    W0 = np.zeros((nV0, len(names)), dtype=np.float64)
    for n, (idx, w) in H['weights'].items():
        W0[idx, col[n]] = w
    W0 /= np.maximum(W0.sum(axis=1, keepdims=True), 1e-9)

    def family(root_name):
        out = [root_name]
        grew = True
        while grew:
            grew = False
            for n, b in bones.items():
                if b['parent'] in out and n not in out:
                    out.append(n)
                    grew = True
        return out
    head_fam = family('head')
    w_head = W0[:, [col[n] for n in head_fam]].sum(axis=1)

    # ---- 1. a slightly smaller head (scaled about the head joint; the neck follows smoothly)
    hj = bones['head']['head'].copy()
    V = hj + (V - hj) * (1.0 - (1.0 - HEAD_SCALE) * w_head)[:, None]
    for n in head_fam:
        for key in ('head', 'tail'):
            bones[n][key] = hj + (bones[n][key] - hj) * HEAD_SCALE
    for k in list(joints):
        if any(s in k for s in ('eye', 'mouth', 'jaw', 'head', 'lid', 'tongue')):
            joints[k] = hj + (joints[k] - hj) * HEAD_SCALE
    helper = {}
    vg_ranges = {'teeth_u': (15060, 15127), 'teeth_l': (14992, 15059), 'tongue': (13380, 13605), 'genital': (15128, 15327)}
    for k, (a, b) in vg_ranges.items():
        p = allV[a:b + 1]
        if k != 'genital':
            p = hj + (p - hj) * HEAD_SCALE
        helper[k] = p

    # ---- 2. topology edits in bmesh
    bm = bmesh.new()
    for p in V:
        bm.verts.new(p)
    bm.verts.ensure_lookup_table()
    for f in H['faces']:
        bm.faces.new([bm.verts[i] for i in f])
    oid = bm.verts.layers.int.new('oid')
    tagl = bm.verts.layers.int.new('tag')
    for i, v in enumerate(bm.verts):
        v[oid] = i
    bm.verts.index_update()

    def cur():
        Vc, Fc = _bm_arrays(bm)
        o = np.array([v[oid] for v in bm.verts], dtype=np.int64)
        t = np.array([v[tagl] for v in bm.verts], dtype=np.int64)
        return Vc, Fc, o, t

    # the face: eyes, nose and mouth (with the pockets behind them) are taken out in one piece
    # and the opening is closed with one clean patch; brow, cheekbones, jaw and chin stay
    log('  face')
    Vc, Fc, o, t = cur()
    hs = HEAD_SCALE
    E0 = 0.5 * (joints['joint-l-eye'] + joints['joint-r-eye'])
    Mj = joints['joint-mouth']
    whc = w_head[np.maximum(o, 0)]
    z_top, z_bot = E0[2] + FACE_TOP * hs, E0[2] - FACE_BOTTOM * hs
    zc, hz = 0.5 * (z_top + z_bot), 0.5 * (z_top - z_bot)
    rr = np.sqrt((Vc[:, 0] / (FACE_HALF_WIDTH * hs)) ** 2 + ((Vc[:, 2] - zc) / hz) ** 2)
    front = Vc[:, 1] < E0[1] + 0.022 * hs
    mask = front & (rr < 1.0)
    for key in ('joint-l-eye', 'joint-r-eye'):
        mask |= np.linalg.norm(Vc - joints[key], axis=1) < 0.0185 * hs
    cav = np.vstack([helper['teeth_u'], helper['teeth_l'], helper['tongue']])
    lo, hi = cav.min(axis=0) - 0.004, cav.max(axis=0) + 0.004
    mask |= np.all((Vc > lo) & (Vc < hi), axis=1)
    mask &= whc > 0.5
    _delete_fill(bm, mask, tagl, 1, log)

    # ears: the base mesh is much finer there than on the skull round it, which is how they are found
    log('  ears')
    ear_c = {}
    for sgn, tag in ((1, 4), (-1, 5)):
        Vc, Fc, o, t = cur()
        topo = Topo(len(Vc), Fc)
        hm = np.zeros(len(Vc))
        hm[o >= 0] = w_head[o[o >= 0]]
        E = topo.edges
        Ln = np.linalg.norm(Vc[E[:, 0]] - Vc[E[:, 1]], axis=1)
        el = np.zeros(len(Vc))
        np.add.at(el, E[:, 0], Ln)
        np.add.at(el, E[:, 1], Ln)
        el /= np.maximum(topo.deg, 1)
        cand = (hm > 0.5) & (el < 0.0052 * HEAD_SCALE) & (Vc[:, 0] * sgn > 0.055 * HEAD_SCALE)
        comps = topo.components(cand)
        comps.sort(key=len, reverse=True)
        ear = np.zeros(len(Vc), dtype=bool)
        ear[comps[0]] = True
        ear_c[sgn] = 0.5 * (Vc[ear].min(axis=0) + Vc[ear].max(axis=0))
        ear_c[sgn][0] = sgn * np.abs(Vc[ear, 0]).min()
        ear = topo.dilate(ear, 2)
        log(f'    ear {sgn:+d}: {int(ear.sum())} verts, centre {np.round(ear_c[sgn], 3)}')
        _delete_fill(bm, ear, tagl, tag, log)

    # toes: cut each foot behind the toe webs and close it with one toe cap
    log('  toes')
    toecap = {}
    for sfx, tag in (('.L', 6), ('.R', 7)):
        Vc, Fc, o, t = cur()
        toe_names = [n for n in names if n.startswith('toe') and n.endswith(sfx)]
        mtp = np.array([bones[f'toe{k}-1{sfx}']['head'] for k in range(1, 6)])
        tip = np.array([bones[[n for n in toe_names if n.startswith(f'toe{k}-')][-1]]['tail'] for k in range(1, 6)])
        line = unit(mtp[4] - mtp[0])
        fwd = unit(np.cross(line, [0, 0, 1]))
        if fwd[1] > 0:
            fwd = -fwd
        fwd = unit(fwd + np.array([0, 0, -0.10]))          # the cut leans with the slope of the forefoot
        wt = np.zeros(len(Vc))
        wf = np.zeros(len(Vc))
        okm = o >= 0
        wt[okm] = W0[o[okm]][:, [col[n] for n in toe_names]].sum(axis=1)
        wf[okm] = W0[o[okm]][:, col['foot' + sfx]] + wt[okm]
        foot_v = wf > 0.5
        bm.verts.ensure_lookup_table()
        # find a cut position that gives one clean loop: start a little ahead of the joints, back off if needed
        done = False
        for off in (0.012, 0.008, 0.004, 0.0, -0.004, -0.008):
            p0 = mtp.mean(axis=0) + fwd * off
            side = (Vc - p0) @ fwd
            front = foot_v & (side > 0)
            # count crossing components on a copy
            bm2 = bm.copy()
            bm2.verts.ensure_lookup_table()
            geom = [f for f in bm2.faces if all(foot_v[v.index] for v in f.verts)]
            geom_all = list({e for f in geom for e in f.edges}) + list({v for f in geom for v in f.verts}) + geom
            bmesh.ops.bisect_plane(bm2, geom=geom_all, dist=1e-6, plane_co=Vector(p0), plane_no=Vector(fwd), clear_outer=True, clear_inner=False)
            loops = _boundary_loops(bm2)
            bm2.free()
            if len(loops) == 1:
                done = True
                break
        if not done:
            raise RuntimeError('no clean toe cut found for ' + sfx)
        toe_pts = Vc[(wt > 0.3) & (side > -0.002)]
        geom = [f for f in bm.faces if all(foot_v[v.index] for v in f.verts)]
        geom_all = list({e for f in geom for e in f.edges}) + list({v for f in geom for v in f.verts}) + geom
        res = bmesh.ops.bisect_plane(bm, geom=geom_all, dist=1e-6, plane_co=Vector(p0), plane_no=Vector(fwd), clear_outer=True, clear_inner=False)
        for el in res['geom_cut']:
            if isinstance(el, bmesh.types.BMVert):
                el[oid] = -1
                el[tagl] = tag + 10          # the cut ring itself
        loop = _boundary_loops(bm)[0]
        nL = len(loop)
        P = np.array([v.co[:] for v in loop])
        c0 = P.mean(axis=0)
        # hull of the toes (plus the cut ring) to shape the cap
        hb = bmesh.new()
        for p in np.vstack([toe_pts, P]):
            hb.verts.new(p)
        hres = bmesh.ops.convex_hull(hb, input=list(hb.verts))
        bmesh.ops.delete(hb, geom=[g for g in hres.get('geom_interior', []) if isinstance(g, bmesh.types.BMVert)], context='VERTS')
        bmesh.ops.triangulate(hb, faces=hb.faces)
        hb.normal_update()
        bvh = BVHTree.FromBMesh(hb)
        dmax = float(((toe_pts - p0) @ fwd).max())
        log(f'    foot{sfx}: cut {off * 1000:+.0f} mm, ring of {nL}, toes reach {dmax * 1000:.0f} mm past the cut')
        # in-plane frame; every ring is a section of the hull, its points spread like the cut ring's
        ex = unit(np.cross(fwd, [0, 0, 1]))
        ez = np.cross(ex, fwd)
        hull_pts = np.array([v.co[:] for v in hb.verts])
        hull_edges = np.array([[e.verts[0].index, e.verts[1].index] for e in hb.edges])
        hd = (hull_pts - p0) @ fwd

        def section(dk, nsamp=240):
            a_, b_ = hd[hull_edges[:, 0]] - dk, hd[hull_edges[:, 1]] - dk
            cross = (a_ * b_) < 0
            tt = a_[cross] / (a_[cross] - b_[cross])
            X = hull_pts[hull_edges[cross, 0]] + (hull_pts[hull_edges[cross, 1]] - hull_pts[hull_edges[cross, 0]]) * tt[:, None]
            c = X.mean(axis=0)
            th = np.arctan2((X - c) @ ez, (X - c) @ ex)
            X = X[np.argsort(th)]
            # centroid of the polygon, then a dense outline by angle from it
            c = X.mean(axis=0)
            th = np.arctan2((X - c) @ ez, (X - c) @ ex)
            order = np.argsort(th)
            X, th = X[order], th[order]
            A = np.linspace(-np.pi, np.pi, nsamp, endpoint=False)
            out = []
            m = len(X)
            for a in A:
                dv = ex * math.cos(a) + ez * math.sin(a)
                best = None
                for i in range(m):
                    p, q = X[i], X[(i + 1) % m]
                    # ray c + s*dv against segment p-q, in the plane
                    e = q - p
                    den = (dv @ ex) * (e @ ez) - (dv @ ez) * (e @ ex)
                    if abs(den) < 1e-14:
                        continue
                    w0 = p - c
                    sv = ((w0 @ ex) * (e @ ez) - (w0 @ ez) * (e @ ex)) / den
                    uu = ((w0 @ ex) * (dv @ ez) - (w0 @ ez) * (dv @ ex)) / den
                    if sv > 0 and -1e-9 <= uu <= 1 + 1e-9 and (best is None or sv > best):
                        best = sv
                out.append(c + dv * (best if best is not None else 1e-4))
            return np.array(out), A, c

        def arc_param(P_, c_):
            seg_ = np.linalg.norm(np.roll(P_, -1, axis=0) - P_, axis=1)
            cum = np.concatenate([[0.0], np.cumsum(seg_)])
            return cum[:-1] / cum[-1], cum[-1]

        # the cut ring: start at the point furthest toward +ex, go round with increasing angle
        ang = np.arctan2((P - c0) @ ez, (P - c0) @ ex)
        if ((np.unwrap(ang)[-1] - np.unwrap(ang)[0]) < 0):
            ex = -ex                      # measure angles the way the ring runs
            ang = np.arctan2((P - c0) @ ez, (P - c0) @ ex)
        i0 = int(np.argmin(np.abs(ang)))
        seg0 = np.linalg.norm(np.roll(P, -1, axis=0) - P, axis=1)
        frac = np.zeros(nL)
        acc = 0.0
        for k in range(nL):
            frac[(i0 + k) % nL] = acc
            acc += seg0[(i0 + k) % nL]
        frac /= acc
        rings = [loop]
        steps = TOE_STEPS
        for s_ in steps:
            O, A, cc = section(dmax * s_)
            j0 = int(np.argmin(np.abs(A)))
            O = np.roll(O, -j0, axis=0)
            fr, tot = arc_param(O, cc)
            pts = np.empty((nL, 3))
            for k in range(nL):
                x = frac[k]
                j = int(np.searchsorted(fr, x, side='right') - 1)
                j2 = (j + 1) % len(O)
                f1 = fr[j]
                f2 = fr[j2] if j2 != 0 else 1.0
                u_ = (x - f1) / max(f2 - f1, 1e-12)
                pts[k] = O[j] * (1 - u_) + O[j2] * u_
            ring = []
            for pnt in pts:
                nv = bm.verts.new(pnt)
                nv[oid] = -1
                nv[tagl] = tag
                ring.append(nv)
            rings.append(ring)
        # the nose: the last section is drawn in like the end of a (squarish) ellipsoid, so the cap
        # ends in a round tip rather than a flat patch (whose corners left a nick under the toe)
        last_pts = np.array([v.co[:] for v in rings[-1]])
        cl = last_pts.mean(axis=0)
        reach = dmax * (TOE_NOSE[0] - steps[-1])
        nn, pw = TOE_NOSE[1], TOE_NOSE[2]
        for k in range(1, nn + 1):
            tt = math.sin(0.5 * math.pi * k / (nn + 0.5))
            sc = (1.0 - tt ** pw) ** (1.0 / pw)
            ring = []
            for pnt in cl + (last_pts - cl) * sc + fwd * reach * tt:
                nv = bm.verts.new(pnt)
                nv[oid] = -1
                nv[tagl] = tag
                ring.append(nv)
            rings.append(ring)
        for r0, r1 in zip(rings[:-1], rings[1:]):
            for i in range(nL):
                j = (i + 1) % nL
                bm.faces.new([r0[i], r1[i], r1[j], r0[j]])
        # close the tip
        _zip_close(bm, rings[-1], ex)
        hb.free()
        toecap[sfx] = dict(p0=p0, fwd=fwd, dmax=dmax, mtp=mtp.mean(axis=0), tip=c0 + fwd * dmax)
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))

    # ---- 3. back to arrays; weights for the new vertices
    V, F, o, t = cur()
    bm.free()
    topo = Topo(len(V), F)
    if topo.volume(V) < 0:
        F = [f[::-1] for f in F]
        topo = Topo(len(V), F)
    names2 = names + ['toecap.L', 'toecap.R']
    col2 = {n: i for i, n in enumerate(names2)}
    W = np.zeros((len(V), len(names2)))
    old = o >= 0
    W[old, :len(names)] = W0[o[old]]
    new = ~old
    # harmonic fill of the weights from the old vertices
    ni = np.flatnonzero(new)
    nbs, nbm, dg = topo.nb_safe[ni], topo.nb_mask[ni][..., None], np.maximum(topo.deg[ni], 1)[:, None]
    for _ in range(200):
        W[ni] = (W[nbs] * nbm).sum(axis=1) / dg
    for sfx in ('.L', '.R'):
        tc = toecap[sfx]
        cap = (t == (6 if sfx == '.L' else 7))
        dist = (V - tc['p0']) @ tc['fwd']
        k = smoothstep(-0.004, 0.022, dist) * cap
        W = W * (1 - k)[:, None]
        W[:, col2['toecap' + sfx]] += k
        # the individual toe bones are folded into the one toe bone
        for n in names:
            if n.startswith('toe') and n.endswith(sfx):
                W[:, col2['toecap' + sfx]] += W[:, col2[n]]
                W[:, col2[n]] = 0.0
        bones['toecap' + sfx] = dict(head=tc['mtp'].copy(), tail=tc['tip'].copy(), parent='foot' + sfx)
    W /= np.maximum(W.sum(axis=1, keepdims=True), 1e-9)
    bw_keep = W[:, col2['breast.L']].copy(), W[:, col2['breast.R']].copy()
    head_cols = [col2[n] for n in head_fam]
    wh = W[:, head_cols].sum(axis=1)

    # ---- 4. calm surfaces
    log('  fairing')
    E0 = 0.5 * (joints['joint-l-eye'] + joints['joint-r-eye'])
    Mj = joints['joint-mouth']
    for tag, rings in ((1, 4), (4, 2), (5, 2)):          # face patch and the two ear patches sit flush
        free = topo.dilate(t == tag, rings)
        V = fair(V, topo, free)
        V = fair(V, topo, free)
    head_sh = None
    if not ROUND_HEAD and HEAD_SOFTEN[0] > 0:
        V = soften_head(V, topo, wh, log=log)
    if ROUND_HEAD:
        V, hc, hcoef = round_head(V, topo, wh, E0, ear_c[1], ear_c[-1], log=log)
        head_sh = dict(c=hc, coef=hcoef)

    def refill(region, tag, rings=2):
        """Replace a patch of the surface by a clean grid and let it settle."""
        nonlocal V, F, W, t, topo
        bm2 = bmesh.new()
        for p_ in V:
            bm2.verts.new(p_)
        bm2.verts.ensure_lookup_table()
        for f in F:
            bm2.faces.new([bm2.verts[i] for i in f])
        tl = bm2.verts.layers.int.new('tag')
        ol = bm2.verts.layers.int.new('oid')
        for i, v in enumerate(bm2.verts):
            v[tl] = int(t[i])
            v[ol] = i
        inner = topo.erode(region, 1)
        _delete_fill(bm2, inner, tl, tag, log)
        bmesh.ops.recalc_face_normals(bm2, faces=list(bm2.faces))
        V2, F2 = _bm_arrays(bm2)
        o2 = np.array([v[ol] for v in bm2.verts], dtype=np.int64)
        t2 = np.array([v[tl] for v in bm2.verts], dtype=np.int64)
        bm2.free()
        tp = Topo(len(V2), F2)
        if tp.volume(V2) < 0:
            F2 = [f[::-1] for f in F2]
            tp = Topo(len(V2), F2)
        W2 = np.zeros((len(V2), W.shape[1]))
        keep = o2 >= 0
        W2[keep] = W[o2[keep]]
        ni = np.flatnonzero(~keep)
        nbs, nbm, dg = tp.nb_safe[ni], tp.nb_mask[ni][..., None], np.maximum(tp.deg[ni], 1)[:, None]
        for _ in range(200):
            W2[ni] = (W2[nbs] * nbm).sum(axis=1) / dg
        W2 /= np.maximum(W2.sum(axis=1, keepdims=True), 1e-9)
        V, F, W, t, topo = V2, F2, W2, t2, tp
        free = topo.dilate(t == tag, rings)
        V = fair(V, topo, free)
        V = fair(V, topo, free)

    # chest: no breasts or nipples, one quiet plane on each side
    for sfx, tag in (('.L', 21), ('.R', 22)):
        bw = W[:, col2['breast' + sfx]]
        refill(bw > 0.10, tag, rings=3)
    # the two breast bones are not used: their share goes to the ribcage bones round them
    for sfx in ('.L', '.R'):
        W[:, col2['breast' + sfx]] = 0.0
    W /= np.maximum(W.sum(axis=1, keepdims=True), 1e-9)
    # navel
    mid = (np.abs(V[:, 0]) < 0.03) & (V[:, 1] < 0.0) & (V[:, 2] > 0.55 * V[:, 2].max()) & (V[:, 2] < 0.70 * V[:, 2].max())
    S = smooth(V, topo, 30, 0.5)
    nrm = topo.normals(V)
    dent = np.einsum('ij,ij->i', S - V, nrm) * mid
    nav = V[int(np.argmax(dent))].copy()
    refill(np.linalg.norm(V - nav, axis=1) < 0.030, 23, rings=2)
    # groin
    gp = helper['genital']
    lo, hi = gp.min(axis=0) - 0.012, gp.max(axis=0) + 0.012
    free = np.all((V > lo) & (V < hi), axis=1) & (V[:, 1] < gp[:, 1].max())
    cdist = np.linalg.norm((V - 0.5 * (lo + hi)) / (0.5 * (hi - lo)), axis=1)
    V = fair(V, topo, free, pin=2.0 * smoothstep(0.7, 1.3, cdist) ** 2)
    wh = W[:, head_cols].sum(axis=1)

    # nails: the last joint of every finger is rounded off
    tipw = W[:, [col2[n] for n in names2 if n.startswith('finger') and '-3' in n]].sum(axis=1)
    V = smooth(V, topo, 6, 0.5, weight=smoothstep(0.5, 0.95, tipw) * 0.9, keep_volume=False)

    # the whole body a little quieter (large forms stay, small anatomy goes)
    handw = W[:, [col2[n] for n in names2 if n.startswith(('finger', 'metacarpal', 'wrist'))]].sum(axis=1)
    footw = W[:, [col2[n] for n in names2 if n.startswith(('foot', 'toecap'))]].sum(axis=1)
    wq = 1.0 - 0.75 * np.clip(handw + footw, 0, 1) - 0.5 * np.clip(wh, 0, 1)
    wq = np.clip(wq, 0.1, 1.0)
    if ROUND_HEAD:
        wq = wq * (1.0 - smoothstep(0.6, 0.95, wh))          # the rounded head is calm already
    V = taubin(V, topo, 10, 0.5, -0.53, weight=wq)
    # the trunk once more, across the surface only: the dimples the chest and navel patches leave,
    # the hollow under the breastbone and the ridges of the rib arches go; chest, waist and back stay
    trunkw = W[:, [col2[n] for n in names2 if n.startswith(('spine', 'root', 'pelvis', 'clavicle', 'breast'))]].sum(axis=1)
    V = smooth_normal_cot(V, topo, TRUNK_CALM, 0.5, -0.53, weight=smoothstep(0.45, 0.85, trunkw))
    # the toe cap: soften the hull's facets without losing its size
    capm = ((t == 6) | (t == 7)).astype(float)
    capm = np.clip(capm + 0.6 * topo.dilate(capm > 0, 2), 0, 1)
    V = taubin(V, topo, 30, 0.5, -0.52, weight=capm)

    # ---- 5. no vertex may sit between only two faces (the patches can leave a few on their
    # edges): two faces that share two edges cannot be split into triangles consistently
    while True:
        inc = np.zeros(len(V), dtype=np.int64)
        for f in F:
            inc[f] += 1
        lone = inc == 2
        if not lone.any():
            break
        F = [[i for i in f if not lone[i]] for f in F]
        F = [f for f in F if len(f) >= 3]
        keep = np.flatnonzero(~lone)
        remap = np.full(len(V), -1, dtype=np.int64)
        remap[keep] = np.arange(len(keep))
        F = [[int(remap[i]) for i in f] for f in F]
        V, W, t = V[keep], W[keep], t[keep]
        log(f'  dissolved {int(lone.sum())} two-face vertices')

    # ---- 6. final size, feet on the ground
    zmin = V[:, 2].min()
    V[:, 2] -= zmin
    s = HEIGHT / V[:, 2].max()
    V *= s
    for b in bones.values():
        b['head'] = (b['head'] - [0, 0, zmin]) * s
        b['tail'] = (b['tail'] - [0, 0, zmin]) * s
    hs = HEAD_SCALE
    f_top, f_bot = E0[2] + FACE_TOP * hs, E0[2] - FACE_BOTTOM * hs
    lm = dict(eye_mid=(E0 - [0, 0, zmin]) * s, mouth=(Mj - [0, 0, zmin]) * s,
              face_c=np.array([0.0, E0[1] + 0.022 * hs, 0.5 * (f_top + f_bot) - zmin]) * s,
              face_ax=np.array([FACE_HALF_WIDTH * hs, 0.0, 0.5 * (f_top - f_bot)]) * s,
              ear_L=(ear_c[1] - [0, 0, zmin]) * s, ear_R=(ear_c[-1] - [0, 0, zmin]) * s,
              navel=(nav - [0, 0, zmin]) * s)
    if head_sh is not None:          # the head's surface, in the final frame (see head_snap)
        head_sh = dict(c=(head_sh['c'] - [0, 0, zmin]) * s, coef=head_sh['coef'] * s, fam=head_fam)
    topo = Topo(len(V), F)
    log(f'  rest body: {len(V)} verts, {len(F)} faces, volume {topo.volume(V) * 1000:.1f} l, height {V[:, 2].max():.3f}')
    return dict(V=V, F=F, W=W, names=names2, bones=bones, landmarks=lm, tag=t, head_sh=head_sh, head_fam=head_fam)


def save_rest(R, path):
    F = R['F']
    flat = np.array([i for f in F for i in f], dtype=np.int32)
    cnt = np.array([len(f) for f in F], dtype=np.int32)
    names = R['names']
    np.savez_compressed(
        path, V=R['V'], F_flat=flat, F_cnt=cnt, W=R['W'].astype(np.float32), names=np.array(names), tag=R['tag'],
        b_head=np.array([R['bones'][n]['head'] for n in names]), b_tail=np.array([R['bones'][n]['tail'] for n in names]),
        b_parent=np.array([R['bones'][n]['parent'] or '' for n in names]),
        lm_keys=np.array(list(R['landmarks'].keys())), lm_vals=np.array(list(R['landmarks'].values())))


def load_rest(path):
    d = np.load(path, allow_pickle=False)
    cnt = d['F_cnt']
    flat = d['F_flat']
    F, k = [], 0
    for c in cnt:
        F.append(flat[k:k + c].tolist())
        k += c
    names = [str(n) for n in d['names']]
    bones = {n: dict(head=d['b_head'][i].copy(), tail=d['b_tail'][i].copy(), parent=(str(d['b_parent'][i]) or None)) for i, n in enumerate(names)}
    lm = {str(k): v for k, v in zip(d['lm_keys'], d['lm_vals'])}
    return dict(V=d['V'].copy(), F=F, W=d['W'].astype(np.float64), names=names, bones=bones, landmarks=lm, tag=d['tag'])
