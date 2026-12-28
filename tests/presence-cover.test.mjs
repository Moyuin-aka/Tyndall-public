import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const root = new URL('../', import.meta.url);
function compile(source) {
  return ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
}
function load(path, globals = {}) {
  const exports = {};
  vm.runInNewContext(compile(readFileSync(new URL(path, root), 'utf8')), {
    exports, URL, require: (name) => name === '@data/now' ? load('src/data/now.ts') : require(name), ...globals,
  });
  return exports;
}
const { presenceSchema, externalMusicSchema, externalGameSchema, publicPresence, mergePresence } = load('src/utils/presence.ts');
const cover = 'https://i2.hdslb.com/bfs/archive/example.jpg@1200w_630h';
const now = Date.parse('2026-11-07T00:00:00Z');
const receivedAt = new Date(now).toISOString();
const payload = (image = cover, kind = 'video') => ({
  version: 1, activity: { kind, title: 'Example video', source: 'B站', image },
  music: null, observedAt: receivedAt,
});

test('v1 video accepts optional archive covers and publishes the validated URL', () => {
  for (const host of ['i0', 'i1', 'i2']) {
    for (const extension of ['jpg', 'jpeg', 'png', 'webp']) {
      for (const suffix of ['', '@1200w_630h', '@672w_378h_1c_100q']) {
        const image = `https://${host}.hdslb.com/bfs/archive/example.${extension}${suffix}`;
        const parsed = presenceSchema.safeParse(payload(image));
        assert.equal(parsed.success, true, image);
        assert.equal(parsed.data.activity.image, image);
        assert.equal(publicPresence(payload(image), receivedAt, now).activity.image, image);
      }
    }
  }
});

test('unsafe or non-video covers fail closed, including public GET projection', () => {
  const unsafe = [
    '', null, 42, 'https://www.bilibili.com/video/BV1234567890',
    cover.replace('https:', 'http:'), cover.replace('https:', ''),
    cover.replace('i2.hdslb.com', 'i3.hdslb.com'),
    cover.replace('i2.hdslb.com', 'i2.hdslb.com.evil.example'),
    cover.replace('i2.hdslb.com', 'evil.example@i2.hdslb.com'),
    cover.replace('i2.hdslb.com', 'i2.hdslb.com:8443'),
    cover.replace('/bfs/archive/', '/bfs/face/'),
    cover.replace('example.jpg', '../example.jpg'),
    cover.replace('example.jpg', '%65xample.jpg'),
    cover.replace('.jpg', '.svg'), cover.replace('.jpg', '.gif'),
    `${cover}?token=private`, `${cover}#private`, `${cover}?`, `${cover}#`,
    `${cover}\n`, ` ${cover}`, cover.replace('example', 'x'.repeat(512)),
    cover.replace('example', 'folder/example'), cover.replace('example', '例子'),
    cover.replace('i2.hdslb.com', 'i2.hdslb.com:443'),
    cover.replace('@1200w_630h', '@'), cover.replace('@1200w_630h', '@1200w-630h'),
    cover.replace('@1200w_630h', '@1200w_!cover'),
  ];
  for (const image of unsafe) {
    assert.equal(presenceSchema.safeParse(payload(image)).success, false, String(image));
    const result = publicPresence(payload(image), receivedAt, now);
    assert.equal(result.state, 'stale');
    assert.equal(result.activity, null);
  }
  for (const source of ['Bilibili', 'YouTube', 'b站', '']) {
    const invalid = payload(); invalid.activity.source = source;
    assert.equal(presenceSchema.safeParse(invalid).success, false, source);
    assert.equal(publicPresence(invalid, receivedAt, now).activity, null);
  }
  for (const kind of ['coding', 'vibe', 'writing', 'ai', 'browsing', 'reading', 'game', 'other']) {
    assert.equal(presenceSchema.safeParse(payload(cover, kind)).success, false, kind);
    assert.equal(publicPresence(payload(cover, kind), receivedAt, now).activity, null);
  }
});

test('old v1 activity, idle, music and strict privacy contract remain compatible', () => {
  for (const kind of ['video', 'coding', 'vibe', 'writing', 'ai', 'browsing', 'reading', 'game', 'other']) {
    const old = payload(undefined, kind);
    delete old.activity.image;
    assert.equal(presenceSchema.safeParse(old).success, true);
    assert.equal(publicPresence(old, receivedAt, now).state, 'live');
    assert.equal(publicPresence(old, receivedAt, now).activity.image, undefined);
    assert.equal(presenceSchema.safeParse({ ...old, activity: { ...old.activity, url: 'https://www.bilibili.com/video/BV1234567890' } }).success, false);
  }
  assert.equal(publicPresence({ ...payload(), activity: null }, receivedAt, now).state, 'idle');
  assert.equal(publicPresence({ ...payload(), activity: null, music: { state: 'playing', title: 'Song', artist: '', album: '' } }, receivedAt, now).state, 'live');
  assert.equal(publicPresence(payload(), receivedAt, now + 180_000).activity, null);
});


