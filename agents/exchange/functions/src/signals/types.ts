/**
 * Cross-swarm signal type interfaces (Stage 1.5).
 *
 * These describe the full logical signal — including type discriminator — as stored in
 * Life's Firestore collections (`agent_alerts/{id}`, `agent_status/{agentId}/snapshots/{id}`).
 *
 * The corresponding CommandPayload interfaces in ../types.ts describe what PM sends
 * through the Exchange Command envelope (same fields, no type discriminator needed there
 * since the CommandType serves that role).
 *
 * Routing: both signal types are dispatched to 'rupert-life' by the coordinator.
 * Life's signal handler (swarm/signal.ts) persists them via the accumulator.
 */

// ── Agent Alert ───────────────────────────────────────────────────────────────

export type AlertCategory =
  | 'urgent_escalation'
  | 'quality_failure_critical'
  | 'drift_detected'
  | 'budget_warning'
  | 'auto_action_pattern_concern'
  | 'unhandled_event'   // raised by the exchange itself (alerts.ts)
  | 'other';

export interface AgentAlertSignal {
  type:           'AGENT_ALERT';
  sourceAgent:    string;         // 'rupert_pm' | 'rupert_home' | etc.
  sequenceNumber: number;         // per-source monotonic; Life gap-detects on this
  alertCategory:  AlertCategory;
  severity:       'high' | 'critical';
  summary:        string;         // human-readable, ≤200 chars
  detailsUrl?:    string;         // deep-link to source agent's dashboard
  sourceContext: {
    correlationId?: string;
    entityId?:      string;
    entityType?:    string;
  };
  generatedAt:    string;         // ISO timestamp
  expiresAt?:     string;         // ISO timestamp; auto-dismiss if unacknowledged
}

// ── Agent Status Summary ──────────────────────────────────────────────────────

export interface AgentStatusSummarySignal {
  type:                        'AGENT_STATUS_SUMMARY';
  sourceAgent:                 string;
  sequenceNumber:              number;
  periodStart:                 string;   // ISO timestamp — start of trailing window
  periodEnd:                   string;   // ISO timestamp — end of trailing window
  health:                      'green' | 'yellow' | 'red';
  healthReason?:               string;   // required when health is yellow or red
  autoActionsCount:            number;
  pendingItemsCount:           number;
  recentEscalationCandidates:  number;
  recentQualityFailures:       number;
  evalStatus?: {
    surfacesInDailyWindow:     number;
    mostRecentBaselineDriftPp: number;   // percentage-point drift from baseline
    lastEvalRunAt:             string;   // ISO timestamp
  };
  budgetBurnPct:               number;   // 0–100: % of monthly budget consumed
  generatedAt:                 string;   // ISO timestamp
}

// ── Union ─────────────────────────────────────────────────────────────────────

export type CrossSwarmSignal = AgentAlertSignal | AgentStatusSummarySignal;
