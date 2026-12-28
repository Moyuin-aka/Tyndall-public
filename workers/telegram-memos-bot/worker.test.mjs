import assert from 'node:assert/strict';
import test from 'node:test';

import worker, { MediaGroupAggregator } from './worker.js';

class FakeStorage {
  constructor() {
    this.values = new Map();
    this.alarm = null;
  }

  async get(key) {
    return this.values.get(key);
  }

  async put(key, value) {
    this.values.set(key, structuredClone(value));
  }

  async delete(key) {
    this.values.delete(key);
  }

  async setAlarm(timestamp) {
    this.alarm = timestamp;
  }

  async transaction(callback) {
    return callback(this);
  }
}

function photoMessage(messageId, mediaGroupId, caption = '') {
  return {
    message_id: messageId,
    date: 1_780_000_000,
    media_group_id: mediaGroupId,
    chat: { id: 12345 },
    caption,
    photo: [
      { file_id: `small-${messageId}`, file_unique_id: `small-u-${messageId}` },
      { file_id: `large-${messageId}`, file_unique_id: `large-u-${messageId}` },
    ],
  };
}

function createFetchMock() {
  const calls = [];
  const rows = new Map();
  const fetchMock = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });

    if (url.includes('/getFile?')) {
      const fileId = new URL(url).searchParams.get('file_id');
      return Response.json({ ok: true, result: { file_path: `photos/${fileId}.jpg` } });
    }

    if (url.includes('/file/bot')) {
      return new Response(new Uint8Array([1, 2, 3]), {
        headers: { 'content-type': 'image/jpeg' },
      });
    }

    if (url === 'https://supabase.example/rest/v1/memos') {
      const row = JSON.parse(init.body);
      if (!rows.has(row.id)) rows.set(row.id, row);
      return new Response(null, { status: 201 });
    }

    if (url.startsWith('https://supabase.example/rest/v1/memos?')) {
      const id = new URL(url).searchParams.get('id')?.slice(3);
      return Response.json(rows.has(id) ? [rows.get(id)] : []);
    }

    if (url.includes('/sendMessage')) {
      return Response.json({ ok: true });
    }

    throw new Error(`Unexpected fetch: ${url}`);
  };

  return { calls, fetchMock };
}

function makeEnv() {
  const r2Puts = [];
  return {
    TELEGRAM_BOT_TOKEN: 'test-token',
    TELEGRAM_CHAT_ID: '12345',
    SUPABASE_URL: 'https://supabase.example',
    SUPABASE_ANON_KEY: 'test-key',
    R2_PUBLIC_URL: 'https://images.example',
    R2_BUCKET: {
      async put(key, data, options) {
        r2Puts.push({ key, data, options });
      },
    },
    r2Puts,
  };
}

