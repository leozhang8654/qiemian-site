# fig2_chair.py — the chair: an original sled-base side chair (two bent steel-tube loops, a thin
# moulded shell, two leather cushions with piped seams and top-stitching). The design and the
# mesh builders are carried over from build_figure.py (same project, same authors); what is new
# is how the cushion takes the sitter: it is pressed in under the real body surface and the
# dent spreads the way a padded leather top gives way.
import bpy, bmesh, math
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

# --- chair ---
SEAT_TOP   = 0.440         # nominal top of the seat cushion at the seat centre
SEAT_W     = 0.580
SEAT_D     = 0.540
SEAT_TILT  = 1.5           # degrees, front higher than back
CUSHION_T  = 0.066
BACK_RAKE  = 14.0          # degrees the backrest leans back from vertical
N_AROUND   = 40


def seat_z(y):
    return SEAT_TOP - math.tan(math.radians(SEAT_TILT)) * y


def V(*a):
    return np.array(a, dtype=float)

def unit(v):
    v = np.asarray(v, float)
    return v / np.linalg.norm(v)

def rot(axis, deg):
    """3x3 rotation about a principal axis ('x','y','z') or an arbitrary vector."""
    a = math.radians(deg)
    c, s = math.cos(a), math.sin(a)
    if isinstance(axis, str):
        if axis == 'x': return np.array([[1, 0, 0], [0, c, -s], [0, s, c]], float)
        if axis == 'y': return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]], float)
        return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]], float)
    x, y, z = unit(axis)
    C = 1 - c
    return np.array([[c + x*x*C, x*y*C - z*s, x*z*C + y*s],
                     [y*x*C + z*s, c + y*y*C, y*z*C - x*s],
                     [z*x*C - y*s, z*y*C + x*s, c + z*z*C]], float)

def aim(d, front):
    """Limb frame: local -Z runs along d (proximal -> distal), local -Y (the limb's
    'front' in the standing rest pose) points as close to `front` as possible."""
    z = -unit(d)
    f = np.asarray(front, float)
    f = f - z * f.dot(z)
    y = -unit(f)
    x = np.cross(y, z)
    return np.column_stack([x, y, z])

def mat4(R=None, t=(0, 0, 0)):
    m = np.eye(4)
    if R is not None: m[:3, :3] = R
    m[:3, 3] = t
    return m

def xf(m, pts):
    pts = np.asarray(pts, float)
    return pts @ m[:3, :3].T + m[:3, 3]

def slerp_R(Ra, Rb, t):
    """Rotation part-way from Ra to Rb."""
    D = Ra.T @ Rb
    ang = math.acos(max(-1.0, min(1.0, (np.trace(D) - 1) / 2)))
    if ang < 1e-6: return Ra.copy()
    ax = V(D[2, 1] - D[1, 2], D[0, 2] - D[2, 0], D[1, 0] - D[0, 1])
    return Ra @ rot(ax, math.degrees(ang) * t)

def ik2(root, target, l1, l2, ref, swivel=0.0):
    """Two-bone IK. Returns (mid joint, clamped end). The mid joint lies in the plane
    through root->target that contains `ref`, turned about that axis by `swivel` degrees."""
    root, target = np.asarray(root, float), np.asarray(target, float)
    ax = target - root
    dist = np.linalg.norm(ax)
    reach = l1 + l2 - 1e-5
    if dist > reach:                       # out of reach: pull the target in
        target = root + ax * (reach / dist)
        ax, dist = target - root, reach
    a = ax / dist
    r = np.asarray(ref, float)
    r = unit(r - a * r.dot(a))
    r = rot(a, swivel) @ r
    x = (l1*l1 - l2*l2 + dist*dist) / (2 * dist)
    h = math.sqrt(max(l1*l1 - x*x, 0.0))
    return root + a * x + r * h, target

