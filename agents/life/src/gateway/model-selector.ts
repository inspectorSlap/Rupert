import { settings as installation } from '../profile/settings';
const MODEL_ALIASES: Record<string, string> = {
  'opus-4.7':   'claude-opus-4-7',
  'opus-5.5':   'claude-opus-5-5',
  'sonnet-4.6': 'claude-sonnet-4-6',
  'sonnet-5.5': 'claude-sonnet-5-5',
  'haiku-5.5':  'claude-haiku-5-5',
};

export function selectModel(model: string, intent: string, effort: string): string {
  if (model !== 'auto') return MODEL_ALIASES[model] ?? model;

  if (intent === installation.reportIntent) return 'claude-opus-5-5';
  if (effort === 'high' || effort === 'xhigh') return 'claude-opus-5-5';
  return 'claude-sonnet-5-5';
}

export function resolveMaxTokens(effort: string): number {
  const map: Record<string, number> = {
    low:    512,
    medium: 1024,
    high:   4096,
    xhigh:  8192,
    report: 16000,
    auto:   2048,
  };
  return map[effort] ?? 2048;
}

export function estimateCost(
  model: string,
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number },
): number {
  const pricing: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
    'claude-opus-4-7':           { input: 15,   output: 75,  cacheRead: 1.5,   cacheWrite: 18.75 },
    'claude-opus-5-5':           { input: 15,   output: 75,  cacheRead: 1.5,   cacheWrite: 18.75 },
    'claude-sonnet-4-6':         { input: 3,    output: 15,  cacheRead: 0.3,   cacheWrite: 3.75  },
    'claude-sonnet-5-5':         { input: 2,    output: 10,  cacheRead: 0.2,   cacheWrite: 2.5   },
    'claude-haiku-5-5':          { input: 0.1,  output: 0.5, cacheRead: 0.01,  cacheWrite: 0.125 },
  };

  const p = pricing[model] ?? pricing['claude-sonnet-5-5'];
  const M = 1_000_000;
  return (
    (tokens.input     * p.input     / M) +
    (tokens.output    * p.output    / M) +
    (tokens.cacheRead * p.cacheRead / M) +
    (tokens.cacheWrite * p.cacheWrite / M)
  );
}
