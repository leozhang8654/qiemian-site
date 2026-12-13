# fig2_pose.py — Rodin's Thinker, seated: the pose is described by a few readable numbers
# (how far the trunk leans and turns, where the feet stand, how the hands are held) and the
# contacts are solved from them: right elbow on the left thigh, the knuckles under the chin,
# left forearm on the left knee, both feet on the floor, the seat under the body.
import math
import numpy as np
from fig2_geom import unit, rot_axis, rot_between, smoothstep
from fig2_rig import Rig, two_bone, swing_twist, euler_zxy, skin_dq

# ---------------------------------------------------------------------------------------
# the pose, in the figure's own terms (degrees, metres). x = its left, -y = ahead, z = up.
# ---------------------------------------------------------------------------------------
POSE = dict(
    seat_sink=0.017,             # how far the body presses into the seat cushion
    seat_top=0.432,              # (first guess of) the top of the cushion under the body
    hip_y=-0.120,                # hip joints this far ahead of the seat centre (perched forward)
    # trunk: world attitude of the pelvis and of the upper chest (yaw to its left, pitch forward,
    # roll to its left); the lumbar and thoracic bones are spread between the two
    pelvis=(4.0, 16.0, 0.0),
    chest=(34.0, 54.0, -8.0),
    spine_curve=(0.0, 0.20, 0.44, 0.74, 1.0),     # share of the bend taken up to each spine bone
    lean_heading=14.0,           # the forward lean is aimed this far toward the left knee
    neck_rel=(-8.0, -10.0, 4.0),     # top of the neck, relative to the chest (turning back to the front,
    head_rel=(-18.0, -24.0, 4.0),    # lifting again) and the head likewise: bowed, but less than the back
    # shoulders: (forward, up) in degrees of the collar bone
    r_shoulder=(24.0, 6.0),
    l_shoulder=(12.0, 10.0),
    # legs
    l_knee_x=0.115, r_knee_x=-0.125,
    l_ankle=(0.105, -0.395),     # left ankle (x, y): foot flat, shin angled back under the seat
    l_splay=8.0,
    r_ball=(-0.118, -0.345),     # right foot stands on its ball here, further back
    r_heel_lift=36.0,
    r_splay=10.0,
    # right arm: elbow on the left thigh, hand folded under the chin
    r_elbow_u=0.80,              # where along the left thigh (0 hip .. 1 knee) the elbow rests
    r_elbow_side=-0.004,         # ... and how far to the inner side of the thigh's ridge
    r_elbow_h=0.030,             # elbow joint centre above the skin it rests on
    r_hand_az=172.0,             # the hand (wrist to knuckles) points back toward the throat:
    r_hand_el=44.0,              #   heading from straight ahead toward the left, and elevation
    r_hand_roll=8.0,             # roll of the hand about its own length
    r_fingers=[(62, 78, 36, -4), (66, 84, 40, 0), (70, 86, 42, 3), (74, 86, 44, 8)],   # MCP, PIP, DIP, spread
    r_thumb=((6, 24), (-8, 28), (-70, 14)),     # the thumb's three bones: turn toward the thumb side, dip toward the palm
    r_contact_along=0.42,        # where on the first finger joint the chin rests (0 knuckle .. 1 next joint)
    r_contact_mix=0.55,          # between the index (0) and the middle finger (1)
    r_knuckle_h=0.0105,          # the back of the finger above its bone
    chin_gap=0.001,              # the chin sits this far above the fingers (a touch, not a cut)
    # left arm: forearm across the left thigh, hand hanging over the knee
    l_wrist=(-0.004, -0.050, 0.030),  # wrist: beside / ahead of the knee joint, and height above the top of the knee
    l_elbow_out=38.0,            # how far the left elbow swings outward from hanging straight
    l_wrist_flex=52.0,
    l_wrist_dev=6.0,
    l_fingers=[(14, 26, 14, -6), (24, 38, 20, -2), (34, 48, 26, 3), (44, 56, 30, 9)],
    l_thumb=((44, 22), (30, 30), (22, 42)),
)


