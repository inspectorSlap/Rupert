import { zoneAt } from '../platform/here';
import { settings } from '../profile/settings';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'crypto';
import * as logger from 'firebase-functions/logger';
import { db, admin } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { flush } from '../platform/flush-context';

export type AnalysisSchedule = 'wake' | 'weekly' | 'manual';

export interface SeedScript {
  id: string;
  description: string;
  schedule: AnalysisSchedule;

  dataSources: Record<string, number>;
}

export const SEED_SCRIPTS: SeedScript[] = [
  { id: 'personal-baselines-v1', schedule: 'wake', description: `${settings.operatorName}'s personal baselines per metric (median, MAD, p10–p90) over the clean-data window (D7).`,
    dataSources: { sleep: 120, hrv: 120, 'heart-rate': 120, steps: 120, body: 120 } },
  { id: 'load-recovery-lag-v1', schedule: 'wake', description: 'Prior-day load (steps, scale change) vs the next nights\' HRV / deep / REM / sleep score, lags 0–2, FDR-corrected.',
    dataSources: { steps: 120, body: 120, hrv: 120, sleep: 120 } },
  { id: 'trends-v1', schedule: 'wake', description: '30/90-day robust trends (Theil–Sen, Bonferroni-level CI) + 14-day regime change per metric.',
    dataSources: { hrv: 120, 'heart-rate': 120, sleep: 120, steps: 120, body: 120 } },
  { id: 'sleep-regularity-v1', schedule: 'wake', description: 'Bed/wake timing spread, weekend drift, and weekday patterns in sleep score.',
    dataSources: { sleep: 120, hrv: 120 } },
];

export function seedCode(id: string): string {
  return fs.readFileSync(path.join(__dirname, 'library', `${id}.py`), 'utf8')
    .replace('"__CLEAN_START__"', () => JSON.stringify(settings.cleanStart))
    .replace('"__ZONE__"', () => JSON.stringify(zoneAt()));
}
const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

export async function syncSeedScripts(): Promise<string[]> {
  const changed: string[] = [];
  for (const s of SEED_SCRIPTS) {
    const code = seedCode(s.id), codeHash = sha(code);
    const ref = db.collection(COL.sandboxScripts).doc(s.id);
    const cur = await ref.get();
    if (cur.exists && cur.get('codeHash') === codeHash && cur.get('status') === 'active') continue;
    if (flush.suppress('syncSeedScripts', { id: s.id, codeHash })) continue;
    await ref.set({ code, codeHash, description: s.description, schedule: s.schedule, dataSources: s.dataSources,
      status: 'active', source: 'repo', updatedAt: admin.firestore.Timestamp.now() }, { merge: true });
    changed.push(s.id);
  }
  if (changed.length) logger.info('analysis library: seeds synced', { changed });
  return changed;
}
