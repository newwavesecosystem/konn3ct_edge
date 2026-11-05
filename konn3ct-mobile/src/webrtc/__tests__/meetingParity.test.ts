import { describe, it, expect, beforeEach } from 'vitest';
import { NetworkAdaptationController } from '../NetworkAdaptationController';
import { useMeetingStore, getParticipantIdentityKey } from '../../store/useMeetingStore';

describe('Mobile Meeting Parity — NetworkAdaptationController', () => {
  let controller: NetworkAdaptationController;

  beforeEach(() => {
    controller = new NetworkAdaptationController({
      downgradeConfirmWindowMs: 1000,
      upgradeHoldWindowMs: 2000,
    });
  });

  it('starts in GOOD tier and transitions to POOR/CRITICAL under sustained packet loss', () => {
    expect(controller.getUplinkStats().tier).toBe('GOOD');
    expect(controller.getDownlinkStats().tier).toBe('GOOD');
    expect(controller.getOverallQualityIndicator()).toBe('good');

    const baseNow = 10000;
    for (let i = 0; i < 5; i++) {
      controller.ingestDownlinkSample({
        rttMs: 550,
        packetLossPercent: 20,
        jitterMs: 95,
        availableBitrateBps: 100000,
        now: baseNow + i * 1000,
      });
    }

    const dl = controller.getDownlinkStats();
    expect(['POOR', 'CRITICAL']).toContain(dl.tier);
    expect(controller.getOverallQualityIndicator()).toBe('poor_network');
  });

  it('recovers from CRITICAL back to GOOD/FAIR after sustained healthy samples beyond upgradeHoldWindowMs', () => {
    const baseNow = 10000;
    for (let i = 0; i < 5; i++) {
      controller.ingestDownlinkSample({
        rttMs: 650,
        packetLossPercent: 25,
        jitterMs: 110,
        availableBitrateBps: 50000,
        now: baseNow + i * 1000,
      });
    }
    expect(controller.getDownlinkStats().tier).toBe('CRITICAL');

    for (let i = 1; i <= 12; i++) {
      controller.ingestDownlinkSample({
        rttMs: 25,
        packetLossPercent: 0,
        jitterMs: 3,
        availableBitrateBps: 2500000,
        now: baseNow + 5000 + i * 1000,
      });
    }
    expect(['GOOD', 'FAIR']).toContain(controller.getDownlinkStats().tier);
  });

  it('protects audio and screen share consumers while pausing non-speaker cameras in CRITICAL downlink', () => {
    controller.registerConsumer({
      consumerId: 'c-audio-1',
      producerId: 'p-audio-1',
      participantId: 'user-1',
      kind: 'audio',
      source: 'audio',
      isViewportVisible: true,
      isActiveSpeaker: false,
      isPinned: false,
      isRecentSpeaker: false,
      userPaused: false,
    });
    controller.registerConsumer({
      consumerId: 'c-screen-1',
      producerId: 'p-screen-1',
      participantId: 'user-1',
      kind: 'video',
      source: 'screen',
      isViewportVisible: true,
      isActiveSpeaker: false,
      isPinned: true,
      isRecentSpeaker: false,
      userPaused: false,
    });
    controller.registerConsumer({
      consumerId: 'c-cam-speaker',
      producerId: 'p-cam-speaker',
      participantId: 'user-2',
      kind: 'video',
      source: 'camera',
      isViewportVisible: true,
      isActiveSpeaker: true,
      isPinned: false,
      isRecentSpeaker: true,
      userPaused: false,
    });
    controller.registerConsumer({
      consumerId: 'c-cam-idle',
      producerId: 'p-cam-idle',
      participantId: 'user-3',
      kind: 'video',
      source: 'camera',
      isViewportVisible: true,
      isActiveSpeaker: false,
      isPinned: false,
      isRecentSpeaker: false,
      userPaused: false,
    });

    controller.markActiveSpeakers(['user-2'], 10000);

    const baseNow = 10000;
    const emittedActions: any[] = [];
    for (let i = 0; i < 5; i++) {
      const stepActions = controller.ingestDownlinkSample({
        rttMs: 600,
        packetLossPercent: 25,
        jitterMs: 120,
        availableBitrateBps: 45000,
        now: baseNow + i * 1000,
      });
      emittedActions.push(...stepActions);
    }

    const audioAction = emittedActions.find((a) => a.consumerId === 'c-audio-1');
    expect(audioAction?.paused).not.toBe(true);
    const idleCamAction = emittedActions.find((a) => a.consumerId === 'c-cam-idle' && a.paused === true);
    expect(idleCamAction?.paused).toBe(true);
  });

  it('computes uplink camera suppression in CRITICAL tier and resets cleanly', () => {
    const baseNow = 10000;
    let lastAction = null;
    for (let i = 0; i < 5; i++) {
      const action = controller.ingestUplinkSample({
        rttMs: 650,
        packetLossPercent: 22,
        jitterMs: 110,
        availableBitrateBps: 40000,
        now: baseNow + i * 1000,
      });
      if (action) lastAction = action;
    }
    expect(lastAction?.suppressCamera).toBe(true);
    expect(controller.getCurrentStats().cameraSuppressedByNetwork).toBe(true);

    controller.reset();
    expect(controller.getUplinkStats().tier).toBe('GOOD');
    expect(controller.getDownlinkStats().tier).toBe('GOOD');
    expect(controller.getCurrentStats().cameraSuppressedByNetwork).toBe(false);
  });
});

