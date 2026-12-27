import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { logger } from 'firebase-functions/v2';
import { BRIDGE_CACHE_MS, BRIDGE_LOG, BRIDGE_REFRESH_MS, forgetBridgeSecrets, isBridgeAuthed, type ReadVersion } from '../src/platform/bridge-auth';

function secret(...values: (string | null)[]) {
  const s = { values, down: false, reads: 0 };
  const read: ReadVersion = async (version) => {
    s.reads++;
    if (s.down) throw new Error('HTTP 503');
    const n = version === 'latest' ? s.values.length : Number(version);
    const value = s.values[n - 1];
    return value ? { value, version: n } : null;
  };
  return Object.assign(s, { read });
}
const as = (authorization?: string) => ({ headers: { authorization } });

beforeEach(() => { vi.useFakeTimers({ now: new Date('2026-12-13T15:00:00Z') }); forgetBridgeSecrets(); vi.stubEnv('BRIDGE_APP_SECRET', 'bound'); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('the phone app\'s secret', () => {
  it('accepts the newest and the one before it, says which, and refuses anything older', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const s = secret('first', 'old', 'new');
    expect(await isBridgeAuthed(as('Bearer new'), s.read)).toBe(true);
    expect(await isBridgeAuthed(as('Bearer old'), s.read)).toBe(true);
    expect(await isBridgeAuthed(as('Bearer first'), s.read)).toBe(false);
    expect(info.mock.calls).toEqual([[BRIDGE_LOG, { secret: 'newest' }], [BRIDGE_LOG, { secret: 'previous' }]]);
  });

  it('refuses the old one once it is disabled, when the values read before that run out', async () => {
    const s = secret('old', 'new');
    expect(await isBridgeAuthed(as('Bearer old'), s.read)).toBe(true);
    s.values[0] = null;
    vi.advanceTimersByTime(BRIDGE_CACHE_MS);
    expect(await isBridgeAuthed(as('Bearer old'), s.read)).toBe(false);
    expect(await isBridgeAuthed(as('Bearer new'), s.read)).toBe(true);
  });

  it('picks up a value stored a moment ago, but a forged bearer can\'t make it read every time', async () => {
    const s = secret('old');
    expect(await isBridgeAuthed(as('Bearer old'), s.read)).toBe(true);
    s.values.push('new');
    expect(await isBridgeAuthed(as('Bearer new'), s.read)).toBe(true);
    const reads = s.reads;
    for (let i = 0; i < 20; i++) expect(await isBridgeAuthed(as(`Bearer guess${i}`), s.read)).toBe(false);
    expect(s.reads).toBe(reads);
    vi.advanceTimersByTime(BRIDGE_REFRESH_MS);
    await isBridgeAuthed(as('Bearer guess'), s.read);
    expect(s.reads).toBeGreaterThan(reads);
  });

  it('with Secret Manager down, keeps to the values it last read, or else the one bound at deploy', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const s = secret('old', 'new');
    s.down = true;
    expect(await isBridgeAuthed(as('Bearer bound'), s.read)).toBe(true);
    s.down = false;
    vi.advanceTimersByTime(BRIDGE_REFRESH_MS);
    expect(await isBridgeAuthed(as('Bearer new'), s.read)).toBe(true);
    s.down = true;
    vi.advanceTimersByTime(BRIDGE_CACHE_MS);
    expect(await isBridgeAuthed(as('Bearer old'), s.read)).toBe(true);
    expect(await isBridgeAuthed(as('Bearer bound'), s.read)).toBe(false);
  });

  it('refuses everything when there is no secret at all', async () => {
    vi.stubEnv('BRIDGE_APP_SECRET', ' ');
    for (const h of [undefined, '', 'Bearer ', 'Bearer', 'Bearer undefined', 'Basic bound', 'bound']) expect(await isBridgeAuthed(as(h), null)).toBe(false);
  });

  it('is awaited by every caller, and is the only place the secret is compared', () => {
    const src = path.join(__dirname, '../src');
    const files = (fs.readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts') && !f.endsWith('bridge-auth.ts'));
    const code = files.map((f) => fs.readFileSync(path.join(src, f), 'utf8')).join('\n').replace(/^\s*\/\/.*$/gm, '');
    const calls = code.match(/.{0,8}isBridgeAuthed\(/g) ?? [];
    expect(calls.length).toBeGreaterThan(20);
    expect(calls.filter((c) => !c.endsWith('!(await isBridgeAuthed('))).toEqual([]);
    expect(code).not.toMatch(/process\.env(\.|\[')BRIDGE_APP_SECRET/);
  });
});

it('nothing Life deploys reads the shared key', () => {
  const src = path.join(__dirname, '../src');
  const files = (fs.readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts'));
  expect(files.filter((f) => fs.readFileSync(path.join(src, f), 'utf8').includes('SWARM_LLM_API_KEY'))).toEqual([]);
});
