// Every forced tool is strict so lensCall needs no repair turn. platform/strict-tools.ts says why.
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { strictSchemaProblems, strictToolProblems, strictTool } from '../src/platform/strict-tools';
import { SIGNAL_TOOL } from '../src/signals/processor';
import { EXTRACT_NARRATIVE_TOOL } from '../src/narrative/extractor-prompts';
import { EXTRACT_VOICE_TOOL } from '../src/voices/extractor-prompts';
import { PROPOSE_TOOL } from '../src/brain/profile-reply';
import { PROPOSE_OTTO_OP_TOOL } from '../src/otto/calendar-sync';
import { EXTRACT_TOOL } from '../src/otto/school-mail-interpret';
import { WRITE_TOOL as WRITE_CARD_TOOL } from '../src/miner/writer';
import { WRITE_TOOL as WRITE_READ_TOOL } from '../src/miner/compose';
import { REPORT_TOOL, REPORT_TOOL_WITH_PLACE } from '../src/brain/dispatcher';
import { summaryTool } from '../src/brain/summaries';
import { QUALITY_JUDGE_TOOL } from '../src/judges/quality';
import { AI_ANALYSIS_TOOL } from '../src/research/engine';

const SRC = path.join(__dirname, '../src');

// Every file that forces a tool, and the tools it forces. A new forced call site fails the last test until it's here.
const FORCED: Record<string, any[]> = {
  'signals/processor.ts': [SIGNAL_TOOL],
  'narrative/extractor.ts': [EXTRACT_NARRATIVE_TOOL],
  'voices/extractor.ts': [EXTRACT_VOICE_TOOL],
  'brain/profile-reply.ts': [PROPOSE_TOOL],
  'otto/calendar-sync.ts': [PROPOSE_OTTO_OP_TOOL],
  'otto/school-mail-sync.ts': [EXTRACT_TOOL],
  'miner/writer.ts': [WRITE_CARD_TOOL],
  'miner/compose.ts': [WRITE_READ_TOOL],
  'brain/dispatcher.ts': [REPORT_TOOL, REPORT_TOOL_WITH_PLACE],
  'brain/summaries.ts': [summaryTool()],
  'judges/quality.ts': [QUALITY_JUDGE_TOOL],
  'research/engine.ts': [AI_ANALYSIS_TOOL],
};

function walk(dir: string, out: string[] = []): string[] {
  for (const n of fs.readdirSync(dir)) {
    const p = path.join(dir, n);
    if (fs.statSync(p).isDirectory()) { if (n !== 'scripts') walk(p, out); }
    else if (n.endsWith('.ts')) out.push(path.relative(SRC, p));
  }
  return out;
}

describe('strict tool use', () => {
  it('names what strict mode refuses, and passes what it accepts', () => {
    const ok = { type: 'object', additionalProperties: false, required: ['a'], properties: {
      a: { type: 'string', minLength: 1, maxLength: 9, pattern: '^x' }, n: { type: 'integer' }, t: { type: 'array', items: { type: 'string' }, minItems: 1 },
      u: { anyOf: [{ type: 'string' }, { type: 'number' }] } } };
    expect(strictSchemaProblems(ok)).toEqual([]);
    expect(strictSchemaProblems({ type: 'object', properties: { a: { type: 'string' } } })).toEqual(['input: an object needs additionalProperties: false']);
    expect(strictSchemaProblems({ type: 'object', additionalProperties: false })).toEqual([]);   // a tool with no arguments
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
    expect(t.input_schema.properties.required.additionalProperties).toBe(false);   // a property named "required" is still a schema
  });

  for (const [file, tools] of Object.entries(FORCED)) {
    it(`${file}: every forced tool is strict, with a schema strict mode accepts`, () => {
      expect(tools.flatMap(t => strictToolProblems(t))).toEqual([]);
    });
  }

  it('every file that forces a tool is listed above', () => {
    const forcing = walk(SRC).filter(f => {
      const s = fs.readFileSync(path.join(SRC, f), 'utf8');
      return s.split('\n').some(l => !/^\s*(\*|\/\/)/.test(l) && /tool_?[cC]hoice:[^\n]*\{\s*type:\s*'(tool|any)'/.test(l));
    });
    expect(forcing.sort()).toEqual(Object.keys(FORCED).sort());
  });
});
