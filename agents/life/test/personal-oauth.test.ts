import { describe, expect, it, vi } from 'vitest';
const { readCallback, save } = require('../scripts/setup-personal-oauth.cjs');

describe('the personal Google sign-in', () => {
  it('takes a code only from the sign-in it started', () => {
    expect(readCallback('/callback?state=s&code=c', 's')).toEqual({ code: 'c' });
    expect(readCallback('/callback?state=other&code=c', 's')).toBeNull();
    expect(readCallback('/callback?code=c', 's')).toBeNull();
    expect(readCallback('/callback?state=s&error=access_denied', 's').error).toMatch(/access_denied/);
    expect(readCallback('/favicon.ico', 's')).toBeNull();
  });

  it('makes the secret when it is missing, and never puts the token on the command line', () => {
    const run = vi.fn((_: string, args: string[]) => { if (args.includes('describe')) throw new Error('NOT_FOUND'); });
    save('demo-life', 'the-token', run);
    expect(run.mock.calls.map(c => c[1][1])).toEqual(['describe', 'create', 'versions']);
    expect(JSON.stringify(run.mock.calls.map(c => c[1]))).not.toContain('the-token');
    expect((run.mock.calls[2] as any)[2].input).toBe('the-token');
    expect(run.mock.calls.every(c => c[1].includes('--project=demo-life'))).toBe(true);
  });
});
