import { coldMark, instanceAgeMs } from './cold-start';
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import type Anthropic from '@anthropic-ai/sdk';
import * as logger from 'firebase-functions/logger';
import { GoogleAuth } from 'google-auth-library';
import { canonPromptHash, promptDefiningBody } from '../aperture/canon-hash';
import { noThinkingFor, directProducer, probeAnthropic } from '../aperture/model-policy';
import { provenanceForRunMode } from '../aperture/provenance';
import { pendingTag, type JudgeJobInput } from '../judges/job';
import { planJudges, type JudgePlan, type PlanInput } from '../judges/plan';
import { formatGroundingFacts } from '../judges/quality';
import { enqueueJudgeJob } from '../judges/queue';
import { storeRawRequest, type RawRequestRecord } from '../lens/raw-requests';
import { settings, zone } from '../profile/settings';
import { modelInputInLocalTime } from './local-time';

const LENS_URL = process.env['APERTURE_ENDPOINT']?.trim()
  || settings.deployment.lensUrl;

const esmImport = new Function('s', 'return import(s)') as (s: string) => Promise<any>;
const clientModule: Promise<any> = esmImport('@holonograph/client').catch((err) => ({ loadError: err }));
const typesModule: Promise<any> = esmImport('@holonograph/types-public').catch((err) => ({ loadError: err }));
for (const p of ['@opentelemetry/api', '@opentelemetry/sdk-trace-base', '@opentelemetry/resources', '@opentelemetry/core', '@opentelemetry/exporter-trace-otlp-http']) {
  esmImport(p).catch((err) => logger.warn('lensCall: OTel package missing, spans will not export', { pkg: p, err: err?.message }));
}

export const TRACE_ENDPOINT = 'https://telemetry.googleapis.com/v1/traces';
export const TRACE_STREAM = 'pm-lenscall';
const PROJECT = process.env['GCLOUD_PROJECT']?.trim() || settings.deployment.projectId;

export type TraceHeaders = () => Promise<Record<string, string>>;
let googleAuth: GoogleAuth | undefined;
export const liveTraceHeaders: TraceHeaders = async () => {
  googleAuth ??= new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
  const token = await googleAuth.getAccessToken();
  if (!token) throw new Error('no access token for Cloud Trace');
  return { Authorization: `Bearer ${token}`, 'x-goog-user-project': PROJECT };
};

export type EmitChannel = 'lens' | 'trace';
export const channelOf = (err: unknown): EmitChannel =>
  Array.isArray(err) || /OTLPExporter/.test(`${(err as any)?.name ?? ''} ${String((err as any)?.message ?? err)}`) ? 'trace' : 'lens';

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

const emitMisses = new WeakMap<object, Record<EmitChannel, number>>();
const closed = new WeakMap<object, Promise<boolean | undefined>>();

export function closeLensClient(client: any): Promise<boolean | undefined> {
  if (!client || typeof client !== 'object') return Promise.resolve(undefined);
  let done = closed.get(client);
  if (!done) {
    done = (async () => {
      try {
        await client.shutdown?.();
      } catch (err: any) {
        logger.warn('lensCall: emit flush failed', { stream: TRACE_STREAM, err: err?.message });
      }
      const misses = emitMisses.get(client);
      return misses ? misses.lens === 0 : undefined;
    })();
    closed.set(client, done);
  }
  return done;
}

export const PM_KEY = settings.deployment.lensKeyName;
const DEFAULT_MAX_TOKENS = 4096;
const CONTRACT_READ_TIMEOUT_MS = 10_000;
const FIRST_CONTRACT_READ_TIMEOUT_MS = 30_000;
const LENS_VERSION_TTL_MS = 5 * 60_000;

export interface LensRequest {
  intent: string;
  system: string;
  user?: string;
  messages?: Anthropic.MessageParam[];
  tools?: Anthropic.Tool[];
  toolChoice?: Anthropic.ToolChoice;
  model: string;
  pinModel?: boolean;
  maxTokens?: number;
  substrate?: Record<string, string | number | boolean | null | undefined>;
  correlationId: string;
  runMode: string;
  timeoutMs?: number;
  callSiteDepth?: number;
}

