import { db, admin } from '../firestore/admin';
import { flush } from '../platform/flush-context';
import { createHash, randomUUID } from 'crypto';
import * as logger from 'firebase-functions/logger';
import { sendOperatorPush } from './push';
import { logNotification } from '../firestore/db';
import { severityRoutingFloor } from '../conformance/severity-routing-floor';

import { COL } from '../firestore/collections';
export type PushPolicy = 'always' | 'floor' | 'never';
export type Category =
  | 'insight' | 'weather' | 'solar' | 'health' | 'location' | 'otto'
  | 'lens' | 'schedule' | 'reminder' | 'body' | 'news' | 'brief' | 'system' | 'pm' | 'profile' | 'summary'
  | 'sleep' | 'calendar' | 'life-event' | 'household';

export interface DeliverySourceSpec {
  category:    Category;
  defaultPush: PushPolicy;
  feedGate?:   string;

  feedOnlyIfPushed?: boolean;

  pushOnly?: boolean;
}

export const DELIVERY_SOURCES = {
  'brain-tick':      { category: 'insight',  defaultPush: 'floor'  },
  'morning-brief':   { category: 'brief',    defaultPush: 'always' },
  'weather-signal':  { category: 'weather',  defaultPush: 'floor'  },
  'solar-signal':    { category: 'solar',    defaultPush: 'floor'  },
  'health-signal':   { category: 'health',   defaultPush: 'floor'  },
  'location-signal': { category: 'location', defaultPush: 'never', feedGate: 'meaningful stops (never leaving or getting home)' },
  'sleep':           { category: 'sleep',    defaultPush: 'never'  },
  'calendar':        { category: 'calendar', defaultPush: 'never'  },
  'life-events':     { category: 'life-event', defaultPush: 'never' },
  'place-questions': { category: 'location', defaultPush: 'always', pushOnly: true },
  'otto':            { category: 'otto',     defaultPush: 'always' },
  'household':       { category: 'household', defaultPush: 'always' },
  'lens-health':     { category: 'lens',     defaultPush: 'always' },
  'swarm-health':    { category: 'system',   defaultPush: 'always' },
  'request':         { category: 'system',   defaultPush: 'always', pushOnly: true },
  'swarm-alert':     { category: 'system',  defaultPush: 'always' },
  'leads':           { category: 'pm',       defaultPush: 'always' },
  'scheduling':      { category: 'schedule', defaultPush: 'always' },
  'reminders':       { category: 'reminder', defaultPush: 'always' },
  'weekly-body':     { category: 'body',     defaultPush: 'floor'  },
  'news':            { category: 'news',     defaultPush: 'never'  },
  'profile':         { category: 'profile',  defaultPush: 'never'  },
  'summary':         { category: 'summary',  defaultPush: 'always' },
} as const satisfies Record<string, DeliverySourceSpec>;

export type DeliverySourceId = keyof typeof DELIVERY_SOURCES;

// An add-on's own source of feed cards and pushes, under the same rules as the ones above.
export function includeDeliverySource(id: string, spec: DeliverySourceSpec): void {
  if (!id || id in DELIVERY_SOURCES) throw new Error(`Duplicate or missing delivery source: ${id}`);
  (DELIVERY_SOURCES as Record<string, DeliverySourceSpec>)[id] = spec;
}

import type { MadeBy } from './made-by';
export type { MadeBy } from './made-by';

export interface DeliveryEntry {
  source:       DeliverySourceId;
  madeBy:       MadeBy;

  cardKey?:     string;

  inPlace?:     boolean;
  title:        string;
  body:         string;
  category?:    string;
  severity?:    'critical' | 'warning' | 'info';
  fired?:       boolean;
  priority?:    number;
  suppressPush?: boolean;
  dedupKey?:    string;
  route?:       string;
  grounding?:   Record<string, string>;
  trace?:       DeliveryTrace;
}

export interface DeliveryTrace {
  trigger?:      string;
  signalIds?:    string[];
  queueItemIds?: string[];
}

export interface PushVerdict { push: boolean; reason: string; }

export function pushDecision(e: Pick<DeliveryEntry, 'source' | 'severity' | 'fired' | 'priority' | 'suppressPush'>): PushVerdict {
  const src = DELIVERY_SOURCES[e.source];
  if (!src) return { push: false, reason: `unknown-source:${String(e.source)}` };
  if (e.suppressPush) return { push: false, reason: 'feed-only (the caller asked for no push)' };
  if (src.defaultPush === 'always') return { push: true, reason: 'source:always' };

  const floorViolatedIfFeedOnly =
    !severityRoutingFloor(e.severity, e.fired ?? false, { priority: 3, channel: 'brief' }).ok;

  if (src.defaultPush === 'never') {
    return e.severity === 'critical'
      ? { push: true, reason: 'critical overrides source:never' }
      : { push: false, reason: 'source:never (feed-only)' };
  }

  if (floorViolatedIfFeedOnly) return { push: true, reason: 'floor: fired/critical requires push' };
  if (e.priority != null && e.priority <= 2) return { push: true, reason: 'producer-escalated (p≤2)' };
  return { push: false, reason: 'floor: within feed-only' };
}

