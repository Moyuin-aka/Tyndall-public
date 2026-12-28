import { timingSafeEqual } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
export const ARTWORK_BUCKET = 'nowcast-artwork';
const env = (key: string): string | undefined => process.env[key] ?? import.meta.env[key];
export function artworkClient() {
  const url = env('PUBLIC_SUPABASE_URL'); const key = env('SUPABASE_SERVICE_ROLE_KEY');
  return url && key ? createClient(url, key, { auth: { persistSession: false } }) : null;
}
export function artworkAuthorized(value: string | null): boolean {
  const secret = env('NOW_PLAYING_SECRET');
  if (!secret || !value) return false;
  const a = new TextEncoder().encode(secret); const b = new TextEncoder().encode(value);
  return a.length === b.length && timingSafeEqual(a, b);
}
