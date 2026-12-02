import Redis from 'ioredis';
import { logger } from './logger';
import { redisLatencyGauge } from './telemetry';

const redisUrl = process.env.REDIS_URL || 'redis://redis:6379';

function attachMockLuaSupport(client: any) {
  if (!client.xadd) {
    client.xadd = async () => '1-0';
  }
  const origEval = typeof client.eval === 'function' ? client.eval.bind(client) : async () => 1;
  client.eval = async function(script: string, numKeys: number, ...args: any[]) {
    // 1. Session Resumption: ACQUIRE_SESSION_LEASE_SCRIPT
    if (typeof script === 'string' && (script.includes('ACQUIRE_SESSION_LEASE_SCRIPT') || script.includes('admissionsKey'))) {
      const admissionsKey = args[0];
      const sessionsKey = args[1];
      const identityKey = args[2];
      const podId = args[3];
      const connectionId = args[4];
      const expectedAdmissionGen = Number(args[5]);
      const nowMs = Number(args[6]);

      const admissionRaw = await client.hget(admissionsKey, identityKey);
      if (!admissionRaw) return [0, 'NO_ADMISSION'];

      const admission = JSON.parse(admissionRaw);
      if (admission.status !== 'ACTIVE') return [0, 'NOT_ACTIVE', admission.status];
      if (!expectedAdmissionGen || expectedAdmissionGen <= 0) return [0, 'INVALID_ADMISSION_GEN'];

      const currentAdmGen = Number(admission.admissionGeneration) || 1;
      if (currentAdmGen !== expectedAdmissionGen) return [0, 'ADMISSION_GEN_MISMATCH', currentAdmGen];

      const currentSessionRaw = await client.hget(sessionsKey, identityKey);
      let nextSessionGen = 1;
      let nextStateVer = admission.sessionStateVersion || 1;

      if (currentSessionRaw) {
        const currentSession = JSON.parse(currentSessionRaw);
        if (currentSession.sessionGeneration) {
          nextSessionGen = Number(currentSession.sessionGeneration) + 1;
        }
        if (currentSession.sessionStateVersion) {
          nextStateVer = Math.max(nextStateVer, Number(currentSession.sessionStateVersion) + 1);
        } else {
          nextStateVer = nextStateVer + 1;
        }
      } else {
        nextStateVer = nextStateVer + 1;
      }

      const newSession = {
        signalingPodId: podId,
        connectionId: connectionId,
        sessionGeneration: nextSessionGen,
        admissionGeneration: admission.admissionGeneration,
        sessionStateVersion: nextStateVer,
        lastSeenAt: nowMs
      };

      await client.hset(sessionsKey, identityKey, JSON.stringify(newSession));
      await client.expire(sessionsKey, 86400);

      admission.sessionStateVersion = nextStateVer;
      await client.hset(admissionsKey, identityKey, JSON.stringify(admission));
      await client.expire(admissionsKey, 86400);

      return [1, JSON.stringify(newSession), JSON.stringify(admission)];
    }

    // 2. Session Resumption: RELEASE_SESSION_LEASE_SCRIPT
    if (typeof script === 'string' && (script.includes('RELEASE_SESSION_LEASE_SCRIPT') || script.includes('currentSession.connectionId == connectionId'))) {
      const sessionsKey = args[0];
      const identityKey = args[1];
      const connectionId = args[2];
      const sessionGen = Number(args[3]);

      const currentSessionRaw = await client.hget(sessionsKey, identityKey);
      if (!currentSessionRaw) return 1;

      const currentSession = JSON.parse(currentSessionRaw);
      if (currentSession.connectionId === connectionId && Number(currentSession.sessionGeneration) === sessionGen) {
        await client.hdel(sessionsKey, identityKey);
        return 1;
      } else {
        return 0;
      }
    }

    // 3. Session Resumption: UPDATE_MEETING_ADMISSION_ROLE_SCRIPT
    if (typeof script === 'string' && script.includes('admission.role = newRole')) {
      const admissionsKey = args[0];
      const identityKey = args[1];
      const newRole = args[2];
      const admissionRaw = await client.hget(admissionsKey, identityKey);
      if (!admissionRaw) return [0, 'NO_ADMISSION'];
      const admission = JSON.parse(admissionRaw);
      if (admission.status !== 'ACTIVE') return [0, 'NOT_ACTIVE', admission.status];
      admission.role = newRole;
      admission.sessionStateVersion = (Number(admission.sessionStateVersion) || 0) + 1;
      await client.hset(admissionsKey, identityKey, JSON.stringify(admission));
      return [1, JSON.stringify(admission)];
    }

    // 4. Recording Control: RECORDING_CAS_SCRIPT
    if (typeof script === 'string' && script.includes('STOP_REQUESTED')) {
      const key = args[0];
      const expected = args[1];
      const newState = args[2];
      const ttl = Number(args[3]) || 86400;
      const current = await client.get(key);
      if (current === 'STOP_REQUESTED' || current === 'STOPPING' || current === 'STOPPED') {
        if (newState === 'STARTING' || newState === 'RECORDING') {
          return [0, current];
        }
      }
      if (expected === 'ANY' || current === expected || (!current && expected === 'NONE')) {
        await client.set(key, newState, 'EX', ttl);
        return [1, newState];
      }
      return [0, current || 'NONE'];
    }

    // 5. RoomTopologyRegistry: renewPrimaryLease
    if (typeof script === 'string' && script.includes('self_fenced')) {
      const leaseKey = args[0];
      const leaseToken = args[1];
      const newExpiresAt = args[2];
      const nowStr = args[3];
      const token = await client.hget(leaseKey, 'leaseToken');
      const gen = await client.hget(leaseKey, 'primaryGeneration');
      if (token && token === leaseToken) {
        await client.hset(leaseKey, {
          leaseExpiresAt: newExpiresAt,
          state: 'ACTIVE',
          updatedAt: nowStr,
        });
        return [1, gen];
      }
      return [0, 'self_fenced'];
    }

    // 6. RoomTopologyRegistry: reserveRelayCapacity
    if (typeof script === 'string' && script.includes('capacity_preparing')) {
      const roomId = args[0];
      const participantId = args[1];
      const consumerCost = Number(args[2]) || 2;
      const maxConsumers = Number(args[3]) || 500;
      const maxViewers = Number(args[4]) || 250;
      const prefix = `room:${roomId}:routerCapacity:`;
      const keys = await client.keys(`${prefix}*`);
      let bestKey: string | null = null;
      let bestLoad = 999999;

      for (const capKey of keys) {
        const routerKey = capKey.slice(prefix.length);
        const role = await client.hget(capKey, 'role');
        const state = await client.hget(capKey, 'state');
        if (role === 'relay' && (state === 'READY' || !state)) {
          const estConsumers = Number((await client.hget(capKey, 'estimatedConsumerCount')) || '0');
          const curViewers = Number((await client.hget(capKey, 'currentViewerCount')) || '0');
          if (estConsumers + consumerCost <= maxConsumers && curViewers + 1 <= maxViewers) {
            if (estConsumers < bestLoad) {
              bestLoad = estConsumers;
              bestKey = routerKey;
            }
          }
        }
      }

      if (bestKey) {
        const targetCapKey = `${prefix}${bestKey}`;
        await client.hincrby(targetCapKey, 'estimatedConsumerCount', consumerCost);
        await client.hincrby(targetCapKey, 'currentViewerCount', 1);
        await client.hset(`room:${roomId}:participantRouterMap`, participantId, bestKey);
        return [1, bestKey];
      }
      return [0, 'capacity_preparing'];
    }

    // 7. SpeakerPromotionRegistry: reservePrimarySpeakerCapacity
    if (typeof script === 'string' && script.includes('speaker_slots_exceeded')) {
      const capacityKey = args[0];
      const budgetNeeded = Number(args[1]) || 2;
      const raw = await client.hgetall(capacityKey);
      const reservedSlots = Number(raw?.reservedSpeakerSlots || '0');
      const maxSlots = Number(raw?.maxPromotedSpeakers || '10');
      const reservedSpeakerProducers = Number(raw?.reservedPrimaryProducerBudget || '0');
      const maxProducers = Number(raw?.maxPrimaryProducerBudget || '30');
      const nonSpeakerUsage = Number(raw?.nonSpeakerPrimaryProducerUsage || '0');

      if (reservedSlots + 1 > maxSlots) {
        return [0, 'speaker_slots_exceeded'];
      }
      if (nonSpeakerUsage + reservedSpeakerProducers + budgetNeeded > maxProducers) {
        return [0, 'primary_producer_budget_exceeded'];
      }
      await client.hincrby(capacityKey, 'reservedSpeakerSlots', 1);
      await client.hincrby(capacityKey, 'reservedPrimaryProducerBudget', budgetNeeded);
      return [1, 'success'];
    }

    // 8. SpeakerPromotionRegistry: reserveScreenShareCapacity
    if (typeof script === 'string' && script.includes('max_screenshares_exceeded')) {
      const capacityKey = args[0];
      const raw = await client.hgetall(capacityKey);
      const currentScreen = Number(raw?.currentScreenShareCount || '0');
      const maxScreen = Number(raw?.maxConcurrentScreenShares || '2');
      const currentProducers = Number(raw?.reservedPrimaryProducerBudget || '0');
      const maxProducers = Number(raw?.maxPrimaryProducerBudget || '30');

      if (currentScreen + 1 > maxScreen) {
        return [0, 'max_screenshares_exceeded'];
      }
      if (currentProducers + 1 > maxProducers) {
        return [0, 'primary_producer_budget_exceeded'];
      }
      await client.hincrby(capacityKey, 'currentScreenShareCount', 1);
      await client.hincrby(capacityKey, 'reservedPrimaryProducerBudget', 1);
      return [1, 'success'];
    }

    // 9. PipeTransportRegistry: renewPipeLock
    if (typeof script === 'string' && script.includes('pexpire')) {
      const lockKey = args[0];
      const lockToken = args[1];
      const ttlMs = Number(args[2]) || 5000;
      const current = await client.get(lockKey);
      if (current === lockToken) {
        await client.pexpire(lockKey, ttlMs);
        return 1;
      }
      return 0;
    }

    // 10. PipeTransportRegistry & RoomTopologyRegistry: releaseLock
    if (typeof script === 'string' && script.includes('redis.call("del", KEYS[1])')) {
      const lockKey = args[0];
      const lockToken = args[1];
      const current = await client.get(lockKey);
      if (current === lockToken) {
        await client.del(lockKey);
        return 1;
      }
      return 0;
    }

    return origEval(script, numKeys, ...args);
  };
}

