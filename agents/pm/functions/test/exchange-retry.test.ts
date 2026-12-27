import { describe, it, expect, vi } from 'vitest';
import {
  _isRetriableExchangeFailure, _exchangeBackoffMs, _capForecastNote, _postCommandWithRetry,
} from '../src/swarm/exchange-client';

const noSleep = async () => {};
const res = (ok: boolean, status: number, text = '') => ({ ok, status, text: async () => text }) as any;

describe('_isRetriableExchangeFailure', () => {
  it('retries 5xx and 429', () => {
    expect(_isRetriableExchangeFailure(500)).toBe(true);
    expect(_isRetriableExchangeFailure(503)).toBe(true);
    expect(_isRetriableExchangeFailure(429)).toBe(true);
  });
  it('does NOT retry 4xx (auth / bad request — retrying won\'t help)', () => {
    expect(_isRetriableExchangeFailure(400)).toBe(false);
    expect(_isRetriableExchangeFailure(401)).toBe(false);
    expect(_isRetriableExchangeFailure(404)).toBe(false);
  });
  it('retries network-class throws (status null)', () => {
    expect(_isRetriableExchangeFailure(null, 'socket hang up')).toBe(true);
    expect(_isRetriableExchangeFailure(null, 'ECONNRESET')).toBe(true);
    expect(_isRetriableExchangeFailure(null, 'fetch failed')).toBe(true);
  });
  it('does not retry a non-transient error message', () => {
    expect(_isRetriableExchangeFailure(null, 'invalid payload shape')).toBe(false);
  });
});

describe('_exchangeBackoffMs', () => {
  it('is exponential: 300, 600, 1200', () => {
    expect(_exchangeBackoffMs(0)).toBe(300);
    expect(_exchangeBackoffMs(1)).toBe(600);
    expect(_exchangeBackoffMs(2)).toBe(1200);
  });
});

describe('_capForecastNote', () => {
  it('passes undefined + short notes through unchanged', () => {
    expect(_capForecastNote(undefined)).toBeUndefined();
    expect(_capForecastNote('Normal week')).toBe('Normal week');
  });
  it('truncates an over-long note with an ellipsis, never exceeding the cap', () => {
    const capped = _capForecastNote('x'.repeat(1000), 500);
    expect(capped!.length).toBe(500);
    expect(capped!.endsWith('…')).toBe(true);
  });
});

describe('_postCommandWithRetry', () => {
  it('succeeds on the first try → one call, attempts 1', async () => {
    const doFetch = vi.fn(async () => res(true, 200));
    const r = await _postCommandWithRetry({ type: 'X' }, 'key', { doFetch: doFetch as any, sleep: noSleep });
    expect(r).toMatchObject({ ok: true, status: 200, attempts: 1 });
    expect(doFetch).toHaveBeenCalledTimes(1);
  });

  it('retries a transient 500 then succeeds → attempts 2', async () => {
    const doFetch = vi.fn()
      .mockResolvedValueOnce(res(false, 500, 'upstream'))
      .mockResolvedValueOnce(res(true, 200));
    const r = await _postCommandWithRetry({ type: 'X' }, 'key', { doFetch: doFetch as any, sleep: noSleep });
    expect(r).toMatchObject({ ok: true, attempts: 2 });
  });

  it('gives up after max attempts on a persistent 500 → ok:false, does not throw', async () => {
    const doFetch = vi.fn(async () => res(false, 502, 'bad gateway'));
    const r = await _postCommandWithRetry({ type: 'X' }, 'key', { doFetch: doFetch as any, sleep: noSleep });
    expect(r.ok).toBe(false);
    expect(r.status).toBe(502);
    expect(r.attempts).toBe(3);
    expect(doFetch).toHaveBeenCalledTimes(3);
  });

  it('does NOT retry a 400 → single attempt', async () => {
    const doFetch = vi.fn(async () => res(false, 400, 'bad request'));
    const r = await _postCommandWithRetry({ type: 'X' }, 'key', { doFetch: doFetch as any, sleep: noSleep });
    expect(r).toMatchObject({ ok: false, status: 400, attempts: 1 });
    expect(doFetch).toHaveBeenCalledTimes(1);
  });

  it('retries a network throw then succeeds', async () => {
    const doFetch = vi.fn()
      .mockRejectedValueOnce(new Error('socket hang up'))
      .mockResolvedValueOnce(res(true, 200));
    const r = await _postCommandWithRetry({ type: 'X' }, 'key', { doFetch: doFetch as any, sleep: noSleep });
    expect(r).toMatchObject({ ok: true, attempts: 2 });
  });

  it('NEVER throws on a persistent network failure (Rule 4 — mail path is protected)', async () => {
    const doFetch = vi.fn(async () => { throw new Error('ECONNRESET'); });
    const r = await _postCommandWithRetry({ type: 'X' }, 'key', { doFetch: doFetch as any, sleep: noSleep });
    expect(r.ok).toBe(false);
    expect(r.status).toBeNull();
    expect(r.attempts).toBe(3);
  });
});
