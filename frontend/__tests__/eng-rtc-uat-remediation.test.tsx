/**
 * HF003.5 CTO UAT Remediation & ENG-RTC Regression Pack (Suites A–I)
 *
 * Covers E03 (no unexplained black screen / missing notice), E07 (asymmetric upload/download
 * directional notices & adaptation), E09 (differentiated screen-share vs camera Audio-Only
 * notice & truthful status), and ENG-RTC-016..021 / ENG-RTC-055..068.
 */
import { describe, it, expect } from 'vitest';
import { reconcileMeetingMediaState, type MeetingMediaReconcileInput } from '../lib/meeting-media-state';

function makeBaseInput(overrides: Partial<MeetingMediaReconcileInput> = {}): MeetingMediaReconcileInput {
  return {
    degradationStage: 'normal',
    manualAudioOnlyMode: false,
    localCameraOn: true,
    localCameraHasTrack: true,
    localVideoSuspendedByNetwork: false,
    hasRemoteCameraParticipants: true,
    hasUnconfirmedRemoteVideo: false,
    screenShareActive: false,
    bannerDismissed: false,
    ...overrides,
  };
}

describe('HF003.5 CTO UAT Remediation — Reconciled MeetingMediaState (E03, E07, E09)', () => {
  it('ENG-RTC-001 / ENG-RTC-016 (Healthy Normal): hides adaptation notice when incoming & outgoing video are active', () => {
    const state = reconcileMeetingMediaState(makeBaseInput());
    expect(state.networkCondition).toBe('normal');
    expect(state.incomingVideo).toBe('active');
    expect(state.outgoingVideo).toBe('active');
    expect(state.shouldShowNotice).toBe(false);
    expect(state.noticeText).toBeNull();
  });

  it('ENG-RTC-017 (E09 — Screen Share active during Audio-Only Mode): differentiates camera suspension from active screen sharing', () => {
    const state = reconcileMeetingMediaState(
      makeBaseInput({
        degradationStage: 'audio_only',
        screenShareActive: true,
      })
    );
    expect(state.screenShareActive).toBe(true);
    expect(state.shouldShowNotice).toBe(true);
    expect(state.noticeText).toBe('Camera video paused. Screen sharing continues.');
  });

  it('ENG-RTC-018 (E07 Download-Only): reports incoming video paused while local camera remains active', () => {
    const state = reconcileMeetingMediaState(
      makeBaseInput({
        degradationStage: 'audio_only',
        localCameraOn: true,
        localCameraHasTrack: true,
        localVideoSuspendedByNetwork: false,
        hasRemoteCameraParticipants: true,
      })
    );
    expect(state.incomingVideo).toBe('suspended');
    expect(state.outgoingVideo).toBe('active');
    expect(state.shouldShowNotice).toBe(true);
    expect(state.noticeText).toBe("We've paused incoming video to keep your audio clear.");
  });

  it('ENG-RTC-019 / E03 (Upload-Only / Local Camera Paused by Network): displays outgoing camera notice even if degradationStage is normal/cooldown', () => {
    const state = reconcileMeetingMediaState(
      makeBaseInput({
        degradationStage: 'normal',
        localCameraOn: false,
        localVideoSuspendedByNetwork: true,
        hasRemoteCameraParticipants: true,
      })
    );
    expect(state.outgoingVideo).toBe('suspended');
    expect(state.incomingVideo).toBe('active');
    expect(state.suspensionReason).toBe('network');
    expect(state.shouldShowNotice).toBe(true);
    expect(state.noticeText).toBe("We've paused your camera video to protect your audio.");
  });

  it('ENG-RTC-020 (E03 / E09 Both Directions Suspended): displays full Audio-Only camera notice', () => {
    const state = reconcileMeetingMediaState(
      makeBaseInput({
        degradationStage: 'audio_only',
        localCameraOn: false,
        localVideoSuspendedByNetwork: true,
        hasRemoteCameraParticipants: true,
      })
    );
    expect(state.incomingVideo).toBe('suspended');
    expect(state.outgoingVideo).toBe('suspended');
    expect(state.shouldShowNotice).toBe(true);
    expect(state.noticeText).toBe('Audio-Only Mode — Camera video paused to keep your audio clear.');
  });

  it('ENG-RTC-021 (Manually disabled camera): marks outgoingVideo as user_disabled without triggering false network notice', () => {
    const state = reconcileMeetingMediaState(
      makeBaseInput({
        degradationStage: 'normal',
        localCameraOn: false,
        localCameraHasTrack: false,
        localVideoSuspendedByNetwork: false,
      })
    );
    expect(state.outgoingVideo).toBe('user_disabled');
    expect(state.shouldShowNotice).toBe(false);
    expect(state.noticeText).toBeNull();
  });

  it('ENG-RTC-057 / ENG-RTC-058 (Dismiss action): hides notice when dismissed without altering underlying media suspension state', () => {
    const state = reconcileMeetingMediaState(
      makeBaseInput({
        degradationStage: 'audio_only',
        bannerDismissed: true,
      })
    );
    expect(state.incomingVideo).toBe('suspended');
    expect(state.shouldShowNotice).toBe(false);
    expect(state.noticeText).toBeNull();
  });

  it('ENG-RTC-006 / CX-02 (Recovering remote video): flags recoveryInProgress when normal stage has unconfirmed remote video', () => {
    const state = reconcileMeetingMediaState(
      makeBaseInput({
        degradationStage: 'normal',
        hasUnconfirmedRemoteVideo: true,
      })
    );
    expect(state.incomingVideo).toBe('recovering');
    expect(state.recoveryInProgress).toBe(true);
    expect(state.shouldShowNotice).toBe(false);
  });

  it('ENG-RTC-NET-15S (Uplink CRITICAL vs republishMedia race): prevents networkMonitor from pausing freshly republished camera producer mid-republish', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const webrtcSrc = fs.readFileSync(path.resolve(__dirname, '../lib/webrtc.ts'), 'utf8');

    // 1. networkMonitor local webcam uplink pause must be gated by !this.isRepublishing
    expect(webrtcSrc).toContain(
      'if (!this.isRepublishing && this.localVideoProducer && !this.localVideoProducer.closed)'
    );

    // 2. republishMedia must reset adaptationController at the start AND after recovery
    const resetMatches = webrtcSrc.match(/this\.adaptationController\?\.resetForFreshTransports\?\.\(performance\.now\(\)\);/g) || [];
    expect(resetMatches.length).toBeGreaterThanOrEqual(2);

    // 3. After resetting cameraSuppressedByNetwork = false, any orphaned paused video producer must be resumed when user wants camera ON
    expect(webrtcSrc).toMatch(/this\.localVideoProducer\.paused\s*&&\s*!isVideoPaused\s*&&\s*this\.desiredCameraOn/);
  });
});
