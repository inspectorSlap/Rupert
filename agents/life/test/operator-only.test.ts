/** Life's endpoints that read the operator's data or start work answer only the operator, and check before doing anything. */
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { operatorOverHttp } from '../src/platform/operator-auth';
import { settings } from '../src/profile/settings';

const read = (p: string) => readFileSync(resolve(__dirname, '../src', p), 'utf8');
const res = () => { const r: any = { code: 0, body: null }; r.status = (c: number) => { r.code = c; return { json: (b: unknown) => { r.body = b; } }; }; return r; };
const req = (h?: string) => ({ get: (n: string) => (n.toLowerCase() === 'authorization' ? h : undefined) });
const operator = { email: 'operator@example.com', email_verified: true, firebase: { sign_in_provider: 'google.com' } };

describe('operatorOverHttp', () => {
  const before = settings.operatorEmail;
  beforeAll(() => { settings.operatorEmail = operator.email; });
  afterAll(() => { settings.operatorEmail = before; });

  it("passes the operator's verified token and answers nothing itself", async () => {
    const r = res();
    expect(await operatorOverHttp(req('Bearer t'), r, async () => operator)).toBe(true);
    expect(r.code).toBe(0);
  });

  it('refuses no token, a bad token, another account and an unverified email, with 401', async () => {
    const cases: [string | undefined, (t: string) => Promise<any>][] = [
      [undefined, async () => operator],
      ['Bearer bad', async () => { throw new Error('invalid'); }],
      ['Bearer t', async () => ({ ...operator, email: 'someone@example.com' })],
      ['Bearer t', async () => ({ ...operator, email_verified: false })],
      ['Basic t', async () => operator],
    ];
    for (const [h, verify] of cases) {
      const r = res();
      expect(await operatorOverHttp(req(h), r, verify)).toBe(false);
      expect(r.code).toBe(401);
    }
  });
});

describe('every endpoint in index.ts checks its caller first', () => {
  const src = read('index.ts') + read('aperture/triggers.ts');
  const starts = [...src.matchAll(/const (\w+)\s*=\s*(?:[^\n;]* \? undefined : |hasExchange \? )?(on[A-Z]\w*|scheduledJob)\(/g)];
  const endpoints = starts.map((m, i) => ({ name: m[1]!, kind: m[2]!, body: src.slice(m.index, starts[i + 1]?.index) }))
    .filter((e) => e.kind === 'onCall' || e.kind === 'onRequest');
  // The Exchange's webhook proves itself with a shared secret, which handleSwarmSignal checks.
  const WEBHOOK = 'swarmSignal';
  const GUARD = /requireOperator\((?:(?:req|request)\.)?auth\)|if \(!\(await operatorOverHttp\(req, res\)\)\)|if \(!\(await isBridgeAuthed\(req\)\)\)/;

  it('finds them', () => expect(endpoints.length).toBeGreaterThan(50));

  it.each(endpoints.filter((e) => e.name !== WEBHOOK))('$name', ({ kind, body }) => {
    const handler = body.slice(body.search(/async\s*\(/));
    const guard = handler.search(GUARD);
    expect(guard, 'checks the caller').toBeGreaterThan(-1);
    if (kind === 'onCall') expect(handler).toMatch(/requireOperator\(/);
    expect(handler.slice(0, guard), 'nothing runs before the check').not.toMatch(/await |\.get\(\)|db\.|fetch\(/);
  });

  it('the Exchange webhook passes its secret on to be checked', () => {
    expect(endpoints.find((e) => e.name === WEBHOOK)!.body).toMatch(/acceptedWebhookSecrets\(/);
  });
});

describe('Hacker News', () => {
  it('chat reads it and has no tool that writes for it, not even a draft', () => {
    const chat = read('chat/rupert.ts');
    expect(chat).not.toMatch(/hn_post_comment|postComment\(|hn_draft|hnDrafts/);
    expect(chat).toMatch(/name: 'hn_search'/);
  });
});
