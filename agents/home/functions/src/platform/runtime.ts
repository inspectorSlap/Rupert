import { getApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

/** The swarm's region. */
export const REGION = 'us-central1';

/** This agent's Google Cloud project, `demo-ruperthome` (the ID `rupert-home` is taken worldwide). The agent itself is
 *  `rupert-home` everywhere else. Cloud Functions sets this; the fallback is for tests and local scripts. */
export const PROJECT_ID = process.env.GCLOUD_PROJECT?.trim() || 'demo-ruperthome';

/**
 * Secret Manager names. Each function binds only what it uses (`secrets: [...]`) and reads it through process.env.
 * There is deliberately no model-provider key: every model call goes through the lens (platform/lens-call.ts).
 */
export const SECRETS = {
  /** RupertHome's own agent token for the Holonograph lens. */
  lens: process.env.RUPERT_HOME_MODEL === 'direct' ? 'ANTHROPIC_API_KEY' : 'HOLONOGRAPH_AGENT_TOKEN',
  /** RupertHome's own Swarm Exchange key (exchange/key.ts reads the newest version at run time). */
  exchangeKey: 'SWARM_API_KEY',
  /** Proves a message came from the Exchange (exchange/swarmSignal.ts). */
  swarmWebhook: 'SWARM_WEBHOOK_SECRET',
  /** RupertHome's own OpenWeather key. */
  openWeatherKey: 'OPENWEATHER_API_KEY',
  /** Where the home is: JSON, see weather/location.ts. A secret because coordinates are the household's address. */
  homeLocation: 'HOME_LOCATION',
  /** Starts the household's cart task and can do nothing else (groceries/cart-start.ts). Bound only when `HOME_CART_TASK` names one. */
  cartTaskKey: 'CART_TASK_KEY',
} as const;

// Ask for the default app explicitly: firebase-functions may already have made a non-default one, so a count of
// getApps() says nothing about whether ours exists.
let cachedDb: Firestore | undefined;
export function getDb(): Firestore {
  if (!cachedDb) {
    let app: App;
    try { app = getApp(); } catch { app = initializeApp(); }
    cachedDb = getFirestore(app);
  }
  return cachedDb;
}
