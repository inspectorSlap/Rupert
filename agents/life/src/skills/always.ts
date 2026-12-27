import { resolveSkills } from '../gateway/skill-resolver';
import { getSkillSettings, promptSkillIds } from './settings';

const TTL_MS = 60_000;
let _cache: { at: number; text: string } | null = null;

export async function alwaysSkills(): Promise<string> {
  if (_cache && Date.now() - _cache.at < TTL_MS) return _cache.text;
  try {
    const ids = promptSkillIds((await getSkillSettings()).skills, false);
    const text = ids.length ? await resolveSkills(ids) : '';
    _cache = { at: Date.now(), text };
    return text;
  } catch {
    return '';
  }
}

export function withSkills(system: string, skills: string): string {
  return skills ? `${system}\n\n---\n\n## Active skills\n\n${skills}` : system;
}
