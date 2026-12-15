"""THE OBSERVER: the electron microscope the chosen slice is carried to, and its display.

Run:  /Applications/Blender.app/Contents/MacOS/Blender -b -P tools/blender/build_observer.py -- public/models
Writes observer.glb (meshes, normals, COLOR_0) and observer.json (pivots, travel, screen frame: the site reads
its numbers from there, so the model and the choreography cannot drift apart).

An off-axis load frame carries the suspended column. The transfer bridge, trunnions,
shrouds, focusing cartridge, backscatter collectors and projection wall share one datum.

Frame (metres): x east (+ = the limb, the back of the instrument), y up, z south. Origin: the column's axis on
the ground. The slide arrives from the west (−x), standing upright in a plane of constant z.

COLOR_0, per face corner: R fine occlusion (reach 240 m), G broad occlusion (reach 1500 m), B a tone per part
(so no two castings are exactly the same grey). No UVs, no textures: seams and wear are drawn by the shader.
The independent drives are exported in bind pose.
"""
import bpy, bmesh, sys, os, math, json, random, time
import numpy as np
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree

T0 = time.time()
def log(*a): print('[observer]', *a, flush=True)

MATS = ['graphite', 'alloy', 'steel', 'black', 'coil', 'line', 'glass', 'ceramic', 'service', 'oxide', 'stone']
GRAPHITE, ALLOY, STEEL, BLACK, COIL, LINE, GLASS, CERAMIC, SERVICE, OXIDE, STONE = range(11)
GRID = 145.0            # no face edge longer than this where occlusion has to be carried by vertices
rnd = random.Random(11)
pi, cos, sin = math.pi, math.cos, math.sin

# ---------------------------------------------------------------- the numbers both sides share
Y_DECK, Y_RAIL, Y_CAR, Y_STAGE = 200.0, 214.0, 300.0, 398.0
LIFT = 96.0                         # the stage rises this much to working distance
TRAVEL = 1780.0                     # the carriage runs this far west to meet the slide
PIV_Y, PIV_Z = Y_STAGE + 46.0, -370.0   # the cradle's trunnion axis (along x)
SLIDE = 680.0                       # the slide: SLIDE × SLIDE, standing in the cradle
SLIDE_OFF, SLIDE_UP = -30.0, 30.0   # its mid-plane sits this far north of the axis, its lower edge this far above
GATE_TRAVEL = 537.0
ADVANCE, INCLINE = 116.0, .23
POLE, STROKE = 806.0, 292.0
SPLAY, RISE = 206.0, 134.0
WHEEL = (1650.0, 1540.0, 635.0)
# the display: centre, and the directions of its width, height and face
SCR_C = Vector((-2220.0, 1460.0, 3300.0))
SCR_YAW = math.radians(9.0)        # its face is turned this far west of north
SCR_N = Vector((-sin(SCR_YAW), 0.0, -cos(SCR_YAW)))
SCR_U = Vector((0.0, 1.0, 0.0))
SCR_R = SCR_U.cross(SCR_N)          # the viewer's right (R × U = N)
SCR_W, SCR_H, SCR_GLASS = 3540.0, 1991.25, -14.0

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

# Structural kit. The face of each casting is stepped back from its load flange.
S = 'static'

def block(mat, x, y, z, w, h, d, bevel=0, part=S, M=None, grid=0):
    put(part, box(x-w/2, x+w/2, y-h/2, y+h/2, z-d/2, z+d/2, bevel, 1, grid), mat, M)

def plate(mat, outline, z, depth, bevel=0, part=S, M=None, grid=0):
    put(part, prism(outline, z-depth/2, z+depth/2, 'z', bevel, 1, grid), mat, M)

def pipe(mat, points, radius, part=S, M=None, seg=8):
    put(part, tube(points, radius, seg), mat, M)

def link(mat, a, b, w, h=None, part=S, M=None, bevel=0):
    put(part, beam(a, b, w, h, bevel), mat, M)

def disc(part, mat, profile, M=None, n=48):
    put(part, lathe(profile, n), mat, M)

def ring(part, mat, inner, outer, y, h, M=None, n=48, arc=None):
    p = [(inner,y),(outer,y),(outer,y+h),(inner,y+h)]
    put(part, lathe(p, n, closed=True, a0=arc[0], a1=arc[1]) if arc else lathe(p,n,closed=True), mat, M)

def piston(a, b, radius, part=S):
    A, B = Vector(a), Vector(b)
    m = M_axis(A, B-A)
    L = (B-A).length
    q = radius
    for mat, r, y0, y1 in [(BLACK,1.1,0,.13),(ALLOY,1,.13,.54),(GRAPHITE,1.17,.54,.63),
                            (STEEL,.6,.63,.9),(COIL,.85,.9,.94),(BLACK,1,.94,1)]:
        disc(part, mat, [(q*r,L*y0),(q*r,L*y1)], m, 16)

def walkway(x0, x1, y, z, width, M=None, part=S):
    length = x1-x0
    block(GRAPHITE,(x0+x1)/2,y-6,z,length,12,width,part=part,M=M)
    for k in (-1,1):
        zz = z+k*(width/2-3)
        for h in (10,22):
            block(STEEL,(x0+x1)/2,y+h,zz,length,2.5,2.5,part=part,M=M)
        n = max(1, int(length/65))
        for i in range(n+1):
            block(ALLOY,x0+length*i/n,y+11,zz,2.4,24,2.4,part=part,M=M)
    for i in range(int(length/215)):
        block(SERVICE,x0+90+215*i,y-5,z-width/2-1,49,3,3,part=part,M=M)