test('presence transform carries video cover without adding a raw content URL', async () => {
  const liveAt = Date.now();
  let response = publicPresence(payload(), new Date(liveAt).toISOString(), liveAt);
  const { getNowSnapshot } = load('src/utils/switch-presence.ts', {
    fetch: async () => ({ ok: true, json: async () => response }),
  });
  const snapshot = await getNowSnapshot();
  assert.equal(snapshot.item.image, cover);
  assert.equal(snapshot.item.kind, 'video');
  assert.equal(snapshot.item.title, 'Example video');
  assert.equal(snapshot.item.url, undefined);
  const old = payload(); delete old.activity.image;
  response = publicPresence(old, new Date(liveAt).toISOString(), liveAt);
  assert.equal((await getNowSnapshot()).item.image, undefined);
  response = publicPresence(payload(), new Date(liveAt).toISOString(), liveAt + 180_000);
  assert.equal((await getNowSnapshot()).item, null);
});


test('card suppresses Referer before assigning the cover src and retains icon fallback', async () => {
  const source = readFileSync(new URL('src/components/NowStatus.astro', root), 'utf8');
  const script = source.match(/<script>([\s\S]*?)<\/script>/)[1];
  const icons = ['video', 'idle'].map(kind => ({ dataset: { icon: kind } }));
  const symbol = { hidden: true, querySelectorAll: () => icons };
  const requests = [];
  const img = { hidden: true, referrerPolicy: '', set src(url) { requests.push({ url, policy: this.referrerPolicy }); } };
  const nodes = { '.now-img': img, '.now-symbol': symbol };
  for (const name of ['verb', 'source', 'title', 'time', 'music', 'music-track']) nodes[`.now-${name}`] = {};
  const card = { dataset: { lang: 'en' }, style: {}, isConnected: true, querySelector: selector => nodes[selector] };
  let snapshot = { state: 'live', item: { kind: 'video', title: 'Example video', image: cover }, music: null };
  const context = vm.createContext({
    exports: {}, URLSearchParams, AbortController, location: { hostname: 'example.com' },
    document: { hidden: false, querySelector: () => card, addEventListener() {} },
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
    require: name => name === '@utils/switch-presence'
      ? { getNowSnapshot: async () => snapshot } : load('src/data/now.ts'),
  });
  vm.runInContext(compile(`${script}\nglobalThis.renderNow = render;`), context);
  await context.renderNow();
  assert.deepEqual(requests, [{ url: cover, policy: 'no-referrer' }]);
  assert.equal(img.hidden, false);
  assert.equal(symbol.hidden, true);
  assert.equal(card.dataset.hasImage, 'true');
  img.onerror();
  assert.equal(img.hidden, true);
  assert.equal(symbol.hidden, false);
  assert.equal(icons[0].dataset.active, 'true');
  assert.equal(card.dataset.hasImage, 'false');
  snapshot = { ...snapshot, item: { kind: 'video', title: 'Old v1 video' } };
  await context.renderNow();
  assert.equal(requests.length, 1);
  assert.equal(img.hidden, true);
  assert.equal(symbol.hidden, false);
  assert.equal(icons[0].dataset.active, 'true');
  card.dataset.lang = 'zh';
  snapshot = { ...snapshot, item: { kind: 'video', title: '正在看 Example video', source: 'B站', image: cover } };
  await context.renderNow();
  assert.equal(nodes['.now-title'].textContent, 'Example video');
  assert.equal(nodes['.now-verb'].textContent, '在看');
});

test('cover URL length is bounded at exactly 512 ASCII bytes', () => {
  const base = 'https://i0.hdslb.com/bfs/archive/';
  const exact = `${base}${'a'.repeat(512 - base.length - 4)}.jpg`;
  assert.equal(Buffer.byteLength(exact), 512);
  assert.equal(presenceSchema.safeParse(payload(exact)).success, true);
  assert.equal(presenceSchema.safeParse(payload(exact.replace('.jpg', 'a.jpg'))).success, false);
});

