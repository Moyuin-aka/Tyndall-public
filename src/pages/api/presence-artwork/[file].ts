import type { APIRoute } from 'astro';
import { GET as getPresence } from '../presence';
import { artworkClient, ARTWORK_BUCKET } from '../../../utils/artwork-storage';
export const prerender = false;
const missing = () => new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
export const GET: APIRoute = async context => {
  const file = context.params.file || '';
  if (!/^[a-f0-9]{64}\.jpg$/.test(file)) return missing();
  const response = await getPresence(context);
  if (!response.ok) return missing();
  const presence = await response.json();
  const reference = `/api/presence-artwork/${file}`;
  if (presence.state !== 'live' || (presence.activity?.image !== reference && presence.music?.image !== reference)) return missing();
  const db = artworkClient(); if (!db) return missing();
  const { data, error } = await db.storage.from(ARTWORK_BUCKET).download(file);
  if (error || !data || data.size > 131072) return missing();
  return new Response(await data.arrayBuffer(), { headers: {
    'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  } });
};