def build_bridge():
    # Cable-driven buffers and spacer ties on the approach span.
    for x in range(-2300,520,172):
        if abs(x + 806) < 70: continue
        block(BLACK,x,150,0,29,30,661,3)
        block(STEEL,x,164,0,16,8,660)
    # A deep stiffened transfer bed, with the gap between the runners left open.
    for sign in (-1, 1):
        m = Matrix.Diagonal((1,1,sign,1))
        plate(GRAPHITE,[(-2560,0),(-2560,50),(-2170,184),(630,184),(1150,0)],-419,212,10,M=m,grid=210)
        block(BLACK,-780,182,-420,3200,35,218,5,M=m,grid=190)
        block(ALLOY,-821,195,-522,3022,12,22,2,M=m)
        block(STEEL,-780,207,-420,3140,14,70,2,M=m)
        for i in range(10):
            x = -2240+i*285
            plate(BLACK,[(x,20),(x+45,150),(x+257,150),(x+198,20)],-526,12,4,M=m)
            link(ALLOY,(x+17,28,-537),(x+198,149,-537),13,8,M=m)
            block(SERVICE,x+58,164,-535,84,4,6,M=m)
        block(OXIDE,-2348,223,-420,45,52,130,5,M=m)
    for x in (-2240,-1620,-1030,-440,150,730):
        block(BLACK,x,71,0,138,134,650,9)
    # The leaves slide into pockets on either side. Both leaves clear
    # the runners; minimum clear width 1074, bogie envelope 1020.
    for side,part in [(-1,'gateN'),(1,'gateS')]:
        for face in (-1,1):
            block(GRAPHITE,-806+face*81,323,side*602,64,646,140,8,grid=124)
            block(ALLOY,-806+face*97,391,side*682,26,424,29,4)
            block(BLACK,-806+face*71,392,side*887,41,474,443,6,grid=167)
            for i in range(4):
                block(GRAPHITE,-806+face*97,377,side*(726+i*102),36,411,32,3)
        block(BLACK,-806,655,side*810,214,46,565,6,grid=150)
        block(STEEL,-806,198,side*834,175,38,611,5,grid=150)
        block(SERVICE,-806,679,side*818,39,6,359)
        block(BLACK,-806,422,side*261,66,404,522,3,part)
        for i in range(7):
            block(GRAPHITE,-806,263+54*i,side*261,80,46,522,4,part)
        block(ALLOY,-806,603,side*261,85,42,522,5,part)
        block(SERVICE,-806,624,side*190,32,4,265,0,part)

