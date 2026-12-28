import { db, admin } from '../firestore/admin';
import { RAW } from '../signals/raw-collections';
import { publishSignalOutput } from '../signals/outputs';
import type { SignalOutputs } from '../signals/value';
import { addDays, clockOf, localDay } from '../platform/local-time';

export type SamsungDay = SignalOutputs['samsung-health'];

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

export function samsungRecords(text: string): Record<string, string>[] {
  const rows = parseCsv(text);
  if (rows.length < 2) return [];
  const hdr = rows[1].map(h => h.split('.').pop() ?? h);
  return rows.slice(2).filter(r => r.length > 1).map(r => Object.fromEntries(hdr.map((h, i) => [h, r[i] ?? ''])));
}

export function samsungTime(utc: string, offset: string): { ms: number; date: string; hour: number } | null {
  if (!/^\d{4}-\d\d-\d\d \d\d:\d\d/.test(utc ?? '')) return null;
  const ms = Date.parse(utc.replace(' ', 'T') + 'Z');
  if (!Number.isFinite(ms)) return null;
  const m = /UTC([+-])(\d\d)(\d\d)/.exec(offset ?? '');
  const off = m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
  // The watch's own offset at the time, not today's zone: written as a UTC clock already moved by that much.
  const local = clockOf(ms + off * 60_000, 'UTC')!;
  return { ms, date: localDay(ms + off * 60_000, 'UTC'), hour: local.hour };
}

