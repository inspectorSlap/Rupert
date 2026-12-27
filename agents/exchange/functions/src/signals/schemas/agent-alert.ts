import { z } from 'zod';

export const AgentAlertSchema = z.object({
  sourceAgent: z.string().min(1),
  sequenceNumber: z.number().int().nonnegative(),
  alertCategory: z.enum([
    'urgent_escalation',
    'quality_failure_critical',
    'drift_detected',
    'budget_warning',
    'auto_action_pattern_concern',
    'unhandled_event',
    'other',
  ]),
  severity: z.enum(['high', 'critical']),
  summary: z.string().min(1).max(200),
  detailsUrl: z.string().url().optional(),
  sourceContext: z.object({
    correlationId: z.string().optional(),
    entityId:      z.string().optional(),
    entityType:    z.string().optional(),
  }),
  generatedAt: z.string().datetime(),
  expiresAt:   z.string().datetime().optional(),
});

export type AgentAlertPayloadValidated = z.infer<typeof AgentAlertSchema>;
