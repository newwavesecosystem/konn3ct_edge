export type NetworkQualityTier = 'GOOD' | 'FAIR' | 'POOR' | 'CRITICAL';

export interface DirectionalStats {
  uplink: NetworkQualityTier;
  downlink: NetworkQualityTier;
  rttMs: number;
  uplinkLossPercent: number;
  downlinkLossPercent: number;
  uplinkBitrateBps: number;
  downlinkBitrateBps: number;
  availableUplinkBps?: number;
  availableDownlinkBps?: number;
  jitterMs: number;
  activeUnmutedSpeakerCount: number;
  estimatedAudioReserveBps: number;
}

export interface ConsumerAdaptationTarget {
  consumerId: string;
  producerId: string;
  participantId: string;
  kind: 'audio' | 'video';
  source: 'camera' | 'screen' | 'audio' | 'screen-audio';
  isViewportVisible: boolean;
  isActiveSpeaker: boolean;
  isPinned: boolean;
  isRecentSpeaker: boolean;
  currentSpatialLayer: number;
  currentTemporalLayer: number;
  networkPaused: boolean;
  userPaused: boolean;
  priority: number;
}

export interface ConsumerAdaptationAction {
  consumerId: string;
  maxSpatialLayer?: number;
  maxTemporalLayer?: number;
  priority?: number;
  paused?: boolean;
  reason: string;
}

export interface UplinkAdaptationAction {
  suppressCamera: boolean;
  restoreCamera: boolean;
  maxBitrateBps?: number;
  scaleResolutionDownBy?: number;
  maxFramerate?: number;
  reason: string;
}

export interface AdaptationConfig {
  ewmaAlpha: number;
  downgradeConfirmWindowMs: number;
  upgradeHoldWindowMs: number;
  cameraReenableHoldWindowMs: number;
  perSpeakerAudioBitrateBps: number;
  baseControlReserveBps: number;
  fairRttMs: number;
  poorRttMs: number;
  criticalRttMs: number;
  fairLossPercent: number;
  poorLossPercent: number;
  criticalLossPercent: number;
}

export const DEFAULT_ADAPTATION_CONFIG: AdaptationConfig = {
  ewmaAlpha: 0.35,
  downgradeConfirmWindowMs: 4000,   // Cellular-safe confirm window; 2000ms fast-downgrade pending Decision 16
  upgradeHoldWindowMs: 18000,       // STD-RTC v1.2: 15-30s upgrade dwell to prevent oscillation
  cameraReenableHoldWindowMs: 20000,
  perSpeakerAudioBitrateBps: 42000, // ~32kbps Opus + RTP/SRTP/UDP/IP overhead
  baseControlReserveBps: 35000,     // Signaling + RTCP + safety reserve
  fairRttMs: 380,                   // Preserves 4G cellular 0%-loss RTT tolerance (320-450ms stays non-POOR)
  poorRttMs: 750,
  criticalRttMs: 1200,
  fairLossPercent: 4,               // Preserves routine 2.5% 4G cellular loss tolerance while catching ANP-04 (8% >= 6%)
  poorLossPercent: 6,
  criticalLossPercent: 10,
};

const TIER_SEVERITY: Record<NetworkQualityTier, number> = {
  GOOD: 0,
  FAIR: 1,
  POOR: 2,
  CRITICAL: 3,
};

export class NetworkAdaptationController {
  private config: AdaptationConfig;

  // EWMA state
  private ewmaRttMs = 0;
  private ewmaUplinkLoss = 0;
  private ewmaDownlinkLoss = 0;
  private ewmaJitterMs = 0;
  private initialized = false;

  // Directional quality tiers & hysteresis timestamps
  private currentUplinkTier: NetworkQualityTier = 'GOOD';
  private currentDownlinkTier: NetworkQualityTier = 'GOOD';

  private pendingUplinkTier: NetworkQualityTier | null = null;
  private pendingUplinkSince = 0;

  private pendingDownlinkTier: NetworkQualityTier | null = null;
  private pendingDownlinkSince = 0;