MUSH_ITERS = 10           # smoothing behind the corrective smooth that follows the skinning (fig2_geom.delta_mush)
RELAX_FOLDS = True        # let the folds of bent elbows and knees settle into smooth webs
FOLD_ITERS = 70           # ... and how far (more = a fuller web)


class Body:
    """Rest-pose measurements the pose needs (joint places, limb lengths, hinge axes, landmarks)."""

    def __init__(self, R):
        self.R = R
        self.rig = rig = Rig(R)
        V, W = R['V'], R['W']
        self.V = V
        c = rig.col
        hf = rig.family('head')
        self.w_head = W[:, hf].sum(axis=1)
        # chin: the point of the head furthest down and forward on the midline
        hm = (self.w_head > 0.6) & (np.abs(V[:, 0]) < 0.012)
        score = V @ np.array([0.0, -0.45, -0.9])
        idx = np.flatnonzero(hm)
        self.chin_i = int(idx[np.argmax(score[idx])])
        self.chin = V[self.chin_i].copy()
        self.side = {}
        for sfx, sg in (('.L', 1.0), ('.R', -1.0)):
            S = {}
            S['hip'] = rig.h('upperleg01' + sfx)
            S['knee'] = rig.h('lowerleg01' + sfx)
            S['ankle'] = rig.h('foot' + sfx)
            S['ball'] = rig.h('toecap' + sfx)
            S['L_thigh'] = np.linalg.norm(S['knee'] - S['hip'])
            S['L_shin'] = np.linalg.norm(S['ankle'] - S['knee'])
            S['knee_axis'] = unit(np.array([1.0, 0, 0]) - unit(S['knee'] - S['hip']) * unit(S['knee'] - S['hip'])[0])
            S['shoulder'] = rig.h('upperarm01' + sfx)
            S['elbow'] = rig.h('lowerarm01' + sfx)
            S['wrist'] = rig.h('wrist' + sfx)
            S['L_upper'] = np.linalg.norm(S['elbow'] - S['shoulder'])
            S['L_fore'] = np.linalg.norm(S['wrist'] - S['elbow'])
            S['elbow_axis'] = unit(np.cross(S['elbow'] - S['shoulder'], S['wrist'] - S['elbow']))
            mcp = {k: rig.h(f'finger{k}-1{sfx}') for k in (2, 3, 4, 5)}
            S['mcp'] = mcp
            n = np.cross(mcp[2] - S['wrist'], mcp[5] - S['wrist'])
            n = unit(n)
            if n @ np.array([-sg, -0.5, 0.0]) < 0:       # the palm faces the body and a little forward
                n = -n
            S['palm_n'] = n
            S['hand_dir'] = unit(mcp[3] - S['wrist'])
            S['hand_side'] = unit(np.cross(S['palm_n'], S['hand_dir']))       # across the knuckles
            self.side[sfx] = S

    def hand_frame(self, sfx):
        S = self.side[sfx]
        x = S['hand_dir']
        z = unit(S['palm_n'] - x * (S['palm_n'] @ x))
        y = np.cross(z, x)
        return np.stack([x, y, z], axis=1)


def _dir(az, el):
    """World direction from heading (0 = straight ahead = -Y, positive toward the figure's left)
    and elevation, in degrees."""
    a, e = math.radians(az), math.radians(el)
    return np.array([math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e)])


