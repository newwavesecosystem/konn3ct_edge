/**
 * NETWORK-RESILIENCE-003: Adaptive Network & Media Controller
 * 
 * Provides directional network health classification (Uplink vs Downlink),
 * delta-based EWMA smoothing, bandwidth budgeting, adaptation epoch fencing,
 * and differential Consumer layer & priority management.
 */

import { evaluateDevicePressure, type CpuPressureLevel } from './device-pressure-monitor';

export type QualityTier = 'GOOD' | 'FAIR' | 'POOR' | 'CRITICAL';

export type DiagnosticType = 
  | 'healthy' 
  | 'local_uplink' 
  | 'local_downlink' 
  | 'device' 
  | 'server_recovery';

export interface DirectionalNetworkStats {
  uplink: QualityTier;
  downlink: QualityTier;
  overall: QualityTier;
  rttMs: number;
  jitterMs: number;
  uplinkLossPercent: number;
  downlinkLossPercent: number;
  sendBitrateBps: number;
  recvBitrateBps: number;
  availableUplinkBps: number;
  availableDownlinkBps: number;
  frameDropRate: number;
  diagnosticType: DiagnosticType;
  cpuPressure?: CpuPressureLevel;
  lastTransitionReason?: string | null;
  sessionCorrelationId?: string | null;
  epoch: number;
}

export interface ConsumerMetadata {
  consumerId: string;
  producerId: string;
  participantId?: string;
  userId: string;
  kind: 'audio' | 'video';
  source: 'camera' | 'screen' | 'mic' | 'screen-audio';
  isScreenShare?: boolean;
  isActiveSpeaker?: boolean;
  isPinned?: boolean;
  isVisibleOnScreen?: boolean;
  maxSpatialLayers?: number; // 1 for single-layer screen/webcam, 3 for simulcast VP8/H264
}

export interface ConsumerAdaptationChange {
  consumerId: string;
  spatialLayer?: number;
  temporalLayer?: number;
  priority?: number; // 1 (lowest) to 255 (highest)
  pausedByNetwork?: boolean;
}

export interface AdaptationPlan {
  adaptationEpoch: number;
  downlinkTier: QualityTier;
  uplinkTier: QualityTier;
  uplinkMaxSpatialLayer: number; // 0 (180p), 1 (360p), 2 (720p/1080p)
  uplinkPausedByNetwork: boolean;
  reason?: string | null;
  sessionCorrelationId?: string | null;
  changes: ConsumerAdaptationChange[];
}

export class NetworkAdaptationController {
  private joinedAt: number;
  private epoch: number = 0;
  
  // Directional State
  private uplinkTier: QualityTier = 'GOOD';
  private downlinkTier: QualityTier = 'GOOD';
  private overallTier: QualityTier = 'GOOD';
  
  // Hysteresis Streaks & Dwell
  private uplinkDegradeStreak: number = 0;
  private uplinkRecoverStreak: number = 0;
  private downlinkDegradeStreak: number = 0;
  private downlinkRecoverStreak: number = 0;
  private downlinkCriticalTargetStreak: number = 0;
  private uplinkCriticalTargetStreak: number = 0;
  private downlinkSustainedLossCriticalTicks: number = 0;
  private uplinkSustainedLossCriticalTicks: number = 0;
  private downlinkCleanRecoveryTicks: number = 0;
  private uplinkCleanRecoveryTicks: number = 0;
  private lastDownlinkTransitionTime: number = 0;
  private lastUplinkTransitionTime: number = 0;
  private readonly DOWNGRADE_DWELL_MS = 3000; // Fast downgrade protection (3s; bypassed on critical spike)
  private readonly UPGRADE_DWELL_MS = 18000;  // STD-RTC v1.2: 15-30s upgrade dwell to prevent quality oscillation
  private lastTransitionReason: string | null = null;
  private lastCpuPressure: CpuPressureLevel = 'nominal';
  private sessionCorrelationId: string | null = null;

  // EWMA Smoothed Values & Baseline RTT (Google Meet / Zoom RTT-inflation model)
  private smoothedRtt: number = 50;
  private baselineRttMs: number | null = null;
  private smoothedJitter: number = 5;
  private smoothedUplinkLoss: number = 0;
  private smoothedDownlinkLoss: number = 0;
  private readonly EWMA_ALPHA = 0.35;

  // Previous Raw Counters for Delta Calculation
  private lastBytesSent: number = 0;
  private lastBytesRecv: number = 0;
  private lastPacketsSent: number = 0;
  private lastPacketsRecv: number = 0;
  private lastInboundPacketsLost: number = 0;
  private lastOutboundPacketsLost: number = 0;
  private lastFramesEncoded: number = 0;
  private lastFramesDropped: number = 0;
  private lastSampleTime: number = 0;
  private postReconnectGraceUntilMs: number = 0;

  // Applied Consumer State for Differential Dispatch
  private appliedConsumerState = new Map<string, {
    spatialLayer?: number;
    temporalLayer?: number;
    priority?: number;
    pausedByNetwork?: boolean;
  }>();

  constructor(joinedAtMs: number = Date.now()) {
    this.joinedAt = joinedAtMs;
    this.lastSampleTime = joinedAtMs;
  }

  public getJoinedAt(): number {
    return this.joinedAt;
  }

  public getEpoch(): number {
    return this.epoch;
  }

  public getBaselineRttMs(): number | null {
    return this.baselineRttMs;
  }

  public getCurrentQuality(): DirectionalNetworkStats {
    return {
      uplink: this.uplinkTier,
      downlink: this.downlinkTier,
      overall: this.overallTier,
      rttMs: Math.round(this.smoothedRtt),
      jitterMs: Math.round(this.smoothedJitter),
      uplinkLossPercent: parseFloat(this.smoothedUplinkLoss.toFixed(1)),
      downlinkLossPercent: parseFloat(this.smoothedDownlinkLoss.toFixed(1)),
      sendBitrateBps: 0,
      recvBitrateBps: 0,
      availableUplinkBps: 0,
      availableDownlinkBps: 0,
      frameDropRate: 0,
      diagnosticType: this.determineDiagnosticType(),
      epoch: this.epoch
    };
  }