def pchip(x, Y, xq):
    """Shape-preserving cubic interpolation of the columns of Y (no overshoot)."""
    x = np.asarray(x, float); Y = np.asarray(Y, float); xq = np.asarray(xq, float)
    if x[0] > x[-1]:
        x, Y = x[::-1], Y[::-1]
    h = np.diff(x)
    d = np.diff(Y, axis=0) / h[:, None]
    m = np.zeros_like(Y)
    if len(x) == 2:
        m[:] = d[0]
    else:
        for i in range(1, len(x) - 1):
            w1, w2 = 2*h[i] + h[i-1], h[i] + 2*h[i-1]
            ok = (d[i-1] * d[i]) > 0
            with np.errstate(divide='ignore', invalid='ignore'):
                hm = (w1 + w2) / (w1 / d[i-1] + w2 / d[i])
            m[i] = np.where(ok, hm, 0.0)
        m[0], m[-1] = d[0], d[-1]
    idx = np.clip(np.searchsorted(x, xq) - 1, 0, len(x) - 2)
    t = ((xq - x[idx]) / h[idx])[:, None]
    hh = h[idx][:, None]
    h00 = 2*t**3 - 3*t**2 + 1; h10 = t**3 - 2*t**2 + t
    h01 = -2*t**3 + 3*t**2;    h11 = t**3 - t**2
    return h00*Y[idx] + h10*hh*m[idx] + h01*Y[idx+1] + h11*hh*m[idx+1]


class Mesh:
    """Plain vertex/face container used before anything touches bpy."""
    def __init__(self, v, f):
        self.v = np.asarray(v, float).reshape(-1, 3)
        self.f = list(f)

    def xf(self, m):
        return Mesh(xf(m, self.v), self.f)

    def mirrored(self):
        return Mesh(self.v * V(-1, 1, 1), [tuple(reversed(f)) for f in self.f])

    def tris(self):
        return sum(len(f) - 2 for f in self.f)

    def volume(self):
        v = self.v; tot = 0.0
        for f in self.f:
            a = v[f[0]]
            for i in range(1, len(f) - 1):
                tot += a.dot(np.cross(v[f[i]], v[f[i+1]]))
        return tot / 6.0

    def outward(self):
        if self.volume() < 0:
            self.f = [tuple(reversed(f)) for f in self.f]
        return self

    def rewound(self):
        """Make the winding consistent over the whole closed surface, facing outward."""
        bm = bmesh.new()
        vs = [bm.verts.new(tuple(p)) for p in self.v]
        for f in self.f:
            bm.faces.new([vs[i] for i in f])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        bm.verts.index_update()
        faces = [tuple(v.index for v in f.verts) for f in bm.faces]
        bm.free()
        return Mesh(self.v, faces).outward()

    def bvh(self):
        return BVHTree.FromPolygons([tuple(p) for p in self.v], self.f)

    @staticmethod
    def join(meshes):
        vs, fs, off = [], [], 0
        for m in meshes:
            vs.append(m.v)
            fs += [tuple(i + off for i in f) for f in m.f]
            off += len(m.v)
        return Mesh(np.vstack(vs), fs)


def sec(z, w, d, cx=0.0, cy=0.0, e=2.0, g=0.0, tx=0.0, ty=0.0, bx=0.0, by=0.0):
    """One cross-section of a loft, in the plane z = const (optionally tilted).
    w = half width in x: number or (toward -x, toward +x)
    d = half depth in y: number or (front = toward -y, back = toward +y)
    e = superellipse exponent: number or (front half, back half); 2 = ellipse
    g = egg factor: > 0 narrows the front and widens the back
    tx, ty = tilt of the section plane (dz/dx, dz/dy)
    bx, by = bow of the section: rise at the two sides / at front and back (curved seams)"""
    wn, wp = w if isinstance(w, tuple) else (w, w)
    dn, dp = d if isinstance(d, tuple) else (d, d)
    ef, eb = e if isinstance(e, tuple) else (e, e)
    return [z, cx, cy, wn, wp, dn, dp, ef, eb, g, tx, ty, bx, by]

def ring(p, n, inset=0.0, scale=1.0, dz=0.0):
    z, cx, cy, wn, wp, dn, dp, ef, eb, g, tx, ty, bx, by = p
    th = np.arange(n) * (2 * math.pi / n)
    c, s = np.cos(th), np.sin(th)
    c[np.abs(c) < 1e-12] = 0.0; s[np.abs(s) < 1e-12] = 0.0
    e = np.where(s < 0, ef, eb)
    xu = np.sign(c) * np.abs(c) ** (2.0 / e)
    yu = np.sign(s) * np.abs(s) ** (2.0 / e)
    x = np.where(c >= 0, wp, wn) * xu * (1.0 + g * yu)
    y = np.where(s >= 0, dp, dn) * yu
    if inset:
        r = np.hypot(x, y)
        k = np.maximum(r - inset, 1e-5) / np.maximum(r, 1e-9)
        x, y = x * k, y * k
    x, y = x * scale, y * scale
    bow = bx * (xu * scale) ** 2 + by * (yu * scale) ** 2
    return np.column_stack([cx + x, cy + y, z + dz + tx * x + ty * y + bow])

