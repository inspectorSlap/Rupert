export interface TtlCache<T> {

  get(ttlMs: number): T | null;

  set(value: T): T;

  invalidate(): void;
}

export function makeCache<T>(): TtlCache<T> {
  let stored:   T | null = null;
  let storedAt: number   = 0;

  return {
    get(ttlMs: number): T | null {
      return stored !== null && Date.now() - storedAt < ttlMs ? stored : null;
    },
    set(value: T): T {
      stored   = value;
      storedAt = Date.now();
      return value;
    },
    invalidate(): void {
      stored   = null;
      storedAt = 0;
    },
  };
}