  /**
   * Process raw WebRTC stats delta and update directional quality tiers.
   */
  public processStatsSnapshot(rawStats: {
    nowMs: number;
    rttMs: number;
    jitterMs: number;
    totalBytesSent: number;
    totalBytesRecv: number;
    totalPacketsSent: number;
    totalPacketsRecv: number;
    inboundPacketsLost: number;
    outboundPacketsLost: number;
    framesEncoded: number;
    framesDropped: number;
    availableOutgoingBitrate?: number | null;
    iceState?: string;
    isRepublishing?: boolean;
    computePressureState?: 'nominal' | 'fair' | 'serious' | 'critical' | null;
    qualityLimitationReason?: string | null;
    avgEncodeTimeMs?: number | null;
    eventLoopLagMs?: number | null;
    sessionCorrelationId?: string | null;
  }): DirectionalNetworkStats {
    if (rawStats.sessionCorrelationId) {
      this.sessionCorrelationId = rawStats.sessionCorrelationId;
    }
    const elapsedSinceJoin = rawStats.nowMs - this.joinedAt;
    const dt = Math.max(0.5, (rawStats.nowMs - this.lastSampleTime) / 1000);
    this.lastSampleTime = rawStats.nowMs;

    // 1. Stage 1: Warm-up period (0 to 3 seconds) or post-reconnect RTCP catch-up grace window
    // No adaptation state changes while ICE/DTLS handshakes stabilize or stale blackout RTCP drains
    if (elapsedSinceJoin < 3000 || rawStats.nowMs < this.postReconnectGraceUntilMs) {
      this.lastBytesSent = rawStats.totalBytesSent;
      this.lastBytesRecv = rawStats.totalBytesRecv;
      this.lastPacketsSent = rawStats.totalPacketsSent;
      this.lastPacketsRecv = rawStats.totalPacketsRecv;
      this.lastInboundPacketsLost = rawStats.inboundPacketsLost;
      this.lastOutboundPacketsLost = rawStats.outboundPacketsLost;
      this.lastFramesEncoded = rawStats.framesEncoded;
      this.lastFramesDropped = rawStats.framesDropped;
      
      return this.getCurrentQuality();
    }

    // 2. Compute Interval Deltas
    const dBytesSent = Math.max(0, rawStats.totalBytesSent - this.lastBytesSent);
    const dBytesRecv = Math.max(0, rawStats.totalBytesRecv - this.lastBytesRecv);
    const dPacketsSent = Math.max(0, rawStats.totalPacketsSent - this.lastPacketsSent);
    const dPacketsRecv = Math.max(0, rawStats.totalPacketsRecv - this.lastPacketsRecv);
    const dInboundLoss = Math.max(0, rawStats.inboundPacketsLost - this.lastInboundPacketsLost);
    const dOutboundLoss = Math.max(0, rawStats.outboundPacketsLost - this.lastOutboundPacketsLost);
    const dFramesEncoded = Math.max(0, rawStats.framesEncoded - this.lastFramesEncoded);
    const dFramesDropped = Math.max(0, rawStats.framesDropped - this.lastFramesDropped);

    this.lastBytesSent = rawStats.totalBytesSent;
    this.lastBytesRecv = rawStats.totalBytesRecv;
    this.lastPacketsSent = rawStats.totalPacketsSent;
    this.lastPacketsRecv = rawStats.totalPacketsRecv;
    this.lastInboundPacketsLost = rawStats.inboundPacketsLost;
    this.lastOutboundPacketsLost = rawStats.outboundPacketsLost;
    this.lastFramesEncoded = rawStats.framesEncoded;
    this.lastFramesDropped = rawStats.framesDropped;

    const sendBitrateBps = Math.round((dBytesSent * 8) / dt);
    const recvBitrateBps = Math.round((dBytesRecv * 8) / dt);

    // Enforce Google Meet / Zoom / LiveKit minimum packet sample floor (>= 20 packets in window)
    // so 1-2 late RTCP loss reports during mute / Opus DTX silence never compute 50%-100% loss.
    const MIN_PACKETS_SAMPLE_THRESHOLD = 20;
    const instantDownlinkLoss = (dPacketsRecv + dInboundLoss) >= MIN_PACKETS_SAMPLE_THRESHOLD
      ? (dInboundLoss / (dPacketsRecv + dInboundLoss)) * 100 
      : 0;

    const instantUplinkLoss = (dPacketsSent + dOutboundLoss) >= MIN_PACKETS_SAMPLE_THRESHOLD
      ? (dOutboundLoss / (dPacketsSent + dOutboundLoss)) * 100 
      : 0;

    const totalFrames = dFramesEncoded + dFramesDropped;
    const frameDropRate = totalFrames > 0 ? (dFramesDropped / totalFrames) : 0;

    // 3. Apply EWMA Smoothing (ignore frozen jitter on paused/DTX-silent tracks when packet sample is below floor)
    const hasActivePacketSample =
      (dPacketsRecv + dInboundLoss) >= MIN_PACKETS_SAMPLE_THRESHOLD ||
      (dPacketsSent + dOutboundLoss) >= MIN_PACKETS_SAMPLE_THRESHOLD;
    const effectiveJitterMs = hasActivePacketSample ? rawStats.jitterMs : Math.min(rawStats.jitterMs, 10);

    this.smoothedRtt = this.applyEwma(this.smoothedRtt, rawStats.rttMs);
    if (rawStats.rttMs > 0) {
      if (this.baselineRttMs === null) {
        this.baselineRttMs = rawStats.rttMs;
      } else if (rawStats.rttMs < this.baselineRttMs) {
        // Track new lower baseline quickly (e.g., switching from 4G to fiber)
        this.baselineRttMs = rawStats.rttMs;
      } else if (instantDownlinkLoss === 0 && instantUplinkLoss === 0) {
        // Slowly adapt baseline upward only during zero-loss windows (e.g., switching from fiber to 4G)
        this.baselineRttMs = this.baselineRttMs * 0.98 + rawStats.rttMs * 0.02;
      }
    }
    this.smoothedJitter = this.applyEwma(this.smoothedJitter, effectiveJitterMs);
    this.smoothedDownlinkLoss = this.applyEwma(this.smoothedDownlinkLoss, instantDownlinkLoss);
    this.smoothedUplinkLoss = this.applyEwma(this.smoothedUplinkLoss, instantUplinkLoss);

    // 4. Demand-Aware Directional Evaluation (Google Meet / Zoom standard):
    // Never mistake low received video bitrate (e.g. a 250 kbps 360p webcam on 100 Mbps fiber)
    // for low available network capacity when packet loss is ~0%.
    const isSendingVideo = dFramesEncoded > 0 || sendBitrateBps > 100000;
    const hasDownlinkLoss = instantDownlinkLoss > 0 || this.smoothedDownlinkLoss >= 1.0;

    const availableUplinkBps = rawStats.availableOutgoingBitrate
      ? (isSendingVideo || instantUplinkLoss > 0 || this.smoothedUplinkLoss >= 1.0
          ? rawStats.availableOutgoingBitrate
          : Math.max(rawStats.availableOutgoingBitrate, 1500000))
      : (isSendingVideo ? Math.max(sendBitrateBps, 150000) : 1500000);

    const availableDownlinkBps = hasDownlinkLoss
      ? Math.max(recvBitrateBps, 200000)
      : 2000000;

    const rttInflationMs = this.baselineRttMs !== null
      ? Math.max(0, this.smoothedRtt - this.baselineRttMs)
      : 0;

    const targetDownlinkTier = this.classifyDownlinkTier(
      this.smoothedRtt, 
      this.smoothedDownlinkLoss, 
      this.smoothedJitter,
      instantDownlinkLoss,
      rawStats.rttMs,
      availableDownlinkBps,
      rawStats.iceState, 
      rawStats.isRepublishing,
      rttInflationMs
    );
    let targetUplinkTier = this.classifyUplinkTier(
      this.smoothedRtt, 
      this.smoothedUplinkLoss, 
      availableUplinkBps,
      instantUplinkLoss,
      rawStats.iceState, 
      rawStats.isRepublishing,
      rttInflationMs
    );

    // 4b. Ingest device CPU / thermal pressure signals into uplink tier (STD-RTC v1.2 RTC12-ADP)
    const devicePressure = evaluateDevicePressure({
      computePressureState: rawStats.computePressureState,
      qualityLimitationReason: rawStats.qualityLimitationReason,
      avgEncodeTimeMs: rawStats.avgEncodeTimeMs,
      eventLoopLagMs: rawStats.eventLoopLagMs,
      frameDropRate,
    });
    this.lastCpuPressure = devicePressure.level;
    const tierSeverity: Record<QualityTier, number> = { GOOD: 0, FAIR: 1, POOR: 2, CRITICAL: 3 };
    if (devicePressure.shouldCapUplinkToLow && tierSeverity[targetUplinkTier] < tierSeverity.POOR) {
      targetUplinkTier = 'POOR';
      this.lastTransitionReason = devicePressure.reason;
    } else if (devicePressure.shouldCapUplinkToMedium && tierSeverity[targetUplinkTier] < tierSeverity.FAIR) {
      targetUplinkTier = 'FAIR';
      this.lastTransitionReason = devicePressure.reason;
    }

    // 5. Update State Machines with Asymmetric Hysteresis (fast downgrade, 18s upgrade dwell for sustained congestion, fast transient-blackout recovery)
    const isConnectedAndLive =
      rawStats.iceState !== 'disconnected' &&
      rawStats.iceState !== 'failed' &&
      !rawStats.isRepublishing;
    const hasActiveDownlinkPackets = (dPacketsRecv + dInboundLoss) >= MIN_PACKETS_SAMPLE_THRESHOLD;
    const hasActiveUplinkPackets = (dPacketsSent + dOutboundLoss) >= MIN_PACKETS_SAMPLE_THRESHOLD;
    this.updateDownlinkHysteresis(
      targetDownlinkTier,
      rawStats.nowMs,
      instantDownlinkLoss,
      isConnectedAndLive,
      rttInflationMs,
      hasActiveDownlinkPackets,
      rawStats.rttMs,
      rawStats.jitterMs,
      dt
    );
    this.updateUplinkHysteresis(
      targetUplinkTier,
      rawStats.nowMs,
      instantUplinkLoss,
      isConnectedAndLive,
      rttInflationMs,
      hasActiveUplinkPackets,
      rawStats.rttMs,
      rawStats.jitterMs,
      dt
    );
    this.overallTier = this.computeOverallTier(this.uplinkTier, this.downlinkTier, frameDropRate);

    return {
      uplink: this.uplinkTier,
      downlink: this.downlinkTier,
      overall: this.overallTier,
      rttMs: Math.round(this.smoothedRtt),
      jitterMs: Math.round(this.smoothedJitter),
      uplinkLossPercent: parseFloat(this.smoothedUplinkLoss.toFixed(1)),
      downlinkLossPercent: parseFloat(this.smoothedDownlinkLoss.toFixed(1)),
      sendBitrateBps,
      recvBitrateBps,
      availableUplinkBps,
      availableDownlinkBps,
      frameDropRate: parseFloat(frameDropRate.toFixed(2)),
      diagnosticType: this.determineDiagnosticType(frameDropRate),
      cpuPressure: this.lastCpuPressure,
      lastTransitionReason: this.lastTransitionReason,
      sessionCorrelationId: this.sessionCorrelationId,
      epoch: this.epoch
    };
  }

