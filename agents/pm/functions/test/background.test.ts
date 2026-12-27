import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const warn = vi.hoisted(() => vi.fn());
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn, error: vi.fn() }));

import { Background } from '../src/platform/background';

const later = <T>(ms: number, v: T) => new Promise<T>((r) => setTimeout(() => r(v), ms));

describe('Background', () => {
  it('drain waits for every piece of work', async () => {
    const bg = new Background();
    const done: string[] = [];
    bg.add('a', later(20, null).then(() => done.push('a')));
    bg.add('b', later(5, null).then(() => done.push('b')));
    await bg.drain();
    expect(done.sort()).toEqual(['a', 'b']);
  });

  it('does not hold up the code that hands work in', async () => {
    const bg = new Background();
    let finished = false;
    bg.add('slow', later(20, null).then(() => { finished = true; }));
    expect(finished).toBe(false);
    await bg.drain();
    expect(finished).toBe(true);
  });

  it('logs a failure as "<label> failed" and never throws', async () => {
    const bg = new Background();
    bg.add('Filtered email pass', Promise.reject(new Error('the lens fetch failed: fetch failed')));
    await expect(bg.drain()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith('Filtered email pass failed', { err: 'the lens fetch failed: fetch failed' });
  });

  it('waits for work added while it is draining', async () => {
    const bg = new Background();
    let second = false;
    bg.add('first', later(5, null).then(() => { bg.add('second', later(10, null).then(() => { second = true; })); }));
    await bg.drain();
    expect(second).toBe(true);
  });
});

describe('the Gmail handler leaves nothing running when it returns', () => {
  const src = readFileSync(join(__dirname, '../src/index.ts'), 'utf8');
  const start = src.indexOf('export const processGmailNotification');
  const body = src.slice(start, src.indexOf('\nexport const ', start));

  it('drains its background work as its last step', () => {
    expect(body).toMatch(/await background\.drain\(\);\s*\}\)\s*\);\s*$/);
  });

  it('hands every piece of unawaited work to it', () => {
    for (const label of ['upsertThreadContextState', 'notifyEmailProcessed', 'Non-client follow-up pass', 'Filtered email pass', 'SENT processing pass']) {
      expect(body).toContain(`background.add('${label}'`);
    }
  });

  it('starts no other promise it does not wait for: every statement with a .catch is awaited', () => {
    const loose = body.split(';').filter((st) => st.includes('.catch(') && !/\bawait\b/.test(st));
    expect(loose).toEqual([]);
  });
});
