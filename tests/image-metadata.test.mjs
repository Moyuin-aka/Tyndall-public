import assert from 'node:assert/strict';
import test from 'node:test';
import { rehypeOptimizeImages } from '../src/utils/rehype-optimize-images.mjs';

async function imageProperties(src) {
  const image = { type: 'element', tagName: 'img', properties: { src }, children: [] };
  await rehypeOptimizeImages()({ type: 'root', children: [image] });
  return image.properties;
}

test('malformed image URLs do not abort Markdown rendering', async () => {
  const props = await imageProperties('/images/invalid%escape.png');
  assert.equal(props.width, undefined);
  assert.equal(props.loading, 'lazy');
});

test('local image dimensions are available through URL queries and fragments', async () => {
  const props = await imageProperties('/favicon_io/favicon-32x32.png?v=1#preview');
  assert.equal(props.width, 32);
  assert.equal(props.height, 32);
});

test('metadata reads exclude remote URLs and paths outside public', async () => {
  for (const src of ['//example.com/image.png', '/..%2Fsrc/assets/albums/GD.jpeg', 'https://example.com/image.png', 42]) {
    const props = await imageProperties(src);
    assert.equal(props.width, undefined);
    assert.equal(props.height, undefined);
  }
});
