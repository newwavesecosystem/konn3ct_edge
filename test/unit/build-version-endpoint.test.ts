import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import {
  getBuildInfo,
  applyBuildIdentityHeaders,
  resetBuildInfoCacheForTests,
} from '../../src/config/buildInfo';

vi.mock('../../src/db', () => ({
  db: {
    $queryRaw: vi.fn().mockResolvedValue([{ '?column?': 1 }]),
  },
}));

import { healthRouter, resetHealthCheckCacheForTests } from '../../src/routes/health';

describe('Build Identity & /version + /health Verification (HOTFIX-002 Item #7)', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...savedEnv };
    delete process.env.COMMIT_SHA;
    delete process.env.GIT_SHA;
    delete process.env.BUILD_SHA;
    delete process.env.VERIFIED_SHA;
    delete process.env.GITHUB_SHA;
    delete process.env.BUILD_ID;
    delete process.env.RELEASE_VERSION;
    delete process.env.BUILD_TIMESTAMP;
    resetBuildInfoCacheForTests();
    resetHealthCheckCacheForTests();
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    resetBuildInfoCacheForTests();
    resetHealthCheckCacheForTests();
  });

  it('resolves explicit COMMIT_SHA and BUILD_ID env vars and sets QA verifier headers', () => {
    process.env.COMMIT_SHA = '02332f850fd7aeeb18b5a9a7ecc7dd04ac65d536';
    process.env.BUILD_ID = '02332f8-991';
    process.env.BUILD_TIMESTAMP = '2026-12-28T22:00:00Z';

    const info = getBuildInfo();
    expect(info.commitSha).toBe('02332f850fd7aeeb18b5a9a7ecc7dd04ac65d536');
    expect(info.shortSha).toBe('02332f8');
    expect(info.buildId).toBe('02332f8-991');
    expect(info.builtAt).toBe('2026-12-28T22:00:00Z');

    const headers: Record<string, string> = {};
    applyBuildIdentityHeaders((k, v) => {
      headers[k] = v;
    });
    expect(headers['X-Commit-Sha']).toBe('02332f850fd7aeeb18b5a9a7ecc7dd04ac65d536');
    expect(headers['X-Build-Id']).toBe('02332f8-991');
    expect(headers['X-App-Version']).toBeTruthy();
  });

  it('falls back to local .git/HEAD SHA in dev when COMMIT_SHA is unset or placeholder "unspecified"', () => {
    process.env.COMMIT_SHA = 'unspecified';
    const info = getBuildInfo();
    expect(info.commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(info.shortSha).toHaveLength(7);
  });

  it('exposes verified commitSha, buildId, and X-Commit-Sha header on /health', async () => {
    process.env.COMMIT_SHA = 'abcdef1234567890abcdef1234567890abcdef12';
    process.env.BUILD_ID = 'abcdef1-42';

    const app = express();
    app.use('/health', healthRouter);

    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.headers['x-commit-sha']).toBe('abcdef1234567890abcdef1234567890abcdef12');
    expect(res.headers['x-build-id']).toBe('abcdef1-42');
    expect(res.body.commitSha).toBe('abcdef1234567890abcdef1234567890abcdef12');
    expect(res.body.commit_sha).toBe('abcdef1234567890abcdef1234567890abcdef12');
    expect(res.body.buildId).toBe('abcdef1-42');

    // Second request exercises cached health branch and MUST still expose build identity
    const cachedRes = await request(app).get('/health');
    expect(cachedRes.status).toBe(200);
    expect(cachedRes.body.cached).toBe(true);
    expect(cachedRes.headers['x-commit-sha']).toBe('abcdef1234567890abcdef1234567890abcdef12');
    expect(cachedRes.body.commitSha).toBe('abcdef1234567890abcdef1234567890abcdef12');
  });
});
