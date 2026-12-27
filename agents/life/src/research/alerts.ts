import { settings as installation } from '../profile/settings';
import * as logger from 'firebase-functions/logger';
import { writeQueueItem } from '../brain/queue';

export const VALUE_KEYS = {
  'solar.<rule>.firingMin': 'minutes the rule was firing DURING the sleep window',
  'solar.<rule>.dayFiringMin': `minutes the rule was firing in the DAY BEFORE the sleep (previous wake to sleep start). An alert that fired then belongs to this night (${installation.operatorName}): say it fired before sleep. Null = day unknown`,
  'solarForecast.peakKp24h': 'the highest Kp forecast for the 24 h after bedtime (a storm on the way, not an observation)',
} as const;

export async function fireResearchAlert(
  program: any,
  condition: any,
  values: Record<string, number | null>
): Promise<void> {
  let message: string = condition.message ?? '';

  const kpKey = Object.keys(values).find(k => k.includes('noaa-kp'));
  const kp = kpKey ? values[kpKey] : null;
  if (kp !== null && kp !== undefined) message = message.replace('{kp}', String(kp));

  const rKeys = Object.keys(values).filter(k => k.startsWith('env.'));
  const rVal = rKeys.length > 0 ? values[rKeys[0]] : null;
  if (rVal !== null && rVal !== undefined) message = message.replace('{r}', rVal.toFixed(3));

  const delta = values['hrv.delta'] ?? null;
  if (delta !== null && delta !== undefined) message = message.replace('{delta}', String(delta));

  await writeQueueItem({
    source:   { type: 'hypothesis_result', id: String(program.id ?? program.title), runId: String(condition.id) },
    category: 'environment',
    severity: 'info',
    summary:  message,
    payload:  { programId: program.id ?? program.title, conditionId: condition.id, values, valueKeys: VALUE_KEYS, event: 'research_finding' },
  });

  logger.info('fireResearchAlert: research finding queued (signal treatment)', {
    programId: program.id ?? program.title, conditionId: condition.id, message,
  });
}
