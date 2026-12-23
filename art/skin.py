"""Bake skin textures for the performer hand.

blender --background --factory-startup --python skin.py -- <hand.dat> <output folder> [--cpu]

Builds the hand from hand.dat, cuts a seam along the sides of the hand and fingers, unwraps
the back and the palm as two islands, bakes procedural skin into 2048 px colour, tangent
normal and roughness maps, writes the UV mesh and renders a preview. Only bpy and numpy.
"""
import gzip
import math
import os
import struct
import sys
import time
import traceback

import bpy
import numpy as np

TEX = 2048
MARGIN = 6
QUALITY = 88
BAKE_SAMPLES = {'color': 4, 'roughness': 4, 'normal': 12}
PREVIEW_SAMPLES = 64
PREVIEW_SIZE = 900
UNWRAP_ITERATIONS = 4
BUDGET_S = 180

# Bone rest points from art/performer/rig.py (`chain`), knuckle first, pad centre last.
# hand.dat holds the positions after rig.py multiplied them by SCALE.
SCALE = np.array([1.008, .965, .964])
CHAIN = np.array([
    [[-29, -10, -36], [-62.7, -18.6, -68.2], [-75.3, -23.3, -90.8], [-85.5, -25.1, -102.8]],
    [[-33.9, 3.2, -100.4], [-45.0, .7, -141.6], [-51.1, -7.1, -167], [-52.9, -10.9, -181.6]],
    [[-10.8, 4.4, -102.5], [-14.1, 1.5, -149.1], [-17.3, -7.8, -179.9], [-18.2, -12.8, -196.6]],
    [[11.3, 1.1, -98.8], [13.6, -2.6, -146.1], [12.9, -13.2, -170], [12, -19, -186.1]],
    [[31.3, -4.5, -90.8], [43.8, -10.9, -128.7], [48.3, -15.9, -145.7], [50.6, -19.4, -159.3]],
], dtype=float)

# Linear albedo values. BASE is a medium warm tan (about sRGB 178 139 115).
BASE = (0.45, 0.26, 0.17)
PALM = (0.55, 0.33, 0.25)
FLUSH = (0.58, 0.23, 0.17)
SALLOW = (0.47, 0.31, 0.17)
PALE = (0.52, 0.34, 0.25)
VEIN = (0.24, 0.30, 0.30)
FRECKLE = (0.31, 0.16, 0.10)
CUTICLE = (0.50, 0.23, 0.18)
NAIL_BED = (0.58, 0.31, 0.27)
LUNULA = (0.66, 0.50, 0.45)
FREE_EDGE = (0.74, 0.68, 0.58)

# Visible lunula length per digit in mm, thumb first; its strength scales with it.
LUNULA_MM = (3.2, 1.6, 1.3, 1.0, .6)

ATTRS = ('sk_nail', 'sk_vein', 'sk_back', 'sk_flush', 'sk_pale', 'sk_tip', 'sk_dors', 'cr_a_d',
         'cr_a_m', 'cr_b_d', 'cr_b_m', 'cr_c_d', 'cr_c_m', 'nail_t', 'nail_d', 'nail_s', 'nail_l')

T0 = time.time()


def log(msg):
    print(f'[skin {time.time() - T0:6.1f}s] {msg}', flush=True)


# ---------------------------------------------------------------- input and features

def read_hand(path):
    with open(path, 'rb') as fh:
        raw = gzip.decompress(fh.read())
    n, m = struct.unpack_from('<II', raw, 0)
    need = 8 + 48 * n + 2 * m
    if len(raw) < need or m % 3:
        raise ValueError(f'{path}: expected {need} bytes for {n} vertices, got {len(raw)}')
    pos = np.frombuffer(raw, '<f4', 3 * n, 8).reshape(n, 3).astype(np.float64)
    nor = np.frombuffer(raw, '<f4', 3 * n, 8 + 12 * n).reshape(n, 3).astype(np.float64)
    skin = np.frombuffer(raw, 'u1', 4 * n, 8 + 44 * n).reshape(n, 4) / 255.0
    tri = np.frombuffer(raw, '<u2', m, 8 + 48 * n).astype(np.int64).reshape(-1, 3)
    if tri.max() >= n:
        raise ValueError('index out of range in hand.dat')
    return pos, unit(nor), skin, tri


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)


def ramp(t):
    a = np.clip(t, 0, 1)
    return a * a * (3 - 2 * a)


def gauss(d, w):
    return np.exp(-np.square(d / w))


def seg_dist(p, a, b):
    ab = b - a
    t = np.clip((p - a) @ ab / (ab @ ab), 0, 1)
    return np.linalg.norm(p - (a + t[:, None] * ab), axis=1)


