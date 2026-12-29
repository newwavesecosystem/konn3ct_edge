/**
 * HF003.1 Amendments 1–5 — Cross-Pod Camera Sync, Privacy-Preserving Restore,
 * Source-Aware Simulcast (Portrait/Landscape), and Short-Outage Bounded Keyframe Tests.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { WebRTCClient } from '../lib/webrtc';
import { NetworkAdaptationController } from '../lib/network-adaptation-controller';

describe('HF003.1 Amendments 1–5 — Cross-Pod Sync, Privacy, Simulcast & Short-Outage Recovery', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('Amendment 4 — Source-Aware Simulcast Encodings (No 80x60 on <640px, Portrait & Landscape)', () => {
    const makeTrack = (width: number, height: number) =>
      ({ getSettings: () => ({ width, height }) } as unknown as MediaStreamTrack);

    it('emits 2 layers (scale 2 & 1, never scale 4 / 80x60) for 320x240 landscape source', () => {
      const enc = WebRTCClient.buildCameraVideoEncodings(makeTrack(320, 240), false, false, false, false);
      expect(enc.map((e) => e.scaleResolutionDownBy)).toEqual([2, 1]);
    });

    it('emits 2 layers (scale 2 & 1, never scale 4 / 60x80) for 240x320 portrait source', () => {
      const enc = WebRTCClient.buildCameraVideoEncodings(makeTrack(240, 320), false, false, false, false);
      expect(enc.map((e) => e.scaleResolutionDownBy)).toEqual([2, 1]);
    });

    it('emits full 3 layers (scale 4, 2, 1) for 640x360 landscape and 360x640 portrait sources', () => {
      expect(
        WebRTCClient.buildCameraVideoEncodings(makeTrack(640, 360), false, false, false, false).map((e) => e.scaleResolutionDownBy)
      ).toEqual([4, 2, 1]);
      expect(
        WebRTCClient.buildCameraVideoEncodings(makeTrack(360, 640), false, false, false, false).map((e) => e.scaleResolutionDownBy)
      ).toEqual([4, 2, 1]);
    });

    it('preserves low-bandwidth, mobile single-layer, and SVC modes', () => {
      expect(WebRTCClient.buildCameraVideoEncodings(makeTrack(1280, 720), true, false)).toEqual([{ maxBitrate: 150000 }]);
      expect(WebRTCClient.buildCameraVideoEncodings(makeTrack(1280, 720), false, false, false, true)).toEqual([
        { maxBitrate: 600000, maxFramerate: 30 },
      ]);
      expect(WebRTCClient.buildCameraVideoEncodings(makeTrack(1280, 720), false, true, true, false)).toEqual([
        { scalabilityMode: 'L3T3_KEY', maxBitrate: 2500000 },
      ]);
    });
  });

  describe('Amendment 2 — Camera Privacy & User Intention on Audio-Only Restore (BOT-08)', () => {
    it('restores incoming remote video consumers WITHOUT activating outgoing camera or broadcasting camera ON when user had camera OFF', async () => {
      const client = new WebRTCClient('room-priv', 'u1', 'User 1');
      const sendCamSpy = vi.spyOn(client, 'sendCameraState').mockReturnValue('evt');
      const enableCamSpy = vi.spyOn(client, 'enableCamera').mockResolvedValue({} as any);
      const resumeServerSpy = vi.spyOn(client as any, 'resumeConsumerOnServer').mockResolvedValue(undefined);
      const keyframeSpy = vi.spyOn(client as any, 'requestBoundedVideoKeyframe').mockReturnValue(true);

      const consumerResume = vi.fn();
      (client as any).consumers.set('c-remote-1', {
        id: 'c-remote-1',
        kind: 'video',
        appData: { source: 'camera' },
        paused: false, // Even if local consumer.paused is false (e.g. already cleared), BOT-08 must still resume + keyframe
        closed: false,
        resume: consumerResume,
      });
      (client as any).desiredCameraOn = false;
      (client as any).cameraWasOnBeforeAudioOnly = true;
      (client as any).cameraSuppressedByNetwork = false;
      (client as any).localVideoProducer = null;

      client.disableAudioOnlyMode();
      await Promise.resolve();

      expect(resumeServerSpy).toHaveBeenCalledWith('c-remote-1');
      expect(keyframeSpy).toHaveBeenCalledWith('c-remote-1');
      expect(enableCamSpy).not.toHaveBeenCalled();
      expect(sendCamSpy).not.toHaveBeenCalled();
    });

    it('does NOT resume outgoing camera when hostCameraBlocked or cameraPausedByMobileBackground is true', () => {
      const client = new WebRTCClient('room-lock', 'u1', 'User 1');
      const sendCamSpy = vi.spyOn(client, 'sendCameraState').mockReturnValue('evt');
      const prodResume = vi.fn();
      (client as any).desiredCameraOn = true;
      (client as any).cameraSuppressedByNetwork = true;
      (client as any).hostCameraBlocked = true;
      (client as any).localVideoProducer = { id: 'p1', closed: false, paused: true, track: { enabled: false }, resume: prodResume };

      client.disableAudioOnlyMode();

      expect(prodResume).not.toHaveBeenCalled();
      expect(sendCamSpy).not.toHaveBeenCalled();
    });

    it('resumes outgoing camera, restores track.enabled=true, and broadcasts camera_state(true, false) ONLY when user intended camera ON and policy allows', () => {
      const client = new WebRTCClient('room-ok', 'u1', 'User 1');
      const sendCamSpy = vi.spyOn(client, 'sendCameraState').mockReturnValue('evt');
      const prodResume = vi.fn();
      const mockTrack = { enabled: false };
      (client as any).desiredCameraOn = true;
      (client as any).cameraSuppressedByNetwork = true;
      (client as any).hostCameraBlocked = false;
      (client as any).cameraPausedByMobileBackground = false;
      (client as any).localVideoProducer = { id: 'p1', closed: false, paused: true, track: mockTrack, resume: prodResume };

      client.disableAudioOnlyMode();

      expect(mockTrack.enabled).toBe(true);
      expect(prodResume).toHaveBeenCalledTimes(1);
      expect(sendCamSpy).toHaveBeenCalledWith(true, false);
    });
  });

  describe('Amendment 5 — Post-Reconnect RTCP Catch-Up Grace & Bounded RTP-Gap Keyframe Recovery', () => {
    it('ignores stale blackout RTCP loss spike during 4.5s post-reconnect grace window without re-pausing uplink camera', () => {
      const ctrl = new NetworkAdaptationController(0);
      ctrl.recoverFromIceReconnect(10_000);

      // Delayed blackout RTCP catch-up report arrives 1.5s after reconnect with 50% loss
      const statsDuringGrace = ctrl.processStatsSnapshot({
        nowMs: 11_500,
        rttMs: 900,
        jitterMs: 120,
        totalBytesSent: 50_000,
        totalBytesRecv: 50_000,
        totalPacketsSent: 100,
        totalPacketsRecv: 50,
        inboundPacketsLost: 50,
        outboundPacketsLost: 50,
        framesEncoded: 10,
        framesDropped: 0,
        availableOutgoingBitrate: 50_000,
      });

      expect(statsDuringGrace.uplink).toBe('GOOD');
      expect(statsDuringGrace.downlink).toBe('GOOD');
    });

    it('requests a bounded video keyframe when remote video consumer resumes packets after a gap with stalled framesDecoded', async () => {
      const client = new WebRTCClient('room-gap', 'u1', 'User 1');
      (client as any).ws = { readyState: 1, send: vi.fn() };
      const keyframeSpy = vi.spyOn(client as any, 'requestBoundedVideoKeyframe').mockReturnValue(true);

      let sample = { packetsReceived: 100, framesDecoded: 50 };
      (client as any).consumers.set('c-vid-1', {
        id: 'c-vid-1',
        kind: 'video',
        paused: false,
        closed: false,
        appData: { source: 'camera' },
        getStats: async () => new Map([['r1', { type: 'inbound-rtp', ...sample }]]),
      });

      // Tick 1: baseline
      await (client as any).collectAndSendStats();
      expect(keyframeSpy).not.toHaveBeenCalled();

      // Tick 2: 0 new packets (outage gap)
      await (client as any).collectAndSendStats();
      expect(keyframeSpy).not.toHaveBeenCalled();

      // Tick 3: packets resume (+28 packets!) while framesDecoded stays stalled at 50
      sample = { packetsReceived: 128, framesDecoded: 50 };
      await (client as any).collectAndSendStats();
      expect(keyframeSpy).toHaveBeenCalledWith('c-vid-1', 'request_video_keyframe');
    });
  });

  describe('Amendment 1 — Frontend Revision Ordering & Live Consumer Guards', () => {
    it('wires sessionGeneration/cameraStateRev ordering and live unpaused camera consumer protection in meeting-context.tsx', () => {
      const ctxSrc = fs.readFileSync(path.resolve(__dirname, '../lib/meeting-context.tsx'), 'utf8');
      expect(ctxSrc).toContain('isStaleCameraRevision');
      expect(ctxSrc).toContain('isLiveUnpausedCameraConsumer');
      expect(ctxSrc).toContain('hasLiveVideoTrack');
    });
  });
});
