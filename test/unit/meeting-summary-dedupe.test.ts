import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../src/ai/summarizer', () => ({
  generateMeetingSummaryData: vi.fn().mockResolvedValue({
    summary: '### Key Discussion Points\n- Tested multi-pod dedupe.',
    actionItems: ['Samuel to verify production insights'],
    minutes: '### Attendees\n- Samuel\n- Krishna',
    highlights: ['Single canonical insight generated across all pods.'],
  }),
  generateCatchUpSummary: vi.fn(),
}));

import { generateMeetingSummary, roomTranscripts } from '../../src/signaling/server';
import { generateMeetingSummaryData } from '../../src/ai/summarizer';
import { db } from '../../src/db';
import { redis } from '../../src/redis';

describe('generateMeetingSummary — Multi-Pod Deduplication & Canonical Redis Transcripts', () => {
  const roomId = 'standup-meeting-dedupe-test';

  beforeEach(async () => {
    vi.clearAllMocks();
    roomTranscripts.delete(roomId);
    await redis.del(`room:${roomId}:summary_lock`);
    await redis.del(`room:${roomId}:transcripts`);
    await redis.del(`room:${roomId}:externalMeetingId`);
  });

  it('generates strictly ONE insight when 4 signaling pods trigger generateMeetingSummary concurrently', async () => {
    const t1 = Date.parse('2026-12-02T10:26:55.336Z');
    const t2 = Date.parse('2026-12-02T10:42:39.948Z');

    await redis.rpush(
      `room:${roomId}:transcripts`,
      JSON.stringify({ name: 'Odejinmi Samuel', text: 'Welcome everyone, let us review features.', timestamp: t1 }),
      JSON.stringify({ name: 'Krishna', text: 'Testing Tamil translation and pricing.', timestamp: t2 })
    );
    await redis.set(`room:${roomId}:externalMeetingId`, '16626834681868');

    const roomFindSpy = vi.spyOn(db.room, 'findUnique').mockResolvedValue({ name: 'Standup Meeting' } as any);
    const transCreateSpy = vi.spyOn(db.transcription, 'create').mockResolvedValue({ id: 'tr-1' } as any);
    const summaryUpsertSpy = vi.spyOn(db.meetingSummary, 'upsert').mockResolvedValue({ id: 'sum-1' } as any);
    const summaryCreateSpy = vi.spyOn(db.meetingSummary, 'create').mockResolvedValue({ id: 'sum-2' } as any);

    // Simulate 4 pods firing simultaneously on end_meeting broadcast
    await Promise.all([
      generateMeetingSummary(roomId, 'inst-123', t1),
      generateMeetingSummary(roomId, 'inst-123', t1),
      generateMeetingSummary(roomId, 'inst-123', t1),
      generateMeetingSummary(roomId, null, t2),
    ]);

    expect(generateMeetingSummaryData).toHaveBeenCalledTimes(1);
    expect(transCreateSpy).toHaveBeenCalledTimes(1);
    expect(summaryUpsertSpy).toHaveBeenCalledTimes(1);
    expect(summaryCreateSpy).not.toHaveBeenCalled();

    // Verify full merged Redis transcript was passed to OpenAI (both first and second half)
    const passedText = (generateMeetingSummaryData as any).mock.calls[0][0] as string;
    expect(passedText).toContain('Welcome everyone, let us review features.');
    expect(passedText).toContain('Testing Tamil translation and pricing.');

    // Verify upsert preserved meetingInstanceId, externalMeetingId, and exact startedAt
    const upsertArg = summaryUpsertSpy.mock.calls[0][0] as any;
    expect(upsertArg.where).toEqual({ meetingInstanceId: 'inst-123' });
    expect(upsertArg.create.externalMeetingId).toBe('16626834681868');
    expect(upsertArg.create.startedAt).toEqual(new Date(t1));

    // Verify Redis transcripts list was cleaned up after summarization
    const remaining = await redis.lrange(`room:${roomId}:transcripts`, 0, -1);
    expect(remaining).toEqual([]);

    roomFindSpy.mockRestore();
    transCreateSpy.mockRestore();
    summaryUpsertSpy.mockRestore();
    summaryCreateSpy.mockRestore();
  });

  it('uses canonical Redis transcripts even when the winning pod has only a partial or empty local roomTranscripts cache', async () => {
    const tEarly = Date.parse('2026-12-02T10:26:55.336Z');
    const tLate = Date.parse('2026-12-02T10:42:39.948Z');

    // Canonical Redis has full meeting transcript
    await redis.rpush(
      `room:${roomId}:transcripts`,
      JSON.stringify({ name: 'Odejinmi Samuel', text: 'Early discussion on graceful degradation.', timestamp: tEarly }),
      JSON.stringify({ name: 'Krishna', text: 'Late discussion on partnerships with Timmy.', timestamp: tLate })
    );

    // Local pod memory only has the late slice (simulating pod restart mid-meeting)
    roomTranscripts.set(roomId, [
      { name: 'Krishna', text: 'Late discussion on partnerships with Timmy.', timestamp: tLate },
    ]);

    const roomFindSpy = vi.spyOn(db.room, 'findUnique').mockResolvedValue({ name: 'Standup Meeting' } as any);
    const transCreateSpy = vi.spyOn(db.transcription, 'create').mockResolvedValue({ id: 'tr-2' } as any);
    const summaryUpsertSpy = vi.spyOn(db.meetingSummary, 'upsert').mockResolvedValue({ id: 'sum-3' } as any);

    await generateMeetingSummary(roomId, 'inst-456', null);

    expect(generateMeetingSummaryData).toHaveBeenCalledTimes(1);
    const passedText = (generateMeetingSummaryData as any).mock.calls[0][0] as string;
    expect(passedText).toContain('Early discussion on graceful degradation.');
    expect(passedText).toContain('Late discussion on partnerships with Timmy.');

    // startedAt falls back to the earliest Redis transcript timestamp
    const upsertArg = summaryUpsertSpy.mock.calls[0][0] as any;
    expect(upsertArg.create.startedAt).toEqual(new Date(tEarly));

    roomFindSpy.mockRestore();
    transCreateSpy.mockRestore();
    summaryUpsertSpy.mockRestore();
  });
});
