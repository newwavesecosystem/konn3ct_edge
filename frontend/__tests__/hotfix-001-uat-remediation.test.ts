import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { WebRTCClient } from '@/lib/webrtc';

describe('HOTFIX-001 UAT Remediation — Muted Recovery, Mobile Lifecycle, Latency & Ghost Roster', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-19T17:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('Issue 1 — Muted recovery privacy & stale failed badge clearance (UAT-05)', () => {
    it('keeps mic strictly muted, sends mute_state=true, clears pending timeout, and transitions failed -> muted in republishMedia()', async () => {
      const client = new WebRTCClient('room-hf001', 'token-hf001', 'part-mobile-1');
      const statuses: string[] = [];
      client.onAudioStatusChanged = (s) => statuses.push(s);

      // Simulate prior failure & muted user intent
      (client as any).audioConnectionStatus = 'failed';
      client.setDesiredMicMuted(true, 'USER_MUTE');
      const staleTimeout = setTimeout(() => {
        (client as any).setAudioConnectionStatus('failed');
      }, 15000);
      (client as any).audioConnectionTimeoutId = staleTimeout;

      const rawTrack: any = { id: 'raw-1', readyState: 'live', enabled: true, muted: false, onended: null, stop: vi.fn() };
      const prodTrack: any = { id: 'prod-1', readyState: 'live', enabled: true, muted: false, onended: null, stop: vi.fn() };
      const producerPause = vi.fn(function (this: any) { this.paused = true; });
      const producerResume = vi.fn(function (this: any) { this.paused = false; });
      let produceArgs: any = null;

      const fakeSendTransport: any = {
        id: 'send-t-2',
        connectionState: 'connected',
        on: vi.fn(),
        close: vi.fn(),
        produce: vi.fn(async (args: any) => {
          produceArgs = args;
          return {
            id: 'audio-prod-2',
            kind: 'audio',
            track: args.track,
            paused: false,
            closed: false,
            pause: producerPause,
            resume: producerResume,
            close: vi.fn(),
          };
        }),
      };
      const fakeRecvTransport: any = {
        id: 'recv-t-2',
        connectionState: 'connected',
        on: vi.fn(),
        close: vi.fn(),
      };

      (client as any).rawAudioTrack = rawTrack;
      (client as any).localAudioProducer = {
        id: 'audio-prod-1',
        track: prodTrack,
        paused: true,
        closed: false,
        close: vi.fn(),
      };
      (client as any).device = {
        loaded: true,
        rtpCapabilities: { codecs: [{ kind: 'audio', mimeType: 'audio/opus' }] },
        createSendTransport: vi.fn(() => fakeSendTransport),
        createRecvTransport: vi.fn(() => fakeRecvTransport),
      };
      (client as any).consumers = new Map();
      (client as any).producerToConsumer = new Map();
      (client as any).inFlightConsumes = new Map();
      (client as any).consumerMetadata = new Map();
      (client as any).consumerPauseReasons = new Map();
      (client as any).pendingConsumes = [];
      (client as any).consumeQueue = [];

      const sent: any[] = [];
      (client as any).ws = {
        readyState: WebSocket.OPEN,
        send: vi.fn((payload: string) => sent.push(JSON.parse(payload))),
        close: vi.fn(),
      };
      (client as any).request = vi.fn(async (type: string) => {
        if (type === 'webrtc_state_reset' || type === 'reset_webrtc_state') return {};
        if (type === 'createWebRtcTransport') return { transportParams: { id: 't-new' } };
        if (type === 'getProducers') return { producers: [] };
        return {};
      });

      await (client as any).republishMedia();

      // Track & producer must remain strictly muted
      expect(produceArgs).toBeTruthy();
      expect(rawTrack.enabled).toBe(false);
      expect(prodTrack.enabled).toBe(false);
      expect(producerPause).toHaveBeenCalledTimes(1);
      expect(producerResume).not.toHaveBeenCalled();

      // Server must be told mute_state: true AND audioConnectionStatus must clear 'failed' -> 'muted'
      expect(sent.some((m) => m.type === 'mute_state' && m.isMuted === true)).toBe(true);
      expect(client.audioConnectionStatus).toBe('muted');
      expect(statuses).toContain('muted');
      expect(sent.some((m) => m.type === 'audio_connection_status' && m.audioConnectionStatus === 'muted')).toBe(true);

      // Even after 20s, cleared timeout must NOT flip status back to 'failed'
      vi.advanceTimersByTime(20000);
      expect(client.audioConnectionStatus).toBe('muted');

      client.disconnect();
    });

    it('clears stale failed status to muted when session_status active resumes with healthy transports', () => {
      const client = new WebRTCClient('room-hf001', 'token-hf001', 'part-mobile-2');
      const statuses: string[] = [];
      client.onAudioStatusChanged = (s) => statuses.push(s);

      (client as any).audioConnectionStatus = 'failed';
      client.setDesiredMicMuted(true, 'USER_MUTE');
      const rawTrack: any = { id: 'raw-2', readyState: 'live', enabled: true, stop: vi.fn() };
      const prodTrack: any = { id: 'prod-2', readyState: 'live', enabled: true, stop: vi.fn() };
      const pauseMock = vi.fn(function (this: any) { this.paused = true; });
      const sent: any[] = [];

      (client as any).rawAudioTrack = rawTrack;
      (client as any).localAudioProducer = {
        id: 'ap-2',
        track: prodTrack,
        paused: false,
        closed: false,
        pause: pauseMock,
        close: vi.fn(),
      };
      (client as any).device = { loaded: true };
      (client as any).sendTransport = { id: 's-1', connectionState: 'connected', close: vi.fn() };
      (client as any).recvTransport = { id: 'r-1', connectionState: 'connected', close: vi.fn() };
      (client as any).ws = {
        readyState: WebSocket.OPEN,
        onmessage: null,
        send: vi.fn((payload: string) => sent.push(JSON.parse(payload))),
        close: vi.fn(),
      };
      (client as any).request = vi.fn().mockResolvedValue({ producers: [], myProducerIds: ['ap-2'], inRoom: true });

      // Invoke connect() only to bind message handler via prototype? Simpler: check connect sets onmessage
      const ws = {
        readyState: WebSocket.OPEN,
        onopen: null as any,
        onmessage: null as any,
        onerror: null as any,
        onclose: null as any,
        send: vi.fn((payload: string) => sent.push(JSON.parse(payload))),
        close: vi.fn(),
      };
      const OrigWS = globalThis.WebSocket;
      (globalThis as any).WebSocket = class {
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        constructor() {
          return ws;
        }
      };

      try {
        void client.connect();
        ws.onmessage({ data: JSON.stringify({ type: 'session_status', status: 'active', participantId: 'part-mobile-2', sessionStateVersion: 1 }) });
      } finally {
        globalThis.WebSocket = OrigWS;
      }

      expect(pauseMock).toHaveBeenCalledTimes(1);
      expect(rawTrack.enabled).toBe(false);
      expect(prodTrack.enabled).toBe(false);
      expect(client.audioConnectionStatus).toBe('muted');
      expect(statuses).toContain('muted');
      expect(sent.some((m) => m.type === 'mute_state' && m.isMuted === true)).toBe(true);

      client.disconnect();
    });

    it('uses isMutedRef inside initMedia so reconnect/retry never unmutes a muted user', () => {
      const ctxSrc = fs.readFileSync(path.resolve(__dirname, '../lib/meeting-context.tsx'), 'utf-8');
      expect(ctxSrc).toContain('const isMutedRef = useRef(initialMuted);');
      expect(ctxSrc).toContain('const effectiveMuted = isMutedRef.current;');
      expect(ctxSrc).toContain('client.setDesiredMicMuted(effectiveMuted, \'INIT_MEDIA\');');
      expect(ctxSrc).toContain('audioTrack = await client.enableMic(false, effectiveMuted);');
    });
  });

  describe('Issue 2 — Mobile Web wake lifecycle & Web Desktop latency reduction (UAT-07)', () => {
    it('triggers clean reconnect after 5s if wake ping gets no pong (instead of 45s stall)', () => {
      const client = new WebRTCClient('room-hf001', 'token-hf001', 'part-wake-1');
      const closeMock = vi.fn();
      const sent: any[] = [];
      const ws: any = {
        readyState: WebSocket.OPEN,
        onopen: vi.fn(),
        onmessage: vi.fn(),
        onerror: vi.fn(),
        onclose: vi.fn(),
        send: vi.fn((payload: string) => sent.push(JSON.parse(payload))),
        close: closeMock,
      };
      (client as any).ws = ws;
      (client as any).lastWallClockAt = Date.now();
      (client as any).lastPongAt = Date.now() - 1000;
      (client as any).sessionStatus = 'active';
      (client as any).maxReconnectAttempts = 10;
      (client as any).reconnectAttempts = 0;

      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      (client as any).handleVisibilityChange();

      expect(sent.some((m) => m.type === 'ping')).toBe(true);
      expect(closeMock).not.toHaveBeenCalled();

      // Advance 5s with no pong -> stale WS must be detached and reconnect scheduled
      vi.advanceTimersByTime(5000);
      expect(closeMock).toHaveBeenCalledTimes(1);
      expect((client as any).ws).toBeNull();
      expect((client as any).pendingMediaRepublishOnReconnect).toBe(true);
      expect((client as any).reconnectTimeoutId).toBeDefined();

      // When reconnect timer fires, reconnectTimeoutId must clear so subsequent wake_pong_timeout / eviction reconnects are never blocked
      const connectSpy = vi.spyOn(client, 'connect').mockImplementation(async () => {
        (client as any).ws = {
          readyState: WebSocket.OPEN,
          send: vi.fn(),
          close: closeMock,
        };
      });
      vi.advanceTimersByTime(2500);
      expect(connectSpy).toHaveBeenCalledTimes(1);
      expect((client as any).reconnectTimeoutId).toBeUndefined();

      // Second half-open wake must also detach and schedule reconnect cleanly
      (client as any).handleVisibilityChange();
      vi.advanceTimersByTime(5000);
      expect(closeMock).toHaveBeenCalledTimes(2);
      expect((client as any).reconnectTimeoutId).toBeDefined();

      client.disconnect();
    });

    it('recovers OS-muted mic track & resumes suspended purify AudioContext on wake when unmuted', () => {
      const client = new WebRTCClient('room-hf001', 'token-hf001', 'part-wake-2');
      client.setDesiredMicMuted(false, 'USER_UNMUTE');
      (client as any).rawAudioTrack = { id: 'raw-z', readyState: 'live', muted: true, enabled: true, stop: vi.fn() };
      const resumeCtx = vi.fn().mockResolvedValue(undefined);
      (client as any).isAINoiseSuppressionEnabled = true;
      (client as any).purifyInstance = { audioContext: { state: 'suspended', resume: resumeCtx } };
      (client as any).ws = {
        readyState: WebSocket.OPEN,
        send: vi.fn(),
        close: vi.fn(),
      };
      const enableMicSpy = vi.spyOn(client, 'enableMic').mockResolvedValue({} as any);

      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      (client as any).handleVisibilityChange();

      expect(enableMicSpy).toHaveBeenCalledWith(true, false);
      expect(resumeCtx).toHaveBeenCalledTimes(1);

      client.disconnect();
    });

    it('deduplicates unchanged network_quality broadcasts to eliminate 2s re-render/signaling floods', () => {
      const client = new WebRTCClient('room-hf001', 'token-hf001', 'part-lat-1');
      const sent: any[] = [];
      const labels: string[] = [];
      client.onNetworkQualityChange = (q) => labels.push(q);
      (client as any).ws = {
        readyState: WebSocket.OPEN,
        send: vi.fn((payload: string) => sent.push(JSON.parse(payload))),
        close: vi.fn(),
      };

      (client as any).broadcastNetworkLabelChange('good');
      vi.advanceTimersByTime(2000);
      (client as any).broadcastNetworkLabelChange('good');
      vi.advanceTimersByTime(2000);
      (client as any).broadcastNetworkLabelChange('good');

      expect(sent.filter((m) => m.type === 'network_quality')).toHaveLength(1);
      expect(labels).toEqual(['good']);

      // Immediate send on actual state change
      (client as any).broadcastNetworkLabelChange('unstable_network');
      expect(sent.filter((m) => m.type === 'network_quality')).toHaveLength(2);
      expect(labels).toEqual(['good', 'unstable_network']);

      // Keepalive heartbeat after 30s with unchanged label
      vi.advanceTimersByTime(30000);
      (client as any).broadcastNetworkLabelChange('unstable_network');
      expect(sent.filter((m) => m.type === 'network_quality')).toHaveLength(3);
      expect(labels).toEqual(['good', 'unstable_network']);

      client.disconnect();
    });

    it('skips destructive leave_meeting on mobile or persisted pagehide and avoids per-toggle AudioContext churn', () => {
      const ctxSrc = fs.readFileSync(path.resolve(__dirname, '../lib/meeting-context.tsx'), 'utf-8');
      expect(ctxSrc).toContain('if (isPersisted || isMobileClient)');
      expect(ctxSrc).toContain("window.addEventListener('pageshow', handlePageShow);");
      expect(ctxSrc).toContain('const audioContext = getSharedAudioContext();');
      expect(ctxSrc).toContain('vadIntervalId = setInterval(checkVolume, 100);');
    });
  });

  describe('Issue 3 — Ghost / invisible participant auto-rejoin on eviction (Post-UAT-07)', () => {
    it('detects pong.inRoom === false while WS & transports remain alive and triggers clean rejoin', () => {
      const client = new WebRTCClient('room-hf001', 'token-hf001', 'part-ghost-1');
      const closeMock = vi.fn();
      const ws: any = {
        readyState: WebSocket.OPEN,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send: vi.fn(),
        close: closeMock,
      };
      const OrigWS = globalThis.WebSocket;
      (globalThis as any).WebSocket = class {
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        constructor() {
          return ws;
        }
      };

      try {
        void client.connect();
        (client as any).sessionStatus = 'active';
        (client as any).socketConnectTime = Date.now() - 10000;
        // Media transports stay alive (Lukman's sig=evicted / prod=True scenario)
        (client as any).sendTransport = { id: 's-alive', connectionState: 'connected', close: vi.fn() };
        (client as any).recvTransport = { id: 'r-alive', connectionState: 'connected', close: vi.fn() };

        ws.onmessage({ data: JSON.stringify({ type: 'pong', timestamp: Date.now(), inRoom: false, status: 'active' }) });
      } finally {
        globalThis.WebSocket = OrigWS;
      }

      expect(closeMock).toHaveBeenCalledTimes(1);
      expect((client as any).pendingMediaRepublishOnReconnect).toBe(true);
      expect((client as any).reconnectTimeoutId).toBeDefined();

      client.disconnect();
    });

    it('ignores pong.inRoom === false when user is in waiting room or within initial 5s grace', () => {
      const client = new WebRTCClient('room-hf001', 'token-hf001', 'part-ghost-2');
      const closeMock = vi.fn();
      const ws: any = {
        readyState: WebSocket.OPEN,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send: vi.fn(),
        close: closeMock,
      };
      const OrigWS = globalThis.WebSocket;
      (globalThis as any).WebSocket = class {
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        constructor() {
          return ws;
        }
      };

      try {
        void client.connect();
        (client as any).sessionStatus = 'active';
        (client as any).socketConnectTime = Date.now() - 1000;
        ws.onmessage({ data: JSON.stringify({ type: 'pong', timestamp: Date.now(), inRoom: false, status: 'active' }) });
        expect(closeMock).not.toHaveBeenCalled();

        (client as any).socketConnectTime = Date.now() - 10000;
        ws.onmessage({ data: JSON.stringify({ type: 'pong', timestamp: Date.now(), inRoom: false, status: 'waiting' }) });
        expect(closeMock).not.toHaveBeenCalled();
      } finally {
        globalThis.WebSocket = OrigWS;
      }

      client.disconnect();
    });

    it('triggers clean rejoin when getProducers reports inRoom === false', async () => {
      const client = new WebRTCClient('room-hf001', 'token-hf001', 'part-ghost-3');
      const closeMock = vi.fn();
      const ws: any = {
        readyState: WebSocket.OPEN,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send: vi.fn(),
        close: closeMock,
      };
      const OrigWS = globalThis.WebSocket;
      (globalThis as any).WebSocket = class {
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        constructor() {
          return ws;
        }
      };

      try {
        void client.connect();
        (client as any).socketConnectTime = Date.now() - 10000;
        (client as any).device = { loaded: true };
        (client as any).sendTransport = { id: 's-1', connectionState: 'connected', close: vi.fn() };
        (client as any).recvTransport = { id: 'r-1', connectionState: 'connected', close: vi.fn() };
        (client as any).request = vi.fn().mockResolvedValue({ producers: [], myProducerIds: [], inRoom: false });

        ws.onmessage({ data: JSON.stringify({ type: 'session_status', status: 'active', participantId: 'part-ghost-3', sessionStateVersion: 1 }) });
        await Promise.resolve();
        await Promise.resolve();
      } finally {
        globalThis.WebSocket = OrigWS;
      }

      expect(closeMock).toHaveBeenCalledTimes(1);
      expect((client as any).pendingMediaRepublishOnReconnect).toBe(true);
      expect((client as any).reconnectTimeoutId).toBeDefined();

      client.disconnect();
    });

    it('forwards producerPaused onto consumer.appData in consumeRemoteStream so muted remote peers stay muted across republishMedia()', async () => {
      const client = new WebRTCClient('room-hf001', 'token-hf001', 'part-local');
      const onNewConsumerMock = vi.fn();
      client.onNewConsumer = onNewConsumerMock;
      (client as any).device = { loaded: true, rtpCapabilities: { codecs: [] } };
      (client as any).recvTransport = {
        id: 'recv-tr-1',
        closed: false,
        consume: vi.fn(async (opts: any) => ({
          id: opts.id,
          producerId: opts.producerId,
          kind: opts.kind,
          paused: false, // SFU audio consumers always start unpaused locally
          closed: false,
          rtpParameters: opts.rtpParameters,
          appData: opts.appData,
          track: { id: 'track-aud-muted', kind: 'audio', readyState: 'live' },
          on: vi.fn(),
          close: vi.fn(),
        })),
      };
      (client as any).request = vi.fn(async (type: string) => {
        if (type === 'consume') {
          return {
            id: 'cons-aud-1',
            kind: 'audio',
            rtpParameters: { codecs: [] },
            producerPaused: true,
          };
        }
        return { success: true };
      });
      (client as any).resumeConsumerOnServer = vi.fn().mockResolvedValue(undefined);

      await (client as any).consumeRemoteStream(
        'prod-aud-muted-1',
        'part-remote-muted',
        'user-remote-muted',
        'Muted Remote Peer',
        'audio',
        { source: 'mic' }
      );

      expect(onNewConsumerMock).toHaveBeenCalledTimes(1);
      const createdConsumer = onNewConsumerMock.mock.calls[0][0];
      expect(createdConsumer.paused).toBe(false);
      expect(createdConsumer.appData?.producerPaused).toBe(true);
      expect(createdConsumer.appData?.source).toBe('mic');
    });
  });
});