def features(pos, nor, skin):
    """Per-vertex fields for the shader, plus a dorsal score used to place the seam."""
    C = CHAIN * SCALE
    n = len(pos)
    z = pos[:, 2]
    nail, vein, back = skin[:, 0], skin[:, 1], skin[:, 3]
    up = np.array([0., 1., 0.])
    axis = unit(C[:, 1:] - C[:, :-1])
    dtip = np.linalg.norm(pos[:, None] - C[None, :, 3], axis=2)
    near = dtip.argmin(1)

    # The nail normal tells which way the back of each finger faces, which matters for the
    # thumb and the curled fingertips where world up is a poor guide.
    dn = np.zeros((5, 3))
    for i in range(5):
        sel = (near == i) & (nail > .5) & (dtip[:, i] < 30)
        dn[i] = unit(nor[sel].mean(0)) if sel.sum() >= 3 else up

    seg = np.stack([seg_dist(pos, C[i, k], C[i, k + 1]) for i in range(5) for k in range(3)], 1)
    flat = seg.argmin(1)
    fi, fk = flat // 3, flat % 3
    rdist = seg[np.arange(n), flat]
    along = ((pos - C[fi, 0]) * axis[fi, 0]).sum(1)
    start = np.where(fi == 0, 5., 0.)
    span = np.where(fi == 0, 20., 15.)
    w = ramp((along - start) / span) * ramp((24 - rdist) / 8)
    a = axis[fi, fk]
    dd = unit(dn[fi] - (dn[fi] * a).sum(1, keepdims=True) * a)
    dorsal = unit((1 - w)[:, None] * up + w[:, None] * dd)
    score = (nor * dorsal).sum(1)

    def dist(p):
        return np.linalg.norm(pos - p, axis=1)

    def spot(centre, facing, width):
        # A patch on the skin above a joint: lateral distance from the joint, limited to the
        # side that faces `facing`, so neighbouring knuckles stay separate.
        delta = pos - centre
        h = delta @ facing
        lateral = np.linalg.norm(delta - h[:, None] * facing, axis=1)
        return gauss(lateral, width) * ramp(h / 6) * ramp((nor @ facing - .2) / .4)

    knuckle = sum(spot(C[i, 0], up, 7) for i in range(1, 5)) + .8 * spot(C[0, 1], dn[0], 7)
    fjoint = sum(gauss(dist(C[i, 1]), 9) + .8 * gauss(dist(C[i, 2]), 8) for i in range(1, 5))
    fjoint = fjoint + gauss(dist(C[0, 2]), 8)
    tip = sum(gauss(dist(C[i, 3] + 3 * axis[i, 2]), 10) for i in range(5))
    infinger = np.max([ramp(((pos - C[i, 0]) @ axis[i, 0]) / 10) *
                       ramp((20 - seg[:, 3 * i:3 * i + 3].min(1)) / 6) for i in range(1, 5)], 0)
    region = ramp((z + 95) / 15) * ramp((15 - z) / 25) * (1 - infinger)
    side = ramp((np.abs(nor[:, 0]) - .35) / .4) * region
    palm = ramp((-nor[:, 1] - .1) / .5) * region
    flush = .5 * knuckle + .5 * fjoint + .65 * tip + .45 * side + .25 * palm

    # Extensor tendons, the same paths rig.py raises in the geometry.
    v0 = pos / SCALE
    pale = np.zeros(n)
    for i, j in enumerate(CHAIN[1:]):
        t = v0[:, 2] / j[0, 2]
        off = j[0, 0] * (.43 + .56 * t) + np.sin(t * 6 + i) * 1.52
        width = 4.13 + .73 * np.sin(t * 4.4 + i)
        pale += gauss(v0[:, 0] - off, width) * gauss(v0[:, 2] + 54 + i * 5, 55)

    def crease_set(specs, radius, centre, reach):
        # Signed distance along the bone from the nearest joint of the set, bowed a little
        # toward the tip at the sides, and a mask that limits it to that joint.
        best = np.full(n, np.inf)
        d_out = np.zeros(n)
        m_out = np.zeros(n)
        for i, k, strength in specs:
            ax = unit(C[i, k + 1] - C[i, k - 1]) if k > 0 else axis[i, 0]
            sd = unit(np.cross(ax, dn[i]))
            delta = pos - C[i, k]
            d = delta @ ax
            lat = delta @ sd
            radial = np.linalg.norm(delta - d[:, None] * ax, axis=1)
            take = np.linalg.norm(delta, axis=1) < best
            best[take] = np.linalg.norm(delta, axis=1)[take]
            d_out[take] = (d - .012 * lat * lat)[take]
            m_out[take] = (strength * gauss(radial, radius) * gauss(d - centre, reach))[take]
        return d_out, m_out

    # Middle joints carry the strongest creases; the thumb's middle joint is its MCP.
    cr_a = crease_set([(i, 1, 1.0) for i in range(1, 5)] + [(0, 1, .75)], 12, 0, 12)
    cr_b = crease_set([(i, 2, .6) for i in range(1, 5)] + [(0, 2, .85)], 12, 0, 12)
    cr_c = crease_set([(i, 0, .35) for i in range(1, 5)], 16, 6, 18)

    # Nail coordinates in mm: from the proximal end, to the distal end, and the lunula length.
    nail_t = np.full(n, -5.)
    nail_d = np.full(n, 30.)
    nail_s = np.zeros(n)
    nail_l = np.zeros(n)
    for i in range(5):
        region_i = (near == i) & (dtip[:, i] < 28)
        core = region_i & (nail > .5)
        if core.sum() < 3:
            continue
        ax = axis[i, 2]
        sd = unit(np.cross(ax, dn[i]))
        proj = (pos - C[i, 2]) @ ax
        lat = (pos - C[i, 2]) @ sd
        t0, t1 = proj[core].min(), proj[core].max()
        mid = .5 * (lat[core].min() + lat[core].max())
        half = max(.5 * (lat[core].max() - lat[core].min()), 1e-3)
        nail_t[region_i] = np.clip(proj[region_i] - t0, -5, 30)
        nail_d[region_i] = np.clip(t1 - proj[region_i], -5, 30)
        nail_s[region_i] = np.clip((lat[region_i] - mid) / half, -1.5, 1.5)
        nail_l[region_i] = LUNULA_MM[i]

    attrs = {
        'sk_nail': nail, 'sk_vein': vein, 'sk_back': back,
        'sk_flush': np.clip(flush, 0, 1), 'sk_pale': np.clip(pale * back, 0, 1),
        'sk_tip': np.clip(tip, 0, 1),
        'cr_a_d': cr_a[0], 'cr_a_m': cr_a[1], 'cr_b_d': cr_b[0], 'cr_b_m': cr_b[1],
        'cr_c_d': cr_c[0], 'cr_c_m': cr_c[1], 'nail_t': nail_t, 'nail_s': nail_s,
        'nail_d': nail_d, 'nail_l': nail_l, 'sk_dors': ramp((score + .2) / .5),
    }
    return attrs, score


