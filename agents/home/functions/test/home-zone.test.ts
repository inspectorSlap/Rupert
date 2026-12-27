import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

async function home(env: Record<string, string>) {
  vi.resetModules();
  for (const k of ['HOME_TIMEZONE', 'HOME_STORE_ZONE']) vi.stubEnv(k, env[k] ?? '');
  const { homeDay, HOME_ZONE, STORE_ZONE } = await import('../src/platform/home');
  const jobs = { ...(await import('../src/entry/prices')), ...(await import('../src/entry/warehouse')), ...(await import('../src/entry/groceries')) };
  const { HomeLocationSchema } = await import('../src/weather/location');
  const cron = (name: 'storePrices' | 'purchasesExport' | 'groceryNight') => (jobs[name] as any).__endpoint.scheduleTrigger;
  const crons = (['storePrices', 'purchasesExport', 'groceryNight'] as const).map((n) => [cron(n).schedule, cron(n).timeZone]);
  return { HOME_ZONE, STORE_ZONE, crons, late: homeDay(Date.parse('2026-12-14T03:00:00Z')), weather: HomeLocationSchema.parse({ lat: 1, lon: 1, label: 'Home' }).timeZone };
}
const at = (zone: string) => [['0 5 * * *', zone], ['50 5 * * *', zone], ['15 6 * * *', zone]];

describe("the home's clock", () => {
  it('is New York with nothing set, and with the store zone alone, as before', async () => {
    const before = { HOME_ZONE: 'America/New_York', STORE_ZONE: 'America/New_York', crons: at('America/New_York'), late: '2026-12-13', weather: 'America/New_York' };
    expect(await home({})).toEqual(before);
    expect(await home({ HOME_STORE_ZONE: 'America/New_York' })).toEqual(before);
  });

  it('moves the days, the nightly jobs, and the weather together', async () => {
    expect(await home({ HOME_TIMEZONE: 'Europe/Berlin' })).toEqual({ HOME_ZONE: 'Europe/Berlin', STORE_ZONE: 'Europe/Berlin', crons: at('Europe/Berlin'), late: '2026-12-14', weather: 'Europe/Berlin' });
  });

  it('lets a store across a zone line keep its own clock', async () => {
    expect(await home({ HOME_TIMEZONE: 'America/Chicago', HOME_STORE_ZONE: 'America/New_York' })).toMatchObject({ HOME_ZONE: 'America/Chicago', STORE_ZONE: 'America/New_York', crons: at('America/Chicago') });
  });

  it('refuses a zone that does not exist, before anything is deployed', async () => {
    await expect(home({ HOME_TIMEZONE: 'Berlin' })).rejects.toThrow('"Berlin" is not a time zone');
  });
});
