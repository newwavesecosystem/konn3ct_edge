import { PrismaClient } from '@prisma/client';

// Add prisma to the Node.js global type
declare global {
  var prisma: PrismaClient | undefined;
}

function getDatabaseUrl(): string | undefined {
  let url = process.env.DATABASE_URL;
  if (!url) return undefined;

  const limit = process.env.DB_CONNECTION_LIMIT || '2';
  const timeout = process.env.DB_POOL_TIMEOUT || '20';

  if (!url.includes('connection_limit=')) {
    const separator = url.includes('?') ? '&' : '?';
    url = `${url}${separator}connection_limit=${limit}&pool_timeout=${timeout}&connect_timeout=30`;
  }

  if (url.includes(':25060') && !url.includes('pgbouncer=true')) {
    url = `${url}&pgbouncer=true`;
  }

  return url;
}

const dbUrl = getDatabaseUrl();

const basePrisma =
  global.prisma ||
  new PrismaClient({
    datasources: dbUrl ? { db: { url: dbUrl } } : undefined,
  });

if (process.env.NODE_ENV !== 'production') {
  global.prisma = basePrisma;
}

export const LEGACY_ROOM_SELECT: Record<string, boolean> = {
  id: true,
  name: true,
  slug: true,
  ownerId: true,
  teamId: true,
  isWaitingRoomEnabled: true,
  mode: true,
  recordingSetting: true,
  guestJoinAllowed: true,
  accessPin: true,
  logoutUrl: true,
  maxParticipants: true,
  maxWebinarAudience: true,
  maxActiveCameras: true,
  aiFeaturesEnabled: true,
  captionsEnabled: true,
  donationsEnabled: true,
  virtualBackgroundEnabled: true,
  networkDetectionEnabled: true,
  poorNetworkRttMs: true,
  poorNetworkLossPercent: true,
  poorNetworkJitterMs: true,
  networkWindowSize: true,
  networkMonitorIntervalMs: true,
  persistChat: true,
  largeRoomMode: true,
  largeRoomEnabled: true,
  maxActiveVideoPublishers: true,
  maxActiveAudioPublishers: true,
  maxScreenShares: true,
  maxViewersPerRelayRouter: true,
  relayProvisionThresholdPercent: true,
  createdAt: true,
};

let roomColumnsEnsured = false;
let ensureInFlight: Promise<boolean> | null = null;

export async function ensureRoomColumns(force = false): Promise<boolean> {
  if (roomColumnsEnsured && !force) return true;
  if (ensureInFlight && !force) return ensureInFlight;

  const runEnsure = async (): Promise<boolean> => {
    if (!dbUrl || typeof (basePrisma as any).$executeRawUnsafe !== 'function') {
      return false;
    }
    const statements = [
      'ALTER TABLE "Room" ADD COLUMN IF NOT EXISTS "brandingImage" TEXT',
      'ALTER TABLE "Room" ADD COLUMN IF NOT EXISTS "meetingMaxDuration" INTEGER',
    ];
    try {
      for (const sql of statements) {
        await (basePrisma as any).$executeRawUnsafe(sql);
      }
      roomColumnsEnsured = true;
      return true;
    } catch (primaryErr: any) {
      // If connected through DigitalOcean PgBouncer (:25060), attempt DDL over direct port (:25061)
      if (dbUrl.includes(':25060')) {
        let directClient: PrismaClient | null = null;
        try {
          const directUrl = dbUrl
            .replace(':25060', ':25061')
            .replace(/[?&]pgbouncer=true/g, '');
          directClient = new PrismaClient({
            datasources: { db: { url: directUrl } },
          });
          for (const sql of statements) {
            await (directClient as any).$executeRawUnsafe(sql);
          }
          roomColumnsEnsured = true;
          return true;
        } catch (directErr: any) {
          console.warn(
            '[DB] Direct-port Room column auto-migration warning:',
            directErr?.message || directErr
          );
        } finally {
          if (directClient) {
            await directClient.$disconnect().catch(() => {});
          }
        }
      }
      console.warn(
        '[DB] Room column auto-migration warning (will use legacy select + Redis fallback if needed):',
        primaryErr?.message || primaryErr
      );
      return false;
    } finally {
      ensureInFlight = null;
    }
  };

  ensureInFlight = runEnsure();
  return ensureInFlight;
}

