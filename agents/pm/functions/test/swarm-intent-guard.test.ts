import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { checkSwarmIntent, forcedToolMissing, INTENT_SURFACE_MAP, KNOWN_PM_INTENTS } from '../src/platform/swarm-intent-guard';

describe('checkSwarmIntent', () => {
  it('accepts a known intent with a pm. surface', () => {
    expect(checkSwarmIntent('spam-filter', 'pm.spam-filter-v1')).toEqual({ ok: true });
  });

  it('accepts a known intent with no surface (surface check is optional)', () => {
    expect(checkSwarmIntent('classify')).toEqual({ ok: true });
    expect(checkSwarmIntent('scheduling', undefined)).toEqual({ ok: true });
  });

  it('flags an unknown intent (typo / renamed surface) with a reason', () => {
    const r = checkSwarmIntent('spamfilter', 'pm.spam-filter-v1');
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('unknown-intent');
  });

  it('flags an empty or non-string intent', () => {
    expect(checkSwarmIntent('').ok).toBe(false);
    expect(checkSwarmIntent('   ').ok).toBe(false);
    expect(checkSwarmIntent(undefined).ok).toBe(false);
    expect(checkSwarmIntent(42 as any).ok).toBe(false);
  });

  it('flags a surfaceId that is not a pm. surface (wrong-agent leak)', () => {
    const r = checkSwarmIntent('classify', 'life.classifier-v1');
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('non-pm-surface');
  });

  it('flags a surface the map doesn\'t send that intent to', () => {
    const r = checkSwarmIntent('classify', 'pm.spam-filter-v1');
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('surface-mismatch');
  });

  it('the intent map is exactly what PM sends at its swarmLLM() call sites (no drift either way)', () => {
    const emitted = new Set<string>();
    const surfaces = new Set<string>();
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
      e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []);
    for (const file of walk(join(__dirname, '..', 'src'))) {
      if (file.endsWith(join('platform', 'swarm-llm.ts'))) continue;
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (!/\bswarmLLM\(\{/.test(line)) return;
        const branches = (key: string): string => {
          const rhs = lines.slice(i, i + 15).find(l => new RegExp(`^\\s*${key}:`).test(l))?.replace(new RegExp(`^\\s*${key}:`), '') ?? '';
          return rhs.includes('?') ? rhs.slice(rhs.indexOf('?')) : rhs;
        };
        for (const m of branches('intent').matchAll(/'([a-z-]+)'/g)) emitted.add(m[1]);
        for (const m of branches('surfaceId').matchAll(/'([a-z.0-9-]+)'/g)) surfaces.add(m[1]);
      });
    }
    expect(emitted.size).toBeGreaterThan(15);
    expect([...emitted].filter(i => !KNOWN_PM_INTENTS.has(i))).toEqual([]);
    expect([...KNOWN_PM_INTENTS].filter(i => !emitted.has(i))).toEqual([]);
    expect([...surfaces].sort()).toEqual([...new Set(Object.values(INTENT_SURFACE_MAP))].sort());
  });

  it('the chat intents are known; scheduling decision values are not intents', () => {
    expect(checkSwarmIntent('gchat', 'pm.gchat-chat-v1').ok).toBe(true);
    expect(checkSwarmIntent('pm-dashboard-chat', 'pm.dashboard-chat-v1').ok).toBe(true);
    expect(checkSwarmIntent('propose').ok).toBe(false);
    expect(checkSwarmIntent('hold').ok).toBe(false);
  });
});

describe('forcedToolMissing', () => {
  const toolUse = (name: string) => ({ type: 'tool_use', name, input: {} });
  const forced  = { type: 'tool', name: 'report_spam_classification' };

  it('false when the forced tool DID come back', () => {
    expect(forcedToolMissing(forced, [toolUse('report_spam_classification')])).toBe(false);
  });

  it('TRUE when a forced tool call came back with no tool_use (the leak path)', () => {
    expect(forcedToolMissing(forced, [{ type: 'text', text: 'nope' }])).toBe(true);
    expect(forcedToolMissing(forced, [])).toBe(true);
  });

  it('TRUE when a forced tool call came back with unusable content', () => {
    expect(forcedToolMissing(forced, null)).toBe(true);
    expect(forcedToolMissing(forced, 'not-an-array')).toBe(true);
  });

  it('TRUE when the tool_use has a different name than forced', () => {
    expect(forcedToolMissing(forced, [toolUse('some_other_tool')])).toBe(true);
  });

  it('false for a NON-forced dispatch (nothing to check)', () => {
    expect(forcedToolMissing(undefined, [])).toBe(false);
    expect(forcedToolMissing({ type: 'auto' }, [])).toBe(false);
    expect(forcedToolMissing({ type: 'any' }, [])).toBe(false);
  });
});
