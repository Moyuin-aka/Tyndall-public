import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorker } from './worker.js';

const NOW = Date.parse('2026-10-14T15:00:00Z');
const link = (id = 'bookmark', overrides = {}) => ({
  id, createdAt: '2026-10-14T03:42:23Z', title: 'Title', note: 'private note', tags: ['private tag'],
  content: { type: 'link', url: `https://example.com/${id}`, favicon: 'https://example.com/favicon.ico', htmlContent: 'private html' },
  ...overrides,
});

function setup(overrides = {}) {
  let time = NOW;
  let handler = () => Response.json({ bookmarks: [link()], nextCursor: null });
  const calls = [];
  const stored = new Map();
  const limits = [];
  const env = {
    KARAKEEP_URL: 'https://marks.example', KARAKEEP_API_KEY: 'private-key',
    BOOKMARK_RATE_LIMITER: { async limit({ key }) { limits.push(key); return { success: true }; } },
    ...overrides,
  };
  const worker = createWorker({
    now: () => time,
    getCache: () => ({
      async match(key) { const entry = stored.get(key.url); return entry && entry.expires > time ? entry.response.clone() : undefined; },
      async put(key, response) {
        stored.set(key.url, { response: response.clone(), expires: time + Number(response.headers.get('Cache-Control').match(/max-age=(\d+)/)[1]) * 1000 });
      },
    }),
    fetchImpl: async (url, init) => { calls.push({ url, init }); return handler(url, init); },
  });
  return {
    calls, stored, limits, env,
    setHandler(fn) { handler = fn; },
    advance(ms) { time += ms; },
    request(path = '/bookmarks', init = {}, requestEnv = env, ctx) {
      return worker.fetch(new Request(`https://api.example.com${path}`, {
        ...init, headers: { Origin: 'https://example.com', 'CF-Connecting-IP': '192.0.2.1', ...init.headers },
      }), requestEnv, ctx);
    },
  };
}

