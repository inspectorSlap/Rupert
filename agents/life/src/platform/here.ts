import { settings } from '../profile/settings';
import { follow, HERE } from './local-time';

// Every date is home's until the operator is found somewhere else (whereabouts.ts). Take HERE, zoneAt and away from this file,
// so home is always known first.
follow(settings.static.timezone);
export { HERE };
export { away, zoneAt } from './local-time';