test('real GET serializes the complete validated contract from encrypted storage', async () => {
  // Only the database transport is stubbed: route, decryption and projection are real.
  const secret = 'local-test-only-not-a-production-secret';
  const storage = load('src/utils/presence-storage.ts', {
    TextEncoder, TextDecoder, crypto: require('node:crypto').webcrypto, btoa, atob,
  });
  let row = null;
  let musicRow = null;
  let gameRow = null;
  let dbError = null;
  const queries = [];
  const db = { from(table) {
    assert.equal(table, 'switch_now_playing');
    return { select(fields) { return { eq(key, value) {
      queries.push({ fields, key, value });
      return { maybeSingle: async () => ({
        data: value === 'nowcast-music-v1' ? musicRow : value === 'nowcast-game-v1' ? gameRow : row,
        error: value === 'nowcast-music-v1' || value === 'nowcast-game-v1' ? null : dbError,
      }) };
    } }; } };
  } };
  const exports = {};
  const routeSource = readFileSync(new URL('src/pages/api/presence.ts', root), 'utf8')
    .replaceAll('import.meta.env', '{}');
  vm.runInNewContext(compile(routeSource), {
    exports, Response, TextEncoder,
    process: { env: { NOW_PLAYING_SECRET: secret, PUBLIC_SUPABASE_URL: 'https://local-test.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test-only' } },
    require: name => name === '@supabase/supabase-js' ? { createClient: () => db }
      : name === '../../utils/presence' ? { presenceSchema, publicPresence, mergePresence, PRESENCE_TTL_MS: 180_000 }
      : name === '../../utils/presence-storage' ? storage : require(name),
  });
  const liveAt = new Date().toISOString();
  const live = payload(); live.observedAt = liveAt;
  const cases = [live, { ...live, activity: { kind: 'video', title: 'Old v1', source: 'Another service' } },
    { ...live, activity: null },
    { ...live, activity: null, music: { state: 'playing', title: 'Track', artist: 'Artist', album: '' } },
    payload(`${cover}?private`), { ...live, activity: { ...live.activity, source: 'Other' } }];
  for (const item of cases) {
    row = { image: await storage.sealPresence(item, secret), updated_at: liveAt };
    const response = await exports.GET({});
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('content-type'), 'application/json');
    assert.deepEqual(await response.json(), JSON.parse(JSON.stringify(publicPresence(item, liveAt))));
  }
  row = { image: await storage.sealPresence(live, secret), updated_at: new Date(Date.now() - 180_001).toISOString() };
  assert.equal((await (await exports.GET({})).json()).state, 'stale');
  row = { image: 'corrupt-record', updated_at: liveAt };
  assert.equal((await (await exports.GET({})).json()).activity, null);
  row = null;
  assert.deepEqual(await (await exports.GET({})).json(), { version: 1, state: 'unconfigured', activity: null, music: null });
  dbError = { message: 'transport unavailable' };
  assert.equal((await exports.GET({})).status, 503);
  assert.ok(queries.every(q => q.fields === 'image,updated_at' && q.key === 'id' && ['nowcast-v1', 'nowcast-music-v1', 'nowcast-game-v1'].includes(q.value)));
});

