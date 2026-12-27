type Values = Record<string, any>;
type Row = { value: Values; version: number };
type Ref = { id: string; path: string };

function copy<T>(value: T): T {
  if (value && typeof value === 'object') {
    if (Array.isArray(value)) return value.map(copy) as T;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, copy(v)])) as T;
  }
  return value;
}

export function bookingTransactionFixture() {
  const rows = new Map<string, Row>();
  const failures = { read: false, create: false, eventResultWrite: false, reviewAlertWrite: false };
  const write = (path: string, value: Values) => rows.set(path, { value: copy(value), version: (rows.get(path)?.version ?? 0) + 1 });
  const snapshot = (ref: Ref) => {
    if (failures.read) throw new Error('Fixture read failure');
    const row = rows.get(ref.path);
    const value = copy(row?.value);
    return { id: ref.id, exists: !!row, data: () => value, get: (field: string) => value?.[field] };
  };
  let conflicts = 0;

  const db = {
    collection: (name: string) => ({
      get: async () => ({ docs: [], empty: true }),
      doc: (id: string) => ({
        id, path: `${name}/${id}`,
        get: async () => snapshot({ id, path: `${name}/${id}` }),
        set: async (value: Values) => { write(`${name}/${id}`, value); },
        create: async (value: Values) => {
          const path = `${name}/${id}`;
          if (failures.create) throw new Error('Fixture create failure');
          if (rows.has(path)) throw Object.assign(new Error('exists'), { code: 6 });
          write(path, value);
        },
      }),
      orderBy: (field?: string) => ({ limit: () => ({ get: async () => {
        // Firestore leaves out documents without the ordered field: a booking with no event yet.
        const docs = field !== 'event.start' ? [] : [...rows.entries()]
          .filter(([path, row]) => path.startsWith(`${name}/`) && row.value.event?.start)
          .map(([path]) => snapshot({ path, id: path.slice(name.length + 1) }));
        return { docs, empty: docs.length === 0 };
      } }) }),
      where: (field: string, op: string, bound: number) => {
        if (name !== 'bookingOperations') return { orderBy: () => ({ limit: () => ({ get: async () => ({ docs: [], empty: true }) }) }) };
        if (op !== '<=') throw new Error('Unexpected query fixture operator');
        return { orderBy: () => ({ limit: (max: number) => ({ get: async () => {
          const docs = [...rows.entries()]
            .filter(([path, row]) => path.startsWith(`${name}/`) && typeof row.value[field] === 'number' && row.value[field] <= bound)
            .sort((a, b) => a[1].value[field] - b[1].value[field])
            .slice(0, max)
            .map(([path]) => snapshot({ path, id: path.slice(name.length + 1) }));
          return { empty: docs.length === 0, docs };
        } }) }) };
      },
    }),
    async runTransaction<T>(run: (tx: {
      get: (ref: Ref) => Promise<ReturnType<typeof snapshot>>;
      create: (ref: Ref, value: Values) => void;
      set: (ref: Ref, value: Values) => void;
      update: (ref: Ref, value: Values) => void;
    }) => Promise<T>): Promise<T> {
      for (let attempt = 0; attempt < 10; attempt++) {
        const reads = new Map<string, number>();
        const writes = new Map<string, Values>();
        const result = await run({
          async get(ref) { reads.set(ref.path, rows.get(ref.path)?.version ?? 0); return snapshot(ref); },
          create(ref, value) {
            if (failures.reviewAlertWrite && ref.path.startsWith('alerts/')) {
              failures.reviewAlertWrite = false;
              throw new Error('Fixture review alert write failed');
            }
            if (rows.has(ref.path) && !reads.has(ref.path)) throw new Error('Fixture create conflict');
            writes.set(ref.path, value);
          },
          set(ref, value) { writes.set(ref.path, value); },
          update(ref, value) {
            if (failures.eventResultWrite && value.event) { failures.eventResultWrite = false; throw new Error('Fixture write after provider success failed'); }
            writes.set(ref.path, { ...rows.get(ref.path)?.value, ...writes.get(ref.path), ...value });
          },
        });
        if ([...reads].some(([path, version]) => (rows.get(path)?.version ?? 0) !== version)) { conflicts++; continue; }
        for (const [path, value] of writes) write(path, value);
        return result;
      }
      throw new Error('Fixture transaction exceeded conflict retries');
    },
  };
  return {
    db, failures, get conflicts() { return conflicts; },
    seed: write,
    read: (path: string) => copy(rows.get(path)?.value),
    reset() { rows.clear(); conflicts = 0; Object.assign(failures, { read: false, create: false, eventResultWrite: false, reviewAlertWrite: false }); },
  };
}
