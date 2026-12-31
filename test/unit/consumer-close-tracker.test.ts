import { describe, it, expect, beforeEach } from 'vitest';
import {
  markConsumerRecentlyClosed,
  isRecentlyClosedConsumer,
  __resetRecentlyClosedConsumersForTests,
} from '../../src/signaling/consumer-close-tracker';

describe('consumer-close-tracker', () => {
  beforeEach(() => {
    __resetRecentlyClosedConsumersForTests();
  });

  it('tracks recently closed consumer IDs until the 10s TTL expires', () => {
    markConsumerRecentlyClosed('cons-abc', 0);

    expect(isRecentlyClosedConsumer('cons-abc', 0)).toBe(true);
    expect(isRecentlyClosedConsumer('cons-abc', 9_999)).toBe(true);
    expect(isRecentlyClosedConsumer('cons-abc', 10_001)).toBe(false);
    // Removed after expiry so subsequent checks at earlier timestamps also return false
    expect(isRecentlyClosedConsumer('cons-abc', 5_000)).toBe(false);
  });

  it('returns false for unknown, empty, null, or undefined consumer IDs', () => {
    markConsumerRecentlyClosed('', 0);
    expect(isRecentlyClosedConsumer('', 0)).toBe(false);
    expect(isRecentlyClosedConsumer(undefined, 0)).toBe(false);
    expect(isRecentlyClosedConsumer(null, 0)).toBe(false);
    expect(isRecentlyClosedConsumer('cons-never-closed', 0)).toBe(false);
  });

  it('clears tracked entries on __resetRecentlyClosedConsumersForTests()', () => {
    markConsumerRecentlyClosed('cons-reset', 1_000);
    expect(isRecentlyClosedConsumer('cons-reset', 1_500)).toBe(true);

    __resetRecentlyClosedConsumersForTests();
    expect(isRecentlyClosedConsumer('cons-reset', 1_500)).toBe(false);
  });
});
