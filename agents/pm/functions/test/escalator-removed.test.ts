import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

const SRC = join(__dirname, '..', 'src');
const HOSTING = join(__dirname, '..', '..', 'hosting');

function filesUnder(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...filesUnder(p, exts));
    else if (exts.some((e) => name.endsWith(e))) out.push(p);
  }
  return out;
}

describe('digest escalator removal', () => {
  it('the module is gone', () => {
    expect(existsSync(join(SRC, 'digest', 'escalator.ts'))).toBe(false);
  });

  const dangling = [
    /from\s+['"][^'"]*digest\/escalator['"]/,
    /runEscalationSweep/,
    /postEscalationSignal/,
    /\/postSignal/,
    /markDigestEscalation/,
    /getLastDashboardVisit/,
    /recordDashboardVisit/,
    /digestEscalationThreshold/,
    /morningNudgeSentAt|eveningEscalationSentAt|criticalEscalationSentAt/,
  ];

  it('no source file references it or what only it used', () => {
    const hits: string[] = [];
    for (const f of filesUnder(SRC, ['.ts'])) {
      const text = readFileSync(f, 'utf8');
      for (const re of dangling) if (re.test(text)) hits.push(`${f.slice(SRC.length + 1)}: ${re}`);
    }
    expect(hits).toEqual([]);
  });

  it('the dashboard no longer records the visit only the escalator read', () => {
    const hits = filesUnder(HOSTING, ['.js', '.html']).filter((f) => readFileSync(f, 'utf8').includes('pmDashboardActivity'));
    expect(hits).toEqual([]);
  });
});
