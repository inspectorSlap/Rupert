import type { Fixture, PhaseTask } from '../src/lib/scheduleV2/types';

/**
 * A sample seasonal sport fixture for the resolver + integration tests. Deliberately NOT part
 * of the seed (it has no fixtures) — soccer practice is temporary (it moves, changes
 * days, and the season ends), so Otto loads it as a calendar one-off, never a hard-coded
 * fixture. Tests keep it here to exercise fixture behavior (hard walls, prep, bump, ambiguous
 * ordering, occurrence relocation) without baking it into what Otto actually ships.
 */
const kit: PhaseTask[] = [
  { id: 'shirt', label: 'Shirt' },
  { id: 'shin', label: 'Shin guards' },
  { id: 'cleats', label: 'Cleats' },
  { id: 'ball', label: 'Ball' },
  { id: 'water', label: 'Water' },
];

export const soccerPracticeFixture: Fixture = {
  id: 'soccer-practice', label: 'Soccer practice', kind: 'sport', tag: 'soccer', duration: 90,
  recur: { days: [3] }, at: '18:00',
  prep: { prepBuffer: 15, travelBuffer: 15, tasks: kit, prep: 'shirt, shin guards, cleats, ball, water' },
  bump: { after: ['hw'] },
  aftercare: ['hygiene'],
  order: { ambiguous: { with: 'dinner', default: 'after' } },
  detail: 'Practice — listen to coach.',
};

/** The sample fixture set the tests compile against (one sport fixture). */
export const sampleFixtures: Fixture[] = [soccerPracticeFixture];