test('external music channel merges cleanly with primary presence without overwriting activity', async () => {
  const secret = 'local-test-only-not-a-production-secret';
  const storage = load('src/utils/presence-storage.ts', {
    TextEncoder, TextDecoder, crypto: require('node:crypto').webcrypto, btoa, atob,
  });
  const artRef = `/api/presence-artwork/${'b'.repeat(64)}.jpg`;
  const rows = new Map();
  const db = { from(table) {
    assert.equal(table, 'switch_now_playing');
    return {
      select() { return { eq(_k, id) { return { maybeSingle: async () => ({ data: rows.get(id) ?? null, error: null }) }; } }; },
      upsert: async (record) => { rows.set(record.id, { image: record.image, updated_at: record.updated_at }); return { error: null }; },
    };
  } };
  const presenceExports = {};
  const musicExports = {};
  const envObj = { NOW_PLAYING_SECRET: secret, PUBLIC_SUPABASE_URL: 'https://local-test.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test-only' };
  const deps = name => name === '@supabase/supabase-js' ? { createClient: () => db }
    : name === '../../utils/presence' ? { presenceSchema, externalMusicSchema, publicPresence, mergePresence, PRESENCE_TTL_MS: 180_000 }
    : name === '../../utils/presence-storage' ? storage : require(name);
  vm.runInNewContext(compile(readFileSync(new URL('src/pages/api/presence.ts', root), 'utf8').replaceAll('import.meta.env', '{}')), {
    exports: presenceExports, Response, Request, TextEncoder, TextDecoder, process: { env: envObj }, require: deps,
  });
  vm.runInNewContext(compile(readFileSync(new URL('src/pages/api/presence-music.ts', root), 'utf8').replaceAll('import.meta.env', '{}')), {
    exports: musicExports, Response, Request, TextEncoder, TextDecoder, process: { env: envObj }, require: deps,
  });

  const postMusic = (body, sec = secret) => musicExports.POST({
    request: new Request('https://example.test/api/presence-music', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-now-playing-secret': sec },
      body: JSON.stringify(body),
    }),
  });

  const t1 = new Date().toISOString();
  const extMusic = { state: 'playing', title: '晴天', artist: '周杰伦', album: '叶惠美', image: artRef };
  assert.equal((await postMusic({ version: 1, music: extMusic, observedAt: t1 }, 'bad')).status, 401);
  assert.equal((await postMusic({ version: 1, music: { ...extMusic, image: 'https://evil.test/x.jpg' }, observedAt: t1 })).status, 400);
  assert.equal((await postMusic({ version: 1, music: extMusic, observedAt: t1 })).status, 200);
  // Out-of-order observation is rejected.
  assert.equal((await postMusic({ version: 1, music: extMusic, observedAt: new Date(Date.now() - 5000).toISOString() })).status, 409);

  // 1. Mac absent -> external music makes presence live with artwork.
  let res = await (await presenceExports.GET({})).json();
  assert.equal(res.state, 'live');
  assert.equal(res.activity, null);
  assert.deepEqual(res.music, extMusic);

  // 2. Mac active (no music) -> keeps Mac activity AND shows external music.
  const macActivity = { version: 1, activity: { kind: 'coding', title: '写代码', source: 'VS Code' }, music: null, observedAt: t1 };
  rows.set('nowcast-v1', { image: await storage.sealPresence(macActivity, secret), updated_at: t1 });
  res = await (await presenceExports.GET({})).json();
  assert.equal(res.state, 'live');
  assert.equal(res.activity.source, 'VS Code');
  assert.deepEqual(res.music, extMusic);

  // 3. Mac also playing music -> Mac music takes precedence.
  const macMusic = { state: 'playing', title: 'Local Song', artist: 'Mac Artist', album: 'Album' };
  rows.set('nowcast-v1', { image: await storage.sealPresence({ ...macActivity, music: macMusic }, secret), updated_at: t1 });
  res = await (await presenceExports.GET({})).json();
  assert.deepEqual(res.music, macMusic);

  // 4. Mac stale -> falls back cleanly to live external music.
  rows.set('nowcast-v1', { image: await storage.sealPresence({ ...macActivity, music: macMusic }, secret), updated_at: new Date(Date.now() - 200_000).toISOString() });
  res = await (await presenceExports.GET({})).json();
  assert.equal(res.state, 'live');
  assert.equal(res.activity, null);
  assert.deepEqual(res.music, extMusic);

  // 5. External music cleared (music: null) -> returns idle/stale cleanly.
  assert.equal((await postMusic({ version: 1, music: null, observedAt: new Date(Date.now() + 1000).toISOString() })).status, 200);
  res = await (await presenceExports.GET({})).json();
  assert.equal(res.state, 'idle');
  assert.equal(res.music, null);
});

