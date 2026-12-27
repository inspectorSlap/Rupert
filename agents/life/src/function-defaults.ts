import { setGlobalOptions } from 'firebase-functions/v2';
import { RUNTIME_OPTIONS } from './config';

const serviceAccount = process.env.RUPERT_RUNTIME_ACCOUNT;
setGlobalOptions({ memory: RUNTIME_OPTIONS.memory, ...(serviceAccount && { serviceAccount }) });
