export type AudioFaultDomain =
  | 'HEALTHY'
  | 'HARDWARE_OS_PERMISSION'
  | 'OUTPUT_AUTOPLAY_OR_AUDIOCONTEXT_SUSPENDED'
  | 'LOCAL_TRACK_MUTED_OR_ENDED'
  | 'OUTBOUND_RTP_STALL'
  | 'INBOUND_RTP_STALL'
  | 'CAPTURE_SILENCE';

export interface AudioElementSnapshot {
  id: string;
  paused: boolean;
  readyState: number;
  muted: boolean;
  volume: number;
  hasLiveTrack: boolean;
  errorCode: number | null;
}

export interface AudioHealthSnapshot {
  isConnected: boolean;
  isMuted: boolean;
  micError: { name: string; message: string } | null;
  audioPlaybackError: boolean;
  sendTransportState?: string | null;
  recvTransportState?: string | null;
  rawTrackReadyState?: string | null;
  rawTrackMuted?: boolean | null;
  audioProducerPaused?: boolean | null;
  audioProducerActive?: boolean | null;
  activeRemoteAudioConsumerCount: number;
  audioContextState?: AudioContextState | 'unknown';
  audioElements: AudioElementSnapshot[];
  outboundZeroPacketTicks: number;
  inboundZeroPacketTicks: number;
  captureSilenceTicks: number;
}

export interface AudioFaultDiagnosis {
  domain: AudioFaultDomain;
  severity: 'none' | 'warning' | 'critical';
  title: string;
  message: string;
  actionLabel?: string;
  isUnmutedButSilent: boolean;
  isAudioRtpDead: boolean;
  needsResumeAudio: boolean;
}

const OUTBOUND_STALL_TICKS_THRESHOLD = 4; // ~8s at 2s poll
const INBOUND_STALL_TICKS_THRESHOLD = 4;  // ~8s at 2s poll
const CAPTURE_SILENCE_TICKS_THRESHOLD = 5; // ~10s at 2s poll

/**
 * Pure, stateless 6-domain audio fault discriminator per STD-RTC v1.2 (RTC12-AUD-001 to 005).
 * Strictly read-only classification — never mutates audio tracks, producers, or AudioContext.
 */
export function classifyAudioFault(snapshot: AudioHealthSnapshot): AudioFaultDiagnosis {
  // 1. Hardware / OS Permission fault
  if (snapshot.micError) {
    return {
      domain: 'HARDWARE_OS_PERMISSION',
      severity: 'critical',
      title: 'Microphone access blocked or unavailable',
      message: `${snapshot.micError.name}: ${snapshot.micError.message}`,
      actionLabel: 'Check Microphone Settings',
      isUnmutedButSilent: !snapshot.isMuted,
      isAudioRtpDead: false,
      needsResumeAudio: false,
    };
  }

  // 2. Output autoplay block or post-tab-switch AudioContext / <audio> suspension
  const hasPausedActiveAudioElement = snapshot.audioElements.some(
    (el) => el.hasLiveTrack && el.paused && !el.muted
  );
  const isAudioContextSuspended = snapshot.audioContextState === 'suspended';

  if (snapshot.audioPlaybackError || hasPausedActiveAudioElement || isAudioContextSuspended) {
    return {
      domain: 'OUTPUT_AUTOPLAY_OR_AUDIOCONTEXT_SUSPENDED',
      severity: 'critical',
      title: 'Audio playback is paused by your browser',
      message: 'Click Resume Audio to restore incoming meeting audio.',
      actionLabel: 'Resume Audio',
      isUnmutedButSilent: false,
      isAudioRtpDead: false,
      needsResumeAudio: true,
    };
  }

  if (!snapshot.isConnected) {
    return {
      domain: 'HEALTHY',
      severity: 'none',
      title: 'Audio healthy',
      message: '',
      isUnmutedButSilent: false,
      isAudioRtpDead: false,
      needsResumeAudio: false,
    };
  }

  // 3. Local track muted by OS/hardware or ended while UI says Unmuted
  if (
    !snapshot.isMuted &&
    (snapshot.rawTrackReadyState === 'ended' ||
      snapshot.rawTrackMuted === true ||
      (snapshot.audioProducerActive && snapshot.audioProducerPaused === true))
  ) {
    return {
      domain: 'LOCAL_TRACK_MUTED_OR_ENDED',
      severity: 'critical',
      title: 'Microphone muted by system or disconnected',
      message: 'Your UI shows unmuted, but your OS or microphone track is not supplying audio.',
      actionLabel: 'Switch or Re-enable Mic',
      isUnmutedButSilent: true,
      isAudioRtpDead: true,
      needsResumeAudio: false,
    };
  }

  // 4. Outbound audio RTP stall while UI says Unmuted & sendTransport is connected
  if (
    !snapshot.isMuted &&
    snapshot.sendTransportState === 'connected' &&
    snapshot.audioProducerActive &&
    snapshot.audioProducerPaused === false &&
    snapshot.outboundZeroPacketTicks >= OUTBOUND_STALL_TICKS_THRESHOLD
  ) {
    return {
      domain: 'OUTBOUND_RTP_STALL',
      severity: 'critical',
      title: 'No outbound audio packets flowing',
      message: 'You appear unmuted and connected, but zero audio packets are leaving your browser.',
      actionLabel: 'Check Network / Mic',
      isUnmutedButSilent: true,
      isAudioRtpDead: true,
      needsResumeAudio: false,
    };
  }

  // 5. Inbound audio RTP stall while remote audio consumers are active & recvTransport is connected
  if (
    snapshot.recvTransportState === 'connected' &&
    snapshot.activeRemoteAudioConsumerCount > 0 &&
    snapshot.inboundZeroPacketTicks >= INBOUND_STALL_TICKS_THRESHOLD
  ) {
    return {
      domain: 'INBOUND_RTP_STALL',
      severity: 'warning',
      title: 'No incoming audio packets received',
      message: 'Connected to the room, but incoming audio packets have stalled.',
      actionLabel: 'Check Network',
      isUnmutedButSilent: false,
      isAudioRtpDead: true,
      needsResumeAudio: false,
    };
  }

  // 6. Capture silence (track live & RTP flowing, but zero microphone audio energy)
  if (
    !snapshot.isMuted &&
    snapshot.audioProducerActive &&
    snapshot.audioProducerPaused === false &&
    snapshot.captureSilenceTicks >= CAPTURE_SILENCE_TICKS_THRESHOLD
  ) {
    return {
      domain: 'CAPTURE_SILENCE',
      severity: 'warning',
      title: 'Microphone is silent',
      message: 'Your microphone is active, but no sound is being picked up. Check your input device or hardware mute switch.',
      actionLabel: 'Check Audio Input',
      isUnmutedButSilent: true,
      isAudioRtpDead: false,
      needsResumeAudio: false,
    };
  }

  return {
    domain: 'HEALTHY',
    severity: 'none',
    title: 'Audio healthy',
    message: '',
    isUnmutedButSilent: false,
    isAudioRtpDead: false,
    needsResumeAudio: false,
  };
}
