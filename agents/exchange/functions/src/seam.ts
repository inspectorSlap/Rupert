/**
 * The exchange records every hop on the lens itself. Every message between agents passes
 * through here, so this is the one place that sees all of them: the sender, the target, the type, the run mode,
 * and whether delivery worked. The agents keep only their exchange key; none of them stamps a hop.
 *
 * Its lens token is for seam reporting only (`HOLONOGRAPH_AGENT_TOKEN` in this project's Secret Manager). It
 * makes no model call.
 *
 *   accepted from the sender  → `caller-out`
 *   the target answered 2xx   → `receiver-in`
 *   the delivery died         → no `receiver-in`: the lens sees a hop that left and never arrived
 *
 * `exchangeId` is the commandId and `exchangeSeamId` is `<from>→<to>.<type in kebab case>` (e.g.
 * `life→dev.devswarm-ops`). Each side names the agent it acts for (`actingAgentId`, Holonograph 0.45.1): the
 * sender on `caller-out`, the target on `receiver-in`. So the lens's edge reads life → dev (via rupert-exchange),
 * not the exchange talking to itself. The lens stamps the light id `seam/seam-path/v0` itself. Best-effort: a stamp
 * never fails or holds a hop for longer than its timeout.
 */

const LENS_URL = process.env.APERTURE_ENDPOINT?.trim() || '';
/** With no lens configured, nothing is recorded and the token isn't asked for. */
export const LENS_SECRETS: string[] = LENS_URL ? ['HOLONOGRAPH_AGENT_TOKEN'] : [];

// Eager ESM import (the client is ESM, this package is CommonJS): a lazy one would cold-start per request.
const esmImport = new Function('s', 'return import(s)') as (s: string) => Promise<any>;
const clientModule: Promise<any> = esmImport('@holonograph/client').catch((err) => ({ loadError: err }));

const SHORT: Record<string, string> = {
  'rupert-life': 'life',
  'rupert-pm': 'pm',
  'rupert-pr': 'pr',
  'rupert-dev': 'dev',
  'rupert-otto': 'otto',
  'rupert-home': 'home',
};

/** `life→pm.clickup-query`. Pure. */
export function exchangeSeamId(from: string, to: string, type: string): string {
  const s = (a: string) => SHORT[a] ?? a.replace(/^rupert[-_]/, '');
  return `${s(from)}→${s(to)}.${type.toLowerCase().replace(/_/g, '-')}`;
}

/** The lens's provenance for a run mode (RupertLife aperture/provenance.ts, verified against the lens). Pure. */
export function provenanceForRunMode(runMode: string): string {
  switch (runMode) {
    case 'production': return 'scheduled_production_eval';
    case 'eval':       return 'manual_production_run';
    case 'test':       return 'pre_deploy_gate';
    case 'local_dev':  return 'local_dev';
    case 'replay':     return 'replay';
    default:           return 'manual_production_run';
  }
}

export interface Hop {
  role: 'caller-out' | 'receiver-in';
  from: string;
  to: string;
  type: string;
  commandId: string;
  runMode?: string;
}

/** What one hop records. Pure. */
export function seamRecordOf(h: Hop): { stamp: { exchangeSeamId: string; exchangeId: string; role: Hop['role']; actingAgentId: string }; surfaceId: string; correlationId: string } {
  return {
    stamp: {
      exchangeSeamId: exchangeSeamId(h.from, h.to, h.type),
      exchangeId: h.commandId,
      role: h.role,
      actingAgentId: h.role === 'caller-out' ? h.from : h.to,
    },
    surfaceId: '__seam_path__',
    correlationId: `se-${h.commandId}`,
  };
}

// The lens version moves only when the contract does.
const VERSION_TTL_MS = 5 * 60_000;
let cachedVersion: { value: string; atMs: number } | undefined;

/** `/aperture/contract/version` (Holonograph 0.51.5): `{ versionId }`, resolved without reading the 165 KB contract body.
 *  `null` means the lens could resolve no version: an error, never a call made under no version. */
function versionIdOf(body: unknown): string {
  const v = (body as { versionId?: unknown } | null)?.versionId;
  if (typeof v !== 'string' || !v) throw new Error('lens contract version: none resolved');
  return v;
}

async function activeLensVersion(token: string, runMode: string): Promise<string> {
  if (cachedVersion && Date.now() - cachedVersion.atMs < VERSION_TTL_MS) return cachedVersion.value;
  try {
    const res = await fetch(`${LENS_URL}/aperture/contract/version?agentId=rupert-swarm`, {
      headers: { Authorization: `Bearer ${token}`, 'x-holonograph-run-mode': runMode },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error(`lens contract read: ${res.status}`);
    cachedVersion = { value: versionIdOf(await res.json()), atMs: Date.now() };
    return cachedVersion.value;
  } catch (err) {
    if (cachedVersion) return cachedVersion.value;
    throw err;
  }
}

async function record(h: Hop): Promise<void> {
  const token = process.env.HOLONOGRAPH_AGENT_TOKEN?.trim();
  if (!token) throw new Error('HOLONOGRAPH_AGENT_TOKEN unset');
  const mod = await clientModule;
  if (mod.loadError) throw mod.loadError;
  const runMode = h.runMode ?? 'production';
  const lensVersion = await activeLensVersion(token, runMode);
  const r = seamRecordOf(h);
  const client = new mod.HolonographClient({
    endpoint: LENS_URL,
    token,
    runMode,
    lensVersion,
    onUnknownColumn: 'ignore',
    onCoverageDivergence: 'ignore',
    substrate: {
      lensVersion,
      lightSourceIdentifier: 'seam/seam-path/v0',
      runMode,
      correlationId: r.correlationId,
      provenance: provenanceForRunMode(runMode),
      timestamp: new Date().toISOString(),
      columns: {},
    },
  });
  await client.recordSeamPath(r);
}

/** Record one side of a hop. Never throws; gives up after `timeoutMs`. Injected `rec` is for tests. */
export async function stampHop(h: Hop, timeoutMs = 4000, rec: (h: Hop) => Promise<void> = record): Promise<boolean> {
  if (!h.commandId || (!LENS_URL && rec === record)) return false;
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); });
  try {
    return await Promise.race([rec(h).then(() => true), timeout]);
  } catch (e) {
    console.warn('seam stamp failed (the hop itself is unaffected)', { ...h, err: e instanceof Error ? e.message : String(e) });
    return false;
  } finally {
    clearTimeout(timer);
  }
}
