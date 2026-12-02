import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WebRTCClient } from '../webrtc';

describe('WebRTCClient — Priority 2 & 3 Stale Mic & ICE Recovery', () => {
  let client: WebRTCClient;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T12:00:00Z'));
    client = new WebRTCClient('room-1', 'user-1');
  });

  afterEach(() => {
    client.disconnect();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function setupHealthyUnmutedClient() {
    (client as any).desiredMicMuted = false;
    client.sendTransport = { connectionState: 'connected', close: vi.fn() } as any;
    client.rawAudioTrack = {
      id: 'raw-1',
      readyState: 'live',
      enabled: true,
      muted: false,
      stop: vi.fn(),
    } as any;
    client.localAudioProducer = {
      closed: false,
      paused: false,
      track: { id: 'raw-1', readyState: 'live', enabled: true, stop: vi.fn() },
      resume: vi.fn(),
      pause: vi.fn(),
      replaceTrack: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    } as any;
  }

  describe('Priority 2: Zombie-Track Recovery (rawAudioTrack.muted === true)', () => {
    it('triggers enableMic(true, false) on resumeMic() when rawAudioTrack.muted === true', async () => {
      const enableMicSpy = vi.spyOn(client, 'enableMic').mockResolvedValue({} as any);
      const resumeSpy = vi.fn();

      client.rawAudioTrack = {
        id: 'raw-1',
        readyState: 'live',
        enabled: false,
        muted: true,
        stop: vi.fn(),
      } as any;
      client.localAudioProducer = {
        closed: false,
        paused: true,
        track: { id: 'raw-1', readyState: 'live', enabled: false, stop: vi.fn() },
        resume: resumeSpy,
        close: vi.fn(),
      } as any;

      await client.resumeMic();

      expect(enableMicSpy).toHaveBeenCalledTimes(1);
      expect(enableMicSpy).toHaveBeenCalledWith(true, false);
      expect(resumeSpy).not.toHaveBeenCalled();
    });

    it('simply resumes producer on resumeMic() when rawAudioTrack is healthy (muted === false)', async () => {
      const enableMicSpy = vi.spyOn(client, 'enableMic').mockResolvedValue({} as any);
      const resumeSpy = vi.fn();

      client.rawAudioTrack = {
        id: 'raw-1',
        readyState: 'live',
        enabled: false,
        muted: false,
        stop: vi.fn(),
      } as any;
      client.localAudioProducer = {
        closed: false,
        paused: true,
        track: { id: 'raw-1', readyState: 'live', enabled: false, stop: vi.fn() },
        resume: resumeSpy,
        close: vi.fn(),
      } as any;

      await client.resumeMic();

      expect(enableMicSpy).not.toHaveBeenCalled();
      expect(resumeSpy).toHaveBeenCalledTimes(1);
      expect(client.rawAudioTrack?.enabled).toBe(true);
    });

    it('rebuilds purify-voice pipeline on resumeMic() if AI noise suppression is active and rawAudioTrack is zombie-muted', async () => {
      const enableMicSpy = vi.spyOn(client, 'enableMic').mockResolvedValue({} as any);
      const rebuildSpy = vi.spyOn(client as any, 'rebuildPurifyVoicePipeline').mockResolvedValue(undefined);

      client.isAINoiseSuppressionEnabled = true;
      client.rawAudioTrack = {
        id: 'raw-1',
        readyState: 'live',
        enabled: false,
        muted: true,
        stop: vi.fn(),
      } as any;
      client.localAudioProducer = {
        closed: false,
        paused: true,
        track: { id: 'denoised-1', readyState: 'live', enabled: false, stop: vi.fn() },
        resume: vi.fn(),
        close: vi.fn(),
      } as any;

      await client.resumeMic();

      expect(rebuildSpy).toHaveBeenCalledTimes(1);
      expect(enableMicSpy).toHaveBeenCalledWith(true, false);
    });

    it('triggers self-heal if rawAudioTrack.muted === true persists for > 3s while unmuted', async () => {
      setupHealthyUnmutedClient();
      (client.rawAudioTrack as any).muted = true;
      const enableMicSpy = vi.spyOn(client, 'enableMic').mockResolvedValue({} as any);

      const t0 = Date.now();
      (client as any).evaluateOutboundAudioHealth(t0, 100);
      expect(enableMicSpy).not.toHaveBeenCalled();

      // Still under 3s (2s elapsed)
      (client as any).evaluateOutboundAudioHealth(t0 + 2000, 100);
      expect(enableMicSpy).not.toHaveBeenCalled();

      // Reaches >= 3s (4s elapsed)
      vi.setSystemTime(t0 + 4000);
      (client as any).evaluateOutboundAudioHealth(t0 + 4000, 100);
      await Promise.resolve();

      expect(enableMicSpy).toHaveBeenCalledTimes(1);
      expect(enableMicSpy).toHaveBeenCalledWith(true, false);
    });

    it('does NOT trigger self-heal for a transient OS mute blip (< 3s) that recovers on its own', () => {
      setupHealthyUnmutedClient();
      const enableMicSpy = vi.spyOn(client, 'enableMic').mockResolvedValue({} as any);

      const t0 = Date.now();
      (client.rawAudioTrack as any).muted = true;
      (client as any).evaluateOutboundAudioHealth(t0, 100);
      (client as any).evaluateOutboundAudioHealth(t0 + 2000, 100);

      // Blip clears before 3s
      (client.rawAudioTrack as any).muted = false;
      (client as any).evaluateOutboundAudioHealth(t0 + 2500, 105);
      expect((client as any).rawAudioMutedSince).toBeNull();

      // Later blip starts a fresh 3s timer
      (client.rawAudioTrack as any).muted = true;
      (client as any).evaluateOutboundAudioHealth(t0 + 4000, 106);
      (client as any).evaluateOutboundAudioHealth(t0 + 6000, 106);

      expect(enableMicSpy).not.toHaveBeenCalled();
    });

    it('does NOT trigger zombie-track recovery when user is muted', () => {
      const enableMicSpy = vi.spyOn(client, 'enableMic').mockResolvedValue({} as any);

      (client as any).desiredMicMuted = true;
      client.sendTransport = { connectionState: 'connected', close: vi.fn() } as any;
      client.rawAudioTrack = {
        id: 'raw-1',
        readyState: 'live',
        enabled: false,
        muted: true,
        stop: vi.fn(),
      } as any;
      client.localAudioProducer = {
        closed: false,
        paused: true,
        track: { id: 'raw-1', readyState: 'live', enabled: false, stop: vi.fn() },
        close: vi.fn(),
      } as any;

      const t0 = Date.now();
      (client as any).evaluateOutboundAudioHealth(t0, 100);
      (client as any).evaluateOutboundAudioHealth(t0 + 5000, 100);

      expect(enableMicSpy).not.toHaveBeenCalled();
    });

    it('replaces the producer track via replaceTrack() and cleanly stops old rawAudioTrack without recursive onended', async () => {
      setupHealthyUnmutedClient();
      (client as any).device = { rtpCapabilities: { codecs: [{ mimeType: 'audio/opus' }] } };

      const recursiveEndedSpy = vi.fn();
      const oldStopSpy = vi.fn(() => {
        // Simulate browser calling onended if it was not detached before stop()
        if ((oldTrack as any).onended) (oldTrack as any).onended();
      });
      const oldTrack = {
        id: 'stale-raw-track',
        readyState: 'live',
        enabled: true,
        muted: true,
        onended: recursiveEndedSpy,
        stop: oldStopSpy,
      } as any;
      client.rawAudioTrack = oldTrack;

      const freshTrack = {
        id: 'fresh-raw-track',
        readyState: 'live',
        enabled: true,
        muted: false,
        stop: vi.fn(),
      } as any;

      const originalMediaDevices = navigator.mediaDevices;
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getUserMedia: vi.fn().mockResolvedValue({
            getAudioTracks: () => [freshTrack],
          }),
        },
      });

      try {
        await client.enableMic(true, false);
        expect(oldStopSpy).toHaveBeenCalledTimes(1);
        expect(recursiveEndedSpy).not.toHaveBeenCalled();
        expect(client.rawAudioTrack).toBe(freshTrack);
        expect((client.localAudioProducer as any).replaceTrack).toHaveBeenCalledWith({ track: freshTrack });
      } finally {
        Object.defineProperty(navigator, 'mediaDevices', {
          configurable: true,
          value: originalMediaDevices,
        });
      }
    });
  });

  describe('Priority 2: Send Transport 6-Second Disconnected ICE Recovery', () => {
    it('calls restartTransportIce after 6 seconds if sendTransport stays disconnected', () => {
      const restartSpy = vi.spyOn(client as any, 'restartTransportIce').mockResolvedValue(undefined);
      const mockSendTransport = { connectionState: 'disconnected', close: vi.fn() } as any;
      client.sendTransport = mockSendTransport;

      (client as any).scheduleSendTransportDisconnectedRecovery(mockSendTransport);

      vi.advanceTimersByTime(5999);
      expect(restartSpy).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(restartSpy).toHaveBeenCalledTimes(1);
      expect(restartSpy).toHaveBeenCalledWith(mockSendTransport);
    });

    it('cancels the 6-second ICE recovery timer if sendTransport reconnects before 6s', () => {
      const restartSpy = vi.spyOn(client as any, 'restartTransportIce').mockResolvedValue(undefined);
      const mockSendTransport = { connectionState: 'disconnected', close: vi.fn() } as any;
      client.sendTransport = mockSendTransport;

      (client as any).scheduleSendTransportDisconnectedRecovery(mockSendTransport);

      vi.advanceTimersByTime(3000);
      mockSendTransport.connectionState = 'connected';
      (client as any).clearSendTransportDisconnectedRecovery();

      vi.advanceTimersByTime(5000);
      expect(restartSpy).not.toHaveBeenCalled();
    });

    it('cancels the 6-second ICE recovery timer on disconnect() and ignores stale replaced transports', () => {
      const restartSpy = vi.spyOn(client as any, 'restartTransportIce').mockResolvedValue(undefined);
      const oldTransport = { connectionState: 'disconnected', close: vi.fn() } as any;
      const newTransport = { connectionState: 'connected', close: vi.fn() } as any;
      client.sendTransport = oldTransport;

      (client as any).scheduleSendTransportDisconnectedRecovery(oldTransport);
      // Transport gets replaced before 6s
      client.sendTransport = newTransport;
      vi.advanceTimersByTime(6000);
      expect(restartSpy).not.toHaveBeenCalled();

      // Now schedule on active transport, then disconnect before 6s
      newTransport.connectionState = 'disconnected';
      (client as any).scheduleSendTransportDisconnectedRecovery(newTransport);
      vi.advanceTimersByTime(2000);
      client.disconnect();
      vi.advanceTimersByTime(6000);
      expect(restartSpy).not.toHaveBeenCalled();
    });
  });

  describe('Priority 3: Unmuted-Only Outbound Audio Flow Watchdog', () => {
    it('triggers self-heal after 4 consecutive frozen ticks (8s) of 0 new audio packets while unmuted & connected', async () => {
      setupHealthyUnmutedClient();
      const enableMicSpy = vi.spyOn(client, 'enableMic').mockResolvedValue({} as any);

      let t = Date.now();
      // Baseline tick
      (client as any).evaluateOutboundAudioHealth(t, 500);
      // 3 frozen ticks (6s) -> not yet
      for (let i = 1; i <= 3; i++) {
        t += 2000;
        vi.setSystemTime(t);
        (client as any).evaluateOutboundAudioHealth(t, 500);
      }
      expect(enableMicSpy).not.toHaveBeenCalled();

      // 4th consecutive frozen tick (8s) -> self-heal triggers
      t += 2000;
      vi.setSystemTime(t);
      (client as any).evaluateOutboundAudioHealth(t, 500);
      await Promise.resolve();

      expect(enableMicSpy).toHaveBeenCalledTimes(1);
      expect(enableMicSpy).toHaveBeenCalledWith(true, false);
    });

    it('produces ZERO false positives during a 10-minute unmuted silent session with sparse Opus DTX CNG packets', () => {
      setupHealthyUnmutedClient();
      const enableMicSpy = vi.spyOn(client, 'enableMic').mockResolvedValue({} as any);

      let t = Date.now();
      let packets = 1000;
      // 300 ticks x 2s = 10 minutes of unmuted silence where DTX sends 1 packet every 2-3 ticks
      for (let tick = 0; tick < 300; tick++) {
        if (tick % 3 === 0) packets += 1; // 1 CNG packet every 6s (< 8s threshold)
        t += 2000;
        vi.setSystemTime(t);
        (client as any).evaluateOutboundAudioHealth(t, packets);
      }

      expect(enableMicSpy).not.toHaveBeenCalled();
    });

    it('handles a 15-minute muted session (zeroRtpOnPause) with 0 packets and cleanly resumes afterward', async () => {
      setupHealthyUnmutedClient();
      const enableMicSpy = vi.spyOn(client, 'enableMic').mockResolvedValue({} as any);

      client.pauseMic();
      (client.localAudioProducer as any).paused = true;

      let t = Date.now();
      // 450 ticks x 2s = 15 minutes muted with 0 packets
      for (let tick = 0; tick < 450; tick++) {
        t += 2000;
        vi.setSystemTime(t);
        (client as any).evaluateOutboundAudioHealth(t, 1000);
      }

      expect((client as any).audioStallConsecutiveTicks).toBe(0);
      expect(enableMicSpy).not.toHaveBeenCalled();

      // Unmute cleanly -> healthy track resumes without getUserMedia
      await client.resumeMic();
      expect(enableMicSpy).not.toHaveBeenCalled();
      expect((client.localAudioProducer as any).resume).toHaveBeenCalledTimes(1);
    });

    it('skips check and resets stall counter when muted, paused, disconnected, in recorder mode, or republishing', () => {
      setupHealthyUnmutedClient();
      const enableMicSpy = vi.spyOn(client, 'enableMic').mockResolvedValue({} as any);

      let t = Date.now();
      (client as any).evaluateOutboundAudioHealth(t, 500);
      t += 2000;
      (client as any).evaluateOutboundAudioHealth(t, 500); // stall tick 1
      t += 2000;
      (client as any).evaluateOutboundAudioHealth(t, 500); // stall tick 2
      expect((client as any).audioStallConsecutiveTicks).toBe(2);

      // Mute -> resets stall counter to 0
      (client as any).desiredMicMuted = true;
      t += 2000;
      (client as any).evaluateOutboundAudioHealth(t, 500);
      expect((client as any).audioStallConsecutiveTicks).toBe(0);

      // Unmute but transport disconnected -> stays 0
      (client as any).desiredMicMuted = false;
      (client.sendTransport as any).connectionState = 'disconnected';
      t += 2000;
      (client as any).evaluateOutboundAudioHealth(t, 500);
      t += 2000;
      (client as any).evaluateOutboundAudioHealth(t, 500);
      expect((client as any).audioStallConsecutiveTicks).toBe(0);

      // Reconnect transport, test republishing & recorder mode gates
      (client.sendTransport as any).connectionState = 'connected';
      (client as any).isRepublishing = true;
      for (let i = 0; i < 6; i++) {
        t += 2000;
        (client as any).evaluateOutboundAudioHealth(t, 500);
      }
      expect((client as any).audioStallConsecutiveTicks).toBe(0);

      (client as any).isRepublishing = false;
      (client as any).isRecorderMode = true;
      for (let i = 0; i < 6; i++) {
        t += 2000;
        (client as any).evaluateOutboundAudioHealth(t, 500);
      }
      expect((client as any).audioStallConsecutiveTicks).toBe(0);
      expect(enableMicSpy).not.toHaveBeenCalled();
    });

    it('prevents overlapping concurrent getUserMedia/enableMic calls while a self-heal is already in flight', async () => {
      setupHealthyUnmutedClient();
      let resolveEnableMic!: (v: any) => void;
      const enableMicSpy = vi.spyOn(client, 'enableMic').mockImplementation(
        () => new Promise((resolve) => { resolveEnableMic = resolve; })
      );

      let t = Date.now();
      // Drive 4 frozen ticks -> starts in-flight self-heal
      (client as any).evaluateOutboundAudioHealth(t, 500);
      for (let i = 0; i < 4; i++) {
        t += 2000;
        vi.setSystemTime(t);
        (client as any).evaluateOutboundAudioHealth(t, 500);
      }
      expect(enableMicSpy).toHaveBeenCalledTimes(1);

      // Even if a zombie-muted track is also seen while in-flight, do NOT double-call enableMic
      (client.rawAudioTrack as any).muted = true;
      (client as any).selfHealStaleMicrophone('zombie_muted_track', true);
      expect(enableMicSpy).toHaveBeenCalledTimes(1);

      resolveEnableMic({});
      await Promise.resolve();
      expect((client as any).audioSelfHealInFlight).toBe(false);
    });

    it('enforces 45-second cooldown and max-retry cap (3 attempts), and rebuilds purify-voice when active', async () => {
      setupHealthyUnmutedClient();
      client.isAINoiseSuppressionEnabled = true;
      const enableMicSpy = vi.spyOn(client, 'enableMic').mockResolvedValue({} as any);
      const rebuildSpy = vi.spyOn(client as any, 'rebuildPurifyVoicePipeline').mockResolvedValue(undefined);

      let t = Date.now();

      async function driveStallWindow() {
        (client as any).evaluateOutboundAudioHealth(t, 500); // baseline
        for (let i = 0; i < 4; i++) {
          t += 2000;
          vi.setSystemTime(t);
          (client as any).evaluateOutboundAudioHealth(t, 500);
        }
        await Promise.resolve();
        await Promise.resolve();
      }

      // Attempt 1 -> triggers
      await driveStallWindow();
      expect(enableMicSpy).toHaveBeenCalledTimes(1);
      expect(rebuildSpy).toHaveBeenCalledTimes(1);

      // Immediate second stall within 45s cooldown -> suppressed
      await driveStallWindow();
      expect(enableMicSpy).toHaveBeenCalledTimes(1);

      // Advance past 45s cooldown -> Attempt 2
      t += 50000;
      vi.setSystemTime(t);
      await driveStallWindow();
      expect(enableMicSpy).toHaveBeenCalledTimes(2);

      // Advance past 45s cooldown -> Attempt 3 (hits max cap)
      t += 50000;
      vi.setSystemTime(t);
      await driveStallWindow();
      expect(enableMicSpy).toHaveBeenCalledTimes(3);

      // Advance past 45s cooldown -> Attempt 4 suppressed by max-retry cap (3)
      t += 50000;
      vi.setSystemTime(t);
      await driveStallWindow();
      expect(enableMicSpy).toHaveBeenCalledTimes(3);

      // Healthy packet flow resets retry cap
      t += 2000;
      vi.setSystemTime(t);
      (client as any).evaluateOutboundAudioHealth(t, 500);
      t += 2000;
      vi.setSystemTime(t);
      (client as any).evaluateOutboundAudioHealth(t, 510);
      expect((client as any).audioWatchdogHealCount).toBe(0);
    });

    it('gracefully falls back to raw enableMic recovery if purify-voice rebuild throws', async () => {
      setupHealthyUnmutedClient();
      client.isAINoiseSuppressionEnabled = true;
      (client as any).purifyInstance = {
        destroy: vi.fn().mockRejectedValue(new Error('AudioContext corrupted')),
      };
      const enableMicSpy = vi.spyOn(client, 'enableMic').mockResolvedValue({} as any);

      const healed = await (client as any).selfHealStaleMicrophone('outbound_audio_stall', true);
      expect(healed).toBe(true);
      expect(enableMicSpy).toHaveBeenCalledTimes(1);
      expect(enableMicSpy).toHaveBeenCalledWith(true, false);
    });

    it('reuses the existing 2-second sendTransport.getStats() loop with ZERO extra getStats calls and detects audio stall even while video packets flow', async () => {
      setupHealthyUnmutedClient();
      const enableMicSpy = vi.spyOn(client, 'enableMic').mockResolvedValue({} as any);

      let videoPackets = 100;
      const frozenAudioPackets = 250;
      const getStatsMock = vi.fn().mockImplementation(async () => {
        videoPackets += 60; // video keeps flowing normally
        return new Map<string, any>([
          ['cp-1', { type: 'candidate-pair', state: 'succeeded', currentRoundTripTime: 0.04 }],
          ['out-video', { type: 'outbound-rtp', kind: 'video', bytesSent: videoPackets * 1200, packetsSent: videoPackets, framesEncoded: videoPackets }],
          ['out-audio', { type: 'outbound-rtp', kind: 'audio', bytesSent: 50000, packetsSent: frozenAudioPackets }],
        ]);
      });
      client.sendTransport = {
        connectionState: 'connected',
        getStats: getStatsMock,
        close: vi.fn(),
      } as any;

      (client as any).startNetworkMonitor();

      // 5 ticks of 2s each: 1 baseline + 4 frozen audio ticks = 10s total
      for (let i = 0; i < 5; i++) {
        await vi.advanceTimersByTimeAsync(2000);
      }

      // Strictly 1 getStats() call per 2s tick — ZERO extra getStats() overhead!
      expect(getStatsMock).toHaveBeenCalledTimes(5);
      // Audio stall detected and healed even though video packets kept incrementing
      expect(enableMicSpy).toHaveBeenCalledTimes(1);
      expect(enableMicSpy).toHaveBeenCalledWith(true, false);
    });
  });
});
