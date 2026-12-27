import './fixtures/profile';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/location/settings', () => ({ getLocationSettings: async () => ({ weatherFollowsPhone: true }) }));
const device = vi.hoisted(() => ({ lat: 0, lng: 0 }));
vi.mock('../src/signals/reader', () => ({ SignalReader: { current: async () => ({ value: { device } }) } }));

import { OpenWeatherAdapter, usCovers } from '../src/environment/adapters/openweather';
import { isSevereAbroad, weatherCheckScript } from '../src/scripts/weather-check';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

async function hostsAsked(lat: number, lng: number) {
  Object.assign(device, { lat, lng });
  vi.stubEnv('OPENWEATHER_API_KEY', 'invented');
  const hosts: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => { hosts.push(new URL(url).host); return { ok: true, json: async () => ({ current: {}, features: [] }) }; });
  await new OpenWeatherAdapter().fetch();
  return hosts;
}

describe('the US weather service', () => {
  it('is asked about places in the US and nowhere else', async () => {
    expect(await hostsAsked(41.5, -73.97)).toContain('api.weather.gov');
    expect(await hostsAsked(52.52, 13.4)).toEqual(['api.openweathermap.org']);
    expect(await hostsAsked(-33.87, 151.21)).toEqual(['api.openweathermap.org']);
  });
  it.each([['Seattle', 47.6, -122.3], ['Anchorage', 61.2, -149.9], ['Honolulu', 21.3, -157.9], ['San Juan', 18.5, -66.1], ['Guam', 13.45, 144.8]])('covers %s', (_, lat, lon) => expect(usCovers(lat, lon)).toBe(true));
  it.each([['London', 51.5, -0.1], ['Kolkata', 22.6, 88.4], ['Auckland', -36.8, 174.8], ['São Paulo', -23.5, -46.6]])('does not cover %s', (_, lat, lon) => expect(usCovers(lat, lon)).toBe(false));
});

describe('severe weather outside the US', () => {
  const abroad = (event: string, issuer = 'UK Met Office') => isSevereAbroad({ event, issuer, source: 'owm' });
  it.each(['Red Wind Warning', 'Severe Wind warning', 'Extreme high-temperature warning', 'Severe Weather Warning', 'RED warning for rain'])('%s is severe', e => expect(abroad(e)).toBe(true));
  it.each(['Yellow Wind Warning', 'Amber Snow Warning', 'Orange severe wind warning', 'Moderate rain warning', 'Severe weather watch', 'Wind warning', 'Vigilance rouge vent', 'Reduced visibility warning', 'Extreme heat outlook'])('%s is an ordinary alert', e => expect(abroad(e)).toBe(false));
  it.each(['NWS Upton NY', 'US National Weather Service', 'government weather service', ''])('never for "%s", which has its own list', issuer => {
    for (const e of ['Red Flag Warning', 'Extreme Heat Warning', 'Extreme Cold Warning']) expect(abroad(e, issuer)).toBe(false);
  });
  it('reaches the weather check', async () => {
    const reading = (issuer: string) => ({ value: 60, metadata: { alerts: [{ event: 'Extreme Heat Warning', issuer, source: 'owm' }] } });
    const check = (issuer: string) => weatherCheckScript({ now: new Date('2026-07-01T12:00:00Z'), getLatestReading: async () => reading(issuer) } as any);
    expect((await check('UK Met Office')).hasSevereAlert).toBe(true);
    expect((await check('NWS Upton NY')).hasSevereAlert).toBe(false);
  });
});
