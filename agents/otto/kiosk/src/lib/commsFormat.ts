import type { MessageChannel } from '../types';

export const CHANNEL_LABEL: Record<MessageChannel, string> = { chat: 'Chat', email: 'Email', facechat: 'Meet invite' };

/** Date + time, with friendly "Today / Yesterday" for the recent ones. */
export function fmtWhen(when: Date): string {
  const time = when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const d0 = new Date();
  d0.setHours(0, 0, 0, 0);
  const w0 = new Date(when);
  w0.setHours(0, 0, 0, 0);
  const days = Math.round((d0.getTime() - w0.getTime()) / 86_400_000);
  if (days === 0) return `Today · ${time}`;
  if (days === 1) return `Yesterday · ${time}`;
  return `${when.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} · ${time}`;
}
