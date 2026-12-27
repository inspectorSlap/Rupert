// Run after deploying indexes and before functions. No provider writes here.
const { execFileSync } = require('node:child_process');
const { deployedProject } = require('./profile.cjs');
function ready(indexes) {
  return indexes.some(index => index.queryScope === 'COLLECTION' && index.state === 'READY'
    && index.fields?.filter(f => f.fieldPath !== '__name__').length === 2
    && index.fields?.[0]?.fieldPath === 'taskId' && index.fields[0].order === 'ASCENDING'
    && index.fields?.[1]?.fieldPath === 'triggerStatus' && index.fields[1].order === 'ASCENDING');
}
async function main() {
  const token = execFileSync('gcloud', ['auth', 'print-access-token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
  const base = `https://firestore.googleapis.com/v1/projects/${deployedProject()}/databases/(default)/collectionGroups/emailDrafts/indexes`;
  const deadline = Date.now() + 12 * 60_000;
  do {
    let pageToken;
    const indexes = [];
    do {
      const url = new URL(base);
      if (pageToken) url.searchParams.set('pageToken', pageToken);
      const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`Index readiness lookup failed (${response.status})`);
      const data = await response.json();
      indexes.push(...(data.indexes ?? []));
      pageToken = data.nextPageToken;
    } while (pageToken);
    if (ready(indexes)) { console.log('PM completion lookup index is READY.'); return; }
    console.log('Waiting for PM completion lookup index to become READY...');
    await new Promise(resolve => setTimeout(resolve, 15_000));
  } while (Date.now() < deadline);
  throw new Error('PM deploy blocked: completion lookup index is not READY; retry after index build finishes.');
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { ready };
