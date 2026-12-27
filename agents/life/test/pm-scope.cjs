// Invented Google Analytics-style tables. pm-emulator.cjs loads this file.
const test = require('node:test');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const load = require('node:module').createRequire(join(__dirname, '../../pm/functions/package.json'));

const site = 'demo-work.analytics_100200300';
const events = [
  { name: 'event_date', type: 'STRING' },
  { name: 'event_name', type: 'STRING' },
];
const day = (n) => new Date(Date.UTC(2026, 0, n)).toISOString().slice(0, 10).replaceAll('-', '');
const daily = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => 'events_' + day(from + i));
const policy = (tables) => ({
  project: 'demo-work',
  location: 'US',
  reader: 'pm-reports@demo-work.iam.gserviceaccount.com',
  tables,
  maximumBytesBilled: 1000,
});

// Answers as BigQuery does: lists come in pages and a wildcard previews as one table.
function warehouse(t, datasets, { projects = [], hidden = [] } = {}) {
  const auth = load('google-auth-library');
  const calls = [];
  const page = (key, items, params) => {
    const from = Number(params.pageToken ?? 0);
    const next = from + 25;
    return {
      [key]: items.slice(from, next),
      ...(next < items.length ? { nextPageToken: String(next) } : {}),
    };
  };
  t.mock.method(auth.GoogleAuth.prototype, 'getClient', async () => ({}));
  t.mock.method(auth.Impersonated.prototype, 'request', async function ({ url, params }) {
    assert.equal(this.targetPrincipal, 'pm-reports@demo-work.iam.gserviceaccount.com');
    const path = url.replace('https://bigquery.googleapis.com/bigquery/v2/', '');
    calls.push(path);
    const [, projectId, , datasetId, , tableId] = path.split('/');
    const tables = datasets[projectId + '.' + datasetId];
    const name = [projectId, datasetId, tableId].join('.');
    if (!projectId)
      return {
        data: page(
          'projects',
          projects.map((id) => ({ projectReference: { projectId: id } })),
          params,
        ),
      };
    if (!datasetId) {
      const found = Object.keys(datasets).filter((id) => id.startsWith(projectId + '.'));
      const reference = (id) => ({ datasetReference: { projectId, datasetId: id.split('.')[1] } });
      return { data: page('datasets', found.map(reference), params) };
    }
    if (!tableId) {
      const found = tables.map((id) => ({
        type: id.startsWith('view_') ? 'VIEW' : 'TABLE',
        tableReference: { projectId, datasetId, tableId: id },
      }));
      return { data: page('tables', found, params) };
    }
    if (!tables?.includes(tableId) || hidden.includes(name))
      throw Object.assign(Error('refused'), { response: { status: hidden.includes(name) ? 403 : 404 } });
    return { data: { schema: { fields: events } } };
  });
  return { calls };
}

async function reader(tables, { limits = {}, waitMs, ...options } = {}) {
  const { pmReader } = await import('../../pm/functions/lib/pm/reader.js');
  const sent = [];
  const read = pmReader(
    { ...policy(tables), ...limits },
    async (sql) => sql,
    async (path, body) => {
      sent.push(path);
      if (options.refuse?.[path]) throw options.refuse[path];
      if (path === 'page') return options.page(body);
      if (path === 'queries')
        return options.run
          ? options.run(body)
          : { jobComplete: true, schema: { fields: [{ name: 'n' }] }, rows: [{ f: [{ v: '1' }] }] };
      const { query } = body.configuration.query;
      const names = Array.from(
        query.matchAll(/(?:from|join)\s+`?([\w*.-]+\.[\w*.-]+\.[\w*-]+)`?/gi),
        (m) => m[1],
      );
      const referencedTables = [...new Set(names)].map((name) => {
        const [projectId, datasetId, tableId] = name.split('.');
        return { projectId, datasetId, tableId };
      });
      return {
        statistics: {
          query: {
            statementType: 'SELECT',
            totalBytesProcessed: '10',
            referencedTables,
            ...options.plan,
          },
        },
      };
    },
    waitMs,
  );
  return { read, sent };
}
const count = (table) => 'SELECT COUNT(*) AS n FROM `' + table + '`';

test('a missing, empty or malformed table setting refuses everything', async () => {
  const { pmReader, pmCatalog } = await import('../../pm/functions/lib/pm/reader.js');
  const wrong = [undefined, null, '', [], {}, 'ALL', '*', ['all'], ['*'], [''], ['events_*'], [site]];
  wrong.push([site + '.events*'], [site + '.*_events'], ['demo-work.*'], ['demo-work.*.events_*']);
  wrong.push([site + '.__TABLES__'], [site + '.events_*', '']);
  for (const tables of wrong) {
    assert.throws(
      () => pmReader(policy(tables), async () => count(site + '.events_*')),
      JSON.stringify(tables),
    );
    await assert.rejects(pmCatalog(policy(tables)));
  }
});