def build_stage():
    # Split bogies, levelling cylinders, open octagonal table and transmissive well.
    c, s, r = 'carriage', 'stage', 'cradle'
    for sign in (-1,1):
        m = Matrix.Diagonal((1,1,sign,1))
        plate(GRAPHITE,[(-479,256),(-421,222),(420,222),(479,256),(389,327),(-389,327)],-414,152,7,c,m,100)
        for side in (-1,1):
            ax = T(side*337,266,-485) @ RX(-pi/2)
            disc(c,BLACK,[(52,-130),(52,8),(45,16)],ax,24)
            disc(c,STEEL,[(30,16),(30,21),(18,21),(18,25)],ax,24)
            block(ALLOY,side*337,304,-334,146,52,132,6,c,m)
            disc(c,BLACK,[(54,322),(54,350)],m @ T(side*337,0,-298),24)
            disc(s,STEEL,[(32,248),(32,369)],m @ T(side*337,0,-298),24)
            disc(s,ALLOY,[(48,350),(48,374)],m @ T(side*337,0,-298),24)
        block(BLACK,0,270,-491,485,52,7,3,c,m)
        block(OXIDE,-150,271,-497,120,15,6,0,c,m)
        for i in range(15): block(STEEL,-36+i*18,270,-497,6,35,6,0,c,m)
        block(GRAPHITE,sign*315,290,0,108,55,773,6,c)
        plate(ALLOY,[(-414,370),(-376,351),(376,351),(414,370),(414,398),(-414,398)],-373,120,4,s,m)
        block(GRAPHITE,0,380,-438,620,27,10,2,s,m)
        for x in (-273,273): block(LINE,x,381,-446,55,6,6,0,s,m)
        for i in range(33):
            block(STEEL,(i-16)*12,382,-445,1.6,16 if i%4==0 else 8,5,0,s,m)
        block(ALLOY,sign*360,375,0,80,46,656,4,s)
        block(BLACK,sign*402,381,0,14,35,490,3,s)
        # Twin retaining jaws and ways for the stage micrometer.
        for x in (-233,233):
            block(ALLOY,x,354,-452,93,15,44,2,s,m)
            for dx in (-26,26):
                disc(s,STEEL,[(7,358),(7,366)],m @ T(x+dx,0,-459),6)
        for i in range(4):
            block(COIL,0,308+i*8,-419,431,4,127,0,c,m)
        # Trunnion bearings and sector drive.
        put(s,prism([(-437,365),(-284,365),(-309,461),(-354,504),(-411,504),(-437,465)],
                    sign*406,sign*450,'x',6,1,0),GRAPHITE)
        axle=M_axis((sign*440,PIV_Y,PIV_Z),(sign,0,0))
        ring(s,STEEL,39,53,0,14,axle,32)
        disc(r,BLACK,[(36,0),(36,20)],axle,32)
        block(OXIDE,0,22,0,50,4,7,0,r,axle)
        bolts(r,28,20,6,3,4,axis_M=axle)
    disc(c,BLACK,[(295,224),(328,261),(328,294),(306,316)],n=64)
    ring(c,COIL,240,296,316,9,n=64)
    ring(s,GRAPHITE,254,317,315,64,n=64)
    ring(s,STEEL,240,316,379,8,n=64)
    ring(s,LINE,245,251,387,3,n=64)
    disc(s,BLACK,[(249,330),(249,364)],n=64)
    disc(s,GLASS,[(237,364),(237,382)],n=64)
    for i in range(8):
        ring(s,ALLOY,256,310,386,8,n=8,arc=(45*i+2,45*i+42))
        block(GRAPHITE,289,365,0,135,27,54,4,s,RY(i*pi/4))
    # The glass stays visible edge-to-edge. Only the margin is gripped.
    y,z = PIV_Y+SLIDE_UP,PIV_Z+SLIDE_OFF
    for sign in (-1,1):
        for i in range(7):
            disc(r,BLACK,[(23,-3),(23,3)],M_axis((sign*(66+i*37),PIV_Y,PIV_Z),(sign,0,0)),20)
        block(GRAPHITE,sign*379,y+455,z+24,18,354,19,3,r)
        for j in range(5):
            block(COIL,sign*378,y+454+j*12,z+11,16,6,7,1,r)
        # The shoe rides up the end of the fork on a polished rod.
        block(STEEL,sign*369,y+638,z-2,15,221,15,3,'latch')
        block(GRAPHITE,sign*369,y+559,z-2,26,172,33,4,r)
        for x in (-317,-279,279,317):
            disc(r,STEEL,[(4,-2),(4,3)],M_axis((x,y+4,z+sign*51),(0,0,sign)),6)
    pipe(STEEL,[(-450,PIV_Y,PIV_Z),(450,PIV_Y,PIV_Z)],19,r,seg=16)
    block(BLACK,0,y-14,z,768,28,86,4,r)
    for sign in (-1,1):
        block(ALLOY,0,y+12,z+sign*32,768,24,18,3,r)
        for x in (-278,278):
            block(GRAPHITE,x,y+15,z+sign*39,116,56,22,4,r)
            block(OXIDE,x,y+21,z+sign*51,51,8,3,0,r)
        part='clip' if sign<0 else r
        plate(ALLOY,[(sign*342,y),(sign*392,y),(sign*392,y+114),(sign*342,y+167)],z,84,5,part)
        block(BLACK,sign*343,y+75,z,5,132,44,1,part)
        # Paired fork spars carry two independent shoes instead of crossing the section.
        plate(GRAPHITE,[(sign*342,y+65),(sign*389,y+16),(sign*389,y+278),(sign*367,y+700),(sign*342,y+700)],z+40,30,4,r)
        block(STEEL,sign*353,y+398,z+22,15,551,4,1,r)
        block(ALLOY,sign*362,y+332,z+22,30,117,13,2,r)
        block(STEEL,sign*356,y+668,z+36,12,206,12,0,'latch')
        plate(BLACK,[(sign*181,y+681),(sign*390,y+681),(sign*390,y+731),(sign*272,y+731)],z,85,5,'latch')
        block(ALLOY,sign*300,y+677,z-36,156,42,26,3,'latch')
        block(LINE,sign*303,y+679,z-50,73,5,3,0,'latch')
        for i in range(9): block(STEEL,sign*(269+12*i),y+713,z-43,4,17,3,0,'latch')

