import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer, Server as HttpServer } from 'http';
import WebSocket from 'ws';
import express from 'express';

const { mockHashes, mockStrings, globalHandlers, createProducerMock } = vi.hoisted(() => ({
  mockHashes: {} as Record<string, Record<string, string>>,
  mockStrings: {} as Record<string, string>,
  globalHandlers: {} as Record<string, Array<(...args: any[]) => void>>,
  createProducerMock: vi.fn(async (_tId: string, _kind: string, _rtp: any, _roomId?: string, _uId?: string, _name?: string, _cd?: any, _app?: any, _paused?: boolean) =>
    `prod-${Math.random().toString(36).slice(2, 8)}`
  ),
}));

vi.mock('ioredis', () => {
  class MockRedis {
    on = vi.fn().mockImplementation((event: string, fn: (...args: any[]) => void) => {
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
        if (k in mockStrings) { delete mockStrings[k]; count++; }
        if (k in mockHashes) { delete mockHashes[k]; count++; }
      }
      return count;
    });
    hget = vi.fn().mockImplementation(async (key: string, field: string) => {
      return mockHashes[key]?.[field] || null;
    });
    hexists = vi.fn().mockImplementation(async (key: string, field: string) => {
      return mockHashes[key] && field in mockHashes[key] ? 1 : 0;
    });
    hset = vi.fn().mockImplementation(async (key: string, field: string, value: string) => {
      if (!mockHashes[key]) mockHashes[key] = {};
      if (typeof field === 'object' && field !== null) Object.assign(mockHashes[key], field);
      else mockHashes[key][field] = value;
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
    hgetall = vi.fn().mockImplementation(async (key: string) => {
      return { ...(mockHashes[key] || {}) };
    });
    hlen = vi.fn().mockImplementation(async (key: string) => {
      return Object.keys(mockHashes[key] || {}).length;
    });
    eval = vi.fn().mockImplementation(async (_script: string, _numKeys: number, admissionsKey: string, sessionsKey: string, identityKey: string, podId: string, connectionId: string, expectedAdmGen: string, nowMs: string) => {
      const admRaw = mockHashes[admissionsKey]?.[identityKey];
      const adm = admRaw ? JSON.parse(admRaw) : { status: 'ACTIVE', admissionGeneration: Number(expectedAdmGen) || 1, sessionStateVersion: 1 };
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
    });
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
      const ops: Array<() => Promise<any>> = [];
      const p: any = {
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
      findUnique: vi.fn().mockImplementation(async ({ where }) => ({
        id: where?.id || where?.slug || 'hf001-room',
        slug: where?.slug || 'hf001-room',
        name: 'HOTFIX-001 Room',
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
    $transaction: vi.fn((cb) => cb()),
  },
}));

vi.mock('../../src/media/sfu', () => ({
  setupAudioObserver: vi.fn().mockResolvedValue(undefined),
  cleanupAudioObserver: vi.fn(),
  getProducer: vi.fn(),
  closeProducer: vi.fn(),
  closeTransport: vi.fn(),
  closeRouter: vi.fn(),
  getOrCreateRouter: vi.fn().mockResolvedValue({ id: 'router-1', rtpCapabilities: { codecs: [] }, canConsume: vi.fn(() => true) }),
  getRouterForTransport: vi.fn().mockReturnValue({ id: 'router-1', rtpCapabilities: { codecs: [] }, canConsume: vi.fn(() => true) }),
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
    kind: 'audio',
    rtpParameters: { codecs: [] },
  })),
  createConsumerWithCallback: vi.fn(async (_tId: string, producerId: string) => ({
    id: `cons-${Math.random().toString(36).slice(2, 8)}`,
    producerId,
    kind: 'audio',
    rtpParameters: { codecs: [] },
  })),
  pauseProducer: vi.fn().mockResolvedValue(undefined),
  resumeProducer: vi.fn().mockResolvedValue(undefined),
  handleTranscriptionMute: vi.fn(),
}));

import jwt from 'jsonwebtoken';
import { initializeSignaling } from '../../src/signaling/server';

function connectAndWaitActive(wsUrl: string, roomId: string, token: string, participantId: string) {
  return new Promise<{ ws: WebSocket; sessionMsg: any; messages: any[] }>((resolve, reject) => {
    const ws = new WebSocket(`${wsUrl}/signal?roomId=${roomId}&token=${token}&participantId=${participantId}`);
    const messages: any[] = [];
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      messages.push(msg);
      if (msg.type === 'session_status' && msg.status === 'active') {
        resolve({ ws, sessionMsg: msg, messages });
      }
    });
    ws.on('error', reject);
  });
}

function waitForMessage(ws: WebSocket, predicate: (msg: any) => boolean, timeoutMs = 4000): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error(`Timed out waiting for WS message after ${timeoutMs}ms`));
    }, timeoutMs);
    const onMsg = (raw: WebSocket.RawData) => {
      const msg = JSON.parse(raw.toString());
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(msg);
      }
    };
    ws.on('message', onMsg);
  });
}

