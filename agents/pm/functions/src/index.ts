import './source-maps';
import './function-defaults';
import { coldMark, withColdTiming } from './platform/cold-start';
import type { CloudEvent } from 'firebase-functions/v2';
import type { MessagePublishedData } from 'firebase-functions/v2/pubsub';
import * as logger from 'firebase-functions/logger';
import { HttpsError, onCall, onDocumentCreated, onDocumentWritten, onMessagePublished, onRequest, onTaskDispatched } from './platform/functions';
import { jobFailed, scheduledJob } from './platform/jobs';

import { fetchNewMessagesFromHistory, fetchEmailByMessageId, fetchAllNewMessageIds } from './gmail/reader';
import { applyLabel, moveToFolder }    from './gmail/labeler';
import { setupGmailWatch, getLastHistoryId, advanceHistoryId, getLastSentHistoryId, advanceSentHistoryId } from './gmail/watch';
import { monitorGmailCredential } from './gmail/credential-health';
import { monitorGmailWatch } from './gmail/watch-health';
import { monitorPmHealth, checkPmHealth } from './platform/health';
import { fetchNewSentMessages } from './gmail/sent-processor';
import { settleBySentEmail } from './attention/settle';
import { routeSentEmail } from './gmail/sent-router';
import { classifyEmail, generateTaskForList, ClassificationResult } from './classifier/classify';
import { withContext } from './platform/context';
import { Background } from './platform/background';
import { probeAndRecoverSwarmChannel } from './platform/swarm-llm';
import { JUDGE_JOBS, JUDGE_TIMEOUT_S, sweepJudgeJobs } from './judges/queue';
import { dispatchJudgeJob } from './judges/worker';
import { buildClassificationPrompt } from './classifier/prompt';
import { createTask, editOrCreateTask } from './clickup/actions';
import { hasDirectReleaseTag } from './clickup/direct-release';
import { claimMessageProcessing, markAsProcessed, saveClassification, getDashboardData, updateClassificationWithTask, upsertSender, deleteSender, listSenders, SenderDoc, getSenderDoc,
         upsertBrand, deleteBrand, getBrandsList, BrandDoc,
         upsertClickUpList, deleteClickUpList, getClickUpListsList, getClickUpListsMap, ClickUpListDoc,
         createReminder, getPendingReminders, markReminderNotified, listUpcomingReminders, dismissReminder, ReminderDoc,
         getExistingTaskForThread, getThreadContextState, upsertThreadContextState,
         upsertKnownContact, deleteKnownContact, listKnownContacts, KnownContactDoc,
         getDigestForDate, acknowledgeDigest, getUnacknowledgedDigests,
         } from './firestore/db';
import { runHistoricalBatch }          from './batch/historical';
import { notifyEmailProcessed, sendReminderNotification } from './gchat/notify';
import { handleClickUpWebhook, registerWebhook, type ClickUpWebhookEvent } from './clickup/webhook';
import { forgetStatusMeanings, saveStatusMeanings, statusPage, StatusMeaningsRejected } from './clickup/statuses';
import { verifyClickUpWebhookKeyRing } from './clickup/webhook-keys';
import { syncAllClickUpTasks, catchUpOverAllLists }       from './clickup/sync';
import { catchUpByTaskIds }                               from './clickup/catchup';
import { meetingSecrets } from './conference/services';
import { pmAnalytics as reportReceiver } from './pm/receiver';
import { CHAT_DRAFTS, runChatDraft, type ChatDraft } from './gchat/draft-worker';
import { handleChatEvent, answerQuestion, bookMeetingSlotDirect } from './gchat/bot';
import { authorizeChatRequest, ChatAccessError } from './gchat/access';
import { handleMeetingRequest, handleOfferReply }        from './calendar/meeting';
import { runScheduledEmailSweep } from './gmail/scheduled-send';
import { runCompletionDraftSweep, runQueuedDraft } from './clickup/webhook';
import { newDraftJob } from './firestore/completion-draft-claims';
import { advanceBookingAfterWrite, recoverBookingOperations, resolveBookingReview as resolveBookingReviewOperation } from './calendar/booking-operations';
import { queueReceiptDraftOrAlert } from './gmail/receipt-draft-queue';
import { FORCE_GENERATION_PATTERN, getOrCreateTranscriptAnalysis } from './transcript/analysis-session';
import { ParsedEmail }                                   from './gmail/reader';
import { ListKey, DASHBOARD_URL, GMAIL_USER, GMAIL_LABELS } from './config';
import { detectNotForOperator } from './gmail/not-for-operator';
import { handleSmsWebhook }            from './sms/webhook';
import { getConfig, saveConfig, invalidateConfigCache, readClickUpWebhookSignatureEnforcement, DEFAULT_CONFIG } from './firestore/config';
import { ConfigValidationError, validateConfigPatch } from './firestore/config-validation';
import { updateSenderMeetingPreferences } from './firestore/db';
import { PreferenceStore, getSchedulePreferences } from './preferences/store';
import {
  UserSchedulePreferencesSchema,
  ClientMeetingPreferencesSchema,
}                                        from './preferences/schema';
import { extractText, analyzeTranscript, ListContext } from './transcript/processor';
import { buildAndPostWorkWeekUpdate } from './swarm/exchange-client';
import { emitAgentStatusSummary } from './exchange/emitter';
import { EXCHANGE_KEY, hasExchange } from './exchange/url';
import { readWorkDayReport, computeAndCacheWorkDay } from './swarm/work-day';
import { addDays, localDay } from './platform/local-time';
import { runAttentionScan, readAttentionReport } from './attention/registry';
import { db } from './firestore/admin';
import { handleSwarmWebhook } from './swarm/webhook';
import { processEmployeeMonitoring, processSpamFilter, getSpamAllowlistEntries, captureInboundEmployeeEmail } from './filter/spam-filter';
import { processEmergencyMonitoring } from './filter/emergency-monitor';
import { classifyFilterRoute, routingFacts, matchedMonitoredRecipient, type RouteContext } from './filter/route-decision';
import { sendProactiveChatMessage } from './gchat/proactive';
import { runProactiveEngine } from './proactive/engine';
import { runSpan } from './firestore/traces_v2';
import { resolveRunMode } from './platform/context';
import { requireOperator } from './platform/operator-auth';
import { authorizeOperatorHttp } from './platform/operator-http-auth';
import { verifyPromptRenderCaller } from './platform/prompt-render-auth';
import { getFunctions } from 'firebase-admin/functions';
import { startWisprConnect as beginWisprSignIn, completeWisprConnect, wisprConnectionStatus as readWisprConnection } from './wispr/auth';
import { queueUpcomingMeetings, syncCalendar, startCalendarWatch, renewCalendarWatch, verifyNotification, WATCH_DOC, type EnqueueCheck, type WatchState } from './meetings/calendar-watch';
import { runMeetingCheck, defaultCheckDeps, type CheckTask } from './meetings/check';
import { TRANSCRIPT_RUNS, processTranscriptRun, defaultRunDeps, openTranscriptRun as openRunForReview, listTranscriptRuns } from './meetings/runs';
import { settings, op, homeZone, zone } from './profile/settings';

async function _processNonClientFollowupsAsync(
  startHistoryId:      string,
  alreadyProcessedIds: Set<string>,
): Promise<void> {
  const allMessages = await fetchAllNewMessageIds(startHistoryId);

  for (const { messageId, threadId } of allMessages) {
    if (alreadyProcessedIds.has(messageId)) continue;

    const existingTask = await getExistingTaskForThread(threadId);
    if (!existingTask?.taskId) continue;

    const claimed = await claimMessageProcessing(messageId);
    if (!claimed) continue;

    try {
      const fullMsg = await fetchEmailByMessageId(messageId, true);
      if (!fullMsg) continue;

      if (fullMsg.fromEmail === GMAIL_USER) {
        logger.info('Skipping own-account reply in non-client followup handler', { messageId });
        continue;
      }

      const hasBody        = !!fullMsg.body?.trim();
      const hasAttachments = fullMsg.attachments.length > 0;
      if (!hasBody && !hasAttachments) {
        logger.info('Non-client follow-up has no body or attachments — skipping', { messageId });
        continue;
      }

      logger.info('Non-client follow-up detected on existing task thread', {
        messageId,
        threadId,
        from:   fullMsg.fromEmail,
        taskId: existingTask.taskId,
      });

      const replyBody = `Reply from ${fullMsg.from}:\n\n${fullMsg.body ?? ''}`.trim();

      const followupClassification = {
        action:         'edit' as const,
        label:          'edited' as const,
        list:           existingTask.list,
        task:           { title: '', description: replyBody, priority: 3 as const, tags: [] as string[] },
        taskId:         existingTask.taskId,
        confidence:     'high' as const,
        reasoning:      `Non-client reply from ${fullMsg.from} on existing task thread`,
        meetingRequest: null,
      };

      const annotatedMsg: ParsedEmail = {
        ...fullMsg,
        body: replyBody,
      };

      await editOrCreateTask(annotatedMsg, followupClassification);

      await markAsProcessed(messageId, {
        action: 'edit',
        label:  'edited',
        taskId: existingTask.taskId,
      });

      logger.info('Non-client follow-up added as ClickUp comment', {
        messageId,
        taskId:      existingTask.taskId,
        attachments: fullMsg.attachments.length,
      });
    } catch (err: any) {
      logger.warn('Failed to process non-client follow-up', { messageId, err: err?.message });
    }
  }
}

