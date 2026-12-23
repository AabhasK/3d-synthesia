"""Place each recording in the keyboard frame used by the stage: x bass to treble, y up, z to the player, in mm."""
import glob, io, sys, numpy as np
sys.path.insert(0, 'lib'); import mido
FPS = 59.94; STEP = 23.5
OFF = [0, .5, 1, 1.5, 2, 3, 3.5, 4, 4.5, 5, 5.5, 6]; DARK = {1, 3, 6, 8, 10}
def keyx(p):
    p = np.asarray(p); return (p // 12 * 7 + np.array(OFF)[p % 12] - (60 // 12 * 7)) * STEP - 58.75
def notes(buf):
    m = mido.MidiFile(file=io.BytesIO(bytes(buf))); t = 0; on = {}; out = []
    for e in m:
        t += e.time
        if e.type == 'note_on' and e.velocity: on[e.note] = (t, e.velocity)
        elif e.type in ('note_on', 'note_off') and e.note in on: a, v = on.pop(e.note); out.append((a, t, e.note, v))
    return np.array(out)
def fit(path):
    d = np.load(path); N = notes(d['midi']); J = np.stack([d['left_joints'], d['right_joints']], 1) * 1000
    F = np.minimum((N[:, 0] * FPS + 2).astype(int), len(J) - 1); X = keyx(N[:, 2].astype(int)); tips = J[:, :, 4::4][F].reshape(len(N), 10, 3)
    # Up is perpendicular to the plane of the pressed tips. Start from the first hand span along each axis.
    best = None
    P = tips.reshape(-1, 3); C = np.median(P, 0)
    for axis in range(3):
        for sign in (1, -1):
            D = np.zeros(3); D[axis] = sign; O = None
            order = np.argsort(X); lo, hi = order[:len(X)//8+1], order[-(len(X)//8+1):]
            # Lowest notes belong to the hand further to the bass.
            s = tips @ D; O = np.median(np.r_[s[lo].min(1) - X[lo], s[hi].max(1) - X[hi]])
            for it in range(40):
                e = np.abs(tips @ D - O - X[:, None]); who = e.argmin(1); T = tips[np.arange(len(X)), who]; w = e.min(1)
                keep = w < max(8, np.percentile(w, 70)); A = np.c_[T[keep], -np.ones(keep.sum())]
                # Rigid direction: regress the tips on the key position.
                B = np.c_[X[keep], np.ones(keep.sum())]; M = np.linalg.lstsq(B, T[keep], rcond=None)[0]
                D = M[0] / np.linalg.norm(M[0]); O = np.median(T[keep] @ D - X[keep])
            r = np.median(np.abs(T @ D - O - X)); sc = np.linalg.norm(M[0])
            if best is None or r < best[0]: best = (r, sc, D, O, who, T)
    r, sc, D, O, who, T = best
    # The knuckles are above the pads, and the fingers point away from the player.
    fwd = np.median((J[:, :, 9] - J[:, :, 0]).reshape(-1, 3), 0); fwd -= fwd @ D * D; fwd /= np.linalg.norm(fwd)
    black = np.array([int(p) % 12 in DARK for p in N[:, 2]])
    up = np.cross(-fwd * -1, D); up = np.cross(D, fwd)
    if np.median((J[:, :, 9] - J[:, :, 12]).reshape(-1, 3) @ up) < 0: up = -up
    # Level the keys: the plane through the pads on the white keys.
    W = T[~black]; Q = np.c_[W @ fwd, np.ones(len(W))]; a = np.linalg.lstsq(Q, W @ up, rcond=None)[0][0]
    return r, sc, D, O, fwd, up, a, N, J, who, T, black
if __name__ == '__main__':
    for p in sorted(glob.glob('data/[0-9][0-9][0-9].npz')):
        r, sc, D, O, fwd, up, a, N, J, who, T, black = fit(p)
        print(p[5:8], f'notes {len(N)} err {r:.1f} mm scale {sc:.3f} D {D.round(2)} up {up.round(2)} slope {a:.2f} black-white height {np.median(T[black]@up)-np.median(T[~black]@up):.1f} depth {np.median(T[black]@fwd)-np.median(T[~black]@fwd):.1f} hands det {np.linalg.det(np.stack([D,up,-fwd])):.1f}')
