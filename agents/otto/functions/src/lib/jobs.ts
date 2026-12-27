import { getDb } from './runtime';
import { scheduledJobs } from './scheduled-jobs';
import { COLLECTIONS } from './types';

export { jobFailed } from './scheduled-jobs';
export const { scheduledJob, jobParts } = scheduledJobs({ db: getDb, doc: (name) => getDb().collection(COLLECTIONS.scheduledJobs).doc(name) });
