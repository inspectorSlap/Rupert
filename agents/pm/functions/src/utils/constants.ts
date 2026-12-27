export const CACHE_TTL_MS = {
  SHORT: 5 * 60 * 1000,
} as const;

export const CLAIM_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const MEETING_TTL_DAYS = 7;

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export const MIN_INLINE_IMAGE_BYTES = 20 * 1024;

export const CLICKUP_ERROR_TRUNCATE_CHARS = 300;

export const CHAT_HISTORY_MAX_MESSAGES = 40;
export const CHAT_MSG_MAX_CHARS        = 2000;
// Notices PM posts unprompted (alerts, confirmations) share the chat history, kept short, few and recent.
export const CHAT_NOTICE_TTL_MS    = 24 * 60 * 60 * 1000;
export const CHAT_NOTICES_MAX      = 5;
export const CHAT_NOTICE_MAX_CHARS = 800;