def _finger_spec(body, sfx, fingers, thumb, spec):
    rig, S = body.rig, body.side[sfx]
    n = S['palm_n']
    for k, (mcp, pip, dip, spread) in zip((2, 3, 4, 5), fingers):
        b1, b2, b3 = (f'finger{k}-{j}{sfx}' for j in (1, 2, 3))
        d1 = unit(rig.t(b1) - rig.h(b1))
        ax = unit(np.cross(d1, n))
        R1 = rot_axis(ax, math.radians(mcp)) @ rot_axis(n, math.radians(spread) * (1.0 if sfx == '.L' else -1.0))
        spec[b1] = ('rel', R1)
        d2 = unit(rig.t(b2) - rig.h(b2))
        spec[b2] = ('rel', rot_axis(unit(np.cross(d2, n)), math.radians(pip)))
        d3 = unit(rig.t(b3) - rig.h(b3))
        spec[b3] = ('rel', rot_axis(unit(np.cross(d3, n)), math.radians(dip)))
    # thumb: each of its three bones is pointed where it should lie, given in the hand's own
    # terms: `turn` degrees from the direction of the fingers toward the thumb side, and `dip`
    # degrees toward the palm. (A thumb is not a hinge chain; saying where it lies is clearer.)
    radial = unit(S['mcp'][2] - S['mcp'][5])
    radial = unit(radial - S['hand_dir'] * (radial @ S['hand_dir']))
    for j, (turn, dip) in zip((1, 2, 3), thumb):
        b_ = f'finger1-{j}{sfx}'
        d = unit(rig.t(b_) - rig.h(b_))
        tr, dp = math.radians(turn), math.radians(dip)
        want = math.cos(dp) * (math.cos(tr) * S['hand_dir'] + math.sin(tr) * radial) + math.sin(dp) * n
        spec[b_] = ('on', 'wrist' + sfx, rot_between(d, want))


def trunk_spec(body, q):
    """Pelvis, spine, neck, head and collar bones."""
    spec = {}
    heading = rot_axis([0, 0, 1], math.radians(q['lean_heading']))

    def att(a):
        # lean about an axis turned by the heading, then the bone's own turn
        yaw, pitch, roll = a
        Hh = heading
        return Hh @ euler_zxy(0.0, pitch, roll) @ Hh.T @ euler_zxy(yaw, 0.0, 0.0)

    pel = np.array(q['pelvis'], float)
    che = np.array(q['chest'], float)
    names = ('spine05', 'spine04', 'spine03', 'spine02', 'spine01')
    for nme, f in zip(names, q['spine_curve']):
        spec[nme] = ('abs', att(pel + f * (che - pel)))
    spec['root'] = spec['spine05']
    nk = che + np.array(q['neck_rel'], float)
    for nme, f in zip(('neck01', 'neck02', 'neck03'), (0.34, 0.67, 1.0)):
        spec[nme] = ('abs', att(che + f * (nk - che)))
    spec['head'] = ('abs', att(che + np.array(q['head_rel'], float)))
    for sfx, sg, key in (('.L', 1.0, 'l_shoulder'), ('.R', -1.0, 'r_shoulder')):
        fwd, up = q[key]
        # forward: about the vertical; up: about the front-back axis (rest axes, at the collar bone)
        Rm = rot_axis([0, 0, 1], -sg * math.radians(fwd)) @ rot_axis([0, 1, 0], -sg * math.radians(up))
        spec['clavicle' + sfx] = ('rel', Rm)
    return spec