export interface LensResponse {
  content: Anthropic.ContentBlock[];
  stop_reason: string | null;
  usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
  model: string;
  surfaceId: string;
  correlationId: string;
  durationMs: number;
  keyUsed: string;
  eventId?: string;
}

export class LensStageError extends Error {
  readonly instanceAgeMs = instanceAgeMs();
  readonly details: unknown;
  constructor(public readonly stage: 'contract-read' | 'dispatch', public readonly elapsedMs: number, cause: unknown) {
    super(`lens ${stage} failed after ${(elapsedMs / 1000).toFixed(1)} s: ${(cause as Error)?.message ?? String(cause)}`);
    this.name = 'LensStageError';
    this.details = (cause as { details?: unknown })?.details;
  }
}

export function describeLensFailure(err: unknown): { title: string; lead: string } {
  if (err instanceof LensStageError) {
    const age = `the PM instance was ${Math.round(err.instanceAgeMs / 1000)} s old`;
    if (err.stage === 'contract-read') {
      return {
        title: "PM LLM call failed — couldn't read the lens contract",
        lead: `PM couldn't read the lens contract in time (${(err.elapsedMs / 1000).toFixed(1)} s, and ${age}). ` +
          `A young instance points at PM's own cold start: check the lens's own logs before treating this as a lens outage.`,
      };
    }
    return {
      title: "PM LLM call failed — the lens call didn't complete",
      lead: `PM sent the call and got no answer (${(err.elapsedMs / 1000).toFixed(1)} s, and ${age}).`,
    };
  }
  if (callsClaudeDirectly()) return { title: 'PM LLM calls failing — Claude unreachable', lead: 'PM cannot reach Claude.' };
  return { title: 'PM LLM calls failing — lens unreachable', lead: 'PM cannot reach the lens.' };
}

export class LensVendorError extends Error {
  constructor(public readonly status: number, public readonly vendorError: unknown, surfaceId: string) {
    super(`lens call not ok on ${surfaceId}: ${JSON.stringify(vendorError ?? {}).slice(0, 300)}`);
    this.name = 'LensVendorError';
  }
}

export function anthropicModelToCanonical(model: string): string {
  const m = /^claude-(opus|sonnet|haiku)-(\d+(?:-\d+)*?)(?:-\d{8})?$/.exec(model);
  if (!m) {
    if (/^claude-/.test(model)) {
      logger.error('anthropicModelToCanonical: unrecognized claude model — not a valid lightSourceId', { model });
    }
    return model;
  }
  return `anthropic/claude-${m[1]}/${m[2]}`;
}

export function canonicalToAnthropicModel(canonical: string): string {
  const m = /^anthropic\/claude-(opus|sonnet|haiku)\/(.+)$/.exec(canonical);
  if (!m) return canonical;
  return `claude-${m[1]}-${m[2]}`;
}

export interface LensCallDeps {
  loadClient: () => Promise<any>;
  activeLensVersion: (token: string, runMode: string) => Promise<string>;
  loadTypes: () => Promise<any>;
  plan: (p: PlanInput) => Promise<JudgePlan>;
  enqueueJudge: (job: JudgeJobInput) => Promise<void>;
  storeRaw: (rec: RawRequestRecord) => Promise<void>;
  traceHeaders?: TraceHeaders;
  traceEndpoint?: string;
}

function versionIdOf(body: unknown): string {
  const v = (body as { versionId?: unknown } | null)?.versionId;
  if (typeof v !== 'string' || !v) throw new Error('lens contract version: none resolved');
  return v;
}

