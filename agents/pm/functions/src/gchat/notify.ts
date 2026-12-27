import { randomUUID } from 'crypto';
import * as logger from 'firebase-functions/logger';
import { exchangeApiKey } from '../exchange/key';
import { hasExchange } from '../exchange/url';
import { _postCommandWithRetry, _recordExchangeHealth } from '../swarm/exchange-client';

export type NotificationAction = 'create' | 'edit' | 'alert';

export interface DraftCreatedPayload {
  taskName:     string;
  taskUrl:      string;
  clientFrom:   string;
  clientEmail:  string;
  subject:      string;
  draftUrl:     string;
  triggerStatus: string;
  /** The status as its list names it. */
  statusLabel?: string;
  dashboardUrl: string;
}

export interface EmailProcessedPayload {
  subject:     string;
  from:        string;
  fromEmail:   string;
  action:      NotificationAction;
  taskUrl?:    string | null;
  taskTitle?:  string | null;
  dashboardUrl: string;
}

export interface MeetingProposalPayload {
  fromName:        string;
  fromEmail:       string;
  subject:         string;
  dateConstraints: string;
  durationMinutes: number;
  notes:           string;
  proposedSlots:   Array<{ label: string }>;
  meetingId:       string;
  dashboardUrl:    string;
}

export interface MeetingConflictPayload {
  fromName:         string;
  fromEmail:        string;
  subject:          string;
  dateConstraints:  string;
  durationMinutes:  number;
  alternativeSlots: Array<{ label: string }>;
  meetingId:        string;
  dashboardUrl:     string;
}

export async function notifyEmailProcessed(payload: EmailProcessedPayload): Promise<void> {
  const webhookUrl = process.env.GCHAT_WEBHOOK_URL;
  if (!isValidWebhook(webhookUrl)) return;

  await postToWebhook(webhookUrl, buildEmailProcessedCard(payload));
}

export async function sendReminderNotification(message: string): Promise<void> {
  const webhookUrl = process.env.GCHAT_WEBHOOK_URL;
  if (!isValidWebhook(webhookUrl)) return;

  await postToWebhook(webhookUrl, {
    cardsV2: [{
      cardId: `rupert-reminder-${Date.now()}`,
      card: {
        header: {
          title:    '⏰ Reminder',
          subtitle: 'From Rupert',
          imageUrl: 'https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/alarm/default/48px.svg',
          imageType: 'CIRCLE',
        },
        sections: [{
          widgets: [{
            decoratedText: { text: message, wrapText: true },
          }],
        }],
      },
    }],
  });
}

export const OPERATOR_ALERT = 'OPERATOR_ALERT';
const OPERATOR_ALERT_TIMEOUT_MS = 20_000;

export interface OperatorAlertPayload {
  origin:   'pm';
  title:    string;
  detail:   string;
  severity: 'info' | 'warning' | 'critical';
  batchKey: string;
}

export function operatorAlertPayload(title: string, message: string, severity: 'info' | 'warning' | 'critical'): OperatorAlertPayload {
  return { origin: 'pm', title, detail: message, severity, batchKey: `pm-alert:${title}`.slice(0, 120) };
}

async function routeToLifeBrain(title: string, message: string, severity: 'info' | 'warning' | 'critical'): Promise<boolean> {
  const key = await exchangeApiKey().catch(() => '');
  if (!key) { logger.warn('sendSystemAlert: SWARM_API_KEY not set — cannot reach the exchange'); return false; }
  const result = await _postCommandWithRetry({
    type:           OPERATOR_ALERT,
    idempotencyKey: `pm-operator-alert-${Date.now()}-${randomUUID().slice(0, 8)}`,
    payload:        operatorAlertPayload(title, message, severity),
  }, key, { timeoutMs: OPERATOR_ALERT_TIMEOUT_MS });
  await _recordExchangeHealth(result, OPERATOR_ALERT);
  if (!result.ok) {
    logger.warn('sendSystemAlert: exchange rejected OPERATOR_ALERT', { status: result.status, error: result.error?.slice(0, 200), attempts: result.attempts });
    return false;
  }
  const commandId = result.body?.commandId;
  logger.info('sendSystemAlert: OPERATOR_ALERT accepted by the exchange', { commandId, exchangeStatus: result.body?.status });
  return true;
}

