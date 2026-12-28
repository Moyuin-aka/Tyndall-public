import type { ExternalGamePayload, ExternalMusicPayload, PresencePayload } from './presence';

const RECORD_PREFIX = 'nowcast-v1';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64url(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function key(secret: string, usage: KeyUsage[]) {
  const material = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(`Tyndall/Nowcast/presence/v1\0${secret}`),
  );
  return crypto.subtle.importKey('raw', material, 'AES-GCM', false, usage);
}

/** Encrypt the public presence record before it enters the legacy status table. */
export async function sealPresence(payload: PresencePayload | ExternalMusicPayload | ExternalGamePayload, secret: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    await key(secret, ['encrypt']),
    encoder.encode(JSON.stringify(payload)),
  ));
  return `${RECORD_PREFIX}.${base64url(iv)}.${base64url(ciphertext)}`;
}

/** Authentication failure, corruption, or an unknown record version is a cache miss. */
export async function openPresence(record: unknown, secret: string): Promise<unknown | null> {
  if (typeof record !== 'string') return null;
  const [prefix, encodedIv, encodedCiphertext, extra] = record.split('.');
  if (prefix !== RECORD_PREFIX || !encodedIv || !encodedCiphertext || extra) return null;
  try {
    const iv = fromBase64url(encodedIv);
    if (iv.byteLength !== 12) return null;
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      await key(secret, ['decrypt']),
      fromBase64url(encodedCiphertext),
    );
    return JSON.parse(decoder.decode(plaintext));
  } catch {
    return null;
  }
}
