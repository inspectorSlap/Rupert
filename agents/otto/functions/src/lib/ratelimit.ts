/**
 * Server-enforced rate limit for parent notifications (notifyParents:
 * "max 1/min, burst 3"). Pure + injected clock so it unit-tests deterministically.
 * Emergencies bypass this (the caller checks urgency before calling).
 */
export function withinRateLimit(
  recentMs: number[],
  nowMs: number,
  windowMs = 60_000,
  burst = 3,
): boolean {
  const cutoff = nowMs - windowMs;
  const inWindow = recentMs.filter((t) => t > cutoff).length;
  return inWindow < burst;
}
