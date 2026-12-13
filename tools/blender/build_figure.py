# build_figure.py — the seated mannequin and its chair for the QIEMIAN site.
#
# Reproduce (from the project root):
#   /Applications/Blender.app/Contents/MacOS/Blender -b -P tools/blender/build_figure.py -- \
#       --blend assets-src/figure.blend --glb public/models/figure.glb
# Optional preview renders (Cycles, neutral studio), added to the same command:
#       --previews /some/dir [--views front,three_quarter,side,...] [--res 1600] [--samples 96]
# Written for Blender 5.2 (LTS); it only needs numpy, which ships with Blender.
#
# What it makes
#   A segmented demonstration mannequin (glossy shells over a dark under-layer, in the
#   manner of the familiar game-engine demo character, kept neutral) seated in the pose
#   of Rodin's Thinker on an original cantilevered tube chair with a moulded shell and
#   two leather cushions. Everything is modelled here from numbers: nothing is downloaded.
#
# Contract with the site
#   - metres; Blender Z up, floor z = 0, the figure faces -Y, its left is +X; the origin
#     is the floor point under the centre of the seat. After glTF export (+Y up) it faces +Z.
#   - static meshes only, transforms applied, smooth normals, no UVs, no armature;
#   - every object is closed and manifold with outward normals (pieces may overlap);
#   - names: fig_<part>[_L|_R] shells, joint_<name>[_L|_R] under-layer, chair_<part>;
#   - five materials: body, joint, chair_frame, chair_shell, chair_leather.
#
# How the figure is built
#   Each segment is a rigid lofted form in its own joint frame (left side; the right is
#   the mirror image). The pose is solved, not sculpted: forward kinematics for the spine,
#   two-bone IK for the limbs, and the contacts (seat, elbow on thigh, knuckles under the
#   chin, forearm and fingers on the knee) are found against the real meshes. The ends of
#   the shells are then cut to suit how far each joint is bent, and everything is rebuilt.
#
# Layout of this file
#   1. constants (proportions, chair, pose)      4. pose solver and pose-dependent details
#   2. maths + mesh builders (loft, tube, ...)   5. chair
#   3. body segments (local space, left side)    6. scene, validation, export, previews

import bpy, bmesh, sys, os, math, time
import numpy as np
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree

# ----------------------------------------------------------------------------
# 1. CONSTANTS
# ----------------------------------------------------------------------------
# --- proportions (metres; about 1.75 standing, a little over 7.5 heads) ---
ANKLE_H   = 0.070          # ankle joint above the sole
L_SHIN    = 0.430
L_THIGH   = 0.430
HIP_X     = 0.088          # hip joint centre, lateral offset from the midline
WAIST_OFF = (0.0, 0.010, 0.105)    # pelvis origin (mid hips) -> waist joint
CHEST_OFF = (0.0, 0.000, 0.140)    # waist joint -> chest joint (base of ribcage)
NECK_OFF  = (0.0, 0.022, 0.300)    # chest joint -> neck base
HEAD_OFF  = (0.0, -0.012, 0.112)   # neck base -> head pivot (atlas)
SHO_OFF   = (0.170, 0.004, 0.250)  # chest joint -> left shoulder joint
L_UPARM   = 0.295
L_FOREARM = 0.262

# --- chair ---
SEAT_TOP   = 0.440         # nominal top of the seat cushion at the seat centre
SEAT_W     = 0.580
SEAT_D     = 0.540
SEAT_TILT  = 1.5           # degrees, front higher than back
CUSHION_T  = 0.062
BACK_RAKE  = 14.0          # degrees the backrest leans back from vertical
SINK       = 0.014         # how far the body presses into the cushion

# --- pose: Rodin's Thinker, seated on the chair ---
PELVIS_Y     = -0.140      # hip centres ahead of the seat centre: perched on the front edge
PELVIS_PITCH = 10.0        # forward lean of each spine segment (world), degrees from vertical
ABDOMEN_PITCH = 37.0
CHEST_PITCH  = 55.0
ABDOMEN_TWIST = 9.0        # twist toward the figure's left, building up along the spine
CHEST_TWIST  = 26.0        # start value; the solver sets it so the right elbow reaches its spot
ABDOMEN_ROLL = -2.0        # slight side bend, right side dropping
CHEST_ROLL   = -4.0
NECK_PITCH   = 46.0
LEAN_HEADING = 16.0        # the lean is aimed this far toward the left knee
NECK_ROLL    = 2.0
NECK_FOLLOW  = 0.75        # how much of the chest's twist the neck keeps
HEAD_PITCH   = 41.0        # start value; the solver settles the head on the knuckles
HEAD_FOLLOW  = 0.45        # ... and the head: it turns back toward the front
HEAD_ROLL    = -3.0
KNEE_X       = (0.105, -0.118)     # left, right knee centres (x): only slightly apart
L_ANKLE      = (0.098, -0.452)     # left ankle (x, y): foot flat, lower leg angled back
R_BALL       = (-0.108, -0.418)    # right ball of the foot (x, y): set further back
R_HEEL_LIFT  = 34.0                # right heel raised, degrees
FOOT_SPLAY   = (6.0, 9.0)          # toe-out, degrees
R_ELBOW_BACK = 0.088       # right elbow on the LEFT thigh, this far behind the knee centre
R_ELBOW_IN   = 0.000       # ... and this far to the inner side of the thigh's ridge
R_SHOULDER_ADJ = (0.0, -0.046, -0.010)   # right shoulder rolled forward and down (chest frame)
L_SHOULDER_ADJ = (0.0, -0.016, 0.006)    # left shoulder hunched
R_TWIST      = 8.0         # turn of the right forearm about its own axis
R_WRIST_DEV  = 0.0
CHIN_DIR     = (-0.74, -0.67)      # where on the head the knuckles meet it (ray in the head's y-z plane)
R_PAD        = (0.002, -0.014)     # contact point on the back of the middle finger (y, z)
L_WRIST      = (0.100, -0.598)     # left wrist (x, y): over the inner front of the left knee
L_ELBOW_REF  = (0.84, 0.24, -0.50)  # which way the left elbow points (lateral, back, down)
L_SWIVEL     = 0.0
L_TWIST_HINT = (-0.6, 0.7, 0.3)    # where the thumb side of the left forearm points (palm down)
L_WRIST_FLEX = (50.0, 4.0)         # left wrist flexion, ulnar deviation

# finger curls (MCP, PIP, DIP flexion, spread) per finger: index, middle, ring, little
R_FINGERS = [(58, 78, 34, -3), (62, 82, 36, 0), (66, 84, 38, 3), (70, 84, 40, 7)]
R_THUMB   = (10, 22, 26, 16, 14)   # thumb: opposition, MCP, IP flexion, radial and palmar abduction
L_FINGERS = [(16, 30, 16, -7), (30, 46, 24, -2), (40, 56, 30, 4), (50, 62, 34, 10)]
L_THUMB   = (12, 20, 22, 28, 30)

KNEE_THIGH_REACH = 0.032   # how far the thigh shell reaches over the top of the bent knee
KNEE_SHIN_FLARE  = 0.045   # height of the shin's knee-cap flare

# --- mesh density ---
N_AROUND = 40              # default ring resolution of limb lofts

# ----------------------------------------------------------------------------
# 2. MATHS + MESH BUILDERS
# ----------------------------------------------------------------------------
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

# ----------------------------------------------------------------------------
# 3. BODY SEGMENTS — local space, LEFT side (lateral = +X, front = -Y, limbs run
#    down -Z from their joint). The right side is the mirror image.
#    Look: glossy hard shells ('body') over a dark under-layer ('joint'), after the
#    familiar game-engine demo mannequin, kept neutral: calm convex plates, slim limbs.
# ----------------------------------------------------------------------------
# fingers: name, MCP joint in the palm frame, phalanx lengths, half width, half thickness
FINGERS = [
    ('index',  (0.0010, -0.0265, -0.0890), (0.041, 0.024, 0.022), 0.0086, 0.0079),
    ('middle', (0.0025, -0.0065, -0.0920), (0.045, 0.028, 0.023), 0.0088, 0.0081),
    ('ring',   (0.0015,  0.0125, -0.0870), (0.041, 0.026, 0.022), 0.0083, 0.0077),
    ('little', (-0.0010, 0.0295, -0.0780), (0.032, 0.019, 0.020), 0.0074, 0.0069),
]
THUMB_CMC = (-0.0125, -0.0225, -0.0230)
THUMB_LEN = (0.045, 0.032, 0.028)
BALL_LOCAL = (0.005, -0.1215, -0.0535)     # toe joint (ball of the foot) in the foot frame
HEAD_SCALE = 0.95
EAR = (0.012 * HEAD_SCALE, 0.030 * HEAD_SCALE)   # ear recess centre on the side of the head (y, z)
EDGE = (0.0028, 0.0)                        # crisp, softly bevelled shell edge

def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)

