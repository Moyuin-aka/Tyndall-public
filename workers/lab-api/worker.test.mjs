import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorker } from './worker.js';

const ID = 'aaaaaaaaaaaaaaa';
const OTHER_ID = 'bbbbbbbbbbbbbbb';
const NOW = Date.parse('2026-09-29T12:00:00Z');

function setup(overrides = {}) {
  let currentTime = NOW;
  const calls = [];
  const stored = new Map();
  const limits = [];
  const env = {
    BESZEL_URL: 'https://monitor.example',
    BESZEL_EMAIL: 'readonly@example.com',
    BESZEL_PASSWORD: 'server-secret',
    BESZEL_BYPASS_SECRET: 'bypass-secret',
    SERVER_RATE_LIMITER: { async limit({ key }) { limits.push(key); return { success: true }; } },
    ...overrides,
  };
  let handler = async (url, init) => {
    if (url.startsWith('https://monitor.example/') && init.headers?.['Content-Type'] !== 'application/json') {
      return Response.json({ message: 'Unsupported Content-Type.' }, { status: 400 });
    }
    if (url.includes('/auth-with-password')) {
      return Response.json({ token: 'private-token', record: { email: 'private@example.com' } });
    }
    if (url.includes('/systems/records')) {
      if (new URL(url).pathname === `/api/collections/systems/records/${ID}`) return Response.json({ id: ID });
      return Response.json({ page: 1, totalPages: 1, items: [
        { id: ID, name: 'Public server', status: 'up', updated: new Date(currentTime).toISOString(), host: '10.0.0.1', info: { cpu: 5, mp: 20, dp: 30, privateKey: 'private' } },
      ] });
    }
    if (url.includes('/system_stats/records')) {
      return Response.json({ items: [
        { created: '2026-09-29T11:50:00Z', stats: { cpu: 3, mp: 19, dp: 30, containers: ['secret'] } },
        { created: '2026-09-29T11:40:00Z', stats: { cpu: null, mp: 'invalid', dp: 29 } },
      ] });
    }
    return new Response('books response', { headers: { 'Access-Control-Allow-Origin': '*' } });
  };
  const cache = {
    async match(key) {
      const entry = stored.get(key.url);
      return entry && entry.expires > currentTime ? entry.response.clone() : undefined;
    },
    async put(key, response) {
      const seconds = Number(response.headers.get('Cache-Control')?.match(/max-age=(\d+)/)?.[1] || 60);
      stored.set(key.url, { response: response.clone(), expires: currentTime + seconds * 1000 });
    },
  };
  const worker = createWorker({
    now: () => currentTime,
    getCache: () => cache,
    fetchImpl: async (input, init = {}) => {
      const url = input instanceof Request ? input.url : String(input);
      calls.push({ url, init, input });
      return handler(url, init);
    },
  });
  return {
    env, calls, limits, stored, cache,
    defaultHandler: handler,
    setHandler(fn) { handler = fn; },
    advance(ms) { currentTime += ms; },
    request(path = '/servers', init = {}, requestEnv = env, ctx = undefined) {
      return worker.fetch(new Request(`https://api.example.com${path}`, {
        ...init,
        headers: { Origin: 'https://example.com', 'CF-Connecting-IP': '192.0.2.1', ...init.headers },
      }), requestEnv, ctx);
    },
  };
}

