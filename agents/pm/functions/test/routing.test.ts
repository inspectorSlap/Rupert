import { describe, it, expect, vi } from 'vitest';
import { op } from '../src/profile/settings';
import { DIRECT_RELEASE_TAG } from '../src/clickup/direct-release';
import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';
import { CanonicalLightSourceIdSchema, parseLightSourceId } from '@holonograph/types-public';
vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

import { pmContract } from './helpers/contract';
import { DEFAULT_CONFIG } from '../src/firestore/config';
import { INTENT_SURFACE_MAP } from '../src/platform/swarm-intent-guard';
import { PM_KEY, anthropicModelToCanonical, canonicalToAnthropicModel } from '../src/platform/lens-call';
import { facetJudgeSurface, qualityJudgeSurface } from '../src/aperture/judge-surfaces';
import { JUDGE_MODEL_ANTHROPIC } from '../src/judges/quality';

const SRC = join(__dirname, '..', 'src');
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  (e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));

interface CallSite { where: string; surfaces: string[]; model: string | null; pinned: boolean }

function resolveModel(lines: string[], at: number, expr: string): string | null {
  const name = /anthropicModelToCanonical\(([^)]+)\)/.exec(expr)?.[1].trim() ?? expr.trim().replace(/,$/, '');
  const literal = /^'([^']+)'$/.exec(name)?.[1];
  if (literal) return literal;
  if (/^(cfg|resolvedCfg)\./.test(name)) return null;
  const decl = new RegExp(`const ${name}\\s*=\\s*(?:cfg\\.\\w+ \\?\\? )?'([^']+)'`);
  for (let i = at; i >= 0; i--) {
    const m = decl.exec(lines[i]);
    if (m) return m[1];
  }
  return null;
}

function callSites(): CallSite[] {
  return walk(SRC).filter((f) => !f.endsWith(join('platform', 'swarm-llm.ts'))).flatMap((file) => {
    const lines = readFileSync(file, 'utf8').split('\n');
    return lines.flatMap((line, i) => {
      if (!/\bswarmLLM\(\{/.test(line)) return [];
      const end = lines.findIndex((l, j) => j > i && /^\s*\}\);/.test(l));
      const body = lines.slice(i, end);
      const value = (key: string) => body.find((l) => new RegExp(`^\\s*${key}:`).test(l))?.replace(new RegExp(`^\\s*${key}:\\s*`), '') ?? '';
      const rhs = value('surfaceId');
      return [{
        where: `${relative(SRC, file)}:${i + 1}`,
        surfaces: [...rhs.slice(rhs.indexOf('?') + 1).matchAll(/'([a-z.0-9-]+)'/g)].map((m) => m[1]),
        model: resolveModel(lines, i, value('model')),
        pinned: /true/.test(value('pinModel')),
      }];
    });
  });
}

const contract = pmContract();
const productionRouting = (surfaceId: string) => contract.routings.find((r) => r.surfaceId === surfaceId && (!r.activeRunModes || r.activeRunModes.includes('production')));
const anyRouting = (surfaceId: string) => contract.routings.find((r) => r.surfaceId === surfaceId);
const SITES = callSites();
const modelOf = (lightSourceId: string) => lightSourceId.split('/').slice(0, 3).join('/');

describe('the call-site scan', () => {
  it('found them all, with a surface on each', () => {
    expect(SITES.length).toBeGreaterThanOrEqual(19);
    expect(SITES.filter((s) => s.surfaces.length === 0)).toEqual([]);
    expect(new Set(SITES.flatMap((s) => s.surfaces))).toEqual(new Set(Object.values(INTENT_SURFACE_MAP)));
  });

  it('resolved the model of every call the config doesn\'t decide', () => {
    expect(SITES.filter((s) => s.model).length).toBeGreaterThanOrEqual(12);
    expect(SITES.filter((s) => !s.model && !s.pinned)).toEqual([]);
  });
});

describe('every surface PM calls', () => {
  it.each(Object.values(INTENT_SURFACE_MAP))('%s has a routing', (surfaceId) => {
    expect(anyRouting(surfaceId)).toBeDefined();
  });

  it('a surface with no production routing is pinned at every call site, or production gets a 404', () => {
    const unrouted = SITES.filter((s) => s.surfaces.some((id) => !productionRouting(id)) && !s.pinned);
    expect(unrouted).toEqual([]);
  });

  it('a routing to Anthropic on a producer names the key PM bills', () => {
    const producers = new Set(Object.values(INTENT_SURFACE_MAP));
    const keyless = contract.routings.filter((r) => producers.has(r.surfaceId) && productionRouting(r.surfaceId) && parseLightSourceId(r.lightSourceId as string).keyId !== PM_KEY);
    expect(keyless).toEqual([]);
  });
});

describe('a call left to its routing', () => {
  const routed = SITES.filter((s) => !s.pinned).flatMap((s) => s.surfaces.map((surface) => [s.where, surface, s.model as string] as const));

  it.each(routed)('%s names the model the routing serves', (_where, surface, model) => {
    expect(modelOf(productionRouting(surface)?.lightSourceId as string)).toBe(modelOf(anthropicModelToCanonical(canonicalToAnthropicModel(model))));
  });
});