# ---------------------------------------------------------------- mesh, seams and UVs

def build_object(pos, nor, tri, attrs):
    mesh = bpy.data.meshes.new('hand')
    n, m = len(pos), tri.size
    mesh.vertices.add(n)
    mesh.vertices.foreach_set('co', pos.astype(np.float32).ravel())
    mesh.loops.add(m)
    mesh.loops.foreach_set('vertex_index', tri.astype(np.int32).ravel())
    mesh.polygons.add(len(tri))
    mesh.polygons.foreach_set('loop_start', np.arange(0, m, 3, dtype=np.int32))
    mesh.update(calc_edges=True)
    if mesh.validate(verbose=False):
        log('warning: Blender repaired invalid geometry in hand.dat')
    try:
        mesh.shade_smooth()
    except AttributeError:
        mesh.polygons.foreach_set('use_smooth', [True] * len(mesh.polygons))
    try:
        mesh.normals_split_custom_set_from_vertices(nor.tolist())
    except Exception as exc:  # the bake still works with computed normals
        log(f'warning: custom normals not set ({exc})')
    for name in ATTRS:
        attr = mesh.attributes.new(name, 'FLOAT', 'POINT')
        attr.data.foreach_set('value', np.ascontiguousarray(attrs[name], dtype=np.float32))
    obj = bpy.data.objects.new('hand', mesh)
    bpy.context.scene.collection.objects.link(obj)
    # File space is y up with the fingers along -z. Turn it so the back faces +Z in Blender.
    obj.rotation_euler = (math.pi / 2, 0, 0)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    return obj


def mesh_triangles(mesh):
    nl, nf = len(mesh.loops), len(mesh.polygons)
    lv = np.empty(nl, np.int32)
    mesh.loops.foreach_get('vertex_index', lv)
    starts = np.empty(nf, np.int32)
    totals = np.empty(nf, np.int32)
    mesh.polygons.foreach_get('loop_start', starts)
    mesh.polygons.foreach_get('loop_total', totals)
    if np.any(totals != 3):
        raise RuntimeError('the hand mesh must be all triangles')
    corners = starts[:, None] + np.arange(3)[None, :]
    return lv, corners


def face_pairs(mesh, corners):
    """Faces sharing each manifold edge, and that edge's index."""
    le = np.empty(len(mesh.loops), np.int32)
    mesh.loops.foreach_get('edge_index', le)
    e = le[corners].ravel()
    f = np.repeat(np.arange(len(corners)), 3)
    order = np.argsort(e, kind='stable')
    cnt = np.bincount(e, minlength=len(mesh.edges))
    first = (np.cumsum(cnt) - cnt)
    two = np.nonzero(cnt == 2)[0]
    a = f[order][first[two]]
    b = f[order][first[two] + 1]
    return a, b, two


def components(nf, a, b):
    lab = np.arange(nf)
    for _ in range(100000):
        m = np.minimum(lab[a], lab[b])
        new = lab.copy()
        np.minimum.at(new, a, m)
        np.minimum.at(new, b, m)
        new = new[new]
        if np.array_equal(new, lab):
            return lab
        lab = new
    raise RuntimeError('component labelling did not converge')