def loft(sections, n=N_AROUND, step=0.010, cap0=(0.006, 0.004), cap1=(0.006, 0.004),
         nf=4, nd=4, even=False):
    """Closed, watertight surface through a stack of cross-sections.
    cap0 / cap1 = (edge radius, crown height) of the rounded end at the first / last section.
    nd = rings across each end face (a pair sets the two ends apart); even = space them evenly."""
    S = np.array(sections, float)
    z0, z1 = S[0, 0], S[-1, 0]
    m = max(2, int(math.ceil(abs(z1 - z0) / step)) + 1)
    zq = np.linspace(z0, z1, m)
    P = pchip(S[:, 0], S, zq)
    P[:, 0] = zq
    sgn = 1.0 if z1 > z0 else -1.0
    rings = []

    nd0, nd1 = nd if isinstance(nd, tuple) else (nd, nd)

    def cap_rings(p, direction, rho, crown, reverse):
        out = []
        ndc = nd0 if reverse else nd1
        for j in range(1, nf + 1):
            a = (j / nf) * math.pi / 2
            out.append(ring(p, n, inset=rho * (1 - math.cos(a)), dz=direction * rho * math.sin(a)))
        for j in range(1, ndc):
            if even:
                sc = 1.0 - j / ndc; rise = 1.0 - sc * sc
            else:
                a = (j / ndc) * math.pi / 2
                sc, rise = math.cos(a), math.sin(a)
            out.append(ring(p, n, inset=rho, scale=sc, dz=direction * (rho + crown * rise)))
        pole = V(p[1], p[2], p[0] + direction * (rho + crown))
        return (out[::-1], pole) if reverse else (out, pole)

    r0, pole0 = cap_rings(P[0], -sgn, cap0[0], cap0[1], True)
    r1, pole1 = cap_rings(P[-1], sgn, cap1[0], cap1[1], False)
    rings = r0 + [ring(p, n) for p in P] + r1
    return skin(rings, pole0, pole1)

def ellipsoid(center, radii, n=28, m=14):
    """Closed UV ellipsoid."""
    rx, ry, rz = radii if not np.isscalar(radii) else (radii,) * 3
    verts, faces = [], []
    for i in range(1, m):
        a = math.pi * i / m
        for k in range(n):
            b = 2 * math.pi * k / n
            verts.append((rx * math.sin(a) * math.cos(b), ry * math.sin(a) * math.sin(b), rz * math.cos(a)))
    verts += [(0, 0, rz), (0, 0, -rz)]
    top, bot = len(verts) - 2, len(verts) - 1
    for i in range(m - 2):
        for k in range(n):
            k2 = (k + 1) % n
            faces.append((i*n + k, i*n + k2, (i+1)*n + k2, (i+1)*n + k))
    for k in range(n):
        k2 = (k + 1) % n
        faces.append((top, k2, k))
        faces.append((bot, (m-2)*n + k, (m-2)*n + k2))
    return Mesh(np.array(verts) + np.asarray(center, float), faces).outward()

def fillet_path(pts, radius, seg=8, closed=True):
    """Polyline through pts with every corner replaced by an arc of the given radius."""
    pts = [np.asarray(p, float) for p in pts]
    n = len(pts)
    out = []
    rng = range(n) if closed else range(1, n - 1)
    if not closed: out.append(pts[0])
    for i in rng:
        p0, p, p1 = pts[(i - 1) % n], pts[i], pts[(i + 1) % n]
        a, b = unit(p0 - p), unit(p1 - p)
        ang = math.acos(max(-1, min(1, a.dot(b))))
        r = radius[i] if isinstance(radius, (list, tuple)) else radius
        t = r / math.tan(ang / 2)
        t = min(t, 0.49 * np.linalg.norm(p0 - p), 0.49 * np.linalg.norm(p1 - p))
        r = t * math.tan(ang / 2)
        c = p + unit(a + b) * (r / math.sin(ang / 2))
        s, e = p + a * t - c, p + b * t - c
        sweep = math.pi - ang
        axis = unit(np.cross(s, e))
        for j in range(seg + 1):
            out.append(c + rot(axis, math.degrees(sweep) * j / seg) @ s)
    if not closed: out.append(pts[-1])
    return np.array(out)