export function cardDocId(key: string): string {
  return `k-${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
}

export interface DeliverResult { feedId: string; pushed: boolean; reason: string; }

export function feedCardFor(e: Pick<DeliveryEntry, 'source' | 'severity' | 'fired' | 'priority' | 'suppressPush'>): boolean {
  const src: DeliverySourceSpec | undefined = DELIVERY_SOURCES[e.source];
  return !src?.feedOnlyIfPushed || pushDecision(e).push;
}

export async function deliver(e: DeliveryEntry): Promise<DeliverResult> {
  const src = DELIVERY_SOURCES[e.source];
  const decision = pushDecision(e);
  if (flush.suppress('deliver', { source: e.source, title: e.title, body: e.body, priority: e.priority, wouldPush: decision.push, reason: decision.reason })) {
    return { feedId: 'flush-suppressed', pushed: false, reason: 'flush-test (suppressed)' };
  }
  if (e.inPlace) {
    if (!e.cardKey) return { feedId: '', pushed: false, reason: 'in place: no card named' };
    const card = db.collection(COL.feed).doc(cardDocId(e.cardKey));
    const updated = await card.update({ title: e.title, body: e.body, severity: e.severity ?? null, grounding: e.grounding ?? {}, updates: admin.firestore.FieldValue.increment(1) })
      .then(() => true, () => false);
    return { feedId: updated ? card.id : '', pushed: false, reason: updated ? 'updated in place' : 'in place: no such card' };
  }
  if ((src as DeliverySourceSpec | undefined)?.pushOnly) {
    if (!decision.push) return { feedId: '', pushed: false, reason: `${decision.reason}; push-only source, so nothing` };
    try {
      return { feedId: '', pushed: await pushAndLog(e, e.route ?? 'home'), reason: `${decision.reason}; push only, no feed card` };
    } catch (err: any) {
      logger.warn('deliver: push-only push failed', { source: e.source, err: err?.message });
      return { feedId: '', pushed: false, reason: `push failed: ${err?.message ?? 'unknown'}` };
    }
  }
  if (!feedCardFor(e)) {
    logger.info('deliver: not pushed, so no feed card', { source: e.source, title: e.title });
    return { feedId: '', pushed: false, reason: `${decision.reason}; no feed card (the source shows only what pushes)` };
  }
  const ref = e.cardKey ? db.collection(COL.feed).doc(cardDocId(e.cardKey)) : db.collection(COL.feed).doc();
  const route = e.route ?? ref.id;

  await ref.set({
    source:     e.source,
    madeBy:     e.madeBy,
    ...(e.cardKey ? { cardKey: e.cardKey, updates: admin.firestore.FieldValue.increment(1) } : {}),
    category:   e.category ?? src?.category ?? 'system',
    title:      e.title,
    body:       e.body,
    severity:   e.severity ?? null,
    fired:      e.fired ?? false,
    priority:   e.priority ?? null,
    dedupKey:   e.dedupKey ?? null,
    grounding:  e.grounding ?? {},
    route,
    pushed:     false,
    pushReason: decision.reason,
    createdAt:  admin.firestore.FieldValue.serverTimestamp(),
  }, { merge: !!e.cardKey });

  let pushed = false;
  if (decision.push) {
    try {
      pushed = await pushAndLog(e, route);
      await ref.update({ pushed, pushedAt: admin.firestore.FieldValue.serverTimestamp() });
    } catch (err: any) {
      logger.warn('deliver: push failed — feed entry stands', { source: e.source, err: err?.message });
    }
  }
  return { feedId: ref.id, pushed, reason: decision.reason };
}

async function pushAndLog(e: DeliveryEntry, route: string): Promise<boolean> {
  const pushed = !!(await sendOperatorPush(`Rupert — ${e.title}`, e.body, route));
  await logNotification({
    channel: 'push',
    content: `${e.title}: ${e.body}`,
    trigger: e.trace?.trigger ?? e.source,
    deliveryTraceId: randomUUID(),
    ...(e.trace?.trigger      ? { sourceTrigger:      e.trace.trigger }      : {}),
    ...(e.trace?.signalIds    ? { sourceSignalIds:    e.trace.signalIds }    : {}),
    ...(e.trace?.queueItemIds ? { sourceQueueItemIds: e.trace.queueItemIds } : {}),
  }).catch(() => {});
  return pushed;
}
