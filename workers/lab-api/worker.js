// Cloudflare Worker serving the Lab API (/books, /servers, /bookmarks).
// Configure ALLOW_ORIGINS, BESZEL_URL, KARAKEEP_URL, and BOOKS_URL via wrangler.toml or Worker variables.
const DEFAULT_ALLOW_ORIGINS = [
  'https://example.com',
  'https://api.example.com',
  'http://localhost:4321',
];

function allowedOrigins(env) {
  if (typeof env?.ALLOW_ORIGINS === 'string' && env.ALLOW_ORIGINS.trim()) {
    return new Set(env.ALLOW_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean));
  }
  return new Set(DEFAULT_ALLOW_ORIGINS);
}
const CACHE_SECONDS = 60;
const STALE_MS = 5 * 60 * 1000;
const BOOK_METHODS = 'GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS';
const SERVER_METHODS = 'GET,OPTIONS';
const BOOKMARK_FRESH_SECONDS = 300;
const BOOKMARK_RETENTION_SECONDS = 3600;
const BOOKMARK_LIMIT = 12;

class ApiError extends Error {
  constructor(status, code, details = {}) {
    super(code);
    this.status = status;
    this.details = details;
  }
}

function json(body, status = 200, headers = {}) {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers },
  });
}

function cors(response, origin, methods, allowSet) {
  const result = new Response(response.body, response);
  // Never inherit permissive CORS headers from a proxied response.
  for (const name of [...result.headers.keys()]) {
    if (name.toLowerCase().startsWith('access-control-')) result.headers.delete(name);
  }
  result.headers.append('Vary', 'Origin');
  if (allowSet.has(origin)) {
    result.headers.set('Access-Control-Allow-Origin', origin);
    result.headers.set('Access-Control-Allow-Methods', methods);
    result.headers.set('Access-Control-Allow-Headers', 'Content-Type,Authorization');
  }
  return result;
}

function configuration(env) {
  const base = new URL(env.BESZEL_URL || 'https://servers.example.com');
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash || base.pathname !== '/') {
    throw new ApiError(503, 'invalid_configuration');
  }
  if (!env.BESZEL_EMAIL || !env.BESZEL_PASSWORD) {
    throw new ApiError(503, 'missing_or_invalid_configuration');
  }
  if (!env.SERVER_RATE_LIMITER?.limit) throw new ApiError(503, 'rate_limiter_not_configured');
  if (Boolean(env.CF_ACCESS_CLIENT_ID) !== Boolean(env.CF_ACCESS_CLIENT_SECRET)) {
    throw new ApiError(503, 'incomplete_access_configuration');
  }
  return { base: base.origin };
}

