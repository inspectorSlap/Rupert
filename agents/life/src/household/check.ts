import { settings as installation } from '../profile/settings';
import * as logger from 'firebase-functions/logger';
import { deliver } from '../comms/deliver';
import { CODE } from '../comms/made-by';
import { etDate } from '../brain/freshness';
import { SignalReader } from '../signals/reader';
import { refreshHouseholdToday } from '../signals/household';
import type { HouseholdChange, ChildItem } from './child-day';
import type { SignalOutputs } from '../signals/value';

const etClock24 = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: installation.static.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);

export function checkReason(day: SignalOutputs['household'] | null, nowHHmm: string): { check: boolean; reason: string; ahead: ChildItem[] } {
  if (!day) return { check: false, reason: 'no read of today yet', ahead: [] };
  if (!day.wakeReadAt) return { check: false, reason: 'the morning card has not read today yet', ahead: [] };
  const ahead = day.child.items.filter(i => i.movable && i.start && i.start > nowHHmm);
  if (!ahead.length) return { check: false, reason: 'no class the kiosk can move is still ahead today', ahead };
  return { check: true, reason: `${ahead.map(i => i.label).join(', ')} still ahead`, ahead };
}

export function householdPushes(date: string, changes: HouseholdChange[]): { cardKey: string; title: string; body: string }[] {
  return changes.filter(c => c.by === 'otto').map(c => ({ cardKey: `household-${date}-${c.itemId}`, title: `${installation.childName}'s day changed`, body: c.text }));
}

export async function runHouseholdCheck(now = new Date()): Promise<{ checked: boolean; reason: string; pushed: number }> {
  const today = etDate(now.toISOString());
  const day = (await SignalReader.day('household', today))?.value ?? null;
  const gate = checkReason(day, etClock24(now));
  if (!gate.check) return { checked: false, reason: gate.reason, pushed: 0 };
  const read = await refreshHouseholdToday(today, now);
  if (read.error) return { checked: true, reason: `could not read Otto: ${read.error}`, pushed: 0 };
  const pushes = householdPushes(today, read.newChanges);
  for (const p of pushes) await deliver({ madeBy: CODE, source: 'household', cardKey: p.cardKey, title: p.title, body: p.body });
  if (read.newChanges.length) logger.info(`household: ${installation.childName}\'s day changed`, { today, changes: read.newChanges });
  return { checked: true, reason: gate.reason, pushed: pushes.length };
}
