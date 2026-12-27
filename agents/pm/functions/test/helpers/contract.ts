import { readFileSync } from 'fs';
import { join } from 'path';

export interface ContractDimension { id: string; judgeSurfaceId?: string; passThreshold?: number }
export interface ContractColumn { id: string; emissionExpectation?: string }
export interface ContractSurface {
  id: string;
  status?: string;
  role?: string;
  judgePendingStalenessMs?: number;
  dimensions: ContractDimension[];
  substrateColumns: ContractColumn[];
  cohortTags: string[];
}
export interface ContractRouting { surfaceId: string; lightSourceId: string | string[]; activeRunModes?: string[] }
export interface PmContract { routings: ContractRouting[]; surfaces: ContractSurface[] }

export const SNAPSHOT_PATH = join(__dirname, '..', 'fixtures', 'pm-contract.json');

export function pmSlice(template: any): PmContract {
  return {
    routings: template.routings.filter((r: any) => r.surfaceId.startsWith('pm.')),
    surfaces: template.surfaces.filter((s: any) => s.id.startsWith('pm.')).map((s: any) => ({
      id: s.id,
      ...(s.status ? { status: s.status } : {}),
      ...(s.role ? { role: s.role } : {}),
      ...(s.judgePendingStalenessMs ? { judgePendingStalenessMs: s.judgePendingStalenessMs } : {}),
      dimensions: (s.dimensions ?? []).map((d: any) => ({
        id: d.id,
        ...(d.judgeSurfaceId ? { judgeSurfaceId: d.judgeSurfaceId } : {}),
        ...(typeof d.passThreshold === 'number' ? { passThreshold: d.passThreshold } : {}),
      })),
      substrateColumns: (s.substrateColumns ?? []).map((c: any) => ({ id: c.id, ...(c.emissionExpectation ? { emissionExpectation: c.emissionExpectation } : {}) })),
      cohortTags: s.cohortTags ?? [],
    })),
  };
}

export const pmContract = (): PmContract => JSON.parse(readFileSync(SNAPSHOT_PATH, 'utf8'));

export const surfaceOf = (id: string): ContractSurface => {
  const s = pmContract().surfaces.find((x) => x.id === id);
  if (!s) throw new Error(`${id} is not in the contract snapshot`);
  return s;
};

export const PUBLISHED_VERSION = 'lens-v-published';

export function publishedContractFetch(contract: { surfaces: Array<{ id: string; dimensions: ContractDimension[] }> } = pmContract()) {
  const seen: Array<{ url: string; headers: Record<string, string> }> = [];
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl = async (url: string, init?: { headers?: Record<string, string> }): Promise<Response> => {
    seen.push({ url, headers: init?.headers ?? {} });
    const { pathname, searchParams } = new URL(url);
    if (pathname === '/aperture/contract/version' && searchParams.get('agentId') === 'rupert-swarm') return json(200, { versionId: PUBLISHED_VERSION });
    if (pathname === `/lens/snapshots/${PUBLISHED_VERSION}`) return json(200, { snapshot: { versionId: PUBLISHED_VERSION, surfaceContract: contract } });
    if (pathname === '/aperture/contract' && searchParams.get('agentId') === 'rupert-swarm') {
      return json(200, { versionId: PUBLISHED_VERSION, surfaces: contract.surfaces.map((s) => ({ id: s.id, dimensionCount: s.dimensions.length, dimensionIds: s.dimensions.map((d) => d.id) })) });
    }
    return json(404, { code: 'not_found', error: url });
  };
  return { fetch: fetchImpl, seen };
}

export const producerSurfaces = (): ContractSurface[] =>
  pmContract().surfaces.filter((s) => s.role !== 'judge' && s.status !== 'deprecated');
