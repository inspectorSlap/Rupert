// The lens can only join a call to its seams if the call's frame is the source path, so source maps must be on
// before any other module is compiled: index.ts's first import is ./source-maps (src/source-maps.ts).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('source maps are on before any module loads', () => {
  it("index.ts's first import is ./source-maps", () => {
    const src = readFileSync(join(__dirname, '../src/index.ts'), 'utf8');
    const firstImport = src.split('\n').find((l) => /^(import|export)\s/.test(l));
    expect(firstImport).toBe("import './source-maps';");
  });
  it('nothing else turns them on (one place, the first)', () => {
    const lensCall = ['platform/lens-call.ts', 'swarm/lens-call.ts']
      .map((p) => { try { return readFileSync(join(__dirname, '../src', p), 'utf8'); } catch { return ''; } }).join('\n');
    expect(lensCall).not.toMatch(/setSourceMapsEnabled/);
  });
});
