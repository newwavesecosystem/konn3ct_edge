import { describe, it, expect } from 'vitest';
import {
  classifyAudioFault,
  AudioHealthSnapshot,
} from '../audio-fault-discriminator';

function baseSnapshot(overrides: Partial<AudioHealthSnapshot> = {}): AudioHealthSnapshot {
  return {
    isConnected: true,
    isMuted: false,
    micError: null,
    audioPlaybackError: false,
    sendTransportState: 'connected',
    recvTransportState: 'connected',
    rawTrackReadyState: 'live',
    rawTrackMuted: false,
    audioProducerPaused: false,
    audioProducerActive: true,
    activeRemoteAudioConsumerCount: 1,
    audioContextState: 'running',
    audioElements: [
      {
        id: 'remote-1',
        paused: false,
        readyState: 4,
        muted: false,
        volume: 1,
        hasLiveTrack: true,
        errorCode: null,
      },
    ],
    outboundZeroPacketTicks: 0,
    inboundZeroPacketTicks: 0,
    captureSilenceTicks: 0,
    ...overrides,
  };
}

describe('STD-RTC v1.2 6-Domain Audio Fault Discriminator', () => {
  it('returns HEALTHY when audio tracks, RTP, and playback elements are active', () => {
    const res = classifyAudioFault(baseSnapshot());
    expect(res.domain).toBe('HEALTHY');
    expect(res.isUnmutedButSilent).toBe(false);
    expect(res.isAudioRtpDead).toBe(false);
    expect(res.needsResumeAudio).toBe(false);
  });

  it('detects Domain 1: HARDWARE_OS_PERMISSION when micError is present', () => {
    const res = classifyAudioFault(
      baseSnapshot({ micError: { name: 'NotAllowedError', message: 'Permission denied' } })
    );
    expect(res.domain).toBe('HARDWARE_OS_PERMISSION');
    expect(res.severity).toBe('critical');
  });

  it('detects Domain 2: OUTPUT_AUTOPLAY_OR_AUDIOCONTEXT_SUSPENDED on paused remote <audio> or suspended AudioContext', () => {
    const resPausedEl = classifyAudioFault(
      baseSnapshot({
        audioElements: [
          {
            id: 'remote-1',
            paused: true,
            readyState: 2,
            muted: false,
            volume: 1,
            hasLiveTrack: true,
            errorCode: null,
          },
        ],
      })
    );
    expect(resPausedEl.domain).toBe('OUTPUT_AUTOPLAY_OR_AUDIOCONTEXT_SUSPENDED');
    expect(resPausedEl.needsResumeAudio).toBe(true);

    const resSuspendedCtx = classifyAudioFault(
      baseSnapshot({ audioContextState: 'suspended' })
    );
    expect(resSuspendedCtx.domain).toBe('OUTPUT_AUTOPLAY_OR_AUDIOCONTEXT_SUSPENDED');
    expect(resSuspendedCtx.needsResumeAudio).toBe(true);
  });

  it('detects Domain 3: LOCAL_TRACK_MUTED_OR_ENDED when UI is unmuted but OS muted or ended track', () => {
    const res = classifyAudioFault(baseSnapshot({ rawTrackMuted: true }));
    expect(res.domain).toBe('LOCAL_TRACK_MUTED_OR_ENDED');
    expect(res.isUnmutedButSilent).toBe(true);
    expect(res.isAudioRtpDead).toBe(true);
  });

  it('detects Domain 4: OUTBOUND_RTP_STALL after 4 zero-packet ticks while unmuted', () => {
    const res = classifyAudioFault(baseSnapshot({ outboundZeroPacketTicks: 4 }));
    expect(res.domain).toBe('OUTBOUND_RTP_STALL');
    expect(res.isUnmutedButSilent).toBe(true);
    expect(res.isAudioRtpDead).toBe(true);
  });

  it('detects Domain 5: INBOUND_RTP_STALL after 4 zero-packet ticks with active remote audio consumers', () => {
    const res = classifyAudioFault(baseSnapshot({ inboundZeroPacketTicks: 4 }));
    expect(res.domain).toBe('INBOUND_RTP_STALL');
    expect(res.isAudioRtpDead).toBe(true);
  });

  it('detects Domain 6: CAPTURE_SILENCE after 5 silent energy ticks while unmuted', () => {
    const res = classifyAudioFault(baseSnapshot({ captureSilenceTicks: 5 }));
    expect(res.domain).toBe('CAPTURE_SILENCE');
    expect(res.isUnmutedButSilent).toBe(true);
    expect(res.isAudioRtpDead).toBe(false);
  });
});
