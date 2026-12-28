import { db, admin } from '../firestore/admin';

import { COL } from '../firestore/collections';
import { localDate } from '../utils/date';
export interface GoalDefinition {
  id?: string;
  type: 'workout' | 'chore' | 'habit';
  title: string;
  frequency: { times: number; per: 'week' | 'month' };
  preferredDays: string[];
  duration: number;
  active: boolean;
  constraints?: {
    skipIfHRVBelow?: number;
    skipIfSleepScoreBelow?: number;
    weatherDependent?: boolean;
  };
  encouragementStyle: 'gentle' | 'data-driven' | 'minimal';
}

export interface GoalEvent {
  goalId: string;
  type: 'completed' | 'skipped' | 'adjusted';
  date: string;
  reason?: string;
  healthContext?: any;
}

export interface ScheduleOverride {
  goalId: string;
  suggestedDay: string;
  reason: string;
  acknowledged: boolean;
}

export async function createGoal(goal: Omit<GoalDefinition, 'id'>): Promise<string> {
  const ref = db.collection(COL.goals).doc();
  await ref.set(goal);
  return ref.id;
}

export async function updateGoal(id: string, updates: Partial<GoalDefinition>): Promise<void> {
  await db.collection(COL.goals).doc(id).set(updates, { merge: true });
}

export async function logGoalEvent(event: GoalEvent): Promise<string> {
  const ref = db.collection(COL.goalEvents).doc();
  await ref.set({
    ...event,
    createdAt: admin.firestore.Timestamp.now(),
  });
  return ref.id;
}

export async function createScheduleOverride(
  override: Omit<ScheduleOverride, 'acknowledged'>
): Promise<string> {
  const ref = db.collection(COL.scheduleOverrides).doc();
  await ref.set({
    ...override,
    acknowledged: false,
    createdAt: admin.firestore.Timestamp.now(),
  });
  return ref.id;
}

export async function acknowledgeOverride(id: string): Promise<void> {
  await db.collection(COL.scheduleOverrides).doc(id).update({ acknowledged: true });
}

export async function getGoalEvents(goalId: string, since: Date): Promise<GoalEvent[]> {
  const sinceStr = localDate(since);
  const snap = await db
    .collection(COL.goalEvents)
    .where('goalId', '==', goalId)
    .where('date', '>=', sinceStr)
    .orderBy('date', 'asc')
    .get();

  return snap.docs.map(d => d.data() as GoalEvent);
}
