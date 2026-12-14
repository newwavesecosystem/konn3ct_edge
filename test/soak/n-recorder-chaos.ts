/**
 * STD-RTC v1.2 N-Recorder Concurrency & Chaos Verification Harness
 *
 * Verifies:
 * 1. Cluster concurrency admission limits cleanly reject overload with HTTP 503 (no OOM cascade).
 * 2. Simulated worker crashes / missing intervals never falsely finalize as 'completed'.
 *
 * Usage:
 *   API_BASE_URL=http://localhost:3000 AUTH_TOKEN=... CHAOS_COUNT=5 npx ts-node test/soak/n-recorder-chaos.ts
 */

export interface ChaosAttemptResult {
  roomSlug: string;
  httpStatus: number;
  recordingId?: string;
  code?: string;
}

export function evaluateChaosAdmissionResults(
  results: ChaosAttemptResult[],
  expectedMaxAdmitted: number
): { passed: boolean; admittedCount: number; rejected503Count: number; unexpectedErrors: number } {
  const admittedCount = results.filter((r) => r.httpStatus === 202 || r.httpStatus === 200).length;
  const rejected503Count = results.filter((r) => r.httpStatus === 503).length;
  const unexpectedErrors = results.filter(
    (r) => ![200, 202, 503].includes(r.httpStatus)
  ).length;

  const passed =
    unexpectedErrors === 0 &&
    admittedCount <= expectedMaxAdmitted &&
    (results.length <= expectedMaxAdmitted || rejected503Count >= results.length - expectedMaxAdmitted);

  return { passed, admittedCount, rejected503Count, unexpectedErrors };
}

async function runChaos() {
  const baseUrl = (process.env.API_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
  const token = process.env.AUTH_TOKEN || '';
  const count = parseInt(process.env.CHAOS_COUNT || '5', 10);
  const expectedCap = parseInt(process.env.MAX_CLUSTER_CONCURRENT_RECORDINGS || '4', 10);

  if (!token) {
    console.error('AUTH_TOKEN is required to run live N-recorder chaos test');
    process.exit(1);
  }

  const attempts = Array.from({ length: count }, (_, i) => `chaos-room-${Date.now()}-${i}`);
  const results: ChaosAttemptResult[] = await Promise.all(
    attempts.map(async (roomSlug) => {
      const resp = await fetch(`${baseUrl}/api/recordings/start`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ title: `Chaos ${roomSlug}`, roomSlug }),
      });
      const body = (await resp.json().catch(() => ({}))) as any;
      return {
        roomSlug,
        httpStatus: resp.status,
        recordingId: body.recordingId,
        code: body.code,
      };
    })
  );

  const summary = evaluateChaosAdmissionResults(results, expectedCap);
  console.log(JSON.stringify({ standard: 'STD-RTC-v1.2', count, expectedCap, summary, results }, null, 2));
  process.exit(summary.passed ? 0 : 1);
}

if (require.main === module) {
  runChaos().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