  /**
   * Generates a complete differential adaptation plan for consumers and local publication.
   */
  public generateAdaptationPlan(
    consumers: ConsumerMetadata[],
    availableDownlinkBps: number
  ): AdaptationPlan {
    this.epoch++;

    // 1. Calculate dynamic audio & signaling reserve based on active audio consumers
    const activeAudioConsumers = consumers.filter(c => c.kind === 'audio').length;
    // Base 40 kbps per audio stream (Opus speech 32kbps + RTP header) + 50 kbps signaling / control headroom, bounded between 80 kbps and 300 kbps
    const dynamicAudioReserve = Math.max(80000, Math.min(300000, (activeAudioConsumers * 40000) + 50000));
    const safeDownlink = Math.max(100000, availableDownlinkBps * 0.80);
    let remainingVideoBudget = Math.max(0, safeDownlink - dynamicAudioReserve);

    // 2. Uplink publication settings based on uplink tier
    let uplinkMaxSpatialLayer = 2; // 720p/1080p
    let uplinkPausedByNetwork = false;

    switch (this.uplinkTier) {
      case 'GOOD':
        uplinkMaxSpatialLayer = 2;
        uplinkPausedByNetwork = false;
        break;
      case 'FAIR':
        uplinkMaxSpatialLayer = 1; // 360p
        uplinkPausedByNetwork = false;
        break;
      case 'POOR':
        uplinkMaxSpatialLayer = 0; // 180p
        uplinkPausedByNetwork = false;
        break;
      case 'CRITICAL':
        uplinkMaxSpatialLayer = 0;
        uplinkPausedByNetwork = true; // Pause camera on severe uplink starvation
        break;
    }

    // 3. Sort consumers by strict priority ladder:
    // Screen Share (255) > Active Speaker / Pinned (192) > Visible Grid (128) > Off-screen (64)
    const videoConsumers = consumers.filter(c => c.kind === 'video');
    const sortedConsumers = [...videoConsumers].sort((a, b) => {
      const getWeight = (c: ConsumerMetadata) => {
        if (c.source === 'screen' || c.isScreenShare) return 400;
        if (c.isActiveSpeaker || c.isPinned) return 300;
        if (c.isVisibleOnScreen) return 200;
        return 100;
      };
      return getWeight(b) - getWeight(a);
    });

    const changes: ConsumerAdaptationChange[] = [];
    let keptPrimaryCameraInPoor = false;
    const visibleCameraCount = sortedConsumers.filter(
      c => !(c.source === 'screen' || c.isScreenShare) && c.isVisibleOnScreen !== false
    ).length;

    // 4. Allocate layers and priorities under Downlink Tier
    for (const c of sortedConsumers) {
      let desiredLayer = 0;
      let desiredPriority = 128;
      let desiredPausedByNetwork = false;

      const isScreen = c.source === 'screen' || c.isScreenShare;
      const isPrioritySpeaker = c.isActiveSpeaker || c.isPinned;
      const isVisible = c.isVisibleOnScreen !== false;
      const maxLayers = c.maxSpatialLayers ?? 3;

      if (this.downlinkTier === 'CRITICAL') {
        // Audio-First Mode: aggressively pause camera streams
        if (isScreen) {
          desiredLayer = 0;
          desiredPriority = 255;
          desiredPausedByNetwork = false; // Preserve screen share if possible
        } else {
          desiredPausedByNetwork = true;
          desiredPriority = 64;
        }
      } else if (this.downlinkTier === 'POOR') {
        if (isScreen) {
          desiredLayer = Math.min(1, maxLayers - 1);
          desiredPriority = 255;
          desiredPausedByNetwork = false;
        } else if (isPrioritySpeaker && isVisible) {
          desiredLayer = 0; // Low thumbnail layer
          desiredPriority = 192;
          desiredPausedByNetwork = false;
          keptPrimaryCameraInPoor = true;
        } else if (isVisible && !keptPrimaryCameraInPoor) {
          // Always preserve at least the primary visible remote camera at low 180p layer in POOR (ANP-04)
          // so 2-party calls and silent background ABR never black-screen remote video.
          desiredLayer = 0;
          desiredPriority = 160;
          desiredPausedByNetwork = false;
          keptPrimaryCameraInPoor = true;
        } else {
          // Off-screen and secondary background thumbnails paused to protect audio
          desiredPausedByNetwork = true;
          desiredPriority = 64;
        }
      } else if (this.downlinkTier === 'FAIR') {
        if (isScreen) {
          desiredLayer = Math.min(2, maxLayers - 1);
          desiredPriority = 255;
          desiredPausedByNetwork = false;
        } else if (isPrioritySpeaker) {
          desiredLayer = Math.min(1, maxLayers - 1); // 360p medium
          desiredPriority = 192;
          desiredPausedByNetwork = false;
        } else if (isVisible) {
          desiredLayer = 0; // 180p
          desiredPriority = 128;
          desiredPausedByNetwork = false;
        } else {
          desiredPausedByNetwork = true; // Off-screen paused
          desiredPriority = 64;
        }
      } else {
        // GOOD Quality Tier
        if (isScreen) {
          desiredLayer = maxLayers - 1; // High
          desiredPriority = 255;
          desiredPausedByNetwork = false;
        } else if (isPrioritySpeaker) {
          desiredLayer = maxLayers - 1; // High
          desiredPriority = 192;
          desiredPausedByNetwork = false;
        } else if (isVisible) {
          // HF003.1: In GOOD tier for 2-3 party calls (<= 2 visible cameras), allocate full High layer
          // instead of downscaling to Medium/Low.
          desiredLayer = visibleCameraCount <= 2 ? (maxLayers - 1) : Math.min(1, maxLayers - 1);
          desiredPriority = 128;
          desiredPausedByNetwork = false;
        } else {
          desiredLayer = 0; // Low
          desiredPriority = 64;
          desiredPausedByNetwork = false;
        }
      }

      // Check against applied state to calculate differential diff
      const currentApplied = this.appliedConsumerState.get(c.consumerId);
      const isDiff = !currentApplied ||
        currentApplied.spatialLayer !== desiredLayer ||
        currentApplied.priority !== desiredPriority ||
        currentApplied.pausedByNetwork !== desiredPausedByNetwork;

      if (isDiff) {
        changes.push({
          consumerId: c.consumerId,
          spatialLayer: desiredLayer,
          priority: desiredPriority,
          pausedByNetwork: desiredPausedByNetwork
        });

        this.appliedConsumerState.set(c.consumerId, {
          spatialLayer: desiredLayer,
          priority: desiredPriority,
          pausedByNetwork: desiredPausedByNetwork
        });
      }
    }

    return {
      adaptationEpoch: this.epoch,
      downlinkTier: this.downlinkTier,
      uplinkTier: this.uplinkTier,
      uplinkMaxSpatialLayer,
      uplinkPausedByNetwork,
      changes
    };
  }

