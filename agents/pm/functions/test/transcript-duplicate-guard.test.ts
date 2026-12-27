import { afterEach, expect, it, vi } from 'vitest';
import { getOpenTaskTitles } from '../src/transcript/duplicate-guard';

afterEach(() => vi.unstubAllGlobals());

it('reads all open-task pages in one destination and retains provider task IDs', async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ last_page: false, tasks: [{ id: 'one', name: '  Edit   this ' }] }))
    .mockResolvedValueOnce(Response.json({ last_page: true, tasks: [{ id: 'two', name: 'EDIT this' }] }));
  vi.stubGlobal('fetch', fetcher);
  const titles = await getOpenTaskTitles('list-1', 'fixture-token', AbortSignal.timeout(500));
  expect(titles.get('edit this')).toEqual([{ id: 'one', name: '  Edit   this ' }, { id: 'two', name: 'EDIT this' }]);
  expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
    'https://api.clickup.com/api/v2/list/list-1/task?archived=false&include_closed=false&include_timl=true&page=0',
    'https://api.clickup.com/api/v2/list/list-1/task?archived=false&include_closed=false&include_timl=true&page=1',
  ]);
});

it.each([
  () => new Response(null, { status: 503 }),
  () => Response.json({ tasks: false }),
  () => Response.json({ tasks: [{ id: '../wrong', name: 'Broken' }] }),
])('rejects incomplete or malformed duplicate lookup responses', async response => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response()));
  await expect(getOpenTaskTitles('list-1', 'fixture-token', AbortSignal.timeout(500))).rejects.toThrow();
});
