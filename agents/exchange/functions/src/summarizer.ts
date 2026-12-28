import { scheduledJob } from './jobs';
import { getFirestore } from 'firebase-admin/firestore';
import { addDays, localDay, startOfDay } from './platform/local-time';
import { TTL_COLLECTIONS } from './retention';
import { ZONE } from './zone';

export const dailySummarizer = scheduledJob(
  'dailySummarizer',
  {
    schedule: '0 2 * * *', // 2:00 AM daily
    timeZone: ZONE,
  },
  async () => {
    const db = getFirestore();

    const today = localDay(new Date(), ZONE), dateKey = addDays(today, -1);
    const from = startOfDay(dateKey, ZONE).toISOString(), until = startOfDay(today, ZONE).toISOString();

    const [commandsSnap, signalsSnap] = await Promise.all([
      db
        .collection('commands')
        .where('createdAt', '>=', from)
        .where('createdAt', '<', until)
        .get(),
      db
        .collection('signals')
        .where('createdAt', '>=', from)
        .where('createdAt', '<', until)
        .get(),
    ]);

    const commands = commandsSnap.docs.map((d) => d.data() as Record<string, unknown>);
    const signals = signalsSnap.docs.map((d) => d.data() as Record<string, unknown>);

    // What the store holds today, so its size is a line in every summary (retention.ts: TTL bounds it; this shows it).
    const stored: Record<string, number> = {};
    for (const c of TTL_COLLECTIONS) stored[c] = (await db.collection(c).count().get()).data().count;

    const summary = {
      date: dateKey,
      totalCommands: commands.length,
      commandsByType: countBy(commands, 'type'),
      commandsByStatus: countBy(commands, 'status'),
      totalSignals: signals.length,
      signalsPassed: signals.filter((s) => s['passed']).length,
      signalsBlocked: signals.filter((s) => !s['passed']).length,
      avgSnrScore: avg(signals.map((s) => Number(s['snrScore'] ?? 0))),
      agentsActive: [...new Set(commands.map((c) => c['agentId']))],
      stored,
      createdAt: new Date().toISOString(),
    };

    await db.collection('summaries').doc(dateKey).set(summary);

    console.log(`[dailySummarizer] ${dateKey}: ${commands.length} commands, ${signals.length} signals; stored ${JSON.stringify(stored)}`);
  },
);

function countBy(items: Record<string, unknown>[], field: string): Record<string, number> {
  const acc: Record<string, number> = {};
  for (const item of items) {
    const val = String(item[field] ?? 'unknown');
    acc[val] = (acc[val] ?? 0) + 1;
  }
  return acc;
}

function avg(nums: number[]): number {
  if (!nums.length) return 0;
  const sum = nums.reduce((a, b) => a + b, 0);
  return Math.round((sum / nums.length) * 1000) / 1000;
}
