"""Build the sleeve collection in Blender and export compact garment grids.

blender --background --factory-startup --python art/sleeve.py -- public/sleeve
python art/sleeve.py public/sleeve    # headless geometry export with NumPy

The bind axis is +Z. Mesh coordinates are millimetres. The runtime reconstructs
the regular quad topology and bends only the gathered part of each garment.
"""
import math
from pathlib import Path
import sys
import traceback

import numpy as np

try:
    import bpy
except ImportError:
    bpy = None

TAU = 2 * math.pi
ROWS, AROUND, BAND = 80, 48, 80
STYLES = ['white-shirt', 'blue-shirt', 'sweater', 'long-sweater']


def smooth(x):
    t = np.clip(x, 0, 1)
    return t * t * (3 - 2 * t)


def cloth(style, side):
    # Extra loops at the cuff keep alternating ridges and narrow valleys distinct.
    rng = np.random.default_rng(391 + style * 79 + side)
    knit = style >= 2
    u = np.linspace(0, 1, ROWS)[:, None]
    t = .36 * u + .64 * u ** 2
    a = np.arange(AROUND + 1)[None, :] * TAU / AROUND
    start = [86, 108, 76, 52][style]
    d = t * 520
    spread = smooth((d - 5) / 39)
    width = 38 + 11 * spread + 10 * smooth(t * 2.4)
    height = 28 + 10 * spread + 11 * smooth(t * 2.6)
    if knit:
        width += 3 * spread
        height += 4 * spread
    relief = np.zeros((ROWS, AROUND + 1))
    # Short, offset compression folds. The cloth gathers more on the underside.
    for j, centre in enumerate((18, 30, 47, 65, 89, 126, 164, 205)):
        phi = rng.uniform(0, TAU)
        weight = np.exp((np.cos(a - phi) - 1) * rng.uniform(.55, 1.8))
        bend = (8 + j * 3.5) * np.sin(a + rng.uniform(-1, 1))
        bias = 4 * np.sin(2 * a - phi) + rng.uniform(-4, 4)
        scale = (6.4 if knit else 4.6) + j * .8
        s = (d - centre - bend - bias) / scale
        relief += weight * (4.7 * np.exp(-.5 * s*s) - 5.1 * np.exp(-1.5 * (s - 1.25)**2))
    # Tension ridges converge towards the outer elbow, with a second family
    # pulling back across them from the stitching along the underside.
    for j in range(9):
        phi = j * TAU / 9 + rng.uniform(-.2, .2)
        slope = rng.uniform(.002, .009) * (-1 if j % 3 == 0 else 1)
        line = a - phi - slope * (d - 130) - .11 * np.sin(d / 42 + phi)
        fade = np.exp(-((d - rng.uniform(50, 215)) / rng.uniform(80, 190))**2)
        k = 16 if knit else 25
        relief += fade * (4.8 * np.exp(k * (np.cos(line) - 1))
                          - 3.6 * np.exp(k * (np.cos(line - .29) - 1)))
    relief += 2.3 * np.sin(8*a + side + .027*d) * np.exp(-d / 54)
    relief *= smooth((d - 4) / 17)
    if not knit:
        # Pressed cotton hangs in a few soft folds. Sharper ones look crumpled.
        relief *= .42
    # Rounded rectangular sections relax to an oval at the elbow.
    x = np.cos(a) * (width + relief) * (1 + .06 * np.sin(a)**2)
    y = np.sin(a) * (height + relief) * (1 + .09 * np.cos(a)**2)
    x -= 3.5 * side * (1 - smooth(t * 3))
    y -= spread * (3.3 + 5.5 * np.exp(-((d - 130) / 82)**2))
    shade = np.clip(-relief * .066 + .08 * (1 - spread), 0, .48)
    return np.stack((x, y, np.broadcast_to(d + start, x.shape), shade), axis=-1)


def cuff(style, side):
    knit = style >= 2
    start = [39, 61, 24, -16][style]
    span = [55, 55, 60, 76][style]
    # The profile turns over at both hems and returns down the inside.
    rings = [(0, -.9), (.26, -.26), (1, 0), (5, 0), (span*.26, 0),
             (span*.5, 0), (span*.74, 0), (span-5, 0), (span-1, 0),
             (span-.26, -.26), (span, -.9), (span-.3, -1.7), (span-1, -2),
             (span*.5, -2), (1, -2), (.3, -1.7), (0, -.9)]
    s = np.linspace(0, 1, BAND+1)[None, :]
    d, depth = np.array(rings).T[:, :, None]
    t = d/span
    if knit:
        a = s * TAU
        ridge = .52 * np.cos(32 * a) + .14 * np.cos(16 * a)
        w = 36.7 + 3.5*t + ridge
        h = 27.2 + 2.9*t + ridge
        if style == 3:
            w += 8 * (1 - smooth(t * 2.3))
            h += 9 * (1 - smooth(t * 2.3))
        else:
            w += .7
    else:
        # A spiral wrap overlaps by 19 mm. The top leaf has eased corners.
        edge = smooth((s - .89)/.09)
        a = s * (TAU + .52) - .04 - .26 + (0 if side == 1 else math.pi+.08)
        a = a - .09 * smooth((s-.96)/.04) * (1-smooth(d/6))
        w = 41.4 + .85*t + edge*2.45 + .48*np.sin(3*a + .9*t)
        h = 31.1 + 1.3*t + edge*2.45 + .4*np.sin(2*a - .7*t)
    x = (w + depth)*np.cos(a) - 2.8*side
    y = (h + depth)*np.sin(a) + 1.1
    shade = np.broadcast_to(np.where(depth < -1, 1.36, 0), x.shape)
    return np.stack((x, y, np.broadcast_to(d+start, x.shape), shade), axis=-1)


