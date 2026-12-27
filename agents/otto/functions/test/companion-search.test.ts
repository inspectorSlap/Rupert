import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { googleImageSearch, companionQuery, defaultSearchProvider } from '../src/swarm/companion-search';

const OK = (body: unknown): Response => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  process.env.GOOGLE_CSE_KEY = 'k';
  process.env.GOOGLE_CSE_CX = 'cx';
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.GOOGLE_CSE_KEY;
  delete process.env.GOOGLE_CSE_CX;
});

describe('companionQuery', () => {
  it('targets a transparent png of the character', () => {
    expect(companionQuery('Kirby')).toBe('Kirby transparent png');
  });
});

describe('googleImageSearch', () => {
  it('requests image search with transparent-png + SafeSearch filters and returns links', async () => {
    fetchMock.mockResolvedValue(OK({ items: [{ link: 'https://a/x.png', mime: 'image/png' }, { link: 'https://b/y.png' }] }));
    const urls = await googleImageSearch('Kirby transparent png', 5);
    expect(urls).toEqual(['https://a/x.png', 'https://b/y.png']);
    const u = new URL(fetchMock.mock.calls[0][0].toString());
    expect(u.searchParams.get('searchType')).toBe('image');
    expect(u.searchParams.get('fileType')).toBe('png');
    expect(u.searchParams.get('imgColorType')).toBe('trans');
    expect(u.searchParams.get('safe')).toBe('active');
    expect(u.searchParams.get('q')).toBe('Kirby transparent png');
  });

  it('drops non-image items', async () => {
    fetchMock.mockResolvedValue(OK({ items: [{ link: 'https://a/x.png', mime: 'text/html' }, { link: 'https://b/y.png', mime: 'image/png' }] }));
    expect(await googleImageSearch('q', 3)).toEqual(['https://b/y.png']);
  });

  it('throws without a configured key', async () => {
    delete process.env.GOOGLE_CSE_KEY;
    await expect(googleImageSearch('q', 3)).rejects.toThrow(/not configured/);
  });
});

describe('defaultSearchProvider', () => {
  it('is googleImageSearch when a key is set, null otherwise', () => {
    expect(defaultSearchProvider()).toBe(googleImageSearch);
    delete process.env.GOOGLE_CSE_KEY;
    delete process.env.GOOGLE_CSE_CX;
    expect(defaultSearchProvider()).toBeNull();
  });
});
