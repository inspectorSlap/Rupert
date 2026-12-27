// Swarm health in the top bar (hosting/modules/health-pill.js): one dot for the whole swarm in a
// "health" pill, and a pushed-down card with a dot for Life, PR, PM, Otto, Home, Exchange and Lens, the page and the chat.
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

// @ts-ignore a plain ES module from hosting/, no types
const hp = await import('../hosting/modules/health-pill.js');
const read = (p: string) => fs.readFileSync(path.join(__dirname, p), 'utf8');

const NOW = Date.parse('2026-12-04T21:40:00Z');
const at = (min: number) => new Date(NOW - min * 60000).toISOString();
const agent = (comps: Array<[string, string]>, ageMin = 5, extra: Record<string, unknown> = {}) => ({
  generatedAt: at(ageMin), components: comps.map(([id, status]) => ({ id, status, detail: `${id} detail` })), ...extra,
});
const healthy = () => ({
  rupert_life: agent([['brain_tick', 'green'], ['lens', 'green'], ['lens_ingest', 'green'], ['exchange', 'green']]),
  rupert_pm: agent([['gmail_watch', 'green']]),
  rupert_pr: agent([['lens', 'green']]),
  rupert_otto: agent([['kiosk', 'green']]),
  rupert_home: agent([['weather', 'green'], ['house', 'green'], ['lens', 'green']]),
});