function createInMemoryRedisFallback(): any {
  const strings = new Map<string, string>();
  const hashes = new Map<string, Record<string, string>>();
  const sets = new Map<string, Set<string>>();
  const lists = new Map<string, string[]>();
  const expiresAt = new Map<string, number>();
  const listeners = new Map<string, Array<(...args: any[]) => void>>();

  const checkExpired = (key: string) => {
    const exp = expiresAt.get(key);
    if (exp !== undefined && Date.now() >= exp) {
      expiresAt.delete(key);
      strings.delete(key);
      hashes.delete(key);
      sets.delete(key);
      lists.delete(key);
      return true;
    }
    return false;
  };

  const client: any = {
    status: 'ready',
    connect: async () => 'OK',
    quit: async () => 'OK',
    disconnect: () => {},
    ping: async () => 'PONG',
    on: (event: string, fn: (...args: any[]) => void) => {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event)!.push(fn);
      return client;
    },
    publish: async (channel: string, message: string) => {
      const fns = listeners.get('message') || [];
      fns.forEach((fn) => fn(channel, message));
      return fns.length;
    },
    subscribe: async () => 1,
    psubscribe: async () => 1,
    unsubscribe: async () => 1,
    punsubscribe: async () => 1,
    duplicate: () => client,
    flushall: async () => {
      strings.clear();
      hashes.clear();
      sets.clear();
      lists.clear();
      expiresAt.clear();
      return 'OK';
    },
    get: async (key: string) => {
      checkExpired(key);
      return strings.has(key) ? strings.get(key)! : null;
    },
    set: async (key: string, val: any, ...args: any[]) => {
      checkExpired(key);
      const upperArgs = args.map((a) => String(a).toUpperCase());
      const hasNX = upperArgs.includes('NX');
      if (hasNX && (strings.has(key) || hashes.has(key) || sets.has(key))) {
        return null;
      }
      strings.set(key, String(val));
      const pxIdx = upperArgs.indexOf('PX');
      const exIdx = upperArgs.indexOf('EX');
      if (pxIdx !== -1 && args[pxIdx + 1] !== undefined) {
        expiresAt.set(key, Date.now() + Number(args[pxIdx + 1]));
      } else if (exIdx !== -1 && args[exIdx + 1] !== undefined) {
        expiresAt.set(key, Date.now() + Number(args[exIdx + 1]) * 1000);
      } else {
        expiresAt.delete(key);
      }
      return 'OK';
    },
    setnx: async (key: string, val: any) => {
      checkExpired(key);
      if (strings.has(key)) return 0;
      strings.set(key, String(val));
      return 1;
    },
    incr: async (key: string) => {
      checkExpired(key);
      const next = Number(strings.get(key) || '0') + 1;
      strings.set(key, String(next));
      return next;
    },
    del: async (...keys: any[]) => {
      let deleted = 0;
      for (const k of keys.flat()) {
        expiresAt.delete(k);
        if (strings.delete(k) || hashes.delete(k) || sets.delete(k) || lists.delete(k)) {
          deleted++;
        }
      }
      return deleted;
    },
    exists: async (key: string) => {
      checkExpired(key);
      return strings.has(key) || hashes.has(key) || sets.has(key) || lists.has(key) ? 1 : 0;
    },
    expire: async (key: string, seconds: number) => {
      checkExpired(key);
      expiresAt.set(key, Date.now() + Number(seconds) * 1000);
      return 1;
    },
    pexpire: async (key: string, ms: number) => {
      checkExpired(key);
      expiresAt.set(key, Date.now() + Number(ms));
      return 1;
    },
    persist: async (key: string) => {
      expiresAt.delete(key);
      return 1;
    },
    hset: async (key: string, ...args: any[]) => {
      checkExpired(key);
      if (!hashes.has(key)) hashes.set(key, {});
      const h = hashes.get(key)!;
      if (args.length === 1 && typeof args[0] === 'object' && args[0] !== null) {
        for (const [k, v] of Object.entries(args[0])) {
          h[k] = String(v);
        }
      } else {
        for (let i = 0; i < args.length; i += 2) {
          if (args[i] !== undefined) {
            h[String(args[i])] = String(args[i + 1] ?? '');
          }
        }
      }
      return 1;
    },
    hget: async (key: string, field: string) => {
      checkExpired(key);
      const h = hashes.get(key);
      return h && field in h ? h[field] : null;
    },
    hgetall: async (key: string) => {
      checkExpired(key);
      return { ...(hashes.get(key) || {}) };
    },
    hdel: async (key: string, ...fields: string[]) => {
      checkExpired(key);
      const h = hashes.get(key);
      if (!h) return 0;
      let count = 0;
      for (const f of fields.flat()) {
        if (f in h) {
          delete h[f];
          count++;
        }
      }
      return count;
    },
    hincrby: async (key: string, field: string, delta: number) => {
      checkExpired(key);
      if (!hashes.has(key)) hashes.set(key, {});
      const h = hashes.get(key)!;
      const next = parseInt(h[field] || '0', 10) + Number(delta);
      h[field] = String(next);
      return next;
    },
    sadd: async (key: string, ...members: string[]) => {
      checkExpired(key);
      if (!sets.has(key)) sets.set(key, new Set());
      const s = sets.get(key)!;
      let count = 0;
      for (const m of members.flat()) {
        if (!s.has(String(m))) {
          s.add(String(m));
          count++;
        }
      }
      return count;
    },
    srem: async (key: string, ...members: string[]) => {
      checkExpired(key);
      const s = sets.get(key);
      if (!s) return 0;
      let count = 0;
      for (const m of members.flat()) {
        if (s.delete(String(m))) count++;
      }
      return count;
    },
    smembers: async (key: string) => {
      checkExpired(key);
      return Array.from(sets.get(key) || []);
    },
    lpush: async (key: string, ...vals: string[]) => {
      checkExpired(key);
      if (!lists.has(key)) lists.set(key, []);
      const l = lists.get(key)!;
      for (const v of vals) l.unshift(String(v));
      return l.length;
    },
    lrange: async (key: string, start: number, stop: number) => {
      checkExpired(key);
      const l = lists.get(key) || [];
      return l.slice(start, stop === -1 ? undefined : stop + 1);
    },
    keys: async (pattern: string) => {
      const allKeys = new Set<string>([
        ...strings.keys(),
        ...hashes.keys(),
        ...sets.keys(),
        ...lists.keys(),
      ]);
      const regex = new RegExp('^' + pattern.replace(/\*/g, '.*') + '$');
      const matched: string[] = [];
      for (const k of allKeys) {
        if (!checkExpired(k) && regex.test(k)) {
          matched.push(k);
        }
      }
      return matched;
    },
    xadd: async () => '1-0',
    multi: () => {
      const ops: Array<() => Promise<any>> = [];
      const chain: any = {
        set: (...a: any[]) => { ops.push(() => client.set(...a)); return chain; },
        get: (...a: any[]) => { ops.push(() => client.get(...a)); return chain; },
        del: (...a: any[]) => { ops.push(() => client.del(...a)); return chain; },
        hset: (...a: any[]) => { ops.push(() => client.hset(...a)); return chain; },
        hget: (...a: any[]) => { ops.push(() => client.hget(...a)); return chain; },
        hgetall: (...a: any[]) => { ops.push(() => client.hgetall(...a)); return chain; },
        hdel: (...a: any[]) => { ops.push(() => client.hdel(...a)); return chain; },
        hincrby: (...a: any[]) => { ops.push(() => client.hincrby(...a)); return chain; },
        sadd: (...a: any[]) => { ops.push(() => client.sadd(...a)); return chain; },
        srem: (...a: any[]) => { ops.push(() => client.srem(...a)); return chain; },
        expire: (...a: any[]) => { ops.push(() => client.expire(...a)); return chain; },
        pexpire: (...a: any[]) => { ops.push(() => client.pexpire(...a)); return chain; },
        exec: async () => {
          const res = [];
          for (const op of ops) {
            res.push([null, await op()]);
          }
          return res;
        },
      };
      return chain;
    },
    pipeline: () => client.multi(),
    eval: async () => 1,
  };

  attachMockLuaSupport(client);
  return client;
}