  public removeConsumer(consumerId: string) {
    this.appliedConsumerState.delete(consumerId);
  }

  /**
   * Keeps cached pausedByNetwork=true when WebRTCClient defers camera consumer unpausing
   * while degradationStage is still 'audio_only' / 'transcript_only'.
   */
  public deferConsumerResume(consumerId: string) {
    const existing = this.appliedConsumerState.get(consumerId);
    if (existing) {
      existing.pausedByNetwork = true;
    }
  }

  /**
   * Resets stale pre-blackout packet baselines and CRITICAL/POOR hysteresis after
   * transports are freshly recreated in republishMedia() (HF002.4 / HF003.4).
   */
  public resetForFreshTransports(nowMs: number = Date.now()) {
    this.uplinkTier = 'GOOD';
    this.downlinkTier = 'GOOD';
    this.overallTier = 'GOOD';
    this.uplinkDegradeStreak = 0;
    this.uplinkRecoverStreak = 0;
    this.downlinkDegradeStreak = 0;
    this.downlinkRecoverStreak = 0;
    this.downlinkCriticalTargetStreak = 0;
    this.uplinkCriticalTargetStreak = 0;
    this.downlinkSustainedLossCriticalTicks = 0;
    this.uplinkSustainedLossCriticalTicks = 0;
    this.downlinkCleanRecoveryTicks = 0;
    this.uplinkCleanRecoveryTicks = 0;
    this.lastDownlinkTransitionTime = nowMs;
    this.lastUplinkTransitionTime = nowMs;
    this.smoothedDownlinkLoss = 0;
    this.smoothedUplinkLoss = 0;
    this.smoothedJitter = 5;
    this.lastBytesSent = 0;
    this.lastBytesRecv = 0;
    this.lastPacketsSent = 0;
    this.lastPacketsRecv = 0;
    this.lastInboundPacketsLost = 0;
    this.lastOutboundPacketsLost = 0;
    this.lastFramesEncoded = 0;
    this.lastFramesDropped = 0;
    this.lastSampleTime = nowMs;
    this.postReconnectGraceUntilMs = nowMs + 4500;
    this.appliedConsumerState.clear();
    this.lastTransitionReason = 'transport_republished_reset';
  }

