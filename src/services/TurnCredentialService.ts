import crypto from 'crypto';
import { getTurnSecret, getAcceptedTurnSecrets, getSecretFingerprint } from '../config/security';

/**
 * Default TURN credential lifetime: 24 hours (86,400 seconds).
 * Must not be reduced in production without explicit authorization.
 */
export const DEFAULT_TURN_CREDENTIAL_TTL_SECONDS = 86400;
export const MIN_TURN_CREDENTIAL_TTL_SECONDS = 60;
export const MAX_TURN_CREDENTIAL_TTL_SECONDS = 604800; // 7 days
export const DEFAULT_TURN_DOMAIN = 'turnedge.konn3ct.net';
export const DEFAULT_TURN_REALM = 'turnedge.konn3ct.net';

/**
 * Default rate limiting for TURN credential refresh per participant session:
 * Allows up to 6 refresh requests per 60-second window (sufficient for initial join +
 * network transitions + ICE restarts while preventing abusive credential flooding).
 */
export const TURN_REFRESH_RATE_LIMIT_MAX_REQUESTS = 6;
export const TURN_REFRESH_RATE_LIMIT_WINDOW_SECONDS = 60;

export interface TurnIceServer {
  urls: string[];
  username: string;
  credential: string;
}

export interface TurnCredentialMetadata {
  ttlSeconds: number;
  issuedAt: number;
  expiresAt: number;
  refreshAfterSeconds: number;
  refreshAt: number;
}

export interface TurnRegionPool {
  region: string;
  domain: string;
  costPerGbUsd?: number;
  priority?: number;
}

export interface TurnCredentialsBundle extends TurnCredentialMetadata {
  iceServers: TurnIceServer[];
  sessionCorrelationId?: string;
  selectedRegion?: string;
}

export interface GenerateTurnCredentialsOptions {
  ttlSeconds?: number;
  nowMs?: number;
  turnDomain?: string;
  preferredRegion?: string;
  regionalPools?: TurnRegionPool[];
  secret?: string;
  sessionCorrelationId?: string;
}

export function parseRegionalTurnPools(rawJson?: string): TurnRegionPool[] {
  const source = rawJson ?? process.env.TURN_REGIONS_JSON;
  if (!source || !source.trim()) return [];
  try {
    const parsed = JSON.parse(source);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((p: any) => p && typeof p.region === 'string' && typeof p.domain === 'string' && p.domain.trim())
      .map((p: any) => ({
        region: p.region.trim().toLowerCase(),
        domain: p.domain.trim(),
        costPerGbUsd: typeof p.costPerGbUsd === 'number' ? p.costPerGbUsd : undefined,
        priority: typeof p.priority === 'number' ? p.priority : 100,
      }))
      .sort((a, b) => (a.priority ?? 100) - (b.priority ?? 100));
  } catch {
    return [];
  }
}

export function selectRegionalTurnDomain(
  preferredRegion?: string,
  pools?: TurnRegionPool[]
): { domain: string; region: string } {
  const activePools = pools ?? parseRegionalTurnPools();
  const normalized = preferredRegion?.trim().toLowerCase();
  if (normalized && activePools.length > 0) {
    const exact = activePools.find((p) => p.region === normalized);
    if (exact) return { domain: exact.domain, region: exact.region };
    const prefix = activePools.find((p) => p.region.startsWith(normalized) || normalized.startsWith(p.region));
    if (prefix) return { domain: prefix.domain, region: prefix.region };
  }
  if (activePools.length > 0) {
    return { domain: activePools[0].domain, region: activePools[0].region };
  }
  const fallbackDomain = (process.env.TURN_DOMAIN ?? DEFAULT_TURN_DOMAIN).trim() || DEFAULT_TURN_DOMAIN;
  return { domain: fallbackDomain, region: 'default' };
}

export interface CoturnValidationResult {
  valid: boolean;
  reason?: 'INVALID_USERNAME_FORMAT' | 'CREDENTIAL_EXPIRED' | 'HMAC_MISMATCH' | 'MISSING_SECRET';
  matchedSecretIndex?: number;
  matchedKeyFingerprint?: string;
  expiresAt?: number;
  userId?: string;
  stunIntegrityKeyHex?: string;
}

