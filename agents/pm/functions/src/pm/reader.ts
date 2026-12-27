import { GoogleAuth, Impersonated } from 'google-auth-library';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { inScope, tableScope } from './scope.js';

const policy = z
  .object({
    reader: z.string().regex(/^[a-z][a-z0-9-]{5,29}@[a-z][a-z0-9-]+\.iam\.gserviceaccount\.com$/),
    project: z.string().regex(/^[a-z][a-z0-9-]{4,29}$/),
    tables: tableScope,
    // Optional: BigQuery finds the region from the tables. Set it to run every query in one region.
    location: z.string().regex(/^[a-zA-Z0-9-]+$/).optional(),
    // Optional, as the reader's own project already has its quotas. Set it to cap what one question may scan.
    maximumBytesBilled: z.number().int().positive().safe().optional(),
  })
  .strict();
type Policy = z.infer<typeof policy>;
type Job = {
  statistics?: {
    query?: {
      statementType?: string;
      totalBytesProcessed?: string;
      referencedTables?: { projectId: string; datasetId: string; tableId: string }[];
      referencedRoutines?: unknown[];
    };
  };
  jobReference?: { jobId: string; location?: string };
  totalRows?: string;
  jobComplete?: boolean;
  errors?: unknown[];
  pageToken?: string;
  schema?: { fields: { name: string }[] };
  rows?: { f: { v: unknown }[] }[];
};
type Post = (path: 'jobs' | 'queries' | 'page', body: object) => Promise<Job>;

async function workReader(p: Policy) {
  const sourceClient = await new GoogleAuth({
    scopes: ['https://www.googleapis.com/auth/cloud-platform'],
  }).getClient();
  return new Impersonated({
    sourceClient,
    targetPrincipal: p.reader,
    lifetime: 600,
    targetScopes: ['https://www.googleapis.com/auth/bigquery'],
  });
}

// BigQuery's own explanation, so whoever wrote the query can fix it.
export function refusal(error: unknown): string {
  const e = error as { response?: { data?: { error?: { message?: unknown } } }; message?: unknown } | null;
  return String(e?.response?.data?.error?.message ?? e?.message ?? 'no reason given').slice(0, 1000);
}
const POLL_MS = 20000;

type Listed = { table: string; type?: string };
type Series = { table: string; newest: string; days?: { first: string; last: string } };

// One entry per table. Daily tables such as events_20260101 become one events_* entry with its days.
function asSeries(tables: Listed[]) {
  const entries = new Map<string, Series>();
  for (const { table, type } of tables) {
    const [, prefix, day] = (type === 'TABLE' && /^(.+_)(\d{8})$/.exec(table)) || [];
    if (!prefix || !day) {
      entries.set(table, { table, newest: table });
      continue;
    }
    const name = prefix + '*';
    const days = entries.get(name)?.days ?? { first: day, last: day };
    if (day < days.first) days.first = day;
    if (day > days.last) days.last = day;
    entries.set(name, { table: name, newest: prefix + days.last, days });
  }
  return [...entries.values()];
}