async function _processFilteredEmailsAsync(
  startHistoryId:      string,
  alreadyProcessedIds: Set<string>,
): Promise<void> {
  const cfg = await getConfig();
  if (!cfg.spamFilterEnabled && !cfg.employeeMonitoringEnabled && !cfg.emergencyMonitoringEnabled) return;

  const emergencySet = new Set(
    (cfg.emergencyMonitoringAddresses ?? []).map(e => e.toLowerCase().trim())
  );
  const monitoredSet = new Set(
    (cfg.monitoredEmployees ?? []).map(e => e.toLowerCase().trim())
  );

  const allowlist = [...(cfg.spamFilterWhitelist ?? []), ...await getSpamAllowlistEntries()];

  const routeCtx: RouteContext = {
    emergencyEnabled: !!cfg.emergencyMonitoringEnabled,
    employeeEnabled:  !!cfg.employeeMonitoringEnabled,
    spamEnabled:      !!cfg.spamFilterEnabled,
    emergencySet,
    monitoredSet,
    allowlist,
    operatorEmail:    GMAIL_USER,
    stagingInboxTags: new Set((cfg.stagingInboxTags ?? []).map(t => t.toLowerCase().trim()).filter(Boolean)),
  };

  const allMessages = await fetchAllNewMessageIds(startHistoryId);

  for (const { messageId } of allMessages) {
    if (alreadyProcessedIds.has(messageId)) continue;

    const claimed = await claimMessageProcessing(messageId);
    if (!claimed) continue;

    try {
      const email = await fetchEmailByMessageId(messageId, false);
      if (!email) continue;

      if (email.fromEmail === GMAIL_USER) continue;

      const route = classifyFilterRoute(email, routeCtx);

      switch (route) {
        case 'emergency-monitored':
          await processEmergencyMonitoring(email, { ...routingFacts(email, routeCtx), routing_decision: route });
          await markAsProcessed(messageId, { action: 'emergency-monitored', label: 'monitor', taskId: null });
          break;

        case 'employee-monitored':
          await processEmployeeMonitoring(email);
          await markAsProcessed(messageId, { action: 'employee-monitored', label: 'employee', taskId: null });
          break;

        case 'employee-inbound-capture':
          await captureInboundEmployeeEmail(email, matchedMonitoredRecipient(email, routeCtx.monitoredSet) ?? email.fromEmail);
          await markAsProcessed(messageId, { action: 'employee-inbound-captured', label: 'employee', taskId: null });
          break;

        case 'team-inbox':
          await markAsProcessed(messageId, { action: 'team-left-in-inbox', label: 'inbox', taskId: null });
          break;

        case 'deferred-team-alias':
          await processEmergencyMonitoring(email, { ...routingFacts(email, routeCtx), routing_decision: route });
          await markAsProcessed(messageId, { action: 'deferred-team-alias', label: 'monitor', taskId: null });
          break;

        case 'staging-inbox-monitored':
          await moveToFolder(email.messageId, GMAIL_LABELS.spamMonitored);
          logger.info('Staging inbox: routed test-traffic to Rupert-Monitored', {
            messageId, toEmails: email.toEmails, subject: email.subject,
          });
          await markAsProcessed(messageId, { action: 'staging-inbox-monitored', label: 'spamMonitored', taskId: null });
          break;

        case 'spam-filter':
          await processSpamFilter(email, cfg.spamFilterWhitelist ?? []);
          await markAsProcessed(messageId, { action: 'spam-filtered', label: 'spamMonitored', taskId: null });
          break;

        default:
          break;
      }
    } catch (err: any) {
      logger.warn('_processFilteredEmailsAsync: failed to process message', {
        messageId, err: err?.message,
      });
    }
  }
}

const REGION = 'us-central1';
const RUNTIME_OPTIONS = { region: REGION, memory: '512MiB' as const, timeoutSeconds: 120 };

const ALL_SECRETS = [
  process.env.RUPERT_PM_MODEL === 'direct' ? 'ANTHROPIC_API_KEY' : 'HOLONOGRAPH_AGENT_TOKEN',
  'GMAIL_CLIENT_ID',
  'GMAIL_CLIENT_SECRET',
  'GMAIL_REFRESH_TOKEN',
  'CLICKUP_API_TOKEN',
  ...settings.clients.lists.map(list => list.secret),
  'GCHAT_WEBHOOK_URL',
  ...meetingSecrets,
  ...EXCHANGE_KEY,
  'PANGRAM_API_KEY',
  'CLICKUP_WEBHOOK_SECRET',
  'WISPR_TOKEN_KEY',
];

const MEETING_CHECK_FN = 'wisprMeetingCheck';
const enqueueMeetingCheck: EnqueueCheck = async (key, endMs, attempt, runAtMs) => {
  const queue = getFunctions().taskQueue<CheckTask>(`locations/${REGION}/functions/${MEETING_CHECK_FN}`);
  try {
    await queue.enqueue({ key, endMs, attempt }, { scheduleTime: new Date(Math.max(runAtMs, Date.now())), id: `${key}-${endMs}-${attempt}` });
  } catch (err: any) {
    if (err?.code !== 'functions/task-already-exists') throw err;
  }
};
const notifyMeeting = async (text: string, opts?: { recordInHistory?: boolean }) => { await sendProactiveChatMessage(text, { recordInHistory: opts?.recordInHistory }); };

function _detectReactionNotification(email: ParsedEmail): string | null {
  const head = email.body.split('\n').map(l => l.trim()).filter(Boolean).slice(0, 4).join('\n');
  const REACTION_RE = /\breacted to your (?:message|email)\b|\bliked your (?:message|email)\b|\breacted with\b/i;
  if (REACTION_RE.test(head)) {
    return `Reaction notification (emoji/like on a prior message) — no actionable content. Filed for review without classification.`;
  }
  return null;
}

export const processGmailNotification = onMessagePublished(
  {
    topic:   process.env.PUBSUB_TOPIC_NAME ?? 'rupert-gmail-notifications',
    ...RUNTIME_OPTIONS,
    secrets: ALL_SECRETS,
  },
  withColdTiming('processGmailNotification', async (event: CloudEvent<MessagePublishedData>) => {
    const payload = JSON.parse(
      Buffer.from(event.data.message.data, 'base64').toString('utf-8')
    );

    const incomingHistoryId = String(payload.historyId);
    const lastHistoryId     = await getLastHistoryId();
    const background = new Background();
    coldMark('history id read');

    if (!lastHistoryId) {
      logger.warn('No stored historyId — run setupWatch first. Skipping.');
      await advanceHistoryId(incomingHistoryId);
      return;
    }

    logger.info('Processing Gmail notification', { incomingHistoryId, lastHistoryId });

    const emails = await fetchNewMessagesFromHistory(lastHistoryId);
    coldMark('gmail fetched');
    logger.info(`Found ${emails.length} new email(s) from known senders`);

    for (const email of emails) {
      const claimed = await claimMessageProcessing(email.messageId);
      if (!claimed) {
        logger.info(`Skipping already-claimed message ${email.messageId}`);
        continue;
      }

      await withContext(
        {
          runMode:       'production',
          correlationId: `gmail-${email.messageId}`,
          entryPoint:    'processGmailNotification',
          startedAt:     new Date().toISOString(),
        },
        async () => {
      let classification: ClassificationResult | null = null;

      try {
        const [existingThreadTask, threadContextState] = await Promise.all([
          getExistingTaskForThread(email.threadId),
          getThreadContextState(email.threadId),
        ]);
        const threadTaskStatus = threadContextState?.latestTaskStatus;
        if (existingThreadTask) {
          logger.info('Found existing task for thread — passing context to classifier', {
            threadId:         email.threadId,
            taskId:           existingThreadTask.taskId,
            threadTaskStatus: threadTaskStatus ?? 'unknown',
          });
        }

        const notIntendedForOperatorReason = detectNotForOperator(email.toEmails, email.body, GMAIL_USER);

        const reactionReason = _detectReactionNotification(email);

        if (reactionReason) {
          logger.info('Reaction notification — skipping classification, filing as monitor', {
            messageId: email.messageId,
            subject:   email.subject,
            reason:    reactionReason,
          });
          classification = {
            action:         'monitor',
            label:          'monitor',
            list:           null,
            task:           null,
            reasoning:      reactionReason,
            confidence:     'high',
            meetingRequest: null,
          };
        } else if (notIntendedForOperatorReason) {
          logger.info(`Email not intended for ${op.name} — converting to monitor`, {
            messageId: email.messageId,
            subject:   email.subject,
            reason:    notIntendedForOperatorReason,
          });
          classification = {
            action:         'monitor',
            label:          'monitor',
            list:           null,
            task:           null,
            reasoning:      notIntendedForOperatorReason,
            confidence:     'high',
            meetingRequest: null,
          };
        } else {
          classification = await classifyEmail(email, existingThreadTask, threadTaskStatus);
        }

        logger.info('Classifier result (pre-isolation)', {
          fromEmail:         email.fromEmail,
          senderBrand:       email.sender.brand,
          action:            classification.action,
          list:              classification.list,
          confidence:        classification.confidence,
          hasMeetingRequest: !!classification.meetingRequest,
        });

        if (classification.action !== 'monitor' && classification.list) {
          const senderDoc  = await getSenderDoc(email.fromEmail);

          logger.info('Brand isolation: evaluating routing', {
            fromEmail:   email.fromEmail,
            senderBrand: email.sender.brand,
            targetList:  classification.list,
            isAdmin:     !!senderDoc?.isAdmin,
          });

          if (senderDoc?.isAdmin) {
            logger.info('Brand isolation: admin bypass — routing unrestricted', {
              fromEmail:   email.fromEmail,
              senderBrand: email.sender.brand,
              targetList:  classification.list,
            });
          } else {
            const listsMap = await getClickUpListsMap();
            const listDoc  = listsMap[classification.list];

            const senderBrandLists = Object.values(listsMap).filter(l => l.brandId === email.sender.brand);
            if (senderBrandLists.length === 0) {
              logger.warn('Brand isolation: sender brand has no ClickUp lists configured — ticket cannot be routed. Add lists for this brand in the Rupert dashboard.', {
                fromEmail:   email.fromEmail,
                senderBrand: email.sender.brand,
                targetList:  classification.list,
              });
            }

            if (listDoc && listDoc.brandId !== email.sender.brand) {
              logger.warn('Brand isolation: cross-brand routing blocked', {
                fromEmail:   email.fromEmail,
                senderBrand: email.sender.brand,
                targetList:  classification.list,
                listBrand:   listDoc.brandId,
              });
              classification = {
                ...classification,
                action:    'monitor',
                label:     'monitor',
                list:      null,
                reasoning: `[BRAND ISOLATION] ${classification.reasoning}\n\nCross-brand routing blocked: ${email.sender.brand} sender auto-routed to ${listDoc.brandId} list "${classification.list}". Converted to monitor for manual review.`,
              };
            } else if (listDoc) {
              logger.info('Brand isolation: same-brand routing allowed', {
                fromEmail:   email.fromEmail,
                senderBrand: email.sender.brand,
                targetList:  classification.list,
                listBrand:   listDoc.brandId,
              });
            }
          }
        }

        let clickup = null;

        if (!classification.task || !classification.list) {
          logger.info('Email classified as no-action', {
            messageId:  email.messageId,
            action:     classification.action,
            hasTask:    !!classification.task,
            hasTaskId:  !!classification.taskId,
            hasList:    !!classification.list,
            reasoning:  classification.reasoning,
          });
        } else if (classification.action === 'create') {
          clickup = await createTask(email, classification);
        } else if (classification.action === 'edit') {
          clickup = await editOrCreateTask(email, classification);
        }

        await applyLabel(email.messageId, classification.label);

        await saveClassification(email, classification, clickup, false);

        if (classification.action === 'create' && clickup?.taskId) {
          background.add('upsertThreadContextState', upsertThreadContextState(email.threadId, {
            latestTaskId:     clickup.taskId,
            latestTaskStatus: 'open',
            latestTaskTitle:  classification.task?.title ?? null,
            latestTaskUrl:    clickup.taskUrl,
          }));
        }

        await markAsProcessed(email.messageId, {
          action: classification.action,
          label:  classification.label,
          taskId: clickup?.taskId ?? null,
        });

        if (classification.action === 'create' && clickup) {
          background.add('notifyEmailProcessed', notifyEmailProcessed({
            subject:     email.subject,
            from:        email.from,
            fromEmail:   email.fromEmail,
            action:      classification.action,
            taskUrl:     clickup.taskUrl,
            taskTitle:   classification.task?.title ?? null,
            dashboardUrl: DASHBOARD_URL,
          }));
        }

        const receiptCfg  = await getConfig();
        const isDirectReleaseCreate = hasDirectReleaseTag(classification.task?.tags);
        if (clickup && !classification.meetingRequest && receiptCfg.receiptAckEnabled && !isDirectReleaseCreate &&
            (classification.action === 'create' || classification.action === 'edit')) {
          await queueReceiptDraftOrAlert({
            messageId: email.messageId, taskName: classification.task?.title ?? email.subject,
            taskId: clickup.taskId, taskUrl: clickup.taskUrl, urgencyTier: classification.urgencyTier,
            suggestedMode: classification.suggested_mode,
          });
        } else if (clickup && isDirectReleaseCreate && (classification.action === 'create' || classification.action === 'edit')) {
          logger.info('Direct-release ticket — suppressing work-start receipt draft (direct-release drafts only on completion/deployed)', { taskId: clickup.taskId });
        }

        if (classification.meetingRequest) {
          await handleMeetingRequest(email, classification.meetingRequest, clickup?.taskUrl ?? null)
            .catch((err: any) => logger.warn('handleMeetingRequest failed', { err: err?.message }));
        } else {
          await handleOfferReply(email)
            .catch((err: any) => logger.error('A reply to offered times did not reach chat', { messageId: email.messageId, err: err?.message }));
        }

      } catch (err: any) {
        const errMsg: string = err?.message ?? String(err);
        logger.error(`Failed to process email ${email.messageId}`, { err });

        await applyLabel(email.messageId, 'monitor')
          .catch((e: any) => logger.warn('applyLabel (alert fallback) failed', { err: e?.message }));

        const errorRecord: ClassificationResult = classification
          ? {
              ...classification,
              action:        'monitor',
              label:         'monitor',
              reasoning:     `${classification.reasoning}\n\n⚠️ Task creation failed: ${errMsg}`,
              meetingRequest: classification.meetingRequest ?? null,
            }
          : {
              action:         'monitor',
              label:          'monitor',
              list:           null,
              task:           null,
              confidence:     'low',
              reasoning:      `Processing error: ${errMsg}`,
              meetingRequest: null,
            };

        await saveClassification(email, errorRecord, null, false)
          .catch((e: any) => logger.warn('Failed to save error classification', { err: e?.message }));

        await markAsProcessed(email.messageId, { action: 'monitor', label: 'monitor', taskId: null })
          .catch(() => {});
      }

        },
      );
    }

    const processedIds = new Set(emails.map(e => e.messageId));

    background.add('Non-client follow-up pass', _processNonClientFollowupsAsync(lastHistoryId, processedIds));

    background.add('Filtered email pass', _processFilteredEmailsAsync(lastHistoryId, processedIds));

    await advanceHistoryId(incomingHistoryId);

    background.add('SENT processing pass', getLastSentHistoryId()
      .then(sentHistoryId => {
        if (!sentHistoryId) return;
        return fetchNewSentMessages(sentHistoryId)
          .then(sentEmails => {
            if (!sentEmails.length) {
              return advanceSentHistoryId(incomingHistoryId);
            }
            logger.info(`SENT pass: processing ${sentEmails.length} outbound message(s)`);
            return Promise.all(sentEmails.flatMap(e => [routeSentEmail(e), settleBySentEmail(e)]))
              .then(() => advanceSentHistoryId(incomingHistoryId));
          });
      }));

    await background.drain();
  })
);

