"""Keep the joints, wrist rotations and MIDI of FurElise pieces. Files are read in memory and not stored."""
import io, json, os, pickle, sys, time, zipfile
from concurrent.futures import ProcessPoolExecutor, as_completed
import numpy as np
from remote import Remote
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data')
OK = {('numpy.core.multiarray', '_reconstruct'), ('numpy._core.multiarray', '_reconstruct'), ('numpy', 'ndarray'), ('numpy', 'dtype'),
      ('numpy.core.multiarray', 'scalar'), ('numpy._core.multiarray', 'scalar')}
class Safe(pickle.Unpickler):
    # The archive is untrusted: allow plain arrays only.
    def find_class(self, m, n):
        if (m, n) not in OK: raise pickle.UnpicklingError(f'blocked {m}.{n}')
        return super().find_class(m.replace('numpy.core', 'numpy._core'), n)
def one(name):
    pid = name.split('/')[1]; path = os.path.join(OUT, pid + '.npz')
    if os.path.exists(path): return pid, 'kept', 0, 0
    t = time.time(); z = zipfile.ZipFile(Remote(8 << 20)); size = z.getinfo(name).compress_size
    d = Safe(io.BytesIO(z.read(name))).load(); keep = {}
    for h in ('left', 'right'):
        keep[h + '_joints'] = d[h]['joints'].astype('f4'); m = d[h]['mano_params']
        for k in ('global_rotation', 'global_translation', 'pose', 'shape'): keep[h + '_' + k] = np.asarray(m[k], 'f4')
    keep['midi'] = np.frombuffer(z.read(f'dataset/{pid}/midi.mid'), 'u1')
    np.savez_compressed(path + '.tmp.npz', **keep); os.replace(path + '.tmp.npz', path)
    return pid, keep['left_joints'].shape[0], size, time.time() - t
if __name__ == '__main__':
    limit = float(sys.argv[1]) * 1e9; os.makedirs(OUT, exist_ok=True); z = zipfile.ZipFile(Remote())
    import urllib.request
    meta = json.load(urllib.request.urlopen('https://huggingface.co/datasets/rcwang/for_elise/resolve/main/metadata.json'))
    who = {f"{m['piece_id']:03d}": m['subject_id'] for m in meta}
    items = sorted((i for i in z.infolist() if i.filename.endswith('motion.pkl')), key=lambda i: i.compress_size)
    # Take the shortest pieces first, in turn from each pianist, so every pianist is present.
    turn = {}; order = []
    for i in items: s = who.get(i.filename.split('/')[1]); turn[s] = turn.get(s, 0) + 1; order.append((turn[s], i.compress_size, i.filename))
    order.sort(); total = 0; todo = []
    for _, size, n in order:
        if total + size > limit: break
        total += size; todo.append(n)
    print(len(todo), 'pieces', round(total / 1e9, 1), 'GB', len({who.get(n.split('/')[1]) for n in todo}), 'pianists', flush=True)
    with ProcessPoolExecutor(3) as pool:
        for f in as_completed([pool.submit(one, n) for n in todo]):
            try: p, n, s, t = f.result(); print(p, n, 'frames', f'{s/1e6:.0f} MB {t:.0f} s', flush=True)
            except Exception as e: print('failed', repr(e)[:200], flush=True)
    print('DONE', flush=True)
