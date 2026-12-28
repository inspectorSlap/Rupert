// ─── lens-call — Otto's one way to a model ──────────────────────────────────────────────────────
//
// The only file that names the lens's endpoint, loads its client or asks a model anything (ESLint DOOR 1).
// The installation picks one of two ways, and neither falls back to the other:
//   - RUPERT_OTTO_MODEL=direct: Anthropic, with the installation's own key (model-policy.ts, the path every
//     agent here shares). No event and no judge.
//   - otherwise a lens. Otto signs in with its agent token and holds no provider key: the contract's routings
//     pick the model and the key. If the lens can't answer, the call fails.
// Once the model has answered through a lens, a failed reportOutcome only loses the event: the answer stands.
//
// Verdicts are asynchronous. The event says what's pending, and each verdict is a job for the worker
// (judges/worker.ts), which sees the image the composer saw. Image bytes go to the lens call and the
// judge's call only: everywhere a request is recorded as text they are redacted (image-blocks.ts).
//
// Every event leaves on two channels: HTTP to the lens, and an
// OTel span to Google Cloud Trace in Otto's own project, so an event that never reaches the lens is still traced,
// outside it. The client's `dual` emit with `deployment: 'serverless'` and one stable stream; a client is built
// per call, so each is shut down before the call returns, or its buffered events die with the request. A span
// carries the event's columns and dimensions, never a request body, so no image bytes reach Cloud Trace.

import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { logger } from 'firebase-functions/v2';
import { GoogleAuth } from 'google-auth-library';
import { canonPromptHash, promptDefiningBody } from './canon-hash';
import { collectImageBlocks, imageGroundingColumns, redactImages } from './image-blocks';
import { directProducer, noThinkingFor, probeAnthropic } from './model-policy';
import { provenanceForRunMode } from './provenance';
import { pendingTag, type JudgeJobInput } from '../judges/job';
import { planJudges, type JudgePlan, type PlanInput } from '../judges/plan';
import { enqueueJudgeJob } from '../judges/queue';
import { formatGroundingFacts } from '../judges/skin-judge';
import { modelInputInLocalTime } from '../lib/local-time';
import { settings } from '../profile/settings';

const LENS_URL = process.env.APERTURE_ENDPOINT?.trim() || 'https://lens.example.invalid';

// Eager ESM import: a lazy one inside the handler would re-cold-start per request.
const esmImport = new Function('s', 'return import(s)') as (s: string) => Promise<any>;
const clientModule: Promise<any> = esmImport('@holonograph/client').catch((err) => ({ loadError: err }));
const typesModule: Promise<any> = esmImport('@holonograph/types-public').catch((err) => ({ loadError: err }));
// The client imports these on its first OTLP export; warm them here so that cost lands at cold start.
for (const p of ['@opentelemetry/api', '@opentelemetry/sdk-trace-base', '@opentelemetry/resources', '@opentelemetry/core', '@opentelemetry/exporter-trace-otlp-http']) {
  esmImport(p).catch((err) => logger.warn('lensCall: OTel package missing, spans will not export', { pkg: p, err: err?.message }));
}

/* ── tracing: the second channel ───────────────────────────────────────────── */

export const TRACE_ENDPOINT = 'https://telemetry.googleapis.com/v1/traces';
export const TRACE_STREAM = 'otto-lenscall';
const PROJECT = process.env.GCLOUD_PROJECT?.trim() || settings.projectId;

/** Auth for Cloud Trace: this function's own service account, from the metadata server (cached by the library). */
export type TraceHeaders = () => Promise<Record<string, string>>;
let googleAuth: GoogleAuth | undefined;
const liveTraceHeaders: TraceHeaders = async () => {
  googleAuth ??= new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
  const token = await googleAuth.getAccessToken();
  if (!token) throw new Error('no access token for Cloud Trace');
  return { Authorization: `Bearer ${token}`, 'x-goog-user-project': PROJECT };
};