test('each kind of table setting allows its own tables and no others', async () => {
  const other = 'demo-work.payroll.salaries';
  const cases = [
    [
      [site + '.events_20260101'],
      [site + '.events_20260101'],
      [site + '.events_20260102', site + '.events_*', site + '.events_2026010*', other],
    ],
    [
      [site + '.events_*'],
      [site + '.events_*', site + '.events_202601*', site + '.events_20260301'],
      [
        site + '.event*',
        site + '.*',
        site + '.users_20260101',
        'demo-work.analytics_1002003001.events_*',
        other,
      ],
    ],
    [
      [site + '.*'],
      [site + '.*', site + '.events_*', site + '.users_20260101'],
      [
        'demo-work.analytics_1002003001.events_*',
        other,
        site + '.__TABLES__',
        site + '.INFORMATION_SCHEMA.TABLES',
      ],
    ],
    [
      [site + '.events_*', 'demo-work.reports.sales'],
      [site + '.events_*', 'demo-work.reports.sales'],
      ['demo-work.reports.costs', other],
    ],
    [
      'all',
      [site + '.events_*', other, 'demo-client.sales.orders'],
      [],
    ],
  ];
  for (const [setting, allowed, refused] of cases) {
    const { read, sent } = await reader(setting);
    for (const table of allowed) assert.deepEqual((await read(count(table))).rows, [['1']], table);
    sent.length = 0;
    for (const table of refused) await assert.rejects(read(count(table)), /allowed PM tables/, table);
    assert.deepEqual(sent, []);
  }
});

test('the preview catches a table the query text hides', async () => {
  const series = [site + '.events_*'];
  const hiding = count(site + '.events_*') + ' JOIN demo-work.payroll.salaries USING (id)';
  const { read, sent } = await reader(series);
  await assert.rejects(read(hiding), /outside configured scope/);
  assert.deepEqual(sent, ['jobs']);
  const inside = {
    projectId: 'demo-work',
    datasetId: 'analytics_100200300',
    tableId: 'events_20260101',
  };
  const refuse = async (plan, why = /outside configured scope/, setting = series) => {
    const { read, sent } = await reader(setting, { plan });
    await assert.rejects(read(count(site + '.events_*')), why);
    assert.deepEqual(sent, ['jobs']);
  };
  // BigQuery leaves tables out of a list this long.
  await refuse({ referencedTables: Array(50).fill(inside) });
  await refuse({ referencedTables: [] });
  await refuse({ referencedTables: [{ ...inside, tableId: 'INFORMATION_SCHEMA.TABLES' }] });
  await refuse({ referencedRoutines: [{}] });
  for (const setting of [series, 'all']) {
    await refuse({ statementType: 'INSERT' }, /read-only/, setting);
    await refuse({ totalBytesProcessed: '1001' }, /would scan 1001 bytes. The configured limit is 1000/, setting);
  }
});

test('"all" allows any SELECT the reader can run, with no scan limit unless one is set', async () => {
  const wide = await reader('all', {
    limits: { maximumBytesBilled: undefined, location: undefined },
    plan: { totalBytesProcessed: '9000000000000', referencedTables: [], referencedRoutines: [{}] },
    run: async (body) => {
      assert.ok(!('maximumBytesBilled' in body) && !('location' in body));
      return { jobComplete: true, schema: { fields: [{ name: 'n' }] }, rows: [{ f: [{ v: '1' }] }] };
    },
  });
  for (const sql of [
    'SELECT 1',
    'SELECT demo.udf(event_name) FROM `' + site + '.events_*`',
    'SELECT table_name FROM `' + site + '.INFORMATION_SCHEMA.TABLES`',
    'SELECT SAFE.PARSE_DATE("%Y%m%d", event_date) FROM `' + site + '.events_*`',
  ])
    assert.deepEqual((await wide.read(sql)).rows, [['1']], sql);
});

test('a multi-step query runs with "all" and returns its last step', async () => {
  const sql =
    'DECLARE first STRING DEFAULT "20260101"; CREATE TEMP TABLE t AS SELECT event_name FROM `' +
    site +
    '.events_*` WHERE _TABLE_SUFFIX >= first; SELECT COUNT(*) AS n FROM t;';
  const plan = { statementType: 'SCRIPT', totalBytesProcessed: '0', referencedTables: undefined };
  const all = await reader('all', {
    plan,
    run: async (body) => {
      assert.equal(body.query, sql.slice(0, -1));
      assert.equal(body.maximumBytesBilled, '1000');
      return { jobComplete: true, schema: { fields: [{ name: 'n' }] }, rows: [{ f: [{ v: '5' }] }] };
    },
  });
  assert.deepEqual(await all.read(sql), { columns: ['n'], rows: [['5']] });
  const silent = await reader('all', { plan, run: async () => ({ jobComplete: true }) });
  await assert.rejects(silent.read(sql), /End a multi-step query with a SELECT/);
  // The preview names no tables for one, so a list can't be enforced.
  const listed = await reader([site + '.events_*'], { plan });
  await assert.rejects(listed.read(count(site + '.events_*')), /needs "all" tables/);
  assert.deepEqual(listed.sent, ['jobs']);
});

