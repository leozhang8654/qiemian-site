# fig2_rig.py — the skeleton as plain arrays: forward kinematics, two-bone IK, skinning.
#
# A pose is a world-space rotation D[b] for every bone ("how this bone is turned from the rest
# pose") plus the place P[b] its head ends up at. Skinning is then
#     v' = sum_b w_b * (D_b (v - head_b) + P_b)
# for linear blending (Rig.skin), or the same bones blended as rigid motions (skin_dq), which
# is what the build uses: bent elbows and knees keep their girth. fig2_geom.delta_mush then
# takes out what is left of the skinning's creases.
import numpy as np
from fig2_geom import unit, rot_axis, rot_between


class Rig:
    def __init__(self, R):
        self.names = list(R['names'])
        self.col = {n: i for i, n in enumerate(self.names)}
        nb = len(self.names)
        self.head = np.array([R['bones'][n]['head'] for n in self.names], dtype=float)
        self.tail = np.array([R['bones'][n]['tail'] for n in self.names], dtype=float)
        self.parent = np.array([self.col.get(R['bones'][n]['parent'], -1) if R['bones'][n]['parent'] else -1 for n in self.names])
        depth = np.zeros(nb, dtype=int)
        for i in range(nb):
            d, p = 0, self.parent[i]
            while p >= 0:
                d += 1
                p = self.parent[p]
            depth[i] = d
        self.order = list(np.argsort(depth, kind='stable'))
        self.W = R['W']
        self.bone_verts = [np.flatnonzero(self.W[:, b] > 1e-6) for b in range(nb)]

    def h(self, name):
        return self.head[self.col[name]].copy()

    def t(self, name):
        return self.tail[self.col[name]].copy()

    def family(self, name):
        root = self.col[name]
        out = [root]
        for b in self.order:
            if self.parent[b] in out and b not in out:
                out.append(b)
        return out

    def fk(self, spec, root_shift=(0, 0, 0)):
        """spec: {bone name: instruction}. Instructions
             ('abs', D)                 this bone's world rotation is D
             ('rel', R)                 rotate by R (given in rest-pose axes) on top of the parent
             ('on', bone, R)            rotate by R (rest-pose axes) on top of another, earlier bone
             ('aim', rest_end, target, twist=0, hinge=None)
                                        swing so that the rest point rest_end (rest coordinates)
                                        lands on the line from this bone's head to the world point
                                        target; then twist about that line by `twist`, or, if
                                        hinge=(axis_rest, axis_world) is given, so that the rest
                                        axis turns as close as possible to axis_world.
           Anything not mentioned follows its parent."""
        nb = len(self.names)
        D = np.zeros((nb, 3, 3))
        P = np.zeros((nb, 3))
        ins = {self.col[k]: v for k, v in spec.items()}
        for b in self.order:
            p = self.parent[b]
            if p >= 0:
                Dp = D[p]
                P[b] = P[p] + Dp @ (self.head[b] - self.head[p])
            else:
                Dp = np.eye(3)
                P[b] = self.head[b] + np.asarray(root_shift, dtype=float)
            i = ins.get(b)
            if i is None:
                D[b] = Dp
            elif i[0] == 'abs':
                D[b] = i[1]
            elif i[0] == 'rel':
                D[b] = Dp @ i[1]
            elif i[0] == 'on':
                D[b] = D[self.col[i[1]]] @ i[2]
            elif i[0] == 'aim':
                rest_end, target = np.asarray(i[1], float), np.asarray(i[2], float)
                twist = i[3] if len(i) > 3 else 0.0
                hinge = i[4] if len(i) > 4 else None
                rv = rest_end - self.head[b]
                d = unit(target - P[b])
                Dn = rot_between(Dp @ rv, d) @ Dp
                if hinge is not None:
                    a = Dn @ unit(hinge[0])
                    a = unit(a - d * (a @ d))
                    w = np.asarray(hinge[1], float)
                    w = unit(w - d * (w @ d))
                    ang = np.arctan2(np.cross(a, w) @ d, a @ w)
                    Dn = rot_axis(d, ang) @ Dn
                elif twist:
                    Dn = rot_axis(d, twist) @ Dn
                D[b] = Dn
            else:
                raise ValueError(i[0])
        return D, P

    def point(self, D, P, bone, rest_point):
        b = self.col[bone]
        return D[b] @ (np.asarray(rest_point, float) - self.head[b]) + P[b]

    def skin(self, V, D, P):
        out = np.zeros_like(V)
        for b in range(len(self.names)):
            idx = self.bone_verts[b]
            if len(idx) == 0:
                continue
            w = self.W[idx, b][:, None]
            out[idx] += w * ((V[idx] - self.head[b]) @ D[b].T + P[b])
        return out


def _quat(Rm):
    """Unit quaternion (w, x, y, z) of a rotation matrix."""
    t = np.trace(Rm)
    if t > 0:
        s = np.sqrt(t + 1.0) * 2
        return np.array([0.25 * s, (Rm[2, 1] - Rm[1, 2]) / s, (Rm[0, 2] - Rm[2, 0]) / s, (Rm[1, 0] - Rm[0, 1]) / s])
    i = int(np.argmax(np.diag(Rm)))
    j, k = (i + 1) % 3, (i + 2) % 3
    s = np.sqrt(max(1.0 + Rm[i, i] - Rm[j, j] - Rm[k, k], 1e-12)) * 2
    q = np.zeros(4)
    q[0] = (Rm[k, j] - Rm[j, k]) / s
    q[1 + i] = 0.25 * s
    q[1 + j] = (Rm[j, i] + Rm[i, j]) / s
    q[1 + k] = (Rm[k, i] + Rm[i, k]) / s
    return q


