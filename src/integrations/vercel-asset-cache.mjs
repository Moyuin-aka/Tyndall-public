import { readFile, writeFile } from 'node:fs/promises';

const HOME_FONT_PATTERN = '^/fonts/home/(?:home|sans|serif)-[a-f0-9]{12}\\.(?:css|woff2)$';

/** @param {Array<Record<string, any>>} routes */
export function addHomeFontCacheRule(routes) {
  if (routes.some((route) => route.src === HOME_FONT_PATTERN)) return false;
  const filesystemIndex = routes.findIndex((route) => route.handle === 'filesystem');
  if (filesystemIndex < 0) throw new Error('Vercel filesystem handler missing.');
  routes.splice(filesystemIndex, 0, {
    src: HOME_FONT_PATTERN,
    headers: { 'cache-control': 'public, max-age=31536000, immutable' },
    continue: true,
  });
  return true;
}

/**
 * @astrojs/vercel 8 emits its immutable asset rule after the filesystem
 * handler. Static files can be served before that header rule is reached.
 * Move only the adapter's asset rule; leave HTML, API and redirect rules alone.
 * Applying this twice is safe, including after an upstream ordering fix.
 *
 * @param {Array<Record<string, any>>} routes
 * @param {string} assets
 * @returns {boolean} Whether the route order changed.
 */
export function orderAssetCacheRule(routes, assets) {
  const filesystemIndex = routes.findIndex((route) => route.handle === 'filesystem');
  const assetIndex = routes.findIndex((route) =>
    route.src === `^/${assets}/(.*)$`
    && route.continue === true
    && route.headers?.['cache-control'] === 'public, max-age=31536000, immutable',
  );

  if (filesystemIndex < 0 || assetIndex < 0) {
    throw new Error('Vercel asset cache rule or filesystem handler missing; review adapter output.');
  }
  if (assetIndex < filesystemIndex) return false;

  const [assetRule] = routes.splice(assetIndex, 1);
  routes.splice(filesystemIndex, 0, assetRule);
  return true;
}

/** @param {import('astro').AstroIntegration} adapter */
export function withVercelAssetCache(adapter) {
  /** @type {import('astro').AstroConfig} */
  let config;

  return {
    ...adapter,
    hooks: {
      ...adapter.hooks,
      /** @param {Parameters<NonNullable<import('astro').AstroIntegration['hooks']['astro:config:done']>>[0]} options */
      'astro:config:done': async (options) => {
        config = options.config;
        await adapter.hooks['astro:config:done']?.(options);
      },
      /** @param {Parameters<NonNullable<import('astro').AstroIntegration['hooks']['astro:build:done']>>[0]} options */
      'astro:build:done': async (options) => {
        // Run after the adapter writes config.json, including for `astro build`.
        await adapter.hooks['astro:build:done']?.(options);
        const path = new URL('.vercel/output/config.json', config.root);
        const output = JSON.parse(await readFile(path, 'utf8'));
        const reordered = orderAssetCacheRule(output.routes, config.build.assets);
        const addedHomeFonts = addHomeFontCacheRule(output.routes);
        if (reordered || addedHomeFonts) {
          await writeFile(path, `${JSON.stringify(output, null, 2)}\n`);
          options.logger.info('Applied immutable asset headers before static file routing.');
        }
      },
    },
  };
}
