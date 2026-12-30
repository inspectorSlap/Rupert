import { pmAnalytics } from '../platform/pm-analytics';
import { settings as installation } from '../profile/settings';
import { agree, he, him, his, inWords, kid } from '../profile/pronouns';
import { formatAttention, readAttention } from '../miner/pm-attention';
import { createReminder, getRecentResearchSnapshots, getAllResearchPrograms } from '../firestore/db';
import { sendCommand } from '../exchange/se-client';
import { readSwarmState } from '../exchange/state';
import { hasExchange } from '../exchange/url';
import { agentInUse } from '../swarm/in-use';
import { updateProgram } from '../research/programs';
import { SignalReader } from '../signals/reader';
import { saveTrace } from '../firestore/traces';
import { daysAgo, fmtDate, fmtDateTime, fmtNowET, localDate, fmtTime, withZone, zoneSaid } from '../utils/date';
import { addAnnotation } from '../research/annotations';
import { createSignal, updateSignal, pauseSignal, archiveSignal, listAllSignals } from '../signals/store';
import { runSignal } from '../signals/processor';
import { saveScript } from '../scripts/executor';
import { SCRIPT_TEMPLATES } from '../scripts/registry';
import { DATA_MONITOR_TEMPLATE } from '../scripts/data-monitor';
import { pollAllAdapters } from '../ingest/environment-poll';
import { getBriefPipelineSettings, setInvestigatorCap } from '../miner/budget';
import { toolStatus, toolFailed } from './progress';
import { getOperatorProfile, applyProfileChange, revertProfileChange, recentProfileChanges } from '../profile/operator';
import { runAnalysis, runScriptWithItsData } from '../analysis/runner';
import { confirmPlaceForStop } from '../location/place-confirm';
import { refreshLocation } from '../ingest/refresh';
import { logLifeEvent, retractLifeEvent, endLifeEvent, LIFE_EVENT_KINDS } from '../ingest/life-events';
import { getPersonalEvents, buildPersonalCalendarContext } from '../gmail/calendar';
import { requestAvailability, requestTicketCreate } from '../swarm/scheduling-client';
import { queueAnalysis, readAnalysisProposals } from '../analysis/proposals';
import { datedHistory, type ChatHistoryEntry } from './history';
import { handleOttoGetSchedule, handleOttoSetDay, handleOttoSetOccurrence, handleOttoSetWindows } from '../otto/chat-actions';
import { getSchoolMailSettings, setSchoolMailSettings, parseSender } from '../otto/school-mail-settings';
import { getLocationSettings, setLocationSettings, LOCATION_SWITCHES, LOCATION_SWITCH_TEXT } from '../location/settings';
import { sendOttoNudge } from '../otto/admin-client';
import { askHome } from '../home/ask';
import { DEFAULT_OTTO_PARENTS, ottoParents, parentWords, type OttoParent } from '../otto/parents';
import { listSchoolMailLedger, undoSchoolMailEntry } from '../otto/school-mail-sync';
import { senderCounts } from '../gmail/personal-mail';
import { listRoutinePlaces, upsertRoutinePlace, deleteRoutinePlace, windowLabel } from '../location/routine-places';
import { listConfirmedPlaces } from '../location/place-corpus';
import { db } from '../firestore/admin';
import * as logger from 'firebase-functions/logger';
import { createHash, randomUUID } from 'crypto';
import { fetchDataSources } from '../analysis/inputs';
import { runInlinePython, listScripts, proposeDependency } from '../platform/sandbox-client';
import { saveReport } from '../platform/report-client';
import { savePmReport } from '../platform/pm-report';
import { lensCall } from '../platform/lens-call';
import { resolveSkills } from '../gateway/skill-resolver';
import { getSkillSettings, setSkillMode, promptSkillIds, draftingSkillIds, DEFAULT_MODES, SKILL_MODES, SKILL_MODE_TEXT } from '../skills/settings';
import { selectModel, resolveMaxTokens, estimateCost } from '../gateway/model-selector';
import { logCall, logFailure } from '../gateway/attribution';
import type Anthropic from '@anthropic-ai/sdk';

import { COL } from '../firestore/collections';
import { ruleLabelForStorage } from '../scripts/threshold-render';
import { solarRulesForReasoner, kpSlotTime } from '../signals/solar-view';
import { recentSolarTransitions } from '../research/solar-overnight-store';
import { kpForecastPeak } from '../signals/solar-view';
import { householdNote } from '../household/notes';
import { SELF_AGENTS, selfSpec } from '../self/lookup';
import { openChatTools, type ChatTurnContext, type ChatOutcome } from './extensions';
import { HERE, zoneAt } from '../platform/here';
import { localIso, toLocal } from '../platform/local-time';
const DIRECTOR_SOURCE = 'director';
function childMessageTool(parents: OttoParent[]): Anthropic.Tool {
  const words = parentWords(parents);
  return {
    name: installation.childMessageTool,
    description: `Put a short message from ${words.from} on ${installation.childName}'s kiosk tile (the PWA's Otto page → Message ${installation.childName} does the same). context 'school' shows it while ${kid.he('gets')} ready for school, 'free' during free time. date (YYYY-MM-DD) makes it that day's message; without one it joins the everyday rotation. Send only when ${installation.operatorName} asks you to.`,
    input_schema: {
      type: 'object' as const,
      properties: {
        text: { type: 'string', description: `The message, up to 240 characters, in ${installation.operatorName}\'s words.` },
        from: { type: 'string', enum: parents.map(p => p.id), description: words.which },
        context: { type: 'string', enum: ['school', 'free'], description: 'When it shows. Default free.' },
        date: { type: 'string', description: 'Optional day it is for, YYYY-MM-DD.' },
      },
      required: ['text'],
    },
  };
}

