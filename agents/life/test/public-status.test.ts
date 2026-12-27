import { describe, it, expect, vi } from 'vitest';
vi.mock('../src/firestore/admin', () => ({ db: {}, admin: {} }));
vi.mock('../src/exchange/emitter', () => ({ emitStateOverride: vi.fn() }));
import { buildPublicStatus, PUBLIC_REPOS, type PublicStatusInputs } from '../src/exchange/public-status';
import { renderContract } from '../src/aperture/contract-renderer';
import { REPO_RENAMES } from '../src/swarm/change-state';

vi.mock('../src/profile/settings', async () => ({ settings: {
  ...(await import('../src/profile/defaults.json')).default,
  publicRepos: ['example/rupertlife', 'example/RupertPM'],
  publicProjects: ['demo-project'],
  repoRenames: { 'example/rupertpm': 'example/rupert' },
} }));

const NOW = '2026-10-17T20:00:00.000Z';
const base = (o: Partial<PublicStatusInputs> = {}): PublicStatusInputs => ({
  nowIso: NOW,
  lifeHealth: 'green',
  workloadAgents: { rupert_pm: { health: 'green', generatedAt: '2026-10-17T19:50:00.000Z', healthReason: 'ClickUp token for operator@example.invalid expired', components: [{ detail: 'secret' }] },
    rupert_home: { health: 'green', generatedAt: '2026-10-17T19:55:00.000Z', components: [{ detail: 'secret' }] },
    rupert_otto: { health: 'red', generatedAt: '2026-10-17T19:55:00.000Z' } },   // not public: never on the page, never in its overall
  silentAgents: [],
  exchange: { checks24h: 96, up24h: 95, uptime24h: 98.9, uptime7d: 99.4, coldBoots24h: 3, failures24h: 1, medianRoundTripMs: 2100, lastFailure: { at: NOW, why: 'HTTP 500' }, lastCheckAt: NOW, recent: [] },
  lens: { up: true, completenessPct: 99.7, emissionBySurface: { 'pm.classifier-v1': 412, 'life.chat-response-v1': 30 }, binaryVersion: '0.43.4', apparatusVersion: 'aperture-binary-v1' },
  clientVersion: '0.16.0',
  openIncidents: 0,
  contractSurfaces: [
    { id: 'pm.classifier-v1', dimensions: [{ judgeSurfaceId: 'pm:classifier-judging' }] },
    { id: 'pm.classifier-v1' },
    { id: 'pm.scheduling-v1', status: 'forward-declared', dimensions: [{ judgeSurfaceId: 'pm:scheduling-judging' }] },
    { id: 'life.chat-response-v1', dimensions: [{}, { judgeSurfaceId: 'life:chat-judging' }] },
    { id: 'life.morning-brief-v1', status: 'deprecated' },
    { id: 'pr.architecture-guide-v1' },
    { id: 'otto.skin-compose-v1' },
    { id: 'dev.drive-v1' },
    { id: 'pm:classifier-judging', role: 'judge' },
    { id: 'bzd.intake-v1', status: 'forward-declared' },
  ],
  commitsByRepo: { 'example/RupertLife': 12, 'example/RupertPM': 5, 'example/private-notes': 40 },
  ...o,
});

