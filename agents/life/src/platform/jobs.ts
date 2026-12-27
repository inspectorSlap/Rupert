import { db } from '../firestore/admin';
import { COL } from '../firestore/collections';
import { scheduledJobs } from './scheduled-jobs';

// An add-on makes its own scheduled functions with this scheduledJob too, through host.load('platform/jobs').
export { jobFailed } from './scheduled-jobs';
export const { scheduledJob, jobParts } = scheduledJobs({ db: () => db, doc: (name) => db.collection(COL.scheduledJobs).doc(name) });