def solve(body, q=None, thigh_top=None, log=None):
    """Returns D, P (see fig2_rig) and a dict of landmarks. thigh_top: optional function
    (u, side) -> world point on the top of the posed left thigh (from the skinned mesh); without
    it the thigh is taken as a round bar."""
    q = dict(POSE if q is None else q)
    rig = body.rig
    L, Rr = body.side['.L'], body.side['.R']
    spec = trunk_spec(body, q)

    # ---- pelvis placement: hips at the chosen place, on the seat
    D, P = rig.fk(spec)
    mid = 0.5 * (P[rig.col['upperleg01.L']] + P[rig.col['upperleg01.R']])
    hip_z = q.get('hip_z', q['seat_top'] + 0.095)
    shift = np.array([0.0, q['hip_y'], hip_z]) - mid
    D, P = rig.fk(spec, shift)

    # ---- legs
    info = {}
    for sfx, S, kx in (('.L', L, q['l_knee_x']), ('.R', Rr, q['r_knee_x'])):
        hip = P[rig.col['upperleg01' + sfx]]
        if sfx == '.L':
            Df = rot_axis([0, 0, 1], math.radians(q['l_splay']))
            ankle = np.array([q['l_ankle'][0], q['l_ankle'][1], S['ankle'][2]])
            Dt = Df
        else:
            Dt = rot_axis([0, 0, 1], math.radians(-q['r_splay']))
            Df = Dt @ rot_axis([1, 0, 0], math.radians(q['r_heel_lift']))
            ball = np.array([q['r_ball'][0], q['r_ball'][1], S['ball'][2]])
            ankle = ball - Df @ (S['ball'] - S['ankle'])
        # knee: on the circle both leg bones allow, at the chosen x, in front and above
        u = unit(ankle - hip)
        dist = min(np.linalg.norm(ankle - hip), (S['L_thigh'] + S['L_shin']) * 0.999)
        xk = (S['L_thigh'] ** 2 - S['L_shin'] ** 2 + dist ** 2) / (2 * dist)
        rk = math.sqrt(max(S['L_thigh'] ** 2 - xk ** 2, 0.0))
        e1 = unit(np.array([0, -1.0, 0.6]) - u * (np.array([0, -1.0, 0.6]) @ u))
        e2 = np.cross(u, e1)
        best, knee = 1e9, None
        for phi in np.linspace(-1.2, 1.2, 961):
            k = hip + u * xk + rk * (math.cos(phi) * e1 + math.sin(phi) * e2)
            if abs(k[0] - kx) < best:
                best, knee = abs(k[0] - kx), k
        axis_w = unit(np.cross(knee - hip, ankle - knee))
        if axis_w[0] < 0:
            axis_w = -axis_w
        spec['upperleg01' + sfx] = ('aim', S['knee'], knee, 0.0, (S['knee_axis'], axis_w))
        spec['lowerleg01' + sfx] = ('aim', S['ankle'], ankle, 0.0, (S['knee_axis'], axis_w))
        spec['foot' + sfx] = ('abs', Df)
        spec['toecap' + sfx] = ('abs', Dt)
        info['knee' + sfx], info['ankle' + sfx], info['hip' + sfx] = knee, ankle, hip.copy()

    # ---- the top of the left thigh, where the right elbow and the left forearm rest
    hipL, kneeL = info['hip.L'], info['knee.L']

    def thigh_point(u_, side_):
        if thigh_top is not None:
            return thigh_top(u_, side_)
        ax = unit(kneeL - hipL)
        lat = unit(np.cross(ax, [0, 0, 1]))
        up = np.cross(lat, ax)
        rad = 0.090 + (0.062 - 0.090) * u_          # a round bar, thinner toward the knee
        return hipL + (kneeL - hipL) * u_ + lat * side_ + up * rad

    # ---- right arm: the hand is set under the chin first, then the elbow is found
    chin = rig.point(D, P, 'head', body.chin)
    hdir = _dir(q['r_hand_az'], q['r_hand_el'])
    # back of the hand up (and a little toward the face); palm down
    up_hint = unit(np.array([0.0, 0.0, 1.0]) - hdir * hdir[2])
    palm_w = -up_hint
    palm_w = rot_axis(hdir, math.radians(q['r_hand_roll'])) @ palm_w
    yw = np.cross(palm_w, hdir)
    Fw = np.stack([hdir, yw, palm_w], axis=1)
    Fr = body.hand_frame('.R')
    Dh = Fw @ Fr.T
    # where the chin rests: the back of the first joint of the index and middle fingers. The
    # fingers are curled first, so the point is carried through their pose.
    fspec = {'wrist.R': ('abs', Dh)}
    _finger_spec(body, '.R', q['r_fingers'], q['r_thumb'], fspec)
    Df, Pf = rig.fk(fspec)
    kk = []
    for k_ in (2, 3):
        b1 = f'finger{k_}-1.R'
        mid = rig.h(b1) + (rig.t(b1) - rig.h(b1)) * q['r_contact_along'] - Rr['palm_n'] * q['r_knuckle_h']
        kk.append(rig.point(Df, Pf, b1, mid) - Pf[rig.col['wrist.R']])
    k_off = kk[0] * (1 - q['r_contact_mix']) + kk[1] * q['r_contact_mix']
    wrist = chin + np.array([0, 0, -q['chin_gap']]) + np.array(q.get('r_contact_off', (0.0, 0.0, 0.0))) - k_off
    sh = P[rig.col['upperarm01.R']]
    c_on = thigh_point(q['r_elbow_u'], q['r_elbow_side'])
    elbow = c_on + np.array([0, 0, q['r_elbow_h']])
    info['r_reach_upper'] = np.linalg.norm(elbow - sh) - Rr['L_upper']
    info['r_reach_fore'] = np.linalg.norm(wrist - elbow) - Rr['L_fore']
    ax_w = unit(np.cross(elbow - sh, wrist - elbow))
    spec['upperarm01.R'] = ('aim', Rr['elbow'], elbow, 0.0, (Rr['elbow_axis'], ax_w))
    spec['lowerarm01.R'] = ('aim', Rr['wrist'], wrist, 0.0, (Rr['elbow_axis'], ax_w))
    spec['wrist.R'] = ('abs', Dh)
    _finger_spec(body, '.R', q['r_fingers'], q['r_thumb'], spec)
    info.update(chin=chin, r_wrist=wrist, r_elbow=elbow, r_shoulder=sh.copy(), r_elbow_contact=c_on)

    # ---- left arm: wrist over the knee, elbow out and back, hand hanging
    shL = P[rig.col['upperarm01.L']]
    ktop = thigh_point(1.0, 0.0)
    wristL = np.array([kneeL[0] + q['l_wrist'][0], kneeL[1] + q['l_wrist'][1], ktop[2] + q['l_wrist'][2]])
    down = np.array([0, 0, -1.0])
    out = rot_axis(unit(wristL - shL), math.radians(q['l_elbow_out'])) @ down
    elbowL = two_bone(shL, wristL, L['L_upper'], L['L_fore'], out)
    ax_w = unit(np.cross(elbowL - shL, wristL - elbowL))
    spec['upperarm01.L'] = ('aim', L['elbow'], elbowL, 0.0, (L['elbow_axis'], ax_w))
    spec['lowerarm01.L'] = ('aim', L['wrist'], wristL, 0.0, (L['elbow_axis'], ax_w))
    info.update(l_wrist=wristL, l_elbow=elbowL, l_shoulder=shL.copy())

    D, P = rig.fk(spec, shift)

    # the forearms turn (pronation) partly along their length: the lower half follows the hand
    for sfx in ('.R',):
        Dl = D[rig.col['lowerarm01' + sfx]]
        f_axis = unit(wrist - elbow)
        tw = swing_twist(Dh @ Dl.T, f_axis)
        spec['lowerarm02' + sfx] = ('abs', rot_axis(f_axis, 0.65 * tw) @ Dl)
        spec['lowerarm01' + sfx] = ('abs', rot_axis(f_axis, 0.15 * tw) @ Dl)
        info['r_forearm_twist'] = math.degrees(tw)
    # left hand: palm down on the knee, bent at the wrist, fingers relaxed
    Dl = D[rig.col['lowerarm01.L']]
    f_axis = unit(wristL - elbowL)
    palm_now = Dl @ L['palm_n']
    want = unit(np.array([0, 0.25, -1.0]) - f_axis * (np.array([0, 0.25, -1.0]) @ f_axis))
    have = unit(palm_now - f_axis * (palm_now @ f_axis))
    tw = math.atan2(np.cross(have, want) @ f_axis, have @ want)
    info['l_forearm_twist'] = math.degrees(tw)
    D2 = rot_axis(f_axis, tw) @ Dl
    spec['lowerarm02.L'] = ('abs', rot_axis(f_axis, 0.7 * tw) @ Dl)
    spec['lowerarm01.L'] = ('abs', rot_axis(f_axis, 0.2 * tw) @ Dl)
    ax_flex = unit(np.cross(L['hand_dir'], L['palm_n']))
    spec['wrist.L'] = ('abs', D2 @ rot_axis(ax_flex, math.radians(q['l_wrist_flex'])) @ rot_axis(L['palm_n'], math.radians(q['l_wrist_dev'])))
    _finger_spec(body, '.L', q['l_fingers'], q['l_thumb'], spec)

    D, P = rig.fk(spec, shift)
    info['spec'] = spec
    info['shift'] = shift
    return D, P, info