  private lastUplinkUpgradeAt = 0;
  private lastDownlinkUpgradeAt = 0;

  // Camera suppression hysteresis
  private cameraSuppressedByNetwork = false;
  private cameraStableGoodSince = 0;

  // Tracked remote consumers
  private consumers = new Map<string, ConsumerAdaptationTarget>();

  // Track recent speakers (participantId -> timestamp ms)
  private recentSpeakers = new Map<string, number>();

  constructor(config?: Partial<AdaptationConfig>) {
    this.config = { ...DEFAULT_ADAPTATION_CONFIG, ...config };
  }

  public updateConfig(partial: Partial<AdaptationConfig>) {
    this.config = { ...this.config, ...partial };
  }

  public registerConsumer(target: Omit<ConsumerAdaptationTarget, 'currentSpatialLayer' | 'currentTemporalLayer' | 'networkPaused' | 'priority'>) {
    const isAudio = target.kind === 'audio';
    const isScreen = target.source === 'screen';
    this.consumers.set(target.consumerId, {
      ...target,
      currentSpatialLayer: isScreen ? 2 : 2,
      currentTemporalLayer: 2,
      networkPaused: false,
      priority: isAudio ? 255 : isScreen ? 220 : 128,
    });
  }

  public unregisterConsumer(consumerId: string) {
    this.consumers.delete(consumerId);
  }

  public clearConsumers() {
    this.consumers.clear();
  }

  public resetMetrics() {
    this.ewmaRttMs = 0;
    this.ewmaUplinkLoss = 0;
    this.ewmaDownlinkLoss = 0;
    this.ewmaJitterMs = 0;
    this.initialized = false;
    this.currentUplinkTier = 'GOOD';
    this.currentDownlinkTier = 'GOOD';
    this.pendingUplinkTier = null;
    this.pendingUplinkSince = 0;
    this.pendingDownlinkTier = null;
    this.pendingDownlinkSince = 0;
    this.lastUplinkUpgradeAt = 0;
    this.lastDownlinkUpgradeAt = 0;
  }

  public reset() {
    this.resetMetrics();
    this.cameraSuppressedByNetwork = false;
    this.cameraStableGoodSince = 0;
    this.consumers.clear();
    this.recentSpeakers.clear();
  }

  public ingestUplinkSample(sample: {
    rttMs: number;
    packetLossPercent: number;
    jitterMs: number;
    availableBitrateBps: number;
    activeSpeakersCount?: number;
    now?: number;
  }): UplinkAdaptationAction | null {
    const res = this.ingestSample({
      rttMs: sample.rttMs,
      uplinkLossPercent: sample.packetLossPercent,
      downlinkLossPercent: this.ewmaDownlinkLoss,
      uplinkBitrateBps: sample.availableBitrateBps,
      downlinkBitrateBps: 0,
      availableUplinkBps: sample.availableBitrateBps > 0 ? sample.availableBitrateBps : undefined,
      jitterMs: sample.jitterMs,
      activeUnmutedSpeakerCount: sample.activeSpeakersCount ?? 1,
      now: sample.now,
    });
    return res.uplinkAction;
  }

  public ingestDownlinkSample(sample: {
    rttMs: number;
    packetLossPercent: number;
    jitterMs: number;
    availableBitrateBps: number;
    activeSpeakersCount?: number;
    now?: number;
  }): ConsumerAdaptationAction[] {
    const res = this.ingestSample({
      rttMs: sample.rttMs,
      uplinkLossPercent: this.ewmaUplinkLoss,
      downlinkLossPercent: sample.packetLossPercent,
      uplinkBitrateBps: 0,
      downlinkBitrateBps: sample.availableBitrateBps,
      availableDownlinkBps: sample.availableBitrateBps > 0 ? sample.availableBitrateBps : undefined,
      jitterMs: sample.jitterMs,
      activeUnmutedSpeakerCount: sample.activeSpeakersCount ?? 1,
      now: sample.now,
    });
    return res.downlinkActions;
  }

