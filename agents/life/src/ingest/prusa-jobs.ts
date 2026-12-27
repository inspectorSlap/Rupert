import { Timestamp } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import { db } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { publishSignalOutput } from '../signals/outputs';
import { runDailyRollups } from '../signals/daily';
import { etDateOf } from '../signals/derive/daily';
import { RAW } from '../signals/raw-collections';
export interface PrintJobInput {
  fileName:    string;
  finishedAt:  string;
  durationSecs: number;
  source:      'bridge' | 'connect';
}

function jobDocId(fileName: string, finishedAt: string): string {
  const minuteBucket = Math.floor(new Date(finishedAt).getTime() / 60000);
  const safeName = fileName
    .replace(/\.(bgcode|gcode)$/i, '')
    .replace(/[^a-zA-Z0-9]/g, '_')
    .slice(0, 50);
  return `${minuteBucket}_${safeName}`;
}

export async function upsertPrintJobs(jobs: PrintJobInput[]): Promise<void> {
  if (jobs.length === 0) return;
  const batch = db.batch();
  for (const job of jobs) {
    const ref = db.collection(RAW.printJobs).doc(jobDocId(job.fileName, job.finishedAt));
    batch.set(ref, {
      fileName:     bareName(job.fileName),
      finishedAt:   Timestamp.fromDate(new Date(job.finishedAt)),
      durationSecs: job.durationSecs,
      source:       job.source,
    }, { merge: true });
  }
  await batch.commit();
}

export async function queryPrintCounts(): Promise<{
  todayCount:   number;
  weekCount:    number;
  monthCount:   number;
  lastPrintAt:  string | null;
  recentPrints: { fileName: string; endAt: string; durationSecs: number }[];
}> {
  const now   = Date.now();
  const DAY   = 86400000;
  const WEEK  = 7 * DAY;
  const MONTH = 30 * DAY;

  const snap = await db.collection(RAW.printJobs)
    .where('finishedAt', '>=', Timestamp.fromDate(new Date(now - MONTH)))
    .orderBy('finishedAt', 'desc')
    .get();

  const jobs = snap.docs.map(d => ({
    fileName:     d.data().fileName as string,
    finishedAtMs: (d.data().finishedAt as Timestamp).toMillis(),
    durationSecs: (d.data().durationSecs as number) ?? 0,
  }));

  return {
    todayCount:  jobs.filter(j => etDateOf(j.finishedAtMs) === etDateOf(now)).length,
    weekCount:   jobs.filter(j => now - j.finishedAtMs <= WEEK).length,
    monthCount:  jobs.length,
    lastPrintAt: jobs.length > 0 ? new Date(jobs[0].finishedAtMs).toISOString() : null,
    recentPrints: jobs.filter((j, i) => i < 20 || now - j.finishedAtMs <= WEEK).map(j => ({
      fileName:     j.fileName,
      endAt:        new Date(j.finishedAtMs).toISOString(),
      durationSecs: j.durationSecs,
    })),
  };
}

export interface PrusaSnapshot {
  printerState?: string;
  currentJob?:  { fileName?: string; state?: string; progress?: number; timeElapsed?: number; timeRemaining?: number };
  recentJobs?:  { fileName: string; state: string; finishedAt?: string; durationSecs?: number }[];
}

export async function ingestPrusaSnapshot(s: PrusaSnapshot): Promise<{ completed: number }> {
  const completed = (s.recentJobs ?? []).filter(j => j.state === 'FINISHED' && j.finishedAt);
  await upsertPrintJobs(completed.map(j => ({
    fileName:     j.fileName,
    finishedAt:   j.finishedAt!,
    durationSecs: j.durationSecs ?? 0,
    source:       'bridge' as const,
  })));

  const counts = await queryPrintCounts();
  await db.collection(RAW.environmentReadings).add({
    adapterId:  'prusa',
    timestamp:  new Date(),
    value:      counts.monthCount,
    unit:       'prints',
    label:      'Prusa prints (30d)',
    metadata: {
      ...counts,
      printerState: s.printerState ?? null,
      currentJob:   s.currentJob ?? null,
    },
  });

  await publishSignalOutput('printer', 'current', {
    ...counts, printerState: s.printerState ?? null, currentJob: s.currentJob ?? null,
  }, { from: [RAW.printJobs, `${RAW.environmentReadings}?adapterId=prusa`], sources: ['prusa-bridge'] })
    .catch((err: any) => logger.error('printer signal publish failed', { err: err?.message }));
  return { completed: completed.length };
}

