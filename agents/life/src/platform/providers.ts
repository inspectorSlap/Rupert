import { DIRECT_TIMEOUT_MS, anthropicError, directMessages, noThinkingFor } from './model-policy';
export { noThinkingFor } from './model-policy';
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { canonPromptHash, promptDefiningBody } from '../aperture/canon-hash';
import { redactImages } from '../aperture/image-blocks';
import { classifyChatQueryTopics, detectExplicitComputeRequest, detectHasNumericWork, extractChatUserText, extractExchangeToolInvocations } from './chat-columns';
import type Anthropic from '@anthropic-ai/sdk';
import * as logger from 'firebase-functions/logger';
import { settings } from '../profile/settings';
import { flush } from './flush-context';
import { bindLifeModel, type LifeModel, type LensRequest, type LensResponse } from './lens-call';
import { pendingTag, type JudgeJob, type JudgeJobInput } from '../judges/job';
import { NO_JUDGES, planJudges } from '../judges/plan';
import { formatGroundingFacts, JUDGE_MODEL_ANTHROPIC } from '../judges/quality';
import { enqueueJudgeJob } from '../judges/queue';

export const BUILD_COMMIT: string = (() => {
  try { return JSON.parse(readFileSync(join(__dirname, '..', 'build-info.json'), 'utf8')).commit ?? 'unknown'; }
  catch { return 'local'; }
})();

/** The columns every surface emits. Hashes stay on the event; prompts don't. */
export function identityColumns(surfaceId: string, req: LensRequest, keyChoice: string, types: any): Record<string, string> {
  const agent = surfaceId.split('.')[0];
  const userPayload = req.messages ? JSON.stringify(redactImages(req.messages)) : (req.user ?? '');
  const canon = types?.canonicalSerializeV1
    ? canonPromptHash(promptDefiningBody({ system: req.system, messages: req.messages, user: req.user, tools: req.tools, tool_choice: req.toolChoice, maxTokens: req.maxTokens }), types)
    : null;
  return {
    ...(canon ? { prompt_hash: canon.hash, prompt_hash_algo: canon.algo } : {}),
    system_hash: createHash('sha256').update(req.system, 'utf8').digest('hex'),
    user_hash: createHash('sha256').update(userPayload, 'utf8').digest('hex'),
    'light_source.model': anthropicModelToCanonical(req.model),
    'light_source.temperature': 'default',
    'swarm.origin': agent,
    'swarm.executor': agent,
    'swarm.exchange_routed': 'false',
    'swarm.skill_owner': agent,
    'swarm.intent': req.intent,
    'swarm.key_choice': keyChoice,
    'build.commit': BUILD_COMMIT,
  };
}

export const SWARM_TAG_COLUMNS = ['swarm.origin', 'swarm.executor', 'swarm.exchange_routed', 'swarm.skill_owner', 'swarm.intent', 'swarm.key_choice'];

export const CHAT_COLUMN_INTENTS: ReadonlySet<string> = new Set(['life-chat', 'life-handoff-answer']);

/** What the chat fixtures read off a chat turn. */
function chatColumns(req: LensRequest, content: any[]): Record<string, string> {
  if (!CHAT_COLUMN_INTENTS.has(req.intent)) return {};
  const text = extractChatUserText(req.messages ?? req.user ?? '');
  return {
    tool_invocations: extractExchangeToolInvocations(req.messages ?? null, content),
    is_terminal_turn: content.some((b) => b?.type === 'tool_use') ? 'false' : 'true',
    query_topic: classifyChatQueryTopics(text),
    has_numeric_work: detectHasNumericWork(text) ? 'true' : 'false',
    explicit_compute_request: detectExplicitComputeRequest(text) ? 'true' : 'false',
    latest_user_turn_length_chars: String(text.length),
  };
}