export type EmitChannel = 'lens' | 'trace';
/** The OTLP exporter reports an array of OTLPExporterErrors; the lens channel a HolonographHttpError or EventNotStoredError. */
export const channelOf = (err: unknown): EmitChannel =>
  Array.isArray(err) || /OTLPExporter/.test(`${(err as any)?.name ?? ''} ${String((err as any)?.message ?? err)}`) ? 'trace' : 'lens';

/** The client's emit options: both channels, one stable stream for Otto, and Google's required resource. */
export function traceEmit(headers: Record<string, string>, endpoint = TRACE_ENDPOINT, onMiss?: (channel: EmitChannel) => void): Record<string, unknown> {
  return {
    mode: 'dual',
    deployment: 'serverless',
    streamId: TRACE_STREAM,
    otlp: { endpoint, headers, resourceAttributes: { 'gcp.project_id': PROJECT, 'service.name': PROJECT } },
    onFlushError: (err: unknown) => {
      const channel = channelOf(err);
      onMiss?.(channel);
      logger.warn('lensCall: an event missed one of its channels', { stream: TRACE_STREAM, channel, err: String((err as any)?.message ?? err).slice(0, 300) });
    },
  };
}

// Each client's misses, by channel. The client's own completeness window is gone once it shuts down.
const emitMisses = new WeakMap<object, Record<EmitChannel, number>>();

/** Flushes both channels. A client is built per call, so this runs before the call returns, on every path.
 *  Returns false when the lens didn't store the event: under `dual`, reportOutcome resolves once the event is
 *  queued, so the flush is the first place a refusal shows. A client carries one event, so a miss is that event's.
 *  Undefined for a client with no second channel (a refused event already threw). */
export async function closeLensClient(client: any): Promise<boolean | undefined> {
  try {
    await client?.shutdown?.();
  } catch (err) {
    logger.warn('lensCall: emit flush failed', { stream: TRACE_STREAM, err: (err as Error)?.message });
  }
  const misses = client ? emitMisses.get(client) : undefined;
  return misses ? misses.lens === 0 : undefined;
}

// The lens's name for the key Otto's calls bill. The routing carries the key; this names it where a call
// pins its own model, and on the event.
export const OTTO_KEY_CHOICE = 'personal' as const;

/* ── request shapes (Otto-owned; no provider SDK) ──────────────────────────── */

export interface TextBlock {
  type: 'text';
  text: string;
}
export interface ImageBlock {
  type: 'image';
  source: { type: 'base64'; media_type: string; data: string };
}
export type ContentBlock = TextBlock | ImageBlock;

export interface LensMessage {
  role: 'user' | 'assistant';
  content: string | ContentBlock[];
}

export interface LensTool {
  name: string;
  description?: string;
  input_schema: Record<string, unknown>;
}

export type RunMode = 'production' | 'test' | 'eval';

export interface LensRequest {
  intent: string;                 // names the call in columns; the surface comes from lensCall
  system: string;                 // non-empty
  messages: LensMessage[];
  model: string;                  // Anthropic form (e.g. 'claude-sonnet-5-5'); the routing must name the same model unless pinModel is set
  pinModel?: boolean;             // this call names its own model and key instead of the routing
  maxTokens?: number;
  tools?: LensTool[];
  toolChoice?: { type: 'tool'; name: string } | { type: 'auto' } | { type: 'any' };
  substrate?: Record<string, string | number | boolean | null | undefined>;
  correlationId?: string;         // generated when omitted
  runMode?: RunMode;              // default 'production'
  timeoutMs?: number;
}

/* ── response shapes ───────────────────────────────────────────────────────── */

export interface ResponseTextBlock {
  type: 'text';
  text: string;
}
export interface ResponseToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: unknown;
}
export type ResponseBlock = ResponseTextBlock | ResponseToolUseBlock;