def mark_seams(obj, score):
    mesh = obj.data
    lv, corners = mesh_triangles(mesh)
    tri = lv[corners]
    nf = len(tri)
    a, b, edges = face_pairs(mesh, corners)
    fs = score[tri].mean(1)
    for _ in range(4):  # smooth so the seam runs cleanly along the side
        acc, cnt = fs.copy(), np.ones(nf)
        np.add.at(acc, a, fs[b])
        np.add.at(acc, b, fs[a])
        np.add.at(cnt, a, 1)
        np.add.at(cnt, b, 1)
        fs = acc / cnt
    label = fs > 0
    for _ in range(20):  # one connected island per side: flip stray patches
        same = label[a] == label[b]
        lab = components(nf, a[same], b[same])
        changed = False
        for cls in (True, False):
            member = label == cls
            if not member.any():
                raise RuntimeError('seam split left one side empty')
            roots, counts = np.unique(lab[member], return_counts=True)
            if len(roots) > 1:
                label[member & (lab != roots[counts.argmax()])] = not cls
                changed = True
                break
        if not changed:
            break
    seam = np.zeros(len(mesh.edges), bool)
    seam[edges[label[a] != label[b]]] = True
    mesh.edges.foreach_set('use_seam', seam.tolist())
    keep = label[a] == label[b]
    islands = len(np.unique(components(nf, a[keep], b[keep])))
    log(f'seam: {int(seam.sum())} edges, back {int(label.sum())} faces, '
        f'palm {int((~label).sum())} faces, {islands} islands')


def call_first(label, attempts):
    errors = []
    for kwargs in attempts:
        try:
            return kwargs, label(**kwargs)
        except (TypeError, RuntimeError) as exc:
            errors.append(str(exc))
    raise RuntimeError('; '.join(errors))


def unwrap(obj):
    mesh = obj.data
    uv = mesh.uv_layers.new(name='UVMap')
    mesh.uv_layers.active = uv
    uv.active_render = True
    scene = bpy.context.scene
    scene.tool_settings.use_uv_select_sync = True
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    # Minimum stretch converges well within a few iterations on two islands; the default ten
    # take most of the run time.
    used, _ = call_first(bpy.ops.uv.unwrap, [
        dict(method='MINIMUM_STRETCH', fill_holes=True, correct_aspect=True, margin=0.0,
             iterations=UNWRAP_ITERATIONS),
        dict(method='MINIMUM_STRETCH', fill_holes=True, correct_aspect=True, margin=0.0),
        dict(method='ANGLE_BASED', fill_holes=True, correct_aspect=True, margin=0.0),
    ])
    log(f'unwrap: {used["method"]}, {used.get("iterations", "default")} iterations')
    bpy.ops.uv.average_islands_scale()
    frac = MARGIN / TEX
    call_first(bpy.ops.uv.pack_islands, [
        dict(rotate=True, shape_method='CONCAVE', margin_method='FRACTION', margin=frac),
        dict(rotate=True, margin_method='FRACTION', margin=frac),
        dict(rotate=True, margin=frac),
    ])
    bpy.ops.object.mode_set(mode='OBJECT')


def loop_uvs(mesh):
    buf = np.empty(len(mesh.loops) * 2, np.float32)
    layer = mesh.uv_layers['UVMap']
    try:
        layer.uv.foreach_get('vector', buf)
    except AttributeError:
        layer.data.foreach_get('uv', buf)
    return buf.reshape(-1, 2).astype(np.float64)


def write_uv_mesh(obj, pos, path):
    mesh = obj.data
    lv, corners = mesh_triangles(mesh)
    uv = loop_uvs(mesh)
    q = np.round(uv * (1 << 22)).astype(np.int64)
    key = np.column_stack([lv.astype(np.int64), q])
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    inv = inv.reshape(-1)
    order = np.argsort(first)
    rank = np.empty_like(order)
    rank[order] = np.arange(len(order))
    src = lv[first[order]]
    uvs = uv[first[order]]
    ind = rank[inv][corners].ravel()
    if len(src) > 65535:
        raise RuntimeError(f'{len(src)} UV vertices do not fit uint16 indices')
    raw = struct.pack('<II', len(src), len(ind))
    raw += src.astype('<u2').tobytes() + uvs.astype('<f4').tobytes() + ind.astype('<u2').tobytes()
    with open(path, 'wb') as fh:
        fh.write(gzip.compress(raw, mtime=0))
    # Area stretch per face, 1.0 meaning the average texel density.
    tri = lv[corners]
    p = pos[tri]
    t = uv[corners]
    a3 = .5 * np.linalg.norm(np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]), axis=1)
    e1, e2 = t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]
    a2 = .5 * np.abs(e1[:, 0] * e2[:, 1] - e1[:, 1] * e2[:, 0])
    ok = a3 > 1e-9
    ratio = np.sqrt(a2[ok] / a3[ok] / (a2[ok].sum() / a3[ok].sum()))
    lo, mid, hi = np.percentile(ratio, [5, 50, 95])
    used = a2.sum()
    log(f'wrote {os.path.basename(path)}: {len(src)} vertices ({len(src) - len(pos)} at seams), '
        f'{len(ind)} indices, UV area {used:.0%}, density 5/50/95% {lo:.2f}/{mid:.2f}/{hi:.2f}')


# ---------------------------------------------------------------- shader graph helpers

def node_tree(idblock):
    if getattr(idblock, 'node_tree', None) is None and hasattr(idblock, 'use_nodes'):
        idblock.use_nodes = True
    if idblock.node_tree is None:
        raise RuntimeError(f'{idblock.name} has no node tree')
    return idblock.node_tree


