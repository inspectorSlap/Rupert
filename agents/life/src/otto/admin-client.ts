import { sendCommand } from '../exchange/se-client';
import { recordLifeWrite } from '../household/state';
import { ottoInUse, OttoNotInUse } from './in-use';

export type OttoOp = 'getConfig' | 'setConfig' | 'getSchedule' | 'setSchedule' | 'previewDay' | 'setDayState' | 'sendNudge';

export async function ottoAdmin<T = Record<string, any>>(op: OttoOp, body?: unknown): Promise<T> {
  if (!await ottoInUse()) throw new OttoNotInUse();
  const { reply, commandId } = await sendCommand<Record<string, any>>('OTTO_ADMIN', { op, ...(body !== undefined ? { body } : {}) }, { to: 'rupert-otto', timeoutMs: 30_000 });
  if (!reply) throw new Error(`Otto ${op}: no reply (${commandId})`);
  if (reply.ok === false) {
    if (op === 'setSchedule' && reply.code === 'aborted') throw new OttoScheduleConflict(reply.error);
    throw new Error(reply.error || `Otto ${op} failed`);
  }
  return reply as T;
}

export interface OttoConfigResponse {
  ok?: boolean;
  routine?: any;
  schedule?: any;
  updatedAt?: string;
}

export async function getOttoConfig(): Promise<OttoConfigResponse> {
  return await ottoAdmin<OttoConfigResponse>('getConfig');
}

export async function setOttoConfig(body: { routine?: any; schedule?: any }): Promise<{ ok: boolean; updatedAt?: string; wrote?: string[] }> {
  const j = await ottoAdmin<{ ok?: boolean; error?: string; updatedAt?: string; wrote?: string[] }>('setConfig', body ?? {});
  if (!j.ok) throw new Error(j.error || 'Otto setConfig failed');
  return j as { ok: boolean; updatedAt?: string; wrote?: string[] };
}

type OttoJson = Record<string, any>;

export interface OttoScheduleV2 {
  ok?: boolean;
  revision?: number;
  tz?: string;
  baseline?: OttoJson;
  fixtures?: OttoJson[];
  occurrences?: OttoJson[];
  oneoffs?: OttoJson[];
  updatedAt?: string;
  parents?: { id: string; name: string }[];
}

export interface OttoSchedulePatch {
  tz?: string; baseline?: OttoJson; fixtures?: OttoJson[]; occurrences?: OttoJson[]; oneoffs?: OttoJson[];
}

export class OttoScheduleConflict extends Error {
  constructor(message = "Otto's schedule changed since it was read; nothing was saved.") {
    super(message);
    this.name = 'OttoScheduleConflict';
  }
}

export function isOttoScheduleRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function revisionOf(snapshot: { revision?: unknown } | null | undefined): number | undefined {
  return isOttoScheduleRevision(snapshot?.revision) ? snapshot!.revision as number : undefined;
}

export async function getOttoSchedule(): Promise<OttoScheduleV2> {
  return await ottoAdmin<OttoScheduleV2>('getSchedule');
}

export interface OttoScheduleWrite { ok: boolean; wrote?: string[]; revision?: number; kioskWindows?: string }

export async function setOttoSchedule(body: OttoSchedulePatch & { expectedRevision?: number }): Promise<OttoScheduleWrite> {
  const { expectedRevision, ...patch } = body;
  if (expectedRevision !== undefined && !isOttoScheduleRevision(expectedRevision)) {
    throw new Error(`expectedRevision must be a whole number >= 0 (got ${JSON.stringify(expectedRevision)}).`);
  }
  const res = await ottoAdmin<OttoScheduleWrite>('setSchedule', { ...patch, ...(expectedRevision !== undefined ? { expectedRevision } : {}) });
  await recordLifeWrite(revisionOf(res));
  if (!patch.baseline) return res;
  if (isOttoScheduleRevision(res.revision)) return { ...res, kioskWindows: 'kept in step by Otto with the schedule' };
  try { return { ...res, kioskWindows: await syncKioskWindows(patch.baseline) }; }
  catch (e: any) { return { ...res, kioskWindows: `not synced: ${e?.message ?? e}` }; }
}

export const SCHEDULE_WRITE_ATTEMPTS = 3;

export async function updateOttoSchedule(
  initial: OttoScheduleV2,
  build: (snapshot: OttoScheduleV2) => OttoSchedulePatch | null,
): Promise<{ patch: OttoSchedulePatch | null; revision?: number; attempts: number }> {
  let snapshot = initial;
  for (let attempt = 1; ; attempt++) {
    const patch = build(snapshot);
    if (!patch) return { patch: null, revision: revisionOf(snapshot), attempts: attempt - 1 };
    try {
      const saved = await setOttoSchedule({ ...patch, expectedRevision: revisionOf(snapshot) });
      return { patch, revision: revisionOf(saved), attempts: attempt };
    } catch (error) {
      if (!(error instanceof OttoScheduleConflict)) throw error;
      if (attempt >= SCHEDULE_WRITE_ATTEMPTS) {
        throw new OttoScheduleConflict(`Otto's schedule kept changing: ${attempt} tries, each refused as stale; nothing was saved.`);
      }
      snapshot = await getOttoSchedule();
    }
  }
}

export function kioskWindowsFrom(baseline: OttoJson, current: OttoJson = {}): Record<string, string | null> | null {
  const fr = baseline?.frames?.school;
  const school = (fr?.anchors ?? []).find((a: OttoJson) => a.role === 'block' && a.end);
  const hhmm = (v: unknown) => (typeof v === 'string' && /^\d{2}:\d{2}$/.test(v) ? v : null);
  const wake = hhmm(fr?.wake), bedtime = hhmm(fr?.sleep), schoolStart = hhmm(school?.at), schoolEnd = hhmm(school?.end);
  if (!wake || !bedtime || !schoolStart || !schoolEnd) return null;
  return { wake, bedtime, schoolStart, schoolEnd, nightStart: hhmm(current?.nightStart) };
}
export async function syncKioskWindows(baseline: OttoJson): Promise<string> {
  const cur = (await getOttoConfig()).schedule ?? {};
  const next = kioskWindowsFrom(baseline, cur);
  if (!next) return 'skipped: the school frame has no complete wake / school / lights-out';
  if (['wake', 'bedtime', 'schoolStart', 'schoolEnd'].every(k => cur[k] === next[k])) return 'already in step';
  await setOttoConfig({ schedule: next });
  return `synced: wake ${next.wake}, school ${next.schoolStart}–${next.schoolEnd}, bedtime ${next.bedtime}`;
}

export async function previewOttoDay(date: string): Promise<{
  ok: boolean; date: string; revision?: number; phases: OttoJson[]; flags: OttoJson[];
  done?: string[]; choices?: Record<string, string>;
}> {
  return await ottoAdmin<{
    ok: boolean; date: string; revision?: number; phases: OttoJson[]; flags: OttoJson[];
    done?: string[]; choices?: Record<string, string>;
  }>('previewDay', { date });
}

export async function setOttoDayState(body: {
  date: string; done?: string[]; choices?: Record<string, 'before' | 'after'>;
}): Promise<{ ok: boolean; date: string }> {
  return await ottoAdmin<{ ok: boolean; date: string }>('setDayState', body);
}

export async function sendOttoNudge(body: {
  context: 'school' | 'free'; from: string; text: string; date?: string; cta?: string;
}): Promise<{ ok: boolean; id?: string }> {
  return await ottoAdmin<{ ok: boolean; id?: string }>('sendNudge', body);
}
