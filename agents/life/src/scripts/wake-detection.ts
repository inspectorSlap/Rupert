import { ScriptDoc } from './types';
import { WAKE_DEFAULTS } from '../signals/wake-sources/source';

export const WAKE_DETECTION_SCRIPT_TEMPLATE: Omit<ScriptDoc, 'id' | 'ownerId' | 'createdAt' | 'lastRunAt' | 'lastResult'> = {
  name:            'Wake Detection',
  description:     'How Rupert decides you are up. By default: after 2h asleep, reset to zero; 10 steps on the phone (never the ring) fires the brief.',
  ownerType:       'signal',
  functionName:    'wake-detection',
  dataInputs:      ['sleep', 'steps'],
  thresholds:      [],
  cooldownMinutes: 0,
  enabled:         false,
  currentState:    {},
  config: { ...WAKE_DEFAULTS },
};
