import './source-maps';
import './function-defaults';
import { onMessagePublished } from 'firebase-functions/v2/pubsub';
import { createSignal } from './signals/store';
import { getPendingReminders, markReminderNotified, updateInsightScore } from './firestore/db';
import { seedHrvSolarProgram, listPrograms } from './research/programs';
import { rerenderProgramAssessments } from './research/engine';
import { seedResearchProjects } from './research/projects';
import { deliver } from './comms/deliver';
import { byModel } from './comms/made-by';
import { seedTickConfig, writeQueueItem } from './brain/queue';
import { runTickSteps } from './brain/tick-steps';
import { proposalWording } from './analysis/wording';
import { loadAddon } from './addon';
import { saveScript } from './scripts/executor';
import { WEATHER_SCRIPT_TEMPLATE } from './scripts/weather-check';
import { SOLAR_SCRIPT_TEMPLATE } from './scripts/solar-storm';
import { SLEEP_QUALITY_SCRIPT_TEMPLATE } from './scripts/sleep-quality';
import { HRV_ANALYSIS_SCRIPT_TEMPLATE } from './scripts/hrv-analysis';
import { DAILY_METRICS_SCRIPT_TEMPLATE } from './scripts/daily-metrics';
import { WAKE_DETECTION_SCRIPT_TEMPLATE } from './scripts/wake-detection';
import { confirmBooking, abortBooking, getPendingBookings } from './swarm/scheduling-client';
import { answerPlaceConfirmation, answerStopFromPwa, getPendingPlaceConfirmations, type PlaceAnswer } from './location/place-confirm';
import { setLocationSettings } from './location/settings';
import { getSkillSettings, setSkillMode } from './skills/settings';
import { getSchoolMailSettings, setSchoolMailSettings } from './otto/school-mail-settings';
import { SignalReader as _StopReader } from './signals/reader';
import { refreshLocation as refreshLocationSignal, refreshDailyRollups } from './ingest/refresh';
import { exportWarehouse } from './platform/warehouse';
import { listRoutinePlaces, upsertRoutinePlace, deleteRoutinePlace } from './location/routine-places';
import { listConfirmedPlaces } from './location/place-corpus';
import { proposeGeoFeaturesScript } from './platform/geo-features';
import { seedProfile } from './profile/seed';
import { flagLearningEntry } from './profile/store';
import { admin } from './firestore/admin';
import { setAdapterPollInterval, getAdapterPollIntervals } from './ingest/environment-store';
import { runAnalysis } from './analysis/runner';
import { checkAgentSilence } from './ingest/agent-status';
import { handleBudgetAlert, parseBudgetPubSubMessage } from './platform/budget-alert';
import { getOttoSchedule, previewOttoDay, setOttoDayState, sendOttoNudge, OttoScheduleConflict } from './otto/admin-client';
import { normalizeThresholdsForStorage } from './scripts/threshold-render';
import { KEY_SECRET, rotateExchangeKey } from './exchange/key';
import { readSwarmState } from './exchange/state';
import { EXCHANGE_KEY, hasExchange } from './exchange/url';
import { recordSyncCompletion, requestFullDataRefresh } from './health/sync';
import { sweepWakeSettle } from './signals/wake';
import { wakeSettingsProblem } from './signals/wake-sources';
import { isSleepSource } from './ingest/sleep-source';
import { maybeRunSleepResearch } from './research/engine';
import { changeFromApp, type AppChange } from './otto/change';
import { runOttoCalendarSync } from './otto/calendar-sync';
import { syncSchoolMail } from './ingest/school-mail';
import { runSchoolMailSync } from './otto/school-mail-sync';
import { runHouseholdCheck } from './household/check';
import { configureLifeProvider } from './platform/providers';
import { sweepJudgeJobs } from './judges/queue';
import { usesLens } from './judges/trigger';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { requireOperator } from './platform/operator-auth';
import { answerQuestion, type QueuedBug } from './chat/rupert';
import { ChatTurn } from './chat/progress';
import { appendChatHistory } from './firestore/db';
import { withContext } from './platform/context';
import { resolveRunMode } from './platform/context';
import { runSpan } from './firestore/traces_v2';
import { handleSwarmSignal } from './swarm/signal';
import { acceptedWebhookSecrets } from './exchange/key';
import { operatorOverHttp } from './platform/operator-auth';
import { getPersonalEvents } from './gmail/calendar';
import { pollAllAdapters } from './ingest/environment-poll';
import { pollRing, backfillUltrahuman } from './ingest/ultrahuman';
import { repairLocationStops } from './ingest/location-repair';
import { ingestPrusaSnapshot, backfillPrintJobsFromReadings } from './ingest/prusa-jobs';
import { ingestAiUsage as ingestAiUsageImpl } from './ingest/ai-usage';
import { onRequest } from 'firebase-functions/v2/https';
import { handleHealthIngest } from './ingest/bridge';
import { handleHealthBackfill } from './ingest/backfill';
import { handleBodyDataIngest } from './ingest/body';
import { isBridgeAuthed } from './platform/bridge-auth';
import * as logger from 'firebase-functions/logger';
import { jobFailed, scheduledJob } from './platform/jobs';
import { onDocumentCreated, onDocumentWritten } from 'firebase-functions/v2/firestore';
import { randomUUID } from 'crypto';
import { RUNTIME_OPTIONS, ALL_SECRETS } from './config';
import { runBrainTick } from './brain/tick';
import { LANE_TIMEOUT_S, laneFor, shouldDispatchLong, takeFastLease, releaseFastLease, claimLongItem, settleLongItem, sweepLongLane } from './brain/lanes';
import { runLongItem, ensureWakeItem } from './brain/long-lane';
import { runSignalProcessor } from './signals/processor';
import { COL } from './firestore/collections';
import { settings } from './profile/settings';

import { workQuestion } from './platform/pm-analytics';

configureLifeProvider();
import { includePersonalWarehouse } from './platform/personal-warehouse';
includePersonalWarehouse();


export const signalProcessor = scheduledJob(
  'signalProcessor',
  {
    schedule: '*/2 * * * *',
    timeZone: settings.static.timezone,
    ...RUNTIME_OPTIONS,
    secrets: [...ALL_SECRETS],
  },
  async () => {
    try {
      const result = await runSignalProcessor();
      logger.info('signalProcessor complete', result);
    } catch (err: any) {
      jobFailed('signal processor', err);
      logger.error('signalProcessor failed', { err: err?.message });
    }
  }
);

async function drainFastLane(trigger: string): Promise<void> {
  const holder = `${trigger}:${randomUUID().slice(0, 8)}`;
  if (!(await takeFastLease(holder))) return;
  try {
    for (let pass = 0; pass < 3; pass++) {
      const result = await runBrainTick({ trigger, force: false });
      logger.info('fast lane: drain pass', { trigger, pass, ...result });
      if (result.skipped) break;
    }
  } finally {
    await releaseFastLease(holder);
  }
}

export const tickQueueFast = onDocumentCreated(
  { document: `${COL.tick_queue}/{id}`, ...RUNTIME_OPTIONS, timeoutSeconds: LANE_TIMEOUT_S.fast, secrets: [...ALL_SECRETS] },
  async (event) => {
    const item = event.data?.data();
    if (!item || laneFor(item) !== 'fast') return;
    try { await drainFastLane('on-write'); }
    catch (err: any) { logger.error('tickQueueFast failed — the schedule re-drains', { id: event.params.id, err: err?.message }); }
  }
);

export const tickQueueLong = onDocumentWritten(
  { document: `${COL.tick_queue}/{id}`, ...RUNTIME_OPTIONS, memory: '1GiB' as const, timeoutSeconds: LANE_TIMEOUT_S.long, secrets: [...ALL_SECRETS] },
  async (event) => {
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    const after  = event.data?.after?.exists  ? event.data.after.data()  : null;
    if (!shouldDispatchLong(before, after)) return;
    const id = event.params.id;
    const startedAt = Date.now();
    const claim = await claimLongItem(id);
    if (!claim) return;
    try {
      const result = await runLongItem(claim.data, { deadlineMs: startedAt + LANE_TIMEOUT_S.long * 1000 - 20_000 });
      await settleLongItem(id, { ok: true, result });
    } catch (err: any) {
      logger.error('long lane: item failed — the schedule retries it', { id, attempt: claim.attempt, err: err?.message });
      await settleLongItem(id, { ok: false, error: String(err?.message ?? err) });
    }
  }
);

