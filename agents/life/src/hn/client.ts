const HN_API_BASE       = 'https://hacker-news.firebaseio.com/v0';
const ALGOLIA_BASE      = 'https://hn.algolia.com/api/v1';

export type FeedList = 'top' | 'new' | 'best' | 'ask' | 'show' | 'job';

const LIST_TO_ENDPOINT: Record<FeedList, string> = {
  top:  'topstories',
  new:  'newstories',
  best: 'beststories',
  ask:  'askstories',
  show: 'showstories',
  job:  'jobstories',
};

export interface HnItem {
  id:          number;
  type?:       'story' | 'comment' | 'ask' | 'job' | 'poll' | 'pollopt';
  by?:         string;
  time?:       number;
  title?:      string;
  url?:        string;
  text?:       string;
  score?:      number;
  descendants?: number;
  kids?:       number[];
  parent?:     number;
  deleted?:    boolean;
  dead?:       boolean;
}

export async function fetchFeed(list: FeedList, page = 0, pageSize = 30): Promise<HnItem[]> {
  const endpoint = LIST_TO_ENDPOINT[list];
  const idsRes   = await fetch(`${HN_API_BASE}/${endpoint}.json`);
  if (!idsRes.ok) throw new Error(`HN feed fetch failed: ${idsRes.status}`);
  const ids: number[] = await idsRes.json();

  const start = page * pageSize;
  const slice = ids.slice(start, start + pageSize);
  const items = await Promise.all(slice.map(id => fetchItem(id).catch(() => null)));
  return items.filter((x): x is HnItem => x != null);
}

export async function fetchItem(id: number): Promise<HnItem | null> {
  const res = await fetch(`${HN_API_BASE}/item/${id}.json`);
  if (!res.ok) return null;
  const item = await res.json();
  return item as HnItem | null;
}

export interface AlgoliaThreadNode {
  id:         number;
  parent_id?: number | null;
  story_id?:  number;
  type:       string;
  author?:    string | null;
  text?:      string | null;
  title?:     string | null;
  url?:       string | null;
  points?:    number | null;
  created_at:      string;
  created_at_i:    number;
  children:   AlgoliaThreadNode[];
}

export async function fetchThread(id: number): Promise<AlgoliaThreadNode | null> {
  const res = await fetch(`${ALGOLIA_BASE}/items/${id}`);
  if (!res.ok) return null;
  const node = await res.json();
  return node as AlgoliaThreadNode | null;
}

export interface AlgoliaSearchHit {
  objectID:     string;
  title?:       string | null;
  url?:         string | null;
  author?:      string | null;
  points?:      number | null;
  num_comments?: number | null;
  story_text?:  string | null;
  comment_text?: string | null;
  created_at:   string;
  created_at_i: number;
  _tags?:       string[];
}

export interface AlgoliaSearchResult {
  hits:            AlgoliaSearchHit[];
  nbHits:          number;
  page:            number;
  nbPages:         number;
  hitsPerPage:     number;
  processingTimeMS: number;
  query:           string;
}

export async function searchHn(
  query: string,
  opts: { tags?: string; page?: number; hitsPerPage?: number; sortByDate?: boolean } = {},
): Promise<AlgoliaSearchResult> {
  const path = opts.sortByDate ? 'search_by_date' : 'search';
  const params = new URLSearchParams({
    query,
    tags:        opts.tags ?? 'story',
    page:        String(opts.page ?? 0),
    hitsPerPage: String(opts.hitsPerPage ?? 30),
  });
  const res = await fetch(`${ALGOLIA_BASE}/${path}?${params}`);
  if (!res.ok) throw new Error(`Algolia search failed: ${res.status}`);
  return res.json() as Promise<AlgoliaSearchResult>;
}
