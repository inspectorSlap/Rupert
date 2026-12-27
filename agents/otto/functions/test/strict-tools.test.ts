// Every forced tool is strict, so lensCall needs no repair turn. swarm/strict-tools.ts says why.
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { strictSchemaProblems, strictToolProblems, strictTool } from '../src/swarm/strict-tools';
import { COMPOSE_SKIN_TOOL } from '../src/swarm/compose-skin';
import { LIFE_QUALITY_JUDGE_TOOL } from '../src/judges/skin-judge';
import { RIDDLE_CHECK_TOOL } from '../src/swarm/riddle-check';

const SRC = path.join(__dirname, '../src');

// Every file that forces a tool, and the tools it forces. A new forced call site fails the last test until it's here.
const FORCED: Record<string, any[]> = {
  'swarm/compose-skin.ts': [COMPOSE_SKIN_TOOL],
  'judges/skin-judge.ts': [LIFE_QUALITY_JUDGE_TOOL],
  'swarm/riddle-check.ts': [RIDDLE_CHECK_TOOL],
};
const RETIRED = new Set<string>();

function walk(dir: string, out: string[] = []): string[] {
  for (const n of fs.readdirSync(dir)) {
    const p = path.join(dir, n);
    if (fs.statSync(p).isDirectory()) { if (n !== 'scripts') walk(p, out); }
    else if (n.endsWith('.ts')) out.push(path.relative(SRC, p));
  }
  return out;
}

describe('strict tool use', () => {
  it('names what strict mode refuses, and passes what it accepts (the 2026-11-11 probe)', () => {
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
    const forcing = walk(SRC).filter(f => !RETIRED.has(f)).filter(f => {
      const s = fs.readFileSync(path.join(SRC, f), 'utf8');
      return s.split('\n').some(l => !/^\s*(\*|\/\/)/.test(l) && /tool_?[cC]hoice:[^\n]*\{\s*type:\s*'(tool|any)'/.test(l));
    });
    expect(forcing.sort()).toEqual(Object.keys(FORCED).sort());
  });
});