  /**
   * Clears transient blackout/disconnect impairment state (sustainedLossCriticalTicks < 3, i.e. <= 2 monitor ticks for a 3s straddling stall)
   * on clean signaling reconnect or explicit camera re-enable, while preserving STD-RTC v1.2
   * 18s anti-oscillation dwell for sustained network congestion (>= 3 ticks / >= 6s, e.g. ANP-06 Extreme / BOT-08).
   */
  public recoverFromTransientBlackout(nowMs: number = Date.now()): boolean {
    let recovered = false;
    if (this.downlinkTier !== 'GOOD' && this.downlinkSustainedLossCriticalTicks < 3) {
      this.downlinkTier = 'GOOD';
      this.downlinkDegradeStreak = 0;
      this.downlinkRecoverStreak = 0;
      this.downlinkCriticalTargetStreak = 0;
      this.downlinkSustainedLossCriticalTicks = 0;
      this.downlinkCleanRecoveryTicks = 0;
      this.smoothedDownlinkLoss = 0;
      this.lastDownlinkTransitionTime = nowMs;
      for (const applied of this.appliedConsumerState.values()) {
        delete applied.pausedByNetwork;
      }
      recovered = true;
    }
    if (this.uplinkTier !== 'GOOD' && this.uplinkSustainedLossCriticalTicks < 3) {
      this.uplinkTier = 'GOOD';
      this.uplinkDegradeStreak = 0;
      this.uplinkRecoverStreak = 0;
      this.uplinkCriticalTargetStreak = 0;
      this.uplinkSustainedLossCriticalTicks = 0;
      this.uplinkCleanRecoveryTicks = 0;
      this.smoothedUplinkLoss = 0;
      this.lastUplinkTransitionTime = nowMs;
      recovered = true;
    }
    if (recovered) {
      this.overallTier = this.computeOverallTier(this.uplinkTier, this.downlinkTier, 0);
      this.lastTransitionReason = 'transient_blackout_cleared';
    }
    return recovered;
  }

  /**
   * Clears blackout-induced CRITICAL/POOR hysteresis and stale RTT/loss EWMA when an ICE
   * transport recovers from 'disconnected' -> 'connected' (5s/15s/30s blackout self-heal).
   * Only called when a transport was actually tracked as ICE-disconnected, so steady-state
   * ANP-06 congestion (where ICE remains connected) keeps its full 18s STD-RTC v1.2 dwell.
   */
  public recoverFromIceReconnect(nowMs: number = Date.now()): void {
    this.uplinkTier = 'GOOD';
    this.downlinkTier = 'GOOD';
    this.overallTier = 'GOOD';
    this.uplinkDegradeStreak = 0;
    this.uplinkRecoverStreak = 0;
    this.downlinkDegradeStreak = 0;
    this.downlinkRecoverStreak = 0;
    this.downlinkCriticalTargetStreak = 0;
    this.uplinkCriticalTargetStreak = 0;
    this.downlinkSustainedLossCriticalTicks = 0;
    this.uplinkSustainedLossCriticalTicks = 0;
    this.downlinkCleanRecoveryTicks = 0;
    this.uplinkCleanRecoveryTicks = 0;
    this.smoothedDownlinkLoss = 0;
    this.smoothedUplinkLoss = 0;
    this.smoothedJitter = 5;
    if (this.baselineRttMs !== null) {
      this.smoothedRtt = this.baselineRttMs;
    } else {
      this.smoothedRtt = Math.min(this.smoothedRtt, 50);
    }
    this.lastDownlinkTransitionTime = nowMs;
    this.lastUplinkTransitionTime = nowMs;
    this.postReconnectGraceUntilMs = nowMs + 4500;
    for (const applied of this.appliedConsumerState.values()) {
      delete applied.pausedByNetwork;
    }
    this.lastTransitionReason = 'ice_reconnected_recovery';
  }

