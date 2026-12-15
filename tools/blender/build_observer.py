"""THE OBSERVER: the electron microscope the chosen slice is carried to, and its display.

Run:  /Applications/Blender.app/Contents/MacOS/Blender -b -P tools/blender/build_observer.py -- public/models
Writes observer.glb (meshes, normals, COLOR_0) and observer.json (pivots, travel, screen frame: the site reads
its numbers from there, so the model and the choreography cannot drift apart).

An instrument the size of a district. Read from the ground up it is a compound microscope: base, limb (the spine
at the back), a body held over a stage, a glass slide under the objective. Read as a machine it is an electron
microscope: gun, accelerator, condenser, intermediate and projector lenses stacked in a column, apertures on
micrometer drives, a specimen chamber with an airlock gate, a stage on rails that carries the slide in.

Frame (metres): x east (+ = the limb, the back of the instrument), y up, z south. Origin: the column's axis on
the ground. The slide arrives from the west (−x), standing upright in a plane of constant z.

COLOR_0, per face corner: R fine occlusion (reach 240 m), G broad occlusion (reach 1500 m), B a tone per part
(so no two castings are exactly the same grey). No UVs, no textures: seams and wear are drawn by the shader.
Moving parts (carriage, stage, cradle, latch, clip, gate, the two focus wheels) are separate objects, modelled
where the JSON says, with no transforms.
"""
import bpy, bmesh, sys, os, math, json, random, time
import numpy as np
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree

T0 = time.time()
def log(*a): print('[observer]', *a, flush=True)

MATS = ['graphite', 'alloy', 'steel', 'black', 'coil', 'line', 'glass', 'ceramic']
GRAPHITE, ALLOY, STEEL, BLACK, COIL, LINE, GLASS, CERAMIC = range(8)
GRID = 90.0            # no face edge longer than this where occlusion has to be carried by vertices
rnd = random.Random(11)
pi, cos, sin = math.pi, math.cos, math.sin

# ---------------------------------------------------------------- the numbers both sides share
Y_DECK, Y_RAIL, Y_CAR, Y_STAGE = 200.0, 214.0, 300.0, 398.0
LIFT = 96.0                         # the stage rises this much to working distance
TRAVEL = 1780.0                     # the carriage runs this far west to meet the slide
PIV_Y, PIV_Z = Y_STAGE + 46.0, -370.0   # the cradle's trunnion axis (along x)
SLIDE = 680.0                       # the slide: SLIDE × SLIDE, standing in the cradle
SLIDE_OFF, SLIDE_UP = -30.0, 30.0   # its mid-plane sits this far north of the axis, its lower edge this far above
CH_R, CH_W, CH_Y1 = 880.0, 100.0, 800.0
GATE_A = 38.0                       # half-angle of the airlock opening (west)
WIN_A = 26.0                        # half-angle of the two viewports (north and south)
GATE_RISE = 360.0
WHEEL = (1270.0, 1080.0, 380.0)     # focus wheels: x, y, and the half-width of the limb they sit on
ARM_TOP = 3780.0
# the display: centre, and the directions of its width, height and face
SCR_C = Vector((-300.0, 1180.0, 2350.0))
SCR_YAW = math.radians(30.0)        # its face is turned this far west of north
SCR_N = Vector((-sin(SCR_YAW), 0.0, -cos(SCR_YAW)))
SCR_U = Vector((0.0, 1.0, 0.0))
SCR_R = SCR_U.cross(SCR_N)          # the viewer's right (R × U = N)
SCR_W, SCR_H, SCR_GLASS = 2400.0, 1350.0, -14.0

# ---------------------------------------------------------------- accumulators
class Part:
    def __init__(s, name): s.name = name; s.v = []; s.f = []; s.m = []; s.t = []
    def add(s, bm, mat=None, M=None, tone=None):
        bm.verts.index_update()
        b = len(s.v); tone = rnd.random() if tone is None else tone
        flip = M is not None and M.determinant() < 0
        for v in bm.verts:
            co = (M @ v.co) if M is not None else v.co
            s.v.append((co.x, co.y, co.z))
        for f in bm.faces:
            idx = [b + v.index for v in f.verts]
            s.f.append(idx[::-1] if flip else idx); s.m.append(f.material_index if mat is None else mat); s.t.append(tone)
        bm.free()
PARTS = {}
COUNT = {}
def put(name, bm, mat=None, M=None, tone=None):
    key = sys._getframe(1).f_code.co_name + ':' + str(sys._getframe(1).f_lineno)
    COUNT[key] = COUNT.get(key, 0) + sum(len(f.verts) - 2 for f in bm.faces)
    PARTS.setdefault(name, Part(name)).add(bm, mat, M, tone)

def T(x=0, y=0, z=0): return Matrix.Translation((x, y, z))
def RY(a): return Matrix.Rotation(a, 4, 'Y')
def RX(a): return Matrix.Rotation(a, 4, 'X')
def RZ(a): return Matrix.Rotation(a, 4, 'Z')
def M_axis(origin, direction):
    """Maps local +y onto `direction`, at origin."""
    d = Vector(direction).normalized(); y = Vector((0, 1, 0))
    q = y.rotation_difference(d)
    return Matrix.Translation(origin) @ q.to_matrix().to_4x4()
def ang(a):
    """Column angle: degrees from east (+x) turning to south (+z). North is 270."""
    r = math.radians(a); return Vector((cos(r), 0, sin(r)))

# ---------------------------------------------------------------- primitives (all return a bmesh, y up)
def gridcut(bm, g=GRID):
    if not g: return bm
    for ax in range(3):
        lo = min(v.co[ax] for v in bm.verts); hi = max(v.co[ax] for v in bm.verts)
        n = int((hi - lo) // g)
        if n < 1: continue
        step = (hi - lo) / (n + 1)
        for i in range(1, n + 1):
            p = [0, 0, 0]; p[ax] = lo + i * step; no = [0, 0, 0]; no[ax] = 1
            bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=p, plane_no=no, dist=1e-4)
    return bm

