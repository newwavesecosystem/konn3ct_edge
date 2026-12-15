import { describe, it, expect } from 'vitest';
import {
  generateSessionCorrelationId,
  isValidSessionCorrelationId,
  resolveSessionCorrelationId,
} from '../../src/utils/correlation';
import { generateTurnCredentials } from '../../src/services/TurnCredentialService';

describe('STD-RTC v1.2 Privacy-Safe Session Correlation ID', () => {
  it('generates valid opaque scid_ correlation IDs without PII', () => {
    const id1 = generateSessionCorrelationId();
    const id2 = generateSessionCorrelationId();

    expect(id1).toMatch(/^scid_[a-f0-9]{16}$/);
    expect(isValidSessionCorrelationId(id1)).toBe(true);
    expect(id1).not.toBe(id2);
  });

  it('resolves valid incoming correlation IDs and rejects malformed ones', () => {
    const valid = 'scid_0123456789abcdef';
    expect(resolveSessionCorrelationId(undefined, 'bad-value', valid)).toBe(valid);
    expect(resolveSessionCorrelationId(['scid_fedcba9876543210'])).toBe('scid_fedcba9876543210');

    const fallback = resolveSessionCorrelationId('user@example.com', '12345');
    expect(isValidSessionCorrelationId(fallback)).toBe(true);
    expect(fallback).not.toContain('user@example.com');
  });

  it('uses sessionCorrelationId as opaque TURN username instead of raw userId when provided', () => {
    const scid = 'scid_aabbccddeeff0011';
    const bundle = generateTurnCredentials('sensitive-user-email@example.com', {
      secret: 'super-secret-turn-key-for-testing-32chars!',
      sessionCorrelationId: scid,
    });

    expect(bundle.sessionCorrelationId).toBe(scid);
    expect(bundle.iceServers[0].username).toMatch(new RegExp(`:\\Q${scid}\\E$`.replace('\\Q', '').replace('\\E', '')));
    expect(bundle.iceServers[0].username).not.toContain('sensitive-user-email');
  });
});