  private classifyDownlinkTier(
    smoothedRttMs: number, 
    smoothedLossPercent: number, 
    smoothedJitterMs: number,
    instantLossPercent: number = 0,
    instantRttMs: number = 0,
    availableDownlinkBps: number = 2000000,
    iceState?: string,
    isRepublishing?: boolean,
    rttInflationMs: number = 0
  ): QualityTier {
    if (iceState === 'disconnected' || iceState === 'failed' || isRepublishing) {
      return 'CRITICAL';
    }

    const hasLoss = smoothedLossPercent >= 1.0 || instantLossPercent >= 1.5;

    // Critical fast-path (ANP-06 Extreme: 96kbps / 650ms RTT / 140ms jitter / 18% loss; Lossy 10%):
    // Keep brief ANP-04 Poor (350kbps / 340ms RTT / 70ms jitter / 9% loss) in POOR (low 180p video),
    // enter CRITICAL on sustained >= 6.5% smoothed / >= 9.05% instant loss (Profile 5 Lossy 10%),
    // and never trigger CRITICAL on zero-loss GC/event-loop RTT spikes.
    if (
      smoothedLossPercent >= 6.5 ||
      instantLossPercent >= 9.05 ||
      (rttInflationMs >= 450 && hasLoss) ||
      ((smoothedRttMs >= 700 || instantRttMs >= 750) && hasLoss) ||
      (smoothedJitterMs >= 90 && smoothedLossPercent >= 6.0) ||
      (availableDownlinkBps < 150000 && smoothedLossPercent >= 5.0)
    ) {
      return 'CRITICAL';
    }

    // Poor thresholds: >= 4.5% smoothed / >= 4.6% instant loss, severe RTT inflation (>= 250ms) with loss or sustained high RTT,
    // or constrained bitrate with >= 2% loss (silent background ABR — zero UI banner)
    if (
      smoothedLossPercent >= 4.5 ||
      instantLossPercent >= 4.6 ||
      (rttInflationMs >= 250 && (hasLoss || smoothedRttMs >= 300)) ||
      (availableDownlinkBps < 400000 && smoothedLossPercent >= 2.0) ||
      (smoothedJitterMs >= 50 && smoothedLossPercent >= 2.0)
    ) {
      return 'POOR';
    }

    // Fair thresholds: mild congestion (>= 1.5% loss, moderate RTT inflation >= 130ms,
    // or constrained bitrate with >= 1% loss) — silently scales simulcast layers without banners
    if (
      smoothedLossPercent >= 1.5 ||
      instantLossPercent >= 1.8 ||
      rttInflationMs >= 130 ||
      (availableDownlinkBps < 800000 && smoothedLossPercent >= 1.0) ||
      (smoothedJitterMs >= 25 && smoothedLossPercent >= 1.0)
    ) {
      return 'FAIR';
    }

    return 'GOOD';
  }

  private classifyUplinkTier(
    smoothedRttMs: number,
    smoothedLossPercent: number,
    availableUplinkBps: number,
    instantLossPercent: number = 0,
    iceState?: string,
    isRepublishing?: boolean,
    rttInflationMs: number = 0
  ): QualityTier {
    if (iceState === 'disconnected' || iceState === 'failed' || isRepublishing) {
      return 'CRITICAL';
    }

    const hasLoss = smoothedLossPercent >= 1.0 || instantLossPercent >= 1.5;

    if (
      smoothedLossPercent >= 6.5 ||
      instantLossPercent >= 9.05 ||
      (availableUplinkBps < 100000 && smoothedLossPercent >= 5.0) ||
      (rttInflationMs >= 450 && hasLoss) ||
      (smoothedRttMs >= 800 && hasLoss)
    ) {
      return 'CRITICAL';
    }

    // Use RTT inflation (queueing delay) rather than raw geography RTT so steady 140-260ms
    // cross-continent fiber links and routine 3-4% 4G blips stay calm.
    if (
      smoothedLossPercent >= 4.5 ||
      instantLossPercent >= 4.6 ||
      (availableUplinkBps < 400000 && smoothedLossPercent >= 2.0) ||
      (rttInflationMs >= 250 && (hasLoss || smoothedRttMs >= 300)) ||
      (smoothedRttMs >= 450 && smoothedLossPercent >= 2.0)
    ) {
      return 'POOR';
    }

    if (
      smoothedLossPercent >= 1.5 ||
      instantLossPercent >= 1.8 ||
      (availableUplinkBps < 800000 && smoothedLossPercent >= 1.0) ||
      rttInflationMs >= 130
    ) {
      return 'FAIR';
    }

    return 'GOOD';
  }

  private isCleanRecoveryRtt(rawRttMs: number): boolean {
    if (rawRttMs <= 0 || rawRttMs < 200) return true;
    if (this.baselineRttMs !== null) {
      const rawRttInflationMs = Math.max(0, rawRttMs - this.baselineRttMs);
      return rawRttInflationMs < 150 && rawRttMs < 450;
    }
    return rawRttMs < 380;
  }