describe('HOTFIX-001 Signaling Regression — Muted Produce & Presence Roster Integrity', { timeout: 15000 }, () => {
  let server: HttpServer;
  let wsUrl: string;
  const secret = 'dummy_secret_that_is_at_least_32_characters_long';

  beforeAll(async () => {
    process.env.JWT_SECRET = secret;
    process.env.TURN_SECRET = 'dummy_turn_secret_that_is_at_least_32_characters_long';
    const app = express();
    server = createServer(app);
    initializeSignaling(server);
    await new Promise<void>((resolve) => {
      server.listen(0, () => {
        const addr = server.address() as any;
        wsUrl = `ws://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('honors explicit paused=true on audio produce even if server client.isMuted was previously false (Issue 1)', async () => {
    const roomId = 'hf001-mute-room';
    const token = jwt.sign({ userId: 'u-mobile-1', email: 'm@konn3ct.net', name: 'Mobile User', role: 'attendee' }, secret);
    const { ws } = await connectAndWaitActive(wsUrl, roomId, token, 'p-mobile-1');

    // Step 1: client previously unmuted (wait for server action:ack for mute_state)
    const muteAckPromise = waitForMessage(
      ws,
      (m) => (m.type === 'action:ack' && m.actionType === 'mute_state') || (m.type === 'mute_state' && m.isMuted === false)
    );
    ws.send(JSON.stringify({ type: 'mute_state', isMuted: false }));
    await muteAckPromise;

    // Step 2: create send transport
    const transportPromise = waitForMessage(ws, (m) => m.type === 'transportCreated' && m.requestId === 'tr-1');
    ws.send(JSON.stringify({ type: 'createWebRtcTransport', direction: 'send', requestId: 'tr-1' }));
    const trMsg = await transportPromise;

    // Step 3: client recovers while muted and sends produce with paused: true (e.g. offline mute never reached server)
    const producedPromise = waitForMessage(ws, (m) => m.type === 'produced' && m.requestId === 'prod-1');
    ws.send(JSON.stringify({
      type: 'produce',
      requestId: 'prod-1',
      transportId: trMsg.transportParams.id,
      kind: 'audio',
      rtpParameters: { codecs: [] },
      appData: { source: 'mic' },
      paused: true,
    }));
    const producedMsg = await producedPromise;

    expect(producedMsg.paused).toBe(true);
    expect(createProducerMock).toHaveBeenLastCalledWith(
      trMsg.transportParams.id,
      'audio',
      { codecs: [] },
      roomId,
      'u-mobile-1',
      'Mobile User',
      expect.any(Object),
      { source: 'mic' },
      true
    );

    ws.terminate();
  });

  it('reports inRoom=false on pong and getProducers once evicted from Redis room participants (Issue 3)', async () => {
    const roomId = 'hf001-evict-room';
    const token = jwt.sign({ userId: 'u-ghost-1', email: 'g@konn3ct.net', name: 'Ghost User', role: 'attendee' }, secret);
    const { ws } = await connectAndWaitActive(wsUrl, roomId, token, 'p-ghost-1');

    // Initially present in room roster
    const pongOkPromise = waitForMessage(ws, (m) => m.type === 'pong' && m.timestamp === 111);
    ws.send(JSON.stringify({ type: 'ping', timestamp: 111 }));
    const pongOk = await pongOkPromise;
    expect(pongOk.inRoom).toBe(true);

    // Simulate server-side roster eviction (e.g. grace timeout race / stale prune) while WS remains open
    delete mockHashes[`room:${roomId}:participants`]['p-ghost-1'];

    const pongEvictedPromise = waitForMessage(ws, (m) => m.type === 'pong' && m.timestamp === 222);
    ws.send(JSON.stringify({ type: 'ping', timestamp: 222 }));
    const pongEvicted = await pongEvictedPromise;
    expect(pongEvicted.inRoom).toBe(false);

    const producersPromise = waitForMessage(ws, (m) => m.type === 'producersList');
    ws.send(JSON.stringify({ type: 'getProducers' }));
    const producersMsg = await producersPromise;
    expect(producersMsg.inRoom).toBe(false);

    ws.terminate();
  });

  it('restores participant roster entry in Redis and broadcasts user_joined on resume_session (Issue 3)', async () => {
    const roomId = 'hf001-resume-room';
    const hostToken = jwt.sign({ userId: 'u-host-r', email: 'h@konn3ct.net', name: 'Host User', role: 'host' }, secret);
    const mobileToken = jwt.sign({ userId: 'u-mob-r', email: 'mr@konn3ct.net', name: 'Mob User', role: 'attendee' }, secret);

    const { ws: hostWs } = await connectAndWaitActive(wsUrl, roomId, hostToken, 'p-host-r');
    const hostSawInitialJoin = waitForMessage(
      hostWs,
      (m) => m.type === 'user_joined' && m.participantId === 'p-mob-r'
    );
    const { ws: mobWs, sessionMsg } = await connectAndWaitActive(wsUrl, roomId, mobileToken, 'p-mob-r');
    await hostSawInitialJoin.catch(() => {});

    // Simulate Redis eviction of mobile participant before resume_session
    delete mockHashes[`room:${roomId}:participants`]['p-mob-r'];

    const hostSawRejoin = waitForMessage(
      hostWs,
      (m) => m.type === 'user_joined' && m.participantId === 'p-mob-r'
    );
    const mobResumed = waitForMessage(
      mobWs,
      (m) => m.type === 'session_status' && m.recovered === true && m.status === 'active'
    );
    mobWs.send(JSON.stringify({
      type: 'resume_session',
      meetingInstanceId: sessionMsg.meetingInstanceId,
      resumeToken: sessionMsg.resumeToken,
      lastSessionGeneration: sessionMsg.sessionGeneration,
    }));

    await mobResumed;
    expect(mockHashes[`room:${roomId}:participants`]?.['p-mob-r']).toBeDefined();
    const rejoinedEvent = await hostSawRejoin;
    expect(rejoinedEvent.userId).toBe('u-mob-r');

    // Subsequent ping confirms restored membership
    const pongPromise = waitForMessage(mobWs, (m) => m.type === 'pong' && m.timestamp === 333);
    mobWs.send(JSON.stringify({ type: 'ping', timestamp: 333 }));
    const pong = await pongPromise;
    expect(pong.inRoom).toBe(true);

    mobWs.terminate();
    hostWs.terminate();
  });

  it('includes authoritative producerPaused state in consumed response so muted remote peers are never marked unmuted on join/republish', async () => {
    const roomId = 'hf001-consume-muted-room';
    const mutedToken = jwt.sign({ userId: 'u-muted-peer', email: 'm@konn3ct.net', name: 'Muted Peer', role: 'attendee' }, secret);
    const speakerToken = jwt.sign({ userId: 'u-speaker-peer', email: 's@konn3ct.net', name: 'Speaker Peer', role: 'host' }, secret);

    const { ws: mutedWs } = await connectAndWaitActive(wsUrl, roomId, mutedToken, 'p-muted-peer');
    const { ws: speakerWs } = await connectAndWaitActive(wsUrl, roomId, speakerToken, 'p-speaker-peer');

    try {
      // Muted peer creates send transport & produces paused audio
      const sendTrPromise = waitForMessage(mutedWs, (m) => m.type === 'transportCreated');
      mutedWs.send(JSON.stringify({ type: 'createWebRtcTransport', direction: 'send', requestId: 'req-send' }));
      const sendTr = await sendTrPromise;

      const producedPromise = waitForMessage(mutedWs, (m) => m.type === 'produced');
      mutedWs.send(JSON.stringify({
        type: 'produce',
        requestId: 'req-prod-muted',
        transportId: sendTr.transportParams.id,
        kind: 'audio',
        rtpParameters: { codecs: [{ mimeType: 'audio/opus' }] },
        appData: { source: 'mic' },
        paused: true,
      }));
      const producedMsg = await producedPromise;

      // Speaker peer creates recv transport & consumes muted peer's audio producer (simulating republishMedia / join)
      const recvTrPromise = waitForMessage(speakerWs, (m) => m.type === 'transportCreated');
      speakerWs.send(JSON.stringify({ type: 'createWebRtcTransport', direction: 'recv', requestId: 'req-recv' }));
      const recvTr = await recvTrPromise;

      const consumedMutedPromise = waitForMessage(speakerWs, (m) => m.type === 'consumed' && m.requestId === 'req-cons-1');
      speakerWs.send(JSON.stringify({
        type: 'consume',
        requestId: 'req-cons-1',
        transportId: recvTr.transportParams.id,
        producerId: producedMsg.id,
        rtpCapabilities: { codecs: [{ mimeType: 'audio/opus' }] },
      }));
      const consumedMuted = await consumedMutedPromise;
      expect(consumedMuted.producerPaused).toBe(true);

      // Once muted peer explicitly unmutes, consuming again reports producerPaused=false
      mutedWs.send(JSON.stringify({ type: 'mute_state', isMuted: false }));
      await new Promise((r) => setTimeout(r, 40));

      const consumedUnmutedPromise = waitForMessage(speakerWs, (m) => m.type === 'consumed' && m.requestId === 'req-cons-2');
      speakerWs.send(JSON.stringify({
        type: 'consume',
        requestId: 'req-cons-2',
        transportId: recvTr.transportParams.id,
        producerId: producedMsg.id,
        rtpCapabilities: { codecs: [{ mimeType: 'audio/opus' }] },
      }));
      const consumedUnmuted = await consumedUnmutedPromise;
      expect(consumedUnmuted.producerPaused).toBe(false);
    } finally {
      mutedWs.terminate();
      speakerWs.terminate();
    }
  });
});