def tube(path, radius, n=12, closed=True, up=(0, 0, 1), squash=1.0):
    """Sweep a circle (optionally squashed along the frame's second axis) along a path."""
    P = np.asarray(path, float)
    K = len(P)
    up = np.asarray(up, float)
    rings = []
    for i in range(K):
        if closed:
            t = unit(P[(i + 1) % K] - P[i - 1])
        else:
            t = unit(P[min(i + 1, K - 1)] - P[max(i - 1, 0)])
        a = up - t * up.dot(t)
        if np.linalg.norm(a) < 1e-6:
            a = V(1, 0, 0) - t * t[0]
        a = unit(a); b = np.cross(t, a)
        th = np.arange(n) * (2 * math.pi / n)
        rings.append(P[i] + radius * (np.outer(np.cos(th), a) * squash + np.outer(np.sin(th), b)))
    verts = np.vstack(rings)
    faces = []
    last = K if closed else K - 1
    for i in range(last):
        a0, b0 = i * n, ((i + 1) % K) * n
        for k in range(n):
            k2 = (k + 1) % n
            faces.append((a0 + k, a0 + k2, b0 + k2, b0 + k))
    if not closed:
        verts = np.vstack([verts, P[0][None, :], P[-1][None, :]])
        c0, c1 = K * n, K * n + 1
        for k in range(n):
            k2 = (k + 1) % n
            faces.append((c0, k2, k))
            faces.append((c1, (K-1)*n + k, (K-1)*n + k2))
    return Mesh(verts, faces).outward()

def skin(rings, pole0, pole1):
    """Closed surface from a stack of rings (each n x 3) and a pole at either end."""
    n = len(rings[0]); nr = len(rings)
    verts = np.vstack(list(rings) + [np.asarray(pole0, float)[None, :], np.asarray(pole1, float)[None, :]])
    faces = []
    for i in range(nr - 1):
        a, b = i * n, (i + 1) * n
        for k in range(n):
            k2 = (k + 1) % n
            faces.append((a + k, a + k2, b + k2, b + k))
    ip0, ip1 = nr * n, nr * n + 1
    for k in range(n):
        k2 = (k + 1) % n
        faces.append((ip0, k2, k))
        faces.append((ip1, (nr - 1) * n + k, (nr - 1) * n + k2))
    return Mesh(verts, faces).outward()

def ball_stub(cz, R, stub, z_end, n=28, da=11.25):
    """Dark joint piece as ONE closed shell: an ellipsoid centred at z = cz that runs
    on into a stub (half sizes `stub`) ending at z_end, above or below the ball."""
    rx, ry, rz = R
    sx, sy = stub
    sg = 1.0 if z_end > cz else -1.0
    a1 = 180.0 - math.degrees(math.asin(min(sx / rx, 0.999)))
    th = np.arange(n) * (2 * math.pi / n)
    c, s_ = np.cos(th), np.sin(th)
    rings = []
    for a in np.linspace(da, a1, max(4, int(round((a1 - da) / da)) + 1)):
        sa, ca = math.sin(math.radians(a)), math.cos(math.radians(a))
        rings.append(np.column_stack([rx * sa * c, ry * sa * s_, np.full(n, cz - sg * rz * ca)]))
    z0 = cz - sg * rz * math.cos(math.radians(a1))
    k0 = math.sin(math.radians(a1))
    for t in (0.5, 1.0):
        z = z0 + (z_end - z0) * t
        kx = rx * k0 + (sx - rx * k0) * t; ky = ry * k0 + (sy - ry * k0) * t
        rings.append(np.column_stack([kx * c, ky * s_, np.full(n, z)]))
    rings.append(np.column_stack([sx * 0.8 * c, sy * 0.8 * s_, np.full(n, z_end + sg * 0.003)]))
    return skin(rings, (0, 0, cz - sg * rz), (0, 0, z_end + sg * 0.003))