export function trustedEndpoint(url: string) {
  const u = new URL(url);
  if (
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !(
      u.protocol === 'https:' ||
      (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
    )
  )
    throw Error('Use HTTPS or loopback');
  return u.href.replace(/\/$/, '');
}
export function anthropicModelToCanonical(model: string): string {
  const m = /^claude-(opus|sonnet|haiku)-(\d+(?:-\d+)*?)(?:-\d{8})?$/.exec(model);
  return m ? `anthropic/claude-${m[1]}/${m[2]}` : model;
}
export function toColumns(substrate: LensRequest['substrate']): Record<string, string> {
  return Object.fromEntries(
    Object.entries(substrate ?? {})
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => [k, String(v)]),
  );
}

export function cohortTagsOf(columns: Record<string, string>): string[] {
  return Object.entries(columns)
    .filter(([k]) => k.startsWith('cohort.'))
    .map(([k, v]) => `${k.slice('cohort.'.length)}=${v}`);
}

export function toCanonicalMessages(req: Pick<LensRequest, 'user' | 'messages'>): any[] {
  if (!req.messages) return [{ role: 'user', content: [{ kind: 'text', text: req.user ?? '' }] }];
  return req.messages.map((m) => {
    const blocks: any[] =
      typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : (m.content as any[]);
    return {
      role: m.role,
      content: blocks.flatMap((b): any[] => {
        if (b.type === 'text') return [{ kind: 'text', text: b.text }];
        if (b.type === 'tool_use')
          return [{ kind: 'tool_use', toolUseId: b.id, toolName: b.name, input: b.input }];
        if (b.type === 'tool_result')
          return [
            {
              kind: 'tool_result',
              toolUseId: b.tool_use_id,
              output: b.content,
              ...(b.is_error ? { isError: true } : {}),
            },
          ];
        return [];
      }),
    };
  });
}

export function toAnthropicContent(blocks: any[]): any[] {
  return blocks.map((b) =>
    b?.kind === 'tool_use'
      ? {
          type: 'tool_use',
          id: String(b.toolUseId ?? ''),
          name: String(b.toolName ?? ''),
          input: b.input,
        }
      : { type: 'text', text: String(b?.text ?? '') },
  );
}
export function provenanceForRunMode(runMode: string): string {
  switch (runMode) {
    case 'production':
      return 'scheduled_production_eval';
    case 'eval':
      return 'manual_production_run';
    case 'test':
      return 'pre_deploy_gate';
    case 'local_dev':
      return 'local_dev';
    case 'replay':
      return 'replay';
    default:
      return 'manual_production_run';
  }
}
export type LifeProvider =
  | { kind: 'direct'; key: string; endpoint?: string }
  | { kind: 'lens'; token: string; endpoint: string; version?: string; capture?: boolean; singleKey?: boolean };