export const setupWatch = onRequest(
  { ...RUNTIME_OPTIONS, secrets: ALL_SECRETS },
  async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).send('POST only');
      return;
    }
    if (!await authorizeOperatorHttp(req, res)) return;
    try {
      const resetCursor = req.body?.resetCursor === true;
      await setupGmailWatch({ resetCursor });
      res.json({ ok: true, message: 'Gmail watch established', resetCursor });
    } catch (err: any) {
      logger.error('Failed to set up Gmail watch', { err });
      res.status(500).json({ ok: false, error: err.message });
    }
  }
);

export const gmailCredentialHealth = scheduledJob(
  'gmailCredentialHealth',
  { schedule: 'every 15 minutes', timeZone: homeZone, ...RUNTIME_OPTIONS, secrets: ALL_SECRETS },
  async () => {
    const r = await monitorGmailCredential();
    logger.info('gmailCredentialHealth', { ok: r.ok, error: r.error });
  }
);

export const gmailCredentialHealthNow = onRequest(
  { ...RUNTIME_OPTIONS, secrets: ALL_SECRETS },
  async (req, res) => {
    if (!await authorizeOperatorHttp(req, res)) return;
    const r = await monitorGmailCredential();
    res.status(r.ok ? 200 : 503).json(r);
  }
);

export const renewWatch = scheduledJob(
  'renewWatch',
  {
    schedule: 'every 24 hours',
    timeZone: homeZone,
    ...RUNTIME_OPTIONS,
    secrets: ALL_SECRETS,
  },
  async () => {
    logger.info('Renewing Gmail watch subscription');
    await setupGmailWatch();
    try {
      const cfg = await getConfig();
      if (cfg.meetingChecksEnabled) {
        const renewed = await renewCalendarWatch(enqueueMeetingCheck, cfg.meetingCheckDelaysMinutes[0] ?? 20);
        logger.info('Calendar watch renewal', { renewed });
        const upcoming = await queueUpcomingMeetings(enqueueMeetingCheck, cfg.meetingCheckDelaysMinutes[0] ?? 20);
        logger.info('Upcoming meetings queued for their follow-up', upcoming);
      }
    } catch (err: any) {
      jobFailed('calendar watch renewal', err);
      logger.error('Calendar watch renewal failed', { err: err?.message });
    }
  }
);

export const gmailWatchHealth = scheduledJob(
  'gmailWatchHealth',
  {
    schedule: 'every 30 minutes',
    timeZone: homeZone,
    ...RUNTIME_OPTIONS,
    secrets: ALL_SECRETS,
  },
  async () => {
    const d = await monitorGmailWatch();
    logger.info('gmailWatchHealth', { action: d.action, msToExpiry: d.msToExpiry });
  }
);

export const sendScheduledEmails = scheduledJob(
  'sendScheduledEmails',
  {
    schedule: 'every 5 minutes',
    timeZone: homeZone,
    ...RUNTIME_OPTIONS,
    secrets: ALL_SECRETS,
  },
  async () => { await runScheduledEmailSweep(); }
);

export const completionDraftWorker = onDocumentCreated(
  { document: 'operationClaims/{id}', ...RUNTIME_OPTIONS, timeoutSeconds: 300, secrets: ALL_SECRETS },
  async event => {
    const job = newDraftJob(event.data?.data());
    if (job && (await getConfig()).completionDraftRecoveryEnabled === true) await runQueuedDraft(job);
  },
);

export const recoverCompletionDrafts = scheduledJob(
  'recoverCompletionDrafts',
  { schedule: 'every 5 minutes', timeZone: homeZone, ...RUNTIME_OPTIONS, timeoutSeconds: 300, secrets: ALL_SECRETS },
  async () => { if ((await getConfig()).completionDraftRecoveryEnabled === true) await runCompletionDraftSweep(); }
);

export const bookingFollowUpWorker = onDocumentWritten(
  { document: 'bookingOperations/{id}', ...RUNTIME_OPTIONS, timeoutSeconds: 300, secrets: ALL_SECRETS, retry: true },
  async event => { await advanceBookingAfterWrite(event.params.id, event.data?.after.data()); },
);

export const chatDraftWorker = onDocumentCreated(
  { document: `${CHAT_DRAFTS}/{id}`, ...RUNTIME_OPTIONS, secrets: ALL_SECRETS },
  async event => { if (event.data) await runChatDraft(event.params.id, event.data.data() as ChatDraft); },
);

export const recoverCalendarBookings = scheduledJob(
  'recoverCalendarBookings',
  { schedule: '* * * * *', timeZone: homeZone, ...RUNTIME_OPTIONS, timeoutSeconds: 300, secrets: ALL_SECRETS },
  async () => { if ((await getConfig()).bookingRecoveryEnabled === true) await recoverBookingOperations(); }
);

export const manageDigest = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async (req) => {
    requireOperator(req);
    const { action, date } = req.data as { action: string; date?: string };

    const targetDate = date ?? localDay(new Date(), zone);

    if (action === 'get') {
      const digest = await getDigestForDate(targetDate);
      return { digest: digest ?? null };
    }

    if (action === 'acknowledge') {
      await acknowledgeDigest(targetDate);
      return { success: true };
    }

    throw new HttpsError('invalid-argument', `Unknown action: ${action}`);
  }
);

export const manageQualityFailure = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async (req) => {
    requireOperator(req);
    const { action, id } = req.data as { action: string; id?: string };

    if (action === 'list') {
      const snap = await db.collection('qualityFailures')
        .where('status', '==', 'open')
        .orderBy('detectedAt', 'desc')
        .limit(100)
        .get();
      const failures = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      return { failures };
    }

    if (action === 'dismiss') {
      if (!id) throw new HttpsError('invalid-argument', 'id is required for dismiss');
      await db.collection('qualityFailures').doc(id).update({
        status: 'dismissed',
      });
      return { success: true };
    }

    if (action === 'stats') {
      const { getClickUpListsMap } = await import('./firestore/db');
      const { getCorpusStats }     = await import('./hil/retriever');
      const listsMap  = await getClickUpListsMap();
      const brandIds  = [...new Set(Object.values(listsMap).map(l => l.brandId).filter(Boolean))];
      const stats     = await getCorpusStats(brandIds);
      return { stats };
    }

    throw new HttpsError('invalid-argument', `Unknown action: ${action}`);
  }
);

