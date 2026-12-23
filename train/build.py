"""Turn the recordings into training pairs: notes with fingers -> wrist pose and finger pads, on the rig of the stage."""
import glob, json, os, sys, numpy as np
from concurrent.futures import ProcessPoolExecutor
from scipy.ndimage import gaussian_filter1d
from align import fit, keyx, DARK, FPS
RIG = np.array(json.load(open('../engine/packages/motion/src/data/rig.json')), float)
ROOT = RIG[:, 0]; REACH = np.linalg.norm(np.diff(RIG, axis=1), axis=2).sum(1)
HOME = np.array([-54, -28, -5, 17, 39.]); RATE = 30
def smooth(x): x = np.clip(x, 0, 1); return x*x*(3-2*x)
def center(t, n):
    """Where the notes near `t` want the hand. n columns: start, end, x, finger, dark, velocity."""
    gap = np.maximum(np.maximum(n[:, 0][None]-t[:, None], t[:, None]-n[:, 1][None]), 0)
    w = np.exp(-gap/.12) + .02*np.exp(-gap/1.) + 1e-9*np.exp(-gap/20)
    return (w*(n[:, 2]-HOME[n[:, 3].astype(int)])).sum(1)/w.sum(1), gap.min(1)
def features(t, n, c, other):
    out = []
    for f in range(5):
        m = n[n[:, 3] == f]; z = np.zeros(len(t))
        if not len(m): out += [z]*6; continue
        i = np.searchsorted(m[:, 0], t, side='right'); p = m[np.maximum(i-1, 0)]; q = m[np.minimum(i, len(m)-1)]
        since = np.where(i > 0, np.maximum(t-p[:, 1], 0), 99); until = np.where(i < len(m), q[:, 0]-t, 99)
        a = np.exp(-since/.15); b = np.exp(-until/.15); s = a+b+1e-6; act = np.maximum(a, b)
        mix = lambda k: (a*p[:, k]+b*q[:, k])/s
        out += [(since == 0).astype(float), a, b, act*np.clip((mix(2)-c-HOME[f])/40, -4, 4), act*mix(4), act*mix(5)]
    v = np.gradient(c)*RATE
    out += [np.clip(v/400, -3, 3), c/600, np.clip((c+other)/300, -3, 3)]
    return np.stack(out, 1)
def kabsch(P):
    a = ROOT-ROOT.mean(0); c = P.mean(1); H = np.einsum('ki,nkj->nij', a, P-c[:, None]); U, S, Vt = np.linalg.svd(H)
    d = np.sign(np.linalg.det(np.einsum('nji,nkj->nik', Vt, U))); D = np.tile(np.eye(3), (len(P), 1, 1)); D[:, 2, 2] = d
    R = np.einsum('nji,njk,nlk->nil', Vt, D, U); return R, c-np.einsum('nij,j->ni', R, ROOT.mean(0))
def piece(path):
    r, sc, D, O, fwd, up, a, N, J, who, T, black = fit(path)
    up = np.array([0, 0, 1.]); up -= up@D*D; up /= np.linalg.norm(up); back = np.cross(D, up)
    if back @ fwd > 0: return path, f'flipped err {r:.1f}', None
    M = np.stack([D, up, back]); P = J @ M.T; P[..., 0] -= O
    F = np.minimum((N[:, 0]*FPS+2).astype(int), len(P)-1); X = keyx(N[:, 2].astype(int)); tips = P[:, :, 4::4][F].reshape(len(N), 10, 3)
    who = (np.abs(tips[..., 0]-X[:, None])+.3*(tips[..., 1]-tips[..., 1].min(1, keepdims=True))).argmin(1); Q = tips[np.arange(len(N)), who]
    ok = np.abs(Q[:, 0]-X) < 14
    P[..., 1] += -1.2-np.median(Q[ok & ~black, 1]); P[..., 2] += (-82-np.median(Q[ok & black, 2])-40-np.median(Q[ok & ~black, 2]))/2
    Q = P[:, :, 4::4][F].reshape(len(N), 10, 3)[np.arange(len(N)), who]
    t = np.arange(0, len(P)/FPS-.05, 1/RATE); fi = np.clip((t*FPS).round().astype(int), 0, len(P)-1)
    P = gaussian_filter1d(P, 1.6, axis=0)[fi]; res = []; cs = []; ns = []
    for h in (0, 1):
        s = -1 if h == 0 else 1; k = ok & (who//5 == h)
        n = np.c_[N[k, 0], N[k, 1], X[k]*s, who[k] % 5, black[k], N[k, 3]/127]; n = n[np.argsort(n[:, 0])]; ns.append(n)
        cs.append(center(t, n) if len(n) > 20 else None)
    if None in [c if c is None else 0 for c in cs]: return path, 'one hand', None
    for h in (0, 1):
        s = -1 if h == 0 else 1; p = P[:, h].copy(); p[..., 0] *= s; n = ns[h]; c, gap = cs[h]
        roots = p[:, 1::4]; R, o = kabsch(roots); L = np.linalg.norm(np.diff(p[:, 1:].reshape(len(p), 5, 4, 3), axis=2), axis=3).sum(2)
        tip = np.einsum('nji,nkj->nki', R, p[:, 4::4]-roots)*(REACH/np.median(L, 0))[None, :, None]
        got = o[:, None]+np.einsum('nij,nkj->nki', R, ROOT[None]+tip); o = o+(p[:, 4::4]-got).mean(1)
        yaw = np.arctan2(R[:, 0, 2], R[:, 2, 2]); pitch = np.arcsin(np.clip(-R[:, 1, 2], -1, 1)); roll = np.arctan2(R[:, 1, 0], R[:, 1, 1])
        y = np.c_[o[:, 0]-c, o[:, 1], o[:, 2], yaw, pitch, roll, tip.reshape(len(p), 15)]
        good = (gap < 1.2) & (np.abs(y[:, 0]) < 110) & (o[:, 1] > 5) & (o[:, 1] < 150) & (np.abs(yaw) < 1) & (np.abs(roll) < 1)
        res.append((features(t, n, c, cs[1-h][0]), y, good, t))
    msg = f'err {r:.1f} used {ok.mean():.2f} white z {np.percentile(Q[ok&~black,2],[5,50,95]).round()} black z {np.percentile(Q[ok&black,2],[5,50,95]).round()} black y {np.median(Q[ok&black,1]):.0f} good {np.mean([x[2].mean() for x in res]):.2f}'
    return path, msg, res
if __name__ == '__main__':
    X, Y, G, I = [], [], [], []; files = sorted(glob.glob('data/[0-9][0-9][0-9].npz'))
    with ProcessPoolExecutor(4) as pool:
        for path, msg, res in pool.map(piece, files):
            print(path[5:8], msg, flush=True)
            for h, x in enumerate(res or []): X.append(x[0]); Y.append(x[1]); G.append(x[2]); I.append(np.full(len(x[0]), int(path[5:8])*2+h))
    X, Y, G, I = map(np.concatenate, (X, Y, G, I)); np.savez('set.npz', X=X.astype('f4'), Y=Y.astype('f4'), G=G, I=I)
    print(X.shape, G.mean()); nm = 'dx y z yaw pitch roll'.split()+[f'{f}{a}' for f in 'TIMRL' for a in 'xyz']
    for k, v in zip(nm, Y[G].T): print(k, np.percentile(v, [5, 25, 50, 75, 95]).round(2))
