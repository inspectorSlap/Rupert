import { admin } from '../firestore/admin';

export type ReconciliationEffect =
  | `task-completed-by-${string}`
  | `task-progress-by-${string}`
  | `scope-changed-by-${string}`
  | 'clarification-provided'
  | 'thread-closed'
  | 'no-rupert-impact';

export type TicketAction = 'close' | 'comment' | 'update-description' | 'no-action';
export type PendingDraftAction = 'cancel' | 'regenerate' | 'no-action';

export interface PendingCondition {
  waitingFor: string;

  branches: Array<{
    whenClientSends: string;
    thenAction:      string;
  }>;

  defaultBranch?: string;

  defaultBranchTriggersAt: admin.firestore.Timestamp;
}

export interface ReconciliationResult {
  effect:             ReconciliationEffect;
  ticketAction:       TicketAction;
  pendingDraftAction: PendingDraftAction;

  reasoning: string;

  confidence: number;

  pendingConditions?: PendingCondition[];

  contextNote?: string;
}

export interface ThreadContextState {
  threadId:           string;
  latestTaskId:       string | null;
  latestTaskStatus:   'open' | 'closed';
  latestTaskTitle:    string | null;
  latestTaskUrl:      string | null;
  pendingConditions:  PendingCondition[] | null;
  lastReconciliation: ReconciliationResult | null;
  lastUpdatedAt:      admin.firestore.Timestamp;
}
