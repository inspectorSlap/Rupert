import crypto from 'crypto';
import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { getConfig } from '../firestore/config';
import { classifySms, SMS_LISTS, SmsListKey } from './classifier';
import { sendProactiveChatMessage } from '../gchat/proactive';
import { op } from '../profile/settings';
import { meetingService } from '../conference/services';

export interface SmsPayload {
  sender:    string;
  body:      string;
  timestamp: string;
}

export interface SmsSenderDoc {
  phone:       string;
  name:        string;
  isAdmin:     boolean;
  enabled:     boolean;
}

function verifyHmacSignature(
  secret:    string,
  timestamp: string | undefined,
  rawBody:   string,
  signature: string | undefined,
): boolean {
  if (!timestamp || !signature) return false;

  const tsSeconds = parseInt(timestamp, 10);
  if (isNaN(tsSeconds) || Math.abs(Date.now() / 1000 - tsSeconds) > 300) {
    logger.warn('SMS webhook: timestamp out of window', { tsSeconds });
    return false;
  }

  const payload  = `${timestamp}.${rawBody}`;
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(payload).digest('hex');

  try {
    return crypto.timingSafeEqual(
      Buffer.from(signature.padEnd(expected.length)),
      Buffer.from(expected),
    ) && signature.length === expected.length;
  } catch {
    return false;
  }
}

async function getSmsSender(identifier: string): Promise<(SmsSenderDoc & { id: string }) | null> {
  const normalized = identifier.replace(/[\s\-().]/g, '');
  const byPhone = await db.collection('smsSenders')
    .where('phone', '==', normalized)
    .where('enabled', '==', true)
    .limit(1)
    .get();
  if (!byPhone.empty) {
    const doc = byPhone.docs[0];
    return { id: doc.id, ...(doc.data() as SmsSenderDoc) };
  }

  const byName = await db.collection('smsSenders')
    .where('name', '==', identifier.trim())
    .where('enabled', '==', true)
    .limit(1)
    .get();
  if (!byName.empty) {
    const doc = byName.docs[0];
    return { id: doc.id, ...(doc.data() as SmsSenderDoc) };
  }

  return null;
}

interface PendingSmsBatch {
  senderId:   string;
  messages:   string[];
  firstTs:    number;
  lastTs:     number;
  batchId:    string;
}

async function getOrCreateBatch(
  senderId: string,
  body: string,
  tsMs: number,
  windowMinutes: number,
): Promise<{ batch: PendingSmsBatch; isFirst: boolean }> {
  const windowMs = windowMinutes * 60 * 1000;
  const cutoff   = admin.firestore.Timestamp.fromMillis(tsMs - windowMs);

  const snap = await db.collection('smsBatches')
    .where('senderId', '==', senderId)
    .where('status', '==', 'pending')
    .where('lastUpdated', '>=', cutoff)
    .orderBy('lastUpdated', 'desc')
    .limit(1)
    .get();

  if (!snap.empty) {
    const existing = snap.docs[0];
    const data     = existing.data() as PendingSmsBatch & { status: string };
    const updated: Partial<PendingSmsBatch> = {
      messages: [...data.messages, body],
      lastTs:   tsMs,
    };
    await existing.ref.update({ ...updated, lastUpdated: admin.firestore.Timestamp.fromMillis(tsMs) });
    return { batch: { ...data, ...updated }, isFirst: false };
  }

  const batchId  = db.collection('smsBatches').doc().id;
  const newBatch = {
    batchId,
    senderId,
    messages: [body],
    firstTs:  tsMs,
    lastTs:   tsMs,
    status:   'pending',
    lastUpdated: admin.firestore.Timestamp.fromMillis(tsMs),
  };
  await db.collection('smsBatches').doc(batchId).set(newBatch);
  return { batch: { batchId, senderId, messages: [body], firstTs: tsMs, lastTs: tsMs }, isFirst: true };
}

async function closeBatch(batchId: string): Promise<void> {
  await db.collection('smsBatches').doc(batchId).update({ status: 'processed' });
}

