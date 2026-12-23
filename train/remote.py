"""Read single members of the FurElise archive with HTTP range requests."""
import io, urllib.request, zipfile
URL = 'https://huggingface.co/datasets/rcwang/for_elise/resolve/main/dataset.zip'
class Remote(io.RawIOBase):
    def __init__(self, block=1 << 20):
        r = urllib.request.urlopen(urllib.request.Request(URL, method='HEAD'))
        self.url, self.size, self.pos, self.block, self.cache = r.url, int(r.headers['Content-Length']), 0, block, {}
    def seekable(self): return True
    def readable(self): return True
    def tell(self): return self.pos
    def seek(self, o, w=0):
        self.pos = o if w == 0 else self.pos + o if w == 1 else self.size + o
        return self.pos
    def fetch(self, a, b):
        q = urllib.request.Request(self.url, headers={'Range': f'bytes={a}-{b-1}'})
        return urllib.request.urlopen(q, timeout=60).read()
    def read(self, n=-1):
        n = self.size - self.pos if n < 0 else min(n, self.size - self.pos)
        out = b''
        while n > 0:
            k = self.pos // self.block
            if k not in self.cache:
                if len(self.cache) > 8: self.cache.pop(next(iter(self.cache)))
                self.cache[k] = self.fetch(k * self.block, min(self.size, (k + 1) * self.block))
            part = self.cache[k][self.pos - k * self.block:][:n]
            out += part; self.pos += len(part); n -= len(part)
        return out
    def readinto(self, b):
        d = self.read(len(b)); b[:len(d)] = d; return len(d)
