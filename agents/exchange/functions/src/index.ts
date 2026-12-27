import './function-defaults';
import { initializeApp } from 'firebase-admin/app';
initializeApp();

export { postCommand, getState } from './coordinator';
export { heartbeat, registerAgent, setGatekeeperConfig } from './registry';
export { dailySummarizer } from './summarizer';
export { registerPmWebhook } from './pm-registry';
export { rotateKey, confirmKey, revokePreviousKey } from './keys';
export { keyAgeCheck } from './key-age';
export { credentialAgeCheck } from './credential-age';
export { putSealed, takeSealed, revokeSealed, sealedSweep } from './sealed/exchange';
