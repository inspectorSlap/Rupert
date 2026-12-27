import './fixtures/profile';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const H = vi.hoisted(() => {
  class FakeTimestamp {
    constructor(private readonly ms: number) {}
    toMillis() { return this.ms; }
  }
  const SERVER_TIMESTAMP = Symbol('serverTimestamp');

  function resolvePatch(patch: Record<string, any>): Record<string, any> {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(patch)) out[k] = v === SERVER_TIMESTAMP ? new FakeTimestamp(Date.now()) : v;
    return out;
  }

  class FakeSnap {
    constructor(public readonly id: string, private readonly _data: Record<string, any> | undefined) {}
    get exists() { return this._data !== undefined; }
    data() { return this._data; }
  }

  class FakeFirestore {
    private store = new Map<string, { rev: number; data: Record<string, any> }>();
    private commitDelay = new Map<string, { gate: Promise<void>; onPause: () => void }>();
    private afterQueryHooks: Array<() => void> = [];
    readCounts = new Map<string, number>();
    commitLog: { path: string; data: Record<string, any> }[] = [];
    onCommit: ((path: string, data: Record<string, any>) => void) | null = null;

    reset() {
      this.store.clear();
      this.commitDelay.clear();
      this.afterQueryHooks.length = 0;
      this.readCounts.clear();
      this.commitLog.length = 0;
      this.onCommit = null;
    }

    seed(collection: string, id: string, data: Record<string, any>) {
      this.store.set(`${collection}/${id}`, { rev: 0, data: { ...data } });
    }

    raw(collection: string, id: string) {
      return this.store.get(`${collection}/${id}`)?.data;
    }

    forceWrite(collection: string, id: string, patch: Record<string, any>) {
      const path = `${collection}/${id}`;
      const prev = this.store.get(path);
      this.store.set(path, { rev: (prev?.rev ?? 0) + 1, data: { ...(prev?.data ?? {}), ...resolvePatch(patch) } });
    }

    delayCommitOf(path: string, gate: Promise<void>, onPause: () => void) {
      this.commitDelay.set(path, { gate, onPause });
    }

    afterNextQuery(fn: () => void) {
      this.afterQueryHooks.push(fn);
    }

    collection(name: string) {
      const self = this;
      return {
        doc(id: string) { return { path: `${name}/${id}`, id }; },
        where(field: string, op: string, value: any) { return self.query(name, [[field, op, value]]); },
      };
    }

    private query(name: string, filters: [string, string, any][]) {
      const self = this;
      const api: any = {
        where(field: string, op: string, value: any) { return self.query(name, [...filters, [field, op, value]]); },
        limit() { return api; },
        async get() {
          const docs: FakeSnap[] = [];
          for (const [path, stored] of self.store) {
            if (!path.startsWith(`${name}/`)) continue;
            const id = path.slice(name.length + 1);
            const ok = filters.every(([f, op, v]) => (op === '==' ? stored.data[f] === v : true));
            if (ok) docs.push(new FakeSnap(id, { ...stored.data }));
          }
          const hooks = self.afterQueryHooks.splice(0);
          for (const h of hooks) h();
          return { docs };
        },
      };
      return api;
    }

    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      for (let attempt = 0; attempt < 10; attempt++) {
        const reads = new Map<string, number>();
        const writes = new Map<string, Record<string, any>>();
        const tx = {
          get: async (ref: { path: string; id: string }) => {
            this.readCounts.set(ref.path, (this.readCounts.get(ref.path) ?? 0) + 1);
            const stored = this.store.get(ref.path);
            reads.set(ref.path, stored?.rev ?? 0);
            return new FakeSnap(ref.id, stored ? { ...stored.data } : undefined);
          },
          update: (ref: { path: string }, patch: Record<string, any>) => {
            const base = writes.get(ref.path) ?? { ...(this.store.get(ref.path)?.data ?? {}) };
            writes.set(ref.path, { ...base, ...resolvePatch(patch) });
          },
          set: (ref: { path: string }, data: Record<string, any>) => {
            writes.set(ref.path, resolvePatch(data));
          },
        };

        const result = await fn(tx);
        const touched = new Set<string>([...reads.keys(), ...writes.keys()]);
        for (const path of touched) {
          const delay = this.commitDelay.get(path);
          if (delay) {
            this.commitDelay.delete(path);
            delay.onPause();
            await delay.gate;
          }
        }
        let ok = true;
        for (const [path, readRev] of reads) {
          if ((this.store.get(path)?.rev ?? 0) !== readRev) { ok = false; break; }
        }
        if (ok) {
          for (const [path, data] of writes) {
            const prevRev = this.store.get(path)?.rev ?? 0;
            this.store.set(path, { rev: prevRev + 1, data });
            this.commitLog.push({ path, data });
            this.onCommit?.(path, data);
          }
          return result;
        }
      }
      throw new Error('FakeFirestore: too many transaction retries');
    }
  }

  const fakeDb = new FakeFirestore();
  const fakeAdmin = { firestore: { FieldValue: { serverTimestamp: () => SERVER_TIMESTAMP } } };
  const deliverMock = vi.fn(async (_entry: any) => ({ feedId: 'fake-feed', pushed: true, reason: 'test' }));

  return { FakeTimestamp, fakeDb, fakeAdmin, deliverMock };
});

