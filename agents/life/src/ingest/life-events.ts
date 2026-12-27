import { settings } from '../profile/settings';
import { post, lifeEventPost } from '../comms/life-posts';
import { db, admin } from '../firestore/admin';
import { RAW } from '../signals/raw-collections';
import { publishSignalOutput } from '../signals/outputs';
import { runDailyRollups } from '../signals/daily';
import { etDateOf } from '../signals/derive/daily';
import type { LifeEvent } from '../signals/value';
import { flush } from '../platform/flush-context';

export const LIFE_EVENT_KINDS = ['pain', 'illness', 'injury', 'work-crunch', 'travel', 'alcohol', 'stress', 'medication', 'lifestyle', 'exercise', 'diet', 'milestone', 'other'] as const;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 4000;

export function parseLifeEvent(input: any, now = new Date()): Omit<LifeEvent, 'id' | 'createdAt' | 'source'> {
  const kind = String(input?.kind ?? '').trim().toLowerCase();
  if (!(LIFE_EVENT_KINDS as readonly string[]).includes(kind)) throw new Error(`kind must be one of ${LIFE_EVENT_KINDS.join(', ')}`);
  const label = String(input?.label ?? '').trim();
  if (!label) throw new Error(`label is required (${settings.operatorName}'s own words for what happened)`);
  const start = String(input?.start ?? '');
  const end = input?.end == null || input.end === '' ? null : String(input.end);
  if (!DAY.test(start) || (end != null && !DAY.test(end))) throw new Error('start/end must be YYYY-MM-DD');
  if (end != null && end < start) throw new Error('end is before start');
  if (start > etDateOf(now.getTime())) throw new Error('start is in the future');
  const days = (Date.parse(end ?? etDateOf(now.getTime())) - Date.parse(start)) / 86_400_000;
  if (days > MAX_RANGE_DAYS) throw new Error(`range longer than ${MAX_RANGE_DAYS} days`);
  const sev = input?.severity == null || input.severity === '' ? null : Number(input.severity);
  if (sev != null && ![1, 2, 3].includes(sev)) throw new Error('severity is 1 (mild), 2 (moderate) or 3 (severe)');
  return { kind, label, start, end, severity: sev, note: input?.note ? String(input.note).trim() || null : null };
}

export function daysCovered(e: Pick<LifeEvent, 'start' | 'end'>, now = new Date()): string[] {
  const out: string[] = [];
  const last = e.end ?? etDateOf(now.getTime());
  for (const d = new Date(`${e.start}T12:00:00Z`); d.toISOString().slice(0, 10) <= last; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
}

async function activeEvents(): Promise<LifeEvent[]> {
  const s = await db.collection(RAW.lifeEventsLog).get();
  return s.docs.filter(d => !d.get('retractedAt'))
    .map(d => { const x = d.data(); return { id: d.id, kind: x.kind, label: x.label, start: x.start, end: x.end ?? null, severity: x.severity ?? null, note: x.note ?? null, source: x.source, createdAt: x.createdAt }; })
    .sort((a, b) => b.start.localeCompare(a.start));
}

async function republish(affected: string[], from: string[]): Promise<void> {
  await publishSignalOutput('life-events', 'current', { events: await activeEvents() }, { from, sources: [settings.learningSource] });
  for (const day of affected) await runDailyRollups(day, ['life-events'], 'life-events-ingest');
}

export async function logLifeEvent(input: unknown, source: LifeEvent['source'] = 'chat'): Promise<LifeEvent> {
  const v = parseLifeEvent(input);
  if (flush.suppress('logLifeEvent', v)) return { id: 'flush-suppressed', ...v, source, createdAt: new Date().toISOString() };
  const ref = db.collection(RAW.lifeEventsLog).doc();
  const ev: LifeEvent = { id: ref.id, ...v, source, createdAt: new Date().toISOString() };
  await ref.set({ ...ev, receivedAt: admin.firestore.Timestamp.now() });
  await republish(daysCovered(ev), [`${RAW.lifeEventsLog}/${ref.id}`]);
  await post(lifeEventPost('logged', ev));
  return ev;
}

export function parseEventEnd(start: string, end: unknown, now = new Date()): string {
  const e = String(end ?? '');
  if (!DAY.test(e)) throw new Error('end must be YYYY-MM-DD');
  if (e < start) throw new Error(`end is before the event's start (${start})`);
  if (e > etDateOf(now.getTime())) throw new Error('end is in the future');
  return e;
}

export async function endLifeEvent(id: string, end: unknown, reason?: string): Promise<{ ok: boolean; error?: string; event?: LifeEvent }> {
  const ref = db.collection(RAW.lifeEventsLog).doc(id);
  const snap = await ref.get();
  if (!snap.exists || snap.get('retractedAt')) return { ok: false, error: 'no active life event with that id — call get_life_events' };
  if (snap.get('end')) return { ok: false, error: `already ended on ${snap.get('end')}` };
  const start = String(snap.get('start'));
  let e: string;
  try { e = parseEventEnd(start, end); } catch (err: any) { return { ok: false, error: err.message }; }
  if (flush.suppress('endLifeEvent', { id, end: e, reason })) return { ok: true };
  await ref.update({ end: e, endedAt: admin.firestore.Timestamp.now(), endReason: reason ? String(reason).slice(0, 200) : null });
  await republish(daysCovered({ start, end: null }), [`${RAW.lifeEventsLog}/${id}`]);
  const x = (await ref.get()).data()!;
  await post(lifeEventPost('ended', { id, label: x.label, kind: x.kind, start: x.start, end: x.end, note: x.note ?? null }));
  return { ok: true, event: { id, kind: x.kind, label: x.label, start: x.start, end: x.end, severity: x.severity ?? null, note: x.note ?? null, source: x.source, createdAt: x.createdAt } };
}

export async function retractLifeEvent(id: string, reason?: string): Promise<boolean> {
  if (flush.suppress('retractLifeEvent', { id, reason })) return true;
  const ref = db.collection(RAW.lifeEventsLog).doc(id);
  const snap = await ref.get();
  if (!snap.exists || snap.get('retractedAt')) return false;
  await ref.update({ retractedAt: admin.firestore.Timestamp.now(), retractReason: reason ? String(reason).slice(0, 200) : null });
  await republish(daysCovered({ start: snap.get('start'), end: snap.get('end') ?? null }), [`${RAW.lifeEventsLog}/${id}`]);
  await post(lifeEventPost('retracted', { id, label: snap.get('label'), kind: snap.get('kind'), start: snap.get('start'), end: snap.get('end') ?? null, note: snap.get('note') ?? null }));
  return true;
}
