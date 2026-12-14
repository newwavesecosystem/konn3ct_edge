export type SpatialLayerLabel = 'high' | 'medium' | 'low';

export interface NetworkMetricsSample {
  rttMs: number;
  packetLossPct: number;
  jitterMs: number;
  spatialLayer?: SpatialLayerLabel | null;
  audioOnly?: boolean;
  networkQuality?: string;
}

export class MeetingMetricsReporter {
  private joinStartedAtMs: number | null = null;
  private joinReported = false;
  private lastHeartbeatSentAtMs = 0;
  private lastSpatialLayer: SpatialLayerLabel | null = null;
  private lastAudioOnly = false;
  private pendingAbrDowngrades = 0;
  private pendingAudioFirstFallbacks = 0;
  private sessionCorrelationId: string | null = null;
  private readonly heartbeatIntervalMs: number;

  constructor(heartbeatIntervalMs = 12000, sessionCorrelationId: string | null = null) {
    this.heartbeatIntervalMs = heartbeatIntervalMs;
    this.sessionCorrelationId = sessionCorrelationId;
  }

  public setSessionCorrelationId(id: string | null): void {
    this.sessionCorrelationId = id;
  }

  public getSessionCorrelationId(): string | null {
    return this.sessionCorrelationId;
  }

  public reset(): void {
    this.joinStartedAtMs = null;
    this.joinReported = false;
    this.lastHeartbeatSentAtMs = 0;
    this.lastSpatialLayer = null;
    this.lastAudioOnly = false;
    this.pendingAbrDowngrades = 0;
    this.pendingAudioFirstFallbacks = 0;
  }

  public markJoinStart(nowMs: number = Date.now()): void {
    if (this.joinStartedAtMs === null) {
      this.joinStartedAtMs = nowMs;
      this.joinReported = false;
    }
  }

  public markFirstVideoRendered(
    send: (payload: Record<string, unknown>) => void,
    nowMs: number = Date.now()
  ): number | null {
    if (this.joinReported || this.joinStartedAtMs === null) {
      return null;
    }
    const elapsedMs = Math.max(0, Math.round((nowMs - this.joinStartedAtMs) * 100) / 100);
    if (elapsedMs > 120000) {
      this.joinReported = true;
      return null;
    }
    this.joinReported = true;
    send({
      type: 'client_metrics_join',
      joinToVideoMs: elapsedMs,
      ...(this.sessionCorrelationId ? { sessionCorrelationId: this.sessionCorrelationId } : {}),
    });
    return elapsedMs;
  }

  public recordSample(
    sample: NetworkMetricsSample,
    send: (payload: Record<string, unknown>) => void,
    nowMs: number = Date.now()
  ): boolean {
    const layer = sample.spatialLayer ?? null;
    const audioOnly = Boolean(sample.audioOnly);

    // Track ABR downgrade transitions (high -> medium/low, medium -> low)
    const layerRank: Record<SpatialLayerLabel, number> = { low: 0, medium: 1, high: 2 };
    if (layer && this.lastSpatialLayer && layerRank[layer] < layerRank[this.lastSpatialLayer]) {
      this.pendingAbrDowngrades += 1;
    }
    if (layer) {
      this.lastSpatialLayer = layer;
    }

    // Track transitions into audio-only fallback
    if (audioOnly && !this.lastAudioOnly) {
      this.pendingAudioFirstFallbacks += 1;
    }
    this.lastAudioOnly = audioOnly;

    if (nowMs - this.lastHeartbeatSentAtMs < this.heartbeatIntervalMs) {
      return false;
    }

    this.lastHeartbeatSentAtMs = nowMs;
    const abrDowngradesDelta = this.pendingAbrDowngrades;
    const audioFirstFallbacksDelta = this.pendingAudioFirstFallbacks;
    this.pendingAbrDowngrades = 0;
    this.pendingAudioFirstFallbacks = 0;

    send({
      type: 'client_metrics_heartbeat',
      audioRttMs: Number.isFinite(sample.rttMs) ? Math.round(sample.rttMs * 100) / 100 : null,
      packetLossPct: Number.isFinite(sample.packetLossPct) ? Math.round(sample.packetLossPct * 100) / 100 : null,
      jitterMs: Number.isFinite(sample.jitterMs) ? Math.round(sample.jitterMs * 100) / 100 : null,
      spatialLayer: layer,
      audioOnly,
      networkQuality: sample.networkQuality ?? null,
      abrDowngradesDelta,
      audioFirstFallbacksDelta,
      ...(this.sessionCorrelationId ? { sessionCorrelationId: this.sessionCorrelationId } : {}),
    });
    return true;
  }
}
