# fig2_carve.py — subdivision, and the tool that cuts seams and recesses into a closed surface.
#
# The body stays ONE closed surface. A seam is not modelled as separate parts: a signed
# distance field (metres, measured on the posed surface) says how far every vertex is from the
# seam line; the mesh is cut exactly along a few level lines of that field (the start of the
# bevel, the lip, the foot of the wall), and the vertices past the lip are pushed in along the
# surface normal. That gives shell panels standing proud of a recessed under-layer, with even
# gaps and a small bevel on every lip, and it cannot open the surface.
import numpy as np
from fig2_geom import unit


# ----------------------------------------------------------------------------------------
# Catmull-Clark, one level, for any closed polygon mesh
# ----------------------------------------------------------------------------------------
class Subdiv:
    def __init__(self, nv, faces):
        self.nv = nv
        fv, ff, cnt = [], [], []
        for i, f in enumerate(faces):
            fv.extend(f)
            ff.extend([i] * len(f))
            cnt.append(len(f))
        self.fv = np.array(fv, dtype=np.int64)
        self.ff = np.array(ff, dtype=np.int64)
        self.cnt = np.array(cnt, dtype=np.int64)
        self.starts = np.concatenate([[0], np.cumsum(self.cnt)[:-1]])
        eid = {}
        E, EF = [], []
        for i, f in enumerate(faces):
            k = len(f)
            for j in range(k):
                a, b = f[j], f[(j + 1) % k]
                key = (a, b) if a < b else (b, a)
                e = eid.get(key)
                if e is None:
                    e = len(E)
                    eid[key] = e
                    E.append(key)
                    EF.append([i, -1])
                else:
                    EF[e][1] = i
        self.E = np.array(E, dtype=np.int64)
        self.EF = np.array(EF, dtype=np.int64)
        if (self.EF < 0).any():
            raise ValueError('subdivision needs a closed surface')
        ne, nf = len(E), len(faces)
        self.ne, self.nf = ne, nf
        out = []
        for i, f in enumerate(faces):
            k = len(f)
            es = []
            for j in range(k):
                a, b = f[j], f[(j + 1) % k]
                es.append(eid[(a, b) if a < b else (b, a)])
            for j in range(k):
                out.append([f[j], nv + es[j], nv + ne + i, nv + es[j - 1]])
        self.faces = out
        self.val = np.bincount(self.E.ravel(), minlength=nv).astype(float)

    def apply(self, A):
        """Subdivide a per-vertex attribute (positions, weights, ...) by the smooth rules."""
        A = np.asarray(A, dtype=float)
        one = A.ndim == 1
        if one:
            A = A[:, None]
        FP = np.add.reduceat(A[self.fv], self.starts, axis=0) / self.cnt[:, None]
        E0, E1 = self.E[:, 0], self.E[:, 1]
        mid = 0.5 * (A[E0] + A[E1])
        EP = 0.5 * mid + 0.25 * (FP[self.EF[:, 0]] + FP[self.EF[:, 1]])
        Fs = np.zeros_like(A)
        np.add.at(Fs, self.fv, FP[self.ff])
        Rs = np.zeros_like(A)
        np.add.at(Rs, E0, mid)
        np.add.at(Rs, E1, mid)
        n = self.val[:, None]
        VP = (Fs / n + 2.0 * Rs / n + (n - 3.0) * A) / n
        out = np.vstack([VP, EP, FP])
        return out[:, 0] if one else out


# ----------------------------------------------------------------------------------------
# geometry helpers on a polygon mesh
# ----------------------------------------------------------------------------------------
def fan_tris(faces):
    t = []
    for f in faces:
        for i in range(1, len(f) - 1):
            t.append((f[0], f[i], f[i + 1]))
    return np.array(t, dtype=np.int64).reshape(-1, 3)


