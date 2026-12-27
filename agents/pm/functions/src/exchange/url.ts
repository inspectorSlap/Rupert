import { settings } from '../profile/settings';

export const EXCHANGE_URL = settings.deployment.exchangeUrl;

/**
 * Whether this installation has an Exchange, which is whether its address is set. Without one PM works alone: he sends and
 * receives nothing, tells the operator about trouble in Google Chat himself, and binds no Exchange secret, because a
 * function whose secret doesn't exist can't be deployed.
 */
export const hasExchange = !!EXCHANGE_URL;

/** What a function binds to send through the Exchange. */
export const EXCHANGE_KEY = hasExchange ? ['SWARM_API_KEY'] : [];
