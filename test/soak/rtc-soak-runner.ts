/**
 * STD-RTC v1.2 Long-Meeting Soak Runner (2h Release Soak & 6-8h Milestone Soak)
 *
 * Usage:
 *   SOAK_TARGET_URL=https://meet.konn3ct.com SOAK_DURATION_MINUTES=120 npx ts-node test/soak/rtc-soak-runner.ts
 */

export interface SoakSample {
  timestampMs: number;
  healthOk: boolean;
  rssBytes: number | null;
  eventLoopLagMs: number | null;
  iceFailuresTotal: number | null;
  redisLatencyMs: number | null;
  pgLatencyMs: number | null;
}

export interface SoakThresholds {
  maxRssGrowthRatio: number;      // e.g., 1.8x initial RSS
  maxEventLoopLagMs: number;      // e.g., 250ms
  maxIceFailureDelta: number;     // e.g., 10
  maxRedisLatencyMs: number;      // e.g., 150ms
  minHealthSuccessPct: number;    // e.g., 99.5%
}

export interface SoakVerdict {
  passed: boolean;
  sampleCount: number;
  healthSuccessPct: number;
  rssGrowthRatio: number | null;
  maxEventLoopLagMs: number | null;
  iceFailureDelta: number;
  violations: string[];
}

export const DEFAULT_SOAK_THRESHOLDS: SoakThresholds = {
  maxRssGrowthRatio: 1.8,
  maxEventLoopLagMs: 250,
  maxIceFailureDelta: 10,
  maxRedisLatencyMs: 150,
  minHealthSuccessPct: 99.5,
};

export function parsePrometheusMetric(metricsText: string, metricName: string): number | null {
  const regex = new RegExp(`^${metricName}(?:\\{[^}]*\\})?\\s+([0-9.eE+-]+)`, 'm');
  const match = metricsText.match(regex);
  if (!match) return null;
  const val = Number(match[1]);
  return Number.isFinite(val) ? val : null;
}

export function evaluateSoakTelemetry(
  samples: SoakSample[],
  thresholds: SoakThresholds = DEFAULT_SOAK_THRESHOLDS
): SoakVerdict {
  const violations: string[] = [];
  if (samples.length === 0) {
    return {
      passed: false,
      sampleCount: 0,
      healthSuccessPct: 0,
      rssGrowthRatio: null,
      maxEventLoopLagMs: null,
      iceFailureDelta: 0,
      violations: ['No soak samples collected'],
    };
  }

  const healthyCount = samples.filter((s) => s.healthOk).length;
  const healthSuccessPct = Number(((healthyCount / samples.length) * 100).toFixed(2));
  if (healthSuccessPct < thresholds.minHealthSuccessPct) {
    violations.push(`Health availability ${healthSuccessPct}% < ${thresholds.minHealthSuccessPct}%`);
  }

  const rssSamples = samples.map((s) => s.rssBytes).filter((v): v is number => v !== null && v > 0);
  const rssGrowthRatio =
    rssSamples.length >= 2
      ? Number((Math.max(...rssSamples) / rssSamples[0]).toFixed(2))
      : null;
  if (rssGrowthRatio !== null && rssGrowthRatio > thresholds.maxRssGrowthRatio) {
    violations.push(`RSS memory grew ${rssGrowthRatio}x (limit ${thresholds.maxRssGrowthRatio}x)`);
  }

  const lagSamples = samples.map((s) => s.eventLoopLagMs).filter((v): v is number => v !== null);
  const maxEventLoopLagMs = lagSamples.length > 0 ? Math.max(...lagSamples) : null;
  if (maxEventLoopLagMs !== null && maxEventLoopLagMs > thresholds.maxEventLoopLagMs) {
    violations.push(`Event loop lag ${maxEventLoopLagMs}ms > ${thresholds.maxEventLoopLagMs}ms`);
  }

  const iceSamples = samples.map((s) => s.iceFailuresTotal).filter((v): v is number => v !== null);
  const iceFailureDelta =
    iceSamples.length >= 2 ? Math.max(0, iceSamples[iceSamples.length - 1] - iceSamples[0]) : 0;
  if (iceFailureDelta > thresholds.maxIceFailureDelta) {
    violations.push(`ICE failure delta ${iceFailureDelta} > ${thresholds.maxIceFailureDelta}`);
  }

  const redisSamples = samples.map((s) => s.redisLatencyMs).filter((v): v is number => v !== null);
  if (redisSamples.some((r) => r > thresholds.maxRedisLatencyMs)) {
    violations.push(`Redis latency exceeded ${thresholds.maxRedisLatencyMs}ms`);
  }

  return {
    passed: violations.length === 0,
    sampleCount: samples.length,
    healthSuccessPct,
    rssGrowthRatio,
    maxEventLoopLagMs,
    iceFailureDelta,
    violations,
  };
}

async function runSoak() {
  const baseUrl = (process.env.SOAK_TARGET_URL || 'http://localhost:3000').replace(/\/+$/, '');
  const durationMinutes = parseInt(process.env.SOAK_DURATION_MINUTES || '120', 10);
  const intervalSec = parseInt(process.env.SOAK_POLL_INTERVAL_SECONDS || '30', 10);
  const endAt = Date.now() + durationMinutes * 60_000;
  const samples: SoakSample[] = [];

  console.log(`[RTC-Soak] Starting ${durationMinutes}m soak against ${baseUrl} (poll=${intervalSec}s)`);

  while (Date.now() < endAt) {
    let healthOk = false;
    let metricsText = '';
    try {
      const h = await fetch(`${baseUrl}/health`);
      healthOk = h.ok;
    } catch {
      healthOk = false;
    }
    try {
      const m = await fetch(`${baseUrl}/metrics`);
      if (m.ok) metricsText = await m.text();
    } catch {
      metricsText = '';
    }

    const lagSec = parsePrometheusMetric(metricsText, 'nodejs_eventloop_lag_seconds');
    samples.push({
      timestampMs: Date.now(),
      healthOk,
      rssBytes: parsePrometheusMetric(metricsText, 'process_resident_memory_bytes'),
      eventLoopLagMs: lagSec !== null ? Math.round(lagSec * 1000) : null,
      iceFailuresTotal: parsePrometheusMetric(metricsText, 'konn3ct_ice_failure_total'),
      redisLatencyMs: parsePrometheusMetric(metricsText, 'konn3ct_redis_latency_ms'),
      pgLatencyMs: parsePrometheusMetric(metricsText, 'konn3ct_pg_latency_ms'),
    });

    await new Promise((r) => setTimeout(r, intervalSec * 1000));
  }

  const verdict = evaluateSoakTelemetry(samples);
  console.log(JSON.stringify({ standard: 'STD-RTC-v1.2', durationMinutes, verdict }, null, 2));
  process.exit(verdict.passed ? 0 : 1);
}

if (require.main === module) {
  runSoak().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
