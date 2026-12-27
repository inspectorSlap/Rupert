/**
 * THRESHOLD-LABEL DOOR: a threshold rule's text has ONE source — scripts/threshold-render.ts.
 *
 * ThresholdRule.label is free text stored BESIDE fireValue/clearValue, so it drifts: bz-sustained's
 * label said "≤ -10 nT for 45 min" while the engine fired on -5, and that label reached Rupert through
 * the solar signal output (chat, dispatcher, brief) and research. Every consumer now reads the
 * number-free NAME or a label RENDERED from the configured fields; the stored string is read only
 * inside threshold-render.ts.
 *
 *   1. Type-aware: no `.label` / `['label']` / `{ label }` read of a ThresholdRule outside
 *      threshold-render.ts (ZERO exemptions — mirrors one-door.test.ts).
 *   2. The PWA reads a rule's label only inside its <threshold-name> block, and that block agrees
 *      with stripThresholdNumbers.
 *   3. A stored label carrying a stale number never surfaces anything but the configured threshold
 *      through deriveHysteresis, the chat/dispatcher payload, the brief text, summarizeNightFromEvents,
 *      or a legacy (pre-fix) stored output read back through the reader's scrub.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';
import { Timestamp } from 'firebase-admin/firestore';
import {
  stripThresholdNumbers, thresholdName, ruleLabelForStorage, normalizeThresholdsForStorage, renderThresholds,
} from '../src/scripts/threshold-render';
import { deriveHysteresis } from '../src/signals/derive/environment';
import { solarRulesForReasoner, solarBriefLines, scrubLegacySolarOutput } from '../src/signals/solar-view';
import { summarizeNightFromEvents, replaySolarNight } from '../src/research/solar-overnight';
import type { ThresholdRule } from '../src/scripts/types';

const ROOT = path.resolve(__dirname, '..');
const RENDER_FILE = path.join(ROOT, 'src/scripts/threshold-render.ts');
const TYPES_FILE = path.join(ROOT, 'src/scripts/types.ts');

describe('THRESHOLD-LABEL DOOR — the stored label is read only in threshold-render.ts', () => {
  it('no ThresholdRule `.label` read anywhere else in src (type-aware)', () => {
    const cfg = ts.parseJsonConfigFileContent(ts.readConfigFile(path.join(ROOT, 'tsconfig.json'), ts.sys.readFile).config, ts.sys, ROOT);
    const program = ts.createProgram(cfg.fileNames, { ...cfg.options, noEmit: true });
    const checker = program.getTypeChecker();
    const norm = (f: string) => path.resolve(f);

    // The ThresholdRule.label declaration — every access whose symbol resolves here is a read.
    const isRuleLabel = (sym: ts.Symbol | undefined): boolean => {
      const target = sym && (sym.flags & ts.SymbolFlags.Alias) ? checker.getAliasedSymbol(sym) : sym;
      return !!target?.declarations?.some(d =>
        norm(d.getSourceFile().fileName) === norm(TYPES_FILE)
        && ts.isPropertySignature(d)
        && ts.isInterfaceDeclaration(d.parent) && d.parent.name.text === 'ThresholdRule');
    };

    const offenders: string[] = [];
    let sawAnyAccess = false;
    for (const sf of program.getSourceFiles()) {
      const file = norm(sf.fileName);
      if (!file.startsWith(path.join(ROOT, 'src') + path.sep) || file === norm(RENDER_FILE)) continue;
      const where = (n: ts.Node) => `${path.relative(ROOT, file)}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
      const visit = (n: ts.Node): void => {
        if (ts.isPropertyAccessExpression(n) && n.name.text === 'label') {
          sawAnyAccess = true;
          if (isRuleLabel(checker.getSymbolAtLocation(n.name))) offenders.push(`${where(n)}: ${n.getText()}`);
        } else if (ts.isElementAccessExpression(n) && ts.isStringLiteral(n.argumentExpression) && n.argumentExpression.text === 'label') {
          if (isRuleLabel(checker.getSymbolAtLocation(n.argumentExpression))
            || isRuleLabel(checker.getTypeAtLocation(n.expression).getProperty('label'))) offenders.push(`${where(n)}: ${n.getText()}`);
        } else if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent)) {
          const key = n.propertyName ?? n.name;
          if (ts.isIdentifier(key) && key.text === 'label'
            && isRuleLabel(checker.getTypeAtLocation(n.parent).getProperty('label'))) offenders.push(`${where(n)}: { label } destructure`);
        }
        ts.forEachChild(n, visit);
      };
      visit(sf);
    }
    expect(sawAnyAccess).toBe(true);   // the walker actually ran over src
    expect(offenders).toEqual([]);
  }, 120_000);

  it('the checker catches a planted violation (the test is not vacuous)', () => {
    // Re-run the same symbol test on an in-memory file that reads rule.label.
    const planted = path.join(ROOT, 'src/__planted__.ts');
    const host = ts.createCompilerHost({ strict: true });
    const orig = host.getSourceFile;
    host.getSourceFile = (f, v, ...rest) => norm(f) === planted
      ? ts.createSourceFile(f, "import type { ThresholdRule } from './scripts/types';\nexport const x = (r: ThresholdRule) => r.label;\n", v)
      : orig.call(host, f, v, ...rest);
    host.fileExists = ((fe) => (f: string) => norm(f) === planted || fe(f))(host.fileExists);
    const program = ts.createProgram([planted], { strict: true, noEmit: true }, host);
    const checker = program.getTypeChecker();
    let hit = false;
    const visit = (n: ts.Node): void => {
      if (ts.isPropertyAccessExpression(n) && n.name.text === 'label') {
        hit ||= !!checker.getSymbolAtLocation(n.name)?.declarations?.some(d => norm(d.getSourceFile().fileName) === norm(TYPES_FILE));
      }
      ts.forEachChild(n, visit);
    };
    visit(program.getSourceFile(planted)!);
    expect(hit).toBe(true);
    function norm(f: string) { return path.resolve(f); }
  }, 60_000);

  it('the PWA reads a rule label only inside <threshold-name>, and that block matches stripThresholdNumbers', () => {
    const app = fs.readFileSync(path.join(ROOT, 'hosting/app.js'), 'utf8');
    const m = app.match(/\/\/ <threshold-name>\n([\s\S]*?)\/\/ <\/threshold-name>/);
    expect(m).not.toBeNull();
    const outside = app.replace(m![0], '');
    expect(outside.match(/\brule\??\.label\b/g) ?? []).toEqual([]);
    const _ruleName = new Function(`${m![1]}; return _ruleName;`)() as (r: unknown) => string;
    for (const label of FIXTURE_LABELS) {
      expect(_ruleName({ label, dataPoint: 'dp' })).toBe(stripThresholdNumbers(label) || 'dp');
    }
  });
});

const FIXTURE_LABELS = [
  'Sustained southward Bz (≤ -10 nT for 45 min)', 'Bz sustained -10 nT', 'Bz ≤ -10 nT for 45 min', 'Kp ≥ 5',
  'Kp 5+ storm', 'Solar wind > 600 km/s', 'PM2.5 high', 'M1-class flare', 'Cold day with low steps',
  '≤-10nT Bz', 'HRV drop >20%', 'High rain probability next 6h', 'Low steps (under 4,000)', 'Rain ≥ 70% over next 6h', 'Intense Bz (<= -15)', '', 'Steps under 3,000 by 5pm',
];

describe('stripThresholdNumbers / thresholdName — legacy numeric text is stripped on read', () => {
  it.each([
    ['Sustained southward Bz (≤ -10 nT for 45 min)', 'Sustained southward Bz'],
    ['Bz sustained -10 nT', 'Bz sustained'],
    ['Bz ≤ -10 nT for 45 min', 'Bz'],
    ['Kp ≥ 5', 'Kp'],
    ['Solar wind > 600 km/s', 'Solar wind'],
    ['Intense Bz (<= -15)', 'Intense Bz'],
    ['HRV drop >20%', 'HRV drop'],
    ['PM2.5 high', 'PM2.5 high'],          // digits glued to a word are part of the name
    ['M1-class flare', 'M1-class flare'],
    ['Cold day with low steps', 'Cold day with low steps'],
    ['High rain probability next 6h', 'High rain probability next 6h'],   // a window, not a threshold
    ['Resting HR high (> 75 bpm)', 'Resting HR high'],
    ['Weight drop (> -3 lb day-over-day)', 'Weight drop'],
  ])('%s → %s', (label, name) => {
    expect(stripThresholdNumbers(label)).toBe(name);
  });

  it('falls back to the dataPoint when nothing but numbers was stored', () => {
    expect(thresholdName({ label: '≤ -10 nT', dataPoint: 'bz' })).toBe('bz');
  });

  it('the write door stores the name only (Rupert tool + updateScriptConfig)', () => {
    expect(ruleLabelForStorage({ name: 'Sustained southward Bz ≤ -10 nT for 45 min', dataPoint: 'bz' })).toBe('Sustained southward Bz');
    expect(ruleLabelForStorage({ label: 'Kp ≥ 5', dataPoint: 'kp' })).toBe('Kp');
    const [r] = normalizeThresholdsForStorage([{ ...STALE, name: 'Bz ≤ -10' } as any]);
    expect(r.label).toBe('Bz');
    expect('name' in r).toBe(false);
    expect(r.fireValue).toBe(-5);           // the values are untouched
  });
});

// The live bz-sustained shape: stored label says -10, the engine fires on -5.
const STALE: ThresholdRule = {
  id: 'bz-sustained', label: 'Sustained southward Bz (≤ -10 nT for 45 min)', dataPoint: 'bz',
  fireWhen: '<=', fireValue: -5, clearWhen: '>', clearValue: -1, severity: 'warning', sustainMinutes: 45, cooldownMinutes: 180,
};
const STALE_INLINE: ThresholdRule = { ...STALE, id: 'bz-inline', label: 'Bz sustained ≤ -10 nT for 45 min' };
const RULES = [STALE, STALE_INLINE];
/** Only the configured numbers may appear — never the label's -10. */
const expectOnlyConfigured = (text: string) => {
  expect(text).not.toMatch(/-10\b/);
  expect(text).not.toMatch(/−10\b/);
};