// Read for every question, so a new day appears without a settings change.
export async function pmCatalog(config: unknown) {
  const p = policy.parse(config);
  const reader = await workReader(p);
  const get = async <T>(path: string, params: Record<string, string>) =>
    (
      await reader.request<T>({
        url: 'https://bigquery.googleapis.com/bigquery/v2/projects' + path,
        params,
        timeout: 10000,
      })
    ).data;
  async function list<T>(path: string, key: string) {
    const items: T[] = [];
    let pageToken = '';
    do {
      const page = await get<Record<string, unknown>>(path, {
        maxResults: '1000',
        ...(pageToken ? { pageToken } : {}),
      });
      items.push(...((page[key] as T[] | undefined) ?? []));
      pageToken = (page.nextPageToken as string | undefined) ?? '';
    } while (pageToken);
    return items;
  }
  type Reference = { projectId: string; datasetId: string; tableId: string };
  async function datasets() {
    if (p.tables !== 'all')
      return p.tables.filter((t) => t.endsWith('*')).map((t) => t.split('.').slice(0, 2).join('.'));
    const projects = await list<{ projectReference: Reference }>('', 'projects');
    const ids = new Set([p.project, ...projects.map((x) => x.projectReference.projectId)]);
    const found = await Promise.all(
      [...ids].map((id) => list<{ datasetReference: Reference }>('/' + id + '/datasets', 'datasets')),
    );
    return found.flat().map(({ datasetReference: d }) => d.projectId + '.' + d.datasetId);
  }
  async function tablesIn(dataset: string): Promise<Listed[]> {
    const [project, id] = dataset.split('.');
    const path = '/' + project + '/datasets/' + id + '/tables';
    const found = await list<{ tableReference: Reference; type?: string }>(path, 'tables');
    return found
      .map(({ tableReference: t, type }) => ({ table: dataset + '.' + t.tableId, type }))
      .filter(({ table }) => inScope(p.tables, table));
  }
  async function schema(table: string) {
    const [project, dataset, id] = table.split('.');
    const data = await get<{ schema?: { fields: unknown[] } }>(
      '/' + project + '/datasets/' + dataset + '/tables/' + id,
      { fields: 'schema(fields(name,type,mode,fields))' },
    );
    return data.schema?.fields ?? [];
  }
  const exact = p.tables === 'all' ? [] : p.tables.filter((t) => !t.endsWith('*'));
  const listed = await Promise.all([...new Set(await datasets())].map(tablesIn));
  const catalog = await Promise.all([
    ...exact.map(async (table) => ({ table, fields: await schema(table) })),
    ...asSeries(listed.flat())
      .filter(({ table }) => !exact.includes(table))
      .map(async ({ table, newest, days }) => {
        const fields = await schema(newest).catch((error) => {
          // Listed, then removed or not readable by this account: leave it out.
          if ([403, 404].includes(error?.response?.status)) return undefined;
          throw error;
        });
        return fields && { table, ...(days ? { days } : {}), fields };
      }),
  ]);
  const readable = catalog.filter((entry) => entry !== undefined);
  if (!readable.length) throw Error('No readable PM tables');
  return readable;
}

function transport(p: Policy): Post {
  return async (path, data) => {
    const reader = await workReader(p);
    if (path === 'page') {
      const { jobId, location = p.location, ...params } = data as {
        jobId: string;
        location?: string;
        pageToken?: string;
        timeoutMs?: number;
      };
      return (
        await reader.request<Job>({
          url:
            'https://bigquery.googleapis.com/bigquery/v2/projects/' +
            p.project +
            '/queries/' +
            encodeURIComponent(jobId),
          params: { ...(location ? { location } : {}), ...params },
          timeout: 30000,
        })
      ).data;
    }
    return (
      await reader.request<Job>({
        url: 'https://bigquery.googleapis.com/bigquery/v2/projects/' + p.project + '/' + path,
        method: 'POST',
        data,
        timeout: 30000,
      })
    ).data;
  };
}

