export const INTENT_SURFACE_MAP: Readonly<Record<string, string>> = {
  'classify':               'pm.classifier-v1',
  'classifier-reflection':  'pm.classifier-reflection-v1',
  'ticket-description':     'pm.ticket-description-v1',
  'ticket-generation':      'pm.ticket-generator-v1',
  'ticket-comment':         'pm.ticket-comment-v1',
  'draft-voice':            'pm.draft-voice-v1',
  'draft-subject':          'pm.draft-subject-v1',
  'persona-extract':        'pm.persona-extractor-v1',
  'reconcile':              'pm.reconciliation-v1',
  'spam-filter':            'pm.spam-filter-v1',
  'emergency-monitor':      'pm.emergency-monitor-v1',
  'parse-date':             'pm.date-parser-v1',
  'quality-judge':          'pm.quality-scan-v1',
  'sms-classify':           'pm.sms-classifier-v1',
  'transcript-extract':     'pm.transcript-extractor-v1',
  'transcript-reflection':  'pm.transcript-reflection-v1',
  'gchat':                  'pm.gchat-chat-v1',
  'pm-dashboard-chat':      'pm.dashboard-chat-v1',
  'scheduling':             'pm.scheduling-v1',
  'attention-importance':   'pm.attention-importance-v1',
  'attention-followthrough':'pm.attention-followthrough-v1',
  'attention-settle':       'pm.attention-settle-v1',
  'meeting-triage':         'pm.meeting-triage-v1',
};

export const KNOWN_PM_INTENTS: ReadonlySet<string> = new Set(Object.keys(INTENT_SURFACE_MAP));

export interface IntentCheck { ok: boolean; reason?: string; }

export function checkSwarmIntent(intent: unknown, surfaceId?: unknown): IntentCheck {
  if (typeof intent !== 'string' || intent.trim() === '') {
    return { ok: false, reason: 'empty-or-non-string-intent' };
  }
  if (!KNOWN_PM_INTENTS.has(intent)) {
    return { ok: false, reason: `unknown-intent:${intent}` };
  }
  if (surfaceId !== undefined && surfaceId !== null) {
    if (typeof surfaceId !== 'string' || !surfaceId.startsWith('pm.')) {
      return { ok: false, reason: `non-pm-surface:${String(surfaceId)}` };
    }
    if (surfaceId !== INTENT_SURFACE_MAP[intent]) {
      return { ok: false, reason: `surface-mismatch:${intent}->${surfaceId}` };
    }
  }
  return { ok: true };
}

export function forcedToolMissing(toolChoice: unknown, content: unknown): boolean {
  const tc = toolChoice as { type?: string; name?: string } | undefined;
  if (!tc || tc.type !== 'tool' || !tc.name) return false;
  if (!Array.isArray(content)) return true;
  return !content.some(b => b?.type === 'tool_use' && b?.name === tc.name);
}
