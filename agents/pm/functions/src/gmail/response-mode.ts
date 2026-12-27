import { TEST_BRAND_ID } from '../firestore/db';
import { TEST_CLIENT_ONLY } from '../firestore/config';

export function shouldAutoSend(responseMode: unknown, brandId?: string): boolean {
  return responseMode === 'automated' || (responseMode === TEST_CLIENT_ONLY && brandId === TEST_BRAND_ID);
}
