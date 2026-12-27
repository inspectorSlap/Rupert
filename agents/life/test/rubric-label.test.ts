import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/** A verdict's `rubric_file` is opened from the repository's root by whoever checks the verdict. */
describe('where a verdict says its rubric is', () => {
  const root = path.join(__dirname, '../../..');
  for (const [agent, at] of [['life', 'agents/life/src/judges'], ['home', 'agents/home/functions/src/judges']]) {
    it(`${agent}: every judge's label names a file that is there`, () => {
      const label = /['"`](agents\/[\w/]*judges\/rubrics)(?:\/|['"`])/.exec(fs.readFileSync(path.join(root, at, 'rubric.ts'), 'utf8'))![1];
      const files = fs.readdirSync(path.join(root, at, 'rubrics')).filter((f) => /-v\d+\.ts$/.test(f));
      expect(files.length).toBeGreaterThan(0);
      for (const f of files) {
        const text = fs.readFileSync(path.join(root, label, f), 'utf8');
        expect(text).toContain(`judgeSurfaceId: '${f.replace(/\.ts$/, '')}'`);
        expect(text).toContain('export const RUBRIC');
      }
    });
  }
});
