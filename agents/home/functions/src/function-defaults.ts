import { setGlobalOptions } from 'firebase-functions/v2';

const serviceAccount = process.env.RUPERT_RUNTIME_ACCOUNT;
if (serviceAccount) setGlobalOptions({ serviceAccount });
