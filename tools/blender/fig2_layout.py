# fig2_layout.py — where the mannequin's shell panels end: the seam design.
#
# Every seam is written in the coordinates of the REST body (upright, arms a little out), as a
# smooth function that is zero on the seam: a tilted plane across a limb, a soft wave round the
# trunk, an oval round a kneecap. The functions are turned into distances on the POSED surface,
# so a gap that is 2.4 mm wide in the pose is 2.4 mm wide everywhere along its run.
#
#   zone    a recessed dark under-layer between shells (neck, shoulder, elbow, wrist, waist,
#           hip, knee, ankle); a zone is where ALL of its seam functions are positive
#   groove  a thin panel gap (knuckles, toe line, face plate, ear, trunk and limb panel lines)
import numpy as np
from fig2_geom import unit, smoothstep
from fig2_carve import surface_gradient, FAR, OPEN, REAL

# profiles: depth of the recess, width and drop of the lip bevel, run of the wall (metres)
BODY = dict(depth=0.0032, bevel=0.0011, drop=0.0006, wall=0.0007)
LIMB = dict(depth=0.0026, bevel=0.0010, drop=0.00055, wall=0.0006)
WRIST = dict(depth=0.0016, bevel=0.0007, drop=0.0004, wall=0.0005)
LINE = dict(width=0.0024, depth=0.0016, bevel=0.0007, drop=0.0004, wall=0.0005)      # body panel lines
FINE = dict(width=0.0013, depth=0.0008, bevel=0.0004, drop=0.00022, wall=0.0003)     # fingers


class Ctx:
    """Rest coordinates, weights and the posed surface at carving resolution."""

    def __init__(self, X, P, tris, W, names, rig, lm=None):
        self.lm = lm or {}
        self.X = X
        self.Xa = X * 1.0
        self.Xa[:, 0] = np.abs(X[:, 0])          # both sides folded onto the left one
        self.P = P
        self.tris = tris
        self.W = W
        self.names = names
        self.rig = rig
        e = np.concatenate([tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [2, 0]]])
        e = np.unique(np.sort(e, axis=1), axis=0)
        self.edges = e
        self.deg = np.bincount(e.ravel(), minlength=len(P)).astype(float)

    def smooth(self, a, iters):
        """Average a per-vertex value with its neighbours, `iters` times."""
        a = np.asarray(a, float).copy()
        e0, e1 = self.edges[:, 0], self.edges[:, 1]
        for _ in range(iters):
            s = np.bincount(e0, weights=a[e1], minlength=len(a)) + np.bincount(e1, weights=a[e0], minlength=len(a))
            a = 0.5 * a + 0.5 * s / np.maximum(self.deg, 1.0)
        return a

    def w(self, *prefixes):
        cols = [i for i, n in enumerate(self.names) if n.startswith(prefixes)]
        return self.W[:, cols].sum(axis=1)

    def j(self, name):
        return self.rig.h(name)

    def dist(self, f, mask=None, only=None):
        """Signed distance on the posed surface, to first order: f over the length of its slope.
        Outside `mask` the seam does not exist (shell); outside `only` it sets no limit."""
        g = np.linalg.norm(surface_gradient(self.P, self.tris, f), axis=1)
        # the slope is taken from the triangles of the posed surface, and where that surface is
        # squeezed (the inside of a bent elbow or knee) it jumps from one triangle to the next;
        # evened out, the lip and the foot of a wall run parallel to the seam instead of in teeth
        g = self.smooth(g, SLOPE_SMOOTH)
        d = f / np.maximum(g, 1e-9)
        if only is not None:
            d = np.where(only, d, OPEN)
        if mask is not None:
            d = np.where(mask, d, FAR)
        return d

    def plane(self, p, n, folded=True):
        X = self.Xa if folded else self.X
        return (X - np.asarray(p, float)) @ unit(n)

    def oval(self, c, e1, e2, a, b, folded=True):
        """An oval drawn on the surface as seen along e1 x e2 (an elliptic cylinder): > 0 outside.
        It meets the surface squarely, so its outline is clean."""
        X = (self.Xa if folded else self.X) - np.asarray(c, float)
        e1, e2 = unit(e1), unit(e2)
        q = np.sqrt(((X @ e1) / a) ** 2 + ((X @ e2) / b) ** 2)
        return (q - 1.0) * 0.5 * (a + b)

    def near(self, p, r, folded=True):
        X = (self.Xa if folded else self.X) - np.asarray(p, float)
        return np.linalg.norm(X, axis=1) < r

    def seg_dist(self, a, b, folded=True):
        X = (self.Xa if folded else self.X)
        a, b = np.asarray(a, float), np.asarray(b, float)
        ab = b - a
        t = np.clip(((X - a) @ ab) / (ab @ ab), 0.0, 1.0)
        return np.linalg.norm(X - (a + np.outer(t, ab)), axis=1)

    def ellipsoid(self, c, axes, R=None, folded=True):
        """> 0 outside, < 0 inside; roughly metres near the surface of the ellipsoid."""
        X = (self.Xa if folded else self.X) - np.asarray(c, float)
        if R is not None:
            X = X @ R                 # into the ellipsoid's own axes (columns of R)
        a = np.asarray(axes, float)
        q = np.sqrt(((X / a) ** 2).sum(axis=1))
        return (q - 1.0) * a.mean()