export interface TurnRefreshRateLimitResult {
  allowed: boolean;
  count: number;
  retryAfterMs: number;
}

const localRateLimitStore = new Map<string, { count: number; expiresAtMs: number }>();

/**
 * Resolves and validates the configured TURN credential TTL in seconds.
 * Retains 86,400 seconds (24 hours) as the production default when TURN_CREDENTIAL_TTL_SECONDS is unset.
 */
export function getTurnCredentialTtlSeconds(overrideTtlSeconds?: number): number {
  if (overrideTtlSeconds !== undefined) {
    if (
      !Number.isInteger(overrideTtlSeconds) ||
      overrideTtlSeconds < MIN_TURN_CREDENTIAL_TTL_SECONDS ||
      overrideTtlSeconds > MAX_TURN_CREDENTIAL_TTL_SECONDS
    ) {
      throw new Error(
        `[TURN_CONFIG] Invalid override ttlSeconds=${overrideTtlSeconds}. Must be an integer between ${MIN_TURN_CREDENTIAL_TTL_SECONDS} and ${MAX_TURN_CREDENTIAL_TTL_SECONDS}.`
      );
    }
    return overrideTtlSeconds;
  }

  const rawEnv = process.env.TURN_CREDENTIAL_TTL_SECONDS;
  if (!rawEnv || rawEnv.trim() === '') {
    return DEFAULT_TURN_CREDENTIAL_TTL_SECONDS;
  }

  const parsed = Number(rawEnv.trim());
  if (
    !Number.isInteger(parsed) ||
    parsed < MIN_TURN_CREDENTIAL_TTL_SECONDS ||
    parsed > MAX_TURN_CREDENTIAL_TTL_SECONDS
  ) {
    throw new Error(
      `[TURN_CONFIG] Invalid TURN_CREDENTIAL_TTL_SECONDS="${rawEnv}". Must be an integer between ${MIN_TURN_CREDENTIAL_TTL_SECONDS} and ${MAX_TURN_CREDENTIAL_TTL_SECONDS}.`
    );
  }

  return parsed;
}

/**
 * Computes the recommended proactive refresh schedule for a given TTL and issuance timestamp.
 * - For 24h (86,400s) TTL, refreshes 1 hour (3,600s) before expiry (at 82,800s).
 * - For shorter custom TTLs, refreshes at 80% of TTL (leaving a 20% safety buffer, min 15s).
 */
export function computeTurnRefreshSchedule(issuedAt: number, ttlSeconds: number): {
  expiresAt: number;
  refreshAfterSeconds: number;
  refreshAt: number;
} {
  const expiresAt = issuedAt + ttlSeconds;
  const safetyMarginSeconds = Math.min(3600, Math.max(15, Math.floor(ttlSeconds * 0.2)));
  const refreshAfterSeconds = Math.max(15, ttlSeconds - safetyMarginSeconds);
  const refreshAt = issuedAt + refreshAfterSeconds;
  return {
    expiresAt,
    refreshAfterSeconds,
    refreshAt,
  };
}

/**
 * Generates ephemeral HMAC-SHA1 TURN REST API credentials compatible with coturn 4.6.1 (`use-auth-secret`).
 * Never logs or exposes the shared secret or generated credential.
 */
export function generateTurnCredentials(
  userId: string,
  options: GenerateTurnCredentialsOptions = {}
): TurnCredentialsBundle {
  if (!userId || typeof userId !== 'string' || userId.trim() === '') {
    throw new Error('[TURN_AUTH] Valid non-empty userId is required to generate TURN credentials');
  }

  const sanitizedUserId = userId.trim();
  const opaqueSubject =
    options.sessionCorrelationId && /^scid_[a-f0-9]{12,32}$/i.test(options.sessionCorrelationId.trim())
      ? options.sessionCorrelationId.trim()
      : sanitizedUserId;
  const turnSecret = options.secret ?? getTurnSecret();
  const ttlSeconds = getTurnCredentialTtlSeconds(options.ttlSeconds);
  const regionalSelection = options.turnDomain
    ? { domain: options.turnDomain.trim() || DEFAULT_TURN_DOMAIN, region: options.preferredRegion?.trim().toLowerCase() || 'explicit' }
    : selectRegionalTurnDomain(options.preferredRegion, options.regionalPools);
  const turnDomain = regionalSelection.domain;

  const nowMs = options.nowMs ?? Date.now();
  const issuedAt = Math.floor(nowMs / 1000);
  const { expiresAt, refreshAfterSeconds, refreshAt } = computeTurnRefreshSchedule(issuedAt, ttlSeconds);

  const username = `${expiresAt}:${opaqueSubject}`;
  const credential = crypto.createHmac('sha1', turnSecret).update(username).digest('base64');

  const iceServers: TurnIceServer[] = [
    {
      urls: [
        `turns:${turnDomain}:443?transport=tcp`,
        `turn:${turnDomain}:443`,
        `turn:${turnDomain}:3478`,
      ],
      username,
      credential,
    },
  ];

  return {
    iceServers,
    ttlSeconds,
    issuedAt,
    expiresAt,
    refreshAfterSeconds,
    refreshAt,
    selectedRegion: regionalSelection.region,
    ...(options.sessionCorrelationId ? { sessionCorrelationId: opaqueSubject } : {}),
  };
}