def head_mesh():
    # profile keys: z, front y, back y, half width, egg, front exponent
    K = np.array([
        [-0.0715, -0.0580, -0.0380, 0.0095, 0.00, 2.0],
        [-0.0690, -0.0660, -0.0310, 0.0160, 0.02, 2.0],
        [-0.0640, -0.0745, -0.0215, 0.0240, 0.06, 2.1],
        [-0.0540, -0.0830, -0.0060, 0.0345, 0.12, 2.2],
        [-0.0400, -0.0875,  0.0150, 0.0455, 0.16, 2.3],
        [-0.0240, -0.0900,  0.0400, 0.0545, 0.16, 2.4],
        [-0.0060, -0.0922,  0.0650, 0.0620, 0.14, 2.4],
        [ 0.0160, -0.0940,  0.0850, 0.0685, 0.11, 2.4],
        [ 0.0460, -0.0950,  0.0985, 0.0730, 0.08, 2.4],
        [ 0.0780, -0.0940,  0.1020, 0.0750, 0.07, 2.3],
        [ 0.1000, -0.0890,  0.0990, 0.0745, 0.07, 2.2],
        [ 0.1200, -0.0795,  0.0920, 0.0705, 0.06, 2.1],
        [ 0.1380, -0.0645,  0.0790, 0.0600, 0.05, 2.0],
        [ 0.1500, -0.0495,  0.0640, 0.0480, 0.04, 2.0],
        [ 0.1580, -0.0345,  0.0480, 0.0360, 0.02, 2.0],
        [ 0.1630, -0.0205,  0.0320, 0.0235, 0.00, 2.0],
        [ 0.1655, -0.0100,  0.0190, 0.0125, 0.00, 2.0],
    ])
    K[:, :4] *= HEAD_SCALE
    secs = []
    for z, f, b, w, g, ef in K:
        cy = (f + b) / 2 - min(0.006, (b - f) * 0.2)
        secs.append(sec(z, w, (cy - f, b - cy), cy=cy, e=(ef, 2.0), g=g))
    m = loft(secs, n=96, step=0.0042, cap0=(0.0012, 0.0010), cap1=(0.0010, 0.0008), nf=2, nd=3)
    v = m.v.copy()
    # face plate: the front stands a hair proud and a little flatter, set off by a soft edge
    front = pchip(K[:, 0], K[:, 1:2], np.clip(v[:, 2], K[0, 0], K[-1, 0]))[:, 0]
    mm = (np.abs(v[:, 0] / (0.0590 * HEAD_SCALE)) ** 2.6 + np.abs((v[:, 2] - 0.041 * HEAD_SCALE) / (0.0800 * HEAD_SCALE)) ** 2.6) ** (1 / 2.6)
    s = smoothstep(1.030, 0.970, mm) * (v[:, 1] < -0.012)
    nrm = np.zeros_like(v)
    for f in m.f:
        q = v[list(f)]
        fn = np.cross(q[2] - q[0], q[-1] - q[1]) if len(f) == 4 else np.cross(q[1] - q[0], q[2] - q[0])
        nrm[list(f)] += fn
    nrm /= np.maximum(np.linalg.norm(nrm, axis=1), 1e-12)[:, None]
    v[:, 1] += s * 0.08 * (front - v[:, 1])
    v += nrm * (s * 0.0028)[:, None]
    # ear recesses: a round dimple on each side
    info = {}
    for sg in (1.0, -1.0):
        side = v[:, 0] * sg > 0.03
        r = np.hypot(v[:, 1] - EAR[0], v[:, 2] - EAR[1])
        near = side & (r < 0.006)
        info['ear_x'] = float(np.abs(v[near, 0]).max())
        d = smoothstep(0.0195, 0.0145, r) * side
        v[:, 0] -= sg * 0.0034 * d
    return Mesh(v, m.f), info