export const manageAttention = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async (req) => {
    requireOperator(req);
    const { action, id } = req.data as { action: string; id?: string };
    const { readOpenFindings, setFindingStatus, findingStats } = await import('./attention/schema');

    if (action === 'list') {
      const findings = await readOpenFindings();
      return { findings };
    }

    if (action === 'confirm' || action === 'dismiss' || action === 'promote') {
      if (!id) throw new HttpsError('invalid-argument', `id is required for ${action}`);
      const next = ({ confirm: 'confirmed', dismiss: 'dismissed', promote: 'promoted' } as const)[action];
      await setFindingStatus(id, next);
      return { success: true };
    }

    if (action === 'stats') {
      return { stats: await findingStats() };
    }

    throw new HttpsError('invalid-argument', `Unknown action: ${action}`);
  }
);

export const managePipeline = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async (req) => {
    requireOperator(req);
    const { action } = (req.data ?? {}) as { action?: string };
    if (action !== 'view') throw new HttpsError('invalid-argument', `Unknown action: ${action}`);
    const { loadPipelineView } = await import('./gmail/pipeline-view');
    return loadPipelineView();
  }
);

export const checkReminders = scheduledJob(
  'checkReminders',
  {
    schedule: 'every 5 minutes',
    timeZone: homeZone,
    ...RUNTIME_OPTIONS,
    secrets: ALL_SECRETS,
  },
  async () => {
    const pending = await getPendingReminders();
    if (!pending.length) return;

    logger.info(`checkReminders: ${pending.length} reminder(s) due`);
    for (const reminder of pending) {
      await sendReminderNotification(reminder.message);
      await markReminderNotified(reminder.id);
      logger.info('Reminder delivered', { id: reminder.id, message: reminder.message });
    }
  }
);

export const manageReminder = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async (req) => {
    requireOperator(req);
    const { action, reminder } = req.data as { action: string; reminder?: Partial<ReminderDoc> & { id?: string } };

    if (action === 'list') {
      const reminders = await listUpcomingReminders();
      return { reminders };
    }

    if (action === 'create') {
      if (!reminder?.message || !reminder?.dueAt) {
        throw new HttpsError('invalid-argument', 'Missing required fields: message, dueAt.');
      }
      const dueDate = new Date((reminder.dueAt as any)._seconds
        ? (reminder.dueAt as any)._seconds * 1000
        : reminder.dueAt as any);
      const id = await createReminder(reminder.message, dueDate, 'dashboard', reminder.alertId ?? null);
      return { success: true, id };
    }

    if (action === 'dismiss') {
      if (!reminder?.id) throw new HttpsError('invalid-argument', 'Missing reminder id.');
      await dismissReminder(reminder.id);
      return { success: true };
    }

    throw new HttpsError('invalid-argument', `Unknown action: ${action}`);
  }
);

export const sendSpamFolderReminder = scheduledJob(
  'sendSpamFolderReminder',
  {
    schedule: '0 9 * * 5',
    timeZone: homeZone,
    ...RUNTIME_OPTIONS,
    secrets: ALL_SECRETS,
  },
  async () => {
    const cfg = await getConfig();
    if (!cfg.spamFilterEnabled && !cfg.employeeMonitoringEnabled) {
      logger.info('sendSpamFolderReminder: both filters disabled — skipping');
      return;
    }

    const lines: string[] = ['📧 Weekly filter review — check these Gmail folders for anything that snuck through:'];

    if (cfg.spamFilterEnabled) {
      lines.push(`  • Rupert-Monitored — spam / promo / cold-sales catch-all`);
    }

    if (cfg.employeeMonitoringEnabled && cfg.monitoredEmployees?.length) {
      for (const emp of cfg.monitoredEmployees) {
        lines.push(`  • ${emp} — monitored employee archive`);
      }
    }

    await sendProactiveChatMessage(lines.join('\n'));
    logger.info('sendSpamFolderReminder: reminder sent');
  }
);

export const runProactiveEngineScheduled = scheduledJob(
  'runProactiveEngineScheduled',
  {
    schedule: 'every 15 minutes',
    timeZone: homeZone,
    ...RUNTIME_OPTIONS,
    secrets: ['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN'],
  },
  async () => {
    await runProactiveEngine();
  }
);

export const sweepSchedulingHolds = scheduledJob(
  'sweepSchedulingHolds',
  {
    schedule: 'every 6 hours',
    timeZone: homeZone,
    ...RUNTIME_OPTIONS,
    secrets: ALL_SECRETS,
  },
  async () => {
    const { sweepExpiredHolds, releaseSupersededHolds } = await import('./calendar/holds');
    const removed = await sweepExpiredHolds();
    logger.info('sweepSchedulingHolds: swept expired holds', { removed });
    try {
      const { getUpcomingEvents } = await import('./calendar/reader');
      const superseded = await releaseSupersededHolds(await getUpcomingEvents(30, 250));
      if (superseded) logger.info('sweepSchedulingHolds: released superseded holds', { superseded });
    } catch (err: any) {
      jobFailed('releasing superseded holds', err);
      logger.warn('sweepSchedulingHolds: superseded-release failed — continuing', { err: err?.message });
    }
  }
);

export const qualityScanClickupFn = scheduledJob(
  'qualityScanClickupFn',
  {
    schedule: 'every 24 hours',
    timeZone: homeZone,
    ...RUNTIME_OPTIONS,
    secrets: [process.env.RUPERT_PM_MODEL === 'direct' ? 'ANTHROPIC_API_KEY' : 'HOLONOGRAPH_AGENT_TOKEN', ...EXCHANGE_KEY],
  },
  async () => {
    const { scanClickupFn } = await import('./quality/detectors');
    await scanClickupFn();
  }
);

export const qualityScanCorpus = scheduledJob(
  'qualityScanCorpus',
  {
    schedule: 'every 24 hours',
    timeZone: homeZone,
    ...RUNTIME_OPTIONS,
    secrets: ALL_SECRETS,
  },
  async () => {
    const { scanCorpusThreshold } = await import('./quality/detectors');
    await scanCorpusThreshold();
  }
);

export const setupBigQuery = onRequest(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).send('POST only'); return; }
    if (!await authorizeOperatorHttp(req, res)) return;
    try {
      const { setupBigQueryDataset } = await import('./hil/bigquery');
      await setupBigQueryDataset();
      res.json({ ok: true, message: 'BigQuery dataset, table, and vector index ready.' });
    } catch (err: any) {
      logger.error('setupBigQuery failed', { err: err?.message });
      res.status(500).json({ ok: false, error: err?.message });
    }
  }
);

export const runDryRunBatch = onRequest(
  {
    ...RUNTIME_OPTIONS,
    timeoutSeconds: 540,
    memory: '1GiB' as const,
    secrets: ALL_SECRETS,
  },
  async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).send('POST only');
      return;
    }
    if (!await authorizeOperatorHttp(req, res)) return;

    const days   = Number(req.body?.days ?? 30);
    const dryRun = req.body?.dryRun !== false;

    logger.info(`Starting ${dryRun ? 'dry-run' : 'LIVE'} historical batch`, { days });

    try {
      const result = await runHistoricalBatch({ days, dryRun });
      res.json({ ok: true, ...result });
    } catch (err: any) {
      logger.error('Historical batch failed', { err });
      res.status(500).json({ ok: false, error: err.message });
    }
  }
);

export const api = onRequest(
  { ...RUNTIME_OPTIONS, secrets: ALL_SECRETS },
  async (req, res) => {
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') {
      res.status(204).send('');
      return;
    }
    if (!await authorizeOperatorHttp(req, res)) return;

    const rawPath = req.path;
    const path    = rawPath.startsWith('/api') ? rawPath.slice(4) || '/' : rawPath;
    const dryRun  = req.query.dryRun === 'true';

    if (path === '/dashboard' && req.method === 'GET') {
      const data = await getDashboardData(50, dryRun);
      res.json(data);
      return;
    }

    if (path.startsWith('/alerts/') && req.method === 'POST') {
      const { getFirestore } = await import('firebase-admin/firestore');
      const alertId = path.split('/')[2];
      await getFirestore().collection('alerts').doc(alertId).update({ resolved: true });
      res.json({ ok: true });
      return;
    }

    res.status(404).json({ error: 'Not found' });
  }
);

export const createTicket = onCall(
  { ...RUNTIME_OPTIONS, timeoutSeconds: 300, secrets: ALL_SECRETS },
  async (request) => {
    requireOperator(request);

    const { classificationId, list, guidance } = request.data as {
      classificationId: string;
      list:             ListKey;
      guidance?:        string;
    };

    if (!classificationId || !list) {
      throw new HttpsError('invalid-argument', 'classificationId and list are required.');
    }

    logger.info('Manual ticket creation requested', { classificationId, list, guidance });

    try {
      const { getFirestore } = await import('firebase-admin/firestore');
      const classDoc = await getFirestore()
        .collection('classifications')
        .doc(classificationId)
        .get();

      if (!classDoc.exists) {
        throw new HttpsError('not-found', `Classification ${classificationId} not found.`);
      }

      const classData = classDoc.data()!;

      if (!classData.messageId) {
        throw new HttpsError('failed-precondition', 'Classification record is missing the Gmail messageId — it may have been saved by an older version. Try re-running the dry-run batch.');
      }

      const email = await fetchEmailByMessageId(classData.messageId, true);
      if (!email) {
        throw new HttpsError('not-found', `Original email ${classData.messageId} not found in Gmail. It may have been deleted or archived.`);
      }

      const taskDetails = await generateTaskForList(
        email, list, guidance,
        { reasoning: classData.reasoning, task: classData.task },
        { classificationId }
      );

      const classification = {
        action:         'create'  as const,
        label:          'created' as const,
        list,
        task:           taskDetails,
        reasoning:      classData.reasoning ?? '',
        confidence:     classData.confidence ?? 'medium',
        meetingRequest: null,
      };

      const clickup = await createTask(email, classification);

      await updateClassificationWithTask(classificationId, clickup.taskId, clickup.taskUrl);

      logger.info('Manual ticket created successfully', {
        classificationId,
        taskId:  clickup.taskId,
        taskUrl: clickup.taskUrl,
      });

      return {
        taskId:    clickup.taskId,
        taskUrl:   clickup.taskUrl,
        taskTitle: taskDetails.title,
      };

    } catch (err: any) {
      if (err?.httpErrorCode || err?.code === 'unauthenticated' || err?.code === 'not-found' ||
          err?.code === 'invalid-argument' || err?.code === 'failed-precondition') {
        throw err;
      }
      logger.error('Unexpected error in createTicket', {
        classificationId, list,
        error: err?.message,
        stack: err?.stack,
      });
      throw new HttpsError('internal', err?.message ?? 'An unexpected error occurred. Check function logs for details.');
    }
  }
);

