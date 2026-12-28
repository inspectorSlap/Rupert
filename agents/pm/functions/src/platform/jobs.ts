import { db } from '../firestore/admin';
import { scheduledJobs } from './scheduled-jobs';
import { findOperator } from './whereabouts';

export { jobFailed } from './scheduled-jobs';
const jobs = scheduledJobs({ db: () => db, doc: (name) => db.collection('scheduledJobs').doc(name) });
export const jobParts = jobs.jobParts;
/** It starts at home's hour, and its days and times go by where the operator is. */
export const scheduledJob: typeof jobs.scheduledJob = (name, options, body) => jobs.scheduledJob(name, options, async (event) => { await findOperator(); await body(event); });
