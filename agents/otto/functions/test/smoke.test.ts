import { describe, it, expect } from 'vitest';
import { COLLECTIONS, SINGLETON_IDS, DEVICE_CLAIM } from '../src/lib/types';

// Scaffold smoke test — proves the toolchain (tsc paths + vitest + the schema
// module) is wired before any real logic exists. Replaced/augmented by the
// RRULE, gate-engine, and rate-limit suites in Phase 1.
describe('otto scaffold', () => {
  it('exposes the canonical collection names', () => {
    expect(COLLECTIONS.checklists).toBe('checklists');
    expect(COLLECTIONS.agentFailures).toBe('agentFailures');
  });

  it('pins the singleton ids and the device claim', () => {
    expect(SINGLETON_IDS.appConfig).toBe('kiosk');
    expect(SINGLETON_IDS.deviceState).toBe('kiosk');
    expect(DEVICE_CLAIM).toEqual({ key: 'device', value: 'otto-kiosk' });
  });
});