test('routes Telegram albums to one Durable Object without publishing each photo immediately', async () => {
  const forwarded = [];
  const env = makeEnv();
  env.MEDIA_GROUPS = {
    idFromName(name) {
      assert.equal(name, '12345:album-1');
      return name;
    },
    get() {
      return {
        async fetch(_url, init) {
          forwarded.push(JSON.parse(init.body));
          return new Response('queued');
        },
      };
    },
  };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error('Album routing must not call external services');
  };

  try {
    for (const message of [
      photoMessage(11, 'album-1', '一次旅行 #生活'),
      photoMessage(12, 'album-1'),
    ]) {
      const response = await worker.fetch(
        new Request('https://worker.example', {
          method: 'POST',
          body: JSON.stringify({ update_id: message.message_id, message }),
        }),
        env,
      );
      assert.equal(response.status, 200);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(forwarded.length, 2);
  assert.deepEqual(forwarded.map((message) => message.message_id), [11, 12]);
});

test('publishes a media group as one memo containing every photo in Telegram order', async () => {
  const storage = new FakeStorage();
  const env = makeEnv();
  const aggregator = new MediaGroupAggregator({ storage }, env);
  const { calls, fetchMock } = createFetchMock();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = fetchMock;

  try {
    // Telegram delivery order is not guaranteed; output should still follow message_id.
    await aggregator.fetch(new Request('https://media-group/append', {
      method: 'POST',
      body: JSON.stringify(photoMessage(12, 'album-1')),
    }));
    await aggregator.fetch(new Request('https://media-group/append', {
      method: 'POST',
      body: JSON.stringify(photoMessage(11, 'album-1', '一次旅行 #生活')),
    }));

    assert.ok(storage.alarm, 'the debounce alarm should be scheduled');
    assert.equal(calls.length, 0, 'nothing should be published before the album settles');

    await aggregator.alarm();
  } finally {
    globalThis.fetch = originalFetch;
  }

  const inserts = calls.filter((call) => call.url === 'https://supabase.example/rest/v1/memos');
  assert.equal(inserts.length, 1);

  const memo = JSON.parse(inserts[0].init.body);
  assert.equal(memo.content, '一次旅行 #生活');
  assert.deepEqual(memo.tags, ['生活']);
  assert.equal(memo.resources.length, 2);
  assert.match(memo.resources[0].filename, /large-u-11/);
  assert.match(memo.resources[1].filename, /large-u-12/);
  assert.equal(env.r2Puts.length, 2);

  const acknowledgements = calls.filter((call) => call.url.includes('/sendMessage'));
  assert.equal(acknowledgements.length, 1);
  assert.equal(await storage.get('album'), undefined);
});

test('retains an album and schedules retry when Supabase rejects the insert', async () => {
  const storage = new FakeStorage();
  const env = makeEnv();
  const aggregator = new MediaGroupAggregator({ storage }, env);
  const { fetchMock } = createFetchMock();
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  globalThis.fetch = async (input, init) => String(input).includes('/rest/v1/memos')
    ? new Response('sensitive upstream body', { status: 503 }) : fetchMock(input, init);
  console.error = () => {};
  try {
    await aggregator.fetch(new Request('https://media-group/append', {
      method: 'POST', body: JSON.stringify(photoMessage(21, 'failed-album')),
    }));
    await aggregator.alarm();
    const retained = await storage.get('album');
    assert.ok(retained, 'an unsuccessful database insert must not delete the original message');
    assert.equal(retained.attempts, 1);
    assert.ok(storage.alarm > Date.now());
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
  }
});

test('keeps the original album after exhausting automatic retries without leaking upstream details', async () => {
  const storage = new FakeStorage();
  const env = makeEnv();
  const aggregator = new MediaGroupAggregator({ storage }, env);
  const { calls, fetchMock } = createFetchMock();
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  const errors = [];
  globalThis.fetch = async (input, init) => String(input).includes('/rest/v1/memos')
    ? new Response('sensitive upstream body', { status: 503 }) : fetchMock(input, init);
  console.error = (...args) => errors.push(args);
  try {
    await aggregator.fetch(new Request('https://media-group/append', {
      method: 'POST', body: JSON.stringify(photoMessage(22, 'failed-album')),
    }));
    for (let n = 0; n < 3; n++) await aggregator.alarm();
    assert.equal((await storage.get('album'))?.messages.length, 1);
    assert.equal((await storage.get('album'))?.attempts, 3);
    assert.equal(calls.filter(c => c.url.includes('/sendMessage')).length, 1);
    assert.ok(!JSON.stringify({ errors, calls }).includes('sensitive upstream body'));
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
  }
});

for (const stage of ['getFile', 'download', 'r2', 'supabase']) {
  test(`single-photo ${stage} failure returns retryable status with no sensitive diagnostics`, async () => {
    const env = makeEnv();
    const { calls, fetchMock } = createFetchMock();
    if (stage === 'r2') env.R2_BUCKET.put = async () => { throw new Error('private-r2-error'); };
    const originalFetch = globalThis.fetch;
    const originalError = console.error;
    const errors = [];
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (stage === 'getFile' && url.includes('/getFile?')) return Response.json({ ok: false }, { status: 429 });
      if (stage === 'download' && url.includes('/file/bot')) return new Response('private-download-error', { status: 502 });
      if (stage === 'supabase' && url.includes('/rest/v1/memos')) return new Response('private-db-error', { status: 503 });
      return fetchMock(input, init);
    };
    console.error = (...args) => errors.push(args.map(a => String(a)));
    try {
      const response = await worker.fetch(new Request('https://worker.example', {
        method: 'POST', body: JSON.stringify({ message: photoMessage(30, undefined) }),
      }), env);
      assert.equal(response.status, 503, 'Telegram must be allowed to retry a failed publish');
      assert.equal(calls.filter(c => c.url.includes('/sendMessage')).length, 0);
      assert.ok(!JSON.stringify(errors).includes('private-'));
      assert.equal(JSON.parse(errors[0][0]).stage, { getFile: 'telegram_getFile', download: 'telegram_download', r2: 'r2_put', supabase: 'supabase_insert' }[stage]);
    } finally {
      globalThis.fetch = originalFetch;
      console.error = originalError;
    }
  });
}