export interface LensResponse {
  content: ResponseBlock[];
  model: string;
  stop_reason: string | null;
  usage: { input_tokens: number; output_tokens: number };
  surfaceId: string;
  correlationId: string;
  keyUsed: string;
  eventId?: string;
}

export function anthropicModelToCanonical(model: string): string {
  const m = /^claude-(opus|sonnet|haiku)-(\d+(?:-\d+)+?)(?:-\d{8})?$/.exec(model);
  return m ? `anthropic/claude-${m[1]}/${m[2]}` : model;
}

export interface LensCallDeps {
  loadClient: () => Promise<any>;
  activeLensVersion: (token: string, runMode: string) => Promise<string>;
  loadTypes: () => Promise<any>;
  plan: (p: PlanInput) => JudgePlan;
  enqueueJudge: (job: JudgeJobInput, images: ImageBlock[]) => Promise<void>;
  traceHeaders?: TraceHeaders;   // absent: the event goes to the lens only (tests)
  traceEndpoint?: string;        // tests point the span at a local receiver; live is Cloud Trace
}

/** `/aperture/contract/version` (Holonograph 0.51.5): `{ versionId }`, resolved without reading the 165 KB contract body.
 *  `null` means the lens could resolve no version: an error, never a call made under no version. */
function versionIdOf(body: unknown): string {
  const v = (body as { versionId?: unknown } | null)?.versionId;
  if (typeof v !== 'string' || !v) throw new Error('lens contract version: none resolved');
  return v;
}

async function activeLensVersion(token: string, runMode: string): Promise<string> {
  const res = await fetch(`${LENS_URL}/aperture/contract/version?agentId=rupert-swarm`, {
    headers: { Authorization: `Bearer ${token}`, 'x-holonograph-run-mode': runMode },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`lens contract read: ${res.status}`);
  return versionIdOf(await res.json());
}

const PUBLISHED_CONTRACT_BYTES = 8 * 1024 * 1024;
const PUBLISHED_CONTRACT_TIMEOUT_MS = 15_000;

type JsonObject = Record<string, unknown>;
function jsonObject(value: unknown): JsonObject | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonObject : undefined;
}

async function readPublishedLensJson(path: string, token: string, signal: AbortSignal): Promise<JsonObject> {
  const request = {
    headers: { Authorization: `Bearer ${token}`, 'x-holonograph-run-mode': 'production', 'Cache-Control': 'no-cache, no-store' },
    cache: 'no-store' as const, redirect: 'error' as const, signal,
  };
  const response = await fetch(`${LENS_URL}${path}`, request);
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > PUBLISHED_CONTRACT_BYTES) {
    void response.body?.cancel().catch(() => {});
    throw new Error(`Published lens contract read failed or exceeded the byte limit (HTTP ${response.status}).`);
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > PUBLISHED_CONTRACT_BYTES) throw new Error('Published lens contract exceeded the byte limit.');
      chunks.push(Buffer.from(part.value));
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const value = jsonObject(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, total))));
  if (!value) throw new Error('Published lens contract response is malformed.');
  return value;
}

/** Read the active registered production snapshot via Otto's existing authenticated lens boundary. */
export async function readPublishedLensContract(): Promise<{ versionId: string; contract: JsonObject }> {
  const token = process.env.HOLONOGRAPH_AGENT_TOKEN?.trim();
  if (!token) throw new Error('Otto’s lens agent token is not bound.');
  const signal = AbortSignal.timeout(PUBLISHED_CONTRACT_TIMEOUT_MS);
  const activePath = '/aperture/contract?agentId=rupert-swarm';
  const active = await readPublishedLensJson(activePath, token, signal);
  const versionId = active.versionId;
  if (active.agentId !== 'rupert-swarm' || typeof versionId !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(versionId) || versionId.trim() !== versionId) {
    throw new Error('The active lens contract has no valid registered version.');
  }
  const response = await readPublishedLensJson(`/lens/snapshots/${encodeURIComponent(versionId)}`, token, signal);
  const snapshot = jsonObject(response.snapshot);
  const contract = jsonObject(snapshot?.surfaceContract);
  if (snapshot?.versionId !== versionId || contract?.agentId !== 'rupert-swarm' ||
      !Array.isArray(contract.surfaces) || !Array.isArray(contract.routings)) {
    throw new Error('The published snapshot differs from the active lens version or is malformed.');
  }
  const confirmed = await readPublishedLensJson(activePath, token, signal);
  if (confirmed.agentId !== active.agentId || confirmed.versionId !== versionId) {
    throw new Error('The registered lens version changed during verification.');
  }
  return { versionId, contract };
}