vi.mock('../src/firestore/admin', () => ({ db: H.fakeDb, admin: H.fakeAdmin }));
vi.mock('../src/comms/deliver', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/comms/deliver')>();
  return { ...actual, deliver: H.deliverMock };
});

import { drainPlaceQuestionsAtArrival, isWaitingForHome } from '../src/location/place-questions-drainer';
import { DELIVERY_SOURCES, pushDecision } from '../src/comms/deliver';
import { COL } from '../src/firestore/collections';

const { fakeDb, deliverMock, FakeTimestamp } = H;
const CONF = COL.pendingPlaceConfirmations;
const ts = (ms: number) => new FakeTimestamp(ms);
const HOUR = 3600_000;
const NOW = Date.parse('2026-11-15T12:00:00Z');

const deferred = <T = void>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
};

function seed(id: string, over: Record<string, any> = {}) {
  fakeDb.seed(CONF, id, {
    status: 'pending',
    askWhenHome: true,
    question: `where were you, ${id}?`,
    createdAt: ts(NOW - 3 * HOUR),
    expiresAt: ts(NOW + 24 * HOUR),
    deliveredAt: null,
    ...over,
  });
}

function deliveredIds() {
  return deliverMock.mock.calls.map((c: any[]) => c[0].grounding.requestId as string);
}

beforeEach(() => {
  fakeDb.reset();
  deliverMock.mockClear();
});

describe('isWaitingForHome — pure eligibility (pending + askWhenHome + unexpired + undelivered)', () => {
  it('eligible only when all four hold', () => {
    expect(isWaitingForHome({ status: 'pending', askWhenHome: true, deliveredAt: null }, NOW)).toBe(true);
    expect(isWaitingForHome({ status: 'answered', askWhenHome: true, deliveredAt: null }, NOW)).toBe(false);
    expect(isWaitingForHome({ status: 'pending', askWhenHome: false, deliveredAt: null }, NOW)).toBe(false);
    expect(isWaitingForHome({ status: 'pending', askWhenHome: true, deliveredAt: ts(NOW - 1) }, NOW)).toBe(false);
    expect(isWaitingForHome({ status: 'pending', askWhenHome: true, deliveredAt: null, expiresAt: ts(NOW - 1) }, NOW)).toBe(false);
    expect(isWaitingForHome({ status: 'pending', askWhenHome: true, deliveredAt: null, expiresAt: ts(NOW + 1) }, NOW)).toBe(true);
  });
});

describe('drainPlaceQuestionsAtArrival — eligibility filter against a mixed in-memory fixture (qa1, R1)', () => {
  it('delivers only pending + askWhenHome + unexpired + undelivered — the rest are skipped', async () => {
    seed('eligible');
    seed('realtime-ask', { askWhenHome: false });
    seed('expired', { expiresAt: ts(NOW - 1) });
    seed('already-delivered', { deliveredAt: ts(NOW - HOUR) });
    seed('answered', { status: 'answered' });

    const delivered = await drainPlaceQuestionsAtArrival(NOW);

    expect(delivered).toBe(1);
    expect(deliveredIds()).toEqual(['eligible']);
    expect(fakeDb.raw(CONF, 'eligible')!.deliveredAt).toBeTruthy();
    for (const skipped of ['realtime-ask', 'expired', 'answered']) {
      expect(fakeDb.raw(CONF, skipped)!.deliveredAt).toBeNull();
    }
    expect(fakeDb.raw(CONF, 'already-delivered')!.deliveredAt.toMillis()).toBe(NOW - HOUR);
  });
});

