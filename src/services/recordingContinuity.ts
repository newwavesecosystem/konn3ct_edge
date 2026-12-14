export type RecordingFinalStatus = 'completed' | 'partial' | 'degraded' | 'failed';

export const PLAYABLE_RECORDING_STATUSES: readonly string[] = [
  'completed',
  'partial',
  'degraded',
] as const;

export function isPlayableRecordingStatus(status?: string | null): boolean {
  return Boolean(status && PLAYABLE_RECORDING_STATUSES.includes(status));
}

export type RecordingGapReason =
  | 'worker_restart'
  | 'corrupt_segment'
  | 'validation_failed'
  | 'missing_sequence'
  | 'timeline_truncation'
  | 'partial_segment'
  | 'upload_failed';

export interface RecordingGapInterval {
  startMs: number;
  endMs: number;
  durationMs: number;
  reason: RecordingGapReason;
  segmentIndex?: number;
  workerGeneration?: number;
  detail?: string;
}

export interface SegmentRecordInput {
  segmentIndex: number;
  workerGeneration?: number | null;
  status: string;
  durationMs?: number | null;
  expectedDurationMs?: number | null;
  startedAt?: Date | string | null;
  endedAt?: Date | string | null;
  url?: string | null;
  fileSize?: number | null;
  failureReason?: string | null;
  validationWarnings?: unknown;
}

export interface RecordingRecordInput {
  id: string;
  startedAt: Date | string;
  endedAt?: Date | string | null;
  restartCount?: number | null;
}

export interface RecordingManifest {
  version: 'std-rtc-1.2';
  recordingId: string;
  evaluatedAt: string;
  finalStatus: RecordingFinalStatus;
  expectedDurationSec: number;
  capturedDurationSec: number;
  coveragePercent: number;
  totalSegmentCount: number;
  playableSegmentCount: number;
  corruptSegmentCount: number;
  partialSegmentCount: number;
  restartCount: number;
  missingIntervals: RecordingGapInterval[];
  segments: Array<{
    segmentIndex: number;
    workerGeneration: number;
    status: string;
    durationMs: number;
    startedAt: string | null;
    endedAt: string | null;
    hasPlayableUrl: boolean;
    failureReason: string | null;
  }>;
}

export interface RecordingContinuityEvaluation {
  finalStatus: RecordingFinalStatus;
  expectedDurationSec: number;
  capturedDurationSec: number;
  coveragePercent: number;
  missingIntervals: RecordingGapInterval[];
  restartCount: number;
  failureReason: string | null;
  manifest: RecordingManifest;
}

const HEALTHY_SEGMENT_STATUSES = new Set([
  'uploaded',
  'UPLOADED_VERIFIED',
  'COMPLETED',
]);

const PLAYABLE_SEGMENT_STATUSES = new Set([
  'uploaded',
  'UPLOADED_VERIFIED',
  'COMPLETED',
  'PARTIAL',
]);

const CORRUPT_OR_FAILED_STATUSES = new Set([
  'CORRUPT',
  'FAILED',
  'MISSING',
  'VALIDATION_FAILED',
]);

const DEFAULT_SEGMENT_DURATION_MS = 60_000;
const DURATION_TOLERANCE_SEC = 10;
const COVERAGE_COMPLETE_THRESHOLD_PCT = 98;