def build_body(tilt):
    """Shell and under-layer meshes in their joint frames. `tilt` holds the oblique
    end cuts that depend on how far each joint is bent (see pose_tilts)."""
    S = {}
    def add(name, frame, mesh, mat='body'):
        S[name] = dict(frame=frame, mesh=mesh, mat=mat)
    def add_loft(name, frame, secs, **kw):
        add(name, frame, loft(secs, **kw))
        S[name]['ends'] = (secs[0], secs[-1])
    T = lambda k: (tuple(tilt.get(k, ())) + (0.0, 0.0, 0.0))[:3]      # (tx, ty, bow)

    # ---- head, neck ----
    hm, hinfo = head_mesh()
    add('fig_head', 'head', hm)
    ear = loft([sec(hinfo['ear_x'] - 0.016, 0.0128, 0.0128), sec(hinfo['ear_x'] - 0.0018, 0.0128, 0.0128)],
               n=28, step=0.02, cap0=(0.002, 0.0), cap1=(0.0012, -0.0008), nf=2, nd=3)
    toside = np.array([[0, 0, 1], [0, 1, 0], [-1, 0, 0]], float)       # loft z -> +x
    ev = ear.v @ toside.T + V(0, EAR[0], EAR[1])
    add('joint_ear_L', 'head', Mesh(ev, ear.f).outward(), 'joint')
    add('joint_ear_R', 'head', Mesh(ev, ear.f).mirrored().outward(), 'joint')
    add('joint_neck', 'neck', loft([
        sec(-0.040, 0.0500, (0.0490, 0.0540), cy=0.004),
        sec(0.015, 0.0445, (0.0450, 0.0490), cy=0.002),
        sec(0.060, 0.0420, (0.0430, 0.0455), cy=0.000),
        sec(0.130, 0.0430, (0.0450, 0.0460), cy=0.002),
    ], n=40, step=0.010, cap0=(0.006, 0.002), cap1=(0.006, 0.002)), 'joint')

    # ---- torso: three calm plates with curved seams ----
    add_loft('fig_chest', 'chest', [
        sec(0.016, 0.1360, (0.0930, 0.0880), cy=0.000, e=2.35, ty=T('chest0')[1], bx=-0.022),
        sec(0.070, 0.1420, (0.1000, 0.0950), cy=0.002, e=2.35),
        sec(0.140, 0.1460, (0.1040, 0.1020), cy=0.006, e=2.35),
        sec(0.200, 0.1440, (0.0990, 0.1040), cy=0.012, e=2.35),
        sec(0.240, 0.1360, (0.0870, 0.0990), cy=0.016, e=2.3),
        sec(0.268, 0.1130, (0.0720, 0.0880), cy=0.020, e=2.2),
        sec(0.290, 0.0860, (0.0620, 0.0750), cy=0.022, e=2.1),
        sec(0.306, 0.0700, (0.0580, 0.0670), cy=0.022, e=2.0),
    ], n=72, step=0.008, cap0=EDGE, cap1=(0.0035, 0.001))
    add_loft('fig_abdomen', 'abdomen', [
        sec(0.016, 0.1370, (0.0900, 0.0850), e=2.35, ty=T('abdomen0')[1], bx=0.020),
        sec(0.070, 0.1320, (0.0880, 0.0830), e=2.35),
        sec(0.124, 0.1355, (0.0920, 0.0870), e=2.35, ty=T('abdomen1')[1], bx=-0.022),
    ], n=72, step=0.007, cap0=EDGE, cap1=EDGE)
    add_loft('fig_pelvis', 'pelvis', [
        sec(-0.064, 0.1300, (0.0080, 0.0900), cy=0.018, e=(2.0, 2.6)),
        sec(-0.036, 0.1560, (0.0220, 0.1040), cy=0.014, e=(2.0, 2.6)),
        sec(0.000, 0.1640, (0.0400, 0.1090), cy=0.012, e=(2.1, 2.5)),
        sec(0.040, 0.1580, (0.0640, 0.1030), cy=0.008, e=(2.2, 2.4)),
        sec(0.066, 0.1500, (0.0840, 0.0960), cy=0.005, e=2.35),
        sec(0.088, 0.1440, (0.0915, 0.0900), cy=0.004, e=2.35, ty=T('pelvis1')[1], bx=0.020),
    ], n=72, step=0.007, cap0=(0.016, 0.008), cap1=EDGE)

    # ---- arm (left) ----
    cap = []
    for z in (0.046, 0.042, 0.034, 0.022, 0.008):             # dome: an ellipsoid top
        k = math.sqrt(max(1 - ((z + 0.004) / 0.052) ** 2, 0))
        cap.append(sec(z, (0.0500 * k, 0.0535 * k), 0.0565 * k, cx=0.001))
    cap += [sec(-0.012, (0.0505, 0.0540), 0.0570, cx=0.001),
            sec(-0.040, (0.0490, 0.0530), 0.0560, cx=0.001, tx=-0.10),
            sec(-0.064, (0.0455, 0.0505), 0.0530, cx=0.001, tx=-0.26)]
    add('fig_shoulder', 'shoulder', loft(cap, n=48, step=0.005, cap0=(0.002, 0.002), cap1=EDGE, nf=2, nd=3))
    add('joint_shoulder', 'shoulder', ellipsoid((-0.018, 0.0, -0.008), (0.0450, 0.0475, 0.0455), 32, 16), 'joint')
    add('joint_uparm', 'shoulder', loft([sec(-0.040, (0.0440, 0.0480), 0.0510, cx=0.001, tx=-0.10),
                                         sec(-0.066, (0.0415, 0.0465), 0.0490, cx=0.001, tx=-0.26),
                                         sec(-0.074, (0.0410, 0.0460), 0.0485, cx=0.001, tx=-0.26)],
                                        n=40, step=0.02, cap0=(0.004, 0.002), cap1=(0.002, 0.0)), 'joint')
    tx, ty, bw = T('uparm1')
    add('fig_uparm', 'uparm', loft([
        sec(-0.040, (0.0400, 0.0430), 0.0460),
        sec(-0.110, (0.0410, 0.0430), (0.0470, 0.0460)),
        sec(-0.180, (0.0380, 0.0390), (0.0430, 0.0420), ty=ty * 0.30, by=bw * 0.30),
        sec(-0.236, (0.0355, 0.0365), (0.0395, 0.0390), ty=ty * 0.70, by=bw * 0.70),
        sec(-0.262, (0.0375, 0.0385), (0.0415, 0.0410), tx=tx, ty=ty, by=bw),
    ], n=40, step=0.009, cap0=(0.006, 0.003), cap1=EDGE))
    add('joint_elbow', 'forearm', ball_stub(0.0, (0.0345, 0.0350, 0.0345), (0.0330, 0.0360), -0.070), 'joint')
    add('joint_elbow_up', 'uparm',
        loft([sec(-L_UPARM + 0.070, 0.0325, 0.0360), sec(-L_UPARM, 0.0300, 0.0320)], n=24, step=0.02), 'joint')
    tx, ty, _ = T('forearm0')
    add('fig_forearm', 'forearm', loft([
        sec(-0.032, 0.0385, 0.0415, tx=tx, ty=ty),
        sec(-0.062, 0.0375, 0.0410),
        sec(-0.112, 0.0350, 0.0385),
        sec(-0.180, 0.0265, 0.0320),
        sec(-0.230, 0.0212, 0.0286),
        sec(-0.249, 0.0222, 0.0296),
    ], n=40, step=0.009, cap0=EDGE, cap1=EDGE))
    add('joint_wrist', 'forearm', ball_stub(-L_FOREARM, (0.0180, 0.0250, 0.0200), (0.0172, 0.0246), -L_FOREARM + 0.042, n=24), 'joint')
    add('joint_wrist_hand', 'hand',
        loft([sec(0.0, 0.0138, 0.0222), sec(-0.030, (0.0138, 0.0112), 0.0236)], n=24, step=0.02), 'joint')

    # ---- hand (left) ----
    add('fig_palm', 'hand', loft([
        sec(-0.0165, (0.0160, 0.0138), (0.0262, 0.0260), e=2.3),
        sec(-0.030, (0.0188, 0.0136), (0.0325, 0.0318), e=2.4),
        sec(-0.052, (0.0168, 0.0128), (0.0385, 0.0366), e=2.5),
        sec(-0.064, (0.0138, 0.0128), (0.0398, 0.0380), e=2.5),
        sec(-0.0745, (0.0120, 0.0116), (0.0395, 0.0385), e=2.5, ty=0.20, tx=T('palm1')[0]),
    ], n=40, step=0.006, cap0=EDGE, cap1=(0.0045, 0.0012)))
    for fname, mcp, lens, hw, ht in FINGERS:
        for j, L in enumerate(lens):
            k = 1.0 - 0.07 * j                       # taper per phalanx
            gap0, gap1 = 0.0044, (0.0044 if j < 2 else 0.0)
            t0 = T(f'{fname}{j+1}a')[0]; t1 = T(f'{fname}{j+1}b')[0]
            if j < 2:
                secs = [sec(-gap0, (ht*k*1.04, ht*k*0.96), hw*k, e=2.3, tx=t0),
                        sec(-L/2, (ht*k*0.98, ht*k*0.93), hw*k*0.96, e=2.3),
                        sec(-(L - gap1), (ht*k*0.97, ht*k*0.90), hw*k*0.95, e=2.3, tx=t1)]
                cap1 = (0.0022, 0.0006)
            else:                                    # finger tip: pad on the palm side, rounded end
                secs = [sec(-gap0, (ht*k*1.02, ht*k*0.94), hw*k, e=2.3, tx=t0),
                        sec(-L*0.55, (ht*k*1.05, ht*k*0.86), hw*k*0.97, e=2.2),
                        sec(-(L - 0.0065), (ht*k*0.84, ht*k*0.66), hw*k*0.82, cx=-0.0006, e=2.1)]
                cap1 = (0.0052, 0.0014)
            add(f'fig_{fname}{j+1}', f'{fname}{j+1}',
                loft(secs, n=16, step=0.0045, cap0=(0.0022, 0.0006), cap1=cap1, nf=3, nd=2))
            add(f'joint_{fname}{j+1}', f'{fname}{j+1}',
                ellipsoid((0.0003, 0, 0), (ht*k*0.90, hw*k*0.93, ht*k*0.95), 12, 6), 'joint')
    tl = THUMB_LEN
    add('fig_thumb1', 'thumb1', loft([
        sec(-0.004, (0.0125, 0.0100), 0.0125, e=2.2),
        sec(-0.022, (0.0135, 0.0095), 0.0128, e=2.2),
        sec(-(tl[0] - 0.0050), (0.0105, 0.0088), 0.0108, e=2.2, tx=T('thumb1b')[0]),
    ], n=20, step=0.005, cap0=(0.006, 0.003), cap1=(0.0024, 0.0006), nf=3, nd=2))
    add('fig_thumb2', 'thumb2', loft([
        sec(-0.0045, (0.0098, 0.0086), 0.0102, e=2.3, tx=T('thumb2a')[0]),
        sec(-tl[1] / 2, (0.0092, 0.0082), 0.0096, e=2.3),
        sec(-(tl[1] - 0.0045), (0.0092, 0.0080), 0.0097, e=2.3, tx=T('thumb2b')[0]),
    ], n=16, step=0.0045, cap0=(0.0024, 0.0006), cap1=(0.0024, 0.0006), nf=3, nd=2))
    add('fig_thumb3', 'thumb3', loft([
        sec(-0.0045, (0.0092, 0.0080), 0.0097, e=2.3, tx=T('thumb3a')[0]),
        sec(-tl[2] * 0.55, (0.0094, 0.0072), 0.0098, e=2.2),
        sec(-(tl[2] - 0.007), (0.0074, 0.0056), 0.0082, cx=-0.0006, e=2.1),
    ], n=16, step=0.0045, cap0=(0.0024, 0.0006), cap1=(0.0056, 0.0015), nf=3, nd=2))
    add('joint_thumb1', 'thumb1', ellipsoid((0, 0, 0), (0.0115, 0.0118, 0.0115), 16, 8), 'joint')
    add('joint_thumb2', 'thumb2', ellipsoid((0, 0, 0), (0.0086, 0.0092, 0.0090), 14, 8), 'joint')
    add('joint_thumb3', 'thumb3', ellipsoid((0, 0, 0), (0.0080, 0.0088, 0.0084), 14, 8), 'joint')

    # ---- leg (left) ----
    add('joint_hip', 'thigh', ball_stub(0.0, (0.0720, 0.0720, 0.0720), (0.0640, 0.0690), -0.110, n=36), 'joint')
    tx, ty, bw = T('thigh1')
    add('fig_thigh', 'thigh', loft([
        sec(-0.046, (0.0690, 0.0745), (0.0745, 0.0760), cx=0.002, cy=0.003, tx=0.55),
        sec(-0.100, (0.0710, 0.0750), (0.0760, 0.0760), cx=0.002, cy=0.003, tx=0.20),
        sec(-0.180, (0.0680, 0.0700), (0.0740, 0.0710), cy=0.002),
        sec(-0.260, (0.0620, 0.0630), (0.0680, 0.0640), cy=0.001),
        sec(-0.330, (0.0558, 0.0568), (0.0618, 0.0568), ty=ty * 0.35, by=bw * 0.35),
        sec(-0.374, (0.0528, 0.0538), (0.0588, 0.0538), cy=-0.001, ty=ty * 0.75, by=bw * 0.75),
        sec(-0.398, (0.0540, 0.0550), (0.0600, 0.0550), cy=-0.001, tx=tx, ty=ty, by=bw),
    ], n=44, step=0.010, cap0=EDGE, cap1=EDGE))
    add('joint_knee', 'shin', ball_stub(0.0, (0.0475, 0.0490, 0.0475), (0.0410, 0.0400), -0.070, n=32), 'joint')
    add('joint_knee_up', 'thigh',
        loft([sec(-L_THIGH + 0.080, 0.0485, 0.0520), sec(-L_THIGH, 0.0420, 0.0440)], n=28, step=0.03), 'joint')
    tx, ty, bw = T('shin0')
    add('fig_shin', 'shin', loft([
        sec(-0.028, (0.0500, 0.0505), (0.0545, 0.0510), tx=tx, ty=ty, by=bw),
        sec(-0.066, (0.0490, 0.0500), (0.0490, 0.0540), cy=0.003, ty=ty * 0.60, by=bw * 0.60),
        sec(-0.130, (0.0480, 0.0505), (0.0420, 0.0600), cy=0.007, ty=ty * 0.20, by=bw * 0.20),
        sec(-0.215, (0.0430, 0.0440), (0.0395, 0.0520), cy=0.006),
        sec(-0.300, (0.0352, 0.0358), (0.0362, 0.0410), cy=0.003),
        sec(-0.366, (0.0305, 0.0308), (0.0340, 0.0360), cy=0.001),
        sec(-0.398, (0.0318, 0.0320), (0.0352, 0.0372)),
    ], n=44, step=0.010, cap0=EDGE, cap1=EDGE))
    add('joint_ankle', 'shin', ball_stub(-L_SHIN, (0.0310, 0.0355, 0.0325), (0.0270, 0.0305), -L_SHIN + 0.055, n=28), 'joint')

    # ---- foot (left): boot-like shell lofted heel -> ball, then laid flat; separate toe cap ----
    lay = np.array([[1, 0, 0], [0, 0, 1], [0, -1, 0]], float)   # loft (x, y, z) -> foot (x, z, -y)
    def footloft(secs, **kw):
        m = loft(secs, **kw)
        v = soft_floor(m.v @ lay.T, 2, -ANKLE_H, 0.0035)
        return Mesh(v, m.f).outward()
    ft = T('foot1')[1]; tt = T('toes0')[1]
    # d = (up, down) from the section centre; the centre sits cy below the ankle
    add('fig_foot', 'foot', footloft([
        sec(0.050, (0.0250, 0.0260), (0.0290, 0.0520), cy=0.036, e=(2.1, 2.6)),
        sec(0.022, (0.0300, 0.0310), (0.0390, 0.0560), cy=0.030, e=(2.1, 2.6)),
        sec(-0.028, (0.0340, 0.0380), (0.0370, 0.0500), cy=0.036, cx=0.001, e=(2.1, 2.7)),
        sec(-0.074, (0.0385, 0.0445), (0.0270, 0.0420), cy=0.045, cx=0.003, e=(2.2, 2.8)),
        sec(-0.116 + abs(ft) * 0.036, (0.0405, 0.0490), (0.0190, 0.0360), cy=0.052, cx=0.005, e=(2.3, 2.9), tx=0.10, ty=ft),
    ], n=44, step=0.008, cap0=(0.016, 0.008), cap1=EDGE))
    add('fig_toes', 'toes', footloft([
        sec(-0.127 - abs(tt) * 0.034, (0.0400, 0.0485), (0.0170, 0.0340), cy=0.0535, cx=0.005, e=(2.4, 2.9), tx=0.10, ty=tt),
        sec(-0.160, (0.0390, 0.0455), (0.0155, 0.0320), cy=0.0550, cx=0.003, e=(2.4, 2.8), tx=0.22),
        sec(-0.184, (0.0355, 0.0405), (0.0135, 0.0300), cy=0.0565, cx=0.001, e=(2.3, 2.7), tx=0.36),
    ], n=44, step=0.007, cap0=EDGE, cap1=(0.013, 0.005)))
    jt = ellipsoid((BALL_LOCAL[0], BALL_LOCAL[1], BALL_LOCAL[2]), (0.0415, 0.0150, 0.0150), 24, 10)
    add('joint_toes', 'toes', Mesh(soft_floor(jt.v, 2, -ANKLE_H + 0.0025, 0.002), jt.f).outward(), 'joint')
    return S

# ----------------------------------------------------------------------------
# 4. POSE — Rodin's Thinker on a chair. Forward kinematics for the spine, 2-bone
#    IK for the limbs, contacts measured against the real segment meshes. The
#    right side is solved in a mirrored world with left-side conventions and
#    mirrored back when the meshes are placed.
# ----------------------------------------------------------------------------
MIRV = V(-1, 1, 1)
MIR = np.diag([-1.0, 1.0, 1.0])
SIDES = ('L', 'R')

