import * as logger from 'firebase-functions/logger';
import { flush } from '../platform/flush-context';
import { db, admin } from './admin';

import { COL } from '../firestore/collections';

export type TraceType = 'classification' | 'ticket_generation' | 'calendar_booking' | 'transcript';

export interface TraceRecord {
  type:              TraceType;
  timestamp:         FirebaseFirestore.Timestamp;

  messageId?:        string;
  classificationId?: string;
  subject?:          string;
  fromEmail?:        string;

  model:             string;
  promptPreview:     string;
  prompt:            string;
  rawResponse:       string;
  result:            any;

  list?:             string;
  guidance?:         string;
  existingReasoning?: string;

  trigger?:          string;
  triggerQuestion?:  string;
  eventTitle?:       string;
  eventStart?:       string;
  eventEnd?:         string;
  calendarUrl?:      string;
  attendees?:        string[];
  toolCallSequence?: string[];
  ticketTaskUrl?:    string | null;

  inputTokens:       number;
  outputTokens:      number;
  latencyMs:         number;
  modelUsed:         string;

  transcriptMode?:      string;
  transcriptLength?:    number;
  totalExtracted?:      number;
  reflectionEnabled?:   boolean;
  reflectionItemCount?: number;
  reflectionTokens?:    number;
}

const MAX_PROMPT_BYTES = 12_000;

export async function saveTrace(trace: Omit<TraceRecord, 'timestamp'>): Promise<void> {
  if (flush.suppress('saveTrace', { type: trace.type, subject: trace.subject })) return;
  try {
    const record: TraceRecord = {
      ...trace,
      prompt:    String(trace.prompt ?? '').slice(0, MAX_PROMPT_BYTES),
      timestamp: admin.firestore.Timestamp.now(),
    };
    await db.collection(COL.traces).add(record);
    logger.info('Trace saved', { type: trace.type, messageId: trace.messageId, subject: trace.subject });
  } catch (err: any) {
    logger.error('Failed to save trace — trace lost', {
      type:      trace.type,
      messageId: trace.messageId,
      subject:   trace.subject,
      err:       err?.message,
      errCode:   err?.code,
    });
  }
}
