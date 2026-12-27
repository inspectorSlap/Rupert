// ─── Strict tool use: every forced tool is strict ───────────────────────────────
// A tool with `strict: true` gets schema-valid input from Anthropic, so a forced call can't come back malformed.
// The lens carries `strict` through to the vendor (Holonograph 0.46.0), which is why lensCall has no repair turn
// ("add strict to every forced tool, then retire the repair turn"). Kept in step with
// agents/life/src/platform/strict-tools.ts.
//
// What strict mode refuses, measured through the lens on Sonnet 5.5 and Haiku 5.5 (2026-11-11). Each is a 400:
//   - an object without `additionalProperties: false`;
//   - `minimum` / `maximum` (and the other numeric bounds) on a number;
//   - `maxItems`, or `minItems` above 1, on an array;
//   - an `enum` on a type list (`type: ['string', 'null']`).
// Accepted: minLength, maxLength, pattern, integer, anyOf, optional properties.
// A bound the schema can't carry goes in the description, and the caller enforces it on the result.
// Pure (no I/O).

const NUMERIC_BOUNDS = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'];

/** Where a JSON schema breaks strict mode's rules, as `input.items[].score: …` lines; [] when it's accepted. */
export function strictSchemaProblems(schema: any, at = 'input'): string[] {
  if (!schema || typeof schema !== 'object') return [];
  const out: string[] = [];
  const types: string[] = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  const isObject = types.includes('object') || (!types.length && schema.properties);
  if (isObject && schema.additionalProperties !== false) out.push(`${at}: an object needs additionalProperties: false`);
  // A tool that takes no arguments is an empty root; a free-form object deeper in can only ever be {}.
  if (isObject && at !== 'input' && !Object.keys(schema.properties ?? {}).length) out.push(`${at}: an object with no properties can only be {}`);
  if (types.some(t => t === 'number' || t === 'integer')) {
    for (const k of NUMERIC_BOUNDS) if (k in schema) out.push(`${at}: ${k} isn't supported on a number`);
  }
  if (types.includes('array')) {
    if ('maxItems' in schema) out.push(`${at}: maxItems isn't supported`);
    if ('minItems' in schema && schema.minItems !== 0 && schema.minItems !== 1) out.push(`${at}: minItems must be 0 or 1`);
  }
  if (Array.isArray(schema.type) && Array.isArray(schema.enum)) out.push(`${at}: an enum on a type list isn't supported`);
  for (const [k, v] of Object.entries(schema.properties ?? {})) out.push(...strictSchemaProblems(v, `${at}.${k}`));
  if (schema.items) out.push(...strictSchemaProblems(schema.items, `${at}[]`));
  for (const k of ['anyOf', 'oneOf', 'allOf']) {
    (schema[k] ?? []).forEach((s: any, i: number) => out.push(...strictSchemaProblems(s, `${at}.${k}[${i}]`)));
  }
  return out;
}

/** Where a forced tool falls short of strict: not marked strict, or a schema strict mode refuses. [] when it's ready. */
export function strictToolProblems(tool: { name: string; strict?: boolean; input_schema: any }): string[] {
  const out = tool.strict === true ? [] : [`${tool.name}: strict: true is not set`];
  return [...out, ...strictSchemaProblems(tool.input_schema).map(p => `${tool.name} ${p}`)];
}

/** Deep copy of a schema with every object closed (`additionalProperties: false`), which strict mode requires.
 *  Bounds strict mode refuses are left in place for strictSchemaProblems to name: they belong in the description. */
export function closeObjects<S>(schema: S): S {
  if (Array.isArray(schema)) return schema.map(closeObjects) as any;
  if (!schema || typeof schema !== 'object') return schema;
  const s: any = Object.fromEntries(Object.entries(schema as any).map(([k, v]) =>
    [k, k === 'properties' ? Object.fromEntries(Object.entries(v as any).map(([pk, pv]) => [pk, closeObjects(pv)])) : k === 'enum' || k === 'required' ? v : closeObjects(v)]));
  const types = Array.isArray(s.type) ? s.type : s.type ? [s.type] : [];
  if (types.includes('object') || (!types.length && s.properties)) s.additionalProperties = false;
  return s;
}

/** A forced tool, made strict at its definition: `strict: true`, and every object in its schema closed. */
export function strictTool<T extends { name: string; input_schema: any }>(tool: T): T & { strict: true } {
  return { ...tool, strict: true, input_schema: closeObjects(tool.input_schema) };
}
