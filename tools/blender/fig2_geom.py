# fig2_geom.py — small numeric tools shared by the mannequin pipeline (numpy only).
import numpy as np


def unit(v):
    v = np.asarray(v, dtype=float)
    n = np.linalg.norm(v, axis=-1, keepdims=True)
    return v / np.maximum(n, 1e-12)


def smoothstep(a, b, x):
    t = np.clip((np.asarray(x, dtype=float) - a) / (b - a), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def rot_axis(axis, ang):
    """Rotation matrix about axis by ang (radians)."""
    a = unit(axis)
    x, y, z = a
    c, s = np.cos(ang), np.sin(ang)
    C = 1 - c
    return np.array([[c + x * x * C, x * y * C - z * s, x * z * C + y * s],
                     [y * x * C + z * s, c + y * y * C, y * z * C - x * s],
                     [z * x * C - y * s, z * y * C + x * s, c + z * z * C]])


def rot_between(a, b):
    """Smallest rotation taking direction a to direction b."""
    a, b = unit(a), unit(b)
    v = np.cross(a, b)
    s = np.linalg.norm(v)
    c = float(np.dot(a, b))
    if s < 1e-9:
        if c > 0:
            return np.eye(3)
        p = unit(np.cross(a, [1, 0, 0]) if abs(a[0]) < 0.9 else np.cross(a, [0, 1, 0]))
        return rot_axis(p, np.pi)
    return rot_axis(v / s, np.arctan2(s, c))


class Topo:
    """Adjacency of a polygon mesh (faces: list of index lists)."""

    def __init__(self, nv, faces):
        self.nv = nv
        self.faces = faces
        e = set()
        for f in faces:
            k = len(f)
            for i in range(k):
                a, b = f[i], f[(i + 1) % k]
                e.add((a, b) if a < b else (b, a))
        self.edges = np.array(sorted(e), dtype=np.int64).reshape(-1, 2)
        deg = np.bincount(self.edges.ravel(), minlength=nv)
        self.deg = deg
        md = int(deg.max()) if nv else 0
        nb = np.full((nv, md), -1, dtype=np.int64)
        fill = np.zeros(nv, dtype=np.int64)
        for a, b in self.edges:
            nb[a, fill[a]] = b
            fill[a] += 1
            nb[b, fill[b]] = a
            fill[b] += 1
        self.nb = nb
        self.nb_mask = nb >= 0
        self.nb_safe = np.where(self.nb_mask, nb, 0)
        # triangle fan for normals / areas
        tri = []
        for f in faces:
            for i in range(1, len(f) - 1):
                tri.append((f[0], f[i], f[i + 1]))
        self.tris = np.array(tri, dtype=np.int64).reshape(-1, 3)

    def mean_nb(self, X):
        s = (X[self.nb_safe] * self.nb_mask[..., None]).sum(axis=1) if X.ndim == 2 else (X[self.nb_safe] * self.nb_mask).sum(axis=1)
        d = np.maximum(self.deg, 1)
        return s / (d[:, None] if X.ndim == 2 else d)

    def normals(self, V):
        t = self.tris
        fn = np.cross(V[t[:, 1]] - V[t[:, 0]], V[t[:, 2]] - V[t[:, 0]])
        n = np.zeros_like(V)
        for k in range(3):
            np.add.at(n, t[:, k], fn)
        return unit(n)

    def volume(self, V):
        t = self.tris
        return float(np.einsum('ij,ij->i', V[t[:, 0]], np.cross(V[t[:, 1]], V[t[:, 2]])).sum() / 6.0)

    def dilate(self, mask, rings=1):
        m = mask.copy()
        for _ in range(rings):
            grow = (m[self.nb_safe] & self.nb_mask).any(axis=1)
            m = m | grow
        return m

    def erode(self, mask, rings=1):
        return ~self.dilate(~mask, rings)

    def components(self, mask):
        """Connected components (over edges) of the vertices where mask is True -> list of index arrays."""
        idx = np.flatnonzero(mask)
        label = np.full(self.nv, -1, dtype=np.int64)
        out = []
        for s in idx:
            if label[s] >= 0:
                continue
            comp = [s]
            label[s] = len(out)
            stack = [s]
            while stack:
                x = stack.pop()
                for y in self.nb[x]:
                    if y >= 0 and mask[y] and label[y] < 0:
                        label[y] = len(out)
                        comp.append(y)
                        stack.append(y)
            out.append(np.array(comp, dtype=np.int64))
        return out


def smooth(V, topo, iters, lam=0.5, weight=None, keep_volume=False):
    """Umbrella smoothing; weight (0..1 per vertex) scales the step. keep_volume re-inflates
    along the normals so that the enclosed volume stays what it was."""
    X = V.copy()
    v0 = topo.volume(X) if keep_volume else 0.0
    w = lam if weight is None else (lam * weight)[:, None]
    for _ in range(iters):
        X = X + w * (topo.mean_nb(X) - X)
    if keep_volume:
        for _ in range(3):
            n = topo.normals(X)
            m = np.ones(len(X)) if weight is None else np.clip(weight, 0, 1)
            # area per vertex ~ third of adjacent triangle areas
            t = topo.tris
            ar = 0.5 * np.linalg.norm(np.cross(X[t[:, 1]] - X[t[:, 0]], X[t[:, 2]] - X[t[:, 0]]), axis=1)
            va = np.zeros(len(X))
            for k in range(3):
                np.add.at(va, t[:, k], ar / 3.0)
            dv = v0 - topo.volume(X)
            d = dv / max(float((va * m).sum()), 1e-12)
            X = X + n * (d * m)[:, None]
    return X


def taubin(V, topo, iters, lam=0.5, mu=-0.53, weight=None):
    X = V.copy()
    wl = lam if weight is None else (lam * weight)[:, None]
    wm = mu if weight is None else (mu * weight)[:, None]
    for _ in range(iters):
        X = X + wl * (topo.mean_nb(X) - X)
        X = X + wm * (topo.mean_nb(X) - X)
    return X


def taubin_normal(V, topo, iters, lam=0.5, mu=-0.53, weight=None, every=2):
    """Taubin smoothing whose steps are kept to the surface normal: ripples and creases flatten
    out, but no point slides along the surface (so weights, seams and mesh density stay put).
    The normals are refreshed every `every` iterations."""
    X = V.copy()
    w = np.ones(len(V)) if weight is None else np.asarray(weight, float)
    act = np.flatnonzero(w > 1e-6)
    wa = w[act][:, None]
    n = topo.normals(X)
    for it in range(iters):
        if it % every == 0:
            n = topo.normals(X)
        na = n[act]
        for k in (lam, mu):
            L = (topo.mean_nb(X) - X)[act]
            X[act] += k * wa * np.einsum('ij,ij->i', L, na)[:, None] * na
    return X


def cot_mean(X, tris):
    """For every vertex, the cotangent-weighted mean of its neighbours (over a triangulation).
    Unlike the plain mean of the neighbours it does not depend on how the points are spaced: on
    a smooth surface the step toward it is along the normal and as long as the curvature, so
    uneven mesh density does not turn into dimples."""
    n = len(X)
    I, J, Wt = [], [], []
    for k in range(3):
        a, b, c = tris[:, k], tris[:, (k + 1) % 3], tris[:, (k + 2) % 3]
        u, v = X[b] - X[a], X[c] - X[a]
        cot = np.einsum('ij,ij->i', u, v) / np.maximum(np.linalg.norm(np.cross(u, v), axis=1), 1e-12)
        w = 0.5 * np.clip(cot, 0.02, 8.0)            # the angle at a weighs the edge b-c
        I += [b, c]
        J += [c, b]
        Wt += [w, w]
    I, J, Wt = np.concatenate(I), np.concatenate(J), np.concatenate(Wt)
    s = np.zeros((n, 3))
    for d in range(3):
        s[:, d] = np.bincount(I, weights=Wt * X[J, d], minlength=n)
    tot = np.bincount(I, weights=Wt, minlength=n)
    return s / np.maximum(tot, 1e-12)[:, None]


def smooth_normal_cot(V, topo, iters, lam=0.5, mu=-0.53, weight=None, every=2):
    """taubin_normal with the cotangent mean (see cot_mean): flattens dents, ridges and ripples
    across the surface whatever the mesh's spacing, and slides nothing along it."""
    X = V.copy()
    w = np.ones(len(V)) if weight is None else np.asarray(weight, float)
    act = np.flatnonzero(w > 1e-6)
    wa = w[act][:, None]
    for it in range(iters):
        if it % every == 0:
            n = topo.normals(X)[act]
        for k in (lam, mu):
            L = (cot_mean(X, topo.tris) - X)[act]
            X[act] += k * wa * np.einsum('ij,ij->i', L, n)[:, None] * n
    return X


def fair(V, topo, free, pin=None, target=None, geo=True, ref=None):
    """Thin-plate fairing. free: bool mask of vertices allowed to move. pin: optional per-vertex
    soft weight pulling a free vertex back to target (default: its own position); 0 = fully free.
    Vertices outside `free` stay put and give the patch its edge and its slope there.
    geo: weigh neighbours by 1/edge length, so that uneven mesh density does not leave a mark;
    ref: take those lengths from this (undistorted) copy of the mesh instead of from V."""
    R = np.flatnonzero(free)
    if len(R) == 0:
        return V.copy()
    S_mask = topo.dilate(free, 1)
    S = np.flatnonzero(S_mask)
    col_of = np.full(topo.nv, -1, dtype=np.int64)
    col_of[R] = np.arange(len(R))
    L = np.zeros((len(S), len(R)))
    rhs = np.zeros((len(S), 3))
    for r, i in enumerate(S):
        nb = topo.nb[i][topo.nb_mask[i]]
        if geo:
            Vr = V if ref is None else ref            # edge lengths of a well-shaped reference, if given
            w = 1.0 / np.maximum(np.linalg.norm(Vr[nb] - Vr[i], axis=1), 1e-5)
            w = w / w.sum()
        else:
            w = np.full(len(nb), 1.0 / len(nb))
        if col_of[i] >= 0:
            L[r, col_of[i]] += 1.0
        else:
            rhs[r] -= V[i]
        for j, wj in zip(nb, w):
            if col_of[j] >= 0:
                L[r, col_of[j]] -= wj
            else:
                rhs[r] += wj * V[j]
    A = L.T @ L
    b = L.T @ rhs
    if pin is not None:
        p = pin[R]
        tgt = (V if target is None else target)[R]
        A[np.arange(len(R)), np.arange(len(R))] += p
        b += p[:, None] * tgt
    A[np.arange(len(R)), np.arange(len(R))] += 1e-10
    X = V.copy()
    X[R] = np.linalg.solve(A, b)
    return X


def fill_folds(V, topo, weight, iters=60, lam=0.5, slide=0.35):
    """Let a creased surface settle like a membrane that can only move outward: every vertex
    goes toward the mean of its neighbours when that carries it out of the fold, never when it
    would sink in. Deep creases become smooth webs; everything convex stays where it is.
    weight: 0..1 per vertex, where this is allowed to act."""
    X = V.copy()
    act = np.flatnonzero(weight > 1e-4)
    w = weight[act][:, None]
    n = topo.normals(X)
    for it in range(iters):
        if it % 4 == 0:
            n = topo.normals(X)
        L = (topo.mean_nb(X) - X)[act]
        na = n[act]
        a = np.einsum('ij,ij->i', L, na)
        out = np.maximum(a, 0.0)[:, None] * na
        tan = L - a[:, None] * na
        X[act] += lam * w * (out + slide * tan)
    return X


def tangent_frames(V, topo, normals=None):
    """Per-vertex orthonormal frame (t, b, n) that follows the surface: n = vertex normal,
    t = direction to the first neighbour projected on the tangent plane."""
    n = topo.normals(V) if normals is None else normals
    j = topo.nb_safe[:, 0]
    e = V[j] - V
    t = e - n * np.einsum('ij,ij->i', e, n)[:, None]
    t = unit(t)
    b = np.cross(n, t)
    return np.stack([t, b, n], axis=2)      # columns


def delta_mush(V_rest, V_posed, topo, iters=12, lam=0.5, weight=None):
    """Smooth the posed mesh, then put back the detail the rest mesh has over its own smoothed copy,
    carried in the frame of the smoothed surface (what Blender calls Corrective Smooth)."""
    S0 = smooth(V_rest, topo, iters, lam)
    S1 = smooth(V_posed, topo, iters, lam)
    F0 = tangent_frames(S0, topo)
    F1 = tangent_frames(S1, topo)
    d_local = np.einsum('nji,nj->ni', F0, V_rest - S0)
    out = S1 + np.einsum('nij,nj->ni', F1, d_local)
    if weight is not None:
        out = V_posed + (out - V_posed) * weight[:, None]
    return out


def least_squares(fun, x0, iters=40, lam=1e-2):
    """Levenberg-Marquardt with a finite-difference Jacobian (small problems only)."""
    x = np.array(x0, dtype=float)
    r = fun(x)
    for _ in range(iters):
        J = np.empty((len(r), len(x)))
        for j in range(len(x)):
            h = 1e-4 * (1.0 + abs(x[j]))
            xp = x.copy()
            xp[j] += h
            J[:, j] = (fun(xp) - r) / h
        A = J.T @ J
        g = J.T @ r
        moved = False
        while lam < 1e9:
            dx = np.linalg.solve(A + lam * (np.diag(np.diag(A)) + 1e-12 * np.eye(len(x))), -g)
            r2 = fun(x + dx)
            if r2 @ r2 < r @ r:
                x, r, lam, moved = x + dx, r2, lam * 0.4, True
                break
            lam *= 4.0
        if not moved or np.linalg.norm(dx) < 1e-7:
            break
    return x
