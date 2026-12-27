import * as logger from 'firebase-functions/logger';
import { swarmLLM } from '../platform/swarm-llm';
import { assembleSchedulingGrounding, SchedulingGroundingInputs, toOperatorISO } from './scheduling-grounding';
import { getSchedulingLessons, formatLessonsForPrompt } from './scheduling-lessons';
import { AvailableSlot } from './reader';
import { UserSchedulePreferences } from '../preferences/schema';
import { strictTool } from '../platform/strict-tools';
import { settings, op, zone } from '../profile/settings';

const PRODUCER_MODEL = 'anthropic/claude-sonnet/5';

export const REPORT_SCHEDULING_DECISION = strictTool({
  name: 'report_scheduling_decision',
  description: 'The scheduling decision.',
  input_schema: {
    type: 'object' as const,
    properties: {
      intent:         { type: 'string', enum: ['propose', 'hold', 'ask_clarification', 'resolve_conflict', 'confirm_booking'] },
      proposed_times: { type: 'array', items: { type: 'string' }, description: 'ISO start times chosen FROM grounding.open_slots — copy the start string VERBATIM.' },
      surface_now:    { type: 'boolean', description: `Whether to message ${op.name} now with this decision.` },
      target_meeting_id: { type: ['string', 'null'], description: 'The pending_stack id this concerns, or null for a brand-new request.' },
      conflict_move:  { type: ['string', 'null'] },
      request_type:   { type: 'string', description: 'Short label for the KIND of request (e.g. "discovery-call", "weekly-connect", "review", "general"). Used to retrieve/record learned priors per client × requestType — a hint, never a decision key.' },
      rationale:      { type: 'string' },
    },
    required: ['intent', 'proposed_times', 'surface_now', 'target_meeting_id', 'request_type', 'rationale'],
  },
});

export interface SchedulingDecision {
  intent:          'propose' | 'hold' | 'ask_clarification' | 'resolve_conflict' | 'confirm_booking';
  proposedSlots:   AvailableSlot[];
  surfaceNow:      boolean;
  targetMeetingId: string | null;
  requestType:     string;
  rationale:       string;
}

export function filterHardBlocked(slots: AvailableSlot[], prefs: UserSchedulePreferences, tz: string = zone): AvailableSlot[] {
  const blocks = prefs.hardBlocks ?? [];
  if (!blocks.length) return slots;
  return slots.filter(s => {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(s.start));
    const [h, m] = parts.split(':').map(Number);
    const localHour = (h === 24 ? 0 : h) + (m || 0) / 60;
    return !blocks.some(b => localHour >= b.startHour && localHour < b.endHour);
  });
}

export async function decideScheduling(
  input: Omit<SchedulingGroundingInputs, 'openSlots'> & { cleanPool: AvailableSlot[] },
): Promise<SchedulingDecision | null> {
  try {
    const tz = input.tz || zone;
    const grounding = assembleSchedulingGrounding({ ...input, openSlots: input.cleanPool });
    const factsBlock = `── GROUNDING FACTS ──\n${Object.entries(grounding).map(([k, v]) => `${k.replace(/^(grounding|cohort)\./, '')}: ${v}`).join('\n')}`;

    const client = ((input.email?.fromEmail || '').split('@')[1] || '').toLowerCase();
    const lessons = client ? await getSchedulingLessons(client) : [];
    const priorBlock = formatLessonsForPrompt(lessons);

    const system =
      `You are Rupert, ${op.name}'s scheduler. Decide ONE scheduling action from the grounding facts below.\n` +
      `Rules:\n` +
      `- Propose 3–4 times, chosen ONLY from open_slots (copy the start string VERBATIM), inside resolved_window.\n` +
      `- FAVOR ${op.name}'s preferences: prefer high day_weights${settings.schedule.dayOrder} and times inside preferred_window; avoid soft_blocks and anything past absolute_cutoff.\n` +
      `- If this request matches an existing pending_stack entry for the SAME requester, set target_meeting_id to it; otherwise null for a new request.\n` +
      `- Set request_type to a short label for the kind of request (e.g. discovery-call, weekly-connect, review, general).\n` +
      `- Any LEARNED PRIORS below are ${op.name}'s past choices — let them inform your suggestion, but they are informative, NOT binding; the final call is always ${op.name}'s at the gate.\n` +
      `- Only surface_now when there is a concrete proposal worth sending. Use ask_clarification only if genuinely ambiguous.\n` +
      `Return ONLY report_scheduling_decision.\n\n${factsBlock}${priorBlock ? `\n\n${priorBlock}` : ''}`;
    const user =
      `A meeting request came in.\nFrom: ${grounding['grounding.requester']}\n` +
      `Request: "${grounding['grounding.meeting_purpose']}" — ${grounding['grounding.raw_constraint']}.\n` +
      `Decide the scheduling action using the grounding facts. Return report_scheduling_decision.`;

    const resp = await swarmLLM({
      intent:     'scheduling',
      surfaceId:  'pm.scheduling-v1',
      system, user,
      tools:      [REPORT_SCHEDULING_DECISION as any],
      toolChoice: { type: 'tool', name: 'report_scheduling_decision' } as any,
      substrate:  grounding,
      model:      PRODUCER_MODEL,
      maxTokens:  700,
    });

    const tu = (resp.content as any[] | undefined)?.find((b: any) => b?.type === 'tool_use' && b?.name === 'report_scheduling_decision');
    if (!tu?.input) { logger.warn('decideScheduling: no tool_use in producer response — falling back'); return null; }
    const dec = tu.input as any;

    const poolByOp = new Map(input.cleanPool.map(s => [toOperatorISO(s.start, tz), s] as const));
    const guarded: AvailableSlot[] = [];
    for (const t of (dec.proposed_times ?? [])) {
      const s = poolByOp.get(String(t));
      if (s && !guarded.includes(s)) guarded.push(s);
    }
    const dropped = (dec.proposed_times ?? []).length - guarded.length;
    if (dropped > 0) logger.warn('decideScheduling: enforcement guard dropped ungrounded proposed times', { dropped, kept: guarded.length });

    if ((dec.intent === 'propose' || dec.intent === 'resolve_conflict') && guarded.length === 0) {
      logger.warn('decideScheduling: producer yielded no enforceable slots — falling back', { intent: dec.intent });
      return null;
    }

    logger.info('decideScheduling: on-lens decision', {
      intent: dec.intent, proposed: guarded.length, surfaceNow: dec.surface_now, targetMeetingId: dec.target_meeting_id ?? null,
    });
    return {
      intent:          dec.intent,
      proposedSlots:   guarded,
      surfaceNow:      dec.surface_now !== false,
      targetMeetingId: dec.target_meeting_id ?? null,
      requestType:     String(dec.request_type ?? 'general'),
      rationale:       String(dec.rationale ?? ''),
    };
  } catch (e: any) {
    logger.warn('decideScheduling: failed — falling back to deterministic scorer', { err: e?.message ?? String(e) });
    return null;
  }
}
