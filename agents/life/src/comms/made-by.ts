export type MadeBy = { kind: 'code' } | { kind: 'model'; surface: string } | { kind: 'relayed'; from: string };
export const CODE: MadeBy = { kind: 'code' };
export const byModel = (surface: string): MadeBy => ({ kind: 'model', surface });
export const relayedFrom = (from: string): MadeBy => ({ kind: 'relayed', from });