def world_R(pitch, twist=0.0, roll=0.0, heading=0.0):
    """Orientation of a spine segment: twisted about its own long axis (twist > 0 turns the
    front toward the figure's left), bent sideways (roll < 0 drops the right side), then
    pitched forward. Twisting a forward-leaning chest to the left is what brings the right
    shoulder forward and DOWN."""
    # heading turns the direction of the lean (toward the left knee) without adding twist
    return rot('z', heading) @ rot('x', pitch) @ rot('y', roll) @ rot('z', twist - heading)

def seat_z(y):
    return SEAT_TOP - math.tan(math.radians(SEAT_TILT)) * y

class Pose:
    def __init__(self):
        self.F = {}                     # (frame, side) -> 4x4; side 'R' lives in the mirrored world
        self.info = {}
    def put(self, name, side, R, t):
        self.F[(name, side)] = mat4(R, t)
    def R(self, name, side='C'):
        return self.F[(name, side)][:3, :3]
    def t(self, name, side='C'):
        return self.F[(name, side)][:3, 3]
    def world(self, frame, side, mesh):
        m = mesh.xf(self.F[(frame, side)])
        return m.mirrored() if side == 'R' else m
    def wpos(self, frame, side, p=(0, 0, 0)):
        q = xf(self.F[(frame, side)], np.asarray(p, float)[None, :])[0]
        return q * MIRV if side == 'R' else q

class Body:
    def __init__(self, SL, SR):
        self.S = {'L': SL, 'R': SR, 'C': SL}
        self.bvh = {(sd, k): s['mesh'].bvh() for sd in ('L', 'R') for k, s in self.S[sd].items()}
        for k in SL: self.bvh[('C', k)] = self.bvh[('L', k)]
    def local(self, pose, name, side, pts):
        Fm = pose.F[(self.S[side][name]['frame'], side)]
        P = np.asarray(pts, float).reshape(-1, 3)
        if side == 'R': P = P * MIRV
        return (P - Fm[:3, 3]) @ Fm[:3, :3]
    def sdist(self, pose, name, side, pts):
        """Signed distance of world points to a posed segment (negative = inside)."""
        bv = self.bvh[(side, name)]
        out = []
        for p in self.local(pose, name, side, pts):
            pv = Vector(p)
            loc, nrm, _, d = bv.find_nearest(pv)
            # the face normal only tells inside from outside close to the surface
            out.append(-d if (d < 0.02 and (pv - loc).dot(nrm) < 0) else d)
        return np.array(out)
    def verts(self, pose, name, side):
        return pose.world(self.S[side][name]['frame'], side, self.S[side][name]['mesh']).v
    def clearance(self, pose, A, B):
        """Smallest signed distance between two groups of (segment, side)."""
        best = 1e9
        for a in A:
            va = self.verts(pose, *a)
            for b in B:
                best = min(best, self.sdist(pose, b[0], b[1], va).min())
                best = min(best, self.sdist(pose, a[0], a[1], self.verts(pose, *b)).min())
        return best
    def top_z(self, pose, name, side, x, y):
        """World height of the top surface of a segment above the point (x, y)."""
        Fm = pose.F[(self.S[side][name]['frame'], side)]
        o = self.local(pose, name, side, [(x, y, 3.0)])[0]
        d = (V(0, 0, -1) * (MIRV if side == 'R' else 1)) @ Fm[:3, :3]
        hit = self.bvh[(side, name)].ray_cast(Vector(o), Vector(d))
        if hit[0] is None: return None
        return 3.0 - hit[3]

def finger_frames(P, side, curls, thumb):
    H = P.F[('hand', side)]
    for (fname, mcp, lens, hw, ht), (a, b, c, spread) in zip(FINGERS, curls):
        F1 = H @ mat4(rot('x', spread) @ rot('y', a), mcp)
        F2 = F1 @ mat4(rot('y', b), (0, 0, -lens[0]))
        F3 = F2 @ mat4(rot('y', c), (0, 0, -lens[1]))
        for j, Fm in enumerate((F1, F2, F3)):
            P.F[(f'{fname}{j+1}', side)] = Fm
    base = rot('y', thumb[4]) @ rot('x', -thumb[3]) @ rot('z', -62)
    T1 = H @ mat4(base @ rot('y', thumb[0]), THUMB_CMC)
    T2 = T1 @ mat4(rot('y', thumb[1]), (0, 0, -THUMB_LEN[0]))
    T3 = T2 @ mat4(rot('y', thumb[2]), (0, 0, -THUMB_LEN[1]))
    for j, Fm in enumerate((T1, T2, T3)):
        P.F[(f'thumb{j+1}', side)] = Fm

HAND_PARTS = ['fig_palm'] + [f'fig_{f[0]}{j}' for f in FINGERS for j in (1, 2, 3)] + \
             ['fig_thumb1', 'fig_thumb2', 'fig_thumb3'] + \
             [f'joint_{f[0]}{j}' for f in FINGERS for j in (1, 2, 3)]