describe('the health pill', () => {
  it('has its parts in operator’s order, each opening its section of the Swarm health page', () => {
    const dots = hp.healthDots(healthy(), NOW);
    expect(dots.map((d: { name: string }) => d.name)).toEqual(['Life', 'PR', 'PM', 'Otto', 'Home', 'Exchange', 'Lens']);
    expect(dots.map((d: { anchor: string }) => d.anchor)).toEqual(['sw-rupert_life', 'sw-rupert_pr', 'sw-rupert_pm', 'sw-rupert_otto', 'sw-rupert_home', 'sw-exchange', 'sw-lens']);
    expect(dots.every((d: { tone: string }) => d.tone === 'green')).toBe(true);
    expect(hp.overallTone(dots)).toBe('green');
    // Every anchor is a section the page draws.
    const swarm = read('../hosting/modules/swarm.js');
    expect(swarm).toContain("{ id: 'rupert_otto'");
    expect(swarm).toContain("{ id: 'rupert_home'");
    expect(swarm).toContain("sec('sw-exchange'");
    expect(swarm).toContain("sec('sw-lens'");
  });

  it('one dot: orange if any part is orange, red if any is red', () => {
    const a = healthy();
    a.rupert_otto = agent([['kiosk', 'yellow']]);
    expect(hp.overallTone(hp.healthDots(a, NOW))).toBe('amber');
    a.rupert_life.components.find((c: { id: string }) => c.id === 'exchange')!.status = 'red';
    const dots = hp.healthDots(a, NOW);
    expect(dots.find((d: { name: string }) => d.name === 'Exchange').tone).toBe('red');
    expect(hp.overallTone(dots)).toBe('red');
    expect(hp.overallTone([])).toBe('grey');   // before the first read
    expect(hp.overallTone(hp.healthDots({}, NOW))).toBe('amber');   // read, and nobody has reported
  });

  it('an agent who has never reported in is not part of the swarm: no dot, and nothing to look at', () => {
    const names = (a: Record<string, unknown>) => hp.healthDots(a, NOW).map((d: { name: string }) => d.name);
    const { rupert_life, rupert_pm } = healthy();
    expect(names({ rupert_life, rupert_pm })).toEqual(['Life', 'PM', 'Exchange', 'Lens']);
    expect(hp.overallTone(hp.healthDots({ rupert_life, rupert_pm }, NOW))).toBe('green');
    // Life checks the Exchange only when there is one.
    const alone = { rupert_life: agent([['lens', 'green'], ['wake', 'green']]) };
    expect(names(alone)).toEqual(['Life', 'Lens']);
    expect(hp.overallTone(hp.healthDots(alone, NOW))).toBe('green');
    // Without a lens Life reports on Claude, and nothing says there is a lens.
    const direct = { rupert_life: agent([['claude', 'green'], ['wake', 'green']]) };
    expect(names(direct)).toEqual(['Life', 'Claude']);
    expect(hp.hasLens(direct)).toBe(false);
    expect(hp.hasLens(alone)).toBe(true);
    // One who did report and went quiet is still there, and red.
    expect(hp.healthDots({ ...alone, rupert_pm: agent([['gmail_watch', 'green']], 90) }, NOW).find((d: { name: string }) => d.name === 'PM').tone).toBe('red');
  });

  it('the Exchange is also as bad as its own report of its scheduled jobs', () => {
    const a = healthy() as Record<string, any>;
    const tone = () => hp.healthDots(a, NOW).find((d: { name: string }) => d.name === 'Exchange').tone;
    a.swarm_exchange = agent([['job:sealedSweep', 'green'], ['job:dailySummarizer', 'red']]);
    expect(tone()).toBe('red');
    a.swarm_exchange = agent([['job:sealedSweep', 'green']]);
    expect(tone()).toBe('green');
    a.rupert_life.components.find((c: { id: string }) => c.id === 'exchange')!.status = 'red';
    expect(tone()).toBe('red');
  });

  it('RupertHome reads as he reports himself: the house not connected yet is orange, and gone quiet he is red', () => {
    const a = healthy();
    a.rupert_home = { ...agent([['weather', 'green'], ['house', 'yellow'], ['lens', 'green']], 8), periodStart: at(23), periodEnd: at(8) } as never;
    const home = (ms = NOW) => hp.healthDots(a, ms).find((d: { name: string }) => d.name === 'Home');
    expect(home()).toMatchObject({ tone: 'amber', why: 'house yellow: house detail' });
    expect(home(NOW + 30 * 60000).tone).toBe('red');
    // The server tells him too: the watchdog checks him, by name.
    expect(read('../src/index.ts')).toMatch(/checkAgentSilence\(\[[^\]]*'rupert_home'/);
    expect(read('../src/swarm/health-alarm.ts')).toContain("rupert_home: 'RupertHome'");
  });

  it('an agent is silent after twice its own period, and never sooner than 30 minutes (the page’s rule)', () => {
    expect(hp.agentTone(agent([['x', 'green']], 29), NOW).tone).toBe('green');
    expect(hp.agentTone(agent([['x', 'green']], 31), NOW).tone).toBe('red');
    const hourly = { periodStart: at(120), periodEnd: at(60) };
    expect(hp.agentTone(agent([['x', 'green']], 90, hourly), NOW).tone).toBe('green');
    expect(hp.agentTone(agent([['x', 'green']], 121, hourly), NOW).tone).toBe('red');
  });

  it('the pulled-down card is dots and names only, plus the page and the chat', () => {
    const h = hp.renderHealthPull(hp.healthDots(healthy(), NOW), '<button class="chat">c</button>');
    const visible = h.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();   // what shows; tooltips carry the detail
    expect(visible).toBe('Life PR PM Otto Home Exchange Lens Swarm health page › c');
    expect(h).toContain('data-swarm-at="sw-rupert_otto"');
    expect(h).toContain('Swarm health page');
    expect(h).toContain('<button class="chat">c</button>');
  });

  it('the top bar: Rupert. (the full name again, its R pink, 2026-12-10), the health chip, and nothing else that was there', () => {
    const html = read('../hosting/index.html');
    const bar = html.slice(html.indexOf('<div class="topbar">'), html.indexOf('<!-- ── DRAWER'));
    expect(bar).toContain('id="btn-home" title="Feed"><b>R</b>upert.</span>');
    expect(bar).toContain('id="health-pill"');
    for (const gone of ['tick-dot', 'data-btn', 'nav-location', 'btn-refresh']) expect(bar).not.toContain(gone);
    expect(html).not.toContain('id="pin-swarm"');
    const app = read('../hosting/app.js');
    expect(app).toContain('wirePullToRefresh();');
    expect(app).not.toMatch(/renderSwarmStrip|_paintSwarmStrip|initLocationListener|setTickDot/);
  });
});
