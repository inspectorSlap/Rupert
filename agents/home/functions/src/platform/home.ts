import { DateTime, IANAZone } from 'luxon';

/** Where the home's clock is: its days, its nightly jobs and the weather. A home that only names its store's zone goes by that. */
export const HOME_ZONE = process.env.HOME_TIMEZONE?.trim() || process.env.HOME_STORE_ZONE?.trim() || 'America/New_York';
/** For a store across a zone line. Only the last day of a sale goes by it. */
export const STORE_ZONE = process.env.HOME_STORE_ZONE?.trim() || HOME_ZONE;
for (const zone of [HOME_ZONE, STORE_ZONE]) if (!IANAZone.isValidZone(zone)) throw new Error(`"${zone}" is not a time zone. HOME_TIMEZONE takes a name like Europe/Berlin`);

/** The home's calendar day. */
export const homeDay = (ms: number): string => DateTime.fromMillis(ms, { zone: HOME_ZONE }).toISODate()!;
