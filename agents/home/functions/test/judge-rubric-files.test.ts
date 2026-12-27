// One file per judge, named for its judge surface, owned by the producer it scores. There are none yet;
// this holds the format from the first one on, and keeps rubrics off the shared call path.
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RUBRICS_DIR, type JudgeRubric } from '../src/judges/rubric';

const REPO = join(__dirname, '../..');
const DIR = join(REPO, RUBRICS_DIR);
const files = existsSync(DIR) ? readdirSync(DIR) : [];

describe('rubric files', () => {
  it('each declares the judge it is named for', async () => {
    for (const f of files) {
      const mod = (await import(join(DIR, f))) as { JUDGE: JudgeRubric; RUBRIC: string };
      expect(`${mod.JUDGE.judgeSurfaceId}.ts`).toBe(f);
      expect(mod.JUDGE.text).toBe(mod.RUBRIC);
      expect(mod.JUDGE.judges).toMatch(/^home\.[a-z0-9-]+-v\d+$/);
      expect(mod.JUDGE.judgeSurfaceId.startsWith(`${mod.JUDGE.judges.replace(/-v\d+$/, '')}.`), f).toBe(true);
    }
  });

  it('none is imported by the shared call path or the judge machinery', () => {
    const shared = ['platform/lens-call.ts', 'judges/plan.ts', 'judges/job.ts', 'judges/queue.ts', 'judges/worker.ts', 'judges/quality.ts'];
    for (const f of shared) expect(readFileSync(join(REPO, 'functions/src', f), 'utf8'), f).not.toMatch(/from '.*\/rubrics\//);
  });
});