export const getTrainingCorpusStats = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async (request) => {
    requireOperator(request);
    const { getFirestore } = await import('firebase-admin/firestore');
    const db = getFirestore();
    const col = db.collection('trainingCorpus');

    const recentSnap = await col.orderBy('savedAt', 'desc').limit(30).select(
      'messageId', 'subject', 'to', 'sentAt', 'savedAt', 'brand'
    ).get();

    const oldestSnap = await col.orderBy('savedAt', 'asc').limit(1).select('savedAt').get();

    const recent = recentSnap.docs.map(d => {
      const r = d.data();
      return {
        messageId: r.messageId,
        subject:   r.subject ?? '(no subject)',
        to:        r.to ?? '',
        sentAt:    r.sentAt?.toDate?.()?.toISOString?.() ?? null,
        savedAt:   r.savedAt?.toDate?.()?.toISOString?.() ?? null,
        brand:     r.brand ?? null,
      };
    });

    const oldestSavedAt = oldestSnap.docs[0]?.data()?.savedAt?.toDate?.()?.toISOString?.() ?? null;
    const newestSavedAt = recent[0]?.savedAt ?? null;
    const countSnap = await col.count().get();
    const total = countSnap.data().count;

    return { total, oldestSavedAt, newestSavedAt, recent };
  }
);

export const extractPersonaCallable = onCall(
  { ...RUNTIME_OPTIONS, timeoutSeconds: 120, secrets: [...ALL_SECRETS] },
  async (request) => {
    requireOperator(request);
    const { recipientEmail, brandId } = request.data as { recipientEmail: string; brandId: string };
    if (!recipientEmail) throw new HttpsError('invalid-argument', 'recipientEmail required.');

    const { getFirestore } = await import('firebase-admin/firestore');
    const db = getFirestore();
    const { extractPersona } = await import('./personas/extractor');

    const doc = await extractPersona(recipientEmail, brandId ?? 'unknown', db);
    return { ok: true, personaId: doc.id, confidence: doc.confidence, sourceCount: doc.sourceMessageCount };
  }
);

export const backfillPersonas = onCall(
  { ...RUNTIME_OPTIONS, timeoutSeconds: 300, secrets: ALL_SECRETS },
  async (request) => {
    requireOperator(request);
    const { getFirestore } = await import('firebase-admin/firestore');
    const { extractPersona } = await import('./personas/extractor');
    const firestoreDb = getFirestore();

    const snap = await firestoreDb.collection('emailDrafts').get();
    const seen  = new Map<string, string>();
    for (const doc of snap.docs) {
      const { toEmail } = doc.data() as { toEmail?: string };
      if (toEmail && !seen.has(toEmail)) {
        seen.set(toEmail, 'unknown');
      }
    }

    const classSnap = await firestoreDb.collection('classifications').get();
    for (const doc of classSnap.docs) {
      const { fromEmail, brandId } = doc.data() as { fromEmail?: string; brandId?: string };
      if (fromEmail && !seen.has(fromEmail)) {
        seen.set(fromEmail, brandId ?? 'unknown');
      } else if (fromEmail && brandId && seen.get(fromEmail) === 'unknown') {
        seen.set(fromEmail, brandId);
      }
    }

    logger.info('backfillPersonas: starting', { count: seen.size });

    const results: { email: string; status: string }[] = [];
    for (const [email, brandId] of seen.entries()) {
      try {
        const doc = await extractPersona(email, brandId, firestoreDb);
        results.push({ email, status: doc.confidence === 'high' || doc.confidence === 'medium' ? 'extracted' : 'low-confidence' });
      } catch (err: any) {
        logger.warn('backfillPersonas: extraction failed', { email, err: err?.message });
        results.push({ email, status: 'failed' });
      }
    }

    const extracted = results.filter(r => r.status === 'extracted').length;
    logger.info('backfillPersonas: complete', { total: seen.size, extracted });
    return { ok: true, total: seen.size, extracted, results };
  }
);

export const listPersonas = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async (request) => {
    requireOperator(request);
    const { getFirestore } = await import('firebase-admin/firestore');
    const snap = await getFirestore().collection('personas').orderBy('lastUpdatedAt', 'desc').get();
    return { personas: snap.docs.map(d => d.data()) };
  }
);

export const updatePersonaNotes = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async (request) => {
    requireOperator(request);
    const { personaId, manualNotes } = request.data as { personaId: string; manualNotes: string };
    if (!personaId) throw new HttpsError('invalid-argument', 'personaId required.');
    const { getFirestore } = await import('firebase-admin/firestore');
    await getFirestore().collection('personas').doc(personaId).update({ manualNotes, lastUpdatedAt: new Date().toISOString() });
    return { ok: true };
  }
);

export const seedModesCallable = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async (request) => {
    requireOperator(request);
    const { getFirestore } = await import('firebase-admin/firestore');
    const { seedModes } = await import('./modes/definitions');
    await seedModes(getFirestore());
    return { ok: true, seeded: 8 };
  }
);

export const clickupWebhook = onRequest(
  { ...RUNTIME_OPTIONS, secrets: ALL_SECRETS },
  async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).send('POST only');
      return;
    }
    if (!Buffer.isBuffer(req.rawBody) || req.rawBody.length === 0) {
      res.status(400).json({ error: 'Raw request body required' });
      return;
    }

    let enforce: boolean;
    try {
      enforce = await readClickUpWebhookSignatureEnforcement();
    } catch {
      logger.error('ClickUp webhook verification mode unavailable');
      res.status(503).json({ error: 'Webhook verification unavailable' });
      return;
    }
    const verification = verifyClickUpWebhookKeyRing(req.rawBody, req.headers['x-signature'], process.env.CLICKUP_WEBHOOK_SECRET);
    if (verification.state === 'matched') {
      logger.info('ClickUp webhook signature verified', {
        enforce, workspaceId: verification.workspaceId ?? null, webhookId: verification.webhookId ?? null,
      });
    } else {
      logger.warn('ClickUp webhook signature verification did not pass', { enforce, reason: verification.state });
      if (enforce) {
        if (verification.state === 'unconfigured') {
          res.status(503).json({ error: 'Webhook verification unavailable' });
        } else {
          res.status(401).json({ error: 'Unauthorized' });
        }
        return;
      }
    }

    let payload: ClickUpWebhookEvent;
    try {
      const decoded: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(req.rawBody));
      if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) throw new Error('Expected event object');
      payload = decoded as ClickUpWebhookEvent;
    } catch {
      res.status(400).json({ error: 'Invalid webhook body' });
      return;
    }
    try {
      await handleClickUpWebhook(payload);
      res.json({ ok: true });
    } catch {
      logger.error('ClickUp webhook processing failed');
      res.json({ ok: false, error: 'Webhook processing failed' });
    }
  }
);

export const registerClickUpWebhook = onRequest(
  { ...RUNTIME_OPTIONS, secrets: ALL_SECRETS },
  async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).send('POST only');
      return;
    }
    if (!await authorizeOperatorHttp(req, res)) return;
    const { teamId } = req.body as { teamId?: string };
    if (!teamId) {
      res.status(400).json({ error: 'teamId is required' });
      return;
    }
    try {
      const webhookUrl = settings.deployment.clickupWebhookUrl;
      const result = await registerWebhook(webhookUrl, teamId);
      logger.info('ClickUp webhook registered', { id: result.id });
      res.json({ ok: true, ...result });
    } catch {
      logger.error('ClickUp webhook registration failed');
      res.status(500).json({ ok: false, error: 'ClickUp webhook registration failed' });
    }
  }
);

export const rupertChat = onRequest(
  { ...RUNTIME_OPTIONS, timeoutSeconds: 60, secrets: ALL_SECRETS, invoker: 'public' },
  async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).send('POST only');
      return;
    }
    let event;
    try {
      event = await authorizeChatRequest(req);
    } catch (err) {
      const status = err instanceof ChatAccessError ? err.status : 503;
      res.status(status).json({ error: err instanceof ChatAccessError ? err.message : 'Chat verification unavailable.' });
      return;
    }
    const { runMode, runModeReason } = resolveRunMode(req.headers);
    try {
      const reply = await runSpan(
        { entryPoint: 'gchat/rupertChat', projectId: 'rupert-pm', runMode, runModeReason,
          context: { trigger: 'gchat' }, tags: ['gchat', 'chat'] },
        () => handleChatEvent(event),
      );
      res.json(reply);
    } catch (err: any) {
      logger.error('rupertChat error', { err });
      res.json({ text: '⚠️ Something went wrong on my end. Try again in a moment.' });
    }
  }
);

export const backfillClickUpTasks = onRequest(
  { ...RUNTIME_OPTIONS, timeoutSeconds: 300, secrets: ALL_SECRETS },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).send('POST only'); return; }
    if (!await authorizeOperatorHttp(req, res)) return;

    const { getFirestore } = await import('firebase-admin/firestore');
    const firestoreDb = getFirestore();
    const token = process.env.CLICKUP_API_TOKEN;
    if (!token) { res.status(500).json({ error: 'Missing CLICKUP_API_TOKEN' }); return; }

    const snap = await firestoreDb.collection('classifications')
      .where('taskId', '!=', null)
      .get();

    const taskIds = [...new Set(
      snap.docs.map(d => d.data().taskId as string).filter(Boolean)
    )];

    logger.info(`Backfilling ${taskIds.length} ClickUp tasks`);

    let synced = 0, failed = 0;

    for (const taskId of taskIds) {
      try {
        const taskRes = await fetch(`https://api.clickup.com/api/v2/task/${taskId}`, {
          headers: { Authorization: token },
        });
        if (!taskRes.ok) { failed++; continue; }

        const task = await taskRes.json() as any;

        const linked = snap.docs.find(d => d.data().taskId === taskId);

        await firestoreDb.collection('clickupTasks').doc(taskId).set({
          taskId,
          taskName:    task.name           ?? '',
          status:      task.status?.status ?? 'unknown',
          statusColor: task.status?.color  ?? '#cccccc',
          listId:      task.list?.id       ?? '',
          listName:    task.list?.name     ?? '',
          assignees:   (task.assignees ?? []).map((a: any) => a.username ?? a.email ?? ''),
          dueDate:     task.due_date       ?? null,
          priority:    task.priority?.priority ?? null,
          dateCreated: task.date_created   ?? null,
          dateClosed:  task.date_closed    ?? null,
          lastUpdated: (await import('firebase-admin/firestore')).Timestamp.now(),
          classificationId: linked?.id ?? null,
          messageId:        linked?.data().messageId ?? null,
        }, { merge: true });

        synced++;
      } catch (err: any) {
        logger.warn(`Failed to sync task ${taskId}`, { err: err.message });
        failed++;
      }
    }

    res.json({ ok: true, total: taskIds.length, synced, failed });
  }
);

