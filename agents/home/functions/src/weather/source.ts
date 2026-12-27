// The weather source, as the rest of the agent sees it. An adapter (openweather.ts) fills a Forecast; nothing past this
// file knows which service it came from.
import type { Condition, UnavailableReason } from '../contracts/home-data-v1';

export interface Forecast {
  now: { temp: number; condition: Condition };
  /** Instants in epoch milliseconds, ascending. */
  hourly: Array<{ atMs: number; temp: number; condition: Condition }>;
  daily: Array<{ atMs: number; high: number; low: number; condition: Condition }>;
}

export type WeatherSource = () => Promise<Forecast>;

/** Why a source has no answer, in the contract's words. The message never carries a key, a URL or coordinates. */
export class SourceError extends Error {
  constructor(public readonly reason: UnavailableReason, message: string) { super(message); this.name = 'SourceError'; }
}
