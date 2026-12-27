import { SignalReader } from '../signals/reader';

export interface OttoParent { id: string; name: string }

/** Who they are until Otto says otherwise. */
export const DEFAULT_OTTO_PARENTS: OttoParent[] = [{ id: 'dad', name: 'Dad' }, { id: 'mom', name: 'Mom' }];

/** The parents on the kiosk, as Otto's latest status report names them. */
export async function ottoParents(): Promise<OttoParent[]> {
  const told: unknown = (await SignalReader.current('workload').catch(() => null))?.value.agents?.rupert_otto?.parents;
  const named = Array.isArray(told) ? told.filter((p): p is OttoParent => typeof p?.id === 'string' && typeof p?.name === 'string') : [];
  return named.length ? named : DEFAULT_OTTO_PARENTS;
}

/** What the message tool says about them: "Dad or Mom", and which id is whose where a name doesn't give it away. */
export function parentWords(parents: OttoParent[]): { from: string; which: string } {
  const names = parents.map(p => p.name), plain = parents.every(p => p.name.toLowerCase() === p.id);
  return {
    from: names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`,
    which: `Who it is from${plain ? '' : `: ${parents.map(p => `${p.id} is ${p.name}`).join(', ')}`}. Default ${parents[0].id}.`,
  };
}
