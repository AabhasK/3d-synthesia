"""Train a small convolutional network: notes with fingers -> wrist pose and finger pads."""
import base64, json, os, sys, time, numpy as np, torch, torch.nn as nn
torch.manual_seed(1); torch.set_num_threads(6); BUDGET = float(sys.argv[1]) if len(sys.argv) > 1 else 75
d = np.load('set.npz'); X, Y, G, I = (d[k] for k in 'XYGI'); W = 60; C = int(sys.argv[2]) if len(sys.argv) > 2 else 40; DIL = [1, 2, 4, 8]
test = np.isin(I//2, [24, 111, 137]); mu, sd = Y[G].mean(0), Y[G].std(0); fs = np.maximum(X.std(0), .05)
class Net(nn.Module):
    def __init__(s):
        super().__init__(); s.a = nn.Conv1d(X.shape[1], C, 1); s.c = nn.ModuleList(nn.Conv1d(C, C, 5, dilation=k, padding=2*k) for k in DIL)
        s.d = nn.ModuleList(nn.Conv1d(C, C, 1) for _ in DIL); s.o = nn.Conv1d(C, Y.shape[1], 1)
    def forward(s, x):
        h = s.a(x)
        for c, e in zip(s.c, s.d): h = h+e(torch.relu(c(h)))
        return s.o(h)
xs = torch.tensor(X/fs).float(); ys = torch.tensor((Y-mu)/sd).float().clamp(-4, 4); g = torch.tensor(G).float()
def starts(mask, n=128): return np.array([i for i in range(0, len(X)-n, 8) if I[i] == I[i+n-1] and mask[i] and G[i:i+n].mean() > .6])
tr, te = starts(~test), starts(test)[::12]; print('train windows', len(tr), 'test', len(te))
def batch(s, n=128): k = torch.tensor(s[:, None]+np.arange(n)[None]); return xs[k].transpose(1, 2), ys[k].transpose(1, 2), g[k][:, None]
net = Net(); opt = torch.optim.AdamW(net.parameters(), 3e-3, weight_decay=.1); rng = np.random.default_rng(0); t0 = time.time(); step = 0
w = torch.ones(Y.shape[1]); w[:6] = 2; w = w[None, :, None]
def loss(p, y, m):
    e = (nn.functional.smooth_l1_loss(p, y, reduction='none', beta=.5)*w*m).mean()
    v = nn.functional.smooth_l1_loss(p[..., 2:]-p[..., :-2], y[..., 2:]-y[..., :-2], reduction='none', beta=.3); return e+1.0*(v*w*m[..., 2:]).mean()
def check():
    net.eval()
    with torch.no_grad(): x, y, m = batch(te); p = net(x); e = ((p-y).abs()*m).sum((0, 2))/m.sum()*torch.tensor(sd).float(); b = ((y-0).abs()*m).sum((0, 2))/m.sum()*torch.tensor(sd).float(); r = ((p[..., 1:]-p[..., :-1]).abs()*m[..., 1:]).sum()/((y[..., 1:]-y[..., :-1]).abs()*m[..., 1:]).sum()
    net.train(); return e.numpy(), b.numpy(), r.item()
while (el := time.time()-t0) < BUDGET:
    for q in opt.param_groups: q['lr'] = 3e-3*.5*(1+np.cos(np.pi*el/BUDGET))+2e-5
    x, y, m = batch(rng.choice(tr, 48)+rng.integers(0, 8)); x = x*(torch.rand(x.shape[0], x.shape[1], 1) > .03)+.02*torch.randn_like(x)
    l = loss(net(x), y, m); opt.zero_grad(); l.backward(); nn.utils.clip_grad_norm_(net.parameters(), 1); opt.step(); step += 1
    if step % 400 == 0: print(step, round(el), 's', round(l.item(), 3), 'test', round(float((check()[0]/sd).mean()), 3), flush=True)
e, b, r = check(); nm = 'dx y z yaw pitch roll'.split()+[f'{f}{a}' for f in 'TIMRL' for a in 'xyz']
print('steps', step, 'motion amount against real', round(r, 2)); print('error model / constant pose:', ' '.join(f'{n} {u:.2f}/{v:.2f}' for n, u, v in zip(nm, e, b)))
P = [net.a.weight, net.a.bias]+[z for c, k in zip(net.c, net.d) for z in (c.weight, c.bias, k.weight, k.bias)]+[net.o.weight, net.o.bias]
v = [p.detach().numpy().ravel() for p in P]; sc = [float(np.abs(q).max()/32767) for q in v]
raw = b''.join((q/s).round().astype('<i2').tobytes() for q, s in zip(v, sc))
json.dump(dict(features=X.shape[1], channels=C, outputs=Y.shape[1], dilations=DIL, rate=30, inputScale=[round(float(q), 5) for q in fs], mean=[round(float(q), 4) for q in mu], deviation=[round(float(q), 4) for q in sd], scales=sc, weights=base64.b64encode(raw).decode()), open('../src/stage/motion/pose.json', 'w'))
print('size', os.path.getsize('../src/stage/motion/pose.json'))
