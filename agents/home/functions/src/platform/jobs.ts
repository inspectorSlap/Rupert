import { COL } from '../firestore/collections';
import { getDb } from './runtime';
import { scheduledJobs } from './scheduled-jobs';

export { jobFailed } from './scheduled-jobs';
export const { scheduledJob, jobParts } = scheduledJobs({ db: getDb, doc: (name) => getDb().collection(COL.scheduledJobs).doc(name) });
