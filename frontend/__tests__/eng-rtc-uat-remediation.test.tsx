/**
 * HF003.5 CTO UAT Remediation & ENG-RTC Regression Pack (Suites A–I)
 *
 * Covers E03 (no unexplained black screen / missing notice), E07 (asymmetric upload/download
 * directional notices & adaptation), E09 (differentiated screen-share vs camera Audio-Only
 * notice & truthful status), and ENG-RTC-016..021 / ENG-RTC-055..068.
 */
import { describe, it, expect } from 'vitest';
import { reconcileMeetingMediaState, type MeetingMediaReconcileInput } from '../lib/meeting-media-state';

function makeBaseInput(overrides: Partial<MeetingMediaReconcileInput> = {}): MeetingMediaReconcileInput {
  return {
    degradationStage: 'normal',
    manualAudioOnlyMode: false,
    localCameraOn: true,
    localCameraHasTrack: true,
    localVideoSuspendedByNetwork: false,
    hasRemoteCameraParticipants: true,
    hasUnconfirmedRemoteVideo: false,
    screenShareActive: false,
    bannerDismissed: false,
    ...overrides,
  };
}

describe('HF003.5 CTO UAT Remediation — Reconciled MeetingMediaState (E03, E07, E09)', () => {
  it('ENG-RTC-001 / ENG-RTC-016 (Healthy Normal): hides adaptation notice when incoming & outgoing video are active', () => {
    const state = reconcileMeetingMediaState(makeBaseInput());
    expect(state.networkCondition).toBe('normal');
    expect(state.incomingVideo).toBe('active');
    expect(state.outgoingVideo).toBe('active');
    expect(state.shouldShowNotice).toBe(false);
    expect(state.noticeText).toBeNull();
  });

  it('ENG-RTC-017 (E09 — Screen Share active during Audio-Only Mode): differentiates camera suspension from active screen sharing', () => {
    const state = reconcileMeetingMediaState(
      makeBaseInput({
        degradationStage: 'audio_only',
        screenShareActive: true,
      })
    );
    expect(state.screenShareActive).toBe(true);
    expect(state.shouldShowNotice).toBe(true);
    expect(state.noticeText).toBe('Camera video paused. Screen sharing continues.');
  });

  it('ENG-RTC-018 (E07 Download-Only): reports incoming video paused while local camera remains active', () => {
    const state = reconcileMeetingMediaState(
      makeBaseInput({
        degradationStage: 'audio_only',
        localCameraOn: true,
        localCameraHasTrack: true,
        localVideoSuspendedByNetwork: false,
        hasRemoteCameraParticipants: true,
      })
    );
    expect(state.incomingVideo).toBe('suspended');
    expect(state.outgoingVideo).toBe('active');
    expect(state.shouldShowNotice).toBe(true);
    expect(state.noticeText).toBe("We've paused incoming video to keep your audio clear.");
  });

  it('ENG-RTC-019 / E03 (Upload-Only / Local Camera Paused by Network): displays outgoing camera notice even if degradationStage is normal/cooldown', () => {
    const state = reconcileMeetingMediaState(
      makeBaseInput({
        degradationStage: 'normal',
        localCameraOn: false,
        localVideoSuspendedByNetwork: true,
        hasRemoteCameraParticipants: true,
      })
    );
    expect(state.outgoingVideo).toBe('suspended');
    expect(state.incomingVideo).toBe('active');
    expect(state.suspensionReason).toBe('network');
    expect(state.shouldShowNotice).toBe(true);
    expect(state.noticeText).toBe("We've paused your camera video to protect your audio.");
  });

  it('ENG-RTC-020 (E03 / E09 Both Directions Suspended): displays full Audio-Only camera notice', () => {
    const state = reconcileMeetingMediaState(
      makeBaseInput({
        degradationStage: 'audio_only',
        localCameraOn: false,
        localVideoSuspendedByNetwork: true,
        hasRemoteCameraParticipants: true,
      })
    );
    expect(state.incomingVideo).toBe('suspended');
    expect(state.outgoingVideo).toBe('suspended');
    expect(state.shouldShowNotice).toBe(true);
    expect(state.noticeText).toBe('Audio-Only Mode — Camera video paused to keep your audio clear.');
  });

  it('ENG-RTC-021 (Manually disabled camera): marks outgoingVideo as user_disabled without triggering false network notice', () => {
    const state = reconcileMeetingMediaState(
      makeBaseInput({
        degradationStage: 'normal',
        localCameraOn: false,
        localCameraHasTrack: false,
        localVideoSuspendedByNetwork: false,
      })
    );
    expect(state.outgoingVideo).toBe('user_disabled');
    expect(state.shouldShowNotice).toBe(false);
    expect(state.noticeText).toBeNull();
  });

  it('ENG-RTC-057 / ENG-RTC-058 (Dismiss action): hides notice when dismissed without altering underlying media suspension state', () => {
    const state = reconcileMeetingMediaState(
      makeBaseInput({
        degradationStage: 'audio_only',
        bannerDismissed: true,
      })
    );
    expect(state.incomingVideo).toBe('suspended');
    expect(state.shouldShowNotice).toBe(false);
    expect(state.noticeText).toBeNull();
  });

  it('ENG-RTC-006 / CX-02 (Recovering remote video): flags recoveryInProgress when normal stage has unconfirmed remote video', () => {
    const state = reconcileMeetingMediaState(
      makeBaseInput({
        degradationStage: 'normal',
        hasUnconfirmedRemoteVideo: true,
      })
    );
    expect(state.incomingVideo).toBe('recovering');
    expect(state.recoveryInProgress).toBe(true);
    expect(state.shouldShowNotice).toBe(false);
  });

  it('ENG-RTC-NET-15S (Uplink CRITICAL vs republishMedia race): prevents networkMonitor from pausing freshly republished camera producer mid-republish', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const webrtcSrc = fs.readFileSync(path.resolve(__dirname, '../lib/webrtc.ts'), 'utf8');

    // 1. networkMonitor local webcam uplink pause must be gated by !this.isRepublishing
    expect(webrtcSrc).toContain(
      'if (!this.isRepublishing && this.localVideoProducer && !this.localVideoProducer.closed)'
    );

    // 2. republishMedia must reset adaptationController at the start AND after recovery
    const resetMatches = webrtcSrc.match(/this\.adaptationController\?\.resetForFreshTransports\?\.\(performance\.now\(\)\);/g) || [];
    expect(resetMatches.length).toBeGreaterThanOrEqual(2);

    // 3. After resetting cameraSuppressedByNetwork = false, any orphaned paused video producer must be resumed when user wants camera ON
    expect(webrtcSrc).toMatch(/this\.localVideoProducer\.paused\s*&&\s*!isVideoPaused\s*&&\s*this\.desiredCameraOn/);
  });

  it('Manual Staging Fix #2: suppresses false Restore Video notice during screen share when sharer camera is OFF and no camera is network-suspended', () => {
    // Viewer has camera OFF, remote screen sharer has camera OFF -> zero camera video to restore
    const bothCamsOff = reconcileMeetingMediaState(
      makeBaseInput({
        degradationStage: 'audio_only',
        localCameraOn: false,
        localCameraHasTrack: false,
        localVideoSuspendedByNetwork: false,
        hasRemoteCameraParticipants: false,
        screenShareActive: true,
      })
    );
    expect(bothCamsOff.shouldShowNotice).toBe(false);
    expect(bothCamsOff.noticeText).toBeNull();
    expect(bothCamsOff.incomingVideo).toBe('active');

    // Viewer has own camera ON (not network-suspended), remote screen sharer has camera OFF -> still zero paused camera video
    const viewerCamOnOnly = reconcileMeetingMediaState(
      makeBaseInput({
        degradationStage: 'audio_only',
        localCameraOn: true,
        localCameraHasTrack: true,
        localVideoSuspendedByNetwork: false,
        hasRemoteCameraParticipants: false,
        screenShareActive: true,
      })
    );
    expect(viewerCamOnOnly.shouldShowNotice).toBe(false);
    expect(viewerCamOnOnly.noticeText).toBeNull();
  });

  it('Case 2 (HF002-02 & HF002-14): recovers degradationStage from audio_only to normal in ~4s across 5 repeated 2-3s receiver drops even with high post-drop RTT/jitter spikes', async () => {
    const { NetworkAdaptationController } = await import('../lib/network-adaptation-controller');
    const { WebRTCClient } = await import('../lib/webrtc');
    const ctrl = new NetworkAdaptationController(0);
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
    client.resumePausedAudioConsumers = () => {};
    let restoreCalls = 0;
    client.restoreNetworkPausedVideo = () => {
      restoreCalls += 1;
    };
    client.ws = { readyState: 1, send: () => {} };

    let nowMs = 4000;
    let recv = 100;
    let sent = 100;
    let inLost = 0;

    // Healthy baseline
    const baseStats = ctrl.processStatsSnapshot({
      nowMs,
      rttMs: 25,
      jitterMs: 3,
      totalBytesSent: sent * 1000,
      totalBytesRecv: recv * 1000,
      totalPacketsSent: sent,
      totalPacketsRecv: recv,
      inboundPacketsLost: inLost,
      outboundPacketsLost: 0,
      framesEncoded: 30,
      framesDropped: 0,
      iceState: 'connected',
    });
    client.evaluateDegradationLadder(baseStats, 'connected');
    expect(client.degradationStage).toBe('normal');

    // Run 5 consecutive repeated short-drop cycles (HF002-14)
    for (let cycle = 1; cycle <= 5; cycle++) {
      // Single post-blackout catch-up tick with high RTT/jitter spike (>=450ms RTT, >=70ms jitter)
      nowMs += 2000;
      recv += 30;
      inLost += 90;
      sent += 100;
      const dropTick = ctrl.processStatsSnapshot({
        nowMs,
        rttMs: 520,
        jitterMs: 95,
        totalBytesSent: sent * 1000,
        totalBytesRecv: recv * 1000,
        totalPacketsSent: sent,
        totalPacketsRecv: recv,
        inboundPacketsLost: inLost,
        outboundPacketsLost: 0,
        framesEncoded: 30 * cycle,
        framesDropped: 0,
        iceState: 'connected',
      });
      client.evaluateDegradationLadder(dropTick, 'connected');
      expect(client.degradationStage).toBe('audio_only');

      // 2 clean ticks (~4s) MUST immediately trigger transient_blackout_recover -> degradationStage='normal'
      for (let clean = 0; clean < 2; clean++) {
        nowMs += 2000;
        recv += 120;
        sent += 120;
        const cleanStats = ctrl.processStatsSnapshot({
          nowMs,
          rttMs: 25,
          jitterMs: 3,
          totalBytesSent: sent * 1000,
          totalBytesRecv: recv * 1000,
          totalPacketsSent: sent,
          totalPacketsRecv: recv,
          inboundPacketsLost: inLost,
          outboundPacketsLost: 0,
          framesEncoded: 30 * cycle + (clean + 1) * 30,
          framesDropped: 0,
          iceState: 'connected',
        });
        client.evaluateDegradationLadder(cleanStats, 'connected');
      }
      expect(ctrl.getCurrentQuality().downlink).toBe('POOR');
      expect(client.degradationStage).toBe('normal');
      expect(restoreCalls).toBe(cycle);
    }
  });

  it('Manual Staging Fix #1: publishes raw hardware camera track directly when virtual background is none so background/occluded Chrome during screen share never stalls on canvas/JS', async () => {
    const { WebRTCClient } = await import('../lib/webrtc');
    const rawTrack = {
      id: 'raw-hw-cam-track',
      kind: 'video',
      readyState: 'live',
      enabled: true,
      getSettings: () => ({ width: 1280, height: 720 }),
    } as unknown as MediaStreamTrack;

    const producedTracks: MediaStreamTrack[] = [];
    const replacedTracks: MediaStreamTrack[] = [];
    const client = Object.create(WebRTCClient.prototype) as any;
    client.isRecorderMode = false;
    client.isVirtualBackgroundEnabled = true;
    client.videoProcessor = null;
    client.isLowBandwidth = false;
    client.isHDVideo = true;
    client.selectedVideoInputId = undefined;
    client.acquireCameraStream = async () => ({
      getVideoTracks: () => [rawTrack],
      getAudioTracks: () => [],
      getTracks: () => [rawTrack],
    });
    client.attachMobileCameraTrackListeners = () => {};
    client.emitTelemetry = () => {};
    client.device = {
      rtpCapabilities: { codecs: [{ kind: 'video', mimeType: 'video/VP8' }] },
    };
    client.sendTransport = {
      produce: async ({ track }: { track: MediaStreamTrack }) => {
        producedTracks.push(track);
        return {
          id: 'prod-hw-cam',
          track,
          closed: false,
          paused: false,
          on: () => {},
          replaceTrack: async ({ track: next }: { track: MediaStreamTrack }) => {
            replacedTracks.push(next);
          },
        };
      },
    };
    client.ws = { readyState: 1, send: () => {} };

    const returned = await client.enableCamera();
    expect(returned).toBe(rawTrack);
    expect(producedTracks[0]).toBe(rawTrack);
    expect(client.videoProcessor).toBeNull();

    // Resetting virtual background to 'none' keeps raw hardware track attached
    const afterNone = await client.setVirtualBackground('none');
    expect(afterNone).toBe(rawTrack);
    expect(replacedTracks[replacedTracks.length - 1]).toBe(rawTrack);
  });

  it('Manual Staging WAN Fix (Chromium 159 SSRC + 229ms WAN RTT): ignores screen-share burst loss & BWE probator loss when audio and RTT inflation are healthy', async () => {
    const { vi } = await import('vitest');
    const { NetworkAdaptationController } = await import('../lib/network-adaptation-controller');
    const { WebRTCClient } = await import('../lib/webrtc');

    vi.useFakeTimers();
    try {
      let fakeNow = 0;
      const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);

      const client = Object.create(WebRTCClient.prototype) as any;
      client.networkConfig = { networkDetectionEnabled: true };
      client.adaptationController = new NetworkAdaptationController(0);
      client.degradationStage = 'normal';
      client.isAudioOnlyMode = false;
      client.manualTranscriptSurvivalMode = false;
      client.manualDegradationCooldownUntil = 0;
      client.criticalStrikeCount = 0;
      client.recoveryStrikeCount = 0;
      client.degradedSinceTimestamp = null;
      client.audioUnavailableSinceTimestamp = null;
      client.isRepublishing = false;
      client.isRecorderMode = false;
      client.desiredMicMuted = true;
      client.lastMonitorPacketsRecv = null;
      client.consumerPauseReasons = new Map();
      client.setConsumerPauseReason = () => {};
      client.resumePausedAudioConsumers = () => {};
      client.restoreNetworkPausedVideo = () => {};
      client.evaluateOutboundAudioHealth = () => {};
      client.broadcastNetworkLabelChange = () => {};
      client.metricsReporter = { recordSample: () => {} };
      client.emitTelemetry = () => {};
      const wsMessages: any[] = [];
      client.ws = {
        readyState: 1,
        send: (msg: string) => wsMessages.push(JSON.parse(msg)),
      };

      // Chromium 159 consumers: inbound-rtp stats will ONLY carry `ssrc` / `mid` (NO `trackIdentifier`!)
      client.consumers = new Map([
        [
          'cons-screen',
          {
            id: 'cons-screen',
            closed: false,
            localId: '1',
            track: { id: 'screen-track-1' },
            appData: { source: 'screen' },
            rtpParameters: {
              mid: '1',
              encodings: [{ ssrc: 88001122, rtx: { ssrc: 88001123 } }],
            },
          },
        ],
        [
          'cons-cam',
          {
            id: 'cons-cam',
            closed: false,
            localId: '2',
            track: { id: 'cam-track-2' },
            appData: { source: 'camera' },
            rtpParameters: {
              mid: '2',
              encodings: [{ ssrc: 77002233, rtx: { ssrc: 77002234 } }],
            },
          },
        ],
        [
          'cons-audio',
          {
            id: 'cons-audio',
            closed: false,
            localId: '0',
            track: { id: 'aud-track-0' },
            appData: { source: 'mic' },
            rtpParameters: {
              mid: '0',
              encodings: [{ ssrc: 66003344 }],
            },
          },
        ],
      ]);
      client.consumerMetadata = new Map([
        [
          'cons-screen',
          {
            consumerId: 'cons-screen',
            producerId: 'prod-screen',
            userId: 'kays',
            kind: 'video',
            source: 'screen',
            isScreenShare: true,
            isVisibleOnScreen: true,
            maxSpatialLayers: 1,
          },
        ],
        [
          'cons-cam',
          {
            consumerId: 'cons-cam',
            producerId: 'prod-cam',
            userId: 'sender',
            kind: 'video',
            source: 'camera',
            isVisibleOnScreen: true,
            maxSpatialLayers: 3,
          },
        ],
        [
          'cons-audio',
          {
            consumerId: 'cons-audio',
            producerId: 'prod-aud',
            userId: 'sender',
            kind: 'audio',
            source: 'mic',
          },
        ],
      ]);

      let currentRecvStats: any[] = [];
      client.sendTransport = null;
      client.recvTransport = {
        connectionState: 'connected',
        getStats: async () => currentRecvStats,
      };

      client.startNetworkMonitor();

      // Tick 1 (t = 4000ms): initial active baseline on 229ms Nigeria -> London WAN link (no trackIdentifier!)
      fakeNow = 4000;
      currentRecvStats = [
        { type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: 0.229 },
        { id: 'in-aud', type: 'inbound-rtp', kind: 'audio', ssrc: 66003344, mid: '0', packetsReceived: 76, packetsLost: 0, bytesReceived: 9000, jitter: 0.008 },
        { id: 'in-cam', type: 'inbound-rtp', kind: 'video', ssrc: 77002233, mid: '2', packetsReceived: 30, packetsLost: 0, bytesReceived: 32000, jitter: 0.014 },
        { id: 'in-scr', type: 'inbound-rtp', kind: 'video', ssrc: 88001122, mid: '1', packetsReceived: 40, packetsLost: 0, bytesReceived: 48000, jitter: 0.045 },
        { id: 'in-prob', type: 'inbound-rtp', kind: 'video', ssrc: 1234, mid: 'probator', packetsReceived: 25, packetsLost: 0, bytesReceived: 25000, jitter: 0.12 },
      ];
      await vi.advanceTimersByTimeAsync(2000);

      // Tick 2 (t = 6000ms): window-switch 1366x768 screen-share keyframe burst over 265ms (>250ms!) WAN RTT:
      // 50 screen packets tail-dropped + 336ms screen jitter + 12 BWE probator packets lost + 3/76 (3.9%) minor audio tail-drop & 0/28 camera loss!
      fakeNow = 6000;
      currentRecvStats = [
        { type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: 0.265 },
        { id: 'in-aud', type: 'inbound-rtp', kind: 'audio', ssrc: 66003344, mid: '0', packetsReceived: 152, packetsLost: 3, bytesReceived: 18000, jitter: 0.009 },
        { id: 'in-cam', type: 'inbound-rtp', kind: 'video', ssrc: 77002233, mid: '2', packetsReceived: 58, packetsLost: 0, bytesReceived: 64000, jitter: 0.016 },
        { id: 'in-scr', type: 'inbound-rtp', kind: 'video', ssrc: 88001122, mid: '1', packetsReceived: 148, packetsLost: 50, bytesReceived: 192000, jitter: 0.336 },
        { id: 'in-prob', type: 'inbound-rtp', kind: 'video', ssrc: 1234, mid: 'probator', packetsReceived: 50, packetsLost: 12, bytesReceived: 50000, jitter: 0.25 },
      ];
      await vi.advanceTimersByTimeAsync(2000);

      expect(client.adaptationController.getEpoch()).toBe(2);
      expect(['GOOD', 'FAIR']).toContain(client.adaptationController.getCurrentQuality().downlink);
      expect(client.degradationStage).toBe('normal');
      const pausedCamChange = wsMessages
        .flatMap((m) => m.changes ?? [])
        .find((c: any) => c.consumerId === 'cons-cam' && c.pausedByNetwork === true);
      expect(pausedCamChange).toBeUndefined();

      // Tick 3 (t = 8000ms): negative control — when audio & camera ALSO suffer severe 20% link loss, link degradation MUST trigger audio_only
      fakeNow = 8000;
      currentRecvStats = [
        { type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: 0.295 },
        { id: 'in-aud', type: 'inbound-rtp', kind: 'audio', ssrc: 66003344, mid: '0', packetsReceived: 212, packetsLost: 21, bytesReceived: 26000, jitter: 0.045 },
        { id: 'in-cam', type: 'inbound-rtp', kind: 'video', ssrc: 77002233, mid: '2', packetsReceived: 80, packetsLost: 10, bytesReceived: 88000, jitter: 0.055 },
        { id: 'in-scr', type: 'inbound-rtp', kind: 'video', ssrc: 88001122, mid: '1', packetsReceived: 190, packetsLost: 84, bytesReceived: 240000, jitter: 0.35 },
      ];
      await vi.advanceTimersByTimeAsync(2000);
      expect(client.adaptationController.getCurrentQuality().downlink).toBe('CRITICAL');
      expect(client.degradationStage).toBe('audio_only');

      if (client.networkInterval) clearInterval(client.networkInterval);
      perfSpy.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('Staging WAN Recovery (245ms Nigeria->London baseline RTT >= 200ms): recovers HF002-02 & HF002-14 in ~4s across 5 cycles without locking out on rawRttMs >= 200ms', async () => {
    const { NetworkAdaptationController } = await import('../lib/network-adaptation-controller');
    const { WebRTCClient } = await import('../lib/webrtc');
    const ctrl = new NetworkAdaptationController(0);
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
    client.resumePausedAudioConsumers = () => {};
    let restoreCalls = 0;
    client.restoreNetworkPausedVideo = () => {
      restoreCalls += 1;
    };
    client.ws = { readyState: 1, send: () => {} };

    let nowMs = 4000;
    let recv = 100;
    let sent = 100;
    let inLost = 0;

    // Healthy 245ms Nigeria -> DigitalOcean London WAN baseline (>= 200ms!)
    const baseStats = ctrl.processStatsSnapshot({
      nowMs,
      rttMs: 245,
      jitterMs: 8,
      totalBytesSent: sent * 1000,
      totalBytesRecv: recv * 1000,
      totalPacketsSent: sent,
      totalPacketsRecv: recv,
      inboundPacketsLost: inLost,
      outboundPacketsLost: 0,
      framesEncoded: 30,
      framesDropped: 0,
      iceState: 'connected',
    });
    client.evaluateDegradationLadder(baseStats, 'connected');
    expect(client.degradationStage).toBe('normal');

    for (let cycle = 1; cycle <= 5; cycle++) {
      nowMs += 2000;
      recv += 30;
      inLost += 90;
      sent += 100;
      const dropTick = ctrl.processStatsSnapshot({
        nowMs,
        rttMs: 720,
        jitterMs: 110,
        totalBytesSent: sent * 1000,
        totalBytesRecv: recv * 1000,
        totalPacketsSent: sent,
        totalPacketsRecv: recv,
        inboundPacketsLost: inLost,
        outboundPacketsLost: 0,
        framesEncoded: 30 * cycle,
        framesDropped: 0,
        iceState: 'connected',
      });
      client.evaluateDegradationLadder(dropTick, 'connected');
      expect(client.degradationStage).toBe('audio_only');

      // 2 clean WAN ticks at 245ms RTT (~4s) MUST recover immediately via transient_blackout_recover!
      for (let clean = 0; clean < 2; clean++) {
        nowMs += 2000;
        recv += 120;
        sent += 120;
        const cleanStats = ctrl.processStatsSnapshot({
          nowMs,
          rttMs: 245,
          jitterMs: 8,
          totalBytesSent: sent * 1000,
          totalBytesRecv: recv * 1000,
          totalPacketsSent: sent,
          totalPacketsRecv: recv,
          inboundPacketsLost: inLost,
          outboundPacketsLost: 0,
          framesEncoded: 30 * cycle + (clean + 1) * 30,
          framesDropped: 0,
          iceState: 'connected',
        });
        client.evaluateDegradationLadder(cleanStats, 'connected');
      }
      expect(ctrl.getCurrentQuality().downlink).toBe('POOR');
      expect(client.degradationStage).toBe('normal');
      expect(restoreCalls).toBe(cycle);
    }
  });

  it('HF002-02 2-Tick Boundary Straddle Fix: 3.0s mid-call stall straddling two 2.0s monitor ticks recovers in ~4s instead of locking into 26s sustained dwell', async () => {
    const { NetworkAdaptationController } = await import('../lib/network-adaptation-controller');
    const { WebRTCClient } = await import('../lib/webrtc');
    const ctrl = new NetworkAdaptationController(0);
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
    client.resumePausedAudioConsumers = () => {};
    let restoreCalls = 0;
    client.restoreNetworkPausedVideo = () => {
      restoreCalls += 1;
    };
    client.ws = { readyState: 1, send: () => {} };

    let nowMs = 4000;
    let recv = 100;
    let sent = 100;
    let inLost = 0;

    // Healthy 175ms WAN baseline
    client.evaluateDegradationLadder(
      ctrl.processStatsSnapshot({
        nowMs, rttMs: 175, jitterMs: 6, totalBytesSent: sent * 1000, totalBytesRecv: recv * 1000,
        totalPacketsSent: sent, totalPacketsRecv: recv, inboundPacketsLost: inLost, outboundPacketsLost: 0,
        framesEncoded: 30, framesDropped: 0, iceState: 'connected',
      }),
      'connected'
    );

    // 3.0s stall straddles TWO 2.0s monitor ticks (1.5s in Tick A + 1.5s in Tick B -> both see >15% loss)
    for (let straddleTick = 0; straddleTick < 2; straddleTick++) {
      nowMs += 2000;
      recv += 25;
      inLost += 75;
      sent += 100;
      const badStats = ctrl.processStatsSnapshot({
        nowMs, rttMs: 420, jitterMs: 80, totalBytesSent: sent * 1000, totalBytesRecv: recv * 1000,
        totalPacketsSent: sent, totalPacketsRecv: recv, inboundPacketsLost: inLost, outboundPacketsLost: 0,
        framesEncoded: 60 + straddleTick * 30, framesDropped: 0, iceState: 'connected',
      });
      client.evaluateDegradationLadder(badStats, 'connected');
    }
    expect(client.degradationStage).toBe('audio_only');

    // Immediately after the 3.0s stall ends, 2 clean 2.0s ticks (4.0s) MUST recover to 'normal'
    for (let clean = 0; clean < 2; clean++) {
      nowMs += 2000;
      recv += 120;
      sent += 120;
      const cleanStats = ctrl.processStatsSnapshot({
        nowMs, rttMs: 175, jitterMs: 6, totalBytesSent: sent * 1000, totalBytesRecv: recv * 1000,
        totalPacketsSent: sent, totalPacketsRecv: recv, inboundPacketsLost: inLost, outboundPacketsLost: 0,
        framesEncoded: 150 + clean * 30, framesDropped: 0, iceState: 'connected',
      });
      client.evaluateDegradationLadder(cleanStats, 'connected');
    }
    expect(ctrl.getCurrentQuality().downlink).toBe('POOR');
    expect(client.degradationStage).toBe('normal');
    expect(restoreCalls).toBe(1);
  });

  it('Staging uplink micro-burst: single 25% uplink burst + brief AOB dip does not pause local camera or force audio_only', async () => {
    const { NetworkAdaptationController } = await import('../lib/network-adaptation-controller');
    const { WebRTCClient } = await import('../lib/webrtc');
    const ctrl = new NetworkAdaptationController(0);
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
    client.resumePausedAudioConsumers = () => {};
    client.restoreNetworkPausedVideo = () => {};
    client.ws = { readyState: 1, send: () => {} };

    let nowMs = 4000;
    let sent = 0;
    let recv = 0;
    let outLost = 0;
    let frames = 0;

    // 3 clean ticks (baseline 170ms WAN RTT, 300 kbps AOB)
    for (let i = 0; i < 3; i++) {
      nowMs += 2000;
      sent += 130;
      recv += 130;
      frames += 30;
      const stats = ctrl.processStatsSnapshot({
        nowMs, rttMs: 170, jitterMs: 6,
        totalBytesSent: sent * 1000, totalBytesRecv: recv * 1000,
        totalPacketsSent: sent, totalPacketsRecv: recv,
        inboundPacketsLost: 0, outboundPacketsLost: outLost,
        framesEncoded: frames, framesDropped: 0,
        availableOutgoingBitrate: 300_000, iceState: 'connected',
      });
      client.evaluateDegradationLadder(stats, 'connected');
      expect(ctrl.getCurrentQuality().uplink).not.toBe('CRITICAL');
      expect(ctrl.generateAdaptationPlan([], 2_000_000).uplinkPausedByNetwork).toBe(false);
      expect(client.degradationStage).toBe('normal');
    }

    // 1 WAN micro-burst tick: +100 sent, +33 outbound lost (~24.8%), inbound clean, AOB dips to 90 kbps
    nowMs += 2000;
    sent += 100;
    outLost += 33;
    recv += 130;
    frames += 30;
    const burstStats = ctrl.processStatsSnapshot({
      nowMs, rttMs: 214, jitterMs: 10,
      totalBytesSent: sent * 1000, totalBytesRecv: recv * 1000,
      totalPacketsSent: sent, totalPacketsRecv: recv,
      inboundPacketsLost: 0, outboundPacketsLost: outLost,
      framesEncoded: frames, framesDropped: 0,
      availableOutgoingBitrate: 90_000, iceState: 'connected',
    });
    client.evaluateDegradationLadder(burstStats, 'connected');
    expect(ctrl.getCurrentQuality().uplink).not.toBe('CRITICAL');
    expect(ctrl.generateAdaptationPlan([], 2_000_000).uplinkPausedByNetwork).toBe(false);
    expect(client.degradationStage).toBe('normal');

    // 6 clean ticks alternating AOB 90_000 / 300_000 and RTT 150-250ms
    const rtts = [150, 185, 220, 165, 245, 175];
    for (let i = 0; i < 6; i++) {
      nowMs += 2000;
      sent += 130;
      recv += 130;
      frames += 30;
      const stats = ctrl.processStatsSnapshot({
        nowMs, rttMs: rtts[i], jitterMs: 6,
        totalBytesSent: sent * 1000, totalBytesRecv: recv * 1000,
        totalPacketsSent: sent, totalPacketsRecv: recv,
        inboundPacketsLost: 0, outboundPacketsLost: outLost,
        framesEncoded: frames, framesDropped: 0,
        availableOutgoingBitrate: i % 2 === 0 ? 90_000 : 300_000, iceState: 'connected',
      });
      client.evaluateDegradationLadder(stats, 'connected');
      expect(ctrl.getCurrentQuality().uplink).not.toBe('CRITICAL');
      expect(ctrl.generateAdaptationPlan([], 2_000_000).uplinkPausedByNetwork).toBe(false);
      expect(client.degradationStage).toBe('normal');
    }
  });

  it('Sustained uplink loss (3 x 25% ticks) still reaches CRITICAL and pauses camera', async () => {
    const { NetworkAdaptationController } = await import('../lib/network-adaptation-controller');
    const ctrl = new NetworkAdaptationController(0);

    let nowMs = 4000;
    let sent = 0;
    let recv = 0;
    let outLost = 0;
    let frames = 0;

    // 3 clean ticks
    for (let i = 0; i < 3; i++) {
      nowMs += 2000;
      sent += 130;
      recv += 130;
      frames += 30;
      ctrl.processStatsSnapshot({
        nowMs, rttMs: 170, jitterMs: 6,
        totalBytesSent: sent * 1000, totalBytesRecv: recv * 1000,
        totalPacketsSent: sent, totalPacketsRecv: recv,
        inboundPacketsLost: 0, outboundPacketsLost: outLost,
        framesEncoded: frames, framesDropped: 0,
        availableOutgoingBitrate: 300_000, iceState: 'connected',
      });
    }

    // 3 consecutive ticks of +100 sent / +33 outbound lost (~24.8%), AOB 80 kbps
    for (let i = 0; i < 3; i++) {
      nowMs += 2000;
      sent += 100;
      outLost += 33;
      recv += 130;
      frames += 30;
      ctrl.processStatsSnapshot({
        nowMs, rttMs: 260, jitterMs: 20,
        totalBytesSent: sent * 1000, totalBytesRecv: recv * 1000,
        totalPacketsSent: sent, totalPacketsRecv: recv,
        inboundPacketsLost: 0, outboundPacketsLost: outLost,
        framesEncoded: frames, framesDropped: 0,
        availableOutgoingBitrate: 80_000, iceState: 'connected',
      });
    }

    expect(ctrl.getCurrentQuality().uplink).toBe('CRITICAL');
    expect(ctrl.generateAdaptationPlan([], 2_000_000).uplinkPausedByNetwork).toBe(true);
  });
});
