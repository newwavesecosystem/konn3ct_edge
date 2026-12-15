import { describe, it, expect } from 'vitest';
import {
  evaluateRecordingContinuity,
  isPlayableRecordingStatus,
} from '../../src/services/recordingContinuity';

describe('STD-RTC v1.2 Recording Continuity Evaluator (RTC12-REC)', () => {
  const baseStart = new Date('2026-12-14T10:00:00.000Z');
  const baseEnd2Min = new Date('2026-12-14T10:02:00.000Z');

  it('marks a contiguous, full-duration recording with healthy segments as completed', () => {
    const result = evaluateRecordingContinuity(
      { id: 'rec-1', startedAt: baseStart, endedAt: baseEnd2Min, restartCount: 0 },
      [
        {
          segmentIndex: 0,
          workerGeneration: 1,
          status: 'uploaded',
          durationMs: 60_000,
          url: 'https://cdn.example.com/seg0.mp4',
          startedAt: baseStart,
          endedAt: new Date('2026-12-14T10:01:00.000Z'),
        },
        {
          segmentIndex: 1,
          workerGeneration: 1,
          status: 'uploaded',
          durationMs: 60_000,
          url: 'https://cdn.example.com/seg1.mp4',
          startedAt: new Date('2026-12-14T10:01:00.000Z'),
          endedAt: baseEnd2Min,
        },
      ]
    );

    expect(result.finalStatus).toBe('completed');
    expect(result.coveragePercent).toBe(100);
    expect(result.missingIntervals).toHaveLength(0);
    expect(result.failureReason).toBeNull();
    expect(result.manifest.version).toBe('std-rtc-1.2');
    expect(result.manifest.playableSegmentCount).toBe(2);
  });

  it('marks a recording with a missing middle segment index as partial (never completed)', () => {
    const end3Min = new Date('2026-12-14T10:03:00.000Z');
    const result = evaluateRecordingContinuity(
      { id: 'rec-gap', startedAt: baseStart, endedAt: end3Min, restartCount: 0 },
      [
        {
          segmentIndex: 0,
          workerGeneration: 1,
          status: 'uploaded',
          durationMs: 60_000,
          url: 'https://cdn.example.com/seg0.mp4',
        },
        {
          segmentIndex: 2,
          workerGeneration: 1,
          status: 'uploaded',
          durationMs: 60_000,
          url: 'https://cdn.example.com/seg2.mp4',
        },
      ]
    );

    expect(result.finalStatus).toBe('partial');
    expect(result.missingIntervals.some((g) => g.reason === 'missing_sequence')).toBe(true);
    expect(result.coveragePercent).toBeLessThan(98);
    expect(result.failureReason).toContain('partial');
  });

  it('marks a recording with a CORRUPT segment as partial and logs the corrupt interval', () => {
    const result = evaluateRecordingContinuity(
      { id: 'rec-corrupt', startedAt: baseStart, endedAt: baseEnd2Min, restartCount: 0 },
      [
        {
          segmentIndex: 0,
          workerGeneration: 1,
          status: 'uploaded',
          durationMs: 60_000,
          url: 'https://cdn.example.com/seg0.mp4',
        },
        {
          segmentIndex: 1,
          workerGeneration: 1,
          status: 'CORRUPT',
          durationMs: 0,
          url: null,
          failureReason: 'ffprobe_failed',
        },
      ]
    );

    expect(result.finalStatus).toBe('partial');
    expect(result.manifest.corruptSegmentCount).toBe(1);
    expect(result.missingIntervals.some((g) => g.reason === 'corrupt_segment')).toBe(true);
  });

  it('marks a recording with a worker_restart generation jump as partial', () => {
    const result = evaluateRecordingContinuity(
      { id: 'rec-restart', startedAt: baseStart, endedAt: baseEnd2Min, restartCount: 1 },
      [
        {
          segmentIndex: 0,
          workerGeneration: 1,
          status: 'uploaded',
          durationMs: 55_000,
          url: 'https://cdn.example.com/seg0.mp4',
        },
        {
          segmentIndex: 20000,
          workerGeneration: 2,
          status: 'uploaded',
          durationMs: 60_000,
          url: 'https://cdn.example.com/seg20000.mp4',
        },
      ]
    );

    expect(result.finalStatus).toBe('partial');
    expect(result.restartCount).toBeGreaterThanOrEqual(1);
    expect(result.missingIntervals.some((g) => g.reason === 'worker_restart')).toBe(true);
  });

  it('marks a recording with full duration but PARTIAL validation warnings as degraded', () => {
    const result = evaluateRecordingContinuity(
      { id: 'rec-degraded', startedAt: baseStart, endedAt: baseEnd2Min, restartCount: 0 },
      [
        {
          segmentIndex: 0,
          workerGeneration: 1,
          status: 'uploaded',
          durationMs: 60_000,
          url: 'https://cdn.example.com/seg0.mp4',
        },
        {
          segmentIndex: 1,
          workerGeneration: 1,
          status: 'PARTIAL',
          durationMs: 60_000,
          url: 'https://cdn.example.com/seg1.mp4',
          validationWarnings: ['audio_silence_gt_90pct'],
        },
      ]
    );

    expect(result.finalStatus).toBe('degraded');
    expect(result.coveragePercent).toBe(100);
  });

  it('marks a recording with 0 playable segments as failed', () => {
    const result = evaluateRecordingContinuity(
      { id: 'rec-failed', startedAt: baseStart, endedAt: baseEnd2Min },
      [
        {
          segmentIndex: 0,
          workerGeneration: 1,
          status: 'CORRUPT',
          durationMs: 0,
          url: null,
        },
      ]
    );

    expect(result.finalStatus).toBe('failed');
    expect(result.manifest.playableSegmentCount).toBe(0);
  });

  it('recognizes completed, partial, and degraded as playable statuses', () => {
    expect(isPlayableRecordingStatus('completed')).toBe(true);
    expect(isPlayableRecordingStatus('partial')).toBe(true);
    expect(isPlayableRecordingStatus('degraded')).toBe(true);
    expect(isPlayableRecordingStatus('failed')).toBe(false);
    expect(isPlayableRecordingStatus('processing')).toBe(false);
  });
});