def vertex_normals(V, tris):
    fn = np.cross(V[tris[:, 1]] - V[tris[:, 0]], V[tris[:, 2]] - V[tris[:, 0]])
    n = np.zeros_like(V)
    for k in range(3):
        np.add.at(n, tris[:, k], fn)
    return unit(n)


def surface_gradient(V, tris, f):
    """Per-vertex gradient (3-vector, tangent to the surface) of a scalar given at the vertices."""
    p0, p1, p2 = V[tris[:, 0]], V[tris[:, 1]], V[tris[:, 2]]
    e1, e2 = p1 - p0, p2 - p0
    n = np.cross(e1, e2)
    a2 = np.einsum('ij,ij->i', n, n)
    a2 = np.maximum(a2, 1e-30)
    df1, df2 = f[tris[:, 1]] - f[tris[:, 0]], f[tris[:, 2]] - f[tris[:, 0]]
    # grad = (df1 * (e2 x n) + df2 * (n x e1)) / |n|^2
    g = (df1[:, None] * np.cross(e2, n) + df2[:, None] * np.cross(n, e1)) / a2[:, None]
    area = 0.5 * np.sqrt(a2)
    G = np.zeros_like(V)
    Wt = np.zeros(len(V))
    for k in range(3):
        np.add.at(G, tris[:, k], g * area[:, None])
        np.add.at(Wt, tris[:, k], area)
    return G / np.maximum(Wt, 1e-30)[:, None]


# ----------------------------------------------------------------------------------------
# the carver
# ----------------------------------------------------------------------------------------
FAR = -1.0e6          # field value meaning "this seam does not exist here" (the surface is shell)
OPEN = 1.0e6          # ... and "this seam sets no limit here" (for one of several seams of a zone)
REAL = 10.0           # anything larger in size is one of the two markers, or a blend with one


