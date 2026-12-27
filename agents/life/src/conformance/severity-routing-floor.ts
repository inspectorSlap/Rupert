export type Severity = 'critical' | 'warning' | 'info';
export type Channel  = 'push' | 'brief' | 'log';

export interface RoutingDecision {
  priority: number;
  channel:  Channel | string;
}

export interface FloorResult {
  ok:            boolean;
  severity:      Severity;
  fired:         boolean;
  floorPriority: number;
  floorChannels: Channel[] | null;
  reason:        string;
  clamp:         RoutingDecision;
}

const normSeverity = (s: string | undefined): Severity =>
  s === 'critical' ? 'critical' : s === 'warning' ? 'warning' : 'info';

export function severityRoutingFloor(
  severityRaw: string | undefined,
  fired: boolean,
  d: RoutingDecision,
): FloorResult {
  const severity = normSeverity(severityRaw);
  const prio = Number(d.priority);
  const chan = String(d.channel);

  let floorPriority: number;
  let floorChannels: Channel[] | null;
  let clamp: RoutingDecision;

  if (severity === 'critical') {
    floorPriority = 1; floorChannels = ['push'];
    clamp = { priority: 1, channel: 'push' };
  } else if (severity === 'warning' && fired) {
    floorPriority = 2; floorChannels = ['push'];
    clamp = { priority: Number.isFinite(prio) ? Math.min(prio, 2) : 2, channel: 'push' };
  } else if (severity === 'warning') {
    floorPriority = 3; floorChannels = ['push', 'brief'];
    clamp = { priority: Number.isFinite(prio) ? Math.min(prio, 3) : 3, channel: chan === 'log' ? 'brief' : (chan as Channel) };
  } else {
    return { ok: true, severity, fired, floorPriority: 5, floorChannels: null, reason: 'info: no floor', clamp: { priority: prio, channel: chan } };
  }

  const prioOk = Number.isFinite(prio) && prio <= floorPriority;
  const chanOk = floorChannels === null || floorChannels.includes(chan as Channel);
  const ok = prioOk && chanOk;
  const label = `${severity}${fired ? '/fired' : ''} routed p${d.priority}/${chan}`;
  const floorStr = `p≤${floorPriority}/${floorChannels?.join('|') ?? 'any'}`;
  const reason = ok ? `ok: ${label} within floor ${floorStr}` : `VIOLATION: ${label} below floor ${floorStr}`;

  return { ok, severity, fired, floorPriority, floorChannels, reason, clamp };
}

export interface ItemFloorVerdict {
  verdict: 'pass' | 'violation';
  fired:   boolean;
  results: FloorResult[];
  worst:   FloorResult | null;
}

export function evaluateItemFloor(
  item: { severity?: string; payload?: unknown },
  insights: Array<{ priority?: number; channel?: string }>,
): ItemFloorVerdict {
  const fired = !!((item?.payload as Record<string, unknown> | undefined)?.activeThresholds);
  const results = insights.map(ins =>
    severityRoutingFloor(item?.severity, fired, { priority: Number(ins?.priority), channel: String(ins?.channel) }));
  const violating = results.filter(r => !r.ok);
  return {
    verdict: violating.length ? 'violation' : 'pass',
    fired,
    results,
    worst: violating[0] ?? results[0] ?? null,
  };
}
