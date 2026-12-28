import { z } from 'zod';

export const PRESENCE_TTL_MS = 180_000;
const text = (max: number) => z.string().trim().min(1).max(max);
const timestamp = z.string().datetime({ offset: true });
// Canonical CDN URLs only: no credentials, ports, escapes, queries or fragments.
// Absolute end assertion also rejects a trailing newline (unlike JavaScript `$`).
const videoCover = z.string().max(512).regex(
  /^https:\/\/i[012]\.hdslb\.com\/bfs\/archive\/[A-Za-z0-9_-]+\.(?:jpe?g|png|webp)(?:@[A-Za-z0-9_]+)?(?![\s\S])/,
);
export const artworkReference = z.string().regex(/^\/api\/presence-artwork\/[a-f0-9]{64}\.jpg(?![\s\S])/);
export const musicSchema = z.object({
  state: z.literal('playing'),
  title: text(200),
  artist: z.string().trim().max(200),
  album: z.string().trim().max(200),
  image: artworkReference.optional(),
}).strict().nullable();
export const presenceSchema = z.object({
  version: z.literal(1),
  activity: z.object({
    kind: z.enum(['coding', 'vibe', 'writing', 'ai', 'browsing', 'reading', 'video', 'game', 'other']),
    title: text(120),
    source: text(80),
    startedAt: timestamp.nullish(),
    image: z.union([videoCover, artworkReference]).optional(),
  }).strict().refine(activity => activity.image === undefined
    || (activity.kind === 'video' && activity.source === 'B站' && videoCover.safeParse(activity.image).success)
    || (activity.kind === 'reading' && activity.source === 'Kindle' && artworkReference.safeParse(activity.image).success)
    || (activity.kind === 'game' && (activity.source === 'Switch' || activity.source === 'Switch 2') && artworkReference.safeParse(activity.image).success), {
    message: 'Only validated video, Kindle, or Switch covers are allowed', path: ['image'],
  }).nullable(),
  music: musicSchema,
  observedAt: timestamp,
}).strict();
export const externalMusicSchema = z.object({
  version: z.literal(1),
  music: musicSchema,
  observedAt: timestamp,
}).strict();
export const externalGameSchema = z.object({
  version: z.literal(1),
  activity: z.object({
    kind: z.literal('game'),
    title: text(120),
    source: z.enum(['Switch', 'Switch 2']),
    startedAt: timestamp.nullish(),
    image: artworkReference.optional(),
  }).strict().nullable(),
  observedAt: timestamp,
}).strict();

export type PresencePayload = z.infer<typeof presenceSchema>;
export type ExternalMusicPayload = z.infer<typeof externalMusicSchema>;
export type ExternalGamePayload = z.infer<typeof externalGameSchema>;
export interface PublicPresence {
  version: 1;
  state: 'live' | 'idle' | 'stale';
  activity: PresencePayload['activity'];
  music: PresencePayload['music'];
  receivedAt: string | null;
  expiresAt: string | null;
}

export function publicPresence(payload: unknown, receivedAt: string | null, now = Date.now()): PublicPresence {
  const parsed = presenceSchema.safeParse(payload);
  const received = Date.parse(receivedAt ?? '');
  const validTime = Number.isFinite(received) && received <= now + 30_000;
  const fresh = validTime && now - received < PRESENCE_TTL_MS;
  const activity = fresh && parsed.success ? parsed.data.activity : null;
  const music = fresh && parsed.success ? parsed.data.music : null;
  return {
    version: 1,
    state: !parsed.success || !fresh ? 'stale' : activity || music ? 'live' : 'idle',
    activity,
    music,
    receivedAt: validTime ? receivedAt : null,
    expiresAt: validTime ? new Date(received + PRESENCE_TTL_MS).toISOString() : null,
  };
}

export function mergePresence(
  primaryPayload: unknown,
  primaryReceivedAt: string | null,
  externalMusicPayload: unknown,
  externalMusicReceivedAt: string | null,
  externalGamePayload: unknown = null,
  externalGameReceivedAt: string | null = null,
  now = Date.now(),
): PublicPresence {
  const primary = publicPresence(primaryPayload, primaryReceivedAt, now);
  const primaryReceived = Date.parse(primary.receivedAt ?? '');
  const primaryValidTime = Number.isFinite(primaryReceived);
  const primaryFresh = primaryValidTime && now - primaryReceived < PRESENCE_TTL_MS && primary.state !== 'stale';

  const extMusicParsed = externalMusicSchema.safeParse(externalMusicPayload);
  const extMusicReceived = Date.parse(externalMusicReceivedAt ?? '');
  const extMusicValidTime = Number.isFinite(extMusicReceived) && extMusicReceived <= now + 30_000;
  const extMusicFresh = extMusicValidTime && now - extMusicReceived < PRESENCE_TTL_MS && extMusicParsed.success;
  const extMusic = extMusicFresh ? extMusicParsed.data.music : null;

  const extGameParsed = externalGameSchema.safeParse(externalGamePayload);
  const extGameReceived = Date.parse(externalGameReceivedAt ?? '');
  const extGameValidTime = Number.isFinite(extGameReceived) && extGameReceived <= now + 30_000;
  const extGameFresh = extGameValidTime && now - extGameReceived < PRESENCE_TTL_MS && extGameParsed.success;
  const extGame = extGameFresh ? extGameParsed.data.activity : null;

  const activity = extGame ?? primary.activity;
  const music = primary.music ?? extMusic;

  const activeSources: Array<{ ts: number; iso: string }> = [];
  if (extGame && externalGameReceivedAt) {
    activeSources.push({ ts: extGameReceived, iso: externalGameReceivedAt });
  } else if (primary.activity && primaryFresh && primary.receivedAt) {
    activeSources.push({ ts: primaryReceived, iso: primary.receivedAt });
  }
  if (primary.music && primaryFresh && primary.receivedAt) {
    activeSources.push({ ts: primaryReceived, iso: primary.receivedAt });
  } else if (extMusic && externalMusicReceivedAt) {
    activeSources.push({ ts: extMusicReceived, iso: externalMusicReceivedAt });
  }

  if (activeSources.length > 0) {
    const latest = activeSources.reduce((best, cur) => (cur.ts >= best.ts ? cur : best));
    return {
      version: 1,
      state: 'live',
      activity,
      music,
      receivedAt: latest.iso,
      expiresAt: new Date(latest.ts + PRESENCE_TTL_MS).toISOString(),
    };
  }

  const freshIdleSources: Array<{ ts: number; iso: string }> = [];
  if (primaryFresh && primary.receivedAt) freshIdleSources.push({ ts: primaryReceived, iso: primary.receivedAt });
  if (extGameFresh && externalGameReceivedAt) freshIdleSources.push({ ts: extGameReceived, iso: externalGameReceivedAt });
  if (extMusicFresh && externalMusicReceivedAt) freshIdleSources.push({ ts: extMusicReceived, iso: externalMusicReceivedAt });

  if (freshIdleSources.length > 0) {
    const latest = freshIdleSources.reduce((best, cur) => (cur.ts >= best.ts ? cur : best));
    return {
      version: 1,
      state: 'idle',
      activity: null,
      music: null,
      receivedAt: latest.iso,
      expiresAt: new Date(latest.ts + PRESENCE_TTL_MS).toISOString(),
    };
  }

  return primary;
}