class Graph:
    def __init__(self, tree):
        self.tree = tree
        tree.nodes.clear()

    def new(self, kind, **props):
        node = self.tree.nodes.new(kind)
        for k, v in props.items():
            setattr(node, k, v)
        return node

    def put(self, socket, value):
        if isinstance(value, bpy.types.NodeSocket):
            self.tree.links.new(value, socket)
        elif isinstance(value, (tuple, list)):
            size = len(socket.default_value)
            socket.default_value = (list(value) + [1.0] * size)[:size]
        else:
            socket.default_value = value

    @staticmethod
    def sock(sockets, identifier):
        for s in sockets:
            if s.identifier == identifier:
                return s
        raise RuntimeError(f'no socket {identifier}')

    def math(self, op, a, b=None, c=None, clamp=False):
        node = self.new('ShaderNodeMath', operation=op, use_clamp=clamp)
        for s, v in zip(node.inputs, (a, b, c)):
            if v is not None:
                self.put(s, v)
        return node.outputs[0]

    def add(self, a, b):
        return self.math('ADD', a, b)

    def sub(self, a, b):
        return self.math('SUBTRACT', a, b)

    def mul(self, a, b):
        return self.math('MULTIPLY', a, b)

    def mad(self, a, b, c):
        return self.math('MULTIPLY_ADD', a, b, c)

    def clamp(self, a):
        return self.math('ADD', a, 0.0, clamp=True)

    def lerp(self, a, b, t):
        return self.mad(self.sub(b, a), t, a)

    def gauss(self, x, w):
        t = self.mul(x, 1.0 / w)
        return self.math('EXPONENT', self.mul(self.mul(t, t), -1.0))

    def smooth(self, x, lo, hi):
        node = self.new('ShaderNodeMapRange', data_type='FLOAT',
                        interpolation_type='SMOOTHSTEP', clamp=True)
        self.put(node.inputs[0], x)
        for i, v in zip((1, 2, 3, 4), (lo, hi, 0.0, 1.0)):
            node.inputs[i].default_value = v
        return node.outputs[0]

    def blend(self, a, b, t, mode='MIX'):
        node = self.new('ShaderNodeMix', data_type='RGBA', blend_type=mode, clamp_factor=True)
        self.put(self.sock(node.inputs, 'Factor_Float'), t)
        self.put(self.sock(node.inputs, 'A_Color'), a)
        self.put(self.sock(node.inputs, 'B_Color'), b)
        return self.sock(node.outputs, 'Result_Color')

    def attr(self, name):
        node = self.new('ShaderNodeAttribute', attribute_type='GEOMETRY', attribute_name=name)
        return node.outputs['Fac']

    def channels(self, color):
        node = self.new('ShaderNodeSeparateColor')
        self.put(node.inputs[0], color)
        return node.outputs[0], node.outputs[1], node.outputs[2]

    def noise(self, vec, scale, detail, rough):
        node = self.new('ShaderNodeTexNoise', noise_dimensions='3D')
        self.put(node.inputs['Vector'], vec)
        node.inputs['Scale'].default_value = scale
        node.inputs['Detail'].default_value = detail
        node.inputs['Roughness'].default_value = rough
        return node.outputs['Color']

    def set_inputs(self, node, values):
        for name, value in values.items():
            if name in node.inputs:
                self.put(node.inputs[name], value)
            else:
                log(f'warning: {node.bl_idname} has no input {name}')