def sphere_patch(r_out, r_in, ax, ay, n=40, m=7, e=2.6):
    """Thick patch of a sphere (a shell cap over a ball joint), centred on +Z, reaching
    ax degrees to either side along x and ay degrees along y, with a chamfered rim."""
    th = np.arange(n) * (2 * math.pi / n)
    c, s_ = np.cos(th), np.sin(th)
    ux = np.sign(c) * np.abs(c) ** (2.0 / e); uy = np.sign(s_) * np.abs(s_) ** (2.0 / e)
    def ringat(rho, r):
        a = np.radians(ax) * rho * ux; b = np.radians(ay) * rho * uy
        d = np.column_stack([np.sin(a) * np.cos(b), np.sin(b) * np.cos(a), np.cos(a) * np.cos(b)])
        d /= np.linalg.norm(d, axis=1)[:, None]
        return d * r
    rings = [ringat(j / m, r_out) for j in range(1, m)]
    rings += [ringat(0.965, r_out), ringat(1.0, r_out - 0.0022), ringat(1.0, r_in)]
    rings += [ringat(j / 3, r_in) for j in (2, 1)]
    return skin(rings, (0, 0, r_out), (0, 0, r_in))

def tube_loop(path, radius, n=12):
    """Round tube along a closed path that may turn in any direction."""
    P = np.asarray(path, float); K = len(P)
    T = [unit(P[(i + 1) % K] - P[i - 1]) for i in range(K)]
    def carry(a, t0, t1):
        ax = np.cross(t0, t1); sn = np.linalg.norm(ax)
        if sn < 1e-9: return a
        return rot(ax, math.degrees(math.atan2(sn, t0.dot(t1)))) @ a
    a = np.cross(T[0], V(0, 0, 1))
    if np.linalg.norm(a) < 1e-6: a = np.cross(T[0], V(1, 0, 0))
    A = [unit(a)]
    for i in range(1, K): A.append(carry(A[-1], T[i - 1], T[i]))
    end = carry(A[-1], T[-1], T[0])
    twist = math.degrees(math.atan2(np.cross(end, A[0]).dot(T[0]), end.dot(A[0])))
    th = np.arange(n) * (2 * math.pi / n)
    rings = []
    for i in range(K):
        a = rot(T[i], twist * i / K) @ A[i]
        b = np.cross(T[i], a)
        rings.append(P[i] + radius * (np.outer(np.cos(th), a) + np.outer(np.sin(th), b)))
    verts = np.vstack(rings); faces = []
    for i in range(K):
        a0, b0 = i * n, ((i + 1) % K) * n
        for k in range(n):
            k2 = (k + 1) % n
            faces.append((a0 + k, a0 + k2, b0 + k2, b0 + k))
    return Mesh(verts, faces).outward()

def soft_floor(v, axis, limit, soft=0.004):
    """Flatten everything below `limit` on an axis, with a rounded transition."""
    out = v.copy()
    d = (out[:, axis] - limit) / soft
    out[:, axis] = limit + soft * np.logaddexp(0.0, d)
    return out



def slab(top, nrm, t):
    """Closed sheet of thickness t from a (U, V, 3) grid and its unit normals, with a chamfered rim."""
    U, Vn = top.shape[:2]
    bot = top - nrm * t
    mid = top - nrm * (t / 2)
    idx = lambda i, j: i * Vn + j
    verts = [top.reshape(-1, 3), bot.reshape(-1, 3)]
    off_b = U * Vn
    faces = []
    for i in range(U - 1):
        for j in range(Vn - 1):
            faces.append((idx(i, j), idx(i + 1, j), idx(i + 1, j + 1), idx(i, j + 1)))
            faces.append((off_b + idx(i, j), off_b + idx(i, j + 1), off_b + idx(i + 1, j + 1), off_b + idx(i + 1, j)))
    loop = [(0, j) for j in range(Vn)] + [(i, Vn - 1) for i in range(1, U)] + \
           [(U - 1, j) for j in range(Vn - 2, -1, -1)] + [(i, 0) for i in range(U - 2, 0, -1)]
    rim = []
    for i, j in loop:
        ii = i + (1 if i == 0 else -1 if i == U - 1 else 0)
        jj = j + (1 if j == 0 else -1 if j == Vn - 1 else 0)
        rim.append(mid[i, j] + unit(mid[i, j] - mid[ii, jj]) * (t * 0.42))
    off_r = 2 * U * Vn
    verts.append(np.array(rim))
    L = len(loop)
    for k in range(L):
        k2 = (k + 1) % L
        a, b = idx(*loop[k]), idx(*loop[k2])
        faces.append((b, a, off_r + k, off_r + k2))
        faces.append((off_r + k2, off_r + k, off_b + a, off_b + b))
    return Mesh(np.vstack(verts), faces).rewound()

