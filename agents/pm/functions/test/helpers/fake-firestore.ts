export interface LoggedWrite { path: string; id: string; before: any; after: any }

const DELETE = Symbol('FieldValue.delete');
const NOW = Symbol('FieldValue.serverTimestamp');

const stamp = (ms: number) => ({ toMillis: () => ms, toDate: () => new Date(ms) });

export function fakeFirestore() {
  const store = new Map<string, Map<string, any>>();
  const writes: LoggedWrite[] = [];
  const fail: { next?: Error; transactionCommit?: Error } = {};
  let autoId = 0;
  let revision = 0;
  let transactionConflicts = 0;
  const versions = new Map<string, number>();

  const col = (name: string) => { if (!store.has(name)) store.set(name, new Map()); return store.get(name)!; };

  const apply = (doc: any, patch: any) => {
    const out = { ...doc };
    for (const [k, v] of Object.entries(patch)) {
      if (v === DELETE) delete out[k];
      else out[k] = v === NOW ? stamp(Date.now()) : v;
    }
    return out;
  };
  const write = (name: string, id: string, after: any) => {
    const before = col(name).get(id) ?? null;
    if (after === null) col(name).delete(id); else col(name).set(id, after);
    const path = `${name}/${id}`;
    versions.set(path, ++revision);
    writes.push({ path, id, before, after });
  };
  const throwIfFailing = () => { if (fail.next) { const e = fail.next; fail.next = undefined; throw e; } };

  const snap = (name: string, id: string) => {
    const data = col(name).get(id);
    return { id, exists: data !== undefined, data: () => data, get: (f: string) => data?.[f], ref: docRef(name, id) };
  };

  function docRef(name: string, id: string): any {
    return {
      id,
      path: `${name}/${id}`,
      collectionName: name,
      get: async () => snap(name, id),
      create: async (v: any) => {
        throwIfFailing();
        if (col(name).has(id)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 });
        write(name, id, apply({}, v));
      },
      set: async (v: any, o?: { merge?: boolean }) => { throwIfFailing(); write(name, id, apply(o?.merge ? col(name).get(id) ?? {} : {}, v)); },
      update: async (v: any) => {
        throwIfFailing();
        if (!col(name).has(id)) throw Object.assign(new Error('NOT_FOUND'), { code: 5 });
        write(name, id, apply(col(name).get(id), v));
      },
      delete: async () => { throwIfFailing(); if (col(name).has(id)) write(name, id, null); },
    };
  }

  const query = (name: string, filters: Array<(d: any) => boolean>, limit = Infinity, after?: string): any => ({
    where: (f: string, op: string, v: any) => query(name, [...filters, (d) => {
      if (op === '==') return d[f] === v;
      if (op === 'in') return v.includes(d[f]);
      if (op === 'not-in') return d[f] != null && !v.includes(d[f]);
      if (op === '>=') return (d[f]?.toMillis?.() ?? d[f]) >= (v?.toMillis?.() ?? v);
      if (op === '<') return d[f] < v;
      if (op === '<=') return (d[f]?.toMillis?.() ?? d[f]) <= (v?.toMillis?.() ?? v);
      throw new Error(`fake firestore: no ${op}`);
    }], limit, after),
    limit: (count: number) => query(name, filters, count, after),
    startAfter: (doc: { id: string }) => query(name, filters, limit, doc.id),
    orderBy: (f?: string) => query(name, f?.includes('.') ? [...filters, (d) => f.split('.').reduce((v, k) => v?.[k], d) !== undefined] : filters, limit, after),
    get: async () => {
      const ids = [...col(name).keys()];
      const docs = ids.slice(after === undefined ? 0 : ids.indexOf(after) + 1).filter((id) => filters.every((p) => p(col(name).get(id)))).slice(0, limit).map((id) => snap(name, id));
      return { empty: docs.length === 0, size: docs.length, docs };
    },
  });

  const db: any = {
    collection: (name: string) => ({
      doc: (id: string = `auto-${++autoId}`) => docRef(name, id),
      add: async (v: any) => { const id = `auto-${++autoId}`; await docRef(name, id).set(v); return { id }; },
      ...query(name, []),
    }),
    doc(path: string) {
      const split = path.lastIndexOf('/');
      return docRef(path.slice(0, split), path.slice(split + 1));
    },
    batch: () => {
      const ops: Array<() => Promise<void>> = [];
      return {
        update: (ref: any, v: any) => { ops.push(() => ref.update(v)); },
        set: (ref: any, v: any, o?: any) => { ops.push(() => ref.set(v, o)); },
        delete: (ref: any) => { ops.push(() => ref.delete()); },
        commit: async () => { for (const op of ops) await op(); },
      };
    },
    async runTransaction(fn: (tx: any) => Promise<any>) {
      for (let attempt = 0; attempt < 8; attempt++) {
        const initial = revision;
        const reads = new Map<string, number>();
        let queryRead = false;
        const staged = new Map<string, { ref: any; data: any }>();
        const stage = (ref: any, patch: any, mode: 'set' | 'merge' | 'update' | 'delete') => {
          const old = staged.get(ref.path)?.data ?? col(ref.collectionName).get(ref.id);
          if (mode === 'update' && old === undefined) throw Object.assign(new Error('NOT_FOUND'), { code: 5 });
          const data = mode === 'delete' ? null : apply(mode === 'set' ? {} : old, patch);
          staged.set(ref.path, { ref, data });
        };
        const result = await fn({
          async get(ref: any) {
            if (staged.size) throw new Error('All transaction reads must precede writes');
            if (ref.path) reads.set(ref.path, versions.get(ref.path) ?? 0);
            else queryRead = true;
            return ref.get();
          },
          create: (ref: any, v: any) => {
            if (staged.has(ref.path) || col(ref.collectionName).has(ref.id)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 });
            stage(ref, v, 'set');
          },
          update: (ref: any, v: any) => stage(ref, v, 'update'),
          set: (ref: any, v: any, o: any) => stage(ref, v, o?.merge ? 'merge' : 'set'),
          delete: (ref: any) => stage(ref, null, 'delete'),
        });
        if ((queryRead && revision !== initial) ||
            [...reads].some(([path, version]) => (versions.get(path) ?? 0) !== version)) {
          transactionConflicts++;
          continue;
        }
        if (staged.size) {
          throwIfFailing();
          if (fail.transactionCommit) {
            const error = fail.transactionCommit;
            fail.transactionCommit = undefined;
            throw error;
          }
          for (const { ref, data } of staged.values()) write(ref.collectionName, ref.id, data);
        }
        return result;
      }
      throw new Error('Transaction fixture exhausted optimistic retries');
    },
  };

  const admin = {
    firestore: Object.assign(() => db, {
      FieldValue: { serverTimestamp: () => NOW, delete: () => DELETE },
      Timestamp: { fromMillis: stamp, fromDate: (d: Date) => stamp(d.getTime()), now: () => stamp(Date.now()) },
    }),
  };

  return {
    db, admin, writes, fail,
    get transactionConflicts() { return transactionConflicts; },
    doc: (name: string, id: string) => col(name).get(id),
    ids: (name: string) => [...col(name).keys()],
    seed: (name: string, id: string, data: any) => {
      col(name).set(id, data);
      versions.set(`${name}/${id}`, ++revision);
    },
  };
}