def build_arm():
    # Off-axis C frame. Load bypasses the optical path via two separated cheeks.
    foot = [(510,0),(3270,0),(3120,364),(2170,1080),(1950,1480),
            (1270,1680),(1120,954),(932,654),(510,474)]
    elbow = [(984,1410),(1100,1850),(1920,3410),(1750,3850),(2110,4030),
             (2610,3490),(2520,3110),(1810,1370)]
    crown = [(-462,3580),(285,3580),(748,3810),(1820,3270),(2290,3550),
             (2180,4090),(755,4700),(156,4700),(-462,4310)]
    for s in (-1,1):
        m=Matrix.Diagonal((1,1,s,1))
        plate(STONE,foot,-472,410,54,M=m,grid=250)
        plate(GRAPHITE,elbow,-446,355,52,M=m,grid=200)
        plate(BLACK,crown,-322,380,46,M=m,grid=225)
        # Recess between the diagonal compression flange and the tie rod.
        plate(ALLOY,[(1090,1770),(1390,1810),(2110,3150),(2110,3460),(1920,3350)],-646,85,18,M=m,grid=165)
        plate(BLACK,[(1920,1930),(2070,1960),(2580,3200),(2510,3570),(2250,3240)],-659,85,13,M=m,grid=210)
        plate(GRAPHITE,[(152,4160),(465,3910),(1820,3380),(2150,3690),(2110,3990),(695,4575),(286,4575)],-532,152,26,M=m,grid=190)
        plate(ALLOY,[(535,4480),(684,4480),(2060,3915),(2060,3835)],-627,48,8,M=m,grid=220)
        link(BLACK,(535,4110,-625),(1790,3600,-625),82,100,M=m,bevel=10)
        for i in range(13):
            block(STEEL,865+i*66,3977-i*26,-677,12,48,6,M=m)
        link(GRAPHITE,(1620,1520,-765),(2260,3190,-765),85,92,M=m,bevel=13)
        for i in range(2):
            piston((895+i*185,0,-742*s),(1490+i*125,1490,-742*s),85-i*21)
        # The return and high-tension lines describe the void inside the spine.
        for i in range(4):
            path=bezier((274+i*28,2840,-317*s),(950+i*76,3060,-361*s),
                        (726+i*152,1640,-395*s),(1340+i*109,1580,-410*s))
            pipe(BLACK if i!=1 else COIL,path,43 if i==0 else 25)
        for x,y,r in [(1650,1540,535),(2190,3490,320)]:
            ax=T(x,y,-625*s) @ RX(-s*pi/2)
            disc(S,BLACK,[(r,-470),(r,58),(.92*r,110)],ax,64)
            ring(S,ALLOY,.79*r,.94*r,107,25,ax,64)
            ring(S,COIL,.695*r,.74*r,110,42,ax,64)
            bolts(S,.862*r,132,24,11,12,axis_M=ax)
            part=('wheelN' if s==1 else 'wheelS') if r>400 else S
            disc(part,GRAPHITE,[(.65*r,108),(.65*r,170),(.5*r,211)],ax)
            ring(part,STEEL,.27*r,.4*r,212,12,ax)
            disc(part,BLACK,[(.265*r,210),(.265*r,244)],ax)
            for j in range(4):
                block(OXIDE if j==0 else ALLOY,0,224,.34*r,23,15,.31*r,2,part,ax @ RY(j*pi/2))
        for i in range(3):
            pipe(BLACK,bezier((2060,1280-i*78,-538*s),(2930,1390,-540*s),
                             (3300,542,-281*s),(4130,467+i*145,-282*s)),58)
    # A service path and inspection hatch establish a much smaller scale.
    walkway(1086,2180,960,-1030,136)
    for x in (1110,1550,2020):
        link(GRAPHITE,(x,945,-1065),(x,732,-580),43,42,bevel=5)
    for i in range(2):
        block(BLACK,1440+260*i,813,-745,225,153,52,11)
        block(SERVICE,1440+260*i,844,-776,114,7,12)
    for i in range(5):
        block(ALLOY,2455+i*76,341-i*26,-703,24,447-i*40,89,5,M=None)
    # Differential focus spindle, deliberately exposed in the load frame.
    for i in (-1,1):
        piston((1280,1630,i*167),(2010,3680,i*167),160)
    plate(BLACK,[(1090,380),(1490,340),(1870,3120),(2000,3990),(1580,3900)],0,380,18,grid=270)
