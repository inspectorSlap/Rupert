/** An in-memory Firestore with the semantics the judge queue relies on, for the hermetic unit lane. test/integration runs the same queue on the emulator. */
import { FieldValue, Timestamp } from 'firebase-admin/firestore';

type Data = Record<string, any>;
export interface Write { path: string; before: Data | null; after: Data | null }

const DELETE = FieldValue.delete();
const apply = (data: Data, patch: Data) => {
  for (const [k, v] of Object.entries(patch)) {
    if (v instanceof FieldValue && v.isEqual(DELETE)) delete data[k];
    else data[k] = v;
  }
};

export class FakeFirestore {
  docs = new Map<string, Data>();
  writes: Write[] = [];        // every committed write, in order: what a document trigger would receive
  private ids = 0;

  reset(): void { this.docs.clear(); this.writes = []; this.ids = 0; }

  private commit(path: string, after: Data | null): void {
    const before = this.docs.get(path) ?? null;
    if (after) this.docs.set(path, after); else this.docs.delete(path);
    this.writes.push({ path, before: before && { ...before }, after: after && { ...after } });
  }

  private ref(path: string): any {
    const id = path.split('/').pop();
    const ref: any = {
      id, path,
      get: async () => this.snap(path, ref),
      set: async (data: Data, opts?: { merge?: boolean }) => {
        const next = opts?.merge ? { ...(this.docs.get(path) ?? {}) } : {};
        apply(next, data);
        this.commit(path, next);
      },
      update: async (patch: Data) => {
        const cur = this.docs.get(path);
        if (!cur) throw new Error(`NOT_FOUND: ${path}`);
        const next = { ...cur };
        apply(next, patch);
        this.commit(path, next);
      },
      delete: async () => this.commit(path, null),
    };
    return ref;
  }

  private snap(path: string, ref: any): any {
    const d = this.docs.get(path);
    return { id: ref.id, ref, exists: !!d, data: () => (d ? { ...d } : undefined), get: (k: string) => d?.[k] };
  }

  private query(col: string, keep: (d: Data) => boolean, limit?: number): any {
    return {
      get: async () => {
        const docs = [...this.docs.entries()]
          .filter(([p, d]) => p.startsWith(`${col}/`) && keep(d))
          .slice(0, limit ?? Number.POSITIVE_INFINITY)
          .map(([p]) => { const ref = this.ref(p); return this.snap(p, ref); });
        return { docs, empty: docs.length === 0, size: docs.length };
      },
      where: (f: string, op: string, v: any) => this.query(col, (d) => keep(d) && test(d[f], op, v), limit),
      limit: (size: number) => this.query(col, keep, size),
    };
  }

  collection(col: string): any {
    return {
      ...this.query(col, () => true),
      doc: (id?: string) => this.ref(`${col}/${id ?? `auto-${++this.ids}`}`),
    };
  }

  async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
    const writes: (() => Promise<void>)[] = [];
    const result = await fn({
      get: (ref: any) => ref.get(),
      update: (ref: any, patch: Data) => writes.push(() => ref.update(patch)),
      set: (ref: any, data: Data) => writes.push(() => ref.set(data)),
      delete: (ref: any) => writes.push(() => ref.delete()),
    });
    for (const write of writes) await write();
    return result;
  }
}

function test(actual: any, op: string, want: any): boolean {
  if (op === '==') return actual === want;
  if (op === '<=') return actual instanceof Timestamp && want instanceof Timestamp && actual.toMillis() <= want.toMillis();
  if (op === 'in') return (want as any[]).includes(actual);
  throw new Error(`fake firestore: unsupported operator ${op}`);
}

export const db = new FakeFirestore();
