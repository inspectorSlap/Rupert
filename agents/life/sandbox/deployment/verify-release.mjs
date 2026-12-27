import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {resolve} from 'node:path';

// Consume a private test-installation record from the release operator. This is
// an evidence gate, not a substitute for collecting the checks on that revision.
const [image, evidence] = process.argv.slice(2);
assert.match(image ?? '', /@sha256:[0-9a-f]{64}$/);
assert.ok(evidence, 'Provide a private deployment verification record');
const record = JSON.parse(readFileSync(resolve(evidence),'utf8'));
const git = (...args) => execFileSync('git', args,{encoding:'utf8'}).trim();
assert.equal(record.commit,git('rev-parse','HEAD'));
assert.equal(git('status','--porcelain','--untracked-files=normal'),'','Use a clean release tree');
assert.equal(record.image,image);
assert.equal(record.environment,'test');
assert.ok(record.revision && record.project && record.verifiedBy);
assert.ok(Date.now() >= Date.parse(record.checkedAt) && Date.now()-Date.parse(record.checkedAt) < 86400000);
for(const key of [
  'workerNoRoles','firestoreDenied','secretsDenied','storageDenied','warehouseDenied',
  'internetDnsDenied','internetIpDenied','googleApiDenied','parallelClean','sequentialClean',
  'environmentClean','tamperDenied','otherInvoker403','lifeInvokerWorks','analysisMatches',
  'minerMatches','chatMatches','workReadViaPm','writeDenied','datasetDenied','scanDenied',
  'lifeClientWarehouseDenied','clientMarkerGone','noRowsInBackupsOrTraces',
]) assert.equal(record.checks?.[key], true, 'Missing test evidence: '+key);
console.log('Deployment evidence present for this revision');
