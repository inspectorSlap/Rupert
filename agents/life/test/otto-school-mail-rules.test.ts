import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import { readerInput } from '../src/otto/school-mail-interpret';
import { parseRules, parseTeacher, RULES_MAX } from '../src/otto/school-mail-settings';

const base = { from: 'DEMO PTA <pta@school.example>', subject: 'Pizza, spirit wear, book fair', sentStr: 'Monday, November 2, 2026 at 8:00 AM', sentDay: '2026-11-02', text: 'Our next Bagel Day is 12/23. Pizza days move to January 19, March 30, May 11.', onKiosk: [] };

describe("Operator's kiosk rules reach the reader", () => {
  it('come first, in his words, marked as winning', () => {
    const p = readerInput({ ...base, rules: 'Pizza days: yes. Bagel days: no, Child hates bagels.' });
    expect(p.startsWith("OPERATOR'S KIOSK RULES (his words; they win over the general rules):\nPizza days: yes. Bagel days: no, Child hates bagels.\n")).toBe(true);
    expect(p.indexOf('OPERATOR')).toBeLessThan(p.indexOf('EMAIL:'));
  });
  it('no rules, no block', () => {
    expect(readerInput({ ...base, rules: '' })).not.toContain("OPERATOR'S KIOSK RULES");
  });
  it('the email and the kiosk list are still there', () => {
    const p = readerInput({ ...base, rules: 'x' });
    expect(p).toContain('EMAIL:\nOur next Bagel Day is 12/23.');
    expect(p).toContain("ALREADY ON CHILD'S KIOSK (upcoming):\n(nothing yet)");
  });
});

describe('saving the rules', () => {
  it('trims', () => {
    expect(parseRules('  Bagel days: no.  ')).toBe('Bagel days: no.');
  });
  it('clearing them is allowed', () => {
    expect(parseRules('')).toBe('');
  });
  it('refuses rules too long for every prompt', () => {
    expect(() => parseRules('x'.repeat(RULES_MAX + 1))).toThrow(/limited to 1000/);
  });
});
describe("saving Child's teacher", () => {
  it('keeps the name as schedules list it, title dropped', () => {
    expect(parseTeacher('  Ms. Maple ')).toBe('Maple');
    expect(parseTeacher('Mrs Linden')).toBe('Linden');
    expect(parseTeacher("O'Reed-Maple")).toBe("O'Reed-Maple");
  });
  it('clearing it is allowed', () => {
    expect(parseTeacher('')).toBe('');
  });
  it('refuses anything that is not a name', () => {
    expect(() => parseTeacher('4-Maple')).toThrow(/not a teacher's name/);
    expect(() => parseTeacher('x'.repeat(41))).toThrow(/not a teacher's name/);
  });
});
