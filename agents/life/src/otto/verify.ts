import { slugify, type Phase } from './schedule-ops-v2';

export interface OttoExpectation {
  kind: 'present' | 'absent' | 'windows' | 'bounds';
  date: string;
  label?: string;
  id?: string;
  oneoffId?: string;
  wake?: string;
  bedtime?: string;
  start?: string;
  end?: string;
}

export interface OttoVerification {
  verified: boolean;
  reason: string;
  observed: string;
}

export function phaseIdMatches(phaseId: string | undefined, id: string, oneoffId?: string): boolean {
  if (!phaseId) return false;
  if (phaseId === id) return true;
  if (oneoffId) return phaseId === `${oneoffId}:${id}`;
  return phaseId.endsWith(`:${id}`);
}

export function phaseMatches(p: Phase, sel: { id?: string; label?: string; oneoffId?: string }): boolean {
  if (sel.id && phaseIdMatches(p.id, sel.id, sel.oneoffId)) return true;
  if (sel.label) {
    if ((p.label || '').toLowerCase() === sel.label.toLowerCase()) return true;
    if (phaseIdMatches(p.id, slugify(sel.label), sel.oneoffId)) return true;
  }
  return false;
}

export function summarizeCompiled(phases: Phase[]): string {
  if (!phases.length) return '(empty day)';
  return phases.map(p => `${p.label}@${p.start ?? '?'}`).join(', ');
}

export function verifyOutcome(compiledPhases: Phase[], exp: OttoExpectation): OttoVerification {
  const observed = summarizeCompiled(compiledPhases);
  const target = exp.label ?? exp.id ?? '(event)';

  if (exp.kind === 'present') {
    const matched = compiledPhases.filter(p => phaseMatches(p, exp));
    if (!matched.length) {
      return { verified: false, reason: `"${target}" is NOT on the compiled ${exp.date} — the write did not reach what the kiosk renders.`, observed };
    }
    if (exp.start && !matched.some(p => p.start === exp.start)) {
      return { verified: false, reason: `"${target}" is on the compiled ${exp.date} but at ${matched.map(p => p.start ?? '?').join(', ')}, not the requested ${exp.start} — the write did not reach what the kiosk renders.`, observed };
    }
    return { verified: true, reason: `"${target}" is on the compiled ${exp.date}${exp.start ? ` at ${exp.start}` : ''}.`, observed };
  }

  if (exp.kind === 'absent') {
    const stillThere = compiledPhases.some(p => phaseMatches(p, exp));
    return stillThere
      ? { verified: false, reason: `"${target}" is STILL on the compiled ${exp.date} — the removal did not reach what the kiosk renders.`, observed }
      : { verified: true, reason: `"${target}" is absent from the compiled ${exp.date}.`, observed };
  }

  if (exp.kind === 'bounds') {
    const ph = compiledPhases.find(p => phaseMatches(p, exp));
    if (!ph) return { verified: false, reason: `"${target}" is not on the compiled ${exp.date} — the change did not reach what the kiosk renders.`, observed };
    const parts: string[] = [];
    let ok = true;
    if (exp.start) { const good = ph.start === exp.start; ok = ok && good; parts.push(`start ${good ? '✓' : '✗'} (want ${exp.start}, got ${ph.start ?? '?'})`); }
    if (exp.end) { const good = (ph.end ?? ph.start) === exp.end; ok = ok && good; parts.push(`end ${good ? '✓' : '✗'} (want ${exp.end}, got ${ph.end ?? '?'})`); }
    if (!parts.length) return { verified: false, reason: `no bounds to check for "${target}" on ${exp.date}`, observed };
    return { verified: ok, reason: `"${target}" bounds on compiled ${exp.date}: ${parts.join('; ')}`, observed };
  }

  const first = compiledPhases[0];
  const last = compiledPhases[compiledPhases.length - 1];
  const parts: string[] = [];
  let ok = true;
  if (exp.wake) {
    const got = first?.start;
    const good = got === exp.wake;
    ok = ok && good;
    parts.push(`wake ${good ? '✓' : '✗'} (want ${exp.wake}, compiled starts ${got ?? '?'})`);
  }
  if (exp.bedtime) {
    const got = last ? (last.end ?? last.start) : undefined;
    const good = got === exp.bedtime;
    ok = ok && good;
    parts.push(`bedtime ${good ? '✓' : '✗'} (want ${exp.bedtime}, compiled ends ${got ?? '?'})`);
  }
  if (!parts.length) return { verified: false, reason: `no window postcondition to check on ${exp.date}`, observed };
  return { verified: ok, reason: `windows on compiled ${exp.date}: ${parts.join('; ')}`, observed };
}

export function ottoActionGrounding(
  kind: string,
  applied: boolean,
  v: OttoVerification | null,
): Record<string, string> {
  return {
    'grounding.otto_action_kind': kind,
    'grounding.otto_action_applied': String(applied),
    'grounding.otto_action_verified': String(v?.verified ?? false),
    'grounding.otto_action_detail': v ? `${v.reason} | compiled: ${v.observed}` : 'not applied — nothing was written',
  };
}
