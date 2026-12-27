import { randomBytes } from 'crypto';
import { getContext } from '../platform/context';
import { flush } from '../platform/flush-context';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function ulid(nowMs: number = Date.now(), rand: Buffer = randomBytes(10)): string {
  let t = '';
  let ms = Math.max(0, Math.floor(nowMs));
  for (let i = 0; i < 10; i++) { t = CROCKFORD[ms % 32] + t; ms = Math.floor(ms / 32); }
  let r = '';
  let acc = 0, bits = 0;
  for (const b of rand.subarray(0, 10)) {
    acc = (acc << 8) | b; bits += 8;
    while (bits >= 5) { r += CROCKFORD[(acc >>> (bits - 5)) & 31]; bits -= 5; acc &= (1 << bits) - 1; }
  }
  return t + r;
}

export function currentRunMode(): 'production' | 'eval' {
  if (flush.active()) return 'eval';
  const m = getContext()?.runMode;
  return m === undefined || m === 'production' ? 'production' : 'eval';
}
