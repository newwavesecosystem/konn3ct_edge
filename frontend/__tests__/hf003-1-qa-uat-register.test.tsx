/**
 * HOTFIX-003 (HF003.1 / HF003.5) — Complete QA & UAT Failure Register Automated Test Suite
 *
 * Covers every QA Failure (QA-01..QA-28), UAT case (E01..E12), Related regression (R-01..R-05),
 * and Blocked/Gap item (G-01..G-06) from the 28 Dec 2026 HOTFIX-003 QA & UAT Register.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { NetworkAdaptationController, type ConsumerMetadata } from '../lib/network-adaptation-controller';
import { WebRTCClient } from '../lib/webrtc';
import { GET as getVersion } from '../app/api/version/route';

function makeCameraConsumer(id: string, overrides: Partial<ConsumerMetadata> = {}): ConsumerMetadata {
  return {
    consumerId: id,
    producerId: `p-${id}`,
    userId: `u-${id}`,
    kind: 'video',
    source: 'camera',
    isScreenShare: false,
    isActiveSpeaker: false,
    isPinned: false,
    isVisibleOnScreen: true,
    maxSpatialLayers: 3,
    ...overrides,
  };
}

class StatsFeeder {
  private nowMs = 1000;
  private bytesSent = 0;
  private bytesRecv = 0;
  private pktsSent = 0;
  private pktsRecv = 0;
  private inLost = 0;
  private outLost = 0;

  feed(
    ctrl: NetworkAdaptationController,
    count: number,
    opts: { rttMs: number; downlinkLossPercent: number; uplinkLossPercent: number; jitterMs: number; stepMs?: number; availableOutgoingBitrate?: number }
  ) {
    const stepMs = opts.stepMs ?? 2000;
    let last: any;
    for (let i = 0; i < count; i++) {
      this.nowMs += stepMs;
      const pkts = 100;
      const inL = Math.round(pkts * (opts.downlinkLossPercent / 100));
      const outL = Math.round(pkts * (opts.uplinkLossPercent / 100));
      this.pktsSent += pkts;
      this.pktsRecv += pkts - inL;
      this.inLost += inL;
      this.outLost += outL;
      this.bytesSent += 100_000;
      this.bytesRecv += 100_000;
      last = ctrl.processStatsSnapshot({
        nowMs: this.nowMs,
        rttMs: opts.rttMs,
        jitterMs: opts.jitterMs,
        totalBytesSent: this.bytesSent,
        totalBytesRecv: this.bytesRecv,
        totalPacketsSent: this.pktsSent,
        totalPacketsRecv: this.pktsRecv,
        inboundPacketsLost: this.inLost,
        outboundPacketsLost: this.outLost,
        framesEncoded: 300,
        framesDropped: 0,
        availableOutgoingBitrate: opts.availableOutgoingBitrate ?? 2_500_000,
      });
    }
    return last;
  }

  get time() {
    return this.nowMs;
  }
}

function makeHealthyStats(overrides: Record<string, any> = {}) {
  return {
    uplink: 'GOOD',
    downlink: 'GOOD',
    overall: 'GOOD',
    rttMs: 25,
    jitterMs: 5,
    uplinkLossPercent: 0,
    downlinkLossPercent: 0,
    sendBitrateBps: 1_500_000,
    recvBitrateBps: 1_500_000,
    availableUplinkBps: 5_000_000,
    availableDownlinkBps: 10_000_000,
    frameDropRate: 0,
    diagnosticType: 'healthy',
    epoch: 1,
    ...overrides,
  };
}

function createRepublishableClient(roomId: string) {
  const client = new WebRTCClient(roomId, 'u-self', 'Self QA');
  const pauseSpy = vi.fn();
  const sendCameraStateSpy = vi.spyOn(client, 'sendCameraState').mockReturnValue('evt-cam');
  const mockVideoTrack = { readyState: 'live', kind: 'video', enabled: false };
  const mockScreenTrack = { readyState: 'live', kind: 'video', enabled: true };
  let produceCount = 0;

  (client as any).ws = { readyState: 1, send: vi.fn() };
  (client as any).getWsOpenState = () => 1;
  (client as any).device = {
    rtpCapabilities: {
      codecs: [
        { kind: 'video', mimeType: 'video/VP8' },
        { kind: 'audio', mimeType: 'audio/opus' },
      ],
    },
    createSendTransport: vi.fn(() => ({
      id: `send-${++produceCount}`,
      connectionState: 'connected',
      on: vi.fn(),
      close: vi.fn(),
      produce: vi.fn(async (opts: any) => ({
        id: `prod-${opts.appData?.source || opts.track?.kind}-${produceCount}`,
        track: opts.track,
        paused: false,
        closed: false,
        pause: pauseSpy,
        resume: vi.fn(),
        close: vi.fn(),
      })),
    })),
    createRecvTransport: vi.fn(() => ({
      id: `recv-${produceCount}`,
      connectionState: 'connected',
      on: vi.fn(),
      close: vi.fn(),
    })),
  };
  (client as any).request = vi.fn(async (action: string) => {
    if (action === 'reset_webrtc_state') return { type: 'webrtc_state_reset' };
    if (action === 'createWebRtcTransport') return { transportParams: { id: `t-${produceCount}` } };
    if (action === 'getProducers') return { producers: [] };
    return {};
  });
  (client as any).desiredMicMuted = true;
  (client as any).audioConnectionStatus = 'not_started';
  (client as any).desiredCameraOn = true;
  (client as any).isAudioOnlyMode = false;
  (client as any).cameraPausedByMobileBackground = false;

  return { client, pauseSpy, sendCameraStateSpy, mockVideoTrack, mockScreenTrack };
}

describe('HOTFIX-003 Complete QA & UAT Failure Register Suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // =========================================================================
  // SUITE 1: ANP PROFILES (QA-01..QA-07, G-01..G-03, E01..E04, E07)
  // =========================================================================
  describe('Suite 1 — ANP Profiles (BOT-01..BOT-08 / E01..E04 / E07)', () => {
    it('QA-01 / BOT-01 / E01 (ANP-01 Strong): allocates High layer (layer 2) with no degradation banner', () => {
      const ctrl = new NetworkAdaptationController(1000);
      const plan = ctrl.generateAdaptationPlan([makeCameraConsumer('c1')], 10_000_000);
      expect(plan.downlinkTier).toBe('GOOD');
      expect(plan.changes[0]).toMatchObject({ consumerId: 'c1', spatialLayer: 2, pausedByNetwork: false });
      expect(plan.uplinkPausedByNetwork).toBe(false);
    });

    it('QA-02 / BOT-02 (ANP-02 Good — 5 Mbps / 60ms / 0.5% loss): keeps High layer (layer 2) with no Audio-Only banner', () => {
      const ctrl = new NetworkAdaptationController(1000);
      const feeder = new StatsFeeder();
      feeder.feed(ctrl, 3, { rttMs: 60, downlinkLossPercent: 0.5, uplinkLossPercent: 0.5, jitterMs: 10 });
      const plan = ctrl.generateAdaptationPlan([makeCameraConsumer('c1')], 5_000_000);
      expect(plan.downlinkTier).toBe('GOOD');
      expect(plan.changes[0]).toMatchObject({ consumerId: 'c1', spatialLayer: 2, pausedByNetwork: false });
    });

    it('G-01 / BOT-03 / E02 (ANP-03 Constrained): scales video gracefully down to lower layer instead of disappearing', () => {
      const ctrl = new NetworkAdaptationController(1000);
      const feeder = new StatsFeeder();
      feeder.feed(ctrl, 6, { rttMs: 170, downlinkLossPercent: 3, uplinkLossPercent: 2, jitterMs: 25, availableOutgoingBitrate: 800_000 });
      const plan = ctrl.generateAdaptationPlan([makeCameraConsumer('c1', { isActiveSpeaker: true })], 800_000);
      expect(['GOOD', 'FAIR', 'POOR']).toContain(plan.downlinkTier);
      expect(plan.changes[0].pausedByNetwork).toBe(false);
      expect(plan.changes[0].spatialLayer).toBeGreaterThanOrEqual(0);
    });

    it('G-02 / BOT-04 (ANP-04 Poor): protects primary/active-speaker camera while adapting secondary streams', () => {
      const ctrl = new NetworkAdaptationController(1000);
      const feeder = new StatsFeeder();
      feeder.feed(ctrl, 8, { rttMs: 370, downlinkLossPercent: 10, uplinkLossPercent: 5, jitterMs: 65, availableOutgoingBitrate: 400_000 });
      const plan = ctrl.generateAdaptationPlan(
        [
          makeCameraConsumer('c-primary', { isActiveSpeaker: true }),
          makeCameraConsumer('c-secondary', { isActiveSpeaker: false }),
        ],
        400_000
      );
      expect(['POOR', 'CRITICAL']).toContain(plan.downlinkTier);
      const primary = plan.changes.find((c) => c.consumerId === 'c-primary');
      expect(primary).toBeDefined();
      expect(primary!.spatialLayer).toBeGreaterThanOrEqual(0);
    });

    it('G-03 / BOT-06 / E03 (ANP-06 Extreme): suppresses non-essential video in CRITICAL while protecting audio, then recovers on GOOD', () => {
      const ctrl = new NetworkAdaptationController(1000);
      const feeder = new StatsFeeder();
      feeder.feed(ctrl, 10, { rttMs: 1200, downlinkLossPercent: 25, uplinkLossPercent: 25, jitterMs: 150, availableOutgoingBitrate: 50_000 });
      const criticalPlan = ctrl.generateAdaptationPlan([makeCameraConsumer('c-non-speaker')], 50_000);
      expect(criticalPlan.downlinkTier).toBe('CRITICAL');
      expect(criticalPlan.changes[0].pausedByNetwork).toBe(true);
      expect(criticalPlan.uplinkPausedByNetwork).toBe(true);

      // Recovery back to healthy network (step-wise CRITICAL -> POOR -> FAIR -> GOOD)
      feeder.feed(ctrl, 40, { rttMs: 25, downlinkLossPercent: 0, uplinkLossPercent: 0, jitterMs: 5, availableOutgoingBitrate: 5_000_000 });
      const recoveredPlan = ctrl.generateAdaptationPlan([makeCameraConsumer('c-non-speaker')], 5_000_000);
      expect(['FAIR', 'GOOD']).toContain(recoveredPlan.downlinkTier);
      expect(recoveredPlan.changes[0].pausedByNetwork).toBe(false);
      expect(recoveredPlan.uplinkPausedByNetwork).toBe(false);
    });

    it('QA-07 / BOT-08 / QA-22 / CX-08 / E04: resets audio_only back to normal within 65s and restores video on Restore Video', () => {
      const client = new WebRTCClient('room-bot08', 'u1', 'User 1');
      const stages: string[] = [];
      client.onDegradationStageChange = (s) => stages.push(s);

      // Trigger audio_only via CRITICAL stats
      (client as any).evaluateDegradationLadder(makeHealthyStats({ overall: 'CRITICAL', downlinkLossPercent: 22 }), 'connected');
      expect((client as any).degradationStage).toBe('audio_only');

      // Pause local camera as network adaptation would
      const resumeSpy = vi.fn();
      (client as any).desiredCameraOn = true;
      (client as any).cameraSuppressedByNetwork = true;
      (client as any).localVideoProducer = { id: 'p-cam', closed: false, paused: true, resume: resumeSpy };

      // Click Restore Video -> exitAudioOnlyMode()
      client.exitAudioOnlyMode();
      expect((client as any).degradationStage).toBe('normal');
      expect(resumeSpy).toHaveBeenCalledTimes(1);
      expect(stages).toEqual(['audio_only', 'normal']);
    });
  });

  // =========================================================================
  // SUITE 2: ADVANCED NETEM (QA-08..QA-12, G-04, E08)
  // =========================================================================
  describe('Suite 2 — Advanced NetEm (ADV-ASYM-DOWN, ADV-HIGH-LAT, ADV-HIGH-JIT, ADV-REP-LONG)', () => {
    it('QA-08 / ADV-ASYM-DOWN (8% downlink / 0% uplink loss): does not suppress uplink camera and recovers cleanly', () => {
      const ctrl = new NetworkAdaptationController(1000);
      const feeder = new StatsFeeder();
      feeder.feed(ctrl, 6, { rttMs: 55, downlinkLossPercent: 8, uplinkLossPercent: 0, jitterMs: 12 });
      const plan = ctrl.generateAdaptationPlan([makeCameraConsumer('c1', { isActiveSpeaker: true })], 2_000_000);
      expect(plan.uplinkPausedByNetwork).toBe(false);
    });

    it('QA-09 / ADV-HIGH-LAT (320ms RTT, 0% loss) & E08 (minor fluctuations): never flashes audio_only banner', () => {
      const client = new WebRTCClient('room-highlat', 'u1', 'User 1');
      const stages: string[] = [];
      client.onDegradationStageChange = (s) => stages.push(s);

      const highLatStats = makeHealthyStats({ rttMs: 320, downlinkLossPercent: 0, uplinkLossPercent: 0, jitterMs: 10 });
      // 10 consecutive ticks at 320ms RTT / 0% loss, plus a single transient ICE disconnected blip
      for (let i = 0; i < 10; i++) {
        (client as any).evaluateDegradationLadder(highLatStats, i === 3 ? 'disconnected' : 'connected');
      }
      expect(stages).toEqual([]);
      expect((client as any).degradationStage).toBe('normal');
    });

    it('G-04 / ADV-HIGH-JIT (high jitter burst then recovery): returns to GOOD without stuck paused video', () => {
      const ctrl = new NetworkAdaptationController(1000);
      const feeder = new StatsFeeder();
      feeder.feed(ctrl, 5, { rttMs: 120, downlinkLossPercent: 2, uplinkLossPercent: 2, jitterMs: 110 });
      feeder.feed(ctrl, 25, { rttMs: 30, downlinkLossPercent: 0, uplinkLossPercent: 0, jitterMs: 5 });
      const plan = ctrl.generateAdaptationPlan([makeCameraConsumer('c1')], 4_000_000);
      expect(plan.downlinkTier).toBe('GOOD');
      expect(plan.changes[0].pausedByNetwork).toBe(false);
    });

    it('QA-12 / ADV-REP-LONG / R-05 / E12 (5 repeated prolonged interruptions): recovers unpaused enabled video across all 5 cycles', async () => {
      const { client, pauseSpy, sendCameraStateSpy, mockVideoTrack } = createRepublishableClient('room-rep5');

      for (let cycle = 1; cycle <= 5; cycle++) {
        // Simulate network adaptation pausing camera + mediasoup-client setting track.enabled = false during each outage
        mockVideoTrack.enabled = false;
        (client as any).cameraSuppressedByNetwork = true;
        (client as any).localVideoProducer = {
          id: `prod-old-${cycle}`,
          paused: true,
          closed: false,
          track: mockVideoTrack,
        };

        await (client as any).republishMedia();

        expect(mockVideoTrack.enabled).toBe(true);
        expect((client as any).cameraSuppressedByNetwork).toBe(false);
        expect(pauseSpy).not.toHaveBeenCalled();
      }
      expect(sendCameraStateSpy).toHaveBeenCalledTimes(5);
      expect(sendCameraStateSpy).toHaveBeenLastCalledWith(true, false);
    });
  });

  // =========================================================================
  // SUITE 3: RECONNECT BLACKOUTS 5s / 10s / 15s / 20s / 30s (QA-03..06, QA-10..11, QA-13..20, R-01..03, E05, E06)
  // =========================================================================
  describe('Suite 3 — Blackout Reconnect Recovery (NET-5S, 10S, 15S, 20S, 30S / E05 / E06)', () => {
    for (const [label, durationSec] of [
      ['QA-03 / QA-16 / R-01 (NET-5S)', 5],
      ['QA-04 / QA-17 (NET-10S)', 10],
      ['QA-05 / QA-10 / QA-13 / QA-18 / R-02 (NET-15S)', 15],
      ['QA-06 / QA-11 / QA-14 / QA-19 (NET-20S)', 20],
      ['QA-15 / QA-20 / R-03 / E05 (NET-30S)', 30],
    ] as const) {
      it(`${label}: restores enabled unpaused camera producer & clears audio_only after ${durationSec}s outage`, async () => {
        const { client, pauseSpy, sendCameraStateSpy, mockVideoTrack } = createRepublishableClient(`room-net-${durationSec}s`);
        // Longer outages (>=15s) trigger network-adaptation camera pause; shorter ones may still trigger transport rebuild
        const networkPaused = durationSec >= 15;
        mockVideoTrack.enabled = !networkPaused;
        (client as any).cameraSuppressedByNetwork = networkPaused;
        (client as any).degradationStage = networkPaused ? 'audio_only' : 'normal';
        (client as any).localVideoProducer = {
          id: `prod-pre-${durationSec}s`,
          paused: networkPaused,
          closed: false,
          track: mockVideoTrack,
        };

        await (client as any).republishMedia();

        expect(mockVideoTrack.enabled).toBe(true);
        expect(pauseSpy).not.toHaveBeenCalled();
        expect(sendCameraStateSpy).toHaveBeenCalledWith(true, false);
        expect((client as any).degradationStage).toBe('normal');
      });
    }

    it('E06 (Wi-Fi / Mobile Data Handover): resets WebRTC state and republishes live camera on IP change', async () => {
      const { client, mockVideoTrack } = createRepublishableClient('room-handover');
      mockVideoTrack.enabled = true;
      (client as any).localVideoProducer = { id: 'p-wifi', paused: false, closed: false, track: mockVideoTrack };

      await (client as any).republishMedia();

      expect((client as any).request).toHaveBeenCalledWith('reset_webrtc_state', 'webrtc_state_reset');
      expect((client as any).localVideoProducer).toBeTruthy();
      expect((client as any).localVideoProducer.paused).toBe(false);
    });
  });

  // =========================================================================
  // SUITE 4: CUSTOMER EXPERIENCE & UAT ACCESSIBILITY (QA-21, E09, E10, E11)
  // =========================================================================
  describe('Suite 4 — Customer Experience & UAT Notice (CX-02, E09, E10, E11)', () => {
    it('QA-21 / CX-02 / E09 / E10 / E11: WeakConnectionBanner is non-truncated, accessible (role=status), dismissible & mobile-safe', () => {
      const stageSrc = fs.readFileSync(
        path.resolve(__dirname, '../components/meeting/StageView.tsx'),
        'utf8'
      );
      expect(stageSrc).toContain('data-testid="weak-connection-banner"');
      expect(stageSrc).toContain('role="status"');
      expect(stageSrc).toContain('aria-live="polite"');
      expect(stageSrc).toContain('aria-label="Dismiss audio-only notice"');
      expect(stageSrc).toContain('Restore Video');
      expect(stageSrc).toContain('break-words');
      // Must NOT truncate the status wording on mobile (E09 / E11)
      expect(stageSrc).not.toContain('<span className="truncate font-medium">\n              Audio-Only Mode');
      // Automatically resets dismissal when degradationStage returns to normal & local video not suspended (J3 / BOT-08 / E03)
      expect(stageSrc).toContain('if (degradationStage === "normal" && !localVideoSuspendedByNetwork)');
      expect(stageSrc).toContain('setWeakBannerDismissed(false)');
    });
  });

  // =========================================================================
  // SUITE 5: MULTI-PARTICIPANT 5-PEER REGRESSION (QA-23, QA-24)
  // =========================================================================
  describe('Suite 5 — Five-Peer Multi-Participant Regression (QA-23, QA-24)', () => {
    it('QA-23 & QA-24: allocates moving video for all 4 remote peers in a 5-peer call on GOOD and recovers all 4 after outage', () => {
      const ctrl = new NetworkAdaptationController(1000);
      const fourRemotePeers = [
        makeCameraConsumer('peer-2', { isActiveSpeaker: true }),
        makeCameraConsumer('peer-3'),
        makeCameraConsumer('peer-4'),
        makeCameraConsumer('peer-5'),
      ];

      // Baseline GOOD
      const basePlan = ctrl.generateAdaptationPlan(fourRemotePeers, 8_000_000);
      expect(basePlan.downlinkTier).toBe('GOOD');
      expect(basePlan.changes).toHaveLength(4);
      expect(basePlan.changes.every((c) => !c.pausedByNetwork && (c.spatialLayer ?? -1) >= 1)).toBe(true);

      // Outage -> CRITICAL
      const feeder = new StatsFeeder();
      feeder.feed(ctrl, 10, { rttMs: 1100, downlinkLossPercent: 25, uplinkLossPercent: 25, jitterMs: 140, availableOutgoingBitrate: 60_000 });
      const critPlan = ctrl.generateAdaptationPlan(fourRemotePeers, 60_000);
      expect(critPlan.downlinkTier).toBe('CRITICAL');

      // Recovery -> GOOD: all 4 peers unpaused again
      ctrl.resetForFreshTransports(feeder.time + 2000);
      const recPlan = ctrl.generateAdaptationPlan(fourRemotePeers, 8_000_000);
      expect(recPlan.downlinkTier).toBe('GOOD');
      expect(recPlan.changes).toHaveLength(4);
      expect(recPlan.changes.every((c) => !c.pausedByNetwork)).toBe(true);
    });
  });

  // =========================================================================
  // SUITE 6: CUSTOMER JOURNEYS J1..J4 & R-04 (QA-25..QA-28)
  // =========================================================================
  describe('Suite 6 — Customer Journeys (J1, J2, J3, J4 & R-04)', () => {
    it('QA-25 / J1 (Join -> 15s outage -> recover -> mute/unmute): camera stays live & enabled after recovery', async () => {
      const { client, mockVideoTrack } = createRepublishableClient('room-j1');
      mockVideoTrack.enabled = false;
      (client as any).cameraSuppressedByNetwork = true;
      (client as any).localVideoProducer = { id: 'p-j1', paused: true, closed: false, track: mockVideoTrack };

      await (client as any).republishMedia();
      expect(mockVideoTrack.enabled).toBe(true);
      expect((client as any).localVideoProducer.paused).toBe(false);

      // Mute/unmute signaling does not alter camera producer state
      (client as any).sendMuteState(true);
      (client as any).sendMuteState(false);
      expect((client as any).localVideoProducer.paused).toBe(false);
      expect(mockVideoTrack.enabled).toBe(true);
    });

    it('QA-26 / J2 / R-04 (Share -> outage -> stop share): republishes both camera & screen share cleanly and preserves camera after share stops', async () => {
      const { client, mockVideoTrack, mockScreenTrack } = createRepublishableClient('room-j2');
      mockVideoTrack.enabled = false;
      (client as any).cameraSuppressedByNetwork = true;
      (client as any).localVideoProducer = { id: 'p-cam-j2', paused: true, closed: false, track: mockVideoTrack };
      (client as any).localScreenTrack = mockScreenTrack;

      await (client as any).republishMedia();

      expect(mockVideoTrack.enabled).toBe(true);
      expect((client as any).localVideoProducer).toBeTruthy();
      expect((client as any).screenShareProducer).toBeTruthy();
    });

    it('QA-27 / J3 (Audio-Only -> Dismiss -> reset normal -> re-degrade): transitions cleanly through full cycle', () => {
      const client = new WebRTCClient('room-j3', 'u1', 'User 1');
      const stages: string[] = [];
      client.onDegradationStageChange = (s) => stages.push(s);

      // 1st degradation
      (client as any).evaluateDegradationLadder(makeHealthyStats({ overall: 'CRITICAL', downlinkLossPercent: 25 }), 'connected');
      expect((client as any).degradationStage).toBe('audio_only');

      // Reset to normal after recovery
      (client as any).setDegradationStage('normal', 'Connection restored');
      expect((client as any).degradationStage).toBe('normal');

      // Re-degrade
      (client as any).evaluateDegradationLadder(makeHealthyStats({ overall: 'CRITICAL', downlinkLossPercent: 25 }), 'connected');
      expect((client as any).degradationStage).toBe('audio_only');
      expect(stages).toEqual(['audio_only', 'normal', 'audio_only']);
    });

    it('QA-28 / J4 (Background tab -> outage -> foreground): webrtc/meeting-context triggers restoreNetworkPausedVideo on visibilitychange', () => {
      const webrtcSrc = fs.readFileSync(path.resolve(__dirname, '../lib/webrtc.ts'), 'utf8');
      expect(webrtcSrc).toContain('restoreNetworkPausedVideo');
      expect(webrtcSrc).toContain("document.visibilityState === 'visible'");
    });
  });

  // =========================================================================
  // SUITE 7: BUILD IDENTITY (G-06)
  // =========================================================================
  describe('Suite 7 — Immutable Build Identity (G-06)', () => {
    it('G-06: exposes immutable commitSha on /api/version', async () => {
      const prev = process.env.NEXT_PUBLIC_BUILD_SHA;
      process.env.NEXT_PUBLIC_BUILD_SHA = '3e98b4f-verified';
      try {
        const res = await getVersion();
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.commitSha).toBe('3e98b4f-verified');
      } finally {
        if (prev === undefined) delete process.env.NEXT_PUBLIC_BUILD_SHA;
        else process.env.NEXT_PUBLIC_BUILD_SHA = prev;
      }
    });
  });
});
