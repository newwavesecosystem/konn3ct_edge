import Redis from 'ioredis';
import { logger } from './logger';
import { redisLatencyGauge } from './telemetry';

const redisUrl = process.env.REDIS_URL || 'redis://redis:6379';

function attachMockLuaSupport(client: any) {
  const origEval = client.eval.bind(client);
  client.eval = async function(script: string, numKeys: number, ...args: any[]) {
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

    return origEval(script, numKeys, ...args);
  };
}

function createRedisClient(): any {
  if (process.env.NODE_ENV === 'test' && !process.env.TEST_USE_REAL_REDIS) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const RedisMock = require('ioredis-mock');
      const mockClient = new RedisMock();
      attachMockLuaSupport(mockClient);
      logger.info('Initialized in-memory Redis mock for test suite');
      return mockClient;
    } catch {
      // fallback to regular Redis
    }
  }

  const client = new Redis(redisUrl, {
    maxRetriesPerRequest: 3,
    enableAutoPipelining: true,
    retryStrategy: (times) => Math.min(times * 100, 3000),
  });

  client.on('error', (err) => logger.error('Redis connection error:', err));
  client.on('connect', () => logger.info('Successfully connected to Redis'));

  return client;
}

export const redis = createRedisClient();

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
    return client.duplicate();
  }
  return client;
}