test('publishes visible systems without an ID setting; credentials and private fields stay upstream', async () => {
  const app = setup();
  const response = await app.request('/servers', { headers: { Authorization: 'visitor-token', Cookie: 'visitor-cookie', 'X-CI-Bypass': 'visitor-bypass' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'https://example.com');
  const body = await response.text();
  for (const secret of ['private-token', 'server-secret', 'bypass-secret', 'visitor-token', '10.0.0.1', 'Private server', 'containers', 'privateKey']) assert.ok(!body.includes(secret));
  const data = JSON.parse(body);
  assert.equal(data.systems.length, 1);
  assert.equal(data.systems[0].history[0].cpu, null);
  assert.equal(data.systems[0].history[0].mem, null);
  assert.equal(data.systems[0].status, 'up');
  assert.equal(app.calls[0].url, 'https://monitor.example/api/collections/users/auth-with-password');
  assert.deepEqual(JSON.parse(app.calls[0].init.body), { identity: app.env.BESZEL_EMAIL, password: app.env.BESZEL_PASSWORD });
  for (const { init } of app.calls) {
    assert.equal(init.redirect, 'manual');
    assert.equal(init.headers['Content-Type'], 'application/json');
    assert.equal(init.headers.Cookie, undefined);
    assert.equal(init.headers['X-CI-Bypass'], 'bypass-secret');
  }
  assert.equal(app.calls[1].init.headers.Authorization, 'private-token');
  assert.equal(app.calls.length, 3);
});

test('reuses sanitized cache across allowed origins and token across refreshes', async () => {
  const app = setup();
  await app.request();
  const cached = await app.request('/servers/', { headers: { Origin: 'http://localhost:4321' } });
  assert.equal(app.calls.length, 3);
  assert.equal(cached.headers.get('Access-Control-Allow-Origin'), 'http://localhost:4321');
  assert.equal(cached.headers.get('Cache-Control'), 'no-store');
  const entry = [...app.stored.values()][0].response;
  assert.equal(entry.headers.get('Access-Control-Allow-Origin'), null);
  assert.ok(!(await entry.clone().text()).includes('private-token'));
  app.advance(61_000);
  await app.request();
  assert.equal(app.calls.filter(({ url }) => url.includes('/auth-with-password')).length, 1);
  assert.equal(app.calls.length, 5);
});

test('rejects removed routes, prefix lookalikes, writes and arbitrary queries without upstream I/O', async () => {
  const app = setup();
  for (const path of ['/memos', '/twikoo', '/bookshelf', '/servers/admin', '/__lab_cache/v1/x']) assert.equal((await app.request(path)).status, 404);
  assert.equal((await app.request('/servers', { method: 'POST' })).status, 405);
  assert.equal((await app.request('/servers?url=https://evil.example')).status, 400);
  assert.equal(app.calls.length, 0);
});

test('disallowed origins are rejected even with a warm cache; public clients need no token', async () => {
  const app = setup();
  await app.request();
  const denied = await app.request('/servers', { headers: { Origin: 'https://evil.example' } });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('Access-Control-Allow-Origin'), null);
  const direct = await app.request('/servers', { headers: { Origin: '' } });
  assert.equal(direct.status, 200);
  assert.equal(direct.headers.get('Access-Control-Allow-Origin'), null);
  assert.equal(app.calls.length, 3);
});

test('preflight is route-specific and performs no login', async () => {
  const app = setup();
  assert.equal((await app.request('/servers', { method: 'OPTIONS', headers: { 'Access-Control-Request-Method': 'GET' } })).status, 204);
  assert.equal((await app.request('/servers', { method: 'OPTIONS', headers: { 'Access-Control-Request-Method': 'POST' } })).status, 403);
  assert.equal((await app.request('/servers', { method: 'OPTIONS', headers: { 'Access-Control-Request-Headers': 'x-ci-bypass' } })).status, 403);
  assert.equal(app.calls.length, 0);
});

test('preserves books proxy and query without injecting Beszel secrets', async () => {
  const app = setup();
  const response = await app.request('/books/opds?search=test');
  assert.equal(await response.text(), 'books response');
  assert.equal(app.calls[0].url, 'https://books.example.com/opds?search=test');
  assert.equal(app.calls[0].init.redirect, 'manual');
  assert.equal(app.calls[0].input.headers.get('X-CI-Bypass'), null);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'https://example.com');
});

test('expired token is replaced once, without exposing it', async () => {
  const app = setup();
  let authCount = 0;
  app.setHandler(async (url, init) => {
    if (url.includes('/auth-with-password')) return Response.json({ token: ++authCount === 1 ? 'expired-token' : 'fresh-token' });
    if (init.headers.Authorization === 'expired-token') return new Response('private upstream error', { status: 401 });
    return app.defaultHandler(url, init);
  });
  const response = await app.request();
  assert.equal(response.status, 200);
  assert.equal(authCount, 2);
  assert.ok(!(await response.text()).includes('token'));
});

