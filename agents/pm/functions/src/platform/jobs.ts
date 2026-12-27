import { db } from '../firestore/admin';
import { scheduledJobs } from './scheduled-jobs';

export { jobFailed } from './scheduled-jobs';
export const { scheduledJob, jobParts } = scheduledJobs({ db: () => db, doc: (name) => db.collection('scheduledJobs').doc(name) });
