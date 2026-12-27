import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

const read = (p: string) => fs.readFileSync(path.join(__dirname, p), 'utf8');

describe('PWA live pages', () => {
  const swarm = read('../hosting/modules/swarm.js');
  const app = read('../hosting/app.js');
  const css = read('../hosting/styles.css');

  it('Swarm health never waits for every read before drawing anything', () => {
    const load = swarm.slice(swarm.indexOf('export async function loadSwarmTab'));
    expect(load.slice(0, 2000)).not.toMatch(/Promise\.all\(/);
    expect(swarm).toMatch(/collection\('signalOutputs'\)\.doc\('workload'\)\.onSnapshot/);
    expect(swarm).toMatch(/collection\('swarmIncidents'\)[^\n]*\.onSnapshot/);
    expect(swarm).toMatch(/Still waiting on/);   // a slow section names itself
  });

  it('Data, Signals and Research redraw on their own records, never under a field being edited', () => {
    for (const page of ['data', 'signals', 'research']) expect(app).toMatch(new RegExp(`\\n  ${page}:\\s+\\{ sources:`));
    expect(app).toMatch(/_watchSurface\(name\);\n\}/);   // every surface switch arms (or disarms) its listeners
    expect(app).toMatch(/INPUT\|TEXTAREA\|SELECT/);
  });

  it('coming back from the background, the listeners reconnect and Home asks its server-call cards again', () => {
    expect(app).toMatch(/document\.addEventListener\('visibilitychange', \(\) => \{ if \(document\.visibilityState === 'visible'\) _resyncOnReturn\(\); \}\);/);
    expect(app).toMatch(/window\.addEventListener\('online', _resyncOnReturn\);/);
    const fn = app.slice(app.indexOf('function _resyncOnReturn()'), app.indexOf('function _resyncOnReturn()') + 700);
    expect(fn).toMatch(/db\.disableNetwork\(\)\.then\(\(\) => db\.enableNetwork\(\)\)/);
    // Place questions come from their own listener, which the reconnect resumes (2026-12-10): no server call to re-ask.
    for (const card of ['loadBookingAsks()']) expect(fn).toContain(card);
    expect(fn).not.toMatch(/_feedUnsubs\.forEach/);   // reconnects, never tears the listeners down
  });

  it('outage rows lay out by the card width, not the window', () => {
    expect(css).toMatch(/\.sw-agent\{container-type:inline-size\}/);
    expect(css).toMatch(/@container \(min-width: 640px\)/);
    expect(css).not.toMatch(/\.sw-cdetail, \.sw-cat \{ grid-column: 2; \}/);
  });
});

describe('Signals page (tiles, 2026-11-13)', () => {
  const app = read('../hosting/app.js');
  it('a live redraw never throws away unsaved edits', () => {
    expect(app).toMatch(/if \(opts\.quiet && container\.querySelector\('\.sg-tile\.is-dirty'\)\) return;/);
  });
  it('times read as people say them, and paused signals show no stale states', () => {
    expect(app).toMatch(/const _DUR_UNITS = \[\['week', 10080\], \['day', 1440\], \['hour', 60\], \['min', 1\]\];/);
    expect(app).toMatch(/Checks every \$\{esc\(_durText\(signal\.intervalMinutes\)\)\}/);
    expect(app).toMatch(/const \[stLabel, stCls\] = on \?/);
  });
  it('location capture is the Location Signal itself (it gates ingest), not a card to hide', () => {
    expect(app).toMatch(/updateSignalConfig'\)\(\{ signalId: LOCATION_SIGNAL, updates: \{ status:/);
  });
});