const SEVERITY_ICON = { info: 'ℹ️', warning: '⚠️', critical: '🔴' } as const;

/** Without an Exchange there is no Life to tell the operator, so PM does it: in his chat, or else in the space's webhook. */
async function alertInChat(title: string, message: string, severity: 'info' | 'warning' | 'critical'): Promise<boolean> {
  const text = `${SEVERITY_ICON[severity]} *${title}*\n${message}`;
  const { sendProactiveChatMessage } = await import('./proactive');
  if (await sendProactiveChatMessage(text)) return true;
  const webhookUrl = process.env.GCHAT_WEBHOOK_URL;
  return isValidWebhook(webhookUrl) && await postToWebhook(webhookUrl, { text });
}

export async function sendSystemAlert(
  title: string,
  message: string,
  severity: 'info' | 'warning' | 'critical' = 'warning',
): Promise<void> {
  if (!hasExchange) {
    if (await alertInChat(title, message, severity)) logger.info('sendSystemAlert: posted in Google Chat', { title, severity });
    else logger.error('sendSystemAlert: not delivered — PM has no Google Chat space or webhook that works', { title, severity });
    return;
  }

  if (await routeToLifeBrain(title, message, severity)) {
    logger.info('sendSystemAlert: routed to Life brain queue', { title, severity });
    return;
  }

  logger.error('sendSystemAlert: OPERATOR_ALERT not delivered to the exchange; GChat break-glass disabled — alert not delivered via chat', { title, severity });
}

export async function notifyDraftCreated(payload: DraftCreatedPayload): Promise<void> {
  const webhookUrl = process.env.GCHAT_WEBHOOK_URL;
  if (!isValidWebhook(webhookUrl)) return;

  await postToWebhook(webhookUrl, buildDraftCreatedCard(payload));
}

export async function notifyMeetingProposal(payload: MeetingProposalPayload): Promise<void> {
  const webhookUrl = process.env.GCHAT_WEBHOOK_URL;
  if (!isValidWebhook(webhookUrl)) return;

  await postToWebhook(webhookUrl, buildMeetingProposalCard(payload));
}

export async function notifyMeetingConflict(payload: MeetingConflictPayload): Promise<void> {
  const webhookUrl = process.env.GCHAT_WEBHOOK_URL;
  if (!isValidWebhook(webhookUrl)) return;

  await postToWebhook(webhookUrl, buildMeetingConflictCard(payload));
}

function buildEmailProcessedCard(p: EmailProcessedPayload): object {
  const actionLabel =
    p.action === 'create' ? 'Ticket created' :
    p.action === 'edit'   ? 'Ticket updated' :
    '⚠️ Alert — needs your review';

  const iconUrl =
    p.action === 'create' ? 'https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/check_circle/default/48px.svg' :
    p.action === 'edit'   ? 'https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/edit/default/48px.svg' :
                            'https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/warning/default/48px.svg';

  const widgets: object[] = [
    { decoratedText: { topLabel: 'From',    text: p.from    } },
    { decoratedText: { topLabel: 'Subject', text: p.subject } },
    { decoratedText: { topLabel: 'Action',  text: actionLabel } },
  ];

  if (p.taskUrl && p.taskTitle) {
    widgets.push({
      decoratedText: {
        topLabel: 'ClickUp Task',
        text:     p.taskTitle,
        button: {
          text:    'Open Task',
          onClick: { openLink: { url: p.taskUrl } },
        },
      },
    });
  }

  widgets.push({
    buttonList: {
      buttons: [{ text: 'Open Rupert', onClick: { openLink: { url: p.dashboardUrl } } }],
    },
  });

  return {
    cardsV2: [{
      cardId: `rupert-email-${Date.now()}`,
      card: {
        header: { title: 'Rupert', subtitle: actionLabel, imageUrl: iconUrl, imageType: 'CIRCLE' },
        sections: [{ widgets }],
      },
    }],
  };
}