test('uses one stable memo UUID for a retried single-photo webhook', async () => {
  const env = makeEnv();
  const { calls, fetchMock } = createFetchMock();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = fetchMock;
  try {
    for (let n = 0; n < 2; n++) {
      const response = await worker.fetch(new Request('https://worker.example', {
        method: 'POST', body: JSON.stringify({ message: photoMessage(31, undefined) }),
      }), env);
      assert.equal(response.status, 200);
    }
    const inserts = calls.filter(c => c.url.includes('/rest/v1/memos') && c.init.method === 'POST');
    const [first, second] = inserts.map(c => JSON.parse(c.init.body));
    assert.match(first.id, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    assert.equal(first.id, second.id);
    assert.equal(inserts[0].init.headers.Prefer, 'resolution=ignore-duplicates');
    assert.equal(env.r2Puts[0].key, env.r2Puts[1].key);
  } finally { globalThis.fetch = originalFetch; }
});

test('retains the album if database readback does not confirm all uploaded resources', async () => {
  const storage = new FakeStorage();
  const env = makeEnv();
  const aggregator = new MediaGroupAggregator({ storage }, env);
  const { fetchMock } = createFetchMock();
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  globalThis.fetch = async (input, init) => String(input).includes('/rest/v1/memos?')
    ? Response.json([]) : fetchMock(input, init);
  console.error = () => {};
  try {
    await aggregator.fetch(new Request('https://media-group/append', {
      method: 'POST', body: JSON.stringify(photoMessage(33, 'unconfirmed-album')),
    }));
    await aggregator.alarm();
    assert.ok(await storage.get('album'), 'HTTP 201 without readback is not a verified publish');
  } finally { globalThis.fetch = originalFetch; console.error = originalError; }
});

test('does not retry publication when only Telegram acknowledgement fails after insert', async () => {
  const storage = new FakeStorage();
  const env = makeEnv();
  const aggregator = new MediaGroupAggregator({ storage }, env);
  const { calls, fetchMock } = createFetchMock();
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  globalThis.fetch = async (input, init) => {
    if (String(input).includes('/sendMessage')) throw new Error('private-ack-error');
    return fetchMock(input, init);
  };
  console.error = () => {};
  try {
    await aggregator.fetch(new Request('https://media-group/append', {
      method: 'POST', body: JSON.stringify(photoMessage(32, 'ack-failed-album')),
    }));
    await aggregator.alarm();
    assert.equal(await storage.get('album'), undefined, 'a committed memo must not be retried because acknowledgement failed');
    assert.equal(calls.filter(c => c.url.includes('/rest/v1/memos') && c.init.method === 'POST').length, 1);
  } finally { globalThis.fetch = originalFetch; console.error = originalError; }
});

test('normal text, private, list, delete and stats commands retain their existing contracts', async () => {
  const env = makeEnv();
  const { calls, fetchMock } = createFetchMock();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    if (String(input).includes('/rest/v1/memos?') && !String(input).includes('id=eq.')) return Response.json([]);
    return fetchMock(input, init);
  };
  try {
    for (const [i, text] of ['ordinary #fixture', '/private private fixture', '/list', '/delete', '/delete deadbeef', '/stats'].entries()) {
      const response = await worker.fetch(new Request('https://worker.example', {
        method: 'POST', body: JSON.stringify({ message: { message_id: 100 + i, date: 1780000000, chat: { id: 12345 }, text } }),
      }), env);
      assert.equal(response.status, 200);
    }
    const inserts = calls.filter(c => c.init.method === 'POST' && c.url.includes('/rest/v1/memos')).map(c => JSON.parse(c.init.body));
    assert.equal(inserts.length, 2);
    assert.equal(inserts[0].visibility, 'public');
    assert.deepEqual(inserts[0].tags, ['fixture']);
    assert.equal(inserts[1].visibility, 'private');
    assert.deepEqual(inserts[1].resources, []);
  } finally { globalThis.fetch = originalFetch; }
});

test('the production entry has no incident route and ignores empty updates without side effects', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('must not call external services'); };
  try {
    const get = await worker.fetch(new Request('https://worker.example/__incident_probe'), makeEnv());
    assert.equal(get.status, 405);
    const post = await worker.fetch(new Request('https://worker.example', { method: 'POST', body: '{}' }), makeEnv());
    assert.equal(post.status, 200);
  } finally { globalThis.fetch = originalFetch; }
});

test('deduplicates repeated Telegram delivery of the same album message', async () => {
  const storage = new FakeStorage();
  const env = makeEnv();
  const aggregator = new MediaGroupAggregator({ storage }, env);
  const message = photoMessage(11, 'album-1', '相册');

  await aggregator.fetch(new Request('https://media-group/append', {
    method: 'POST',
    body: JSON.stringify(message),
  }));
  await aggregator.fetch(new Request('https://media-group/append', {
    method: 'POST',
    body: JSON.stringify(message),
  }));

  const album = await storage.get('album');
  assert.equal(album.messages.length, 1);
});
