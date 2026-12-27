import { settings } from '../profile/settings';
import * as logger from 'firebase-functions/logger';
import * as fs from 'fs';
import * as path from 'path';
import { db } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { SignalReader } from '../signals/reader';
import { renderContract } from '../aperture/contract-renderer';
import { emitStateOverride } from './emitter';
import { repoKey } from '../swarm/change-state';
import type { HealthStatus } from '../swarm/health-components';
import type { ExchangeSummary } from '../swarm/exchange-health';
import { readLensHealth } from '../swarm/lens-heartbeat';

export const PUBLIC_REPOS = settings.publicRepos;

export const PUBLIC_PROJECTS = settings.publicProjects;

const OWNERS = ['pm', 'pr', 'life', 'otto', 'dev', 'home'];

const PUBLIC_AGENTS = ['rupert_life', 'rupert_pm', 'rupert_home'];

export interface PublicSurface { surfaceId: string; owner: string; status: string; emitting7d: number; judged: boolean }
export interface PublicStatus {
  schema: 1;
  generatedAt: string;
  health: {
    overall: HealthStatus;
    agents: { id: string; health: HealthStatus; reportedAt: string | null }[];
    exchange: { uptime24h: number | null; uptime7d: number | null };
    lens: { up: boolean | null; completenessPct: number | null };
    openIncidents: number | null;
  };
  lens: { binaryVersion: string | null; apparatusVersion: string | null; clientVersion: string | null };
  surfaces: { count: number; byOwner: Record<string, number>; list: PublicSurface[] } | null;
  commits: { windowDays: 7; byRepo: { repo: string; count: number }[] } | null;
  projects: string[];
}

export interface ContractSurface { id: string; role?: string; status?: string; dimensions?: { judgeSurfaceId?: string }[] }
export interface PublicStatusInputs {
  nowIso: string;
  lifeHealth: HealthStatus;

  workloadAgents: Record<string, Record<string, unknown>>;

  silentAgents: string[];
  exchange: ExchangeSummary | null;
  lens: { up: boolean | null; completenessPct: number | null; emissionBySurface: Record<string, number>; binaryVersion: string | null; apparatusVersion: string | null };
  clientVersion: string | null;
  openIncidents: number | null;

  contractSurfaces: ContractSurface[];
  commitsByRepo: Record<string, number> | null;
}

const RANK: Record<HealthStatus, number> = { green: 0, yellow: 1, red: 2 };
const asHealth = (v: unknown): HealthStatus | null => (v === 'green' || v === 'yellow' || v === 'red' ? v : null);
const worst = (hs: HealthStatus[]): HealthStatus => hs.reduce<HealthStatus>((w, h) => (RANK[h] > RANK[w] ? h : w), 'green');

export function buildPublicStatus(i: PublicStatusInputs): PublicStatus {

  // An agent who has never reported isn't part of this installation. With no reports at all, there was nothing to read.
  const known = Object.keys(i.workloadAgents);
  const agents = PUBLIC_AGENTS.filter(id => id === 'rupert_life' || !known.length || known.includes(id) || i.silentAgents.includes(id)).map(id => {
    const rep = i.workloadAgents[id] ?? {};
    const reported = id === 'rupert_life' ? i.lifeHealth : asHealth(rep['health']) ?? 'yellow';
    const health: HealthStatus = i.silentAgents.includes(id) ? 'red' : reported;
    const reportedAt = id === 'rupert_life' ? i.nowIso : typeof rep['generatedAt'] === 'string' ? rep['generatedAt'] : null;
    return { id, health, reportedAt };
  });

  const list: PublicSurface[] = [];
  const seen = new Set<string>();
  for (const c of i.contractSurfaces) {
    if (c.role === 'judge' || seen.has(c.id)) continue;
    seen.add(c.id);
    const status = c.status ?? 'active';
    if (status === 'deprecated') continue;
    list.push({ surfaceId: c.id, owner: c.id.split('.')[0], status, emitting7d: i.lens.emissionBySurface[c.id] ?? 0,
      judged: (c.dimensions ?? []).some(d => !!d.judgeSurfaceId) });
  }
  list.sort((a, b) => a.surfaceId.localeCompare(b.surfaceId));
  const active = list.filter(s => s.status === 'active');
  const owners = [...new Set([...OWNERS, ...list.map(s => s.owner)])];
  const byOwner = Object.fromEntries(owners.map(o => [o, active.filter(s => s.owner === o).length]));

  const key = (repo: string) => repoKey(repo).toLowerCase();
  const commits = i.commitsByRepo ? {
    windowDays: 7 as const,
    byRepo: PUBLIC_REPOS.map(repo => ({
      repo,
      count: Object.entries(i.commitsByRepo!).filter(([r]) => key(r) === key(repo)).reduce((s, [, n]) => s + (Number(n) || 0), 0),
    })),
  } : null;

  return {
    schema: 1,
    generatedAt: i.nowIso,
    health: {
      overall: worst(agents.map(a => a.health)),
      agents,
      exchange: { uptime24h: i.exchange?.uptime24h ?? null, uptime7d: i.exchange?.uptime7d ?? null },
      lens: { up: i.lens.up, completenessPct: i.lens.completenessPct },
      openIncidents: i.openIncidents,
    },
    lens: { binaryVersion: i.lens.binaryVersion, apparatusVersion: i.lens.apparatusVersion, clientVersion: i.clientVersion },

    surfaces: i.contractSurfaces.length ? { count: active.length, byOwner, list } : null,
    commits,
    projects: PUBLIC_PROJECTS,
  };
}

