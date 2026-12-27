import { settings } from '../profile/settings';
import { db, admin } from '../firestore/admin';
import { COL } from '../firestore/collections';

export const SKILLS_BUCKET = settings.skillsBucket;
export const SKILL_SETTINGS_DOC = 'skills';
export const SKILL_MODES = settings.skillModes;
export type SkillMode = typeof SKILL_MODES[number];
export const SKILL_MODE_TEXT: Record<SkillMode, string> = settings.skillLabels;
export const DEFAULT_MODES: Record<string, SkillMode> = settings.skillDefaults;

export interface SkillInfo { id: string; name: string; description: string; mode: SkillMode; isDefault: boolean }
export interface SkillSettings { skills: SkillInfo[]; updatedAt: string | null; updatedBy: string | null }

export function parseFrontmatter(md: string): { name?: string; description?: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md);
  if (!m) return {};
  const out: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^(name|description):\s*(.*)$/.exec(line);
    if (kv) out[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '');
  }
  return out;
}

export function modeOf(id: string, saved: Record<string, unknown>): { mode: SkillMode; isDefault: boolean } {
  const s = saved[id];
  if (typeof s === 'string' && (SKILL_MODES as readonly string[]).includes(s)) return { mode: s as SkillMode, isDefault: false };
  return { mode: DEFAULT_MODES[id] ?? 'off', isDefault: true };
}

const TTL_MS = 60_000;
let _cache: { at: number; v: SkillSettings } | null = null;

async function listBucketSkills(): Promise<Array<{ id: string; name: string; description: string }>> {
  if (!SKILLS_BUCKET) return [];
  const [files] = await admin.storage().bucket(SKILLS_BUCKET).getFiles();
  const skills = files.filter(f => f.name.endsWith('/SKILL.md'));
  return Promise.all(skills.map(async f => {
    const id = f.name.slice(0, -'/SKILL.md'.length);
    let fm: { name?: string; description?: string } = {};
    try { fm = parseFrontmatter((await f.download())[0].toString('utf-8')); } catch { /* listed without its text */ }
    return { id, name: fm.name ?? id.split('/').pop() ?? id, description: fm.description ?? '' };
  }));
}

export async function getSkillSettings(opts: { fresh?: boolean } = {}): Promise<SkillSettings> {
  if (!opts.fresh && _cache && Date.now() - _cache.at < TTL_MS) return _cache.v;
  let d: Record<string, any> = {};
  try { d = (await db.collection(COL.settings).doc(SKILL_SETTINGS_DOC).get()).data() ?? {}; } catch { /* defaults */ }
  const saved = (d.modes ?? {}) as Record<string, unknown>;
  const skills = (await listBucketSkills())
    .map(s => ({ ...s, ...modeOf(s.id, saved) }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const v = { skills, updatedAt: d.updatedAt?.toDate ? d.updatedAt.toDate().toISOString() : null, updatedBy: d.updatedBy ?? null };
  _cache = { at: Date.now(), v };
  return v;
}

export async function setSkillMode(id: unknown, mode: unknown, updatedBy: 'chat' | 'pwa'): Promise<SkillSettings> {
  if (typeof mode !== 'string' || !(SKILL_MODES as readonly string[]).includes(mode)) throw new Error(`mode must be one of ${SKILL_MODES.join(', ')}`);
  const all = await getSkillSettings({ fresh: true });
  const want = String(id ?? '').trim();
  const hit = all.skills.find(s => s.id === want) ?? all.skills.find(s => s.name === want);
  if (!hit) throw new Error(`no skill "${want}"; the skills are ${all.skills.map(s => s.name).join(', ')}`);
  await db.collection(COL.settings).doc(SKILL_SETTINGS_DOC).set({ modes: { [hit.id]: mode }, updatedAt: admin.firestore.Timestamp.now(), updatedBy }, { merge: true });
  _cache = null;
  return getSkillSettings({ fresh: true });
}

export function promptSkillIds(skills: Pick<SkillInfo, 'id' | 'mode'>[], forReport: boolean): string[] {
  return skills.filter(s => s.mode === 'always' || (forReport && s.mode === settings.reportMode)).map(s => s.id);
}

export function draftingSkillIds(skills: Pick<SkillInfo, 'id' | 'mode'>[]): string[] {
  return skills.filter(s => s.mode === 'drafting').map(s => s.id);
}
