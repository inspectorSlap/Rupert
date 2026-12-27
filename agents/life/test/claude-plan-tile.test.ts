// The Claude plan tile shows when the reading's source last checked in, also while there is no reading.
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

const app = fs.readFileSync(path.join(__dirname, '../hosting/app.js'), 'utf8');
const tile = app.slice(app.indexOf('// ── Claude plan ──'), app.indexOf('// ── Printer ──'));

describe('Claude plan tile', () => {
  it('reads the check-in from the ai-usage signal and renders it beside the reading', () => {
    const sigVal = app.slice(app.indexOf('const _sigVal'), app.indexOf('/** { [signalId]'));
    expect(sigVal).toMatch(/snap\.get\('lastCheckIn'\)/);
    expect(tile).toMatch(/ai\.lastCheckIn/);
    expect(tile).toMatch(/\$\{checkIn\}`/);
  });

  it('shows the check-in in place of the empty state when there is no reading yet', () => {
    expect(tile).toMatch(/\(checkIn \|\| _empty\('No usage reading yet\.'\)\)/);
  });

  it('keeps the reading line and the empty state as they were', () => {
    expect(tile).toMatch(/as of \$\{_ageStr\(ai\.capturedAt\)\}/);
    expect(tile).toContain("_empty('No usage reading yet.')");
  });
});
