import { zoneAt } from './here';
import { BigQuery } from '@google-cloud/bigquery';
import { includeChatExtension } from '../chat/extensions';
import { settings } from '../profile/settings';
import { runInlinePython } from './sandbox-client';

// The Life runtime has access to personal datasets only. PM has a separate reader.
export async function personalQuery(
  query: string, python?: string,
  client = new BigQuery({ projectId: settings.warehouse.project }),
  compute = runInlinePython,
) {
  const options = { query, location: settings.warehouse.location, useLegacySql: false };
  const [preview] = await client.createQueryJob({ ...options, dryRun: true });
  const plan = preview.metadata.statistics?.query;
  if (plan?.statementType !== 'SELECT') throw Error('Expected a read-only BigQuery query');
  const [rows] = await client.query(options);
  return JSON.stringify(python ? await compute(python, { rows }, 180, { surface: 'life.chat-response-v1' }) : rows);
}

export function includePersonalWarehouse() {
  const { project, dataset } = settings.warehouse;
  if (!project) return;
  return includeChatExtension({
    id: 'personal-warehouse',
    sources: ['dashboard', 'android-auto', 'bridge-app'],
    open: () => ({
      tools: [{
        definition: {
          name: 'query_personal_warehouse',
          description: 'Explore authorized personal BigQuery data with Standard SQL. Start with ' + project + '.' + dataset + '.INFORMATION_SCHEMA.TABLES or COLUMNS. Use run_inline_python with data_sources.pm for work. Timestamps are stored in UTC: to group or filter by day use DATE(column, "' + zoneAt() + '") and CURRENT_DATE("' + zoneAt() + '"). Optionally run inline Python on the result using the rows input without sending the entire dataset to the model.',
          input_schema: {
            type: 'object', properties: { query: {type: 'string'}, python: {type: 'string'} }, required: ['query'],
          },
        },
        invoke: ({ query, python }) => personalQuery(String(query), typeof python === 'string' ? python : undefined),
      }],
    }),
  });
}