def skin_material():
    """Procedural skin from object-space noise (mm) and the per-vertex fields."""
    mat = bpy.data.materials.new('skin')
    G = Graph(node_tree(mat))
    out = G.new('ShaderNodeOutputMaterial')
    co = G.new('ShaderNodeTexCoord').outputs['Object']
    A = {k: G.attr(k) for k in ATTRS}
    back = A['sk_back']
    nailm = G.mul(G.smooth(A['sk_nail'], .35, .65), G.smooth(A['nail_d'], -.45, -.25))
    skin = G.sub(1.0, nailm)

    def cen(s):
        return G.sub(s, .5)

    # Mottling at about 35, 9 and 2 mm. The three colour channels decorrelate the uses.
    big = G.channels(G.noise(co, .028, 2.0, .5))
    mid = G.channels(G.noise(co, .11, 3.0, .55))
    fine = G.channels(G.noise(co, .47, 2.0, .5))
    red_m = G.mad(cen(big[0]), .9, G.mad(cen(mid[0]), .6, G.mul(cen(fine[0]), .4)))
    lum_m = G.mad(cen(big[1]), .8, G.mad(cen(mid[1]), .6, G.mul(cen(fine[1]), .5)))

    # Criss-cross micro relief: two wavy furrow sets about 0.75 mm apart, plus a cell net.
    def furrows(angle, scale):
        rot = G.new('ShaderNodeVectorRotate', rotation_type='Y_AXIS')
        G.put(rot.inputs['Vector'], co)
        rot.inputs['Angle'].default_value = angle
        wave = G.new('ShaderNodeTexWave', wave_type='BANDS', bands_direction='X',
                     wave_profile='SIN')
        G.put(wave.inputs['Vector'], rot.outputs['Vector'])
        G.set_inputs(wave, {'Scale': scale, 'Distortion': 1.8, 'Detail': 2.0,
                            'Detail Scale': 1.3})
        return G.math('POWER', wave.outputs['Fac'], 5.0)

    cells = G.new('ShaderNodeTexVoronoi', voronoi_dimensions='3D', feature='DISTANCE_TO_EDGE')
    G.put(cells.inputs['Vector'], co)
    cells.inputs['Scale'].default_value = 1.1
    net = G.sub(1.0, G.smooth(cells.outputs['Distance'], 0.0, .09))
    micro = G.add(furrows(.68, .42), furrows(-.62, .38))
    micro = G.clamp(G.mad(micro, .5, G.mul(net, .45)))

    # Pores: shallow pits about 1 mm apart with random depth, fewer on the palm side.
    dors = A['sk_dors']
    pore = G.new('ShaderNodeTexVoronoi', voronoi_dimensions='3D', feature='F1')
    G.put(pore.inputs['Vector'], co)
    pore.inputs['Scale'].default_value = .9
    pores = G.mul(G.sub(1.0, G.smooth(pore.outputs['Distance'], .08, .26)),
                  G.channels(pore.outputs['Color'])[0])
    pores = G.mul(pores, G.mad(dors, .6, .4))

    # Transverse joint wrinkles. On the back of a joint: a group of folds `pitch` mm apart
    # whose envelope leaves about `count` visible, wavy along their length, unevenly spaced
    # and broken into pieces of different length. On the flexion side: one deep line and a
    # fainter second one. The masks carry the per-joint strength.
    wob = G.mad(cen(mid[0]), 1.0, G.mul(cen(fine[2]), .7))
    warp = G.mad(cen(fine[0]), .5, 1.0)
    breaks = G.mad(G.smooth(fine[1], .3, .62), .75, .25)

    def crease(d_name, m_name, pitch, count, palm_offset):
        d = A[d_name]
        dw = G.mad(d, warp, wob)
        wave = G.mad(G.math('COSINE', G.mul(dw, 2 * math.pi / pitch)), .5, .5)
        dorsal = G.mul(G.math('POWER', wave, 4.0), G.gauss(d, .5 * pitch * count))
        dorsal = G.mul(dorsal, breaks)
        palmar = G.add(G.gauss(G.sub(dw, palm_offset), .35),
                       G.mul(G.gauss(G.sub(dw, palm_offset + 1.6), .3), .5))
        return G.mul(G.lerp(palmar, dorsal, dors), A[m_name])

    creases = G.add(crease('cr_a_d', 'cr_a_m', 1.2, 4.0, 0.0),
                    crease('cr_b_d', 'cr_b_m', 1.0, 2.4, 0.0))
    creases = G.add(creases, crease('cr_c_d', 'cr_c_m', 1.4, 3.0, 16.0))
    creases = G.mul(G.clamp(creases), skin)

    # Nail. nailm is the plate from the vertex mask; the free edge is a band from 0.3 mm
    # past the end of the plate to 0.6 mm inside it, which also extends the plate there.
    t, s, nd, nl = A['nail_t'], A['nail_s'], A['nail_d'], A['nail_l']
    free = G.mul(G.smooth(nd, -.4, -.15), G.sub(1.0, G.smooth(nd, .45, .75)))
    nailc = G.math('MAXIMUM', nailm, G.mul(free, G.smooth(A['sk_nail'], .08, .25)))
    # The skin fold around the root and sides of the plate, but not at the tip.
    fold_mask = G.mul(G.smooth(nd, .3, 1.5), G.sub(1.0, nailc))
    fold = G.mul(G.gauss(G.sub(A['sk_nail'], .3), .13), fold_mask)
    groove = G.mul(G.gauss(G.sub(A['sk_nail'], .47), .07), G.smooth(nd, .3, 1.5))

    # Height in mm; the nail plate sits slightly proud and is smooth.
    height = G.mad(micro, -.04, G.mad(creases, -.09, G.mul(cen(fine[0]), .02)))
    height = G.mad(pores, -.018, height)
    height = G.mad(height, skin, G.mul(nailc, .06))
    height = G.mad(fold, .05, G.mad(groove, -.03, height))
    bump = G.new('ShaderNodeBump')
    G.set_inputs(bump, {'Strength': 1.0, 'Distance': 1.0, 'Height': height})

    # Freckles: faint spots in some cells of a 4.5 mm Voronoi lattice, thinned by the large
    # noise, on the back of the hand and fingers.
    spots = G.new('ShaderNodeTexVoronoi', voronoi_dimensions='3D', feature='F1')
    G.put(spots.inputs['Vector'], co)
    spots.inputs['Scale'].default_value = .22
    sr, sg, _ = G.channels(spots.outputs['Color'])
    freckle = G.mul(G.sub(1.0, G.smooth(spots.outputs['Distance'], .06, .2)),
                    G.smooth(sr, .62, .7))
    freckle = G.mul(freckle, G.smooth(big[2], .4, .6))
    freckle = G.mul(G.mul(freckle, G.mad(sg, .2, .12)), G.mul(dors, skin))

    c = G.blend(BASE, PALM, G.mul(G.sub(1.0, back), .45))
    c = G.blend(c, SALLOW, G.mul(G.smooth(big[2], .55, .8), .35))
    flush = G.mad(A['sk_flush'], .55, G.mad(red_m, .8, G.mad(creases, .04, .1)))
    c = G.blend(c, FLUSH, G.clamp(flush))
    c = G.blend(c, PALE, G.mul(A['sk_pale'], .1))
    vein = G.mul(G.mul(A['sk_vein'], back), G.mad(G.smooth(mid[2], .38, .62), .22, .1))
    c = G.blend(c, VEIN, vein)
    c = G.blend(c, G.mad(lum_m, .55, 1.0), 1.0, 'MULTIPLY')
    c = G.blend(c, FRECKLE, freckle)
    c = G.blend(c, G.sub(1.0, G.mul(creases, .06)), 1.0, 'MULTIPLY')
    rim = G.mul(G.smooth(A['sk_nail'], .12, .4), G.sub(1.0, G.smooth(A['sk_nail'], .45, .7)))
    c = G.blend(c, CUTICLE, G.mul(G.mul(rim, .35), G.smooth(nd, .3, 1.5)))

    # The plate shows the skin under it, a little pinker. The lunula is a soft arc whose
    # length and strength come from nail_l, so it is clear only on the thumb. The free edge
    # is a translucent off-white.
    bed = G.blend(c, NAIL_BED, .6)
    arc = G.math('DIVIDE', G.mad(G.mul(s, s), G.mul(nl, .5), t), G.add(nl, .05))
    lunula = G.mul(G.sub(1.0, G.smooth(arc, .4, 1.0)), G.mul(nl, .1))
    nail = G.blend(bed, LUNULA, lunula)
    nail = G.blend(nail, FREE_EDGE, G.mul(free, .8))
    color = G.blend(c, nail, nailc)

    r = G.add(.46, G.mul(G.sub(1.0, back), .07))
    r = G.mad(micro, .08, r)
    r = G.mad(creases, .10, r)
    r = G.mad(lum_m, .15, r)
    r = G.mad(A['sk_tip'], -.06, r)
    rn = G.mad(free, .15, G.mad(cen(fine[1]), .1, .18))
    rough = G.clamp(G.lerp(r, rn, nailc))

    bsdf = G.new('ShaderNodeBsdfPrincipled')
    G.set_inputs(bsdf, {'Base Color': color, 'Roughness': rough, 'Normal': bump.outputs['Normal']})
    emit = G.new('ShaderNodeEmission')
    target = G.new('ShaderNodeTexImage')
    G.put(out.inputs['Surface'], bsdf.outputs[0])
    return mat, dict(graph=G, out=out, bsdf=bsdf, emit=emit, color=color, rough=rough,
                     target=target)