  public getOverallQualityIndicator(): 'good' | 'unstable_network' | 'poor_network' | 'reconnecting' {
    const worstSeverity = Math.max(
      TIER_SEVERITY[this.currentUplinkTier],
      TIER_SEVERITY[this.currentDownlinkTier]
    );
    if (worstSeverity >= 2) return 'poor_network';
    if (worstSeverity === 1) return 'unstable_network';
    return 'good';
  }

  public getUplinkStats() {
    return {
      tier: this.currentUplinkTier,
      rttMs: Math.round(this.ewmaRttMs),
      packetLossPercent: Number(this.ewmaUplinkLoss.toFixed(2)),
      jitterMs: Math.round(this.ewmaJitterMs),
    };
  }

  public getDownlinkStats() {
    return {
      tier: this.currentDownlinkTier,
      rttMs: Math.round(this.ewmaRttMs),
      packetLossPercent: Number(this.ewmaDownlinkLoss.toFixed(2)),
      jitterMs: Math.round(this.ewmaJitterMs),
    };
  }

  public updateConsumerContext(
    consumerId: string,
    updates: Partial<Pick<ConsumerAdaptationTarget, 'isViewportVisible' | 'isActiveSpeaker' | 'isPinned' | 'userPaused'>>
  ) {
    const existing = this.consumers.get(consumerId);
    if (!existing) return;
    Object.assign(existing, updates);
    if (updates.isActiveSpeaker) {
      this.recentSpeakers.set(existing.participantId, Date.now());
    }
  }

  public markActiveSpeakers(participantIds: string[], now = Date.now()) {
    const activeSet = new Set(participantIds);
    for (const pid of participantIds) {
      this.recentSpeakers.set(pid, now);
    }
    for (const c of this.consumers.values()) {
      const isActive = activeSet.has(c.participantId);
      const lastSpoke = this.recentSpeakers.get(c.participantId) || 0;
      c.isActiveSpeaker = isActive;
      c.isRecentSpeaker = isActive || (now - lastSpoke < 15000);
    }
  }

  public computeAudioReserveBps(activeUnmutedSpeakerCount: number): number {
    const effectiveSpeakers = Math.max(1, Math.min(activeUnmutedSpeakerCount, 12));
    return this.config.baseControlReserveBps + effectiveSpeakers * this.config.perSpeakerAudioBitrateBps;
  }

  private evaluateRawTier(
    rttMs: number,
    lossPercent: number,
    jitterMs: number,
    availableBitrateBps: number | undefined,
    requiredAudioReserveBps: number,
    instantLossPercent?: number
  ): NetworkQualityTier {
    const activeLoss = instantLossPercent !== undefined ? instantLossPercent : lossPercent;
    if (
      lossPercent >= this.config.criticalLossPercent ||
      rttMs >= this.config.criticalRttMs ||
      (availableBitrateBps !== undefined && availableBitrateBps > 0 && availableBitrateBps < requiredAudioReserveBps * 1.15)
    ) {
      return 'CRITICAL';
    }

    if (
      lossPercent >= this.config.poorLossPercent ||
      rttMs >= this.config.poorRttMs ||
      (rttMs >= 380 && lossPercent >= 4.0 && activeLoss > 0) ||
      (jitterMs >= 120 && lossPercent >= 5.0 && activeLoss > 0) ||
      (jitterMs >= 90 && lossPercent >= 6.0 && activeLoss > 0) ||
      (availableBitrateBps !== undefined && availableBitrateBps > 0 && availableBitrateBps < requiredAudioReserveBps + 180_000)
    ) {
      return 'POOR';
    }

    if (
      lossPercent >= this.config.fairLossPercent ||
      rttMs >= this.config.fairRttMs ||
      (jitterMs >= 55 && (lossPercent >= 0.5 || rttMs >= 180)) ||
      (availableBitrateBps !== undefined && availableBitrateBps > 0 && availableBitrateBps < requiredAudioReserveBps + 500_000)
    ) {
      return 'FAIR';
    }

    return 'GOOD';
  }