def press_cushion(mesh, free, bvh, margin=0.0010, alpha=0.984, iters=420):
    """Push the free vertices of a cushion down under the body (ray cast from below),
    then let the dent relax outward like a taut leather skin."""
    v = mesh.v.copy()
    D0 = np.zeros(len(v))
    for i in np.nonzero(free)[0]:
        hit = bvh.ray_cast(Vector((v[i, 0], v[i, 1], v[i, 2] - 0.30)), Vector((0, 0, 1)))
        if hit[0] is not None:
            D0[i] = max(0.0, v[i, 2] - (hit[0].z - margin))
    ed = set()
    for f in mesh.f:
        for a, b in zip(f, f[1:] + f[:1]):
            ed.add((min(a, b), max(a, b)))
    ed = np.array(sorted(ed))
    deg = np.bincount(ed.ravel(), minlength=len(v)).astype(float)
    D = D0.copy()
    for _ in range(iters):
        acc = np.zeros(len(v))
        np.add.at(acc, ed[:, 0], D[ed[:, 1]]); np.add.at(acc, ed[:, 1], D[ed[:, 0]])
        D = np.maximum(D0, alpha * acc / np.maximum(deg, 1)) * free
    v[:, 2] -= D
    return Mesh(v, mesh.f), float(D.max()), D

def stitches(points, tangents, normals, length=0.0050, width=0.0011, height=0.0008):
    """A row of small raised stitches (one closed bead each) at the given points."""
    base = ellipsoid((0, 0, 0), (1, 1, 1), 5, 3)
    out = []
    for p, t, n in zip(points, tangents, normals):
        t = unit(t); n = unit(n - t * n.dot(t)); b = np.cross(n, t)
        R = np.column_stack([t * length / 2, b * width / 2, n * height])
        out.append(Mesh(base.v @ R.T + p + n * 0.0002, base.f).outward())
    return Mesh.join(out)