# what the fit may change to make the contacts close, and how willingly (one sigma)
FIT = [('chest', 0, 7.0), ('chest', 1, 5.0), ('chest', 2, 4.0), ('neck_rel', 1, 7.0), ('head_rel', 1, 7.0),
       ('r_shoulder', 0, 7.0), ('r_shoulder', 1, 5.0), ('r_elbow_u', None, 0.07), ('r_hand_el', None, 10.0),
       ('r_hand_az', None, 10.0), ('lean_heading', None, 5.0)]


def fit(body, q=None, thigh_top=None, log=None):
    """Adjust the trunk, neck, right shoulder and right hand as little as possible from the
    written pose so that the right arm closes exactly: elbow on the thigh, hand under the chin."""
    from fig2_geom import least_squares
    q0 = dict(POSE if q is None else q)

    def apply(x):
        qq = dict(q0)
        for (key, i, sg), xv in zip(FIT, x):
            if i is None:
                qq[key] = q0[key] + xv * sg
            else:
                a = list(qq[key])
                a[i] = q0[key][i] + xv * sg
                qq[key] = tuple(a)
        return qq

    def res(x):
        D, P, info = solve(body, apply(x), thigh_top)
        hard = np.array([info['r_reach_upper'], info['r_reach_fore']]) / 0.0008
        return np.concatenate([hard, x])
    x = least_squares(res, np.zeros(len(FIT)), iters=60)
    qq = apply(x)
    D, P, info = solve(body, qq, thigh_top)
    if log:
        log('  fit: ' + ', '.join(f'{k}{"" if i is None else [i]} {xv * sg:+.1f}' if sg > 1 else f'{k} {xv * sg:+.3f}' for (k, i, sg), xv in zip(FIT, x)))
        log(f"  reach left over: upper arm {info['r_reach_upper'] * 1000:+.2f} mm, forearm {info['r_reach_fore'] * 1000:+.2f} mm")
    return qq, D, P, info


