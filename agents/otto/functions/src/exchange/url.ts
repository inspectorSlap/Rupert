import { settings } from '../profile/settings';

/** The Swarm Exchange. Its own file so key.ts and client.ts can both use it without importing each other. */
export const EXCHANGE_URL = settings.exchangeUrl.replace(/\/$/, '');

/**
 * Whether this family has an Exchange, which is whether its address is set. Without one Otto works alone: he reports to
 * nobody, takes no orders from Life and has no Exchange key to replace, so the functions that do any of it don't exist.
 */
export const hasExchange = !!EXCHANGE_URL;