test("a list of tables still allows BigQuery's own function groups", async () => {
  const { read, sent } = await reader([site + '.events_*']);
  const from = ' FROM `' + site + '.events_*`';
  await read('SELECT SAFE.PARSE_DATE("%Y%m%d", event_date), NET.HOST(event_name), HLL_COUNT.INIT(event_name)' + from);
  sent.length = 0;
  for (const call of ['demo.udf(event_name)', 'safe.demo.udf(event_name)', 'net2.host(event_name)'])
    await assert.rejects(read('SELECT ' + call + from), /allowed PM tables/, call);
  assert.deepEqual(sent, []);
});

test('a slow query is waited for, and one past the limit says so', async () => {
  const running = { jobComplete: false, jobReference: { projectId: 'demo-work', jobId: 'j1', location: 'EU' } };
  const done = { jobComplete: true, schema: { fields: [{ name: 'n' }] }, rows: [{ f: [{ v: '7' }] }], totalRows: '1' };
  const asked = [];
  const slow = await reader('all', {
    run: async () => running,
    page: async (body) => (asked.push(body), asked.length < 3 ? running : done),
  });
  assert.deepEqual((await slow.read('SELECT 7 AS n')).rows, [['7']]);
  assert.deepEqual(slow.sent, ['jobs', 'queries', 'page', 'page', 'page']);
  assert.deepEqual(asked[0], { jobId: 'j1', location: 'EU', timeoutMs: 20000 });
  const stuck = await reader('all', { waitMs: 0, run: async () => running });
  await assert.rejects(stuck.read('SELECT 7 AS n'), /still running/);
});

test("BigQuery's own reason reaches whoever asked", async () => {
  const error = Object.assign(Error('Request failed with status code 400'), {
    response: { data: { error: { message: 'Unrecognized name: evnt_name at [1:8]' } } },
  });
  for (const step of ['jobs', 'queries']) {
    const { read } = await reader('all', { refuse: { [step]: error } });
    await assert.rejects(read('SELECT evnt_name'), /BigQuery refused the query: Unrecognized name: evnt_name/);
  }
});

test('a list of tables keeps the query read-only and free of external functions', async () => {
  const { read, sent } = await reader([site + '.events_*']);
  const table = '`' + site + '.events_*`';
  for (const sql of [
    'DELETE FROM ' + table + ' WHERE true',
    'WITH x AS (SELECT 1) SELECT * FROM x; DROP TABLE ' + table,
    "SELECT * FROM EXTERNAL_QUERY('demo.us.db', 'SELECT 1'), " + table,
    'SELECT demo.udf(event_name) FROM ' + table,
    'SELECT * FROM ML.PREDICT(MODEL `demo-work.models.x`, TABLE ' + table + ')',
    'SELECT 1',
  ])
    await assert.rejects(read(sql), /allowed PM tables/, sql);
  assert.deepEqual(sent, []);
  const many = { jobComplete: true, schema: { fields: [{ name: 'n' }] }, rows: [], totalRows: '501' };
  const wide = await reader('all', { run: async () => many });
  await assert.rejects(wide.read(count(site + '.events_*')), /fewer rows/);
});

test('the model sees a daily series once, and a new day without a settings change', async (t) => {
  const { pmCatalog } = await import('../../pm/functions/lib/pm/reader.js');
  const datasets = {
    [site]: [...daily(1, 60), 'events_intraday_' + day(61), 'users_' + day(60), 'view_summary'],
    'demo-work.payroll': ['salaries'],
  };
  const { calls } = warehouse(t, datasets);
  const setting = policy([site + '.events_*']);
  const before = await pmCatalog(setting);
  assert.deepEqual(before, [
    { table: site + '.events_*', days: { first: '20260101', last: '20260301' }, fields: events },
    {
      table: site + '.events_intraday_*',
      days: { first: '20260302', last: '20260302' },
      fields: events,
    },
  ]);
  assert.ok(calls.every((call) => !call.includes('payroll')));
  // Fields come from the newest day.
  const described = calls
    .filter((call) => call.includes('/tables/'))
    .map((call) => call.split('/').pop());
  assert.deepEqual(described, ['events_20260301', 'events_intraday_20260302']);

  // The next day: the oldest table expires, and the finished day replaces the intraday one.
  datasets[site] = [...daily(2, 61), 'events_intraday_' + day(62), 'users_' + day(61), 'view_summary'];
  const [after] = await pmCatalog(setting);
  assert.deepEqual(after.days, { first: '20260102', last: '20260302' });
  const { read } = await reader(setting.tables);
  assert.deepEqual((await read(count(site + '.events_' + day(61)))).rows, [['1']]);

  const whole = (await pmCatalog(policy([site + '.*']))).map((entry) => entry.table);
  assert.deepEqual(
    whole,
    ['events_*', 'events_intraday_*', 'users_*', 'view_summary'].map((id) => site + '.' + id),
  );
});

