const CORRELATION_ID_REGEX = /^scid_[a-f0-9]{12,32}$/i;
const STORAGE_KEY_PREFIX = 'konn3ct:scid:';

export function isValidSessionCorrelationId(value: unknown): value is string {
  return typeof value === 'string' && CORRELATION_ID_REGEX.test(value.trim());
}

export function generateClientSessionCorrelationId(): string {
  const bytes = new Uint8Array(8);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `scid_${hex}`;
}

/**
 * Returns or persists a per-tab, per-room privacy-safe Session Correlation ID.
 */
export function getOrCreateSessionCorrelationId(roomSlug?: string | null): string {
  const key = `${STORAGE_KEY_PREFIX}${roomSlug || 'default'}`;
  if (typeof window !== 'undefined' && window.sessionStorage) {
    try {
      const existing = window.sessionStorage.getItem(key);
      if (isValidSessionCorrelationId(existing)) {
        return existing;
      }
      const created = generateClientSessionCorrelationId();
      window.sessionStorage.setItem(key, created);
      return created;
    } catch {
      // sessionStorage unavailable (private mode / SSR)
    }
  }
  return generateClientSessionCorrelationId();
}