def smin(a, b, k):
    """Smooth minimum: like min(a, b) but with the corner rounded over about k metres."""
    m = np.minimum(a, b)
    return m - k * np.log(np.exp(-(a - m) / k) + np.exp(-(b - m) / k))


def smax(a, b, k):
    """Smooth maximum (the rounded intersection of two regions given as distances)."""
    return -smin(-a, -b, k)


def layout(c):
    """Returns (zones, grooves). zone: dict(name, seams=[distance arrays], **profile, ribs=...);
    groove: dict(name, d=distance array, **profile)."""
    zones, grooves = [], []
    X, Xa = c.X, c.Xa
    x, y, z = X[:, 0], X[:, 1], X[:, 2]
    ax = Xa[:, 0]
    w_head = c.w('head', 'jaw', 'oris', 'levator', 'oculi', 'orbicularis', 'risorius', 'temporalis', 'special', 'tongue', 'eye.')
    w_fore = c.w('lowerarm', 'wrist', 'metacarpal', 'finger')
    w_hand = c.w('wrist', 'metacarpal', 'finger')
    w_foot = c.w('foot', 'toecap')

    S, E, Wr = c.j('upperarm01.L'), c.j('lowerarm01.L'), c.j('wrist.L')
    H, K, A = c.j('upperleg01.L'), c.j('lowerleg01.L'), c.j('foot.L')
    u1, u2 = unit(E - S), unit(Wr - E)
    ut, us = unit(K - H), unit(A - K)
    n1, hj = c.j('neck01'), c.j('head')
    trunk = (ax < 0.26) & (w_fore < 0.4)             # not the forearms and hands that hang beside it

    # ---------------- neck: from the collar up to the line under the jaw and round the skull base
    dom = trunk & (z > n1[2] - 0.11) & (ax < 0.17)
    collar = c.plane((0.0, -0.010, n1[2] - 0.004), (0.0, -0.40, 1.0), folded=False)
    jaw = c.plane((0.0, -0.085, hj[2] - 0.078), (0.0, 0.60, -1.0), folded=False)
    na = unit(hj - n1)
    rel = X - n1
    rad = np.linalg.norm(rel - np.outer(rel @ na, na), axis=1)
    column = 0.078 - rad                               # keeps the collar on the neck itself
    zones.append(dict(name='neck', seams=[c.dist(smin(collar, column, 0.010), dom), c.dist(jaw, dom)],
                      ribs=dict(coord=rel @ na, period=0.0044, amp=0.0006), **LIMB))

    # ---------------- shoulder: an even strap of under-layer over the shoulder, between the armhole
    # of the trunk shell and the upper-arm shell (which comes up over the top of the shoulder);
    # it widens under the arm, where the armpit is all under-layer
    dom = (ax > 0.06) & (z > S[2] - 0.24) & (z < S[2] + 0.14) & (w_fore < 0.4) & (w_head < 0.5)
    side = c.plane(S + np.array([-0.040, 0.0, 0.0]), (1.0, 0.0, -0.22))        # the armhole's edge on chest and back
    under = c.plane(S + np.array([0.0, 0.0, -0.112]), (0.0, 0.0, 1.0))        # ... and under the arm
    cap_p, cap_n = S + np.array([-0.016, 0.0, 0.050]), np.array([0.99, 0.0, -0.10])
    cap = -c.plane(cap_p, cap_n)
    zones.append(dict(name='shoulder', seams=[c.dist(smin(side, under, 0.016), dom), c.dist(cap, dom)], **LIMB))

    # ---------------- elbow: a band of under-layer, wide in the fold of the arm, narrow behind,
    # where the forearm shell runs up over the point of the elbow in a rounded tongue
    dom = c.near(E, 0.17) & (c.w('upperarm', 'lowerarm') > 0.3)
    ins = unit(0.5 * (S + Wr) - E)                       # toward the inside of the bend
    up_e = c.plane(E - u1 * 0.054, u1 + 0.26 * ins)
    lo_e = c.plane(E + u2 * 0.046, -u2 + 0.26 * ins)
    um = unit(u1 + u2)
    um = unit(um - ins * (um @ ins))
    tongue = c.oval(E + um * 0.036, um, np.cross(ins, um), 0.070, 0.029)          # an arch: widest where it leaves the band's edge
    # on the back of the elbow only: the oval is cut off by a plane through the elbow, with a
    # rounded corner (a smooth intersection of two distances, so the seam has no kinks or teeth)
    tongue = smax(tongue, (Xa - E) @ ins - 0.010, 0.006)
    lo_elbow = smin(lo_e, tongue, 0.007)
    zones.append(dict(name='elbow', seams=[c.dist(up_e, dom), c.dist(lo_elbow, dom)], **LIMB))

    # ---------------- wrist
    dom = c.near(Wr, 0.085)
    hd = unit(c.j('finger3-1.L') - Wr)
    up_w = c.plane(Wr - u2 * 0.016, u2)
    lo_w = c.plane(Wr + hd * 0.012, -hd)
    zones.append(dict(name='wrist', seams=[c.dist(up_w, dom), c.dist(lo_w, dom)], **WRIST))

    # ---------------- waist: under the ribcage shell, above the pelvis shell; a bellows
    dom = trunk & (z > H[2] + 0.03) & (z < c.j('spine01')[2] + 0.03)
    phi = np.arctan2(x, -(y + 0.045))                   # 0 in front, pi at the back
    zr = RIB[0] + RIB[1] * np.cos(phi) + RIB[2] * np.cos(2 * phi)
    zp = PEL[0] + PEL[1] * np.cos(phi) + PEL[2] * np.cos(2 * phi)
    zones.append(dict(name='waist', seams=[c.dist(zr - z, dom), c.dist(z - zp, dom)],
                      ribs=dict(coord=z, period=0.0056, amp=0.0008), **BODY))

    # ---------------- hip: the leg opening of the pelvis shell (steep along the groin in front,
    # level under the seat behind) and, a hand's width lower, the top of the thigh shell
    dom = trunk & (z < H[2] + 0.20) & (z > K[2] + 0.12)
    slope = 0.46 - 0.34 * np.tanh((y + 0.005) / 0.03)
    line = (H[2] - 0.066) + ax * slope
    zones.append(dict(name='hip', seams=[c.dist(line - z, dom), c.dist(z - (line - 0.058), dom)], **BODY))

    # ---------------- knee: under-layer behind and beside the knee; in front the shin shell comes
    # up over the kneecap in a rounded tongue, and the thigh shell stops a finger's width above it
    dom = (np.abs(z - K[2]) < 0.17) & (ax < 0.30)
    back = np.array([0.0, 1.0, 0.0])
    up_k = c.plane(K - ut * 0.076, ut + 0.30 * back)
    lo_k = c.plane(K + us * 0.058, -us + 0.30 * back)
    tongue = c.oval(K + np.array([0.0, 0.0, -0.044]), (1.0, 0.0, 0.0), (0.0, 0.0, 1.0), 0.036, 0.088)   # an arch over the kneecap
    tongue = smax(tongue, y - (K[1] + 0.006), 0.006)                         # on the front of the knee only
    zones.append(dict(name='knee', seams=[c.dist(up_k, dom), c.dist(smin(lo_k, tongue, 0.008), dom)], **BODY))

    # ---------------- ankle: between the end of the shin shell and the collar of the foot shell
    dom = (z < A[2] + 0.17) & (ax < 0.32) & (w_fore < 0.4)
    up_a = c.plane(A - us * 0.066, us)
    lo_a = c.plane(A + np.array([0.0, 0.0, 0.012]), (0.0, -0.22, 1.0))
    zones.append(dict(name='ankle', seams=[c.dist(up_a, dom), c.dist(lo_a, dom)], **LIMB))

    # ---------------- grooves
    # the face plate: its outline follows the edge of the calm face surface
    fc, fa = c.lm['face_c'], c.lm['face_ax']
    rr = np.sqrt((x / (FACE_NARROW * fa[0])) ** 2 + ((z - fc[2]) / fa[2]) ** 2)
    dom = (z > hj[2] - 0.10) & (y < fc[1] + 0.012) & (ax < 0.12)
    grooves.append(dict(name='face', d=c.dist((rr - FACE_SEAM) * fa[0], dom), **LINE))
    # the ear: a small oval set into the side of the head
    ec = c.lm['ear_L']
    re = np.sqrt(((y - ec[1]) / 0.015) ** 2 + ((z - ec[2]) / 0.021) ** 2)
    dom = (ax > 0.03) & (re < 3.0) & (z > hj[2] - 0.05) & (ax < 0.12)
    grooves.append(dict(name='ear', d=c.dist((re - 1.0) * 0.018, dom), **LINE))
    # the trunk's centre line, front and back, from the collar to between the legs
    dom = trunk & (ax < 0.07) & (z > H[2] - 0.105) & (z < n1[2] + 0.030 - 0.5 * np.maximum(0.0, -y - 0.03))
    grooves.append(dict(name='centre', d=c.dist(x, dom), **LINE))

    # one long line down the outside of every limb shell, from joint to joint, and a yoke
    # across the shoulder blades: the big shells are made of panels too
    xh = np.array([1.0, 0.0, 0.0])
    for nm, a0, ax_, lo_z, hi_z, turn in (('thigh', H, ut, K[2] - 0.03, H[2] + 0.040, 0.45), ('shin', K, us, A[2] + 0.02, K[2] + 0.03, 0.55)):
        out = unit(xh - ax_ * (xh @ ax_))
        fwd = np.cross(ax_, out)
        if fwd[1] > 0:
            fwd = -fwd
        nrm = unit(fwd - turn * out)                 # the line sits a little to the front of the side
        rel_ = Xa - a0
        dom = (z > lo_z) & (z < hi_z) & (ax < 0.30) & (rel_ @ out > 0.012) & (w_fore < 0.4)
        grooves.append(dict(name='line_' + nm, d=c.dist(rel_ @ nrm, dom), **LINE))
    for nm, a0, b0, ax_ in (('uparm', S, E, u1), ('forearm', E, Wr, u2)):
        outd = -ins
        outd = unit(outd - ax_ * (outd @ ax_))
        nrm = np.cross(ax_, outd)
        rel_ = Xa - a0
        t_ = (rel_ @ ax_) / np.linalg.norm(b0 - a0)
        # both ends run out inside a joint zone: the shoulder strap and the elbow band for the
        # upper arm, the elbow band (above the tongue) and the wrist for the forearm
        dom = (rel_ @ outd > 0.010) & (c.seg_dist(a0, b0) < 0.12) & (w_hand < 0.5)
        if nm == 'uparm':
            dom &= ((Xa - cap_p) @ unit(cap_n) > -0.010) & (lo_elbow > 0.0015) & (t_ < 1.2)
        else:
            dom &= (up_e > 0.0015) & (t_ < 1.02) & (t_ > -0.4)
        grooves.append(dict(name='line_' + nm, d=c.dist(rel_ @ nrm, dom), **LINE))
    yoke = z - (S[2] - 0.090 + 3.9 * x * x)
    dom = trunk & (y > 0.0) & (ax < 0.165) & (z > S[2] - 0.16) & (z < S[2] + 0.04)
    grooves.append(dict(name='yoke', d=c.dist(yoke, dom), **LINE))

    # toes: one line across the toe cap
    tc_h, tc_t = c.j('toecap.L'), c.rig.t('toecap.L')
    fw = unit(tc_t - tc_h)
    dom = c.near(tc_h, 0.11) & (z < 0.12)
    grooves.append(dict(name='toe', d=c.dist(c.plane(tc_h + fw * 0.012, fw + np.array([0.0, 0.0, 0.25])), dom), **LINE))

    # fingers: a fine line at every joint; the knuckle line runs right across the hand
    n_palm = unit(np.cross(c.j('finger2-1.L') - Wr, c.j('finger5-1.L') - Wr))
    across = unit(c.j('finger5-1.L') - c.j('finger2-1.L'))
    along = unit(np.cross(across, n_palm))
    if along @ hd < 0:
        along = -along
    thumb = c.seg_dist(c.j('finger1-1.L'), c.rig.t('finger1-3.L')) < 0.017
    mcp_mid = 0.5 * (c.j('finger2-1.L') + c.j('finger5-1.L'))
    dom = c.near(mcp_mid, 0.075) & ~thumb
    grooves.append(dict(name='knuckles', d=c.dist(c.plane(mcp_mid + along * 0.004, along), dom), **FINE))
    for k in (1, 2, 3, 4, 5):
        for jn in ((3,) if k == 1 else (2, 3)):       # the thumb's lower joint lies in the web of the hand
            b = f'finger{k}-{jn}.L'
            hb, tb = c.j(b), c.rig.t(b)
            others = c.w(*[f'finger{m}-' for m in (1, 2, 3, 4, 5) if m != k])
            dom = c.near(hb, 0.026) & (others < 0.3) & (w_hand > 0.5)
            grooves.append(dict(name=f'f{k}{jn}', d=c.dist(c.plane(hb, tb - hb), dom), **FINE))
    return zones, grooves


