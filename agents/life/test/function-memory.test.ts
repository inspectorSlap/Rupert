import { describe, it, expect } from 'vitest';

type Deployed = { __endpoint?: { availableMemoryMb?: unknown } };

describe('function memory', () => {
  it('no function deploys under 512 MB', async () => {
    const index = (await import('../src/index')) as unknown as Record<string, Deployed>;
    const functions = Object.entries(index).filter(([, f]) => f?.__endpoint);
    expect(functions.length).toBe(process.env.RUPERT_PUBLISH_CONTRACT === 'true' ? 87 : 82);
    const under = functions.filter(([, f]) => !(Number(f.__endpoint!.availableMemoryMb) >= 512)).map(([n, f]) => `${n}: ${String(f.__endpoint!.availableMemoryMb)}`);
    expect(under).toEqual([]);
  }, 60_000);
});