describe('a stale numeric label never surfaces — only the configured threshold does', () => {
  const state: any = {
    'bz-sustained': { state: 'firing', enteredAt: Timestamp.fromMillis(0), lastValue: -6 },
    'bz-inline':    { state: 'sustaining', enteredAt: Timestamp.fromMillis(0), lastValue: -6 },
  };
  const out = deriveHysteresis(RULES, state, { bz: -6.2 }, new Date(10_000));

  it('deriveHysteresis: name is number-free; rendered + limits come from fireValue', () => {
    expectOnlyConfigured(JSON.stringify(out.rules));
    expect(out.rules[0].name).toBe('Sustained southward Bz');
    expect(out.rules[1].name).toBe('Bz sustained');
    expect(out.rules[0].rendered).toBe('Sustained southward Bz: fires when bz ≤ -5, sustained 45m');
    expect(out.rules[0].limits).toBe('fire <= -5 · clear > -1 · sustain 45m · cooldown 180m');
    expect('label' in out.rules[0]).toBe(false);
  });

  it('chat get_environment + dispatcher snapshot payload', () => {
    const payload = JSON.stringify(solarRulesForReasoner(out.rules));
    expectOnlyConfigured(payload);
    expect(payload).toContain('fire <= -5');
  });

  it('the morning card, solar lines', () => {
    const text = solarBriefLines(out.rules);
    expectOnlyConfigured(text);
    expect(text).toContain('Sustained southward Bz: FIRING');
    expect(text).toContain('fire <= -5');
  });

  it('reasoner threshold block (threshold.ts / processor.ts payload)', () => {
    const text = renderThresholds(RULES);
    expectOnlyConfigured(text);
    expect(text).toContain('bz ≤ -5');
  });

  it('research: summarizeNightFromEvents + replaySolarNight', () => {
    const t0 = Date.parse('2026-10-09T03:00:00Z');
    const nights = summarizeNightFromEvents({
      transitions: [{ at: new Date(t0 + 60_000).toISOString(), ruleId: 'bz-sustained', kind: 'transition', to: 'firing' }],
      rules: RULES, windowStart: new Date(t0), windowEnd: new Date(t0 + 3_600_000),
    });
    expectOnlyConfigured(JSON.stringify(nights));
    expect(nights['bz-sustained'].name).toBe('Sustained southward Bz');
    const replay = replaySolarNight({ readings: [], rules: RULES, windowStart: new Date(t0), windowEnd: new Date(t0 + 3_600_000) });
    expectOnlyConfigured(JSON.stringify(replay.rules));
  });

  it('a legacy stored output (pre-fix, carries `label`) is scrubbed on read', () => {
    const legacy: any = {
      anyFiring: true, evaluatedAt: 'x', inputs: {},
      rules: [{ ruleId: 'bz-sustained', label: STALE.label, dataPoint: 'bz', state: 'firing', since: null, value: -6, limits: 'fire <= -5 · clear > -1 · sustain 45m · cooldown 180m' }],
    };
    const scrubbed = scrubLegacySolarOutput(legacy);
    expectOnlyConfigured(JSON.stringify(scrubbed));
    expect(scrubbed.rules[0].name).toBe('Sustained southward Bz');
    expectOnlyConfigured(JSON.stringify(solarRulesForReasoner(scrubbed.rules)) + solarBriefLines(scrubbed.rules));
  });
});

