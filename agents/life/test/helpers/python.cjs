const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
module.exports = function installPython(t) {
  // One fresh worker per call. Life still performs the real approval and audit checks.
  const dispatch = `
import json, sys
from runner import execute
j=json.load(sys.stdin)
print(json.dumps(execute(j['code'],j['inputs'],j.get('mode','inline'),j['timeoutSec'])))
`;
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url,'https://synthetic.invalid/runInline');
    assert.equal(init.headers.Authorization,'Bearer test');
    attempts++;
    const reply = execFileSync('docker', ['run','--rm','--pull=never','-i','--network=none',
      '--read-only','--tmpfs','/tmp:rw,noexec,nosuid,size=64m','--cap-drop=ALL',
      '--security-opt=no-new-privileges','--user','65534:65534','--memory=1g','--cpus=1',
      '--pids-limit=64','-e','OPENBLAS_NUM_THREADS=1','-e','PYTHONDONTWRITEBYTECODE=1',
      'rupert-life-compute:local','python','-c',dispatch],{input:init.body,timeout:200000});
    return new Response(reply);
  });
  return () => attempts;
};
