import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { db, admin } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { getIdToken } from './gcp-auth';
import { getContext } from './context';
import { seedCode, SEED_SCRIPTS } from '../analysis/library';
import { settings } from '../profile/settings';
import approvals from './approved-scripts.json';

export interface SandboxResult {
  ok: boolean;
  result: any;
  durationMs: number;
  logs: string[];
  error?: string;
}

type Origin = { surface: string; turn?: string; agent?: 'rupert-life' | 'rupert-pm' };
const BUSY_WAITS_MS = [500, 1500, 4000];
export const digest = (code: string) => createHash('sha256').update(code).digest('hex');

// The release package is the trust root. A database status or hash cannot authorize new code.
export async function approvedScript(id: string) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw Error('Invalid script ID');
  const doc = await db.collection(COL.sandboxScripts).doc(id).get();
  const seed = SEED_SCRIPTS.find((s) => s.id === id);
  const entry = (approvals as Record<string, { sha256: string; dataSources: Record<string, number> }>)[
    id
  ];
  // A script that ships with the release runs from the release: the database's copy is only refreshed at the next wake.
  const code = seed ? seedCode(seed.id) : doc.get('code');
  if (
    !doc.exists ||
    doc.get('status') !== 'active' ||
    typeof code !== 'string' ||
    (!seed && digest(code) !== entry?.sha256)
  )
    throw Error('Script inactive or missing exact release approval');
  return { code, dataSources: seed?.dataSources ?? entry?.dataSources ?? {} };
}

async function compute(
  code: string,
  inputs: object,
  asked: number,
  mode: 'script' | 'inline',
  origin: Origin,
  scriptId?: string,
): Promise<SandboxResult> {
  if (typeof code !== 'string' || !code.trim() || Buffer.byteLength(code) > 524288)
    throw Error('Invalid Python source size');
  // A longer or fractional time is cut to what the worker allows, not refused.
  const timeoutSec = Math.min(Math.trunc(Number(asked)), 540);
  if (!(timeoutSec >= 1)) throw Error('Invalid Python timeout');
  const base = process.env.SANDBOX_URL;
  if (!base || new URL(base).origin !== base || !base.startsWith('https://'))
    throw Error('Set SANDBOX_URL to the trusted HTTPS worker origin');
  const ctx = getContext();
  const sources = Object.entries(inputs).map(([name, value]) => ({
    name,
    rows: Array.isArray(value) ? value.length : Array.isArray(value?.data) ? value.data.length : 1,
  }));
  const ref = db.collection(COL.sandboxRuns).doc();
  await ref.create({
    code,
    codeHash: digest(code),
    mode,
    scriptId: scriptId ?? null,
    sources,
    agent: origin.agent ?? 'rupert-life',
    surface: origin.surface,
    turn: origin.turn ?? ctx?.correlationId ?? randomUUID(),
    createdAt: admin.firestore.Timestamp.now(),
    status: 'started',
  });
  try {
    const token = await getIdToken(base);
    const signal = AbortSignal.timeout((timeoutSec + 15) * 1000); // for all tries together
    const body = JSON.stringify({ code, inputs, timeoutSec, mode });
    const send = () =>
      fetch(base + '/runInline', {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body,
      });
    let response = await send();
    // A worker takes one job and ends. One that is ending, or none free yet, answers 503 or 429: ask again for a new one.
    for (const wait of BUSY_WAITS_MS) {
      if (response.status !== 503 && response.status !== 429) break;
      await response.body?.cancel();
      await sleep(wait, undefined, { signal });
      response = await send();
    }
    if (!response.ok) throw Error('Compute HTTP ' + response.status);
    const reply = (await response.json()) as SandboxResult;
    if (
      typeof reply.ok !== 'boolean' ||
      !Number.isFinite(reply.durationMs) ||
      !Array.isArray(reply.logs)
    )
      throw Error('Invalid compute response');
    await ref.update({ status: reply.ok ? 'completed' : 'failed', durationMs: reply.durationMs });
    return reply;
  } catch (e) {
    await ref.update({ status: 'failed' });
    throw e;
  }
}

export function runInlinePython(
  code: string,
  inputs: object = {},
  timeoutSec = 60,
  origin: Origin = { surface: 'life.inline' },
) {
  return compute(code, inputs, timeoutSec, 'inline', origin);
}

export async function runScript(
  scriptId: string,
  inputs: object = {},
  timeoutSec = 60,
  origin: Origin = { surface: 'life.script' },
  decisionHash?: string,
) {
  const { code } = await approvedScript(scriptId);
  if (decisionHash !== undefined && digest(code) !== decisionHash) throw Error('Script changed since decision');
  return compute(code, inputs, timeoutSec, 'script', origin, scriptId);
}

export async function registerScript(
  scriptId: string,
  code: string,
  description: string,
  schedule?: string,
) {
  if (!scriptId || !code || !description) throw Error('Script ID, code and description required');
  const status = 'pending_approval';
  await db
    .collection(COL.pendingScripts)
    .doc(scriptId)
    .set({
      scriptId,
      code,
      description,
      schedule: schedule ?? null,
      proposedBy: 'rupert-life-fn',
      status,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  return { ok: true, status, scriptId, reviewUrl: settings.dashboardOrigin + '/?open=signals' };
}

export async function listScripts() {
  const snap = await db.collection(COL.sandboxScripts).get();
  return {
    scripts: snap.docs.map((doc) => ({
      id: doc.id,
      description: doc.get('description') ?? '',
      status: doc.get('status') ?? 'unknown',
      schedule: doc.get('schedule') ?? null,
      lastRun: doc.get('lastRun') ?? null,
    })),
  };
}

export async function proposeDependency(packageName: string, version: string, reason: string) {
  if (!packageName || !reason) throw Error('Package and reason required');
  const docId = packageName.replace(/[/.]/g, '-') + '-' + Math.floor(Date.now() / 1000);
  const status = 'pending_approval';
  await db
    .collection(COL.pendingDependencies)
    .doc(docId)
    .set({
      package: packageName,
      version,
      reason,
      proposedBy: 'rupert-life-fn',
      status,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  return {
    ok: true,
    status,
    docId,
    reviewUrl: settings.dashboardOrigin + '/settings?tab=pending-deps&id=' + docId,
  };
}