class Carver:
    """Holds a polygon mesh with per-vertex attributes and cuts it along level lines."""

    def __init__(self, V, N, faces, fields, extra=None):
        self.names = list(fields.keys())
        self.fcol = {n: 6 + i for i, n in enumerate(self.names)}
        self.xnames = list((extra or {}).keys())
        nx = sum(np.asarray(a).reshape(len(V), -1).shape[1] for a in (extra or {}).values())
        self.xcol = {}
        k = 6 + len(self.names)
        cols = [V, N] + [np.asarray(fields[n], float)[:, None] for n in self.names]
        for n in self.xnames:
            a = np.asarray(extra[n], float).reshape(len(V), -1)
            self.xcol[n] = (k, k + a.shape[1])
            k += a.shape[1]
            cols.append(a)
        A = np.hstack(cols)
        self.n = len(V)
        self.A = np.zeros((int(self.n * 2.2) + 1024, A.shape[1]))
        self.A[:self.n] = A
        kmax = 16
        self.F = np.full((int(len(faces) * 2.5) + 1024, kmax), -1, dtype=np.int64)
        self.nf = len(faces)
        for i, f in enumerate(faces):
            self.F[i, :len(f)] = f
        self.cuts = 0

    def field(self, name):
        return self.A[:self.n, self.fcol[name]]

    def _grow(self, nv=0, nf=0, k=0):
        if self.n + nv > len(self.A):
            self.A = np.vstack([self.A, np.zeros((max(nv, len(self.A) // 2), self.A.shape[1]))])
        if self.nf + nf > len(self.F):
            self.F = np.vstack([self.F, np.full((max(nf, len(self.F) // 2), self.F.shape[1]), -1, dtype=np.int64)])
        if k > self.F.shape[1]:
            self.F = np.hstack([self.F, np.full((len(self.F), k - self.F.shape[1]), -1, dtype=np.int64)])

    def cut(self, name, level, snap=2.0e-4):
        """Split every face crossed by field == level, so that the level line becomes mesh edges.
        An edge is cut when its two ends lie on different sides and the seam exists at both."""
        c = self.fcol[name]
        d = self.A[:self.n, c]
        live = np.abs(d) < REAL
        near = live & (np.abs(d - level) < snap)
        if near.any():
            # a vertex almost on the line is moved just past it (in the field, not in space):
            # no sliver faces, and its place in the profile agrees with the side it is cut on
            self.A[:self.n, c][near] = level + snap
            d = self.A[:self.n, c]
        s = d - level
        nf = self.nf
        Fv = self.F[:nf]
        valid = Fv >= 0
        cnt = valid.sum(axis=1)
        Fn = np.roll(Fv, -1, axis=1)
        Fn[np.arange(nf), cnt - 1] = Fv[:, 0]
        a_ = np.where(valid, Fv, 0)
        b_ = np.where(valid, Fn, 0)
        cross = valid & live[a_] & live[b_] & ((s[a_] < 0) != (s[b_] < 0))
        hit = np.flatnonzero(cross.any(axis=1))
        if len(hit) == 0:
            return 0
        new_of = {}
        self._grow(nv=len(hit) * 4 + 16, nf=len(hit) * 4 + 16)
        for fi in hit:
            row = self.F[fi]
            k = int(cnt[fi])
            f = row[:k].tolist()
            cyc, marks = [], []
            for j in range(k):
                a, b = f[j], f[(j + 1) % k]
                cyc.append(a)
                if cross[fi, j]:
                    key = (a, b) if a < b else (b, a)
                    nv = new_of.get(key)
                    if nv is None:
                        sa, sb = s[a], s[b]
                        t = sa / (sa - sb)
                        nv = self.n
                        self.n += 1
                        self.A[nv] = self.A[a] * (1 - t) + self.A[b] * t
                        self.A[nv, c] = level
                        new_of[key] = nv
                    marks.append(len(cyc))
                    cyc.append(nv)
            m = len(marks)
            if m < 2 or m % 2:
                self._set_face(fi, cyc)          # the line ends inside this face: keep it whole
                continue
            # the cycle falls into runs between consecutive new vertices; every run has one sign
            n_c = len(cyc)
            runs = []
            for q in range(m):
                i0, i1 = marks[q], marks[(q + 1) % m]
                run = []
                j = i0
                while True:
                    run.append(cyc[j])
                    if j == i1:
                        break
                    j = (j + 1) % n_c
                runs.append((run, s[run[1]] > 0 and live[run[1]]))
            if m == 2:
                pieces = [runs[0][0], runs[1][0]]
            else:
                # every positive run is cut off as its own face; the negative runs, joined by
                # the cut lines, are what is left
                pieces = [r for r, p in runs if p]
                pieces.append([v for r, p in runs if not p for v in r])
            first = True
            for pc in pieces:
                if len(pc) < 3:
                    continue
                if first:
                    self._set_face(fi, pc)
                    first = False
                else:
                    self._set_face(self.nf, pc)
                    self.nf += 1
        self.cuts += 1
        return len(hit)

    def _set_face(self, fi, verts):
        if len(verts) > self.F.shape[1]:
            self._grow(k=len(verts) + 4)
        self.F[fi] = -1
        self.F[fi, :len(verts)] = verts

    # results
    def verts(self):
        return self.A[:self.n, 0:3].copy()

    def normals(self):
        return unit(self.A[:self.n, 3:6])

    def faces(self):
        Fv = self.F[:self.nf]
        return [row[row >= 0].tolist() for row in Fv]

    def extra(self, name):
        a, b = self.xcol[name]
        return self.A[:self.n, a:b].copy()


def profile(G, depth, bevel, wall, drop):
    """Offset along the normal for 'how far past the lip' G (metres; negative on the shell):
    flat shell, a bevel of width `bevel` dropping by `drop`, a wall of run `wall`, the floor."""
    G = np.asarray(G, float)
    h = np.zeros_like(G)
    a = (G > -bevel) & (G <= 0)
    h[a] = -drop * (G[a] + bevel) / bevel
    b = (G > 0) & (G <= wall)
    h[b] = -drop - (depth - drop) * G[b] / wall
    h[G > wall] = -depth
    return h
