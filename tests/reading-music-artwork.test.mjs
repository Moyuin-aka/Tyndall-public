import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
import sharp from 'sharp';
const require = createRequire(import.meta.url);
const root = new URL('../', import.meta.url);
function load(path, dependencies = {}) {
  const exports = {};
  const code = ts.transpileModule(readFileSync(new URL(path, root), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(code, { exports, require: name => dependencies[name] || require(name),
    Buffer, Response, Request, URL, Blob, Date, console });
  return exports;
}
const { presenceSchema } = load('src/utils/presence.ts');
const hash = 'a'.repeat(64), ref = `/api/presence-artwork/${hash}.jpg`;
const now = () => new Date().toISOString();
test('book and independent music artwork are accepted only as safe same-origin references', () => {
  const payload = { version: 1, activity: { kind: 'reading', title: 'Book', source: 'Kindle', image: ref },
    music: { state: 'playing', title: 'Song', artist: '', album: '', image: ref }, observedAt: now() };
  assert.equal(presenceSchema.safeParse(payload).success, true);
  for (const bad of [`https://evil.test${ref}`, `${ref}?secret=x`, `${ref}\n`, ref.replace('.jpg','.svg')]) {
    assert.equal(presenceSchema.safeParse({ ...payload, music: { ...payload.music, image: bad } }).success, false);
    assert.equal(presenceSchema.safeParse({ ...payload, activity: { ...payload.activity, image: bad } }).success, false);
  }
  assert.equal(presenceSchema.safeParse({ ...payload, activity: { ...payload.activity, source: 'Other' } }).success, false);
});

test('upload authenticates, limits bytes, decodes images and returns a private media reference', async () => {
  const images = new Map(); let publicBucket = false;
  const db = { storage: {
    getBucket: async () => ({ data: { public: publicBucket }, error: null }),
    from: () => ({ upload: async (name, data) => { images.set(name, data); return { error: null }; },
      list: async () => ({ data: [] }), remove: async () => ({ error: null }) }),
  } };
  const { POST } = load('src/pages/api/presence-artwork.ts', { '../../utils/artwork-storage': {
    artworkAuthorized: value => value === 'test-only', artworkClient: () => db, ARTWORK_BUCKET: 'nowcast-artwork',
  } });
  const image = await sharp({ create: { width: 200, height: 600, channels: 3, background: '#65816c' } }).jpeg().toBuffer();
  const request = (body, secret='test-only', type='image/jpeg') => new Request('https://example.test/api/presence-artwork', {
    method: 'POST', headers: { 'content-type': type, 'x-now-playing-secret': secret }, body,
  });
  assert.equal((await POST({ request: request(image,'bad') })).status, 401);
  assert.equal((await POST({ request: request(image,'test-only','image/svg+xml') })).status, 415);
  assert.equal((await POST({ request: request(Buffer.alloc(131073)) })).status, 413);
  assert.equal((await POST({ request: request(Buffer.from('not an image')) })).status, 400);
  assert.equal(images.size,0);
  const result = await POST({ request: request(image) }); assert.equal(result.status,200);
  const { image: reference } = await result.json();
  assert.match(reference, /^\/api\/presence-artwork\/[a-f0-9]{64}\.jpg$/);
  const stored = images.get(reference.split('/').pop()); const meta = await sharp(stored).metadata();
  assert.equal(meta.format,'jpeg'); assert.equal(meta.height,384); assert.equal(meta.exif,undefined);
  publicBucket=true;
  assert.equal((await POST({ request: request(image) })).status,503);
});

test('image GET disappears when presence is paused, expires, or no longer references the image', async () => {
  let presence = { state: 'live', activity: { image: ref }, music: null };
  let downloads=0;
  const { GET } = load('src/pages/api/presence-artwork/[file].ts', {
    '../presence': { GET: async () => Response.json(presence) },
    '../../../utils/artwork-storage': { ARTWORK_BUCKET: 'nowcast-artwork', artworkClient: () => ({ storage: {
      from: () => ({ download: async () => { downloads++; return { data: new Blob([new Uint8Array([255,216,255,217])]), error: null }; } }),
    } }) },
  });
  const context = { params: { file: `${hash}.jpg` } };
  let response=await GET(context); assert.equal(response.status,200); assert.equal(response.headers.get('cache-control'),'no-store');
  presence = { state:'live', activity:null, music:{ image: ref } };
  assert.equal((await GET(context)).status,200);
  for (const state of ['idle','stale']) {
    presence={ state, activity:{ image:ref }, music:null }; assert.equal((await GET(context)).status,404);
  }
  presence={ state:'live', activity:{ image:'/another.jpg' }, music:null };
  assert.equal((await GET(context)).status,404);
  assert.equal((await GET({params:{file:'../secret'}})).status,404);
  assert.equal(downloads,2);
});
