// Home with no Exchange: one empty address, and nothing reports, rotates or binds an Exchange secret.
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });
type Functions = Record<string, { __endpoint?: { secretEnvironmentVariables?: { key: string }[] } } | undefined>;
const load = async (address: string) => {
  vi.resetModules();
  vi.stubEnv('HOME_EXCHANGE_URL', address);
  const index = (await import('../src/index')) as unknown as Functions;
  const functions = Object.entries(index).filter(([, f]) => f?.__endpoint);
  return { names: functions.map(([n]) => n), secrets: functions.flatMap(([, f]) => (f!.__endpoint!.secretEnvironmentVariables ?? []).map((s) => s.key)) };
};

it('loses his report, his key rotation and his questions, and nothing else', async () => {
  const full = await load('https://exchange.example.invalid'), alone = await load('');
  expect(full.names.filter((n) => !alone.names.includes(n)).sort()).toEqual(['exchangeKeyRotation', 'homeStatusHeartbeat', 'swarmSignal']);
  expect(full.secrets).toContain('SWARM_API_KEY');
  expect(alone.secrets).toContain('HOME_LOCATION');
  expect(alone.secrets.filter((s) => /SWARM/.test(s))).toEqual([]);
}, 60_000);
