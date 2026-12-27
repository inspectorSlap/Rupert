import { z }                      from 'zod';
import { createHash }             from 'crypto';
import * as logger                from 'firebase-functions/logger';
import { ParsedEmail }            from '../gmail/reader';
import { swarmLLM, anthropicModelToCanonical } from '../platform/swarm-llm';
import { parseJsonFromClaude }    from '../utils/parse-json';
import { moveToFolder, applyFilterLabel } from '../gmail/labeler';
import { GMAIL_USER, GMAIL_LABELS }       from '../config';
import { getSenderMap }           from '../firestore/db';
import { sendSystemAlert }        from '../gchat/notify';
import { strictTool } from '../platform/strict-tools';
import { op, org } from '../profile/settings';

const FREE_EMAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
  'yahoo.com', 'ymail.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com',
  'proton.me', 'protonmail.com', 'pm.me', 'gmx.com', 'zoho.com',
]);
const EXEMPT_LOCAL_PART = org.exemptLocalPart ? new RegExp(org.exemptLocalPart, 'i') : null;

export async function getSpamAllowlistEntries(): Promise<string[]> {
  const senderMap = await getSenderMap();
  const entries = new Set<string>([`@${org.domain}`]);
  for (const email of Object.keys(senderMap)) {
    const lower  = email.toLowerCase();
    const domain = lower.split('@')[1];
    if (!domain) continue;
    if (FREE_EMAIL_DOMAINS.has(domain)) entries.add(lower);
    else                                entries.add('@' + domain);
  }
  return [...entries];
}

export function isSpamExempt(fromEmail: string, allowlist: string[]): boolean {
  const local = (fromEmail.toLowerCase().split('@')[0] ?? '');
  if (EXEMPT_LOCAL_PART?.test(local)) return true;
  return isWhitelisted(fromEmail, allowlist);
}

function _spamFilterVersionSubstrate(system: string, user: string, whitelist: string[]): Record<string, string> {
  return {
    'prompt_versions.spam_filter':      createHash('sha1').update(system + user).digest('hex'),
    'firestore_versions.spam_whitelist': createHash('sha1').update([...whitelist].sort().join('\n')).digest('hex'),
  };
}

const SpamSchema = z.object({
  category:  z.enum(['spam', 'promotional', 'sales', 'legitimate', 'unsure']),
  reasoning: z.string(),
});

const BusinessSchema = z.object({
  isBusinessRelated: z.boolean(),
  reasoning:         z.string(),
});

export type SpamCategory = z.infer<typeof SpamSchema>['category'];

export const REPORT_SPAM_CLASSIFICATION = strictTool({
  name: 'report_spam_classification',
  description: 'Report the spam classification of the email.',
  input_schema: {
    type: 'object' as const,
    properties: {
      category:  { type: 'string', enum: ['spam', 'promotional', 'sales', 'legitimate', 'unsure'] },
      reasoning: { type: 'string', description: 'one sentence' },
    },
    required: ['category', 'reasoning'],
  },
});

export const REPORT_EMPLOYEE_CLASSIFICATION = strictTool({
  name: 'report_employee_classification',
  description: 'Report whether the former-employee email is business-related.',
  input_schema: {
    type: 'object' as const,
    properties: {
      isBusinessRelated: { type: 'boolean' },
      reasoning:         { type: 'string', description: 'one sentence' },
    },
    required: ['isBusinessRelated', 'reasoning'],
  },
});

export function _forcedToolInput(content: unknown, toolName: string): any | null {
  if (!Array.isArray(content)) return null;
  const tu = content.find(b => b?.type === 'tool_use' && b?.name === toolName);
  return tu?.input ?? null;
}

export function buildSpamClassifyUserInput(email: ParsedEmail): string {
  const bodyPreview = (email.body || email.snippet).slice(0, 600);
  const ccLine = email.ccEmails.length ? `Cc: ${email.ccEmails.join(', ')}\n` : '';
  return (
    `Subject: ${email.subject}\n` +
    `From: ${email.from}\n` +
    `To: ${email.toEmails.join(', ')}\n` +
    ccLine +
    `Body (first 600 chars): ${bodyPreview}`
  );
}

