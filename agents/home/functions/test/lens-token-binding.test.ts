// Every entry file whose imports reach the lens must bind the lens token. Unit tests fake the lens, so nothing else would
// notice a missing binding before production (RupertLife functions/test/lens-token-binding.test.ts).
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const SRC = join(__dirname, '../src');
const LENS = join(SRC, 'platform/lens-call.ts');
function reaches(file: string, seen = new Set<string>()): boolean {
  if (file === LENS) return true;
  if (seen.has(file) || !existsSync(file)) return false;
  seen.add(file);
  const imports = [...readFileSync(file, 'utf8').matchAll(/^(?:import(?! type)|export) [^;]*?from '(\.[^']+)'/gms)].map((m) => `${resolve(dirname(file), m[1]!)}.ts`);
  return imports.some((f) => reaches(f, seen));
}

describe('the lens token', () => {
  it('is bound exactly where an entry reaches the lens', () => {
    const entries = readdirSync(join(SRC, 'entry')).map((f) => join(SRC, 'entry', f));
    const bound = entries.filter((f) => readFileSync(f, 'utf8').includes('SECRETS.lens'));
    expect(entries.filter((f) => reaches(f))).toEqual(bound);
    expect(bound).toHaveLength(3);
  });
});