  private updateDownlinkHysteresis(
    target: QualityTier,
    nowMs: number,
    instantLossPercent: number = 0,
    isConnectedAndLive: boolean = true,
    rttInflationMs: number = 0,
    hasActivePackets: boolean = true,
    rawRttMs: number = 0,
    rawJitterMs: number = 0,
    intervalSeconds: number = 2.0
  ) {
    const tierRank: Record<QualityTier, number> = { 'GOOD': 0, 'FAIR': 1, 'POOR': 2, 'CRITICAL': 3 };
    const currentRank = tierRank[this.downlinkTier];
    const targetRank = tierRank[target];

    const isCurrentIntervalCriticalLoss =
      isConnectedAndLive &&
      (instantLossPercent >= 15 || (rttInflationMs >= 450 && instantLossPercent >= 8.0));
    const isCleanTick =
      isConnectedAndLive &&
      hasActivePackets &&
      instantLossPercent < 5.0 &&
      this.isCleanRecoveryRtt(rawRttMs);

    this.downlinkCriticalTargetStreak = target === 'CRITICAL' ? this.downlinkCriticalTargetStreak + 1 : 0;

    if (isCurrentIntervalCriticalLoss) {
      // A multi-tick aggregated window (>= 3.5s = 2+ 2s monitor intervals) with severe RTT & jitter
      // counts as 2 ticks of sustained congestion, while a single 2s post-blackout catch-up tick counts as 1.
      const criticalTicksForSample =
        intervalSeconds >= 3.5 && rawRttMs >= 450 && rawJitterMs >= 70 ? 3 : 1;
      this.downlinkSustainedLossCriticalTicks += criticalTicksForSample;
      this.downlinkCleanRecoveryTicks = 0;
    } else if (isCleanTick) {
      this.downlinkCleanRecoveryTicks++;
    } else {
      this.downlinkCleanRecoveryTicks = 0;
    }

    // Fast transient-blackout recovery: if CRITICAL was triggered solely by a brief 2-5s blackout
    // (<= 1 RTCP catch-up loss interval, never sustained >= 2 ticks of active congestion like ANP-06),
    // exit CRITICAL to POOR after 2 consecutive verified low-loss/low-RTT ticks (~4s) so remote video resumes quickly.
    if (
      this.downlinkTier === 'CRITICAL' &&
      this.downlinkSustainedLossCriticalTicks < 3 &&
      this.downlinkCleanRecoveryTicks >= 2
    ) {
      this.smoothedDownlinkLoss = Math.min(this.smoothedDownlinkLoss, instantLossPercent);
      if (rawRttMs > 0) {
        this.smoothedRtt = Math.min(this.smoothedRtt, rawRttMs);
      }
      this.lastTransitionReason = 'downlink_transient_blackout_recover:CRITICAL->POOR';
      this.downlinkTier = 'POOR';
      this.downlinkDegradeStreak = 0;
      this.downlinkRecoverStreak = 0;
      this.downlinkCriticalTargetStreak = 0;
      this.downlinkSustainedLossCriticalTicks = 0;
      this.downlinkCleanRecoveryTicks = 0;
      this.lastDownlinkTransitionTime = nowMs;
      return;
    }

    if (targetRank > currentRank) {
      // Degrading: requires 2 consecutive bad windows (or instant if critical catastrophic spike)
      this.downlinkRecoverStreak = 0;
      this.downlinkDegradeStreak++;

      const isCriticalSpike = target === 'CRITICAL' && (
        instantLossPercent >= 15 ||
        this.smoothedDownlinkLoss >= 12 ||
        (this.smoothedDownlinkLoss >= 8 && this.smoothedJitter >= 70) ||
        (this.smoothedRtt >= 600 && (instantLossPercent >= 8.0 || this.smoothedDownlinkLoss >= 6.0))
      );
      const isDowngradeDwellPassed = (nowMs - this.lastDownlinkTransitionTime) >= this.DOWNGRADE_DWELL_MS;

      if (isCriticalSpike || (this.downlinkDegradeStreak >= 2 && isDowngradeDwellPassed)) {
        this.lastTransitionReason = isCriticalSpike ? `downlink_critical_spike:${target}` : `downlink_degrade:${this.downlinkTier}->${target}`;
        this.downlinkTier = target;
        this.downlinkDegradeStreak = 0;
        this.downlinkCleanRecoveryTicks = 0;
        this.lastDownlinkTransitionTime = nowMs;
        if (target === 'CRITICAL') {
          // Invalidate cached pausedByNetwork so a second-wave POOR -> CRITICAL drop re-pauses
          // video consumers that were resumed by automatic degradation-stage recovery.
          for (const applied of this.appliedConsumerState.values()) {
            delete applied.pausedByNetwork;
          }
        }
      }
    } else if (targetRank < currentRank) {
      // Recovering: requires 5 consecutive clean windows AND 18s upgrade dwell (STD-RTC v1.2).
      // Schmitt-trigger exit hysteresis from sustained CRITICAL: wait until smoothed loss decays < 6%
      // before counting sustained recovery ticks.
      this.downlinkDegradeStreak = 0;
      if (this.downlinkTier === 'CRITICAL' && this.smoothedDownlinkLoss >= 6.0) {
        this.downlinkRecoverStreak = 0;
        return;
      }
      this.downlinkRecoverStreak++;

      const isUpgradeDwellPassed = (nowMs - this.lastDownlinkTransitionTime) >= this.UPGRADE_DWELL_MS;

      if (this.downlinkRecoverStreak >= 5 && isUpgradeDwellPassed) {
        // Step up by 1 tier gradually rather than jumping all the way to GOOD
        const ranks: QualityTier[] = ['GOOD', 'FAIR', 'POOR', 'CRITICAL'];
        const nextTier = ranks[currentRank - 1];
        this.lastTransitionReason = `downlink_recover:${this.downlinkTier}->${nextTier}`;
        this.downlinkTier = nextTier;
        this.downlinkRecoverStreak = 0;
        if (nextTier !== 'CRITICAL') {
          this.downlinkSustainedLossCriticalTicks = 0;
        }
        this.lastDownlinkTransitionTime = nowMs;
      }
    } else {
      this.downlinkDegradeStreak = 0;
      this.downlinkRecoverStreak = 0;
    }
  }

