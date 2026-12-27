import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import defaults from '../src/profile/defaults.json';
import { validateProfile } from '../src/profile/validate';

test('profile errors name missing fields without values', () => {
  validateProfile(defaults);
  expect(() => validateProfile({operatorName:'fixture'})).toThrow(/static.*operatorEmail/);
  expect(() => validateProfile({...defaults, static:{...defaults.static,timezone:undefined}})).toThrow(/static.timezone/);
  expect(() => validateProfile({...defaults,githubAccounts:[{}]})).toThrow(/githubAccounts.0.user/);
});

const packaged = join(__dirname, '..', 'installation.local.json');
let exists = false;
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return { ...fs,
    existsSync: (path: string) => path === packaged ? exists : fs.existsSync(path),
    readFileSync: (path: string, ...rest: any[]) => path === packaged
      ? JSON.stringify({ ...defaults, operatorName: 'Packaged' }) : (fs.readFileSync as any)(path, ...rest) };
});

async function load(env: Record<string, string | undefined>) {
  vi.resetModules();
  for (const [key, value] of Object.entries({ K_SERVICE: undefined, FUNCTION_TARGET: undefined, FUNCTIONS_CONTROL_API: undefined,
    FUNCTIONS_EMULATOR: undefined, RUPERT_LIFE_PROFILE: undefined, ...env })) vi.stubEnv(key, value);
  try { return (await import('../src/profile/settings')).settings.operatorName; }
  finally { vi.unstubAllEnvs(); }
}

test('deployed Life refuses a missing profile', async () => {
  exists = false;
  await expect(load({ K_SERVICE: 'life' })).rejects.toThrow(/RUPERT_LIFE_PROFILE/);
  await expect(load({ FUNCTIONS_CONTROL_API: 'true' })).rejects.toThrow(/RUPERT_LIFE_PROFILE/);
});

test('a deployment reads the packaged settings, and nothing on this machine does', async () => {
  exists = true;
  expect(await load({ K_SERVICE: 'life' })).toBe('Packaged');
  expect(await load({ FUNCTIONS_CONTROL_API: 'true' })).toBe('Packaged');
  expect(await load({})).toBe(defaults.operatorName);
  expect(await load({ FUNCTIONS_CONTROL_API: 'true', FUNCTIONS_EMULATOR: 'true' })).toBe(defaults.operatorName);
});

test('Firebase uploads the packaged settings and Git never sees them', () => {
  const { functions } = JSON.parse(readFileSync(join(__dirname, '..', 'firebase.json'), 'utf8'));
  expect(functions.ignore).toContain('**/*.private.json');
  expect(functions.ignore).not.toContain('*.local.json');
  expect(functions.predeploy.at(-1)).toContain('scripts/package-profile.cjs');
  expect(execFileSync('git', ['check-ignore', 'installation.local.json'], { cwd: join(__dirname, '..'), encoding: 'utf8' })).toMatch(/installation/);
});

test('a settings file from before the time zone was enough still loads', () => {
  validateProfile({ ...defaults, timeOffset: '-05:00', midnightUtcHours: [4, 5] });
});

test('times are called by the label you chose, or by the name of your zone', async () => {
  const { zoneLabel } = await vi.importActual<typeof import('../src/profile/settings')>('../src/profile/settings');
  expect(zoneLabel('ET', 'America/New_York')).toBe('ET');
  expect(zoneLabel('UK time', 'Europe/London')).toBe('UK time');
  expect(zoneLabel('UTC', 'UTC')).toBe('UTC');
  expect(zoneLabel('UTC', 'Europe/Berlin')).toBe('Germany Time');
  expect(zoneLabel('', 'America/New_York')).toBe('ET');
});

test('no source file calls the time ET for everyone', () => {
  const files = execFileSync('git', ['ls-files', 'src/*.ts', 'src/profile/defaults.json'], { cwd: join(__dirname, '..'), encoding: 'utf8' }).trim().split('\n');
  expect(files.length).toBeGreaterThan(100);
  const wrong = files.flatMap(f => readFileSync(join(__dirname, '..', f), 'utf8').split('\n').filter(l => /\bET\b/.test(l) && !/const ET =|timeZone: ET\b/.test(l)).map(l => `${f}: ${l}`));
  expect(wrong).toEqual([]);
});
