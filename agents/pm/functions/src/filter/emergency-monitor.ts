import { z }                          from 'zod';
import * as logger                    from 'firebase-functions/logger';
import { ParsedEmail }                from '../gmail/reader';
import { swarmLLM, anthropicModelToCanonical } from '../platform/swarm-llm';
import { parseJsonFromClaude }        from '../utils/parse-json';
import { getConfig }                  from '../firestore/config';
import { createHash }                 from 'crypto';
import { moveToFolder, applyFilterLabel } from '../gmail/labeler';
import { sendProactiveChatMessage }   from '../gchat/proactive';
import { GMAIL_LABELS }               from '../config';
import { op, org, ex } from '../profile/settings';

const EmergencySchema = z.object({
  isEmergency: z.boolean(),
  category:    z.enum([
    'outage',
    'billing',
    'security',
    'certificate',
    'account',
    'data',
    'other_critical',
    'routine',
  ]),
  reasoning:   z.string(),
});

type EmergencyResult = z.infer<typeof EmergencySchema>;

async function _classifyForEmergency(
  email: ParsedEmail,
  substrateFacts: Record<string, string> = {},
): Promise<EmergencyResult> {
  const bodyPreview = (email.body || email.snippet).slice(0, 800);

  const system =
    `You are Rupert, an AI agent for ${op.fullName} at ${org.name}.

This email is either from a monitored system/infrastructure account OR addressed to ${op.name}'s team (e.g. ${ex.teamAlias}) or a colleague rather than to ${op.name} directly — the kind of mail ${op.his} team handles. Decide whether it is routine team business ${op.name} can safely skip (it will be deferred, not lost), or GLARINGLY BAD enough that ${op.he} ${op.verb('needs', 'need')} to know right now.

EMERGENCY — ${op.name} needs to know now:
  • Server/service outage or downtime; data loss, backup failure, database/integrity error
  • Security alert, breach, suspicious login, unauthorized access
  • App or service REMOVED, rejected, taken down, or about to be (e.g. "your app will be removed")
  • Account terminated, suspended, or locked (not a routine warning)
  • Payment FAILED / declined / past-due, or service about to be suspended for non-payment
  • SSL/TLS or domain certificate expired or expiring < 14 days
  • A genuine, specific crisis explicitly requiring urgent human action

ROUTINE — defer, no alert (the team handles it):
  • Developer / App-Store-Connect build notifications — a build upload had issues, a delivery warning, a submission "needs attention". A build or upload having problems is normal dev work, NOT an emergency.
  • Ordinary or recurring vendor invoices, receipts, and billing statements. A normal invoice is routine — only a payment FAILURE / overdue / suspension notice is an emergency.
  • Daily/weekly digests, status summaries, informational notices, changelogs, release notes
  • Certificates expiring in > 30 days; health checks showing green

IMPORTANT: vendor and system mail routinely auto-labels routine items "Action needed" / "Action required" / "Urgent" (a build warning, an invoice due). That phrasing ALONE is not an emergency — judge by whether it is a genuine crisis (removal, outage, breach, payment failure, account loss), not by the label.

Return only JSON — no prose, no markdown:
{ "isEmergency": true|false, "category": "outage"|"billing"|"security"|"certificate"|"account"|"data"|"other_critical"|"routine", "reasoning": "one sentence" }`;

  const user =
    `Subject: ${email.subject}\n` +
    `From: ${email.from}\n` +
    `Body (first 800 chars): ${bodyPreview}`;

  try {
    const model = 'claude-haiku-5-5';
    const cfg = await getConfig();
    const monitoredAddresses = (cfg.emergencyMonitoringAddresses ?? [])
      .map(a => a.toLowerCase().trim())
      .sort();
    const response = await swarmLLM({
      intent:    'emergency-monitor',
      surfaceId: 'pm.emergency-monitor-v1',
      system,
      user,
      model:     anthropicModelToCanonical(model),
      maxTokens: 256,
      substrate: {
        'classification_model_anthropic': model,
        'sender_domain':                  email.from.split('@')[1] ?? 'unknown',
        'prompt_versions.emergency_monitor':          createHash('sha1').update(system + user).digest('hex'),
        'firestore_versions.emergency_monitor_addresses': createHash('sha1').update(monitoredAddresses.join('\n')).digest('hex'),
        ...substrateFacts,
      },
    });

    const raw = response.content[0];
    if (!raw || raw.type !== 'text' || !('text' in raw)) {
      logger.warn('Emergency classification: reply had no text', { stop: response.stop_reason, blocks: response.content.length });
      return { isEmergency: true, category: 'other_critical', reasoning: 'Classification returned nothing usable — defaulting to alert' };
    }

    const result = EmergencySchema.safeParse(parseJsonFromClaude(raw.text));
    if (!result.success) {
      logger.warn('Emergency classification Zod validation failed', { error: result.error.flatten() });
      return { isEmergency: true, category: 'other_critical', reasoning: 'Classification parse failed — defaulting to alert' };
    }

    return result.data;
  } catch (err: any) {
    logger.warn('_classifyForEmergency: Claude call failed', { err: err?.message });
    return { isEmergency: true, category: 'other_critical', reasoning: `Classification error: ${err?.message}` };
  }
}

const CATEGORY_EMOJI: Record<string, string> = {
  outage:         '🔴',
  billing:        '💳',
  security:       '🔒',
  certificate:    '🔐',
  account:        '⛔',
  data:           '🗄️',
  other_critical: '⚠️',
  routine:        '📋',
};

export async function processEmergencyMonitoring(
  email: ParsedEmail,
  substrateFacts: Record<string, string> = {},
): Promise<void> {
  const result = await _classifyForEmergency(email, substrateFacts);

  logger.info('Emergency monitoring classification', {
    messageId:   email.messageId,
    fromEmail:   email.fromEmail,
    subject:     email.subject,
    isEmergency: result.isEmergency,
    category:    result.category,
    reasoning:   result.reasoning,
  });

  if (result.isEmergency) {
    await applyFilterLabel(email.messageId, GMAIL_LABELS.monitor);

    const emoji = CATEGORY_EMOJI[result.category] ?? '⚠️';
    sendProactiveChatMessage(
      `${emoji} System alert from ${email.fromEmail}\n` +
      `Subject: "${email.subject}"\n` +
      `${result.reasoning}\n` +
      `It's in your inbox — reply here if you'd like me to help investigate.`
    ).catch((err: any) => logger.warn('Emergency monitoring: GChat alert failed', { err: err?.message }));

    logger.info('Emergency monitoring: critical email flagged + alerted', {
      messageId: email.messageId,
      category:  result.category,
    });
  } else {
    await moveToFolder(email.messageId, GMAIL_LABELS.spamMonitored);
    logger.info('Emergency monitoring: routine notification archived', {
      messageId: email.messageId,
    });
  }
}
