import crypto from 'crypto';

export const SESSION_CORRELATION_HEADER = 'x-session-correlation-id';

const CORRELATION_ID_REGEX = /^scid_[a-f0-9]{12,32}$/i;

/**
 * Generates an opaque, privacy-safe Session Correlation ID (no userId, email, or PII)
 * connecting client diagnostics, signaling, SFU, TURN, and recorder logs per STD-RTC v1.2.
 */
export function generateSessionCorrelationId(): string {
  return `scid_${crypto.randomBytes(8).toString('hex')}`;
}

export function isValidSessionCorrelationId(value: unknown): value is string {
  return typeof value === 'string' && CORRELATION_ID_REGEX.test(value.trim());
}

/**
 * Returns the first valid incoming correlation ID from headers/body/token, or generates a fresh one.
 */
export function resolveSessionCorrelationId(
  ...candidates: Array<unknown>
): string {
  for (const candidate of candidates) {
    if (Array.isArray(candidate) && candidate.length > 0 && isValidSessionCorrelationId(candidate[0])) {
      return candidate[0].trim();
    }
    if (isValidSessionCorrelationId(candidate)) {
      return candidate.trim();
    }
  }
  return generateSessionCorrelationId();
}