function toEpochMs(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Evaluates expected-timeline completeness for a recording per STD-RTC v1.2 (RTC12-REC).
 * Guarantees that truncated, gapped, or partially corrupted recordings are NEVER marked 'completed'.
 */
export function evaluateRecordingContinuity(
  recording: RecordingRecordInput,
  allSegments: SegmentRecordInput[],
  recordedGaps: RecordingGapInterval[] = [],
  now: Date = new Date()
): RecordingContinuityEvaluation {
  const sorted = [...allSegments].sort((a, b) => a.segmentIndex - b.segmentIndex);

  const playableSegments = sorted.filter(
    (s) => PLAYABLE_SEGMENT_STATUSES.has(s.status) && Boolean(s.url && s.url.startsWith('http'))
  );
  const corruptSegments = sorted.filter(
    (s) =>
      CORRUPT_OR_FAILED_STATUSES.has(s.status) ||
      (!s.url && !HEALTHY_SEGMENT_STATUSES.has(s.status))
  );
  const partialSegments = sorted.filter((s) => s.status === 'PARTIAL');

  const startMs = toEpochMs(recording.startedAt) ?? now.getTime();
  const endMs = Math.max(startMs, toEpochMs(recording.endedAt) ?? now.getTime());

  const capturedDurationMs = playableSegments.reduce(
    (sum, s) => sum + Math.max(0, s.durationMs || 0),
    0
  );
  const capturedDurationSec = Math.round(capturedDurationMs / 1000);

  const wallClockSec = Math.max(0, Math.round((endMs - startMs) / 1000));
  const expectedDurationSec = Math.max(wallClockSec, capturedDurationSec);

  const missingIntervals: RecordingGapInterval[] = [...recordedGaps];

  // 1. Flag corrupt/failed segments explicitly as missing intervals
  for (const seg of corruptSegments) {
    const segStart = toEpochMs(seg.startedAt) ?? startMs;
    const segDur = Math.max(1000, seg.expectedDurationMs || seg.durationMs || DEFAULT_SEGMENT_DURATION_MS);
    const segEnd = toEpochMs(seg.endedAt) ?? segStart + segDur;
    missingIntervals.push({
      startMs: segStart,
      endMs: segEnd,
      durationMs: Math.max(0, segEnd - segStart),
      reason: seg.status === 'VALIDATION_FAILED' ? 'validation_failed' : 'corrupt_segment',
      segmentIndex: seg.segmentIndex,
      workerGeneration: seg.workerGeneration ?? 1,
      detail: seg.failureReason || `Segment ${seg.segmentIndex} marked ${seg.status}`,
    });
  }

  // 2. Detect non-contiguous segmentIndex within each workerGeneration
  const byGeneration = new Map<number, SegmentRecordInput[]>();
  for (const seg of sorted) {
    const gen = seg.workerGeneration ?? 1;
    const list = byGeneration.get(gen) || [];
    list.push(seg);
    byGeneration.set(gen, list);
  }

  const generations = Array.from(byGeneration.keys()).sort((a, b) => a - b);
  for (const gen of generations) {
    const genSegs = byGeneration.get(gen)!;
    for (let i = 1; i < genSegs.length; i++) {
      const prev = genSegs[i - 1];
      const curr = genSegs[i];
      const skipped = curr.segmentIndex - prev.segmentIndex - 1;
      if (skipped > 0) {
        const gapStart = toEpochMs(prev.endedAt) ?? (toEpochMs(prev.startedAt) ?? startMs) + (prev.durationMs || DEFAULT_SEGMENT_DURATION_MS);
        const gapEnd = toEpochMs(curr.startedAt) ?? gapStart + skipped * DEFAULT_SEGMENT_DURATION_MS;
        missingIntervals.push({
          startMs: gapStart,
          endMs: Math.max(gapStart, gapEnd),
          durationMs: Math.max(skipped * DEFAULT_SEGMENT_DURATION_MS, Math.max(0, gapEnd - gapStart)),
          reason: 'missing_sequence',
          segmentIndex: prev.segmentIndex + 1,
          workerGeneration: gen,
          detail: `Missing ${skipped} segment(s) between index ${prev.segmentIndex} and ${curr.segmentIndex} in generation ${gen}`,
        });
      }
    }
  }

  // 3. Detect untracked worker-generation restart transitions
  const inferredRestarts = Math.max(0, generations.length - 1);
  const restartCount = Math.max(recording.restartCount ?? 0, inferredRestarts);
  const hasRecordedRestartGap = recordedGaps.some((g) => g.reason === 'worker_restart');
  if (generations.length > 1 && !hasRecordedRestartGap) {
    for (let i = 1; i < generations.length; i++) {
      const prevGenSegs = byGeneration.get(generations[i - 1])!;
      const nextGenSegs = byGeneration.get(generations[i])!;
      const lastPrev = prevGenSegs[prevGenSegs.length - 1];
      const firstNext = nextGenSegs[0];
      const gapStart =
        toEpochMs(lastPrev?.endedAt) ??
        (toEpochMs(lastPrev?.startedAt) ?? startMs) + (lastPrev?.durationMs || DEFAULT_SEGMENT_DURATION_MS);
      const gapEnd = toEpochMs(firstNext?.startedAt) ?? gapStart + 30_000;
      missingIntervals.push({
        startMs: gapStart,
        endMs: Math.max(gapStart, gapEnd),
        durationMs: Math.max(1000, gapEnd - gapStart),
        reason: 'worker_restart',
        workerGeneration: generations[i],
        detail: `Recorder restarted from generation ${generations[i - 1]} to ${generations[i]}`,
      });
    }
  }

  // 4. Compare captured duration against expected wall-clock duration
  const rawCoveragePct =
    expectedDurationSec > 0
      ? Math.min(100, Number(((capturedDurationSec / expectedDurationSec) * 100).toFixed(2)))
      : playableSegments.length > 0
        ? 100
        : 0;

  const missingDurationSec = Math.max(0, expectedDurationSec - capturedDurationSec);
  const exceedsDurationTolerance =
    expectedDurationSec >= 15 &&
    missingDurationSec > Math.max(DURATION_TOLERANCE_SEC, Math.round(expectedDurationSec * 0.02));

  if (exceedsDurationTolerance && missingIntervals.length === 0) {
    missingIntervals.push({
      startMs,
      endMs,
      durationMs: missingDurationSec * 1000,
      reason: 'timeline_truncation',
      detail: `Captured ${capturedDurationSec}s out of ${expectedDurationSec}s expected (${rawCoveragePct}%)`,
    });
  }

  // 5. Determine honest final status (never 'completed' when gaps/corrupt/partial exist)
  let finalStatus: RecordingFinalStatus;
  let failureReason: string | null = null;

  if (playableSegments.length === 0) {
    finalStatus = 'failed';
    failureReason =
      corruptSegments.length > 0
        ? `All ${corruptSegments.length} captured segment(s) were corrupt or invalid`
        : 'No playable segments were captured';
  } else if (
    missingIntervals.length > 0 ||
    corruptSegments.length > 0 ||
    (expectedDurationSec >= 15 && rawCoveragePct < COVERAGE_COMPLETE_THRESHOLD_PCT)
  ) {
    finalStatus = 'partial';
    failureReason = `Recording is partial (${rawCoveragePct}% coverage; ${missingIntervals.length} missing interval(s), ${corruptSegments.length} corrupt segment(s))`;
  } else if (
    partialSegments.length > 0 ||
    sorted.some((s) => Array.isArray(s.validationWarnings) && s.validationWarnings.length > 0)
  ) {
    finalStatus = 'degraded';
    failureReason = `Recording is degraded (${partialSegments.length} partial/warning segment(s))`;
  } else {
    finalStatus = 'completed';
  }

  const manifest: RecordingManifest = {
    version: 'std-rtc-1.2',
    recordingId: recording.id,
    evaluatedAt: now.toISOString(),
    finalStatus,
    expectedDurationSec,
    capturedDurationSec,
    coveragePercent: rawCoveragePct,
    totalSegmentCount: sorted.length,
    playableSegmentCount: playableSegments.length,
    corruptSegmentCount: corruptSegments.length,
    partialSegmentCount: partialSegments.length,
    restartCount,
    missingIntervals,
    segments: sorted.map((s) => ({
      segmentIndex: s.segmentIndex,
      workerGeneration: s.workerGeneration ?? 1,
      status: s.status,
      durationMs: s.durationMs ?? 0,
      startedAt: s.startedAt ? new Date(s.startedAt).toISOString() : null,
      endedAt: s.endedAt ? new Date(s.endedAt).toISOString() : null,
      hasPlayableUrl: Boolean(s.url && s.url.startsWith('http')),
      failureReason: s.failureReason ?? null,
    })),
  };

  return {
    finalStatus,
    expectedDurationSec,
    capturedDurationSec,
    coveragePercent: rawCoveragePct,
    missingIntervals,
    restartCount,
    failureReason,
    manifest,
  };
}
