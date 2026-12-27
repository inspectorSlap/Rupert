import './fixtures/profile';
import { describe, it, expect } from 'vitest';
import {
  EXTRACT_TOOL, extractToolFor, parseExtraction, gaveUp, betterRead, realReason, NO_REASON, NEW_ITEM,
  type Extraction, type KioskEntry,
} from '../src/otto/school-mail-interpret';
import { strictToolProblems } from '../src/platform/strict-tools';

const entries = [
  { id: 'mail-half-day-2026-11-25', date: '2026-11-25', label: 'Half day' },
  { id: 'mail-class-holiday-bazaar-with-class-2026-12-02', date: '2026-12-02', label: 'Holiday Bazaar with class' },
] as unknown as KioskEntry[];
const itemProps = (t: any) => t.input_schema.properties.items.items.properties;

describe('the tool for one email names only real kiosk entries', () => {
  it('same_as: a listed id or "new"', () => {
    expect(itemProps(extractToolFor(entries)).same_as.enum).toEqual([...entries.map(e => e.id), NEW_ITEM]);
  });
  it('not_his_days and cancelled: listed ids only', () => {
    const t: any = extractToolFor(entries);
    expect(itemProps(t).not_his_days.items.enum).toEqual(entries.map(e => e.id));
    expect(t.input_schema.properties.cancelled.items.properties.id.enum).toEqual(entries.map(e => e.id));
  });
  it('nothing on the kiosk: no same_as and no cancelled to fill', () => {
    const t: any = extractToolFor([]);
    expect(itemProps(t).same_as).toBeUndefined();
    expect(t.input_schema.properties.cancelled).toBeUndefined();
  });
  it('stays strict and leaves the shared tool alone', () => {
    expect(strictToolProblems(extractToolFor(entries) as any)).toEqual([]);
    expect(strictToolProblems(extractToolFor([]) as any)).toEqual([]);
    expect(itemProps(EXTRACT_TOOL).same_as.enum).toBeUndefined();
  });
  it('"new" parses as no match', () => {
    const x = parseExtraction([{ type: 'tool_use', name: EXTRACT_TOOL.name, input: { reason: 'r', items: [
      { date: '2026-11-25', kind: 'bring_item', label: 'Signed test', audience: 'all', evidence: 'e', same_as: 'new' },
      { date: '2026-11-25', kind: 'early_dismissal', label: 'Half day', audience: 'all', evidence: 'e', same_as: 'mail-half-day-2026-11-25' },
    ] } }]);
    expect(x.items[0].sameAs).toBeUndefined();
    expect(x.items[1].sameAs).toBe('mail-half-day-2026-11-25');
  });
});

const read = (n: number, reason: string): Extraction => ({
  items: Array.from({ length: n }, (_, i) => ({ date: '2026-11-17', kind: 'event', label: `i${i}`, audience: 'all', evidence: 'e' })) as any,
  cancelled: [], reason: realReason(reason),
});

describe('a read that gives up partway', () => {
  it('a filler reason is giving up', () => {
    for (const r of ['placeholder', 'Placeholder', 'x', '', 'n/a']) expect(gaveUp(read(1, r))).toBe(true);
    expect(realReason('x')).toBe(NO_REASON);
  });
  it('a real reason is not, even with no items', () => {
    expect(gaveUp(read(0, 'A newsletter with nothing for the school day.'))).toBe(false);
  });
  it('the re-read is kept unless it gave up too; then the longer list', () => {
    const first = read(2, 'placeholder');
    expect(betterRead(first, read(1, 'The PTA update lists the book fair and pizza days.')).items).toHaveLength(1);
    expect(betterRead(first, read(7, 'placeholder')).items).toHaveLength(7);
    expect(betterRead(first, read(1, 'placeholder'))).toBe(first);
  });
});
