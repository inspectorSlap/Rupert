import * as logger from 'firebase-functions/logger';
import { admin, db } from '../firestore/admin';
import { op } from '../profile/settings';

export const SCHEDULING_LESSONS  = 'schedulingLessons';
export const SCHEDULING_SURFACE  = 'pm.scheduling-v1';

export type SchedulingDecisionKind = 'offer_times' | 'send_invite';

export interface SchedulingLessonInput {
  client:       string;
  clientEmail:  string;
  requestType:  string;
  threadId?:    string | null;
  decision:     SchedulingDecisionKind;
  chosenSlots?: string[];
  rationale?:   string;
  grounding?:   Record<string, unknown>;
}

export interface SchedulingLesson extends SchedulingLessonInput {
  id:         string;
  createdAt:  admin.firestore.Timestamp;
  surfaceId:  string;
  lessonText: string;
  published:  boolean;
}

function renderLessonText(i: SchedulingLessonInput): string {
  const slots = i.chosenSlots?.length ? ` (${i.chosenSlots.join(', ')})` : '';
  const verb =
    i.decision === 'offer_times' ? 'OFFER times and hold them, awaiting their invite'
    : `SEND the invite ${op.himself}`;
  return `For ${i.client} (${i.clientEmail}), on a "${i.requestType}" request, ${op.name} chose to ${verb}${slots}.` +
         (i.rationale ? ` Note: ${i.rationale}` : '') +
         ` Treat as a prior for ${i.client} × ${i.requestType} — informative, not binding.`;
}

export async function writeSchedulingLesson(input: SchedulingLessonInput, stableId?: string): Promise<string | null> {
  try {
    const lessons = db.collection(SCHEDULING_LESSONS);
    const ref = stableId ? lessons.doc(stableId) : lessons.doc();
    const lessonText = renderLessonText(input);
    const lesson: SchedulingLesson = {
      ...input,
      id:         ref.id,
      createdAt:  admin.firestore.Timestamp.now(),
      surfaceId:  SCHEDULING_SURFACE,
      lessonText,
      published:  false,
    };
    await ref.set({
      ...lesson,
      lensPayload: {
        surfaceId:   SCHEDULING_SURFACE,
        scope:       'scheduling-decision',
        trigger:     input.decision,
        lessonText,
        groundTruth: `${op.slug}_gate_decision`,
        evidence: {
          client:      input.client,
          clientEmail: input.clientEmail,
          requestType: input.requestType,
          threadId:    input.threadId ?? null,
          decision:    input.decision,
          chosenSlots: input.chosenSlots ?? [],
          grounding:   input.grounding ?? null,
        },
      },
    });
    logger.info('writeSchedulingLesson: stored', { id: ref.id, client: input.client, requestType: input.requestType, decision: input.decision });
    return ref.id;
  } catch (err: any) {
    logger.error('writeSchedulingLesson: failed — lesson lost', { err: err?.message, client: input.client, requestType: input.requestType });
    return null;
  }
}

export async function getSchedulingLessons(
  client: string,
  requestType?: string,
  limit = 10,
): Promise<SchedulingLesson[]> {
  try {
    const snap = await db.collection(SCHEDULING_LESSONS).where('client', '==', client).limit(100).get();
    const rows = snap.docs.map(d => d.data() as SchedulingLesson);
    rows.sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
    const filtered = requestType ? rows.filter(r => r.requestType === requestType) : rows;
    return (filtered.length ? filtered : rows).slice(0, limit);
  } catch (err: any) {
    logger.warn('getSchedulingLessons: read failed — proceeding with no prior', { err: err?.message, client });
    return [];
  }
}

export function formatLessonsForPrompt(lessons: SchedulingLesson[]): string {
  if (!lessons.length) return '';
  const lines = lessons.slice(0, 6).map(l => `- ${l.lessonText}`).join('\n');
  return `── LEARNED PRIORS (past decisions by ${op.name} — informative, NOT binding) ──\n${lines}`;
}