describe('Mobile Meeting Parity — useMeetingStore', () => {
  beforeEach(() => {
    useMeetingStore.getState().reset();
  });

  it('normalizes participant identity keys across guests and authenticated users', () => {
    expect(getParticipantIdentityKey(undefined)).toBe('guest:unknown');
    expect(getParticipantIdentityKey('guest-abc')).toBe('guest:abc');
    expect(getParticipantIdentityKey('anon_xyz')).toBe('guest:xyz');
    expect(getParticipantIdentityKey('42')).toBe('user:42');
  });

  it('enforces Monotonic Roster Guard against sudden >75% shrink on first snapshot and allows confirmed shrink on second', () => {
    const fullRoster = Array.from({ length: 25 }, (_, idx) => ({
      userId: `u-${idx}`,
      participantId: `p-${idx}`,
      name: `User ${idx}`,
      role: 'attendee',
      isMuted: true,
      isCameraOn: false,
    }));

    useMeetingStore.getState().setParticipantsWithGuard(fullRoster, {
      totalParticipantCount: 25,
      isLargeRoomRosterTruncated: false,
    });
    expect(useMeetingStore.getState().participants.length).toBe(25);

    const anomalousSubset = [
      { userId: 'u-0', participantId: 'p-0', name: 'User 0 Updated', role: 'host', isMuted: false, isCameraOn: true },
      { userId: 'u-1', participantId: 'p-1', name: 'User 1', role: 'attendee', isMuted: true, isCameraOn: false },
    ];

    useMeetingStore.getState().setParticipantsWithGuard(anomalousSubset);
    const guarded = useMeetingStore.getState().participants;
    expect(guarded.length).toBe(25);
    expect(guarded.find((p) => p.userId === 'u-0')?.isCameraOn).toBe(true);
    expect(guarded.find((p) => p.userId === 'u-0')?.role).toBe('host');

    useMeetingStore.getState().setParticipantsWithGuard(anomalousSubset);
    expect(useMeetingStore.getState().participants.length).toBe(2);
  });

  it('updates remote participant camera state, audioOnlyMode, videoSuspendedReason, and networkQuality', () => {
    useMeetingStore.getState().setParticipants([
      { userId: 'u-1', participantId: 'p-1', name: 'Alice', role: 'attendee', isMuted: false, isCameraOn: false },
    ]);

    useMeetingStore.getState().updateParticipantCameraState('u-1', true, 'p-1', false, null);
    expect(useMeetingStore.getState().participants[0].isCameraOn).toBe(true);

    useMeetingStore.getState().updateParticipantCameraState('u-1', false, 'p-1', true, 'network_auto');
    const updated = useMeetingStore.getState().participants[0];
    expect(updated.isCameraOn).toBe(false);
    expect(updated.audioOnlyMode).toBe(true);
    expect(updated.videoSuspendedReason).toBe('network_auto');

    useMeetingStore.getState().updateParticipantNetworkQuality('u-1', 'poor_network', 'p-1', 'audio_only');
    expect(useMeetingStore.getState().participants[0].networkQuality).toBe('poor_network');
    expect(useMeetingStore.getState().participants[0].degradationMode).toBe('audio_only');

    useMeetingStore.getState().updateParticipantAudioConnectionStatus('u-1', 'failed', 'p-1');
    expect(useMeetingStore.getState().participants[0].audioConnectionStatus).toBe('failed');

    useMeetingStore.getState().updateParticipantNetworkQuality('u-1', 'reconnecting', 'p-1', 'reconnecting');
    expect(useMeetingStore.getState().participants[0].networkQuality).toBe('reconnecting');
    expect(useMeetingStore.getState().participants[0].degradationMode).toBe('reconnecting');
  });

  it('handles Q&A lifecycle (ask, upvote, answer, delete)', () => {
    const q1 = {
      id: 'q-101',
      userId: 'u-2',
      name: 'Bob',
      question: 'When will the roadmap be shared?',
      upvotes: 0,
      upvotedBy: [] as string[],
    };

    useMeetingStore.getState().handleQaUpdated({ action: 'ask', message: q1 });
    expect(useMeetingStore.getState().qaMessages.length).toBe(1);

    useMeetingStore.getState().handleQaUpdated({
      action: 'upvote',
      message: { ...q1, upvotes: 2, upvotedBy: ['u-1', 'u-3'] },
    });
    expect(useMeetingStore.getState().qaMessages[0].upvotes).toBe(2);

    useMeetingStore.getState().handleQaUpdated({
      action: 'answer',
      message: { ...q1, upvotes: 2, answer: 'Right after this slide!', answeredBy: 'Host' },
    });
    expect(useMeetingStore.getState().qaMessages[0].answer).toBe('Right after this slide!');

    useMeetingStore.getState().handleQaUpdated({ action: 'delete', questionId: 'q-101' });
    expect(useMeetingStore.getState().qaMessages.length).toBe(0);
  });

  it('manages screen share policy, survival degradation stage, and AI catch-up summary', () => {
    useMeetingStore.getState().setScreenSharePolicyMode('HOSTS_ONLY');
    useMeetingStore.getState().setParticipantScreenSharePermissionState('u-5', 'ALLOW');
    expect(useMeetingStore.getState().screenSharePolicyMode).toBe('HOSTS_ONLY');
    expect(useMeetingStore.getState().participantScreenSharePermissions['u-5']).toBe('ALLOW');

    useMeetingStore.getState().setDegradationStage('transcript_only', 'Severe packet loss');
    expect(useMeetingStore.getState().degradationStage).toBe('transcript_only');
    expect(useMeetingStore.getState().degradationReason).toBe('Severe packet loss');

    useMeetingStore.getState().setCatchUpSummary({
      bullets: ['Discussed Q3 budget targets', '@Alice asked for your input on timeline'],
      utteranceCount: 14,
      awayDurationSec: 45,
      mentionedYou: true,
      mentionSnippets: ['@Alice asked for your input on timeline'],
      sinceTimestamp: Date.now() - 45000,
    });
    expect(useMeetingStore.getState().catchUpSummary?.mentionedYou).toBe(true);
    expect(useMeetingStore.getState().catchUpSummary?.bullets.length).toBe(2);
  });
});
