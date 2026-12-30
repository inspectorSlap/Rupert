const test = require('node:test');
const assert = require('node:assert/strict');

async function run(code) {
  const res = await fetch('https://synthetic.invalid/runInline', {
    headers: {Authorization:'Bearer test'},
    body: JSON.stringify({code,inputs:{},timeoutSec:60}),
  });
  const reply = await res.json();
  assert.equal(reply.ok, true, JSON.stringify(reply));
  return reply.result;
}

test('data libraries that need threads work in the isolated worker', async t => {
  require('./helpers/python.cjs')(t);
  assert.deepEqual(await run(`
import io
import numpy as np, pandas as pd, polars as pl
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import cross_val_score
rng = np.random.default_rng(0)
n = 300000
frame = pl.DataFrame({"g": rng.integers(0, 9, n), "x": rng.normal(size=n), "y": rng.normal(size=n)})
buf = io.BytesIO()
frame.write_parquet(buf)
buf.seek(0)
back = pl.read_parquet(buf)
close = abs(back.select(pl.corr("x", "y")).item() - np.corrcoef(frame["x"], frame["y"])[0, 1]) < 1e-9
buf = io.BytesIO()
frame.to_pandas().to_parquet(buf)
buf.seek(0)
x = rng.random((400, 3))
score = cross_val_score(LogisticRegression(), x, (x[:, 0] > 0.5).astype(int), n_jobs=2).mean()
result = [back.group_by("g").len().height, bool(close), len(pd.read_parquet(buf)), bool(score > 0.8)]
`), [9, true, 300000, true]);
});

test('a number prints as a number, and compressed tables come back whole', async t => {
  require('./helpers/python.cjs')(t);
  assert.deepEqual(await run(`
import io
import numpy as np, pandas as pd
frame = pd.DataFrame({"x": np.arange(5000.0), "s": ["a", "b"] * 2500})
same = []
for how in ("brotli", "snappy", "zstd", "gzip"):
    buf = io.BytesIO()
    frame.to_parquet(buf, compression=how)
    buf.seek(0)
    same.append(pd.read_parquet(buf).equals(frame))
result = [str({"r": np.float64(0.5), "n": np.int64(3), "ok": np.bool_(True)}), same]
`), ["{'r': 0.5, 'n': 3, 'ok': True}", [true, true, true, true]]);
});

test('a job can start threads and nothing else', async t => {
  require('./helpers/python.cjs')(t);
  const denied = await run(`
import ctypes, errno, os, platform, socket, subprocess, threading
libc = ctypes.CDLL(None, use_errno=True)
CLONE = 220 if platform.machine() == "aarch64" else 56
def raw(number, flags):
    ctypes.set_errno(0)
    if libc.syscall(ctypes.c_long(number), ctypes.c_long(flags), *[ctypes.c_long(0)] * 4) == 0:
        os._exit(77)
    return errno.errorcode[ctypes.get_errno()]
def attempt(fn):
    try:
        fn()
        return "allowed"
    except PermissionError:
        return "denied"
direct = [socket.socket, socket.socketpair, os.fork, lambda: subprocess.run(["/bin/true"]),
    lambda: os.posix_spawn("/bin/true", ["true"], {})]
result = {"main": [attempt(fn) for fn in direct]}
thread = threading.Thread(target=lambda: result.update(thread=[attempt(fn) for fn in direct]))
thread.start()
thread.join()
threaded = 0x10000 | 0x800 | 0x100
namespaces = [0x80, 0x20000, 0x2000000, 0x4000000, 0x8000000, 0x10000000, 0x20000000, 0x40000000]
result["process"] = [raw(CLONE, 17), raw(CLONE, 0x100 | 17)]
result["namespace"] = [raw(CLONE, threaded | flag) for flag in namespaces]
result["clone3"] = raw(435, 0)
`);
  assert.deepEqual(denied, { main: Array(5).fill('denied'), thread: Array(5).fill('denied'),
    process: Array(2).fill('EPERM'), namespace: Array(8).fill('EPERM'), clone3: 'ENOSYS' });
});
