// Every cloud function is made with these, never straight from firebase-functions: first they find out which time zone the
// operator is in, so all it says and counts goes by that. A test checks it. Scheduled ones are made in jobs.ts.
import * as firestore from 'firebase-functions/v2/firestore';
import * as https from 'firebase-functions/v2/https';
import * as pubsub from 'firebase-functions/v2/pubsub';
import * as tasks from 'firebase-functions/v2/tasks';
import { findOperator } from './whereabouts';

export { HttpsError } from 'firebase-functions/v2/https';

const located = <M>(make: M): M => ((...args: unknown[]) => {
  const run = args.pop() as (...event: unknown[]) => unknown;
  return (make as (...a: unknown[]) => unknown)(...args, async (...event: unknown[]) => { await findOperator(); return run(...event); });
}) as M;

export const onRequest = located(https.onRequest);
export const onCall = located(https.onCall);
export const onDocumentCreated = located(firestore.onDocumentCreated);
export const onDocumentWritten = located(firestore.onDocumentWritten);
export const onMessagePublished = located(pubsub.onMessagePublished);
export const onTaskDispatched = located(tasks.onTaskDispatched);