/** The whole contract the lens serves now, under Otto's token: the active version, then that version's
 *  snapshot. `GET /aperture/contract` is a summary whose surfaces carry no dimension objects, so a
 *  dimension's fields (its passThreshold) are only in the snapshot. Throws on any failure. */
export async function readActiveSurfaceContract(
  runMode: string, readVersion: LensCallDeps['activeLensVersion'] = activeLensVersion,
): Promise<JsonObject> {
  const token = process.env.HOLONOGRAPH_AGENT_TOKEN?.trim();
  if (!token) throw new Error('HOLONOGRAPH_AGENT_TOKEN unset');
  const versionId = await readVersion(token, runMode);
  const res = await fetch(`${LENS_URL}/lens/snapshots/${encodeURIComponent(versionId)}`, {
    headers: { Authorization: `Bearer ${token}`, 'x-holonograph-run-mode': runMode },
    signal: AbortSignal.timeout(PUBLISHED_CONTRACT_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`lens snapshot read: ${res.status}`);
  const snapshot = jsonObject(jsonObject(await res.json())?.snapshot);
  const contract = jsonObject(snapshot?.surfaceContract);
  if (snapshot?.versionId !== versionId || !contract || !Array.isArray(contract.surfaces)) {
    throw new Error(`lens snapshot ${versionId}: no surface contract`);
  }
  return contract;
}

export const LIVE: LensCallDeps = { loadClient: () => clientModule, activeLensVersion, loadTypes: () => typesModule, plan: planJudges, enqueueJudge: enqueueJudgeJob, traceHeaders: liveTraceHeaders };

export async function loadLensClient(): Promise<any> {
  const mod = await clientModule;
  if (mod.loadError) throw mod.loadError;
  return mod;
}

/** A lens client under Otto's token. Throws when the token is unset or the contract can't be read.
 *  With `traceHeaders`, its events leave on both channels; close it with `closeLensClient` before returning. */
export async function openLensClient(
  mod: any,
  call: { runMode: string; correlationId: string; model: string; timeoutMs?: number },
  readVersion: LensCallDeps['activeLensVersion'] = activeLensVersion,
  traceHeaders: TraceHeaders | null = liveTraceHeaders,   // null: this client's events go to the lens only
  traceEndpoint: string = TRACE_ENDPOINT,
): Promise<any> {
  const token = process.env.HOLONOGRAPH_AGENT_TOKEN?.trim();
  if (!token) throw new Error('HOLONOGRAPH_AGENT_TOKEN unset');
  const lensVersion = await readVersion(token, call.runMode);
  // No Cloud Trace auth costs this call its span, never the call: the event still goes to the lens.
  const headers = traceHeaders
    ? await traceHeaders().catch((err) => { logger.warn('lensCall: no Cloud Trace auth, this event goes to the lens only', { err: (err as Error)?.message }); return undefined; })
    : undefined;
  const misses: Record<EmitChannel, number> = { lens: 0, trace: 0 };
  const client = new mod.HolonographClient({
    endpoint: LENS_URL,
    token,
    runMode: call.runMode,
    lensVersion,
    ...(headers ? { emit: traceEmit(headers, traceEndpoint, (ch) => { misses[ch] += 1; }) } : {}),
    // The client is built per call, so each of these would run on every call: a contract read on each
    // reportOutcome, and the swarm-wide emission audit.
    onUnknownColumn: 'ignore',
    onCoverageDivergence: 'ignore',
    ...(call.timeoutMs ? { dispatchTimeoutMs: call.timeoutMs } : {}),
    substrate: {
      lensVersion,
      lightSourceIdentifier: anthropicModelToCanonical(call.model), // the contract's routing picks the served model
      runMode: call.runMode,
      correlationId: call.correlationId,
      provenance: provenanceForRunMode(call.runMode),
      timestamp: new Date().toISOString(),
      columns: {},
    },
  });
  if (headers) emitMisses.set(client, misses);
  return client;
}

/** Substrate is string-valued on the lens; drop what a call left unset. */
export function toColumns(substrate: LensRequest['substrate']): Record<string, string> {
  return Object.fromEntries(
    Object.entries(substrate ?? {}).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)]),
  );
}