function buildDraftCreatedCard(p: DraftCreatedPayload): object {
  const statusLabel = p.statusLabel ?? (p.triggerStatus === 'complete' ? 'Complete' : 'In Review');
  return {
    cardsV2: [{
      cardId: `rupert-draft-${Date.now()}`,
      card: {
        header: {
          title:    'Draft Ready to Send',
          subtitle: `Task moved to ${statusLabel}`,
          imageUrl: 'https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/drafts/default/48px.svg',
          imageType: 'CIRCLE',
        },
        sections: [{
          widgets: [
            { decoratedText: { topLabel: 'Task',    text: p.taskName } },
            { decoratedText: { topLabel: 'Client',  text: p.clientFrom } },
            { decoratedText: { topLabel: 'Subject', text: p.subject } },
            {
              buttonList: {
                buttons: [
                  { text: 'Review Draft', onClick: { openLink: { url: p.draftUrl } } },
                  { text: 'Open Task',    onClick: { openLink: { url: p.taskUrl } } },
                ],
              },
            },
          ],
        }],
      },
    }],
  };
}

function buildMeetingProposalCard(p: MeetingProposalPayload): object {
  const slotList = p.proposedSlots.map((s, i) => `${i + 1}. ${s.label}`).join('\n');
  const widgets: object[] = [
    { decoratedText: { topLabel: 'From',      text: `${p.fromName} (${p.fromEmail})` } },
    { decoratedText: { topLabel: 'Subject',   text: p.subject } },
    { decoratedText: { topLabel: 'They want', text: `${p.durationMinutes}-min · ${p.dateConstraints}`, wrapText: true } },
    ...(p.notes ? [{ decoratedText: { topLabel: 'Notes', text: p.notes, wrapText: true } }] : []),
    { decoratedText: { topLabel: 'Open slots (your calendar)', text: slotList, wrapText: true } },
    {
      decoratedText: {
        text: 'Reply "book [slot #]" in Rupert chat to confirm, or describe your constraints.',
        wrapText: true,
      },
    },
    {
      buttonList: {
        buttons: [{ text: 'Open Rupert', onClick: { openLink: { url: p.dashboardUrl } } }],
      },
    },
  ];
  return {
    cardsV2: [{
      cardId: `rupert-meeting-${p.meetingId}`,
      card: {
        header: {
          title:    '📅 Meeting Request',
          subtitle: `${p.fromName} wants to schedule`,
          imageUrl: 'https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/event/default/48px.svg',
          imageType: 'CIRCLE',
        },
        sections: [{ widgets }],
      },
    }],
  };
}

function buildMeetingConflictCard(p: MeetingConflictPayload): object {
  const altText = p.alternativeSlots.length
    ? p.alternativeSlots.map((s, i) => `${i + 1}. ${s.label}`).join('\n')
    : 'No open slots in the next 2 weeks.';
  const widgets: object[] = [
    { decoratedText: { topLabel: 'From',       text: `${p.fromName} (${p.fromEmail})` } },
    { decoratedText: { topLabel: 'Subject',    text: p.subject } },
    { decoratedText: { topLabel: 'They want',  text: `${p.durationMinutes}-min · ${p.dateConstraints}`, wrapText: true } },
    {
      decoratedText: {
        topLabel: '⚠️ No availability in requested window',
        text: `Your calendar has no open ${p.durationMinutes}-min slots matching "${p.dateConstraints}".`,
        wrapText: true,
      },
    },
    {
      decoratedText: {
        topLabel: 'Next available slots',
        text: altText,
        wrapText: true,
      },
    },
    {
      decoratedText: {
        text: 'Reply "book [slot #]" to propose an alternative, or let me know how to respond.',
        wrapText: true,
      },
    },
    {
      buttonList: {
        buttons: [{ text: 'Open Rupert', onClick: { openLink: { url: p.dashboardUrl } } }],
      },
    },
  ];
  return {
    cardsV2: [{
      cardId: `rupert-meeting-conflict-${p.meetingId}`,
      card: {
        header: {
          title:    '⚠️ Meeting Conflict',
          subtitle: `No slots matching "${p.dateConstraints}"`,
          imageUrl: 'https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/event_busy/default/48px.svg',
          imageType: 'CIRCLE',
        },
        sections: [{ widgets }],
      },
    }],
  };
}

function isValidWebhook(url: string | undefined): url is string {
  return typeof url === 'string' && url.startsWith('https://chat.googleapis.com/');
}

async function postToWebhook(url: string, body: object): Promise<boolean> {
  try {
    const res = await fetch(url, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      logger.warn('Google Chat webhook returned non-OK', { status: res.status, body: text.slice(0, 200) });
    }
    return res.ok;
  } catch (err) {
    logger.error('Failed to post to Google Chat webhook', { err });
    return false;
  }
}