def _qmul(a, b):
    """Quaternion product, arrays of shape (..., 4)."""
    aw, ax, ay, az = a[..., 0], a[..., 1], a[..., 2], a[..., 3]
    bw, bx, by, bz = b[..., 0], b[..., 1], b[..., 2], b[..., 3]
    return np.stack([aw * bw - ax * bx - ay * by - az * bz,
                     aw * bx + ax * bw + ay * bz - az * by,
                     aw * by - ax * bz + ay * bw + az * bx,
                     aw * bz + ax * by - ay * bx + az * bw], axis=-1)


def skin_dq(rig, V, D, P):
    """Dual-quaternion skinning: bones are blended as rigid motions, so a bent joint keeps its
    girth instead of caving in toward the hinge the way linear blending does."""
    nb = len(rig.names)
    qr = np.array([_quat(D[b]) for b in range(nb)])
    t = np.array([P[b] - D[b] @ rig.head[b] for b in range(nb)])
    tq = np.concatenate([np.zeros((nb, 1)), t], axis=1)
    qd = 0.5 * _qmul(tq, qr)
    dom = np.argmax(rig.W, axis=1)
    sign = np.sign(qr @ qr.T)
    sign[sign == 0] = 1.0
    Ws = rig.W * sign[dom]
    Qr = Ws @ qr
    Qd = Ws @ qd
    n = np.linalg.norm(Qr, axis=1, keepdims=True)
    Qr, Qd = Qr / n, Qd / n
    conj = Qr * np.array([1.0, -1.0, -1.0, -1.0])
    tv = 2.0 * _qmul(Qd, conj)[:, 1:]
    w, x, y, z = Qr[:, 0], Qr[:, 1], Qr[:, 2], Qr[:, 3]
    R = np.empty((len(V), 3, 3))
    R[:, 0, 0] = 1 - 2 * (y * y + z * z)
    R[:, 0, 1] = 2 * (x * y - w * z)
    R[:, 0, 2] = 2 * (x * z + w * y)
    R[:, 1, 0] = 2 * (x * y + w * z)
    R[:, 1, 1] = 1 - 2 * (x * x + z * z)
    R[:, 1, 2] = 2 * (y * z - w * x)
    R[:, 2, 0] = 2 * (x * z - w * y)
    R[:, 2, 1] = 2 * (y * z + w * x)
    R[:, 2, 2] = 1 - 2 * (x * x + y * y)
    return np.einsum('nij,nj->ni', R, V) + tv


def two_bone(a, c, l1, l2, pole):
    """Middle joint of a two-bone chain from a to c (lengths l1, l2), bent toward `pole`
    (a direction). If c is out of reach the chain is straightened toward it."""
    a, c = np.asarray(a, float), np.asarray(c, float)
    d = c - a
    L = np.linalg.norm(d)
    L = min(L, (l1 + l2) * 0.9999)
    L = max(L, abs(l1 - l2) * 1.0001)
    u = unit(d)
    x = (l1 * l1 - l2 * l2 + L * L) / (2 * L)
    r = np.sqrt(max(l1 * l1 - x * x, 0.0))
    p = np.asarray(pole, float)
    p = unit(p - u * (p @ u))
    return a + u * x + p * r


def swing_twist(Rm, axis):
    """Angle of the part of rotation Rm that turns about `axis` (swing-twist decomposition)."""
    axis = unit(axis)
    # quaternion from matrix
    t = np.trace(Rm)
    if t > 0:
        s = np.sqrt(t + 1.0) * 2
        q = np.array([0.25 * s, (Rm[2, 1] - Rm[1, 2]) / s, (Rm[0, 2] - Rm[2, 0]) / s, (Rm[1, 0] - Rm[0, 1]) / s])
    else:
        i = int(np.argmax(np.diag(Rm)))
        j, k = (i + 1) % 3, (i + 2) % 3
        s = np.sqrt(max(1.0 + Rm[i, i] - Rm[j, j] - Rm[k, k], 1e-12)) * 2
        q = np.zeros(4)
        q[0] = (Rm[k, j] - Rm[j, k]) / s
        q[1 + i] = 0.25 * s
        q[1 + j] = (Rm[j, i] + Rm[i, j]) / s
        q[1 + k] = (Rm[k, i] + Rm[i, k]) / s
    proj = axis * (q[1:] @ axis)
    return 2.0 * np.arctan2(proj @ axis, q[0])


def euler_zxy(yaw=0.0, pitch=0.0, roll=0.0):
    """Body-style rotation for an upright figure facing -Y with +Z up and its left at +X:
    yaw turns it to its own left (about +Z), pitch leans it forward (toward -Y), roll tips it
    toward its left side. Angles in degrees; applied roll first, then pitch, then yaw."""
    y, p, r = np.radians([yaw, pitch, roll])
    Rz = rot_axis([0, 0, 1], y)
    Rx = rot_axis([1, 0, 0], p)        # +X rotation takes +Z toward -Y... (z -> -y): forward lean
    Ry = rot_axis([0, 1, 0], r)        # +Y rotation takes +Z toward +X: tip to the left
    return Rz @ Rx @ Ry