# ---------------------------------------------------------------- baking and output

def setup_device(scene, allow_gpu):
    scene.cycles.device = 'CPU'
    if not allow_gpu:
        return 'CPU'
    try:
        prefs = bpy.context.preferences.addons['cycles'].preferences
        prefs.compute_device_type = 'ONEAPI'
        refresh = getattr(prefs, 'refresh_devices', None) or prefs.get_devices
        refresh()
        found = False
        for d in prefs.devices:
            d.use = d.type == 'ONEAPI'
            found = found or d.use
        if found:
            scene.cycles.device = 'GPU'
            return 'oneAPI GPU'
    except Exception as exc:
        log(f'oneAPI unavailable ({exc})')
    return 'CPU'


def make_image(name, data):
    img = bpy.data.images.new(name, TEX, TEX, alpha=False, float_buffer=False)
    if data:
        try:
            img.colorspace_settings.name = 'Non-Color'
        except TypeError:
            img.colorspace_settings.is_data = True
    return img


def bake(scene, parts, kind, img):
    G, out = parts['graph'], parts['out']
    if kind == 'normal':
        G.put(out.inputs['Surface'], parts['bsdf'].outputs[0])
    else:
        G.put(parts['emit'].inputs['Color'], parts['color' if kind == 'color' else 'rough'])
        G.put(out.inputs['Surface'], parts['emit'].outputs[0])
    node = parts['target']
    node.image = img
    for other in G.tree.nodes:
        other.select = False
    node.select = True
    G.tree.nodes.active = node
    scene.cycles.samples = BAKE_SAMPLES[kind]
    start = time.time()
    bpy.ops.object.bake(type='NORMAL' if kind == 'normal' else 'EMIT', margin=MARGIN,
                        margin_type='ADJACENT_FACES', use_clear=True, target='IMAGE_TEXTURES',
                        normal_space='TANGENT', normal_r='POS_X', normal_g='POS_Y',
                        normal_b='POS_Z', use_selected_to_active=False)
    log(f'baked {kind} in {time.time() - start:.1f}s ({BAKE_SAMPLES[kind]} samples)')


def save_webp(scene, img, path):
    img.filepath_raw = path
    img.file_format = 'WEBP'
    try:
        img.save(filepath=path, quality=QUALITY)
    except TypeError:
        # Older signature: save through the scene settings with an identity view transform.
        settings = scene.render.image_settings
        settings.file_format = 'WEBP'
        settings.color_mode = 'RGB'
        settings.quality = QUALITY
        scene.view_settings.view_transform = 'Standard'
        scene.view_settings.look = 'None'
        img.save_render(path, scene=scene)
    if not os.path.isfile(path):
        raise RuntimeError(f'{path} was not written')
    log(f'wrote {os.path.basename(path)}')