export const syncClickUpTasks = scheduledJob(
  'syncClickUpTasks',
  {
    schedule: 'every 30 minutes',
    timeZone: homeZone,
    ...RUNTIME_OPTIONS,
    timeoutSeconds: 300,
    memory: '512MiB' as const,
    secrets: ALL_SECRETS,
  },
  async () => {
    const result = await syncAllClickUpTasks();
    logger.info('Scheduled ClickUp sync complete', result);
    buildAndPostWorkWeekUpdate()
      .catch((err: any) => logger.warn('Swarm exchange update failed', { err: err?.message }));
  }
);

export const syncClickUpTasksNow = onRequest(
  { ...RUNTIME_OPTIONS, timeoutSeconds: 300, secrets: ALL_SECRETS },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).send('POST only'); return; }
    if (!await authorizeOperatorHttp(req, res)) return;
    try {
      const result = await syncAllClickUpTasks();
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err.message });
    }
  }
);

export const catchUpDraftsNow = onRequest(
  { ...RUNTIME_OPTIONS, timeoutSeconds: 300, secrets: ALL_SECRETS },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).send('POST only'); return; }
    if (!await authorizeOperatorHttp(req, res)) return;
    try {
      const body     = (req.body ?? {}) as { taskIds?: string[]; dryRun?: boolean; cap?: number; recencyDays?: number };
      const dryRun   = body.dryRun !== false;
      const cap      = typeof body.cap === 'number' ? body.cap : 25;

      if (Array.isArray(body.taskIds) && body.taskIds.length > 0) {
        const outcomes = await catchUpByTaskIds(body.taskIds, { cap, dryRun });
        res.json({ ok: true, mode: 'explicit', dryRun, outcomes });
        return;
      }

      const outcomes = await catchUpOverAllLists({
        recencyDays: typeof body.recencyDays === 'number' ? body.recencyDays : 30,
        cap, dryRun,
      });
      res.json({ ok: true, mode: 'all-lists', dryRun, outcomes });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err.message });
    }
  }
);

export const manageSender = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async (req) => {
    requireOperator(req);

    const { action, sender } = req.data as { action: string; sender?: Partial<SenderDoc> };

    if (action === 'list') {
      const senders = await listSenders();
      return { senders };
    }

    if (action === 'upsert') {
      if (!sender?.email || !sender?.displayName || !sender?.brand) {
        throw new HttpsError('invalid-argument', 'Missing required fields: email, displayName, brand.');
      }
      const doc: SenderDoc = {
        email:       sender.email.toLowerCase().trim(),
        displayName: sender.displayName,
        brand:       sender.brand as SenderDoc['brand'],
        active:      true,
        ...(sender.isAdmin !== undefined ? { isAdmin: !!sender.isAdmin } : {}),
      };
      await upsertSender(doc);
      return { success: true };
    }

    if (action === 'delete') {
      if (!sender?.email) throw new HttpsError('invalid-argument', 'Missing email.');
      await deleteSender(sender.email);
      return { success: true };
    }

    throw new HttpsError('invalid-argument', `Unknown action: ${action}`);
  }
);

export const seedSenders = onRequest(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).send('POST only'); return; }
    if (!await authorizeOperatorHttp(req, res)) return;
    const { SENDERS } = await import('./config');
    let count = 0;
    for (const [email, cfg] of Object.entries(SENDERS)) {
      await upsertSender({ email, displayName: cfg.name, brand: cfg.brand, active: true });
      count++;
    }
    res.json({ ok: true, seeded: count });
  }
);

export const manageKnownContacts = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async (req) => {
    requireOperator(req);

    const { action, contact } = req.data as { action: string; contact?: Partial<KnownContactDoc> };

    if (action === 'list') {
      const contacts = await listKnownContacts();
      return { contacts };
    }

    if (action === 'upsert') {
      if (!contact?.name || !contact?.email) {
        throw new HttpsError('invalid-argument', 'Missing required fields: name, email.');
      }
      const id = await upsertKnownContact({
        name:  contact.name.trim(),
        email: contact.email.toLowerCase().trim(),
        ...(contact.notes ? { notes: contact.notes } : {}),
      });
      return { success: true, id };
    }

    if (action === 'delete') {
      if (!contact?.id) throw new HttpsError('invalid-argument', 'Missing id.');
      await deleteKnownContact(contact.id);
      return { success: true };
    }

    throw new HttpsError('invalid-argument', `Unknown action: ${action}`);
  }
);

export const manageConfig = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async (req) => {
    requireOperator(req);

    const { entity, action, data } = req.data as {
      entity: 'brand' | 'list';
      action: 'upsert' | 'delete' | 'list';
      data?: any;
    };

    if (entity === 'brand') {
      if (action === 'list') return { items: await getBrandsList() };
      if (action === 'upsert') {
        if (!data?.id || !data?.displayName || !data?.badgeClass) {
          throw new HttpsError('invalid-argument', 'Missing required brand fields: id, displayName, badgeClass.');
        }
        await upsertBrand({ id: data.id, displayName: data.displayName, badgeClass: data.badgeClass, sortOrder: data.sortOrder ?? 99 });
        return { success: true };
      }
      if (action === 'delete') {
        if (!data?.id) throw new HttpsError('invalid-argument', 'Missing id.');
        await deleteBrand(data.id);
        return { success: true };
      }
    }

    if (entity === 'list') {
      if (action === 'list') return { items: await getClickUpListsList() };
      if (action === 'upsert') {
        if (!data?.id || !data?.displayName || !data?.brandId || !data?.clickupListId) {
          throw new HttpsError('invalid-argument', 'Missing required list fields: id, displayName, brandId, clickupListId.');
        }
        await upsertClickUpList({
          id: data.id, displayName: data.displayName, brandId: data.brandId,
          clickupListId: data.clickupListId, promptDescription: data.promptDescription ?? '',
          assigneeEmails: data.assigneeEmails ?? [],
          sortOrder: data.sortOrder ?? 99,
        });
        return { success: true };
      }
      if (action === 'delete') {
        if (!data?.id) throw new HttpsError('invalid-argument', 'Missing id.');
        await deleteClickUpList(data.id);
        return { success: true };
      }
    }

    throw new HttpsError('invalid-argument', `Unknown entity/action: ${entity}/${action}`);
  }
);

/** What each ClickUp list's statuses mean: the page under Configure, Ticket statuses. */
export const manageTicketStatuses = onCall(
  { ...RUNTIME_OPTIONS, secrets: ['CLICKUP_API_TOKEN'] },
  async (req) => {
    requireOperator(req);
    const { action, ...data } = (req.data ?? {}) as { action?: string; fresh?: boolean; listId?: unknown; statuses?: unknown; draftOn?: unknown };
    try {
      if (action === 'read') return { lists: await statusPage(data.fresh === true) };
      if (action === 'save') { await saveStatusMeanings({ listId: data.listId, statuses: data.statuses, draftOn: data.draftOn }); return { success: true }; }
      if (action === 'forget') { await forgetStatusMeanings(data.listId); return { success: true }; }
    } catch (err) {
      if (err instanceof StatusMeaningsRejected) throw new HttpsError('invalid-argument', err.message);
      throw err;
    }
    throw new HttpsError('invalid-argument', `Unknown action: ${action}`);
  }
);

export const chatWithRupert = onCall(
  {
    ...RUNTIME_OPTIONS,
    secrets:        ALL_SECRETS,
    timeoutSeconds: 120,
  },
  async (req) => {
    requireOperator(req);

    const { message, history, sessionId } = req.data as {
      message: string;
      history?: { role: 'user' | 'assistant'; content: string }[];
      sessionId?: string;
    };

    if (!message?.trim()) throw new HttpsError('invalid-argument', 'Message is required.');

    const conversationId = sessionId?.trim() || `dash:${req.auth.uid}`;
    const { text } = await answerQuestion(
      message.trim(),
      (history ?? []).slice(-10),
      'dashboard',
      conversationId,
      req.auth.uid
    );

    return { text };
  }
);

export const seedConfig = onRequest(
  { ...RUNTIME_OPTIONS, secrets: ALL_SECRETS },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).send('POST only'); return; }
    if (!await authorizeOperatorHttp(req, res)) return;
    const brands: BrandDoc[] = settings.clients.brands;
    for (const brand of brands) await upsertBrand(brand);

    const lists: ClickUpListDoc[] = settings.clients.lists.map(list => ({
      id: list.id,
      displayName: list.displayName,
      brandId: list.brandId,
      clickupListId: process.env[list.secret] ?? '',
      promptDescription: list.promptDescription,
      sortOrder: list.sortOrder,
    }));
    for (const list of lists) await upsertClickUpList(list);

    res.json({ ok: true, brands: brands.length, lists: lists.length });
  }
);

export const rupertSms = onRequest(
  { secrets: [process.env.RUPERT_PM_MODEL === 'direct' ? 'ANTHROPIC_API_KEY' : 'HOLONOGRAPH_AGENT_TOKEN', ...EXCHANGE_KEY, 'CLICKUP_API_TOKEN', 'SMS_WEBHOOK_SECRET'], invoker: 'public' },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).send('Method Not Allowed'); return; }
    const rawBody   = (req.rawBody ?? Buffer.from(JSON.stringify(req.body))).toString('utf8');
    const timestamp = req.headers['x-rupert-timestamp'] as string | undefined;
    const signature = req.headers['x-rupert-signature'] as string | undefined;
    const result    = await handleSmsWebhook(req.body, rawBody, timestamp, signature);
    res.status(result.status === 'error' ? 400 : 200).json(result);
  }
);

export const getAppConfig = onCall(
  { secrets: [] },
  async (req) => {
    requireOperator(req);
    invalidateConfigCache();
    return await getConfig();
  }
);