def build_optics():
    # Suspended ceramic column. Wide head, exposed field cage, tapered lower bell.
    disc(S,BLACK,[(238,1550),(382,1830),(382,3010),(313,3420),(316,4670),(245,4900)])
    for i in range(8):
        m=RY(i*pi/4)
        put(S,prism([(-145,4490),(145,4490),(138,4920),(54,5270),(-54,5270),(-138,4920)],
                    315,410,'z',14,1,165),ALLOY if i%3 else GRAPHITE,m)
        block(STEEL,0,4910,302,55,826,32,7,M=m)
    disc(S,GRAPHITE,[(192,4710),(174,5295),(126,5370)])
    for i in (-1,1):
        pipe(BLACK,bezier((0,5270,96*i),(-128,5950,625*i),(2125,4520,123*i),(1900,4090,100*i)),37)
    # Four asymmetric, book-matched shields flank the optical axis.
    for i in range(4):
        m=RY(pi*.5*i+pi/6)
        outer=[(-332,3120),(-245,2450),(-75,1960),(160,2010),(346,2810),(346,4090),
               (182,4410),(-182,4410),(-332,4100)]
        plate(GRAPHITE,outer,412,224,24,M=m,grid=188)
        plate(CERAMIC if i in (1,2) else ALLOY,
              [(-321,3140),(-217,2540),(-55,2100),(44,2160),(69,4080),(-171,4320),(-321,4020)],
              564,144,18,M=m,grid=170)
        plate(ALLOY,[(162,2230),(302,2860),(302,3990),(133,4220),(133,2890)],546,88,14,M=m,grid=160)
        block(BLACK,0,3440,644,78,890,27,7,M=m)
        block(OXIDE,0,3740,661,62,254,12,M=m)
        for j in range(3):
            block(STEEL,0,3530-j*45,661,55,14,12,M=m)
        for j in range(3):
            block(COIL if j==0 else STEEL,346+j*48,3000,356-j*48,29,1780,32,3,M=m)
        for y in (2570,2980,3580):
            block(BLACK,368,y,360,173,66,162,9,M=m)
            block(LINE,370,y,444,90,9,8,M=m)
        for j in range(10):
            block(BLACK,223,3230+j*28,591,112,11,17,M=m)
    # Split catwalk around the field housing with a service gap at the cable ports.
    for arc in [(18,128),(222,376)]:
        ring(S,GRAPHITE,474,726,2320,21,n=42,arc=arc)
        for y in (2356,2370):
            ring(S,STEEL,721,724,y,3,n=42,arc=arc)
        for j in range(arc[0],arc[1]+1,6):
            m=RY(-math.radians(j))
            block(ALLOY,722,2354,0,3,33,3,M=m)
            if (j-arc[0])%24==0:
                link(BLACK,(692,2324,0),(477,2200,0),16,15,M=m)
                block(SERVICE,711,2319,0,24,6,38,M=m)
    # Soft loop from lens high-voltage socket to the outer bus.
    for i in range(3):
        pipe(BLACK if i!=2 else COIL,bezier((-315,3600+i*88,-414),(-1460,3330,-1110),
             (-1340,2140,-740-i*98),(-481,1870+i*50,-307)),29 if i else 57,seg=10)
    disc(S,GRAPHITE,[(331,1570),(550,1770),(546,2030),(420,2280)],n=64)
    for i in range(12):
        m=RY(2*pi*i/12)
        plate(ALLOY if i%3 else GRAPHITE,[(-87,1620),(87,1620),(149,1870),(98,2170),(-98,2170),(-149,1870)],
              536,102,12,M=m,grid=120)
        block(BLACK,0,1900,591,120,159,28,4,M=m)
        block(LINE,0,1944,606,74,9,4,M=m)
        block(STEEL,0,1880,605,88,40,7,M=m)
    # Field cage with gaps between the return yokes. The sleeves ride on its rails.
    ring(S,BLACK,270,457,1380,275,n=64)
    ring(S,COIL,435,472,1460,130,n=64)
    for i in range(8):
        m=RY((i+.5)*pi/4)
        block(GRAPHITE,0,1476,498,127,389,142,12,M=m,grid=135)
        block(STEEL,0,1436,574,33,314,12,2,M=m)
    for side,part in [(-1,'shieldL'),(1,'shieldR')]:
        for i in range(3):
            m=RY(side*(pi/6+i*pi/3))
            plate(ALLOY if i!=1 else GRAPHITE,[(-231,1420),(-254,1230),(-171,958),(-64,885),
                  (144,926),(253,1255),(253,1420)],435,184,21,part,m,128)
            plate(GRAPHITE,[(-118,1164),(-44,967),(89,993),(144,1164),(144,1338),(-118,1338)],
                  537,36,8,part,m)
            block(BLACK,0,1223,558,178,106,21,5,part,m)
            block(LINE,0,1255,571,110,8,9,0,part,m)
            for j in range(3): block(STEEL,0,1219-j*17,571,134,5,5,0,part,m)
            block(STEEL,0,1440,408,115,120,106,5,part,m)
            for j in (-1,1):
                pipe(BLACK,[(j*187,1361,522),(j*187,1255,541),(j*143,1070,538)],12,part,m)
    # The cheek saddles telescope out on a pair of linear rails.
    for z in (-238,238):
        block(BLACK,0,1570,z,1290,132,100,12)
        for sign in (-1,1):
            block(STEEL,sign*462,1527,z,426,49,53,5,'shieldL' if sign<0 else 'shieldR')
    # The terminal aperture is a real bore. The nested cartridge travels down through the jaws.
    l='objective'
    disc(l,BLACK,[(178,POLE+70+STROKE),(235,1330),(235,1720)],n=64)
    put(l,lathe([(60,1098),(123,1098),(133,1108),(133,1146),(198,1200),(210,1200),
                 (222,1214),(222,1260),(182,1260),(95,1178),(60,1178)],72,closed=True),STEEL)
    ring(l,BLACK,52,108,1097,9,n=64)
    ring(l,LINE,56,67,1095,4,n=64)
    ring(l,COIL,130,153,1141,12,n=64)
    ring(l,ALLOY,207,258,1265,58,n=64)
    bolts(l,235,1260,24,7,8)
    for i in range(12):
        m=RY(i*pi/6)
        block(STEEL,0,1442,236,34,246,28,4,l,m)
        block(GRAPHITE,0,1362,251,57,68,19,2,l,m)
    # Graduations are milled into the focusing skirt. Long strokes index the fasteners.
    ring(l,BLACK,195,228,1217,34,n=72)
    for i in range(96):
        block(STEEL,0,1234,228,2.8,26 if i%4==0 else 11,3,0,l,RY(i*pi/48))
    for j in range(8):
        ring(l,GRAPHITE,246,264,1276,38,n=7,arc=(45*j+2,45*j+42))
        block(COIL,0,1296,263,39,12,5,1,l,RY(pi*j/4))
    ring(l,BLACK,110,136,1121,9,n=72)
    ring(l,COIL,125,137,1111,6,n=72)
    bolts(l,94,1090,16,3,9)
    disc('glass',GLASS,[(52,1102),(52,1107)],n=48)

