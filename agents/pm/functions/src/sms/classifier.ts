import * as logger from 'firebase-functions/logger';
import { swarmLLM, anthropicModelToCanonical } from '../platform/swarm-llm';
import { parseJsonFromClaude } from '../utils/parse-json';
import { getConfig } from '../firestore/config';
import { meetingService } from '../conference/services';
import { settings, op } from '../profile/settings';

export type SmsRoute = 'zoom_link' | 'calendar' | 'ignore';
export type SmsListKey = SmsRoute | (string & {});

export interface SmsClassificationResult {
  list:        SmsListKey;
  title:       string;
  description: string;
  priority:    1 | 2 | 3 | 4;
  confidence:  'high' | 'medium' | 'low';
  reasoning:   string;
}

export const SMS_LISTS: Record<string, { workspaceId: string; listId: string; displayName: string }> = settings.sms.lists;

export async function classifySms(
  senderName: string,
  messages:   string[],
): Promise<SmsClassificationResult> {
  const cfg      = await getConfig();
  const combined = messages.join('\n');

  const systemPrompt = `You are Rupert, classifying a text message from ${senderName} (${op.fullName}'s ${settings.sms.senderRelation}) so Rupert can take the right action.

${senderName} texts ${op.name} frequently. Most messages are casual conversation and should be IGNORED. Only route to a non-ignore category when the intent is unambiguous.

Apply these rules IN ORDER — the first match wins:

RULE 1 — zoom_link
If ANY part of the message is a request to send/share a ${meetingService.linkPhrase}, use zoom_link.
Examples: ${meetingService.textExamples}
This rule beats everything else — even if the message also has other content.

RULE 2 — calendar
If the message contains a clear request to schedule, book, or arrange a meeting or call, AND includes time context (a day, date, time, "this week", "tomorrow", etc.), use calendar.
Examples: "can we jump on a call Thursday at 2?", "book us a meeting next week", "are you free Friday morning?"
Do NOT use calendar for vague future references without a time ("we should catch up sometime").

${settings.sms.taskRules}Do NOT use ClickUp routes for:
- General business updates or status reports ("${settings.sms.statusExample}")
- Questions or discussion that don't require a tracked task ("how's the app coming?")
- Anything you'd classify as casual conversation

RULE 7 — ignore (DEFAULT)
Everything else: casual chat, greetings, acknowledgments ("ok", "thanks", "sounds good", "👍"), general updates, questions without clear action items, vague plans without specifics.
When in doubt, use ignore. Most texts from ${senderName} will be ignore.

Confidence guide:
- high: intent is completely unambiguous
- medium: plausible but could be interpreted differently
- low: you are guessing
Priority (for ClickUp only — use 3 for all other routes):
- 1=urgent 2=high 3=normal 4=low. ${settings.sms.senderRelation.charAt(0).toUpperCase()}${settings.sms.senderRelation.slice(1)}'s texts default to 2 unless clearly urgent or trivial.

title: imperative verb phrase, max 80 chars (empty string "" for zoom_link, calendar, ignore)
description: 1-2 sentences summarising what was asked and why (for GChat context on calendar/zoom, for ClickUp description on task routes, empty for ignore)

Respond with JSON only — no explanation, no markdown fences:
{
  "list": "zoom_link" | "calendar" | ${Object.keys(SMS_LISTS).map(list => `"${list}" | `).join('')}"ignore",
  "title": string,
  "description": string,
  "priority": 1 | 2 | 3 | 4,
  "confidence": "high" | "medium" | "low",
  "reasoning": string
}`;

  const userPrompt = `SMS from ${senderName}:\n${combined}`;

  const response = await swarmLLM({
    intent:    'sms-classify',
    surfaceId: 'pm.sms-classifier-v1',
    system:    systemPrompt,
    user:      userPrompt,
    model:     anthropicModelToCanonical(cfg.classificationModel),
    pinModel:  true,
    maxTokens: 512,
    substrate: {
      'classification_model_anthropic': cfg.classificationModel,
      'sender_name':                    senderName.slice(0, 100),
    },
  });

  const raw = response.content[0];
  if (!raw || raw.type !== 'text' || !('text' in raw)) throw new Error('Unexpected response type from Claude');

  const parsed = parseJsonFromClaude(raw.text) as SmsClassificationResult;
  logger.info('SMS classified', { senderName, list: parsed.list, confidence: parsed.confidence, title: parsed.title });

  return parsed;
}
