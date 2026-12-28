import { db } from '../firestore/admin';
import { instantOf, localDay, localIso } from '../platform/local-time';
import { zone } from '../profile/settings';

export interface ClassificationQueryFilter {
  brand?:           string;
  actionIn?:        string[];
  fromEmailContains?: string;
  fromNameContains?:  string;
  subjectContains?: string;
  reasoningContains?: string;
  listContains?:    string;
  urgencyIn?:       Array<'low' | 'medium' | 'high'>;
  source?:          'transcript' | 'email';
  hasTaskId?:       'yes' | 'no';
  includeDryRun?:   boolean;
  after?:           string;
  before?:          string;
  maxRows?:         number;
}

export interface ClassificationQueryResult {
  matchedCount:  number;
  rows: Array<{
    id:          string;
    timestamp:   string;
    brand:       string;
    action:      string;
    fromEmail:   string;
    fromName:    string;
    subject:     string;
    list:        string | null;
    taskId:      string | null;
    taskUrl:     string | null;
    urgencyTier: string | null;
    source:      string | null;
    reasoning:   string;
  }>;
  byBrand:    Record<string, number>;
  byAction:   Record<string, number>;
  byMonth:    Record<string, number>;
  note?:      string;
}

export async function queryClassifications(
  filter: ClassificationQueryFilter,
): Promise<ClassificationQueryResult> {
  const cap = Math.min(filter.maxRows ?? 100, 1000);

  let query: FirebaseFirestore.Query = db.collection('classifications');
  if (filter.after)  query = query.where('timestamp', '>=', instantOf(filter.after, zone));
  if (filter.before) query = query.where('timestamp', '<',  instantOf(filter.before, zone));

  const snap = await query.get();

  const brandNeedle     = filter.brand?.toLowerCase().trim();
  const emailNeedle     = filter.fromEmailContains?.toLowerCase().trim();
  const nameNeedle      = filter.fromNameContains?.toLowerCase().trim();
  const subjectNeedle   = filter.subjectContains?.toLowerCase().trim();
  const reasoningNeedle = filter.reasoningContains?.toLowerCase().trim();
  const listNeedle      = filter.listContains?.toLowerCase().trim();
  const actionSet       = filter.actionIn?.length  ? new Set(filter.actionIn.map(a => a.toLowerCase()))   : null;
  const urgencySet      = filter.urgencyIn?.length ? new Set(filter.urgencyIn.map(u => u.toLowerCase())) : null;

  const filtered: Array<{ id: string; data: any }> = [];
  for (const doc of snap.docs) {
    const d = doc.data() as any;
    if (!filter.includeDryRun && d.dryRun) continue;

    if (filter.source === 'transcript' && d.source !== 'transcript') continue;
    if (filter.source === 'email'      && d.source === 'transcript') continue;

    if (filter.hasTaskId === 'yes' && !d.taskId) continue;
    if (filter.hasTaskId === 'no'  &&  d.taskId) continue;

    if (brandNeedle     && !(d.brand     ?? '').toLowerCase().includes(brandNeedle))   continue;
    if (emailNeedle     && !(d.fromEmail ?? '').toLowerCase().includes(emailNeedle))   continue;
    if (nameNeedle      && !(d.from      ?? '').toLowerCase().includes(nameNeedle))    continue;
    if (subjectNeedle   && !(d.subject   ?? '').toLowerCase().includes(subjectNeedle)) continue;
    if (reasoningNeedle && !(d.reasoning ?? '').toLowerCase().includes(reasoningNeedle)) continue;
    if (listNeedle      && !(d.list      ?? '').toLowerCase().includes(listNeedle))    continue;
    if (actionSet       && !actionSet.has((d.action ?? '').toLowerCase()))             continue;
    if (urgencySet      && !urgencySet.has((d.urgencyTier ?? '').toLowerCase()))       continue;

    filtered.push({ id: doc.id, data: d });
  }

  filtered.sort((a, b) => (b.data.timestamp?.toMillis?.() ?? 0) - (a.data.timestamp?.toMillis?.() ?? 0));

  const byBrand:  Record<string, number> = {};
  const byAction: Record<string, number> = {};
  const byMonth:  Record<string, number> = {};
  for (const { data: d } of filtered) {
    const b = d.brand  ?? 'unknown';
    const a = d.action ?? 'unknown';
    byBrand[b]  = (byBrand[b]  ?? 0) + 1;
    byAction[a] = (byAction[a] ?? 0) + 1;
    if (d.timestamp?.toDate) {
      const k = localDay(d.timestamp, zone).slice(0, 7);
      byMonth[k] = (byMonth[k] ?? 0) + 1;
    }
  }

  const rows = filtered.slice(0, cap).map(({ id, data: d }) => ({
    id,
    timestamp:   localIso(d.timestamp, zone),
    brand:       d.brand     ?? '',
    action:      d.action    ?? '',
    fromEmail:   d.fromEmail ?? '',
    fromName:    d.from      ?? '',
    subject:     d.subject   ?? '',
    list:        d.list      ?? null,
    taskId:      d.taskId    ?? null,
    taskUrl:     d.taskUrl   ?? null,
    urgencyTier: d.urgencyTier ?? null,
    source:      d.source      ?? null,
    reasoning:   (d.reasoning ?? '').slice(0, 240),
  }));

  const note = filtered.length > cap
    ? `Returned ${cap} of ${filtered.length} matches — matchedCount is authoritative; raise maxRows up to 1000 if you need the full row list.`
    : undefined;

  return { matchedCount: filtered.length, rows, byBrand, byAction, byMonth, note };
}