def solve_pose(body, verbose=True):
    P = Pose()
    S = body.S['C']
    log = (lambda *a: print('[pose]', *a)) if verbose else (lambda *a: None)
    Rp = world_R(PELVIS_PITCH)
    Ra = world_R(ABDOMEN_PITCH, ABDOMEN_TWIST, ABDOMEN_ROLL, LEAN_HEADING * 0.7)

    # ---------- spine ----------
    def spine(zp, twist):
        Rc = world_R(CHEST_PITCH, twist, CHEST_ROLL, LEAN_HEADING)
        Rn = world_R(NECK_PITCH, twist * NECK_FOLLOW, NECK_ROLL, LEAN_HEADING)
        P.info['twist'] = twist
        tp = V(0, PELVIS_Y, zp)
        tw = tp + Rp @ V(*WAIST_OFF)
        tc = tw + Ra @ V(*CHEST_OFF)
        tn = tc + Rc @ V(*NECK_OFF)
        P.put('pelvis', 'C', Rp, tp); P.put('abdomen', 'C', Ra, tw)
        P.put('chest', 'C', Rc, tc); P.put('neck', 'C', Rn, tn)
        P.info['head_pivot'] = tn + Rn @ V(*HEAD_OFF)

    def set_head(pitch):
        P.put('head', 'C', world_R(pitch, P.info['twist'] * HEAD_FOLLOW, HEAD_ROLL, LEAN_HEADING), P.info['head_pivot'])

    # ---------- legs: left foot flat, right foot on its ball with the heel raised ----------
    ball = V(*BALL_LOCAL)
    def legs():
        for i, side in enumerate(SIDES):
            sg = 1.0 if side == 'L' else -1.0
            hip = (P.t('pelvis') + Rp @ V(sg * HIP_X, 0, 0)) * (MIRV if side == 'R' else 1)
            Rz = rot('z', FOOT_SPLAY[i])
            if side == 'L':
                ank = V(abs(L_ANKLE[0]), L_ANKLE[1], ANKLE_H)
                Rf = Rz
            else:
                Rf = Rz @ rot('x', R_HEEL_LIFT)
                bw = V(abs(R_BALL[0]), R_BALL[1], ANKLE_H + BALL_LOCAL[2])
                ank = bw - Rf @ ball
            flat_ank = (ank + Rf @ ball) - Rz @ ball          # where the ankle would be with the foot flat
            want = abs(KNEE_X[i])
            best = None
            for sw in np.linspace(-45, 45, 361):               # swivel that puts the knee at the wanted x
                k, _ = ik2(hip, ank, L_THIGH, L_SHIN, (0, -0.3, 1), sw)
                e = abs(k[0] - want)
                if best is None or e < best[0]: best = (e, k)
            knee = best[1]
            front = knee - (hip + ank) / 2
            P.put('thigh', side, aim(knee - hip, front), hip)
            P.put('shin', side, aim(ank - knee, front), knee)
            P.put('foot', side, Rf, ank)
            P.put('toes', side, Rz, flat_ank)

    def seat_pen(names, ymin=None):
        worst = -1e9
        for name, side in names:
            v = body.verts(P, name, side)
            ok = (np.abs(v[:, 0]) < SEAT_W / 2) & (np.abs(v[:, 1]) < SEAT_D / 2)
            if ymin is not None: ok &= v[:, 1] > ymin
            if ok.any(): worst = max(worst, (seat_z(v[ok, 1]) - v[ok, 2]).max())
        return worst

    zp = SEAT_TOP + 0.07
    butt = [('fig_pelvis', 'C'), ('joint_hip', 'L'), ('joint_hip', 'R'), ('fig_thigh', 'L'), ('fig_thigh', 'R')]
    for _ in range(6):
        spine(zp, CHEST_TWIST); legs()
        zp += seat_pen(butt, PELVIS_Y - 0.06) - SINK
    add_kneecaps(P, body)
    P.info['pelvis_z'] = zp
    P.info['sink_buttocks'] = seat_pen(butt, PELVIS_Y - 0.06)
    P.info['sink_thighs'] = seat_pen([('fig_thigh', 'L'), ('fig_thigh', 'R')])
    log(f'pelvis z {zp:.4f}  sink buttocks {P.info["sink_buttocks"]*1000:.1f} mm  thighs {P.info["sink_thighs"]*1000:.1f} mm')

    # ---------- shoulders (mirrored world for the right) ----------
    def chest_frame(side):
        R, t = P.R('chest'), P.t('chest')
        return (MIR @ R @ MIR, t * MIRV) if side == 'R' else (R, t)
    def shoulder(side, adj):
        R, t = chest_frame(side)
        return t + R @ (V(*SHO_OFF) + V(*adj))

    def arm_frames(side, S0, E, d2, hint, wrist, curls, thumb):
        Rf = aim(d2, hint)
        Ru = aim(E - S0, d2)
        P.put('uparm', side, Ru, S0)
        P.put('shoulder', side, slerp_R(chest_frame(side)[0], Ru, 1.0), S0)
        P.put('forearm', side, Rf, E)
        W = E + unit(d2) * L_FOREARM
        P.put('hand', side, Rf @ rot('x', wrist[1]) @ rot('y', wrist[0]), W)
        finger_frames(P, side, curls, thumb)

    # ---------- right arm: elbow on the LEFT thigh just above the knee ----------
    hipL, kneeL = P.t('thigh', 'L'), P.t('shin', 'L')
    along = unit(hipL - kneeL)
    spot = kneeL + along * R_ELBOW_BACK + V(-R_ELBOW_IN, 0, 0)
    top = body.top_z(P, 'fig_thigh', 'L', spot[0], spot[1])
    Ew = V(spot[0], spot[1], top + 0.0345 + 0.0003)          # world position of the elbow joint
    E = Ew * MIRV
    def reach(twist):
        spine(zp, twist)
        return np.linalg.norm(E - shoulder('R', R_SHOULDER_ADJ)) - L_UPARM
    lo, hi = CHEST_TWIST - 16.0, CHEST_TWIST + 16.0           # more twist brings the right shoulder nearer
    flo, fhi = reach(lo), reach(hi)
    if flo * fhi > 0:
        roll = lo if abs(flo) < abs(fhi) else hi
        log(f'WARNING: right elbow cannot be reached exactly (errors {flo*1000:.1f} / {fhi*1000:.1f} mm)')
    else:
        for _ in range(30):
            mid = (lo + hi) / 2
            if reach(mid) * flo > 0: lo = mid
            else: hi = mid
        roll = (lo + hi) / 2
    P.info['chest_roll'] = roll
    P.info['elbow_reach_err'] = reach(roll)
    S0 = shoulder('R', R_SHOULDER_ADJ)
    log('right shoulder', np.round(S0 * MIRV, 3), 'elbow', np.round(Ew, 3), 'left knee', np.round(kneeL, 3),
        'left shoulder', np.round(shoulder('L', L_SHOULDER_ADJ), 3), 'head pivot', np.round(P.info['head_pivot'], 3))
    log(f'chest twist {roll:.2f} deg, right elbow reach error {P.info["elbow_reach_err"]*1000:.2f} mm')

    hit = body.bvh[('C', 'fig_head')].ray_cast(Vector((0, -0.02, -0.01)), Vector(unit(V(0, *CHIN_DIR))))
    chin_local = V(*hit[0])
    pad_local = V(FINGERS[1][4] + 0.0002, R_PAD[0], R_PAD[1])     # back of the middle finger near the knuckle

    chin_n = V(*hit[1])
    mcp = [0.0]                                             # extra knuckle flexion found below
    def right_arm(q, hp):
        az, el, flex = q
        d2 = V(math.cos(el) * math.sin(az), -math.cos(el) * math.cos(az), math.sin(el))
        hint = rot(d2, R_TWIST) @ V(1, 0, 0)
        curls = [(min(max(a + mcp[0], 30.0), 90.0), b, c, sp) for a, b, c, sp in R_FINGERS]
        P.info['r_curls'] = curls
        arm_frames('R', S0, E, d2, hint, (flex, R_WRIST_DEV), curls, R_THUMB)
        set_head(hp)
        K = xf(P.F[('middle1', 'R')], pad_local[None, :])[0]
        C = xf(P.F[('head', 'C')], chin_local[None, :])[0] * MIRV
        return K - C

    set_head(HEAD_PITCH)
    C0 = xf(P.F[('head', 'C')], chin_local[None, :])[0] * MIRV
    d0 = unit(C0 + V(0, -0.05, -0.07) - E)
    q = np.array([math.atan2(d0[0], -d0[1]), math.asin(d0[2]), 55.0])
    for outer in range(6):
        for it in range(40):
            r = right_arm(q, HEAD_PITCH)
            if np.linalg.norm(r) < 2e-5: break
            J = np.zeros((3, 3))
            for k, h in enumerate((1e-4, 1e-4, 1e-2)):
                dq = q.copy(); dq[k] += h
                J[:, k] = (right_arm(dq, HEAD_PITCH) - r) / h
            step = np.linalg.lstsq(J, -r, rcond=None)[0]
            step[:2] = np.clip(step[:2], -0.12, 0.12); step[2] = np.clip(step[2], -8, 8)
            q = q + step
        Fm = P.F[('middle1', 'R')]
        nf, ax = Fm[:3, 0], Fm[:3, 1]                       # back of the finger, its flexion axis
        nh = -(P.R('head') @ chin_n) * MIRV                  # direction the chin presses from
        a_, b_ = nf - ax * nf.dot(ax), nh - ax * nh.dot(ax)
        err = math.degrees(math.atan2(np.cross(a_, b_).dot(ax), a_.dot(b_)))
        mcp[0] += 0.8 * err
        if abs(err) < 0.3: break
    P.info['r_mcp_extra'] = mcp[0]
    res = np.linalg.norm(right_arm(q, HEAD_PITCH))
    P.info['r_wrist_flex'] = q[2]
    P.info['r_forearm_elev'] = math.degrees(q[1])
    # settle the head on the hand: the pitch that leaves the two surfaces just touching
    hand = [(n, 'R') for n in HAND_PARTS]
    def gap(hp):
        right_arm(q, hp)
        return body.clearance(P, [('fig_head', 'C')], hand)
    lo, hi = HEAD_PITCH - 9.0, HEAD_PITCH + 2.0     # lo = head lifted clear, hi = pressing in
    if gap(lo) < 0: log('WARNING: head still inside the hand 9 degrees up')
    for _ in range(18):
        mid = (lo + hi) / 2
        if gap(mid) > 0.0003: lo = mid
        else: hi = mid
    P.info['head_pitch'] = lo
    P.info['chin_gap'] = gap(lo)
    rth = list(R_THUMB)
    r_other = [(n, 'R') for n in HAND_PARTS if 'thumb' not in n and 'palm' not in n] + \
              [('fig_head', 'C'), ('fig_chest', 'C'), ('joint_neck', 'C')]
    def thumb_gap(rad_abd, pal_abd):
        rth[3], rth[4] = rad_abd, pal_abd
        finger_frames(P, 'R', P.info['r_curls'], rth)
        return body.clearance(P, [('fig_thumb1', 'R'), ('fig_thumb2', 'R'), ('fig_thumb3', 'R')], r_other)
    grid = sorted(((pa - R_THUMB[4]) ** 2 + 0.5 * (ra - R_THUMB[3]) ** 2, ra, pa)
                  for ra in range(10, 46, 6) for pa in range(2, 50, 6))
    for _, ra, pa in grid:                                  # nearest relaxed position that touches nothing
        if thumb_gap(ra, pa) > 0.0008: break
    P.info['r_thumb'] = tuple(rth)
    log(f'right thumb abduction radial {rth[3]} palmar {rth[4]} deg, gap {thumb_gap(rth[3], rth[4])*1000:.2f} mm')
    log(f'right forearm elevation {P.info["r_forearm_elev"]:.1f} deg, wrist flexion {q[2]:.1f} deg, '
        f'solver residual {res*1000:.2f} mm')
    log(f'head pitch {lo:.2f} deg, chin-hand gap {P.info["chin_gap"]*1000:.2f} mm, knuckle flexion {R_FINGERS[1][0] + mcp[0]:.1f} deg')

    # ---------- left arm: forearm across the left thigh near the knee, hand over the knee ----------
    S1 = shoulder('L', L_SHOULDER_ADJ)
    rest = [('fig_forearm', 'L'), ('joint_wrist', 'L'), ('joint_wrist_hand', 'L'), ('fig_palm', 'L')]
    leg = [('fig_thigh', 'L'), ('joint_knee', 'L'), ('joint_knee_up', 'L'), ('fig_shin', 'L'), ('fig_kneecap', 'L')]
    def left_arm(zw):
        W = V(L_WRIST[0], L_WRIST[1], zw)
        ea, W2 = ik2(S1, W, L_UPARM, L_FOREARM, L_ELBOW_REF, L_SWIVEL)
        arm_frames('L', S1, ea, W2 - ea, V(*L_TWIST_HINT), L_WRIST_FLEX, L_FINGERS, L_THUMB)
        return body.clearance(P, rest, leg)
    lo, hi = 0.80, 0.50                  # lo = clear above the thigh, hi = inside it
    for _ in range(18):
        mid = (lo + hi) / 2
        if left_arm(mid) > 0.0003: lo = mid
        else: hi = mid
    P.info['forearm_gap'] = left_arm(lo)
    P.info['l_wrist_z'] = lo
    # relaxed fingers lie on the knee instead of passing through it: open each one until it is clear
    under = leg + [('fig_thigh', 'R'), ('fig_shin', 'R'), ('fig_kneecap', 'R'), ('fig_forearm', 'R'), ('joint_elbow', 'R')]
    curls = [list(c) for c in L_FINGERS]
    thumb = list(L_THUMB)
    def hand_gap(parts):
        finger_frames(P, 'L', curls, thumb)
        return body.clearance(P, [(n, 'L') for n in parts], under)
    for i, f in enumerate(FINGERS):
        parts = [f'fig_{f[0]}{j}' for j in (1, 2, 3)]
        full = L_FINGERS[i]
        if hand_gap(parts) > 0.0006: continue
        a, b = 0.0, 1.0                        # a = fully open (clear, hopefully), b = as curled as asked
        for _ in range(12):
            m = (a + b) / 2
            curls[i][:3] = [full[0] * m - 12 * (1 - m), full[1] * m, full[2] * m]
            if hand_gap(parts) > 0.0006: a = m
            else: b = m
        curls[i][:3] = [full[0] * a - 12 * (1 - a), full[1] * a, full[2] * a]
    tparts = ['fig_thumb1', 'fig_thumb2', 'fig_thumb3']
    if hand_gap(tparts) < 0.0006:
        a, b = -25.0, L_THUMB[4]               # palmar abduction: a = thumb lifted beside the hand
        for _ in range(12):
            m = (a + b) / 2
            thumb[4] = m
            if hand_gap(tparts) > 0.0006: a = m
            else: b = m
        thumb[4] = a
    finger_frames(P, 'L', curls, thumb)
    P.info['l_curls'] = [tuple(c) for c in curls]
    P.info['l_thumb'] = tuple(thumb)
    P.info['l_hand_gap'] = body.clearance(P, [(n, 'L') for n in HAND_PARTS], under)
    log(f'left hand draped: gap {P.info["l_hand_gap"]*1000:.2f} mm, curls', [tuple(round(x) for x in c[:3]) for c in curls], 'thumb abd', round(thumb[4], 1))
    log(f'left wrist z {lo:.4f}, forearm/hand-leg gap {P.info["forearm_gap"]*1000:.2f} mm, left elbow', np.round(P.t('forearm', 'L'), 3))
    return P

