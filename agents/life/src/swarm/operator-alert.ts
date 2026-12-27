import { writeQueueItem } from '../brain/queue';

export interface OperatorAlert { origin: string; title: string; detail: string; severity: 'info' | 'warning' | 'critical'; batchKey: string }

export function operatorAlertFromPayload(p: Record<string, unknown> | undefined): OperatorAlert | null {
  const s = (k: string) => (typeof p?.[k] === 'string' ? (p[k] as string).trim() : '');
  const severity = s('severity') as OperatorAlert['severity'];
  if (!s('origin') || !s('title') || !['info', 'warning', 'critical'].includes(severity)) return null;
  return { origin: s('origin'), title: s('title'), detail: s('detail'), severity, batchKey: s('batchKey') || `${s('origin')}-alert:${s('title')}`.slice(0, 120) };
}

export function queueItemFor(a: OperatorAlert) {
  return {
    source: { type: 'signal_insight' as const, id: `${a.origin}-system-alert` },
    category: 'health' as const,
    severity: a.severity,
    summary: `${a.title} — ${a.detail}`.slice(0, 1500),
    batchKey: a.batchKey,
    payload: { origin: a.origin, title: a.title, detail: a.detail },
  };
}

export function isAgentAlert(item: { source?: { id?: unknown } } | null | undefined): boolean {
  const id = item?.source?.id;
  return typeof id === 'string' && id.endsWith('-system-alert');
}

export async function onOperatorAlert(payload: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
  const a = operatorAlertFromPayload(payload);
  if (!a) return { ok: false, error: 'OPERATOR_ALERT: needs origin, title and a severity of info, warning or critical' };
  await writeQueueItem(queueItemFor(a) as any);
  return { ok: true };
}