export interface ConnectJob {
  id?:            number;
  state:          string;
  end?:           number | null;
  time_printing?: number | null;
  file?:          { display_name?: string | null; name?: string | null } | null;
}

const bareName = (fileName: string) => fileName.replace(/\.(bgcode|gcode)$/i, '');

export function connectPrintJobs(jobs: ConnectJob[]): PrintJobInput[] {
  return jobs.filter(j => j.state === 'FIN_OK').map((j) => {
    const fileName = j.file?.display_name || j.file?.name;
    if (!fileName || !j.end || !j.time_printing) throw new Error(`Connect job ${j.id ?? '(no id)'} is finished but has no name, end or printing time`);
    return { fileName, finishedAt: new Date(j.end * 1000).toISOString(), durationSecs: j.time_printing, source: 'connect' as const };
  });
}

export function missingPrintJobs(jobs: PrintJobInput[], have: { fileName: string; finishedAtMs: number }[]): PrintJobInput[] {
  return jobs.filter(j => !have.some(h => h.fileName === bareName(j.fileName)
    && Math.abs(h.finishedAtMs - Date.parse(j.finishedAt)) < j.durationSecs * 1000));
}

export async function importConnectPrints(connectJobs: ConnectJob[], write: boolean, now = Date.now()): Promise<{ finished: number; added: PrintJobInput[]; days: Record<string, string> }> {
  const finished = connectPrintJobs(connectJobs);
  const have = (await db.collection(RAW.printJobs).get()).docs
    .map(d => ({ fileName: d.get('fileName') as string, finishedAtMs: (d.get('finishedAt') as Timestamp).toMillis() }));
  const added = missingPrintJobs(finished, have);
  const days: Record<string, string> = {};
  if (!write || !added.length) return { finished: finished.length, added, days };

  await upsertPrintJobs(added);

  const last = (await db.collection(COL.signalOutputs).doc('printer').get()).get('current.value');
  await publishSignalOutput('printer', 'current', {
    ...await queryPrintCounts(), printerState: last?.printerState ?? null, currentJob: last?.currentJob ?? null,
  }, { from: [RAW.printJobs, `${RAW.environmentReadings}?adapterId=prusa`], sources: ['prusa-bridge', 'prusa-connect'] });

  const today = etDateOf(now);
  for (const day of [...new Set(added.map(j => etDateOf(Date.parse(j.finishedAt))))].filter(d => d < today).sort()) {
    days[day] = (await runDailyRollups(day, ['printer'], 'backfill')).printer;
  }
  return { finished: finished.length, added, days };
}

export async function backfillPrintJobsFromReadings(): Promise<{ totalDocs: number; totalJobs: number }> {
  const pageQuery = db.collection(RAW.environmentReadings)
    .where('adapterId', '==', 'prusa')
    .orderBy('timestamp', 'asc')
    .limit(500);

  let totalDocs = 0;
  let totalJobs = 0;
  let lastDoc: FirebaseFirestore.QueryDocumentSnapshot | null = null;

  while (true) {
    const snap: FirebaseFirestore.QuerySnapshot = lastDoc
      ? await pageQuery.startAfter(lastDoc).get()
      : await pageQuery.get();
    if (snap.empty) break;

    const jobs: PrintJobInput[] = [];
    for (const doc of snap.docs) {
      const prints = doc.data()?.metadata?.recentPrints as
        { fileName?: string; endAt?: string; durationSecs?: number }[] | undefined;
      if (!Array.isArray(prints)) continue;
      for (const p of prints) {
        if (!p.fileName || !p.endAt) continue;
        jobs.push({ fileName: p.fileName, finishedAt: p.endAt, durationSecs: p.durationSecs ?? 0, source: 'bridge' });
      }
    }

    await upsertPrintJobs(jobs);
    totalDocs += snap.docs.length;
    totalJobs += jobs.length;
    lastDoc = snap.docs[snap.docs.length - 1];
    if (snap.docs.length < 500) break;
  }
  return { totalDocs, totalJobs };
}