export const TOOLS: Anthropic.Tool[] = [
  {
    name: 'set_stop_place',
    description: `Record where ${installation.operatorName} ACTUALLY was for a stop (from get_location's stopId) when ${he('says')} so — e.g. \"I was at ${installation.placeExample}, not the bagel place\". Updates ${his} location history, closes any pending place question for that stop, and teaches the place corpus. Use the exact place name ${he('gives')} (or the matching candidate name). List places ${he('says')} ${he('was')} NOT at in \`not_at\`.`,
    input_schema: { type: 'object' as const, properties: {
      stopId: { type: 'string' }, name: { type: 'string' },
      not_at: { type: 'array', items: { type: 'string' } } }, required: ['stopId', 'name'] },
  },
  {
    name: 'log_life_event',
    description: `Record something that happened in ${installation.operatorName}'s life over a day or a date range, when ${he('tells')} you — e.g. "I had sore feet throughout May", "I had a cold Feb 3–6", "worked late on March 12". The insight miner learns from these and is checked against them, so record them faithfully: ${his} words in label, the dates ${he('gives')} (ask if unclear; a whole month = its first to last day). kind is one of ${LIFE_EVENT_KINDS.join(', ')}. severity 1 mild / 2 moderate / 3 severe only if ${he('says')}. Leave end empty for something still ongoing. One call per distinct event.`,
    input_schema: { type: 'object' as const, properties: {
      kind: { type: 'string', enum: [...LIFE_EVENT_KINDS] }, label: { type: 'string' },
      start: { type: 'string', description: 'YYYY-MM-DD' }, end: { type: 'string', description: 'YYYY-MM-DD inclusive; empty if ongoing' },
      severity: { type: 'integer', enum: [1, 2, 3] }, note: { type: 'string' } }, required: ['kind', 'label', 'start'] },
  },
  {
    name: 'get_life_events',
    description: `List the life events ${installation.operatorName} has labelled (id, kind, label, dates, severity). Call before retracting one, or when ${he('asks')} what ${he('has')} logged.`,
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  },
  {
    name: 'retract_life_event',
    description: `Retract a labelled life event ${installation.operatorName} says was wrong (by id from get_life_events). It is kept in history but no longer counts. To change dates, retract and log it again.`,
    input_schema: { type: 'object' as const, properties: { id: { type: 'string' }, reason: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'end_life_event',
    description: `End an ONGOING life event (one with no end date) when ${installation.operatorName} says it is over — "I feel better", "back to normal", "the pain is gone". Find its id with get_life_events. end is the last day it applied: the date ${he('gives')}, or, if ${he()} only ${agree('says')} it is over, the day before ${he()} said so. Do this whenever ${his} answer closes an ongoing event, so the brief stops asking about it.`,
    input_schema: { type: 'object' as const, properties: { id: { type: 'string' }, end: { type: 'string', description: 'YYYY-MM-DD inclusive' }, reason: { type: 'string', description: `${his} words` } }, required: ['id', 'end'] },
  },
  {
    name: 'get_analysis_library',
    description: `List the analysis library: active scripts with their latest results, and the analyses proposed but not yet built. Call when ${installation.operatorName} asks what analyses exist, what they found, or what is pending.`,
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  },
  {
    name: 'run_analysis',
    description: 'Run one active analysis-library script now (over signal outputs) and return its result.',
    input_schema: { type: 'object' as const, properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'propose_analysis',
    description: `Propose a new analysis for the library: a question about ${installation.operatorName}'s data worth a script that keeps running (before the morning brief, weekly) or that ${he('runs')} when ${he('wants')}. It saves the idea and builds nothing: it runs only once ${installation.analysisReviewer} has written it into the library and released it. Use it when ${installation.operatorName} asks for one, or a conversation surfaces a question the library can't answer yet. You never register a script yourself: for a one-off look at the data now, use run_inline_python instead. Say in plain words what it would answer and why, and which signals it reads (signal outputs only).`,
    input_schema: { type: 'object' as const, properties: {
      title: { type: 'string', description: 'A few words naming it, for its card in the queue.' },
      question: { type: 'string', description: `What the analysis answers about ${installation.operatorName}, in one or two sentences.` },
      why: { type: 'string', description: `What it would tell the brief or ${installation.operatorName}, and why the library can't already (call get_analysis_library first).` },
      inputs: { type: 'array', items: { type: 'string' }, description: 'The signals it reads (their output names, e.g. hrv, sleep, daily-metrics).' },
      schedule: { type: 'string', enum: ['wake', 'weekly', 'manual'], description: `wake = before each morning brief; weekly; manual = when ${installation.operatorName} runs it.` },
      sketch: { type: 'string', description: `Optional: a short sketch of the method, as a starting point for ${installation.analysisReviewer}. Not the code to ship.` },
    }, required: ['question', 'why'] },
  },

  {
    name: 'update_profile',
    description: `Change ${installation.operatorName}'s operator profile when ${he().toUpperCase()} explicitly ${agree('asks')} (\"stop telling me X\", \"my goal is Y\", \"I already check Z\"). Every change is logged and reversible. Not for something you keep doing although ${his} profile says not to: check the existing profile first.`,
    input_schema: {
      type: 'object' as const,
      properties: {
        op:     { type: 'string', enum: ['add', 'remove', 'set'] },
        path:   { type: 'string', enum: ['priorities', 'knownPatterns', 'communication.knownBeforeBrief', 'communication.skip', 'communication.style'] },
        value:  { type: 'string', description: 'The entry (remove: copy the existing entry verbatim).' },
        reason: { type: 'string', description: `${installation.operatorName}'s words.` },
      },
      required: ['op', 'path', 'value', 'reason'],
    },
  },
  {
    name: 'revert_profile_change',
    description: `Undo one profile change by its id (from get_profile\'s change log) — e.g. when ${installation.operatorName} says "undo that".`,
    input_schema: { type: 'object' as const, properties: { changeId: { type: 'string' } }, required: ['changeId'] },
  },
  {
    name: 'get_health',
    description: `Fetch ${installation.operatorName}'s health data. Call when asked about sleep, HRV, heart rate, steps, weight, or body composition.`,
    input_schema: {
      type: 'object' as const,
      properties: {
        include: {
          type: 'array',
          items: { type: 'string', enum: ['sleep', 'hrv', 'body', 'daily'] },
          description: 'Which data to fetch. Omit to fetch all.',
        },
      },
      required: [],
    },
  },
  {
    name: 'get_environment',
    description: 'Fetch space weather and local weather: current Kp, Bz, solar wind and X-ray, every Solar Storm rule change in the last 48 h (when each alert fired, at what value), and the Kp forecast. Call when asked about Kp, Bz, solar wind, geomagnetic conditions, a solar alert, weather, or UV.',
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  },
  {
    name: 'get_location',
    description: [
      `Fetch ${installation.operatorName}'s current location and recent movement history.`,
      `Call when asked: where is ${installation.operatorName} now, did ${he()} go out today/yesterday/this week, where did ${he()} stop on a specific date, when was the last time ${he()} visited a place.`,
      'Use days=1 for today only, days=2 for today+yesterday, days=7 (default) for the past week, days=30 for a month of history.',
      'The result includes all stops grouped by date — search placeName/placeAddress to answer "when did I last go to Wegmans?" etc.',
      'A stop with nameTentative:true is an unconfirmed reverse-geocode guess, not a settled name — hedge it ("possibly <name>" / "a stop near <name>"), never assert it as fact.',
    ].join(' '),
    input_schema: {
      type: 'object' as const,
      properties: {
        days: {
          type: 'number',
          description: 'How many days of history to return (1–30). Default 7. Use 30 when searching for a specific place across a longer window.',
        },
      },
      required: [],
    },
  },
  {
    name: 'get_research',
    description: 'Fetch active research program status and IDs. Call when asked about research or correlations, or before annotating a program (to confirm the program ID).',
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  },
  {
    name: 'set_reminder',
    description: `Set a reminder for ${installation.operatorName}.`,
    input_schema: {
      type: 'object' as const,
      properties: {
        message:    { type: 'string' },
        dueMinutes: { type: 'number', description: 'Minutes from now' },
      },
      required: ['message', 'dueMinutes'],
    },
  },
  {
    name: 'annotate_research',
    description: [
      'Add a note, datapoint, observation, or anomaly to a research program.',
      `Use when ${installation.operatorName} explicitly asks to log/note/add something.`,
      'Also use proactively when a conversation reveals a significant cross-variable pattern',
      `(e.g. today\'s stats aligning with solar weather) — tell ${installation.operatorName} you\'re logging it.`,
      'Call get_research first if you don\'t know the program ID.',
    ].join(' '),
    input_schema: {
      type: 'object' as const,
      properties: {
        program_id: {
          type: 'string',
          description: 'Research program ID (from get_research).',
        },
        title: {
          type: 'string',
          description: '≤6-word title for this annotation. Make it specific and scannable (e.g. "Kp5 spike, HRV –8ms" or "Low deep sleep, storm overnight").',
        },
        type: {
          type: 'string',
          enum: ['note', 'datapoint', 'anomaly', 'adjustment'],
          description: 'note = general observation; datapoint = specific measurable entry; anomaly = something unexpected; adjustment = correction or change to hypothesis.',
        },
        text: {
          type: 'string',
          description: 'The annotation. Be specific — include current values, conditions, and why this is notable.',
        },
        date: {
          type: 'string',
          description: 'ISO date YYYY-MM-DD for the observation. Defaults to today if omitted.',
        },
      },
      required: ['program_id', 'type', 'text'],
    },
  },
  {
    name: 'edit_research_program',
    description: [
      'Edit fields on a research program — hypothesis, title, status, or alertConditions.',
      'alertConditions are the actual monitoring rules that fire during each research run.',
      'Each condition has: id (slug), description (label shown in dashboard),',
      'trigger (evaluated expression, e.g. "env.noaa-kp.value >= 4 && env.noaa-bz.value < -5"),',
      'message (text sent when triggered), channel (push = phone notification, log = silent record, sms = text).',
      'Available trigger variables: env.noaa-kp.value, env.noaa-bz.value, env.solar-wind.value,',
      'env.noaa-xray.value, hrv.morningBaseline. Operators: >= <= > < ==, combine with &&.',
      'Passing alertConditions REPLACES the full list — include all conditions you want to keep.',
      'Call get_research first to get the program ID and current values.',
    ].join(' '),
    input_schema: {
      type: 'object' as const,
      properties: {
        program_id: { type: 'string', description: 'Program ID from get_research.' },
        title:      { type: 'string' },
        hypothesis: { type: 'string' },
        status: {
          type: 'string',
          enum: ['active', 'paused', 'waiting_for_data', 'archived'],
        },
        windowDays: { type: 'number', description: 'Rolling correlation window in days.' },
        alertConditions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id:          { type: 'string' },
              description: { type: 'string' },
              trigger:     { type: 'string' },
              message:     { type: 'string' },
              channel:     { type: 'string', enum: ['push', 'log', 'sms'] },
            },
            required: ['id', 'description', 'trigger', 'message', 'channel'],
          },
        },
      },
      required: ['program_id'],
    },
  },
  {
    name: 'request_meeting',
    description: [
      'Schedule a meeting or block time on the WORK calendar via RupertPM.',
      `Use when ${installation.operatorName} says: "schedule a call with X", "find a slot for a meeting", "block time on my work calendar", "set up a meeting".`,
      `PM finds real availability on the work calendar. ${installation.operatorName} gets a push notification with slot options and Confirm/Skip buttons.`,
      'If no attendee_email is given, PM creates a personal block with no invite.',
      'window_start / window_end are "YYYY-MM-DD". Use the current date context to resolve relative phrases like "Monday" or "next week".',
      'duration_minutes defaults to 30 if not stated.',
    ].join(' '),
    input_schema: {
      type: 'object' as const,
      properties: {
        attendee_email:   { type: 'string', description: 'Email of the person to meet. Omit for a personal block.' },
        attendee_name:    { type: 'string', description: 'Display name of the attendee (optional).' },
        duration_minutes: { type: 'number', description: 'Meeting length in minutes. Default 30.' },
        window_start:     { type: 'string', description: 'Earliest date to look for slots, "YYYY-MM-DD".' },
        window_end:       { type: 'string', description: 'Latest date to look for slots, "YYYY-MM-DD".' },
        title:            { type: 'string', description: `Event title / name (e.g. "Food Shopping", "Focus Block"). Always pass when ${installation.operatorName} specifies a name.` },
        requested_time:   { type: 'string', description: `Exact time ${installation.operatorName} requested, e.g. "5pm", "14:30". When provided PM uses this time directly and skips the slot finder. ALWAYS pass this when ${installation.operatorName} states a specific time.` },
        context:          { type: 'string', description: 'Purpose or topic of the meeting.' },
      },
      required: ['window_start', 'window_end'],
    },
  },
  {
    name: 'list_signals',
    description: 'List all signal monitors (active, paused, archived) with their IDs. Call before manage_signal when you need to reference an existing signal by ID.',
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  },
  {
    name: 'manage_signal',
    description: [
      'Create, update, pause, or archive a signal monitor.',
      'CREATE: suggest proactively when a conversation reveals something worth watching on a schedule.',
      'When creating, you MAY include custom thresholds + config to get a full Settings-editable signal with threshold state machine.',
      `Always propose + confirm with ${installation.operatorName} before creating thresholds.`,
      'UPDATE: adjust name/description/interval/dataSources/prompt/alertConditions ONLY.',
      `NEVER update thresholds or config via this tool — those are ${installation.operatorName}\'s to control via Settings.`,
      `PAUSE/ARCHIVE: when ${installation.operatorName} says to stop or cancel a signal.`,
      'Call list_signals first when you need an existing signal\'s ID.',
    ].join(' '),
    input_schema: {
      type: 'object' as const,
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'update', 'pause', 'archive'],
        },
        id: {
          type: 'string',
          description: 'Signal ID — required for update/pause/archive.',
        },
        name:            { type: 'string' },
        description:     { type: 'string' },
        status:          { type: 'string', enum: ['active', 'paused', 'archived'] },
        intervalMinutes: { type: 'number', description: 'How often the signal runs, in minutes.' },
        dataSources: {
          type: 'array',
          items: { type: 'string' },
          description: "Adapter IDs: 'noaa-kp', 'noaa-bz', 'solar-wind', 'noaa-xray', 'openweather', 'hrv', 'sleep', 'daily', 'body-data'.",
        },
        prompt: {
          type: 'string',
          description: 'Instruction to the signal evaluator — what to look for and when to flag it.',
        },
        alertConditions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              channel:     { type: 'string', enum: ['push', 'brief', 'log'] },
              description: { type: 'string' },
            },
            required: ['channel', 'description'],
          },
        },
        scriptFunctionName: {
          type: 'string',
          description: `Optional. Attach a pre-built script whose output matches what this signal monitors. weather-check: temperature/conditions/precipitation. solar-storm: Kp/Bz/solar-wind. body-data: weight readings and day-over-day delta. sleep-quality: sleep score and duration. hrv-analysis: HRV baseline and deviation. daily-metrics: step count pace and resting heart rate. If none of these match what the signal needs to measure, omit this field and use thresholds[] with custom dataPoints instead.`,
        },
        thresholds: {
          type: 'array',
          description: [
            'Optional. Custom threshold rules — CREATE only, never update. Each rule fires/clears based on a named data point.',
            'Available dataPoints: noaa-kp, noaa-bz, solar-wind, noaa-xray, openweather (temp °F),',
            'steps, restingHR, activeCalories, sleepScore, sleepDurationMin, weight_lb, bodyFat, hrv_avg.',
            `Always propose the thresholds and confirm with ${installation.operatorName} before creating.`,
          ].join(' '),
          items: {
            type: 'object',
            properties: {
              id:              { type: 'string', description: 'Stable ID for state tracking, e.g. "cold-low-steps". No spaces.' },
              name:            { type: 'string', description: 'The rule\'s NAME only, e.g. "Cold day with low steps" — NO numbers or operators (the values live in fireValue/clearValue; any number in the name is stripped).' },
              dataPoint:       { type: 'string', description: 'Field name in data-monitor output (see available dataPoints above).' },
              fireWhen:        { type: 'string', enum: ['>', '<', '>=', '<=', '==', '!='], description: 'Operator to fire the threshold.' },
              fireValue:       { type: 'number', description: 'Value to fire at.' },
              clearWhen:       { type: 'string', enum: ['>', '<', '>=', '<=', '==', '!='], description: 'Operator to clear the threshold (hysteresis).' },
              clearValue:      { type: 'number', description: 'Value to clear at.' },
              severity:        { type: 'string', enum: ['info', 'warning', 'critical'] },
              sustainMinutes:  { type: 'number', description: 'Minutes condition must hold before firing. 0 = immediate.' },
              cooldownMinutes: { type: 'number', description: 'Minimum minutes between re-fires.' },
            },
            required: ['id', 'label', 'dataPoint', 'fireWhen', 'fireValue', 'clearWhen', 'clearValue', 'severity'],
          },
        },
        config: {
          type: 'object',
          description: [
            `Optional numeric config parameters for the signal, editable by ${installation.operatorName} in Settings.`,
            `Use for goal values, thresholds ${installation.operatorName} should own, or prompt parameters.`,
            'Example: { "stepGoal": 8000, "tempThresholdF": 40 }.',
            'CREATE only — never update config via this tool.',
          ].join(' '),
          additionalProperties: { type: 'number' },
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'get_work_context',
    description: `Fetch ${installation.operatorName}'s work week context from RupertPM via SwarmExchange: busyness score (0–100), calendar fill %, meeting count, ticket rates, email volume, and a forecast note; plus PM's attention feed: dropped balls (a commitment or a buried request with no follow-through), important meetings coming up, and big emails, by subject and sender. Call when asked about work load, how busy ${installation.operatorName} is, meetings this week, work schedule, what ${he("'s", "'ve")} dropped or what needs ${him} at work.`,
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  },
  {
    name: 'get_profile',
    description: `Fetch ${installation.operatorName}'s profile: work roles, active ventures/projects, personal hobbies — plus ${his} OPERATOR profile (priorities, confirmed patterns, what ${he()} already ${agree('knows')} before the brief, what never to tell ${him}) and its change log. Call when asked about ${installation.operatorName}'s background, what Rupert knows about ${him}, or why the brief skipped/said something.`,
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  },
  {
    name: 'self_spec',
    description: `Read your own feature notes: what a part of you (or of PM, Home or the Exchange) does, how it works, its code, settings and limits, and what it does NOT do. Call it whenever you're about to say what you can or can't do, or how something of yours works; answer from what it returns, never from memory or from your settings alone. Give a topic in a word or two (a feature's name); it returns that topic's notes, word for word. A topic that doesn't match exactly returns the list of topics instead: pick the one that fits and call again. If two topics could fit what ${installation.operatorName} said, read both before answering. Each match lists usedBy: the topics that depend on it. When ${installation.operatorName} asks what they get from something, not only how it works, read the ones that bear on the question too. The notes say what this release can do, not what is set up or running here: when that matters, check with the tool that reads it. If problems are listed, that part of the notes is incomplete; say so rather than guessing.`,
    input_schema: {
      type: 'object' as const,
      properties: {
        topic: { type: 'string', description: 'The topic, in a word or two.' },
        agent: { type: 'string', enum: [...SELF_AGENTS], description: "Only this agent's notes. Omit to look in every agent's." },
      },
      required: ['topic'],
    },
  },
  {
    name: 'brief_settings',
    description: "Read or change the morning brief's settings. Today: the investigators' DAILY SPEND CAP in US dollars (how much the brief may spend digging into the morning's leads; over the cap the strongest leads go first). Same setting as PWA Settings → Morning brief. Call with no arguments to read it; pass investigator_daily_cap_usd to change it (0–20).",
    input_schema: { type: 'object' as const, properties: { investigator_daily_cap_usd: { type: 'number', description: 'New daily cap in dollars, e.g. 1 or 0.5. Omit to just read the current settings.' } }, required: [] },
  },
  {
    name: 'skill_settings',
    description: `Read or change which skills you use and when (same list as the PWA Signals page → Skills). Each skill in gs://${installation.skillsBucket}/ has one mode: always (in your instructions on every reply), drafting (you load it with get_drafting_skills when ${installation.operatorName} asks you to draft something), ${installation.reportMode} (${installation.workLabel} reports only), off. Call with no arguments to list every skill with its mode and description; pass skill (its name or id) and mode to change one. Change one only when ${installation.operatorName} asks.`,
    input_schema: { type: 'object' as const, properties: {
      skill: { type: 'string', description: `The skill's name (e.g. ${installation.skillExample}) or id (e.g. shared/core/${installation.skillExample}).` },
      mode: { type: 'string', enum: [...SKILL_MODES] },
    }, required: [] },
  },
  {
    name: 'get_drafting_skills',
    description: `Load the writing skills ${installation.operatorName} set for drafting. Call it before you write anything ${installation.operatorName} asked you to draft for ${him} (a message, email, post, comment, copy, a doc), and write the draft following every rule they give. Returns the skills' text, or says none are set.`,
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  },
  {
    name: 'location_settings',
    description: `Read or change ${installation.operatorName}'s location switches (same switches as the PWA Signals page → Location). askToConfirmPlaces: ask ${him} to confirm places ${he('was')} unsure about. rupertReviewsStops: you look at each stop and name the place (one model call per stop). weatherFollowsPhone: weather for ${his} phone's position (off: for home). placesInBrief: the morning brief sees where ${he('has')} been. Capture itself is the Location Signal's on/off (manage it like any signal). Call with no arguments to read; pass only the switches to change. Change one only when ${installation.operatorName} asks.`,
    input_schema: { type: 'object' as const, properties: {
      askToConfirmPlaces: { type: 'boolean' }, rupertReviewsStops: { type: 'boolean' }, weatherFollowsPhone: { type: 'boolean' }, placesInBrief: { type: 'boolean' },
    }, required: [] },
  },
  {
    name: 'get_personal_calendar',
    description: `Fetch ${installation.operatorName}'s personal Google Calendar events for the next 7 days. This is ${his} PERSONAL calendar only — separate from ${his} work (${installation.workLabel} Metrics) calendar. Call when asked about personal plans, appointments, social events, or what's coming up personally.`,
    input_schema: {
      type: 'object' as const,
      properties: {
        days: { type: 'number', description: 'How many days ahead to look. Default 7, max 14.' },
      },
      required: [],
    },
  },
  {
    name: 'refresh_environment',
    description: `Immediately re-poll all environment data sources (space weather, weather, GitHub, Prusa). Use when ${installation.operatorName} asks to refresh, update, or re-check any live data. Returns a summary of what was updated.`,
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  },
  {
    name: 'run_signal',
    description: `Force-run one or all signal monitors right now, regardless of their schedule. Use when ${installation.operatorName} asks to check, re-evaluate, or run a signal early. Set force=true when ${installation.operatorName} explicitly asks to re-run after a sync fix or data update — this bypasses the 12-hour brief dedup so fresh data actually reaches ${his} briefing queue. Call list_signals first to get the signal ID if a specific one is requested.`,
    input_schema: {
      type: 'object' as const,
      properties: {
        signal_id: { type: 'string', description: 'ID of the signal to run. Omit to run all active signals.' },
        force: { type: 'boolean', description: `Skip the 12-hour brief dedup window. Use when ${installation.operatorName} explicitly asks to re-run after a sync fix or data update.` },
      },
      required: [],
    },
  },
  {
    name: 'get_work_alerts',
    description: [
      "Fetch RupertPM's live work dashboard: unresolved email alerts and recent email classifications with stats.",
      `Use when ${installation.operatorName} asks: "any work alerts?", "what\'s in the PM queue?", "anything in the inbox?", "is there anything I need to action at work?", "what has PM been processing?".`,
      'Returns unresolved alerts (requiring attention) and a sample of recent classifications (create/edit/alert) with stats.',
    ].join(' '),
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  },
  {
    name: 'run_inline_python',
    description: [
      'Execute ad-hoc Python code in the rupert-sandbox and return the result.',
      'Use when a calculation, data transformation, or analysis is better done in Python than described in text.',
      'Use only supplied inputs. Network access is prohibited. Available libraries include numpy, scipy, pandas, matplotlib, scikit-learn, and more.',
      'Set `result = <value>` in your code — that value is returned as JSON.',
      'Times in inputs are local, each with its offset. inputs["today"] is the local date and inputs["time_zone"] the zone: use them, because the sandbox\'s own clock is UTC. In pandas, read times with utc=True and then tz_convert(inputs["time_zone"]), since the offset changes with the clocks.',
      'The code is ephemeral: it runs once and is discarded (but logged for audit).',
      'Do NOT use for persistent operations: an analysis that should keep running is proposed with propose_analysis, and runs only once it is built and released.',
      'Life retrieves data_sources before execution — never call get_location/get_health first and pass the result as inputs. data_sources fetches server-side before the sandbox runs; raw data never passes through the LLM context.',
    ].join(' '),
    input_schema: {
      type: 'object' as const,
      properties: {
        code: {
          type: 'string',
          description: 'Python code to execute. Set `result = <your_value>` to return a value. `inputs` dict is available (populated from data_sources + any manual inputs).',
        },
        data_sources: {
          type: 'object',
          description: [
            'Firestore collections to fetch and inject as inputs[<collection>] before the sandbox runs.',
            'Keys are collection names, values are number of days back to fetch.',
            'Available (signal outputs): sleep, steps, heart-rate, hrv (nightly), recovery, body, location (stops), daily (steps+HR+HRV+recovery per date).',
            'Example: { "body": 60, "daily": 60 } fetches 2 months of weight + daily metrics.',
            'Data is fetched server-side — never passes through LLM context.',
          ].join(' '),
          properties: {
            sleep:        { type: 'number', description: 'Days of nightly sleep (score, stages, duration, efficiency).' },
            steps:        { type: 'number', description: 'Days of daily steps (+ per-source).' },
            'heart-rate': { type: 'number', description: 'Days of resting/current HR.' },
            hrv:          { type: 'number', description: 'Days of nightly sleep HRV vs its 7/30-day baselines.' },
            recovery:     { type: 'number', description: 'Days of UH recovery/movement indices, VO2max, body temp.' },
            body:         { type: 'number', description: 'Days of weigh-ins (weight, body fat, day-over-day delta).' },
            location:     { type: 'number', description: 'Days of location stops.' },
            daily:        { type: 'number', description: 'Days of one-row-per-date steps + HR + HRV + recovery.' },
          },
          additionalProperties: false,
        },
        inputs: {
          type: 'object',
          description: 'Optional extra JSON values merged into inputs alongside any data_sources results.',
          additionalProperties: true,
        },
        timeout_sec: {
          type: 'number',
          description: 'Execution timeout in seconds. Default 60, max 540.',
        },
      },
      required: ['code'],
    },
  },
  {
    name: 'run_script',
    description: 'Execute a registered persistent sandbox script by its ID, over the signal data it declares: that is fetched for it, and rowsRead in the answer says how many rows of each it got. Use list_scripts to discover available script IDs.',
    input_schema: {
      type: 'object' as const,
      properties: {
        script_id: { type: 'string', description: 'The registered script ID (from list_scripts).' },
        inputs:    { type: 'object', description: 'Extra JSON inputs, only for a script that takes some. Never its signal data.', additionalProperties: true },
        timeout_sec: { type: 'number', description: 'Execution timeout in seconds. Default 60.' },
      },
      required: ['script_id'],
    },
  },
  {
    name: 'list_scripts',
    description: 'List all registered sandbox scripts (active and pending). Use to discover what scripts are available before calling run_script.',
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  },

  {
    name: 'propose_dependency',
    description: [
      'Propose adding a new Python package to the sandbox environment.',
      'Use when a calculation needs a library not in the current sandbox (numpy, scipy, pandas, scikit-learn, statsmodels, matplotlib, seaborn, polars, plotly, pyarrow, httpx, requests are already available).',
      `${installation.operatorName} gets a notification with the package details to approve. The sandbox image rebuilds on approval (~3-5 min).`,
      `Always confirm with ${installation.operatorName} before calling this.`,
    ].join(' '),
    input_schema: {
      type: 'object' as const,
      properties: {
        package: { type: 'string', description: 'PyPI package name, e.g. "lightgbm".' },
        version: { type: 'string', description: 'Version constraint, e.g. ">=1.3.0". Optional.' },
        reason:  { type: 'string', description: 'Why this package is needed — what analysis it enables.' },
      },
      required: ['package', 'reason'],
    },
  },
  {
    name: 'save_report',
    description: [
      'Save an HTML report to GCS and return a shareable signed URL (valid ~7 days, non-indexable, un-guessable).',
      `Use after generating a report with run_inline_python to give ${installation.operatorName} a clickable link.`,
      'The HTML should be a complete self-contained document with inline styles — no external CSS.',
      `Always call this when ${installation.operatorName} asks for a report, chart summary, or anything ${he()} might want to share or revisit.`,
    ].join(' '),
    input_schema: {
      type: 'object' as const,
      properties: {
        html:  { type: 'string', description: 'Full self-contained HTML document.' },
        title: { type: 'string', description: 'Report title — used in the filename and <title> tag.' },
      },
      required: ['html', 'title'],
    },
  },
  {
    name: 'create_work_ticket',
    description: [
      'Create a ClickUp work ticket via RupertPM.',
      `Use when ${installation.operatorName} says: "create a ticket for X", "log this as a task", "add a ClickUp ticket", "make a ticket to X".`,
      'Returns the ClickUp URL directly in chat once the ticket is created.',
      'listKey is optional — if omitted PM uses the first configured list.',
      'priority: 1=urgent 2=high 3=normal(default) 4=low.',
    ].join(' '),
    input_schema: {
      type: 'object' as const,
      properties: {
        title:       { type: 'string', description: 'Ticket title.' },
        description: { type: 'string', description: 'Ticket description or body text.' },
        list_key:    { type: 'string', description: 'ClickUp list key to route the ticket into. Omit to use the first configured list.' },
        priority:    { type: 'number', description: '1=urgent 2=high 3=normal 4=low. Default 3.' },
        tags:        { type: 'array', items: { type: 'string' }, description: 'Optional tag labels.' },
      },
      required: ['title'],
    },
  },

  {
    name: 'hn_get_feed',
    description: 'Fetch the current Hacker News front page for a given list. Use for "what\'s on HN right now", "top stories", "recent posts". Cheap read — safe to call proactively.',
    input_schema: {
      type: 'object' as const,
      properties: {
        list: { type: 'string', enum: ['top', 'new', 'best', 'ask', 'show', 'job'], description: 'Which HN list to fetch. Default top.' },
        page: { type: 'number', description: 'Page number, 0-based. Default 0. Each page is 30 stories.' },
      },
      required: [],
    },
  },
  {
    name: 'hn_search',
    description: [
      'Search Hacker News via Algolia. Use for "find HN threads about X", "who\'s discussing Y on HN", "any recent HN posts on Z".',
      'Sort by relevance (default) or date. tags=story searches submissions; tags=comment searches comment bodies; tags=story,front_page limits to front-page stories only.',
    ].join(' '),
    input_schema: {
      type: 'object' as const,
      properties: {
        query:      { type: 'string', description: 'The search phrase.' },
        tags:       { type: 'string', description: 'Algolia tags. Default "story". Try "story,front_page" for front-page-only, or "comment" for comment bodies.' },
        sortByDate: { type: 'boolean', description: 'true = newest first. false (default) = relevance.' },
        hitsPerPage: { type: 'number', description: 'Max results. Default 30, max 100.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'hn_get_thread',
    description: `Fetch a full HN story + its comment tree by item ID. Use when ${installation.operatorName} references a specific story ("that thread about X"), or after hn_search / hn_get_feed to see what the comments say.`,
    input_schema: {
      type: 'object' as const,
      properties: {
        id: { type: 'number', description: 'The HN item ID (e.g. from search results objectID or feed items).' },
      },
      required: ['id'],
    },
  },

  {
    name: 'clickup_get_task',
    description: [
      `Live-fetch a single ClickUp task with FULL DETAIL — description, custom fields, comment history, time entries, checklists, subtasks — via PM (${installation.pmLabel}). Use whenever ${installation.operatorName} asks for a report or detail on one specific ticket, or anything about effort spent, who worked on it, or what was said in comments.`,
      'Accepts a raw task ID ("86dw8xyz") OR a full https://app.clickup.com/t/{id} URL.',
      'For 2+ tickets, use clickup_get_many_tasks — do NOT loop this call.',
    ].join(' '),
    input_schema: {
      type: 'object' as const,
      properties: {
        task: { type: 'string', description: 'Task ID or ClickUp URL.' },
      },
      required: ['task'],
    },
  },
  {
    name: 'clickup_get_many_tasks',
    description: [
      `Bulk live-fetch of multiple ClickUp tasks with FULL DETAIL — via PM. Use whenever ${installation.operatorName} pastes 2+ ClickUp URLs / task IDs and asks for a report, effort summary, or aggregated view.`,
      'Runs up to 6 fetches in parallel through PM. Per-task errors reported inline; the rest still return.',
      'Result includes per-task effort totals (totalTrackedMs) plus full comment history — enough to write a substantive report without further calls.',
    ].join(' '),
    input_schema: {
      type: 'object' as const,
      properties: {
        tasks: {
          type:  'array',
          items: { type: 'string' },
          description: 'Array of task IDs and/or ClickUp URLs (mixed OK).',
        },
      },
      required: ['tasks'],
    },
  },
  {
    name: 'clickup_query_tasks',
    description: [
      'Read-only count + listing of ClickUp tasks matching a filter — via PM\'s Firestore mirror. Use for "how many [list] tickets [in date range]", "what\'s open on [list]", or any AUTHORITATIVE COUNT question.',
      'Fast (~200ms) — metadata only (title, status, assignees, dates, list). Does NOT return description, comments, or time entries — use clickup_get_task / clickup_get_many_tasks for those.',
      'Filters AND together. Dates take ISO strings ("2026-04-01"). For "in April 2026" pair createdAfter="2026-04-01" + createdBefore="2026-05-01".',
    ].join(' '),
    input_schema: {
      type: 'object' as const,
      properties: {
        listName:         { type: 'string', description: installation.listNameHelp },
        statusIn:         { type: 'array', items: { type: 'string' }, description: 'Match if task status is in this set.' },
        titleContains:    { type: 'string', description: 'Substring match against task title.' },
        assigneeContains: { type: 'string', description: 'Substring match against assignee username/email.' },
        createdAfter:     { type: 'string', description: 'ISO date — tasks created on or after.' },
        createdBefore:    { type: 'string', description: 'ISO date — tasks created strictly before.' },
        closedAfter:      { type: 'string', description: 'ISO date — tasks closed on or after.' },
        closedBefore:     { type: 'string', description: 'ISO date — tasks closed strictly before.' },
        openOrClosed:     { type: 'string', enum: ['open', 'closed'], description: 'Narrow to open or closed.' },
        maxMatches:       { type: 'number', description: 'Cap on rows returned. Default 100, ceiling 500.' },
      },
    },
  },
  {
    name: 'household_note',
    description: `Keep what ${installation.operatorName} tells you about ${his} household, in ${his} words: who does what for ${installation.childName} (\"${installation.driverExample} drives Thursdays\", \"I take ${kid.him} to ${installation.classLabel}\"), when the morning card read ${installation.childName}'s schedule wrong. The card reads these beside ${installation.childName}'s day and they win over the pattern. action add (text, reason), remove (id, from list), list.`,
    input_schema: {
      type: 'object' as const,
      properties: {
        action: { type: 'string', enum: ['add', 'remove', 'list'] },
        text:   { type: 'string', description: `add: the note in ${installation.operatorName}'s words.` },
        id:     { type: 'string', description: 'remove: the note id from list.' },
        reason: { type: 'string', description: `${installation.operatorName}'s words that asked for it.` },
      },
      required: ['action'],
    },
  },
  {
    name: 'otto_get_schedule',
    description: `Read Otto's v2 schedule — the baseline day frames (school/open, with wake/sleep and the school block), recurring fixtures (practice, games), this week's occurrences, and dated one-offs. Otto is the kiosk AGENT for ${installation.operatorName}'s ${installation.relationship} ${installation.childName}${installation.childAgeLabel} — Otto is the agent, never the child; call ${his} ${installation.relationship} ${installation.childName}. ALWAYS call this first before changing anything, so you use exact fixture ids.`,
    input_schema: { type: 'object' as const, properties: {} },
  },
  {
    name: 'otto_set_day',
    description: `Change a SINGLE date on Otto's schedule — the common ad-hoc edits. effect='day_off' (no school: holiday/sick day), 'half_day' (school starts/ends early — pass start and/or end as \"HH:mm\"), 'cancel' (cancel a fixture that day — pass label or id), 'add' (a one-time TIMED event — pass label + at), 'note' (a whole-day note in the kiosk's reminder lane, no time — pass label, e.g. \"Wear green\"; scope='week' shows it all week), or 'remove_note' (remove a day note — pass its id from otto_get_schedule). Dress-up, theme, spirit-week, bring-something and school-event days are 'note', never 'add'. The tool verifies the change (compiled day, or for notes the stored schedule) and tells you if it didn't take. Confirm significant changes with ${installation.operatorName} first.`,
    input_schema: {
      type: 'object' as const,
      properties: {
        date:   { type: 'string', description: 'The date to change, "YYYY-MM-DD".' },
        effect: { type: 'string', enum: ['day_off', 'half_day', 'cancel', 'add', 'note', 'remove_note'], description: 'What to do to that day.' },
        start:  { type: 'string', description: 'half_day only: school start "HH:mm" (delayed open).' },
        end:    { type: 'string', description: 'half_day only: school end "HH:mm" (early dismissal).' },
        label:  { type: 'string', description: `cancel: the fixture to cancel; add: the event name; note: short kiosk text a ${installation.kioskReader} reads (max 40 chars), e.g. "Wear green".` },
        id:     { type: 'string', description: 'cancel: exact fixture id from otto_get_schedule (instead of label); remove_note: the note id from otto_get_schedule.' },
        scope:  { type: 'string', enum: ['day', 'week'], description: "note only: 'day' (default) = that date; 'week' = shown all week (spirit week)." },
        at:     { type: 'string', description: 'add only: start time "HH:mm".' },
        detail: { type: 'string', description: 'add only: optional prose for the kiosk tile.' },
      },
      required: ['date', 'effect'],
    },
  },
  {
    name: 'otto_set_occurrence',
    description: "Set THIS WEEK'S instance of a recurring fixture — which day practice is, a game's kickoff time, or a rain-out. Pass the fixtureId (from otto_get_schedule) and the date; 'at' sets the time, skip=true cancels it this week. Verifies on the compiled day.",
    input_schema: {
      type: 'object' as const,
      properties: {
        fixtureId: { type: 'string', description: 'Fixture id from otto_get_schedule (e.g. "soccer-practice").' },
        date:      { type: 'string', description: 'The date for this occurrence, "YYYY-MM-DD".' },
        at:        { type: 'string', description: 'Optional time "HH:mm" (e.g. a game kickoff).' },
        skip:      { type: 'boolean', description: 'true = cancel this fixture this week.' },
      },
      required: ['fixtureId', 'date'],
    },
  },
  {
    name: 'otto_set_windows',
    description: "Set Otto's everyday wake/sleep for a day frame (RARE — the recurring defaults, not a one-day change; for one day use otto_set_day). frame='school' (weekdays) or 'open' (weekends/holidays). Times 24-hour \"HH:mm\". Pass only what you're changing.",
    input_schema: {
      type: 'object' as const,
      properties: {
        frame: { type: 'string', enum: ['school', 'open'], description: 'Which frame to edit. Default "school".' },
        wake:  { type: 'string', description: 'Wake time "HH:mm" for this frame.' },
        sleep: { type: 'string', description: 'Lights-out time "HH:mm" for this frame.' },
      },
    },
  },
  childMessageTool(DEFAULT_OTTO_PARENTS),
  {
    name: 'home_groceries',
    description: "Read the household's groceries from Home, the agent that keeps them: the list, the Instacart cart and when it was last read, the plan for the next shop, what is usually due at the shops after it, and the last order. With find, also the products and past purchases whose names share a word with it, with prices. It changes nothing.",
    input_schema: { type: 'object' as const, properties: { find: { type: 'string', description: 'Words to look for among the products and past purchases, e.g. "ground pork".' } } },
  },
  {
    name: 'home_recipes',
    description: 'Read the recipes the household keeps, from Home: their names, servings and times. With find, the ones whose name or ingredients share a word with it, the closest of them whole, with ingredients and steps. It changes nothing.',
    input_schema: { type: 'object' as const, properties: { find: { type: 'string', description: 'Words to look for in the names and ingredients, e.g. "icebox pie".' } } },
  },
  {
    name: 'school_mail',
    description: `School email → ${installation.childName}'s kiosk. Emails from allowlisted senders (the PTA, ${installation.schoolLabel}) are read every 15 min; dated items for ${installation.childName} (dress-up days, spirit week, bring-item days, no school, early dismissal, school events) go onto Otto automatically and are verified on the compiled day. action 'status': settings + recent emails and what each did. 'find_senders': search ${installation.operatorName}'s inbox (default: last 60 days, PTA / ${installation.schoolLabel}) and list senders with counts, to confirm the allowlist. 'set_senders': replace the allowlist (addresses or @domains). 'add_sender' / 'remove_sender': one entry. 'set_grade': ${installation.childName}'s grade. 'set_teacher': ${installation.childName}'s teacher's name as class schedules list it (e.g. Maple; empty clears it), so a class-by-class schedule maps to ${kid.his} class. 'set_rules': ${installation.operatorName}'s kiosk rules in ${his} words, the full text, replacing the old (e.g. 'No field trips that need a permission slip.'; food days are decided in code: according to the configured food rules); read with every email; show the current ones with status first and keep what ${he()} didn't change. 'pause' / 'resume'. 'undo': remove one entry from the kiosk by its id (ids start with mail-; get them from status).`,
    input_schema: {
      type: 'object' as const,
      properties: {
        action:  { type: 'string', enum: ['status', 'find_senders', 'set_senders', 'add_sender', 'remove_sender', 'set_grade', 'set_teacher', 'set_rules', 'pause', 'resume', 'undo'] },
        teacher: { type: 'string', description: `set_teacher: ${installation.childName}'s teacher's last name, e.g. 'Maple' ('' clears it).` },
        rules:   { type: 'string', description: `set_rules: the full kiosk rules text in ${installation.operatorName}'s words (replaces the old text).` },
        senders: { type: 'array', items: { type: 'string' }, description: "set_senders: the full allowlist, e.g. ['pta@pta.example.test', '@school.example.test']." },
        sender:  { type: 'string', description: 'add_sender / remove_sender: one address or @domain.' },
        query:   { type: 'string', description: 'find_senders: a Gmail search to use instead of the default.' },
        grade:   { type: 'number', description: `set_grade: ${installation.childName}\'s grade (0 = kindergarten).` },
        id:      { type: 'string', description: "undo: the entry id from status (starts with mail-)." },
      },
      required: ['action'],
    },
  },
  {
    name: 'manage_routines',
    description: `Manage ${installation.operatorName}'s ROUTINE PLACES — recurring place×time rules that name where ${he('is')} (e.g. M–F 3pm → ${installation.routineExample}). A match is a strong prior so a stop resolves to that place even when ${he('parks')} in an unusual spot. action 'list' shows all; 'set' adds/updates the routine for a place (matched by name/alias); 'remove' deletes by id or place name. A routine points at one of ${installation.operatorName}'s confirmed places.`,
    input_schema: {
      type: 'object' as const,
      properties: {
        action:    { type: 'string', enum: ['list', 'set', 'remove'] },
        placeName: { type: 'string', description: "For 'set'/'remove': the confirmed place this routine points at (matched case-insensitively by name or alias)." },
        label:     { type: 'string', description: `Human label, e.g. '${installation.routineExample} pickup'.` },
        days:      { type: 'array', items: { type: 'number' }, description: `Local days: 0=Sun … 6=Sat. Weekdays = [1,2,3,4,5].` },
        startTime: { type: 'string', description: `"HH:mm" window start, on the clock of the place itself.` },
        endTime:   { type: 'string', description: `"HH:mm" window end, on the same clock.` },
        radiusM:   { type: 'number', description: 'How near the stop must be to the place to count (default 500 m — generous for a school + its pickup lanes).' },
        id:        { type: 'string', description: "For 'remove': exact routine id from 'list'." },
      },
      required: ['action'],
    },
  },
];

const localClock = (iso: string): string => withZone(fmtTime(iso), iso);

async function handleGetHealth(include?: string[]): Promise<string> {
  const all = !include || include.length === 0;
  const want = (k: string) => all || include!.includes(k);

  const today = daysAgo(-1);
  const safe = <T>(p: Promise<T>) => p.catch(() => null);
  const [sleepV, hrvV, hrvWeek, bodySeries, stepsV, hrV, recoveryV] = await Promise.all([
    want('sleep') ? safe(SignalReader.current('sleep')) : null,
    want('hrv')   ? safe(SignalReader.current('hrv')) : null,
    want('hrv')   ? safe(SignalReader.series('hrv', { from: daysAgo(7), to: today })) : null,
    want('body')  ? safe(SignalReader.series('body', { from: daysAgo(30), to: today })) : null,
    want('daily') ? safe(SignalReader.current('steps')) : null,
    want('daily') ? safe(SignalReader.current('heart-rate')) : null,
    want('daily') ? safe(SignalReader.current('recovery')) : null,
  ]);
  const sleep = sleepV?.value ?? null;
  const hrvSummary = hrvV ? {
    nightlyHrvMs:        hrvV.value.nightlyHrvMs,
    sevenDayBaselineMs:  hrvV.value.sevenDayBaselineMs,
    deltaPct:            hrvV.value.deltaPct,
    thirtyDayBaselineMs: hrvV.value.thirtyDayBaselineMs,
    weekVsMonthPct:      hrvV.value.weekVsMonthPct,
    dataDate:            hrvV.value.dataDate,
    last7Nights:         (hrvWeek ?? []).map(v => ({ date: v.key, nightlyHrvMs: v.value.nightlyHrvMs })),
  } : null;
  const bodyReadings = (bodySeries ?? []).map(v => v.value).reverse();
  const bodyLatest   = bodyReadings[0] ?? null;
  const daily = (stepsV || hrV || recoveryV) ? {
    date:  stepsV?.value.date ?? hrV?.value.date ?? recoveryV?.value.date ?? null,
    steps: stepsV?.value.steps ?? null, stepsBySource: stepsV?.value.stepsBySource,
    restingHeartRate: hrV?.value.restingHeartRate ?? null, currentHeartRate: hrV?.value.currentHeartRate ?? null,
    currentHeartRateAt: localIso(hrV?.value.currentHeartRateAt, HERE) || null,
    ...(recoveryV?.value ?? {}),
  } : null;
  return JSON.stringify({ sleep, hrv: hrvSummary, bodyLatest, bodyHistory: bodyReadings, daily }, null, 0);
}

function groupOutings(allStops: any[]): any[] {
  const sorted = [...allStops].sort(
    (a, b) => (a.arrivedAt ?? '').localeCompare(b.arrivedAt ?? '')
  );

  const outings: any[] = [];
  let i = 0;

  while (i < sorted.length) {
    const s = sorted[i];
    if (s.atHome && s.leftAt) {
      const departedHomeAt: string = s.leftAt;
      const outingStops: any[] = [];
      let returnedHomeAt: string | null = null;

      let j = i + 1;
      while (j < sorted.length) {
        const next = sorted[j];
        if (next.atHome && next.arrivedAt >= departedHomeAt) {
          returnedHomeAt = next.arrivedAt;
          break;
        } else if (!next.atHome) {
          outingStops.push({
            placeName:     next.placeName    ?? null,
            placeAddress:  next.placeAddress ?? null,
            geocodeFailed: !next.placeName && !next.placeAddress,
            arrivedAt:     next.arrivedAt,
            leftAt:        next.leftAt       ?? null,
          });
        }
        j++;
      }

      const durationMin = returnedHomeAt
        ? Math.round(
            (new Date(returnedHomeAt).getTime() - new Date(departedHomeAt).getTime()) / 60_000
          )
        : null;

      outings.push({ departedHomeAt, returnedHomeAt, durationMin, stops: outingStops, inProgress: returnedHomeAt == null });
      i = returnedHomeAt != null ? j + 1 : sorted.length;
    } else {
      i++;
    }
  }

  return outings.sort((a, b) => b.departedHomeAt.localeCompare(a.departedHomeAt)).slice(0, 3);
}

async function handleGetLocation(days: number = 7): Promise<string> {
  const todayET = localDate(Date.now());

  const clampedDays = Math.min(Math.max(days, 1), 30);
  const sinceMs = Date.now() - clampedDays * 24 * 60 * 60 * 1000;
  const sinceTimestamp = new Date(sinceMs).toISOString();
  const windowStart = localDate(sinceMs);

  const loc = await SignalReader.locationWindow(sinceTimestamp, 200).catch(() => null);
  const current = loc?.value.device ?? null;
  const allStopsRaw: any[] = loc?.value.stops ?? [];

  const allOutings = groupOutings(allStopsRaw);

  const outingsByDate: Record<string, any[]> = {};
  for (const o of allOutings) {
    const d = localDate(o.departedHomeAt);
    if (!outingsByDate[d]) outingsByDate[d] = [];
    outingsByDate[d].push(o);
  }

  const stopsByDate: Record<string, any[]> = {};
  for (const s of allStopsRaw) {
    if (s.atHome) continue;
    const d = s.arrivedAt
      ? localDate(s.arrivedAt)
      : (s.date ?? null);
    if (!d) continue;
    if (!stopsByDate[d]) stopsByDate[d] = [];
    stopsByDate[d].push(s);
  }

  const allDates = Array.from(new Set([...Object.keys(outingsByDate), ...Object.keys(stopsByDate)]));

  const history = allDates
    .sort((a, b) => b.localeCompare(a))
    .map(date => {
      const outings = (outingsByDate[date] ?? []).map((o: any) => ({
        ...o,
        departedHomeAt: localClock(o.departedHomeAt),
        returnedHomeAt: o.returnedHomeAt ? localClock(o.returnedHomeAt) : null,
        stops: o.stops.map((st: any) => ({
          ...st,
          arrivedAt: st.arrivedAt ? localClock(st.arrivedAt) : null,
          leftAt:    st.leftAt    ? localClock(st.leftAt)    : null,
        })),
      }));
      const outingArrivals = new Set(
        (outingsByDate[date] ?? []).flatMap((o: any) => o.stops.map((st: any) => st.arrivedAt))
      );
      const stops = (stopsByDate[date] ?? [])
        .filter((s: any) => !outingArrivals.has(s.arrivedAt))
        .sort((a: any, b: any) => (b.arrivedAt ?? '').localeCompare(a.arrivedAt ?? ''))
        .map((s: any) => ({
          stopId:        s.id ?? null,
          placeName:     s.placeName    ?? null,
          placeSource:   s.placeSource  ?? 'guess',
          placeAddress:  s.placeAddress ?? null,
          atHome:        false,
          geocodeFailed: !s.placeName && !s.placeAddress,
          nameTentative: s.placeConfident === false,
          arrivedAt:     s.arrivedAt ? localClock(s.arrivedAt) : null,
          leftAt:        s.leftAt    ? localClock(s.leftAt)    : null,
        }));
      return { date, outings, stops };
    })
    .filter(d => d.outings.length > 0 || d.stops.length > 0);

  const openTransit = current?.status === 'in_transit'
    ? {
        status:           'in_transit',
        departedAt:       current.departedAt       ? localClock(current.departedAt)       : null,
        lastWaypointAt:   current.lastWaypointAt   ? localClock(current.lastWaypointAt)   : null,
      }
    : null;

  const currentET = current ? {
    ...current,
    arrivedAt:  current.arrivedAt  ? localClock(current.arrivedAt)  : current.arrivedAt,
    departedAt: current.departedAt ? localClock(current.departedAt) : current.departedAt,
    updatedAt:  current.updatedAt  ? localClock(current.updatedAt)  : current.updatedAt,
  } : null;

  return JSON.stringify({
    current:    currentET,
    openTransit,
    history,
    windowDays:   days,
    windowStart,
    todayET,
  }, null, 0);
}

async function pmAttentionNow(): Promise<string | null> {
  const load = await SignalReader.current('workload').catch(() => null);
  const a = readAttention((load?.value.agents?.rupert_pm as any)?.attention);
  return a ? formatAttention(a) : null;
}

async function handleGetWorkContext(): Promise<string> {
  try {
    const { data } = await readSwarmState();
    const json  = data as any;
    const state = json?.state;
    if (!state) return JSON.stringify({ error: 'No swarm state available' });
    const ww = state.workWeek ?? null;
    return JSON.stringify({ workWeek: ww, updatedAt: state.updatedAt ?? null, attention: await pmAttentionNow() }, null, 0);
  } catch (err: any) {
    return JSON.stringify({ error: err?.message ?? 'Failed to fetch work context' });
  }
}

async function handleGetProfile(): Promise<string> {
  const [workSnap, personalSnap] = await Promise.all([
    db.collection(COL.profile).doc('work').get().catch(() => null),
    db.collection(COL.profile).doc('personal').get().catch(() => null),
  ]);
  return JSON.stringify({
    work:     workSnap?.data()     ?? null,
    personal: personalSnap?.data() ?? null,
  }, null, 0);
}

async function handleGetPersonalCalendar(days?: number): Promise<string> {
  try {
    const events = await getPersonalEvents(Math.min(days ?? 7, 14));
    return buildPersonalCalendarContext(events);
  } catch (err: any) {
    return `Personal calendar unavailable: ${err?.message}. (Run npm run setup:personal-oauth in agents/life to configure.)`;
  }
}

async function handleGetEnvironment(): Promise<string> {
  const safe = <T>(p: Promise<T>) => p.catch(() => null);
  const [w, x, gh, solar] = await Promise.all([
    safe(SignalReader.current('weather')), safe(SignalReader.current('xray')),
    safe(SignalReader.current('work-activity')), safe(SignalReader.current('solar')),
  ]);
  const readings: any[] = [
    ...(w ? [{ adapterId: 'openweather', ...w.value }] : []),
    ...(x ? [{ adapterId: 'noaa-xray', ...x.value }] : []),
    ...(gh ? [{ adapterId: 'github', ...gh.value }] : []),
  ];
  const recent = await recentSolarTransitions(48).catch(() => null);
  const kpMeta: any = (solar?.value as any)?.readings?.['noaa-kp']?.metadata ?? null;
  const fcSlots: { time: string; kp: number }[] = Array.isArray(kpMeta?.forecast72h) ? kpMeta.forecast72h : [];
  const nowIso = new Date().toISOString();
  const solarStates = solar ? {
    signal: 'Solar Storm (hysteresis)', evaluatedAt: solar.value.evaluatedAt, anyFiring: solar.value.anyFiring,
    now: (solar.value as any).inputs ?? null,
    rules: solarRulesForReasoner(solar.value.rules),
    last48h: recent === null ? 'unreadable' : recent.map(t => ({
      at: fmtDateTime(t.at), rule: t.name, change: `${t.from ?? '?'} → ${t.to}`, value: t.value,
    })),
    last48hNote: 'Each rule change the signal recorded: armed → sustaining (condition met, waiting out its sustain time) → firing (the alert) → cooling → armed. A firing row is an alert that fired, at that time and value.',
    kpForecast: fcSlots.length ? { peakNext24h: kpForecastPeak(fcSlots, nowIso, 24), slots: fcSlots.slice(0, 8).map(f => ({ at: fmtDateTime(kpSlotTime(f.time)), kp: f.kp })) } : null,
  } : null;
  const trimmed: any[] = readings.map((r: any) => {
    const meta = r.metadata ? { ...r.metadata } : {};
    delete meta.history7d;
    if (meta.hourlyForecast) meta.hourlyForecast = meta.hourlyForecast.slice(0, 3);
    if (meta.dailyForecast)  meta.dailyForecast  = meta.dailyForecast.slice(0, 3);
    if (meta.forecast72h)    meta.forecast72h     = meta.forecast72h.slice(0, 4).map((f: { time: string }) => ({ ...f, time: fmtDateTime(kpSlotTime(f.time)) }));
    return { adapterId: r.adapterId, value: r.value, unit: r.unit, label: r.label, readingAt: r.readingAt, metadata: meta };
  });
  if (solarStates) trimmed.push(solarStates);
  return JSON.stringify(trimmed, null, 0);
}

async function handleGetResearch(): Promise<string> {
  const programs = await getAllResearchPrograms().catch(() => []);
  const withSnaps = await Promise.all(
    programs.map(async (p: any) => ({
      id:              p.id,
      title:           p.title,
      status:          p.status,
      hypothesis:      p.hypothesis,
      recentSnapshots: await getRecentResearchSnapshots(p.id, 3).catch(() => []),
    }))
  );
  return JSON.stringify(withSnaps, null, 0);
}

async function handleSetReminder(message: string, dueMinutes: number): Promise<string> {
  const dueAt = new Date(Date.now() + dueMinutes * 60_000);
  await createReminder(message, dueAt, 'chat', 'sms');
  return JSON.stringify({ ok: true, message, dueAt: fmtDateTime(dueAt) });
}

async function handleAnnotateResearch(
  programId: string,
  type: 'note' | 'datapoint' | 'anomaly' | 'adjustment',
  text: string,
  date?: string,
  title?: string,
): Promise<string> {
  const today = fmtDate(new Date());
  const id = await addAnnotation(programId, {
    ...(title ? { title } : {}),
    type,
    text,
    date: date ?? today,
    addedBy: 'rupert',
  });
  return JSON.stringify({ ok: true, id, programId, type, date: date ?? today });
}

async function handleEditResearchProgram(input: any): Promise<string> {
  const { program_id, ...rest } = input;
  const allowed = ['title', 'hypothesis', 'status', 'windowDays', 'alertConditions'];
  const updates: any = {};
  for (const k of allowed) {
    if (rest[k] !== undefined) updates[k] = rest[k];
  }
  if (Object.keys(updates).length === 0) {
    return JSON.stringify({ ok: false, error: 'No valid fields provided to update.' });
  }
  await updateProgram(program_id, updates);
  return JSON.stringify({ ok: true, programId: program_id, updated: Object.keys(updates) });
}

async function handleRefreshEnvironment(): Promise<string> {
  const results = await pollAllAdapters();
  const ok  = results.filter(r => r.status === 'ok').map(r => r.adapterId);
  const err = results.filter(r => r.status === 'error').map(r => `${r.adapterId}: ${r.error}`);
  return JSON.stringify({ ok, errors: err, updatedAt: new Date().toISOString() });
}

async function handleRunSignal(signalId?: string, force?: boolean): Promise<string> {
  const snap = signalId
    ? await db.collection(COL.signals).doc(signalId).get().then(d => d.exists ? [{ id: d.id, ...d.data() }] : [])
    : await db.collection(COL.signals).where('status', '==', 'active').get()
        .then(s => s.docs.map(d => ({ id: d.id, ...d.data() })));

  if (snap.length === 0) return JSON.stringify({ ok: false, error: 'No matching signals found' });

  const results: string[] = [];
  for (const sig of snap) {
    try {
      await runSignal(sig as any, { force: !!force });
      results.push((sig as any).name ?? sig.id);
    } catch (e: any) {
      results.push(`${(sig as any).name ?? sig.id} (error: ${e?.message})`);
    }
  }
  return JSON.stringify({ ok: true, ran: results, force: !!force });
}

async function handleRequestMeeting(input: {
  attendee_email?:   string;
  attendee_name?:    string;
  duration_minutes?: number;
  window_start:      string;
  window_end:        string;
  title?:            string;
  requested_time?:   string;
  context?:          string;
}): Promise<string> {
  const { requestId, refused } = await requestAvailability({
    attendeeEmail:   input.attendee_email ?? '',
    attendeeName:    input.attendee_name,
    durationMinutes: input.duration_minutes ?? 30,
    windowStart:     input.window_start,
    windowEnd:       input.window_end,
    title:           input.title,
    requestedTime:   input.requested_time,
    context:         input.context,
  });
  const who = input.attendee_name ?? input.attendee_email ?? 'personal block';
  if (refused) return `PM did not take the scheduling request for "${who}" (requestId: ${requestId}): ${refused}. Nothing is coming: no options or push. Tell ${installation.operatorName}, and ask ${him} how ${he('wants')} to proceed.`;
  const timeNote = input.requested_time ? ` at ${input.requested_time}` : ` between ${input.window_start} and ${input.window_end}`;
  return `Scheduling request sent to PM (requestId: ${requestId}). PM is checking the work calendar for "${who}" — ${input.duration_minutes ?? 30} min${timeNote}. ${installation.operatorName} will get a push notification to confirm.`;
}

async function handleGetWorkAlerts(): Promise<string> {
  try {
    const { reply } = await sendCommand<any>('WORK_ALERTS_QUERY', { limit: 50 }, { to: 'rupert-pm', timeoutMs: 30_000 });
    const data = reply ?? {};

    const alerts  = (data.unresolvedAlerts ?? []).map((a: any) => ({
      id:        a.id,
      subject:   a.subject ?? a.emailSubject ?? null,
      sender:    a.sender  ?? a.fromEmail    ?? null,
      summary:   a.summary ?? null,
      timestamp: a.timestamp ?? null,
    }));

    const recent = (data.recentClassifications ?? []).slice(0, 10).map((c: any) => ({
      action:  c.action,
      subject: c.emailSubject ?? c.subject ?? null,
      sender:  c.fromEmail    ?? c.sender  ?? null,
      list:    c.list ?? null,
      title:   c.task?.title ?? null,
    }));

    return JSON.stringify({
      unresolvedAlerts: alerts,
      recentClassifications: recent,
      stats: data.stats ?? null,
    }, null, 0);
  } catch (err: any) {
    return JSON.stringify({ error: err?.message ?? 'Failed to fetch PM dashboard' });
  }
}

async function handleCreateWorkTicket(input: {
  title:        string;
  description?: string;
  list_key?:    string;
  priority?:    number;
  tags?:        string[];
}): Promise<string> {
  const result = await requestTicketCreate({
    title:       input.title,
    description: input.description,
    listKey:     input.list_key,
    priority:    input.priority,
    tags:        input.tags,
  });

  if (result.taskUrl) {
    return `Ticket created: ${result.taskUrl}`;
  }
  return `Ticket queued (PM is spinning up) — it'll appear in ClickUp within ~30 s.`;
}

async function handleSchoolMail(input: Record<string, any>): Promise<string> {
  const action = String(input.action ?? 'status');
  const settings = await getSchoolMailSettings();
  const show = (s: typeof settings) => `Senders: ${s.senders.length ? s.senders.join(', ') : `(none yet; nothing is read until ${installation.operatorName} confirms senders)`}. ${installation.childName}'s grade: ${s.grade}. Teacher: ${s.teacher || '(not set)'}. ${s.enabled ? 'On' : 'PAUSED'}. Kiosk rules: ${s.rules ? `"${s.rules}"` : '(none)'}.`;
  try {
    switch (action) {
      case 'status':
        return `${show(settings)}\n\nRecent school email:\n${await listSchoolMailLedger()}`;
      case 'find_senders': {
        const q = String(input.query ?? '').trim() || installation.schoolSearch;
        const rows = await senderCounts(q);
        if (!rows.length) return `No mail matched: ${q}`;
        return `Senders matching ${q} (count, last subject). Ask ${installation.operatorName} which are the PTA and ${installation.schoolLabel} before set_senders:\n` +
          rows.slice(0, 25).map(r => `• ${r.address} ×${r.count} — ${r.from} — "${r.lastSubject.slice(0, 80)}"`).join('\n');
      }
      case 'set_senders':
        return `Saved. ${show(await setSchoolMailSettings({ senders: Array.isArray(input.senders) ? input.senders : [] }, 'chat'))}`;
      case 'add_sender':
        return `Saved. ${show(await setSchoolMailSettings({ senders: [...settings.senders, input.sender] }, 'chat'))}`;
      case 'remove_sender': {
        const drop = parseSender(input.sender);
        return `Saved. ${show(await setSchoolMailSettings({ senders: settings.senders.filter(s => s !== drop) }, 'chat'))}`;
      }
      case 'set_grade':
        return `Saved. ${show(await setSchoolMailSettings({ grade: input.grade }, 'chat'))}`;
      case 'set_teacher':
        return `Saved. ${show(await setSchoolMailSettings({ teacher: String(input.teacher ?? '') }, 'chat'))} Applies to emails read from now on.`;
      case 'set_rules':
        return `Saved. ${show(await setSchoolMailSettings({ rules: String(input.rules ?? '') }, 'chat'))} New rules apply to emails read from now on; ask ${installation.operatorName} if ${he('wants')} an earlier email re-read.`;
      case 'pause':
        return `Saved. ${show(await setSchoolMailSettings({ enabled: false }, 'chat'))}`;
      case 'resume':
        return `Saved. ${show(await setSchoolMailSettings({ enabled: true }, 'chat'))}`;
      case 'undo':
        return (await undoSchoolMailEntry(String(input.id ?? ''))).message;
      default:
        return `Unknown action "${action}".`;
    }
  } catch (e: any) {
    if (/insufficient|scope|403/i.test(String(e?.message))) return `Can't read Gmail yet: the personal Google token has no Gmail access. ${installation.operatorName} needs to re-run the personal OAuth setup with gmail.readonly (${e?.message}).`;
    return `Tool error: ${e?.message ?? e}`;
  }
}

async function handleManageRoutines(input: Record<string, any>): Promise<string> {
  const toMin = (s: string) => { const [h, m] = String(s ?? '').split(':').map(n => parseInt(n, 10)); return (h || 0) * 60 + (m || 0); };
  const [routines, corpus] = await Promise.all([listRoutinePlaces(), listConfirmedPlaces()]);
  const nameOf = (placeId: string) => corpus.find(c => c.id === placeId)?.name ?? placeId;
  const findPlace = (q: string) => corpus.find(c =>
    c.name.toLowerCase().includes(q.toLowerCase()) || (c.aliases ?? []).some(a => a.toLowerCase().includes(q.toLowerCase())));

  const action = String(input.action ?? 'list');
  if (action === 'list') {
    if (!routines.length) return `No routine places set. Add one with action "set" (e.g. ${installation.routineExample}, weekdays, 15:00–15:30).`;
    return routines.map(r => `• ${r.label} → ${nameOf(r.placeId)} · ${windowLabel(r)} · ${r.radiusM}m · ${r.enabled ? 'on' : 'OFF'} (id ${r.id})`).join('\n');
  }
  if (action === 'remove') {
    const target = input.id
      ? routines.find(r => r.id === input.id)
      : (input.placeName ? routines.find(r => { const p = corpus.find(c => c.id === r.placeId); return !!p && p.name.toLowerCase().includes(String(input.placeName).toLowerCase()); }) : null);
    if (!target) return `No matching routine to remove${input.placeName ? ` for "${input.placeName}"` : ''}.`;
    await deleteRoutinePlace(target.id);
    return `Removed routine "${target.label}" (${nameOf(target.placeId)}).`;
  }
  if (!input.placeName) return 'Which place? Give a placeName — one of your confirmed places.';
  const place = findPlace(String(input.placeName));
  if (!place) return `No confirmed place matches "${input.placeName}". Known places: ${corpus.map(c => c.name).join(', ') || '(none)'}.`;
  const existing = routines.find(r => r.placeId === place.id);
  const id = await upsertRoutinePlace({
    id:       existing?.id,
    placeId:  place.id,
    label:    input.label ?? existing?.label ?? `${place.name} routine`,
    days:     Array.isArray(input.days) ? input.days : (existing?.days ?? [1, 2, 3, 4, 5]),
    startMin: input.startTime ? toMin(input.startTime) : (existing?.startMin ?? 900),
    endMin:   input.endTime ? toMin(input.endTime) : (existing?.endMin ?? 930),
    radiusM:  typeof input.radiusM === 'number' ? input.radiusM : (existing?.radiusM ?? 500),
    enabled:  true,
  });
  const saved = (await listRoutinePlaces()).find(r => r.id === id);
  return saved
    ? `Saved routine "${saved.label}" → ${place.name} · ${windowLabel(saved)} · ${saved.radiusM}m.`
    : `Saved routine for ${place.name}.`;
}

async function handleRunInlinePython(turn: string,
  code: string,
  dataSources?: Record<string, number>,
  inputs?: object,
  timeoutSec?: number,
): Promise<string> {
  const sourceData = dataSources && Object.keys(dataSources).length > 0
    ? await fetchDataSources(dataSources)
    : {};

  const sourceSummary = Object.fromEntries(
    Object.entries(sourceData).map(([k, v]) => [k, Array.isArray(v) ? v.length : '?'])
  );
  if (Object.keys(sourceSummary).length > 0) {
    logger.info('run_inline_python: data_sources fetched server-side (not in LLM context)', { sourceSummary });
  }

  // The sandbox's own clock is UTC, so the local day and zone go in with the data.
  const mergedInputs = toLocal({ today: localDate(Date.now()), time_zone: zoneAt(), ...sourceData, ...(inputs ?? {}) }, HERE);
  const result = await runInlinePython(code, mergedInputs, timeoutSec ?? 60, {surface:'life.chat-response-v1',turn});
  logger.info('run_inline_python: sandbox complete', { ok: result.ok, durationMs: result.durationMs, hasError: !!result.error });
  return JSON.stringify(result, null, 0);
}

async function handleRunScript(turn: string, scriptId: string, inputs?: object, timeoutSec?: number): Promise<string> {
  return JSON.stringify(await runScriptWithItsData(scriptId, inputs, timeoutSec ?? 60, {surface:'life.chat-response-v1',turn}));
}

async function handleListScripts(): Promise<string> {
  const result = await listScripts();
  return JSON.stringify(result, null, 0);
}

async function handleProposeDependency(packageName: string, version: string, reason: string): Promise<string> {
  const result = await proposeDependency(packageName, version, reason);
  return JSON.stringify(result, null, 0);
}

// A report from a work conversation holds client data, so it goes where it is deleted after seven days.
async function handleSaveReport(html: string, title: string, transient: boolean): Promise<string> {
  const url = transient ? await savePmReport(html) : await saveReport(html, title);
  return JSON.stringify({ ok: true, url, message: `Report saved. Share this URL: ${url}` });
}

async function handleListSignals(): Promise<string> {
  const signals = await listAllSignals().catch(() => []);
  return JSON.stringify(
    signals.map(s => ({
      id:              s.id,
      name:            s.name,
      status:          s.status,
      intervalMinutes: s.intervalMinutes,
      dataSources:     s.dataSources,
      lastSummary:     (s as any).lastSummary ?? null,
    })),
    null, 0
  );
}

async function handleManageSignal(input: any): Promise<string> {
  const { action, id, ...fields } = input;

  if (action === 'create') {
    const required = ['name', 'description', 'intervalMinutes'];
    const missing  = required.filter(k => !fields[k]);
    if (missing.length) {
      return JSON.stringify({ ok: false, error: `Missing required fields for create: ${missing.join(', ')}` });
    }

    const scriptTemplate = fields.scriptFunctionName ? SCRIPT_TEMPLATES[fields.scriptFunctionName] : null;
    if (fields.scriptFunctionName && !scriptTemplate) {
      return JSON.stringify({ ok: false, error: `Unknown scriptFunctionName: ${fields.scriptFunctionName}. Available: ${Object.keys(SCRIPT_TEMPLATES).join(', ')}` });
    }

    const dataSources: string[] = fields.dataSources ?? scriptTemplate?.dataInputs ?? [];

    const newId = await createSignal({
      name:            fields.name,
      description:     fields.description,
      status:          'active',
      intervalMinutes: fields.intervalMinutes,
      dataSources,
      prompt:          fields.prompt ?? '',
      alertConditions: fields.alertConditions ?? [],
    });

    if (scriptTemplate) {
      const scriptId = await saveScript({ ...scriptTemplate, ownerId: newId });
      await db.collection(COL.signals).doc(newId).update({ scriptIds: [scriptId] });
      return JSON.stringify({ ok: true, action: 'created', id: newId, name: fields.name, scriptId, scriptFunctionName: fields.scriptFunctionName });
    }

    if (fields.thresholds?.length) {
      const validOps = ['>', '<', '>=', '<=', '==', '!='];
      for (const rule of fields.thresholds) {
        if (!rule.id || !(rule.name ?? rule.label) || !rule.dataPoint) {
          return JSON.stringify({ ok: false, error: `Threshold missing required field (id/name/dataPoint): ${JSON.stringify(rule)}` });
        }
        if (!validOps.includes(rule.fireWhen) || !validOps.includes(rule.clearWhen)) {
          return JSON.stringify({ ok: false, error: `Invalid operator in threshold "${rule.id}" — must be one of: ${validOps.join(', ')}` });
        }
      }

      const scriptDoc = {
        ...DATA_MONITOR_TEMPLATE,
        name:         `${fields.name} — Monitor`,
        description:  fields.description ?? DATA_MONITOR_TEMPLATE.description,
        ownerId:      newId,
        dataInputs:   dataSources,
        thresholds:   fields.thresholds.map((rule: any) => ({
          id:              String(rule.id),
          label:           ruleLabelForStorage(rule),
          dataPoint:       String(rule.dataPoint),
          fireWhen:        rule.fireWhen,
          fireValue:       Number(rule.fireValue),
          clearWhen:       rule.clearWhen,
          clearValue:      Number(rule.clearValue),
          severity:        rule.severity ?? 'info',
          sustainMinutes:  Number(rule.sustainMinutes  ?? 0),
          cooldownMinutes: Number(rule.cooldownMinutes ?? 60),
        })),
        config:       fields.config ?? {},
        currentState: {},
      };

      const scriptId = await saveScript(scriptDoc);
      await db.collection(COL.signals).doc(newId).update({ scriptIds: [scriptId] });

      return JSON.stringify({
        ok:           true,
        action:       'created',
        id:           newId,
        name:         fields.name,
        scriptId,
        thresholdCount: scriptDoc.thresholds.length,
        note:         `Thresholds are now live and editable by ${installation.operatorName} in Settings → Thresholds.`,
      });
    }

    return JSON.stringify({ ok: true, action: 'created', id: newId, name: fields.name });
  }

  if (!id) return JSON.stringify({ ok: false, error: 'id is required for update/pause/archive' });

  if (action === 'update') {
    const updates: any = {};
    for (const k of ['name', 'description', 'intervalMinutes', 'dataSources', 'prompt', 'alertConditions', 'status']) {
      if (fields[k] !== undefined) updates[k] = fields[k];
    }
    await updateSignal(id, updates);
    return JSON.stringify({ ok: true, action: 'updated', id });
  }

  if (action === 'pause') {
    await pauseSignal(id);
    return JSON.stringify({ ok: true, action: 'paused', id });
  }

  if (action === 'archive') {
    await archiveSignal(id);
    return JSON.stringify({ ok: true, action: 'archived', id });
  }

  return JSON.stringify({ ok: false, error: `Unknown action: ${action}` });
}

async function handleHnGetFeed(list: string = 'top', page: number = 0): Promise<string> {
  const { fetchFeed } = await import('../hn/client');
  const items = await fetchFeed(list as any, page, 30);
  const summary = items.map(i => ({
    id: i.id, title: i.title, url: i.url, by: i.by,
    score: i.score, comments: i.descendants ?? 0, time: i.time,
  }));
  return JSON.stringify({ list, page, items: summary });
}

async function handleHnSearch(query: string, tags?: string, sortByDate?: boolean, hitsPerPage?: number): Promise<string> {
  const { searchHn } = await import('../hn/client');
  const result = await searchHn(query, {
    tags: tags ?? 'story',
    sortByDate: sortByDate === true,
    hitsPerPage: Math.min(Number(hitsPerPage) || 30, 100),
  });
  const hits = result.hits.slice(0, 30).map(h => ({
    id:       Number(h.objectID),
    title:    h.title,
    url:      h.url,
    author:   h.author,
    points:   h.points,
    comments: h.num_comments,
    text:     h.comment_text ?? h.story_text ?? null,
    when:     h.created_at,
  }));
  return JSON.stringify({ query, nbHits: result.nbHits, hits });
}

async function handleHnGetThread(id: number): Promise<string> {
  const { fetchThread } = await import('../hn/client');
  const thread = await fetchThread(id);
  if (!thread) return JSON.stringify({ ok: false, error: `Thread ${id} not found` });

  const flat: any[] = [];
  const walk = (node: any, depth: number) => {
    if (flat.length >= 30) return;
    flat.push({
      id: node.id, author: node.author, depth,
      text: (node.text || '').replace(/<[^>]+>/g, '').slice(0, 800),
      when: node.created_at,
    });
    for (const c of (node.children ?? [])) walk(c, depth + 1);
  };
  for (const c of (thread.children ?? [])) walk(c, 1);

  return JSON.stringify({
    id: thread.id, title: thread.title, url: thread.url,
    author: thread.author, points: thread.points, when: thread.created_at,
    text: (thread.text || '').replace(/<[^>]+>/g, ''),
    commentSample: flat,
    totalCommentCount: countAllComments(thread),
    note: flat.length >= 30 ? 'Comment tree truncated at 30 — call again with a specific comment id (as thread parent) to zoom in.' : undefined,
  });
}

function countAllComments(node: any): number {
  const kids = node.children ?? [];
  return kids.length + kids.reduce((sum: number, c: any) => sum + countAllComments(c), 0);
}

async function handleClickUpGetTask(task: string): Promise<string> {
  if (!task?.trim()) return JSON.stringify({ ok: false, error: 'task parameter required' });
  const { pmClickUpQuery } = await import('../platform/pm-clickup-client');
  try {
    const res = await pmClickUpQuery({ type: 'getTaskFull', task: task.trim() });
    return JSON.stringify(res);
  } catch (e: any) {
    logger.error('rupert-clickup-get-task-failed', { err: e?.message, task });
    return JSON.stringify({ ok: false, error: `clickup_get_task failed: ${e?.message ?? 'unknown'}` });
  }
}

async function handleClickUpGetManyTasks(tasks: string[]): Promise<string> {
  const cleaned = Array.isArray(tasks) ? tasks.map(t => String(t ?? '').trim()).filter(Boolean) : [];
  if (!cleaned.length) return JSON.stringify({ ok: false, error: 'tasks array required (non-empty)' });
  const { pmClickUpQuery } = await import('../platform/pm-clickup-client');
  try {
    const res = await pmClickUpQuery({ type: 'getManyTasksFull', tasks: cleaned });
    return JSON.stringify(res);
  } catch (e: any) {
    logger.error('rupert-clickup-get-many-tasks-failed', { err: e?.message, count: cleaned.length });
    return JSON.stringify({ ok: false, error: `clickup_get_many_tasks failed: ${e?.message ?? 'unknown'}` });
  }
}

async function handleClickUpQueryTasks(filter: Record<string, unknown>): Promise<string> {
  const { pmClickUpQuery } = await import('../platform/pm-clickup-client');
  try {
    const res = await pmClickUpQuery({ type: 'queryTasks', filter: filter ?? {} });
    return JSON.stringify(res);
  } catch (e: any) {
    logger.error('rupert-clickup-query-tasks-failed', { err: e?.message });
    return JSON.stringify({ ok: false, error: `clickup_query_tasks failed: ${e?.message ?? 'unknown'}` });
  }
}

export const DIRECTOR_TOOLS: ReadonlySet<string> = new Set([
  'self_spec', 'get_profile', 'get_health', 'get_environment', 'get_location', 'get_life_events', 'get_research',
  'list_signals', 'get_analysis_library', 'list_scripts',
]);

/** Tools that only pass a request on. Without an Exchange there is nobody to pass it to, so they aren't offered. */
const PM_TOOLS: ReadonlySet<string> = new Set([
  'request_meeting', 'get_work_context', 'get_work_alerts', 'create_work_ticket', 'clickup_get_task', 'clickup_get_many_tasks', 'clickup_query_tasks',
]);
const OTTO_TOOLS: ReadonlySet<string> = new Set([
  'household_note', 'otto_get_schedule', 'otto_set_day', 'otto_set_occurrence', 'otto_set_windows', installation.childMessageTool, 'school_mail',
]);
const HOME_TOOLS: ReadonlySet<string> = new Set(['home_groceries', 'home_recipes']);
const ALONE = "\nYOU WORK ALONE HERE: this installation has no Exchange, so PM, Otto and Home aren't part of it. Ignore what is said above about RupertPM, work mail, the work calendar, ClickUp and the kiosk: those tools don't exist here. Asked for one of them, say plainly that the agent isn't part of this installation.";
const NO_PM = "PM isn't part of this Rupert: he has never reported in, so nothing was asked of him.";

export type QueuedBug = NonNullable<ChatOutcome['bug']>;
export function toolsFor(source?:string, parents = DEFAULT_OTTO_PARENTS) {
  const offered = hasExchange ? TOOLS : TOOLS.filter(t => !PM_TOOLS.has(t.name) && !OTTO_TOOLS.has(t.name) && !HOME_TOOLS.has(t.name));
  return source === DIRECTOR_SOURCE ? offered.filter(t => DIRECTOR_TOOLS.has(t.name))
    : offered.map(t => t.name === installation.childMessageTool ? childMessageTool(parents) : t);
}
export async function answerQuestion(
  message: string,
  history: ChatHistoryEntry[],
  source?: string,
  conversationId?: string,
  opts: { pmRequested?: boolean; onStep?: (text: string) => void; onTemporary?: () => void; operator?: ChatTurnContext['operator']; questionId?: string; canHandOver?: boolean } = {},
): Promise<{ text: string; bug?: QueuedBug; handedOver?: string; transient?: true; failed?: true }> {
  const step = (t: string) => { try { opts.onStep?.(t); } catch { /* progress never breaks the chat */ } };
  const startMs = Date.now();
  const today   = fmtDate(new Date());

  const parents = await ottoParents();
  const extensions = openChatTools(toolsFor(source, parents), { source, conversationId, history, ...opts });
  const work = process.env.LIFE_PM_ANALYTICS === 'true' && ['dashboard','bridge-app','android-auto'].includes(source ?? '');
  let transient = !!opts.pmRequested || history.some(turn => turn.transient);
  if (transient) opts.onTemporary?.();
  const tools = extensions.tools;
  if (work) {
    const i = tools.findIndex(t => t.name === 'run_inline_python');
    if (i >= 0) {
      const inline = structuredClone(tools[i]!);
      const properties = inline.input_schema.properties as Record<string, any>;
      properties.data_sources.properties.pm = {
        type: 'string',
        description: 'Work BigQuery through PM. Use "catalog" for authorized tables and fields, or a read-only Standard SQL query with fully qualified table names. Python receives rows as a list of dictionaries in inputs["pm"].',
      };
      tools[i] = inline;
    }
  }
  const systemPrompt = extensions.revise(inWords(installation.chatInstructions)
    .replace(/{{operator}}/g, () => installation.operatorName)
    .replace(/{{child}}/g, () => installation.childName)
    .replace(/{{timeZoneLabel}}/g, () => zoneSaid())
    .replace(/{{messageTool}}/g, () => installation.childMessageTool)
    .replace('${fmtNowET()}', () => fmtNowET())
    .replace('${today}', () => today)) + extensions.instructions + (work
      ? '\nFor client analytics use run_inline_python with data_sources.pm through Exchange. Python has no network. Discover the schema with catalog when needed. Never use personal sources for work.' : '')
    + (hasExchange ? '' : ALONE)
    + (opts.pmRequested ? '\nThis is a work request for PM.' : '');
  let failed = false;
  const lowerMsg = message.toLowerCase();
  const chatIntent = installation.reportKeywords.some(k => lowerMsg.includes(k))
    ? installation.reportIntent
    : 'personal-research' as const;

  const messages: Anthropic.MessageParam[] = [
    ...datedHistory(history.map(t => t.transient ? {...t, content:t.content.replace(/https?:\/\/\S+/gi, '[link]')} : t)),
    { role: 'user', content: message },
  ];

  let finalText = '';
  const MAX_TURNS = 12;
  const actionGrounding: Record<string, string> = {};
  const conversationCid = `chat-${randomUUID()}`;
  const systemPromptHash = createHash('sha1').update(systemPrompt).digest('hex');

  const firstUserMsg = history.find(h => h.role === 'user')?.content ?? message;
  const synthSeed    = (source ?? '') + '::' + firstUserMsg;
  const convBoundary = conversationId && conversationId.trim()
    ? conversationId.trim()
    : 'syn-' + (source ?? 'unknown') + '-' + createHash('sha1').update(synthSeed).digest('hex').slice(0, 16);

  const skillSettings = await getSkillSettings().catch(() => null);
  const skillIds = skillSettings
    ? promptSkillIds(skillSettings.skills, chatIntent === installation.reportIntent)
    : promptSkillIds(Object.entries(DEFAULT_MODES).map(([id, mode]) => ({ id, mode })), chatIntent === installation.reportIntent);
  const skillContent = skillIds.length ? await resolveSkills(skillIds) : '';

  const waiting = await extensions.afterSkills();
  const combinedSystem = [systemPrompt, ...(skillContent ? [`## Active skills\n\n${skillContent}`] : []), ...(waiting ? [waiting] : [])].join('\n\n---\n\n');

  const requestedModelAlias = chatIntent === installation.reportIntent ? 'auto' : 'sonnet-5.5';
  const requestedEffort     = chatIntent === installation.reportIntent ? 'report' : 'xhigh';
  const strongModel    = selectModel(requestedModelAlias, chatIntent, requestedEffort);
  const resolvedTokens = resolveMaxTokens(requestedEffort);
  const toolModel = chatIntent === installation.reportIntent
    ? strongModel
    : selectModel('haiku-5.5', chatIntent, requestedEffort);
  let turnModel = toolModel;
  /** Who writes the answer: the strong model, but the fast one where all it needed was a look at Home. */
  let answerModel = strongModel, onlyHome = true;

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const turnStart = Date.now();
    const turnCorrelationId = `${conversationCid}-turn-${turn}`;

    let lensResult: Awaited<ReturnType<typeof lensCall>> | { ok: false; content: never[]; usage: any; lensError: string };
    try {
      lensResult = await lensCall(source === DIRECTOR_SOURCE ? 'life.handoff-answer-v1' : 'life.chat-response-v1', {
        intent:         source === DIRECTOR_SOURCE ? 'life-handoff-answer' : 'life-chat',
        billingIntent:  chatIntent,
        pinModel:       true,
        system:         combinedSystem,
        transient,
        messages,
        tools,
        model:          turnModel,
        maxTokens:      resolvedTokens,
        correlationId:  turnCorrelationId,
        substrate: {
          ...actionGrounding,
          'prompt_versions.chat_response': systemPromptHash,
          'chat.intent':                   chatIntent,
          'chat.source':                   source ?? 'unknown',
          'conversation_id':               convBoundary,
          ...(opts.questionId ? { 'question_id': opts.questionId } : {}),
          'chat.history_size':             history.length,
          'chat.tool_count':               tools.length,
          'chat.turn':                     turn,
          'chat.draft':                    turnModel !== answerModel ? 'true' : 'false',
          'chat.skills_applied':           skillIds.join(','),
          'swarm.trigger_kind':            'chat',
        },
      });
    } catch (e: any) {
      lensResult = { ok: false, content: [], usage: {}, lensError: String(e?.message ?? e) };
    }

    if (!lensResult.ok || lensResult.content.length === 0) {
      finalText = 'Something went wrong — please try again.';
      failed = true;
      logFailure({
        agentId:       `rupert-life-chat-${source ?? 'unknown'}`,
        failureType:   'llm_error',
        correlationId: turnCorrelationId,
        error:         lensResult.lensError ?? 'no content returned',
        model:         turnModel,
        tags:          [chatIntent],
      }).catch(() => {});
      break;
    }

    const turnTokens = {
      input:      lensResult.usage.input_tokens ?? 0,
      output:     lensResult.usage.output_tokens ?? 0,
      cacheRead:  lensResult.usage.cache_read_input_tokens ?? 0,
      cacheWrite: lensResult.usage.cache_creation_input_tokens ?? 0,
    };
    logCall({
      correlationId:  turnCorrelationId,
      requestedBy:    `rupert-life-chat-${source ?? 'unknown'}`,
      intent:         chatIntent,
      model:          turnModel,
      effort:         requestedEffort,
      tokensUsed:     turnTokens,
      estimatedCost:  estimateCost(turnModel, turnTokens),
      skillsUsed:     skillIds,
      durationMs:     Date.now() - turnStart,
      ok:             true,
      keyUsed:        lensResult.keyUsed,
    }).catch(() => {});

    const response = {
      content:     lensResult.content,
      stop_reason: lensResult.stop_reason,
      usage:       lensResult.usage,
    } as unknown as Anthropic.Message;

    if (response.stop_reason !== 'tool_use') {
      if (turnModel !== answerModel) {
        turnModel = answerModel;
        step('Writing the answer…');
        continue;
      }
      const textBlock = response.content.find(b => b.type === 'text') as Anthropic.TextBlock | undefined;
      finalText = textBlock?.text ?? '';
      break;
    }

    const toolUses    = response.content.filter(b => b.type === 'tool_use') as Anthropic.ToolUseBlock[];
    const toolResults: Anthropic.ToolResultBlockParam[] = [];
    onlyHome &&= toolUses.every((t) => HOME_TOOLS.has(t.name));
    answerModel = onlyHome ? toolModel : strongModel;

    for (const toolUse of toolUses) {
      const input = toolUse.input as any;
      let result: string;
      step(extensions.byName.get(toolUse.name)?.progress ?? toolStatus(toolUse.name));

      try {
        if (!tools.some(t => t.name === toolUse.name)) {
          result = JSON.stringify({ ok: false, error: `${toolUse.name} isn't available in this turn` });
        } else if (PM_TOOLS.has(toolUse.name) && !await agentInUse('rupert_pm')) {
          result = JSON.stringify({ ok: false, error: NO_PM });
        } else switch (toolUse.name) {
          case 'set_stop_place': {
            const win = await SignalReader.locationWindow(new Date(Date.now() - 30 * 86_400_000).toISOString(), 500);
            const st: any = win.value.stops.find((x: any) => x.id === input.stopId);
            if (!st) { result = JSON.stringify({ ok: false, error: 'unknown stopId (last 30 days) — call get_location first' }); break; }
            const r = await confirmPlaceForStop(String(input.stopId), String(input.name ?? '').trim(),
              Array.isArray(input.not_at) ? input.not_at.map(String) : [], { lat: st.lat, lng: st.lng, mechanicalName: st.placeName ?? null, at: st.arrivedAt ?? null });
            await refreshLocation().catch(() => {});
            result = JSON.stringify({ ok: r.ok, stopId: input.stopId, name: input.name, closedQuestion: r.answeredRequestId });
            break;
          }
          case 'log_life_event': {
            try {
              const ev = await logLifeEvent(input, 'chat');
              result = JSON.stringify({ ok: true, event: ev });
            } catch (e: any) { result = JSON.stringify({ ok: false, error: e?.message ?? String(e) }); }
            break;
          }
          case 'get_life_events': {
            const cur = await SignalReader.current('life-events');
            result = JSON.stringify({ events: cur?.value.events ?? [] });
            break;
          }
          case 'retract_life_event': {
            const ok = await retractLifeEvent(String(input.id ?? ''), input.reason);
            result = JSON.stringify({ ok, id: input.id, ...(ok ? {} : { error: 'no active life event with that id — call get_life_events' }) });
            break;
          }
          case 'end_life_event': {
            const r = await endLifeEvent(String(input.id ?? ''), input.end, input.reason);
            result = JSON.stringify({ id: input.id, ...r });
            break;
          }
          case 'get_analysis_library': {
            const [active, results, proposed] = await Promise.all([
              db.collection(COL.sandboxScripts).where('status', '==', 'active').get(),
              db.collection(COL.analysisResults).get(), readAnalysisProposals()]);
            const res = Object.fromEntries(results.docs.map(d => [d.id, d.get('current') ?? null]));
            result = JSON.stringify({
              active: active.docs.map(d => ({ id: d.id, description: d.get('description'), schedule: d.get('schedule'), source: d.get('source'), latest: res[d.id] ? { ok: res[d.id].ok, summary: res[d.id].summary, findings: res[d.id].findings, ranAt: res[d.id].ranAt } : null })),
              proposedInBugQueue: proposed.docs.map(d => d.data()).filter((b: any) => !['trashed', 'done'].includes(b.state))
                .map((b: any) => ({ bugId: b.bugId, title: b.title, state: b.state, question: b.proposal?.question ?? null })),
            });
            break;
          }
          case 'run_analysis':
            result = JSON.stringify(await runAnalysis(String(input.id ?? ''), turnCorrelationId));
            break;
          case 'propose_analysis':
            result = JSON.stringify(await queueAnalysis(input, 'rupert'));
            break;
          case 'update_profile': {
            const before = await getOperatorProfile().catch(() => null);
            const id = await applyProfileChange({ op: input.op, path: input.path, value: String(input.value ?? ''), source: 'operator', reason: String(input.reason ?? ''), ref: conversationId });
            result = JSON.stringify({ ok: true, changeId: id, ...(id ? {} : { note: 'no change — already that way' }), profileBefore: before && { priorities: before.priorities, knownPatterns: before.knownPatterns, communication: before.communication },
              ...(extensions.guidance ? { next: extensions.guidance.next } : {}) });
            break;
          }
          case 'revert_profile_change':
            result = JSON.stringify({ ok: await revertProfileChange(String(input.changeId ?? '')) });
            break;
          case 'get_health':
            result = await handleGetHealth(input.include);
            break;
          case 'get_environment':
            result = await handleGetEnvironment();
            break;
          case 'get_location':
            result = await handleGetLocation(input.days);
            break;
          case 'get_research':
            result = await handleGetResearch();
            break;
          case 'set_reminder':
            result = await handleSetReminder(input.message, input.dueMinutes);
            break;
          case 'annotate_research':
            result = await handleAnnotateResearch(input.program_id, input.type, input.text, input.date, input.title);
            break;
          case 'edit_research_program':
            result = await handleEditResearchProgram(input);
            break;
          case 'request_meeting':
            result = await handleRequestMeeting(input);
            break;
          case 'list_signals':
            result = await handleListSignals();
            break;
          case 'manage_signal':
            result = await handleManageSignal(input);
            break;
          case 'get_work_context':
            result = await handleGetWorkContext();
            break;
          case 'get_profile': {
            const [bg, op, changes] = await Promise.all([handleGetProfile(), getOperatorProfile(), recentProfileChanges(10)]);
            result = `${bg}\n\nOPERATOR PROFILE (shapes the morning brief; change with update_profile, undo with revert_profile_change):\n` + JSON.stringify({
              profile: op, recentChanges: changes.map((c: any) => ({ id: c.id, op: c.op, path: c.path, value: c.value, source: c.source, reason: c.reason, reverted: !!c.revertedAt, at: c.at?.toDate?.()?.toISOString?.() ?? null })) });
            break;
          }
          case 'self_spec':
            result = JSON.stringify(await selfSpec(String(input.topic ?? ''), input.agent ? String(input.agent) : undefined));
            break;
          case 'brief_settings': {
            if (input.investigator_daily_cap_usd != null) {
              const cap = await setInvestigatorCap(input.investigator_daily_cap_usd, 'chat');
              result = `Daily investigation cap set to $${cap.toFixed(2)}.`;
            } else {
              const st = await getBriefPipelineSettings();
              result = JSON.stringify({ investigatorDailyCapUsd: st.investigatorDailyCapUsd, isDefault: st.isDefault, updatedAt: st.updatedAt, updatedBy: st.updatedBy });
            }
            break;
          }
          case 'skill_settings': {
            const st = input.skill != null || input.mode != null ? await setSkillMode(input.skill, input.mode, 'chat') : await getSkillSettings({ fresh: true });
            result = JSON.stringify({ skills: st.skills.map(k => ({ name: k.name, id: k.id, mode: k.mode, isDefault: k.isDefault, description: k.description })), modes: SKILL_MODE_TEXT, updatedAt: st.updatedAt, updatedBy: st.updatedBy });
            break;
          }
          case 'get_drafting_skills': {
            const ids = draftingSkillIds((await getSkillSettings()).skills);
            result = ids.length ? await resolveSkills(ids) : 'No skills are set for drafting. Write the draft in your usual voice.';
            break;
          }
          case 'location_settings': {
            const patch = Object.fromEntries(LOCATION_SWITCHES.filter(k => typeof input[k] === 'boolean').map(k => [k, input[k]]));
            const st = Object.keys(patch).length ? await setLocationSettings(patch, 'chat') : await getLocationSettings({ fresh: true });
            result = JSON.stringify({ ...(Object.keys(patch).length ? { saved: patch } : {}), settings: st, meaning: LOCATION_SWITCH_TEXT });
            break;
          }
          case 'get_personal_calendar':
            result = await handleGetPersonalCalendar(input.days);
            break;
          case 'refresh_environment':
            result = await handleRefreshEnvironment();
            break;
          case 'run_signal':
            result = await handleRunSignal(input.signal_id, input.force);
            break;
          case 'get_work_alerts':
            result = await handleGetWorkAlerts();
            break;
          case 'create_work_ticket':
            result = await handleCreateWorkTicket(input);
            break;
          case 'household_note':
            result = JSON.stringify(await householdNote(input));
            break;
          case 'home_groceries':
            result = await askHome('groceries', input.find);
            break;
          case 'home_recipes':
            result = await askHome('recipes', input.find);
            break;
          case 'otto_get_schedule':
            result = await handleOttoGetSchedule();
            break;
          case 'otto_set_day': {
            const r = await handleOttoSetDay(input);
            result = r.message; Object.assign(actionGrounding, r.grounding);
            break;
          }
          case 'otto_set_occurrence': {
            const r = await handleOttoSetOccurrence(input);
            result = r.message; Object.assign(actionGrounding, r.grounding);
            break;
          }
          case installation.childMessageTool: {
            const r = await sendOttoNudge({ text: String(input.text ?? ''), from: String(input.from || parents[0].id), context: input.context === 'school' ? 'school' : 'free', ...(input.date ? { date: String(input.date) } : {}) });
            result = r.ok === false ? 'Otto did not take the message.' : `Sent to ${installation.childName}'s kiosk${input.date ? ` for ${input.date}` : ''}.`;
            break;
          }
          case 'otto_set_windows': {
            const r = await handleOttoSetWindows(input);
            result = r.message; Object.assign(actionGrounding, r.grounding);
            break;
          }
          case 'manage_routines':
            result = await handleManageRoutines(input);
            break;
          case 'school_mail':
            result = await handleSchoolMail(input);
            break;
          case 'run_inline_python':
            if (work && input.data_sources?.pm !== undefined) {
              transient = true;
              opts.onTemporary?.();
              const { pm, ...sources } = input.data_sources;
              const {data} = await pmAnalytics(pm);
              result = await handleRunInlinePython(turnCorrelationId, input.code, sources, {...input.inputs, pm:data}, input.timeout_sec);
              break;
            }
            result = await handleRunInlinePython(turnCorrelationId, input.code, input.data_sources, input.inputs, input.timeout_sec);
            break;
          case 'run_script':
            result = await handleRunScript(turnCorrelationId, input.script_id, input.inputs, input.timeout_sec);
            break;
          case 'list_scripts':
            result = await handleListScripts();
            break;
          case 'propose_dependency':
            result = await handleProposeDependency(input.package, input.version ?? '', input.reason);
            break;
          case 'save_report':
            result = await handleSaveReport(input.html, input.title, transient);
            break;
          case 'hn_get_feed':
            result = await handleHnGetFeed(input.list, input.page);
            break;
          case 'hn_search':
            result = await handleHnSearch(input.query, input.tags, input.sortByDate, input.hitsPerPage);
            break;
          case 'hn_get_thread':
            result = await handleHnGetThread(input.id);
            break;
          case 'clickup_get_task':
            result = await handleClickUpGetTask(input.task);
            break;
          case 'clickup_get_many_tasks':
            result = await handleClickUpGetManyTasks(input.tasks);
            break;
          case 'clickup_query_tasks':
            result = await handleClickUpQueryTasks(input);
            break;
          default:

            result = await extensions.byName.get(toolUse.name)!.invoke(input);
        }
      } catch (err: any) {
        result = `Tool error: ${err?.message ?? 'unknown'}`;
      }

      if (toolFailed(result)) step('That didn’t work — trying another way…');
      toolResults.push({ type: 'tool_result' as const, tool_use_id: toolUse.id, content: result });
    }

    const {handedOver} = extensions.outcome();
    if (handedOver !== undefined) return { text: '', handedOver };
    messages.push({ role: 'assistant', content: response.content });
    messages.push({ role: 'user',      content: toolResults });
  }

  if (!finalText) { finalText = "I wasn't able to generate a response. Please try rephrasing."; failed = true; }

  const durationMs = Date.now() - startMs;
  if (transient) return {text:finalText, transient:true, ...(failed ? {failed:true as const} : {})};
  saveTrace({
    type: 'classification', model: answerModel, modelUsed: answerModel,
    promptPreview: message.slice(0, 400), prompt: message, rawResponse: finalText,
    result: { text: finalText, source: source ?? 'dashboard' },
    inputTokens: 0, outputTokens: 0, latencyMs: durationMs,
  }).catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('saveTrace failed (non-fatal):', msg);
  });

  return { text: finalText, ...(failed ? { failed: true as const } : {}), ...extensions.outcome() };
}