// Store brandingImage & meetingMaxDuration in Redis + memory when DB column is not yet migrated
const memoryRoomBrandingMeta = new Map<
  string,
  { brandingImage: string | null; meetingMaxDuration: number | null }
>();

function getLazyRedis(): any {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { redis } = require('./redis');
    return redis;
  } catch {
    return null;
  }
}

async function saveFallbackRoomMeta(
  room: { id?: string; slug?: string },
  meta: { brandingImage?: string | null; meetingMaxDuration?: number | null }
) {
  const keys = [
    room.slug ? `room:branding_meta:slug:${room.slug}` : null,
    room.id ? `room:branding_meta:id:${room.id}` : null,
  ].filter(Boolean) as string[];
  if (keys.length === 0) return;

  const existing = (await loadFallbackRoomMeta(room)) || {
    brandingImage: null,
    meetingMaxDuration: null,
  };
  const merged = {
    brandingImage:
      meta.brandingImage !== undefined ? meta.brandingImage : existing.brandingImage,
    meetingMaxDuration:
      meta.meetingMaxDuration !== undefined
        ? meta.meetingMaxDuration
        : existing.meetingMaxDuration,
  };

  for (const k of keys) {
    memoryRoomBrandingMeta.set(k, merged);
    const redis = getLazyRedis();
    if (redis && typeof redis.set === 'function') {
      await redis
        .set(k, JSON.stringify(merged), 'EX', 60 * 60 * 24 * 30)
        .catch(() => {});
    }
  }
}

async function loadFallbackRoomMeta(room: {
  id?: string;
  slug?: string;
}): Promise<{ brandingImage: string | null; meetingMaxDuration: number | null }> {
  const keys = [
    room.slug ? `room:branding_meta:slug:${room.slug}` : null,
    room.id ? `room:branding_meta:id:${room.id}` : null,
  ].filter(Boolean) as string[];

  for (const k of keys) {
    const redis = getLazyRedis();
    if (redis && typeof redis.get === 'function') {
      try {
        const raw = await redis.get(k);
        if (raw) {
          const parsed = JSON.parse(raw);
          const norm = {
            brandingImage: parsed?.brandingImage ?? null,
            meetingMaxDuration: parsed?.meetingMaxDuration ?? null,
          };
          memoryRoomBrandingMeta.set(k, norm);
          return norm;
        }
      } catch {
        // fall through to memory
      }
    }
    if (memoryRoomBrandingMeta.has(k)) {
      return memoryRoomBrandingMeta.get(k)!;
    }
  }

  return { brandingImage: null, meetingMaxDuration: null };
}

function isMissingRoomColumnError(err: any): boolean {
  if (!err) return false;
  if (err.code === 'P2022') return true;
  const msg = String(err.message || '');
  return (
    msg.includes('Room.brandingImage') ||
    msg.includes('Room.meetingMaxDuration') ||
    (msg.includes('does not exist in the current database') && msg.includes('Room'))
  );
}

function buildLegacyArgs(args: any): {
  sanitizedArgs: any;
  extractedMeta: { brandingImage?: string | null; meetingMaxDuration?: number | null };
} {
  if (!args || typeof args !== 'object') {
    return {
      sanitizedArgs: { select: { ...LEGACY_ROOM_SELECT } },
      extractedMeta: {},
    };
  }

  const sanitizedArgs: any = { ...args };
  const extractedMeta: {
    brandingImage?: string | null;
    meetingMaxDuration?: number | null;
  } = {};

  if (sanitizedArgs.data && typeof sanitizedArgs.data === 'object') {
    const dataCopy = { ...sanitizedArgs.data };
    if ('brandingImage' in dataCopy) {
      extractedMeta.brandingImage = dataCopy.brandingImage ?? null;
      delete dataCopy.brandingImage;
    }
    if ('meetingMaxDuration' in dataCopy) {
      extractedMeta.meetingMaxDuration = dataCopy.meetingMaxDuration ?? null;
      delete dataCopy.meetingMaxDuration;
    }
    sanitizedArgs.data = dataCopy;
  }

  if (sanitizedArgs.select && typeof sanitizedArgs.select === 'object') {
    const selCopy = { ...sanitizedArgs.select };
    delete selCopy.brandingImage;
    delete selCopy.meetingMaxDuration;
    sanitizedArgs.select = selCopy;
  } else if (sanitizedArgs.include && typeof sanitizedArgs.include === 'object') {
    const combinedSelect: Record<string, any> = {
      ...LEGACY_ROOM_SELECT,
      ...sanitizedArgs.include,
    };
    delete sanitizedArgs.include;
    sanitizedArgs.select = combinedSelect;
  } else {
    sanitizedArgs.select = { ...LEGACY_ROOM_SELECT };
  }

  return { sanitizedArgs, extractedMeta };
}

