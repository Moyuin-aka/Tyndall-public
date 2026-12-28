import assert from 'node:assert/strict';
import test from 'node:test';
import { addHomeFontCacheRule, orderAssetCacheRule } from './vercel-asset-cache.mjs';

// Run with: node --test src/integrations/vercel-asset-cache.test.mjs
const assetRule = (assets = '_astro') => ({
  src: `^/${assets}/(.*)$`,
  headers: { 'cache-control': 'public, max-age=31536000, immutable' },
  continue: true,
});

test('asset headers run before static resolution without changing other routes', () => {
  const redirect = { src: '^/old$', dest: '/new', status: 308 };
  const filesystem = { handle: 'filesystem' };
  const api = { src: '^/api/presence$', dest: '_render' };
  const notFound = { src: '/.*', dest: '/404.html', status: 404 };
  const cache = assetRule();
  const routes = [redirect, filesystem, cache, api, notFound];

  assert.equal(orderAssetCacheRule(routes, '_astro'), true);
  assert.deepEqual(routes, [redirect, cache, filesystem, api, notFound]);
  // Rebuilds and future adapters with the correct ordering remain unchanged.
  assert.equal(orderAssetCacheRule(routes, '_astro'), false);
  assert.equal(routes.filter((route) => route === cache).length, 1);
  assert.equal(new RegExp(cache.src).test('/blog'), false);
  assert.equal(new RegExp(cache.src).test('/api/presence'), false);
});

test('honors a custom Astro assets directory', () => {
  const routes = [{ handle: 'filesystem' }, assetRule('assets')];
  assert.equal(orderAssetCacheRule(routes, 'assets'), true);
  assert.equal(routes[0].src, '^/assets/(.*)$');
});

test('fails explicitly if the adapter output contract changes', () => {
  const routes = [{ handle: 'filesystem' }, { src: '/.*', dest: '/404.html' }];
  const before = structuredClone(routes);
  assert.throws(() => orderAssetCacheRule(routes, '_astro'), /review adapter output/);
  assert.deepEqual(routes, before);
});

test('only content-addressed homepage font assets receive immutable caching', () => {
  const routes = [{ handle: 'filesystem' }];
  assert.equal(addHomeFontCacheRule(routes), true);
  assert.equal(addHomeFontCacheRule(routes), false);
  const pattern = new RegExp(routes[0].src);
  for (const path of ['/fonts/home/serif-012345abcdef.woff2', '/fonts/home/home-012345abcdef.css']) {
    assert.equal(pattern.test(path), true);
  }
  for (const path of ['/fonts/google-fonts.css', '/fonts/home/OFL.txt', '/fonts/home/home-latest.css', '/blog']) {
    assert.equal(pattern.test(path), false);
  }
  assert.equal(routes[1].handle, 'filesystem');
});
