/**
 * PERMANENT REGRESSION LOCK — Backend Signaling Camera Sync, SFU Resume Keyframe & Build Identity
 *
 * Reference baseline: commit 49703f3 (branch: black_screen_camera_on_off_fix)
 *
 * Automatically executed on every PR via `npm run test:unit` in quality_gate.yml.
 * Prevents regressions in cross-pod camera ON/OFF synchronization, live camera producer
 * state reconciliation, paused producer tracking, SFU resume IDR keyframes, and
 * deterministic immutable SHA deployments.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer, Server as HttpServer } from 'http';
import fs from 'fs';
import path from 'path';
import WebSocket from 'ws';
import express from 'express';

const { mockHashes, mockStrings, globalHandlers, createProducerMock } = vi.hoisted(() => ({
  mockHashes: {} as Record<string, Record<string, string>>,
  mockStrings: {} as Record<string, string>,
  globalHandlers: {} as Record<string, Array<(...args: unknown[]) => void>>,
  createProducerMock: vi.fn(async () => `prod-${Math.random().toString(36).slice(2, 8)}`),
}));

vi.mock('ioredis', () => {
  class MockRedis {
    on = vi.fn().mockImplementation((event: string, fn: (...args: unknown[]) => void) => {
      if (!globalHandlers[event]) globalHandlers[event] = [];
      globalHandlers[event].push(fn);
      return this;
    });
    publish = vi.fn().mockImplementation(async (channel: string, message: string) => {
      const list = globalHandlers['message'] || [];
      list.forEach((fn) => fn(channel, message));
      return 1;
    });
    get = vi.fn().mockImplementation(async (key: string) => mockStrings[key] || null);
    set = vi.fn().mockImplementation(async (key: string, val: string) => {
      mockStrings[key] = val;
      return 'OK';
    });
    expire = vi.fn().mockResolvedValue(1);
    subscribe = vi.fn().mockResolvedValue(1);
    psubscribe = vi.fn().mockResolvedValue(1);
    del = vi.fn().mockImplementation(async (...keys: string[]) => {
      let count = 0;
      for (const k of keys) {
        if (k in mockStrings) {
          delete mockStrings[k];
          count++;
        }
        if (k in mockHashes) {
          delete mockHashes[k];
          count++;
        }
      }
      return count;
    });
    hget = vi.fn().mockImplementation(async (key: string, field: string) => mockHashes[key]?.[field] || null);
    hexists = vi.fn().mockImplementation(async (key: string, field: string) =>
      mockHashes[key] && field in mockHashes[key] ? 1 : 0
    );
    hset = vi.fn().mockImplementation(async (key: string, field: string | Record<string, string>, value?: string) => {
      if (!mockHashes[key]) mockHashes[key] = {};
      if (typeof field === 'object' && field !== null) Object.assign(mockHashes[key], field);
      else if (value !== undefined) mockHashes[key][field] = value;
      return 1;
    });
    hdel = vi.fn().mockImplementation(async (key: string, ...fields: string[]) => {
      let count = 0;
      for (const f of fields) {
        if (mockHashes[key] && f in mockHashes[key]) {
          delete mockHashes[key][f];
          count++;
        }
      }
      return count;
    });
    hgetall = vi.fn().mockImplementation(async (key: string) => ({ ...(mockHashes[key] || {}) }));
    hlen = vi.fn().mockImplementation(async (key: string) => Object.keys(mockHashes[key] || {}).length);
    eval = vi.fn().mockImplementation(
      async (
        _script: string,
        _numKeys: number,
        admissionsKey: string,
        sessionsKey: string,
        identityKey: string,
        podId: string,
        connectionId: string,
        expectedAdmGen: string,
        nowMs: string
      ) => {
        const admRaw = mockHashes[admissionsKey]?.[identityKey];
        const adm = admRaw
          ? JSON.parse(admRaw)
          : { status: 'ACTIVE', admissionGeneration: Number(expectedAdmGen) || 1, sessionStateVersion: 1 };
        const existingRaw = mockHashes[sessionsKey]?.[identityKey];
        const existing = existingRaw ? JSON.parse(existingRaw) : null;
        const nextGen = (existing?.sessionGeneration || 0) + 1;
        const session = {
          signalingPodId: podId,
          connectionId,
          sessionGeneration: nextGen,
          admissionGeneration: adm.admissionGeneration || 1,
          sessionStateVersion: (adm.sessionStateVersion || 1) + 1,
          acquiredAt: Number(nowMs) || Date.now(),
        };
        if (!mockHashes[sessionsKey]) mockHashes[sessionsKey] = {};
        mockHashes[sessionsKey][identityKey] = JSON.stringify(session);
        adm.sessionStateVersion = session.sessionStateVersion;
        if (!mockHashes[admissionsKey]) mockHashes[admissionsKey] = {};
        mockHashes[admissionsKey][identityKey] = JSON.stringify(adm);
        return [1, JSON.stringify(session), JSON.stringify(adm)];
      }
    );
    multi = vi.fn().mockReturnValue({
      hset: vi.fn().mockReturnThis(),
      hget: vi.fn().mockReturnThis(),
      hgetall: vi.fn().mockReturnThis(),
      del: vi.fn().mockReturnThis(),
      exec: vi.fn().mockResolvedValue([]),
    });
    setnx = vi.fn().mockResolvedValue(1);
    keys = vi.fn().mockResolvedValue([]);
    lrange = vi.fn().mockResolvedValue([]);
    ping = vi.fn().mockResolvedValue('PONG');
    pipeline = vi.fn().mockImplementation(() => {
      const ops: Array<() => Promise<unknown>> = [];
      const p: Record<string, unknown> = {
        hset: (k: string, f: string, v: string) => {
          ops.push(async () => {
            if (!mockHashes[k]) mockHashes[k] = {};
            mockHashes[k][f] = v;
            return 1;
          });
          return p;
        },
        expire: () => p,
        del: () => p,
        set: () => p,
        rpush: () => p,
        exec: vi.fn(async () => {
          for (const op of ops) await op();
          return [];
        }),
      };
      return p;
    });
    duplicate = vi.fn().mockImplementation(() => this);
  }
  return { default: MockRedis };
});

vi.mock('../../src/db', () => ({
  db: {
    room: {
      findUnique: vi.fn().mockImplementation(async ({ where }: { where?: { id?: string; slug?: string } }) => ({
        id: where?.id || where?.slug || 'lock-room',
        slug: where?.slug || 'lock-room',
        name: 'Regression Lock Room',
        settings: {},
        isWaitingRoomEnabled: false,
      })),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    chatMessage: { findMany: vi.fn().mockResolvedValue([]) },
    meetingPoll: { findMany: vi.fn().mockResolvedValue([]), updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    sharedNote: { findUnique: vi.fn().mockResolvedValue(null) },
    meetingQA: { findMany: vi.fn().mockResolvedValue([]) },
    recording: { findFirst: vi.fn().mockResolvedValue(null), updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    liveStream: { findMany: vi.fn().mockResolvedValue([]) },
    $transaction: vi.fn((cb: () => unknown) => cb()),
  },
}));

vi.mock('../../src/media/sfu', () => ({
  setupAudioObserver: vi.fn().mockResolvedValue(undefined),
  cleanupAudioObserver: vi.fn(),
  getProducer: vi.fn(),
  closeProducer: vi.fn(),
  closeTransport: vi.fn(),
  closeRouter: vi.fn(),
  getOrCreateRouter: vi.fn().mockResolvedValue({ id: 'router-lock', rtpCapabilities: { codecs: [] }, canConsume: vi.fn(() => true) }),
  getRouterForTransport: vi.fn().mockReturnValue({ id: 'router-lock', rtpCapabilities: { codecs: [] }, canConsume: vi.fn(() => true) }),
  canConsume: vi.fn().mockResolvedValue(true),
  createWebRtcTransport: vi.fn(async () => ({
    id: `t-${Math.random().toString(36).slice(2, 8)}`,
    iceParameters: {},
    iceCandidates: [],
    dtlsParameters: {},
  })),
  createProducer: createProducerMock,
  createConsumer: vi.fn(async (_tId: string, producerId: string) => ({
    id: `cons-${Math.random().toString(36).slice(2, 8)}`,
    producerId,
    kind: 'video',
    rtpParameters: { codecs: [] },
  })),
  createConsumerWithCallback: vi.fn(async (_tId: string, producerId: string) => ({
    id: `cons-${Math.random().toString(36).slice(2, 8)}`,
    producerId,
    kind: 'video',
    rtpParameters: { codecs: [] },
  })),
  pauseProducer: vi.fn().mockResolvedValue(undefined),
  resumeProducer: vi.fn().mockResolvedValue(undefined),
  handleTranscriptionMute: vi.fn(),
}));

import jwt from 'jsonwebtoken';
import { initializeSignaling } from '../../src/signaling/server';
import { applyBuildIdentityHeaders, resetBuildInfoCacheForTests } from '../../src/config/buildInfo';

interface SignalingMsg {
  type: string;
  [key: string]: unknown;
}

function connectAndWaitActive(wsUrl: string, roomId: string, token: string, participantId: string) {
  return new Promise<{ ws: WebSocket; sessionMsg: SignalingMsg }>((resolve, reject) => {
    const ws = new WebSocket(`${wsUrl}/signal?roomId=${roomId}&token=${token}&participantId=${participantId}`);
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as SignalingMsg;
      if (msg.type === 'session_status' && msg.status === 'active') {
        resolve({ ws, sessionMsg: msg });
      }
    });
    ws.on('error', reject);
  });
}

function waitForMessage(ws: WebSocket, predicate: (msg: SignalingMsg) => boolean, timeoutMs = 4000): Promise<SignalingMsg> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error(`Timed out waiting for WS message after ${timeoutMs}ms`));
    }, timeoutMs);
    const onMsg = (raw: WebSocket.RawData) => {
      const msg = JSON.parse(raw.toString()) as SignalingMsg;
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(msg);
      }
    };
    ws.on('message', onMsg);
  });
}

describe('RIGID REGRESSION LOCK — Backend Signaling Camera Sync, SFU Keyframe & Build Identity', { timeout: 15000 }, () => {
  let server: HttpServer;
  let wsUrl: string;
  const secret = 'lock_secret_that_is_at_least_32_characters_long';

  beforeAll(async () => {
    process.env.JWT_SECRET = secret;
    process.env.TURN_SECRET = 'lock_turn_secret_that_is_at_least_32_characters_long';
    const app = express();
    server = createServer(app);
    initializeSignaling(server);
    await new Promise<void>((resolve) => {
      server.listen(0, () => {
        const addr = server.address() as { port: number };
        wsUrl = `ws://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('broadcasts monotonic cameraStateRev + participantId + sessionGeneration and persists camera ON/OFF state to Redis', async () => {
    const roomId = 'lock-camera-rev-room';
    const senderTok = jwt.sign({ userId: 'u-cam-sender', email: 's@konn3ct.net', name: 'Sender', role: 'host' }, secret);
    const viewerTok = jwt.sign({ userId: 'u-cam-viewer', email: 'v@konn3ct.net', name: 'Viewer', role: 'attendee' }, secret);

    const { ws: senderWs } = await connectAndWaitActive(wsUrl, roomId, senderTok, 'p-cam-sender');
    const { ws: viewerWs } = await connectAndWaitActive(wsUrl, roomId, viewerTok, 'p-cam-viewer');

    try {
      // Camera ON -> rev 1
      const camOnBroadcast = waitForMessage(
        viewerWs,
        (m) => m.type === 'camera_state' && m.participantId === 'p-cam-sender' && m.isCameraOn === true
      );
      senderWs.send(JSON.stringify({ type: 'camera_state', isCameraOn: true, audioOnlyMode: false }));
      const onMsg = await camOnBroadcast;
      expect(onMsg.cameraStateRev).toBe(1);
      expect(typeof onMsg.sessionGeneration).toBe('number');
      const redisOn = JSON.parse(mockHashes[`room:${roomId}:participants`]?.['p-cam-sender'] || '{}');
      expect(redisOn.isCameraOn).toBe(true);
      expect(redisOn.cameraStateRev).toBe(1);

      // Camera OFF -> rev 2
      const camOffBroadcast = waitForMessage(
        viewerWs,
        (m) => m.type === 'camera_state' && m.participantId === 'p-cam-sender' && m.isCameraOn === false
      );
      senderWs.send(JSON.stringify({ type: 'camera_state', isCameraOn: false, audioOnlyMode: false }));
      const offMsg = await camOffBroadcast;
      expect(offMsg.cameraStateRev).toBe(2);
      const redisOff = JSON.parse(mockHashes[`room:${roomId}:participants`]?.['p-cam-sender'] || '{}');
      expect(redisOff.isCameraOn).toBe(false);
      expect(redisOff.cameraStateRev).toBe(2);
    } finally {
      senderWs.terminate();
      viewerWs.terminate();
    }
  });

  it('reconciles server isCameraOn=true in Redis when a live unpaused camera video producer starts and reports producerPaused accurately on consume', async () => {
    const roomId = 'lock-live-video-produce-room';
    const senderTok = jwt.sign({ userId: 'u-vid-pub', email: 'pub@konn3ct.net', name: 'Pub', role: 'host' }, secret);
    const viewerTok = jwt.sign({ userId: 'u-vid-sub', email: 'sub@konn3ct.net', name: 'Sub', role: 'attendee' }, secret);

    const { ws: senderWs } = await connectAndWaitActive(wsUrl, roomId, senderTok, 'p-vid-pub');
    const { ws: viewerWs } = await connectAndWaitActive(wsUrl, roomId, viewerTok, 'p-vid-sub');

    try {
      // Simulate stale camera-off / audioOnly state before producing live camera video
      const staleAck = waitForMessage(
        viewerWs,
        (m) => m.type === 'camera_state' && m.participantId === 'p-vid-pub' && m.isCameraOn === false
      );
      senderWs.send(JSON.stringify({ type: 'camera_state', isCameraOn: false, audioOnlyMode: true }));
      await staleAck;

      const sendTrP = waitForMessage(senderWs, (m) => m.type === 'transportCreated');
      senderWs.send(JSON.stringify({ type: 'createWebRtcTransport', direction: 'send', requestId: 'tr-send-vid' }));
      const sendTr = await sendTrP;
      const sendTrId = (sendTr.transportParams as { id: string }).id;

      // Produce live UNPAUSED camera video -> server MUST flip isCameraOn=true, audioOnlyMode=false in Redis
      const prodLiveP = waitForMessage(senderWs, (m) => m.type === 'produced' && m.requestId === 'prod-cam-live');
      senderWs.send(
        JSON.stringify({
          type: 'produce',
          requestId: 'prod-cam-live',
          transportId: sendTrId,
          kind: 'video',
          rtpParameters: { codecs: [{ mimeType: 'video/VP8' }] },
          appData: { source: 'camera' },
          paused: false,
        })
      );
      const prodLive = await prodLiveP;

      const redisLive = JSON.parse(mockHashes[`room:${roomId}:participants`]?.['p-vid-pub'] || '{}');
      expect(redisLive.isCameraOn).toBe(true);
      expect(redisLive.audioOnlyMode).toBe(false);
      expect(Number(redisLive.cameraStateRev)).toBeGreaterThanOrEqual(2);

      // Viewer consumes live camera producer -> MUST receive producerPaused=false
      const recvTrP = waitForMessage(viewerWs, (m) => m.type === 'transportCreated');
      viewerWs.send(JSON.stringify({ type: 'createWebRtcTransport', direction: 'recv', requestId: 'tr-recv-vid' }));
      const recvTr = await recvTrP;
      const recvTrId = (recvTr.transportParams as { id: string }).id;

      const consLiveP = waitForMessage(viewerWs, (m) => m.type === 'consumed' && m.requestId === 'cons-cam-live');
      viewerWs.send(
        JSON.stringify({
          type: 'consume',
          requestId: 'cons-cam-live',
          transportId: recvTrId,
          producerId: prodLive.id,
          rtpCapabilities: { codecs: [{ mimeType: 'video/VP8' }] },
        })
      );
      const consLive = await consLiveP;
      expect(consLive.producerPaused).toBe(false);

      // Produce PAUSED camera video -> consume MUST preserve producerPaused=true
      const prodPausedP = waitForMessage(senderWs, (m) => m.type === 'produced' && m.requestId === 'prod-cam-paused');
      senderWs.send(
        JSON.stringify({
          type: 'produce',
          requestId: 'prod-cam-paused',
          transportId: sendTrId,
          kind: 'video',
          rtpParameters: { codecs: [{ mimeType: 'video/VP8' }] },
          appData: { source: 'camera' },
          paused: true,
        })
      );
      const prodPaused = await prodPausedP;

      const consPausedP = waitForMessage(viewerWs, (m) => m.type === 'consumed' && m.requestId === 'cons-cam-paused');
      viewerWs.send(
        JSON.stringify({
          type: 'consume',
          requestId: 'cons-cam-paused',
          transportId: recvTrId,
          producerId: prodPaused.id,
          rtpCapabilities: { codecs: [{ mimeType: 'video/VP8' }] },
        })
      );
      const consPaused = await consPausedP;
      expect(consPaused.producerPaused).toBe(true);
    } finally {
      senderWs.terminate();
      viewerWs.terminate();
    }
  });

  it('locks SFU video resume IDR keyframe request, health SHA traceability, and immutable staging rollout in deploy.yml', () => {
    const sfuSrc = fs.readFileSync(path.resolve(__dirname, '../../src/media/sfu.ts'), 'utf8');
    const healthSrc = fs.readFileSync(path.resolve(__dirname, '../../src/routes/health.ts'), 'utf8');
    const deploySrc = fs.readFileSync(path.resolve(__dirname, '../../.github/workflows/deploy.yml'), 'utf8');

    // 1. SFU resume always triggers IDR keyframe for video consumers
    expect(sfuSrc).toContain("if (consumer.kind === 'video' && typeof consumer.requestKeyFrame === 'function') {");
    expect(sfuSrc).toContain('consumer.requestKeyFrame().catch(');

    // 2. Backend /health exposes commitSha in body AND applies X-Commit-Sha header via buildInfo
    expect(healthSrc).toContain('commitSha: BUILD_COMMIT_SHA');
    expect(healthSrc).toContain('applyBuildIdentityHeaders');

    const prevSha = process.env.COMMIT_SHA;
    process.env.COMMIT_SHA = '49703f34360328f36f5f1d3cf1173079bfe7e58a';
    resetBuildInfoCacheForTests();
    try {
      const headers: Record<string, string> = {};
      const info = applyBuildIdentityHeaders((k, v) => {
        headers[k.toLowerCase()] = v;
      });
      expect(info.commitSha).toBe('49703f34360328f36f5f1d3cf1173079bfe7e58a');
      expect(headers['x-commit-sha']).toBe('49703f34360328f36f5f1d3cf1173079bfe7e58a');
    } finally {
      if (prevSha === undefined) delete process.env.COMMIT_SHA;
      else process.env.COMMIT_SHA = prevSha;
      resetBuildInfoCacheForTests();
    }

    // 3. Staging deploy pins all 4 workloads to immutable VERIFIED_SHA tags and awaits rollout status
    for (const dep of ['conn3ct-signaling', 'conn3ct-media', 'conn3ct-frontend', 'conn3ct-recorder']) {
      expect(deploySrc).toContain(`kubectl set image deployment/${dep}`);
    }
    expect(deploySrc).toContain('kubectl rollout status "deployment/${deploy}"');
  });
});
