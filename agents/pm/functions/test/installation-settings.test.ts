import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deployedProject } from '../../scripts/profile.cjs';
import { render, renderRules } from '../../scripts/render-installation.cjs';

const example = () => JSON.parse(readFileSync(join(__dirname, '..', 'pm-profile.example.json'), 'utf8'));
let directory: string;

function use(profile: unknown): void {
  const file = join(directory, 'profile.json');
  writeFileSync(file, JSON.stringify(profile));
  vi.stubEnv('RUPERT_PM_PROFILE', file);
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'pm-profile-'));
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

describe('installation settings', () => {
  it('stop at load when the operator identity is missing', async () => {
    for (const change of [
      (p: any) => { p.operator.email = ''; },
      (p: any) => { p.operator.signInEmails = []; },
      (p: any) => { p.operator.signInEmails = ['not an address']; },
      (p: any) => { p.operator.slug = ''; },
      (p: any) => { p.organization.domain = ''; },
      (p: any) => { delete p.deployment.exchangeUrl; },
      (p: any) => { p.clickup.directReleaseTag = ''; },
      (p: any) => { p.clients.testBrand.slug = ''; },
      (p: any) => { delete p.clients.lists[0].secret; },
    ]) {
      const profile = example();
      change(profile);
      use(profile);
      vi.resetModules();
      await expect(import('../src/profile/settings')).rejects.toThrow(/PM profile/);
    }
  });

  it('may leave the Exchange\'s address empty: PM then works alone', async () => {
    const profile = example();
    profile.deployment.exchangeUrl = '';
    use(profile);
    expect((await import('../src/exchange/url')).hasExchange).toBe(false);
    use(example());
    vi.resetModules();
    expect((await import('../src/exchange/url')).hasExchange).toBe(true);
  });

  it('stop at load when the named file does not exist', async () => {
    vi.stubEnv('RUPERT_PM_PROFILE', join(directory, 'missing.json'));
    await expect(import('../src/profile/settings')).rejects.toThrow(/ENOENT/);
  });

  it('without a profile, no one is the operator and no mailbox opens', async () => {
    vi.doMock('node:fs', async original => ({ ...await original<typeof import('node:fs')>(), existsSync: () => false }));
    vi.stubEnv('RUPERT_PM_PROFILE', '');
    vi.stubEnv('GMAIL_CLIENT_ID', 'id');
    vi.stubEnv('GMAIL_CLIENT_SECRET', 'secret');
    vi.stubEnv('GMAIL_REFRESH_TOKEN', 'token');
    const { isOperatorEmail } = await import('../src/platform/operator-identity');
    const { getGmailClient } = await import('../src/gmail/auth');
    for (const email of ['', null, undefined, 'operator@example.invalid']) expect(isOperatorEmail(email)).toBe(false);
    expect(() => getGmailClient()).toThrow('Add a PM profile');
    vi.doUnmock('node:fs');
  });

  it('keep singular pronouns in agreement', async () => {
    const profile = example();
    profile.operator.pronouns = { subject: 'she', object: 'her', possessive: 'her', reflexive: 'herself', plural: false };
    use(profile);
    const { op } = await import('../src/profile/settings');
    expect(`${op.He} ${op.verb('has', 'have')}`).toBe('She has');
  });
});

describe('values an installation already stores', () => {
  it('the draft queue names its direct-release field after the tag', async () => {
    for (const [tag, field] of [['direct', 'isDirect'], ['rush-job', 'isRushJob']]) {
      const profile = example();
      profile.clickup.directReleaseTag = tag;
      use(profile);
      vi.resetModules();
      expect((await import('../src/clickup/direct-release')).DIRECT_RELEASE_FIELD).toBe(field);
    }
  });

  it('the starting schedule is the one in the profile', async () => {
    const profile = example();
    profile.schedule.absoluteCutoff = 16;
    use(profile);
    const { DEFAULT_SCHEDULE_PREFERENCES, UserSchedulePreferencesSchema } = await import('../src/preferences/schema');
    const { dayOrder: _dayOrder, timezone: _timezone, ...schedule } = profile.schedule;
    expect(DEFAULT_SCHEDULE_PREFERENCES).toEqual(schedule);
    expect(UserSchedulePreferencesSchema.parse({}).absoluteCutoff).toBe(16);
  });
});

describe('the deploy target', () => {
  const profile = { deployment: { projectId: 'demo-rupert-pm' } };

  it('must be the project named in the profile', () => {
    expect(deployedProject(profile, 'demo-rupert-pm')).toBe('demo-rupert-pm');
    expect(() => deployedProject(profile, 'another-project')).toThrow('does not match');
    expect(() => deployedProject({ deployment: { projectId: '' } }, 'demo-rupert-pm')).toThrow('needs deployment.projectId');
  });
});

describe('rendered installation files', () => {
  it('escapes a setting for the file it lands in', () => {
    const profile = example();
    profile.operator.name = `O'Neil </script>"`;
    expect(render('<b>{{operator.name}}</b>', '.html', profile)).toBe(`<b>O'Neil &lt;/script&gt;&quot;</b>`);
    expect(render(`'{{operator.name}}'`, '.js', profile)).toBe(`'O\\'Neil \\x3c/script>\\"'`);
    expect(JSON.parse(render('{"name":"{{operator.name}}"}', '.json', profile))).toEqual({ name: profile.operator.name });
  });

  it('refuses a setting the profile does not have', () => {
    expect(() => render('{{operator.nickname}}', '.html', example())).toThrow('operator.nickname');
  });

  it('refuses rules without a plain operator address', () => {
    for (const emails of [[], [`a@b.example', 'x@y.example`]]) {
      const profile = example();
      profile.operator.signInEmails = emails;
      expect(() => renderRules(profile)).toThrow('signInEmails');
    }
  });
});
