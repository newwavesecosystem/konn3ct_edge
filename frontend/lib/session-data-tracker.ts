export interface MediaDataUsageSnapshot {
  audioBytesSent: number;
  videoBytesSent: number;
  audioBytesReceived: number;
  videoBytesReceived: number;
  totalUploadBytes: number;
  totalDownloadBytes: number;
  totalBytes: number;
  uploadMB: number;
  downloadMB: number;
  totalMB: number;
  audioMB: number;
  videoMB: number;
  updatedAt: number;
}

export interface RtpByteReport {
  id: string;
  direction: 'outbound' | 'inbound';
  kind: 'audio' | 'video';
  bytes: number;
}

const BYTES_PER_MB = 1024 * 1024;
const STORAGE_KEY_PREFIX = 'konn3ct:media_usage:';

function roundMB(bytes: number): number {
  return Math.round((Math.max(0, bytes) / BYTES_PER_MB) * 100) / 100;
}

/**
 * Monotonic WebRTC media byte accumulator per STD-RTC v1.2 (RTC12-DATA).
 * Survives ICE restarts and transport recreations by tracking per-stream deltas.
 */
export class SessionDataTracker {
  private lastSeenByKey = new Map<string, number>();
  private audioBytesSent = 0;
  private videoBytesSent = 0;
  private audioBytesReceived = 0;
  private videoBytesReceived = 0;
  private updatedAt = Date.now();

  public ingestReports(reports: RtpByteReport[], nowMs: number = Date.now()): MediaDataUsageSnapshot {
    for (const r of reports) {
      if (!Number.isFinite(r.bytes) || r.bytes < 0) continue;
      const key = `${r.direction}:${r.kind}:${r.id}`;
      const prev = this.lastSeenByKey.get(key);
      let delta = 0;
      if (prev === undefined) {
        delta = r.bytes;
      } else if (r.bytes >= prev) {
        delta = r.bytes - prev;
      } else {
        // Counter reset after transport recreation / SSRC reuse
        delta = r.bytes;
      }
      this.lastSeenByKey.set(key, r.bytes);

      if (r.direction === 'outbound') {
        if (r.kind === 'audio') this.audioBytesSent += delta;
        else this.videoBytesSent += delta;
      } else {
        if (r.kind === 'audio') this.audioBytesReceived += delta;
        else this.videoBytesReceived += delta;
      }
    }

    this.updatedAt = nowMs;
    return this.getSnapshot();
  }

  public ingestStatsReports(
    sendStats: RTCStatsReport | null,
    recvStats: RTCStatsReport | null,
    nowMs: number = Date.now()
  ): MediaDataUsageSnapshot {
    const reports: RtpByteReport[] = [];

    if (sendStats) {
      sendStats.forEach((stat: any) => {
        if (stat.type === 'outbound-rtp' && typeof stat.bytesSent === 'number') {
          const kind = stat.kind === 'audio' || stat.mediaType === 'audio' ? 'audio' : 'video';
          reports.push({
            id: String(stat.id || stat.ssrc || kind),
            direction: 'outbound',
            kind,
            bytes: stat.bytesSent,
          });
        }
      });
    }

    if (recvStats) {
      recvStats.forEach((stat: any) => {
        if (stat.type === 'inbound-rtp' && typeof stat.bytesReceived === 'number') {
          const kind = stat.kind === 'audio' || stat.mediaType === 'audio' ? 'audio' : 'video';
          reports.push({
            id: String(stat.id || stat.ssrc || kind),
            direction: 'inbound',
            kind,
            bytes: stat.bytesReceived,
          });
        }
      });
    }

    return this.ingestReports(reports, nowMs);
  }

  public getSnapshot(): MediaDataUsageSnapshot {
    const totalUploadBytes = this.audioBytesSent + this.videoBytesSent;
    const totalDownloadBytes = this.audioBytesReceived + this.videoBytesReceived;
    const totalBytes = totalUploadBytes + totalDownloadBytes;
    const audioBytes = this.audioBytesSent + this.audioBytesReceived;
    const videoBytes = this.videoBytesSent + this.videoBytesReceived;

    return {
      audioBytesSent: this.audioBytesSent,
      videoBytesSent: this.videoBytesSent,
      audioBytesReceived: this.audioBytesReceived,
      videoBytesReceived: this.videoBytesReceived,
      totalUploadBytes,
      totalDownloadBytes,
      totalBytes,
      uploadMB: roundMB(totalUploadBytes),
      downloadMB: roundMB(totalDownloadBytes),
      totalMB: roundMB(totalBytes),
      audioMB: roundMB(audioBytes),
      videoMB: roundMB(videoBytes),
      updatedAt: this.updatedAt,
    };
  }
}

export function formatMB(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return '0.0 MB';
  return mb < 10 ? `${mb.toFixed(2)} MB` : `${mb.toFixed(1)} MB`;
}

export function saveSessionDataSnapshot(roomSlug: string, snapshot: MediaDataUsageSnapshot): void {
  if (typeof window === 'undefined' || !window.sessionStorage || !roomSlug) return;
  try {
    window.sessionStorage.setItem(`${STORAGE_KEY_PREFIX}${roomSlug}`, JSON.stringify(snapshot));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

export function loadSessionDataSnapshot(roomSlug: string): MediaDataUsageSnapshot | null {
  if (typeof window === 'undefined' || !window.sessionStorage || !roomSlug) return null;
  try {
    const raw = window.sessionStorage.getItem(`${STORAGE_KEY_PREFIX}${roomSlug}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (typeof parsed?.totalBytes === 'number') {
      return parsed as MediaDataUsageSnapshot;
    }
  } catch {
    // Ignore malformed JSON
  }
  return null;
}
