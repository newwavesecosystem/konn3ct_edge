const SENSITIVE_KEY_PATTERN =
  /^(email|ownerEmail|userEmail|password|passwd|secret|token|botToken|accessToken|refreshToken|authorization|cookie|set-cookie|credential|apiKey|x-api-key|ip|clientIp|remoteAddress)$/i;

const EMAIL_VALUE_REGEX = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const BEARER_TOKEN_REGEX = /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi;
const JWT_REGEX = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;

export function scrubStringPii(input: string): string {
  return input
    .replace(BEARER_TOKEN_REGEX, 'Bearer [REDACTED]')
    .replace(JWT_REGEX, '[REDACTED_JWT]')
    .replace(EMAIL_VALUE_REGEX, '[REDACTED_EMAIL]');
}

/**
 * Recursively scrubs PII and secrets from diagnostic telemetry objects before S3/log persistence
 * per STD-RTC v1.2 (RTC12-SEC-001 / diagnostic privacy sign-off).
 */
export function scrubPii<T>(value: T, depth = 0): T {
  if (depth > 8 || value === null || value === undefined) return value;

  if (typeof value === 'string') {
    return scrubStringPii(value) as unknown as T;
  }

  if (Array.isArray(value)) {
    return value.map((item) => scrubPii(item, depth + 1)) as unknown as T;
  }

  if (typeof value === 'object') {
    if (value instanceof Date) return value;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = scrubPii(v, depth + 1);
      }
    }
    return out as T;
  }

  return value;
}
