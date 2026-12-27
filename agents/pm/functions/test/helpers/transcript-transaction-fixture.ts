import { Timestamp } from 'firebase-admin/firestore';

function clone<T>(value: T): T {
  if (value instanceof Timestamp) return Timestamp.fromMillis(value.toMillis()) as T;
  if (Array.isArray(value)) return value.map(clone) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, clone(entry)])) as T;
  }
  return value;
}

export function transcriptTransactionFixture() {
  const rows = new Map<string, { version: number; value: Record<string, unknown> }>();
  let conflicts = 0;
  let failCommit: ((value: Record<string, unknown>) => boolean) | undefined;
  const db = {
    collection: (collection: string) => ({
      doc: (id: string) => ({
        id, path: `${collection}/${id}`,
        async get() {
          const value = rows.get(`${collection}/${id}`)?.value;
          return { data: () => value && clone(value) };
        },
      }),
    }),
    async runTransaction<T>(fn: (tx: {
      get: (ref: { path: string }) => Promise<{ exists: boolean; data: () => Record<string, unknown> | undefined }>;
      set: (ref: { path: string }, value: Record<string, unknown>) => void;
    }) => Promise<T>): Promise<T> {
      for (let attempt = 0; attempt < 5; attempt++) {
        const readVersions = new Map<string, number>();
        const writes = new Map<string, Record<string, unknown>>();
        const result = await fn({
          async get({ path }) {
            const row = rows.get(path);
            readVersions.set(path, row?.version ?? 0);
            const value = row?.value;
            return { exists: Boolean(row), data: () => value && clone(value) };
          },
          set({ path }, value) {
            writes.set(path, clone(value));
          },
        });
        if ([...readVersions].some(([path, version]) => (rows.get(path)?.version ?? 0) !== version)) {
          conflicts++;
          continue;
        }
        if (failCommit && [...writes.values()].some(failCommit)) {
          failCommit = undefined;
          throw new Error('Fixture commit failure');
        }
        for (const [path, value] of writes) rows.set(path, { version: (rows.get(path)?.version ?? 0) + 1, value });
        return result;
      }
      throw new Error('Transaction fixture exhausted retries');
    },
  };
  return {
    db,
    delete(collection: string, id: string) { rows.delete(`${collection}/${id}`); },
    seedReview(sessionId: string, operator: string, itemIds: string[]) {
      rows.set(`transcriptAnalyses/${sessionId}`, {
        version: 1,
        value: { operator, analysis: JSON.stringify({ recommended: itemIds.map(id => ({ id })), nearMiss: [] }) },
      });
    },
    get conflicts() { return conflicts; },
    documents(collection: string) {
      return [...rows].filter(([path]) => path.startsWith(`${collection}/`)).map(([, row]) => clone(row.value));
    },
    failNextCommitMatching(predicate: (value: Record<string, unknown>) => boolean) { failCommit = predicate; },
    reset() { rows.clear(); conflicts = 0; failCommit = undefined; },
  };
}
