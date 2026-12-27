import { z } from 'zod';

export const AgentStatusSummarySchema = z.object({
  sourceAgent:    z.string().min(1),
  sequenceNumber: z.number().int().nonnegative(),
  periodStart:    z.string().datetime(),
  periodEnd:      z.string().datetime(),
  health:         z.enum(['green', 'yellow', 'red']),
  healthReason:   z.string().optional(),
  autoActionsCount:            z.number().int().nonnegative(),
  pendingItemsCount:           z.number().int().nonnegative(),
  recentEscalationCandidates:  z.number().int().nonnegative(),
  recentQualityFailures:       z.number().int().nonnegative(),
  evalStatus: z.object({
    surfacesInDailyWindow:     z.number().int().nonnegative(),
    mostRecentBaselineDriftPp: z.number(),
    lastEvalRunAt:             z.string().datetime(),
  }).optional(),
  budgetBurnPct: z.number().min(0).max(100),
  generatedAt:   z.string().datetime(),
});

export type AgentStatusSummaryPayloadValidated = z.infer<typeof AgentStatusSummarySchema>;