const metric = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
function timestamp(value) {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function publicUrl(value) {
  if (typeof value !== 'string' || value.length > 4096) return null;
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function bookmarkConfiguration(env) {
  let base;
  try { base = new URL(env.KARAKEEP_URL || 'https://marks.example.com'); }
  catch { throw new ApiError(503, 'invalid_karakeep_configuration'); }
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash || base.pathname !== '/') {
    throw new ApiError(503, 'invalid_karakeep_configuration');
  }
  if (!env.KARAKEEP_API_KEY) throw new ApiError(503, 'karakeep_not_configured');
  if (!env.BOOKMARK_RATE_LIMITER?.limit) throw new ApiError(503, 'bookmark_rate_limiter_not_configured');
  if (env.KARAKEEP_LIST_ID && !/^[a-zA-Z0-9_-]{1,100}$/.test(env.KARAKEEP_LIST_ID)) {
    throw new ApiError(503, 'invalid_karakeep_configuration');
  }
  return { base: base.origin, listId: env.KARAKEEP_LIST_ID || '' };
}

// Dependency injection keeps tests offline. No SDK or build step is required.
export function createWorker({ fetchImpl = (...args) => fetch(...args), getCache = () => caches.default, now = () => Date.now() } = {}) {
  // Only token strings and expiry timestamps are reused across requests, never I/O promises.
  const sessions = new WeakMap();

  async function collectBookmarks(env, config) {
    const deadline = Date.now() + 15_000;
    const bookmarks = new Map();
    const cursors = new Set();
    let cursor = '';
    for (let page = 0; page < 5; page++) {
      const query = new URLSearchParams({ limit: '50', includeContent: 'false', sortOrder: 'desc' });
      if (cursor) query.set('cursor', cursor);
      const endpoint = config.listId ? `/api/v1/lists/${config.listId}/bookmarks` : '/api/v1/bookmarks';
      let data;
      for (let attempt = 0; attempt < 2; attempt++) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new ApiError(502, 'karakeep_unavailable');
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), Math.min(5000, remaining));
        try {
          const response = await fetchImpl(`${config.base}${endpoint}?${query}`, {
            headers: { Authorization: `Bearer ${env.KARAKEEP_API_KEY}`, Accept: 'application/json' },
            redirect: 'manual', signal: controller.signal,
          });
          if (!response.ok) {
            await response.body?.cancel();
            if (attempt === 0 && (response.status === 429 || response.status >= 500)) continue;
            throw new ApiError(502, 'karakeep_request_failed', { stage: 'bookmarks', upstreamStatus: response.status });
          }
          try { data = await response.json(); }
          catch { throw new ApiError(502, 'invalid_karakeep_response'); }
          break;
        } catch (error) {
          if (error instanceof ApiError) throw error;
          if (attempt === 1) throw new ApiError(502, 'karakeep_unavailable');
        } finally { clearTimeout(timeout); }
      }
      if (!data || !Array.isArray(data.bookmarks) || data.bookmarks.length > 50
        || !(data.nextCursor === null || typeof data.nextCursor === 'string')) {
        throw new ApiError(502, 'invalid_karakeep_response');
      }
      for (const item of data.bookmarks) {
        if (!item || !item.content || typeof item.content.type !== 'string') throw new ApiError(502, 'invalid_karakeep_response');
        if (item.content.type !== 'link') continue;
        const url = publicUrl(item.content.url);
        if (!url) continue;
        const createdAt = timestamp(item.createdAt);
        if (typeof item.id !== 'string' || !item.id || item.id.length > 100 || !createdAt) {
          throw new ApiError(502, 'invalid_karakeep_response');
        }
        const title = [item.title, item.content.title].find((value) => typeof value === 'string' && value.trim());
        if (!bookmarks.has(item.id)) bookmarks.set(item.id, {
          id: item.id, title: title ? title.slice(0, 500) : url, url,
          favicon: publicUrl(item.content.favicon), createdAt,
        });
        if (bookmarks.size === BOOKMARK_LIMIT) break;
      }
      if (bookmarks.size === BOOKMARK_LIMIT || !data.nextCursor) {
        return { updatedAt: new Date(now()).toISOString(), stale: false, bookmarks: [...bookmarks.values()] };
      }
      if (!data.bookmarks.length || data.nextCursor.length > 1000 || cursors.has(data.nextCursor)) {
        throw new ApiError(502, 'invalid_karakeep_pagination');
      }
      cursors.add(data.nextCursor);
      cursor = data.nextCursor;
    }
    throw new ApiError(502, 'karakeep_pagination_limit');
  }

  async function bookmarks(request, env, ctx) {
    const config = bookmarkConfiguration(env);
    const limiter = env.BOOKMARK_RATE_LIMITER;
    if (!(await limiter.limit({ key: `lab-bookmark-ip:${request.headers.get('CF-Connecting-IP') || 'unknown'}` })).success) {
      return json({ error: 'rate_limited' }, 429, { 'Retry-After': '60' });
    }
    // Credential rotation and publication-scope changes cannot reuse an old snapshot.
    const scope = JSON.stringify([config.base, config.listId, env.KARAKEEP_API_KEY]);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(scope));
    const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const key = new Request(`${new URL(request.url).origin}/__lab_cache/bookmarks/v1/${hash}`);
    const cache = getCache();
    const refresh = async () => {
      if (!(await limiter.limit({ key: 'lab-karakeep-refresh' })).success) throw new ApiError(429, 'refresh_rate_limited');
      const snapshot = await collectBookmarks(env, config);
      const write = cache.put(key, json(snapshot, 200, { 'Cache-Control': `public, max-age=${BOOKMARK_RETENTION_SECONDS}` })).catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(write);
      else await write;
      return json(snapshot, 200, { 'Server-Timing': 'cache;desc="MISS"' });
    };
    const cached = await cache.match(key);
    if (cached) {
      const snapshot = await cached.json();
      const age = now() - Date.parse(snapshot.updatedAt);
      if (age >= 0 && age < BOOKMARK_RETENTION_SECONDS * 1000) {
        const stale = age >= BOOKMARK_FRESH_SECONDS * 1000;
        if (stale) {
          if (ctx?.waitUntil) ctx.waitUntil(refresh().then(() => {}).catch((error) => {
            console.warn('Lab bookmark refresh deferred', error instanceof ApiError ? error.message : 'internal_error');
          }));
          else {
            try { return await refresh(); }
            catch { /* Keep the last successful sample time; never cache the failure. */ }
          }
        }
        return json({ ...snapshot, stale }, 200, { 'Server-Timing': `cache;desc="${stale ? 'STALE' : 'HIT'}"` });
      }
    }
    return refresh();
  }

  async function upstream(env, config, path, { token, body } = {}) {
    const stage = body ? 'authentication' : path.includes('/system_stats/') ? 'history' : 'systems';
    // Build fresh headers: visitor cookies, Authorization and query strings are never forwarded.
    // Beszel's API requires this Content-Type even for GET requests without a body.
    const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
    if (token) headers.Authorization = token;
    if (env.BESZEL_BYPASS_SECRET) headers['X-CI-Bypass'] = env.BESZEL_BYPASS_SECRET;
    if (env.CF_ACCESS_CLIENT_ID && env.CF_ACCESS_CLIENT_SECRET) {
      headers['CF-Access-Client-Id'] = env.CF_ACCESS_CLIENT_ID;
      headers['CF-Access-Client-Secret'] = env.CF_ACCESS_CLIENT_SECRET;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), stage === 'history' ? 3500 : 5000);
    try {
      const response = await fetchImpl(config.base + path, {
        method: body ? 'POST' : 'GET',
        headers,
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'manual', // Never send credentials through an upstream redirect.
        signal: controller.signal,
      });
      if (!response.ok) {
        if (stage === 'history') {
          // Keep backend diagnostics in private Worker logs, not the public payload.
          let message = '';
          try {
            const failure = await response.json();
            if (typeof failure.message === 'string') message = failure.message.slice(0, 180);
          } catch { /* Non-JSON gateway errors need only their HTTP status. */ }
          console.warn('Lab history request failed', { status: response.status, message });
        } else {
          await response.body?.cancel();
        }
        throw new ApiError(502, token && response.status === 401 ? 'token_expired' : 'beszel_request_failed', {
          stage, upstreamStatus: response.status,
        });
      }
      return await response.json();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(502, 'beszel_unavailable', { stage });
    } finally {
      clearTimeout(timeout);
    }
  }

  async function authenticate(env, config) {
    const previous = sessions.get(env);
    if (previous && previous.expires > now()) return previous.token;
    const data = await upstream(env, config, '/api/collections/users/auth-with-password', {
      body: { identity: env.BESZEL_EMAIL, password: env.BESZEL_PASSWORD },
    });
    if (typeof data.token !== 'string' || !data.token) throw new ApiError(502, 'beszel_auth_failed');
    // Conservative reuse window; an earlier upstream expiry triggers one reauthentication.
    sessions.set(env, { token: data.token, expires: now() + 5 * 60 * 1000 });
    return data.token;
  }

  async function readRecords(env, config, path, token, attempts = 2) {
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        return await upstream(env, config, path, { token });
      } catch (error) {
        // Retry only the observed intermittent query rejection, never credentials or permissions.
        if (error.details?.upstreamStatus !== 400 || attempt === attempts - 1) throw error;
        await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
      }
    }
  }

  async function historyFor(env, config, token, id) {
    const query = new URLSearchParams({
      perPage: '24', skipTotal: '1', sort: '-created', filter: `system='${id}' && type='10m'`,
    });
    const path = `/api/collections/system_stats/records?${query}`;
    try {
      const history = await readRecords(env, config, path, token);
      if (!Array.isArray(history.items)) throw new ApiError(502, 'invalid_beszel_response');
      return {
        historyLoaded: true,
        historyUnavailable: false,
        history: history.items.slice(0, 24).reverse().map((item) => ({
          at: timestamp(item.created), cpu: metric(item.stats?.cpu), mem: metric(item.stats?.mp), disk: metric(item.stats?.dp),
        })).filter((item) => item.at),
      };
    } catch (error) {
      if (error.message === 'token_expired') throw error;
      return { historyLoaded: true, historyUnavailable: true, history: [] };
    }
  }

  async function collect(env, config, token, includeHistory = true) {
    // Beszel's account permissions are the publication scope. Read every page.
    const visible = new Map();
    for (let page = 1; ; page++) {
      const query = new URLSearchParams({ page: String(page), perPage: '100', sort: 'name,id' });
      const data = await readRecords(env, config, `/api/collections/systems/records?${query}`, token, includeHistory ? 2 : 3);
      if (!Array.isArray(data.items) || data.page !== page || !Number.isSafeInteger(data.totalPages) || data.totalPages < 0) {
        throw new ApiError(502, 'invalid_beszel_response');
      }
      for (const system of data.items) {
        if (!system || typeof system.id !== 'string' || !/^[a-z0-9]{15}$/.test(system.id)) {
          throw new ApiError(502, 'invalid_beszel_response');
        }
        visible.set(system.id, system);
      }
      if (page >= data.totalPages) break;
      if (!data.items.length) throw new ApiError(502, 'invalid_beszel_pagination');
    }
    const loadSystem = async (system) => {
      const { id } = system;
      const history = includeHistory
        ? await historyFor(env, config, token, id)
        : { historyLoaded: false, historyUnavailable: false, history: [] };
      const updated = timestamp(system.updated);
      const stale = !updated || now() - Date.parse(updated) > STALE_MS || Date.parse(updated) > now() + 60_000;
      return {
        id,
        name: typeof system.name === 'string' ? system.name.slice(0, 100) : id,
        status: stale ? 'unknown' : ['up', 'down', 'paused', 'pending'].includes(system.status) ? system.status : 'unknown',
        cpu: metric(system.info?.cpu),
        mem: metric(system.info?.mp),
        disk: metric(system.info?.dp),
        updated,
        stale,
        ...history,
      };
    };
    const records = [...visible.values()];
    const systems = [];
    // Bound simultaneous history requests as the account's server list grows.
    for (let offset = 0; offset < records.length; offset += 4) {
      const results = await Promise.allSettled(records.slice(offset, offset + 4).map(loadSystem));
      const failure = results.find((result) => result.status === 'rejected');
      if (failure) throw failure.reason;
      systems.push(...results.map((result) => result.value));
    }
    return { updatedAt: new Date(now()).toISOString(), systems };
  }

  async function servers(request, env, mode, ctx) {
    const config = configuration(env);
    const limiter = env.SERVER_RATE_LIMITER;
    const { success } = await limiter.limit({ key: `lab-ip:${request.headers.get('CF-Connecting-IP') || 'unknown'}` });
    if (!success) return json({ error: 'rate_limited' }, 429, { 'Retry-After': '60' });

    const scope = JSON.stringify([config.base, env.BESZEL_EMAIL]);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(scope));
    const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const key = new Request(`${new URL(request.url).origin}/__lab_cache/v5/${hash}/${mode}`);
    const cache = getCache();

    const refresh = async () => {
      if (!(await limiter.limit({ key: 'lab-beszel-refresh' })).success) {
        return json({ error: 'refresh_rate_limited' }, 429, { 'Retry-After': '60' });
      }
      let snapshot;
      for (let attempt = 0; attempt < 2; attempt++) {
        const token = await authenticate(env, config);
        try {
          if (mode.startsWith('history/')) {
            const id = mode.slice('history/'.length);
            let system;
            try {
              system = await readRecords(env, config, `/api/collections/systems/records/${id}`, token);
            } catch (error) {
              if ([403, 404].includes(error.details?.upstreamStatus)) throw new ApiError(404, 'system_not_found');
              throw error;
            }
            if (system.id !== id) throw new ApiError(502, 'invalid_beszel_response');
            snapshot = { id, updatedAt: new Date(now()).toISOString(), ...await historyFor(env, config, token, id) };
          } else {
            snapshot = await collect(env, config, token, mode === 'full');
          }
          break;
        } catch (error) {
          if (error.message !== 'token_expired' || attempt === 1) throw error;
          if (sessions.get(env)?.token === token) sessions.delete(env);
        }
      }
      const response = json(snapshot, 200, { 'Server-Timing': 'cache;desc="MISS"' });
      // Keep a last-known public current snapshot for five minutes. After one minute,
      // return it immediately and refresh in the background using its original timestamps.
      const retention = mode === 'current' ? 300 : CACHE_SECONDS;
      const stored = json(snapshot, 200, { 'Cache-Control': `public, max-age=${retention}` });
      const write = cache.put(key, stored).catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(write);
      else await write;
      return response;
    };

    const cached = await cache.match(key);
    if (cached) {
      let stale = false;
      let currentData;
      if (mode === 'current') {
        const data = await cached.clone().json();
        currentData = data;
        // A cached snapshot can outlive the freshness of an individual sample.
        // Re-evaluate status without changing either of the original timestamps.
        for (const system of data.systems) {
          const sampled = Date.parse(system.updated || '');
          if (!Number.isFinite(sampled) || now() - sampled > STALE_MS || sampled > now() + 60_000) {
            system.stale = true;
            system.status = 'unknown';
          }
        }
        stale = now() - Date.parse(data.updatedAt) >= CACHE_SECONDS * 1000;
        if (stale && ctx?.waitUntil) {
          ctx.waitUntil(refresh().then(() => {}).catch((error) => {
            console.warn('Lab current refresh deferred', error instanceof ApiError ? error.message : 'internal_error');
          }));
        } else if (stale) {
          // Local runtimes without waitUntil can still use the last snapshot if refresh fails.
          try {
            const fresh = await refresh();
            if (fresh.ok) return fresh;
          } catch { /* Preserve the original timestamps in the cached snapshot below. */ }
        }
      }
      const response = currentData ? json(currentData) : new Response(cached.body, cached);
      response.headers.set('Cache-Control', 'no-store');
      response.headers.set('Server-Timing', `cache;desc="${stale ? 'STALE' : 'HIT'}"`);
      return response;
    }
    return refresh();
  }

  return {
    async fetch(request, env, ctx) {
      const url = new URL(request.url);
      const origin = request.headers.get('Origin') || '';
      const historyMatch = url.pathname.match(/^\/servers\/history\/([a-z0-9]{15})$/);
      const serverMode = url.pathname === '/servers' || url.pathname === '/servers/' ? 'full'
        : url.pathname === '/servers/current' ? 'current'
        : historyMatch ? `history/${historyMatch[1]}` : null;
      const isServers = serverMode !== null;
      const isBookmarks = url.pathname === '/bookmarks' || url.pathname === '/bookmarks/';
      const isBooks = url.pathname === '/books' || url.pathname.startsWith('/books/');
      const methods = isServers || isBookmarks ? SERVER_METHODS : BOOK_METHODS;
      const allowSet = allowedOrigins(env);
      let response;
      try {
        if (!isServers && !isBooks && !isBookmarks) response = json({ error: 'not_found' }, 404);
        else if (origin && !allowSet.has(origin)) response = json({ error: 'origin_not_allowed' }, 403);
        else if (request.method === 'OPTIONS') {
          const method = request.headers.get('Access-Control-Request-Method');
          const headers = (request.headers.get('Access-Control-Request-Headers') || '').toLowerCase().split(',').map((name) => name.trim()).filter(Boolean);
          response = (method && !methods.split(',').includes(method)) || headers.some((name) => !['content-type', 'authorization'].includes(name))
            ? json({ error: 'preflight_not_allowed' }, 403)
            : new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
        } else if (!methods.split(',').includes(request.method)) {
          response = json({ error: 'method_not_allowed' }, 405, { Allow: methods });
        } else if (isBookmarks) {
          response = url.search ? json({ error: 'query_not_allowed' }, 400) : await bookmarks(request, env, ctx);
        } else if (isServers) {
          // Fixed endpoint: reject all query parameters instead of forwarding them.
          response = url.search ? json({ error: 'query_not_allowed' }, 400) : await servers(request, env, serverMode, ctx);
        } else {
          const booksOrigin = (env.BOOKS_URL || 'https://books.example.com').replace(/\/+$/, '');
          const target = booksOrigin + url.pathname.slice('/books'.length) + url.search;
          response = await fetchImpl(new Request(target, request), { redirect: 'manual' });
        }
      } catch (error) {
        const safe = error instanceof ApiError;
        // Do not log raw errors, request headers, credentials, or upstream bodies.
        console.error('Lab API:', safe ? error.message : 'internal_error');
        response = json({ error: safe ? error.message : 'internal_error', ...(safe ? error.details : {}) }, safe ? error.status : 500);
      }
      return cors(response, origin, methods, allowSet);
    },
  };
}

export default createWorker();
