import { describe, it, expect, vi } from 'vitest';
import { scrubPii } from '../../src/logger/piiScrubber';
import { resolveRetentionDays } from '../../src/services/RetentionPurgeService';

describe('STD-RTC v1.2 PII Scrubber & Diagnostic Retention (RTC12-SEC)', () => {
  it('redacts sensitive keys, inline emails, Bearer tokens, and JWTs recursively', () => {
    const raw = {
      email: 'alice@example.com',
      ip: '192.168.1.5',
      authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc1234567890',
      nested: {
        message: 'User bob@company.org connected with Bearer supersecret123',
        safeField: 'scid_0123456789abcdef',
      },
    };

    const scrubbed = scrubPii(raw);
    expect(scrubbed.email).toBe('[REDACTED]');
    expect(scrubbed.ip).toBe('[REDACTED]');
    expect(scrubbed.authorization).toBe('[REDACTED]');
    expect(scrubbed.nested.message).not.toContain('bob@company.org');
    expect(scrubbed.nested.message).not.toContain('supersecret123');
    expect(scrubbed.nested.safeField).toBe('scid_0123456789abcdef');
  });

  it('clamps diagnostic retention window strictly between 14 and 30 days', () => {
    expect(resolveRetentionDays(5)).toBe(14);
    expect(resolveRetentionDays(14)).toBe(14);
    expect(resolveRetentionDays(21)).toBe(21);
    expect(resolveRetentionDays(90)).toBe(30);
    expect(resolveRetentionDays(undefined)).toBe(30);
  });
});