# ---------- pose-dependent details: oblique end cuts, hinge discs, torso under-layer ----------
CENTRAL = ('pelvis', 'abdomen', 'chest', 'neck', 'head')

def hinge_cut(P, parent, child, side, k=0.72, most=1.0):
    """Tilt of the two shell ends that face each other across a bent hinge, so the
    shells stay clear of each other inside the bend. Returns (parent end, child end, flexion)."""
    Ra, Rb = P.R(parent, side), P.R(child, side)
    da, db = -Ra[:, 2], -Rb[:, 2]
    flex = math.degrees(math.acos(max(-1, min(1, da.dot(db)))))
    slope = min(math.tan(math.radians(flex) / 2) * k, most)
    inner = unit(db - da) if flex > 0.5 else V(0, 1, 0)
    ua = Ra.T @ inner; ub = Rb.T @ inner
    ua = ua[:2] / max(np.linalg.norm(ua[:2]), 1e-9)
    ub = ub[:2] / max(np.linalg.norm(ub[:2]), 1e-9)
    return tuple(slope * ua), tuple(-slope * ub), flex

def pose_tilts(P):
    """End cuts for both sides, from the solved pose."""
    out = {}
    t1 = math.tan(math.radians(ABDOMEN_PITCH - PELVIS_PITCH) / 2)
    t2 = math.tan(math.radians(CHEST_PITCH - ABDOMEN_PITCH) / 2)
    for i, side in enumerate(SIDES):
        d = {'pelvis1': (0, t1), 'abdomen0': (0, -t1), 'abdomen1': (0, t2), 'chest0': (0, -t2)}
        _, _, kf = hinge_cut(P, 'thigh', 'shin', side)
        # knee: the back of both shells is relieved so they clear each other inside the bend,
        # the thigh reaches a little over the top of the knee and the shin flares up in front
        tk = math.tan(math.radians(kf) / 2)
        B, Fr = max(0.0, 0.055 * tk - 0.029), KNEE_THIGH_REACH
        ty = (B + Fr) / 0.115
        d['thigh1'] = (0.0, ty, B - ty * 0.055)
        B, Fr = max(0.0, 0.051 * tk - 0.025), KNEE_SHIN_FLARE
        ty = -(B + Fr) / 0.1055
        d['shin0'] = (0.0, ty, Fr + ty * 0.0545)
        _, d['forearm0'], ef = hinge_cut(P, 'uparm', 'forearm', side, 0.30, 0.40)
        B = min(max(0.0, 0.0415 * math.tan(math.radians(ef) / 2) - 0.033), 0.040)
        ty = -(B + 0.006) / 0.082                  # the upper arm's front faces the forearm
        d['uparm1'] = (0.0, ty, B + ty * 0.041)
        P.info[f'knee_flex_{side}'] = kf; P.info[f'elbow_flex_{side}'] = ef
        lift = R_HEEL_LIFT if side == 'R' else 0.0
        ft = math.tan(math.radians(lift) / 2) * 0.5
        d['foot1'] = (0, -ft); d['toes0'] = (0, ft)
        curls = P.info.get('l_curls', L_FINGERS) if side == 'L' else P.info.get('r_curls', R_FINGERS)
        thumb = P.info.get('l_thumb', L_THUMB) if side == 'L' else P.info.get('r_thumb', R_THUMB)
        fk = lambda a: min(max(math.tan(math.radians(max(a, 0.0)) / 2) - 0.16, 0.0), 0.80)
        for (fname, *_), (a, b, c, _s) in zip(FINGERS, curls):
            d[f'{fname}1a'] = (fk(a), 0)
            d[f'{fname}1b'] = (-fk(b), 0); d[f'{fname}2a'] = (fk(b), 0)
            d[f'{fname}2b'] = (-fk(c), 0); d[f'{fname}3a'] = (fk(c), 0)
        d['palm1'] = (-min(math.tan(math.radians(max(float(np.mean([c_[0] for c_ in curls])), 0.0)) / 2) * 0.75, 0.5), 0)
        d['thumb1b'] = (-fk(thumb[1]), 0); d['thumb2a'] = (fk(thumb[1]), 0)
        d['thumb2b'] = (-fk(thumb[2]), 0); d['thumb3a'] = (fk(thumb[2]), 0)
        out[side] = d
    return out

def add_kneecaps(P, body):
    """A shell cap over the front of each bent knee, between the thigh's edge and the shin's flare."""
    for side in SIDES:
        da, db = -P.R('thigh', side)[:, 2], -P.R('shin', side)[:, 2]
        f = math.degrees(math.acos(max(-1, min(1, da.dot(db)))))
        tip_thigh = 90.0 + math.degrees(math.atan2(0.032 - KNEE_THIGH_REACH, 0.060))
        tip_shin = (90.0 - f) + math.degrees(math.atan2(KNEE_SHIN_FLARE - 0.028, 0.0545))
        mid, half = (tip_thigh + tip_shin) / 2, (tip_thigh - tip_shin) / 2 - 8.0
        fr = -unit(db - da * db.dot(da))
        z = math.cos(math.radians(mid)) * da + math.sin(math.radians(mid)) * fr
        x = unit(np.cross(da, db))
        R = np.column_stack([x, np.cross(z, x), z])
        P.put('kneecap', side, R, P.t('shin', side))
        m = sphere_patch(0.0545, 0.040, 43.0, half)
        body.S[side]['fig_kneecap'] = dict(frame='kneecap', mesh=m, mat='body')
        body.bvh[(side, 'fig_kneecap')] = m.bvh()

def add_hinges(P, body):
    """The round disc on the outer side of each knee and elbow, on the hinge axis."""
    for side in SIDES:
        for name, parent, child, r, z0, z1 in (('joint_knee_disc', 'thigh', 'shin', 0.0240, 0.030, 0.0492),
                                               ('joint_elbow_disc', 'uparm', 'forearm', 0.0190, 0.020, 0.0362)):
            Ra = P.R(parent, side)
            da, db = -Ra[:, 2], -P.R(child, side)[:, 2]
            z = unit(np.cross(da, db))
            if z.dot(Ra[:, 0]) < 0: z = -z                 # outer (lateral) side
            x = unit(da - z * da.dot(z))
            R = np.column_stack([x, np.cross(z, x), z])
            frame = name + '_frame'
            P.put(frame, side, R, P.t(child, side))
            disc = loft([sec(z0, r, r), sec(z1, r, r)], n=32, step=0.02,
                        cap0=(0.002, 0.0), cap1=(0.0032, 0.0006), nf=3, nd=3)
            body.S[side][name] = dict(frame=frame, mesh=disc, mat='joint')
            body.bvh[(side, name)] = disc.bvh()

def bridge(pa, Fa, pb, Fb, n=64, inset=0.0045, depth=0.030, steps=7):
    """Dark under-layer between two torso shells: a closed band from the end section of
    one shell (frame Fa) to the facing end section of the next (frame Fb), recessed a
    few millimetres and tucked inside both."""
    pa = list(pa); pb = list(pb)
    A = xf(Fa, ring(pa, n, inset=inset)); B = xf(Fb, ring(pb, n, inset=inset))
    za, zb = Fa[:3, 2], Fb[:3, 2]
    pa_in = list(pa); pa_in[10] = pa_in[11] = 0.0
    pb_in = list(pb); pb_in[10] = pb_in[11] = 0.0
    A0 = xf(Fa, ring(pa_in, n, inset=inset + 0.006, dz=-depth))
    B0 = xf(Fb, ring(pb_in, n, inset=inset + 0.006, dz=depth))
    Lc = np.linalg.norm(B.mean(0) - A.mean(0)) * 1.0
    rings = [A0]
    for i in range(steps + 1):
        t = i / steps
        h00 = 2*t**3 - 3*t**2 + 1; h10 = t**3 - 2*t**2 + t
        h01 = -2*t**3 + 3*t**2;    h11 = t**3 - t**2
        rings.append(h00 * A + h10 * Lc * za + h01 * B + h11 * Lc * zb)
    rings.append(B0)
    verts = np.vstack(rings + [A0.mean(0)[None, :], B0.mean(0)[None, :]])
    nr = len(rings); faces = []
    for i in range(nr - 1):
        a, b = i * n, (i + 1) * n
        for k in range(n):
            k2 = (k + 1) % n
            faces.append((a + k, a + k2, b + k2, b + k))
    for k in range(n):
        k2 = (k + 1) % n
        faces.append((nr * n, k2, k))
        faces.append((nr * n + 1, (nr - 1) * n + k, (nr - 1) * n + k2))
    return Mesh(verts, faces).outward()

def world_meshes(P, body):
    """Every figure piece in world space: {object name: (Mesh, material)}."""
    out = {}
    SL = body.S['L']
    for name, s in SL.items():
        if s['frame'] in CENTRAL:
            out[name] = (P.world(s['frame'], 'C', s['mesh']), s['mat'])
    for side in SIDES:
        for name, s in body.S[side].items():
            if s['frame'] not in CENTRAL:
                out[f'{name}_{side}'] = (P.world(s['frame'], side, s['mesh']), s['mat'])
    for k in ('fig_foot_R', 'joint_toes_R'):       # the raised right foot presses flat where it meets the floor
        m, mat = out[k]
        out[k] = (Mesh(soft_floor(m.v, 2, 0.0, 0.0012), m.f), mat)
    F = lambda f: P.F[(f, 'C')]
    out['joint_waist'] = (bridge(SL['fig_pelvis']['ends'][1], F('pelvis'), SL['fig_abdomen']['ends'][0], F('abdomen'), n=72), 'joint')
    out['joint_ribs'] = (bridge(SL['fig_abdomen']['ends'][1], F('abdomen'), SL['fig_chest']['ends'][0], F('chest'), n=72), 'joint')
    return out

# ----------------------------------------------------------------------------
# 5. CHAIR — an original sled-base side chair: two bent steel-tube loops, a thin
#    moulded shell (seat and back in one piece), two leather cushions with piped
#    seams and top-stitching. The seat cushion is pressed in where the body sits.
# ----------------------------------------------------------------------------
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

