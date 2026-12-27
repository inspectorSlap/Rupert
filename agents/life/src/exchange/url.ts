import { settings } from '../profile/settings';

/**
 * Whether this installation has an Exchange, which is whether its address is set. Without one Life works alone: he sends and
 * receives nothing, checks and reports no other agent, and binds no Exchange secret, because a function whose secret
 * doesn't exist can't be deployed.
 */
export const hasExchange = !!settings.exchangeUrl;

/** What a function binds to send through the Exchange. */
export const EXCHANGE_KEY = hasExchange ? ['RUPERT_LIFE_SWARM_KEY'] : [];
export const EXCHANGE_SECRETS: readonly string[] = ['RUPERT_LIFE_SWARM_KEY', 'SWARM_WEBHOOK_SECRET'];