async function readLensVersion(token: string, runMode: string, timeoutMs: number): Promise<string> {
  const res = await fetch(`${LENS_URL}/aperture/contract/version?agentId=rupert-swarm`, {
    headers: { Authorization: `Bearer ${token}`, 'x-holonograph-run-mode': runMode },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`lens contract read: ${res.status}`);
  return versionIdOf(await res.json());
}

export async function readPublishedContract(runMode: string): Promise<unknown> {
  const token = process.env['HOLONOGRAPH_AGENT_TOKEN']?.trim();
  if (!token) throw new Error('HOLONOGRAPH_AGENT_TOKEN unset');
  const versionId = await readLensVersion(token, runMode, FIRST_CONTRACT_READ_TIMEOUT_MS);
  const res = await fetch(`${LENS_URL}/lens/snapshots/${encodeURIComponent(versionId)}`, {
    headers: { Authorization: `Bearer ${token}`, 'x-holonograph-run-mode': runMode },
    signal: AbortSignal.timeout(FIRST_CONTRACT_READ_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`lens snapshot read ${versionId}: ${res.status}`);
  const surfaceContract = ((await res.json()) as { snapshot?: { surfaceContract?: unknown } } | null)?.snapshot?.surfaceContract;
  if (!surfaceContract || typeof surfaceContract !== 'object') throw new Error(`lens snapshot ${versionId}: no surfaceContract`);
  return surfaceContract;
}

let knownVersion: { value: string; atMs: number } | null = null;
let pendingVersion: Promise<string> | null = null;

export async function activeLensVersion(token: string, runMode: string): Promise<string> {
  if (knownVersion && Date.now() - knownVersion.atMs < LENS_VERSION_TTL_MS) return knownVersion.value;
  if (!pendingVersion) pendingVersion = refreshLensVersion(token, runMode).finally(() => { pendingVersion = null; });
  return pendingVersion;
}

export function forgetLensVersion(): void {
  knownVersion = null;
  pendingVersion = null;
}

async function refreshLensVersion(token: string, runMode: string): Promise<string> {
  const t0 = Date.now();
  coldMark('lens version read');
  try {
    knownVersion = { value: await readLensVersion(token, runMode, knownVersion ? CONTRACT_READ_TIMEOUT_MS : FIRST_CONTRACT_READ_TIMEOUT_MS), atMs: Date.now() };
    coldMark('lens version ok');
    return knownVersion.value;
  } catch (err) {
    if (!knownVersion) throw new LensStageError('contract-read', Date.now() - t0, err);
    logger.warn('lensCall: contract read failed, keeping the known lens version', { err: (err as Error)?.message });
    return knownVersion.value;
  }
}

const LIVE: LensCallDeps = {
  loadClient: () => clientModule, activeLensVersion, loadTypes: () => typesModule,
  plan: planJudges, enqueueJudge: enqueueJudgeJob, storeRaw: storeRawRequest, traceHeaders: liveTraceHeaders,
};

/** PM without a lens. Claude is then what an outage is about. */
export const callsClaudeDirectly = () => process.env.RUPERT_PM_MODEL === 'direct';

export async function lensReachable(timeoutMs: number): Promise<boolean> {
  if (callsClaudeDirectly()) return (await probeAnthropic(timeoutMs)).ok;
  const token = process.env['HOLONOGRAPH_AGENT_TOKEN']?.trim();
  if (!token) return false;
  try {
    await readLensVersion(token, 'production', timeoutMs);
    return true;
  } catch {
    return false;
  }
}

const BOOT_TOKEN = process.env['HOLONOGRAPH_AGENT_TOKEN']?.trim();
if (BOOT_TOKEN) void activeLensVersion(BOOT_TOKEN, 'production').catch(() => {  });

export async function loadLensClient(): Promise<any> {
  const mod = await clientModule;
  if (mod.loadError) throw mod.loadError;
  return mod;
}

export async function openLensClient(
  mod: any,
  call: { runMode: string; correlationId: string; model: string; timeoutMs?: number },
  readVersion: LensCallDeps['activeLensVersion'] = activeLensVersion,
  traceHeaders: TraceHeaders | null = null,
  traceEndpoint: string = TRACE_ENDPOINT,
): Promise<any> {
  const token = process.env['HOLONOGRAPH_AGENT_TOKEN']?.trim();
  if (!token) throw new Error('HOLONOGRAPH_AGENT_TOKEN unset');
  const lensVersion = await readVersion(token, call.runMode);
  const headers = traceHeaders
    ? await traceHeaders().catch((err) => { logger.warn('lensCall: no Cloud Trace auth, this event goes to the lens only', { err: err?.message }); return undefined; })
    : undefined;
  const misses: Record<EmitChannel, number> = { lens: 0, trace: 0 };
  const client = new mod.HolonographClient({
    endpoint: LENS_URL,
    token,
    runMode: call.runMode,
    lensVersion,
    ...(headers ? { emit: traceEmit(headers, traceEndpoint, (ch) => { misses[ch] += 1; }) } : {}),
    ...(call.timeoutMs ? { dispatchTimeoutMs: call.timeoutMs } : {}),
    onUnknownColumn: 'ignore',
    onCoverageDivergence: 'ignore',
    substrate: {
      lensVersion,
      lightSourceIdentifier: anthropicModelToCanonical(call.model),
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

export function toColumns(substrate: LensRequest['substrate']): Record<string, string> {
  return Object.fromEntries(Object.entries(substrate ?? {}).map(([k, v]) => [k, String(v ?? '')]));
}

export function cohortTagsOf(columns: Record<string, string>): string[] {
  return Object.entries(columns)
    .filter(([k, v]) => k.startsWith('cohort.') && v.trim())
    .map(([k, v]) => `${k.slice('cohort.'.length)}=${v.trim()}`);
}

export function withoutReserved(columns: Record<string, string>, isReserved: ((id: string) => boolean) | undefined, surfaceId: string): Record<string, string> {
  if (!isReserved) return columns;
  const dropped = Object.keys(columns).filter(isReserved);
  if (!dropped.length) return columns;
  logger.error('lensCall: dropped reserved substrate columns', { surfaceId, dropped });
  return Object.fromEntries(Object.entries(columns).filter(([k]) => !dropped.includes(k)));
}

export function toCanonicalMessages(req: Pick<LensRequest, 'user' | 'messages'>): any[] {
  if (!req.messages) return [{ role: 'user', content: [{ kind: 'text', text: req.user ?? '' }] }];
  return req.messages.map((m) => {
    const blocks: any[] = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content as any[];
    return {
      role: m.role,
      content: blocks.flatMap((b): any[] => {
        if (b.type === 'text') return [{ kind: 'text', text: b.text }];
        if (b.type === 'tool_use') return [{ kind: 'tool_use', toolUseId: b.id, toolName: b.name, input: b.input }];
        if (b.type === 'tool_result') return [{ kind: 'tool_result', toolUseId: b.tool_use_id, output: b.content, ...(b.is_error ? { isError: true } : {}) }];
        return [];
      }),
    };
  });
}

export function toAnthropicContent(blocks: any[]): any[] {
  return blocks.map((b) => (b?.kind === 'tool_use'
    ? { type: 'tool_use', id: String(b.toolUseId ?? ''), name: String(b.toolName ?? ''), input: b.input }
    : { type: 'text', text: String(b?.text ?? '') }));
}

const inputOf = (req: Pick<LensRequest, 'user' | 'messages'>): string =>
  req.messages ? JSON.stringify(req.messages) : (req.user ?? '');

export const BUILD_COMMIT: string = (() => {
  try { return JSON.parse(readFileSync(join(__dirname, '..', 'build-info.json'), 'utf8')).commit ?? 'unknown'; }
  catch { return 'local'; }
})();

export function identityColumns(surfaceId: string, req: LensRequest, types: any): Record<string, string> {
  const agent = surfaceId.split('.')[0];
  const canon = types?.canonicalSerializeV1
    ? canonPromptHash(promptDefiningBody({ system: req.system, messages: req.messages, user: req.user, tools: req.tools, tool_choice: req.toolChoice, maxTokens: req.maxTokens }), types)
    : null;
  return {
    ...(canon ? { prompt_hash: canon.hash, prompt_hash_algo: canon.algo } : {}),
    system_hash: createHash('sha256').update(req.system, 'utf8').digest('hex'),
    user_hash: createHash('sha256').update(inputOf(req), 'utf8').digest('hex'),
    'light_source.model': anthropicModelToCanonical(req.model),
    'light_source.temperature': 'default',
    'swarm.origin': agent,
    'swarm.executor': agent,
    'swarm.exchange_routed': 'false',
    'swarm.skill_owner': agent,
    'swarm.intent': req.intent,
    'swarm.key_choice': PM_KEY || 'default',
    'build.commit': BUILD_COMMIT,
  };
}

export const SWARM_TAG_COLUMNS = ['swarm.origin', 'swarm.executor', 'swarm.exchange_routed', 'swarm.skill_owner', 'swarm.intent', 'swarm.key_choice'];

const CALLER_FRAMES = 2;

interface Dispatched {
  client: any;
  handle: any;
  result: any;
  content: any[];
  startedAtMs: number;
}

async function dispatch(surfaceId: string, req: LensRequest, deps: LensCallDeps): Promise<Dispatched> {
  const startedAtMs = Date.now();
  const mod = await deps.loadClient();
  if (mod.loadError) throw mod.loadError;
  const client = await openLensClient(
    mod, { runMode: req.runMode, correlationId: req.correlationId, model: req.model, timeoutMs: req.timeoutMs },
    deps.activeLensVersion, deps.traceHeaders ?? null, deps.traceEndpoint,
  );
  coldMark('lens call');
  const sentAtMs = Date.now();
  let handle: any;
  try {
    handle = await client.messages.create({
    surfaceId,
    systemOverride: req.system,
    messages: toCanonicalMessages(req),
    correlationId: req.correlationId,
    ...(req.pinModel ? { lightSourceIdOverride: [anthropicModelToCanonical(req.model), PM_KEY].filter(Boolean).join('/') } : {}),
    ...(req.tools ? { tools: req.tools } : {}),
    ...(req.toolChoice ? { toolChoice: req.toolChoice } : {}),
    ...(req.maxTokens ? { maxOutputTokens: req.maxTokens } : {}),
    ...(noThinkingFor(req.model).thinking ? { vendorOptions: noThinkingFor(req.model) } : {}),
    }, { callSiteSkipFrames: CALLER_FRAMES + (req.callSiteDepth ?? 0) });
  } catch (err) {
    await closeLensClient(client);
    const status = (err as { status?: unknown })?.status;
    if (typeof status === 'number' && status > 0) throw err;
    throw new LensStageError('dispatch', Date.now() - sentAtMs, err);
  }
  coldMark('lens call answered');
  const result: any = handle?.result?.result ?? handle?.result;
  const content = toAnthropicContent(Array.isArray(result?.content) ? result.content : []);
  return { client, handle, result, content, startedAtMs };
}

async function reportFailure(surfaceId: string, req: LensRequest, d: Dispatched, deps: LensCallDeps): Promise<never> {
  try {
    const types = await deps.loadTypes().catch(() => null);
    await d.handle.reportOutcome({
      dimensions: [{ dimensionId: 'mediation_completed', passed: false, expected: 'completed', actual: 'vendor_error' }],
      substrateColumns: withoutReserved({ ...toColumns(req.substrate), ...identityColumns(surfaceId, req, types) }, types?.isApparatusReservedColumnId, surfaceId),
    });
  } catch (err: any) {
    logger.warn('lensCall: failure trace not reported', { surfaceId, correlationId: req.correlationId, err: err?.message });
  }
  await closeLensClient(d.client);
  const status = Number(d.result?.vendorMetadata?.anthropicStatus) || 502;
  throw new LensVendorError(status, d.result?.error, surfaceId);
}

async function commit(surfaceId: string, req: LensRequest, d: Dispatched, deps: LensCallDeps): Promise<LensResponse> {
  if (d.result?.ok === false) return reportFailure(surfaceId, req, d, deps);

  const input = inputOf(req);
  deps.storeRaw({ surfaceId, correlationId: req.correlationId, system: req.system, user: input, occurredAt: new Date().toISOString() })
    .catch((e: any) => logger.warn('lensCall: raw-request store failed (non-fatal)', { surfaceId, err: e?.message }));

  const substrate = req.substrate ?? {};
  const answered = d.content.length > 0;
  const plan = answered
    ? await deps.plan({ intent: req.intent, surfaceId, content: d.content, messages: req.messages, substrate, correlationId: req.correlationId })
    : { output: '', judges: [], subjectColumns: {} };
  const types = await deps.loadTypes().catch(() => null);
  const columns = withoutReserved(
    { ...toColumns(substrate), ...identityColumns(surfaceId, req, types), ...plan.subjectColumns },
    types?.isApparatusReservedColumnId, surfaceId,
  );

  let eventId: string | undefined;
  try {
    eventId = await d.handle.reportOutcome({
      dimensions: [{ dimensionId: 'mediation_completed', passed: answered, expected: 'completed', actual: answered ? 'completed' : 'no_content' }],
      substrateColumns: columns,
      cohortTags: [
        ...SWARM_TAG_COLUMNS.map((c) => `${c}=${columns[c]}`),
        ...cohortTagsOf(columns), ...plan.judges.flatMap((j) => j.dimensionIds.map(pendingTag)),
      ],
    });
  } catch (err: any) {
    logger.warn('lensCall: reportOutcome failed (the answer stands)', { surfaceId, correlationId: req.correlationId, err: err?.message });
  }
  if (await closeLensClient(d.client) === false && eventId) {
    logger.warn('lensCall: the lens did not store the event (the answer stands; its span went to Cloud Trace)', { surfaceId, correlationId: req.correlationId, eventId });
    eventId = undefined;
  }

  if (eventId) {
    const groundingFacts = formatGroundingFacts(substrate);
    for (const judge of plan.judges) {
      try {
        await deps.enqueueJudge({
          ...judge, subjectEventId: eventId, subjectSurfaceId: surfaceId, correlationId: req.correlationId, runMode: req.runMode,
          surfaceSystem: req.system, surfaceInput: input, output: plan.output, groundingFacts,
        });
      } catch (err: any) {
        logger.error('lensCall: judge job not queued (the answer stands)', { surfaceId, correlationId: req.correlationId, eventId, judge: judge.judgeSurfaceId, err: err?.message });
      }
    }
  }

  const r = d.result;
  return {
    content: d.content as Anthropic.ContentBlock[],
    stop_reason: r?.stopReason ?? null,
    usage: {
      input_tokens: r?.tokens?.input ?? 0, output_tokens: r?.tokens?.output ?? 0,
      cache_read_input_tokens: r?.tokens?.cacheRead ?? 0, cache_creation_input_tokens: r?.tokens?.cacheWrite ?? 0,
    },
    model: r?.servedModel ?? '',
    surfaceId,
    correlationId: req.correlationId,
    durationMs: Date.now() - d.startedAtMs,
    keyUsed: r?.keyId ?? (PM_KEY || 'default'),
    eventId,
  };
}

export async function lensCall(surfaceId: string, req: LensRequest, deps: LensCallDeps = LIVE): Promise<LensResponse> {
  // The servers run in UTC. Everything the model reads goes in on the local clock, whoever wrote it.
  const sized: LensRequest = { ...modelInputInLocalTime(req, zone), maxTokens: req.maxTokens ?? DEFAULT_MAX_TOKENS };
  if (callsClaudeDirectly()) return directProducer(surfaceId, sized, req.correlationId);
  const d = await dispatch(surfaceId, sized, deps);
  try {
    return await commit(surfaceId, sized, d, deps);
  } finally {
    await closeLensClient(d.client);
  }
}
