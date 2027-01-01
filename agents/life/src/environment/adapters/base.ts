import type { SignalId } from '../../signals/registry';

export interface NormalizedReading {
  adapterId: string;
  timestamp: Date;
  value: number;
  unit: string;
  label: string;
  metadata?: Record<string, unknown>;
}

export interface AdapterThreshold {
  metric: string;
  operator: '>' | '>=' | '<' | '<=';
  value: number;
}

export interface DataAdapter {
  /** False when this installation has said it doesn't use the service, with the key `none`. A key that is missing is still an error. */
  inUse?(): boolean;
  id: string;

  readonly signal: SignalId;
  name: string;
  pollIntervalMinutes: number;
  /** Accounts whose key the service turned away in the last fetch, though the fetch itself worked. */
  refused?: string[];
  priorityThreshold?: AdapterThreshold;
  fetch(): Promise<any[]>;
  normalize(raw: any[]): NormalizedReading[] | Promise<NormalizedReading[]>;
}
