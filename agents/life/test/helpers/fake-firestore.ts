type Data = Record<string, any>;
const ARRAY_UNION = Symbol('arrayUnion'), INCREMENT = Symbol('increment'), DELETE = Symbol('delete');

function applyMerge(base: Data, patch: Data): Data {
  const out: Data = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v && v[DELETE]) delete out[k];
    else if (v && v[ARRAY_UNION]) out[k] = [...new Set([...(Array.isArray(out[k]) ? out[k] : []), ...v[ARRAY_UNION]])];
    else if (v && v[INCREMENT] !== undefined) out[k] = (out[k] ?? 0) + v[INCREMENT];
    else if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && !v.toMillis && out[k] && typeof out[k] === 'object') out[k] = applyMerge(out[k], v);
    else out[k] = v;
  }
  return out;
}
const resolveSentinels = (d: Data) => applyMerge({}, d);

const copy = (v: any): any => {
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(copy);
  if (v && typeof v === 'object' && !v.toMillis) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copy(x)]));
  return v;
};

export function makeFakeFirestore() {
  const store = new Map<string, Map<string, Data>>();
  let seq = 0;
  const coll = (name: string) => { if (!store.has(name)) store.set(name, new Map()); return store.get(name)!; };
  const snap = (name: string, id: string) => {
    const d = coll(name).get(id);
    return { id, exists: !!d, data: () => (d ? copy(d) : undefined), get: (f: string) => f.split('.').reduce((o: any, k) => o?.[k], d), ref: docRef(name, id) };
  };
  function docRef(name: string, id?: string): any {
    const docId = id ?? `auto${++seq}`;
    return {
      id: docId,
      get: async () => snap(name, docId),
      set: async (data: Data, opts?: { merge?: boolean; mergeFields?: string[] }) => { coll(name).set(docId, opts?.mergeFields
        ? { ...(coll(name).get(docId) ?? {}), ...resolveSentinels(Object.fromEntries(opts.mergeFields.map(f => [f, data[f]]))) }
        : opts?.merge ? applyMerge(coll(name).get(docId) ?? {}, data) : resolveSentinels(data)); },
      create: async (data: Data) => { if (coll(name).has(docId)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 }); coll(name).set(docId, resolveSentinels(data)); },
      update: async (data: Data) => { if (!coll(name).has(docId)) throw Object.assign(new Error('NOT_FOUND'), { code: 5 }); coll(name).set(docId, applyMerge(coll(name).get(docId)!, data)); },
      collection: (sub: string) => collRef(`${name}/${docId}/${sub}`),
      _coll: name,
    };
  }
  function query(name: string, filters: [string, string, any][], lim?: number): any {
    return {
      where: (f: string, op: string, v: any) => query(name, [...filters, [f, op, v]], lim),
      limit: (n: number) => query(name, filters, n),
      orderBy: () => query(name, filters, lim),
      get: async () => {
        const docs = [...coll(name).keys()].map(id => snap(name, id)).filter(s => filters.every(([f, op, v]) => (op === 'in' ? v.includes(s.get(f)) : op === 'array-contains' ? Array.isArray(s.get(f)) && s.get(f).includes(v) : op === '>=' ? s.get(f) !== undefined && s.get(f) >= v : s.get(f) === v))).slice(0, lim ?? 1e9);
        return { docs, empty: !docs.length, size: docs.length };
      },
    };
  }
  function collRef(name: string): any {
    return { ...query(name, []), doc: (id?: string) => docRef(name, id), add: async (data: Data) => { const r = docRef(name); await r.set(data); return r; } };
  }
  const db: any = {
    collection: (name: string) => collRef(name),
    getAll: async (...refs: any[]) => refs.map(r => snap(r._coll, r.id)),
    batch: () => { const ops: (() => Promise<void>)[] = []; return { set: (r: any, d: Data, o?: any) => ops.push(() => r.set(d, o)), commit: async () => { for (const op of ops) await op(); } }; },
    runTransaction: async (fn: (tx: any) => Promise<any>) => fn({ get: (r: any) => r.get(), set: (r: any, d: Data, o?: any) => r.set(d, o), update: (r: any, d: Data) => r.update(d) }),
    _store: store,
  };
  const Timestamp = { now: () => ({ toMillis: () => Date.now(), toDate: () => new Date() }), fromDate: (d: Date) => ({ toMillis: () => d.getTime(), toDate: () => d }), fromMillis: (ms: number) => ({ toMillis: () => ms, toDate: () => new Date(ms) }) };
  const admin: any = { firestore: { FieldValue: { arrayUnion: (...v: any[]) => ({ [ARRAY_UNION]: v }), increment: (n: number) => ({ [INCREMENT]: n }), serverTimestamp: () => new Date(), delete: () => ({ [DELETE]: true }) }, Timestamp } };
  return { db, admin };
}