def build_station():
    # The near face of the chamber stays open to the camera. Retractable collectors
    # flank the stage from the back and from the east, leaving the west gate free.
    for a,part in [(0,'probeE'),(-pi*.5,'probeS')]:
        m=RY(a)
        plate(STONE,[(663,0),(1170,0),(1090,1120),(934,1330),(728,1150)],0,714,31,M=m,grid=150)
        block(GRAPHITE,774,629,0,226,992,641,25,M=m,grid=170)
        block(BLACK,682,836,0,196,306,395,12,M=m)
        ax=m @ T(680,852,0) @ RZ(pi*.5+INCLINE)
        disc(S,ALLOY,[(165,-69),(165,72),(149,85)],ax,40)
        ring(S,BLACK,108,137,82,20,ax,40)
        bolts(S,147,85,18,7,7,axis_M=ax)
        disc(part,STEEL,[(85,-250),(85,125)],ax,32)
        if part == 'probeE':
            # Annular receiver. Copper backing and independently insulated segments.
            disc(part,GRAPHITE,[(111,120),(111,216),(88,259)],ax,40)
            ring(part,COIL,90,119,148,56,ax,40)
            for j in range(12):
                ring(part,ALLOY,105,127,139,58,ax,4,(j*30+2,j*30+24))
            ring(part,STEEL,54,90,251,18,ax,48)
            bolts(part,73,269,12,4,5,axis_M=ax)
            ring(part,LINE,37,54,258,7,ax,32)
            disc(part,BLACK,[(37,259),(37,266)],ax,32)
        else:
            # Orthogonal line collector. The lamellae run parallel to the scan.
            block(GRAPHITE,0,157,0,172,85,459,17,part,ax)
            block(ALLOY,0,200,0,123,47,399,9,part,ax)
            block(BLACK,0,224,0,98,10,373,2,part,ax)
            for j in range(-3,4):
                block(LINE if not j else COIL,j*13,233,0,5,9,360,1,part,ax)
            for side in (-1,1):
                block(BLACK,0,207,side*224,173,78,43,9,part,ax)
                block(STEEL,0,247,side*226,86,9,32,3,part,ax)
                for j in range(5):
                    block(STEEL,side*88,159,(j-2)*85,14,38,22,3,part,ax)
        # Paired cover plates around the linear guide and strain reliefs.
        for side in (-1,1):
            block(ALLOY,646,625,side*251,44,724,103,9,M=m)
            block(BLACK,617,618,side*251,25,604,69,6,M=m)
            for j in range(8):
                block(STEEL,601,380+j*54,side*251,8,16,44,1,M=m)
            block(SERVICE,599,874,side*251,9,75,8,M=m)
        block(BLACK,648,467,0,58,286,344,8,M=m)
        for j in range(11):
            block(GRAPHITE,605,374+j*21,0,43,12,304,2,M=m)
        for i in (-1,1):
            block(GRAPHITE,782,622,363*i,270,814,66,8,M=m)
            block(COIL,711,625,400*i,26,639,19,3,M=m)
            pipe(BLACK,bezier((800,938,379*i),(518,981,596*i),(690,301,645*i),(742,241,221*i)),24,M=m)
    # Long maintenance galleries crossing behind the coil, landings and overhead cranes.
    for x,y,z,w,d in [(3670,6600,990,930,1200),(5350,7430,-1930,1410,1040),
                      (5800,8220,2460,670,920),(7820,9170,-740,630,1700),(-6790,6700,2350,800,1240)]:
        block(STONE,x,y/2,z,w,y,d,51,grid=440)
        for s in (-1,1):
            block(GRAPHITE,x-w/2,y/2,z+d*.39*s,116,y,173,12,grid=355)
        for h in range(845,y,1430):
            block(BLACK,x,h,z,w+80,174,d+76,18,grid=270)
            block(ALLOY,x-w/2-55,h-64,z,39,21,d+77)
            block(SERVICE,x-w/2-45,h+37,z,21,6,d*.47)
    for y,z in [(2310,1630),(4380,1285),(5780,-920)]:
        block(BLACK,4700,y,z,6710,192,352,10,grid=385)
        link(GRAPHITE,(1480,y+151,z),(7870,y+151,z),46)
        truss(S,(1600,y,z-207),(7960,y,z-207),168,19,17,12,GRAPHITE)
        for i in range(5):
            pipe(BLACK,bezier((2220,y-35,z+22*i),(2930,y-967+188*i,z),(5310,y-1750+262*i,z),(6800,y-55,z)),11)
    # Return lines disappear into carrier blocks rather than ending in space.
    block(STONE,4200,412,0,550,843,1600,54,grid=205)
    block(GRAPHITE,793,95,-1250,229,186,401,17)
    block(STONE,5308,201,-1760,370,426,768,27)
    for y,z in [(2310,1630),(4380,1285),(5780,-920)]:
        block(GRAPHITE,1660,y,z,345,422,516,35)
        link(BLACK,(1660,y,z),(1660,y-354,120),225,214,bevel=25)
        block(STEEL,1759,y+136,z,49,180,484,6)
    block(BLACK,1660,5360,93,226,2710,166,13,grid=308)
    link(GRAPHITE,(-562,6120,1690),(4220,6120,1690),548,418,bevel=26)
    # Supporting towers and lateral transfer galleries at the left edge of frame.
    for i in range(3):
        x=5750+i*1510
        block(STONE,x,3440,-3630,718,7680,1090,30,grid=520)
        for j in range(4):
            block(BLACK,x-376,1520+j*1740,-3630,144,566,1005,17,grid=350)
            block(SERVICE,x-449,1741+j*1740,-3460,7,9,247)
    # Thin hangers and a re-entrant foreground gantry at the edge of the passing shot.
    for x,y,z in [(1610,5100,-2210),(-4770,6110,1620)]:
        for i in range(5):
            pipe(BLACK,[(x+i*52,0,z),(x+i*52,y,z)],9 if i else 24,seg=6)
        block(GRAPHITE,x+112,y+40,z,451,139,470,14)
        link(BLACK,(x+105,y+40,z),(x+105,y+40,4460),215,130)
    # Suspended bus and narrow service risers in the foreground. Leave the glass path open.
    block(BLACK,-100,3820,-2490,7490,228,226,26,grid=410)
    truss(S,(-3630,3640,-2490),(3630,3640,-2490),152,25,22,12,GRAPHITE)
    for x in (-3380,3210):
        block(BLACK,x,121,-2490,227,245,217,19)
        block(GRAPHITE,x,236,-2490,184,29,156,5)
        for i in range(6):
            block(GRAPHITE,x,41+i*27,-2604,143,14,17,3)
        for side in (-1,1):
            block(BLACK,x+side*105,120,-2620,24,217,36,4)
            pipe(BLACK,[(x+side*77,179,-2490),(x+side*77,3690,-2490)],6)
        block(BLACK,x,3810,-2490,324,442,328,25)
        for j in range(3):
            pipe(BLACK,[(x-43+43*j,229,-2490),(x-43+43*j,3660,-2490)],19 if not j else 8)
        for y in (692,1913,3356):
            block(BLACK,x,y,-2490,181,52,84,6)
            block(ALLOY,x,y+12,-2537,85,4,16)
    for j in range(3):
        pipe(BLACK,bezier((-3370,3630,-2490),(320,2660+j*153,-2490),
                          (1860,3180+j*229,-2490),(3110,3630,-2490)),12)
    # The ceiling is a set of deep exterior fins, open to the cold shaft light.
    for j in range(7):
        block(STONE,-5860+j*1560,7360,800,492,963,13200,51,grid=750)
        block(BLACK,-5860+j*1560,6874,811,372,104,13170,20,grid=840)
    # Shielded service trench continuing under the east bank.
    walkway(642,3580,270,-951,177)
    for x in (704,1392,2460,3450):
        block(STONE,x,129,-952,175,258,260,9)
    for i in range(5):
        pipe(BLACK,[(740,91,-1152-55*i),(4210,91,-1152-55*i),(5210,91,-1592-55*i)],26)