  private applyHysteresis(
    current: NetworkQualityTier,
    candidate: NetworkQualityTier,
    direction: 'uplink' | 'downlink',
    now: number
  ): NetworkQualityTier {
    if (candidate === current) {
      if (direction === 'uplink') {
        this.pendingUplinkTier = null;
      } else {
        this.pendingDownlinkTier = null;
      }
      return current;
    }

    const isDowngrade = TIER_SEVERITY[candidate] > TIER_SEVERITY[current];
    const holdMs = isDowngrade ? this.config.downgradeConfirmWindowMs : this.config.upgradeHoldWindowMs;

    if (direction === 'uplink') {
      const wasAlreadyPendingSameDirection =
        this.pendingUplinkTier !== null &&
        (isDowngrade
          ? TIER_SEVERITY[this.pendingUplinkTier] > TIER_SEVERITY[current]
          : TIER_SEVERITY[this.pendingUplinkTier] < TIER_SEVERITY[current]);

      if (!wasAlreadyPendingSameDirection) {
        this.pendingUplinkTier = candidate;
        this.pendingUplinkSince = now;
        return current;
      }
      // Preserve pendingUplinkSince across FAIR <-> GOOD upgrade progression so timer doesn't reset
      this.pendingUplinkTier = candidate;
      if (now - this.pendingUplinkSince >= holdMs) {
        this.currentUplinkTier = candidate;
        this.pendingUplinkTier = null;
        if (!isDowngrade) this.lastUplinkUpgradeAt = now;
        return candidate;
      }
      return current;
    } else {
      const wasAlreadyPendingSameDirection =
        this.pendingDownlinkTier !== null &&
        (isDowngrade
          ? TIER_SEVERITY[this.pendingDownlinkTier] > TIER_SEVERITY[current]
          : TIER_SEVERITY[this.pendingDownlinkTier] < TIER_SEVERITY[current]);

      if (!wasAlreadyPendingSameDirection) {
        this.pendingDownlinkTier = candidate;
        this.pendingDownlinkSince = now;
        return current;
      }
      // Preserve pendingDownlinkSince across FAIR <-> GOOD upgrade progression so timer doesn't reset
      this.pendingDownlinkTier = candidate;
      if (now - this.pendingDownlinkSince >= holdMs) {
        this.currentDownlinkTier = candidate;
        this.pendingDownlinkTier = null;
        if (!isDowngrade) this.lastDownlinkUpgradeAt = now;
        return candidate;
      }
      return current;
    }
  }

