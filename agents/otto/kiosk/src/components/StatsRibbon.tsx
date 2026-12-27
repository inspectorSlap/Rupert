import { fmt12 } from '../lib/phases';

/**
 * The gamification sliver — a thin progress strip under the hero. Tells the reward-economy
 * story at a glance. `doneToday`/`totalToday` (claimable goals) and `tokens`
 * are REAL (from dayState); streak + the token→bedtime payoff are PLACEHOLDER until the
 * economy is wired (earning rules + streak tracking) — the pipe exists, the rules don't yet.
 */
export function StatsRibbon({ bedtime, doneToday = 0, totalToday = 0, tokens = 0 }: {
  bedtime: string;
  doneToday?: number;
  totalToday?: number;
  tokens?: number;
}) {
  return (
    <div className="stats" role="status">
      <div className="stat done">
        <span className="stat-k">✓ DONE TODAY</span>
        <span className="stat-v">{doneToday} of {totalToday}</span>
      </div>
      <div className="stat tokens">
        <span className="stat-k">⭐ TOKENS TODAY</span>
        <span className="stat-v">{tokens}</span>
        <span className="stat-sub">earns later bedtime</span>
      </div>
      <div className="stat streak">
        <span className="stat-k">🔥 STREAK</span>
        <span className="stat-v">4 days</span>
      </div>
      <div className="stat bed">
        <span className="stat-k">🌙 BEDTIME</span>
        <span className="stat-v">{fmt12(bedtime)}</span>
      </div>
    </div>
  );
}
