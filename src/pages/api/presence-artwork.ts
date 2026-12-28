import type { APIRoute } from 'astro';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { artworkAuthorized, artworkClient, ARTWORK_BUCKET } from '../../utils/artwork-storage';
export const prerender = false;
const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
export const POST: APIRoute = async ({ request }) => {
  if (!artworkAuthorized(request.headers.get('x-now-playing-secret'))) return respond(401, {});
  if (request.headers.get('content-type') !== 'image/jpeg') return respond(415, {});
  const reader = request.body?.getReader();
  if (!reader) return respond(400, {});
  const chunks: Uint8Array[] = []; let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      length += value.byteLength;
      if (length > 131072) { await reader.cancel(); return respond(413, {}); }
      chunks.push(value);
    }
  } catch { return respond(400, {}); }
  let image: Buffer;
  try {
    const raw = Buffer.concat(chunks);
    if (raw[0] !== 255 || raw[1] !== 216) return respond(400, {});
    // Decode, resize and re-encode: never persist EXIF or an arbitrary file.
    image = await sharp(raw, { limitInputPixels: 2_000_000, animated: false })
      .rotate().resize(384, 384, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' }).jpeg({ quality: 75 }).toBuffer();
    if (image.length > 131072) return respond(413, {});
  } catch { return respond(400, {}); }
  const db = artworkClient(); if (!db) return respond(503, {});
  const name = `${createHash('sha256').update(new Uint8Array(image.buffer, image.byteOffset, image.byteLength)).digest('hex')}.jpg`;
  const { data: bucket, error: bucketError } = await db.storage.getBucket(ARTWORK_BUCKET);
  if (!bucket) {
    const { error } = await db.storage.createBucket(ARTWORK_BUCKET, {
      public: false, fileSizeLimit: 131072, allowedMimeTypes: ['image/jpeg'],
    });
    if (error && error.message !== 'The resource already exists') return respond(503, {});
  } else if (bucketError || bucket.public) {
    // Refuse a pre-existing public bucket: reads must follow live presence.
    return respond(503, {});
  }
  const { error } = await db.storage.from(ARTWORK_BUCKET).upload(name, image, {
    contentType: 'image/jpeg', upsert: true, cacheControl: '0',
  });
  if (error) return respond(503, {});
  // Prune expired cached objects; images are publicly readable only while referenced
  // by fresh presence, even before this best-effort garbage collection runs.
  const { data: objects } = await db.storage.from(ARTWORK_BUCKET).list('', {
    limit: 100, sortBy: { column: 'updated_at', order: 'desc' },
  });
  const old = (objects || []).filter(o => o.name !== name && /^[a-f0-9]{64}\.jpg$/.test(o.name)
    && Date.now() - Date.parse(o.updated_at || o.created_at) > 86_400_000).map(o => o.name);
  if (old.length) await db.storage.from(ARTWORK_BUCKET).remove(old);
  return respond(200, { image: `/api/presence-artwork/${name}` });
};