function createRedisClient(): any {
  const isMockedIoredis =
    (Redis as any)?.name === 'MockRedis' ||
    Boolean((Redis as any)?._isMockFunction) ||
    typeof (Redis as any)?.mock === 'object';

  if (process.env.NODE_ENV === 'test' && !process.env.TEST_USE_REAL_REDIS && !isMockedIoredis) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const RedisMock = require('ioredis-mock');
      const mockClient = new RedisMock();
      attachMockLuaSupport(mockClient);
      logger.info('Initialized in-memory Redis mock for test suite');
      return mockClient;
    } catch {
      const fallbackClient = createInMemoryRedisFallback();
      logger.info('Initialized built-in in-memory Redis fallback for test suite');
      return fallbackClient;
    }
  }

  const client = new Redis(redisUrl, {
    maxRetriesPerRequest: 20,
    enableAutoPipelining: true,
    retryStrategy: (times) => Math.min(times * 100, 3000),
  });

  client.on('error', (err) => logger.error('Redis connection error:', err));
  client.on('connect', () => logger.info('Successfully connected to Redis'));

  return client;
}

export const redis = createRedisClient();

/**
 * Publish to Redis safely without risking unhandled promise rejections
 * when Redis is momentarily restarting or reconnecting.
 */
export function safeRedisPublish(channel: string, message: string, context?: string): Promise<number> {
  if (!redis || typeof redis.publish !== 'function') {
    return Promise.resolve(0);
  }
  try {
    const res = redis.publish(channel, message);
    if (res && typeof res.catch === 'function') {
      return res.catch((err: any) => {
        logger.error(`Redis publish failed${context ? ` (${context})` : ''} on channel ${channel}:`, err?.message || err);
        return 0;
      });
    }
    return Promise.resolve(res ?? 0);
  } catch (err: any) {
    logger.error(`Redis publish threw synchronously${context ? ` (${context})` : ''} on channel ${channel}:`, err?.message || err);
    return Promise.resolve(0);
  }
}

// Simple latency monitor (disabled during unit/integration tests)
if (process.env.NODE_ENV !== 'test') {
  const interval = setInterval(() => {
    const start = Date.now();
    if (redis && typeof redis.ping === 'function') {
      redis.ping().then(() => {
        redisLatencyGauge.set(Date.now() - start);
      }).catch(() => {});
    }
  }, 10000);
  interval.unref();
}

export function duplicateRedis(client: any) {
  if (client && typeof client.duplicate === 'function') {
    const dup = process.env.NODE_ENV !== 'test'
      ? client.duplicate({ maxRetriesPerRequest: null })
      : client.duplicate();
    if (dup && typeof dup.on === 'function') {
      dup.on('error', (err: any) => logger.error('Redis duplicate connection error:', err));
    }
    return dup;
  }
  return client;
}
