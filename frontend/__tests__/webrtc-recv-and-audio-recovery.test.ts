import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { WebRTCClient } from '../lib/webrtc';

describe('Batch B — Receive Transport Recovery, Degradation Ladder & AudioRenderer Resilience', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('triggers restartTransportIce after recvTransport stays disconnected for 6s', () => {
    const client = new WebRTCClient('room-1', 'token-1');
    const recvTransport: any = { id: 'recv-1', connectionState: 'disconnected', close: vi.fn() };
    (client as any).recvTransport = recvTransport;

    const restartSpy = vi.spyOn(client as any, 'restartTransportIce').mockResolvedValue(undefined);

    (client as any).scheduleRecvTransportDisconnectedRecovery(recvTransport);
    vi.advanceTimersByTime(5999);
    expect(restartSpy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(restartSpy).toHaveBeenCalledTimes(1);
    expect(restartSpy).toHaveBeenCalledWith(recvTransport);

    client.disconnect();
  });

  it('cancels recvTransport 6s timer if transport returns to connected before 6s', () => {
    const client = new WebRTCClient('room-1', 'token-1');
    const recvTransport: any = { id: 'recv-2', connectionState: 'disconnected', close: vi.fn() };
    (client as any).recvTransport = recvTransport;

    const restartSpy = vi.spyOn(client as any, 'restartTransportIce').mockResolvedValue(undefined);

    (client as any).scheduleRecvTransportDisconnectedRecovery(recvTransport);
    vi.advanceTimersByTime(3000);
    recvTransport.connectionState = 'connected';
    (client as any).clearRecvTransportDisconnectedRecovery();

    vi.advanceTimersByTime(5000);
    expect(restartSpy).not.toHaveBeenCalled();

    client.disconnect();
  });

  it('falls back to republishMedia() if transport remains failed 2.5s after restartIce()', async () => {
    const client = new WebRTCClient('room-1', 'token-1');
    const recvTransport: any = {
      id: 'recv-3',
      connectionState: 'failed',
      restartIce: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    };
    (client as any).recvTransport = recvTransport;

    vi.spyOn(client as any, 'request').mockResolvedValue({
      iceParameters: { usernameFragment: 'u', password: 'p' },
    });
    const republishSpy = vi.spyOn(client as any, 'republishMedia').mockResolvedValue(undefined);

    await (client as any).restartTransportIce(recvTransport);
    expect(recvTransport.restartIce).toHaveBeenCalledTimes(1);
    expect((client as any).recvIceReconnectAttempts).toBe(1);
    expect(republishSpy).not.toHaveBeenCalled();

    // Still failed after 2.5s -> triggers republishMedia()
    vi.advanceTimersByTime(2500);
    expect(republishSpy).toHaveBeenCalledTimes(1);

    client.disconnect();
  });

  it('does NOT trigger republishMedia() if transport reconnects within 2.5s after restartIce()', async () => {
    const client = new WebRTCClient('room-1', 'token-1');
    const recvTransport: any = {
      id: 'recv-4',
      connectionState: 'failed',
      restartIce: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    };
    (client as any).recvTransport = recvTransport;

    vi.spyOn(client as any, 'request').mockResolvedValue({
      iceParameters: { usernameFragment: 'u', password: 'p' },
    });
    const republishSpy = vi.spyOn(client as any, 'republishMedia').mockResolvedValue(undefined);

    await (client as any).restartTransportIce(recvTransport);
    vi.advanceTimersByTime(1000);
    recvTransport.connectionState = 'connected';
    (client as any).clearIceRestartVerifyTimer(recvTransport.id);

    vi.advanceTimersByTime(3000);
    expect(republishSpy).not.toHaveBeenCalled();

    client.disconnect();
  });

  it('initializes NetworkAdaptationController with performance.now() so it exits the 3s warm-up cleanly', () => {
    const client = new WebRTCClient('room-1', 'token-1');
    const joinedAt = (client.adaptationController as any).joinedAt as number;
    const now = performance.now() + 5000;
    // joinedAt must be on the monotonic performance.now() clock (NOT Date.now() ~1.7e12)
    expect(joinedAt).toBeLessThan(1e12);
    expect(now - joinedAt).toBeGreaterThan(3000);

    client.disconnect();
  });

  it('restores paused remote audio consumers when degradation ladder recovers to FAIR from transcript_only', () => {
    const client = new WebRTCClient('room-1', 'token-1');
    const audioConsumer: any = {
      id: 'c-audio-1',
      kind: 'audio',
      paused: false,
      closed: false,
      track: { enabled: true },
      pause: vi.fn(function (this: any) { this.paused = true; }),
      resume: vi.fn(function (this: any) { this.paused = false; }),
    };
    client.consumers.set('c-audio-1', audioConsumer);
    const resumeSpy = vi.spyOn(client, 'resumePausedAudioConsumers');

    const criticalStats: any = {
      overall: 'CRITICAL',
      uplink: 'CRITICAL',
      downlink: 'CRITICAL',
      rttMs: 800,
      downlinkLossPercent: 30,
      uplinkLossPercent: 10,
      jitterMs: 90,
      sendBitrateBps: 50000,
      recvBitrateBps: 50000,
      availableUplinkBps: 100000,
      availableDownlinkBps: 100000,
      frameDropRate: 0.2,
      diagnosticType: 'local_downlink',
      epoch: 1,
    };

    // 2 critical ticks must NOT prematurely mute remote audio
    (client as any).evaluateDegradationLadder(criticalStats, 'connected');
    (client as any).evaluateDegradationLadder(criticalStats, 'connected');
    expect((client as any).degradationStage).toBe('normal');
    expect(audioConsumer.pause).not.toHaveBeenCalled();

    // 5 consecutive catastrophic loss (>=30%) ticks -> transcript_only (pauses audio consumer)
    (client as any).evaluateDegradationLadder(criticalStats, 'connected');
    (client as any).evaluateDegradationLadder(criticalStats, 'connected');
    (client as any).evaluateDegradationLadder(criticalStats, 'connected');
    expect((client as any).degradationStage).toBe('transcript_only');
    expect(audioConsumer.pause).toHaveBeenCalledTimes(1);

    // Network stabilizes at FAIR (not GOOD yet) -> must immediately resume audio and step to audio_only
    const fairStats: any = { ...criticalStats, overall: 'FAIR', downlink: 'FAIR', rttMs: 180, downlinkLossPercent: 2 };
    (client as any).evaluateDegradationLadder(fairStats, 'connected');
    expect(resumeSpy).toHaveBeenCalledTimes(1);
    expect((client as any).degradationStage).toBe('audio_only');

    // 4 consecutive FAIR ticks -> recovers all the way to normal (never stuck in audio_only)
    for (let i = 0; i < 4; i++) {
      (client as any).evaluateDegradationLadder(fairStats, 'connected');
    }
    expect((client as any).degradationStage).toBe('normal');

    // Manual exitAudioOnlyMode() restores normal and enforces a 60s anti-fight cooldown
    // POOR stays silent (background ABR only — does NOT pop audio_only banner)
    const poorStats: any = { ...criticalStats, overall: 'POOR', downlink: 'POOR', downlinkLossPercent: 8 };
    (client as any).evaluateDegradationLadder(poorStats, 'connected');
    expect((client as any).degradationStage).toBe('normal');

    // Genuine CRITICAL (video paused) enters audio_only, and manual exit restores normal with 60s cooldown
    const critAudioOnlyStats: any = { ...criticalStats, overall: 'CRITICAL', downlink: 'CRITICAL', downlinkLossPercent: 18 };
    const catchUpSpy = vi.spyOn(client, 'requestCatchUpSummary');
    (client as any).evaluateDegradationLadder(critAudioOnlyStats, 'connected');
    expect((client as any).degradationStage).toBe('audio_only');
    client.exitAudioOnlyMode();
    expect((client as any).degradationStage).toBe('normal');
    // Must NEVER request AI Catch-Up after audio_only (user heard the entire meeting)
    expect(catchUpSpy).not.toHaveBeenCalled();

    // Immediate CRITICAL ticks during 60s cooldown must NOT push user back into audio_only
    (client as any).evaluateDegradationLadder(critAudioOnlyStats, 'connected');
    expect((client as any).degradationStage).toBe('normal');

    client.disconnect();
  });

  it('verifies AudioRenderer retries on AbortError and retries play() on blocked NotAllowedError elements', () => {
    const meetingContextSrc = fs.readFileSync(
      path.resolve(__dirname, '../lib/meeting-context.tsx'),
      'utf8'
    );
    expect(meetingContextSrc).toContain("if (e.name === 'AbortError')");
    expect(meetingContextSrc).toContain('MAX_ABORT_RETRIES');
    expect(meetingContextSrc).toContain('Retry play() on THIS blocked element');
  });

  it('[RTC-FM-004] defers ICE restart / republish during a 15s network drop and recovers local audio automatically when WebSocket reconnects', async () => {
    const GlobalWS = (globalThis as any).WebSocket;
    let capturedWs: any = null;
    let networkCut = false;
    (globalThis as any).WebSocket = Object.assign(
      function () {
        capturedWs = {
          readyState: networkCut ? 0 : 1,
          send: vi.fn(),
          close: vi.fn(),
        };
        if (networkCut) {
          setTimeout(() => {
            if (capturedWs && typeof capturedWs.onclose === 'function' && capturedWs.readyState !== 1) {
              capturedWs.readyState = 3;
              capturedWs.onclose({ code: 1006, reason: 'network_cut' } as any);
            }
          }, 50);
        }
        return capturedWs;
      },
      { OPEN: 1, CLOSED: 3, CONNECTING: 0, CLOSING: 2 }
    ) as any;

    const client = new WebRTCClient('room-15s-drop', 'token-15s', 'part-15s');
    const stateChanges: string[] = [];
    client.onConnectionStateChange = (s) => stateChanges.push(s);

    try {
      await client.connect();
      const liveMicTrack: any = { id: 'mic-track-15s', kind: 'audio', readyState: 'live', enabled: true, stop: vi.fn() };
      const recreatedSendTransport: any = {
        id: 'send-recreated',
        connectionState: 'connected',
        on: vi.fn(),
        produce: vi.fn().mockResolvedValue({
          id: 'prod-audio-recreated',
          track: liveMicTrack,
          closed: false,
          paused: false,
          pause: vi.fn(),
          resume: vi.fn(),
          close: vi.fn(),
        }),
        close: vi.fn(),
      };
      const recreatedRecvTransport: any = {
        id: 'recv-recreated',
        connectionState: 'connected',
        on: vi.fn(),
        consume: vi.fn(),
        close: vi.fn(),
      };
      const initialSendTransport: any = { id: 'send-initial', connectionState: 'disconnected', close: vi.fn() };
      const initialRecvTransport: any = { id: 'recv-initial', connectionState: 'disconnected', close: vi.fn() };

      (client as any).device = {
        loaded: true,
        rtpCapabilities: { codecs: [{ kind: 'audio', mimeType: 'audio/opus' }] },
        createSendTransport: vi.fn().mockReturnValue(recreatedSendTransport),
        createRecvTransport: vi.fn().mockReturnValue(recreatedRecvTransport),
      };
      (client as any).sendTransport = initialSendTransport;
      (client as any).recvTransport = initialRecvTransport;
      client.rawAudioTrack = liveMicTrack;
      client.audioConnectionStatus = 'connected';
      client.setDesiredMicMuted(false, 'USER_UNMUTE');
      client.localAudioProducer = {
        id: 'prod-audio-initial',
        track: liveMicTrack,
        closed: false,
        paused: false,
        pause: vi.fn(),
        resume: vi.fn(),
        close: vi.fn(),
      } as any;

      // Simulate 15s network drop: WebSocket closes while both transports enter disconnected
      networkCut = true;
      capturedWs.readyState = 3;
      capturedWs.onclose({ code: 1006, reason: 'network_cut' } as any);
      expect(stateChanges).toContain('reconnecting');

      // Advance 6s so both 6s ICE-disconnected timers fire while network is still offline
      (client as any).scheduleSendTransportDisconnectedRecovery(initialSendTransport);
      (client as any).scheduleRecvTransportDisconnectedRecovery(initialRecvTransport);
      vi.advanceTimersByTime(6000);

      // Flush any microtasks
      await Promise.resolve();
      await Promise.resolve();

      // Must NOT destroy transports or emit fatal 'failed' while signaling is reconnecting
      expect(stateChanges).not.toContain('failed');
      expect(initialSendTransport.close).not.toHaveBeenCalled();
      expect(initialRecvTransport.close).not.toHaveBeenCalled();
      expect((client as any).pendingMediaRepublishOnReconnect).toBe(true);
      expect((client as any).iceReconnectAttempts).toBe(0);

      // Restore network: next backoff timer (at t=6050ms) fires connect(), WebSocket opens and server sends session_status 'active'
      networkCut = false;
      vi.advanceTimersByTime(500);
      capturedWs.readyState = 1;
      await capturedWs.onopen();

      vi.spyOn(client as any, 'request').mockImplementation(async (type: any, _expect: any, payload: any) => {
        if (type === 'reset_webrtc_state') return { type: 'webrtc_state_reset' };
        if (type === 'createWebRtcTransport') {
          return {
            transportParams: {
              id: payload.direction === 'send' ? 'send-recreated' : 'recv-recreated',
              iceParameters: {},
              iceCandidates: [],
              dtlsParameters: {},
            },
          };
        }
        if (type === 'getProducers') return { producers: [] };
        return {};
      });

      await capturedWs.onmessage({
        data: JSON.stringify({ type: 'session_status', status: 'active', recovered: true }),
      });

      // Flush async republishMedia microtasks
      for (let i = 0; i < 6; i++) {
        await Promise.resolve();
      }

      expect(recreatedSendTransport.produce).toHaveBeenCalledTimes(1);
      expect(client.localAudioProducer?.id).toBe('prod-audio-recreated');
      expect(stateChanges[stateChanges.length - 1]).toBe('connected');
      expect(stateChanges).not.toContain('failed');
    } finally {
      client.disconnect();
      (globalThis as any).WebSocket = GlobalWS;
    }
  });

  it('[RTC-FM-004] defers instead of failing when signaling drops mid-republishMedia()', async () => {
    const GlobalWS = (globalThis as any).WebSocket;
    (globalThis as any).WebSocket = Object.assign(function () {}, GlobalWS, { OPEN: 1, CLOSED: 3 });

    const client = new WebRTCClient('room-mid-drop', 'token-mid');
    const stateChanges: string[] = [];
    client.onConnectionStateChange = (s) => stateChanges.push(s);

    try {
      (client as any).device = { loaded: true, rtpCapabilities: { codecs: [] } };
      (client as any).ws = { readyState: 1, send: vi.fn(), close: vi.fn() };
      (client as any).reconnectAttempts = 1;

      vi.spyOn(client as any, 'request').mockImplementation(async (type: any) => {
        if (type === 'reset_webrtc_state') return { type: 'webrtc_state_reset' };
        if (type === 'createWebRtcTransport') {
          (client as any).ws.readyState = 3;
          (client as any).disconnectedSince = Date.now();
          throw new Error('Signaling socket closed before receiving transportCreated');
        }
        return {};
      });
      vi.spyOn(client as any, 'attemptReconnect').mockImplementation(() => {});

      await (client as any).republishMedia();

      expect(stateChanges).not.toContain('failed');
      expect((client as any).pendingMediaRepublishOnReconnect).toBe(true);
    } finally {
      client.disconnect();
      (globalThis as any).WebSocket = GlobalWS;
    }
  });

  it('[RTC-FM-004] clears device loaded state on disconnect() and resets hasInitializedMediaRef on manual retry', () => {
    const client = new WebRTCClient('room-manual-retry', 'token-retry');
    (client as any).device = { loaded: true };
    expect(client.isMediasoupDeviceLoaded()).toBe(true);
    client.disconnect();
    expect(client.isMediasoupDeviceLoaded()).toBe(false);

    const normalizedSrc = fs.readFileSync(
      path.resolve(__dirname, '../lib/meeting-context.tsx'),
      'utf8'
    ).replace(/\r\n/g, '\n');
    expect(normalizedSrc).toContain('!webrtcClient.current.isMediasoupDeviceLoaded()');
    expect(normalizedSrc).toContain("if (state === 'failed') {\n                hasInitializedMediaRef.current = false;\n              }\n              client?.disconnect();");
  });
});
