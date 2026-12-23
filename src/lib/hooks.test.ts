import { describe, it, expect, vi, afterEach } from 'vitest';
import { apiGet, clearClientCache, prefetchAppData } from './hooks';


afterEach(() => { vi.unstubAllGlobals(); clearClientCache(); });

/** A server holding `rows`, tagging them as a version of themselves. */
function server(rows: { current: unknown }) {
  const statuses: number[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    const etag = `"${JSON.stringify(rows.current)}"`;
    const unchanged = new Headers(init?.headers).get('if-none-match') === etag;
    statuses.push(unchanged ? 304 : 200);
    return unchanged
      ? new Response(null, { status: 304, headers: { ETag: etag } })
      : Response.json(rows.current, { headers: { ETag: etag } });
  }));
  return statuses;
}

describe('conditional refetch', () => {
  it('keeps the same data when the server says nothing changed, and takes new data when it has', async () => {
    const rows = { current: [{ id: 1 }] };
    const statuses = server(rows);
    const first = await apiGet('/api/tasks', true);
    expect(await apiGet('/api/tasks', true)).toBe(first);
    rows.current = [{ id: 2 }];
    expect(await apiGet('/api/tasks', true)).toEqual([{ id: 2 }]);
    expect(statuses).toEqual([200, 304, 200]);
  });

  it('asks for everything again after sign-out', async () => {
    const statuses = server({ current: [] });
    await apiGet('/api/tasks', true);
    clearClientCache();
    await apiGet('/api/tasks', true);
    expect(statuses).toEqual([200, 200]);
  });
});

describe('startup prefetch', () => {
  const entry = (data: unknown) => ({ data, etag: '"x"' });
  const urls = ['/api/classes', '/api/homework', '/api/exams', '/api/tasks', '/api/disruptions', '/api/settings'];

  it('serves every dashboard request from one fetch', async () => {
    const fetch = vi.fn(async () => Response.json(Object.fromEntries(urls.map((u) => [u, entry(u)]))));
    vi.stubGlobal('fetch', fetch);
    prefetchAppData();
    expect(await Promise.all(urls.map((u) => apiGet(u)))).toEqual(urls);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('falls back to the individual requests when the bundle fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (
      url === '/api/bootstrap' ? new Response('', { status: 500 }) : Response.json(url)
    )));
    prefetchAppData();
    expect(await apiGet('/api/tasks')).toBe('/api/tasks');
  });

  it('does not refill the cache after a sign-out', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (
      url === '/api/bootstrap' ? Response.json(Object.fromEntries(urls.map((u) => [u, entry('old')]))) : Response.json('new')
    )));
    prefetchAppData();
    const stale = apiGet('/api/tasks');
    clearClientCache();
    await stale;
    expect(await apiGet('/api/tasks')).toBe('new');
  });
});
