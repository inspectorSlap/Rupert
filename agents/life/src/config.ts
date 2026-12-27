import { settings } from './profile/settings';
import { EXCHANGE_SECRETS, hasExchange } from './exchange/url';

export const REGION        = 'us-central1';
export const ALL_SECRETS = hasExchange ? settings.secretNames : settings.secretNames.filter(name => !EXCHANGE_SECRETS.includes(name));
export const RUNTIME_OPTIONS = {
  region:         REGION,
  memory:         '512MiB' as const,
  timeoutSeconds: 120,
};