describe('a stop that moved off pending is never delivered, even if askWhenHome + unexpired hold (qa2, R4/K1)', () => {
  it('a question answered before the drain never reaches deliver()', async () => {
    seed('answered-already', { status: 'answered' });

    const delivered = await drainPlaceQuestionsAtArrival(NOW);

    expect(delivered).toBe(0);
    expect(deliverMock).not.toHaveBeenCalled();
  });

  it('a question answered BETWEEN the batch query and its own claim transaction is still never delivered', async () => {
    seed('answered-mid-drain');
    fakeDb.afterNextQuery(() => fakeDb.forceWrite(CONF, 'answered-mid-drain', { status: 'answered' }));

    const delivered = await drainPlaceQuestionsAtArrival(NOW);

    expect(delivered).toBe(0);
    expect(deliverMock).not.toHaveBeenCalled();
    expect(fakeDb.raw(CONF, 'answered-mid-drain')!.deliveredAt ?? null).toBeNull();
  });
});

describe('sequential double-drain delivers each question at most once (qa3, R2)', () => {
  it('the second run over the same fixture delivers nothing new', async () => {
    seed('a');
    seed('b');

    const first = await drainPlaceQuestionsAtArrival(NOW);
    expect(first).toBe(2);
    expect(deliveredIds().sort()).toEqual(['a', 'b']);

    deliverMock.mockClear();
    const second = await drainPlaceQuestionsAtArrival(NOW);
    expect(second).toBe(0);
    expect(deliverMock).not.toHaveBeenCalled();
  });
});

describe('two concurrent drains racing on the SAME claim transaction (qa4, R5/K2)', () => {
  it('deliver() fires exactly once; the loser retries, observes deliveredAt already set, and skips deliver()', async () => {
    seed('contested');
    const path = `${CONF}/contested`;

    const release = deferred();
    const paused = deferred();
    fakeDb.delayCommitOf(path, release.promise, () => paused.resolve());

    const pA = drainPlaceQuestionsAtArrival(NOW);
    await paused.promise;
    const pB = drainPlaceQuestionsAtArrival(NOW);
    const deliveredB = await pB;
    release.resolve();
    const deliveredA = await pA;

    expect(deliverMock).toHaveBeenCalledTimes(1);
    expect(deliveredA + deliveredB).toBe(1);
    expect((fakeDb.readCounts.get(path) ?? 0)).toBeGreaterThanOrEqual(3);
    expect(fakeDb.commitLog.filter((c) => c.path === path)).toHaveLength(1);
    expect(fakeDb.raw(CONF, 'contested')!.deliveredAt).toBeTruthy();
  });
});

describe('per-question call order: claim-commit, then deliver() — never the reverse (qa5, R5/K2)', () => {
  it('every delivered id is recorded "claimed:<id>" strictly before "delivered:<id>"', async () => {
    const recorder: string[] = [];
    fakeDb.onCommit = (path, data) => {
      if (path.startsWith(`${CONF}/`) && data.deliveredAt != null) recorder.push(`claimed:${path.slice(CONF.length + 1)}`);
    };
    deliverMock.mockImplementation(async (entry: any) => {
      recorder.push(`delivered:${entry.grounding.requestId}`);
      return { feedId: 'fake-feed', pushed: true, reason: 'test' };
    });

    seed('a');
    seed('b');
    seed('c');

    const delivered = await drainPlaceQuestionsAtArrival(NOW);
    expect(delivered).toBe(3);

    const ids = ['a', 'b', 'c'];
    for (const id of ids) {
      const claimedAt = recorder.indexOf(`claimed:${id}`);
      const deliveredAt = recorder.indexOf(`delivered:${id}`);
      expect(claimedAt, `claimed:${id} missing`).toBeGreaterThanOrEqual(0);
      expect(deliveredAt, `delivered:${id} missing`).toBeGreaterThanOrEqual(0);
      expect(claimedAt).toBeLessThan(deliveredAt);
    }
    expect(recorder.filter((r) => r.startsWith('delivered:')).every((r) => recorder.indexOf(`claimed:${r.slice('delivered:'.length)}`) < recorder.indexOf(r))).toBe(true);

    deliverMock.mockReset();
    deliverMock.mockImplementation(async (_entry: any) => ({ feedId: 'fake-feed', pushed: true, reason: 'test' }));
  });
});

describe("DELIVERY_SOURCES['place-questions'] always pushes (qa7, R1)", () => {
  it("defaultPush is 'always'", () => {
    expect(DELIVERY_SOURCES['place-questions'].defaultPush).toBe('always');
  });
  it('pushDecision pushes regardless of severity, fired, or priority', () => {
    expect(pushDecision({ source: 'place-questions' }).push).toBe(true);
    expect(pushDecision({ source: 'place-questions', severity: 'info', fired: false, priority: 5 }).push).toBe(true);
    expect(pushDecision({ source: 'place-questions', severity: 'critical', fired: true, priority: 1 }).push).toBe(true);
    expect(pushDecision({ source: 'place-questions', suppressPush: true }).push).toBe(false);
  });
});
