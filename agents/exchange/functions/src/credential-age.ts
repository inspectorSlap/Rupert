// Is any credential in the swarm too old, or not on the list? Nobody has to remember to check.
//
// key-age.ts watches the exchange keys, which replace themselves. Everything else (model keys, sign-ins, lens tokens, the
// accounts that deploy) is replaced by hand, and nothing said when one was due. Once a week this reads the name and the date
// of every secret in the swarm's projects, never a value, and pages once per project with what needs doing.
//
// credentials.json is the list. A secret that is in a project and not on it is paged too, so the list can't fall behind.
import { applicationDefault } from 'firebase-admin/app';
import { scheduledJob } from './jobs';
import { raiseUnhandled } from './alerts';
import list from './credentials.json';

type Watch = keyof typeof list.watch;
export interface Project { agent: string; deployer?: string; only?: string; secrets: Record<string, string> }
export const PROJECTS = list.projects as Record<string, Project>;
export const MAX_AGE_DAYS: Partial<Record<Watch, number>> = list.maxAgeDays;
/** The name a deploy account's key goes by in a page: it lives in GitHub, not in Secret Manager. */
export const DEPLOY_KEY = 'FIREBASE_SERVICE_ACCOUNT';
const DAY_MS = 86_400_000;
/** Room for this many characters of names in one page; alerts.ts allows 200 in all. The rest are counted, never cut. */
const NAMES_MAX = 90;

/** One secret as Secret Manager has it: when its newest enabled version was made, or null when none is enabled. */
export interface Found { name: string; made: string | null }

const names = (all: string[]): string => {
  const shown: string[] = [];
  for (const n of all) if (!shown.length || [...shown, n].join(', ').length <= NAMES_MAX) shown.push(n);
  return shown.join(', ') + (shown.length < all.length ? ` and ${all.length - shown.length} more` : '');
};

/** What one project needs doing, most pressing first. Pure. */
export function findings(project: Project, found: Found[], nowMs: number): string[] {
  const tooOld = (made: string, watch: Watch): boolean => {
    const limit = MAX_AGE_DAYS[watch];
    return limit !== undefined && !((nowMs - Date.parse(made)) / DAY_MS <= limit);   // an unreadable date counts as too old
  };
  const pick = (want: (f: Found, watch: Watch | undefined) => boolean): string[] =>
    found.filter((f) => want(f, f.name === DEPLOY_KEY ? 'by-hand' : project.secrets[f.name] as Watch | undefined)).map((f) => f.name);
  const byHand = pick((f, w) => w === 'by-hand' && !!f.made && tooOld(f.made, w));
  const command = pick((f, w) => w === 'command' && !!f.made && tooOld(f.made, w));
  const retired = pick((f, w) => w === 'retired' && !!f.made);
  const unlisted = pick((f, w) => w === undefined);
  return [
    ...(byHand.length ? [`over a year old: ${names(byHand)}. Steps: ${list.steps}`] : []),
    ...(command.length ? [`over ${MAX_AGE_DAYS.command} days old: ${names(command)}. Run agent-keys.mjs status`] : []),
    ...(retired.length ? [`retired but still enabled: ${names(retired)}`] : []),
    ...(unlisted.length ? [`not on the list (credentials.json): ${names(unlisted)}`] : []),
  ];
}

export interface Google { get: (url: string) => Promise<any> }

/** Names and dates only. `versions:access`, the one call that returns a value, is never made and not granted. */
export async function readProject(g: Google, id: string, project: Project): Promise<Found[]> {
  const base = `https://secretmanager.googleapis.com/v1/projects/${id}/secrets`;
  const all = async (url: string, field: string): Promise<any[]> => {
    const out: any[] = [];
    let page = '';
    do {
      const r = await g.get(`${url}${url.includes('?') ? '&' : '?'}pageSize=250${page ? `&pageToken=${page}` : ''}`);
      out.push(...(r[field] ?? []));
      page = r.nextPageToken ?? '';
    } while (page);
    return out;
  };
  const there: string[] = project.only ? Object.keys(project.secrets) : (await all(base, 'secrets')).map((s) => String(s.name).split('/').pop()!);
  const found = await Promise.all(there.map(async (name): Promise<Found> => {
    const made = (await all(`${base}/${name}/versions?filter=state:ENABLED`, 'versions')).map((v) => String(v.createTime)).sort();
    return { name, made: made.at(-1) ?? null };
  }));
  if (project.deployer) {
    const account = `${project.deployer}@${id}.iam.gserviceaccount.com`;
    const keys = (await g.get(`https://iam.googleapis.com/v1/projects/${id}/serviceAccounts/${account}/keys?keyTypes=USER_MANAGED`)).keys ?? [];
    // The oldest: an old one left behind after a new one is made still deploys.
    const made = keys.map((k: any) => String(k.validAfterTime)).sort();
    found.push({ name: DEPLOY_KEY, made: made[0] ?? null });
  }
  return found;
}

export async function checkCredentials(g: Google, raise: typeof raiseUnhandled, nowMs: number): Promise<void> {
  for (const [id, project] of Object.entries(PROJECTS)) {
    let todo: string[];
    try { todo = findings(project, await readProject(g, id, project), nowMs); }
    catch (err) { todo = [`its credentials could not be read (${err instanceof Error ? err.message : String(err)}). Run agent-keys.mjs watch`]; }
    for (const [i, reason] of todo.entries()) {
      await raise({ kind: 'credential_due', type: `CREDENTIALS_${i + 1}`, agentId: project.agent, reason, runMode: 'production' });
    }
  }
}

const google: Google = {
  async get(url) {
    const { access_token } = await applicationDefault().getAccessToken();
    const res = await fetch(url, { headers: { Authorization: `Bearer ${access_token}` } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  },
};

/** Mondays at 14:05 UTC, after keyAgeCheck. */
export const credentialAgeCheck = scheduledJob('credentialAgeCheck', { schedule: 'every monday 14:05', timeZone: 'UTC' },
  () => checkCredentials(google, raiseUnhandled, Date.now()));
