import { settings, op } from './profile/settings';

export const GMAIL_USER = op.email;

export const GCLOUD_PROJECT_ID =
  process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT || settings.deployment.projectId;

export type Brand = string;

export const SENDERS: Record<string, { brand: Brand; name: string }> = settings.clients.senders;

export type ListKey = string;

export const LIST_DISPLAY_NAMES: Record<ListKey, string> =
  Object.fromEntries(settings.clients.lists.map(list => [list.id, list.displayName]));

export const GMAIL_LABELS = {
  created:       'Rupert/Created',
  edited:        'Rupert/Edited',
  monitor:       'Rupert/Alert',
  employee:      'Rupert/Employee',
  spamMonitored: 'Rupert-Monitored',
} as const;

export type RupertLabel = keyof typeof GMAIL_LABELS;

export const DASHBOARD_URL = settings.deployment.dashboardUrl;

export const clickupTaskUrl = (taskId: string) => `https://app.clickup.com/t/${taskId}`;