def topology(rows, columns, slit):
    stride = columns+1
    faces = []
    for i in range(rows-1):
        for j in range(columns):
            v = i*stride+j
            faces.append((v, v+1, v+1+stride, v+stride))
    if slit:
        for j in (0, columns):
            for a, b in [(0, 1), (1, 2), (2, 3), (3, 4), (4, 5),
                         (5, 6), (6, 7), (7, 8), (8, 9), (9, 10)]:
                inside = [16, 15, 14, 14, 13, 13, 13, 12, 12, 11, 10]
                ids = list(dict.fromkeys([a,b,inside[b],inside[a]]))
                faces.append(tuple(k*stride+j for k in (ids[::-1] if j else ids)))
    return faces


def export_grid(file, name, grid, slit):
    rows, cols, _ = grid.shape
    vertices = grid[:, :, :3].reshape(-1, 3).astype('float32')
    faces = topology(rows, cols-1, slit)
    if bpy:
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(vertices.tolist(), [], faces)
        mesh.update()
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(obj)
        for poly in mesh.polygons:
            poly.use_smooth = True
        uv = mesh.uv_layers.new(name='Cloth')
        for loop in mesh.loops:
            row, col = divmod(loop.vertex_index, cols)
            uv.data[loop.index].uv = (col/(cols-1), row/(rows-1))
        mesh.vertices.foreach_get('co', vertices.ravel())
        obj.hide_render = obj.hide_viewport = not name.startswith('white-shirt')
        obj.location.x = 110 if 'right' in name else -110
    # Signed fixed point positions (1/32 mm) and an occlusion channel.
    data = np.column_stack((vertices*32, grid[:, :, 3].ravel()*4096))
    assert np.isfinite(data).all() and np.max(np.abs(data)) < 32767
    file.write(np.rint(data).astype('<i2').tobytes())
    return sum(len(face)-2 for face in faces)


def normals():
    # Tileable two-scale cotton twill and short wrinkle normals in tangent space.
    y, x = np.mgrid[:256, :256] * (TAU/256)
    h = .09*np.sin(48*x + 32*y) + .07*np.cos(64*x - 16*y)
    for k, (u,v) in enumerate([(4,9), (7,-3), (2,15), (14,6), (9,19), (23,-5)]):
        h += .34*np.sin(u*x+v*y+1.7*np.sin(x*3+y*2+k))/(1+.28*k)
    slopes = [(np.roll(h,1,i)-np.roll(h,-1,i))*.5 for i in (1,0)]
    n = np.stack((*slopes, np.ones_like(h)), axis=-1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    return np.rint(127.5 + 127.5*n).astype('uint8').tobytes()


def build(out, log):
    if bpy:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.context.scene.unit_settings.scale_length = .001
    with (out/'garments.bin').open('wb') as file:
        file.write(b'SLV1')
        for side in [-1,1]:
            for i, style in enumerate(STYLES):
                name = style + ('-left' if side<0 else '-right')
                triangles = export_grid(file, name, cloth(i,side), False)
                triangles += export_grid(file, name+'-band', cuff(i,side), i<2)
                triangles += 2*BAND  # Runtime lining
                triangles += 480 if i<2 else 0
                assert triangles <= 12000
                print(name, triangles, file=log)
    (out/'twill.rgb').write_bytes(normals())
    size = sum((out/f).stat().st_size for f in ['twill.rgb','garments.bin'])
    assert size <= 1000000
    print(size, 'bytes', 'Blender' if bpy else 'NumPy', file=log)


if __name__ == '__main__':
    args = sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else sys.argv[1:]
    out = Path(args[0] if args else 'public/sleeve').resolve()
    out.mkdir(exist_ok=True, parents=True)
    with (out.parent.parent/'sleeve-bake.log').open('w') as log:
        try:
            build(out,log)
        except Exception:
            traceback.print_exc(file=log)
            raise