/**
 * Exact implementation of coturn 4.6.1's `use-auth-secret` validation (`ns_turn_server.c` -> `get_user_key`).
 *
 * In coturn 4.6.1:
 * 1. Username must be `<unix_expiry_timestamp>:<userid>`.
 * 2. For new allocations, `unix_expiry_timestamp` must be strictly greater than coturn's current `turn_time()`
 *    (plus/minus clock skew). If `expiresAt <= nowEpochSeconds`, coturn rejects the allocation.
 * 3. coturn iterates through `rlm->secrets_list` in order (`i = 0 .. n-1`):
 *    - Computes `password = base64(HMAC-SHA1(secret[i], username))`
 *    - Computes STUN long-term MESSAGE-INTEGRITY key: `MD5("${username}:${realm}:${password}")`
 *    - Checks packet MESSAGE-INTEGRITY against that key. If it matches, authentication succeeds immediately.
 */
export function verifyTurnCredentialWithCoturnHmac(
  username: string,
  credential: string,
  secrets?: string | string[],
  options: { nowMs?: number; clockSkewAllowanceSeconds?: number; realm?: string } = {}
): CoturnValidationResult {
  if (!username || typeof username !== 'string' || !credential || typeof credential !== 'string') {
    return { valid: false, reason: 'INVALID_USERNAME_FORMAT' };
  }

  const colonIdx = username.indexOf(':');
  if (colonIdx <= 0 || colonIdx === username.length - 1) {
    return { valid: false, reason: 'INVALID_USERNAME_FORMAT' };
  }

  const timestampStr = username.slice(0, colonIdx);
  const extractedUserId = username.slice(colonIdx + 1);
  if (!/^\d+$/.test(timestampStr)) {
    return { valid: false, reason: 'INVALID_USERNAME_FORMAT' };
  }

  const expiresAt = Number(timestampStr);
  const nowSeconds = Math.floor((options.nowMs ?? Date.now()) / 1000);
  const skew = options.clockSkewAllowanceSeconds ?? 0;

  if (expiresAt + skew <= nowSeconds) {
    return {
      valid: false,
      reason: 'CREDENTIAL_EXPIRED',
      expiresAt,
      userId: extractedUserId,
    };
  }

  const secretList: string[] = Array.isArray(secrets)
    ? secrets
    : typeof secrets === 'string'
      ? [secrets]
      : getAcceptedTurnSecrets();

  if (secretList.length === 0) {
    return { valid: false, reason: 'MISSING_SECRET' };
  }

  const realm = options.realm ?? DEFAULT_TURN_REALM;
  const candidateBuf = Buffer.from(credential, 'utf8');

  for (let i = 0; i < secretList.length; i++) {
    const secret = secretList[i];
    if (!secret) continue;
    const expectedPassword = crypto.createHmac('sha1', secret).update(username).digest('base64');
    const expectedBuf = Buffer.from(expectedPassword, 'utf8');

    if (candidateBuf.length === expectedBuf.length && crypto.timingSafeEqual(candidateBuf, expectedBuf)) {
      const stunIntegrityKeyHex = crypto
        .createHash('md5')
        .update(`${username}:${realm}:${expectedPassword}`)
        .digest('hex');

      return {
        valid: true,
        matchedSecretIndex: i,
        matchedKeyFingerprint: getSecretFingerprint(secret),
        expiresAt,
        userId: extractedUserId,
        stunIntegrityKeyHex,
      };
    }
  }

  return {
    valid: false,
    reason: 'HMAC_MISMATCH',
    expiresAt,
    userId: extractedUserId,
  };
}