def press_cushion(mesh, free, bvh, margin=0.0012, alpha=0.972, iters=260):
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
    out = {}
    tilt = rot('x', -SEAT_TILT)
    Mseat = mat4(tilt, (0, 0, SEAT_TOP))
    zs = lambda y: seat_z(y) - CUSHION_T + 0.002          # top of the shell under the cushion
    rake = math.radians(BACK_RAKE)
    up_back = V(0, math.sin(rake), math.cos(rake))
    n_back = V(0, -math.cos(rake), math.sin(rake))

    # ---- seat cushion ----
    rho, crown = 0.016, 0.005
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

# ----------------------------------------------------------------------------
# 6. SCENE, VALIDATION, EXPORT, PREVIEWS
# ----------------------------------------------------------------------------
PREVIEW_MATS = {   # simple Principled looks for the previews; the site replaces them
    'body':          dict(color=(0.85, 0.85, 0.84), rough=0.22, metal=0.0, coat=1.0),
    'joint':         dict(color=(0.050, 0.055, 0.062), rough=0.38, metal=0.85, coat=0.0),
    'chair_frame':   dict(color=(0.030, 0.030, 0.032), rough=0.32, metal=1.0, coat=0.0),
    'chair_shell':   dict(color=(0.120, 0.075, 0.045), rough=0.42, metal=0.0, coat=0.4),
    'chair_leather': dict(color=(0.230, 0.115, 0.055), rough=0.50, metal=0.0, coat=0.0),
}