  public ingestSample(sample: {
    rttMs: number;
    uplinkLossPercent: number;
    downlinkLossPercent: number;
    uplinkBitrateBps: number;
    downlinkBitrateBps: number;
    availableUplinkBps?: number;
    availableDownlinkBps?: number;
    jitterMs: number;
    activeUnmutedSpeakerCount: number;
    now?: number;
  }): {
    stats: DirectionalStats;
    uplinkAction: UplinkAdaptationAction | null;
    downlinkActions: ConsumerAdaptationAction[];
    tierChanged: boolean;
  } {
    const now = sample.now ?? Date.now();
    const alpha = this.config.ewmaAlpha;
    const recoveryAlpha = Math.max(alpha, 0.65);

    if (!this.initialized) {
      this.ewmaRttMs = sample.rttMs;
      this.ewmaUplinkLoss = sample.uplinkLossPercent;
      this.ewmaDownlinkLoss = sample.downlinkLossPercent;
      this.ewmaJitterMs = sample.jitterMs;
      this.initialized = true;
    } else {
      const rttAlpha = sample.rttMs < this.ewmaRttMs ? recoveryAlpha : alpha;
      const ulLossAlpha = sample.uplinkLossPercent < this.ewmaUplinkLoss ? recoveryAlpha : alpha;
      const dlLossAlpha = sample.downlinkLossPercent < this.ewmaDownlinkLoss ? recoveryAlpha : alpha;
      const jitterAlpha = sample.jitterMs < this.ewmaJitterMs ? recoveryAlpha : alpha;

      this.ewmaRttMs = rttAlpha * sample.rttMs + (1 - rttAlpha) * this.ewmaRttMs;
      this.ewmaUplinkLoss = ulLossAlpha * sample.uplinkLossPercent + (1 - ulLossAlpha) * this.ewmaUplinkLoss;
      this.ewmaDownlinkLoss = dlLossAlpha * sample.downlinkLossPercent + (1 - dlLossAlpha) * this.ewmaDownlinkLoss;
      this.ewmaJitterMs = jitterAlpha * sample.jitterMs + (1 - jitterAlpha) * this.ewmaJitterMs;
    }

    const audioReserveBps = this.computeAudioReserveBps(sample.activeUnmutedSpeakerCount);

    const rawUplink = this.evaluateRawTier(
      this.ewmaRttMs,
      this.ewmaUplinkLoss,
      this.ewmaJitterMs,
      sample.availableUplinkBps,
      this.config.baseControlReserveBps + this.config.perSpeakerAudioBitrateBps,
      sample.uplinkLossPercent
    );

    const rawDownlink = this.evaluateRawTier(
      this.ewmaRttMs,
      this.ewmaDownlinkLoss,
      this.ewmaJitterMs,
      sample.availableDownlinkBps,
      audioReserveBps,
      sample.downlinkLossPercent
    );

    const prevUplink = this.currentUplinkTier;
    const prevDownlink = this.currentDownlinkTier;

    const uplink = this.applyHysteresis(prevUplink, rawUplink, 'uplink', now);
    const downlink = this.applyHysteresis(prevDownlink, rawDownlink, 'downlink', now);

    const tierChanged = uplink !== prevUplink || downlink !== prevDownlink;

    const stats: DirectionalStats = {
      uplink,
      downlink,
      rttMs: Math.round(this.ewmaRttMs),
      uplinkLossPercent: Number(this.ewmaUplinkLoss.toFixed(2)),
      downlinkLossPercent: Number(this.ewmaDownlinkLoss.toFixed(2)),
      uplinkBitrateBps: sample.uplinkBitrateBps,
      downlinkBitrateBps: sample.downlinkBitrateBps,
      availableUplinkBps: sample.availableUplinkBps,
      availableDownlinkBps: sample.availableDownlinkBps,
      jitterMs: Math.round(this.ewmaJitterMs),
      activeUnmutedSpeakerCount: sample.activeUnmutedSpeakerCount,
      estimatedAudioReserveBps: audioReserveBps,
    };

    const uplinkAction = this.computeUplinkAction(uplink, now);
    const downlinkActions = this.computeDownlinkActions(downlink);

    return {
      stats,
      uplinkAction,
      downlinkActions,
      tierChanged,
    };
  }