/** The first read of every lens call, and the whole of the health check. */
async function contractVersion(endpoint: string, token: string, runMode: string, request: typeof fetch): Promise<string> {
  const response = await request(endpoint + '/holonograph/contract/version', {
    headers: { authorization: 'Bearer ' + token, 'x-holonograph-run-mode': runMode },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw Error('Contract version unavailable: ' + response.status);
  const body = (await response.json()) as { versionId?: string };
  if (!body.versionId || typeof body.versionId !== 'string') throw Error('Contract version unavailable');
  return body.versionId;
}

/** Does the lens answer with our token? Never throws. */
export async function probeLens(env: NodeJS.ProcessEnv = process.env, transport: typeof fetch = fetch): Promise<{ ok: boolean; error: string | null }> {
  try {
    if (!env.HOLONOGRAPH_AGENT_TOKEN) throw Error('HOLONOGRAPH_AGENT_TOKEN unset');
    await contractVersion(trustedEndpoint(env.APERTURE_ENDPOINT ?? ''), env.HOLONOGRAPH_AGENT_TOKEN, 'production',
      (url, init) => transport(url, { ...init, redirect: 'error' }));
    return { ok: true, error: null };
  } catch (err: any) {
    return { ok: false, error: String(err?.message ?? err).slice(0, 200) };
  }
}

/** The published contract, which holds every pass mark. */
export async function publishedContract(runMode: string, env: NodeJS.ProcessEnv = process.env, request: typeof fetch = fetch): Promise<unknown> {
  const endpoint = trustedEndpoint(env.APERTURE_ENDPOINT ?? ''), token = env.HOLONOGRAPH_AGENT_TOKEN ?? '';
  const versionId = await contractVersion(endpoint, token, runMode, request);
  const response = await request(`${endpoint}/lens/snapshots/${encodeURIComponent(versionId)}`, {
    headers: { authorization: 'Bearer ' + token, 'x-holonograph-run-mode': runMode },
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw Error('Contract unavailable: ' + response.status);
  return ((await response.json()) as any)?.snapshot?.surfaceContract;
}

/** A lens client for one verdict, on the run mode and correlation ID of the answer it judges. */
export async function openJudgeClient(job: JudgeJob, env: NodeJS.ProcessEnv = process.env, request: typeof fetch = fetch): Promise<any> {
  const endpoint = trustedEndpoint(env.APERTURE_ENDPOINT ?? ''), token = env.HOLONOGRAPH_AGENT_TOKEN ?? '';
  const lensVersion = await contractVersion(endpoint, token, job.runMode, request);
  const mod = await new Function('return import("@holonograph/client")')();
  return new mod.HolonographClient({
    endpoint, token, runMode: job.runMode, lensVersion,
    fetch: (url: any, init: any) => request(url, { ...init, redirect: 'error' }),
    captureRawRequest: false,
    captureCallSite: false,
    onUnknownColumn: 'ignore',
    onCoverageDivergence: 'ignore',
    substrate: {
      lensVersion,
      lightSourceIdentifier: anthropicModelToCanonical(JUDGE_MODEL_ANTHROPIC),
      runMode: job.runMode,
      correlationId: job.correlationId,
      provenance: provenanceForRunMode(job.runMode),
      timestamp: new Date().toISOString(),
      columns: {},
    },
  });
}

export function lifeProvider(
  config: LifeProvider,
  transport: typeof fetch = fetch,
  enqueue: (job: JudgeJobInput) => Promise<void> = enqueueJudgeJob,
): LifeModel {
  const endpoint = trustedEndpoint(config.endpoint ?? 'https://api.anthropic.com');
  const request: typeof fetch = (url, init) => transport(url, { ...init, redirect: 'error' });
  const cached = new Map<string, { value: string; at: number }>();
  return async (surfaceId, req) => {
    const fc = flush.active();
    const runMode = fc ? 'eval' : (req.runMode ?? 'production');
    const correlationId = (fc ? `flush-${fc.runId}-${req.correlationId}` : req.correlationId).replace(
      /[^\x20-\x7E]/g,
      '_',
    );

    const keyChoice = req.billingIntent === 'personal-research' ? 'personal' : settings.workKey;
    const t0 = Date.now();
    if (config.kind === 'direct') {
      if (!config.key) throw Error('ANTHROPIC_API_KEY unset');
      const response = await directMessages(body => request(endpoint + '/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': config.key,
          'anthropic-version': '2023-06-01',
        },
        signal: AbortSignal.timeout(req.timeoutMs ?? DIRECT_TIMEOUT_MS),
        body,
      }), {
          model: req.model,
          max_tokens: req.maxTokens,
          system: req.system,
          messages: req.messages ?? [{ role: 'user', content: req.user ?? '' }],
          tools: req.tools,
          tool_choice: req.toolChoice,
      });
      if (!response.ok) throw await anthropicError(response);
      const msg = (await response.json()) as Anthropic.Message;
      return {
        ok: true,
        // Thinking blocks stay out, as they do on a mediated call.
        content: msg.content.filter((b) => b.type === 'text' || b.type === 'tool_use'),
        stop_reason: msg.stop_reason,
        usage: {
          ...msg.usage,
          cache_creation_input_tokens: msg.usage.cache_creation_input_tokens ?? 0,
          cache_read_input_tokens: msg.usage.cache_read_input_tokens ?? 0,
        },
        model: msg.model,
        surfaceId,
        correlationId,
        pathTaken: 'direct',
        durationMs: Date.now() - t0,
        keyUsed: 'personal',
      };
    }
    const token = config.token;
    if (!token) throw Error('HOLONOGRAPH_AGENT_TOKEN unset');
    let lensVersion = config.version;
    if (!lensVersion) {
      const old = cached.get(runMode);
      if (old && Date.now() - old.at < 300000) lensVersion = old.value;
      else {
        try {
          lensVersion = await contractVersion(endpoint, token, runMode, request);
          cached.set(runMode, { value: lensVersion, at: Date.now() });
        } catch (err) {
          if (!old) throw err;
          lensVersion = old.value;
        }
      }
    }
    const mod = await new Function('return import("@holonograph/client")')();
    const types = await new Function('return import("@holonograph/types-public")')().catch(() => null);
    let transient = req.transient;
    const client = new mod.HolonographClient({
      endpoint,
      token,
      runMode,
      lensVersion,
      fetch: async (url: any, init: any) => {
        if (transient && String(url).endsWith('/lens/events')) {
          if (typeof init?.body !== 'string') throw Error('Unexpected event encoding');
          const event = JSON.parse(init.body);
          delete event.light.rawRequest;
          event.light.rawResponse = null;
          event.light.rawResponsePresence = 'omitted-by-policy';
          // Tool input carries the work query and the report itself. Keep which tools ran.
          for (const call of event.light.toolCalls ?? []) call.input = null;
          init = {...init,body:JSON.stringify(event)};
        }
        return request(url,init);
      },
      captureRawRequest: !req.transient && (config.capture ?? false),
      captureCallSite: false,
      ...(req.timeoutMs ? { dispatchTimeoutMs: req.timeoutMs } : {}),
      onUnknownColumn: 'ignore',
      onCoverageDivergence: 'ignore',
      substrate: {
        lensVersion,
        lightSourceIdentifier: anthropicModelToCanonical(req.model),
        runMode,
        correlationId,
        provenance: provenanceForRunMode(runMode),
        timestamp: new Date().toISOString(),
        columns: {},
      },
    });
    try {
      const override = fc?.scratch.modelOverride
        ? anthropicModelToCanonical(String(fc.scratch.modelOverride))
        : req.pinModel
          ? config.singleKey ? anthropicModelToCanonical(req.model) : `${anthropicModelToCanonical(req.model)}/${keyChoice}`
          : undefined;
      let handle: any;
      handle = await client.messages.create(
        {
          surfaceId,
          systemOverride: req.system,
          messages: toCanonicalMessages(req),
          correlationId,
          ...(override ? { lightSourceIdOverride: override } : {}),
          ...(req.tools ? { tools: req.tools } : {}),
          ...(req.toolChoice ? { toolChoice: req.toolChoice } : {}),
          ...(req.maxTokens ? { maxOutputTokens: req.maxTokens } : {}),
          ...(noThinkingFor(req.model).thinking ? { vendorOptions: noThinkingFor(req.model) } : {}),
        },
        { callSiteSkipFrames: 2 + (req.callSiteDepth ?? 0) },
      );
      const lr: any = handle?.result?.result ?? handle?.result;
      if (lr?.ok === false) {
        await handle
          .reportOutcome({
            dimensions: [
              {
                dimensionId: 'mediation_completed',
                passed: false,
                expected: 'completed',
                actual: 'vendor_error',
              },
            ],
            substrateColumns: { ...toColumns(req.substrate), ...identityColumns(surfaceId, req, keyChoice, types) },
          })
          .catch((e: any) =>
            logger.warn('lensCall: failure trace not reported', {
              surfaceId,
              correlationId,
              err: e?.message,
            }),
          );
        throw new Error(`lens call not ok: ${JSON.stringify(lr.error ?? {}).slice(0, 200)}`);
      }
      const content = toAnthropicContent(Array.isArray(lr?.content) ? lr.content : []);

      if (surfaceId === 'life.chat-response-v1' && process.env.LIFE_PM_ANALYTICS === 'true' &&
          content.some((b: any) => b.name === 'run_inline_python' && b.input?.data_sources?.pm !== undefined))
        transient = true;
      // Client data is never kept in Life, so an answer that used it isn't copied into a judge job.
      const plan = transient ? NO_JUDGES : planJudges(surfaceId, content, req.substrate);
      let eventId: string | undefined;
      try {
        const columns = {
          ...identityColumns(surfaceId, req, keyChoice, types),
          ...plan.subjectColumns,
          ...chatColumns(req, content),
          ...toColumns({ ...req.substrate, ...(fc ? { 'flush.run_id': fc.runId } : {}) }),
        };
        eventId = await handle.reportOutcome({
          dimensions: [
            { dimensionId: 'mediation_completed', passed: true, expected: 'true', actual: 'true' },
          ],
          substrateColumns: columns,
          cohortTags: [
            ...SWARM_TAG_COLUMNS.map((c) => `${c}=${columns[c]}`),
            ...cohortTagsOf(columns),
            ...plan.judges.flatMap((j) => j.dimensionIds.map(pendingTag)),
          ],
        });
      } catch (err: any) {
        logger.warn('lensCall: reportOutcome failed (the answer stands)', {
          surfaceId,
          correlationId,
          err: err?.message,
        });
      }
      if (eventId) for (const judge of plan.judges) {
        try {
          await enqueue({
            ...judge, subjectEventId: eventId, subjectSurfaceId: surfaceId, correlationId, runMode,
            surfaceSystem: req.system, surfaceInput: req.messages ? JSON.stringify(redactImages(req.messages)) : (req.user ?? ''),
            output: plan.output, groundingFacts: formatGroundingFacts(req.substrate),
          });
        } catch (err: any) {
          // The event still says judge.pending, so the lost verdict shows as stuck, not as absent.
          logger.error('lensCall: judge job not queued (the answer stands)', { surfaceId, correlationId, judge: judge.judgeSurfaceId, err: err?.message });
        }
      }
      const res: LensResponse = {
        ok: true,
        content: content as Anthropic.ContentBlock[],
        stop_reason: lr?.stopReason ?? null,
        usage: {
          input_tokens: lr?.tokens?.input ?? 0,
          output_tokens: lr?.tokens?.output ?? 0,
          cache_read_input_tokens: lr?.tokens?.cacheRead ?? 0,
          cache_creation_input_tokens: lr?.tokens?.cacheWrite ?? 0,
        },
        model: lr?.servedModel ?? '',
        surfaceId,
        correlationId,
        pathTaken: 'lens',
        durationMs: Date.now() - t0,
        keyUsed: lr?.keyId === 'personal' ? 'personal' : settings.workKey,
        eventId,
      };
      fc?.calls.push({
        intent: req.intent,
        correlationId,
        model: res.model,
        pathTaken: res.pathTaken,
        stopReason: res.stop_reason,
        durationMs: Date.now() - t0,
        text: content
          .filter((b) => b.type === 'text')
          .map((b) => b.text)
          .join('\n'),
        toolInput: content.find((b) => b.type === 'tool_use')?.input ?? null,
      });
      return res;
    } finally {
      try {
        await client.shutdown?.();
      } catch (err: any) {
        logger.warn('lensCall: emit flush failed', { err: err?.message });
      }
    }
  };
}

export function configureLifeProvider(env: NodeJS.ProcessEnv = process.env): void {
  if (env.RUPERT_LIFE_MODEL === 'direct') {
    bindLifeModel(lifeProvider({ kind: 'direct', key: env.ANTHROPIC_API_KEY ?? '' }));
  } else if (env.RUPERT_LIFE_MODEL === 'lens') {
    bindLifeModel(
      lifeProvider({
        kind: 'lens',
        endpoint: env.APERTURE_ENDPOINT ?? '',
        token: env.HOLONOGRAPH_AGENT_TOKEN ?? '',
        singleKey: env.RUPERT_LIFE_LENS_SINGLE_KEY === 'true',
        capture: env.RUPERT_LIFE_CAPTURE_PROMPTS === 'true',
      }),
    );
  }
}
