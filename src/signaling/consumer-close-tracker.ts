const RECENTLY_CLOSED_TTL_MS = 10_000;
const recentlyClosed = new Map<string, number>();

export function markConsumerRecentlyClosed(consumerId: string, nowMs: number = Date.now()): void {
  if (!consumerId) return;
  recentlyClosed.set(consumerId, nowMs);
  if (recentlyClosed.size > 2000) {
    for (const [id, ts] of recentlyClosed) {
      if (nowMs - ts > RECENTLY_CLOSED_TTL_MS) {
        recentlyClosed.delete(id);
      }
    }
  }
}

export function isRecentlyClosedConsumer(consumerId: string | undefined | null, nowMs: number = Date.now()): boolean {
  if (!consumerId) return false;
  const ts = recentlyClosed.get(consumerId);
  if (ts === undefined) return false;
  if (nowMs - ts > RECENTLY_CLOSED_TTL_MS) {
    recentlyClosed.delete(consumerId);
    return false;
  }
  return true;
}

export function __resetRecentlyClosedConsumersForTests(): void {
  recentlyClosed.clear();
}
