import { vi } from 'vitest';

// These regression cases exercise Eastern local dates, including DST transitions.
vi.mock('../../src/profile/settings', async () => {
  const { default: defaults } = await import('../../src/profile/defaults.json');
  return { settings: {
    ...defaults,
    static: { ...defaults.static, timezone: 'America/New_York' },
    timeZoneLabel: 'ET',
    projectOwner: 'sample-org', workspaceOne: 'project',
    homeLatitude: 35, homeLongitude: -120, homeRadiusMeters: 100,
    cleanStart: "2026-09-15", subjectPronoun: "he", possessivePronoun: "his", objectPronoun: "him", childPossessive: "his", childObject: "him",
    labels: { ...defaults.labels, title: "[OPERATOR'S PROFILE]", alreadySeen: "Already seen before this brief" },
    operator: { ...defaults.operator, knownPatterns: ["Example pattern (D8)"] },
    familyIdentity: 'Child is Operator\'s son. Otto is software, never call Child "Otto".',
    excludeFood: { bagels: "bagel day excluded by profile" },
    specialOnlyFood: { pizza: "only special pizza days count" },
  } };
});
