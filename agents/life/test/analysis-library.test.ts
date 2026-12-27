import { describe, it, expect } from 'vitest';
import { SEED_SCRIPTS, seedCode } from '../src/analysis/library';
import { SANDBOX_DATA_SOURCES } from '../src/analysis/inputs';
import { formatAnalysis } from '../src/analysis/runner';

describe('analysis library (Sprint C)', () => {
  it('every seed ships its .py, defines run(inputs, ctx), and reads only signal-output data sources', () => {
    for (const s of SEED_SCRIPTS) {
      const code = seedCode(s.id);
      expect(code, s.id).toMatch(/^def run\(inputs, ctx\):/m);
      for (const src of Object.keys(s.dataSources)) expect(SANDBOX_DATA_SOURCES as readonly string[], `${s.id}: ${src}`).toContain(src);
      expect(['wake', 'weekly', 'manual']).toContain(s.schedule);
    }
  });

  it('seeds never read a raw collection or call out of the sandbox', () => {
    for (const s of SEED_SCRIPTS) {
      const code = seedCode(s.id);
      expect(code, s.id).not.toMatch(/firestore|google\.cloud|requests\.|httpx|urllib/);
    }
  });

  it('prompt block: weak findings are labeled not-news; no results is explicit', () => {
    expect(formatAnalysis([])).toContain('no fresh results');
    const t = formatAnalysis([{ scriptId: 'trends-v1', ok: true, summary: 'HRV trending up', ranAt: new Date().toISOString(),
      findings: [{ text: 'HRV up 2 ms/week', strength: 'moderate' }, { text: 'Sun scores low', strength: 'weak' }] }]);
    expect(t).toContain('[moderate] HRV up 2 ms/week');
    expect(t).toContain('weak are NOT news');
  });
});
