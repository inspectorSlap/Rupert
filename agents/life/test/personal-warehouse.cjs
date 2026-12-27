const { test } = require('node:test');
const assert = require('node:assert/strict');
const { personalQuery } = require('../lib/platform/personal-warehouse');
test('Life previews arbitrary personal SQL, passes complete results to offline Python and refuses writes', async () => {
  const rows = Array.from({length: 512}, (_, i) => ({value:i}));
  const query = 'SELECT * FROM personal.INFORMATION_SCHEMA.TABLES';
  let count = 0;
  const client = {
    async createQueryJob(options) {
      assert.equal(options.dryRun, true);
      return [{metadata:{statistics:{query:{statementType: options.query.split(' ')[0]}}}}];
    },
    async query(options) { assert.equal(options.query, query); count++; return [rows]; },
  };
  assert.deepEqual(JSON.parse(await personalQuery(query, undefined, client)), rows);
  assert.equal(await personalQuery(query, 'len(rows)', client, async (_, inputs) => inputs.rows.length), '512');
  await assert.rejects(personalQuery('DELETE FROM personal.x',undefined,client), /read-only/);
  assert.equal(count,2);
});
