import { describe, it, expect } from 'vitest';
import { deriveEffectiveMode, _buildStateFidelityRule } from '../src/gmail/drafts';

describe('DIRECT state fidelity', () => {
  const check = (label: string, cond: boolean) => it(label, () => expect(cond).toBe(true));

  check('non-DIRECT validate → staged_completion (unchanged)', deriveEffectiveMode('validate', undefined, false) === 'staged_completion');
  check('DIRECT validate → live_completion (no staging tier)', deriveEffectiveMode('validate', undefined, true) === 'live_completion');
  check('DIRECT approved → live_completion', deriveEffectiveMode('approved', undefined, true) === 'live_completion');
  check('DIRECT deployed → live_completion', deriveEffectiveMode('deployed', undefined, true) === 'live_completion');
  check('DIRECT receipt_ack → acknowledge_receipt (unchanged)', deriveEffectiveMode('receipt_ack', undefined, true) === 'acknowledge_receipt');

  const nonDirectValidate = _buildStateFidelityRule('validate', false);
  check('non-DIRECT validate rule says STAGED (unchanged)', /STAGED/.test(nonDirectValidate));

  const directValidate = _buildStateFidelityRule('validate', true);
  check('DIRECT validate rule does NOT affirmatively stage the work', !/complete and STAGED for/i.test(directValidate) && directValidate !== nonDirectValidate);
  check('DIRECT validate rule asserts production-direct / live', /production-direct/i.test(directValidate) && /live/i.test(directValidate));

  const directDeployed = _buildStateFidelityRule('deployed', true);
  check('DIRECT deployed rule allows live', /live/i.test(directDeployed));

  const directReceipt = _buildStateFidelityRule('receipt_ack', true);
  check('DIRECT receipt_ack rule still forbids completion claims', /NOT/.test(directReceipt) && /forward-looking/i.test(directReceipt));
});
