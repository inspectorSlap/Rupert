import { HttpsError, type FunctionsErrorCode } from 'firebase-functions/v2/https';

/**
 * Errors thrown by service-core functions (services/*). Transport-agnostic, so
 * the core is testable against the emulator without the callable runtime. The
 * callable boundary maps these to HttpsError via toHttpsError().
 */
export type ServiceErrorCode = Extract<
  FunctionsErrorCode,
  | 'aborted'
  | 'not-found'
  | 'already-exists'
  | 'invalid-argument'
  | 'failed-precondition'
  | 'permission-denied'
  | 'resource-exhausted'
  | 'deadline-exceeded'
  | 'unauthenticated'
>;

export class ServiceError extends Error {
  constructor(
    public readonly code: ServiceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ServiceError';
  }
}

/** Map any caught error to an HttpsError at a callable boundary. */
export function toHttpsError(err: unknown): HttpsError {
  if (err instanceof HttpsError) return err;
  if (err instanceof ServiceError) return new HttpsError(err.code, err.message);
  // Genuinely unexpected — log the full stack so it isn't lost behind the
  // opaque "internal" HttpsError the client receives.
  console.error('[toHttpsError] unexpected error', err instanceof Error ? (err.stack ?? err.message) : err);
  const message = err instanceof Error ? err.message : 'Internal error';
  return new HttpsError('internal', message);
}
