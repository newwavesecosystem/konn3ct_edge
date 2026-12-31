import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('../../src/media/transcriber', () => ({
  startAudioTranscription: vi.fn(),
  stopAudioTranscription: vi.fn(),
  pauseAudioTranscription: vi.fn(),
  resumeAudioTranscription: vi.fn(),
}));

import { collectSfuQaTelemetrySnapshot, producers } from '../../src/media/sfu';

describe('HF003.1 Authorized Staging SFU QA Telemetry Snapshot (KV12-11 PII-free)', () => {
  afterEach(() => {
    producers.delete('qa-prod-audio-1');
    producers.delete('qa-prod-closed-2');
    vi.restoreAllMocks();
  });

  it('collects producer SSRC, RTP packet counts, and bitrate with zero PII fields and skips closed producers', async () => {
    producers.set('qa-prod-audio-1', {
      id: 'qa-prod-audio-1',
      kind: 'audio',
      paused: false,
      getStats: vi.fn().mockResolvedValue([
        {
          type: 'inbound-rtp',
          ssrc: 12345678,
          packetCount: 412,
          packetsLost: 2,
          bitrate: 32000,
        },
      ]),
    } as any);

    producers.set('qa-prod-closed-2', {
      id: 'qa-prod-closed-2',
      kind: 'video',
      paused: false,
      getStats: vi.fn().mockRejectedValue(new Error('Producer closed')),
    } as any);

    const snapshot = await collectSfuQaTelemetrySnapshot();

    expect(snapshot.event).toBe('sfu_qa_rtp_snapshot');
    expect(typeof snapshot.timestamp).toBe('string');
    const audioEntry = snapshot.producers.find((p) => p.id === 'qa-prod-audio-1');
    expect(audioEntry).toEqual({
      id: 'qa-prod-audio-1',
      kind: 'audio',
      paused: false,
      ssrc: 12345678,
      packetsReceived: 412,
      packetsLost: 2,
      bitrate: 32000,
    });
    expect(snapshot.producers.find((p) => p.id === 'qa-prod-closed-2')).toBeUndefined();
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain('email');
    expect(serialized).not.toContain('token');
  });
});