export const scheduledBrainTick = scheduledJob(
  'scheduledBrainTick',
  {
    schedule: '*/2 * * * *',
    timeZone: settings.static.timezone,
    ...RUNTIME_OPTIONS,
    secrets: [...ALL_SECRETS],
  },
  async () => {
    try { await drainFastLane('scheduled'); }
    catch (err: any) { jobFailed('emptying the fast lane', err); logger.error('scheduledBrainTick: fast re-drain failed', { err: err?.message }); }
    try { await sweepLongLane(); }
    catch (err: any) { jobFailed('retrying the long lane', err); logger.error('scheduledBrainTick: long-lane sweep failed', { err: err?.message }); }
    try { await ensureWakeItem(); }
    catch (err: any) { jobFailed('wake safety net', err); logger.error('scheduledBrainTick: wake safety net failed', { err: err?.message }); }
    if (usesLens()) {
      try { await sweepJudgeJobs(); }
      catch (err: any) { jobFailed('judge sweep', err); logger.error('scheduledBrainTick: judge sweep failed', { err: err?.message }); }
    }
    await runTickSteps();
  }
);

export const registerDevice = onRequest(
  { ...RUNTIME_OPTIONS, invoker: 'public', secrets: ['BRIDGE_APP_SECRET'] },
  async (req, res) => {
    if (req.method !== 'POST') { res.sendStatus(405); return; }
    if (!(await isBridgeAuthed(req))) { res.sendStatus(401); return; }
    const { fcmToken, deviceModel } = req.body ?? {};
    if (typeof fcmToken !== 'string' || !/^\S{1,4096}$/.test(fcmToken) ||
        typeof deviceModel !== 'string' || !deviceModel.trim() || deviceModel.length > 256) {
      res.sendStatus(400);
      return;
    }
    await db.collection(COL.devices).doc('primary').set({
      fcmToken, deviceModel, updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    res.sendStatus(204);
  },
);

export const completeSync = onRequest(
  { ...RUNTIME_OPTIONS, invoker: 'public', secrets: ['BRIDGE_APP_SECRET'] },
  async (req, res) => {
    if (req.method !== 'POST') { res.sendStatus(405); return; }
    if (!(await isBridgeAuthed(req))) { res.sendStatus(401); return; }
    const recorded = await recordSyncCompletion(req.body);
    res.sendStatus(recorded ? 204 : 400);
  },
);

export const ingestHealth = onRequest(
  {
    ...RUNTIME_OPTIONS,
    invoker: 'public',
    secrets: ['BRIDGE_APP_SECRET', 'GOOGLE_PLACES_API_KEY'],
  },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).send('POST only'); return; }
    if (!(await isBridgeAuthed(req))) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const result = await handleHealthIngest(req);
      res.status(result.status ?? 200).json(result.body ?? result);
    } catch (err: any) {
      logger.error('ingestHealth error', { err: err?.message });
      res.status(500).json({ ok: false, error: err?.message });
    }
  }
);

export const backfillHealth = onRequest(
  {
    ...RUNTIME_OPTIONS,
    invoker: 'public',
    secrets: ['BRIDGE_APP_SECRET'],
    timeoutSeconds: 300,
  },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).send('POST only'); return; }
    if (!(await isBridgeAuthed(req))) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const result = await handleHealthBackfill(req);
      res.status(result.status ?? 200).json(result.body ?? result);
    } catch (err: any) {
      logger.error('backfillHealth error', { err: err?.message });
      res.status(500).json({ ok: false, error: err?.message });
    }
  }
);

export const ingestBodyData = onRequest(
  { ...RUNTIME_OPTIONS, invoker: 'public', secrets: ['BRIDGE_APP_SECRET'] },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).send('POST only'); return; }
    if (!(await isBridgeAuthed(req))) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const result = await handleBodyDataIngest(req);
      res.status(result.status).json(result.body);
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message });
    }
  }
);

function etDate(offsetDays = 0): string {
  const now = new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: settings.static.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export const pollUltrahuman = scheduledJob(
  'pollUltrahuman',
  {
    ...RUNTIME_OPTIONS,
    schedule:  '*/2 * * * *',
    timeZone:  settings.static.timezone,
    secrets:   ['ULTRAHUMAN_API_KEY'],
    timeoutSeconds: 120,
  },
  async () => {
    const full = new Date().getMinutes() === 0;
    const dates = full ? [etDate(-1), etDate(0)] : [etDate(0)];
    const results = await pollRing(dates, { lightOnly: !full });
    logger.info('pollUltrahuman: done', { full, results });
  }
);

export const ultrahumanBackfill = onRequest(
  {
    ...RUNTIME_OPTIONS,
    invoker: 'public',
    secrets: ['ULTRAHUMAN_API_KEY', 'BRIDGE_APP_SECRET'],
    timeoutSeconds: 540,
  },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).json({ error: 'POST only' }); return; }
    if (!(await isBridgeAuthed(req))) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { start, end } = (req.body ?? {}) as { start?: string; end?: string };
    if (!start || !end || !/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) {
      res.status(400).json({ error: 'start and end (YYYY-MM-DD) required' }); return;
    }
    try {
      const results = await backfillUltrahuman(start, end);
      res.json({ ok: true, days: results.length, results });
    } catch (err: any) {
      logger.error('ultrahumanBackfill error', { err: err?.message });
      res.status(500).json({ ok: false, error: err?.message });
    }
  }
);

export const pollEnvironment = scheduledJob(
  'pollEnvironment',
  {
    schedule: '*/2 * * * *',
    timeZone: settings.static.timezone,
    ...RUNTIME_OPTIONS,
    secrets: ['OPENWEATHER_API_KEY', ...settings.githubAccounts.map(a => a.secret), 'PRUSA_REFRESH_TOKEN'],
  },
  async () => {
    try {
      const results = await pollAllAdapters();
      logger.info('pollEnvironment complete', { count: results.length, results });
    } catch (err: any) {
      jobFailed('polling the feeds', err);
      logger.error('pollEnvironment failed', { err: err?.message });
    }
  }
);
export const ingestAiUsage = onRequest(
  { ...RUNTIME_OPTIONS, secrets: ['BRIDGE_APP_SECRET'], invoker: 'public' },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).send('POST only'); return; }
    if (!(await isBridgeAuthed(req))) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try { res.json({ ok: true, usage: await ingestAiUsageImpl(req.body) }); }
    catch (e: any) { res.status(400).json({ ok: false, error: String(e?.message ?? e).slice(0, 200) }); }
  }
);

export const locationStopRepair = onRequest(
  { ...RUNTIME_OPTIONS, invoker: 'public', secrets: ['BRIDGE_APP_SECRET', 'GOOGLE_PLACES_API_KEY'], timeoutSeconds: 540, memory: '1GiB' },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).json({ error: 'POST only' }); return; }
    if (!(await isBridgeAuthed(req))) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { from, to, dryRun, approvedPlanHash } = (req.body ?? {}) as { from?: string; to?: string; dryRun?: boolean; approvedPlanHash?: string };
    try {
      res.json(await repairLocationStops({ from: String(from ?? ''), to: String(to ?? ''), dryRun: dryRun !== false, approvedPlanHash }));
    } catch (err: any) {
      logger.error('locationStopRepair error', { err: err?.message });
      res.status(500).json({ ok: false, error: err?.message });
    }
  }
);

export const ingestPrusa = onRequest(
  { ...RUNTIME_OPTIONS, invoker: 'public', secrets: ['BRIDGE_APP_SECRET'] },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).json({ error: 'POST only' }); return; }

    if (!(await isBridgeAuthed(req))) { res.status(401).json({ error: 'Unauthorized' }); return; }

    try {
      const { printerState, currentJob, recentJobs } = req.body as {
        printerState?: string;
        currentJob?:  { fileName?: string; state?: string; progress?: number; timeElapsed?: number; timeRemaining?: number };
        recentJobs?:  { fileName: string; state: string; finishedAt?: string; durationSecs?: number }[];
      };

      const { completed } = await ingestPrusaSnapshot({ printerState, currentJob, recentJobs });

      logger.info('ingestPrusa ok', { prints: completed, state: printerState });
      res.json({ ok: true });
    } catch (err: any) {
      logger.error('ingestPrusa error', { err: err?.message });
      res.status(500).json({ ok: false, error: err?.message });
    }
  }
);

export const backfillPrintJobs = onRequest(
  { ...RUNTIME_OPTIONS, timeoutSeconds: 300, secrets: ['BRIDGE_APP_SECRET'], invoker: 'public' },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).json({ error: 'POST only' }); return; }
    if (!(await isBridgeAuthed(req))) { res.status(401).json({ error: 'Unauthorized' }); return; }

    try {
      const { totalDocs, totalJobs } = await backfillPrintJobsFromReadings();

      logger.info('backfillPrintJobs complete', { totalDocs, totalJobs });
      res.json({ ok: true, totalDocs, totalJobs });
    } catch (err: any) {
      logger.error('backfillPrintJobs failed', { err: err?.message });
      res.status(500).json({ ok: false, error: err?.message });
    }
  }
);

