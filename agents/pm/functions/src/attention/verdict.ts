import { z } from 'zod';
import { parseJsonFromClaude } from '../utils/parse-json';
import type { NeedleVerdict } from './types';

export const NeedleVerdictSchema = z.object({
  isNeedle:   z.boolean(),
  needleType: z.enum(['important-meeting', 'big-email', 'commitment-dropped', 'buried-request']).optional(),
  category:   z.string().optional(),
  severity:   z.enum(['low', 'medium', 'high']).optional(),
  confidence: z.number().min(0).max(1).default(0.5),
  evidence:   z.string(),
});

export function parseVerdict(content: Array<{ type?: string; text?: string }>): NeedleVerdict {
  const first   = content?.[0];
  const rawText = first && first.type === 'text' && typeof first.text === 'string' ? first.text : '';
  return NeedleVerdictSchema.parse(parseJsonFromClaude(rawText));
}
