import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fillPage, kioskSettings } from '../../functions/src/profile/kiosk';
import example from '../../functions/src/profile/example.json';
import { installation, lightsRoute, settingsIn } from '../src/installation';
import { isNewer } from '../src/lib/softReload';

const page = readFileSync(join(__dirname, '../index.html'), 'utf8').replace('/src/main.tsx', '/assets/index-aaaa.js');
const told = { ...kioskSettings(example), childName: 'Al </script> $& "Q"' };

describe('the settings in the page', () => {
  it('come back as they went in, with nothing that could end the script', () => {
    const text = settingsIn(fillPage(page, told))!;
    expect(text).not.toContain('<');
    expect(JSON.parse(text)).toEqual(told);
  });

  it('hold only what the kiosk needs', () => {
    const all = kioskSettings({ ...example, riddles: ['secret'], schedule: 'secret' } as never);
    expect(Object.keys(all).sort()).toEqual(['alarm', 'childName', 'dayWindows', 'parents', 'skins', 'sunset', 'timezone', 'web']);
  });

  it('leave the parents out when the family did, so the page is the one it always was', () => {
    const { parents: _, ...before } = example;
    expect(kioskSettings(before)).not.toHaveProperty('parents');
  });

  it('say how the lights are reached only when the family chose', () => {
    expect(lightsRoute).toBe('direct');
    expect(kioskSettings({ ...example, roomLights: 'house' })).toMatchObject({ roomLights: 'house' });
  });

  it('are refused by a page with no place for them, or one already filled', () => {
    expect(() => fillPage('<html></html>', told)).toThrow(/no single place/);
    expect(() => fillPage(fillPage(page, told), told)).toThrow(/no single place/);
  });

  it('are the invented example where nobody wrote any', () => {
    expect(installation.childName).toBe(example.childName);
  });
});

describe('a newer page', () => {
  const mine = fillPage(page, told);
  const settings = settingsIn(mine);
  const newer = (html: string) => isNewer(html, 'assets/index-aaaa.js', settings);

  it('is another build, or the same build with other settings', () => {
    expect(newer(mine)).toBe(false);
    expect(newer(mine.replace('index-aaaa', 'index-bbbb'))).toBe(true);
    expect(newer(fillPage(page, { ...told, childName: 'Sam' }))).toBe(true);
  });

  it('is never a page that isn’t ours', () => {
    expect(newer('<html>Sign in to this network</html>')).toBe(false);
  });
});