  private computeUplinkAction(uplinkTier: NetworkQualityTier, now: number): UplinkAdaptationAction | null {
    if (uplinkTier === 'CRITICAL') {
      this.cameraStableGoodSince = 0;
      if (!this.cameraSuppressedByNetwork) {
        this.cameraSuppressedByNetwork = true;
        return {
          suppressCamera: true,
          restoreCamera: false,
          reason: 'uplink_critical_preserve_voice',
        };
      }
      return null;
    }

    if (uplinkTier === 'POOR') {
      this.cameraStableGoodSince = 0;
      return {
        suppressCamera: false,
        restoreCamera: false,
        maxBitrateBps: 120_000,
        scaleResolutionDownBy: 4,
        maxFramerate: 12,
        reason: 'uplink_poor_lowest_layer',
      };
    }

    if (uplinkTier === 'FAIR') {
      if (this.cameraSuppressedByNetwork) {
        if (this.cameraStableGoodSince === 0) {
          this.cameraStableGoodSince = now;
        } else if (now - this.cameraStableGoodSince >= this.config.cameraReenableHoldWindowMs) {
          this.cameraSuppressedByNetwork = false;
          this.cameraStableGoodSince = 0;
          return {
            suppressCamera: false,
            restoreCamera: true,
            maxBitrateBps: 380_000,
            scaleResolutionDownBy: 2,
            maxFramerate: 20,
            reason: 'uplink_recovered_fair_restore_camera',
          };
        }
        return null;
      }
      return {
        suppressCamera: false,
        restoreCamera: false,
        maxBitrateBps: 380_000,
        scaleResolutionDownBy: 2,
        maxFramerate: 20,
        reason: 'uplink_fair_medium_layer',
      };
    }

    // uplinkTier === 'GOOD'
    if (this.cameraSuppressedByNetwork) {
      if (this.cameraStableGoodSince === 0) {
        this.cameraStableGoodSince = now;
      } else if (now - this.cameraStableGoodSince >= this.config.cameraReenableHoldWindowMs) {
        this.cameraSuppressedByNetwork = false;
        this.cameraStableGoodSince = 0;
        return {
          suppressCamera: false,
          restoreCamera: true,
          maxBitrateBps: 1_200_000,
          scaleResolutionDownBy: 1,
          maxFramerate: 30,
          reason: 'uplink_recovered_restore_camera',
        };
      }
      return null;
    }

    return {
      suppressCamera: false,
      restoreCamera: false,
      maxBitrateBps: 1_200_000,
      scaleResolutionDownBy: 1,
      maxFramerate: 30,
      reason: 'uplink_good_full_quality',
    };
  }