export const getPersonalCalendar = onRequest(
  {
    ...RUNTIME_OPTIONS,
    invoker: 'public',
    secrets: ['PERSONAL_GMAIL_CLIENT_ID', 'PERSONAL_GMAIL_CLIENT_SECRET', 'PERSONAL_GMAIL_REFRESH_TOKEN'],
    cors: settings.calendarOrigins,
  },
  async (req, res) => {
    if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
    if (!(await operatorOverHttp(req, res))) return;
    try {
      const days   = parseInt(req.query['days'] as string ?? '7') || 7;
      const events = await getPersonalEvents(days);
      res.json({ ok: true, events, fetchedAt: new Date().toISOString() });
    } catch (err: any) {
      logger.error('getPersonalCalendar failed', { err: err?.message });
      res.status(500).json({ ok: false, error: err?.message });
    }
  }
);

// Only the Exchange calls this, and only with one is there another agent to watch below.
export const swarmSignal = hasExchange ? onRequest(
  { ...RUNTIME_OPTIONS, invoker: 'public', secrets: settings.subscriberSecretNames },
  async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).json({ error: 'Method not allowed' });
      return;
    }
    const { runMode, runModeReason } = resolveRunMode(req.headers, 'rupert-exchange');
    const result = await runSpan(
      { entryPoint: 'swarm/swarmSignal', projectId: 'rupert-life', runMode, runModeReason,
        context: { trigger: 'swarm' }, tags: ['swarm', 'signal'] },
      async () => handleSwarmSignal(
        req.body,
        await acceptedWebhookSecrets(req.headers['x-webhook-secret'] as string | undefined),
        req.headers['x-webhook-secret'] as string | undefined,
      ),
    );
    res.status(result.ok ? 200 : result.error === 'Unauthorized' ? 401 : 400).json(result);
  }
) : undefined;

export const chatWithRupert = onCall(
  { ...RUNTIME_OPTIONS, timeoutSeconds: 540, secrets: [...ALL_SECRETS] },
  async (req) => {
    requireOperator(req.auth);
    const { message, history, sessionId, cardContext, requestId } = req.data as {

      requestId?: string;
      message:   string;
      history?:  { role: 'user' | 'assistant'; content: string; sentAt?: string; transient?: boolean }[];
      sessionId?: string;

      cardContext?: { kind?: string; title?: string; text?: string };
    };
    if (!message?.trim()) throw new HttpsError('invalid-argument', 'message is required.');
    const question = workQuestion(message, req.data?.targetAgent);
    const card = cardContext?.title || cardContext?.text
      ? `[${settings.operatorName} is replying to this ${String(cardContext.kind ?? 'card').slice(0, 40)} card: "${String(cardContext.title ?? '').slice(0, 200)}"]\n${String(cardContext.text ?? '').slice(0, 3000)}\n\n[${settings.possessivePronoun[0].toUpperCase()+settings.possessivePronoun.slice(1)} message]\n`
      : '';

    const turnRequestId = typeof requestId === 'string' && /^[\w-]{8,64}$/.test(requestId) ? requestId : null;
    const turn = new ChatTurn(turnRequestId);
    const pmEnabled = process.env.LIFE_PM_ANALYTICS === 'true';
    turn.start(pmEnabled ? '' : message);
    const operator = { text: message.trim(), at: new Date().toISOString(), turnId: turnRequestId ?? `turn-${randomUUID()}` };
    let result: { text: string; bug?: QueuedBug; transient?: true };
    let temporary = question !== undefined || !!history?.some(m => m?.transient);
    const onTemporary = () => { temporary = true; turn.temporary(); };
    try {
      result = await withContext(
        { correlationId: randomUUID(), runMode: 'production', entryPoint: 'chat/chatWithRupert', startedAt: new Date().toISOString() },
        () => answerQuestion(card + message.trim(), history ?? [], 'dashboard', sessionId, { onStep: s => turn.step(s), onTemporary, operator, pmRequested: question !== undefined }),
      );
      if (result.transient) {
        turn.done('', {transient:true});
        return {reply:result.text,text:result.text,transient:true};
      }
      // The whole question: a dashboard that closed before the answer puts it back in the saved chat from here.
      turn.done(result.text, { message: message.trim(), ...(result.bug ? {bug:result.bug} : {}) });
    } catch (err: any) {
      turn.fail(String(err?.message ?? err), temporary ? { transient: true } : { transient: false, message: message.trim() });
      logger.error('chatWithRupert: answerQuestion failed', { err: err?.message });
      throw new HttpsError('internal', err?.message ?? 'Unknown error');
    }

    appendChatHistory('dashboard', [
      { role: 'user',      content: message.trim() },
      { role: 'assistant', content: result.text },
    ]).catch(err => logger.warn('appendChatHistory failed', { err: err?.message }));

    return { reply: result.text, text: result.text, ...(result.bug ? { bug: result.bug } : {}) };
  }
);
export const bridgeChat = onRequest(
  { ...RUNTIME_OPTIONS, timeoutSeconds: 120, secrets: [...ALL_SECRETS], invoker: 'public' },
  async (req, res) => {
    res.set('Access-Control-Allow-Origin', '*');
    if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
    if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }

    if (!(await isBridgeAuthed(req))) { res.status(401).json({ error: 'Unauthorized' }); return; }

    const { message, history, surface, sessionId } = req.body as {
      message:   string;
      history?:  { role: 'user' | 'assistant'; content: string }[];
      surface?:  string;
      sessionId?: string;
    };

    if (!message?.trim()) {
      res.status(400).json({ error: 'message is required' });
      return;
    }

    const question = workQuestion(message, req.body.targetAgent);
    const BRIDGE_SURFACES = new Set(['bridge-app', 'android-auto']);
    const chatSource = BRIDGE_SURFACES.has(String(surface)) ? String(surface) : 'bridge-app';

    const { runMode, runModeReason } = resolveRunMode(req.headers);
    try {
      const result = await runSpan(
        { entryPoint: 'chat/bridgeChat', projectId: 'rupert-life', runMode, runModeReason,
          context: { trigger: 'http' }, tags: ['chat', 'bridge'] },
        () => answerQuestion(message.trim(), history ?? [], chatSource, sessionId, {pmRequested: question !== undefined}),
      );
      if (result.transient) {
        res.set('Cache-Control','no-store');
        res.json({text:result.text,transient:true});
        return;
      }
      appendChatHistory('bridge-app', [
        { role: 'user',      content: message.trim() },
        { role: 'assistant', content: result.text },
      ]).catch(err => logger.warn('bridgeChat: appendChatHistory failed', { err: err?.message }));
      res.json({ text: result.text });
    } catch (err: any) {
      logger.error('bridgeChat: answerQuestion failed', { err: err?.message });
      res.status(500).json({ error: err?.message ?? 'Unknown error' });
    }
  }
);

export const scheduledDataRefresh = scheduledJob(
  'scheduledDataRefresh',
  {
    schedule: '*/15 * * * *',
    timeZone: settings.static.timezone,
    ...RUNTIME_OPTIONS,
    secrets: [...ALL_SECRETS],
  },
  async () => {
    try {
      const refresh = await requestFullDataRefresh();
      const wake = await sweepWakeSettle();
      await maybeRunSleepResearch().catch(err => { jobFailed('sleep research', err); logger.error('maybeRunSleepResearch failed', { err: err?.message }); });
      await runOttoCalendarSync().catch(err => { jobFailed('Otto\'s calendar sync', err); logger.error('runOttoCalendarSync failed', { err: err?.message }); });
      await syncSchoolMail().catch(err => { jobFailed('reading school mail', err); logger.error('syncSchoolMail failed', { err: err?.message }); });
      await runSchoolMailSync().catch(err => { jobFailed('school mail to Otto', err); logger.error('runSchoolMailSync failed', { err: err?.message }); });
      const household = await runHouseholdCheck().catch(err => { jobFailed('household check', err); return { checked: false, reason: `failed: ${err?.message}`, pushed: 0 }; });
      logger.info('scheduledDataRefresh complete', { refresh, wake, household });
    } catch (err: any) {
      jobFailed('data refresh', err);
      logger.error('scheduledDataRefresh failed', { err: err?.message });
    }
  }
);

import { markQuestionAnswered } from './miner/questions';
import { processCardReply as processCardReplyImpl } from './brain/profile-reply';

export const processCardReply = onCall(
  { ...RUNTIME_OPTIONS, secrets: [...ALL_SECRETS] },
  async ({ data, auth }) => {
    requireOperator(auth);
    const card = (data?.cardContext ?? {}) as { kind?: string; title?: string; text?: string; ref?: string; questionId?: string };
    const message = String(data?.message ?? '').trim(), reply = String(data?.reply ?? '').trim();
    if (!message || !(card.title || card.text)) throw new HttpsError('invalid-argument', 'cardContext + message required');
    const applied = await processCardReplyImpl({ card: { kind: String(card.kind ?? 'card'), title: String(card.title ?? ''), text: String(card.text ?? ''), ref: card.ref },
      message, reply, sessionId: typeof data?.sessionId === 'string' ? data.sessionId : undefined });

    if (card.questionId) await markQuestionAnswered(card.ref, card.questionId, message).catch(e => logger.warn('markQuestionAnswered failed', { err: e?.message }));
    return { applied };
  }
);