export const processTranscript = onCall(
  { secrets: [process.env.RUPERT_PM_MODEL === 'direct' ? 'ANTHROPIC_API_KEY' : 'HOLONOGRAPH_AGENT_TOKEN', ...EXCHANGE_KEY], timeoutSeconds: 300 },
  async (req) => {
    requireOperator(req);
    const { fileContent, fileName, rawText, selectedListKeys, forceGeneration } = req.data ?? {} as {
      fileContent?:     string;
      fileName?:        string;
      rawText?:         string;
      selectedListKeys: string[];
      forceGeneration?: unknown;
    };
    if (!Array.isArray(selectedListKeys) || !selectedListKeys.length ||
        selectedListKeys.some(key => typeof key !== 'string' || !key.trim())) {
      throw new HttpsError('invalid-argument', 'Select at least one list before uploading');
    }
    if (forceGeneration !== undefined && (typeof forceGeneration !== 'string' || !FORCE_GENERATION_PATTERN.test(forceGeneration))) {
      throw new HttpsError('invalid-argument', 'Fresh analysis requires a valid generation ID.');
    }

    let text: string;
    if (rawText) {
      text = rawText;
    } else if (fileContent && fileName) {
      const buffer = Buffer.from(fileContent, 'base64');
      text = await extractText(buffer, fileName);
    } else {
      throw new HttpsError('invalid-argument', 'Provide either rawText or fileContent+fileName');
    }
    if (!text.trim()) throw new HttpsError('invalid-argument', 'Could not extract text from file');

    const listsMap = await getClickUpListsMap();
    const selected = new Map<string, ListContext>();
    for (const key of [...new Set(selectedListKeys.map(value => value.trim()))].sort()) {
      if (!Object.prototype.hasOwnProperty.call(listsMap, key)) continue;
      const doc = listsMap[key];
      const listId = doc.clickupListId?.trim();
      if (!listId || selected.has(listId)) continue;
      selected.set(listId, {
        listKey: key, listName: doc.displayName ?? key,
        description: doc.promptDescription ?? doc.displayName ?? '',
      });
    }
    if (!selected.size) throw new HttpsError('not-found', 'None of the selected list keys were found in config');

    const listIds = [...selected.keys()].sort();
    return getOrCreateTranscriptAnalysis(
      req.auth.uid, text, listIds, () => analyzeTranscript(text, listIds.map(id => selected.get(id)!)), forceGeneration,
    );
  }
);

export { pushTranscriptItems } from './transcript/push';

export { exchangeKeyRotation } from './exchange/key-rotation';

export const wisprMeetingCheck = onTaskDispatched<CheckTask>(
  {
    ...RUNTIME_OPTIONS, timeoutSeconds: 300, secrets: ALL_SECRETS,
    retryConfig: { maxAttempts: 3, minBackoffSeconds: 120 },
    rateLimits:  { maxConcurrentDispatches: 5 },
  },
  async req => {
    const result = await runMeetingCheck(req.data, defaultCheckDeps(enqueueMeetingCheck, notifyMeeting));
    logger.info('Meeting check', { key: req.data.key, attempt: req.data.attempt, result });
  },
);

export const meetingCalendarWebhook = onRequest(
  { ...RUNTIME_OPTIONS, timeoutSeconds: 120, secrets: ALL_SECRETS, invoker: 'public' },
  async (req, res) => {
    const state = (await db.doc(WATCH_DOC).get()).data() as WatchState | undefined;
    if (!verifyNotification(req.headers, state)) { res.status(200).send('ignored'); return; }
    const cfg = await getConfig();
    if (!cfg.meetingChecksEnabled) { res.status(200).send('meeting checks off'); return; }
    try {
      const result = await syncCalendar(enqueueMeetingCheck, cfg.meetingCheckDelaysMinutes[0] ?? 20);
      res.status(200).json({ result });
    } catch (err: any) {
      logger.error('Meeting calendar sync failed', { err: err?.message });
      res.status(500).send('sync failed');
    }
  },
);

export const wisprOAuthCallback = onRequest(
  { ...RUNTIME_OPTIONS, timeoutSeconds: 60, secrets: ALL_SECRETS, invoker: 'public' },
  async (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const outcome = await completeWisprConnect({ code: q.code, state: q.state, error: q.error, error_description: q.error_description })
      .catch((err: any) => `failed: ${err?.message ?? 'unknown error'}`);
    const ok = outcome === 'connected';
    const message = ok ? 'PM is connected to Wispr Flow. You can close this tab.' : `Wispr sign-in did not finish: ${outcome}`;
    const escaped = message.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
    res.status(ok ? 200 : 400).set('Content-Type', 'text/html; charset=utf-8')
      .send(`<!doctype html><meta charset="utf-8"><title>Wispr Flow</title><body style="font-family:system-ui;padding:2rem"><p>${escaped}</p><p><a href="${DASHBOARD_URL}/#configure">Back to the dashboard</a></p></body>`);
  },
);

export const manageWisprMeetings = onCall(
  { ...RUNTIME_OPTIONS, secrets: ALL_SECRETS },
  async (req) => {
    requireOperator(req);
    const action = (req.data ?? {}).action;
    if (action === 'connect') return beginWisprSignIn();
    if (action === 'startWatch') {
      const cfg = await getConfig();
      const state = await startCalendarWatch(enqueueMeetingCheck, cfg.meetingCheckDelaysMinutes[0] ?? 20);
      return { watch: { expirationMs: state.expirationMs ?? null } };
    }
    if (action === 'status') {
      const watch = (await db.doc(WATCH_DOC).get()).data() as WatchState | undefined;
      return { wispr: await readWisprConnection(), watch: { started: Boolean(watch?.channelId), expirationMs: watch?.expirationMs ?? null } };
    }
    throw new HttpsError('invalid-argument', 'Unknown action');
  },
);

export const transcriptRunWorker = onDocumentCreated(
  { document: `${TRANSCRIPT_RUNS}/{runId}`, ...RUNTIME_OPTIONS, memory: '1GiB', timeoutSeconds: 540, secrets: ALL_SECRETS },
  async event => {
    const result = await processTranscriptRun(event.params.runId, defaultRunDeps(text => notifyMeeting(text, { recordInHistory: true })));
    logger.info('Transcript run', { runId: event.params.runId, result });
  },
);

export const transcriptRuns = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async (req) => {
    requireOperator(req);
    const { action, runId } = (req.data ?? {}) as { action?: string; runId?: unknown };
    if (action === 'list') return { runs: await listTranscriptRuns() };
    if (action === 'open') {
      if (typeof runId !== 'string' || !/^[a-z0-9-]{1,64}$/.test(runId)) throw new HttpsError('invalid-argument', 'A run id is required');
      return openRunForReview(req.auth.uid, runId);
    }
    throw new HttpsError('invalid-argument', 'Unknown action');
  },
);

export const backfillTranscriptLog = onCall(
  { secrets: ['CLICKUP_API_TOKEN'] },
  async (req) => {
    requireOperator(req);
    const token   = process.env.CLICKUP_API_TOKEN;
    if (!token) throw new HttpsError('internal', 'Missing CLICKUP_API_TOKEN');

    const LIST_ID = settings.clickup.transcriptListId;
    const res = await fetch(
      `https://api.clickup.com/api/v2/list/${LIST_ID}/task?page=0&order_by=created&reverse=true&subtasks=false`,
      { headers: { Authorization: token } }
    );
    if (!res.ok) throw new HttpsError('internal', `ClickUp fetch failed: ${res.status}`);
    const data = await res.json() as any;
    const tasks: any[] = data.tasks ?? [];

    const { getFirestore, Timestamp } = await import('firebase-admin/firestore');
    const fdb = getFirestore();
    const existing = await fdb.collection('transcriptPushLog').get();
    const loggedIds = new Set(existing.docs.map((d: any) => d.data().taskId));

    const toAdd = tasks.filter((t: any) => !loggedIds.has(t.id));
    await Promise.all(toAdd.map((t: any) =>
      fdb.collection('transcriptPushLog').add({
        taskId:   t.id,
        taskUrl:  t.url,
        title:    t.name,
        pushedAt: Timestamp.fromMillis(parseInt(t.date_created)),
        source:   'transcript',
      })
    ));

    return { seeded: toAdd.length, skipped: tasks.length - toAdd.length };
  }
);

export const managePreferences = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async (req) => {
    requireOperator(req);
    const { action, prefs, email } = req.data as {
      action: string;
      prefs?:  Record<string, unknown>;
      email?:  string;
    };

    if (action === 'getSchedule') {
      PreferenceStore.invalidate('calendar');
      const p = await getSchedulePreferences();
      return { prefs: p };
    }

    if (action === 'saveSchedule') {
      if (!prefs) throw new HttpsError('invalid-argument', 'prefs required');
      const { updatedAt: _savedBefore, ...schedule } = prefs; // comes back with what the page read; save() stamps a new one
      try {
        UserSchedulePreferencesSchema.parse(schedule);
      } catch (err: any) {
        throw new HttpsError('invalid-argument', `Invalid schedule preferences: ${err.message}`);
      }
      await PreferenceStore.save('calendar', schedule);
      return { success: true };
    }

    if (action === 'getClientPrefs') {
      if (!email) throw new HttpsError('invalid-argument', 'email required');
      const { getFirestore } = await import('firebase-admin/firestore');
      const doc = await getFirestore().collection('senders').doc(email.toLowerCase()).get();
      if (!doc.exists) throw new HttpsError('not-found', `Sender ${email} not found`);
      const meetingPrefs = (doc.data() as any)?.meetingPreferences ?? null;
      return { prefs: meetingPrefs };
    }

    if (action === 'saveClientPrefs') {
      if (!email) throw new HttpsError('invalid-argument', 'email required');
      if (prefs !== null && prefs !== undefined) {
        try {
          ClientMeetingPreferencesSchema.parse(prefs);
        } catch (err: any) {
          throw new HttpsError('invalid-argument', `Invalid client preferences: ${err.message}`);
        }
      }
      await updateSenderMeetingPreferences(email, prefs ?? null);
      return { success: true };
    }

    throw new HttpsError('invalid-argument', `Unknown action: ${action}`);
  }
);

export const updateAppConfig = onCall(
  { secrets: [] },
  async (req) => {
    requireOperator(req);
    try {
      await saveConfig(validateConfigPatch(req.data, DEFAULT_CONFIG));
    } catch (error) {
      if (error instanceof ConfigValidationError) throw new HttpsError('invalid-argument', error.message);
      throw error;
    }
    return { success: true };
  }
);

export const bookMeetingSlot = onCall(
  {
    secrets:        [process.env.RUPERT_PM_MODEL === 'direct' ? 'ANTHROPIC_API_KEY' : 'HOLONOGRAPH_AGENT_TOKEN', ...EXCHANGE_KEY, 'GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN', 'GCHAT_WEBHOOK_URL', ...meetingSecrets],
    timeoutSeconds: 90,
  },
  async (req) => {
    requireOperator(req);
    const { meetingId, slotIndex, slotStart, slotEnd } = req.data as { meetingId: string; slotIndex: number; slotStart: string; slotEnd: string };
    if (typeof meetingId !== 'string' || !meetingId || !Number.isInteger(slotIndex) || slotIndex < 1 || typeof slotStart !== 'string' || typeof slotEnd !== 'string') {
      throw new HttpsError('invalid-argument', 'Meeting, slot number and displayed slot times are required.');
    }
    const result = await bookMeetingSlotDirect(meetingId, slotIndex, slotStart, slotEnd);
    return { success: true, ...result };
  }
);

