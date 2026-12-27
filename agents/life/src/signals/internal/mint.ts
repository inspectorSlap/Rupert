import type { SignalId } from '../registry';
import type { SignalValue, SignalOutputs, Provenance, DailyValue, DailyOutputs } from '../value';

export function mintSignalValue<Id extends SignalId>(signal: Id, key: string, value: SignalOutputs[Id], provenance: Provenance): SignalValue<Id> {
  return Object.freeze({ signal, key, value, provenance }) as unknown as SignalValue<Id>;
}

export function mintDailyValue<Id extends keyof DailyOutputs>(signal: Id, key: string, value: DailyOutputs[Id], provenance: Provenance): DailyValue<Id> {
  return Object.freeze({ signal, key, value, provenance }) as unknown as DailyValue<Id>;
}
