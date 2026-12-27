import { settings } from '../profile/settings';
export const CACHE_TTL_MS = {
  SHORT:  5  * 60 * 1000,
  MEDIUM: 15 * 60 * 1000,
} as const;

export const CLAIM_TTL_MS              = 30 * 24 * 60 * 60 * 1000;
export const CHAT_HISTORY_MAX_MESSAGES = 40;
export const CHAT_MSG_MAX_CHARS        = 2000;

export const SCRIPT_TIMEOUT_MS = 30_000;

export const BRIEF_DEDUP_MS = 12 * 60 * 60 * 1000;

export const HOME_LAT           = settings.homeLatitude;
export const HOME_LNG           = settings.homeLongitude;
export const HOME_RADIUS_METERS = settings.homeRadiusMeters;

export const SWARM_EXCHANGE_URL = settings.exchangeUrl;
