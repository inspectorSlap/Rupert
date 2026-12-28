import { follow, HERE, isZone } from '../platform/local-time';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import defaults from './defaults.json';
import { DAY_KEYS, MONDAY_TO_FRIDAY, type DayKey } from './working-days';

interface Block { label: string; startHour: number; endHour: number; overridable: boolean; overrideLabel?: string }

const MEETING_SERVICES = ['zoom', 'google-meet'] as const;
export type MeetingServiceId = typeof MEETING_SERVICES[number];

export interface PmProfile {
  operator: {
    name: string; fullName: string; slug: string; title: string;
    email: string; signInEmails: string[]; greetingNames: string[];
    pronouns: { subject: string; object: string; possessive: string; reflexive: string; plural: boolean };
  };
  organization: {
    name: string; shortName: string; domain: string; exemptLocalPart: string;
    draftDescription: string; filterDescription: string; filterDescriptionShort: string;
    personaDescription: string; rubricDescription: string;
  };
  deployment: {
    projectId: string; dashboardUrl: string; exchangeUrl: string; lensUrl: string; lensKeyName: string; skillsBucket: string;
    clickupWebhookUrl: string; calendarWebhookUrl: string; wisprCallbackUrl: string; recoveryRunbookUrl: string;
    promptRenderAudience: string; promptRenderCallers: string[];
    web: { apiKey: string; authDomain: string; projectId: string; appId: string };
  };
  clients: {
    fallbackBrand: string;
    testBrand: { slug: string; name: string };
    brands: { id: string; displayName: string; badgeClass: string; sortOrder: number; tier?: 1 | 2 | 3 }[];
    lists: { id: string; displayName: string; brandId: string; secret: string; promptDescription: string; sortOrder: number; match: string; inFolder: boolean }[];
    senders: Record<string, { brand: string; name: string }>;
  };
  clickup: { workspaces: { id: string; name: string }[]; transcriptListId: string; space: string; folder: string; directReleaseTag: string;
    /** The brands whose tickets carry the tag. The Ticket statuses page shows it on their lists. */
    directReleaseBrands?: string[] };
  schedule: {
    /** An IANA name, such as Europe/Berlin. */
    timezone?: string;
    workingDays?: DayKey[];
    hardBlocks: Block[]; softBlocks: Block[];
    dayWeights: Record<'mon' | 'tue' | 'wed' | 'thu' | 'fri', number> & { sat?: number; sun?: number };
    preferredWindow: { startHour: number; endHour: number }; absoluteCutoff: number; dayOrder: string;
  };
  meetings: { provider: MeetingServiceId; finishing?: MeetingServiceId[] };
  mail: { historicalSenders: string[]; trainingExcludedAddresses: string[] };
  sms: { senderRelation: string; statusExample: string; taskRules: string; lists: Record<string, { workspaceId: string; listId: string; displayName: string }> };
  appConfig: {
    zoomPersonalRoomUrl: string; perBrandDraftTriggers: Record<string, string[]>; smsDriveFolderId: string;
    employeeMonitoringEnabled: boolean; emergencyMonitoringAddresses: string[]; stagingInboxTags: string[]; transcriptCategories: Record<string, [badge: string, label: string]>;
  };
  prompts: {
    classifierRouting: string; urgencyAnchorsFirst: string; urgencyAnchorsLast: string;
    highContentError: string; mediumContentPage: string; spamRubricContext: string;
  };
  examples: Record<keyof typeof defaults.examples, string>;
}

const root = join(__dirname, '..', '..');

function profilePath(): string | undefined {
  const named = process.env.RUPERT_PM_PROFILE?.trim();
  if (named) return isAbsolute(named) ? named : join(root, named);
  const deployed = join(root, 'pm-profile.private.json');
  return existsSync(deployed) ? deployed : undefined;
}

const EMAIL = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;

/** Names only: an offset such as "+02:00" doesn't follow the clock changes. */
export function isValidTimeZone(name: unknown): name is string {
  return isZone(name) && /^[A-Za-z]/.test(name);
}

function missingKeys(expected: unknown, actual: unknown, path = ''): string[] {
  if (!expected || typeof expected !== 'object' || Array.isArray(expected)) return actual === undefined ? [path] : [];
  if (!actual || typeof actual !== 'object') return [path];
  return Object.entries(expected).flatMap(([key, value]) =>
    missingKeys(value, (actual as Record<string, unknown>)[key], path ? `${path}.${key}` : key));
}

function checked(profile: PmProfile): PmProfile {
  const missing = missingKeys(defaults, profile);
  if (missing.length) throw new Error(`PM profile is missing: ${missing.join(', ')}`);
  const { operator, organization } = profile;
  if (!EMAIL.test(operator.email)) throw new Error('PM profile needs operator.email');
  if (!Array.isArray(operator.signInEmails) || !operator.signInEmails.length || !operator.signInEmails.every(email => EMAIL.test(email))) {
    throw new Error('PM profile needs operator.signInEmails');
  }
  if (!operator.name || !operator.slug || !organization.domain) throw new Error('PM profile needs operator.name, operator.slug and organization.domain');
  const blank = Object.entries({
    'clickup.directReleaseTag': profile.clickup.directReleaseTag,
    'clients.testBrand.slug': profile.clients.testBrand.slug,
    'clients.lists secret': profile.clients.lists.every(list => list.secret) && 'set',
  }).filter(([, value]) => !value).map(([key]) => key);
  if (blank.length) throw new Error(`PM profile needs ${blank.join(', ')}`);
  const { provider, finishing = [] } = profile.meetings;
  const unsupported = [provider, ...finishing].find(id => !MEETING_SERVICES.includes(id));
  if (unsupported !== undefined) {
    throw new Error(`PM profile meetings names "${unsupported}", which PM does not support yet. Use ${MEETING_SERVICES.join(' or ')}`);
  }
  const { timezone, workingDays } = profile.schedule;
  if (timezone !== undefined && !isValidTimeZone(timezone)) {
    throw new Error(`PM profile schedule.timezone is "${timezone}", which is not a time zone. Use a name such as America/New_York or Europe/Berlin`);
  }
  if (workingDays !== undefined && !(Array.isArray(workingDays) && workingDays.length && workingDays.every(day => DAY_KEYS.includes(day)))) {
    throw new Error(`PM profile schedule.workingDays needs at least one of ${DAY_KEYS.join(', ')}, and nothing else`);
  }
  return profile;
}

const file = profilePath();
export const settings: PmProfile = file ? checked(JSON.parse(readFileSync(file, 'utf8'))) : defaults as PmProfile;

/** Home's time zone. His jobs run by it, and he works in it until Life says the operator is somewhere else. */
export const homeZone: string = settings.schedule.timezone ?? 'America/New_York';
follow(homeZone);
/** The one time zone PM works in: what he reads, shows, searches and books. It is wherever the operator is, so give a service zoneAt(). */
export const zone: string = HERE;
/** The working days until the person changes them on the dashboard. */
export const startingWorkingDays: DayKey[] = settings.schedule.workingDays ?? MONDAY_TO_FRIDAY;

const { pronouns } = settings.operator;
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
export const op = {
  ...settings.operator,
  label: settings.operator.name.toUpperCase(),
  he: pronouns.subject,
  him: pronouns.object,
  his: pronouns.possessive,
  himself: pronouns.reflexive,
  He: capital(pronouns.subject),
  His: capital(pronouns.possessive),
  verb: (singular: string, plural: string): string => (pronouns.plural ? plural : singular),
};
export const org = settings.organization;
export const ex = settings.examples;
