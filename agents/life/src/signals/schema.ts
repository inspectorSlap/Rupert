import { RoutableItem } from '../comms/router';
import { admin } from '../firestore/admin';

export type SignalEventKey =
  | 'wake_detected'
  | 'health_synced';

export type SignalTriggerType = 'timer' | 'event';

export interface Signal {
  id?: string;
  name: string;
  description: string;
  status: 'active' | 'paused' | 'archived';

  triggerType?:         SignalTriggerType;
  intervalMinutes:      number;
  eventTriggers?:       SignalEventKey[];

  dataSources: string[];
  prompt: string;

  alertConditions?: { channel: 'push' | 'brief' | 'log'; description: string }[];
  scriptIds?: string[];

  lastRanAt?: admin.firestore.Timestamp | null;
  createdAt?: admin.firestore.Timestamp;
  updatedAt?: admin.firestore.Timestamp;
}

export interface SignalOutput {
  triggered: boolean;
  summary: string;
  immediate?: RoutableItem[];
  brief?: { message: string; category: string; reasoning: string }[];
}

export interface BrainInsight {
  title: string;
  message: string;
  priority: number;
  category: 'health' | 'environment' | 'goals' | 'general' | 'schedule';
  channel: 'push' | 'brief' | 'log';
  reasoning: string;
}
