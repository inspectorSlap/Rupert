import { settings } from '../profile/settings';
import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { COL, SUB } from '../firestore/collections';
import { flush } from '../platform/flush-context';
import { approvedScript, runInlinePython, runScript } from '../platform/sandbox-client';
import { fetchDataSources } from './inputs';
import { syncSeedScripts, type AnalysisSchedule } from './library';

export interface AnalysisResult {
  scriptId: string;
  ok: boolean;
  summary: string;
  findings: { text: string; strength: 'strong' | 'moderate' | 'weak'; metric?: string }[];
  ranAt: string;
  error?: string;
}

const RUN_CALL = `\nclass _Ctx:\n    def log(self, msg):\n        print("[LOG]", msg, flush=True)\nresult = run(inputs, _Ctx())\n`;

export async function runAnalysis(scriptId: string, turn?: string): Promise<AnalysisResult> {
  const approved = await approvedScript(scriptId);
  const inputs = await fetchDataSources(approved.dataSources);
  const code = approved.code + RUN_CALL;
  const ranAt = new Date().toISOString();
  let res: AnalysisResult;
  try {
    const r = await runInlinePython(code, inputs, 180, {surface:'life.analysis.'+scriptId, turn});
    const out: any = r.result ?? {};
    res = { scriptId, ok: !!r.ok && !!out, summary: String(out.summary ?? ''), findings: Array.isArray(out.findings) ? out.findings.slice(0, 10) : [], ranAt,
      ...(r.ok ? {} : { error: String(r.error ?? 'sandbox error') + ' ' + (r.logs ?? []).slice(-3).join(' | ') }) };
    if (r.ok) (res as any).detail = out;
  } catch (e: any) {
    res = { scriptId, ok: false, summary: '', findings: [], ranAt, error: String(e?.message ?? e).slice(0, 500) };
  }
  if (!flush.suppress('analysisResults.set', { scriptId, ok: res.ok, summary: res.summary })) {
    const ref = db.collection(COL.analysisResults).doc(scriptId);
    const record = JSON.parse(JSON.stringify(res));   // strip undefined
    await ref.set({ current: record, updatedAt: admin.firestore.Timestamp.now() });
    await ref.collection(SUB.runs).add({ ...record, at: admin.firestore.Timestamp.now() });
  }
  if (!res.ok) logger.warn('analysis run failed', { scriptId, err: res.error });
  return res;
}

/** Chat's run_script. The script's declared signals are always fetched here, and win over anything passed under the same
 *  name: chat used to run one with nothing, and read the empty answer as a result. */
export async function runScriptWithItsData(scriptId: string, inputs: object | undefined, timeoutSec: number, origin: Parameters<typeof runScript>[3]) {
  const data = await fetchDataSources((await approvedScript(scriptId)).dataSources);
  const result = await runScript(scriptId, { ...inputs, ...data }, timeoutSec, origin);
  return { ...result, rowsRead: Object.fromEntries(Object.entries(data).map(([name, rows]) => [name, rows.length])) };
}

export async function runScheduledAnalyses(schedule: AnalysisSchedule): Promise<AnalysisResult[]> {
  await syncSeedScripts().catch(e => logger.warn('analysis: seed sync failed', { err: e?.message }));
  const s = await db.collection(COL.sandboxScripts).where('status', '==', 'active').where('schedule', '==', schedule).get();
  const out: AnalysisResult[] = [];
  for (const d of s.docs) out.push(await runAnalysis(d.id));
  logger.info('analysis: scheduled run', { schedule, ran: out.length, ok: out.filter(r => r.ok).length });
  return out;
}

export async function freshAnalysisResults(maxAgeHours = 36): Promise<AnalysisResult[]> {
  const s = await db.collection(COL.analysisResults).get();
  const cutoff = Date.now() - maxAgeHours * 3600_000;
  return s.docs.map(d => d.get('current') as AnalysisResult).filter(r => r?.ok && Date.parse(r.ranAt) >= cutoff);
}

export function formatAnalysis(results: AnalysisResult[]): string {
  if (!results.length) return '[ANALYSIS — from the analysis library]\n- no fresh results';
  return `[ANALYSIS — library scripts over ${settings.operatorName}'s signal data. Findings marked weak are NOT news; mention a moderate/strong one only when it bears on today.]\n` +
    results.map(r => `- ${r.scriptId}: ${r.summary}${r.findings.length ? '\n' + r.findings.map(f => `    · [${f.strength}] ${f.text}`).join('\n') : ''}`).join('\n');
}
