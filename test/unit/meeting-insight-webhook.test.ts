import { describe, it, expect, vi } from 'vitest';
import {
  extractAiCoverageMetadata,
  signMeetingInsightPayload,
  dispatchMeetingSummaryReadyWebhook,
  type MeetingSummaryReadyPayload,
} from '../../src/services/meetingInsightWebhook';
import { formatMeetingInsight } from '../../src/routes/external';

describe('KV1-PLS-048 / KV12-10 — Meeting Summary Coverage Metadata & Outbound Webhook', () => {
  const basePayload: MeetingSummaryReadyPayload = {
    event: 'meeting.summary_ready',
    insightId: 'ins-123',
    roomId: 'room-uuid-1',
    roomSlug: 'weekly-sync',
    roomName: 'Weekly Sync',
    meetingInstanceId: 'inst-456',
    externalMeetingId: 'ext-789',
    startedAt: '2026-12-21T10:00:00.000Z',
    endedAt: '2026-12-21T10:30:00.000Z',
    generatedAt: '2026-12-21T10:30:05.000Z',
    minutes: '### Attendees\n- Alice\n- Bob',
    highlights: ['Agreed on Q1 roadmap'],
    summary: '### Key Discussion Points\n- Reviewed Q1 goals',
    actionPoints: ['Alice to publish spec by Friday'],
    coverageStatus: 'complete',
    truncated: false,
    incompleteTranscript: false,
    missingIntervalCount: 0,
    disclaimer: null,
  };

  it('extracts complete, truncated, and partial KV12-10 coverage metadata from summary/minutes', () => {
    expect(extractAiCoverageMetadata('### Summary\nClean session', null)).toEqual({
      coverageStatus: 'complete',
      truncated: false,
      incompleteTranscript: false,
      disclaimer: null,
    });

    const truncatedSummary =
      '> **AI Coverage Notice:** Notice: The meeting transcript exceeded the single-pass summarization limit and was truncated. Later portions of the meeting may not be reflected in this summary.\n\n### Summary\nPart 1';
    const truncatedMeta = extractAiCoverageMetadata(truncatedSummary, null);
    expect(truncatedMeta.coverageStatus).toBe('truncated');
    expect(truncatedMeta.truncated).toBe(true);
    expect(truncatedMeta.incompleteTranscript).toBe(true);
    expect(truncatedMeta.disclaimer).toContain('truncated');

    const partialMinutes =
      '> **AI Coverage Notice:** Notice: 2 audio or transcript interval(s) were missing during this meeting. This AI summary only reflects the captured portions.\n\n### Attendees\n- Alice';
    const partialMeta = extractAiCoverageMetadata('### Summary\nText', partialMinutes);
    expect(partialMeta.coverageStatus).toBe('partial');
    expect(partialMeta.truncated).toBe(false);
    expect(partialMeta.incompleteTranscript).toBe(true);
    expect(partialMeta.disclaimer).toContain('2 audio or transcript interval(s) were missing');
  });

  it('exposes KV12-10 coverage fields in formatMeetingInsight()', () => {
    const formatted = formatMeetingInsight({
      id: 'ins-999',
      room: { slug: 'standup', name: 'Daily Standup', owner: { email: 'host@konn3ct.com' } },
      meetingInstanceId: 'inst-1',
      externalMeetingId: 'ext-1',
      summary:
        '> **AI Coverage Notice:** Notice: 1 audio or transcript interval(s) were missing during this meeting.\n\n### Key Discussion Points\n- Synced.',
      minutes: '### Attendees\n- Host',
      highlights: ['Synced'],
      actionItems: JSON.stringify(['Follow up tomorrow']),
    });

    expect(formatted.coverageStatus).toBe('partial');
    expect(formatted.incompleteTranscript).toBe(true);
    expect(formatted.truncated).toBe(false);
    expect(formatted.disclaimer).toContain('1 audio or transcript interval(s) were missing');
  });

  it('skips webhook cleanly without throwing when MEETING_INSIGHT_WEBHOOK_URL is not configured', async () => {
    const result = await dispatchMeetingSummaryReadyWebhook(basePayload, {
      webhookUrl: '',
    });
    expect(result).toEqual({ dispatched: false, reason: 'webhook_unconfigured' });
  });

  it('POSTs HMAC-SHA256 signed meeting.summary_ready webhook when configured', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 202 });
    const secret = 'test-webhook-secret';

    const result = await dispatchMeetingSummaryReadyWebhook(basePayload, {
      webhookUrl: 'https://api.konn3ct.net/api/internal/meeting-insights/webhook',
      webhookSecret: secret,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result).toEqual({ dispatched: true, statusCode: 202 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.konn3ct.net/api/internal/meeting-insights/webhook');
    expect(init.method).toBe('POST');
    expect(init.headers['X-Konn3ct-Event']).toBe('meeting.summary_ready');
    expect(init.headers['X-Konn3ct-Signature']).toBe(
      signMeetingInsightPayload(init.body, secret)
    );
    expect(JSON.parse(init.body)).toMatchObject({
      event: 'meeting.summary_ready',
      insightId: 'ins-123',
      roomSlug: 'weekly-sync',
      externalMeetingId: 'ext-789',
      coverageStatus: 'complete',
    });
  });

  it('fails safely without throwing on HTTP 500 or network timeout', async () => {
    const serverErrFetch = vi.fn().mockResolvedValue({ ok: false, status: 500 });
    const errRes = await dispatchMeetingSummaryReadyWebhook(basePayload, {
      webhookUrl: 'https://api.konn3ct.net/api/internal/meeting-insights/webhook',
      fetchImpl: serverErrFetch as unknown as typeof fetch,
    });
    expect(errRes).toEqual({ dispatched: false, statusCode: 500, reason: 'http_500' });

    const abortErr = Object.assign(new Error('Aborted'), { name: 'AbortError' });
    const timeoutFetch = vi.fn().mockRejectedValue(abortErr);
    const timeoutRes = await dispatchMeetingSummaryReadyWebhook(basePayload, {
      webhookUrl: 'https://api.konn3ct.net/api/internal/meeting-insights/webhook',
      fetchImpl: timeoutFetch as unknown as typeof fetch,
    });
    expect(timeoutRes).toEqual({ dispatched: false, reason: 'timeout' });
  });
});