export async function classifyEmailForSpam(
  email: ParsedEmail,
  whitelist: string[] = [],
): Promise<{ category: SpamCategory; reasoning: string }> {
  const prompt =
    `You are Rupert, an AI agent managing the inbox of ${op.fullName}, ${op.title} of ${org.name}, ${org.filterDescription}.

Classify incoming email into one of these categories:
- spam: unsolicited bulk email, phishing, obvious junk
- promotional: newsletters, marketing emails, deal alerts, automated service digests ${op.name} did not explicitly request
- sales: cold outreach trying to sell a product, service, SaaS, or partnership to ${org.name}
- legitimate: warrants ${op.name}'s attention — known contact, client, vendor, important platform notification, personal correspondence
- unsure: genuinely ambiguous — when in doubt, use this

Report your decision by calling the report_spam_classification tool. Do not write any prose.`;

  const user = buildSpamClassifyUserInput(email);

  try {
    const model = 'claude-haiku-5-5';
    const response = await swarmLLM({
      intent:    'spam-filter',
      surfaceId: 'pm.spam-filter-v1',
      system:    prompt,
      user,
      tools:      [REPORT_SPAM_CLASSIFICATION as any],
      toolChoice: { type: 'tool', name: 'report_spam_classification' } as any,
      model:     anthropicModelToCanonical(model),
      maxTokens: 256,
      substrate: {
        'classification_model_anthropic': model,
        'spam.kind':                      'inbound-triage',
        'recipient_count':                String(email.toEmails.length),
        ..._spamFilterVersionSubstrate(prompt, user, whitelist),
      },
    });

    let candidate = _forcedToolInput(response.content, 'report_spam_classification');
    if (!candidate) {
      const raw = (response.content as any[])?.[0];
      if (raw?.type === 'text' && 'text' in raw) candidate = parseJsonFromClaude(raw.text);
    }
    const result = SpamSchema.safeParse(candidate);
    if (!result.success) {
      logger.warn('Spam classification validation failed', { error: result.error.flatten() });
      return { category: 'unsure', reasoning: 'Validation failed — treating as unsure' };
    }
    return result.data;
  } catch (err: any) {
    logger.warn('classifyEmailForSpam: Claude call failed', { err: err?.message });
    return { category: 'unsure', reasoning: `Error: ${err?.message}` };
  }
}

export async function classifyEmployeeEmail(
  email: ParsedEmail,
  whitelist: string[] = [],
): Promise<{ isBusinessRelated: boolean; reasoning: string; failed?: boolean }> {
  const bodyPreview = (email.body || email.snippet).slice(0, 600);

  const system =
    `You are Rupert, an AI agent for ${op.fullName}, ${op.title} of ${org.name} (${org.filterDescriptionShort}).

This email is from a former ${org.name} employee. Determine if it is business-related.

Business-related: involves ${org.name} clients, projects, contracts, business operations, or professional matters.
NOT business-related: personal correspondence, spam, newsletters, job search emails, unrelated to ${org.name}.

Report your decision by calling the report_employee_classification tool. Do not write any prose.`;

  const user =
    `Subject: ${email.subject}\n` +
    `From: ${email.from}\n` +
    `Body (first 600 chars): ${bodyPreview}`;

  try {
    const model = 'claude-haiku-5-5';
    const response = await swarmLLM({
      intent:    'spam-filter',
      surfaceId: 'pm.spam-filter-v1',
      system,
      user,
      tools:      [REPORT_EMPLOYEE_CLASSIFICATION as any],
      toolChoice: { type: 'tool', name: 'report_employee_classification' } as any,
      model:     anthropicModelToCanonical(model),
      maxTokens: 256,
      substrate: {
        'classification_model_anthropic': model,
        'spam.kind':                      'employee-triage',
        ..._spamFilterVersionSubstrate(system, user, whitelist),
      },
    });

    let candidate = _forcedToolInput(response.content, 'report_employee_classification');
    if (!candidate) {
      const raw = (response.content as any[])?.[0];
      if (raw?.type === 'text' && 'text' in raw) candidate = parseJsonFromClaude(raw.text);
    }
    const result = BusinessSchema.safeParse(candidate);
    if (!result.success) {
      logger.warn('Employee email classification validation failed', { error: result.error.flatten() });
      return { isBusinessRelated: false, reasoning: 'Validation failed', failed: true };
    }
    return result.data;
  } catch (err: any) {
    logger.warn('classifyEmployeeEmail: Claude call failed', { err: err?.message });
    return { isBusinessRelated: false, reasoning: `Error: ${err?.message}`, failed: true };
  }
}

