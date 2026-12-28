import { db } from '../firestore/admin';
import { getGoalEvents } from './store';
import type { GoalDefinition } from './store';

import { COL } from '../firestore/collections';
import { daysAgo, startOfDay } from '../utils/date';
export interface GoalAdjustmentSuggestion {
  goalId: string;
  goalTitle: string;
  suggestion: string;
  reason: string;
  actionRequired: boolean;
}

export async function evaluateGoals(context: any): Promise<GoalAdjustmentSuggestion[]> {
  const activeGoals: GoalDefinition[] = context?.activeGoals ?? [];
  const suggestions: GoalAdjustmentSuggestion[] = [];

  const hrv: number | null = context?.hrv?.morningBaseline ?? null;
  const sleepScore: number | null = context?.sleep?.sleepScore ?? null;

  for (const goal of activeGoals) {
    if (!goal.constraints) continue;
    const goalId = goal.id ?? goal.title;

    const { skipIfHRVBelow, skipIfSleepScoreBelow } = goal.constraints;

    if (skipIfHRVBelow !== undefined && hrv !== null && hrv < skipIfHRVBelow) {
      suggestions.push({
        goalId,
        goalTitle: goal.title,
        suggestion: `Consider skipping "${goal.title}" today`,
        reason: `HRV (${hrv}) is below threshold (${skipIfHRVBelow}). Recovery may be insufficient.`,
        actionRequired: false,
      });
    }

    if (skipIfSleepScoreBelow !== undefined && sleepScore !== null && sleepScore < skipIfSleepScoreBelow) {
      suggestions.push({
        goalId,
        goalTitle: goal.title,
        suggestion: `Consider skipping "${goal.title}" today`,
        reason: `Sleep score (${sleepScore}) is below threshold (${skipIfSleepScoreBelow}). Rest may be more beneficial.`,
        actionRequired: false,
      });
    }
  }

  return suggestions;
}

export async function checkWeeklyProgress(
  goalId: string
): Promise<{ onTrack: boolean; completedThisWeek: number; targetThisWeek: number }> {
  const since = new Date(startOfDay(daysAgo(7)));

  const events = await getGoalEvents(goalId, since);
  const completedThisWeek = events.filter(e => e.type === 'completed').length;

  const goalSnap = await db.collection(COL.goals).doc(goalId).get();
  const goal = goalSnap.exists ? (goalSnap.data() as GoalDefinition) : null;

  let targetThisWeek = 1;
  if (goal) {
    if (goal.frequency.per === 'week') {
      targetThisWeek = goal.frequency.times;
    } else if (goal.frequency.per === 'month') {

      targetThisWeek = Math.ceil(goal.frequency.times / 4);
    }
  }

  return {
    onTrack: completedThisWeek >= targetThisWeek,
    completedThisWeek,
    targetThisWeek,
  };
}