test('repeated auth rejection stops retrying and does not cache errors', async () => {
  const app = setup();
  app.setHandler((url, init) => url.includes('/auth-with-password') ? app.defaultHandler(url, init) : new Response('secret error', { status: 401 }));
  const response = await app.request();
  assert.equal(response.status, 502);
  assert.equal(app.calls.length, 4);
  assert.equal(app.stored.size, 0);
  assert.ok(!(await response.text()).includes('secret error'));
});

test('redirects and malformed upstream data fail closed', async () => {
  for (const upstream of [() => new Response(null, { status: 302, headers: { Location: 'https://evil.example' } }), () => new Response('<html>Access login</html>')]) {
    const app = setup();
    app.setHandler(upstream);
    const response = await app.request();
    assert.equal(response.status, 502);
    assert.equal(app.calls.length, 1);
    assert.equal(app.stored.size, 0);
    assert.ok(!(await response.text()).includes('evil.example'));
  }
});

test('stale metrics are marked unknown and keep their original sample timestamp', async () => {
  const app = setup();
  app.setHandler(async (url, init) => {
    const response = await app.defaultHandler(url, init);
    if (!url.includes('/systems/records')) return response;
    const body = await response.json();
    body.items[0].updated = '2026-07-18T00:00:00Z';
    return Response.json(body);
  });
  const data = await (await app.request()).json();
  assert.equal(data.systems[0].status, 'unknown');
  assert.equal(data.systems[0].stale, true);
  assert.equal(data.systems[0].updated, '2026-07-18T00:00:00.000Z');
});

test('an account with no visible systems returns an empty list', async () => {
  const app = setup();
  app.setHandler((url, init) => url.includes('/systems/records') ? Response.json({ page: 1, totalPages: 0, items: [] }) : app.defaultHandler(url, init));
  const response = await app.request();
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).systems, []);
  assert.equal(app.calls.length, 2);
});

test('requires credentials and rate limit binding', async () => {
  for (const env of [{ BESZEL_EMAIL: '' }, { BESZEL_PASSWORD: '' }, { SERVER_RATE_LIMITER: undefined }, { BESZEL_URL: 'http://monitor.example' }, { CF_ACCESS_CLIENT_ID: 'partial' }]) {
    const app = setup(env);
    assert.equal((await app.request()).status, 503);
    assert.equal(app.calls.length, 0);
  }
});

test('rate limits visitor traffic and upstream refreshes separately', async () => {
  for (const blocked of ['lab-ip:', 'lab-beszel-refresh']) {
    const app = setup({ SERVER_RATE_LIMITER: { limit: async ({ key }) => ({ success: !key.startsWith(blocked) }) } });
    const response = await app.request();
    assert.equal(response.status, 429);
    assert.equal(response.headers.get('Retry-After'), '60');
    assert.equal(app.calls.length, 0);
  }
});

test('switching the account cannot reuse another account snapshot', async () => {
  const app = setup();
  await app.request();
  app.setHandler(async (url, init) => {
    const response = await app.defaultHandler(url, init);
    if (!url.includes('/systems/records')) return response;
    const body = await response.json();
    body.items[0].id = OTHER_ID;
    return Response.json(body);
  });
  const response = await app.request('/servers', {}, { ...app.env, BESZEL_EMAIL: 'another@example.com' });
  const data = await response.json();
  assert.equal(data.systems.length, 1);
  assert.equal(data.systems[0].id, OTHER_ID);
  assert.equal(app.calls.length, 6);
  assert.equal(JSON.parse(app.calls[3].init.body).identity, 'another@example.com');
});