export async function processEmployeeMonitoring(email: ParsedEmail): Promise<void> {
  const { isBusinessRelated, reasoning, failed } = await classifyEmployeeEmail(email);

  if (failed) {
    logger.warn('Employee monitoring: no verdict — leaving in inbox', { messageId: email.messageId, fromEmail: email.fromEmail, reasoning });
    await sendSystemAlert('Employee email not triaged', `${email.fromEmail}: "${email.subject}" stayed in your inbox because triage failed (${reasoning}).`, 'warning');
    return;
  }

  logger.info('Employee monitoring classification', {
    messageId:         email.messageId,
    fromEmail:         email.fromEmail,
    subject:           email.subject,
    isBusinessRelated,
    reasoning,
  });

  if (isBusinessRelated) {
    const operatorIsCCd = email.ccEmails.includes(GMAIL_USER) || email.toEmails.includes(GMAIL_USER);

    if (!operatorIsCCd) {
      logger.info(`Employee monitoring: business email (${op.name} not CC'd) — archiving with Employee label`, {
        messageId: email.messageId,
        fromEmail: email.fromEmail,
      });
      await Promise.all([
        moveToFolder(email.messageId, email.fromEmail),
        applyFilterLabel(email.messageId, GMAIL_LABELS.employee),
      ]);
      return;
    }

    logger.info(`Employee monitoring: business email with ${op.name} CC'd — archiving`, {
      messageId: email.messageId,
      fromEmail: email.fromEmail,
    });
  } else {
    logger.info('Employee monitoring: personal/spam email — archiving', {
      messageId: email.messageId,
      fromEmail: email.fromEmail,
    });
  }

  await moveToFolder(email.messageId, email.fromEmail);
}

export async function captureInboundEmployeeEmail(email: ParsedEmail, employeeAddress: string): Promise<void> {
  logger.info('Employee monitoring: inbound mail for ex-employee — capturing to their folder', {
    messageId: email.messageId,
    fromEmail: email.fromEmail,
    employee:  employeeAddress,
  });
  await Promise.all([
    moveToFolder(email.messageId, employeeAddress),
    applyFilterLabel(email.messageId, GMAIL_LABELS.employee),
  ]);
}

export function isWhitelisted(fromEmail: string, whitelist: string[]): boolean {
  const lower  = fromEmail.toLowerCase();
  const domain = lower.split('@')[1] ?? '';

  return whitelist.some(entry => {
    const e = entry.toLowerCase().trim();
    if (!e) return false;
    if (e.startsWith('@')) return domain === e.slice(1);
    if (e.includes('@'))   return lower  === e;
    return domain === e;
  });
}

export async function processSpamFilter(email: ParsedEmail, whitelist: string[] = []): Promise<void> {
  const allowlist = [...whitelist, ...await getSpamAllowlistEntries()];
  if (isSpamExempt(email.fromEmail, allowlist)) {
    logger.info('Spam filter: exempt sender (client/internal/known) — skipping', {
      messageId: email.messageId,
      fromEmail: email.fromEmail,
    });
    return;
  }

  const { category, reasoning } = await classifyEmailForSpam(email, allowlist);

  logger.info('Spam filter classification', {
    messageId: email.messageId,
    fromEmail: email.fromEmail,
    subject:   email.subject,
    category,
    reasoning,
  });

  if (category === 'spam' || category === 'promotional' || category === 'sales') {
    await moveToFolder(email.messageId, GMAIL_LABELS.spamMonitored);
    logger.info(`Spam filter: moved to ${GMAIL_LABELS.spamMonitored}`, {
      messageId: email.messageId,
      category,
    });
  }
}