  private updateUplinkHysteresis(
    target: QualityTier,
    nowMs: number,
    instantLossPercent: number = 0,
    isConnectedAndLive: boolean = true,
    rttInflationMs: number = 0,
    hasActivePackets: boolean = true,
    rawRttMs: number = 0,
    rawJitterMs: number = 0,
    intervalSeconds: number = 2.0
  ) {
    const tierRank: Record<QualityTier, number> = { 'GOOD': 0, 'FAIR': 1, 'POOR': 2, 'CRITICAL': 3 };
    const currentRank = tierRank[this.uplinkTier];
    // A clean interval (no fresh loss, no queueing RTT inflation, transport live) must never ENTER uplink CRITICAL just because
    // EWMA loss from an earlier single micro-burst is still decaying; cap it at POOR (lowest layer) instead.
    const currentIntervalDistressed = !isConnectedAndLive || instantLossPercent >= 4.6 || rttInflationMs >= 250;
    const effectiveTarget: QualityTier =
      target === 'CRITICAL' && this.uplinkTier !== 'CRITICAL' && !currentIntervalDistressed ? 'POOR' : target;
    const targetRank = tierRank[effectiveTarget];

    const isCurrentIntervalCriticalLoss =
      isConnectedAndLive &&
      (instantLossPercent >= 15 || (rttInflationMs >= 450 && instantLossPercent >= 8.0));
    const isCleanTick =
      isConnectedAndLive &&
      hasActivePackets &&
      instantLossPercent < 5.0 &&
      this.isCleanRecoveryRtt(rawRttMs);

    this.uplinkCriticalTargetStreak = target === 'CRITICAL' ? this.uplinkCriticalTargetStreak + 1 : 0;

    if (isCurrentIntervalCriticalLoss) {
      const criticalTicksForSample =
        intervalSeconds >= 3.5 && rawRttMs >= 450 && rawJitterMs >= 70 ? 3 : 1;
      this.uplinkSustainedLossCriticalTicks += criticalTicksForSample;
      this.uplinkCleanRecoveryTicks = 0;
    } else if (isCleanTick) {
      this.uplinkCleanRecoveryTicks++;
    } else {
      this.uplinkCleanRecoveryTicks = 0;
    }

    if (
      this.uplinkTier === 'CRITICAL' &&
      this.uplinkSustainedLossCriticalTicks < 3 &&
      this.uplinkCleanRecoveryTicks >= 2
    ) {
      this.smoothedUplinkLoss = Math.min(this.smoothedUplinkLoss, instantLossPercent);
      if (rawRttMs > 0) {
        this.smoothedRtt = Math.min(this.smoothedRtt, rawRttMs);
      }
      this.lastTransitionReason = 'uplink_transient_blackout_recover:CRITICAL->POOR';
      this.uplinkTier = 'POOR';
      this.uplinkDegradeStreak = 0;
      this.uplinkRecoverStreak = 0;
      this.uplinkCriticalTargetStreak = 0;
      this.uplinkSustainedLossCriticalTicks = 0;
      this.uplinkCleanRecoveryTicks = 0;
      this.lastUplinkTransitionTime = nowMs;
      return;
    }

    if (targetRank > currentRank) {
      this.uplinkRecoverStreak = 0;
      this.uplinkDegradeStreak++;

      // Uplink single-tick CRITICAL is reserved for catastrophic loss (>= 40%, e.g. blackout RTCP catch-up).
      // Brief 200-700ms WAN micro-bursts (15-35% in one 2s tick) must go through the 2-tick degrade streak,
      // so local camera publication is not paused (and overall is not forced to CRITICAL) by a single blip.
      const isCriticalSpike = effectiveTarget === 'CRITICAL' && (
        instantLossPercent >= 40 ||
        this.smoothedUplinkLoss >= 15 ||
        (this.smoothedRtt >= 600 && this.smoothedUplinkLoss >= 6.0)
      );
      const isDowngradeDwellPassed = (nowMs - this.lastUplinkTransitionTime) >= this.DOWNGRADE_DWELL_MS;

      if (isCriticalSpike || (this.uplinkDegradeStreak >= 2 && isDowngradeDwellPassed)) {
        this.lastTransitionReason = isCriticalSpike ? `uplink_critical_spike:${effectiveTarget}` : `uplink_degrade:${this.uplinkTier}->${effectiveTarget}`;
        this.uplinkTier = effectiveTarget;
        this.uplinkDegradeStreak = 0;
        this.uplinkCleanRecoveryTicks = 0;
        this.lastUplinkTransitionTime = nowMs;
      }
    } else if (targetRank < currentRank) {
      this.uplinkDegradeStreak = 0;
      if (this.uplinkTier === 'CRITICAL' && this.smoothedUplinkLoss >= 6.0) {
        this.uplinkRecoverStreak = 0;
        return;
      }
      this.uplinkRecoverStreak++;

      const isUpgradeDwellPassed = (nowMs - this.lastUplinkTransitionTime) >= this.UPGRADE_DWELL_MS;

      if (this.uplinkRecoverStreak >= 5 && isUpgradeDwellPassed) {
        const ranks: QualityTier[] = ['GOOD', 'FAIR', 'POOR', 'CRITICAL'];
        const nextTier = ranks[currentRank - 1];
        this.lastTransitionReason = `uplink_recover:${this.uplinkTier}->${nextTier}`;
        this.uplinkTier = nextTier;
        this.uplinkRecoverStreak = 0;
        if (nextTier !== 'CRITICAL') {
          this.uplinkSustainedLossCriticalTicks = 0;
        }
        this.lastUplinkTransitionTime = nowMs;
      }
    } else {
      this.uplinkDegradeStreak = 0;
      this.uplinkRecoverStreak = 0;
    }
  }

  private computeOverallTier(uplink: QualityTier, downlink: QualityTier, frameDropRate: number): QualityTier {
    const tierRank: Record<QualityTier, number> = { 'GOOD': 0, 'FAIR': 1, 'POOR': 2, 'CRITICAL': 3 };
    const maxRank = Math.max(tierRank[uplink], tierRank[downlink]);
    const ranks: QualityTier[] = ['GOOD', 'FAIR', 'POOR', 'CRITICAL'];
    return ranks[maxRank];
  }

  private determineDiagnosticType(frameDropRate: number = 0): DiagnosticType {
    if (this.downlinkTier === 'CRITICAL' || this.uplinkTier === 'CRITICAL') {
      return 'server_recovery';
    }
    if (frameDropRate > 0.20 && this.smoothedRtt < 100 && this.smoothedDownlinkLoss < 1) {
      return 'device';
    }
    if (this.uplinkTier !== 'GOOD' && this.downlinkTier === 'GOOD') {
      return 'local_uplink';
    }
    if (this.downlinkTier !== 'GOOD') {
      return 'local_downlink';
    }
    return 'healthy';
  }

  private applyEwma(previous: number, current: number): number {
    return (this.EWMA_ALPHA * current) + ((1 - this.EWMA_ALPHA) * previous);
  }
}
