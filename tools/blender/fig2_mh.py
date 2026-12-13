# fig2_mh.py — reads the MakeHuman base (CC0) from assets-src/third_party/makehuman
# and turns it into plain arrays: no MakeHuman / MPFB code is run, only its data is read.
#
#   base.obj                 the hm08 base mesh (decimetres, +Y up, the character faces +Z)
#   targets/*.target.gz      shape offsets ("index dx dy dz" per line, same units): the six
#                            young families, and the leaner builds of the universal young body
#   rig.default.json         163 bones; heads and tails are tied to the mesh (joint cubes,
#                            single vertices or means of vertices), so they follow the shape
#   weights.default.json     skin weights per bone
#   basemesh_vertex_groups.json   which vertices are the body, the helpers, each joint cube
#
# Everything returned is in Blender's frame: metres, +Z up, the character faces -Y and its
# left side is +X.
import os, json, gzip
import numpy as np

N_BODY = 13380            # vertices 0..13379 are the body; the rest are helpers and joint cubes
SCALE = 0.1


def _to_blender(v):
    out = np.empty_like(v)
    out[:, 0] = v[:, 0] * SCALE
    out[:, 1] = -v[:, 2] * SCALE
    out[:, 2] = v[:, 1] * SCALE
    return out


def read_obj(path):
    verts, faces, groups, g = [], [], [], ''
    with open(path, 'r') as fh:
        for line in fh:
            if line.startswith('v '):
                p = line.split()
                verts.append((float(p[1]), float(p[2]), float(p[3])))
            elif line.startswith('g '):
                g = line[2:].strip()
            elif line.startswith('f '):
                idx = [int(tok.split('/')[0]) - 1 for tok in line.split()[1:]]
                faces.append(idx)
                groups.append(g)
    return np.array(verts, dtype=np.float64), faces, groups


def read_target(path, n):
    d = np.zeros((n, 3), dtype=np.float64)
    opener = gzip.open if path.endswith('.gz') else open
    with opener(path, 'rt') as fh:
        for line in fh:
            line = line.strip()
            if not line or line[0] == '#':
                continue
            p = line.split()
            d[int(p[0])] = (float(p[1]), float(p[2]), float(p[3]))
    return d


def load_human(root, targets):
    """targets: {file name without .target.gz: weight}. Returns a dict of arrays."""
    v, faces, groups = read_obj(os.path.join(root, 'base.obj'))
    n = len(v)
    for name, w in targets.items():
        if abs(w) < 1e-9:
            continue
        v = v + w * read_target(os.path.join(root, 'targets', name + '.target.gz'), n)
    vb = _to_blender(v)

    body_faces = [f for f, g in zip(faces, groups) if g == 'body' or (max(f) < N_BODY and not g.startswith(('helper', 'joint')))]
    vg = json.load(open(os.path.join(root, 'basemesh_vertex_groups.json')))

    def group_verts(name):
        out = []
        for a, b in vg[name]:
            out.extend(range(a, b + 1))
        return out

    # --- rig ---
    rig = json.load(open(os.path.join(root, 'rig.default.json')))

    def point(spec):
        s = spec['strategy']
        if s == 'CUBE':
            return vb[group_verts(spec['cube_name'])].mean(axis=0)
        if s == 'VERTEX':
            return vb[spec['vertex_index']].copy()
        if s == 'MEAN':
            return vb[spec['vertex_indices']].mean(axis=0)
        if s == 'XYZ':
            return np.array(spec['default_position'], dtype=float)
        raise ValueError(s)

    bones = {}
    for name, b in rig.items():
        bones[name] = dict(head=point(b['head']), tail=point(b['tail']), roll=float(b['roll']),
                           parent=b.get('parent') or None)

    wj = json.load(open(os.path.join(root, 'weights.default.json')))['weights']
    weights = {}
    for name, lst in wj.items():
        a = np.array([(i, w) for i, w in lst if i < N_BODY], dtype=np.float64).reshape(-1, 2)
        weights[name] = (a[:, 0].astype(np.int64), a[:, 1])

    joints = {k: vb[group_verts(k)].mean(axis=0) for k in vg if k.startswith('joint-')}
    return dict(verts=vb[:N_BODY].copy(), all_verts=vb, faces=body_faces, bones=bones, weights=weights, joints=joints)


def mix(male=0.5, muscle=0.5, weight=0.5):
    """An even mix of the three "young" shape families, `male` of it male and the rest female.

    muscle and weight are MakeHuman's own scales: 0.5 is the average build, 0 the least. Below 0.5
    the 'minmuscle' / 'minweight' shapes are blended in, bilinearly, the way MakeHuman combines them
    (its average-average shape is the base itself). Above-average builds are not wired up here."""
    assert 0.0 <= muscle <= 0.5 and 0.0 <= weight <= 0.5, 'only average and leaner builds are available'
    out = {}
    for fam in ('african', 'asian', 'caucasian'):
        out[f'{fam}-female-young'] = (1.0 - male) / 3.0
        out[f'{fam}-male-young'] = male / 3.0
    lm, lw = 1.0 - 2.0 * muscle, 1.0 - 2.0 * weight          # how much of the 'min' shapes
    for sex, share in (('female', 1.0 - male), ('male', male)):
        out[f'universal-{sex}-young-minmuscle-minweight'] = share * lm * lw
        out[f'universal-{sex}-young-minmuscle-averageweight'] = share * lm * (1.0 - lw)
        out[f'universal-{sex}-young-averagemuscle-minweight'] = share * (1.0 - lm) * lw
    return out


NEUTRAL = mix(0.5)
