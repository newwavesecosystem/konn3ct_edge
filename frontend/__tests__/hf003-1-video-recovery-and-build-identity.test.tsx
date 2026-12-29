import { describe, it, expect, vi } from 'vitest';
import { NetworkAdaptationController } from '../lib/network-adaptation-controller';
import { WebRTCClient } from '../lib/webrtc';
import { GET as getVersion } from '../app/api/version/route';

describe('HF003.1 Dec 28 Remediation — High Layer Allocation, Hysteresis & Build Identity', () => {
  it('allocates full High spatial layer (layer 2) in GOOD tier for 2-3 party calls instead of downscaling to Medium/80x60 (BOT-01/BOT-02)', () => {
    const controller = new NetworkAdaptationController(1000);
    const plan = controller.generateAdaptationPlan(
      [
        {
          consumerId: 'c-cam-1',
          producerId: 'p-cam-1',
          userId: 'u-remote',
          kind: 'video',
          source: 'camera',
          isScreenShare: false,
          isActiveSpeaker: false,
          isPinned: false,
          isVisibleOnScreen: true,
          maxSpatialLayers: 3,
        },
      ],
      2_000_000
    );

    expect(plan.downlinkTier).toBe('GOOD');
    expect(plan.changes).toHaveLength(1);
    expect(plan.changes[0]).toMatchObject({
      consumerId: 'c-cam-1',
      spatialLayer: 2,
      pausedByNetwork: false,
    });
  });

  it('does not flash audio_only banner on a single transient ICE disconnected tick under 320ms 0%-loss latency (ADV-HIGH-LAT)', () => {
    const client = new WebRTCClient('room-lat', 'u1', 'User 1');
    const stages: string[] = [];
    client.onDegradationStageChange = (stage) => stages.push(stage);

    const goodStats = {
      uplink: 'GOOD',
      downlink: 'GOOD',
      overall: 'GOOD',
      rttMs: 320,
      jitterMs: 8,
      uplinkLossPercent: 0,
      downlinkLossPercent: 0,
      sendBitrateBps: 500000,
      recvBitrateBps: 500000,
      availableUplinkBps: 2000000,
      availableDownlinkBps: 2000000,
      frameDropRate: 0,
      diagnosticType: 'healthy',
      epoch: 1,
    };

    // Single transient tick of ICE 'disconnected' must NOT trigger audio_only banner
    (client as any).evaluateDegradationLadder(goodStats, 'disconnected');
    expect(stages).toEqual([]);

    // Next tick recovers to 'connected' -> still normal
    (client as any).evaluateDegradationLadder(goodStats, 'connected');
    expect(stages).toEqual([]);

    // Sustained 2 consecutive ticks of 'disconnected' DO trigger audio_only
    (client as any).evaluateDegradationLadder(goodStats, 'disconnected');
    expect(stages).toEqual([]);
    (client as any).evaluateDegradationLadder(goodStats, 'disconnected');
    expect(stages).toEqual(['audio_only']);
  });

  it('exposes immutable frontend commitSha via /api/version', async () => {
    const prev = process.env.NEXT_PUBLIC_BUILD_SHA;
    process.env.NEXT_PUBLIC_BUILD_SHA = 'deadbeef1234567890';
    try {
      const res = await getVersion();
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.service).toBe('konn3ct-frontend');
      expect(body.commitSha).toBe('deadbeef1234567890');
    } finally {
      if (prev === undefined) delete process.env.NEXT_PUBLIC_BUILD_SHA;
      else process.env.NEXT_PUBLIC_BUILD_SHA = prev;
    }
  });

  it('unpauses network-suppressed camera producer and broadcasts camera_state(true, false) on republishMedia (20s/30s blackout)', async () => {
    const client = new WebRTCClient('room-blk', 'u1', 'User 1');
    const pauseSpy = vi.fn();
    const sendCameraStateSpy = vi.spyOn(client, 'sendCameraState').mockReturnValue('evt-1');

    (client as any).ws = { readyState: 1, send: vi.fn() };
    (client as any).getWsOpenState = () => 1;
    (client as any).device = {
      rtpCapabilities: { codecs: [{ kind: 'video', mimeType: 'video/VP8' }] },
      createSendTransport: vi.fn(() => ({
        id: 'send-2',
        on: vi.fn(),
        close: vi.fn(),
        produce: vi.fn(async () => ({
          id: 'prod-vid-2',
          track: { readyState: 'live', kind: 'video' },
          paused: false,
          closed: false,
          pause: pauseSpy,
          resume: vi.fn(),
        })),
      })),
      createRecvTransport: vi.fn(() => ({
        id: 'recv-2',
        on: vi.fn(),
        close: vi.fn(),
      })),
    };
    (client as any).request = vi.fn(async (action: string) => {
      if (action === 'reset_webrtc_state') return { type: 'webrtc_state_reset' };
      if (action === 'createWebRtcTransport') return { transportParams: { id: 't-new' } };
      if (action === 'getProducers') return { producers: [] };
      return {};
    });
    (client as any).desiredMicMuted = true;
    (client as any).audioConnectionStatus = 'not_started';
    (client as any).cameraSuppressedByNetwork = true;
    (client as any).isAudioOnlyMode = false;
    (client as any).cameraPausedByMobileBackground = false;
    const mockVideoTrack = { readyState: 'live', kind: 'video', enabled: false };
    (client as any).localVideoProducer = {
      id: 'prod-vid-old',
      paused: true,
      track: mockVideoTrack,
    };

    await (client as any).republishMedia();

    expect(mockVideoTrack.enabled).toBe(true);
    expect(pauseSpy).not.toHaveBeenCalled();
    expect(sendCameraStateSpy).toHaveBeenCalledWith(true, false);
  });
});
