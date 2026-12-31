import crypto from 'crypto';
import { logger } from '../logger';

export interface AiCoverageMetadata {
  coverageStatus: 'complete' | 'partial' | 'truncated';
  truncated: boolean;
  incompleteTranscript: boolean;
  disclaimer: string | null;
}

export interface MeetingSummaryReadyPayload {
  event: 'meeting.summary_ready';
  insightId: string | null;
  roomId: string;
  roomSlug: string | null;
  roomName: string | null;
  meetingInstanceId: string | null;
  externalMeetingId: string | null;
  startedAt: string | null;
  endedAt: string;
  generatedAt: string;
  minutes: string | null;
  highlights: string[];
  summary: string;
  actionPoints: string[];
  coverageStatus: 'complete' | 'partial' | 'truncated';
  truncated: boolean;
  incompleteTranscript: boolean;
  missingIntervalCount: number;
  disclaimer: string | null;
}

export interface WebhookDispatchResult {
  dispatched: boolean;
  statusCode?: number;
  reason?: string;
}

const AI_COVERAGE_NOTICE_RE = /^>\s*\*\*AI Coverage Notice:\*\*\s*(.+)$/m;

/**
 * Extracts structured KV12-10 incomplete-transcript / truncation disclosure metadata
 * from persisted AI summary or minutes markdown (without requiring a DB schema migration).
 */
export function extractAiCoverageMetadata(
  summary?: string | null,
  minutes?: string | null
): AiCoverageMetadata {
  const candidates = [summary, minutes].filter((s): s is string => typeof s === 'string' && s.length > 0);
  for (const text of candidates) {
    const match = text.match(AI_COVERAGE_NOTICE_RE);
    if (match?.[1]) {
      const disclaimer = match[1].trim();
      const mentionsMissing = /missing|incomplete/i.test(disclaimer);
      const mentionsTruncated = /truncat/i.test(disclaimer);
      const coverageStatus: 'partial' | 'truncated' = mentionsMissing ? 'partial' : 'truncated';
      return {
        coverageStatus,
        truncated: mentionsTruncated,
        incompleteTranscript: true,
        disclaimer,
      };
    }
  }
  return {
    coverageStatus: 'complete',
    truncated: false,
    incompleteTranscript: false,
    disclaimer: null,
  };
}

/**
 * Signs a webhook JSON payload with HMAC-SHA256 for downstream verification by konn3ct-backend.
 */
export function signMeetingInsightPayload(body: string, secret: string): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
}

/**
 * Dispatches a non-blocking, HMAC-signed `meeting.summary_ready` webhook to `MEETING_INSIGHT_WEBHOOK_URL`
 * when post-meeting Minutes of Meeting & Summary generation completes (KV1-PLS-048 / KV12-10).
 * Fails safely with redacted diagnostics and never throws.
 */
export async function dispatchMeetingSummaryReadyWebhook(
  payload: MeetingSummaryReadyPayload,
  options: {
    webhookUrl?: string;
    webhookSecret?: string;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<WebhookDispatchResult> {
  const webhookUrl = (options.webhookUrl ?? process.env.MEETING_INSIGHT_WEBHOOK_URL ?? '').trim();
  if (!webhookUrl) {
    return { dispatched: false, reason: 'webhook_unconfigured' };
  }

  const webhookSecret = (
    options.webhookSecret ??
    process.env.MEETING_INSIGHT_WEBHOOK_SECRET ??
    process.env.EXTERNAL_API_KEY ??
    ''
  ).trim();
  const timeoutMs = options.timeoutMs ?? 5000;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;

  if (typeof fetchFn !== 'function') {
    logger.warn('[SUMMARY_WEBHOOK] fetch unavailable; skipping meeting.summary_ready webhook', {
      roomId: payload.roomId,
      meetingInstanceId: payload.meetingInstanceId,
    });
    return { dispatched: false, reason: 'fetch_unavailable' };
  }

  const body = JSON.stringify(payload);
  const timestamp = new Date().toISOString();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Konn3ct-Event': 'meeting.summary_ready',
    'X-Konn3ct-Timestamp': timestamp,
  };
  if (webhookSecret) {
    headers['X-Konn3ct-Signature'] = signMeetingInsightPayload(body, webhookSecret);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchFn(webhookUrl, {
      method: 'POST',
      headers,
      body,
      signal: controller.signal,
    });

    if (!res.ok) {
      logger.warn('[SUMMARY_WEBHOOK] Downstream webhook returned non-2xx status', {
        statusCode: res.status,
        roomId: payload.roomId,
        meetingInstanceId: payload.meetingInstanceId,
        externalMeetingId: payload.externalMeetingId,
      });
      return { dispatched: false, statusCode: res.status, reason: `http_${res.status}` };
    }

    logger.info('[SUMMARY_WEBHOOK] Dispatched meeting.summary_ready webhook', {
      statusCode: res.status,
      roomId: payload.roomId,
      meetingInstanceId: payload.meetingInstanceId,
      externalMeetingId: payload.externalMeetingId,
      coverageStatus: payload.coverageStatus,
    });
    return { dispatched: true, statusCode: res.status };
  } catch (err: any) {
    const reason = err?.name === 'AbortError' ? 'timeout' : (err?.code || err?.message || 'network_error');
    logger.warn('[SUMMARY_WEBHOOK] Failed to dispatch meeting.summary_ready webhook (non-fatal)', {
      roomId: payload.roomId,
      meetingInstanceId: payload.meetingInstanceId,
      externalMeetingId: payload.externalMeetingId,
      reason: String(reason).slice(0, 120),
    });
    return { dispatched: false, reason: String(reason).slice(0, 120) };
  } finally {
    clearTimeout(timer);
  }
}
