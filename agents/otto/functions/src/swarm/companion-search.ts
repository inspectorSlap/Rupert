// ─── companion-search — find a transparent-PNG companion image (NOT an LLM call) ─────
//
// When the composer recognizes a franchise with an iconic sidekick (Meta Knight → Kirby),
// Otto fetches a companion cutout for a second dead-space slot. This is a plain image-search
// API lookup, so it runs CLEAN from Otto — no lens (the lens is only for LLM calls).
// The downloaded candidate IS safety-vetted on-lens before use (see vet-companion).
//
// Provider: Google Programmable Search (Custom Search JSON API) — it has a true transparent-
// background filter (imgColorType=trans) + SafeSearch, and is free at Otto's ~1-skin/week
// volume. Swappable: anything matching SearchProvider works (e.g. Brave) — swap one function.

/** A pluggable image search: a query + a limit → candidate image URLs, best first. */
export type SearchProvider = (query: string, limit: number) => Promise<string[]>;

const CSE_ENDPOINT = 'https://www.googleapis.com/customsearch/v1';

/** Build the search query for a companion character. */
export function companionQuery(character: string): string {
  return `${character} transparent png`;
}

/** Google CSE image search for transparent PNGs. Returns candidate image URLs. */
export const googleImageSearch: SearchProvider = async (query, limit) => {
  const key = process.env.GOOGLE_CSE_KEY?.trim();
  const cx = process.env.GOOGLE_CSE_CX?.trim();
  if (!key || !cx) throw new Error('GOOGLE_CSE_KEY / GOOGLE_CSE_CX not configured');
  const url = new URL(CSE_ENDPOINT);
  url.searchParams.set('key', key);
  url.searchParams.set('cx', cx);
  url.searchParams.set('q', query);
  url.searchParams.set('searchType', 'image');
  url.searchParams.set('fileType', 'png');
  url.searchParams.set('imgColorType', 'trans'); // transparent background
  url.searchParams.set('safe', 'active'); // SafeSearch on — it's a child's agent
  url.searchParams.set('num', String(Math.min(Math.max(limit, 1), 10)));
  const resp = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!resp.ok) throw new Error(`CSE ${resp.status}`);
  const data = (await resp.json()) as { items?: Array<{ link?: string; mime?: string }> };
  return (data.items ?? [])
    .filter((i) => typeof i.link === 'string' && (i.mime ? i.mime.startsWith('image/') : true))
    .map((i) => i.link as string);
};

/** The default provider when a search key is configured, else null (companion step skips). */
export function defaultSearchProvider(): SearchProvider | null {
  return process.env.GOOGLE_CSE_KEY && process.env.GOOGLE_CSE_CX ? googleImageSearch : null;
}
