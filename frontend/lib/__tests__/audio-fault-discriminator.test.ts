import { describe, it, expect } from 'vitest';
import {
  classifyAudioFault,
  countUnmutedRemoteAudioSources,
  resolveRemoteAudioConsumerMuteState,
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
    unmutedRemoteAudioSourceCount: 1,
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

  it('detects Domain 5: INBOUND_RTP_STALL after 4 zero-packet ticks with unmuted remote audio sources', () => {
    const res = classifyAudioFault(baseSnapshot({ inboundZeroPacketTicks: 4 }));
    expect(res.domain).toBe('INBOUND_RTP_STALL');
    expect(res.title).toBe("Can't hear others right now");
    expect(res.isAudioRtpDead).toBe(true);
  });

  it('returns HEALTHY when all remote audio sources are muted even with zero inbound packets', () => {
    const res = classifyAudioFault(
      baseSnapshot({
        inboundZeroPacketTicks: 10,
        unmutedRemoteAudioSourceCount: 0,
      })
    );
    expect(res.domain).toBe('HEALTHY');
    expect(res.isAudioRtpDead).toBe(false);
  });

  it('uses plain user-facing copy without technical jargon for INBOUND_RTP_STALL', () => {
    const res = classifyAudioFault(baseSnapshot({ inboundZeroPacketTicks: 4 }));
    expect(res.title).not.toMatch(/packet|rtp/i);
    expect(res.message).not.toMatch(/packet|rtp/i);
  });

  it('detects Domain 6: CAPTURE_SILENCE after 5 silent energy ticks while unmuted', () => {
    const res = classifyAudioFault(baseSnapshot({ captureSilenceTicks: 5 }));
    expect(res.domain).toBe('CAPTURE_SILENCE');
    expect(res.isUnmutedButSilent).toBe(true);
    expect(res.isAudioRtpDead).toBe(false);
  });

  it('uses plain non-technical copy across all user-facing fault domains', () => {
    const jargonPattern = /packet|rtp|outbound|inbound|track|\bOS\b|UI|input device|hardware/i;
    const overridesList: Array<Partial<AudioHealthSnapshot>> = [
      { audioContextState: 'suspended' },
      { rawTrackMuted: true },
      { outboundZeroPacketTicks: 4 },
      { inboundZeroPacketTicks: 4 },
      { captureSilenceTicks: 5 },
    ];

    for (const overrides of overridesList) {
      const res = classifyAudioFault(baseSnapshot(overrides));
      expect(res.title).not.toMatch(jargonPattern);
      expect(res.message).not.toMatch(jargonPattern);
    }
  });
});

describe('countUnmutedRemoteAudioSources', () => {
  it('returns 0 for null or empty participants', () => {
    expect(countUnmutedRemoteAudioSources(null, ['local-1'])).toBe(0);
    expect(countUnmutedRemoteAudioSources(undefined, ['local-1'])).toBe(0);
    expect(countUnmutedRemoteAudioSources([], ['local-1'])).toBe(0);
  });

  it('excludes local participants, muted participants, bots, and recorders', () => {
    const count = countUnmutedRemoteAudioSources(
      [
        { id: 'local-1', isMuted: false },
        { id: 'local-user-id', isMuted: false },
        { id: 'remote-muted', isMuted: true },
        { id: 'bot-1', isMuted: false, isBot: true },
        { id: 'rec-1', isMuted: false, isRecorder: true },
      ],
      ['local-1', 'local-user-id', null, undefined]
    );
    expect(count).toBe(0);
  });

  it('includes unmuted remote participants and muted participants sharing live screen audio', () => {
    const count = countUnmutedRemoteAudioSources(
      [
        { id: 'local-1', isMuted: false },
        { id: 'remote-unmuted', isMuted: false },
        {
          id: 'remote-screen-audio',
          isMuted: true,
          screenAudioTrack: { readyState: 'live' } as MediaStreamTrack,
        },
        {
          id: 'remote-ended-screen-audio',
          isMuted: true,
          screenAudioTrack: { readyState: 'ended' } as MediaStreamTrack,
        },
      ],
      ['local-1']
    );
    expect(count).toBe(2);
  });

  it('excludes participants matched by userId, system/recorder roles, or audioConnectionStatus=muted (matching ParticipantTile)', () => {
    const count = countUnmutedRemoteAudioSources(
      [
        // Local user where participantId changed on reconnect but userId matches
        { id: 'new-session-pid', userId: 'u-samuel', isMuted: false },
        // Headless recorder / bot matched via role or name (isSystemParticipant)
        { id: 'p-rec', userId: 'u-rec', name: 'Recording Bot', role: 'recorder', isMuted: false },
        { id: 'bot_qa_1', name: 'Bot', role: 'bot', isMuted: false },
        // Muted remote peers whose audioConnectionStatus is 'muted' even if isMuted drifted false
        { id: 'p-peer-1', userId: 'u-peer-1', isMuted: false, audioConnectionStatus: 'muted' },
        { id: 'p-peer-2', userId: 'u-peer-2', isMuted: true, audioConnectionStatus: 'muted' },
      ],
      ['old-session-pid', 'u-samuel']
    );
    expect(count).toBe(0);
  });

  it('never fires INBOUND_RTP_STALL when 7 muted remote peers are re-consumed with consumer.paused=false after republishMedia()', () => {
    // Reproduces the 8-participant live meeting regression where 7 remote peers are muted
    // (paused SFU audio producers, unpaused local SFU consumers per 688a34d) and only the
    // local speaker is unmuted.
    const mutedPeersAfterRepublish = Array.from({ length: 7 }, (_, i) => {
      const priorPeer = {
        id: `remote-${i + 1}`,
        userId: `u-remote-${i + 1}`,
        isMuted: true,
        audioConnectionStatus: 'muted',
      };
      // Simulate onNewConsumer attaching an unpaused SFU audio consumer (`consumer.paused === false`)
      // both with server `producerPaused: true` and with `producerPaused: undefined` fallback
      const producerPaused = i % 2 === 0 ? true : undefined;
      const nextIsMuted = resolveRemoteAudioConsumerMuteState(
        priorPeer.isMuted,
        priorPeer.audioConnectionStatus,
        producerPaused
      );
      return {
        ...priorPeer,
        isMuted: nextIsMuted,
      };
    });

    for (const peer of mutedPeersAfterRepublish) {
      expect(peer.isMuted).toBe(true);
    }

    const participants = [
      { id: 'p-local-speaker', userId: 'u-local-speaker', isMuted: false, audioConnectionStatus: 'connected' },
      ...mutedPeersAfterRepublish,
    ];

    const unmutedRemoteCount = countUnmutedRemoteAudioSources(participants, [
      'p-local-speaker',
      'u-local-speaker',
    ]);
    expect(unmutedRemoteCount).toBe(0);

    const diagnosis = classifyAudioFault(
      baseSnapshot({
        activeRemoteAudioConsumerCount: 7,
        unmutedRemoteAudioSourceCount: unmutedRemoteCount,
        inboundZeroPacketTicks: 12,
      })
    );
    expect(diagnosis.domain).toBe('HEALTHY');
    expect(diagnosis.isAudioRtpDead).toBe(false);
  });

  it('marks remote peer unmuted when server explicitly reports producerPaused=false on consume', () => {
    expect(resolveRemoteAudioConsumerMuteState(true, 'muted', false)).toBe(false);
    expect(resolveRemoteAudioConsumerMuteState(false, 'connected', true)).toBe(true);
    expect(resolveRemoteAudioConsumerMuteState(undefined, undefined, undefined)).toBe(true);
  });
});