describe('buildPublicStatus', () => {
  it('carries no free text: no component details, no health reasons, no workWeek', () => {
    const json = JSON.stringify(buildPublicStatus(base()));
    expect(json).not.toMatch(/detail|healthReason|ClickUp|secret|workWeek|HTTP 500|private-notes/);
  });

  it('surfaces: every agent\'s producer surfaces from the contract; judges and retired off, forward-declared listed, active counted', () => {
    const s = buildPublicStatus(base()).surfaces!;
    expect(s.list.map(x => x.surfaceId)).toEqual(['bzd.intake-v1', 'dev.drive-v1', 'life.chat-response-v1', 'otto.skin-compose-v1', 'pm.classifier-v1', 'pm.scheduling-v1', 'pr.architecture-guide-v1']);
    expect(s.count).toBe(5);
    expect(s.byOwner).toEqual({ pm: 1, pr: 1, life: 1, otto: 1, dev: 1, home: 0, bzd: 0 });
    expect(s.list.find(x => x.surfaceId === 'pm.classifier-v1')).toEqual({ surfaceId: 'pm.classifier-v1', owner: 'pm', status: 'active', emitting7d: 412, judged: true });
    expect(s.list.find(x => x.surfaceId === 'life.chat-response-v1')!.judged).toBe(true);
    expect(s.list.find(x => x.surfaceId === 'pr.architecture-guide-v1')!.judged).toBe(false);
    expect(s.list.find(x => x.surfaceId === 'pm.scheduling-v1')).toMatchObject({ status: 'forward-declared', emitting7d: 0, judged: true });
  });

  it('byOwner always names every owner, even at zero (a merge:true write would keep a dropped key)', () => {
    expect(buildPublicStatus(base({ contractSurfaces: [{ id: 'pm.classifier-v1' }] })).surfaces!.byOwner).toEqual({ pm: 1, pr: 0, life: 0, otto: 0, dev: 0, home: 0 });
    // Every agent with a live surface in the real contract is one of those owners, so a new agent can't be left out.
    if (!process.env.APERTURE_CONTRACT_TEMPLATE) return;
    const real = buildPublicStatus(base({ contractSurfaces: renderContract().contract['surfaces'] as any })).surfaces!;
    const always = Object.keys(buildPublicStatus(base({ contractSurfaces: [{ id: 'pm.classifier-v1' }] })).surfaces!.byOwner);
    expect(always).toEqual(expect.arrayContaining([...new Set(real.list.filter(x => x.status === 'active').map(x => x.owner))]));
  });

  it('an unreadable contract publishes null, never a count of 0', () => {
    expect(buildPublicStatus(base({ contractSurfaces: [] })).surfaces).toBeNull();
  });

  it.skipIf(!process.env.APERTURE_CONTRACT_TEMPLATE)('the real contract: the whole swarm, every agent represented', () => {
    const s = buildPublicStatus(base({ contractSurfaces: renderContract().contract['surfaces'] as any })).surfaces!;
    expect(s.count).toBe(s.list.filter(x => x.status === 'active').length);
    expect(s.count).toBeGreaterThan(35);
    for (const o of ['pm', 'pr', 'life', 'otto', 'dev', 'home']) expect(s.byOwner[o]).toBeGreaterThan(0);
    expect(s.list.some(x => x.surfaceId.includes(':'))).toBe(false);   // judge surfaces aren't producers
  });

  it('commits: only the swarm repos, matched case-insensitively, as an array', () => {
    const c = buildPublicStatus(base()).commits!;
    expect(c.windowDays).toBe(7);
    expect(c.byRepo).toEqual([{ repo: PUBLIC_REPOS[0], count: 12 }, { repo: PUBLIC_REPOS[1], count: 5 }]);
    expect(buildPublicStatus(base({ commitsByRepo: null })).commits).toBeNull();
  });

  it('commits: a renamed repo counts under its new name and its old one, and is published under the new one', () => {
    const pm = (by: Record<string, number>) => buildPublicStatus(base({ commitsByRepo: by })).commits!.byRepo[1];
    expect(pm({ 'example/RupertPM': 15 })).toEqual({ repo: 'example/RupertPM', count: 15 });
    expect(pm({ 'example/rupert': 4, 'example/rupertpm': 11 }).count).toBe(15);   // the week of a rename holds both
    expect(pm({ 'example/rupertlife': 58, 'example/RupertPR': 14, 'example/rupert-surfaces': 466 }).count).toBe(0);
    const retired = Object.values(REPO_RENAMES).map(r => r.toLowerCase());
    for (const r of PUBLIC_REPOS) expect(retired).not.toContain(r.toLowerCase());
  });

  it('health: overall is the worst public agent; a silent agent is red; an unreported one is yellow', () => {
    expect(buildPublicStatus(base()).health).toMatchObject({ overall: 'green', openIncidents: 0, exchange: { uptime24h: 98.9, uptime7d: 99.4 }, lens: { up: true, completenessPct: 99.7 } });
    expect(buildPublicStatus(base()).health.agents).toEqual([
      { id: 'rupert_life', health: 'green', reportedAt: NOW },
      { id: 'rupert_pm', health: 'green', reportedAt: '2026-10-17T19:50:00.000Z' },
      { id: 'rupert_home', health: 'green', reportedAt: '2026-10-17T19:55:00.000Z' },
    ]);
    const home = { ...base().workloadAgents, rupert_home: { health: 'red', generatedAt: NOW } };
    expect(buildPublicStatus(base({ workloadAgents: home })).health.overall).toBe('red');
    expect(buildPublicStatus(base({ silentAgents: ['rupert_home'] })).health.agents[2].health).toBe('red');
    expect(buildPublicStatus(base({ lifeHealth: 'yellow' })).health.overall).toBe('yellow');
    const silent = buildPublicStatus(base({ silentAgents: ['rupert_pm'] })).health;
    expect(silent.overall).toBe('red');
    expect(silent.agents[1].health).toBe('red');
    expect(buildPublicStatus(base({ workloadAgents: {} })).health.agents[1]).toEqual({ id: 'rupert_pm', health: 'yellow', reportedAt: null });
  });

  it("an agent who has never reported isn't part of the installation, so it can't colour it", () => {
    const { rupert_home: _, ...workloadAgents } = base().workloadAgents;
    expect(buildPublicStatus(base({ workloadAgents })).health).toMatchObject({ overall: 'green', agents: [{ id: 'rupert_life' }, { id: 'rupert_pm' }] });
    expect(buildPublicStatus(base({ workloadAgents, silentAgents: ['rupert_home'] })).health.overall).toBe('red');
  });

  it('unknown values are null, never omitted (an omitted key keeps the previous snapshot\'s value)', () => {
    const ps = buildPublicStatus(base({ exchange: null, openIncidents: null, clientVersion: null, lens: { up: null, completenessPct: null, emissionBySurface: {}, binaryVersion: null, apparatusVersion: null } }));
    expect(ps.lens).toEqual({ binaryVersion: null, apparatusVersion: null, clientVersion: null });
    expect(ps.health.exchange).toEqual({ uptime24h: null, uptime7d: null });
    expect(ps.health.openIncidents).toBeNull();
  });
});
