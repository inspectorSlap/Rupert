// Every surface that writes to the operator gets the skills that are always on.
import { describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

vi.unmock('../src/skills/always');
// Skills are off until settings turn them on, so these name a few.
vi.mock('../src/profile/settings', async (original) => {
  const { settings } = await original<typeof import('../src/profile/settings')>();
  return { settings: { ...settings, skillsBucket: 'example-skills', skillModes: ['always', 'report', 'off'], skillDefaults: {
    'shared/core/tone-and-voice': 'always', 'shared/core/terse': 'always', 'asset-generation/core/data-narrative': 'report' } } };
});
const bucket: Record<string, string> = {
  'shared/core/tone-and-voice/SKILL.md': '---\nname: tone-and-voice\n---\nTONE',
  'shared/core/terse/SKILL.md': '---\nname: terse\n---\nTERSE',
  'shared/core/declawed/SKILL.md': '---\nname: declawed\n---\nDECLAWED',
  'asset-generation/core/data-narrative/SKILL.md': '---\nname: data-narrative\n---\nNARRATIVE',
};
vi.mock('../src/firestore/admin', () => {
  const bucketApi = {
    getFiles: async () => [Object.keys(bucket).map(name => ({ name, download: async () => [Buffer.from(bucket[name])] }))],
    file: (name: string) => ({ download: async () => [Buffer.from(bucket[name])] }),
  };
  return {
    db: { collection: () => ({ doc: () => ({ get: async () => ({ data: () => undefined }) }) }) },
    admin: { storage: () => ({ bucket: () => bucketApi }) },
  };
});
import { alwaysSkills, withSkills } from '../src/skills/always';

const src = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

describe('the always skills reach every Life writer', () => {
  it('reads only the always skills', async () => {
    const text = await alwaysSkills();
    expect(text).toContain('TONE');
    expect(text).toContain('TERSE');
    expect(text).not.toContain('DECLAWED');     // off by default
    expect(text).not.toContain('NARRATIVE');    // reports only
  });

  it('appends skills after the prompt, and leaves it alone when there are none', () => {
    expect(withSkills('SYS', '')).toBe('SYS');
    expect(withSkills('SYS', 'TERSE')).toBe('SYS\n\n---\n\n## Active skills\n\nTERSE');
  });

  // Chat reads them in chat/rupert.ts; these are the other writers.
  it.each([
    'src/miner/writer.ts',            // the morning card
    'src/brain/summaries.ts',         // weekly and monthly summaries
    'src/brain/dispatcher.ts',        // the brain's alerts (item, batch, manual)
  ])('%s puts them in its system prompt', (file) => {
    expect(src(file)).toMatch(/withSkills\([\s\S]*?, await alwaysSkills\(\)\)/);
  });

  it('the brain uses them on all three paths', () => {
    expect(src('src/brain/dispatcher.ts').match(/await alwaysSkills\(\)/g)).toHaveLength(3);
  });
});