async function hydrateFallbackRoomResult(
  result: any,
  extractedMeta?: { brandingImage?: string | null; meetingMaxDuration?: number | null }
): Promise<any> {
  if (!result) return result;
  if (Array.isArray(result)) {
    return Promise.all(
      result.map((item) => hydrateFallbackRoomResult(item, extractedMeta))
    );
  }
  if (typeof result === 'object') {
    if (
      extractedMeta &&
      (extractedMeta.brandingImage !== undefined ||
        extractedMeta.meetingMaxDuration !== undefined)
    ) {
      await saveFallbackRoomMeta(result, extractedMeta);
    }
    const meta = await loadFallbackRoomMeta(result);
    return {
      ...result,
      brandingImage:
        result.brandingImage !== undefined
          ? result.brandingImage
          : meta.brandingImage,
      meetingMaxDuration:
        result.meetingMaxDuration !== undefined
          ? result.meetingMaxDuration
          : meta.meetingMaxDuration,
    };
  }
  return result;
}

export function wrapRoomDelegate(roomDelegate: any) {
  if (!roomDelegate || roomDelegate.__isResilientWrapped) return roomDelegate;

  let useLegacyRoomFallback = false;
  const origFindUnique = roomDelegate.findUnique;
  const methodsToWrap = [
    'findUnique',
    'findFirst',
    'findMany',
    'create',
    'update',
  ] as const;

  for (const method of methodsToWrap) {
    const orig = roomDelegate[method];
    if (typeof orig !== 'function') continue;

    roomDelegate[method] = async function resilientRoomMethod(args?: any) {
      const executeLegacy = async () => {
        const { sanitizedArgs, extractedMeta } = buildLegacyArgs(args);
        if (
          method === 'update' &&
          sanitizedArgs.data &&
          Object.keys(sanitizedArgs.data).length === 0 &&
          typeof origFindUnique === 'function'
        ) {
          const rawResult = await origFindUnique.call(this, {
            where: sanitizedArgs.where,
            select: sanitizedArgs.select,
          });
          return hydrateFallbackRoomResult(rawResult, extractedMeta);
        }
        const rawResult = await orig.call(this, sanitizedArgs);
        return hydrateFallbackRoomResult(rawResult, extractedMeta);
      };

      if (useLegacyRoomFallback) {
        return executeLegacy();
      }

      try {
        return await orig.call(this, args);
      } catch (err: any) {
        if (!isMissingRoomColumnError(err)) {
          throw err;
        }
        // 1. Attempt to auto-create the missing columns in PostgreSQL and retry once
        const migrated = await ensureRoomColumns(true);
        if (migrated) {
          try {
            return await orig.call(this, args);
          } catch (retryErr: any) {
            if (!isMissingRoomColumnError(retryErr)) {
              throw retryErr;
            }
          }
        }
        // 2. Latch legacy column selection + Redis metadata persistence for subsequent calls
        useLegacyRoomFallback = true;
        return executeLegacy();
      }
    };
  }

  roomDelegate.__isResilientWrapped = true;
  return roomDelegate;
}

if ((basePrisma as any).room) {
  wrapRoomDelegate((basePrisma as any).room);
}

export const db = basePrisma;

// Trigger background column check on startup in non-test environments
if (process.env.NODE_ENV !== 'test' && dbUrl) {
  void ensureRoomColumns(false);
}
