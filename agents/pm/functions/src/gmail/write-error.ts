export function gmailWriteRejection(error: unknown): 'retryable' | 'rejected' | 'uncertain' {
  const response = (error as { response?: { status?: number; data?: { error?: { errors?: { reason?: string }[] } } } } | null)?.response;
  if (response?.status === 429) return 'retryable';
  if (response?.status === 403 && response.data?.error?.errors?.some(
    ({ reason }) => reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded',
  )) return 'retryable';
  if ([400, 401, 403, 404].includes(response?.status ?? 0)) return 'rejected';
  return 'uncertain';
}