/**
 * Enforces per-participant TURN credential refresh rate limiting across all signaling replicas
 * via Redis (with automatic in-memory fallback when Redis is unavailable).
 */
export async function checkTurnRefreshRateLimit(
  redisClient: { incr?: (key: string) => Promise<number>; pexpire?: (key: string, ms: number) => Promise<number>; pttl?: (key: string) => Promise<number> } | null | undefined,
  roomId: string,
  identityKey: string,
  options: {
    maxRequests?: number;
    windowSeconds?: number;
    nowMs?: number;
  } = {}
): Promise<TurnRefreshRateLimitResult> {
  const maxRequests = options.maxRequests ?? TURN_REFRESH_RATE_LIMIT_MAX_REQUESTS;
  const windowSeconds = options.windowSeconds ?? TURN_REFRESH_RATE_LIMIT_WINDOW_SECONDS;
  const windowMs = windowSeconds * 1000;
  const nowMs = options.nowMs ?? Date.now();
  const key = `ratelimit:turn_refresh:${roomId}:${identityKey}`;

  if (redisClient && typeof redisClient.incr === 'function' && options.nowMs === undefined) {
    try {
      const count = await redisClient.incr(key);
      if (count === 1 && typeof redisClient.pexpire === 'function') {
        await redisClient.pexpire(key, windowMs);
      }
      if (count > maxRequests) {
        let ttlMs = windowMs;
        if (typeof redisClient.pttl === 'function') {
          const currentTtl = await redisClient.pttl(key);
          if (currentTtl > 0) ttlMs = currentTtl;
        }
        return {
          allowed: false,
          count,
          retryAfterMs: ttlMs,
        };
      }
      return {
        allowed: true,
        count,
        retryAfterMs: 0,
      };
    } catch {
      // Fall through to local in-memory rate limiter if Redis throws
    }
  }

  // Prune expired local rate-limit entries
  if (localRateLimitStore.size > 5000) {
    for (const [k, v] of localRateLimitStore.entries()) {
      if (v.expiresAtMs <= nowMs) {
        localRateLimitStore.delete(k);
      }
    }
  }

  const existing = localRateLimitStore.get(key);
  if (!existing || existing.expiresAtMs <= nowMs) {
    localRateLimitStore.set(key, { count: 1, expiresAtMs: nowMs + windowMs });
    return { allowed: true, count: 1, retryAfterMs: 0 };
  }

  existing.count += 1;
  if (existing.count > maxRequests) {
    return {
      allowed: false,
      count: existing.count,
      retryAfterMs: Math.max(1, existing.expiresAtMs - nowMs),
    };
  }

  return {
    allowed: true,
    count: existing.count,
    retryAfterMs: 0,
  };
}

/**
 * Clears in-memory rate-limit state (used in unit tests).
 */
export function resetTurnRefreshRateLimitStore(): void {
  localRateLimitStore.clear();
}

const SENSITIVE_KEYS = new Set([
  'credential',
  'password',
  'username',
  'turnsecret',
  'turn_secret',
  'turnsecretprevious',
  'turn_secret_previous',
  'previoussecret',
  'previous_secret',
  'secret',
]);

/**
 * Redacts any TURN credential or shared secret fields from an object before logging.
 */
export function sanitizeTurnLogPayload<T>(payload: T): T {
  if (payload === null || payload === undefined) return payload;
  if (typeof payload !== 'object') return payload;
  if (Array.isArray(payload)) {
    return payload.map((item) => sanitizeTurnLogPayload(item)) as unknown as T;
  }

  const copy: Record<string, any> = {};
  for (const [k, v] of Object.entries(payload as Record<string, any>)) {
    if (SENSITIVE_KEYS.has(k.toLowerCase())) {
      copy[k] = '[REDACTED]';
    } else if (v && typeof v === 'object') {
      copy[k] = sanitizeTurnLogPayload(v);
    } else {
      copy[k] = v;
    }
  }
  return copy as T;
}
