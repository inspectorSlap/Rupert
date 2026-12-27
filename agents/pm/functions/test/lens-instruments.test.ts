import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as types from '@holonograph/types-public';

const fs = vi.hoisted(() => ({ current: null as any }));
vi.mock('../src/firestore/admin', () => ({
  get db() { return fs.current.db; },
  get admin() { return fs.current.admin; },
}));

import { fakeFirestore } from './helpers/fake-firestore';
import { pmContract } from './helpers/contract';
import { canonPromptHash, promptDefiningBody } from '../src/aperture/canon-hash';
import { noThinkingFor } from '../src/aperture/no-thinking';
import { provenanceForRunMode } from '../src/aperture/provenance';
import { keepEnds } from '../src/aperture/judge-text';
import { LENS_RAW_REQUESTS, RAW_REQUEST_SURFACES, storeRawRequest } from '../src/lens/raw-requests';
import { formatGroundingFacts } from '../src/judges/quality';
import { pendingTag, verdictTags } from '../src/judges/job';

describe('canon-v1 prompt hash', () => {
  it('matches Holonograph\'s golden vectors', () => {
    const hello = { messages: [{ role: 'user', content: [{ kind: 'text', text: 'hello' }] }] };
    expect(canonPromptHash(hello, types)).toEqual({ hash: 'fa39eb04dbf1ec9733670978d6b992a9a6c593712be9691111220fbc190bfeac', algo: 'canon-v1/sha256' });
    const shuffled = { messages: hello.messages, maxOutputTokens: 10, temperature: 0.5 };
    expect(canonPromptHash(shuffled, types).hash).toBe('6e3cd62477bf873e210f4c98c93cdce386b532c235f3bbeb0a43e6f5e5565dd3');
  });

  it('hashes only what defines the prompt, never the envelope', () => {
    expect(Object.keys(promptDefiningBody({ system: 's', user: 'u', tools: [{ name: 't' }], tool_choice: { type: 'auto' }, maxTokens: 100 })).sort())
      .toEqual(['maxOutputTokens', 'messages', 'system', 'toolChoice', 'tools']);
  });

  it('tells apart prompts that differ only in tools', () => {
    const hash = (tools?: unknown[]) => canonPromptHash(promptDefiningBody({ system: 's', user: 'u', tools }), types).hash;
    expect(hash()).not.toBe(hash([{ name: 'x' }]));
  });
});

describe('noThinkingFor: the option each model takes', () => {
  it('Sonnet 5.5 takes between_tools; disabled is a 400 (the draft outage)', () => {
    expect(noThinkingFor('claude-sonnet-5-5')).toEqual({ thinking: { type: 'between_tools' } });
  });
  it('Sonnet 5 and Haiku 5.5, PM\'s other two models, take disabled', () => {
    expect(noThinkingFor('claude-sonnet-5')).toEqual({ thinking: { type: 'disabled' } });
    expect(noThinkingFor('claude-haiku-5-5')).toEqual({ thinking: { type: 'disabled' } });
  });
  it('Opus 5.5 and Claude 4 take none', () => {
    expect(noThinkingFor('claude-opus-5-5')).toEqual({});
    expect(noThinkingFor('claude-haiku-4-5')).toEqual({});
  });
});

describe('provenance', () => {
  it('production is the production-state value: #77 inverted this and hid every surface', () => {
    expect(provenanceForRunMode('production')).toBe('scheduled_production_eval');
  });
  it('nothing else is, and each is a value the lens accepts', () => {
    for (const mode of ['eval', 'test', 'local_dev', 'replay', 'something-new']) {
      expect(provenanceForRunMode(mode)).not.toBe('scheduled_production_eval');
      expect(types.ProvenanceSchema.safeParse(provenanceForRunMode(mode)).success).toBe(true);
    }
  });
});