def box(x0, x1, y0, y1, z0, z1, bev=0.0, seg=2, grid=GRID):
    x0, x1 = min(x0, x1), max(x0, x1); y0, y1 = min(y0, y1), max(y0, y1); z0, z1 = min(z0, z1), max(z0, z1)
    bm = bmesh.new(); bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector((x0 + (v.co.x + .5) * (x1 - x0), y0 + (v.co.y + .5) * (y1 - y0), z0 + (v.co.z + .5) * (z1 - z0)))
    bev = min(bev, .45 * min(x1 - x0, y1 - y0, z1 - z0))
    if bev > 0: bmesh.ops.bevel(bm, geom=bm.edges[:], offset=bev, segments=seg, profile=.5, affect='EDGES', clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    return gridcut(bm, grid)

def beam(p0, p1, w, h=None, bev=0.0, grid=0):
    """A bar from p0 to p1, w wide and h deep."""
    p0, p1 = Vector(p0), Vector(p1); h = w if h is None else h; L = (p1 - p0).length
    bm = box(-w / 2, w / 2, 0, L, -h / 2, h / 2, bev, 1, grid)
    bm.transform(M_axis(p0, p1 - p0)); return bm

def prism(poly, a, b, axis='z', bev=0.0, seg=2, grid=GRID):
    """Extrude a 2D polygon. axis z: (u, v) = (x, y); axis x: (u, v) = (z, y); axis y: (u, v) = (x, z)."""
    P3 = {'z': lambda u, v, w: (u, v, w), 'x': lambda u, v, w: (w, v, u), 'y': lambda u, v, w: (u, w, v)}[axis]
    bm = bmesh.new()
    A = [bm.verts.new(P3(u, v, a)) for u, v in poly]; B = [bm.verts.new(P3(u, v, b)) for u, v in poly]
    n = len(poly)
    bm.faces.new(A); bm.faces.new(B[::-1])
    for i in range(n): bm.faces.new((A[i], B[i], B[(i + 1) % n], A[(i + 1) % n]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    if bev > 0: bmesh.ops.bevel(bm, geom=bm.edges[:], offset=bev, segments=seg, profile=.5, affect='EDGES', clamp_overlap=True)
    return gridcut(bm, grid)

def lathe(profile, segs=96, mats=None, closed=False, a0=None, a1=None):
    """Revolve (r, y) points about the y axis. With a0, a1 (degrees, column angle) a sector with flat ends: the profile
    must then be a closed loop. Otherwise the ends are closed onto the axis."""
    profile = list(profile); mats = list(mats) if mats else None
    full = a0 is None
    if full and not closed:
        if profile[0][0] > 1e-6: profile.insert(0, (0.0, profile[0][1])); mats and mats.insert(0, mats[0])
        if profile[-1][0] > 1e-6: profile.append((0.0, profile[-1][1])); mats and mats.append(mats[-1])
    bm = bmesh.new(); n = segs if full else segs + 1
    angs = [2 * pi * j / segs if full else math.radians(a0 + (a1 - a0) * j / segs) for j in range(n)]
    rings = []
    for r, y in profile:
        rings.append([bm.verts.new((0, y, 0))] if r < 1e-6 else [bm.verts.new((r * cos(a), y, r * sin(a))) for a in angs])
    m = len(profile)
    pairs = [(i, i + 1) for i in range(m - 1)] + ([(m - 1, 0)] if closed else [])
    for si, (i, k) in enumerate(pairs):
        A, B = rings[i], rings[k]; mat = mats[min(si, len(mats) - 1)] if mats else 0
        if len(A) == 1 and len(B) == 1: continue
        for j in range(segs):
            j2 = (j + 1) % n if full else j + 1
            try:
                if len(A) == 1: f = bm.faces.new((A[0], B[j2], B[j]))
                elif len(B) == 1: f = bm.faces.new((A[j], A[j2], B[0]))
                else: f = bm.faces.new((A[j], A[j2], B[j2], B[j]))
                f.material_index = mat
            except ValueError: pass
    if not full:
        for j in (0, n - 1):
            f = bm.faces.new([rings[i][j] for i in range(m)]); f.material_index = mats[0] if mats else 0
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    return bm

class Prof:
    """A lathe profile drawn like a pen plot: out to a radius, up by a height. Long runs are divided (GRID)."""
    def __init__(s, y0, r0=0.0): s.pts = [(r0, y0)]; s.mats = []; s.r = r0; s.y = y0
    def to(s, r, y, mat=ALLOY):
        r0, y0 = s.pts[-1]; L = math.hypot(r - r0, y - y0)
        if L < 1e-6: return s
        n = max(1, int(math.ceil(L / GRID)))
        for i in range(1, n + 1): s.pts.append((r0 + (r - r0) * i / n, y0 + (y - y0) * i / n)); s.mats.append(mat)
        s.r, s.y = r, y; return s
    def out(s, r, mat=ALLOY): return s.to(r, s.y, mat)
    def up(s, dy, mat=ALLOY): return s.to(s.r, s.y + dy, mat)
    def flange(s, r, t, mat=STEEL, c=4.0):
        s.out(r - c, mat); s.to(r, s.y + c, mat); s.up(t - 2 * c, mat); s.to(r - c, s.y + c, mat); return s
    def fins(s, root, tip, n, pitch, t, mat=ALLOY):
        s.out(root, mat)
        for _ in range(n): s.out(tip, mat); s.to(root, s.y + pitch, mat)     # louvres: flat on top, raked underneath
        return s
    def groove(s, depth, h, mat=LINE):
        r = s.r; s.out(r - depth, ALLOY); s.up(h, mat); s.out(r, ALLOY); return s
    def dome(s, h, n=12, mat=ALLOY):
        r, y = s.r, s.y
        for i in range(1, n + 1):
            a = pi / 2 * i / n; s.to(r * cos(a) if i < n else 0.0, y + h * sin(a), mat)
        return s
    def bm(s, segs=96): return lathe(s.pts, segs, s.mats)

def loft(rings, cap=True):
    """Skin a list of rings (each a list of 3D points, same count)."""
    bm = bmesh.new(); R = [[bm.verts.new(p) for p in ring] for ring in rings]; n = len(rings[0])
    for A, B in zip(R, R[1:]):
        for i in range(n):
            try: bm.faces.new((A[i], A[(i + 1) % n], B[(i + 1) % n], B[i]))
            except ValueError: pass
    if cap: bm.faces.new(R[0][::-1]); bm.faces.new(R[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    return bm

def tube(path, r, segs=10, cap=True):
    """A pipe along a polyline (parallel transport, so it does not twist)."""
    pts = [Vector(p) for p in path]; n = len(pts)
    tang = [(pts[min(i + 1, n - 1)] - pts[max(i - 1, 0)]).normalized() for i in range(n)]
    up = Vector((0, 1, 0)) if abs(tang[0].y) < .9 else Vector((1, 0, 0))
    u = tang[0].cross(up).normalized(); rings = []
    for i in range(n):
        if i:
            q = tang[i - 1].rotation_difference(tang[i]); u = (q @ u).normalized()
        v = tang[i].cross(u).normalized()
        rr = r[i] if isinstance(r, (list, tuple)) else r
        rings.append([pts[i] + (u * cos(2 * pi * j / segs) + v * sin(2 * pi * j / segs)) * rr for j in range(segs)])
    return loft(rings, cap)

def bezier(p0, p1, p2, p3, n=16):
    p0, p1, p2, p3 = map(Vector, (p0, p1, p2, p3)); out = []
    for i in range(n + 1):
        t = i / n; s = 1 - t
        out.append(p0 * s ** 3 + p1 * 3 * s * s * t + p2 * 3 * s * t * t + p3 * t ** 3)
    return out

def bolts(name, R, y, n, rb, h, phase=0.0, axis_M=None, mat=STEEL):
    """A bolt circle about the y axis (or about axis_M's y)."""
    tone = rnd.random()
    for i in range(n):
        a = phase + 2 * pi * i / n
        bm = lathe([(rb, 0), (rb, h)], 6)
        M = T(R * cos(a), y, R * sin(a)) @ RY(-a)
        put(name, bm, mat, (axis_M @ M) if axis_M is not None else M, tone)

def truss(name, p0, p1, w, bays, chord=14.0, web=9.0, mat=BLACK):
    """A box truss from p0 to p1, w square: four chords, posts and diagonals on every face."""
    p0, p1 = Vector(p0), Vector(p1); ax = (p1 - p0); L = ax.length; ax.normalize()
    side = ax.cross(Vector((0, 1, 0)) if abs(ax.y) < .99 else Vector((1, 0, 0))).normalized(); upv = side.cross(ax).normalized(); tone = rnd.random()
    c = [(sx * w / 2, sy * w / 2) for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
    P = lambda k, t: p0 + ax * (L * t) + side * c[k][0] + upv * c[k][1]
    for k in range(4): put(name, beam(P(k, 0), P(k, 1), chord, grid=GRID * 2), mat, None, tone)
    for b in range(bays + 1):
        t = b / bays
        for k in range(4): put(name, beam(P(k, t), P((k + 1) % 4, t), web), mat, None, tone)
        if b < bays:
            t2 = (b + 1) / bays
            for k in range(4):
                a, bb = (k, (k + 1) % 4) if b % 2 == 0 else ((k + 1) % 4, k)
                put(name, beam(P(a, t), P(bb, t2), web), mat, None, tone)

def rrect(x0, x1, z0, z1, c):
    """A rectangle with cut corners, counter-clockwise in (x, z)."""
    return [(x0 + c, z0), (x1 - c, z0), (x1, z0 + c), (x1, z1 - c), (x1 - c, z1), (x0 + c, z1), (x0, z1 - c), (x0, z0 + c)]

# ================================================================ BASE AND PIER
def build_base():
    S = 'static'
    # two tiers with cut corners, a shadow gap between them
    put(S, prism(rrect(-1250, 1750, -1020, 1020, 130), 0, 106, 'y', bev=10), GRAPHITE)
    put(S, prism(rrect(-1090, 1640, -880, 880, 100), 96, 118, 'y'), BLACK)                       # the gap (set back, dark)
    put(S, prism(rrect(-1060, 1610, -850, 850, 90), 118, Y_DECK, 'y', bev=9), GRAPHITE)
    put(S, prism(rrect(-1094, 1644, -884, 884, 102), 106, 112, 'y', grid=0), LINE)                 # a line of light in the gap, all the way round
    # buttress fins along the lower tier: the rhythm that gives the plinth its size
    for i in range(19):
        x = -1090 + i * 150.0
        for sz in (-1, 1):
            put(S, box(x - 16, x + 16, 0, 96, sz * 1020, sz * 1056, bev=3, grid=0), GRAPHITE)
    for i in range(12):
        z = -830 + i * 151.0
        put(S, box(1750, 1786, 0, 96, z - 16, z + 16, bev=3, grid=0), GRAPHITE)
    # the north stair: a flight as wide as a city block
    steps = 9; poly = [(-1020, 106)]
    for k in range(steps):
        z = -1020 + 30 + k * 15.5; y = 106 + (k + 1) * (Y_DECK - 106) / steps
        poly += [(z, 106 + k * (Y_DECK - 106) / steps), (z, y)]
    poly += [(-850, Y_DECK), (-850, 106)]
    put(S, prism(poly, -420, 300, 'x', grid=GRID), GRAPHITE)
    for x in (-452, 332):
        put(S, box(x - 32, x, 106, Y_DECK + 14, -1020 + 20, -850, bev=4), GRAPHITE)               # cheek walls
    # plant on the deck. North-east: chiller with a louvred face. South-east: the high-voltage tank
    put(S, box(1040, 1500, Y_DECK, Y_DECK + 170, -800, -480, bev=10), GRAPHITE)
    for k in range(14):
        put(S, box(1070 + k * 30, 1084 + k * 30, Y_DECK + 24, Y_DECK + 150, -812, -800, grid=0), BLACK)
    put(S, box(1120, 1420, Y_DECK + 170, Y_DECK + 196, -760, -520, bev=5), ALLOY)
    P = Prof(Y_DECK); P.flange(210, 26); P.out(190); P.up(96); P.fins(182, 196, 6, 13, 6); P.up(30); P.to(150, P.y + 36); P.out(60); P.up(30)
    P.out(34, CERAMIC)
    for _ in range(7): P.out(52, CERAMIC); P.up(7, CERAMIC); P.out(34, CERAMIC); P.up(9, CERAMIC)
    P.out(22, STEEL); P.up(24, STEEL); P.dome(20, 6, STEEL)
    put(S, P.bm(64), None, T(1180, 0, 690))
    bolts(S, 198, Y_DECK + 26, 24, 7, 9, axis_M=T(1180, 0, 690))
    for dx in (240, 420):   # two roughing pumps beside it
        Q = Prof(0); Q.flange(70, 12); Q.out(62); Q.up(200); Q.fins(56, 66, 5, 12, 5); Q.up(20); Q.dome(26, 6)
        put(S, Q.bm(40), None, M_axis((1180 + dx, Y_DECK + 70, 560), (0, 0, 1)) @ T(0, -150, 0))
        put(S, box(1180 + dx - 80, 1180 + dx + 80, Y_DECK, Y_DECK + 20, 420, 700, bev=3, grid=0), BLACK)
    # the pier: two girders on trestles, the rails, the lead screw that draws the carriage
    for sz in (-1, 1):
        put(S, box(-2500, -1040, 122, Y_DECK, sz * 420 - 58, sz * 420 + 58, bev=6), GRAPHITE)
        put(S, box(-2470, 470, Y_DECK, Y_RAIL, sz * 420 - 15, sz * 420 + 15, bev=3, grid=GRID), STEEL)   # rail
        put(S, box(-2470, -1060, Y_DECK + 1, Y_DECK + 5, sz * 420 + 26 * sz - 4, sz * 420 + 26 * sz + 4, grid=0), LINE)  # a line of light along each rail
        put(S, box(-2520, -2470, 122, Y_DECK + 46, sz * 420 - 62, sz * 420 + 62, bev=7, grid=0), BLACK)  # buffer stop
    for x in (-2400, -2060, -1720, -1380):
        for sz in (-1, 1):
            z = sz * 420
            rings = [[(x - 74, 0, z - 80), (x + 74, 0, z - 80), (x + 74, 0, z + 80), (x - 74, 0, z + 80)],
                     [(x - 40, 122, z - 52), (x + 40, 122, z - 52), (x + 40, 122, z + 52), (x - 40, 122, z + 52)]]
            put(S, loft(rings), GRAPHITE)
            put(S, box(x - 96, x + 96, 0, 16, z - 104, z + 104, bev=4, grid=0), GRAPHITE)
        put(S, box(x - 24, x + 24, 138, 186, -362, 362, bev=5), GRAPHITE)
        put(S, beam((x, 20, -380), (x, 132, 380), 16), BLACK); put(S, beam((x, 132, -380), (x, 20, 380), 16), BLACK)
    put(S, tube([(-2440, 168, 0), (-1050, 168, 0)], 17, 14), STEEL)
    for x in (-2440, -2060, -1720, -1380, -1070):
        put(S, box(x - 26, x + 26, 138, 196, -44, 44, bev=5, grid=0), BLACK)                       # screw bearings
    put(S, box(-2460, -1050, 126, 136, 470, 560, bev=3), BLACK)                                    # cable tray
    for k in range(46):
        put(S, box(-2440 + k * 30, -2418 + k * 30, 136, 150, 486, 544, grid=0), BLACK)             # energy chain

# ================================================================ SPECIMEN CHAMBER
def wall(y0, y1, a0, a1, r_in=CH_R - CH_W, r_out=CH_R, segs=None, mat=ALLOY):
    segs = segs or max(2, int(abs(a1 - a0) / 3.75))
    prof = [(r_in, y0), (r_out, y0)]
    n = max(1, int(math.ceil((y1 - y0) / GRID)))
    prof += [(r_out, y0 + (y1 - y0) * i / n) for i in range(1, n + 1)]
    prof += [(r_in, y1)] + [(r_in, y1 - (y1 - y0) * i / n) for i in range(1, n)]
    if abs(a1 - a0) >= 359.99: return lathe(prof, segs, [mat] * len(prof), closed=True)
    return lathe(prof, segs, [mat] * len(prof), closed=True, a0=a0, a1=a1)

def build_chamber():
    S = 'static'; G = GATE_A; W = WIN_A
    put(S, wall(Y_DECK, CH_Y1, 180 + G, 270 - W), ALLOY)                 # north-west
    put(S, wall(Y_DECK, CH_Y1, 270 + W, 360 + 90 - W), ALLOY)            # north-east round to the south viewport
    put(S, wall(Y_DECK, CH_Y1, 90 + W, 180 - G), ALLOY)                  # south-west
    put(S, wall(566, CH_Y1, 180 - G, 180 + G), ALLOY)                    # over the gate
    for c in (270, 90):
        put(S, wall(Y_DECK, 330, c - W, c + W), ALLOY); put(S, wall(620, CH_Y1, c - W, c + W), ALLOY)
        # viewport: a proud frame, mullions, glass set back in the wall
        put(S, wall(306, 330, c - W - 2, c + W + 2, CH_R - 6, CH_R + 46), STEEL); put(S, wall(620, 644, c - W - 2, c + W + 2, CH_R - 6, CH_R + 46), STEEL)
        for a0 in (c - W - 2, c + W):
            put(S, wall(306, 644, a0, a0 + 2, CH_R - 6, CH_R + 46, segs=1), STEEL)
        for k in (-1, 0, 1):
            put(S, wall(330, 620, c + k * W / 2 - .55, c + k * W / 2 + .55, CH_R - 60, CH_R + 20, segs=1), BLACK)
        put('glass', wall(330, 620, c - W, c + W, CH_R - 52, CH_R - 44), GLASS)
        for k in range(15):
            a = math.radians(c - W + 2 * W * k / 14)
            for y in (318, 632):
                put(S, lathe([(6, 0), (6, 7), (4, 9)], 6), STEEL, M_axis((cos(a) * (CH_R + 46), y, sin(a) * (CH_R + 46)), (cos(a), 0, sin(a))))
    # base ring, belt, cornice
    for y0, y1, dr in ((Y_DECK, 236, 34), (486, 506, 22), (770, CH_Y1, 30)):
        for a0, a1 in ((180 + G + 3, 270 - W - 3), (270 + W + 3, 450 - W - 3), (90 + W + 3, 180 - G - 3)):
            put(S, wall(y0, y1, a0, a1, CH_R - 4, CH_R + dr), ALLOY)
    # ribs: this is a pressure vessel
    for a in [304, 312, 338, 353, 367, 389, 409, 418, 120, 137, 221.5, 240.5]:
        put(S, wall(236, 770, a - .8, a + .8, CH_R - 4, CH_R + 26, segs=1), ALLOY)
    # gate guides and the lintel housing the gate rises into
    for s in (-1, 1):
        a = 180 + s * (G + 2.2)
        put(S, wall(Y_DECK, 960, a - 2.2, a + 2.2, CH_R - 10, CH_R + 84, segs=2), GRAPHITE)
        put(S, wall(Y_DECK + 20, 940, a - s * 2.0 - .35, a - s * 2.0 + .35, CH_R + 84, CH_R + 90, segs=1), LINE)
    put(S, wall(930, 960, 180 - G - 4.4, 180 + G + 4.4, CH_R - 10, CH_R + 84), GRAPHITE)
    put(S, wall(566, 590, 180 - G, 180 + G, CH_R - 4, CH_R + 40), STEEL)
    # lid, with its bolt circle
    P = Prof(CH_Y1); P.out(CH_R + 30); P.flange(CH_R + 62, 50, ALLOY, 8); P.out(720)
    put(S, P.bm(128)); bolts(S, CH_R + 30, CH_Y1 + 50, 64, 11, 12)
    # floor inside (the deck shows through the gate otherwise) and a line of light where wall meets lid
    put(S, lathe([(0, Y_DECK + .5), (CH_R - CH_W, Y_DECK + .5), (CH_R - CH_W, Y_DECK + 2)], 96), BLACK)
    put(S, wall(772, 780, 0, 360, CH_R - CH_W - 10, CH_R - CH_W, segs=96), LINE)
    put(S, lathe([(0, CH_Y1 - .5), (CH_R - CH_W, CH_Y1 - .5)], 96), BLACK)
    # the pole piece: the objective's nose comes down through the lid to just above the slide
    P = Prof(CH_Y1); P.out(430, BLACK); P.up(-40, BLACK); P.to(300, 700, ALLOY); P.to(150, 632, ALLOY); P.to(120, 624, STEEL); P.out(60, STEEL); P.to(40, 630, BLACK)
    pts = P.pts[::-1]; put(S, lathe(pts, 96, P.mats[::-1]))
    put(S, wall(626, 634, 0, 360, 170, 300, segs=64), BLACK)                # backscatter detector ring under it
    put(S, wall(630, 636, 0, 360, 296, 304, segs=64), LINE)
    # ports and what hangs on them. North-west: the secondary electron detector, angled down at the specimen
    def port(a, y, r=70, L=60):
        d = ang(a); M = M_axis(d * (CH_R - 10), d) @ T(0, 0, 0); M = T(0, y, 0) @ M
        Q = Prof(0); Q.out(r); Q.up(L - 16); Q.flange(r + 22, 16, STEEL, 3); Q.out(r * .5, BLACK)
        put(S, Q.bm(32), None, M); bolts(S, r + 12, L, 10, 4, 5, axis_M=M)
        return d
    d = port(231, 600, 78, 70)
    o = d * (CH_R + 60) + Vector((0, 600, 0)); tip = o + (d + Vector((0, .55, 0))).normalized() * 330
    Q = Prof(0); Q.out(56); Q.up(60); Q.fins(50, 62, 6, 14, 6); Q.up(120); Q.to(40, Q.y + 30); Q.up(30, BLACK)
    put(S, Q.bm(32), None, M_axis(o, tip - o))
    put(S, tube(bezier(tip, tip + (tip - o).normalized() * 160, tip + Vector((0, 260, 0)) - d * 200, d * (CH_R - 20) + Vector((0, 800, 0)), 14), 13, 8), BLACK)
    for a, y in ((320, 420), (345, 640), (40, 420), (128, 640), (160, 420)): port(a, y, 58, 44)
    # north-east: the X-ray detector with its dewar
    d = port(330, 610, 70, 60); o = d * (CH_R + 50) + Vector((0, 610, 0)); top = o + (d * .8 + Vector((0, .6, 0))).normalized() * 250
    put(S, tube([o, top], 44, 20), ALLOY)
    Q = Prof(0); Q.out(96); Q.flange(104, 14); Q.out(96); Q.up(260); Q.flange(104, 14); Q.out(80); Q.dome(40, 6)
    put(S, Q.bm(40), None, M_axis(top - Vector((0, 40, 0)), (0, 1, 0)))
    # east of north: a turbomolecular pump on an elbow
    d = ang(18); o = d * (CH_R + 150) + Vector((0, 250, 0))
    Q = Prof(0); Q.flange(108, 14); Q.out(96); Q.up(60); Q.fins(88, 102, 9, 14, 6); Q.up(70); Q.flange(112, 18)
    put(S, Q.bm(40), None, T(o.x, o.y, o.z)); bolts(S, 100, 0, 16, 5, 6, axis_M=T(o.x, o.y + 290, o.z))
    put(S, tube(bezier(o + Vector((0, 290, 0)), o + Vector((0, 400, 0)), d * (CH_R + 40) + Vector((0, 420, 0)), d * (CH_R - 20) + Vector((0, 420, 0)), 10), 60, 16), ALLOY)

    # the gate: a curved plate that rises in its guides
    put('gate', wall(Y_RAIL + 4, 580, 180 - G + .3, 180 + G - .3, CH_R + 6, CH_R + 44), ALLOY)
    for y in (300, 400, 500):
        put('gate', wall(y - 9, y + 9, 180 - G + .3, 180 + G - .3, CH_R + 44, CH_R + 62), ALLOY)
    put('gate', wall(Y_RAIL + 4, Y_RAIL + 12, 180 - G + .3, 180 + G - .3, CH_R + 44, CH_R + 50), LINE)

# ================================================================ THE COLUMN
COLLARS = []   # (y, r) where the limb's brackets take hold
DRIVES = []    # (y, r) aperture sections
def build_column():
    S = 'static'
    P = Prof(CH_Y1 + 50, 0)
    # objective lens: the widest drum, sitting on the lid
    P.flange(724, 36); P.out(690); P.up(46); P.groove(10, 8); P.up(110); P.fins(664, 700, 8, 17, 6); P.up(50); P.groove(10, 8); P.up(44)
    P.to(610, P.y + 70); P.flange(650, 30); flanges = [(650, P.y)]; walks = []
    def lens(r, h, nf):
        P.out(r - 20); P.flange(r + 36, 28); flanges.append((r + 36, P.y)); P.out(r); h1 = (h - 56 - nf * 16 - 46 - 14) * .5
        P.up(h1 * .55); P.groove(9, 7); P.up(h1 * .45); P.fins(r - 24, r + 8, nf, 16, 6); P.out(r); P.up(h1 * .6); P.groove(9, 7); P.up(h1 * .4)
        P.to(r - 40, P.y + 46); P.flange(r - 4, 28); flanges.append((r - 4, P.y))
    def spacer(r, h, coil=False):
        P.out(r)
        if coil: P.up(h * .06); P.fins(r - 16, r - 2, int(h * .36 / 9), 9, 5, COIL); P.out(r); P.up(h * .58 - 3)
        else: P.up(h * .3); P.out(r + 12); P.up(h * .14); P.out(r); P.up(h * .56)
    y0 = P.y; spacer(330, 260, True); COLLARS.append((y0 + 260 * .74, 332, 0)); coil_y = y0 + 260 * .24
    lens(470, 400, 6); walks.append((P.y, 466))
    y0 = P.y; spacer(270, 170); DRIVES.append((y0 + 170 * .37, 282))
    lens(430, 360, 5)
    y0 = P.y; spacer(290, 200); COLLARS.append((y0 + 200 * .72, 292, 1)); pump_y = y0 + 200 * .37
    lens(410, 360, 5); walks.append((P.y, 406))
    y0 = P.y; spacer(250, 170); DRIVES.append((y0 + 170 * .37, 262))
    lens(380, 320, 4)
    y0 = P.y; spacer(240, 180); COLLARS.append((y0 + 180 * .7, 242, 2))
    # accelerator: a stack of ceramic insulators with grading rings between them
    P.out(300); P.flange(350, 26); flanges.append((350, P.y)); P.out(240, BLACK)
    for i in range(14):
        r = 336 - i * 4.0
        P.up(8, BLACK); P.to(r, P.y + 6, CERAMIC); P.up(6, CERAMIC); P.to(r - 34, P.y + 8, CERAMIC); P.out(240, BLACK)
    P.up(8, BLACK); P.out(300); P.flange(346, 24); flanges.append((346, P.y))
    # the gun, under a spun dome; the high-voltage terminal on top
    P.out(340); P.up(40); P.groove(9, 7); P.up(130); P.dome(140, 12)
    top = P.y
    put(S, P.bm(96))
    for y, r in walks:   # inspection galleries
        put(S, wall(y, y + 5, 0, 360, r - 20, r + 74, segs=64), BLACK); put(S, wall(y + 5, y + 15, 0, 360, r + 70, r + 74, segs=64), BLACK)
    for r, y in flanges: bolts(S, r - 16, y, max(20, int(r / 15)), 8, 9)
    Q = Prof(top - 14); Q.out(70, BLACK); Q.up(34, BLACK); Q.out(52, CERAMIC)
    for _ in range(6): Q.out(72, CERAMIC); Q.up(7, CERAMIC); Q.out(52, CERAMIC); Q.up(8, CERAMIC)
    Q.out(44, STEEL); Q.up(26, STEEL)
    put(S, Q.bm(40)); hv = Q.y
    # connector boxes round the scan coils, with their leads
    y = coil_y - 23
    for k in range(8):
        a = 22.5 + k * 45
        if 150 < a < 210 or a < 40 or a > 330: continue
        d = ang(a); M = T(0, y, 0) @ M_axis(d * 330, d)
        put(S, box(-30, 30, 0, 46, -22, 22, bev=4, grid=0), BLACK, M)
        put(S, tube(bezier(d * 376 + Vector((0, y, 0)), d * 470 + Vector((0, y, 0)), d * 520 + Vector((0, y - 80, 0)), d * 690 + Vector((0, y - 150, 0)), 8), 7, 6), BLACK)
    # aperture drives: a rod through the wall, a micrometer barrel, a knurled thimble. On the camera's side
    for (y, r), a in zip(DRIVES, (252, 262)):
        d = ang(a); M = T(0, y, 0) @ M_axis(d * (r - 6), d)
        Q = Prof(0); Q.out(64, BLACK); Q.up(40, BLACK); Q.out(19, STEEL); Q.up(250, STEEL); Q.out(46, BLACK); Q.up(120, BLACK)
        Q.fins(50, 60, 6, 10, 6, STEEL); Q.out(34, STEEL); Q.up(20, STEEL)
        put(S, Q.bm(32), None, M)
        put(S, box(-70, 70, 0, 30, -52, 52, bev=5, grid=0), ALLOY, M)
    # an ion pump on a side arm, north-east
    (y, r) = (pump_y, 296); d = ang(318); o = d * 560 + Vector((0, y, 0))
    put(S, tube([d * (r - 6) + Vector((0, y, 0)), o], 44, 16), ALLOY)
    put(S, box(-110, 110, -130, 130, -100, 100, bev=10, grid=0), BLACK, T(o.x, o.y, o.z) @ M_axis((0, 0, 0), d) @ T(0, 100, 0))
    for s in (-1, 1): put(S, box(-124, 124, -96, 96, s * 100, s * 100 + s * 22, bev=4, grid=0), ALLOY, T(o.x, o.y, o.z) @ M_axis((0, 0, 0), d) @ T(0, 100, 0))
    # cooling water: two risers standing off the column on the limb's side, tied in at every flange
    for a, rr in ((28, 11), (334, 11)):
        d = ang(a); R = 760
        put(S, tube([d * R + Vector((0, CH_Y1 + 60, 0)), d * R + Vector((0, ARM_TOP - 220, 0))], rr, 8), STEEL)
        for r, y in flanges[1:-2:2]:
            put(S, beam(d * (r - 10) + Vector((0, y - 12, 0)), d * (R + 8) + Vector((0, y - 12, 0)), 10), BLACK)
    return top, hv

# ================================================================ THE LIMB
def arm_x(y):
    """Front (toward the column) and back of the limb at height y."""
    def pl(pts):
        for (y0, x0), (y1, x1) in zip(pts, pts[1:]):
            if y <= y1: return x0 + (x1 - x0) * max(0.0, (y - y0)) / (y1 - y0)
        return pts[-1][1]
    front = pl([(Y_DECK, 990), (930, 990), (1330, 790), (ARM_TOP - 360, 730), (ARM_TOP, 640)])
    back = pl([(Y_DECK, 1660), (1000, 1660), (2500, 1570), (ARM_TOP - 320, 1340), (ARM_TOP, 1010)])
    return front, back

def build_arm(top, hv):
    S = 'static'; ZW = WHEEL[2]
    joints = [640, 1120, 1600, 2080, 2560, 3040, 3520]
    ys = sorted(set([Y_DECK, 930, 1000, 1330, 2500, ARM_TOP - 360, ARM_TOP - 320, ARM_TOP] + [y for y in (Y_DECK + k * 78.5 for k in range(60)) if y < ARM_TOP]))
    def ring(y, inset=0.0):
        f, b = arm_x(y); f += inset; b -= inset; zw = ZW - inset; pts = []
        n = 8
        xs = [f + (b - f) * i / n for i in range(n + 1)]
        ch = [(.26, .34), (.62, .70)]                                   # two channels down each flank
        def flank(z, xs):
            out = []
            for x in xs:
                t = (x - f) / (b - f); dz = 0
                for c0, c1 in ch:
                    if c0 < t < c1: dz = 22
                out.append((x, y, z - math.copysign(dz, z)))
            return out
        fine = sorted(set(xs + [f + (b - f) * t for c in ch for t in (c[0] - .004, c[0] + .004, c[1] - .004, c[1] + .004)]))
        pts += flank(-zw, fine)
        nz = 9; pts += [(b, y, -zw + 2 * zw * i / nz) for i in range(1, nz)]
        pts += flank(zw, fine[::-1])
        pts += [(f, y, zw - 2 * zw * i / nz) for i in range(1, nz)]
        return pts
    rings = []
    for y in ys:
        near = [j for j in joints if abs(y - j) < 6]
        if near: continue
        rings.append((y, ring(y)))
    for j in joints:   # a reveal at every lift: the limb is cast in storeys
        rings += [(j - 5, ring(j - 5)), (j - 4.99, ring(j - 5, 12)), (j + 4.99, ring(j + 5, 12)), (j + 5, ring(j + 5))]
    rings.sort(key=lambda t: t[0])
    put(S, loft([r for _, r in rings]), GRAPHITE, tone=.5)
    # cap block and a parapet
    f, b = arm_x(ARM_TOP)
    put(S, box(f - 14, b + 14, ARM_TOP, ARM_TOP + 32, -ZW - 14, ZW + 14, bev=6), GRAPHITE)
    put(S, box(f + 60, b - 60, ARM_TOP + 32, ARM_TOP + 80, -ZW + 80, ZW - 80, bev=8), BLACK)
    # brackets: a box beam with gussets, a split collar round the column
    for y, r, k in COLLARS:
        f, _ = arm_x(y)
        put(S, wall(y - 52, y + 52, 0, 360, r + 2, r + 96, segs=64), GRAPHITE)
        put(S, wall(y - 8, y + 8, 0, 360, r + 96, r + 104, segs=64), LINE)
        for s in (-1, 1):
            put(S, box(-(r + 150), -(r + 60), y - 40, y + 40, s * 16, s * 62, bev=5, grid=0), GRAPHITE)        # clamp ears, west
            put(S, lathe([(10, 0), (10, 12)], 6), STEEL, M_axis((-(r + 105), y, s * 62), (0, 0, s)))
        put(S, box(r + 70, f + 40, y - 74, y + 74, -150, 150, bev=9), GRAPHITE)
        for s in (-1, 1):
            put(S, prism([(r + 150, y + s * 74), (f + 10, y + s * 74), (f + 10, y + s * 300)], -40, 40, 'z', grid=0), GRAPHITE)
    # service risers on the north flank: pipes in a rack, clamped at every storey
    for i, (dx, rr) in enumerate(((0, 20), (56, 14), (98, 14), (150, 24), (206, 10))):
        pts = []
        for y in (Y_DECK, 930, 1330, 2500, ARM_TOP - 360, ARM_TOP - 40):
            f, b = arm_x(y); pts.append((f + (b - f) * .78 + dx - 140, y, -ZW - 34))
        put(S, tube(pts, rr, 8), STEEL if i % 2 else BLACK)
    for j in joints:
        f, b = arm_x(j); x = f + (b - f) * .78
        put(S, box(x - 180, x + 100, j + 30, j + 44, -ZW - 64, -ZW, bev=2, grid=0), BLACK)
    # the high-voltage cable: off the terminal, over in one arc, down into the head of the limb
    f, b = arm_x(ARM_TOP)
    p0 = Vector((0, hv, 0)); p3 = Vector(((f + b) / 2, ARM_TOP + 80, 0))
    put(S, tube(bezier(p0, p0 + Vector((0, 320, 0)), p3 + Vector((-60, 1100, 0)), p3, 30), 34, 12), BLACK)
    put(S, lathe([(48, 0), (48, 40), (40, 46)], 20), STEEL, T(p3.x, p3.y, p3.z))
    # focus: coarse and fine wheels on both flanks, the way a microscope has them. They turn when the stage rises
    for name, s in (('wheelN', -1), ('wheelS', 1)):
        x, y = WHEEL[0], WHEEL[1]; z0 = s * ZW
        M = T(x, y, z0) @ RX(s * pi / 2)                     # local +y = out of the flank
        Q = Prof(0); Q.out(210); Q.up(26); Q.to(180, 40)
        put(S, Q.bm(64), GRAPHITE, M)
        teeth = 96; star = []
        for i in range(teeth * 2):
            a = 2 * pi * i / (teeth * 2); rr = 300 if i % 2 else 289; star.append((rr * cos(a), rr * sin(a)))
        put(name, prism(star, 40, 150, 'y', grid=0), ALLOY, M)
        Q = Prof(150); Q.out(270, ALLOY); Q.to(250, 162, ALLOY); Q.out(170, BLACK); Q.to(160, 150, BLACK); Q.out(120, ALLOY)
        put(name, Q.bm(64), None, M)
        star = []
        for i in range(120):
            a = 2 * pi * i / 120; rr = 150 if i % 2 else 143; star.append((rr * cos(a), rr * sin(a)))
        put(name, prism(star, 150, 250, 'y', grid=0), STEEL, M)
        Q = Prof(250); Q.out(132, STEEL); Q.to(120, 258, STEEL); Q.out(40, BLACK); Q.up(-6, BLACK)
        put(name, Q.bm(48), None, M)
        put(name, box(-6, 6, 163, 166, 180, 262, grid=0), LINE, M)       # index mark on the coarse wheel

# ================================================================ CARRIAGE, STAGE, CRADLE
def build_stage():
    C = 'carriage'
    for sx in (-1, 1):
        for sz in (-1, 1):
            put(C, box(sx * 330 - 80, sx * 330 + 80, Y_RAIL + 2, 276, sz * 420 - 52, sz * 420 + 52, bev=7, grid=0), BLACK)
            for dx in (-44, 44):
                put(C, lathe([(27, -20), (27, 20)], 20), STEEL, M_axis((sx * 330 + dx, Y_RAIL + 27, sz * 420), (0, 0, 1)))
    for sz in (-1, 1): put(C, box(-460, 460, 252, 290, sz * 420 - 48, sz * 420 + 48, bev=6), GRAPHITE)
    for x in (-420, -140, 140, 420): put(C, box(x - 30, x + 30, 246, 286, -380, 380, bev=5), GRAPHITE)
    put(C, box(-470, 470, 286, Y_CAR, -492, 492, bev=5), ALLOY)
    put(C, box(-470, -462, 290, 296, -492, 492, grid=0), LINE, T(-.5, 0, 0))
    # two crossed slides, with their micrometer drives
    put(C, box(-420, 420, Y_CAR, 326, -420, 420, bev=5), ALLOY); put(C, box(-400, 400, 330, 352, -396, 396, bev=5), ALLOY)
    for sz in (-1, 1): put(C, box(-420, 420, 322, 334, sz * 300 - 30, sz * 300 + 30, bev=2, grid=0), STEEL)
    for M in (M_axis((-420, 313, 250), (-1, 0, 0)), M_axis((240, 341, -396), (0, 0, -1))):
        Q = Prof(0); Q.out(30, BLACK); Q.up(24, BLACK); Q.out(11, STEEL); Q.up(40, STEEL); Q.out(22, BLACK); Q.up(70, BLACK); Q.fins(24, 30, 4, 8, 5, STEEL)
        put(C, Q.bm(24), None, M)
    # four screw jacks
    for sx in (-1, 1):
        for sz in (-1, 1):
            Q = Prof(352); Q.out(46, BLACK); Q.up(16, BLACK); Q.out(20, STEEL); Q.up(LIFT + 44, STEEL)
            put(C, Q.bm(24), None, T(sx * 340, 0, sz * 250))
    S = 'stage'
    put(S, box(-400, 400, Y_STAGE - 26, Y_STAGE, -440, 400, bev=6), ALLOY)
    for sx in (-1, 1):
        for sz in (-1, 1):
            Q = Prof(Y_STAGE - 46); Q.out(44, STEEL); Q.up(20, STEEL)
            put(S, Q.bm(24), None, T(sx * 340, 0, sz * 250))
    put(S, wall(Y_STAGE, Y_STAGE + 3, 0, 360, 296, 304, segs=64, mat=BLACK), BLACK)
    for sx in (-1, 1):   # trunnion pedestals
        put(S, prism([(PIV_Z - 62, Y_STAGE - 26), (PIV_Z + 62, Y_STAGE - 26), (PIV_Z + 44, PIV_Y + 30), (PIV_Z - 44, PIV_Y + 30)], sx * 400 - 24, sx * 400 + 24, 'x', bev=5, grid=0), GRAPHITE)
        put(S, lathe([(44, -6), (44, 6)], 24), STEEL, M_axis((sx * 426, PIV_Y, PIV_Z), (sx, 0, 0)))
    # the tilt drive: a worm on the stage under the cradle's sector
    put(S, tube([(-376, Y_STAGE + 16, PIV_Z + 110), (-300, Y_STAGE + 16, PIV_Z + 110)], 15, 12), STEEL)

    # the cradle, modelled upright. The slide stands in x ±340, from sy0 up, with its mid-plane at sz
    R = 'cradle'; sy0 = PIV_Y + SLIDE_UP; sz = PIV_Z + SLIDE_OFF; h = SLIDE; t = 24.0
    put(R, tube([(-440, PIV_Y, PIV_Z), (440, PIV_Y, PIV_Z)], 20, 16), STEEL)
    put(R, box(-384, 384, sy0 - 22, sy0, sz - t - 16, sz + t + 16, bev=4), ALLOY)                    # floor of the channel
    put(R, box(-384, 384, sy0, sy0 + 34, sz - t - 16, sz - t - 3, bev=3, grid=0), ALLOY)             # north lip (low: the specimen must show)
    put(R, box(-384, 384, sy0, sy0 + 50, sz + t + 3, sz + t + 16, bev=3, grid=0), ALLOY)
    put(R, box(344, 384, sy0, sy0 + 110, sz - t - 16, sz + t + 16, bev=4, grid=0), ALLOY)            # east stop
    put(R, box(341.5, 344.5, sy0 + 6, sy0 + 100, sz - t, sz + t, grid=0), BLACK)                     # its pad
    for sx in (-1, 1):   # back frame (under the slide once it lies flat)
        put(R, box(sx * 344, sx * 384, sy0 + 50, sy0 + h + 30, sz + t + 3, sz + t + 40, bev=4), ALLOY)
        put(R, box(sx * 384, sx * 384 + sx * 6, sy0 + 60, sy0 + h, sz + t + 16, sz + t + 22, grid=0), LINE)
        # sector plate for the tilt drive
        seg = [(PIV_Z, PIV_Y)] + [(PIV_Z + 140 * cos(a), PIV_Y + 140 * sin(a)) for a in [math.radians(-4 + 98 * i / 12) for i in range(13)]]
        put(R, prism(seg, sx * 392 - 7, sx * 392 + 7, 'x', grid=0), STEEL)
    put(R, box(-344, 344, sy0 + h - 10, sy0 + h + 30, sz + t + 3, sz + t + 40, bev=4), ALLOY)
    put(R, box(-344, 344, sy0 + h * .5 - 20, sy0 + h * .5 + 20, sz + t + 8, sz + t + 36, bev=4), ALLOY)
    for sx in (-1, 1):
        put(R, beam((sx * 344, sy0 + 50, sz + t + 22), (0, sy0 + h * .5 - 20, sz + t + 22), 22, 18), ALLOY)
        put(R, beam((sx * 344, sy0 + h - 10, sz + t + 22), (0, sy0 + h * .5 + 20, sz + t + 22), 22, 18), ALLOY)
    # latch: the bar that comes down on the slide's top edge. Modelled closed
    L = 'latch'
    put(L, box(-384, 384, sy0 + h, sy0 + h + 34, sz - t - 16, sz + t + 16, bev=4), ALLOY)
    put(L, box(-384, 384, sy0 + h - 26, sy0 + h, sz - t - 16, sz - t - 3, bev=3, grid=0), ALLOY)
    put(L, box(-384, 384, sy0 + h - 1.5, sy0 + h + 1.5, sz - t, sz + t, grid=0), BLACK)
    for sx in (-1, 1): put(L, box(sx * 300 - 20, sx * 300 + 20, sy0 + h + 34, sy0 + h + 50, sz - 14, sz + 14, bev=3, grid=0), STEEL)
    # clip: closes the west end once the slide is home. Modelled closed
    K = 'clip'
    put(K, box(-384, -344, sy0, sy0 + 110, sz - t - 16, sz + t + 16, bev=4, grid=0), ALLOY)
    put(K, box(-344.5, -341.5, sy0 + 6, sy0 + 100, sz - t, sz + t, grid=0), BLACK)

# ================================================================ THE DISPLAY
def build_screen():
    S = 'static'
    M = Matrix((( SCR_R.x, SCR_U.x, SCR_N.x, SCR_C.x), (SCR_R.y, SCR_U.y, SCR_N.y, SCR_C.y), (SCR_R.z, SCR_U.z, SCR_N.z, SCR_C.z), (0, 0, 0, 1)))
    W, H = SCR_W / 2, SCR_H / 2; bz = 110.0   # bezel width
    # bezel: four bars, chamfered toward the glass and lapping 10 m over it
    G = SCR_GLASS
    put(S, prism([(-W - bz, -150), (-W - bz, 0), (-W, 0), (-W + 10, G), (-W + 10, -150)], -H - bz, H + bz, 'y'), BLACK, M)
    put(S, prism([(W + bz, 0), (W + bz, -150), (W - 10, -150), (W - 10, G), (W, 0)], -H - bz, H + bz, 'y'), BLACK, M)
    put(S, prism([(-150, H + bz), (0, H + bz), (0, H), (G, H - 10), (-150, H - 10)], -W - bz, W + bz, 'x'), BLACK, M)
    put(S, prism([(0, -H - bz), (-150, -H - bz), (-150, -H + 10), (G, -H + 10), (0, -H)], -W - bz, W + bz, 'x'), BLACK, M)
    put(S, box(-W - 4, W + 4, -H - 4, H + 4, SCR_GLASS - 30, SCR_GLASS - 8), BLACK, M)           # the panel's backing
    # body behind the panel, and a field of cooling fins on its back
    put(S, box(-W - 60, W + 60, -H - 60, H + 60, -260, -150, bev=10), GRAPHITE, M)
    for i in range(33):
        u = -W + 60 + i * (2 * W - 120) / 32
        put(S, box(u - 11, u + 11, -H + 40, H - 40, -330, -260, grid=GRID * 2), ALLOY, M, tone=.5)
    for v in (-H * .62, 0, H * .62):
        put(S, box(-W - 40, W + 40, v - 34, v + 34, -356, -256, bev=6), GRAPHITE, M)
    # apron under the lower edge: a sill with one line of light (the standby lamp)
    put(S, box(-W - bz, W + bz, -H - bz - 80, -H - bz, -150, 10, bev=8), GRAPHITE, M)
    put(S, box(-W * .5, W * .5, -H - bz - 46, -H - bz - 38, 10, 13, grid=0), LINE, M)
    for k in range(-6, 7):
        if k: put(S, box(k * 180 - 3, k * 180 + 3, -H - bz - 60, -H - bz - 20, 10, 12, grid=0), STEEL, M)
    # corner clamps
    for su in (-1, 1):
        for sv in (-1, 1):
            put(S, box(su * (W + bz) - 26, su * (W + bz) + 26, sv * (H + bz) - 90, sv * (H + bz) + 26, -170, 14, bev=6, grid=0), GRAPHITE, M)
    # two masts behind, raking props to the ground, bracing between
    gy = -SCR_C.y            # ground, in screen coordinates
    for su in (-1, 1):
        u = su * W * .58
        rings = [[(u - 150, gy, -420), (u + 150, gy, -420), (u + 150, gy, -660), (u - 150, gy, -660)],
                 [(u - 110, -H, -360), (u + 110, -H, -360), (u + 110, -H, -560), (u - 110, -H, -560)],
                 [(u - 80, H + 200, -356), (u + 80, H + 200, -356), (u + 80, H + 200, -480), (u - 80, H + 200, -480)]]
        dense = []
        for A, B in zip(rings, rings[1:]):
            n = max(1, int(abs(B[0][1] - A[0][1]) / GRID))
            for i in range(n): dense.append([tuple(Vector(a).lerp(Vector(b), i / n)) for a, b in zip(A, B)])
        dense.append(rings[-1])
        put(S, loft(dense), GRAPHITE, M)
        put(S, box(u - 210, u + 210, gy, gy + 30, -740, -340, bev=8), GRAPHITE, M)
        put(S, box(u - 130, u + 130, H + 200, H + 236, -520, -330, bev=8), GRAPHITE, M)
        truss(S, M @ Vector((u, H * .7, -500)), M @ Vector((u, gy + 30, -1500)), 120, 9, 20, 12, GRAPHITE)
        put(S, box(u - 150, u + 150, gy, gy + 44, -1620, -1380, bev=8), GRAPHITE, M)
        for v in (-H * .62, 0, H * .62):
            put(S, box(u - 70, u + 70, v - 30, v + 30, -372, -330, bev=4, grid=0), GRAPHITE, M)
    for v, v2 in ((gy + 200, gy + 520), (gy + 520, gy + 200), (-H * .2, H * .9), (H * .9, -H * .2)):
        put(S, beam(M @ Vector((-W * .58, v, -500)), M @ Vector((W * .58, v2, -500)), 26, grid=GRID * 2), BLACK)
    for v in (gy + 200, gy + 520, H * .9):
        put(S, beam(M @ Vector((-W * .58, v, -500)), M @ Vector((W * .58, v, -500)), 34, grid=GRID * 2), BLACK)
    # the trunk that joins it to the instrument: a lattice boom from the limb to the near edge of the display,
    # carrying the signal lines, with one pylon under its middle. It lands on the edge, not the back: the instrument
    # stands in front of the display, and a boom to the back would cross the picture when the camera faces it
    a = Vector((1300, 1700, WHEEL[2])); b = M @ Vector((-(W + bz) - 40, 380, -230)); mid = a.lerp(b, .52)
    put(S, box(-(W + bz) - 120, -(W + 50), 270, 490, -310, -150, bev=10, grid=0), GRAPHITE, M)
    put(S, box(1180, 1420, 1610, 1790, WHEEL[2] - 10, WHEEL[2] + 70, bev=10), GRAPHITE)
    truss(S, a + Vector((0, 0, 70)), b, 130, 22, 20, 11, BLACK)
    for dy, rr, mat in ((-30, 22, BLACK), (10, 15, STEEL), (36, 15, BLACK)):
        put(S, tube([a + Vector((0, dy, 70)), b + Vector((0, dy, 0))], rr, 8), mat)
    truss(S, Vector((mid.x, 0, mid.z)), Vector((mid.x, mid.y - 70, mid.z)), 150, 12, 22, 12, GRAPHITE)
    put(S, box(mid.x - 150, mid.x + 150, 0, 36, mid.z - 150, mid.z + 150, bev=8), GRAPHITE)
    put(S, box(mid.x - 110, mid.x + 110, mid.y - 76, mid.y - 60, mid.z - 110, mid.z + 110, bev=4, grid=0), GRAPHITE)
    # a duct along the ground as well, from the plinth to the display's foot
    c = Vector((300, 0, 1020)); d = M @ Vector((-W * .58, gy, -540)); d.y = 0
    put(S, beam(c + Vector((0, 22, 0)), d + Vector((0, 22, 0)), 90, 44, bev=5, grid=GRID * 2), GRAPHITE)
    put(S, beam(c + Vector((0, 45, 0)), d + Vector((0, 45, 0)), 8, 3), LINE)

# ---------------------------------------------------------------- to Blender
def to_object(part, mats):
    me = bpy.data.meshes.new(part.name)
    me.from_pydata([(x, -z, y) for x, y, z in part.v], [], part.f); me.update()
    for m in mats: me.materials.append(m)
    me.polygons.foreach_set('material_index', part.m)
    bm = bmesh.new(); bm.from_mesh(me)
    for f in bm.faces: f.smooth = True
    for e in bm.edges:
        e.smooth = not (len(e.link_faces) != 2 or e.calc_face_angle(0.0) > 0.52)
    bm.to_mesh(me); bm.free(); me.update()
    ob = bpy.data.objects.new(part.name, me); bpy.context.collection.objects.link(ob)
    return ob

def directions(n):
    out = np.empty((n, 3))
    for i in range(n):
        u, v = (i + .5) / n, (i * .6180339887498949) % 1.0
        r, ph = math.sqrt(u), 2 * pi * v
        out[i] = (r * cos(ph), r * sin(ph), math.sqrt(max(0.0, 1 - u)))
    return out

FAST = '--fast' in sys.argv
def bake(obs, occluders, tones, floor=0.0, rays=48, fine=240.0, broad=1500.0):
    if FAST: rays = 0
    verts, polys, base = [], [], 0
    for ob in occluders:
        me = ob.data; verts += [v.co[:] for v in me.vertices]; polys += [[i + base for i in p.vertices] for p in me.polygons]; base += len(me.vertices)
    s = 30000.0
    verts += [(-s, -s, floor), (s, -s, floor), (s, s, floor), (-s, s, floor)]; polys.append([base, base + 1, base + 2, base + 3])
    cast = BVHTree.FromPolygons(verts, polys, all_triangles=False, epsilon=0.0).ray_cast
    D = directions(rays)
    for ob in obs:
        me = ob.data; nl = len(me.loops)
        vi = np.empty(nl, dtype=np.int64); me.loops.foreach_get('vertex_index', vi)
        cn = np.empty(nl * 3); me.corner_normals.foreach_get('vector', cn); cn = cn.reshape(-1, 3)
        co = np.empty(len(me.vertices) * 3); me.vertices.foreach_get('co', co); co = co.reshape(-1, 3)
        col = np.ones((nl, 4), dtype=np.float32); cache = {}
        lp = np.empty(len(me.polygons), dtype=np.int64); me.polygons.foreach_get('loop_start', lp)
        lt = np.empty(len(me.polygons), dtype=np.int64); me.polygons.foreach_get('loop_total', lt)
        tone = np.repeat(np.asarray(tones[ob.name], dtype=np.float32), lt)
        for l in range(nl):
            n = cn[l]; key = (int(vi[l]), int(round(n[0] * 8)), int(round(n[1] * 8)), int(round(n[2] * 8)))
            got = cache.get(key)
            if got is None:
                ln = float(np.linalg.norm(n))
                if ln < 1e-9 or not rays: got = (1.0, 1.0)
                else:
                    nz = n / ln; a = (1.0, 0.0, 0.0) if abs(nz[0]) < .9 else (0.0, 1.0, 0.0)
                    tx = np.cross(a, nz); tx /= np.linalg.norm(tx); ty = np.cross(nz, tx)
                    p = co[vi[l]]; o = (p[0] + nz[0] * .6, p[1] + nz[1] * .6, p[2] + nz[2] * .6)
                    f = b = 0.0
                    for d in (D @ np.stack((tx, ty, nz))).tolist():
                        hit = cast(o, d, broad)
                        if hit[0] is not None:
                            dist = hit[3]; b += 1 - dist / broad
                            if dist < fine: f += 1 - dist / fine
                    got = (1 - f / rays, 1 - b / rays)
                cache[key] = got
            col[l, 0], col[l, 1] = got
        col[:, 2] = tone
        attr = me.color_attributes.new('ao', 'FLOAT_COLOR', 'CORNER')
        attr.data.foreach_set('color', col.ravel())
        me.color_attributes.active_color = attr; me.color_attributes.render_color_index = 0
        me.update()
        log(f'  ao {ob.name}: {len(cache)} samples, fine min {col[:, 0].min():.2f} mean {col[:, 0].mean():.2f}, broad mean {col[:, 1].mean():.2f}')

def preview(out, obs):
    """Quick clay stills (Workbench) to judge silhouette and proportion: --preview."""
    sc = bpy.context.scene; sc.render.engine = 'BLENDER_WORKBENCH'
    sh = sc.display.shading; sh.light = 'STUDIO'; sh.color_type = 'MATERIAL'; sh.show_cavity = True; sh.cavity_type = 'BOTH'; sh.show_shadows = True
    sh.curvature_ridge_factor = 1.2; sh.curvature_valley_factor = 1.6; sc.display.shadow_focus = .6
    cols = dict(graphite=(.07, .075, .08), alloy=(.42, .44, .45), steel=(.7, .72, .72), black=(.015, .015, .017), coil=(.45, .25, .12), line=(.4, 1, .75), glass=(.1, .2, .2), ceramic=(.8, .8, .76))
    for m in bpy.data.materials: m.diffuse_color = (*cols[m.name], 1)
    sc.render.resolution_x, sc.render.resolution_y = 1600, 900; sc.world = bpy.data.worlds.new('w'); sc.world.color = (.01, .012, .013)
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); sc.collection.objects.link(cam); sc.camera = cam; cam.data.clip_start = 5; cam.data.clip_end = 40000
    S = lambda x, y, z: Vector((x, -z, y))
    views = dict(wide=((-4700, 900, -4000), (-200, 2050, 700), 46), profile=((-600, 700, -6000), (300, 2250, 0), 46), dock=((-2900, 520, -1500), (-900, 900, 0), 40),
                 stage=((-1500, 700, -1300), (0, 520, 0), 32), screen=((-2100, 1100, -900), (-300, 1180, 2350), 50), back=((3600, 1500, 3200), (0, 1600, 600), 46), top=((-1800, 2600, -1900), (0, 300, 0), 40))
    for name, (eye, look, fov) in views.items():
        cam.location = S(*eye); d = S(*look) - S(*eye); cam.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler(); cam.data.angle_y = math.radians(fov); cam.data.sensor_fit = 'VERTICAL'
        sc.render.filepath = os.path.join(out, f'preview_{name}.png'); bpy.ops.render.render(write_still=True)

def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    out = os.path.abspath(next((a for a in argv if not a.startswith('--')), 'public/models'))
    bpy.ops.wm.read_factory_settings(use_empty=True)
    build_base(); build_chamber(); top, hv = build_column(); build_arm(top, hv); build_stage(); build_screen()
    mats = [bpy.data.materials.new(n) for n in MATS]
    obs = {name: to_object(p, mats) for name, p in PARTS.items()}
    tris = {n: sum(len(f) - 2 for f in p.f) for n, p in PARTS.items()}
    log('built', {n: t for n, t in tris.items()}, 'total', sum(tris.values()), f'{time.time() - T0:.1f}s')
    log('heaviest', sorted(COUNT.items(), key=lambda kv: -kv[1])[:16])
    log('top', round(top), 'hv', round(hv), 'collars', [(round(y), r) for y, r, _ in COLLARS])
    tones = {n: p.t for n, p in PARTS.items()}
    fixed = [obs[n] for n in ('static', 'glass')]
    family = [obs[n] for n in ('carriage', 'stage', 'cradle', 'latch', 'clip')]
    bake(fixed, [obs['static']], tones)
    bake(family, family, tones, floor=Y_DECK)          # as on the pier, under the open sky; the shader darkens it indoors
    bake([obs['gate']], [obs['gate'], obs['static']], tones)
    for n in ('wheelN', 'wheelS'): bake([obs[n]], [obs[n], obs['static']], tones)
    log(f'baked {time.time() - T0:.1f}s')
    os.makedirs(out, exist_ok=True)
    for o in obs.values(): o.select_set(True)
    bpy.context.view_layer.objects.active = obs['static']
    path = os.path.join(out, 'observer.glb')
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_yup=True, export_apply=True, export_normals=True,
                              export_texcoords=False, export_materials='EXPORT', export_animations=False, export_skins=False, export_morph=False,
                              export_cameras=False, export_lights=False, export_draco_mesh_compression_enable=False,
                              export_vertex_color='ACTIVE', export_all_vertex_colors=False)
    r3 = lambda v: [round(float(x), 3) for x in v]
    meta = dict(
        kinds=MATS, top=round(top, 1), hv=round(hv, 1),
        deck=Y_DECK, rail=Y_RAIL, stage=Y_STAGE, lift=LIFT, travel=TRAVEL,
        pivot=dict(y=PIV_Y, z=PIV_Z), slide=dict(size=SLIDE, off=SLIDE_OFF, up=SLIDE_UP),
        chamber=dict(r=CH_R, wall=CH_W, top=CH_Y1, gate=GATE_A, window=WIN_A, gateRise=GATE_RISE, pole=624.0),
        wheel=dict(x=WHEEL[0], y=WHEEL[1], z=WHEEL[2]),
        collars=[[round(y, 1), r] for y, r, _ in COLLARS], drives=[[round(y, 1), r] for y, r in DRIVES],
        screen=dict(c=r3(SCR_C), r=r3(SCR_R), u=r3(SCR_U), n=r3(SCR_N), w=SCR_W, h=SCR_H, glass=SCR_GLASS),
        tris=tris)
    with open(os.path.join(out, 'observer.json'), 'w') as f: json.dump(meta, f, indent=1)
    if '--preview' in sys.argv: preview(out, obs)
    log(f'wrote {path} ({os.path.getsize(path) / 1e6:.2f} MB), {sum(tris.values())} triangles, {time.time() - T0:.1f}s')

main()
