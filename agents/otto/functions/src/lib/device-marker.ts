/**
 * The `details` Otto's own functions attach to a `permission-denied` that means "this session is not
 * the enrolled kiosk" (revoked, replaced, or not a kiosk). The kiosk un-enrolls only on this marker:
 * a bare 403 from anywhere else (a Cloud Run invoker binding, a proxy) is treated as offline.
 * Shared with the kiosk (kiosk/src/lib/enrollment.ts), so it has no imports.
 */
export const NOT_ENROLLED_DETAILS = { reason: 'otto-device-not-enrolled' } as const;