/** W0 convention: `cohort.<dim>` also slices as the tag `<dim>=<value>`. The lens leaves this to us. */
export function cohortTagsOf(columns: Record<string, string>): string[] {
  return Object.entries(columns).filter(([k]) => k.startsWith('cohort.')).map(([k, v]) => `${k.slice('cohort.'.length)}=${v}`);
}

/** The lens's message blocks, with images in its canonical `mediaType` form. */
export function toCanonicalMessages(messages: LensMessage[]): any[] {
  return messages.map((m) => {
    const blocks: ContentBlock[] = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
    return {
      role: m.role,
      content: blocks.map((b) => (b.type === 'image'
        ? { kind: 'image', source: { type: 'base64', mediaType: b.source.media_type, data: b.source.data } }
        : { kind: 'text', text: b.text })),
    };
  });
}

/** The lens's reply blocks in the shape the rest of Otto reads. */
export function fromCanonicalContent(blocks: any[]): ResponseBlock[] {
  return blocks.map((b) => (b?.kind === 'tool_use'
    ? { type: 'tool_use', id: String(b.toolUseId ?? ''), name: String(b.toolName ?? ''), input: b.input }
    : { type: 'text', text: String(b?.text ?? '') }));
}

/** The commit this build came from (functions/scripts/stamp-build.cjs). A surface's soak counts events on its current value. */
export const BUILD_COMMIT: string = (() => {
  try { return JSON.parse(readFileSync(join(__dirname, '..', 'build-info.json'), 'utf8')).commit ?? 'unknown'; }
  catch { return 'local'; }
})();

/** The columns every surface emits, as swarmLLM stamped them. Hashes stay on the event; prompts and image bytes don't. */
export function identityColumns(req: LensRequest, types: any): Record<string, string> {
  const canon = types?.canonicalSerializeV1
    ? canonPromptHash(promptDefiningBody({ system: req.system, messages: req.messages, tools: req.tools, tool_choice: req.toolChoice, maxTokens: req.maxTokens }), types)
    : null;
  return {
    ...(canon ? { prompt_hash: canon.hash, prompt_hash_algo: canon.algo } : {}),
    system_hash: createHash('sha256').update(req.system, 'utf8').digest('hex'),
    user_hash: createHash('sha256').update(JSON.stringify(redactImages(req.messages)), 'utf8').digest('hex'),
    'light_source.model': anthropicModelToCanonical(req.model),
    'light_source.temperature': 'default',
    'swarm.origin': 'otto',
    'swarm.executor': 'otto',
    'swarm.exchange_routed': 'false',
    'swarm.skill_owner': 'otto',
    'swarm.intent': req.intent,
    'swarm.key_choice': OTTO_KEY_CHOICE,
    'build.commit': BUILD_COMMIT,
    ...imageGroundingColumns(req.messages),
  };
}

export const SWARM_TAG_COLUMNS = ['swarm.origin', 'swarm.executor', 'swarm.exchange_routed', 'swarm.skill_owner', 'swarm.intent', 'swarm.key_choice'];

