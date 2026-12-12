import { describe, it, expect, vi } from 'vitest';
import { MeetingMetricsReporter } from '../lib/meeting-metrics-reporter';

describe('MeetingMetricsReporter', () => {
  it('emits client_metrics_join once with accurate elapsed duration', () => {
    const reporter = new MeetingMetricsReporter(12000);
    const send = vi.fn();

    reporter.markJoinStart(1000);
    const elapsed = reporter.markFirstVideoRendered(send, 1640);
    const duplicate = reporter.markFirstVideoRendered(send, 2000);

    expect(elapsed).toBe(640);
    expect(duplicate).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({
      type: 'client_metrics_join',
      joinToVideoMs: 640,
    });
  });

  it('throttles heartbeats and counts ABR downgrade and audio-only fallback transitions', () => {
    const reporter = new MeetingMetricsReporter(12000);
    const send = vi.fn();

    // First sample sends immediately (lastHeartbeatSentAtMs starts at 0)
    const sent1 = reporter.recordSample(
      { rttMs: 55, packetLossPct: 0.5, jitterMs: 8, spatialLayer: 'high', audioOnly: false, networkQuality: 'good' },
      send,
      20000
    );
    expect(sent1).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);

    // Within 12s window: transitions recorded, no WS send yet
    const sent2 = reporter.recordSample(
      { rttMs: 140, packetLossPct: 7.2, jitterMs: 25, spatialLayer: 'low', audioOnly: false, networkQuality: 'poor_network' },
      send,
      24000
    );
    const sent3 = reporter.recordSample(
      { rttMs: 210, packetLossPct: 18.0, jitterMs: 42, spatialLayer: 'low', audioOnly: true, networkQuality: 'poor_network' },
      send,
      28000
    );
    expect(sent2).toBe(false);
    expect(sent3).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);

    // After 12s window: flushes deltas and resets counters
    const sent4 = reporter.recordSample(
      { rttMs: 190, packetLossPct: 16.5, jitterMs: 38, spatialLayer: 'low', audioOnly: true, networkQuality: 'poor_network' },
      send,
      33000
    );
    expect(sent4).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith({
      type: 'client_metrics_heartbeat',
      audioRttMs: 190,
      packetLossPct: 16.5,
      jitterMs: 38,
      spatialLayer: 'low',
      audioOnly: true,
      networkQuality: 'poor_network',
      abrDowngradesDelta: 1,
      audioFirstFallbacksDelta: 1,
    });
  });
});