def pose_body(R, seat_z, log=print, rounds=7):
    """The whole pose with its contacts closed on the real surface: returns the posed vertices
    (same order as the rest body), the pose numbers used and a dict of measurements.
    seat_z(y): height of the unloaded seat cushion's top."""
    from mathutils import Vector
    from mathutils.bvhtree import BVHTree
    from fig2_geom import Topo, delta_mush
    body = Body(R)
    rig = body.rig
    V0, F, W, names = R['V'], R['F'], R['W'], R['names']
    topo = Topo(len(V0), F)

    def wsum(*pre):
        return W[:, [i for i, n in enumerate(names) if n.startswith(pre)]].sum(axis=1)

    def faces_in(mask):
        return [f for f in F if mask[f].all()]

    m_legL = (wsum('upperleg01.L', 'upperleg02.L', 'lowerleg01.L', 'lowerleg02.L') > 0.5)
    m_seat = (wsum('spine05', 'root', 'pelvis', 'upperleg') > 0.5)
    m_elbR = (wsum('upperarm02.R', 'lowerarm01.R') > 0.5)
    m_handR = (wsum('finger2-', 'finger3-', 'finger4-', 'finger5-', 'metacarpal', 'wrist.R') > 0.5) & (V0[:, 0] < 0)
    m_foreL = (wsum('lowerarm01.L', 'lowerarm02.L', 'wrist.L') > 0.5)
    m_head = body.w_head > 0.5
    m_handL = (wsum('finger', 'metacarpal') > 0.5) & (V0[:, 0] > 0)
    f_legL, f_head = faces_in(m_legL), faces_in(m_head)

    def sdist(bvh, pts):
        out = np.full(len(pts), 1.0)
        for i, p in enumerate(pts):
            loc, nrm, idx, dist = bvh.find_nearest(Vector(p))
            if loc is not None:
                out[i] = dist if (Vector(p) - loc).dot(nrm) >= 0 else -dist
        return out

    qd = dict(POSE)
    thigh_top = None
    meas = {}
    for rnd in range(rounds):
        q, D, P, info = fit(body, qd, thigh_top, log=None)
        V = delta_mush(V0, skin_dq(rig, V0, D, P), topo, iters=MUSH_ITERS)
        # --- the seat
        on = m_seat & (V[:, 1] > -0.250)
        clear = float((V[on, 2] - np.array([seat_z(y) for y in V[on, 1]])).min())
        qd['hip_z'] = qd.get('hip_z', qd['seat_top'] + 0.095) + (-qd['seat_sink'] - clear)
        # --- the left thigh as it really is
        bvh_leg = BVHTree.FromPolygons([tuple(p) for p in V], f_legL)
        hipL, kneeL = info['hip.L'].copy(), info['knee.L'].copy()

        def thigh_top(u_, side_, hipL=hipL, kneeL=kneeL, bvh_leg=bvh_leg):
            ax = unit(kneeL - hipL)
            lat = unit(np.cross(ax, [0, 0, 1]))
            p = hipL + (kneeL - hipL) * u_ + lat * side_
            hit = bvh_leg.ray_cast(Vector((p[0], p[1], p[2] + 0.4)), Vector((0, 0, -1)))
            return np.array(hit[0][:]) if hit[0] is not None else p + np.array([0, 0, 0.07])
        # --- right elbow on the thigh
        near = m_elbR & (np.linalg.norm(V - info['r_elbow'], axis=1) < 0.075)
        gaps = []
        for p in V[near]:
            hit = bvh_leg.ray_cast(Vector((p[0], p[1], p[2] + 0.3)), Vector((0, 0, -1)))
            if hit[0] is not None:
                gaps.append(p[2] - hit[0].z)
        gap_e = min(gaps) if gaps else 0.0
        qd['r_elbow_h'] = qd['r_elbow_h'] - (gap_e + 0.0012)
        # --- chin on the fingers
        bvh_head = BVHTree.FromPolygons([tuple(p) for p in V], f_head)
        d_chin = float(sdist(bvh_head, V[m_handR]).min())
        qd['chin_gap'] = qd['chin_gap'] + (-0.0006 - d_chin)
        # --- left forearm on the knee
        d_fore = float(sdist(bvh_leg, V[m_foreL]).min())
        lw = list(qd['l_wrist'])
        lw[2] += 1.5 * (-0.0010 - d_fore)
        qd['l_wrist'] = tuple(lw)
        # --- the left hand hangs clear of the knee and shin
        d_hand = float(sdist(bvh_leg, V[m_handL]).min())
        if d_hand < 0.0015:
            qd['l_wrist_flex'] = qd['l_wrist_flex'] - min(8.0, 1.0 + 900.0 * (0.0015 - d_hand))
        meas = dict(seat_clear=clear, elbow_gap=gap_e, chin_gap=d_chin, forearm_gap=d_fore, hand_gap=d_hand)
        log(f"  contacts, round {rnd + 1}: seat {clear * 1000:+.1f} mm, elbow on thigh {gap_e * 1000:+.1f}, "
            f"chin on fingers {d_chin * 1000:+.1f}, forearm on knee {d_fore * 1000:+.1f}, left hand clear by {d_hand * 1000:+.1f}; "
            f"arm closes to {info['r_reach_upper'] * 1000:+.2f} / {info['r_reach_fore'] * 1000:+.2f} mm")
    # the folds of the bent elbows and knees: skinning leaves a sharp crease where the two
    # limbs press into each other. The surface there is let out into a smooth web (it becomes
    # the flexible under-layer between the shells).
    from fig2_geom import fill_folds, taubin
    wfold = np.zeros(len(V))
    for sfx in (('.L', '.R') if RELAX_FOLDS else ()):
        for a, b, c_, reach in (('upperarm01', 'lowerarm01', 'wrist', 0.105), ('upperleg01', 'lowerleg01', 'foot', 0.150)):
            A_, B_, C_ = P[rig.col[a + sfx]], P[rig.col[b + sfx]], P[rig.col[c_ + sfx]]
            ins = unit(0.5 * (A_ + C_) - B_)
            rel = V - B_
            dd = np.linalg.norm(rel, axis=1)
            limb = (W[:, rig.col[a + sfx]] + W[:, rig.col[b + sfx]] + W[:, rig.col[a[:-1] + '2' + sfx]] + W[:, rig.col[b[:-1] + '2' + sfx]]) > 0.5
            wk = limb * smoothstep(-0.012, 0.020, rel @ ins) * (1.0 - smoothstep(0.70 * reach, reach, dd))
            wfold = np.maximum(wfold, wk)
        # the toes: the right foot stands on its ball, so the toe cap bends up against the foot
        # and its top creases where it meets the instep
        A_, B_ = P[rig.col['foot' + sfx]], P[rig.col['toecap' + sfx]]
        C_ = B_ + D[rig.col['toecap' + sfx]] @ (rig.t('toecap' + sfx) - rig.h('toecap' + sfx))
        ins = unit(0.5 * (A_ + C_) - B_)
        rel = V - B_
        limb = (W[:, rig.col['foot' + sfx]] + W[:, rig.col['toecap' + sfx]]) > 0.5
        wk = limb * smoothstep(-0.006, 0.012, rel @ ins) * (1.0 - smoothstep(0.035, 0.055, np.linalg.norm(rel, axis=1)))
        wfold = np.maximum(wfold, wk)
    if wfold.max() > 0:
        V = fill_folds(V, topo, wfold, iters=FOLD_ITERS)
        V = taubin(V, topo, 12, 0.5, -0.52, weight=wfold)        # and the last pinched vertices are eased
    # both feet stand on the floor: nothing of them below it
    foot = wsum('foot', 'toecap') > 0.3
    under = foot & (V[:, 2] < 0.0)
    if log and under.any():
        for sfx, sg in (('left', 1), ('right', -1)):
            m = under & (np.sign(V[:, 0]) == sg)
            if m.any():
                log(f'  {sfx} foot: {int(m.sum())} points below the floor, deepest {-V[m, 2].min() * 1000:.1f} mm, '
                    f'at {np.round(V[m][np.argmin(V[m, 2])], 3)}')
    V[foot, 2] = np.maximum(V[foot, 2], 0.0)
    info['meas'] = meas
    return V, q, D, P, info, body


CALM_ITERS = 20           # smoothing of the posed surface after subdivision (calm_subdivided)


def calm_subdivided(P1, faces, W1, names, keep=None, iters=None):
    """The posed surface once more, after subdivision and before the seams are cut: a few steps
    of smoothing across the surface (cotangent weights, so mesh density leaves no mark). It takes
    out what only shows at this resolution: the small dimples subdivision leaves where five or six
    faces meet (the corners of the patches that replaced chest, navel and toes), and what is left
    of the skinning's creases. Hands keep their knuckles; `keep` (0..1 per point) is left alone."""
    from fig2_geom import Topo, smooth_normal_cot
    iters = CALM_ITERS if iters is None else iters
    if iters <= 0:
        return P1
    hand = W1[:, [i for i, n in enumerate(names) if n.startswith(('finger', 'metacarpal'))]].sum(axis=1)
    w = 1.0 - smoothstep(0.2, 0.6, hand)
    if keep is not None:
        w = w * (1.0 - keep)
    topo = Topo(len(P1), faces)
    return smooth_normal_cot(P1, topo, iters, 0.5, -0.53, weight=w)