interface Mediation {
  asked: LensRequest;                          // the request as the caller wrote it: hashes and the judge read this, not the adapted one
}

// The call site on the event names the caller of lensCall, not this file: `mediate` and `lensCall` are the
// two frames between it and the SDK, and every `mediate` is awaited so an async stack keeps both. Source
// maps put the TypeScript path on that frame, which is what the seam map keys on.
const CALLER_FRAMES = 2;

async function mediate(surfaceId: string, req: LensRequest, deps: LensCallDeps, m: Mediation): Promise<LensResponse> {
  const runMode = req.runMode ?? 'production';
  const correlationId = (req.correlationId as string).replace(/[^\x20-\x7E]/g, '_');

  const mod = await deps.loadClient();
  if (mod.loadError) throw mod.loadError;
  const client = await openLensClient(mod, { runMode, correlationId, model: req.model, timeoutMs: req.timeoutMs }, deps.activeLensVersion, deps.traceHeaders ?? null, deps.traceEndpoint);
  const thinking = noThinkingFor(req.model);
  let handle: any;
  try {
    handle = await client.messages.create({
      surfaceId,
      systemOverride: req.system,
      messages: toCanonicalMessages(req.messages),
      correlationId,
      ...(req.pinModel ? { lightSourceIdOverride: `${anthropicModelToCanonical(req.model)}/${OTTO_KEY_CHOICE}` } : {}),
      ...(req.tools ? { tools: req.tools } : {}),
      ...(req.toolChoice ? { toolChoice: req.toolChoice } : {}),
      ...(req.maxTokens ? { maxOutputTokens: req.maxTokens } : {}),
      ...(thinking.thinking ? { vendorOptions: thinking } : {}),
    }, { callSiteSkipFrames: CALLER_FRAMES });
  } catch (err) {
    // Client 0.29: a dispatch that fails before the lens answers has written one dispatch-failure event. Flush it.
    await closeLensClient(client);
    throw err;
  }
  const lr: any = handle?.result?.result ?? handle?.result;
  if (lr?.ok === false) {
    // A failed call still leaves its trace on the lens.
    const types = await deps.loadTypes().catch(() => null);
    await handle.reportOutcome({
      dimensions: [{ dimensionId: 'mediation_completed', passed: false, expected: 'completed', actual: 'vendor_error' }],
      substrateColumns: { ...toColumns(req.substrate), ...identityColumns(m.asked, types) },
    }).catch((err: Error) => logger.warn('lensCall: failure trace not reported', { surfaceId, correlationId, err: err.message }));
    await closeLensClient(client);
    throw new Error(`lens call not ok: ${JSON.stringify(lr.error ?? {}).slice(0, 200)}`);
  }
  const content = fromCanonicalContent(Array.isArray(lr?.content) ? lr.content : []);

  const substrate = req.substrate ?? {};
  const plan: JudgePlan = deps.plan({ intent: req.intent, content });
  const types = await deps.loadTypes().catch(() => null);
  const columns = { ...identityColumns(m.asked, types), ...plan.subjectColumns, ...toColumns(substrate) };

  let eventId: string | undefined;
  try {
    eventId = await handle.reportOutcome({
      dimensions: [{ dimensionId: 'mediation_completed', passed: true, expected: 'true', actual: 'true' }],
      substrateColumns: columns,
      cohortTags: [
        ...SWARM_TAG_COLUMNS.map((c) => `${c}=${columns[c]}`),
        ...cohortTagsOf(columns),
        ...plan.judges.flatMap((j) => j.dimensionIds.map(pendingTag)),
      ],
    });
  } catch (err) {
    logger.warn('lensCall: reportOutcome failed (the answer stands)', { surfaceId, correlationId, err: (err as Error).message });
  }
  // Both channels flush before any judge is queued: the event a judge is about is sent first.
  if (await closeLensClient(client) === false && eventId) {
    logger.warn('lensCall: the lens did not store the event (the answer stands; its span went to Cloud Trace)', { surfaceId, correlationId, eventId });
    eventId = undefined;   // nothing to judge: a verdict would link to an event the lens never stored
  }

  if (eventId) {
    const groundingFacts = formatGroundingFacts(m.asked.substrate);
    for (const judge of plan.judges) {
      try {
        await deps.enqueueJudge({
          ...judge, subjectEventId: eventId, subjectSurfaceId: surfaceId, correlationId, runMode,
          surfaceSystem: m.asked.system, surfaceInput: JSON.stringify(redactImages(m.asked.messages)), output: plan.output, groundingFacts,
        }, collectImageBlocks(m.asked.messages));
      } catch (err) {
        // The event still says judge.pending, so the lost verdict shows as stuck, not as absent.
        logger.error('lensCall: judge job not queued (the answer stands)', { surfaceId, correlationId, eventId, judge: judge.judgeSurfaceId, err: (err as Error).message });
      }
    }
  }

  return {
    content,
    model: lr?.servedModel ?? '',
    stop_reason: lr?.stopReason ?? null,
    usage: { input_tokens: lr?.tokens?.input ?? 0, output_tokens: lr?.tokens?.output ?? 0 },
    surfaceId,
    correlationId,
    keyUsed: lr?.keyId ?? '',
    eventId,
  };
}