def build_chair(body_meshes):
    """body_meshes: list of Mesh (world space) that press on the seat. Returns ({name: (Mesh, material)}, deepest dent)."""
    out = {}
    tilt = rot('x', -SEAT_TILT)
    Mseat = mat4(tilt, (0, 0, SEAT_TOP))
    zs = lambda y: seat_z(y) - CUSHION_T + 0.002          # top of the shell under the cushion
    rake = math.radians(BACK_RAKE)
    up_back = V(0, math.sin(rake), math.cos(rake))
    n_back = V(0, -math.cos(rake), math.sin(rake))

    # ---- seat cushion ----
    rho, crown = 0.019, 0.008
    hw, hd = SEAT_W / 2 - 0.012, SEAT_D / 2 - 0.012
    secs = [sec(-CUSHION_T + 0.008, hw - 0.004, hd - 0.004, e=5.5),
            sec(-CUSHION_T * 0.55, hw, hd, e=5.5),
            sec(-(rho + crown), hw - 0.002, hd - 0.002, e=5.5)]
    cush = loft(secs, n=112, step=0.012, cap0=(0.008, 0.0), cap1=(rho, crown), nf=5, nd=(3, 22), even=True)
    free = cush.v[:, 2] > -crown - rho * 0.62               # the top and the upper part of the rounded edge
    cw0 = cush.xf(Mseat)
    bvh = Mesh.join(body_meshes).bvh()
    cw, dent, D = press_cushion(cw0, free, bvh)
    bvh0 = cw0.bvh()
    def pressed(path):                                        # carry the piping down with the leather under it
        out_ = path.copy()
        for i, q in enumerate(path):
            hit = bvh0.find_nearest(Vector(q))
            out_[i, 2] -= float(np.mean(D[list(cw0.f[hit[2]])]))
        return out_
    out['chair_seat_cushion'] = (cw, 'chair_leather')
    cbvh = cw.bvh()
    top = secs[-1]
    K = 128
    a45 = math.radians(45)
    pipe = xf(Mseat, ring(top, K, inset=rho * (1 - math.cos(a45)) - 0.0012, dz=rho * math.sin(a45) + 0.0012))
    out['chair_seat_piping'] = (tube(pressed(pipe), 0.0031, n=8), 'chair_leather')
    low = xf(Mseat, ring(secs[0], 96, inset=0.008 * (1 - math.cos(a45)) - 0.001, dz=-0.008 * math.sin(a45) - 0.001))
    out['chair_seat_piping_low'] = (tube(low, 0.0028, n=6), 'chair_leather')
    M = 172
    sp = xf(Mseat, ring(top, M, inset=rho + 0.0085, dz=rho + 0.02))
    pts, tans, nrms = [], [], []
    for i in range(M):
        hit = cbvh.ray_cast(Vector(sp[i]), Vector((0, 0, -1)))
        if hit[0] is None: continue
        pts.append(V(*hit[0])); nrms.append(V(*hit[1])); tans.append(sp[(i + 1) % M] - sp[i - 1])
    out['chair_seat_stitching'] = (stitches(pts, tans, nrms), 'chair_leather')

    # ---- shell: side profile (front lip -> seat -> curve -> back -> top flare), swept across ----
    Cpt = V(0, 0.285, zs(0.285))
    prof = fillet_path([V(0, -0.296, zs(-0.27) - 0.022), V(0, -0.262, zs(-0.262)), Cpt,
                        Cpt + up_back * 0.455,
                        Cpt + up_back * 0.455 + V(0, math.sin(rake + 0.32), math.cos(rake + 0.32)) * 0.03],
                       [0, 0.04, 0.085, 0.06, 0], seg=10, closed=False)
    seglen = np.linalg.norm(np.diff(prof, axis=0), axis=1)
    arc = np.concatenate([[0], np.cumsum(seglen)])
    Ltot = arc[-1]
    rc = 0.055
    ends = [rc * (1 - math.cos(a)) for a in np.linspace(0, math.pi / 2, 6)]
    sq = np.array(ends[:-1] + list(np.linspace(rc, Ltot - rc, int((Ltot - 2 * rc) / 0.016) + 1)) +
                  [Ltot - e for e in ends[:-1][::-1]])
    P3 = np.column_stack([np.interp(sq, arc, prof[:, k]) for k in range(3)])
    tan = np.gradient(P3, axis=0); tan /= np.linalg.norm(tan, axis=1)[:, None]
    nor = np.column_stack([np.zeros(len(sq)), -tan[:, 2], tan[:, 1]])       # toward the sitter
    s_c = float(np.interp(0.285, prof[:, 1], arc))                        # arc length at the seat/back corner
    keys = [0, s_c * 0.5, s_c, s_c + 0.12, Ltot]
    half = pchip(keys, np.array([[0.286], [0.286], [0.276], [0.262], [0.240]]), sq)[:, 0]
    cup = pchip(keys, np.array([[0.004], [0.006], [0.012], [0.018], [0.016]]), sq)[:, 0]
    d_end = np.minimum(sq, Ltot - sq)
    half = half - rc + np.sqrt(np.maximum(rc * rc - np.maximum(rc - d_end, 0) ** 2, 0))
    NV = 17
    us = np.linspace(-1, 1, NV)
    grid = np.zeros((len(sq), NV, 3)); gn = np.zeros_like(grid)
    for i in range(len(sq)):
        for j, u in enumerate(us):
            grid[i, j] = P3[i] + V(half[i] * u, 0, 0) + nor[i] * cup[i] * u * u
            n = nor[i] - V(1, 0, 0) * (2 * cup[i] * u / max(half[i], 1e-6))
            gn[i, j] = unit(n)
    out['chair_shell'] = (slab(grid, gn, 0.011), 'chair_shell')

    # ---- back cushion ----
    Tb, rb, cb = 0.050, 0.014, 0.006
    bsecs = [sec(-Tb / 2 + 0.006, 0.206, 0.172, e=5.0), sec(0.0, 0.214, 0.178, e=5.0),
             sec(Tb / 2 - rb - cb, 0.212, 0.176, e=5.0)]
    bc = loft(bsecs, n=96, step=0.012, cap0=(0.006, 0.0), cap1=(rb, cb), nf=5, nd=(3, 6), even=True)
    Rb = np.column_stack([V(1, 0, 0), up_back, n_back])
    ctr = Cpt + up_back * 0.272 + n_back * (Tb / 2 + 0.009)
    Mb = mat4(Rb, ctr)
    out['chair_back_cushion'] = (bc.xf(Mb), 'chair_leather')
    pipe = xf(Mb, ring(bsecs[-1], 112, inset=rb * (1 - math.cos(a45)) - 0.0012, dz=rb * math.sin(a45) + 0.0012))
    out['chair_back_piping'] = (tube(pipe, 0.0031, n=8, up=n_back), 'chair_leather')
    Mb_n = 132
    sp = ring(bsecs[-1], Mb_n, inset=rb + 0.0085, dz=rb + 0.02)
    bb = bc.bvh()
    pts, tans, nrms = [], [], []
    for i in range(Mb_n):
        hit = bb.ray_cast(Vector(sp[i]), Vector((0, 0, -1)))
        if hit[0] is None: continue
        pts.append(xf(Mb, V(*hit[0])[None, :])[0]); nrms.append(Rb @ V(*hit[1]))
        tans.append(Rb @ (sp[(i + 1) % Mb_n] - sp[i - 1]))
    out['chair_back_stitching'] = (stitches(pts, tans, nrms), 'chair_leather')

    # ---- frame: one continuous cantilevered steel tube ----
    # floor runner -> front leg -> seat rail -> up behind the back -> across -> and down the other side
    X, Xt, rt = 0.268, 0.236, 0.0115
    off = 0.011 + rt + 0.0035                              # tube centre below / behind the shell
    z0 = rt + 0.006
    # the corner sits where the seat-rail line and the back-upright line (both offset from the shell) meet
    d_seat = unit(V(0, 1, -math.tan(math.radians(SEAT_TILT))))
    p_seat = V(0, 0.0, zs(0.0) - off)
    p_back = Cpt - n_back * off
    A2 = np.array([[d_seat[1], -up_back[1]], [d_seat[2], -up_back[2]]])
    tt = np.linalg.solve(A2, (p_back - p_seat)[1:])
    corner = p_seat + d_seat * tt[0]
    top = corner + up_back * 0.365
    def side(sx):
        return [V(sx * X, 0.300, z0), V(sx * X, -0.290, z0), V(sx * X, -0.238, zs(-0.238) - off),
                V(sx * X, corner[1], corner[2]), V(sx * Xt, top[1], top[2])]
    pts = side(1) + side(-1)[::-1]
    rad = [0.060, 0.060, 0.055, 0.105, 0.060]
    loop = fillet_path(pts, rad + rad[::-1], seg=8, closed=True)
    dense = []
    for a_, b_ in zip(loop, np.roll(loop, -1, axis=0)):
        k = max(1, int(np.linalg.norm(b_ - a_) / 0.045))
        for i in range(k): dense.append(a_ + (b_ - a_) * i / k)
    out['chair_frame'] = (tube_loop(np.array(dense), rt, n=12), 'chair_frame')
    def puck(center, axis, r, h0, h1):
        m = loft([sec(h0, r, r), sec(h1, r, r)], n=20, step=0.05, cap0=(0.001, 0), cap1=(0.0015, 0), nf=2, nd=2)
        z = unit(axis); x = unit(np.cross(z, V(1, 0, 0.0001))); R = np.column_stack([x, np.cross(z, x), z])
        return Mesh(m.v @ R.T + center, m.f).outward()
    for y, tag in ((-0.165, 'front'), (0.150, 'rear')):
        for sx, st in ((1, 'L'), (-1, 'R')):
            out[f'chair_mount_{tag}_{st}'] = (puck(V(sx * X, y, zs(y) - off), V(0, 0, 1), 0.013, rt - 0.004, off - 0.004), 'chair_frame')
    for sx, st in ((1, 'L'), (-1, 'R')):
        for t, tag in ((0.20, 'low'), (0.33, 'high')):
            pb = corner + up_back * t
            xx = X + (Xt - X) * t / 0.365
            out[f'chair_mount_back_{tag}_{st}'] = (puck(V(sx * xx, pb[1], pb[2]), n_back, 0.012, rt - 0.004, off + 0.0065), 'chair_frame')
    for y, tag in ((-0.215, 'front'), (0.225, 'rear')):
        for sx, st in ((1, 'L'), (-1, 'R')):
            g = loft([sec(0.0016, 0.0135, 0.0135), sec(0.0075, 0.0135, 0.0135)],
                     n=20, step=0.02, cap0=(0.0016, 0), cap1=(0.0012, 0), nf=2, nd=2)
            out[f'chair_glide_{tag}_{st}'] = (Mesh(g.v + V(sx * X, y, 0), g.f), 'chair_frame')
    return out, dent
