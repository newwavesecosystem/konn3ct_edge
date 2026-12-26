import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WebRTCClient } from '@/lib/webrtc';
import { NetworkAdaptationController } from '@/lib/network-adaptation-controller';

describe('HOTFIX-003 HF003.4 Remediation — Stale Signaling Detach & Video Restore', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-19T08:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('detaches stale half-open WebSocket and schedules immediate reconnect on republishMedia timeout (BOT-05)', async () => {
    const client = Object.create(WebRTCClient.prototype) as any;
    const states: string[] = [];
    const closeMock = vi.fn();
    const staleWs: any = {
      readyState: WebSocket.OPEN,
      onopen: vi.fn(),
      onmessage: vi.fn(),
      onerror: vi.fn(),
      onclose: vi.fn(),
      close: closeMock,
    };

    client.device = { loaded: true };
    client.isRepublishing = false;
    client.isIntentionalDisconnect = false;
    client.isRecorderMode = false;
    client.iceReconnectAttempts = 0;
    client.maxIceReconnectAttempts = 5;
    client.reconnectAttempts = 0;
    client.maxReconnectAttempts = 10;
    client.pendingRequests = new Map();
    client.inFlightConsumes = new Map();
    client.emitTelemetry = vi.fn();
    client.onConnectionStateChange = (s: string) => states.push(s);
    client.request = vi.fn().mockRejectedValue(new Error('Timeout waiting for transportCreated'));
    client.lastPongAt = Date.now() - 20_000;
    client.ws = staleWs;

    await client.republishMedia();

    expect(closeMock).toHaveBeenCalledTimes(1);
    expect(staleWs.onopen).toBeNull();
    expect(staleWs.onmessage).toBeNull();
    expect(staleWs.onerror).toBeNull();
    expect(staleWs.onclose).toBeNull();
    expect(client.ws).toBeNull();
    expect(client.iceReconnectAttempts).toBe(0);
    expect(client.pendingMediaRepublishOnReconnect).toBe(true);
    expect(states).toContain('reconnecting');
    expect(states).not.toContain('failed');
    expect(client.reconnectTimeoutId).toBeDefined();
  });

  it('detaches stale half-open WebSocket and schedules immediate reconnect on restartTransportIce timeout (BOT-05)', async () => {
    const client = Object.create(WebRTCClient.prototype) as any;
    const states: string[] = [];
    const closeMock = vi.fn();
    const staleWs: any = {
      readyState: WebSocket.OPEN,
      onopen: vi.fn(),
      onmessage: vi.fn(),
      onerror: vi.fn(),
      onclose: vi.fn(),
      close: closeMock,
    };

    client.isIntentionalDisconnect = false;
    client.reconnectAttempts = 0;
    client.maxReconnectAttempts = 10;
    client.pendingRequests = new Map();
    client.inFlightConsumes = new Map();
    client.iceRestartVerifyTimers = new Map();
    client.sendTransport = { id: 'send-t-1' };
    client.recvTransport = null;
    client.sendIceReconnectAttempts = 0;
    client.maxIceReconnectAttempts = 5;
    client.onConnectionStateChange = (s: string) => states.push(s);
    client.request = vi.fn().mockRejectedValue(new Error('Timeout waiting for ice_restarted'));
    client.lastPongAt = Date.now() - 16_000;
    client.ws = staleWs;

    await client.restartTransportIce({ id: 'send-t-1', restartIce: vi.fn() });

    expect(closeMock).toHaveBeenCalledTimes(1);
    expect(staleWs.onclose).toBeNull();
    expect(client.ws).toBeNull();
    expect(client.pendingMediaRepublishOnReconnect).toBe(true);
    expect(states).toContain('reconnecting');
    expect(client.reconnectTimeoutId).toBeDefined();
  });

  it('clears NETWORK pause reason, resumes remote video consumer, and emits bounded PLI on disableAudioOnlyMode (BOT-08)', async () => {
    const client = Object.create(WebRTCClient.prototype) as any;
    const videoResume = vi.fn();
    const screenResume = vi.fn();
    const sent: any[] = [];

    client.isAudioOnlyMode = true;
    client.cameraSuppressedByNetwork = false;
    client.cameraWasOnBeforeAudioOnly = false;
    client.lastVideoKeyframeRequestAt = new Map();
    client.videoKeyframeRequestHistory = new Map();
    client.consumerPauseReasons = new Map([
      ['cons-vid-1', new Set(['NETWORK'])],
    ]);
    client.consumers = new Map([
      ['cons-vid-1', { id: 'cons-vid-1', kind: 'video', paused: true, appData: { source: 'camera' }, resume: videoResume }],
      ['cons-scr-1', { id: 'cons-scr-1', kind: 'video', paused: false, appData: { source: 'screen' }, resume: screenResume }],
    ]);
    client.ws = {
      readyState: WebSocket.OPEN,
      send: vi.fn((msg: string) => sent.push(JSON.parse(msg))),
    };
    client.request = vi.fn().mockResolvedValue({ consumerId: 'cons-vid-1' });

    client.disableAudioOnlyMode();
    await Promise.resolve();
    await Promise.resolve();

    expect(client.isAudioOnlyMode).toBe(false);
    expect(client.consumerPauseReasons.get('cons-vid-1')?.has('NETWORK')).toBe(false);
    expect(client.request).toHaveBeenCalledWith('resume', 'resumed', { consumerId: 'cons-vid-1' });
    expect(videoResume).toHaveBeenCalledTimes(1);
    expect(screenResume).not.toHaveBeenCalled();
    expect(sent).toEqual([{ type: 'request_video_keyframe', consumerId: 'cons-vid-1' }]);
  });

  it('resumes network-suppressed local camera producer on exitAudioOnlyMode when desiredCameraOn is true (BOT-08)', () => {
    const client = Object.create(WebRTCClient.prototype) as any;
    const producerResume = vi.fn();

    client.consumers = new Map();
    client.consumerPauseReasons = new Map();
    client.desiredCameraOn = true;
    client.cameraSuppressedByNetwork = true;
    client.hostCameraBlocked = false;
    client.localVideoProducer = { closed: false, paused: true, resume: producerResume };
    client.resumePausedAudioConsumers = vi.fn();

    client.exitAudioOnlyMode();

    expect(client.cameraSuppressedByNetwork).toBe(false);
    expect(producerResume).toHaveBeenCalledTimes(1);
    expect(client.degradationStage).toBe('normal');
  });

  it('preserves desiredCameraOn across enableAudioOnlyMode -> exitAudioOnlyMode and respects explicit disableCamera (BOT-08)', () => {
    const client = Object.create(WebRTCClient.prototype) as any;
    const enableCameraMock = vi.fn().mockResolvedValue(undefined);

    client.consumers = new Map();
    client.consumerPauseReasons = new Map();
    client.desiredCameraOn = true;
    client.cameraSuppressedByNetwork = false;
    client.hostCameraBlocked = false;
    client.localVideoProducer = { id: 'prod-cam-1', closed: false, close: vi.fn(), track: { stop: vi.fn() } };
    client.ws = { readyState: WebSocket.OPEN, send: vi.fn() };
    client.enableCamera = enableCameraMock;
    client.resumePausedAudioConsumers = vi.fn();

    // Entering Audio-Only disables camera internally while preserving desiredCameraOn
    client.enableAudioOnlyMode();
    expect(client.desiredCameraOn).toBe(true);
    expect(client.cameraWasOnBeforeAudioOnly).toBe(true);
    expect(client.localVideoProducer).toBeNull();

    // Clicking Restore Video re-enables the camera
    client.exitAudioOnlyMode();
    expect(enableCameraMock).toHaveBeenCalledTimes(1);
    expect(client.cameraWasOnBeforeAudioOnly).toBe(false);

    // Explicit user disableCamera clears desiredCameraOn so exitAudioOnlyMode does not re-enable it
    enableCameraMock.mockClear();
    client.disableCamera();
    expect(client.desiredCameraOn).toBe(false);
    client.exitAudioOnlyMode();
    expect(enableCameraMock).not.toHaveBeenCalled();
  });

  it('recovers degradationStage from audio_only to normal after 4 consecutive POOR ticks and resumes video with bounded PLI even when isAudioOnlyMode is false (BOT-08)', async () => {
    const client = Object.create(WebRTCClient.prototype) as any;
    const videoResume = vi.fn();
    const sent: any[] = [];

    client.degradationStage = 'normal';
    client.isAudioOnlyMode = false;
    client.manualTranscriptSurvivalMode = false;
    client.manualDegradationCooldownUntil = 0;
    client.criticalStrikeCount = 0;
    client.recoveryStrikeCount = 0;
    client.degradedSinceTimestamp = null;
    client.audioUnavailableSinceTimestamp = null;
    client.cameraSuppressedByNetwork = false;
    client.cameraWasOnBeforeAudioOnly = false;
    client.lastVideoKeyframeRequestAt = new Map();
    client.videoKeyframeRequestHistory = new Map();
    client.consumerPauseReasons = new Map([['cons-vid-2', new Set(['NETWORK'])]]);
    client.consumers = new Map([
      ['cons-vid-2', { id: 'cons-vid-2', kind: 'video', paused: true, appData: { source: 'camera' }, resume: videoResume }],
    ]);
    client.ws = {
      readyState: WebSocket.OPEN,
      send: vi.fn((msg: string) => sent.push(JSON.parse(msg))),
    };
    client.request = vi.fn().mockResolvedValue({ consumerId: 'cons-vid-2' });
    client.resumePausedAudioConsumers = vi.fn();

    // Enter audio_only via CRITICAL
    client.evaluateDegradationLadder({ overall: 'CRITICAL', downlinkLossPercent: 15 }, 'connected');
    expect(client.degradationStage).toBe('audio_only');
    expect(client.isAudioOnlyMode).toBe(false);

    // 3 POOR ticks should stay in audio_only (anti-flap)
    for (let i = 0; i < 3; i++) {
      client.evaluateDegradationLadder({ overall: 'POOR', downlinkLossPercent: 4 }, 'connected');
    }
    expect(client.degradationStage).toBe('audio_only');

    // 4th POOR tick (~8s after leaving CRITICAL) returns to normal and resumes video + bounded PLI
    client.evaluateDegradationLadder({ overall: 'POOR', downlinkLossPercent: 4 }, 'connected');
    await Promise.resolve();
    await Promise.resolve();

    expect(client.degradationStage).toBe('normal');
    expect(client.consumerPauseReasons.get('cons-vid-2')?.has('NETWORK')).toBe(false);
    expect(videoResume).toHaveBeenCalledTimes(1);
    expect(sent.some((m) => m.type === 'request_video_keyframe' && m.consumerId === 'cons-vid-2')).toBe(true);
  });

  it('recovers degradationStage from CRITICAL back to normal within 65s while respecting 18s upgrade dwell (BOT-08)', () => {
    const startMs = 10_000;
    const controller = new NetworkAdaptationController(startMs);
    const client = Object.create(WebRTCClient.prototype) as any;

    client.degradationStage = 'normal';
    client.isAudioOnlyMode = false;
    client.manualTranscriptSurvivalMode = false;
    client.manualDegradationCooldownUntil = 0;
    client.criticalStrikeCount = 0;
    client.recoveryStrikeCount = 0;
    client.degradedSinceTimestamp = null;
    client.audioUnavailableSinceTimestamp = null;
    client.consumers = new Map();
    client.consumerPauseReasons = new Map();
    client.resumePausedAudioConsumers = vi.fn();
    client.restoreNetworkPausedVideo = vi.fn();
    client.ws = { readyState: WebSocket.OPEN, send: vi.fn() };

    let nowMs = startMs;
    let totalPacketsRecv = 0;
    let inboundPacketsLost = 0;
    let totalPacketsSent = 0;
    let outboundPacketsLost = 0;

    // Warm-up + healthy baseline (6s)
    for (let i = 0; i < 3; i++) {
      nowMs += 2000;
      totalPacketsRecv += 100;
      totalPacketsSent += 100;
      const stats = controller.processStatsSnapshot({
        nowMs,
        rttMs: 40,
        jitterMs: 4,
        totalBytesSent: totalPacketsSent * 1000,
        totalBytesRecv: totalPacketsRecv * 1000,
        totalPacketsSent,
        totalPacketsRecv,
        inboundPacketsLost,
        outboundPacketsLost,
        framesEncoded: 60,
        framesDropped: 0,
        iceState: 'connected',
      });
      client.evaluateDegradationLadder(stats, 'connected');
    }
    expect(client.degradationStage).toBe('normal');

    // Inject severe impairment (20% downlink loss for 6s -> CRITICAL -> audio_only)
    for (let i = 0; i < 3; i++) {
      nowMs += 2000;
      totalPacketsRecv += 80;
      inboundPacketsLost += 20;
      totalPacketsSent += 100;
      const stats = controller.processStatsSnapshot({
        nowMs,
        rttMs: 250,
        jitterMs: 30,
        totalBytesSent: totalPacketsSent * 1000,
        totalBytesRecv: totalPacketsRecv * 1000,
        totalPacketsSent,
        totalPacketsRecv,
        inboundPacketsLost,
        outboundPacketsLost,
        framesEncoded: 60,
        framesDropped: 0,
        iceState: 'connected',
      });
      client.evaluateDegradationLadder(stats, 'connected');
    }
    expect(client.degradationStage).toBe('audio_only');

    // Clear impairment (0% loss, 40ms RTT) and measure exact recovery time in 2s ticks
    const recoveryStartMs = nowMs;
    let recoveredElapsedSec: number | null = null;
    for (let tick = 1; tick <= 32; tick++) {
      nowMs += 2000;
      totalPacketsRecv += 100;
      totalPacketsSent += 100;
      const stats = controller.processStatsSnapshot({
        nowMs,
        rttMs: 40,
        jitterMs: 4,
        totalBytesSent: totalPacketsSent * 1000,
        totalBytesRecv: totalPacketsRecv * 1000,
        totalPacketsSent,
        totalPacketsRecv,
        inboundPacketsLost,
        outboundPacketsLost,
        framesEncoded: 60,
        framesDropped: 0,
        iceState: 'connected',
      });
      client.evaluateDegradationLadder(stats, 'connected');
      if (client.degradationStage === 'normal' && recoveredElapsedSec === null) {
        recoveredElapsedSec = (nowMs - recoveryStartMs) / 1000;
        break;
      }
    }

    expect(recoveredElapsedSec).not.toBeNull();
    expect(recoveredElapsedSec!).toBeGreaterThanOrEqual(18); // Respects 18s STD-RTC v1.2 anti-oscillation dwell
    expect(recoveredElapsedSec!).toBeLessThanOrEqual(45);    // Well inside BOT-08's 65s observation window
    expect(client.restoreNetworkPausedVideo).toHaveBeenCalledTimes(1);
  });

  it('respects manual isAudioOnlyMode and non-NETWORK pause reasons in restoreNetworkPausedVideo (PR #139 review)', async () => {
    const client = Object.create(WebRTCClient.prototype) as any;
    const netOnlyResume = vi.fn();
    const visPausedResume = vi.fn();
    const alreadyPlayingResume = vi.fn();
    const sent: any[] = [];

    client.lastVideoKeyframeRequestAt = new Map();
    client.videoKeyframeRequestHistory = new Map();
    client.cameraSuppressedByNetwork = false;
    client.consumerPauseReasons = new Map([
      ['cons-net-only', new Set(['NETWORK'])],
      ['cons-vis-also', new Set(['NETWORK', 'VISIBILITY'])],
      ['cons-already-playing', new Set(['NETWORK'])],
    ]);
    client.consumers = new Map([
      ['cons-net-only', { id: 'cons-net-only', kind: 'video', paused: true, appData: { source: 'camera' }, resume: netOnlyResume }],
      ['cons-vis-also', { id: 'cons-vis-also', kind: 'video', paused: true, appData: { source: 'camera' }, resume: visPausedResume }],
      ['cons-already-playing', { id: 'cons-already-playing', kind: 'video', paused: false, appData: { source: 'camera' }, resume: alreadyPlayingResume }],
    ]);
    client.ws = { readyState: WebSocket.OPEN, send: vi.fn((msg: string) => sent.push(JSON.parse(msg))) };
    client.request = vi.fn().mockResolvedValue({});

    // Case A: User manually enabled Audio-Only Mode -> auto-recovery must leave it intact
    client.isAudioOnlyMode = true;
    client.restoreNetworkPausedVideo();
    await Promise.resolve();
    expect(client.isAudioOnlyMode).toBe(true);
    expect(client.request).not.toHaveBeenCalled();
    expect(netOnlyResume).not.toHaveBeenCalled();

    // Case B: Auto-degradation (isAudioOnlyMode = false) -> only resumes paused consumer with no remaining reasons
    client.isAudioOnlyMode = false;
    client.restoreNetworkPausedVideo();
    await Promise.resolve();
    await Promise.resolve();

    expect(client.request).toHaveBeenCalledTimes(1);
    expect(client.request).toHaveBeenCalledWith('resume', 'resumed', { consumerId: 'cons-net-only' });
    expect(netOnlyResume).toHaveBeenCalledTimes(1);
    expect(visPausedResume).not.toHaveBeenCalled();
    expect(alreadyPlayingResume).not.toHaveBeenCalled();
    expect(client.consumerPauseReasons.get('cons-vis-also')?.has('VISIBILITY')).toBe(true);
    expect(sent).toEqual([{ type: 'request_video_keyframe', consumerId: 'cons-net-only' }]);
  });

  it('re-emits pausedByNetwork=true on a second-wave POOR -> CRITICAL drop after recovery (PR #139 review)', () => {
    const startMs = 10_000;
    const controller = new NetworkAdaptationController(startMs);
    const consumers = [
      { consumerId: 'c1', producerId: 'p1', userId: 'u1', kind: 'video' as const, source: 'camera' as const, isVisibleOnScreen: true },
      { consumerId: 'c2', producerId: 'p2', userId: 'u2', kind: 'video' as const, source: 'camera' as const, isVisibleOnScreen: true },
    ];

    let nowMs = startMs;
    let recv = 0;
    let lost = 0;
    let sentPkts = 0;

    // Warm-up (6s)
    for (let i = 0; i < 3; i++) {
      nowMs += 2000;
      recv += 100;
      sentPkts += 100;
      controller.processStatsSnapshot({
        nowMs, rttMs: 40, jitterMs: 4, totalBytesSent: sentPkts * 1000, totalBytesRecv: recv * 1000,
        totalPacketsSent: sentPkts, totalPacketsRecv: recv, inboundPacketsLost: lost, outboundPacketsLost: 0,
        framesEncoded: 60, framesDropped: 0, iceState: 'connected',
      });
    }

    // Wave 1: CRITICAL (sustained 2 ticks of 20% loss) -> pauses both c1 and c2
    for (let i = 0; i < 2; i++) {
      nowMs += 2000;
      recv += 80;
      lost += 20;
      sentPkts += 100;
      controller.processStatsSnapshot({
        nowMs, rttMs: 300, jitterMs: 30, totalBytesSent: sentPkts * 1000, totalBytesRecv: recv * 1000,
        totalPacketsSent: sentPkts, totalPacketsRecv: recv, inboundPacketsLost: lost, outboundPacketsLost: 0,
        framesEncoded: 60, framesDropped: 0, iceState: 'connected',
      });
    }
    const wave1Plan = controller.generateAdaptationPlan(consumers, 200_000);
    expect(wave1Plan.downlinkTier).toBe('CRITICAL');
    expect(wave1Plan.changes.find((c) => c.consumerId === 'c1')?.pausedByNetwork).toBe(true);
    expect(wave1Plan.changes.find((c) => c.consumerId === 'c2')?.pausedByNetwork).toBe(true);

    // Recover CRITICAL -> POOR (18s+ clean ticks)
    for (let i = 0; i < 12; i++) {
      nowMs += 2000;
      recv += 100;
      sentPkts += 100;
      const s = controller.processStatsSnapshot({
        nowMs, rttMs: 40, jitterMs: 4, totalBytesSent: sentPkts * 1000, totalBytesRecv: recv * 1000,
        totalPacketsSent: sentPkts, totalPacketsRecv: recv, inboundPacketsLost: lost, outboundPacketsLost: 0,
        framesEncoded: 60, framesDropped: 0, iceState: 'connected',
      });
      if (s.downlink === 'POOR') break;
    }
    expect(controller.getCurrentQuality().downlink).toBe('POOR');
    // During POOR, primary visible camera c1 resumes at 180p (pausedByNetwork=false) while secondary c2 remains cached-paused (no redundant diff)
    const poorPlan = controller.generateAdaptationPlan(consumers, 500_000);
    expect(poorPlan.changes.find((c) => c.consumerId === 'c1')?.pausedByNetwork).toBe(false);
    expect(poorPlan.changes.find((c) => c.consumerId === 'c2')?.pausedByNetwork).toBeUndefined();

    // Wave 2: POOR -> CRITICAL must invalidate cached pausedByNetwork and emit pausedByNetwork=true again for both c1 and c2
    nowMs += 2000;
    recv += 80;
    lost += 20;
    sentPkts += 100;
    controller.processStatsSnapshot({
      nowMs, rttMs: 300, jitterMs: 30, totalBytesSent: sentPkts * 1000, totalBytesRecv: recv * 1000,
      totalPacketsSent: sentPkts, totalPacketsRecv: recv, inboundPacketsLost: lost, outboundPacketsLost: 0,
      framesEncoded: 60, framesDropped: 0, iceState: 'connected',
    });
    const wave2Plan = controller.generateAdaptationPlan(consumers, 200_000);
    expect(wave2Plan.downlinkTier).toBe('CRITICAL');
    expect(wave2Plan.changes.find((c) => c.consumerId === 'c1')?.pausedByNetwork).toBe(true);
    expect(wave2Plan.changes.find((c) => c.consumerId === 'c2')?.pausedByNetwork).toBe(true);
  });

  it('does not exit disconnected degradationStage on GOOD stats while signaling is offline (PR #139 review)', () => {
    const client = Object.create(WebRTCClient.prototype) as any;
    client.degradationStage = 'disconnected';
    client.manualTranscriptSurvivalMode = false;
    client.manualDegradationCooldownUntil = 0;
    client.criticalStrikeCount = 0;
    client.recoveryStrikeCount = 0;
    client.restoreNetworkPausedVideo = vi.fn();
    client.resumePausedAudioConsumers = vi.fn();

    for (let i = 0; i < 4; i++) {
      client.evaluateDegradationLadder({ overall: 'GOOD', downlinkLossPercent: 0 }, 'connected');
    }

    expect(client.degradationStage).toBe('disconnected');
    expect(client.restoreNetworkPausedVideo).not.toHaveBeenCalled();
  });

  it('deduplicates concurrent restartTransportIce calls on the same transport during a 15s blackout and ignores stale responses after transport replacement (BOT-05 HF003.1)', async () => {
    const client = Object.create(WebRTCClient.prototype) as any;
    let resolveIceRestart!: (val: any) => void;
    const restartIcePromise = new Promise((res) => {
      resolveIceRestart = res;
    });
    const transportRestartIce = vi.fn().mockResolvedValue(undefined);
    const oldSendTransport = { id: 'send-t-15s', connectionState: 'disconnected', restartIce: transportRestartIce };

    client.isIntentionalDisconnect = false;
    client.isRepublishing = false;
    client.sendTransport = oldSendTransport;
    client.recvTransport = null;
    client.sendIceReconnectAttempts = 0;
    client.iceRestartVerifyTimers = new Map();
    client.iceRestartInFlight = new Set();
    client.ws = { readyState: WebSocket.OPEN };
    client.isTurnCredentialExpired = () => false;
    client.isTurnCredentialExpiringSoon = () => false;
    client.emitTelemetry = vi.fn();
    client.request = vi.fn().mockReturnValue(restartIcePromise);

    // Concurrent calls (e.g., 6s disconnected timer + 'failed' state transition around t=12-15s)
    const p1 = client.restartTransportIce(oldSendTransport);
    const p2 = client.restartTransportIce(oldSendTransport);
    expect(client.request).toHaveBeenCalledTimes(1);

    // Simulate republishMedia replacing sendTransport while restart_ice was in flight
    client.sendTransport = { id: 'send-t-new', connectionState: 'connected', restartIce: vi.fn() };
    resolveIceRestart({ iceParameters: { usernameFragment: 'u', password: 'p' } });
    await Promise.all([p1, p2]);

    expect(transportRestartIce).not.toHaveBeenCalled();
    expect(client.iceRestartVerifyTimers.size).toBe(0);
    expect(client.iceRestartInFlight.has('send-t-15s')).toBe(false);
  });

  it('clears stale ICE timers and resets outbound audio flow watchdog across republishMedia so fresh producer SSRC does not false-trip stall healing (BOT-05 HF003.1)', async () => {
    const client = Object.create(WebRTCClient.prototype) as any;
    const oldSendClose = vi.fn();
    const oldRecvClose = vi.fn();
    const staleTimerCallback = vi.fn();
    const staleVerifyTimer = setTimeout(staleTimerCallback, 1000);
    const audioTrack = { id: 'mic-track-1', readyState: 'live', enabled: true };
    const newProducer = { id: 'prod-audio-new', closed: false, paused: false, track: audioTrack, resume: vi.fn(), pause: vi.fn() };

    client.device = {
      loaded: true,
      rtpCapabilities: { codecs: [{ mimeType: 'audio/opus' }] },
      createSendTransport: vi.fn().mockReturnValue({
        id: 'send-new',
        connectionState: 'connected',
        on: vi.fn(),
        produce: vi.fn().mockResolvedValue(newProducer),
        close: vi.fn(),
      }),
      createRecvTransport: vi.fn().mockReturnValue({
        id: 'recv-new',
        connectionState: 'connected',
        on: vi.fn(),
        close: vi.fn(),
      }),
    };
    client.isRepublishing = false;
    client.isIntentionalDisconnect = false;
    client.isRecorderMode = false;
    client.desiredMicMuted = false;
    client.audioConnectionStatus = 'connected';
    client.iceReconnectAttempts = 0;
    client.maxIceReconnectAttempts = 5;
    client.ws = { readyState: WebSocket.OPEN, send: vi.fn() };
    client.sendTransport = { id: 'send-old', close: oldSendClose };
    client.recvTransport = { id: 'recv-old', close: oldRecvClose };
    client.localAudioProducer = { id: 'prod-audio-old', track: audioTrack, closed: false };
    client.rawAudioTrack = audioTrack;
    client.consumers = new Map();
    client.producerToConsumer = new Map();
    client.inFlightConsumes = new Map();
    client.consumerMetadata = new Map();
    client.consumerPauseReasons = new Map();
    client.lastVideoKeyframeRequestAt = new Map();
    client.videoKeyframeRequestHistory = new Map();
    client.consumeQueue = [];
    client.pendingConsumes = [];
    client.iceRestartVerifyTimers = new Map([['send-old', staleVerifyTimer]]);
    client.iceRestartInFlight = new Set(['send-old']);
    client.lastAudioPacketsSent = 9500;
    client.audioStallConsecutiveTicks = 3;
    client.emitTelemetry = vi.fn();
    client.extractAndScheduleTurnRefresh = vi.fn();
    client.setAudioConnectionStatus = vi.fn();
    client.sendMuteState = vi.fn();
    client.request = vi.fn(async (type: string) => {
      if (type === 'reset_webrtc_state') return { type: 'webrtc_state_reset' };
      if (type === 'createWebRtcTransport') return { transportParams: { id: 't-new' } };
      if (type === 'getProducers') return { producers: [] };
      return {};
    });

    await client.republishMedia();
    vi.advanceTimersByTime(2000);

    expect(staleTimerCallback).not.toHaveBeenCalled();
    expect(client.iceRestartVerifyTimers.size).toBe(0);
    expect(client.iceRestartInFlight.size).toBe(0);
    expect(client.lastAudioPacketsSent).toBeNull();
    expect(client.audioStallConsecutiveTicks).toBe(0);
    expect(client.localAudioProducer?.id).toBe('prod-audio-new');
    expect(client.emitTelemetry).toHaveBeenCalledWith(
      'audio_producer_republished',
      expect.objectContaining({ producerId: 'prod-audio-new', trackId: 'mic-track-1', desiredMicMuted: false })
    );
  });

  it('recovers degradationStage deterministically across 3 consecutive BOT-08 CRITICAL -> POOR -> normal cycles within 45s each (BOT-08 HF003.1)', () => {
    let nowMs = 10_000;
    const controller = new NetworkAdaptationController(nowMs);
    const client = Object.create(WebRTCClient.prototype) as any;
    const sent: any[] = [];

    client.degradationStage = 'normal';
    client.isAudioOnlyMode = false;
    client.manualTranscriptSurvivalMode = false;
    client.manualDegradationCooldownUntil = 0;
    client.criticalStrikeCount = 0;
    client.recoveryStrikeCount = 0;
    client.degradedSinceTimestamp = null;
    client.audioUnavailableSinceTimestamp = null;
    client.lastVideoKeyframeRequestAt = new Map();
    client.videoKeyframeRequestHistory = new Map();
    client.consumers = new Map();
    client.consumerPauseReasons = new Map();
    client.ws = { readyState: WebSocket.OPEN, send: vi.fn((m: string) => sent.push(JSON.parse(m))) };
    client.request = vi.fn().mockResolvedValue({});
    client.resumePausedAudioConsumers = vi.fn();

    let recv = 0;
    let lost = 0;
    let sentPkts = 0;

    // Warm-up (3s+)
    for (let i = 0; i < 3; i++) {
      nowMs += 2000;
      recv += 100;
      sentPkts += 100;
      controller.processStatsSnapshot({
        nowMs, rttMs: 40, jitterMs: 5, totalBytesSent: sentPkts * 1000, totalBytesRecv: recv * 1000,
        totalPacketsSent: sentPkts, totalPacketsRecv: recv, inboundPacketsLost: lost, outboundPacketsLost: 0,
        framesEncoded: 60, framesDropped: 0, iceState: 'connected',
      });
    }

    for (let cycle = 1; cycle <= 3; cycle++) {
      // Inject CRITICAL impairment (20% loss)
      for (let i = 0; i < 3; i++) {
        nowMs += 2000;
        recv += 80;
        lost += 20;
        sentPkts += 100;
        const stats = controller.processStatsSnapshot({
          nowMs, rttMs: 300, jitterMs: 30, totalBytesSent: sentPkts * 1000, totalBytesRecv: recv * 1000,
          totalPacketsSent: sentPkts, totalPacketsRecv: recv, inboundPacketsLost: lost, outboundPacketsLost: 0,
          framesEncoded: 60, framesDropped: 0, iceState: 'connected',
        });
        client.evaluateDegradationLadder(stats, 'connected');
      }
      expect(client.degradationStage).toBe('audio_only');

      const clearStart = nowMs;
      let recoveredAt: number | null = null;
      for (let i = 0; i < 30; i++) {
        nowMs += 2000;
        recv += 100;
        sentPkts += 100;
        const stats = controller.processStatsSnapshot({
          nowMs, rttMs: 40, jitterMs: 4, totalBytesSent: sentPkts * 1000, totalBytesRecv: recv * 1000,
          totalPacketsSent: sentPkts, totalPacketsRecv: recv, inboundPacketsLost: lost, outboundPacketsLost: 0,
          framesEncoded: 60, framesDropped: 0, iceState: 'connected',
        });
        client.evaluateDegradationLadder(stats, 'connected');
        if (client.degradationStage === 'normal') {
          recoveredAt = nowMs;
          break;
        }
      }
      expect(recoveredAt).not.toBeNull();
      const recoveryMs = recoveredAt! - clearStart;
      expect(recoveryMs).toBeGreaterThanOrEqual(18_000);
      expect(recoveryMs).toBeLessThanOrEqual(45_000);
    }
  });

  it('defers restart_ice during a 15s half-open blackout so UDP self-heal keeps the original transport and audio producer intact (BOT-05 RTC-FM-004)', async () => {
    const client = Object.create(WebRTCClient.prototype) as any;
    const sendMock = vi.fn();
    const closeMock = vi.fn();
    const sendTransport: any = { id: 'send-t-halfopen-15s', connectionState: 'disconnected', close: closeMock, restartIce: vi.fn() };
    const audioProducer = { id: 'prod-audio-orig', closed: false, paused: false };

    client.isIntentionalDisconnect = false;
    client.isRepublishing = false;
    client.sendTransport = sendTransport;
    client.recvTransport = null;
    client.localAudioProducer = audioProducer;
    client.sendIceReconnectAttempts = 0;
    client.SEND_ICE_DISCONNECTED_RECOVERY_MS = 6000;
    client.ICE_DISCONNECTED_STALE_WS_FALLBACK_MS = 8000;
    client.isTurnCredentialExpired = () => false;
    client.isTurnCredentialExpiringSoon = () => false;
    client.lastPingAt = 0;
    client.lastPongAt = Date.now() - 1000;
    client.iceRestartVerifyTimers = new Map();
    client.iceRestartInFlight = new Set();
    client.transportDisconnectedSince = new Map();
    client.deferredIceRestartTransports = new Set();
    client.staleWsIceFallbackTimers = new Map();
    client.ws = { readyState: WebSocket.OPEN, send: sendMock, close: vi.fn() };
    client.request = vi.fn().mockResolvedValue({ iceParameters: { usernameFragment: 'u', password: 'p' } });
    client.republishMedia = vi.fn().mockResolvedValue(undefined);
    client.forceStaleSignalingReconnect = vi.fn();
    client.emitTelemetry = vi.fn();

    // t=5.1s: ICE enters disconnected during 15s blackout (ping probe sent, no pong arrives)
    vi.advanceTimersByTime(5100);
    client.scheduleSendTransportDisconnectedRecovery(sendTransport);
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(sendMock.mock.calls[0][0]).type).toBe('ping');

    // t=11.1s: 6s disconnected timer fires while blackout is still active -> MUST defer restart_ice
    vi.advanceTimersByTime(6000);
    await Promise.resolve();
    expect(client.request).not.toHaveBeenCalled();
    expect(client.deferredIceRestartTransports.has('send-t-halfopen-15s')).toBe(true);

    // t=15.2s: Blackout ends; UDP STUN self-heals original transport to 'connected'
    vi.advanceTimersByTime(4100);
    sendTransport.connectionState = 'connected';
    client.markTransportConnectedOrClosed('send-t-halfopen-15s');

    // t=17.5s: Late pong arrives & t=25s passes -> zero restart_ice, zero republishMedia, original producer preserved
    vi.advanceTimersByTime(2300);
    client.lastPongAt = Date.now();
    vi.advanceTimersByTime(10000);
    await Promise.resolve();

    expect(client.request).not.toHaveBeenCalled();
    expect(client.republishMedia).not.toHaveBeenCalled();
    expect(client.forceStaleSignalingReconnect).not.toHaveBeenCalled();
    expect(closeMock).not.toHaveBeenCalled();
    expect(client.localAudioProducer).toBe(audioProducer);
  });

  it('executes deferred restartTransportIce immediately when pong arrives while transport is still disconnected', async () => {
    const client = Object.create(WebRTCClient.prototype) as any;
    const sendMock = vi.fn();
    const restartIceMock = vi.fn().mockResolvedValue(undefined);
    const sendTransport: any = { id: 'send-t-deferred', connectionState: 'disconnected', restartIce: restartIceMock, close: vi.fn() };
    let messageHandler: ((ev: any) => Promise<void>) | undefined;
    const GlobalWS = (globalThis as any).WebSocket;
    (globalThis as any).WebSocket = Object.assign(
      function () {
        const ws: any = { readyState: 1, send: sendMock, close: vi.fn() };
        Object.defineProperty(ws, 'onmessage', {
          set(fn) { messageHandler = fn; },
          get() { return messageHandler; },
        });
        return ws;
      },
      { OPEN: 1, CLOSED: 3, CONNECTING: 0, CLOSING: 2 }
    );

    try {
      const c = new WebRTCClient('room-def', 'tok-def', 'part-def');
      await c.connect();
      (c as any).sendTransport = sendTransport;
      (c as any).lastPongAt = Date.now() - 1000;
      const reqSpy = vi.spyOn(c as any, 'request').mockResolvedValue({ iceParameters: { usernameFragment: 'u', password: 'p' } });
      vi.spyOn(c as any, 'isTurnCredentialExpired').mockReturnValue(false);
      vi.spyOn(c as any, 'isTurnCredentialExpiringSoon').mockReturnValue(false);

      (c as any).scheduleSendTransportDisconnectedRecovery(sendTransport);
      vi.advanceTimersByTime(6000);
      await Promise.resolve();
      expect(reqSpy).not.toHaveBeenCalled();
      expect((c as any).deferredIceRestartTransports.has('send-t-deferred')).toBe(true);

      // Signaling pong arrives while ICE is still disconnected -> triggers deferred restart_ice immediately
      await messageHandler!({ data: JSON.stringify({ type: 'pong', timestamp: Date.now() }) });
      await Promise.resolve();
      await Promise.resolve();

      expect(reqSpy).toHaveBeenCalledWith('restart_ice', 'ice_restarted', { transportId: 'send-t-deferred' });
      expect(restartIceMock).toHaveBeenCalledTimes(1);
      c.disconnect();
    } finally {
      (globalThis as any).WebSocket = GlobalWS;
    }
  });

  it('skips fallback republishMedia and forceStaleSignalingReconnect when transport already recovered to connected before restart_ice timeout', async () => {
    const client = Object.create(WebRTCClient.prototype) as any;
    const sendTransport: any = { id: 'send-t-race', connectionState: 'disconnected', restartIce: vi.fn() };
    let rejectRequest!: (err: Error) => void;
    const reqPromise = new Promise((_res, rej) => { rejectRequest = rej; });

    client.isIntentionalDisconnect = false;
    client.isRepublishing = false;
    client.sendTransport = sendTransport;
    client.recvTransport = null;
    client.sendIceReconnectAttempts = 0;
    client.iceRestartVerifyTimers = new Map();
    client.iceRestartInFlight = new Set();
    client.transportDisconnectedSince = new Map();
    client.deferredIceRestartTransports = new Set();
    client.staleWsIceFallbackTimers = new Map();
    client.lastPongAt = Date.now() - 20_000;
    client.ws = { readyState: WebSocket.OPEN, send: vi.fn(), close: vi.fn() };
    client.isTurnCredentialExpired = () => false;
    client.isTurnCredentialExpiringSoon = () => false;
    client.emitTelemetry = vi.fn();
    client.republishMedia = vi.fn().mockResolvedValue(undefined);
    client.forceStaleSignalingReconnect = vi.fn();
    client.request = vi.fn().mockReturnValue(reqPromise);

    const p = client.restartTransportIce(sendTransport);
    // Transport recovers to 'connected' via UDP before the 10s restart_ice timeout fires
    sendTransport.connectionState = 'connected';
    rejectRequest(new Error('Timeout waiting for ice_restarted'));
    await p;

    expect(client.republishMedia).not.toHaveBeenCalled();
    expect(client.forceStaleSignalingReconnect).not.toHaveBeenCalled();
    expect(client.iceRestartInFlight.has('send-t-race')).toBe(false);
  });

  it('logs transient signaling errors during recoverable disconnect as warn rather than console.error (BOT-12 Task 2656)', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const client = Object.create(WebRTCClient.prototype) as any;

    client.isIntentionalDisconnect = false;
    client.isRepublishing = false;
    client.device = { loaded: true };
    client.reconnectAttempts = 1;
    client.maxReconnectAttempts = 10;
    client.iceReconnectAttempts = 0;
    client.maxIceReconnectAttempts = 5;
    client.ws = { readyState: WebSocket.CLOSED, send: vi.fn(), close: vi.fn() };
    client.disconnectedSince = Date.now();
    client.consumers = new Map([
      ['c-vid-1', { id: 'c-vid-1', kind: 'video', paused: false, appData: { source: 'camera' }, pause: vi.fn(), resume: vi.fn() }],
    ]);
    client.consumerPauseReasons = new Map();
    client.request = vi.fn().mockRejectedValue(new Error('Signaling socket closed before receiving consumer_paused'));
    client.ensureSignalingReconnectScheduled = vi.fn();
    client.onConnectionStateChange = vi.fn();

    client.setConsumerPauseReason('c-vid-1', 'NETWORK', true);
    await client.republishMedia();
    await Promise.resolve();
    await Promise.resolve();

    expect(errSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalled();
  });

  it('expedites a sleeping signaling reconnect backoff when transport/RTP recovers or window comes online', async () => {
    const client = new WebRTCClient('room-exp', 'tok-exp', 'part-exp') as any;
    const connectSpy = vi.fn().mockResolvedValue(undefined);
    client.isIntentionalDisconnect = false;
    client.ws = { readyState: WebSocket.CLOSED };
    client.connect = connectSpy;
    client.lastExpeditedReconnectAt = 0;

    // Simulate sleeping on an 8s exponential backoff timer after a brief network drop
    client.reconnectTimeoutId = setTimeout(() => {
      client.reconnectTimeoutId = undefined;
      client.connect();
    }, 8000);

    client.expediteSignalingReconnectIfOffline('send_transport_connected');
    // Second call within 1500ms must be throttled and not reset the timer or double-connect
    vi.advanceTimersByTime(20);
    client.handleWindowOnline();

    vi.advanceTimersByTime(40);
    expect(connectSpy).toHaveBeenCalledTimes(1);
    expect(client.reconnectTimeoutId).toBeUndefined();

    // Advance past original 8s backoff — no duplicate reconnect fires
    vi.advanceTimersByTime(8500);
    expect(connectSpy).toHaveBeenCalledTimes(1);
  });

  it('throttles repeated expediteSignalingReconnectIfOffline calls within 1500ms', () => {
    const client = Object.create(WebRTCClient.prototype) as any;
    const connectSpy = vi.fn().mockResolvedValue(undefined);
    client.isIntentionalDisconnect = false;
    client.ws = { readyState: WebSocket.CLOSED };
    client.connect = connectSpy;
    client.lastExpeditedReconnectAt = 0;

    client.reconnectTimeoutId = setTimeout(() => {
      client.reconnectTimeoutId = undefined;
      client.connect();
    }, 8000);

    client.expediteSignalingReconnectIfOffline('recv_transport_connected');
    vi.advanceTimersByTime(60);
    expect(connectSpy).toHaveBeenCalledTimes(1);

    // Within 1500ms cooldown, another sleeping timer must NOT be expedited immediately
    client.reconnectTimeoutId = setTimeout(() => {
      client.reconnectTimeoutId = undefined;
      client.connect();
    }, 8000);
    client.expediteSignalingReconnectIfOffline('inbound_rtp_active');
    vi.advanceTimersByTime(100);
    expect(connectSpy).toHaveBeenCalledTimes(1);

    // Once cooldown expires, the next signal can expedite
    vi.advanceTimersByTime(1500);
    client.expediteSignalingReconnectIfOffline('window_online');
    vi.advanceTimersByTime(60);
    expect(connectSpy).toHaveBeenCalledTimes(2);
  });
});
