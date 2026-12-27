// Skills, and when chat uses each. With nothing saved, the installation's settings decide.
import { describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

vi.mock('../src/profile/settings', async (original) => {
  const { settings } = await original<typeof import('../src/profile/settings')>();
  return { settings: { ...settings, skillsBucket: 'example-skills', skillDefaults: { 'shared/core/tone-and-voice': 'always', 'asset-generation/core/data-narrative': 'report' } } };
});

const store: Record<string, any> = {};
const bucket: Record<string, string> = {
  'shared/core/tone-and-voice/SKILL.md': '---\nname: tone-and-voice\ndescription: How to write\n---\nbody',
  'shared/core/declawed/SKILL.md': '---\nname: declawed\ndescription: "Remove claudisms"\n---\nrules',
  'asset-generation/core/data-narrative/SKILL.md': '---\nname: data-narrative\n---\n',
  'shared/lessons/INDEX.md': 'not a skill',
};
vi.mock('../src/firestore/admin', () => ({
  db: { collection: () => ({ doc: (id: string) => ({ get: async () => ({ data: () => store[id] }), set: async (v: any) => {
    const cur = store[id] ?? {}; store[id] = { ...cur, ...v, modes: { ...(cur.modes ?? {}), ...(v.modes ?? {}) } };
  } }) }) },
  admin: {
    firestore: { Timestamp: { now: () => ({ toDate: () => new Date(0) }) } },
    storage: () => ({ bucket: () => ({ getFiles: async () => [Object.keys(bucket).map(name => ({ name, download: async () => [Buffer.from(bucket[name])] }))] }) }),
  },
}));
import { getSkillSettings, setSkillMode, promptSkillIds, draftingSkillIds, parseFrontmatter } from '../src/skills/settings';

const src = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

describe('skill settings', () => {
  it('lists every SKILL.md in the bucket; with nothing saved, the settings decide', async () => {
    const st = await getSkillSettings({ fresh: true });
    expect(st.skills.map(s => s.name).sort()).toEqual(['data-narrative', 'declawed', 'tone-and-voice']);
    const by = Object.fromEntries(st.skills.map(s => [s.name, s]));
    expect(by['tone-and-voice'].mode).toBe('always');
    expect(by['data-narrative'].mode).toBe('report');
    expect(by.declawed.mode).toBe('off');
    expect(by.declawed.description).toBe('Remove claudisms');
    expect(promptSkillIds(st.skills, false)).toEqual(['shared/core/tone-and-voice']);
    expect(promptSkillIds(st.skills, true).sort()).toEqual(['asset-generation/core/data-narrative', 'shared/core/tone-and-voice']);
  });
  it('sets one mode by name or id, only known modes and skills, and says who', async () => {
    const st = await setSkillMode('declawed', 'drafting', 'pwa');
    expect(store.skills.modes['shared/core/declawed']).toBe('drafting');
    expect(store.skills.updatedBy).toBe('pwa');
    expect(draftingSkillIds(st.skills)).toEqual(['shared/core/declawed']);
    expect(promptSkillIds(st.skills, false)).toEqual(['shared/core/tone-and-voice']);
    await setSkillMode('shared/core/declawed', 'always', 'chat');
    expect(promptSkillIds((await getSkillSettings({ fresh: true })).skills, false).sort()).toEqual(['shared/core/declawed', 'shared/core/tone-and-voice']);
    await expect(setSkillMode('nope', 'off', 'chat')).rejects.toThrow(/no skill "nope"/);
    await expect(setSkillMode('declawed', 'sometimes', 'chat')).rejects.toThrow(/mode must be one of/);
  });
  it('reads name and description from frontmatter', () => {
    expect(parseFrontmatter("---\nname: 'x'\nversion: 1\ndescription: a b\n---\n")).toEqual({ name: 'x', description: 'a b' });
    expect(parseFrontmatter('no frontmatter')).toEqual({});
  });
  it('chat and the web app both control it, and chat reads the setting', () => {
    const chat = src('src/chat/rupert.ts');
    expect(chat).toMatch(/name: 'skill_settings'/);
    expect(chat).toMatch(/case 'skill_settings':/);
    expect(chat).toMatch(/name: 'get_drafting_skills'/);
    expect(chat).toMatch(/promptSkillIds\(skillSettings\.skills/);
    expect(chat).not.toMatch(/function selectSkills/);
    expect(src('src/index.ts')).toMatch(/export const updateSkillMode = onCall/);
    expect(src('hosting/app.js')).toMatch(/httpsCallable\('updateSkillMode'\)/);
  });
});
