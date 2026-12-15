/**
 * STD-RTC v1.2 Regional TURN Latency & Cost Comparison Benchmark (Nigeria & Kenya)
 *
 * Usage:
 *   TURN_REGIONS_JSON='[{"region":"ng-lagos","domain":"turn-ng.konn3ct.net","costPerGbUsd":0.08},{"region":"ke-nairobi","domain":"turn-ke.konn3ct.net","costPerGbUsd":0.09},{"region":"eu-default","domain":"turnedge.konn3ct.net","costPerGbUsd":0.04}]' \
 *   npx ts-node scripts/turn-regional-benchmark.ts
 */
import net from 'net';
import { parseRegionalTurnPools, TurnRegionPool, DEFAULT_TURN_DOMAIN } from '../src/services/TurnCredentialService';

interface RegionalProbeResult {
  region: string;
  domain: string;
  port: number;
  samplesMs: number[];
  p50Ms: number | null;
  p95Ms: number | null;
  successRatePct: number;
  costPerGbUsd: number | null;
}

function probeTcpLatency(host: string, port: number, timeoutMs = 4000): Promise<number | null> {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = net.createConnection({ host, port });
    const done = (val: number | null) => {
      socket.destroy();
      resolve(val);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(Date.now() - start));
    socket.once('timeout', () => done(null));
    socket.once('error', () => done(null));
  });
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function runBenchmark() {
  const configured = parseRegionalTurnPools();
  const pools: TurnRegionPool[] =
    configured.length > 0
      ? configured
      : [{ region: 'default', domain: process.env.TURN_DOMAIN || DEFAULT_TURN_DOMAIN, costPerGbUsd: 0.04 }];

  const iterations = parseInt(process.env.TURN_BENCHMARK_ITERATIONS || '10', 10);
  const port = parseInt(process.env.TURN_BENCHMARK_PORT || '443', 10);
  const results: RegionalProbeResult[] = [];

  for (const pool of pools) {
    const samples: number[] = [];
    for (let i = 0; i < iterations; i++) {
      const rtt = await probeTcpLatency(pool.domain, port);
      if (rtt !== null) samples.push(rtt);
    }
    const sorted = [...samples].sort((a, b) => a - b);
    results.push({
      region: pool.region,
      domain: pool.domain,
      port,
      samplesMs: sorted,
      p50Ms: percentile(sorted, 50),
      p95Ms: percentile(sorted, 95),
      successRatePct: Math.round((samples.length / iterations) * 100),
      costPerGbUsd: pool.costPerGbUsd ?? null,
    });
  }

  console.log(JSON.stringify({ timestamp: new Date().toISOString(), port, iterations, results }, null, 2));
}

if (require.main === module) {
  runBenchmark().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