def build_wall():
    # Negative space in a massive retaining wall, expressed in local screen coordinates.
    m=Matrix(((SCR_R.x,0,SCR_N.x,SCR_C.x),(0,1,0,SCR_C.y),
              (SCR_R.z,0,SCR_N.z,SCR_C.z),(0,0,0,1)))
    w,h=SCR_W/2,SCR_H/2
    block(BLACK,0,0,-214,2*w+215,2*h+285,352,19,M=m,grid=300)
    for s in (-1,1):
        block(STONE,s*(w+2010),1750,-618,3930,6500,1080,48,M=m,grid=520)
        block(BLACK,s*(w+154),70,-72,304,3050,295,20,M=m,grid=270)
        block(ALLOY,s*(w+42),0,0,66,2*h+267,80,9,M=m,grid=214)
        block(STEEL,s*(w+5),0,18,22,2*h+122,55,4,M=m)
        for i in range(6):
            block(GRAPHITE,s*(w+148),-980+i*393,72,162,352,108,13,M=m)
            block(BLACK,s*(w+148),-930+i*393,129,96,185,17,2,M=m)
            for j in range(5):
                block(ALLOY,s*(w+148),-995+i*393+j*36,144,81,10,19,1,M=m)
        plate(GRAPHITE,[(s*(w+222),-1460),(s*(w+997),-1460),(s*(w+677),603),
                       (s*(w+699),4070),(s*(w+295),3950)],122,730,48,M=m,grid=330)
        for i in range(4):
            block(BLACK,s*(w+390+i*62),1490,489,31,4740,27,M=m)
        for j in (0,1,2):
            block(STONE,s*(w+1402+j*935),1490,63,430,5900,501,27,M=m,grid=430)
        for y in (-880,516,1890):
            walkway(w+306,w+3800,y,647,185,m @ Matrix.Diagonal((s,1,1,1)))
        for i in range(3):
            pipe(BLACK,[(s*(w+188),958,96+i*28),(s*(w+188),1276,96+i*28),
                        (s*(w+556),1550,97+i*28),(s*(w+1490),1550,98+i*28)],19,M=m)
    block(STONE,0,-1280,-270,2*w+50,474,693,27,M=m,grid=240)
    block(STONE,0,3240,-418,2*w+130,4190,770,27,M=m,grid=420)
    block(BLACK,0,h+210,31,2*w+500,296,624,18,M=m,grid=260)
    block(GRAPHITE,0,h+328,341,2*w+518,139,186,17,M=m,grid=251)
    for s in (-1,1):
        block(GRAPHITE,0,s*(h+38),0,2*w+30,94,102,8,M=m,grid=229)
        block(STEEL,0,s*(h+5),23,2*w,23,67,4,M=m)
        for j in range(6):
            block(SERVICE,s*(142+j*281),h+70,228,130,12,70,M=m)
    for i in range(13):
        x=(i-6)*254
        block(BLACK,x,-1246,64,211,232,78,9,M=m)
        block(GRAPHITE,x,-1246,106,164,201,39,6,M=m)
        block(STEEL,x,-1246,130,34,158,10,1,M=m)
        for y in (h+139,h+204):
            block(ALLOY,x,y,352,224,37,28,5,M=m)
    for y in (h+626,h+1252):
        walkway(-w-188,w+188,y,313,117,m)
        for i in range(13):
            x=(i-6)*254
            link(GRAPHITE,(x,y-14,332),(x,y-167,29),28,24,M=m)
    for j in range(15):
        block(GRAPHITE,(j-7)*248,2430,36,154,2100,270,17,M=m,grid=280)
    walkway(-w-222,w+222,-h-67,216,153,m)
    truss(S,(1560,1744,461),(1560,1744,3800),248,11,25,16,GRAPHITE)
    walkway(0,3180,1881,0,197,T(1560,0,502) @ RY(-pi/2))
    for i in range(4):
        pipe(BLACK,bezier((1300+i*77,1630,520),(1450+i*81,248,1530),
                          (1270+i*77,410,2650),(1230+i*77,1640,3526)),44 if not i else 23)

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
    cols = dict(graphite=(.07, .075, .08), alloy=(.42, .44, .45), steel=(.7, .72, .72), black=(.015, .015, .017), coil=(.45, .25, .12), line=(.4, 1, .75), glass=(.1, .2, .2), ceramic=(.8, .8, .76), service=(1,.9,.7), oxide=(.7,.2,.05), stone=(.09,.1,.12))
    for m in bpy.data.materials: m.diffuse_color = (*cols[m.name], 1)
    sc.render.resolution_x, sc.render.resolution_y = 1600, 900; sc.world = bpy.data.worlds.new('w'); sc.world.color = (.01, .012, .013)
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); sc.collection.objects.link(cam); sc.camera = cam; cam.data.clip_start = 5; cam.data.clip_end = 40000
    S = lambda x, y, z: Vector((x, -z, y))
    views = dict(wide=((-3260, 380, -4800), (-280, 1970, 0), 54), profile=((-600, 700, -6000), (300, 2250, 0), 46), dock=((-2900, 520, -1500), (-900, 900, 0), 40),
                 stage=((-614, 1190, -1370), (0, 595, 0), 39), screen=((-2700, 1100, -800), (-2220, 1460, 3300), 50), back=((2750, 1320, 1670), (1010, 1780, 0), 70), top=((-1800, 2600, -1900), (0, 300, 0), 40))
    for name, (eye, look, fov) in views.items():
        cam.location = S(*eye); d = S(*look) - S(*eye); cam.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler(); cam.data.angle_y = math.radians(fov); cam.data.sensor_fit = 'VERTICAL'
        sc.render.filepath = os.path.join(out, f'preview_{name}.png'); bpy.ops.render.render(write_still=True)