def preview_material(images):
    mat = bpy.data.materials.new('skin-preview')
    G = Graph(node_tree(mat))
    out = G.new('ShaderNodeOutputMaterial')
    tex = {}
    for key in ('color', 'roughness', 'normal'):
        tex[key] = G.new('ShaderNodeTexImage')
        tex[key].image = images[key]
    nmap = G.new('ShaderNodeNormalMap', space='TANGENT', uv_map='UVMap')
    G.put(nmap.inputs['Color'], tex['normal'].outputs['Color'])
    bsdf = G.new('ShaderNodeBsdfPrincipled')
    G.set_inputs(bsdf, {
        'Base Color': tex['color'].outputs['Color'],
        'Roughness': tex['roughness'].outputs['Color'],
        'Normal': nmap.outputs['Normal'],
        'Subsurface Weight': .5,
        'Subsurface Radius': (1.0, .45, .25),
        'Subsurface Scale': 1.5,  # scene units are mm
    })
    G.put(out.inputs['Surface'], bsdf.outputs[0])
    return mat


def render_preview(scene, obj, images, path):
    obj.data.materials.clear()
    obj.data.materials.append(preview_material(images))
    world = bpy.data.worlds.new('neutral')
    scene.world = world
    G = Graph(node_tree(world))
    bg = G.new('ShaderNodeBackground')
    G.set_inputs(bg, {'Color': (.42, .42, .44), 'Strength': .6})
    G.put(G.new('ShaderNodeOutputWorld').inputs['Surface'], bg.outputs[0])

    sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
    sun.data.energy = 3.0
    sun.data.angle = math.radians(12)
    sun.rotation_euler = (math.radians(22), math.radians(-14), 0)
    scene.collection.objects.link(sun)

    bpy.context.view_layer.update()
    world_pos = np.array([obj.matrix_world @ v.co for v in obj.data.vertices])
    lo, hi = world_pos.min(0), world_pos.max(0)
    cam = bpy.data.objects.new('camera', bpy.data.cameras.new('camera'))
    cam.data.type = 'ORTHO'
    cam.data.ortho_scale = 1.08 * max(hi[0] - lo[0], hi[1] - lo[1])
    cam.data.clip_start = 1.0
    cam.data.clip_end = 5000.0
    cam.location = ((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, hi[2] + 400)
    scene.collection.objects.link(cam)
    scene.camera = cam

    render = scene.render
    render.resolution_x = render.resolution_y = PREVIEW_SIZE
    render.resolution_percentage = 100
    render.film_transparent = False
    scene.cycles.samples = PREVIEW_SAMPLES
    scene.cycles.use_denoising = True
    try:
        scene.view_settings.view_transform = 'Standard'
        scene.view_settings.look = 'None'
    except TypeError:
        pass
    settings = render.image_settings
    if hasattr(settings, 'media_type'):
        settings.media_type = 'IMAGE'
    settings.file_format = 'PNG'
    settings.color_mode = 'RGB'
    render.filepath = path
    start = time.time()
    bpy.ops.render.render(write_still=True)
    if not os.path.isfile(path):
        raise RuntimeError(f'{path} was not written')
    log(f'rendered {os.path.basename(path)} in {time.time() - start:.1f}s')


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    paths = [a for a in argv if not a.startswith('--')]
    if len(paths) != 2:
        print('usage: blender --background --factory-startup --python skin.py -- '
              '<hand.dat> <output folder> [--cpu]', file=sys.stderr)
        sys.exit(2)
    source, folder = (os.path.abspath(p) for p in paths)
    os.makedirs(folder, exist_ok=True)

    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    log(f'Blender {bpy.app.version_string}, device {setup_device(scene, "--cpu" not in argv)}')

    pos, nor, skin, tri = read_hand(source)
    log(f'read {len(pos)} vertices, {len(tri)} triangles')
    attrs, score = features(pos, nor, skin)
    obj = build_object(pos, nor, tri, attrs)
    mark_seams(obj, score)
    unwrap(obj)
    write_uv_mesh(obj, pos, os.path.join(folder, 'hand-uv.bin'))

    mat, parts = skin_material()
    obj.data.materials.append(mat)
    scene.cycles.use_denoising = False
    images = {'color': make_image('skin-color', False),
              'roughness': make_image('skin-roughness', True),
              'normal': make_image('skin-normal', True)}
    for kind in ('color', 'roughness', 'normal'):
        bake(scene, parts, kind, images[kind])
        save_webp(scene, images[kind], os.path.join(folder, f'skin-{kind}.webp'))

    render_preview(scene, obj, images, os.path.join(folder, 'preview.png'))
    total = time.time() - T0
    log(f'done in {total:.0f}s' + (f' (over the {BUDGET_S} s budget)' if total > BUDGET_S else ''))


if __name__ == '__main__':
    try:
        main()
    except SystemExit:
        raise
    except BaseException:
        traceback.print_exc()
        sys.stdout.flush()
        sys.exit(1)