test('loads all pages without an ID filter and fetches history for every visible system', async () => {
  const app = setup({ BESZEL_SYSTEM_IDS: 'obsolete-value-is-ignored' });
  app.setHandler(async (url, init) => {
    if (!url.includes('/systems/records')) return app.defaultHandler(url, init);
    const params = new URL(url).searchParams;
    assert.equal(params.has('filter'), false);
    const page = Number(params.get('page'));
    return Response.json({ page, totalPages: 2, items: [{ id: page === 1 ? ID : OTHER_ID, name: `Server ${page}`, status: 'up', updated: new Date(NOW).toISOString() }] });
  });
  const response = await app.request();
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).systems.map((system) => system.id), [ID, OTHER_ID]);
  assert.equal(app.calls.filter(({ url }) => url.includes('/system_stats/records')).length, 2);
  assert.equal(app.calls.length, 5);
});

test('sharing changes are reflected after cache expiry without editing Worker settings', async () => {
  const app = setup();
  await app.request();
  app.setHandler(async (url, init) => {
    const response = await app.defaultHandler(url, init);
    if (!url.includes('/systems/records')) return response;
    const data = await response.json();
    data.items = [{ ...data.items[0], id: OTHER_ID, name: 'Newly shared server' }];
    return Response.json(data);
  });
  assert.equal((await (await app.request()).json()).systems[0].id, ID);
  app.advance(61_000);
  assert.equal((await (await app.request()).json()).systems[0].id, OTHER_ID);
});

test('invalid pagination and record IDs fail without returning a partial list', async () => {
  for (const payload of [
    { page: 1, items: [] },
    { page: 1, totalPages: 2, items: [] },
    { page: 1, totalPages: 1, items: [{ id: "x' || true" }] },
  ]) {
    const app = setup();
    app.setHandler((url, init) => url.includes('/systems/records') ? Response.json(payload) : app.defaultHandler(url, init));
    assert.equal((await app.request()).status, 502);
    assert.equal(app.stored.size, 0);
    assert.equal(app.calls.length, 2);
  }
});

test('cache write failure still returns fresh data', async () => {
  const app = setup();
  app.cache.put = async () => { throw new Error('cache unavailable'); };
  assert.equal((await app.request()).status, 200);
});

test('history failures preserve live metrics and are explicitly marked unavailable', async () => {
  const app = setup();
  app.setHandler((url, init) => url.includes('/system_stats/')
    ? new Response('sensitive backend details', { status: 400 })
    : app.defaultHandler(url, init));
  const response = await app.request();
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.systems[0].status, 'up');
  assert.equal(data.systems[0].cpu, 5);
  assert.deepEqual(data.systems[0].history, []);
  assert.equal(data.systems[0].historyUnavailable, true);
  assert.ok(!JSON.stringify(data).includes('sensitive backend details'));
  assert.equal(new URL(app.calls[2].url).searchParams.get('skipTotal'), '1');
});

test('systems failures still identify the stage and HTTP status', async () => {
  const app = setup();
  app.setHandler((url, init) => url.includes('/systems/records')
    ? new Response('private upstream body', { status: 403 })
    : app.defaultHandler(url, init));
  const response = await app.request();
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: 'beszel_request_failed', stage: 'systems', upstreamStatus: 403 });
});

test('an intermittent history rejection is retried once and restores the chart', async () => {
  const app = setup();
  let attempts = 0;
  app.setHandler((url, init) => url.includes('/system_stats/') && attempts++ === 0
    ? Response.json({ message: 'Something went wrong while processing your request.' }, { status: 400 })
    : app.defaultHandler(url, init));
  const response = await app.request();
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(attempts, 2);
  assert.equal(data.systems[0].historyUnavailable, false);
  assert.equal(data.systems[0].history.length, 2);
});

test('current metrics return without making or waiting for any history request', async () => {
  const app = setup();
  app.setHandler((url, init) => {
    assert.ok(!url.includes('/system_stats/'), 'history must not block current metrics');
    return app.defaultHandler(url, init);
  });
  const response = await app.request('/servers/current');
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.systems[0].cpu, 5);
  assert.equal(data.systems[0].historyLoaded, false);
  assert.deepEqual(data.systems[0].history, []);
  assert.equal(app.calls.length, 2);
});