def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    out = os.path.abspath(next((a for a in argv if not a.startswith('--')), 'public/models'))
    bpy.ops.wm.read_factory_settings(use_empty=True)
    build_bridge(); build_stage(); build_arm(); build_optics(); build_station(); build_wall()
    mats = [bpy.data.materials.new(n) for n in MATS]
    obs = {name: to_object(p, mats) for name, p in PARTS.items()}
    tris = {n: sum(len(f) - 2 for f in p.f) for n, p in PARTS.items()}
    log('built', {n: t for n, t in tris.items()}, 'total', sum(tris.values()), f'{time.time() - T0:.1f}s')
    log('heaviest', sorted(COUNT.items(), key=lambda kv: -kv[1])[:16])
    tones = {n: p.t for n, p in PARTS.items()}
    fixed = [obs[n] for n in ('static', 'glass')]
    family = [obs[n] for n in ('carriage', 'stage', 'cradle', 'latch', 'clip')]
    bake(fixed, [obs['static']], tones)
    bake(family, family, tones, floor=Y_DECK)          # as on the pier, under the open sky; the shader darkens it indoors
    for ob in obs.values():
        if ob not in family and ob not in fixed: bake([ob], [ob], tones)
    log(f'baked {time.time() - T0:.1f}s')
    os.makedirs(out, exist_ok=True)
    for o in obs.values(): o.select_set(True)
    bpy.context.view_layer.objects.active = obs['static']
    if '--blend' in argv:
        bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out, 'observer.blend'))
    path = os.path.join(out, 'observer.glb')
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_yup=True, export_apply=True, export_normals=True,
                              export_texcoords=False, export_materials='EXPORT', export_animations=False, export_skins=False, export_morph=False,
                              export_cameras=False, export_lights=False, export_draco_mesh_compression_enable=False,
                              export_vertex_color='ACTIVE', export_all_vertex_colors=False)
    r3 = lambda v: [round(float(x), 8) for x in v]
    meta = dict(
        kinds=MATS, top=5370.0,
        deck=Y_DECK, rail=Y_RAIL, stage=Y_STAGE, lift=LIFT, travel=TRAVEL,
        pivot=dict(y=PIV_Y, z=PIV_Z), slide=dict(size=SLIDE, off=SLIDE_OFF, up=SLIDE_UP),
        chamber=dict(gateTravel=GATE_TRAVEL, pole=POLE, stroke=STROKE, splay=SPLAY, rise=RISE, advance=ADVANCE, incline=INCLINE),
        wheel=dict(x=WHEEL[0], y=WHEEL[1], z=WHEEL[2]),
        screen=dict(c=r3(SCR_C), r=r3(SCR_R), u=r3(SCR_U), n=r3(SCR_N), w=SCR_W, h=SCR_H, glass=SCR_GLASS),
        tris=tris)
    with open(os.path.join(out, 'observer.json'), 'w') as f: json.dump(meta, f, indent=1)
    if '--preview' in sys.argv: preview(out, obs)
    log(f'wrote {path} ({os.path.getsize(path) / 1e6:.2f} MB), {sum(tris.values())} triangles, {time.time() - T0:.1f}s')

main()
