import * as logger from 'firebase-functions/logger';
import { handlePmClickUpQuery, type PmClickUpQueryRequest, type PmClickUpQueryResponse } from '../clickup/gateway';
import { getDashboardData, type DashboardData } from '../firestore/db';
import { invalidateVoiceCache } from '../skills/voice-reader';
import { invalidateNarrativeCache } from '../skills/narrative-reader';

export const LIFE_TO_PM_TYPES = ['CLICKUP_QUERY', 'WORK_ALERTS_QUERY', 'VOICE_UPDATED'] as const;
export type LifeToPmType = typeof LIFE_TO_PM_TYPES[number];

export function isLifeToPmType(type: string): type is LifeToPmType {
  return (LIFE_TO_PM_TYPES as readonly string[]).includes(type);
}

export class SeCommandRejected extends Error {
  constructor(message: string) { super(message); this.name = 'SeCommandRejected'; }
}

export async function clickUpQueryCommand(payload: unknown): Promise<PmClickUpQueryResponse> {
  return handlePmClickUpQuery((payload ?? {}) as PmClickUpQueryRequest);
}

export const WORK_ALERTS_DEFAULT_LIMIT = 50;
export const WORK_ALERTS_MAX_LIMIT     = 200;

export function workAlertsLimit(payload: unknown): number {
  const raw = Number((payload as { limit?: unknown } | null)?.limit);
  if (!Number.isFinite(raw) || raw < 1) return WORK_ALERTS_DEFAULT_LIMIT;
  return Math.min(Math.floor(raw), WORK_ALERTS_MAX_LIMIT);
}

const DASHBOARD_CLASSIFICATIONS = 50;

export async function workAlertsQueryCommand(payload: unknown): Promise<Pick<DashboardData, 'unresolvedAlerts' | 'recentClassifications' | 'stats'>> {
  const limit = workAlertsLimit(payload);
  const data = await getDashboardData(DASHBOARD_CLASSIFICATIONS, false);
  return {
    unresolvedAlerts:      data.unresolvedAlerts.slice(0, limit),
    recentClassifications: data.recentClassifications,
    stats:                 data.stats,
  };
}

export function skillIdOf(payload: { id?: unknown; path?: unknown }): string | null {
  const id = String(payload.id ?? '').trim();
  if (id) return id;
  const m = /([^/]+)\.md$/.exec(String(payload.path ?? '').trim());
  return m ? m[1] : null;
}

export function voiceUpdatedCommand(payload: unknown): { invalidated: 'voice' | 'narrative' | null; id: string | null } {
  const p = (payload ?? {}) as { kind?: unknown; id?: unknown; path?: unknown; updatedAt?: unknown };
  const kind = p.kind === 'voice' || p.kind === 'narrative' ? p.kind : null;
  const id = skillIdOf(p);
  if (!kind || !id) {
    logger.warn('VOICE_UPDATED: nothing to invalidate', { kind: p.kind, id, path: p.path });
    return { invalidated: null, id };
  }
  if (kind === 'voice') invalidateVoiceCache(id);
  else invalidateNarrativeCache(id);
  logger.info('VOICE_UPDATED: cache invalidated; the next read reloads from the skills bucket', { kind, id, path: p.path, updatedAt: p.updatedAt });
  return { invalidated: kind, id };
}

export async function runLifeToPmCommand(type: LifeToPmType, payload: unknown): Promise<{ reply?: unknown }> {
  switch (type) {
    case 'CLICKUP_QUERY':      return { reply: await clickUpQueryCommand(payload) };
    case 'WORK_ALERTS_QUERY':  return { reply: await workAlertsQueryCommand(payload) };
    case 'VOICE_UPDATED':      voiceUpdatedCommand(payload); return {};
  }
}