import { extractVoice } from './voices/extractor';
import { saveVoiceDoc, getVoiceDoc } from './voices/schema';
import { publishVoice } from './voices/publisher';
import type { VoiceId, VoiceDoc } from './voices/schema';
import { extractNarrative } from './narrative/extractor';
import type { NarrativeId } from './narrative/schema';
import { db } from './firestore/admin';
export const voiceExtractBootstrap = onCall(
  {
    ...RUNTIME_OPTIONS,
    timeoutSeconds: 300,
    memory: '512MiB',
    secrets: [...ALL_SECRETS],
  },
  async (request) => {
    requireOperator(request.auth);

    const voiceId = request.data?.voiceId as VoiceId | undefined;
    if (!voiceId || ![settings.personalVoiceId, settings.professionalVoiceId].includes(voiceId)) {
      throw new HttpsError('invalid-argument', `voiceId must be ${settings.personalVoiceId} or ${settings.professionalVoiceId}`);
    }

    try {
      const doc = await extractVoice(voiceId, db);
      logger.info('voiceExtractBootstrap: complete', { voiceId, version: doc.version });
      return { ok: true, voiceId, version: doc.version, gcsUri: doc.skills_bucket_path };
    } catch (err: any) {
      logger.error('voiceExtractBootstrap: failed', { voiceId, err: err?.message });
      throw new HttpsError('internal', err?.message ?? 'Voice extraction failed');
    }
  }
);

export const republishVoice = onCall(
  { ...RUNTIME_OPTIONS, secrets: EXCHANGE_KEY },
  async (request) => {
    requireOperator(request.auth);

    const voiceId = request.data?.voiceId as VoiceId | undefined;
    if (!voiceId || ![settings.personalVoiceId, settings.professionalVoiceId].includes(voiceId)) {
      throw new HttpsError('invalid-argument', `voiceId must be ${settings.personalVoiceId} or ${settings.professionalVoiceId}`);
    }

    const doc = await getVoiceDoc(db, voiceId);
    if (!doc) throw new HttpsError('not-found', `Voice ${voiceId} not found — run bootstrap first`);

    const now = new Date().toISOString();
    const updated: VoiceDoc = {
      ...doc,
      version:         doc.version + 1,
      last_modified_at: now,
      last_modified_by: 'human',
      modification_history: [
        ...doc.modification_history,
        { timestamp: now, modified_by: 'human', summary: 'Manual republish from Voice tab' },
      ],
    };

    await saveVoiceDoc(db, updated);
    const gcsUri = await publishVoice(updated);

    const final: VoiceDoc = { ...updated, skills_bucket_path: gcsUri, last_published_at: now };
    await saveVoiceDoc(db, final);

    logger.info('republishVoice: complete', { voiceId, version: final.version, gcsUri });
    return { ok: true, voiceId, version: final.version, gcsUri };
  }
);

export const approveVoice = onCall(
  { ...RUNTIME_OPTIONS, secrets: [...ALL_SECRETS] },
  async (request) => {
    requireOperator(request.auth);

    const { voiceId, approved } = request.data as { voiceId: VoiceId; approved: boolean };
    if (!voiceId) throw new HttpsError('invalid-argument', 'voiceId required');

    const doc = await getVoiceDoc(db, voiceId);
    if (!doc) throw new HttpsError('not-found', `Voice ${voiceId} not found`);

    const now     = new Date().toISOString();
    const updated: VoiceDoc = {
      ...doc,
      status:           approved ? 'approved' : 'draft',
      last_modified_at: now,
      last_modified_by: 'human',
      modification_history: [
        ...doc.modification_history,
        { timestamp: now, modified_by: 'human', summary: approved ? 'Approved for agent use' : 'Reverted to draft' },
      ],
    };

    await saveVoiceDoc(db, updated);

    const gcsUri = await publishVoice(updated);
    await saveVoiceDoc(db, { ...updated, skills_bucket_path: gcsUri, last_published_at: now });

    logger.info('approveVoice: status updated', { voiceId, approved });
    return { ok: true, voiceId, status: updated.status };
  }
);

export const newsNoveltyExtractBootstrap = onCall(
  {
    ...RUNTIME_OPTIONS,
    timeoutSeconds: 120,
    secrets: [...ALL_SECRETS],
  },
  async (request) => {
    requireOperator(request.auth);
    const { scoreNovelty } = await import('./news/curator');
    try {

      const result = await scoreNovelty(
        'Anthropic releases Claude 5 Opus with new tool-use benchmarks',
        'Anthropic announced Claude 5 Opus today, showing significant improvements on SWE-Bench and TAU-Bench. The new model achieves 74.5% on SWE-Bench Verified.',
        [
          { title: 'OpenAI ships GPT-5', createdAt: '2026-07-05' },
          { title: 'Google announces Gemini 3', createdAt: '2026-07-04' },
        ],
        'ai-model-releases',
        `smoke-${Date.now()}`,
      );
      logger.info('newsNoveltyExtractBootstrap: complete', { score: result.noveltyScore });
      return { ok: true, noveltyScore: result.noveltyScore, newInformation: result.newInformation };
    } catch (err: any) {
      logger.error('newsNoveltyExtractBootstrap: failed', { err: err?.message });
      throw new HttpsError('internal', err?.message ?? 'News novelty smoke failed');
    }
  }
);

export const narrativeExtractBootstrap = onCall(
  {
    ...RUNTIME_OPTIONS,
    timeoutSeconds: 300,
    memory: '512MiB',
    secrets: [...ALL_SECRETS],
  },
  async (request) => {
    requireOperator(request.auth);

    const narrativeId = (request.data?.narrativeId ?? settings.professionalVoiceId) as NarrativeId;
    if (![settings.personalVoiceId, settings.professionalVoiceId].includes(narrativeId)) {
      throw new HttpsError('invalid-argument', `narrativeId must be ${settings.personalVoiceId} or ${settings.professionalVoiceId}`);
    }

    try {
      const doc = await extractNarrative(narrativeId, db);
      logger.info('narrativeExtractBootstrap: complete', {
        narrativeId, version: doc.version, gcsUri: doc.skills_bucket_path,
      });
      return { ok: true, narrativeId, version: doc.version, gcsUri: doc.skills_bucket_path };
    } catch (err: any) {
      logger.error('narrativeExtractBootstrap: failed', { narrativeId, err: err?.message });
      throw new HttpsError('internal', err?.message ?? 'Narrative extraction failed');
    }
  }
);

import { buildAndEmitLifeStatus } from './exchange/life-status';
export const lifeStatusHeartbeat = scheduledJob(
  'lifeStatusHeartbeat',
  {
    schedule: '*/15 * * * *',
    timeZone: settings.static.timezone,
    ...RUNTIME_OPTIONS,
    secrets: [...ALL_SECRETS],
  },
  async () => {
    try {
      await buildAndEmitLifeStatus();
    } catch (err: any) {
      jobFailed('status report', err);
      logger.error('lifeStatusHeartbeat failed', { err: err?.message });
    }
  }
);