describe('hypotheses name a rule threshold by token, never a typed number', () => {
  const RULES = [{ id: 'solar-wind-high', fireWhen: '>' as const, fireValue: 600 }];
  it('{fire:<ruleId>} renders the rule as configured', async () => {
    const { resolveRuleTokens } = await import('../src/scripts/threshold-render');
    expect(resolveRuleTokens('Solar wind speed {fire:solar-wind-high} km/s', RULES)).toBe('Solar wind speed > 600 km/s');
    expect(resolveRuleTokens('Solar wind speed {fire:solar-wind-high} km/s', [{ ...RULES[0], fireValue: 550 }])).toBe('Solar wind speed > 550 km/s');
    expect(resolveRuleTokens('{fire:nope}', RULES)).toMatch(/not configured/);
  });
  it('H3 carries the token in both seeds, and the engine, signal output and PWA resolve it', () => {
    const src = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
    for (const f of ['src/research/programs.ts', 'src/profile/defaults.json']) {
      expect(src(f)).toMatch(/Solar wind speed \{fire:solar-wind-high\} km\/s/);
      expect(src(f)).not.toMatch(/Solar wind speed [<>≥≤]=? ?\d/);
    }
    expect(src('src/research/engine.ts')).toMatch(/resolveRuleTokens\(h, rules\)/);
    expect(src('src/signals/derive/environment.ts')).toMatch(/fire: renderFireCondition\(r\)/);
    expect(src('hosting/app.js')).toMatch(/text = _rsRuleTokens\(/);
  });
});
