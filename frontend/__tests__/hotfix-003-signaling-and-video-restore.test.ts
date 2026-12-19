import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WebRTCClient } from '@/lib/webrtc';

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
});