// Life supplies SQL. Only PM supplies the reader, the tables it may read and any scan limit.
export function pmReader(
  config: unknown,
  selectSql: (question: string) => Promise<string>,
  post?: Post,
  waitMs = 280000,
) {
  const p = policy.parse(config);
  const send = post ?? transport(p);
  const open = p.tables === 'all';
  return async (question: string) => {
    const deadline = Date.now() + waitMs;
    const sql = z
      .string()
      .trim()
      .min(1)
      .parse(await selectSql(question))
      .replace(/;\s*$/, '');
    // With every table allowed, the reader account and the preview below decide. A list of tables also needs
    // the text checked, because the preview doesn't name everything a query can reach. Keep the original SQL
    // for execution. Ignore comments, quoted values and BigQuery's own function groups in the check.
    const statement = sql
      .replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|--[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\//g, ' ')
      .replace(/\b(?:safe|net|keys|aead|hll_count|kll_quantiles)\s*\.(?=\s*\w+\s*\()/gi, ' ')
      .trim();
    const refs = Array.from(statement.matchAll(/`([^`]+)`/g), (m) => m[1]!).filter(
      (t) => t.includes('.') || t.includes('*'),
    );
    if (
      !open &&
      (!/^(?:select|with)\b/i.test(statement) ||
        /;|\bexternal_query\s*\(|\b(?:ml|ai)\s*\.|\binformation_schema\b/i.test(statement) ||
        !/\bfrom\b/i.test(statement) ||
        refs.some((r) => !inScope(p.tables, r)) ||
        /\.\s*\w+\s*\(/.test(statement))
    )
      throw Error('Only SELECT from allowed PM tables is supported');
    const region = p.location ? { location: p.location } : {};
    const query = {
      query: sql,
      useLegacySql: false,
      useQueryCache: false,
      ...(p.maximumBytesBilled ? { maximumBytesBilled: String(p.maximumBytesBilled) } : {}),
    };
    const dry = await send('jobs', {
      jobReference: { projectId: p.project, ...region, jobId: 'preview_' + randomUUID() },
      configuration: { dryRun: true, query },
    }).catch((error) => {
      throw Error('BigQuery refused the query: ' + refusal(error));
    });
    const plan = dry.statistics?.query;
    // A multi-step query runs as BigQuery runs it, with temporary tables, and returns its last step. The reader
    // account is read-only, so no step can change client data. The preview doesn't say which tables the steps
    // use, so a list of tables can't be enforced on one.
    const steps = plan?.statementType === 'SCRIPT';
    if (steps && !open)
      throw Error('A multi-step query needs "all" tables, because BigQuery does not say which tables it uses');
    if (!steps && plan?.statementType !== 'SELECT')
      throw Error('Client data is read-only: send a query that returns rows');
    if (
      !open &&
      (plan.referencedRoutines?.length ||
        !plan.referencedTables?.length ||
        // BigQuery stops listing tables at 50. A daily series counts once.
        plan.referencedTables.length >= 50 ||
        plan.referencedTables.some(
          (t) => !inScope(p.tables, [t.projectId, t.datasetId, t.tableId].join('.')),
        ))
    )
      throw Error('PM query outside configured scope');
    // For a multi-step query this is only a lower bound. BigQuery applies the limit to the whole job.
    const scan = Number(plan.totalBytesProcessed);
    if (p.maximumBytesBilled && !(scan <= p.maximumBytesBilled))
      throw Error(`This query would scan ${scan} bytes. The configured limit is ${p.maximumBytesBilled}`);
    const failed = (error: unknown): never => {
      throw Error('BigQuery refused the query: ' + refusal(error));
    };
    let result = await send('queries', {
      ...query,
      ...region,
      maxResults: 500,
      timeoutMs: POLL_MS,
    }).catch(failed);
    const job = result.jobReference && {
      jobId: result.jobReference.jobId,
      ...(result.jobReference.location ? { location: result.jobReference.location } : {}),
    };
    while (!result.jobComplete) {
      const left = deadline - Date.now();
      if (!job || left <= 0)
        throw Error(`The query was still running after ${Math.round(waitMs / 1000)} seconds. Narrow it.`);
      result = await send('page', { ...job, timeoutMs: Math.min(POLL_MS, left) }).catch(failed);
    }
    // BigQuery also lists warnings under errors. A failed query has no columns.
    if (!result.schema && steps && !result.errors?.length)
      throw Error('The last step returned no rows. End a multi-step query with a SELECT');
    if (!result.schema) return failed(result.errors?.[0]);
    const columns = result.schema.fields.map((f) => f.name);
    const rows: (string | null)[][] = [];
    let page = result;
    const seen = new Set<string>();
    for (;;) {
      if (!page.jobComplete) throw Error('Incomplete query page');
      for (const row of page.rows ?? []) {
        if (row.f.length !== columns.length) throw Error('Inconsistent BigQuery row');
        rows.push(
          row.f.map(({ v }) => (v == null ? null : typeof v === 'string' ? v : JSON.stringify(v))),
        );
      }
      if (!page.pageToken) break;
      if (!job || seen.has(page.pageToken)) throw Error('Incomplete query page');
      seen.add(page.pageToken);
      page = await send('page', { ...job, pageToken: page.pageToken }).catch(failed);
    }
    if (result.totalRows != null && Number(result.totalRows) !== rows.length)
      throw Error('BigQuery returned fewer rows than it counted');
    return { columns, rows };
  };
}
