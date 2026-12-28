import { admin } from '../firestore/admin';

export type DigestActionType =
  | 'ticket-closed'
  | 'attention-settled'
  | 'ticket-commented'
  | 'ticket-description-updated'
  | 'draft-cancelled'
  | 'draft-regenerated'
  | 'pending-condition-set'
  | 'pending-condition-default-triggered';

export type DigestStatus = 'unread' | 'viewed' | 'acknowledged';

export interface DigestAction {
  actionId:       string;
  timestamp:      admin.firestore.Timestamp;
  type:           DigestActionType;
  correlationId:  string;
  ticketId?:      string;
  ticketLink?:    string;
  threadId?:      string;
  threadSubject?: string;
  summary:        string;
  reasoning?:     string;
  reversibleVia?: string;
  brandId?:       string;
  importanceScore?: number;
}

export interface DailyDigest {
  digestId:        string;
  date:            string;
  createdAt:       admin.firestore.Timestamp;
  lastUpdatedAt:   admin.firestore.Timestamp;
  status:          DigestStatus;

  actions: DigestAction[];

  escalation: {
    acknowledgedAt?:           admin.firestore.Timestamp;
  };
}
