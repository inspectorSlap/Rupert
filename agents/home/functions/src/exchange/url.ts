export const EXCHANGE_URL = process.env.HOME_EXCHANGE_URL?.trim() ?? '';

/**
 * Whether this installation has an Exchange, which is whether its address is set. Without one Home works alone: he reports
 * to nobody and has no Exchange key to replace, so the functions that do either don't exist (entry/exchange.ts).
 */
export const hasExchange = !!EXCHANGE_URL;