export const pollNow = onRequest(
  {
    ...RUNTIME_OPTIONS,
    invoker: 'public',
    secrets: [...ALL_SECRETS],
    cors: [settings.dashboardOrigin, 'http://localhost:5000'],
  },
  async (req, res) => {
    if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
    if (!(await operatorOverHttp(req, res))) return;
    if (req.method !== 'POST') { res.status(405).send('POST only'); return; }
    try {
      const results = await pollAllAdapters();

      try {
        await runSignalProcessor();
      } catch (err: any) {
        logger.error('pollNow: signal processor failed', { err: err?.message });
      }
      res.json({ ok: true, count: results.length, results });
    } catch (err: any) {
      logger.error('pollNow failed', { err: err?.message });
      res.status(500).json({ ok: false, error: err?.message });
    }
  }
);
export const brainTickNow = onRequest(
  {
    ...RUNTIME_OPTIONS,
    secrets: [...ALL_SECRETS],
    cors: [settings.dashboardOrigin, 'http://localhost:5000'],
  },
  async (req, res) => {
    if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
    if (!(await operatorOverHttp(req, res))) return;
    if (req.method !== 'POST') { res.status(405).send('POST only'); return; }
    try {
      const refresh = await requestFullDataRefresh();
      logger.info('brainTickNow: pre-tick refresh', { refresh });
      const result = await runBrainTick({ trigger: 'manual', force: true });
      res.json({ ok: true, refresh, ...result });
    } catch (err: any) {
      logger.error('brainTickNow failed', { err: err?.message });
      res.status(500).json({ ok: false, error: err?.message });
    }
  }
);
export const scoreInsight = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async (req) => {
    requireOperator(req.auth);
    const { insightId, score } = req.data as { insightId: string; score: -1 | 0 | 1 };
    if (!insightId || ![-1, 0, 1].includes(score)) {
      throw new HttpsError('invalid-argument', 'insightId and score (-1|0|1) required.');
    }
    try {
      await updateInsightScore(insightId, score);
      return { ok: true };
    } catch (err: any) {
      throw new HttpsError('internal', err?.message ?? 'Failed to score insight');
    }
  }
);
export const seedSignals = onRequest(
  { ...RUNTIME_OPTIONS, secrets: ['BRIDGE_APP_SECRET'] },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).send('POST only'); return; }
    if (!(await isBridgeAuthed(req))) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const existingSnap = await db.collection(COL.signals).get();
      const existingNames = new Set(existingSnap.docs.map(d => (d.data() as any).name as string));

      const signals = [
        {
          name: 'Solar Storm Alert',
          description: settings.solarDescription,
          status: 'active' as const,
          triggerType: 'timer' as const,
          intervalMinutes: 30,
          dataSources: ['noaa-kp', 'noaa-bz', 'solar-wind'],

          prompt: 'Assess the current geomagnetic state (Kp, Bz direction, solar wind speed, X-ray class) against the operator\'s configured thresholds provided at reasoning time. Report severity per those thresholds — not textbook/standard storm levels.',
          alertConditions: [
            { channel: 'push' as const, description: 'a configured warning/critical threshold fired' },
            { channel: 'brief' as const, description: 'a configured info threshold fired, or a notable trend' },
          ],
        },
        {
          name: 'Weather Advisory',
          description: settings.weatherDescription,
          status: 'active' as const,
          triggerType: 'timer' as const,
          intervalMinutes: 120,
          dataSources: ['openweather', 'openweather-pressure'],
          prompt: 'Has the weather changed significantly or are there conditions worth flagging? Note precipitation chances, temperature swings, severe conditions, or anything that would change plans. Skip if conditions are stable and unremarkable.',
          alertConditions: [
            { channel: 'push' as const, description: 'Severe weather, precipitation, or major temperature change (a configured warning/critical threshold fired)' },
            { channel: 'brief' as const, description: 'Notable forecast changes for the next 24h (a configured info threshold fired)' },
          ],
        },
        {
          name: 'Morning Routine',
          description: settings.wakeDescription,
          status: 'active' as const,
          triggerType: 'event' as const,
          intervalMinutes: 0,
          eventTriggers: ['wake_detected' as const],
          dataSources: ['sleep', 'hrv', 'daily', 'noaa-kp', 'noaa-bz', 'openweather'],
          prompt: settings.wakePrompt,
          alertConditions: [
            { channel: 'brief' as const, description: 'Morning recovery summary delivered at wake time' },
          ],
        },
        {
          name: 'Sleep Quality',
          description: 'Evaluates each night\'s sleep against thresholds for score, duration, and stage composition.',
          status: 'active' as const,
          triggerType: 'event' as const,
          intervalMinutes: 0,
          eventTriggers: ['wake_detected' as const],
          dataSources: ['sleep'],
          prompt: '',
          alertConditions: [
            { channel: 'brief' as const, description: 'Poor sleep score, short duration, or low deep/REM (a configured warning/info threshold fired)' },
            { channel: 'push' as const, description: 'Critical sleep (a configured critical threshold fired)' },
          ],
        },
        {
          name: 'HRV Analysis',
          description: 'Compares daily HRV against the 7-day rolling baseline to detect recovery stress.',
          status: 'active' as const,
          triggerType: 'event' as const,
          intervalMinutes: 0,
          eventTriggers: ['wake_detected' as const],
          dataSources: ['hrv'],
          prompt: '',
          alertConditions: [
            { channel: 'brief' as const, description: 'HRV below baseline (a configured warning/info threshold fired)' },
            { channel: 'push' as const, description: 'HRV critically low (a configured critical threshold fired)' },
          ],
        },
        {
          name: 'Daily Metrics',
          description: 'Tracks daily activity (steps, resting HR) and flags goal attainment or anomalies.',
          status: 'active' as const,
          triggerType: 'timer' as const,
          intervalMinutes: 60,
          dataSources: ['daily'],
          prompt: '',
          alertConditions: [
            { channel: 'brief' as const, description: 'Steps goal reached, low activity, or resting HR anomaly' },
          ],
        },
        {

          name: 'Wake Detection',
          description: 'How Rupert decides you are up, which starts the morning card. Choose what tells him, then set its limits.',
          status: 'active' as const,
          triggerType: 'event' as const,
          intervalMinutes: 0,
          dataSources: ['sleep', 'daily'],
          prompt: '',
          alertConditions: [],
        },
      ];

      const toCreate = signals.filter(s => !existingNames.has(s.name));
      const ids = await Promise.all(toCreate.map(s => createSignal(s)));
      res.json({ ok: true, created: ids.length, ids, skipped: signals.length - toCreate.length });
    } catch (err: any) {
      logger.error('seedSignals failed', { err: err?.message });
      res.status(500).json({ ok: false, error: err?.message });
    }
  }
);
export const getBrainInsights = onRequest(
  { ...RUNTIME_OPTIONS, secrets: ['BRIDGE_APP_SECRET'], invoker: 'public' },
  async (req, res) => {
    if (!(await isBridgeAuthed(req))) { res.status(401).json({ error: 'Unauthorized' }); return; }

    const snap = await db.collection(COL.feed)
      .orderBy('createdAt', 'desc')
      .limit(5)
      .get();

    const insights = snap.docs.map(d => {
      const x = d.data();
      return { title: x.title ?? '', message: x.body ?? '', category: x.category ?? null, pushed: x.pushed ?? false };
    });

    const lastTick = (await db.collection(COL.scheduledJobs).doc('scheduledBrainTick').get()).get('lastRunAt') as number | undefined;
    const lastTickAt = lastTick ? new Date(lastTick).toISOString() : null;
    const lastInsightAt = (snap.docs[0]?.data()?.createdAt as admin.firestore.Timestamp | undefined)?.toDate()?.toISOString() ?? null;
    res.json({ insights, lastTickAt, lastInsightAt });
  }
);
export const getNotificationLog = onRequest(
  { ...RUNTIME_OPTIONS, secrets: ['BRIDGE_APP_SECRET'], invoker: 'public' },
  async (req, res) => {
    if (!(await isBridgeAuthed(req))) { res.status(401).json({ error: 'Unauthorized' }); return; }

    const snap = await db.collection(COL.notificationLog)
      .orderBy('deliveredAt', 'desc')
      .limit(50)
      .get();

    const items = snap.docs.map(doc => ({
      id:          doc.id,
      channel:     doc.get('channel') ?? '',
      content:     doc.get('content') ?? '',
      trigger:     doc.get('trigger') ?? '',
      deliveredAt: (doc.data()?.deliveredAt as admin.firestore.Timestamp | undefined)?.toDate()?.toISOString() ?? null,
    }));

    res.json({ items });
  }
);
export const checkReminders = scheduledJob(
  'checkReminders',
  { schedule: 'every 5 minutes', timeZone: settings.static.timezone, ...RUNTIME_OPTIONS, secrets: [] },
  async () => {
    try {
      const pending = await getPendingReminders();
      for (const reminder of pending) {
        try {
          await deliver({ madeBy: byModel('life.chat-response-v1'), source: 'reminders', title: '⏰ Reminder', body: reminder.message });
          await markReminderNotified(reminder.id);
        } catch (err: any) {
          jobFailed('delivering a reminder', err);
          logger.warn('Failed to deliver reminder', { id: reminder.id, err: err?.message });
        }
      }
    } catch (err: any) {
      jobFailed('checking reminders', err);
      logger.error('checkReminders failed', { err: err?.message });
    }
  }
);
export const seedResearchProgram = onRequest(
  { ...RUNTIME_OPTIONS, secrets: ['BRIDGE_APP_SECRET'] },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).send('POST only'); return; }
    if (!(await isBridgeAuthed(req))) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const programId = await seedHrvSolarProgram();
      res.json({ ok: true, programId });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message });
    }
  }
);
export const seedResearchProjectsFn = onRequest(
  { ...RUNTIME_OPTIONS, secrets: ['BRIDGE_APP_SECRET'] },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).send('POST only'); return; }
    if (!(await isBridgeAuthed(req))) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const result = await seedResearchProjects();
      res.json({ ok: true, ...result });
    } catch (err: any) {
      logger.error('seedResearchProjectsFn failed', { err: err?.message });
      res.status(500).json({ ok: false, error: err?.message });
    }
  }
);
export const seedProfileData = onRequest(
  { ...RUNTIME_OPTIONS, secrets: ['BRIDGE_APP_SECRET'] },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).send('POST only'); return; }
    if (!(await isBridgeAuthed(req))) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const result = await seedProfile();
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message });
    }
  }
);
export const flagLearningEntryFn = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async (req) => {
    requireOperator(req.auth);
    const { id } = req.data as { id: string };
    if (!id) throw new HttpsError('invalid-argument', 'id is required.');
    try {
      await flagLearningEntry(id);
      return { ok: true };
    } catch (err: any) {
      throw new HttpsError('internal', err?.message ?? 'Failed to flag entry');
    }
  }
);
export const getSwarmState = onRequest(
  { ...RUNTIME_OPTIONS, invoker: 'public', secrets: EXCHANGE_KEY },
  async (req, res) => {
    res.set('Access-Control-Allow-Origin', settings.dashboardOrigin);
    res.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Authorization');
    if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
    if (!(await operatorOverHttp(req, res))) return;
    if (req.method !== 'GET') { res.status(405).json({ error: 'Method not allowed' }); return; }

    try {
      const { status, data } = await readSwarmState();
      res.status(status).json(data);
    } catch (err: any) {
      logger.error('getSwarmState proxy failed', { err: err?.message });
      res.status(502).json({ error: 'Failed to reach SwarmExchange' });
    }
  }
);
export const seedScripts = onRequest(
  { ...RUNTIME_OPTIONS, secrets: ['BRIDGE_APP_SECRET'] },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).send('POST only'); return; }
    if (!(await isBridgeAuthed(req))) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const created: { signalName: string; scriptId: string }[] = [];

      const signalsSnap = await db.collection(COL.signals)
        .where('status', '==', 'active')
        .get();

      const signals = signalsSnap.docs.map(d => ({ id: d.id, ...d.data() } as any));

      const SIGNAL_SCRIPT_MAP: { signalName: string; template: typeof WEATHER_SCRIPT_TEMPLATE }[] = [
        { signalName: 'Weather Advisory',  template: WEATHER_SCRIPT_TEMPLATE },
        { signalName: 'Solar Storm Alert', template: SOLAR_SCRIPT_TEMPLATE },
        { signalName: 'Sleep Quality',     template: SLEEP_QUALITY_SCRIPT_TEMPLATE },
        { signalName: 'HRV Analysis',      template: HRV_ANALYSIS_SCRIPT_TEMPLATE },
        { signalName: 'Daily Metrics',     template: DAILY_METRICS_SCRIPT_TEMPLATE },
        { signalName: 'Wake Detection',    template: WAKE_DETECTION_SCRIPT_TEMPLATE },
      ];

      const seeds: { signal: any; template: typeof WEATHER_SCRIPT_TEMPLATE }[] = [];
      for (const { signalName, template } of SIGNAL_SCRIPT_MAP) {
        const signal = signals.find((s: any) => s.name === signalName);
        if (signal) seeds.push({ signal, template });
        else logger.warn('seedScripts: signal not found, skipping', { signalName });
      }

      for (const { signal, template } of seeds) {

        const existing = await db.collection(COL.scripts)
          .where('ownerId', '==', signal.id)
          .where('functionName', '==', template.functionName)
          .get();

        let scriptId: string;
        if (!existing.empty) {
          scriptId = existing.docs[0].id;

          logger.info('seedScripts: exists — thresholds/config left untouched (PWA is canon)', { signalName: signal.name, scriptId });
        } else {
          scriptId = await saveScript({ ...template, ownerId: signal.id });
          created.push({ signalName: signal.name, scriptId });
          logger.info('seedScripts: created (empty thresholds — set them in the PWA)', { signalName: signal.name, scriptId });
        }

        const currentIds: string[] = signal.scriptIds ?? [];
        if (!currentIds.includes(scriptId)) {
          await db.collection(COL.signals).doc(signal.id).update({ scriptIds: [...currentIds, scriptId] });
          logger.info('seedScripts: wired scriptId onto signal', { signalName: signal.name, scriptId });
        }
      }

      res.json({ ok: true, created });
    } catch (err: any) {
      logger.error('seedScripts failed', { err: err?.message });
      res.status(500).json({ ok: false, error: err?.message });
    }
  }
);
export const seedTickConfigFn = onRequest(
  { ...RUNTIME_OPTIONS, secrets: ['BRIDGE_APP_SECRET'] },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).send('POST only'); return; }
    if (!(await isBridgeAuthed(req))) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const created = await seedTickConfig();
      res.json({ ok: true, created });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message });
    }
  }
);
export const enqueueItem = onRequest(
  { ...RUNTIME_OPTIONS, invoker: 'public', secrets: ['BRIDGE_APP_SECRET'] },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).json({ error: 'POST only' }); return; }
    if (!(await isBridgeAuthed(req))) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const { source, category, severity, payload, summary, batchKey } = req.body;
      if (!source?.type || !category || !severity || !summary) {
        res.status(400).json({ error: 'source.type, category, severity, summary required' }); return;
      }
      const id = await writeQueueItem({ source, category, severity, payload: payload ?? {}, summary, batchKey });
      res.json({ ok: true, id });
    } catch (err: any) {
      logger.error('enqueueItem failed', { err: err?.message });
      res.status(500).json({ ok: false, error: err?.message });
    }
  }
);
export const requestDeviceSync = onRequest(
  {
    ...RUNTIME_OPTIONS,
    invoker: 'public',
    secrets: [...ALL_SECRETS],
    timeoutSeconds: 60,
    cors: [settings.dashboardOrigin, 'http://localhost:5000'],
  },
  async (req, res) => {
    if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
    if (!(await operatorOverHttp(req, res))) return;

    const deviceRef = db.collection(COL.devices).doc('primary');
    const deviceDoc = await deviceRef.get();
    const lastRequested = deviceDoc.data()?.lastSyncRequestedAt?.toDate?.() as Date | undefined;
    const msSinceLast = lastRequested ? Date.now() - lastRequested.getTime() : Infinity;

    if (msSinceLast < 30_000) {
      res.json({
        ok:      true,
        skipped: true,
        reason:  'rate_limited',
        last:    deviceDoc.data()?.lastDataRefreshResult ?? null,
      });
      return;
    }

    await deviceRef.set(
      { lastSyncRequestedAt: admin.firestore.FieldValue.serverTimestamp() },
      { merge: true }
    );

    try {
      const refresh = await requestFullDataRefresh();
      res.json({ ok: true, skipped: false, refresh });
    } catch (err: any) {
      logger.error('requestDeviceSync failed', { err: err?.message });
      res.status(500).json({ ok: false, error: err?.message });
    }
  }
);
export const updateSignalConfig = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async ({ data, auth }) => {
    requireOperator(auth);
    const { signalId, updates } = data as { signalId: string; updates: Record<string, any> };
    const allowed = ['intervalMinutes', 'status', 'name', 'description'];
    const safe = Object.fromEntries(Object.entries(updates).filter(([k]) => allowed.includes(k)));
    await db.collection(COL.signals).doc(signalId).update({
      ...safe,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return { ok: true };
  }
);
export const updateLocationSettings = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async ({ data, auth }) => {
    requireOperator(auth);
    try { return await setLocationSettings((data as { patch?: Record<string, unknown> })?.patch ?? {}, 'pwa'); }
    catch (e: any) { throw new HttpsError('invalid-argument', e?.message ?? String(e)); }
  }
);
export const getSkills = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async ({ auth }) => { requireOperator(auth); return getSkillSettings({ fresh: true }); }
);
export const updateSkillMode = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async ({ data, auth }) => {
    requireOperator(auth);
    const { skill, mode } = (data ?? {}) as { skill?: unknown; mode?: unknown };
    try { return await setSkillMode(skill, mode, 'pwa'); }
    catch (e: any) { throw new HttpsError('invalid-argument', e?.message ?? String(e)); }
  }
);
export const updateScriptConfig = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async ({ data, auth }) => {
    requireOperator(auth);
    const { scriptId, updates } = data as { scriptId: string; updates: Record<string, any> };
    const allowed = ['thresholds', 'enabled', 'name', 'config'];
    const safe = Object.fromEntries(Object.entries(updates).filter(([k]) => allowed.includes(k)));

    if (safe.config && typeof safe.config === 'object') {
      const problem = wakeSettingsProblem(safe.config) ?? ('sleepSource' in safe.config && !isSleepSource(safe.config.sleepSource) ? 'That sleep source does not exist' : null);
      if (problem) throw new HttpsError('invalid-argument', problem);
    }
    if (Array.isArray(safe.thresholds)) safe.thresholds = normalizeThresholdsForStorage(safe.thresholds);
    await db.collection(COL.scripts).doc(scriptId).update(safe);
    return { ok: true };
  }
);
export const getRoutineConfig = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async ({ auth }) => {
    requireOperator(auth);
    const [routines, places] = await Promise.all([listRoutinePlaces(), listConfirmedPlaces()]);
    return {
      routines,
      places: places.map(p => ({ id: p.id, name: p.name, category: p.category, lat: p.lat, lng: p.lng })),
    };
  }
);
export const updateRoutinePlaces = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async ({ data, auth }) => {
    requireOperator(auth);
    const { upserts, deletes } = (data ?? {}) as { upserts?: any[]; deletes?: string[] };
    for (const id of deletes ?? []) await deleteRoutinePlace(String(id));
    const ids: string[] = [];
    for (const r of upserts ?? []) {
      if (!r?.placeId) throw new HttpsError('invalid-argument', 'routine.placeId is required');
      ids.push(await upsertRoutinePlace(r));
    }
    return { ok: true, ids, routines: await listRoutinePlaces() };
  }
);
export const getPlaceQuestions = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async ({ auth }) => {
    requireOperator(auth);
    return { questions: await getPendingPlaceConfirmations(10) };
  }
);
export const answerPlaceQuestion = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async ({ data, auth }) => {
    requireOperator(auth);
    const { requestId, correct, actualName, actualCategory } = (data ?? {}) as
      { requestId?: string; correct?: boolean; actualName?: string; actualCategory?: string };
    if (!requestId || typeof correct !== 'boolean') {
      throw new HttpsError('invalid-argument', 'requestId + correct (boolean) required');
    }
    const answer: PlaceAnswer = {
      correct,
      ...(actualName ? { actualName } : {}),
      ...(actualCategory ? { actualCategory: actualCategory as PlaceAnswer['actualCategory'] } : {}),
    };
    const result = await answerPlaceConfirmation(requestId, answer);
    if (!result.ok) throw new HttpsError('failed-precondition', result.error ?? 'cannot answer');

    await refreshLocationSignal().catch(() => {});
    return { ok: true, placeId: result.placeId ?? null };
  }
);
export const answerStopPlace = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async ({ data, auth }) => {
    requireOperator(auth);
    const d = (data ?? {}) as { stopId?: string; verdict?: string; shownName?: string; name?: string };
    const stopId = String(d.stopId ?? '').trim();
    const shown = String(d.shownName ?? '').trim();
    if (!stopId || (d.verdict !== 'yes' && d.verdict !== 'no') || (d.verdict === 'yes' && !shown)) {
      throw new HttpsError('invalid-argument', 'stopId + verdict (yes | no) required; yes needs shownName');
    }
    const win = await _StopReader.locationWindow(new Date(Date.now() - 30 * 86_400_000).toISOString(), 500);
    const st: any = win.value.stops.find((x: any) => x.id === stopId);
    if (!st) throw new HttpsError('failed-precondition', 'unknown stop (last 30 days)');
    const coords = { lat: st.lat, lng: st.lng, mechanicalName: st.placeName ?? null, at: st.arrivedAt ?? null };
    const r = d.verdict === 'yes'
      ? await answerStopFromPwa(stopId, { confirm: shown }, coords)
      : await answerStopFromPwa(stopId, { name: d.name ?? null, notAt: shown ? [shown] : [] }, coords);
    await refreshLocationSignal().catch(() => {});
    return r;
  }
);
export const getAnalysisLibrary = onCall(
  RUNTIME_OPTIONS,
  async ({ auth }) => {
    requireOperator(auth);
    const [proposed, active, results] = await Promise.all([
      db.collection(COL.bugQueue).where('source', '==', 'analysis').get(),
      db.collection(COL.sandboxScripts).where('status', '==', 'active').get(),
      db.collection(COL.analysisResults).get(),
    ]);
    const res = Object.fromEntries(results.docs.map(d => [d.id, d.get('current') ?? null]));
    return {
      proposed: proposed.docs.map(d => d.data()).filter((b: any) => !['trashed', 'done'].includes(b.state))
        .map((b: any) => ({ bugId: b.bugId, title: b.title, state: b.state, question: b.proposal?.question ?? '' })),
      active: active.docs.map(d => ({ id: d.id, description: d.get('description') ?? '', schedule: d.get('schedule') ?? 'manual', source: d.get('source') ?? null, result: res[d.id] ?? null })),
    };
  }
);
export const runAnalysisNow = onCall(
  { ...RUNTIME_OPTIONS, timeoutSeconds: 300, secrets: [] },
  async ({ data, auth }) => {
    requireOperator(auth);
    return runAnalysis(String(data?.id ?? ''));
  }
);
export const getAdapterConfig = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async ({ data, auth }) => {
    requireOperator(auth);
    const ids = Array.isArray(data?.adapterIds) ? (data.adapterIds as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, 20) : [];
    return { pollIntervalMinutes: await getAdapterPollIntervals(ids) };
  }
);
export const updateAdapterConfig = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async ({ data, auth }) => {
    requireOperator(auth);
    const { adapterId, pollIntervalMinutes } = data as { adapterId: string; pollIntervalMinutes: number };
    if (pollIntervalMinutes < 1 || pollIntervalMinutes > 1440) {
      throw new HttpsError('invalid-argument', 'pollIntervalMinutes must be 1–1440');
    }
    await setAdapterPollInterval(adapterId, pollIntervalMinutes);
    return { ok: true };
  }
);
export const updateTickConfig = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async ({ data, auth }) => {
    requireOperator(auth);
    const updates: Record<string, any> = {};
    if (data.maxItemsPerTick      !== undefined) updates.maxItemsPerTick      = data.maxItemsPerTick;
    if (data.maxBrainCallsPerTick !== undefined) updates.maxBrainCallsPerTick = data.maxBrainCallsPerTick;
    if (data.defaultExpiryHours   !== undefined) updates.defaultExpiryHours   = data.defaultExpiryHours;
    if (data.deliveryCooldownMinutes !== undefined) updates.deliveryCooldownMinutes = data.deliveryCooldownMinutes;
    await db.collection(COL.tick_config).doc('singleton').set(updates, { merge: true });
    return { ok: true };
  }
);
export const rerenderResearch = onCall(
  { ...RUNTIME_OPTIONS, timeoutSeconds: 540, secrets: [...ALL_SECRETS] },
  async ({ data, auth }) => {
    requireOperator(auth);
    const ids: string[] = data?.programId ? [data.programId] : (await listPrograms('active')).map(p => p.id);
    const results: Record<string, any> = {};
    for (const id of ids) results[id] = await rerenderProgramAssessments(id);
    return { ok: true, results };
  }
);
export const runTickNow = onCall(
  { ...RUNTIME_OPTIONS, secrets: [...ALL_SECRETS] },
  async ({ auth }) => {
    requireOperator(auth);
    const refresh = await requestFullDataRefresh();
    const result = await runBrainTick({ trigger: 'manual', force: true });
    return { ok: true, refresh, ...result };
  }
);
export const ottoGetSchedule = onCall(
  { ...RUNTIME_OPTIONS, secrets: EXCHANGE_KEY },
  async ({ auth }) => {
    requireOperator(auth);
    try { return await getOttoSchedule(); }
    catch (e: any) { throw new HttpsError('unavailable', e?.message || 'Otto unavailable'); }
  }
);
export const ottoChange = onCall(
  { ...RUNTIME_OPTIONS, secrets: EXCHANGE_KEY },
  async ({ data, auth }) => {
    requireOperator(auth);
    try { return await changeFromApp((data ?? {}) as AppChange); }
    catch (e: any) {
      if (e instanceof OttoScheduleConflict) throw new HttpsError('aborted', e.message);
      throw new HttpsError('invalid-argument', e?.message || 'Otto rejected the change');
    }
  }
);
export const ottoPreviewDay = onCall(
  { ...RUNTIME_OPTIONS, secrets: EXCHANGE_KEY },
  async ({ data, auth }) => {
    requireOperator(auth);
    const { date } = (data ?? {}) as { date?: string };
    if (!date) throw new HttpsError('invalid-argument', 'date (YYYY-MM-DD) required');
    try { return await previewOttoDay(date); }
    catch (e: any) { throw new HttpsError('unavailable', e?.message || 'Otto unavailable'); }
  }
);
export const ottoSetDayState = onCall(
  { ...RUNTIME_OPTIONS, secrets: EXCHANGE_KEY },
  async ({ data, auth }) => {
    requireOperator(auth);
    try { return await setOttoDayState((data ?? {}) as Parameters<typeof setOttoDayState>[0]); }
    catch (e: any) { throw new HttpsError('invalid-argument', e?.message || 'Otto rejected the change'); }
  }
);
export const ottoSendNudge = onCall(
  { ...RUNTIME_OPTIONS, secrets: EXCHANGE_KEY },
  async ({ data, auth }) => {
    requireOperator(auth);
    try { return await sendOttoNudge((data ?? {}) as Parameters<typeof sendOttoNudge>[0]); }
    catch (e: any) { throw new HttpsError('invalid-argument', e?.message || 'Otto rejected the change'); }
  }
);
export const ottoSchoolMail = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async ({ data, auth }) => {
    requireOperator(auth);
    const patch = (data as { patch?: Record<string, unknown> })?.patch;
    try { return patch ? await setSchoolMailSettings(patch as any, 'pwa') : await getSchoolMailSettings(); }
    catch (e: any) { throw new HttpsError('invalid-argument', e?.message ?? String(e)); }
  }
);
export const confirmScheduling = onCall(
  { ...RUNTIME_OPTIONS, secrets: EXCHANGE_KEY },
  async (req) => {

    requireOperator(req.auth);
    const { requestId, action } = req.data as { requestId: string; action: 'confirm' | 'abort' };
    if (!requestId || !['confirm', 'abort'].includes(action)) {
      throw new HttpsError('invalid-argument', 'requestId and action (confirm|abort) required');
    }
    if (action === 'confirm') {
      const result = await confirmBooking(requestId);
      if (!result.ok) throw new HttpsError('failed-precondition', result.error ?? 'Cannot confirm');
      return { ok: true, ...(result.needsReview ? { needsReview: true, note: result.error } : {}) };
    } else {
      const result = await abortBooking(requestId);
      if (!result.ok) throw new HttpsError('failed-precondition', result.error ?? 'Cannot skip');
      return { ok: true };
    }
  }
);
export const getSchedulingQueue = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async (req) => {
    requireOperator(req.auth);
    const bookings = await getPendingBookings();
    return { bookings };
  }
);
export const confirmBookingWebhook = onRequest(
  { ...RUNTIME_OPTIONS, invoker: 'public', secrets: ['BRIDGE_APP_SECRET', ...EXCHANGE_KEY] },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
    if (!(await isBridgeAuthed(req))) { res.status(401).json({ error: 'Unauthorized' }); return; }

    const { requestId, action } = req.body as { requestId: string; action: 'confirm' | 'abort' };
    if (!requestId || !['confirm', 'abort'].includes(action)) {
      res.status(400).json({ error: 'requestId and action (confirm|abort) required' }); return;
    }

    if (action === 'confirm') {
      const result = await confirmBooking(requestId);
      if (!result.ok) { res.status(409).json({ error: result.error ?? 'Cannot confirm' }); return; }
      if (result.needsReview) { res.json({ ok: true, needsReview: true, note: result.error }); return; }
    } else {
      const result = await abortBooking(requestId);
      if (!result.ok) { res.status(409).json({ error: result.error ?? 'Cannot skip' }); return; }
    }

    res.json({ ok: true });
  }
);
export const getPendingBookingsWebhook = onRequest(
  { ...RUNTIME_OPTIONS, invoker: 'public', secrets: ['BRIDGE_APP_SECRET'] },
  async (req, res) => {
    if (!(await isBridgeAuthed(req))) { res.status(401).json({ error: 'Unauthorized' }); return; }

    const snap = await db.collection(COL.pendingBookings)
      .where('status', 'in', ['awaiting_options', 'pending_confirmation'])
      .orderBy('createdAt', 'desc')
      .limit(10)
      .get();

    const bookings = snap.docs.map(doc => {
      const d = doc.data();
      return {
        requestId:         doc.id,
        status:            d['status']            ?? '',
        title:             d['title']             ?? '',
        attendeeName:      d['attendeeName']      ?? d['attendeeEmail'] ?? '',
        selectedSlotLabel: d['selectedSlotLabel'] ?? '',
        selectedStart:     d['selectedStart']     ?? '',
        selectedEnd:       d['selectedEnd']       ?? '',
        context:           d['context']           ?? '',
        createdAt:         (d['createdAt'] as admin.firestore.Timestamp | undefined)?.toDate()?.toISOString() ?? null,
        expiresAt:         (d['expiresAt'] as admin.firestore.Timestamp | undefined)?.toDate()?.toISOString() ?? null,
      };
    });

    res.json({ bookings });
  }
);
export const confirmPlaceWebhook = onRequest(
  { ...RUNTIME_OPTIONS, invoker: 'public', secrets: ['BRIDGE_APP_SECRET'] },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
    if (!(await isBridgeAuthed(req))) { res.status(401).json({ error: 'Unauthorized' }); return; }

    const { requestId, correct, actualName, actualCategory } = req.body as {
      requestId?: string; correct?: boolean; actualName?: string; actualCategory?: string;
    };
    if (!requestId || typeof correct !== 'boolean') {
      res.status(400).json({ error: 'requestId and correct (boolean) required' }); return;
    }

    const answer: PlaceAnswer = {
      correct,
      ...(actualName ? { actualName } : {}),
      ...(actualCategory ? { actualCategory: actualCategory as PlaceAnswer['actualCategory'] } : {}),
    };
    const result = await answerPlaceConfirmation(requestId, answer);
    if (result.ok) await refreshLocationSignal().catch(() => {});
    if (!result.ok) { res.status(409).json({ error: result.error ?? 'Cannot answer' }); return; }
    res.json({ ok: true, placeId: result.placeId ?? null, lessonId: result.lessonId ?? null });
  }
);
export const getPendingPlaceConfirmationsWebhook = onRequest(
  { ...RUNTIME_OPTIONS, invoker: 'public', secrets: ['BRIDGE_APP_SECRET'] },
  async (req, res) => {
    if (!(await isBridgeAuthed(req))) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const confirmations = await getPendingPlaceConfirmations(10);
    res.json({ confirmations });
  }
);
export const registerGeoFeaturesWebhook = onRequest(
  { ...RUNTIME_OPTIONS, invoker: 'public', secrets: ['BRIDGE_APP_SECRET'] },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
    if (!(await isBridgeAuthed(req))) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const result = await proposeGeoFeaturesScript();
      res.json(result);
    } catch (err: any) {
      res.status(502).json({ ok: false, error: err?.message ?? 'registration failed' });
    }
  }
);
export const exchangeKeyRotation = hasExchange ? onMessagePublished(
  { topic: 'swarm-key-rotation', region: 'us-central1', timeoutSeconds: 120, secrets: ['RUPERT_LIFE_SWARM_KEY', 'SWARM_WEBHOOK_SECRET'] },
  async (event) => {
    const a = event.data.message.attributes ?? {};
    if (a['eventType'] !== 'SECRET_ROTATE' || !String(a['secretId'] ?? '').endsWith(`/secrets/${KEY_SECRET}`)) {
      logger.info('exchangeKeyRotation: not a rotation of the exchange key; ignored', { eventType: a['eventType'], secretId: a['secretId'] });
      return;
    }
    try {
      await rotateExchangeKey();
    } catch (e: any) {
      logger.error('exchangeKeyRotation failed; Life keeps its current key', { err: e?.message });
    }
  }
) : undefined;
export const onBudgetAlert = onMessagePublished(
  {
    topic: 'budget-alerts',
    region: 'us-central1',
    timeoutSeconds: 30,
  },
  async (event) => {
    const msg = parseBudgetPubSubMessage(event.data.message.data ?? '');
    if (!msg) {
      logger.warn('onBudgetAlert: could not parse message', { data: event.data.message.data });
      return;
    }
    await handleBudgetAlert(msg);
  }
);
export const dailySignalRollups = scheduledJob(
  'dailySignalRollups',
  { schedule: '10 5 * * *', timeZone: settings.static.timezone, region: 'us-central1', timeoutSeconds: 300, memory: '1GiB' },
  async () => {
    logger.info('dailySignalRollups', await refreshDailyRollups());
  }
);
export const personalWarehouseExport = scheduledJob(
  'personalWarehouseExport',
  { schedule: '40 5 * * *', timeZone: settings.static.timezone, region: 'us-central1', timeoutSeconds: 540, memory: '1GiB' },
  async () => { await exportWarehouse(); }
);
export const lifeHeartbeatWatchdog = hasExchange ? scheduledJob(
  'lifeHeartbeatWatchdog',
  { schedule: '*/5 * * * *', timeZone: settings.static.timezone },
  async (_event) => {
    await checkAgentSilence(['rupert_pm', 'rupert_pr', 'rupert_dev', 'rupert_otto', 'rupert_home', 'swarm_exchange']);
  }
) : undefined;
export const decidePendingScript = onCall(
  { ...RUNTIME_OPTIONS, secrets: [] },
  async ({ data, auth }) => {
    requireOperator(auth);

    void data;
    throw new HttpsError('failed-precondition', proposalWording().refuseApproval);
  }
);

import { onTaskDispatched } from 'firebase-functions/v2/tasks';
import { deleteExpiredReport } from './platform/pm-report';

export const expirePmReport = onTaskDispatched<{name:string}>(
  { ...RUNTIME_OPTIONS, retryConfig:{maxAttempts:12,minBackoffSeconds:30} },
  async request => { await deleteExpiredReport(request.data.name); }
);

import { lifePmCompute as pythonForPm } from './platform/pm-compute-receiver';
export const lifePmCompute = hasExchange ? pythonForPm : undefined;

export { apertureSeedSwarmContract, apertureRefreshSwarmContract } from './aperture/triggers';
export { judgeJobWorker } from './judges/trigger';

// Last, so an add-on sees everything Life has set up.
Object.assign(exports, loadAddon(exports));