function holonographClientVersion(): string | null {
  try {
    for (const dir of require.resolve.paths('@holonograph/client') ?? []) {
      const pkg = path.join(dir, '@holonograph', 'client', 'package.json');
      if (fs.existsSync(pkg)) return String(JSON.parse(fs.readFileSync(pkg, 'utf-8')).version ?? '') || null;
    }
  } catch {   }
  return null;
}

function contractSurfaces(): ContractSurface[] {
  return (renderContract().contract['surfaces'] ?? []) as ContractSurface[];
}

export async function emitPublicStatus(ctx: { lifeHealth: HealthStatus; exchange: ExchangeSummary | null }): Promise<void> {
  try {
    const safe = async <T>(label: string, fn: () => Promise<T>, fallback: T): Promise<T> => {
      try { return await fn(); } catch (e: any) { logger.warn(`public-status: ${label} read failed`, { err: e?.message }); return fallback; }
    };
    const [workload, work, lh, openIncidents, silentAgents] = await Promise.all([
      safe('workload', () => SignalReader.current('workload'), null),
      safe('work-activity', () => SignalReader.current('work-activity'), null),
      safe('lensHealth', readLensHealth, null),
      safe('incidents', async () => (await db.collection(COL.swarmIncidents).where('closedAt', '==', null).count().get()).data().count, null as number | null),
      safe('swarmHealth', async () => {
        const docs = await Promise.all(PUBLIC_AGENTS.map(a => db.collection(COL.swarmHealth).doc(`${a}__reporting`).get()));
        return PUBLIC_AGENTS.filter((_, k) => docs[k].get('state') === 'down');
      }, [] as string[]),
    ]);
    const c = lh?.['completeness'];
    const status = buildPublicStatus({
      nowIso: new Date().toISOString(),
      lifeHealth: ctx.lifeHealth,
      workloadAgents: (workload?.value.agents ?? {}) as Record<string, Record<string, unknown>>,
      silentAgents,
      exchange: ctx.exchange,
      lens: {
        up: typeof lh?.['heartbeatOk'] === 'boolean' ? lh['heartbeatOk'] : null,
        completenessPct: typeof c?.overallCompleteness === 'number' ? Math.round(c.overallCompleteness * 1000) / 10 : null,
        emissionBySurface: Object.fromEntries(((lh?.['surfaces'] ?? []) as { surfaceId: string; total: number }[]).map(s => [s.surfaceId, s.total ?? 0])),
        binaryVersion: lh?.['versions']?.binary ?? null,
        apparatusVersion: lh?.['versions']?.apparatus ?? null,
      },
      clientVersion: holonographClientVersion(),
      openIncidents,
      contractSurfaces: await safe('contract', async () => contractSurfaces(), [] as ContractSurface[]),
      commitsByRepo: (work?.value.metadata?.['commitsByRepo'] as Record<string, number> | undefined) ?? null,
    });
    await emitStateOverride('public-status', { publicStatus: status });
    logger.info('public-status: emitted', { overall: status.health.overall, surfaces: status.surfaces?.count ?? null });
  } catch (e: any) {
    logger.error('public-status: emit failed', { err: e?.message });
  }
}