def get_mat(name):
    m = bpy.data.materials.get(name)
    if m: return m
    spec = PREVIEW_MATS[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes.get('Principled BSDF')
    b.inputs['Base Color'].default_value = (*spec['color'], 1.0)
    b.inputs['Roughness'].default_value = spec['rough']
    b.inputs['Metallic'].default_value = spec['metal']
    m.diffuse_color = (*spec['color'], 1.0)
    return m

def preview_coat():
    """Clearcoat for the preview renders only (not saved, not exported)."""
    for name, spec in PREVIEW_MATS.items():
        b = bpy.data.materials[name].node_tree.nodes.get('Principled BSDF')
        for key in ('Coat Weight', 'Clearcoat'):
            if key in b.inputs:
                b.inputs[key].default_value = spec['coat']; break
        for key in ('Coat Roughness', 'Clearcoat Roughness'):
            if key in b.inputs:
                b.inputs[key].default_value = 0.06; break

def make_obj(name, mesh, mat, coll, sharp=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata(mesh.v.tolist(), [], [tuple(int(i) for i in f) for f in mesh.f])
    me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    me.materials.append(get_mat(mat))
    me.update()
    if sharp is not None:
        me.set_sharp_from_angle(angle=math.radians(sharp))
    ob = bpy.data.objects.new(name, me)
    coll.objects.link(ob)
    return ob

def check_mesh(ob):
    """Closed, manifold, consistently wound, every shell with outward normals."""
    me = ob.data
    bm = bmesh.new(); bm.from_mesh(me)
    open_edges = sum(1 for e in bm.edges if len(e.link_faces) != 2)
    flipped = sum(1 for e in bm.edges if len(e.link_loops) == 2 and e.link_loops[0].vert == e.link_loops[1].vert)
    loose = sum(1 for v in bm.verts if not v.link_faces)
    thin = sum(1 for f in bm.faces if f.calc_area() < 1e-11)
    tris = sum(len(f.verts) - 2 for f in bm.faces)
    # signed volume per connected shell
    parent = list(range(len(bm.verts)))
    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]; a = parent[a]
        return a
    for e in bm.edges:
        a, b = find(e.verts[0].index), find(e.verts[1].index)
        if a != b: parent[a] = b
    vols = {}
    bm.verts.ensure_lookup_table()
    for f in bm.faces:
        r = find(f.verts[0].index)
        ref = bm.verts[r].co                      # measure each shell about one of its own vertices
        vs = [v.co - ref for v in f.verts]
        s = 0.0
        for i in range(1, len(vs) - 1):
            s += vs[0].dot(vs[i].cross(vs[i + 1])) / 6.0
        vols[r] = vols.get(r, 0.0) + s
    inward = sum(1 for v in vols.values() if v <= 0)
    bm.free()
    ok = open_edges == 0 and flipped == 0 and loose == 0 and inward == 0
    return dict(ok=ok, open_edges=open_edges, flipped=flipped, loose=loose, thin=thin,
                tris=tris, shells=len(vols), inward=inward)

def gl(p):
    """Blender (x, y, z) -> glTF (x, z, -y), rounded for the report."""
    return tuple(round(float(c), 4) for c in (p[0], p[2], -p[1]))

def bbox(objs):
    lo = np.array([1e9] * 3); hi = -lo
    for ob in objs:
        co = np.empty(len(ob.data.vertices) * 3); ob.data.vertices.foreach_get('co', co)
        co = co.reshape(-1, 3)
        lo = np.minimum(lo, co.min(0)); hi = np.maximum(hi, co.max(0))
    return lo, hi

def shell_overlaps(fig):
    """Pairs of body shells whose surfaces cross (the dark under-layer is allowed to tuck in)."""
    names = [k for k, (m, mat) in fig.items() if mat == 'body']
    trees = {k: fig[k][0].bvh() for k in names}
    boxes = {k: (fig[k][0].v.min(0), fig[k][0].v.max(0)) for k in names}
    hits = []
    for i, a in enumerate(names):
        for b in names[i + 1:]:
            if np.any(boxes[a][0] > boxes[b][1]) or np.any(boxes[b][0] > boxes[a][1]): continue
            n = len(trees[a].overlap(trees[b]))
            if n: hits.append((a, b, n))
    return hits

def build_all():
    t0 = time.time()
    tilts = {'L': {}, 'R': {}}
    for it in range(2):            # pass 1: straight end cuts; pass 2: cuts fitted to the solved pose
        body = Body(build_body(tilts['L']), build_body(tilts['R']))
        P = solve_pose(body, verbose=(it == 1))
        tilts = pose_tilts(P)
    add_hinges(P, body)
    fig = world_meshes(P, body)
    press = [fig[k][0] for k in ('fig_pelvis', 'joint_hip_L', 'joint_hip_R', 'fig_thigh_L', 'fig_thigh_R',
                                 'joint_waist', 'fig_abdomen')]
    chair, dent = build_chair(press)
    P.info['cushion_dent'] = dent
    print(f'[build] geometry in {time.time() - t0:.1f} s')
    return P, body, fig, chair

def to_scene(fig, chair):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.unit_settings.system = 'METRIC'
    cf = bpy.data.collections.new('figure'); cc = bpy.data.collections.new('chair')
    sc.collection.children.link(cf); sc.collection.children.link(cc)
    objs_f = [make_obj(k, m, mat, cf) for k, (m, mat) in sorted(fig.items())]
    objs_c = []
    for k, (m, mat) in sorted(chair.items()):
        sharp = 32 if ('shell' in k or 'glide' in k or 'mount' in k) else None
        objs_c.append(make_obj(k, m, mat, cc, sharp))
    return objs_f, objs_c

def report(P, body, fig, objs_f, objs_c):
    ok = True
    tf = tc = 0
    bad = []
    for ob in objs_f + objs_c:
        r = check_mesh(ob)
        if ob in objs_f: tf += r['tris']
        else: tc += r['tris']
        if not r['ok']: bad.append((ob.name, r)); ok = False
    print('\n===== VALIDATION =====')
    print(f'objects: figure {len(objs_f)}, chair {len(objs_c)}')
    print(f'triangles: figure {tf} (budget 140000), chair {tc} (budget 40000)')
    for name, r in bad: print('  NOT WATERTIGHT:', name, r)
    print('watertight / outward normals:', 'ALL PASS' if not bad else f'{len(bad)} FAILED')
    assert tf <= 140000 and tc <= 40000, 'triangle budget exceeded'
    zmin = {k: float(fig[k][0].v[:, 2].min()) for k in ('fig_foot_L', 'fig_toes_L', 'fig_toes_R', 'fig_foot_R')}
    print('lowest z of feet (m):', {k: round(v, 5) for k, v in zmin.items()})
    assert abs(zmin['fig_foot_L']) < 0.0008 and abs(zmin['fig_toes_L']) < 0.0008 and abs(zmin['fig_toes_R']) < 0.0008
    zc = min(float(np.array([v.co.z for v in ob.data.vertices]).min()) for ob in objs_c)
    print(f'lowest z of chair: {zc:.5f}')
    I = P.info
    print('contacts:')
    print(f'  buttocks sink into cushion {I["sink_buttocks"]*1000:.1f} mm, thighs {I["sink_thighs"]*1000:.1f} mm, '
          f'cushion dent {I["cushion_dent"]*1000:.1f} mm')
    print(f'  right elbow -> left thigh: reach error {I["elbow_reach_err"]*1000:.2f} mm (chest twist {I["chest_roll"]:.1f} deg)')
    g = body.clearance(P, [('joint_elbow', 'R'), ('fig_forearm', 'R'), ('fig_uparm', 'R'), ('joint_elbow_disc', 'R')],
                       [('fig_thigh', 'L')])
    print(f'  right elbow / arm shells to left thigh gap {g*1000:.2f} mm')
    print(f'  knuckles to chin gap {I["chin_gap"]*1000:.2f} mm (head pitch {I["head_pitch"]:.1f} deg, '
          f'wrist flexion {I["r_wrist_flex"]:.1f} deg, forearm elevation {I["r_forearm_elev"]:.1f} deg)')
    print(f'  left forearm/hand to left leg gap {I["forearm_gap"]*1000:.2f} mm')
    print(f'  flexion: knees L {I["knee_flex_L"]:.0f} R {I["knee_flex_R"]:.0f}, elbows L {I["elbow_flex_L"]:.0f} R {I["elbow_flex_R"]:.0f} deg')
    pairs = [('right upper arm - chest', [('fig_uparm', 'R')], [('fig_chest', 'C'), ('fig_abdomen', 'C')]),
             ('left upper arm - chest', [('fig_uparm', 'L')], [('fig_chest', 'C'), ('fig_abdomen', 'C')]),
             ('right forearm - torso', [('fig_forearm', 'R')], [('fig_chest', 'C'), ('fig_abdomen', 'C')]),
             ('right hand - chest/neck', [(n, 'R') for n in HAND_PARTS], [('fig_chest', 'C'), ('joint_neck', 'C')]),
             ('left forearm - right arm', [('fig_forearm', 'L'), ('joint_wrist', 'L')],
              [('fig_forearm', 'R'), ('joint_elbow', 'R'), ('fig_uparm', 'R'), ('joint_elbow_disc', 'R')]),
             ('left hand - legs', [(n, 'L') for n in HAND_PARTS],
              [('fig_thigh', 'L'), ('fig_shin', 'L'), ('fig_kneecap', 'L'), ('joint_knee', 'L'), ('fig_thigh', 'R'), ('fig_kneecap', 'R'), ('fig_shin', 'R')]),
             ('abdomen/chest - thighs', [('fig_abdomen', 'C'), ('fig_chest', 'C')], [('fig_thigh', 'L'), ('fig_thigh', 'R')]),
             ('knee - knee', [('fig_thigh', 'L'), ('fig_shin', 'L'), ('joint_knee', 'L')], [('fig_thigh', 'R'), ('fig_shin', 'R'), ('joint_knee', 'R')]),
             ('foot - foot', [('fig_foot', 'L'), ('fig_toes', 'L')], [('fig_foot', 'R'), ('fig_toes', 'R')])]
    print('clearances (mm, negative = interpenetration):')
    for label, A, B in pairs:
        print(f'  {label}: {body.clearance(P, A, B) * 1000:.1f}')
    assert abs(I['elbow_reach_err']) < 0.0005, 'right elbow does not reach its place on the left thigh'
    assert -0.0002 < I['chin_gap'] < 0.0010, 'knuckles are not resting against the chin'
    assert -0.0002 < I['forearm_gap'] < 0.0010, 'left forearm is not resting on the left thigh'
    assert -0.0002 < I['l_hand_gap'], 'left hand cuts into the leg'
    assert -0.0005 < g < 0.0012, 'right elbow is not resting on the left thigh'
    hits = shell_overlaps(fig)
    by_design = ('fig_chest', 'fig_shoulder'), ('fig_pelvis', 'fig_thigh'), ('fig_shoulder', 'fig_uparm'), \
                ('fig_palm', 'fig_thumb1'), ('fig_uparm', 'fig_forearm')
    stray = [h for h in hits if not any(h[0].startswith(a) and h[1].startswith(b) for a, b in by_design)]
    print('shell surfaces that cross by design (cap over arm, thigh in hip, thumb root, elbow crook):',
          [(a, b) for a, b, n in hits if (a, b, n) not in stray])
    print('other shell/shell crossings:', stray if stray else 'none')
    assert not stray, 'body shells intersect'
    lo, hi = bbox(objs_f); print('figure bbox (glTF): min', gl((lo[0], hi[1], lo[2])), 'max', gl((hi[0], lo[1], hi[2])))
    lo, hi = bbox(objs_c); print('chair bbox (glTF):  min', gl((lo[0], hi[1], lo[2])), 'max', gl((hi[0], lo[1], hi[2])))
    hv = fig['fig_head'][0].v
    print('positions (glTF, Y up, facing +Z):')
    print('  head centre', gl(P.wpos('head', 'C', (0, 0.002, 0.046))), ' chin', gl(hv[np.argmin(hv[:, 2] + 0.0 * hv[:, 1])]))
    print('  chest centre', gl(P.wpos('chest', 'C', (0, 0.005, 0.140))), ' pelvis centre', gl(P.t('pelvis')))
    for side in SIDES:
        print(f'  {side}: shoulder', gl(P.wpos('uparm', side)), 'elbow', gl(P.wpos('forearm', side)),
              'wrist', gl(P.wpos('hand', side)), 'knee', gl(P.wpos('shin', side)), 'ankle', gl(P.wpos('foot', side)),
              'ball of foot', gl(P.wpos('toes', side, BALL_LOCAL)))
    sc_top = max(v.co.z for v in bpy.data.objects['chair_seat_cushion'].data.vertices)
    print(f'  seat cushion top: nominal {SEAT_TOP:.3f}, highest point {sc_top:.4f}')
    print('======================\n')
    return ok

def export_glb(path):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    want = dict(filepath=os.path.abspath(path), export_format='GLB', export_yup=True, export_apply=True,
                export_normals=True, export_texcoords=False, export_materials='EXPORT',
                export_animations=False, export_skins=False, export_morph=False,
                export_cameras=False, export_lights=False, export_extras=False,
                export_draco_mesh_compression_enable=False, use_selection=False)
    props = bpy.ops.export_scene.gltf.get_rna_type().properties.keys()
    bpy.ops.export_scene.gltf(**{k: v for k, v in want.items() if k in props})
    print(f'[export] {path}: {os.path.getsize(path) / 1e6:.2f} MB')

VIEWS = {   # name: (azimuth of the camera, degrees from straight ahead toward the figure's left,
            #        camera height, distance, target, lens mm)
    'front':               (0,    0.72, 2.75, 'body', 70),
    'three_quarter':       (38,   1.22, 2.80, 'body', 70),
    'three_quarter_right': (-38,  1.05, 2.80, 'body', 70),
    'side':                (90,   0.70, 2.85, 'mid', 70),
    'side_right':          (-90,  0.70, 2.85, 'mid', 70),
    'back':                (180,  0.80, 2.80, 'mid', 70),
    'top':                 (0,    3.30, 0.02, 'mid', 70),
    'head_hand':           (46,   0.96, 0.95, 'chin', 85),
    'left_hand':           (28,   0.90, 0.80, 'lhand', 85),
    'head_right':          (-60,  0.92, 0.95, 'chin', 85),
    'right_elbow':         (-25,  0.75, 0.85, 'relbow', 85),
    'head_low':            (20,   0.62, 0.95, 'chin', 85),
    'hips':                (108,  0.64, 1.25, 'hips', 85),
    'feet':                (35,   0.36, 1.20, 'feet', 85),
    'chair':               (150,  1.05, 2.60, 'mid', 70),
}

def render_previews(P, outdir, views, res, samples):
    os.makedirs(outdir, exist_ok=True)
    preview_coat()
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    try:
        prefs = bpy.context.preferences.addons['cycles'].preferences
        prefs.compute_device_type = 'METAL'
        prefs.get_devices()
        for d in prefs.devices: d.use = True
        sc.cycles.device = 'GPU'
    except Exception as e:
        print('[render] GPU not available:', e)
    sc.cycles.samples = samples
    sc.cycles.use_denoising = True
    sc.render.resolution_x = res; sc.render.resolution_y = res
    sc.render.image_settings.file_format = 'PNG'
    try:
        sc.view_settings.view_transform = 'AgX'
        sc.view_settings.look = 'AgX - Medium High Contrast'
    except Exception:
        pass
    w = bpy.data.worlds.new('studio'); sc.world = w; w.use_nodes = True
    bg = w.node_tree.nodes['Background']
    bg.inputs[0].default_value = (0.20, 0.21, 0.23, 1); bg.inputs[1].default_value = 0.55
    # floor
    me = bpy.data.meshes.new('floor'); s = 12
    me.from_pydata([(-s, -s, 0), (s, -s, 0), (s, s, 0), (-s, s, 0)], [], [(0, 1, 2, 3)])
    fl = bpy.data.objects.new('preview_floor', me); sc.collection.objects.link(fl)
    fm = bpy.data.materials.new('preview_floor'); fm.use_nodes = True
    fb = fm.node_tree.nodes['Principled BSDF']
    fb.inputs['Base Color'].default_value = (0.105, 0.108, 0.115, 1); fb.inputs['Roughness'].default_value = 0.5
    me.materials.append(fm)
    def light(name, loc, target, power, size):
        ld = bpy.data.lights.new(name, 'AREA'); ld.energy = power; ld.size = size
        ob = bpy.data.objects.new(name, ld); sc.collection.objects.link(ob)
        ob.location = loc
        ob.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    c = (0.05, -0.33, 0.65)
    light('key', (2.2, -2.6, 3.0), c, 170, 2.2)
    light('fill', (-2.8, -1.6, 1.6), c, 55, 3.0)
    light('rim', (-1.2, 2.6, 2.4), c, 120, 2.0)
    light('top', (0.2, -0.4, 3.6), c, 40, 3.0)
    cam = bpy.data.objects.new('preview_cam', bpy.data.cameras.new('preview_cam'))
    sc.collection.objects.link(cam); sc.camera = cam
    targets = {
        'body': V(0.04, -0.30, 0.56),
        'mid': V(0.03, -0.14, 0.53),
        'chin': P.wpos('head', 'C', (0, -0.06, -0.05)),
        'lhand': P.wpos('hand', 'L', (0, 0, -0.05)),
        'relbow': P.wpos('forearm', 'R'),
        'hips': P.t('pelvis') + V(0, -0.08, 0.0),
        'feet': V(0.0, -0.47, 0.12),
    }
    for name in views:
        az, h, dist, tk, lens = VIEWS[name]
        t = targets[tk]
        a = math.radians(az)
        loc = V(t[0] + dist * math.sin(a), t[1] - dist * math.cos(a), h)
        cam.location = loc
        cam.rotation_euler = (Vector(t) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
        cam.data.lens = lens
        sc.render.filepath = os.path.join(outdir, name + '.png')
        bpy.ops.render.render(write_still=True)
        print('[render]', sc.render.filepath)

def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    def opt(key, default=None):
        return argv[argv.index(key) + 1] if key in argv else default
    P, body, fig, chair = build_all()
    objs_f, objs_c = to_scene(fig, chair)
    ok = report(P, body, fig, objs_f, objs_c)
    if opt('--blend'):
        path = os.path.abspath(opt('--blend'))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        bpy.context.preferences.filepaths.save_version = 0      # no .blend1 beside the source file
        bpy.ops.wm.save_as_mainfile(filepath=path, compress=True)
        print('[save]', path)
    if opt('--glb'):
        assert ok, 'validation failed: not exporting'
        export_glb(opt('--glb'))
    if opt('--previews'):
        views = opt('--views', ','.join(VIEWS)).split(',')
        render_previews(P, opt('--previews'), views, int(opt('--res', '1600')), int(opt('--samples', '96')))

if __name__ == '__main__':
    main()
