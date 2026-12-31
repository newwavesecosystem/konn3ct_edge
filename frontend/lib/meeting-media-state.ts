/**
 * Reconciled Meeting Media & Customer-Status Model (HF003.5 / CTO Architecture §5).
 *
 * Derives customer-facing adaptation notices from actual reconciled media state
 * (network condition, incoming camera state, outgoing camera state, screen sharing,
 * and recovery progress) rather than degradationStage alone.
 */

export type NetworkConditionState = 'normal' | 'fair' | 'poor' | 'critical' | 'disconnected';
export type IncomingVideoState = 'active' | 'degraded' | 'suspended' | 'stalled' | 'recovering';
export type OutgoingVideoState = 'active' | 'degraded' | 'suspended' | 'user_disabled' | 'recovering';
export type SuspensionReason = 'network' | 'user' | 'moderator' | 'technical_failure' | null;

export interface ReconciledMeetingMediaState {
  networkCondition: NetworkConditionState;
  incomingVideo: IncomingVideoState;
  outgoingVideo: OutgoingVideoState;
  screenShareActive: boolean;
  suspensionReason: SuspensionReason;
  recoveryInProgress: boolean;
  shouldShowNotice: boolean;
  noticeText: string | null;
}

export interface MeetingMediaReconcileInput {
  degradationStage: 'normal' | 'audio_only' | 'transcript_only' | 'disconnected';
  manualAudioOnlyMode: boolean;
  localCameraOn: boolean;
  localCameraHasTrack: boolean;
  localVideoSuspendedByNetwork: boolean;
  hasRemoteCameraParticipants: boolean;
  hasUnconfirmedRemoteVideo: boolean;
  screenShareActive: boolean;
  bannerDismissed: boolean;
}

export function reconcileMeetingMediaState(input: MeetingMediaReconcileInput): ReconciledMeetingMediaState {
  const {
    degradationStage,
    manualAudioOnlyMode,
    localCameraOn,
    localCameraHasTrack,
    localVideoSuspendedByNetwork,
    hasRemoteCameraParticipants,
    hasUnconfirmedRemoteVideo,
    screenShareActive,
    bannerDismissed,
  } = input;

  const networkCondition: NetworkConditionState =
    degradationStage === 'disconnected'
      ? 'disconnected'
      : degradationStage === 'transcript_only' || degradationStage === 'audio_only' || localVideoSuspendedByNetwork
        ? 'critical'
        : hasUnconfirmedRemoteVideo
          ? 'poor'
          : 'normal';

  const outgoingVideo: OutgoingVideoState = localVideoSuspendedByNetwork
    ? 'suspended'
    : manualAudioOnlyMode || !localCameraOn || !localCameraHasTrack
      ? 'user_disabled'
      : 'active';

  const incomingSuspendedByAudioOnly =
    (degradationStage === 'audio_only' || degradationStage === 'transcript_only' || manualAudioOnlyMode) &&
    (hasRemoteCameraParticipants || (!screenShareActive && !localVideoSuspendedByNetwork));

  const incomingVideo: IncomingVideoState = incomingSuspendedByAudioOnly
    ? 'suspended'
    : hasUnconfirmedRemoteVideo
      ? 'recovering'
      : 'active';

  const suspensionReason: SuspensionReason = manualAudioOnlyMode
    ? 'user'
    : localVideoSuspendedByNetwork || degradationStage === 'audio_only' || degradationStage === 'transcript_only'
      ? 'network'
      : null;

  const recoveryInProgress = incomingVideo === 'recovering' && degradationStage === 'normal';

  const hasPausedCameraWhileScreenSharing =
    !screenShareActive || hasRemoteCameraParticipants || localVideoSuspendedByNetwork;

  const isCameraSuspended =
    (degradationStage === 'audio_only' || localVideoSuspendedByNetwork) &&
    hasPausedCameraWhileScreenSharing;

  if (!isCameraSuspended || bannerDismissed || degradationStage === 'transcript_only' || degradationStage === 'disconnected') {
    return {
      networkCondition,
      incomingVideo,
      outgoingVideo,
      screenShareActive,
      suspensionReason,
      recoveryInProgress,
      shouldShowNotice: false,
      noticeText: null,
    };
  }

  let noticeText: string;
  if (screenShareActive) {
    // E09: Differentiate active screen sharing while camera video is paused
    noticeText = 'Camera video paused. Screen sharing continues.';
  } else if (outgoingVideo === 'suspended' && incomingVideo !== 'suspended') {
    // E07 upload-only degradation: outgoing camera paused, incoming video still active
    noticeText = "We've paused your camera video to protect your audio.";
  } else if (incomingVideo === 'suspended' && outgoingVideo === 'active') {
    // E07 download-only degradation: incoming camera paused, local camera still active
    noticeText = "We've paused incoming video to keep your audio clear.";
  } else {
    // E03 / E09: Both directions or full Audio-Only Mode
    noticeText = 'Audio-Only Mode — Camera video paused to keep your audio clear.';
  }

  return {
    networkCondition,
    incomingVideo,
    outgoingVideo,
    screenShareActive,
    suspensionReason,
    recoveryInProgress,
    shouldShowNotice: true,
    noticeText,
  };
}