  public computeDownlinkActions(downlinkTier: NetworkQualityTier = this.currentDownlinkTier): ConsumerAdaptationAction[] {
    const actions: ConsumerAdaptationAction[] = [];

    const cameraConsumers: ConsumerAdaptationTarget[] = [];

    for (const c of this.consumers.values()) {
      // 1. Audio & Screen-Audio: ALWAYS highest priority (255), NEVER network-paused
      if (c.kind === 'audio') {
        if (c.priority !== 255 || c.networkPaused) {
          c.priority = 255;
          c.networkPaused = false;
          actions.push({
            consumerId: c.consumerId,
            priority: 255,
            paused: false,
            reason: 'audio_inviolable_priority',
          });
        }
        continue;
      }

      // 2. Screen Share Video: Protected high priority (220), kept alive until CRITICAL
      if (c.source === 'screen') {
        const targetSpatial = downlinkTier === 'GOOD' ? 2 : downlinkTier === 'FAIR' ? 2 : 1;
        const targetTemporal = downlinkTier === 'CRITICAL' ? 1 : 2;
        const targetPriority = 220;

        if (
          c.currentSpatialLayer !== targetSpatial ||
          c.currentTemporalLayer !== targetTemporal ||
          c.priority !== targetPriority
        ) {
          c.currentSpatialLayer = targetSpatial;
          c.currentTemporalLayer = targetTemporal;
          c.priority = targetPriority;
          actions.push({
            consumerId: c.consumerId,
            maxSpatialLayer: targetSpatial,
            maxTemporalLayer: targetTemporal,
            priority: targetPriority,
            paused: c.userPaused ? true : false,
            reason: `screen_share_${downlinkTier.toLowerCase()}`,
          });
        }
        continue;
      }

      // 3. Camera Video: Collect and rank by importance
      cameraConsumers.push(c);
    }

    // Sort camera consumers by importance:
    // Pinned > Active Speaker > Recent Speaker > Viewport Visible > Offscreen
    cameraConsumers.sort((a, b) => {
      const score = (x: ConsumerAdaptationTarget) =>
        (x.isPinned ? 1000 : 0) +
        (x.isActiveSpeaker ? 500 : 0) +
        (x.isRecentSpeaker ? 200 : 0) +
        (x.isViewportVisible ? 100 : 0);
      return score(b) - score(a);
    });

    cameraConsumers.forEach((c, rankIndex) => {
      if (c.userPaused) {
        return;
      }

      let targetPaused = false;
      let targetSpatial = 2;
      let targetTemporal = 2;
      let targetPriority = 128;
      let reason = 'camera_normal';

      if (!c.isViewportVisible && !c.isPinned && !c.isActiveSpeaker) {
        // Off-screen non-speaker camera: always pause to save bandwidth
        targetPaused = true;
        targetSpatial = 0;
        targetTemporal = 0;
        targetPriority = 32;
        reason = 'camera_offscreen_pause';
      } else if (downlinkTier === 'CRITICAL') {
        // Under CRITICAL downlink: pause ALL remote cameras to guarantee 100% audio survival
        targetPaused = true;
        targetSpatial = 0;
        targetTemporal = 0;
        targetPriority = 32;
        reason = 'downlink_critical_audio_only_survival';
      } else if (downlinkTier === 'POOR') {
        // Under POOR downlink: only keep top 2 cameras (pinned or active speaker) at lowest layer (0/1)
        if (rankIndex < 2 && (c.isPinned || c.isActiveSpeaker || rankIndex === 0)) {
          targetPaused = false;
          targetSpatial = 0;
          targetTemporal = 1;
          targetPriority = 160;
          reason = 'downlink_poor_active_speaker_low_layer';
        } else {
          targetPaused = true;
          targetSpatial = 0;
          targetTemporal = 0;
          targetPriority = 48;
          reason = 'downlink_poor_shed_non_speaker_video';
        }
      } else if (downlinkTier === 'FAIR') {
        // Under FAIR downlink: top 1 gets spatial 1 / temporal 2, next 3 get spatial 0 / temporal 2, rest spatial 0 / temporal 1
        if (rankIndex === 0 && (c.isPinned || c.isActiveSpeaker)) {
          targetSpatial = 1;
          targetTemporal = 2;
          targetPriority = 180;
          reason = 'downlink_fair_primary_speaker_med_layer';
        } else if (rankIndex < 4) {
          targetSpatial = 0;
          targetTemporal = 2;
          targetPriority = 120;
          reason = 'downlink_fair_grid_low_layer';
        } else {
          targetSpatial = 0;
          targetTemporal = 1;
          targetPriority = 80;
          reason = 'downlink_fair_secondary_minimal_layer';
        }
      } else {
        // GOOD downlink: smart viewport-based simulcast allocation
        if (c.isPinned || c.isActiveSpeaker || cameraConsumers.length <= 2) {
          targetSpatial = 2;
          targetTemporal = 2;
          targetPriority = 192;
          reason = 'downlink_good_high_layer';
        } else if (rankIndex < 6) {
          targetSpatial = 1;
          targetTemporal = 2;
          targetPriority = 140;
          reason = 'downlink_good_grid_medium_layer';
        } else {
          targetSpatial = 0;
          targetTemporal = 2;
          targetPriority = 100;
          reason = 'downlink_good_large_grid_low_layer';
        }
      }

      if (
        c.networkPaused !== targetPaused ||
        c.currentSpatialLayer !== targetSpatial ||
        c.currentTemporalLayer !== targetTemporal ||
        c.priority !== targetPriority
      ) {
        c.networkPaused = targetPaused;
        c.currentSpatialLayer = targetSpatial;
        c.currentTemporalLayer = targetTemporal;
        c.priority = targetPriority;
        actions.push({
          consumerId: c.consumerId,
          maxSpatialLayer: targetSpatial,
          maxTemporalLayer: targetTemporal,
          priority: targetPriority,
          paused: targetPaused,
          reason,
        });
      }
    });

    return actions;
  }

  public getCurrentStats(): { uplink: NetworkQualityTier; downlink: NetworkQualityTier; cameraSuppressedByNetwork: boolean } {
    return {
      uplink: this.currentUplinkTier,
      downlink: this.currentDownlinkTier,
      cameraSuppressedByNetwork: this.cameraSuppressedByNetwork,
    };
  }
}