SLOPE_SMOOTH = 12         # steps of evening out the slope that turns a seam function into a distance (Ctx.dist)
FACE_NARROW = 0.90        # ... and a little narrower than tall, to stay on the clean patch at the cheeks
FACE_SEAM = 0.88          # the face plate's outline, as a multiple of the face opening's size (just inside it)
# the two lines of the waist, as height round the trunk: mean, front-back, and side terms
RIB = (1.206, 0.0475, 0.031)
PEL = (1.085, -0.025, -0.015)


def carve(X1, P1, F1, W1, names, rig, lm=None, log=print, design=None, normals=None):
    """Cut the seam design into the posed surface.
    X1: rest coordinates, P1: posed coordinates, F1: polygons, W1: weights (all at the same,
    subdivided, resolution). normals: optional (N, share): exact normals of the posed surface
    and how much of them to take per vertex (the rounded head brings its own).
    Returns V, N, faces, is_joint (per face)."""
    from fig2_carve import Carver, fan_tris, vertex_normals, profile
    from fig2_geom import smoothstep
    tris = fan_tris(F1)
    N1 = vertex_normals(P1, tris)
    if normals is not None:
        Nx, share = normals
        N1 = unit(N1 + share[:, None] * (Nx - N1))
    ctx = Ctx(X1, P1, tris, W1, names, rig, lm)
    zones, grooves = (design or layout)(ctx)
    fields = {}
    for zn in zones:
        for i, d in enumerate(zn['seams']):
            fields[f"{zn['name']}:{i}"] = d
        if zn.get('ribs'):
            fields[f"{zn['name']}:rib"] = zn['ribs']['coord']
    for g in grooves:
        fields[g['name']] = g['d']
    C = Carver(P1, N1, F1, fields, extra={'rest': X1})
    ncut = 0
    for zn in zones:
        for i in range(len(zn['seams'])):
            for lv in (-zn['bevel'], 0.0, zn['wall']):
                ncut += C.cut(f"{zn['name']}:{i}", lv)
    for g in grooves:
        hw = 0.5 * g['width']
        for lv in (hw + g['bevel'], hw, hw - g['wall']):
            ncut += C.cut(g['name'], lv)
            ncut += C.cut(g['name'], -lv)

    def zone_G(zn):
        G = np.min(np.stack([C.field(f"{zn['name']}:{i}") for i in range(len(zn['seams']))]), axis=0)
        return np.where(G < -REAL, FAR, G)

    # bellows: ribs run across the floor of a zone only, so their lines are cut there only
    for zn in zones:
        rb = zn.get('ribs')
        if not rb:
            continue
        name = f"{zn['name']}:rib"
        G = zone_G(zn)
        col = C.fcol[name]
        floor = G >= zn['wall'] - 1e-9
        C.A[:C.n, col] = np.where(floor, C.A[:C.n, col], FAR)
        v = C.A[:C.n, col][floor]
        if len(v) == 0:
            continue
        q4 = rb['period'] / 4.0
        for k in range(int(np.floor(v.min() / q4)) + 1, int(np.ceil(v.max() / q4))):
            ncut += C.cut(name, k * q4, snap=1.2e-4)

    V, N = C.verts(), C.normals()
    off = np.zeros(len(V))
    q = np.zeros(len(V))              # 0 on the shell .. 1 on the floor of a recess
    qlip = np.zeros(len(V))           # the q of the lip of whatever governs this vertex
    ribbed = np.zeros(len(V), dtype=bool)
    for zn in zones:
        G = zone_G(zn)
        h = profile(G, zn['depth'], zn['bevel'], zn['wall'], zn['drop'])
        qz = -h / zn['depth']
        take = qz > q
        q = np.where(take, qz, q)
        qlip = np.where(take, zn['drop'] / zn['depth'], qlip)
        rb = zn.get('ribs')
        if rb:
            r = C.field(f"{zn['name']}:rib")
            on = np.abs(r) < REAL
            ramp = smoothstep(zn['wall'], zn['wall'] + 0.004, G)
            h = h - np.where(on, rb['amp'] * 0.5 * (1.0 - np.cos(2 * np.pi * r / rb['period'])) * ramp, 0.0)
            ribbed |= on & (ramp > 0)
        off = np.minimum(off, h)
        # a zone must be closed by its own seams: its floor may not run into the edge of the
        # region its functions are defined on (that edge follows the mesh and would show as steps)
        far = np.stack([C.field(f"{zn['name']}:{i}") for i in range(len(zn['seams']))]).min(axis=0) < -REAL
        zn['_floor'] = (G > 0)
        zn['_far'] = far
    groove_wall = np.zeros(len(V), dtype=bool)
    for g in grooves:
        G = 0.5 * g['width'] - np.abs(C.field(g['name']))
        G = np.where(np.abs(C.field(g['name'])) > REAL, FAR, G)
        h = profile(G, g['depth'], g['bevel'], g['wall'], g['drop'])
        qz = -h / g['depth']
        take = qz > q
        q = np.where(take, qz, q)
        qlip = np.where(take, g['drop'] / g['depth'], qlip)
        groove_wall |= take & (G > -1e-7)
        off = np.minimum(off, h)
        g['_floor'] = (G > 0)
        g['_far'] = C.field(g['name']) < -REAL
    V2 = V + N * off[:, None]
    faces = C.faces()
    Xr = C.extra('rest')
    zfloor = np.zeros(len(V), dtype=bool)
    for zn in zones:
        zfloor |= zone_G(zn) > zn['wall']
    for item in zones + grooves:
        leak, where = 0, []
        fl_, fr_ = item['_floor'], item['_far']
        hidden = zfloor if item in grooves else np.zeros(len(V), dtype=bool)
        for f in faces:
            if fr_[f].any() and fl_[f].any() and not (fr_[f] | hidden[f]).all():
                leak += 1
                where.append(Xr[f].mean(axis=0))
        if leak:
            w_ = np.round(np.array(where), 3)
            log(f"  WARNING: '{item['name']}' runs into the edge of its region at {leak} faces, rest position about "
                f"{np.round(np.abs(w_).min(axis=0), 3)} .. {np.round(np.abs(w_).max(axis=0), 3)}")
    # material: the floor of every recess is the dark under-layer; so are the walls of the thin
    # grooves. The wall of a shell edge over a joint zone keeps the shell's own colour.
    is_joint = np.zeros(len(faces), dtype=bool)
    for i, f in enumerate(faces):
        qf = q[f]
        if qf.min() > 0.999:
            is_joint[i] = True
        elif qf.max() > 0.999 and groove_wall[f].all():
            is_joint[i] = True
    # normals: the smooth normal of the uncut surface everywhere, except on the lips and the
    # ribs, which take the normal of the cut geometry (a small rounded edge; rounded ribs)
    tris2 = fan_tris(faces)
    Ng = vertex_normals(V2, tris2)
    lip = (np.abs(q - qlip) < 1e-4) & (qlip > 0)
    N2 = np.where((lip | ribbed)[:, None], Ng, N)
    log(f'  carved: {ncut} face cuts, {len(V2)} verts, {len(faces)} faces, {len(tris2)} triangles, {int(is_joint.sum())} joint faces')
    return V2, unit(N2), faces, is_joint