test('bookmarks need no Beszel configuration and expose only public display fields', async () => {
  const app = setup();
  const response = await app.request('/bookmarks', { headers: { Authorization: 'visitor-key', Cookie: 'visitor-cookie' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'https://example.com');
  const text = await response.text();
  for (const secret of ['private-key', 'private note', 'private tag', 'private html', 'visitor-key', 'visitor-cookie']) assert.ok(!text.includes(secret));
  const data = JSON.parse(text);
  assert.deepEqual(Object.keys(data.bookmarks[0]).sort(), ['createdAt', 'favicon', 'id', 'title', 'url']);
  assert.equal(data.stale, false);
  assert.equal(app.calls[0].init.headers.Authorization, 'Bearer private-key');
  assert.equal(app.calls[0].init.headers.Cookie, undefined);
  assert.equal(app.calls[0].init.redirect, 'manual');
  assert.ok(app.calls[0].init.signal instanceof AbortSignal);
  assert.equal(new URL(app.calls[0].url).searchParams.get('includeContent'), 'false');
});

test('caches across allowed origins without storing CORS or credentials', async () => {
  const app = setup();
  await app.request();
  const response = await app.request('/bookmarks/', { headers: { Origin: 'http://localhost:4321' } });
  assert.equal(app.calls.length, 1);
  assert.match(response.headers.get('Server-Timing'), /HIT/);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'http://localhost:4321');
  const cached = [...app.stored.values()][0].response;
  assert.equal(cached.headers.get('Access-Control-Allow-Origin'), null);
  assert.ok(!(await cached.clone().text()).includes('private'));
  assert.ok(![...app.stored.keys()][0].includes('private-key'));
});

test('stale response returns immediately, refreshes in the background and keeps its original time', async () => {
  const app = setup();
  const first = await (await app.request()).json();
  app.advance(301_000);
  app.setHandler(() => Response.json({ bookmarks: [link('new')], nextCursor: null }));
  const pending = [];
  const response = await app.request('/bookmarks', {}, app.env, { waitUntil(promise) { pending.push(promise); } });
  const stale = await response.json();
  assert.equal(stale.stale, true);
  assert.equal(stale.updatedAt, first.updatedAt);
  assert.equal(stale.bookmarks[0].id, 'bookmark');
  await Promise.all(pending);
  const fresh = await (await app.request()).json();
  assert.equal(fresh.stale, false);
  assert.equal(fresh.bookmarks[0].id, 'new');
  assert.notEqual(fresh.updatedAt, first.updatedAt);
});

test('failed refresh preserves the last good snapshot, then expires after one hour', async () => {
  const app = setup();
  const first = await (await app.request()).json();
  app.advance(301_000);
  app.setHandler(() => new Response('private upstream failure', { status: 503 }));
  const stale = await (await app.request()).json();
  assert.equal(stale.stale, true);
  assert.equal(stale.updatedAt, first.updatedAt);
  assert.deepEqual(stale.bookmarks, first.bookmarks);
  app.advance(3600_000);
  const response = await app.request();
  assert.equal(response.status, 502);
  assert.ok(!(await response.text()).includes('private upstream failure'));
});

test('a configured publication list is fixed server-side and cannot reuse all-bookmark cache', async () => {
  const app = setup();
  await app.request();
  const scoped = { ...app.env, KARAKEEP_LIST_ID: 'lab-list' };
  assert.equal((await app.request('/bookmarks', {}, scoped)).status, 200);
  assert.equal(new URL(app.calls[1].url).pathname, '/api/v1/lists/lab-list/bookmarks');
  await app.request('/bookmarks', {}, { ...scoped, KARAKEEP_API_KEY: 'rotated-key' });
  assert.equal(app.calls.length, 3);
  assert.equal(app.calls[2].init.headers.Authorization, 'Bearer rotated-key');
});

test('reads additional pages for 12 links, excludes unsafe links and deduplicates IDs', async () => {
  const app = setup();
  app.setHandler((url) => {
    const cursor = new URL(url).searchParams.get('cursor');
    return Response.json(cursor ? {
      bookmarks: [link('same'), ...Array.from({ length: 15 }, (_, i) => link(`link-${i}`))], nextCursor: null,
    } : {
      bookmarks: [{ content: { type: 'text' } }, link('bad', { content: { type: 'link', url: 'javascript:alert(1)' } }), link('same', { title: null, content: { type: 'link', title: 'Crawled title', url: 'https://example.com/same', favicon: 'data:image/svg+xml,unsafe' } })],
      nextCursor: 'second',
    });
  });
  const data = await (await app.request()).json();
  assert.equal(data.bookmarks.length, 12);
  assert.equal(data.bookmarks[0].title, 'Crawled title');
  assert.equal(data.bookmarks[0].favicon, null);
  assert.equal(new Set(data.bookmarks.map((b) => b.id)).size, 12);
  assert.equal(app.calls.length, 2);
  assert.equal(new URL(app.calls[1].url).searchParams.get('cursor'), 'second');
});

test('empty collection is a successful empty snapshot', async () => {
  const app = setup();
  app.setHandler(() => Response.json({ bookmarks: [], nextCursor: null }));
  assert.deepEqual((await (await app.request()).json()).bookmarks, []);
});

test('rejects malformed payloads and repeated cursors without caching partial results', async () => {
  for (const payload of [{}, { bookmarks: [], nextCursor: 'loop' }, { bookmarks: [link('', {})], nextCursor: null }]) {
    const app = setup();
    app.setHandler(() => Response.json(payload));
    assert.equal((await app.request()).status, 502);
    assert.equal(app.stored.size, 0);
  }
  const app = setup();
  app.setHandler(() => Response.json({ bookmarks: [{ content: { type: 'text' } }], nextCursor: 'loop' }));
  assert.equal((await app.request()).status, 502);
  assert.equal(app.calls.length, 2);
});

test('retries only transient failures; rejects auth errors and redirects without leaking response bodies', async () => {
  for (const status of [401, 403, 302, 429, 503]) {
    const app = setup();
    app.setHandler(() => new Response('private error', { status, headers: { Location: 'https://evil.example' } }));
    const response = await app.request();
    assert.equal(response.status, 502);
    assert.equal(app.calls.length, [429, 503].includes(status) ? 2 : 1);
    assert.ok(!(await response.text()).includes('private error'));
    assert.equal(app.stored.size, 0);
  }
});

test('network failure retries once and never destroys warm cache', async () => {
  const app = setup();
  await app.request();
  app.advance(301_000);
  app.setHandler(() => { throw new Error('private network detail'); });
  assert.equal((await (await app.request()).json()).stale, true);
  assert.equal(app.calls.length, 3);
});

test('requires only Karakeep credentials, a safe origin and the independent limiter', async () => {
  for (const override of [{ KARAKEEP_API_KEY: '' }, { BOOKMARK_RATE_LIMITER: undefined }, { KARAKEEP_URL: 'http://marks.example' }, { KARAKEEP_URL: 'invalid' }, { KARAKEEP_URL: 'https://user:password@marks.example' }, { KARAKEEP_LIST_ID: '../private' }]) {
    const app = setup(override);
    assert.equal((await app.request()).status, 503);
    assert.equal(app.calls.length, 0);
  }
});

test('read-only routes reject user-selected upstreams, disallowed origins, lookalikes and writes', async () => {
  const app = setup();
  for (const [path, init, status] of [
    ['/bookmarks?url=https://evil.example', {}, 400], ['/bookmarks?listId=private', {}, 400],
    ['/bookmarks', { method: 'POST' }, 405], ['/bookmarks/extra', {}, 404],
    ['/bookmarks', { headers: { Origin: 'https://evil.example' } }, 403],
  ]) assert.equal((await app.request(path, init)).status, status);
  assert.equal((await app.request('/bookmarks', { method: 'OPTIONS', headers: { 'Access-Control-Request-Method': 'GET' } })).status, 204);
  assert.equal((await app.request('/bookmarks', { method: 'OPTIONS', headers: { 'Access-Control-Request-Method': 'POST' } })).status, 403);
  assert.equal(app.calls.length, 0);
  assert.equal((await app.request('/bookmarks', { headers: { Origin: '' } })).status, 200);
});

test('visitor and refresh limits are separate from the existing server limiter', async () => {
  for (const blocked of ['lab-bookmark-ip:', 'lab-karakeep-refresh']) {
    const app = setup({ BOOKMARK_RATE_LIMITER: { async limit({ key }) { return { success: !key.startsWith(blocked) }; } } });
    assert.equal((await app.request()).status, 429);
    assert.equal(app.calls.length, 0);
  }
});