const num = (s: string | undefined) => { const n = Number(s); return s !== '' && s != null && Number.isFinite(n) ? n : null; };
const nextDay = (d: string) => addDays(d, 1);
const round = (x: number, dp = 1) => Math.round(x * 10 ** dp) / 10 ** dp;
const mean = (xs: number[]) => (xs.length ? round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

const wakeDayOf = (t: { date: string; hour: number }) => (t.hour >= 18 ? nextDay(t.date) : t.date);
const STAGE: Record<string, 'awake' | 'light' | 'deep' | 'rem'> = { '40001': 'awake', '40002': 'light', '40003': 'deep', '40004': 'rem' };

function blank(date: string): SamsungDay {
  return {
    date, source: 'samsung-health-export',
    sleep: null, sleepingHr: null, sleepingHrv: null, vitalityScore: null, sleepRegularity: null,
    steps: null, stressMean: null, spo2Mean: null, respiratoryRate: null, skinTempC: null, skinTempDeltaC: null,
    exerciseSessions: null, exerciseMinutes: null, weightLb: null, bodyFatPct: null,
  };
}

export function parseSamsungExport(files: Record<string, string>): Record<string, SamsungDay> {
  const pick = (stream: string) => {
    const name = Object.keys(files).find(f => f.startsWith(`com.samsung.${stream}.`) && /\.\d+\.csv$/.test(f));
    return name ? samsungRecords(files[name]) : [];
  };
  const days: Record<string, SamsungDay> = {};
  const day = (d: string) => (days[d] ??= blank(d));

  const stagesBySleep = new Map<string, Record<string, number>>();
  for (const s of pick('health.sleep_stage')) {
    const a = Date.parse(s.start_time?.replace(' ', 'T') + 'Z'), b = Date.parse(s.end_time?.replace(' ', 'T') + 'Z');
    const k = STAGE[s.stage]; if (!k || !Number.isFinite(a) || !Number.isFinite(b) || !s.sleep_id) continue;
    const m = stagesBySleep.get(s.sleep_id) ?? {}; m[k] = (m[k] ?? 0) + (b - a) / 60_000; stagesBySleep.set(s.sleep_id, m);
  }
  const nights = new Map<string, { start: number; end: number; ids: string[]; inBedMs: number }>();
  for (const s of pick('shealth.sleep')) {
    const st = samsungTime(s.start_time, s.time_offset), en = samsungTime(s.end_time, s.time_offset);
    if (!st || !en || en.ms <= st.ms) continue;
    if (st.hour >= 12 && st.hour < 18) continue;
    const key = wakeDayOf(en), cur = nights.get(key);
    if (!cur) nights.set(key, { start: st.ms, end: en.ms, ids: [s.datauuid], inBedMs: en.ms - st.ms });
    else { cur.start = Math.min(cur.start, st.ms); cur.end = Math.max(cur.end, en.ms); cur.ids.push(s.datauuid); cur.inBedMs += en.ms - st.ms; }
  }
  for (const [d, s] of nights) {
    const parts = s.ids.map(id => stagesBySleep.get(id)).filter((g): g is Record<string, number> => !!g);
    const g = parts.length ? parts.reduce((a, b) => { for (const k of Object.keys(b)) a[k] = (a[k] ?? 0) + b[k]; return a; }, {} as Record<string, number>) : undefined;
    const inBed = Math.round(s.inBedMs / 60_000);
    const staged = g ? (g.light ?? 0) + (g.deep ?? 0) + (g.rem ?? 0) + (g.awake ?? 0) : 0;
    const covered = g != null && staged >= 0.8 * (s.inBedMs / 60_000);
    const asleep = covered ? Math.round((g!.light ?? 0) + (g!.deep ?? 0) + (g!.rem ?? 0)) : null;
    day(d).sleep = {
      start: new Date(s.start).toISOString(), end: new Date(s.end).toISOString(), inBedMinutes: inBed,
      asleepMinutes: asleep, deepMinutes: covered ? Math.round(g!.deep ?? 0) : null, remMinutes: covered ? Math.round(g!.rem ?? 0) : null,
      lightMinutes: covered ? Math.round(g!.light ?? 0) : null, awakeMinutes: covered ? Math.round(g!.awake ?? 0) : null,
      efficiencyPct: asleep != null && inBed > 0 ? round((asleep / inBed) * 100) : null,
    };
  }

  for (const v of pick('shealth.vitality_score')) {
    const d = (v.day_time ?? '').slice(0, 10); if (!/^\d{4}-\d\d-\d\d$/.test(d)) continue;
    const x = day(d);
    x.sleepingHr = num(v.shr_value) != null ? round(num(v.shr_value)!) : null;
    x.sleepingHrv = num(v.shrv_value) != null ? round(num(v.shrv_value)!) : null;
    x.vitalityScore = num(v.total_score) != null ? round(num(v.total_score)!) : null;
    x.sleepRegularity = num(v.sleep_regularity) != null ? round(num(v.sleep_regularity)!) : null;
  }

  for (const p of pick('shealth.tracker.pedometer_day_summary')) {
    const d = (p.day_time ?? '').slice(0, 10), n = num(p.step_count); if (!/^\d{4}-\d\d-\d\d$/.test(d) || n == null) continue;
    day(d).steps = Math.max(day(d).steps ?? 0, n);
  }

  const acc = (rows: Record<string, string>[], field: string, overnight: boolean, set: (x: SamsungDay, v: number[]) => void, keep = (v: number) => true) => {
    const by: Record<string, number[]> = {};
    for (const r of rows) {
      const t = samsungTime(r.start_time, r.time_offset), v = num(r[field]);
      if (!t || v == null || !keep(v)) continue;
      (by[overnight ? wakeDayOf(t) : t.date] ??= []).push(v);
    }
    for (const [d, vs] of Object.entries(by)) set(day(d), vs);
  };
  acc(pick('shealth.stress'), 'score', false, (x, v) => { x.stressMean = mean(v); }, v => v > 0);
  acc(pick('shealth.tracker.oxygen_saturation'), 'spo2', true, (x, v) => { x.spo2Mean = mean(v); }, v => v >= 70 && v <= 100);
  acc(pick('health.respiratory_rate'), 'average', true, (x, v) => { x.respiratoryRate = mean(v); }, v => v > 4 && v < 40);
  const skin = pick('health.skin_temperature');
  acc(skin, 'temperature', true, (x, v) => { x.skinTempC = mean(v); });
  acc(skin.map(r => ({ ...r, delta: String(num(r.temperature) != null && num(r.baseline) != null ? num(r.temperature)! - num(r.baseline)! : '') })), 'delta', true, (x, v) => { x.skinTempDeltaC = mean(v); });

  for (const e of pick('shealth.exercise')) {
    const t = samsungTime(e.start_time, e.time_offset), ms = num(e.duration); if (!t) continue;
    const x = day(t.date); x.exerciseSessions = (x.exerciseSessions ?? 0) + 1;
    x.exerciseMinutes = round((x.exerciseMinutes ?? 0) + (ms ?? 0) / 60_000, 0);
  }

  for (const w of pick('health.weight')) {
    const t = samsungTime(w.start_time, w.time_offset), kg = num(w.weight); if (!t || kg == null || kg < 20) continue;
    const x = day(t.date); x.weightLb = round(kg * 2.20462); x.bodyFatPct = num(w.body_fat) != null ? round(num(w.body_fat)!) : x.bodyFatPct;
  }
  return days;
}

export async function importSamsungDays(days: Record<string, SamsungDay>, exportId: string): Promise<number> {
  const entries = Object.entries(days).sort(([a], [b]) => a.localeCompare(b));
  for (let i = 0; i < entries.length; i += 400) {
    const batch = db.batch();
    for (const [d, v] of entries.slice(i, i + 400)) batch.set(db.collection(RAW.samsungHealthDays).doc(d), { ...v, exportId, importedAt: admin.firestore.Timestamp.now() });
    await batch.commit();
  }
  for (const [d, v] of entries) {
    await publishSignalOutput('samsung-health', d, v, { from: [`${RAW.samsungHealthDays}/${d}`], sources: ['samsung-health-export', exportId] });
  }
  return entries.length;
}
