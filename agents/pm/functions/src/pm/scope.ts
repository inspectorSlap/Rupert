import { z } from 'zod';

const dataset = '[a-z][a-z0-9-]+\\.\\w+\\.';
// An exact table, a daily series such as events_*, or * for a whole dataset.
const allowed = new RegExp(`^${dataset}(?:(?!__)[\\w-]+|(?:(?!__)[\\w-]+_)?\\*)$`);
const reference = new RegExp(`^${dataset}(?!__)(?:[\\w-]+\\*?|\\*)$`);

// "all" is whatever the dedicated reader can read. Its IAM access is the outer limit either way.
export const tableScope = z.union([z.literal('all'), z.array(z.string().regex(allowed)).min(1)]);
export type TableScope = z.infer<typeof tableScope>;

// BigQuery matches a wildcard by prefix, so events_* also covers events_intraday_20260101.
export function inScope(scope: TableScope, table: string) {
  if (!reference.test(table)) return false;
  if (scope === 'all') return true;
  return scope.some((entry) =>
    entry.endsWith('*') ? table.startsWith(entry.slice(0, -1)) : table === entry,
  );
}