/**
 * One model call. Throws when it can't be answered; there is no other way out.
 *
 * A forced tool_choice goes to the lens as asked. On Sonnet/Opus 5.5 the lens rewrites it server-side (auto plus
 * an instruction, one nudge on a missing call) and records it on the event as `forcedToolCompat` (Holonograph
 * 0.45.1, client 0.24.0). A direct call gets the same treatment in model-policy.ts. Keep forced toolChoice in callers.
 *
 * The lens owns the rest: the output floor (0.46.0, its model-compat profile) and `strict`, which it carries to the
 * vendor. Every forced tool is strict (swarm/strict-tools.ts), so its input comes back schema-valid and there is
 * no repair turn. A reply with no call is returned as it is: the lens has already nudged.
 */
export async function lensCall(surfaceId: string, request: LensRequest, deps: LensCallDeps = LIVE): Promise<LensResponse> {
  // The servers run in UTC. Everything the model reads goes in on the local clock, whoever wrote it.
  const req = modelInputInLocalTime(request, settings.timezone);
  if (!req.system.trim()) throw new Error('lensCall: system is required');
  if (process.env.RUPERT_OTTO_MODEL === 'direct') return directProducer(surfaceId, req, req.correlationId ?? `otto-${randomUUID()}`);
  const asked: LensRequest = { ...req, correlationId: req.correlationId ?? `otto-${randomUUID()}` };
  return await mediate(surfaceId, asked, deps, { asked });
}

/** Pull one tool_use block's structured input (the model's structured output). */
export function toolResult<T>(resp: LensResponse, toolName: string): T | null {
  const block = resp.content.find((b): b is ResponseToolUseBlock => b.type === 'tool_use' && b.name === toolName);
  return block ? (block.input as T) : null;
}

/** Is the lens reachable with Otto's token? One contract read — what every lens call does first. Never throws. */
export async function probeLens(readVersion: LensCallDeps['activeLensVersion'] = activeLensVersion): Promise<{ ok: boolean; detail: string; direct?: boolean }> {
  if (process.env.RUPERT_OTTO_MODEL === 'direct') {
    const { ok, error } = await probeAnthropic();
    return { ok, detail: error ?? 'called directly, and answers', direct: true };
  }
  const token = process.env.HOLONOGRAPH_AGENT_TOKEN?.trim();
  if (!token) return { ok: false, detail: 'HOLONOGRAPH_AGENT_TOKEN is not bound' };
  try {
    const version = await readVersion(token, 'production');
    return { ok: true, detail: `contract ${version}` };
  } catch (err) {
    return { ok: false, detail: (err as Error).message.slice(0, 200) };
  }
}
