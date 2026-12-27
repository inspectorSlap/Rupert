import { settings } from '../profile/settings';
import { db, admin } from '../firestore/admin';
import { COL } from '../firestore/collections';

export const SCHOOL_MAIL_SETTINGS_DOC = 'school-mail';

export interface SchoolMailSettings {

  senders: string[];

  grade: string;

  teacher: string;

  enabled: boolean;

  rules: string;
  updatedAt: string | null;
  updatedBy: string | null;
}

export const DEFAULT_GRADE = settings.schoolGrade;

export function parseSender(v: unknown): string {
  const s = String(v ?? '').trim().toLowerCase().replace(/^mailto:/, '');
  if (/^@[a-z0-9.-]+\.[a-z]{2,}$/.test(s)) return s;
  if (/^[^@\s<>]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(s)) return s;
  throw new Error(`"${String(v)}" is not an email address or an @domain`);
}

export function senderQuery(senders: string[], newerThanDays = 30): string | null {
  const terms = senders.map(s => (s.startsWith('@') ? s.slice(1) : s));
  if (!terms.length) return null;
  return `from:(${terms.join(' OR ')}) newer_than:${newerThanDays}d`;
}

export function senderAllowed(fromAddr: string, senders: string[]): boolean {
  const a = fromAddr.trim().toLowerCase();
  return senders.some(s => (s.startsWith('@') ? a.endsWith(s) : a === s));
}

export async function getSchoolMailSettings(): Promise<SchoolMailSettings> {
  const d = (await db.collection(COL.settings).doc(SCHOOL_MAIL_SETTINGS_DOC).get().catch(() => null))?.data() ?? {};
  return {
    senders: Array.isArray(d.senders) ? d.senders.map(String) : [],
    grade: d.grade ? String(d.grade) : DEFAULT_GRADE,
    teacher: typeof d.teacher === 'string' ? d.teacher : '',
    enabled: d.enabled !== false,
    rules: typeof d.rules === 'string' ? d.rules : '',
    updatedAt: d.updatedAt?.toDate ? d.updatedAt.toDate().toISOString() : null,
    updatedBy: d.updatedBy ?? null,
  };
}

export const RULES_MAX = 1000;

export function parseRules(v: unknown): string {
  const r = String(v ?? '').trim();
  if (r.length > RULES_MAX) throw new Error(`kiosk rules are limited to ${RULES_MAX} characters (got ${r.length}); shorten them`);
  return r;
}

export function parseTeacher(v: unknown): string {
  const t = String(v ?? '').trim().replace(/^(mrs|ms|mr|miss|mx|dr)\.?\s+/i, '');
  if (t.length > 40 || !/^[\p{L} .'-]*$/u.test(t)) throw new Error(`"${String(v)}" is not a teacher's name (letters only, up to 40), e.g. Maple`);
  return t;
}

export async function setSchoolMailSettings(patch: { senders?: unknown[]; grade?: unknown; teacher?: unknown; enabled?: unknown; rules?: unknown }, updatedBy: 'chat' | 'pwa'): Promise<SchoolMailSettings> {
  const write: Record<string, unknown> = { updatedAt: admin.firestore.Timestamp.now(), updatedBy };
  if (patch.senders) write.senders = [...new Set(patch.senders.map(parseSender))];
  if (patch.grade != null) {
    const g = Number(patch.grade);
    if (!Number.isInteger(g) || g < 0 || g > 12) throw new Error('grade must be a whole number 0-12 (0 = kindergarten), e.g. 4');
    write.grade = String(g);
  }
  if (patch.teacher != null) write.teacher = parseTeacher(patch.teacher);
  if (patch.enabled != null) write.enabled = !!patch.enabled;
  if (patch.rules != null) write.rules = parseRules(patch.rules);
  await db.collection(COL.settings).doc(SCHOOL_MAIL_SETTINGS_DOC).set(write, { merge: true });
  return getSchoolMailSettings();
}
