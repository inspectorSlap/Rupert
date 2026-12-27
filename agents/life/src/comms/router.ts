import * as logger from 'firebase-functions/logger';
import { randomUUID } from 'crypto';
import { sendOperatorPush } from './push';
import { logNotification } from '../firestore/db';

export interface DeliverySource {
  trigger:      string;
  signalIds:    string[];
  queueItemIds: string[];
}

export interface RoutableItem {
  message: string;
  channel: 'sms' | 'push' | 'log';
  priority: 'URGENT' | 'HIGH' | 'MEDIUM' | 'LOW';
  reasoning?: string;
  source?: DeliverySource;
}

export async function routeMessage(item: RoutableItem): Promise<void> {
  const trigger = item.reasoning ?? 'brain_tick';
  const trace = {
    deliveryTraceId:    randomUUID(),
    sourceTrigger:      item.source?.trigger,
    sourceSignalIds:    item.source?.signalIds,
    sourceQueueItemIds: item.source?.queueItemIds,
  };

  switch (item.priority) {
    case 'URGENT':
      await sendOperatorPush('Rupert — Urgent', item.message, 'home');
      await logNotification({ channel: 'push', content: item.message, trigger, ...trace });
      break;

    case 'HIGH':
    case 'MEDIUM':
      await sendOperatorPush('Rupert', item.message, 'home');
      await logNotification({ channel: 'push', content: item.message, trigger, ...trace });
      break;

    case 'LOW':
    default:
      logger.info('router: LOW priority item', { message: item.message, reasoning: item.reasoning });
      await logNotification({ channel: 'log', content: item.message, trigger, ...trace });
      break;
  }
}

export async function routeAll(items: RoutableItem[]): Promise<void> {
  await Promise.allSettled(items.map(i => routeMessage(i)));
}