async function createSmsTask(
  list:        Exclude<SmsListKey, 'zoom_link' | 'calendar' | 'ignore'>,
  title:       string,
  description: string,
  priority:    1 | 2 | 3 | 4,
  senderName:  string,
  rawMessages: string[],
): Promise<{ taskId: string; taskUrl: string }> {
  const token = process.env.CLICKUP_API_TOKEN;
  if (!token) throw new Error('Missing CLICKUP_API_TOKEN');

  const { listId } = SMS_LISTS[list];
  const fullDescription = [
    description,
    '',
    '---',
    `**Via SMS from:** ${senderName}`,
    `**Raw message(s):**`,
    ...rawMessages.map(m => `> ${m}`),
  ].join('\n');

  const res = await fetch(`https://api.clickup.com/api/v2/list/${listId}/task`, {
    method:  'POST',
    headers: { Authorization: token, 'Content-Type': 'application/json' },
    body:    JSON.stringify({ name: title, description: fullDescription, priority }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`ClickUp SMS task creation failed ${res.status}: ${text.slice(0, 200)}`);
  }

  const data = await res.json() as any;
  return { taskId: data.id, taskUrl: data.url };
}

export async function handleSmsWebhook(
  body:      SmsPayload,
  rawBody:   string,
  timestamp: string | undefined,
  signature: string | undefined,
): Promise<{ status: 'ok' | 'ignored' | 'error'; reason?: string }> {
  const secret = process.env.SMS_WEBHOOK_SECRET;
  if (!secret || !verifyHmacSignature(secret, timestamp, rawBody, signature)) {
    logger.warn('SMS webhook: invalid or missing HMAC signature', { sender: body.sender });
    return { status: 'error', reason: 'unauthorized' };
  }

  if (!body.sender || !body.body?.trim()) {
    return { status: 'ignored', reason: 'empty message' };
  }

  const sender = await getSmsSender(body.sender);
  if (!sender) {
    logger.info('SMS webhook: unknown sender — ignoring', { phone: body.sender });
    return { status: 'ignored', reason: 'unknown sender' };
  }

  logger.info('SMS webhook received', { sender: sender.name, bodyPreview: body.body.slice(0, 50) });

  const cfg  = await getConfig();
  const tsMs = body.timestamp ? parseInt(body.timestamp) * 1000 : Date.now();

  const { batch, isFirst } = await getOrCreateBatch(sender.id, body.body.trim(), tsMs, cfg.smsBatchWindowMinutes);

  if (!isFirst) {
    logger.info('SMS appended to existing batch', { batchId: batch.batchId, messageCount: batch.messages.length });
    return { status: 'ok' };
  }

  let classification;
  try {
    classification = await classifySms(sender.name, batch.messages);
  } catch (err: any) {
    logger.error('SMS classification failed', { err: err.message });
    await sendProactiveChatMessage(`⚠️ SMS from ${sender.name} could not be classified: "${body.body.slice(0, 100)}"\nReason: ${String(err?.message ?? err).slice(0, 200)}`);
    return { status: 'error', reason: 'classification failed' };
  }

  if (classification.list === 'zoom_link') {
    logger.info('SMS zoom_link — forwarding personal room URL', { sender: sender.name });
    await sendProactiveChatMessage(
      `📱 ${sender.name} is asking for your ${meetingService.label} link:\n"${batch.messages.join(' ')}"\n\n🔗 ${cfg.zoomPersonalRoomUrl}`
    );
    await closeBatch(batch.batchId);
    return { status: 'ok' };
  }

  if (classification.list === 'calendar') {
    logger.info(`SMS calendar request — notifying ${op.name} via GChat`, { sender: sender.name });
    await sendProactiveChatMessage(
      `📅 ${sender.name} is requesting a meeting via SMS:\n"${batch.messages.join(' ')}"\n\n` +
      `${classification.description ? classification.description + '\n\n' : ''}` +
      `Reply here to book it (e.g. "schedule me a call with ${sender.name} Thursday at 2pm").`
    );
    await closeBatch(batch.batchId);
    return { status: 'ok' };
  }

  if (classification.list === 'ignore') {
    logger.info('SMS classified as ignore', { sender: sender.name });
    await closeBatch(batch.batchId);
    return { status: 'ignored', reason: 'classified as ignore' };
  }

  const confidenceScore = ({ high: 1.0, medium: 0.7, low: 0.4 } as const)[classification.confidence];
  if (confidenceScore < cfg.smsConfidenceThreshold) {
    await sendProactiveChatMessage(
      `❓ SMS from ${sender.name} — low confidence classification:\n` +
      `"${body.body}"\n\n` +
      `Rupert thinks: ${classification.list} — "${classification.title}"\n` +
      `Reasoning: ${classification.reasoning}\n\n` +
      `Reply "confirm sms" to file it, or tell me where to route it.`
    );
    await closeBatch(batch.batchId);
    return { status: 'ok' };
  }

  const listMeta = SMS_LISTS[classification.list as Exclude<SmsListKey, 'zoom_link' | 'calendar' | 'ignore'>];
  let taskId: string, taskUrl: string;
  try {
    ({ taskId, taskUrl } = await createSmsTask(
      classification.list as Exclude<SmsListKey, 'zoom_link' | 'calendar' | 'ignore'>,
      classification.title,
      classification.description,
      classification.priority,
      sender.name,
      batch.messages,
    ));
  } catch (err: any) {
    logger.error('SMS task creation failed', { err: err.message, list: classification.list });
    await sendProactiveChatMessage(`⚠️ Couldn't create ClickUp task for SMS from ${sender.name}: ${err.message}`);
    return { status: 'error', reason: err.message };
  }

  const priorityLabel = ['', '🔴 Urgent', '🟠 High', '🟡 Normal', '🟢 Low'][classification.priority];
  await sendProactiveChatMessage(
    `📱 SMS → ClickUp | ${sender.name}\n` +
    `List: ${listMeta.displayName} | ${priorityLabel}\n` +
    `Task: "${classification.title}"\n` +
    `${taskUrl}`
  );

  await closeBatch(batch.batchId);
  logger.info('SMS task created', { taskId, taskUrl, list: classification.list, sender: sender.name });

  return { status: 'ok' };
}