export const resolveBookingReview = onCall(
  { secrets: [] },
  async (req) => {
    requireOperator(req);
    const { operationId, action } = req.data ?? {};
    if (typeof operationId !== 'string' || operationId.length !== 64 || /[^a-f0-9]/.test(operationId) ||
        (action !== 'retry' && action !== 'release')) {
      throw new HttpsError('invalid-argument', 'A booking operation ID and retry or release action are required.');
    }
    await resolveBookingReviewOperation(operationId, action);
    return { success: true, operationId, action };
  }
);

// Only the Exchange calls this.
export const swarmScheduling = hasExchange ? onRequest(
  { ...RUNTIME_OPTIONS, invoker: 'public', secrets: [...ALL_SECRETS, 'SWARM_WEBHOOK_SECRET'] },
  async (req, res) => { await handleSwarmWebhook(req, res); }
) : undefined;

export const pmRenderClassifierPrompt = onRequest(
  {
    ...RUNTIME_OPTIONS,
    timeoutSeconds: 60,
    memory: '512MiB' as const,
    secrets: ALL_SECRETS,
  },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).json({ error: 'POST only' }); return; }

    const callerEmail = await verifyPromptRenderCaller(req.headers.authorization);
    if (!callerEmail) {
      logger.warn('pmRenderClassifierPrompt: unauthorized caller');
      res.status(403).json({ error: 'Forbidden' }); return;
    }

    const runMode       = (req.headers['x-aperture-run-mode'] as string | undefined)?.trim() || 'production';
    const correlationId = (req.headers['x-aperture-correlation-id'] as string | undefined)?.trim() || '';

    const { email, existingTask, threadTaskStatus, fixtureId } = req.body ?? {};
    if (!email || typeof email !== 'object') {
      res.status(400).json({ error: 'missing or invalid `email`' }); return;
    }

    try {
      const { system, user } = await buildClassificationPrompt(
        email,
        existingTask ?? null,
        threadTaskStatus,
      );

      const { computeVersionSubstrate } = await import('./classifier/substrate-versions');
      const versionSubstrate = await computeVersionSubstrate(system, user);
      const promptHash = versionSubstrate['prompt_versions.classifier'];

      logger.info('pmRenderClassifierPrompt: rendered', {
        fixtureId, runMode, correlationId,
        callerEmail,
        promptHash:          promptHash.slice(0, 12),
        brandsVersion:       versionSubstrate['firestore_versions.brands'].slice(0, 8),
        clickupListsVersion: versionSubstrate['firestore_versions.clickupLists'].slice(0, 8),
        sendersVersion:      versionSubstrate['firestore_versions.senders'].slice(0, 8),
      });

      res.json({
        ok: true,
        system,
        user,
        promptHash,
        substrate: versionSubstrate,
        correlationId,
        runMode,
      });
    } catch (err: any) {
      logger.error('pmRenderClassifierPrompt: failed', {
        fixtureId, runMode, correlationId, err: err?.message ?? String(err),
      });
      res.status(500).json({ ok: false, error: err?.message ?? String(err) });
    }
  },
);

export const pmStatusHeartbeat = scheduledJob(
  'pmStatusHeartbeat',
  {
    schedule:  'every 15 minutes',
    timeZone:  homeZone,
    ...RUNTIME_OPTIONS,
    secrets:   ALL_SECRETS,
  },
  async () => {
    try {
      const now          = new Date();
      const periodEnd    = now.toISOString();
      const periodStart  = new Date(now.getTime() - 60 * 60_000).toISOString();

      const { Timestamp: FSTimestamp } = await import('firebase-admin/firestore');
      const startTs = FSTimestamp.fromDate(new Date(periodStart));

      const [classSnap, pendingSnap, escalSnap, unackDigests] = await Promise.all([
        db.collection('classifications')
          .where('timestamp', '>=', startTs)
          .get(),
        db.collection('pendingConditions')
          .where('createdAt', '>=', startTs)
          .where('resolved', '==', false)
          .get(),
        db.collection('classifications')
          .where('timestamp', '>=', startTs)
          .where('urgencyTier', '==', 'high')
          .get(),
        getUnacknowledgedDigests(),
      ]);

      const autoActionsCount           = classSnap.docs.filter((d: FirebaseFirestore.QueryDocumentSnapshot) => {
        const a = d.data().action;
        return a !== 'monitor' && a !== 'alert';
      }).length;
      const pendingItemsCount          = pendingSnap.size;
      const recentEscalationCandidates = escalSnap.size;

      void unackDigests;
      const health: 'green' | 'yellow' | 'red' = 'green';
      const healthReason: string | undefined = undefined;
      const dayMs = 24 * 60 * 60 * 1000;
      const todayKey = localDay(now, zone), ydayKey = addDays(todayKey, -1);
      const recentDigests = (await Promise.all([getDigestForDate(ydayKey), getDigestForDate(todayKey)]).catch(() => [])) as any[];
      const recentAutoActions = recentDigests.filter(Boolean)
        .flatMap((d: any) => (d.actions ?? []) as any[])
        .map((a: any) => ({ type: String(a.type ?? 'action'), summary: String(a.summary ?? '').slice(0, 200), ticketLink: a.ticketLink ?? null,
          at: a.timestamp?.toDate?.()?.toISOString?.() ?? null }))
        .filter((a: any) => a.at && now.getTime() - Date.parse(a.at) <= dayMs)
        .sort((x: any, y: any) => String(y.at).localeCompare(String(x.at)))
        .slice(0, 20);

      const healthSnapshot = await monitorPmHealth();
      const rank: Record<'green' | 'yellow' | 'red', number> = { green: 0, yellow: 1, red: 2 };
      const overall: 'green' | 'yellow' | 'red' =
        rank[healthSnapshot.overall] >= rank[health] ? healthSnapshot.overall : health;
      const degraded = healthSnapshot.components.filter(c => c.status !== 'green');
      const combinedReason = overall === 'green'
        ? healthReason
        : [healthReason, degraded.map(c => `${c.id}:${c.status}`).join(', ')].filter(Boolean).join(' | ');

      await emitAgentStatusSummary({
        sourceAgent:                'rupert_pm',
        periodStart,
        periodEnd,
        health:                     overall,
        ...(combinedReason ? { healthReason: combinedReason } : {}),
        components:                 healthSnapshot.components.map(
          ({ id, category, status, detail, checkedAt }) => ({ id, category, status, detail, checkedAt }),
        ),
        recentAutoActions,
        workDay:                    (await readWorkDayReport(now)).report,
        attention:                  (await readAttentionReport(now)).report,
        autoActionsCount,
        pendingItemsCount,
        recentEscalationCandidates,
        recentQualityFailures:      0,
        budgetBurnPct:              0,
      });

      logger.info('pmStatusHeartbeat: emitted AGENT_STATUS_SUMMARY', {
        health: overall,
        components: healthSnapshot.components.length,
        red: degraded.filter(c => c.status === 'red').map(c => c.id),
        autoActionsCount, pendingItemsCount, recentEscalationCandidates,
      });
    } catch (err: any) {
      logger.warn('pmStatusHeartbeat: failed', { err: err?.message });
    }
  }
);

export const pmWorkDayAnalytics = scheduledJob(
  'pmWorkDayAnalytics',
  {
    schedule:  'every 30 minutes',
    timeZone:  homeZone,
    ...RUNTIME_OPTIONS,
    memory:    '1GiB',
    secrets:   ALL_SECRETS,
  },
  async () => {
    const r = await computeAndCacheWorkDay();
    if (r.ok) logger.info('pmWorkDayAnalytics: cached', { calendars: r.calendars, excluded: r.excluded });
    else logger.warn('pmWorkDayAnalytics: failed', { err: r.error });
  }
);

export const pmAttentionScan = scheduledJob(
  'pmAttentionScan',
  {
    schedule:  'every 30 minutes',
    timeZone:  homeZone,
    ...RUNTIME_OPTIONS,
    memory:    '1GiB',
    secrets:   ALL_SECRETS,
  },
  async () => {
    const r = await runAttentionScan();
    if (r.ok) logger.info('pmAttentionScan: swept', { skipped: r.skipped ?? false, judged: r.judged, created: r.created, counts: r.counts });
    else { jobFailed('attention scan', r.error); logger.warn('pmAttentionScan: failed', { err: r.error }); }
  }
);

export const pipelineOutcomeSweep = scheduledJob(
  'pipelineOutcomeSweep',
  {
    schedule:  'every 30 minutes',
    timeZone:  homeZone,
    ...RUNTIME_OPTIONS,
    secrets:   ALL_SECRETS,
  },
  async () => {
    const { runDraftOutcomeSweep } = await import('./gmail/draft-outcome-sweep');
    const r = await runDraftOutcomeSweep();
    if (!r.ok) { jobFailed('draft outcome sweep', r.error); logger.warn('pipelineOutcomeSweep: failed', { err: r.error }); }
  }
);

export const pmHealthNow = onRequest(
  { ...RUNTIME_OPTIONS, secrets: ALL_SECRETS },
  async (req, res) => {
    if (!await authorizeOperatorHttp(req, res)) return;
    try {
      const snapshot = await checkPmHealth();
      res.status(200).json(snapshot);
    } catch (err: any) {
      logger.error('pmHealthNow failed', { err: err?.message });
      res.status(500).json({ overall: 'red', error: err?.message ?? 'unknown', components: [], generatedAt: new Date().toISOString() });
    }
  }
);

export const swarmChannelRecoveryProbe = scheduledJob(
  'swarmChannelRecoveryProbe',
  {
    schedule:  'every 5 minutes',
    timeZone:  homeZone,
    ...RUNTIME_OPTIONS,
    secrets:   ALL_SECRETS,
  },
  async () => {
    await probeAndRecoverSwarmChannel();
    try { await sweepJudgeJobs(); }
    catch (err: any) { jobFailed('judge queue sweep', err); logger.error('judge queue sweep failed', { err: err?.message }); }
  }
);

export const judgeJobWorker = onDocumentWritten(
  { document: `${JUDGE_JOBS}/{id}`, ...RUNTIME_OPTIONS, timeoutSeconds: JUDGE_TIMEOUT_S, secrets: [process.env.RUPERT_PM_MODEL === 'direct' ? 'ANTHROPIC_API_KEY' : 'HOLONOGRAPH_AGENT_TOKEN'] },
  async (event) => {
    const before = event.data?.before?.exists ? event.data.before.data() ?? null : null;
    const after  = event.data?.after?.exists  ? event.data.after.data() ?? null  : null;
    await dispatchJudgeJob(event.params.id, before, after);
  }
);

// Answers a listed report that Life asks for through the Exchange. It exists only once the Exchange's identity is named.
export const pmAnalytics = process.env.PM_EXCHANGE_INVOKER ? reportReceiver : undefined;