test('"all" lists what the reader can read, and exact tables still need no listing', async (t) => {
  const { pmCatalog } = await import('../../pm/functions/lib/pm/reader.js');
  const datasets = {
    [site]: daily(1, 3),
    'demo-work.reports': ['sales', 'private'],
    'demo-client.sales': ['orders'],
  };
  const { calls } = warehouse(t, datasets, {
    projects: ['demo-work', 'demo-client'],
    hidden: ['demo-work.reports.private'],
  });
  const all = (await pmCatalog(policy('all'))).map((entry) => entry.table);
  assert.deepEqual(all.sort(), [
    'demo-client.sales.orders',
    site + '.events_*',
    'demo-work.reports.sales',
  ]);
  calls.length = 0;
  const [sales, ...rest] = await pmCatalog(policy(['demo-work.reports.sales']));
  assert.deepEqual([sales, rest], [{ table: 'demo-work.reports.sales', fields: events }, []]);
  assert.deepEqual(calls, ['projects/demo-work/datasets/reports/tables/sales']);
  await assert.rejects(pmCatalog(policy(['demo-work.reports.private'])), /refused/);
  datasets['demo-work.empty'] = [];
  await assert.rejects(pmCatalog(policy(['demo-work.empty.*'])), /No readable PM tables/);
});

test(
  'a WITH query over a daily series runs in the BigQuery emulator',
  { skip: !process.env.RUPERT_BQ_EMULATOR },
  async () => {
    const endpoint = process.env.RUPERT_BQ_EMULATOR;
    assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d+$/);
    const run = async (body) => {
      const res = await fetch(endpoint + '/bigquery/v2/projects/demo-work/queries', {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ useLegacySql: false, ...body }),
      });
      const data = await res.json();
      assert.ok(res.ok && !data.errors?.length, JSON.stringify(data.error ?? data.errors));
      return data;
    };
    for (const [date, opens] of [
      ['20260101', 1],
      ['20260102', 2],
      ['20260103', 3],
    ])
      await run({
        query:
          'CREATE TABLE `demo-work.reports.events_' +
          date +
          "` AS SELECT '" +
          date +
          "' AS event_date, 'page_view' AS event_name FROM UNNEST(GENERATE_ARRAY(1, " +
          opens +
          '))',
      });
    const { read } = await reader(['demo-work.reports.events_*'], { run });
    const result = await read(
      "WITH views AS (SELECT event_date FROM `demo-work.reports.events_*` WHERE _TABLE_SUFFIX BETWEEN '20260102' AND '20260103' AND event_name = 'page_view') SELECT event_date, COUNT(*) AS views FROM views GROUP BY event_date ORDER BY event_date",
    );
    assert.deepEqual(result, {
      columns: ['event_date', 'views'],
      rows: [
        ['20260102', '2'],
        ['20260103', '3'],
      ],
    });
  },
);

test('unquoted CTE and a second results page keep all rows', async () => {
  const { pmReader } = await import('../../pm/functions/lib/pm/reader.js');
  const rows = Array.from({ length: 500 }, () => ({ f: [{ v: '1' }] }));
  const read = pmReader(
    policy('all'),
    async () => 'WITH t AS (SELECT * FROM demo-work.reports.sales) SELECT * FROM t;',
    async (path, body) => {
      if (path === 'jobs')
        return {
          statistics: {
            query: {
              statementType: 'SELECT',
              totalBytesProcessed: '10',
              referencedTables: [{ projectId: 'demo-work', datasetId: 'reports', tableId: 'sales' }],
            },
          },
        };
      if (path === 'queries')
        return {
          jobComplete: true,
          jobReference: { jobId: 'job' },
          pageToken: 'next',
          schema: { fields: [{ name: 'n' }] },
          totalRows: '501',
          rows,
        };
      assert.deepEqual(body, { pageToken: 'next', jobId: 'job' });
      return { jobComplete: true, rows: [{ f: [{ v: '2' }] }] };
    },
  );
  const output = await read('sales');
  assert.equal(output.rows.length, 501);
  assert.deepEqual(output.rows[500], ['2']);
});