test('external game channel (Switch / Switch 2) merges with Mac activity and external music', async () => {
  const secret = 'local-test-only-not-a-production-secret';
  const storage = load('src/utils/presence-storage.ts', {
    TextEncoder, TextDecoder, crypto: require('node:crypto').webcrypto, btoa, atob,
  });
  const gameArt = `/api/presence-artwork/${'c'.repeat(64)}.jpg`;
  const musicArt = `/api/presence-artwork/${'d'.repeat(64)}.jpg`;
  const rows = new Map();
  const db = { from(table) {
    assert.equal(table, 'switch_now_playing');
    return {
      select() { return { eq(_k, id) { return { maybeSingle: async () => ({ data: rows.get(id) ?? null, error: null }) }; } }; },
      upsert: async (record) => { rows.set(record.id, { image: record.image, updated_at: record.updated_at }); return { error: null }; },
    };
  } };
  const presenceExports = {};
  const gameExports = {};
  const musicExports = {};
  const envObj = { NOW_PLAYING_SECRET: secret, PUBLIC_SUPABASE_URL: 'https://local-test.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test-only' };
  const deps = name => name === '@supabase/supabase-js' ? { createClient: () => db }
    : name === '../../utils/presence' ? { presenceSchema, externalMusicSchema, externalGameSchema, publicPresence, mergePresence, PRESENCE_TTL_MS: 180_000 }
    : name === '../../utils/presence-storage' ? storage : require(name);
  vm.runInNewContext(compile(readFileSync(new URL('src/pages/api/presence.ts', root), 'utf8').replaceAll('import.meta.env', '{}')), {
    exports: presenceExports, Response, Request, TextEncoder, TextDecoder, process: { env: envObj }, require: deps,
  });
  vm.runInNewContext(compile(readFileSync(new URL('src/pages/api/presence-game.ts', root), 'utf8').replaceAll('import.meta.env', '{}')), {
    exports: gameExports, Response, Request, TextEncoder, TextDecoder, process: { env: envObj }, require: deps,
  });
  vm.runInNewContext(compile(readFileSync(new URL('src/pages/api/presence-music.ts', root), 'utf8').replaceAll('import.meta.env', '{}')), {
    exports: musicExports, Response, Request, TextEncoder, TextDecoder, process: { env: envObj }, require: deps,
  });

  const postGame = (body, sec = secret) => gameExports.POST({
    request: new Request('https://example.test/api/presence-game', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-now-playing-secret': sec },
      body: JSON.stringify(body),
    }),
  });
  const postMusic = (body) => musicExports.POST({
    request: new Request('https://example.test/api/presence-music', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-now-playing-secret': secret },
      body: JSON.stringify(body),
    }),
  });

  const t1 = new Date().toISOString();
  const switchGame = {
    kind: 'game',
    title: 'Mario Kart World',
    source: 'Switch 2',
    startedAt: new Date(Date.now() - 600_000).toISOString(),
    image: gameArt,
  };
  assert.equal((await postGame({ version: 1, activity: switchGame, observedAt: t1 }, 'bad')).status, 401);
  assert.equal((await postGame({ version: 1, activity: { ...switchGame, source: 'PS5' }, observedAt: t1 })).status, 400);
  assert.equal((await postGame({ version: 1, activity: { ...switchGame, image: 'https://evil.test/g.jpg' }, observedAt: t1 })).status, 400);
  assert.equal((await postGame({ version: 1, activity: { ...switchGame, startedAt: new Date(Date.now() + 60_000).toISOString() }, observedAt: t1 })).status, 400);
  assert.equal((await postGame({ version: 1, activity: switchGame, observedAt: t1 })).status, 200);
  assert.equal((await postGame({ version: 1, activity: switchGame, observedAt: new Date(Date.now() - 5000).toISOString() })).status, 409);

  // 1. Mac absent -> Switch 2 makes presence live with artwork.
  let res = await (await presenceExports.GET({})).json();
  assert.equal(res.state, 'live');
  assert.deepEqual(res.activity, switchGame);
  assert.equal(res.music, null);

  // 2. Mac active + MiAir music active -> Switch 2 takes activity precedence AND keeps MiAir music.
  const macActivity = { version: 1, activity: { kind: 'coding', title: '写代码', source: 'VS Code' }, music: null, observedAt: t1 };
  rows.set('nowcast-v1', { image: await storage.sealPresence(macActivity, secret), updated_at: t1 });
  const extMusic = { state: 'playing', title: '晴天', artist: '周杰伦', album: '叶惠美', image: musicArt };
  assert.equal((await postMusic({ version: 1, music: extMusic, observedAt: t1 })).status, 200);
  res = await (await presenceExports.GET({})).json();
  assert.equal(res.state, 'live');
  assert.deepEqual(res.activity, switchGame);
  assert.deepEqual(res.music, extMusic);

  // 3. Switch 2 stops (activity: null) -> seamlessly falls back to Mac activity while keeping MiAir music.
  assert.equal((await postGame({ version: 1, activity: null, observedAt: new Date(Date.now() + 1000).toISOString() })).status, 200);
  res = await (await presenceExports.GET({})).json();
  assert.equal(res.state, 'live');
  assert.equal(res.activity.source, 'VS Code');
  assert.deepEqual(res.music, extMusic);

  // 4. Mac stale + music cleared -> idle.
  rows.set('nowcast-v1', { image: await storage.sealPresence(macActivity, secret), updated_at: new Date(Date.now() - 200_000).toISOString() });
  assert.equal((await postMusic({ version: 1, music: null, observedAt: new Date(Date.now() + 1000).toISOString() })).status, 200);
  res = await (await presenceExports.GET({})).json();
  assert.equal(res.state, 'idle');
  assert.equal(res.activity, null);
  assert.equal(res.music, null);
});
