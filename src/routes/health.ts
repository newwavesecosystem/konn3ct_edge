import { Router, Request, Response } from 'express';
import { db } from '../db';
import { logger } from '../logger';
import { applyBuildIdentityHeaders } from '../config/buildInfo';

export const healthRouter = Router();

let lastHealthCheckOkAt = 0;
let healthCheckInFlight: Promise<boolean> | null = null;
const HEALTH_CACHE_TTL_MS = 5000;
const HEALTH_QUERY_TIMEOUT_MS = 1500;
const BUILD_COMMIT_SHA = process.env.BUILD_SHA || process.env.COMMIT_SHA || process.env.GIT_SHA || 'unknown';

export function resetHealthCheckCacheForTests() {
  lastHealthCheckOkAt = 0;
  healthCheckInFlight = null;
}

healthRouter.get('/', async (req: Request, res: Response) => {
  const build = applyBuildIdentityHeaders((k, v) => {
    if (typeof res.setHeader === 'function') {
      res.setHeader(k, v);
    }
  });
  const buildPayload = {
    version: build.version,
    ...(build.commitSha ? { commitSha: build.commitSha, commit_sha: build.commitSha, shortSha: build.shortSha } : {}),
    ...(build.buildId ? { buildId: build.buildId, build_id: build.buildId } : {}),
  };

  const now = Date.now();
  // Serve cached readiness within 5s window so 15 pods don't stampede Postgres during 3,000-user join bursts
  if (now - lastHealthCheckOkAt < HEALTH_CACHE_TTL_MS) {
    res.status(200).json({
      status: 'ok',
      message: 'conn3ct API is running smoothly',
      commitSha: BUILD_COMMIT_SHA,
      cached: true,
      ...buildPayload,
      timestamp: new Date(now).toISOString()
    });
    return;
  }

  try {
    if (!healthCheckInFlight) {
      healthCheckInFlight = Promise.race([
        db.$queryRaw`SELECT 1`.then(() => true),
        new Promise<boolean>((_, reject) =>
          setTimeout(() => reject(new Error('DB health query timed out')), HEALTH_QUERY_TIMEOUT_MS)
        ),
      ]).finally(() => {
        healthCheckInFlight = null;
      });
    }

    await healthCheckInFlight;
    lastHealthCheckOkAt = Date.now();
    res.status(200).json({
      status: 'ok',
      message: 'conn3ct API is running smoothly',
      commitSha: BUILD_COMMIT_SHA,
      ...buildPayload,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    // Grace period: if DB succeeded within the last 30s, don't immediately pull the pod out of K8s Endpoints
    // during a transient connection pool spike.
    if (Date.now() - lastHealthCheckOkAt < 30000) {
      logger.warn('Health check DB query slow/busy during burst; serving grace-period 200 OK', error);
      res.status(200).json({
        status: 'ok',
        degraded: true,
        message: 'conn3ct API running (DB pool busy)',
        commitSha: BUILD_COMMIT_SHA,
        ...buildPayload,
        timestamp: new Date().toISOString()
      });
      return;
    }
    logger.error('Health check failed - Database unreachable', error);
    res.status(503).json({
      status: 'error',
      message: 'Database connection failed',
      ...buildPayload,
      timestamp: new Date().toISOString()
    });
  }
});
