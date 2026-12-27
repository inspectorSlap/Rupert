import { settings } from '../profile/settings';
import { admin } from '../firestore/admin';

const SKILLS_BUCKET = settings.skillsBucket;

export async function resolveSkills(skillIds: string[]): Promise<string> {
  if (!skillIds.length) return '';

  const contents = await Promise.all(
    skillIds.map(id => fetchSkill(id).catch(() => null))
  );

  return contents
    .filter((c): c is string => c !== null)
    .join('\n\n---\n\n');
}

async function fetchSkill(skillId: string): Promise<string> {
  const bucket = admin.storage().bucket(SKILLS_BUCKET);
  const file = bucket.file(`${skillId}/SKILL.md`);
  const [content] = await file.download();
  return content.toString('utf-8');
}