test('history is fetched only for the requested visible system', async () => {
  const app = setup();
  const response = await app.request(`/servers/history/${ID}`);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.id, ID);
  assert.equal(data.history.length, 2);
  assert.equal(app.calls.length, 3);
  assert.equal(new URL(app.calls[1].url).pathname, `/api/collections/systems/records/${ID}`);
  assert.ok(new URL(app.calls[2].url).searchParams.get('filter').includes(ID));
});

test('single-system history enforces visibility and keeps its cache separate from current metrics', async () => {
  const app = setup();
  await app.request('/servers/current');
  app.setHandler((url, init) => new URL(url).pathname === `/api/collections/systems/records/${OTHER_ID}`
    ? new Response('not visible', { status: 404 }) : app.defaultHandler(url, init));
  const response = await app.request(`/servers/history/${OTHER_ID}`);
  assert.equal(response.status, 404);
  assert.ok(!app.calls.some(({ url }) => url.includes('/system_stats/')));
  assert.equal((await app.request('/servers/current')).status, 200);
});

test('the fast current endpoint retries a transient records error once', async () => {
  const app = setup();
  let attempts = 0;
  app.setHandler((url, init) => url.includes('/systems/records') && attempts++ === 0
    ? Response.json({ message: 'Something went wrong while processing your request.' }, { status: 400 })
    : app.defaultHandler(url, init));
  const response = await app.request('/servers/current');
  assert.equal(response.status, 200);
  assert.equal(attempts, 2);
  assert.equal((await response.json()).systems.length, 1);
  assert.ok(!app.calls.some(({ url }) => url.includes('/system_stats/')));
});

test('an aged current snapshot returns immediately while its refresh runs in the background', async () => {
  const app = setup();
  const original = await (await app.request('/servers/current')).json();
  app.advance(61_000);
  let complete;
  app.setHandler((url, init) => url.includes('/systems/records')
    ? new Promise((resolve) => { complete = resolve; }) : app.defaultHandler(url, init));
  const work = [];
  const response = await app.request('/servers/current', {}, app.env, { waitUntil: (promise) => work.push(promise) });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Server-Timing'), /STALE/);
  assert.deepEqual(await response.json(), original);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(complete, 'background refresh started without delaying the cached response');
  const refreshed = await app.defaultHandler('https://monitor.example/api/collections/systems/records', { headers: { 'Content-Type': 'application/json' } });
  const data = await refreshed.json(); data.items[0].info.cpu = 9;
  complete(Response.json(data));
  await Promise.all(work);
  const next = await app.request('/servers/current');
  assert.match(next.headers.get('Server-Timing'), /HIT/);
  assert.equal((await next.json()).systems[0].cpu, 9);
});

test('background refresh failure preserves the last sample rather than forging a fresh timestamp', async () => {
  const app = setup();
  const original = await (await app.request('/servers/current')).json();
  app.advance(61_000);
  app.setHandler(() => new Response('unavailable', { status: 503 }));
  const work = [];
  const response = await app.request('/servers/current', {}, app.env, { waitUntil: (promise) => work.push(promise) });
  await Promise.all(work);
  assert.equal((await response.json()).updatedAt, original.updatedAt);
  app.advance(241_000);
  assert.equal((await app.request('/servers/current')).status, 502);
});

test('a sample that expires inside a cached snapshot stops being reported as online', async () => {
  const app = setup();
  app.setHandler(async (url, init) => {
    const response = await app.defaultHandler(url, init);
    if (!url.includes('/systems/records')) return response;
    const data = await response.json();
    data.items[0].updated = new Date(NOW - 240_000).toISOString();
    return Response.json(data);
  });
  const original = await (await app.request('/servers/current')).json();
  assert.equal(original.systems[0].status, 'up');
  app.advance(61_000);
  app.setHandler(() => new Response(null, { status: 503 }));
  const work = [];
  const response = await app.request('/servers/current', {}, app.env, { waitUntil: (promise) => work.push(promise) });
  const data = await response.json();
  await Promise.all(work);
  assert.equal(data.systems[0].status, 'unknown');
  assert.equal(data.systems[0].stale, true);
  assert.equal(data.systems[0].updated, original.systems[0].updated);
  assert.equal(data.updatedAt, original.updatedAt);
});
