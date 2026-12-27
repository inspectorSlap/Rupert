import { onRequest } from 'firebase-functions/v2/https';
import { handlePmAnalytics } from './analytics.js';
import { pmCatalog, pmReader, refusal } from './reader.js';

// PM-only deployment entry. Grant invocation to the authenticated Exchange identity.
const identity = process.env.PM_EXCHANGE_INVOKER;
if (identity && !/^[a-z][a-z0-9-]+@[a-z][a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(identity))
  throw Error('Dedicated Exchange invoker required');

export const pmAnalytics = onRequest(
  {
    invoker: identity ? [identity] : 'private',
    timeoutSeconds: 300,
    cors: false,
  },
  async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (req.method !== 'POST' || !identity) {
      res.sendStatus(403);
      return;
    }
    try {
      const config = JSON.parse(process.env.PM_QUERY_POLICY ?? '{}');
      const read = pmReader(config, async (sql) => sql);
      res.json(
        await handlePmAnalytics(req.body, async (query) => {
          if (query !== 'catalog') return read(query);
          const tables = await pmCatalog(config);
          return {
            columns: ['table', 'fields', 'days'],
            rows: tables.map((t) => [
              t.table,
              JSON.stringify(t.fields),
              'days' in t ? JSON.stringify(t.days) : null,
            ]),
          };
        }),
      );
    } catch (error) {
      // Returned to Life for this answer only. Never logged: it can quote the query.
      res.status(400).json({ ok: false, error: refusal(error) });
    }
  },
);
