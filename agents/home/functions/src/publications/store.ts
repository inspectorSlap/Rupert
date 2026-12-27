// What RupertHome publishes to the house: one document per topic, holding the latest envelope. This is the only writer of
// `publications` (eslint.config.mjs, DOOR 3), because the contract rests on `revision` being one durable, forward-only
// counter per topic: a receiver ignores anything not higher than what it has applied.
import type { Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { PUBLISHER, TopicEnvelopeSchema, TOPICS, type Topic, type TopicContent, type TopicEnvelope } from '../contracts/home-data-v1';
import { COL } from '../firestore/collections';

/** Publish a topic at the next revision. Returns null, and writes nothing, when something fetched later is already out.
 *  Throws when the content breaks the contract: the last publication stands. */
export async function publish(db: Firestore, content: TopicContent): Promise<TopicEnvelope | null> {
  const ref = db.collection(COL.publications).doc(content.topic);
  return db.runTransaction(async (tx) => {
    const prior = await tx.get(ref);
    const priorFetchedAt = prior.get('envelope.fetchedAt') as string | undefined;
    if (priorFetchedAt && priorFetchedAt > content.fetchedAt) return null;
    const revision = ((prior.get('revision') as number | undefined) ?? 0) + 1;
    const envelope = TopicEnvelopeSchema.parse({ ...content, version: 1, publisher: PUBLISHER, revision });
    tx.set(ref, { revision, envelope });
    return envelope;
  });
}

/** The latest envelope of every published topic, in contract order. A stored document that no longer meets the contract
 *  is left out and logged by topic name only. */
export async function readPublications(db: Firestore): Promise<TopicEnvelope[]> {
  const docs = await db.getAll(...TOPICS.map((t) => db.collection(COL.publications).doc(t)));
  return docs.flatMap((d) => {
    if (!d.exists) return [];
    const parsed = TopicEnvelopeSchema.safeParse(d.get('envelope'));
    if (parsed.success) return [parsed.data];
    logger.error('publications: a stored topic breaks the contract', { topic: d.id });
    return [];
  });
}

export async function readPublication(db: Firestore, topic: Topic): Promise<TopicEnvelope | undefined> {
  return (await readPublications(db)).find((e) => e.topic === topic);
}
