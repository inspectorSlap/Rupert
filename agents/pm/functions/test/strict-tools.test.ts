import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { strictSchemaProblems, strictToolProblems, strictTool } from '../src/platform/strict-tools';
import { GCHAT_TOOLS } from '../src/gchat/bot';
import { REPORT_SETTLED } from '../src/attention/settle';
import { REPORT_SCHEDULING_DECISION } from '../src/calendar/scheduling-producer';
import { ANALYSIS_TOOL } from '../src/transcript/processor';
import { TRIAGE_TOOL } from '../src/meetings/triage';
import { EXTRACT_PERSONA_TOOL } from '../src/personas/extractor-prompts';
import { REPORT_SPAM_CLASSIFICATION, REPORT_EMPLOYEE_CLASSIFICATION } from '../src/filter/spam-filter';
import { LIFE_QUALITY_JUDGE_TOOL, buildClaimJudgeTool } from '../src/judges/quality';
import { PM_CLASSIFIER_QUALITY_JUDGE_TOOL, CHAT_QUALITY_JUDGE_TOOL, facetJudgeTool } from '../src/judges/registry';

const SRC = path.join(__dirname, '../src');

const FORCED: Record<string, any[]> = {
  'attention/settle.ts': [REPORT_SETTLED],
  'calendar/scheduling-producer.ts': [REPORT_SCHEDULING_DECISION],
  'transcript/processor.ts': [ANALYSIS_TOOL],
  'meetings/triage.ts': [TRIAGE_TOOL],
  'personas/extractor.ts': [EXTRACT_PERSONA_TOOL],
  'filter/spam-filter.ts': [REPORT_SPAM_CLASSIFICATION, REPORT_EMPLOYEE_CLASSIFICATION],
  'judges/registry.ts': [PM_CLASSIFIER_QUALITY_JUDGE_TOOL, LIFE_QUALITY_JUDGE_TOOL, CHAT_QUALITY_JUDGE_TOOL,
    buildClaimJudgeTool(LIFE_QUALITY_JUDGE_TOOL, ['tool-not-invoked', 'datum-absent']), facetJudgeTool([{ id: 'accuracy' }, { id: 'tone' }])],
};
const RETIRED = new Set<string>();
const EXEMPT: Record<string, any[]> = { 'gchat/bot.ts': GCHAT_TOOLS };
const MAX_STRICT_TOOLS = 20;

function walk(dir: string, out: string[] = []): string[] {
  for (const n of fs.readdirSync(dir)) {
    const p = path.join(dir, n);
    if (fs.statSync(p).isDirectory()) { if (n !== 'scripts') walk(p, out); }
    else if (n.endsWith('.ts')) out.push(path.relative(SRC, p));
  }
  return out;
}

describe('strict tool use', () => {
  it('names what strict mode refuses, and passes what it accepts (the probe)', () => {
    const ok = { type: 'object', additionalProperties: false, required: ['a'], properties: {
      a: { type: 'string', minLength: 1, maxLength: 9, pattern: '^x' }, n: { type: 'integer' }, t: { type: 'array', items: { type: 'string' }, minItems: 1 },
      u: { anyOf: [{ type: 'string' }, { type: 'number' }] } } };
    expect(strictSchemaProblems(ok)).toEqual([]);
    expect(strictSchemaProblems({ type: 'object', properties: { a: { type: 'string' } } })).toEqual(['input: an object needs additionalProperties: false']);
    expect(strictSchemaProblems({ type: 'object', additionalProperties: false })).toEqual([]);
    expect(strictSchemaProblems({ type: 'object', additionalProperties: false, properties: { o: { type: 'object', additionalProperties: false } } }))
      .toEqual(['input.o: an object with no properties can only be {}']);
    const bad = { type: 'object', additionalProperties: false, properties: {
      s: { type: 'number', minimum: 0, maximum: 10 }, xs: { type: 'array', maxItems: 3, items: { type: 'object', properties: { a: { type: 'string' } } } },
      m: { type: 'array', minItems: 2, items: { type: 'string' } }, e: { type: ['string', 'null'], enum: ['a', null] } } };
    expect(strictSchemaProblems(bad)).toEqual([
      "input.s: minimum isn't supported on a number", "input.s: maximum isn't supported on a number",
      "input.xs: maxItems isn't supported", 'input.xs[]: an object needs additionalProperties: false',
      'input.m: minItems must be 0 or 1', "input.e: an enum on a type list isn't supported",
    ]);
  });

  it('strictTool marks the tool strict and closes every object, leaving enums and required alone', () => {
    const t = strictTool({ name: 't', input_schema: { type: 'object', required: ['a'], properties: {
      a: { type: 'array', items: { type: 'object', properties: { k: { type: 'string', enum: ['x'] } } } },
      required: { type: 'object', properties: { b: { type: 'string' } } } } } });
    expect(t.strict).toBe(true);
    expect(strictToolProblems(t)).toEqual([]);
    expect(t.input_schema.required).toEqual(['a']);
    expect(t.input_schema.properties.a.items.properties.k.enum).toEqual(['x']);
    expect(t.input_schema.properties.required.additionalProperties).toBe(false);
  });

  for (const [file, tools] of Object.entries(FORCED)) {
    it(`${file}: every forced tool is strict, with a schema strict mode accepts`, () => {
      expect(tools.flatMap(t => strictToolProblems(t))).toEqual([]);
    });
  }

  it('gchat is exempt only while its forced set is over the strict cap; under it, make its tools strict', () => {
    expect(GCHAT_TOOLS.length).toBeGreaterThan(MAX_STRICT_TOOLS);
    expect(GCHAT_TOOLS.filter((t: any) => t.strict)).toEqual([]);
  });

  it('every file that forces a tool is listed above', () => {
    const forcing = walk(SRC).filter(f => !RETIRED.has(f) && !EXEMPT[f]).filter(f => {
      const s = fs.readFileSync(path.join(SRC, f), 'utf8');
      return s.split('\n').some(l => !/^\s*(\*|\/\/)/.test(l) && /tool_?[cC]hoice:[^\n]*\{\s*type:\s*'(tool|any)'/.test(l));
    });
    expect(forcing.sort()).toEqual(Object.keys(FORCED).sort());
  });
});