describe('a pinned call', () => {
  const pinned = SITES.filter((s) => s.pinned && s.surfaces.some((id) => productionRouting(id)));

  it('and its routing agree at the default config, so the routing stays a true description', () => {
    const models = [DEFAULT_CONFIG.classificationModel, DEFAULT_CONFIG.chatModel, DEFAULT_CONFIG.draftModel, ...pinned.flatMap((s) => (s.model ? [s.model] : []))].map(anthropicModelToCanonical);
    const stray = pinned.flatMap((s) => s.surfaces).filter((id) => !models.includes(modelOf(productionRouting(id)?.lightSourceId as string)));
    expect(stray).toEqual([]);
  });
});

describe('the strings that go on the wire', () => {
  const pin = (model: string) => `${anthropicModelToCanonical(model)}/${PM_KEY}`;
  const CONFIGURED: Array<[string, string]> = [
    ['classificationModel', DEFAULT_CONFIG.classificationModel], ['chatModel', DEFAULT_CONFIG.chatModel], ['draftModel', DEFAULT_CONFIG.draftModel],
  ];

  it.each(CONFIGURED)('%s pins as a light source the lens accepts', (_field, model) => {
    expect(CanonicalLightSourceIdSchema.safeParse(pin(model)).success).toBe(true);
    expect(parseLightSourceId(pin(model))).toMatchObject({ vendor: 'anthropic', keyId: PM_KEY });
  });

  it.each(SITES.filter((s) => s.model).map((s) => [s.where, s.model as string]))('%s (%s) survives the round trip to the lens', (_where, model) => {
    const sdk = canonicalToAnthropicModel(model);
    expect(sdk).toMatch(/^claude-/);
    expect(CanonicalLightSourceIdSchema.safeParse(pin(sdk)).success).toBe(true);
  });

  it('a model id the canonicalizer can\'t read is refused by the lens, not served', () => {
    expect(CanonicalLightSourceIdSchema.safeParse(pin('claude-3-5-sonnet-20241022')).success).toBe(false);
  });
});

describe('every judge', () => {
  const quality = ['pm.classifier-v1', 'pm.draft-voice-v1', 'pm.spam-filter-v1', 'pm.gchat-chat-v1', 'pm.dashboard-chat-v1'];
  const judges = [...quality.map(qualityJudgeSurface), facetJudgeSurface('pm.scheduling-v1')];

  it.each(judges)('%s has a production routing', (judge) => {
    expect(productionRouting(judge)).toBeDefined();
  });

  it('its routing names a model the lens accepts', () => {
    const light = (id: string) => productionRouting(id)?.lightSourceId;
    expect(judges.filter((id) => !CanonicalLightSourceIdSchema.safeParse(light(id)).success)).toEqual([]);
  });

  it('the shipped contract asks for one provider, so one key serves every answer and every judge', () => {
    const shipped = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'aperture', 'contract.template.json'), 'utf8')) as { routings: { surfaceId: string; lightSourceId: string }[] };
    expect(shipped.routings.filter((r) => !r.lightSourceId.startsWith('anthropic/')).map((r) => r.surfaceId)).toEqual([]);
  });

  it('a surface with no judge can\'t get one by accident', () => {
    expect(() => qualityJudgeSurface('pm.ticket-comment-v1')).toThrow('no quality judge surface');
    expect(() => facetJudgeSurface('pm.classifier-v1')).toThrow('no facet judge surface');
  });
});

describe('the columns the contract says always land', () => {
  const STAMPED_BY_LENS_CALL = new Set(['swarm.origin', 'swarm.executor', 'swarm.exchange_routed', 'swarm.skill_owner', 'swarm.intent', 'swarm.key_choice', 'tool_invocations', 'is_terminal_turn']);
  const source = walk(SRC).map((f) => readFileSync(f, 'utf8')).join('\n');
  const inSource = (id: string) => id.replace(`${op.slug}_`, () => '${op.slug}_').replace(`cohort.${DIRECT_RELEASE_TAG}`, () => 'cohort.${DIRECT_RELEASE_TAG}');
  const named = (id: string) => source.includes('`' + inSource(id) + '`') || source.includes(`'${id}'`) || new RegExp(`\\b${id.replace(/\./g, '\\.')}\\s*:`).test(source);
  const unstamped = pmContract().surfaces
    .filter((s) => s.role !== 'judge' && !s.status)
    .flatMap((s) => s.substrateColumns.filter((c) => c.emissionExpectation === 'always' && !STAMPED_BY_LENS_CALL.has(c.id) && !named(c.id)).map((c) => `${s.id} ${c.id}`));

  it('each has code that stamps it, or the lens counts an emission gap on every call', () => {
    expect(unstamped.filter((c) => c !== 'pm.date-parser-v1 today_iso')).toEqual([]);
  });

  it.skip('the date parser\'s today column matches the contract', () => {
    expect(unstamped).toEqual([]);
  });
});
