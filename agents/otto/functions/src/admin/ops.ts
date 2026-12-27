/**
 * The Otto admin operations — ONE implementation, two doors.
 *
 * Each op is the body of what its HTTP admin endpoint did (adminApi.ts / adminV2Api.ts), lifted out of the
 * transport so the Swarm Exchange's OTTO_ADMIN webhook (exchange/swarmSignal.ts) runs exactly the same code.
 * An op returns the status and the JSON body its endpoint answers with; the HTTP door sends them as they are,
 * and the webhook replies with the body.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { getDb } from '../lib/runtime';
import { ServiceError } from '../lib/errors';
import { parseSetConfig } from '../lib/routineSchema';
import { getConfigCore, setConfigCore } from '../services/adminConfig';
import {
  getScheduleCore,
  setScheduleCore,
  previewDayCore,
  sendNudgeCore,
  setDayStateAdminCore,
} from '../services/adminSchedule';

/** The seven ops of the OTTO_ADMIN command type (and of the HTTP admin API). */
export const OTTO_ADMIN_OPS = [
  'getConfig',
  'setConfig',
  'getSchedule',
  'setSchedule',
  'previewDay',
  'setDayState',
  'sendNudge',
] as const;
export type OttoAdminOp = (typeof OTTO_ADMIN_OPS)[number];

export function isAdminOp(op: unknown): op is OttoAdminOp {
  return typeof op === 'string' && (OTTO_ADMIN_OPS as readonly string[]).includes(op);
}

/** What an op answers: the HTTP status and the JSON body of its admin endpoint. */
export interface AdminOpResult {
  status: number;
  body: Record<string, unknown>;
}

type Body = Record<string, unknown>;
const asBody = (body: unknown): Body => (body ?? {}) as Body;
const ok = (body: Body): AdminOpResult => ({ status: 200, body: { ok: true, ...body } });

/** v1 endpoints answered every thrown error with a 500. */
function internal(where: string, err: unknown): AdminOpResult {
  logger.error(`${where} failed`, err instanceof Error ? err.message : String(err));
  return { status: 500, body: { ok: false, error: 'internal' } };
}

/** v2 endpoints map a ServiceError to 4xx (client mistakes); anything else is a 500. */
function fail(where: string, err: unknown): AdminOpResult {
  if (err instanceof ServiceError) {
    const status = err.code === 'not-found' ? 404 : (err.code === 'failed-precondition' || err.code === 'aborted') ? 409 : 400;
    return { status, body: { ok: false, error: err.message, ...(err.code === 'aborted' ? { code: 'aborted' } : {}) } };
  }
  return internal(where, err);
}

type Op = (db: Firestore, body: unknown) => Promise<AdminOpResult>;

export const ADMIN_OPS: Record<OttoAdminOp, Op> = {
  /** The current routine + day-windows, to populate the editor. */
  async getConfig(db) {
    try {
      return ok({ ...(await getConfigCore(db)) });
    } catch (err) {
      return internal('adminGetConfig', err);
    }
  },

  /** { routine?, schedule? } — validate and write. Nothing is written on a 400. */
  async setConfig(db, body) {
    const parsed = parseSetConfig(body);
    if (!parsed.ok) return { status: 400, body: { ok: false, error: parsed.error } };
    try {
      const r = await setConfigCore(db, parsed.value);
      return ok({ wrote: r.wrote });
    } catch (err) {
      return internal('adminSetConfig', err);
    }
  },

  /** The full v2 source (baseline + fixtures + occurrences + one-offs). */
  async getSchedule(db) {
    try {
      return ok({ ...(await getScheduleCore(db)) });
    } catch (err) {
      return fail('adminGetSchedule', err);
    }
  },

  /** A whole-tier replacement requires the revision returned by getSchedule. */
  async setSchedule(db, body) {
    try {
      return ok({ ...(await setScheduleCore(db, body)) });
    } catch (err) {
      return fail('adminSetSchedule', err);
    }
  },

  /** { date } → the compiled day (phases + flags), exactly as the kiosk sees it. */
  async previewDay(db, body) {
    const date = String(asBody(body).date ?? '');
    try {
      return ok({ ...(await previewDayCore(db, date)) });
    } catch (err) {
      return fail('adminPreviewDay', err);
    }
  },

  /** { date, done?, choices? } — set a day's runtime signals (already-showered, flips). */
  async setDayState(db, body) {
    const b = asBody(body);
    try {
      const r = await setDayStateAdminCore(db, {
        date: String(b.date ?? ''),
        done: b.done as string[] | undefined,
        choices: b.choices as Record<string, 'before' | 'after'> | undefined,
      });
      return ok({ ...r });
    } catch (err) {
      return fail('adminSetDayState', err);
    }
  },

  /** { context, from, text, cta?, date? } — send a tile nudge (parent or Otto). */
  async sendNudge(db, body) {
    const b = asBody(body);
    try {
      const r = await sendNudgeCore(db, {
        context: String(b.context ?? ''),
        from: String(b.from ?? ''),
        text: String(b.text ?? ''),
        cta: b.cta != null ? String(b.cta) : undefined,
        date: b.date != null ? String(b.date) : undefined,
      });
      return ok({ id: r.id });
    } catch (err) {
      return fail('adminSendNudge', err);
    }
  },
};

/** Run one admin op. The HTTP admin API and the OTTO_ADMIN webhook both come through here. */
export async function runAdminOp(op: OttoAdminOp, body: unknown, db: Firestore = getDb()): Promise<AdminOpResult> {
  return ADMIN_OPS[op](db, body);
}