describe('the tag prefixes', () => {
  it('are the lens\'s own: a drifted prefix means a verdict that never links', () => {
    expect(types.judgePendingDimensionId(pendingTag('dim'))).toBe('dim');
    const [, linked] = verdictTags({ subjectEventId: 'e', dimensionIds: ['dim'] });
    expect(types.judgeLinkedVerdictDimensionId(linked)).toBe('dim');
  });
});

describe('keepEnds', () => {
  it('leaves short text alone', () => expect(keepEnds('abc', 10, 4)).toBe('abc'));
  it('keeps the start and the end of long text, and marks the gap', () => {
    const out = keepEnds(`FIRST-${'x'.repeat(50_000)}-LATEST MESSAGE`, 24_000, 4_000);
    expect(out.startsWith('FIRST-')).toBe(true);
    expect(out.endsWith('-LATEST MESSAGE')).toBe(true);
    expect(out).toMatch(/chars of the middle omitted/);
    expect(out.length).toBeLessThan(24_200);
  });
});

describe('grounding facts', () => {
  it('carries grounding.* and cohort.* to the judge, and nothing else', () => {
    const facts = formatGroundingFacts({ 'grounding.slot': 'tue', 'cohort.direct': 'true', other: 'x' });
    expect(facts).toContain('slot: tue');
    expect(facts).toContain('direct: true');
    expect(facts).not.toContain('other');
  });
  it('adds nothing when there are none', () => {
    expect(formatGroundingFacts({ other: 'x' })).toBe('');
    expect(formatGroundingFacts(undefined)).toBe('');
  });
});

describe('surface ids', () => {
  const PRODUCER = /^pm\.[a-z0-9-]+-v\d+$/;
  const JUDGE = /^pm\.([a-z0-9-]+)\.[a-z0-9-]+-v\d+$/;

  it('a producer has one dot, a judge two, and "judge" is in neither', () => {
    for (const s of pmContract().surfaces) {
      expect(s.id).toMatch(s.role === 'judge' ? JUDGE : PRODUCER);
      expect(s.id).not.toContain('judg');
    }
  });

  it('a judge belongs to one surface, its own', () => {
    for (const s of pmContract().surfaces) {
      for (const d of s.dimensions) {
        if (d.judgeSurfaceId) expect(d.judgeSurfaceId.startsWith(`${s.id.replace(/-v\d+$/, '')}.`)).toBe(true);
      }
    }
  });
});

describe('the raw-request store', () => {
  beforeEach(() => { fs.current = fakeFirestore(); });
  const rec = { surfaceId: 'pm.classifier-v1', correlationId: 'gmail/1', system: 's'.repeat(9000), user: 'u'.repeat(30_000), occurredAt: 'now' };

  it('keeps a judged surface\'s request, to the widest judge window, under a safe id', async () => {
    await storeRawRequest(rec);
    const doc = fs.current.doc(LENS_RAW_REQUESTS, 'gmail_1');
    expect(doc.system).toHaveLength(8000);
    expect(doc.user).toHaveLength(24_000);
  });

  it('stores nothing for a surface that isn\'t opted in', async () => {
    await storeRawRequest({ ...rec, surfaceId: 'pm.ticket-comment-v1' });
    expect(fs.current.ids(LENS_RAW_REQUESTS)).toEqual([]);
  });

  it('holds every judged chat, draft, triage and classify surface', () => {
    expect([...RAW_REQUEST_SURFACES].sort()).toEqual(['pm.classifier-v1', 'pm.dashboard-chat-v1', 'pm.draft-voice-v1', 'pm.gchat-chat-v1', 'pm.spam-filter-v1']);
  });

  it.skip('holds every judged surface', () => {
    const judged = pmContract().surfaces.filter((s) => s.dimensions.some((d) => d.judgeSurfaceId)).map((s) => s.id);
    expect(judged.filter((s) => !RAW_REQUEST_SURFACES.has(s))).toEqual([]);
  });
});
