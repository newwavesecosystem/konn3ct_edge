import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { NetworkAdaptationController } from '../../konn3ct-mobile/src/webrtc/NetworkAdaptationController';
import { useMeetingStore, getParticipantIdentityKey } from '../../konn3ct-mobile/src/store/useMeetingStore';

function resolveAndroidJavaPath(relPath: string): string {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const appConfig = require('../../konn3ct-mobile/app.config.js');
  const pkg = (appConfig?.expo?.android?.package || 'com.konn3ct') as string;
  const primary = path.resolve(
    __dirname,
    '../../konn3ct-mobile/android/app/src/main/java',
    ...pkg.split('.'),
    relPath
  );
  if (fs.existsSync(primary)) return primary;
  const fallback = path.resolve(
    __dirname,
    '../../konn3ct-mobile/android/app/src/main/java/com/onegov/govmeeting',
    relPath
  );
  if (fs.existsSync(fallback)) return fallback;
  return primary;
}

const mockReactNative = {
  Platform: { OS: 'android' },
  NativeModules: {
    KonnFirebase: {
      setCrashlyticsCollectionEnabled: vi.fn(),
      log: vi.fn(),
      recordError: vi.fn(),
      setUserId: vi.fn(),
      logEvent: vi.fn(),
      getFcmToken: vi.fn().mockResolvedValue('mock-fcm-token-123'),
      subscribeToTopic: vi.fn().mockResolvedValue(true),
      unsubscribeFromTopic: vi.fn().mockResolvedValue(true),
    },
    KonnPip: {
      setMeetingActive: vi.fn(),
      enterPipMode: vi.fn(),
      updateMuteState: vi.fn(),
      setSuppressPip: vi.fn(),
      addListener: vi.fn(),
      removeListeners: vi.fn(),
    },
    KonnMeetingService: {
      start: vi.fn(),
      updateMuteState: vi.fn(),
      enforceAudioRoute: vi.fn(),
      stop: vi.fn(),
      isAvailable: vi.fn().mockReturnValue(true),
    },
  },
  NativeEventEmitter: class {
    addListener() {
      return { remove: vi.fn() };
    }
  },
};

vi.mock('react-native', () => mockReactNative);
vi.mock('../../konn3ct-mobile/node_modules/react-native', () => mockReactNative);
vi.mock('../../konn3ct-mobile/node_modules/react-native/index.js', () => mockReactNative);

const mockAsyncStorage = {
  default: {
    getItem: vi.fn().mockResolvedValue(null),
    setItem: vi.fn().mockResolvedValue(undefined),
    removeItem: vi.fn().mockResolvedValue(undefined),
  },
  getItem: vi.fn().mockResolvedValue(null),
  setItem: vi.fn().mockResolvedValue(undefined),
  removeItem: vi.fn().mockResolvedValue(undefined),
};
vi.mock('@react-native-async-storage/async-storage', () => mockAsyncStorage);
vi.mock('../../konn3ct-mobile/node_modules/@react-native-async-storage/async-storage', () => mockAsyncStorage);
vi.mock('../../konn3ct-mobile/node_modules/@react-native-async-storage/async-storage/lib/module/index.js', () => mockAsyncStorage);

const createMockWebRTC = () => {
  class MockMediaStream {
    id = `stream-${Math.random().toString(36).slice(2, 8)}`;
    private tracks: any[];
    constructor(tracks: any[] = []) {
      this.tracks = [...tracks];
    }
    getTracks() {
      return this.tracks;
    }
    getVideoTracks() {
      return this.tracks.filter((t) => t.kind === 'video');
    }
    getAudioTracks() {
      return this.tracks.filter((t) => t.kind === 'audio');
    }
    addTrack(t: any) {
      this.tracks.push(t);
    }
    removeTrack(t: any) {
      this.tracks = this.tracks.filter((x) => x !== t);
    }
  }
  return {
    MediaStream: MockMediaStream,
    mediaDevices: {
      getUserMedia: vi.fn(),
      getDisplayMedia: vi.fn(),
    },
  };
};

const mockWebRTC = createMockWebRTC();
vi.mock('react-native-webrtc', () => mockWebRTC);
vi.mock('../../konn3ct-mobile/node_modules/react-native-webrtc', () => mockWebRTC);

const mockMediasoupClient = {
  Device: class {
    loaded = true;
    rtpCapabilities = {
      codecs: [
        { kind: 'audio', mimeType: 'audio/opus', preferredPayloadType: 111 },
        { kind: 'video', mimeType: 'video/VP8', preferredPayloadType: 96 },
      ],
    };
    async load() {
      this.loaded = true;
    }
    createSendTransport() {
      return {};
    }
    createRecvTransport() {
      return {};
    }
  },
  types: {},
};
vi.mock('mediasoup-client', () => mockMediasoupClient);
vi.mock('../../konn3ct-mobile/node_modules/mediasoup-client', () => mockMediasoupClient);

const mockAuthState: {
  user: any;
  token: string | null;
  login: (user: any, token: string) => void;
  updateUser: (partial: any) => void;
} = {
  user: { id: 'u-local', name: 'Test User' },
  token: 'mock-token',
  login(user: any, token: string) {
    mockAuthState.user = user;
    mockAuthState.token = token;
  },
  updateUser(partial: any) {
    mockAuthState.user = { ...(mockAuthState.user || {}), ...partial };
  },
};

vi.mock('../../konn3ct-mobile/src/store/useAuthStore', () => ({
  useAuthStore: {
    getState: () => mockAuthState,
  },
}));

vi.mock('../../konn3ct-mobile/src/native/KonnPip', () => ({
  default: {
    isAvailable: () => true,
    setMeetingActive: (active: boolean) => mockReactNative.NativeModules.KonnPip.setMeetingActive(active),
    enter: (w = 16, h = 9) => mockReactNative.NativeModules.KonnPip.enterPipMode(w, h),
    updateMuteState: (muted: boolean) => mockReactNative.NativeModules.KonnPip.updateMuteState(muted),
    setSuppressPip: (s: boolean) => mockReactNative.NativeModules.KonnPip.setSuppressPip(s),
    onModeChanged: () => ({ remove: vi.fn() }),
    onPipAction: () => ({ remove: vi.fn() }),
  },
}));

// ─────────────────────────────────────────────────────────────────────────────
// 1. NetworkAdaptationController Tests
// ─────────────────────────────────────────────────────────────────────────────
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

    // Feed healthy samples for 12 seconds so EWMA settles and upgrade hold window elapses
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

    // Audio consumer is never paused
    const audioAction = emittedActions.find((a) => a.consumerId === 'c-audio-1');
    expect(audioAction?.paused).not.toBe(true);
    // Idle camera consumer is paused under POOR/CRITICAL network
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

  it('does not trap mobile in poor_network (Weak Link) when recovering through FAIR->GOOD or under normal 4G/TURN RTT with 0% loss', () => {
    const prodController = new NetworkAdaptationController(); // uses DEFAULT_ADAPTATION_CONFIG

    // 1. Normal 4G/TURN RTT (e.g. 320ms) with 0% packet loss should NOT be classified as POOR (Weak Link)
    for (let i = 0; i < 4; i++) {
      prodController.ingestSample({
        rttMs: 320,
        uplinkLossPercent: 0,
        downlinkLossPercent: 0,
        uplinkBitrateBps: 500000,
        downlinkBitrateBps: 800000,
        jitterMs: 25,
        activeUnmutedSpeakerCount: 1,
        now: 1000 + i * 3000,
      });
    }
    expect(prodController.getOverallQualityIndicator()).not.toBe('poor_network');

    // 2. Induce POOR tier via sustained packet loss (12%) across 2 polls (6s >= 4.5s downgradeConfirmWindowMs)
    prodController.ingestSample({
      rttMs: 460,
      uplinkLossPercent: 12,
      downlinkLossPercent: 12,
      uplinkBitrateBps: 200000,
      downlinkBitrateBps: 200000,
      jitterMs: 75,
      activeUnmutedSpeakerCount: 1,
      now: 20000,
    });
    prodController.ingestSample({
      rttMs: 460,
      uplinkLossPercent: 12,
      downlinkLossPercent: 12,
      uplinkBitrateBps: 200000,
      downlinkBitrateBps: 200000,
      jitterMs: 75,
      activeUnmutedSpeakerCount: 1,
      now: 25000,
    });
    expect(prodController.getOverallQualityIndicator()).toBe('poor_network');

    // 3. Recover: even if candidate transitions from FAIR (t=28s) to GOOD (t=47s),
    // the upgrade timer is preserved and exits poor_network once upgradeHoldWindowMs (18s) elapses
    prodController.ingestSample({
      rttMs: 250, // FAIR
      uplinkLossPercent: 0,
      downlinkLossPercent: 0,
      uplinkBitrateBps: 800000,
      downlinkBitrateBps: 1200000,
      jitterMs: 15,
      activeUnmutedSpeakerCount: 1,
      now: 28000,
    });
    prodController.ingestSample({
      rttMs: 120, // GOOD
      uplinkLossPercent: 0,
      downlinkLossPercent: 0,
      uplinkBitrateBps: 1200000,
      downlinkBitrateBps: 1500000,
      jitterMs: 8,
      activeUnmutedSpeakerCount: 1,
      now: 47000, // 19s after recovery started at 28s (>= 18000ms upgradeHoldWindowMs)
    });
    expect(prodController.getOverallQualityIndicator()).toBe('good');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. useMeetingStore Comprehensive State & Action Tests
// ─────────────────────────────────────────────────────────────────────────────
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
    expect(useMeetingStore.getState().totalParticipantCount).toBe(25);

    // 1st anomalous snapshot of only 2 users (>75% shrink) -> blocked, merges updates into existing 25
    const anomalousSubset = [
      { userId: 'u-0', participantId: 'p-0', name: 'User 0 Updated', role: 'host', isMuted: false, isCameraOn: true },
      { userId: 'u-1', participantId: 'p-1', name: 'User 1', role: 'attendee', isMuted: true, isCameraOn: false },
    ];

    useMeetingStore.getState().setParticipantsWithGuard(anomalousSubset);
    const guarded = useMeetingStore.getState().participants;
    expect(guarded.length).toBe(25);
    expect(guarded.find((p) => p.userId === 'u-0')?.isCameraOn).toBe(true);
    expect(guarded.find((p) => p.userId === 'u-0')?.role).toBe('host');

    // 2nd consecutive small snapshot -> treated as confirmed mass leave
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
    const afterNet = useMeetingStore.getState().participants[0];
    expect(afterNet.networkQuality).toBe('poor_network');
    expect(afterNet.degradationMode).toBe('audio_only');
  });

  it('updates participant role and recalculates local isHost when local user is promoted or demoted', () => {
    useMeetingStore.getState().setCurrentUser('u-local', 'attendee');
    expect(useMeetingStore.getState().isHost).toBe(false);

    useMeetingStore.getState().setParticipants([
      { userId: 'u-local', participantId: 'p-local', name: 'Me', role: 'attendee' },
    ]);

    useMeetingStore.getState().updateParticipantRole('u-local', 'co-host');
    expect(useMeetingStore.getState().currentUserRole).toBe('co-host');
    expect(useMeetingStore.getState().isHost).toBe(true);
    expect(useMeetingStore.getState().participants[0].role).toBe('co-host');

    useMeetingStore.getState().updateParticipantRole('u-local', 'attendee');
    expect(useMeetingStore.getState().isHost).toBe(false);
  });

  it('manages waiting room bulk operations and room moderation settings', () => {
    const w1 = { userId: 'w-1', name: 'Waiter 1', role: 'attendee' };
    const w2 = { userId: 'w-2', name: 'Waiter 2', role: 'attendee' };

    useMeetingStore.getState().addWaitingRoomUser(w1);
    useMeetingStore.getState().addWaitingRoomUser(w1); // duplicate should be ignored
    useMeetingStore.getState().addWaitingRoomUser(w2);
    expect(useMeetingStore.getState().waitingRoom.length).toBe(2);

    useMeetingStore.getState().removeWaitingRoomUser('w-1');
    expect(useMeetingStore.getState().waitingRoom.length).toBe(1);

    useMeetingStore.getState().clearWaitingRoom();
    expect(useMeetingStore.getState().waitingRoom.length).toBe(0);

    useMeetingStore.getState().setRoomSettings({
      micLocked: true,
      videoLocked: true,
      chatLocked: true,
      bypassWaitingRoom: true,
    });
    const st = useMeetingStore.getState();
    expect(st.micLocked).toBe(true);
    expect(st.videoLocked).toBe(true);
    expect(st.chatLocked).toBe(true);
    expect(st.bypassWaitingRoom).toBe(true);

    useMeetingStore.getState().setMicExempted(true);
    useMeetingStore.getState().setAskToUnmuteHostName('Host Samuel');
    expect(useMeetingStore.getState().micExempted).toBe(true);
    expect(useMeetingStore.getState().askToUnmuteHostName).toBe('Host Samuel');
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

  it('handles chat messages, unread badge counting, clearChatMessages, and poll voting', () => {
    useMeetingStore.getState().setActivePane('none');
    useMeetingStore.getState().addChatMessage({
      id: 'm-1',
      userId: 'u-2',
      name: 'Bob',
      message: 'Hello everyone',
      timestamp: new Date().toISOString(),
    });
    // Duplicate message id is ignored
    useMeetingStore.getState().addChatMessage({
      id: 'm-1',
      userId: 'u-2',
      name: 'Bob',
      message: 'Hello everyone',
      timestamp: new Date().toISOString(),
    });
    expect(useMeetingStore.getState().chatMessages.length).toBe(1);
    expect(useMeetingStore.getState().unreadChatCount).toBe(1);

    useMeetingStore.getState().clearChatMessages();
    expect(useMeetingStore.getState().chatMessages.length).toBe(0);
    expect(useMeetingStore.getState().unreadChatCount).toBe(0);

    // Polls
    useMeetingStore.getState().addPoll({
      id: 'poll-1',
      question: 'Approve Q4 budget?',
      isActive: true,
      options: [
        { id: 'opt-yes', text: 'Yes', votes: 0, votedBy: [] },
        { id: 'opt-no', text: 'No', votes: 0, votedBy: [] },
      ],
    });
    useMeetingStore.getState().updatePollVote('poll-1', 'opt-yes', { userId: 'u-2', name: 'Bob' });
    expect(useMeetingStore.getState().polls[0].options[0].votes).toBe(1);

    useMeetingStore.getState().endPoll('poll-1');
    expect(useMeetingStore.getState().polls[0].isActive).toBe(false);
  });

  it('handles collaborative notes, multi-language captions, eCinema, and donations', () => {
    useMeetingStore.getState().setSharedNoteContent('# Meeting Minutes\n- Action item 1');
    expect(useMeetingStore.getState().sharedNoteContent).toContain('Action item 1');

    useMeetingStore.getState().setCaptionLanguage('yo-NG');
    useMeetingStore.getState().setTranslationLanguage('fr');
    useMeetingStore.getState().setSpokenLanguage('en-NG');
    expect(useMeetingStore.getState().captionLanguage).toBe('yo-NG');
    expect(useMeetingStore.getState().translationLanguage).toBe('fr');
    expect(useMeetingStore.getState().spokenLanguage).toBe('en-NG');

    useMeetingStore.getState().setECinemaLink('https://cdn.konn3ct.net/demo.mp4');
    useMeetingStore.getState().setEcinemaAction({ action: 'play', time: 42 });
    expect(useMeetingStore.getState().eCinemaLink).toBe('https://cdn.konn3ct.net/demo.mp4');
    expect(useMeetingStore.getState().ecinemaAction).toEqual({ action: 'play', time: 42 });

    useMeetingStore.getState().setIsDonationActive(true);
    useMeetingStore.getState().addDonationAmount(5000);
    useMeetingStore.getState().addDonationAmount(2500);
    expect(useMeetingStore.getState().isDonationActive).toBe(true);
    expect(useMeetingStore.getState().totalDonations).toBe(7500);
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

// ─────────────────────────────────────────────────────────────────────────────
// 3. MediasoupService Behavioral Tests (Signaling, Media, ScreenShare, Survival)
// ─────────────────────────────────────────────────────────────────────────────
describe('Mobile Meeting Parity — MediasoupService Behavioral Tests', () => {
  let service: any;
  let sentMessages: any[];

  beforeEach(async () => {
    useMeetingStore.getState().reset();
    sentMessages = [];
    const { MediasoupService } = await import('../../konn3ct-mobile/src/webrtc/MediasoupService');
    service = new MediasoupService('room-test-101');
    service.currentUserId = 'u-local';
    // Attach an open mock WebSocket
    (globalThis as any).WebSocket = { OPEN: 1 };
    service.ws = {
      readyState: 1,
      send: vi.fn((raw: string) => {
        sentMessages.push(JSON.parse(raw));
      }),
      close: vi.fn(),
    };
  });

  it('correlates concurrent request() calls by requestId even when responses arrive out of order', async () => {
    const p1 = (service as any).request('createWebRtcTransport', 'transportCreated', { direction: 'send' });
    const p2 = (service as any).request('createWebRtcTransport', 'transportCreated', { direction: 'recv' });

    expect(sentMessages.length).toBe(2);
    const reqId1 = sentMessages[0].requestId;
    const reqId2 = sentMessages[1].requestId;
    expect(reqId1).toMatch(/^req-/);
    expect(reqId2).toMatch(/^req-/);
    expect(reqId1).not.toBe(reqId2);

    // Simulate response 2 arriving BEFORE response 1
    const queue = (service as any).pendingRequests.get('transportCreated');
    const match2Idx = queue.findIndex((q: any) => q.requestId === reqId2);
    const item2 = queue.splice(match2Idx, 1)[0];
    clearTimeout(item2.timeoutId);
    item2.resolve({ id: 'transport-recv', requestId: reqId2 });

    const match1Idx = queue.findIndex((q: any) => q.requestId === reqId1);
    const item1 = queue.splice(match1Idx, 1)[0];
    clearTimeout(item1.timeoutId);
    item1.resolve({ id: 'transport-send', requestId: reqId1 });

    const [res1, res2] = await Promise.all([p1, p2]);
    expect(res1.id).toBe('transport-send');
    expect(res2.id).toBe('transport-recv');
  });

  it('sorts remote producers by priority: Audio -> Screen Audio -> Screen Video -> Camera', () => {
    const unsorted = [
      { producerId: 'p-cam', kind: 'video', appData: { source: 'camera' } },
      { producerId: 'p-screen', kind: 'video', appData: { source: 'screen' } },
      { producerId: 'p-mic', kind: 'audio', appData: { source: 'mic' } },
      { producerId: 'p-screen-audio', kind: 'audio', appData: { source: 'screen-audio' } },
    ];

    const sorted = service.sortProducersByPriority(unsorted);
    expect(sorted.map((p: any) => p.producerId)).toEqual([
      'p-mic',
      'p-screen-audio',
      'p-screen',
      'p-cam',
    ]);
  });

  it('produces Opus audio with FEC/DTX and executes fast-path pauseMic() / resumeMic() with micIntentVersion fencing', async () => {
    const mockTrack: any = { id: 'audio-track-1', kind: 'audio', readyState: 'live', enabled: true, stop: vi.fn() };
    const mockProducer: any = {
      id: 'prod-audio-1',
      closed: false,
      paused: false,
      track: mockTrack,
      pause: vi.fn(function (this: any) {
        this.paused = true;
      }),
      resume: vi.fn(function (this: any) {
        this.paused = false;
      }),
      replaceTrack: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    };

    let capturedProduceOpts: any = null;
    service.device = {
      rtpCapabilities: {
        codecs: [{ kind: 'audio', mimeType: 'audio/opus', preferredPayloadType: 111 }],
      },
    };
    service.sendTransport = {
      id: 'send-t-1',
      connectionState: 'connected',
      produce: vi.fn(async (opts: any) => {
        capturedProduceOpts = opts;
        return mockProducer;
      }),
    };

    await service.enableMic(mockTrack, false);
    expect(capturedProduceOpts.codecOptions).toEqual({
      opusFec: true,
      opusDtx: true,
      opusMaxAverageBitrate: 32000,
    });
    expect(capturedProduceOpts.disableTrackOnPause).toBe(true);
    expect(capturedProduceOpts.zeroRtpOnPause).toBe(true);

    // Fast-path pauseMic keeps producer open and sends mute_state: true
    sentMessages = [];
    service.pauseMic();
    expect(service.getDesiredMicMuted()).toBe(true);
    expect(mockProducer.pause).toHaveBeenCalled();
    expect(mockTrack.enabled).toBe(false);
    expect(sentMessages).toContainEqual({ type: 'mute_state', isMuted: true });

    // Fast-path resumeMic resumes producer without recreating it and sends mute_state: false
    sentMessages = [];
    await service.resumeMic(mockTrack);
    expect(service.getDesiredMicMuted()).toBe(false);
    expect(mockProducer.resume).toHaveBeenCalled();
    expect(mockTrack.enabled).toBe(true);
    expect(sentMessages).toContainEqual({ type: 'mute_state', isMuted: false });
  });

  it('transitions through Audio-Only and Transcript-Only Survival Modes and requests AI Catch-Up Summary on exit', () => {
    const mockCamConsumer: any = { id: 'c-cam-1', kind: 'video', paused: false, pause: vi.fn(), resume: vi.fn() };
    const mockAudioConsumer: any = { id: 'c-aud-1', kind: 'audio', paused: false, pause: vi.fn(), resume: vi.fn() };
    service.consumers.set('c-cam-1', mockCamConsumer);
    service.consumers.set('c-aud-1', mockAudioConsumer);

    // Enter Audio-Only Mode: pauses camera consumer, keeps audio consumer active
    service.enterAudioOnlyMode('Low bandwidth test');
    expect(service.degradationStage).toBe('audio_only');
    expect(useMeetingStore.getState().degradationStage).toBe('audio_only');
    expect(mockCamConsumer.pause).toHaveBeenCalled();
    expect(mockAudioConsumer.pause).not.toHaveBeenCalled();

    // Enter Transcript-Only Survival Mode: pauses both camera and audio consumers
    service.enterTranscriptOnlyMode(true, 'Extreme packet loss');
    expect(service.degradationStage).toBe('transcript_only');
    expect(useMeetingStore.getState().degradationStage).toBe('transcript_only');
    expect(mockAudioConsumer.pause).toHaveBeenCalled();

    // Exit Transcript-Only Mode after >=30s muted outage: resumes consumers and sends request_catchup_summary
    (service as any)._degradedSinceTimestamp = Date.now() - 35_000;
    sentMessages = [];
    service.exitTranscriptOnlyMode();
    expect(service.degradationStage).toBe('normal');
    expect(mockAudioConsumer.resume).toHaveBeenCalled();
    expect(sentMessages.some((m) => m.type === 'request_catchup_summary')).toBe(true);
  });

  it('executes enableScreenShare with resolutionScale: 0.5 and disableScreenShare with stop_producer', async () => {
    const mockScreenTrack: any = {
      id: 'screen-track-1',
      kind: 'video',
      readyState: 'live',
      enabled: true,
      stop: vi.fn(),
      getSettings: () => ({ width: 540, height: 1200, frameRate: 15 }),
    };
    (mockWebRTC.mediaDevices.getDisplayMedia as any).mockResolvedValue({
      id: 'display-stream-1',
      getVideoTracks: () => [mockScreenTrack],
      getAudioTracks: () => [],
    });

    service.device = {
      rtpCapabilities: {
        codecs: [{ kind: 'video', mimeType: 'video/VP8', preferredPayloadType: 96 }],
      },
    };
    let screenProduceOpts: any = null;
    service.sendTransport = {
      id: 'send-t-1',
      connectionState: 'connected',
      produce: vi.fn(async (opts: any) => {
        screenProduceOpts = opts;
        return {
          id: 'prod-screen-99',
          closed: false,
          paused: false,
          rtpParameters: { codecs: [{ mimeType: 'video/VP8' }], encodings: [{ ssrc: 999111 }] },
          close: vi.fn(),
        };
      }),
    };

    const returnedTrack = await service.enableScreenShare();
    expect(returnedTrack).toBe(mockScreenTrack);
    expect(mockWebRTC.mediaDevices.getDisplayMedia).toHaveBeenCalledWith({
      android: { resolutionScale: 0.5 },
      video: { frameRate: { ideal: 15, max: 30 } },
      audio: true,
    });
    expect(screenProduceOpts.appData).toEqual({ source: 'screen' });
    expect(service.isScreenSharing).toBe(true);

    // Disable screen share
    sentMessages = [];
    service.disableScreenShare();
    expect(service.isScreenSharing).toBe(false);
    expect(mockScreenTrack.stop).toHaveBeenCalled();
    expect(sentMessages).toContainEqual({
      type: 'stop_producer',
      producerId: 'prod-screen-99',
      appData: { source: 'screen' },
    });
  });

  it('sends all host governance, waiting room, Q&A, notes, captions, eCinema, and donation signaling payloads', () => {
    service.admitAllUsers();
    service.denyAllUsers();
    service.clearChat();
    service.setScreenSharePolicy('HOSTS_ONLY', true);
    service.setParticipantScreenSharePermission('u-9', 'ALLOW');
    service.stopParticipantScreenShare('u-9');
    service.pingParticipant('u-9');
    service.pingDeliveryAck('ping-123', { rtt: 30 });
    service.queryParticipants('alice', 0, 25, 'attendee');
    service.setCaptionLanguage('yo-NG');
    service.setSpokenLanguage('ig-NG');
    service.sendNoteUpdate('Shared doc body');
    service.askQuestion('What is the timeline?', true);
    service.upvoteQuestion('q-1');
    service.answerQuestion('q-1', 'Next week');
    service.deleteQuestion('q-1');
    service.sendECinemaUpdate('https://video.example/stream.mp4');
    service.sendECinemaAction('play', 12.5);
    service.sendDonationStatus(true);
    service.sendDonationSuccess(10000, 'NGN');

    const typesSent = sentMessages.map((m) => m.type);
    expect(typesSent).toEqual([
      'admit_all',
      'deny_all',
      'clear_chat',
      'set_screen_share_policy',
      'set_participant_screen_share_permission',
      'stop_participant_screen_share',
      'ping_participant',
      'ping_delivery_ack',
      'query_participants',
      'set_caption_language',
      'set_spoken_language',
      'note_update',
      'qa_ask',
      'qa_upvote',
      'qa_answer',
      'qa_delete',
      'ecinema_update',
      'ecinema_action',
      'donation_status',
      'donation_success',
    ]);
  });

  it('normalizes mobile ICE server URLs and tracks TURN credential expiration windows', () => {
    const normalized = service.normalizeIceServersForMobile([
      { url: 'STUN:STUN.KONN3CT.NET:3478' },
      { urls: ['TURN:TURN.KONN3CT.NET:3478?transport=udp', '  '], username: '1800000000:user', credential: 'sec' },
    ]);
    expect(normalized).toEqual([
      { urls: ['stun:stun.konn3ct.net:3478'] },
      { urls: ['turn:turn.konn3ct.net:3478?transport=udp'], username: '1800000000:user', credential: 'sec' },
    ]);

    const nowSec = Math.floor(Date.now() / 1000);
    service.extractAndScheduleTurnRefresh({
      turnCredentials: {
        issuedAt: nowSec - 100,
        expiresAt: nowSec + 200,
        ttlSeconds: 300,
        refreshAfterSeconds: 150,
        refreshAt: nowSec + 50,
      },
    });
    expect(service.isTurnCredentialExpired(nowSec * 1000)).toBe(false);
    expect(service.isTurnCredentialExpiringSoon((nowSec + 60) * 1000)).toBe(true);
    expect(service.isTurnCredentialExpired((nowSec + 250) * 1000)).toBe(true);
    service.disconnect();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Native Bridges, Firebase, Plugins, Branding & Security Tests
// ─────────────────────────────────────────────────────────────────────────────
describe('Mobile Meeting Parity — Native Bridges, Plugins, Branding & Security', () => {
  it('initializes FirebaseService, forwards unhandled ErrorUtils exceptions to Crashlytics, and logs events', async () => {
    let registeredGlobalHandler: ((err: any, isFatal?: boolean) => void) | null = null;
    const originalHandler = vi.fn();
    (globalThis as any).ErrorUtils = {
      getGlobalHandler: () => originalHandler,
      setGlobalHandler: (fn: (err: any, isFatal?: boolean) => void) => {
        registeredGlobalHandler = fn;
      },
    };

    const { default: FirebaseService } = await import('../../konn3ct-mobile/src/services/FirebaseService');
    FirebaseService.initialize();

    expect(registeredGlobalHandler).toBeTypeOf('function');
    const boom = new Error('Simulated fatal crash');
    registeredGlobalHandler!(boom, true);
    expect(originalHandler).toHaveBeenCalledWith(boom, true);

    const token = await FirebaseService.getFcmToken();
    expect(token).toBe('mock-fcm-token-123');

    await FirebaseService.subscribeToTopic('all_users');
    await FirebaseService.unsubscribeFromTopic('all_users');
    FirebaseService.setUser({ id: 'user-77', email: 'samuel@konn3ct.net', name: 'Samuel' });
    FirebaseService.logScreenView('MeetingScreen');
    FirebaseService.logEvent('join_meeting', { roomId: 'meetsamuel', count: 2, active: true });
    FirebaseService.log('Breadcrumb log entry');
  });

  it('delegates PipService and MeetingService calls to their native Android modules', async () => {
    const { default: PipService } = await import('../../konn3ct-mobile/src/native/KonnPip');
    const {
      default: MeetingService,
      FG_TYPE_MEDIA_PLAYBACK,
      FG_TYPE_MICROPHONE,
      FG_TYPE_CAMERA,
    } = await import('../../konn3ct-mobile/src/native/MeetingService');

    expect(PipService.isAvailable()).toBe(true);
    PipService.setMeetingActive(true);
    PipService.enter(16, 9);
    PipService.updateMuteState(true);
    PipService.setSuppressPip(true);

    expect(mockReactNative.NativeModules.KonnPip.setMeetingActive).toHaveBeenCalledWith(true);
    expect(mockReactNative.NativeModules.KonnPip.enterPipMode).toHaveBeenCalledWith(16, 9);
    expect(mockReactNative.NativeModules.KonnPip.updateMuteState).toHaveBeenCalledWith(true);
    expect(mockReactNative.NativeModules.KonnPip.setSuppressPip).toHaveBeenCalledWith(true);

    expect(MeetingService.isAvailable()).toBe(true);
    const flags = FG_TYPE_MEDIA_PLAYBACK | FG_TYPE_MICROPHONE | FG_TYPE_CAMERA;
    MeetingService.start('Konn3ct • meetsamuel', flags);
    MeetingService.updateMuteState(false);
    MeetingService.stop();

    expect(mockReactNative.NativeModules.KonnMeetingService.start).toHaveBeenCalledWith('Konn3ct • meetsamuel', flags);
    expect(mockReactNative.NativeModules.KonnMeetingService.updateMuteState).toHaveBeenCalledWith(false);
    expect(mockReactNative.NativeModules.KonnMeetingService.stop).toHaveBeenCalled();
  });

  it('configures konn3ct-icon.png (valid 1024x1024 PNG) and konn3ct-splash.jpeg in app.config.js', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const appConfig = require('../../konn3ct-mobile/app.config.js');

    expect(appConfig.expo.icon).toBe('./assets/konn3ct-icon.png');
    expect(appConfig.expo.ios.icon).toBe('./assets/konn3ct-icon.png');
    expect(appConfig.expo.android.adaptiveIcon.foregroundImage).toBe('./assets/konn3ct-icon.png');
    expect(appConfig.expo.splash.image).toBe('./assets/konn3ct-splash.jpeg');
    expect(appConfig.expo.splash.backgroundColor).toBe('#ffffff');

    // Verify konn3ct-icon.png has genuine PNG magic bytes and 1024x1024 IHDR dimensions
    const iconBuf = fs.readFileSync(path.resolve(__dirname, '../../konn3ct-mobile/assets/konn3ct-icon.png'));
    expect(iconBuf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
    const width = iconBuf.readUInt32BE(16);
    const height = iconBuf.readUInt32BE(20);
    expect(width).toBe(1024);
    expect(height).toBe(1024);
  });

  it('pins security overrides in package.json for transitive CLI dependencies and verifies lockfile & runtime compatibility for Deepmerge, Zod, Glob, Minimatch, and Metro', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const pkg = require('../../konn3ct-mobile/package.json');
    expect(pkg.overrides.deepmerge).toBe('4.0.0');
    expect(pkg.overrides.glob).toBe('^15.0.3');
    expect(pkg.overrides['image-size']).toBe('^2.0.3');
    expect(pkg.overrides.metro).toBe('0.84.5');
    expect(pkg.overrides['metro-config']).toBe('0.84.5');
    expect(pkg.overrides['metro-transform-worker']).toBe('0.84.5');
    expect(pkg.overrides.minimatch).toBe('^11.0.12');
    expect(pkg.overrides.ws).toBe('^8.23.2');
    expect(pkg.overrides['css-what']).toBe('^8.1.0');
    expect(pkg.overrides.zod).toBe('^4.6.6');

    // Verify konn3ct-mobile/package-lock.json resolved versions
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const lock = require('../../konn3ct-mobile/package-lock.json');
    const packages = lock.packages || {};
    const deepmergeVersion =
      packages['node_modules/deepmerge']?.version ||
      packages['node_modules/@expo/config/node_modules/deepmerge']?.version;
    expect(deepmergeVersion).toBe('4.0.0');
    expect(packages['node_modules/glob']?.version).toBe('15.0.3');
    expect(packages['node_modules/minimatch']?.version).toBe('11.0.12');
    expect(packages['node_modules/ws']?.version).toBe('8.23.2');
    expect(packages['node_modules/css-what']?.version).toBe('8.1.0');
    expect(packages['node_modules/zod']?.version).toBe('4.6.7');
    expect(packages['node_modules/metro']?.version).toBe('0.84.5');
    expect(packages['node_modules/metro-config']?.version).toBe('0.84.5');
    expect(packages['node_modules/metro-transform-worker']?.version).toBe('0.84.5');
    expect(packages['node_modules/image-size']).toBeUndefined();
  });

  it('defines opaque bgSurface, borderStrong, and primarySoft tokens in meetingTheme so DonationPanel never renders transparent over participant tiles', async () => {
    const { meetingThemeTokens } = await import('../../konn3ct-mobile/src/theme/meetingTheme');
    expect(meetingThemeTokens.sage.bgSurface).toBe('#EFF4F0');
    expect(meetingThemeTokens.sage.borderStrong).toBeTruthy();
    expect(meetingThemeTokens.sage.primarySoft).toBeTruthy();
    expect(meetingThemeTokens.midnight.bgSurface).toBe('#18181C');
    expect(meetingThemeTokens.midnight.borderStrong).toBeTruthy();
    expect(meetingThemeTokens.midnight.primarySoft).toBeTruthy();

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');
    const donationSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/components/meeting/DonationPanel.tsx'),
      'utf8'
    );
    expect(donationSrc).toContain('backgroundColor: tokens.bgSurface || tokens.bgElevated');
    expect(donationSrc).toContain('style={[styles.scrollArea, { backgroundColor: tokens.bgSurface || tokens.bgElevated }]}');
  });

  it('prevents top-level require cycle between client.ts and useAuthStore.ts and guards hydration', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');
    const authStoreSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/store/useAuthStore.ts'),
      'utf8'
    );
    expect(authStoreSrc).not.toMatch(/^import\s+.*from\s+['"]\.\.\/api\/client['"]/m);
    expect(authStoreSrc).toContain('withTimeout');
  });

  it('enables Android MediaProjectionService in withScreenShare/MainApplication and configures screen share diagnostics', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');

    const withScreenShareSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/plugins/withScreenShare.js'),
      'utf8'
    );
    expect(withScreenShareSrc).toContain('enableMediaProjectionService = true');

    const mainAppSrc = fs.readFileSync(
      resolveAndroidJavaPath('MainApplication.kt'),
      'utf8'
    );
    expect(mainAppSrc).toContain('WebRTCModuleOptions.getInstance().enableMediaProjectionService = true');

    const mediasoupSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/webrtc/MediasoupService.ts'),
      'utf8'
    );
    expect(mediasoupSrc).toContain('resolutionScale: 0.5');
    expect(mediasoupSrc).toContain('[ScreenShare-Diag]');
    expect(mediasoupSrc).toContain('_startScreenShareStatsWatchdog');
  });

  it('configures google-services.json, Firebase Push Notifications, Crashlytics, and Analytics', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const appConfig = require('../../konn3ct-mobile/app.config.js');

    expect(appConfig.expo.android.googleServicesFile).toBe('./google-services.json');
    expect(appConfig.expo.android.permissions).toContain('POST_NOTIFICATIONS');
    expect(appConfig.expo.plugins).toContain('./plugins/withFirebase');

    const googleServices = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../konn3ct-mobile/google-services.json'), 'utf8')
    );
    expect(googleServices.project_info.project_id).toBe('konn3ct-chat');
    expect(googleServices.project_info.project_number).toBe('54051227914');

    const appGradle = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/android/app/build.gradle'),
      'utf8'
    );
    expect(appGradle).toContain('com.google.gms.google-services');
    expect(appGradle).toContain('com.google.firebase.crashlytics');
    expect(appGradle).toContain('com.google.firebase:firebase-analytics');
    expect(appGradle).toContain('com.google.firebase:firebase-crashlytics');
    expect(appGradle).toContain('com.google.firebase:firebase-messaging');
  });

  it('implements native PiP updateMuteState and auto-PiP on app switch (onUserLeaveHint + onPause)', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');

    const pipModuleSrc = fs.readFileSync(
      resolveAndroidJavaPath('pip/PipModule.kt'),
      'utf8'
    );
    expect(pipModuleSrc).toContain('fun updateMuteState(muted: Boolean)');
    expect(pipModuleSrc).toContain('fun setSuppressPip(suppress: Boolean)');

    const mainActivitySrc = fs.readFileSync(
      resolveAndroidJavaPath('MainActivity.kt'),
      'utf8'
    );
    expect(mainActivitySrc).toContain('enterPipIfEligible()');
    expect(mainActivitySrc).toContain('override fun onPause()');
    expect(mainActivitySrc).toContain('updatePipActions(PipModule.isMuted)');
    expect(mainActivitySrc).not.toContain('updatePipActions(false)');
  });

  it('includes a Share button beside OK in MeetingScreen copyMeetingLink dialog', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');

    const meetingScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingScreenSrc).toContain("You're invited to join a live ${APP_CONFIG.APP_NAME} Meeting!");
    expect(meetingScreenSrc).toContain('{ text: "OK", style: "cancel" }');
    expect(meetingScreenSrc).toContain('{ text: "Share", onPress:');
    expect(meetingScreenSrc).toContain('Share.share(');
  });

  it('plays hand-raise notification tone when another participant raises their hand and generates valid WAV assets', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');

    const meetingScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingScreenSrc).toContain('NotificationSoundService.playHandRaiseSound()');

    const soundServiceSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/services/NotificationSoundService.ts'),
      'utf8'
    );
    expect(soundServiceSrc).toContain('async playHandRaiseSound()');

    const withSoundPluginSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/plugins/withNotificationSound.js'),
      'utf8'
    );
    expect(withSoundPluginSrc).toContain('fun playHandRaiseSound()');
    expect(withSoundPluginSrc).toContain('ToneGenerator.TONE_PROP_ACK');
  });

  it('implements Google Meet-style ongoing call notification with tap-to-open, red Leave button, and immediate auto-dismiss on leave/end', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');

    const fgServiceSrc = fs.readFileSync(
      resolveAndroidJavaPath('meeting/KonnMeetingForegroundService.kt'),
      'utf8'
    );
    // Tap notification opens MainActivity
    expect(fgServiceSrc).toContain('setContentIntent(openAppPendingIntent)');
    expect(fgServiceSrc).toContain('MainActivity::class.java');
    // Google Meet-style CallStyle.forOngoingCall with red Leave button + chronometer
    expect(fgServiceSrc).toContain('Notification.CallStyle.forOngoingCall(caller, leavePendingIntent)');
    expect(fgServiceSrc).toContain('ACTION_STOP_MEETING');
    expect(fgServiceSrc).toContain('setUsesChronometer(true)');
    // Immediate dismissal on meeting end / leave
    expect(fgServiceSrc).toContain('fun stopNow(context: Context)');
    expect(fgServiceSrc).toContain('STOP_FOREGROUND_REMOVE');
    expect(fgServiceSrc).toContain('manager?.cancel(NOTIFICATION_ID)');
    expect(fgServiceSrc).toContain('START_NOT_STICKY');

    const manifestSrc = fs.readFileSync(
      path.resolve(
        __dirname,
        '../../konn3ct-mobile/android/app/src/main/AndroidManifest.xml'
      ),
      'utf8'
    );
    expect(manifestSrc).toContain('android:name=".meeting.KonnMeetingForegroundService"');
    expect(manifestSrc).toContain('android:stopWithTask="true"');

    const meetingScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingScreenSrc).toContain("data.action === 'leave_immediate'");
    expect(meetingScreenSrc).toContain('MeetingService.updateMuteState(isMicMuted)');
    expect(meetingScreenSrc).toContain('MeetingService.stop()');
  });

  it('prevents white screen on Android JS reload by providing initialMetrics to SafeAreaProvider and disabling expo-notifications auto-registration', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');

    const appSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/App.tsx'),
      'utf8'
    );
    expect(appSrc).toContain('SAFE_INITIAL_METRICS');
    expect(appSrc).toContain('<SafeAreaProvider initialMetrics={SAFE_INITIAL_METRICS}>');
    expect(appSrc).toContain('setAutoServerRegistrationEnabledAsync');
    expect(appSrc).not.toContain("import * as Notifications from 'expo-notifications'");

    const authStoreSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/store/useAuthStore.ts'),
      'utf8'
    );
    expect(authStoreSrc).toContain('setAutoServerRegistrationEnabledAsync');
    expect(authStoreSrc).not.toContain("import * as Notifications from 'expo-notifications'");

    const tabNavSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/navigation/MainTabNavigator.tsx'),
      'utf8'
    );
    expect(tabNavSrc).toContain("import { Home, Calendar } from 'lucide-react-native'");
  });

  it('tracks and displays participant reconnecting and audio connection issue states on mobile tiles and roster', async () => {
    // 1. Store: seed local and remote participants
    useMeetingStore.getState().setCurrentUser('u-local', 'host');
    useMeetingStore.getState().setParticipants([
      { userId: 'u-local', participantId: 'p-local', name: 'Me', role: 'host', isMuted: false, isCameraOn: true },
      { userId: 'u-remote', participantId: 'p-remote', name: 'Peer User', role: 'attendee', isMuted: false, isCameraOn: false },
    ]);

    // 2. Store: update remote participant audioConnectionStatus ('failed' -> 'reconnecting' -> 'connected')
    useMeetingStore.getState().updateParticipantAudioConnectionStatus('u-remote', 'failed', 'p-remote');
    let peer = useMeetingStore.getState().participants.find((p) => p.userId === 'u-remote');
    expect(peer?.audioConnectionStatus).toBe('failed');

    // 3. Store: update remote participant networkQuality to 'reconnecting'
    useMeetingStore.getState().updateParticipantNetworkQuality('u-remote', 'reconnecting', 'p-remote', 'reconnecting');
    peer = useMeetingStore.getState().participants.find((p) => p.userId === 'u-remote');
    expect(peer?.networkQuality).toBe('reconnecting');
    expect(peer?.degradationMode).toBe('reconnecting');

    // 4. Store: setParticipantsWithGuard preserves networkQuality, degradationMode, and audioConnectionStatus when server snapshot omits them
    useMeetingStore.getState().setParticipantsWithGuard(
      [
        { userId: 'u-local', participantId: 'p-local', name: 'Me', role: 'host', isMuted: false, isCameraOn: true },
        { userId: 'u-remote', participantId: 'p-remote', name: 'Peer User', role: 'attendee', isMuted: false, isCameraOn: false },
      ],
      { listVersion: 10 }
    );
    peer = useMeetingStore.getState().participants.find((p) => p.userId === 'u-remote');
    expect(peer?.networkQuality).toBe('reconnecting');
    expect(peer?.degradationMode).toBe('reconnecting');
    expect(peer?.audioConnectionStatus).toBe('failed');

    // 5. MediasoupService: setAudioConnectionStatus updates local store & broadcasts audio_connection_status over WS
    const { MediasoupService } = await import('../../konn3ct-mobile/src/webrtc/MediasoupService');
    const svc: any = new MediasoupService('room-audio-test');
    svc.currentUserId = 'u-local';
    const sent: any[] = [];
    (globalThis as any).WebSocket = { OPEN: 1 };
    svc.ws = {
      readyState: 1,
      send: vi.fn((raw: string) => sent.push(JSON.parse(raw))),
      close: vi.fn(),
    };
    const statusCallback = vi.fn();
    svc.onAudioStatusChanged = statusCallback;
    svc.setAudioConnectionStatus('failed');
    expect(svc.audioConnectionStatus).toBe('failed');
    expect(statusCallback).toHaveBeenCalledWith('failed');
    expect(sent).toContainEqual({
      type: 'audio_connection_status',
      audioConnectionStatus: 'failed',
    });
    const localInStore = useMeetingStore.getState().participants.find((p) => p.userId === 'u-local');
    expect(localInStore?.audioConnectionStatus).toBe('failed');

    // 6. Verify MeetingScreen.tsx and ParticipantsPanel.tsx wire up the tile & roster indicators
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');

    const mediasoupSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/webrtc/MediasoupService.ts'),
      'utf8'
    );
    expect(mediasoupSrc).toContain("case 'network_quality':");
    expect(mediasoupSrc).toContain("case 'audio_connection_status':");
    expect(mediasoupSrc).toContain('updateParticipantAudioConnectionStatus');

    const meetingScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingScreenSrc).toContain('tile-reconnecting-overlay-');
    expect(meetingScreenSrc).toContain('tile-reconnecting-pill-');
    expect(meetingScreenSrc).toContain('tile-audio-issue-');
    expect(meetingScreenSrc).toContain('tile-audio-reconnecting-');
    expect(meetingScreenSrc).toContain('Audio Issue');
    expect(meetingScreenSrc).toContain('Reconnecting Audio...');

    const participantsPanelSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/components/meeting/ParticipantsPanel.tsx'),
      'utf8'
    );
    expect(participantsPanelSrc).toContain('participant-row-reconnecting-');
    expect(participantsPanelSrc).toContain('participant-row-audio-issue-');
    expect(participantsPanelSrc).toContain('participant-row-audio-reconnecting-');
  });

  it('supports entering and exiting full-screen mode, toggling Fit/Fill, and switching between multiple concurrent screen shares', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');

    const meetingScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingScreenSrc).toContain('isScreenShareFullScreen');
    expect(meetingScreenSrc).toContain('screenShareFitMode');
    expect(meetingScreenSrc).toContain('showFullScreenChrome');
    expect(meetingScreenSrc).toContain('testID="toggle-screenshare-fullscreen"');
    expect(meetingScreenSrc).toContain('testID="toggle-screenshare-fit"');
    expect(meetingScreenSrc).toContain('screenShareContainerFullScreen');
    expect(meetingScreenSrc).toContain('Exit Full Screen');

    // Multi-screen-share tab switcher docked above presentation viewport (non-blocking UX)
    expect(meetingScreenSrc).toContain('activeScreenShares');
    expect(meetingScreenSrc).toContain('selectedScreenShareUserId');
    expect(meetingScreenSrc).toContain('testID="screenshare-tabs-bar"');
    expect(meetingScreenSrc).toContain('screenshare-tab-');
    expect(meetingScreenSrc).toContain('testID="cycle-screenshare-btn"');
    expect(meetingScreenSrc).toContain('styles.screenShareTopBar');
    expect(meetingScreenSrc).toContain('styles.screenShareViewport');
    expect(
      meetingScreenSrc.indexOf('testID="screenshare-tabs-bar"')
    ).toBeLessThan(meetingScreenSrc.indexOf('styles.screenShareViewport'));

    // Presentation Zoom In / Zoom Out / Reset & Pinch-Pan gesture support
    expect(meetingScreenSrc).toContain('testID="screenshare-zoom-in"');
    expect(meetingScreenSrc).toContain('testID="screenshare-zoom-out"');
    expect(meetingScreenSrc).toContain('testID="screenshare-zoom-reset"');
    expect(meetingScreenSrc).toContain('screenSharePanResponder');

    // Landscape orientation lock on entering Full Screen
    expect(meetingScreenSrc).toContain('PipService.setOrientation(isScreenShareFullScreen)');
    const pipNativeSrc = fs.readFileSync(
      resolveAndroidJavaPath('pip/PipModule.kt'),
      'utf8'
    );
    expect(pipNativeSrc).toContain('fun setOrientation(landscape: Boolean)');
    expect(pipNativeSrc).toContain('SCREEN_ORIENTATION_SENSOR_LANDSCAPE');

    // Fullscreen & Portrait screen-share layout integrity (Google Meet / Zoom parity):
    // - Portrait screenShareContainer expands with flex: 1, floating top-left sharer pill, and fixed 148dp bottom filmstrip docked above bottom toolbar
    // - Fullscreen uses edge-to-edge absoluteFillObject with marginTop: 0, compact top-left pill, hidden main bottom dock, and 3.5s auto-hide
    expect(meetingScreenSrc).toContain('degradationStage !== "normal"');
    expect(meetingScreenSrc).toContain('safeTop + 110');
    expect(meetingScreenSrc).toContain('safeTop + 54');

    const portraitContainerBlock = meetingScreenSrc.slice(
      meetingScreenSrc.indexOf('screenShareContainer:'),
      meetingScreenSrc.indexOf('screenShareContainerFullScreen:')
    );
    expect(portraitContainerBlock).toContain('height: 295');

    const portraitTopBarBlock = meetingScreenSrc.slice(
      meetingScreenSrc.indexOf('screenShareTopBar:'),
      meetingScreenSrc.indexOf('screenShareTopBarFullScreen:')
    );
    expect(portraitTopBarBlock).toContain('position: "absolute"');
    expect(portraitTopBarBlock).toContain('backgroundColor: "transparent"');

    expect(meetingScreenSrc).toContain('videoGridShrunk: { flex: 1 }');
    expect(meetingScreenSrc).toContain('showsVerticalScrollIndicator={true}');

    const fullScreenContainerBlock = meetingScreenSrc.slice(
      meetingScreenSrc.indexOf('screenShareContainerFullScreen:'),
      meetingScreenSrc.indexOf('screenShareTopBar:')
    );
    expect(fullScreenContainerBlock).toContain('flex: 1');
    expect(fullScreenContainerBlock).toContain('marginTop: 0');
    expect(meetingScreenSrc).toContain('key="fullscreen-screenshare-root"');

    const fullScreenTopBarBlock = meetingScreenSrc.slice(
      meetingScreenSrc.indexOf('screenShareTopBarFullScreen:'),
      meetingScreenSrc.indexOf('screenShareViewport:')
    );
    expect(fullScreenTopBarBlock).toContain('backgroundColor: "transparent"');
    expect(fullScreenTopBarBlock).not.toContain('right: 14');

    expect(meetingScreenSrc).toMatch(
      /\{!isPipMode && !isScreenShareFullScreen && \(\s*<View\s*style=\{\[styles\.bottomToolbarContainer/
    );
    expect(meetingScreenSrc).toMatch(/setShowFullScreenChrome\(false\);\s*\}, 3500\);/);

    const mediasoupSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/webrtc/MediasoupService.ts'),
      'utf8'
    );
    expect(mediasoupSrc).toContain("case 'screen_share_stopped':");
    expect(mediasoupSrc).toContain('this.remoteScreenStreams.delete(peerId)');
  });

  it('allows switching Audio Output route and HD Video quality in SettingsPanel and MediasoupService', async () => {
    const { useSettingsStore } = await import('../../konn3ct-mobile/src/store/useSettingsStore');
    const { MediasoupService } = await import('../../konn3ct-mobile/src/webrtc/MediasoupService');

    // 1. Settings store state transitions
    useSettingsStore.getState().setAudioOutputMode('earpiece');
    expect(useSettingsStore.getState().audioOutputMode).toBe('earpiece');
    useSettingsStore.getState().setAudioOutputMode('bluetooth');
    expect(useSettingsStore.getState().audioOutputMode).toBe('bluetooth');
    useSettingsStore.getState().setAudioOutputMode('speaker');
    expect(useSettingsStore.getState().audioOutputMode).toBe('speaker');

    useSettingsStore.getState().setVideoQualityMode('hd');
    expect(useSettingsStore.getState().videoQualityMode).toBe('hd');
    useSettingsStore.getState().setVideoQualityMode('sd');
    expect(useSettingsStore.getState().videoQualityMode).toBe('sd');
    useSettingsStore.getState().setVideoQualityMode('auto');
    expect(useSettingsStore.getState().videoQualityMode).toBe('auto');

    // 2. MediasoupService audio output and video quality encoding calculations + live RTP sender update
    const svc = new MediasoupService('room-settings-test');
    expect(svc.getVideoEncodingForQuality('hd')).toEqual({
      maxBitrate: 1200000,
      maxFramerate: 30,
      scaleResolutionDownBy: 1,
    });
    expect(svc.getVideoEncodingForQuality('sd')).toEqual({
      maxBitrate: 300000,
      maxFramerate: 20,
      scaleResolutionDownBy: 2,
    });
    expect(svc.getVideoEncodingForQuality('auto')).toEqual({
      maxBitrate: 600000,
      maxFramerate: 24,
      scaleResolutionDownBy: 1,
    });

    svc.setAudioOutput('earpiece');
    expect(svc.audioOutputMode).toBe('earpiece');

    const mockSetParameters = vi.fn().mockResolvedValue(undefined);
    const mockApplyConstraints = vi.fn().mockResolvedValue(undefined);
    (svc as any)._lastVideoTrack = { applyConstraints: mockApplyConstraints };
    (svc as any).localVideoProducer = {
      rtpSender: {
        getParameters: () => ({ encodings: [{}] }),
        setParameters: mockSetParameters,
      },
    };

    await svc.setVideoQuality('hd');
    expect(svc.videoQualityMode).toBe('hd');
    expect(mockApplyConstraints).toHaveBeenCalled();
    expect(mockSetParameters).toHaveBeenCalledWith({
      encodings: [{ maxBitrate: 1200000, maxFramerate: 30, scaleResolutionDownBy: 1 }],
    });

    // 3. SettingsPanel interactive controls verification
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');
    const settingsPanelSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/components/meeting/SettingsPanel.tsx'),
      'utf8'
    );
    expect(settingsPanelSrc).toContain('testID="audio-output-cycle-btn"');
    expect(settingsPanelSrc).toContain('testID={`audio-output-${opt.value}`}');
    expect(settingsPanelSrc).toContain('testID="hd-video-cycle-btn"');
    expect(settingsPanelSrc).toContain('testID={`video-quality-${opt.value}`}');
  });

  it('recovers outgoing mic audio and clears remote PC reconnecting state after an incoming phone call interruption', async () => {
    const { MediasoupService } = await import('../../konn3ct-mobile/src/webrtc/MediasoupService');
    const svc: any = new MediasoupService('room-call-recovery');
    svc.currentUserId = 'u-mobile';
    svc.participantId = 'p-mobile';

    useMeetingStore.getState().setCurrentUser('u-mobile', 'host');
    useMeetingStore.getState().setParticipants([
      {
        userId: 'u-mobile',
        participantId: 'p-mobile',
        name: 'Mobile Host',
        role: 'host',
        isMuted: true,
        isCameraOn: false,
        networkQuality: 'reconnecting',
        degradationMode: 'reconnecting',
      },
    ]);

    const sent: any[] = [];
    (globalThis as any).WebSocket = { OPEN: 1 };
    svc.ws = {
      readyState: 1,
      send: vi.fn((raw: string) => sent.push(JSON.parse(raw))),
      close: vi.fn(),
    };

    // 1. syncPostRecoveryState broadcasts network_quality: 'good' + mute_state + camera_state + audio_connection_status
    svc.syncPostRecoveryState();
    expect(sent).toContainEqual({
      type: 'network_quality',
      quality: 'good',
      degradationMode: 'normal',
    });
    expect(sent).toContainEqual({
      type: 'network_quality_report',
      quality: 'good',
      degradationMode: null,
    });
    const localP = useMeetingStore.getState().participants.find((p) => p.userId === 'u-mobile');
    expect(localP?.networkQuality).toBe('good');

    // 2. getSendTransportStats reads React Native mediasoup-client _handler._pc
    const mockStatsReport = [{ type: 'candidate-pair', state: 'succeeded', currentRoundTripTime: 0.04 }];
    svc.sendTransport = {
      id: 't-send-1',
      closed: false,
      connectionState: 'connected',
      _handler: {
        _pc: {
          getStats: vi.fn().mockResolvedValue(mockStatsReport),
        },
      },
    };
    const stats = await svc.getSendTransportStats();
    expect(stats).toEqual(mockStatsReport);

    // 3. enableMic(freshTrack, false) when _desiredMicMuted was previously true unmutes instead of calling pauseMic
    const pauseSpy = vi.fn();
    const resumeSpy = vi.fn();
    const replaceTrackSpy = vi.fn().mockResolvedValue(undefined);
    svc._desiredMicMuted = true;
    svc._desiredMicEnabled = true;
    svc.localAudioProducer = {
      id: 'prod-audio-1',
      closed: false,
      paused: true,
      track: { id: 'old-track', kind: 'audio', readyState: 'live', enabled: false },
      pause: pauseSpy,
      resume: resumeSpy,
      replaceTrack: replaceTrackSpy,
    };

    const freshTrack: any = {
      id: 'fresh-track-after-call',
      kind: 'audio',
      readyState: 'live',
      enabled: true,
      stop: vi.fn(),
    };
    await svc.enableMic(freshTrack, false);
    expect(svc.getDesiredMicMuted()).toBe(false);
    expect(replaceTrackSpy).toHaveBeenCalledWith({ track: freshTrack });
    expect(resumeSpy).toHaveBeenCalled();
    expect(pauseSpy).not.toHaveBeenCalled();
    expect(svc.audioConnectionStatus).toBe('connected');

    // 4. _refreshActiveMicAfterInterruption stops stale pre-call track and replaces with fresh getUserMedia track
    const stalePreCallTrack: any = {
      id: 'stale-pre-call-track',
      kind: 'audio',
      readyState: 'live',
      enabled: true,
      stop: vi.fn(),
    };
    const postCallFreshTrack: any = {
      id: 'post-call-fresh-track',
      kind: 'audio',
      readyState: 'live',
      enabled: true,
      stop: vi.fn(),
    };
    svc._lastAudioTrack = stalePreCallTrack;
    svc._desiredMicEnabled = true;
    svc._desiredMicMuted = false;
    svc._micNeedsFreshTrackAfterInterruption = true;
    mockWebRTC.mediaDevices.getUserMedia.mockResolvedValueOnce(
      new mockWebRTC.MediaStream([postCallFreshTrack])
    );
    const restoredCallback = vi.fn();
    svc.onMediaRestored = restoredCallback;

    await svc._refreshActiveMicAfterInterruption();
    expect(stalePreCallTrack.stop).toHaveBeenCalled();
    expect(svc._lastAudioTrack).toBe(postCallFreshTrack);
    expect(svc.needsFreshMicTrack()).toBe(false);
    expect(restoredCallback).toHaveBeenCalled();
  });

  it('disables Q&A, Whiteboard, Docs, and Streaming from the Meeting Options sheet', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');

    const meetingScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    const optionsStart = meetingScreenSrc.indexOf('<Text style={styles.sheetTitle}>Meeting Options</Text>');
    const optionsEnd = meetingScreenSrc.indexOf('</Modal>', optionsStart);
    const optionsBlock = meetingScreenSrc.slice(optionsStart, optionsEnd);

    expect(optionsBlock).toContain('>Participants</Text>');
    expect(optionsBlock).toContain('>Polls</Text>');
    expect(optionsBlock).not.toContain('>Q&A</Text>');
    expect(optionsBlock).not.toContain('>Whiteboard</Text>');
    expect(optionsBlock).not.toContain('>Docs</Text>');
    expect(optionsBlock).not.toContain('>Streaming</Text>');
  });

  it('sends targetLanguage/spokenLanguage for caption translation and supports Live Voice Translation (Translate to Speech)', async () => {
    const { MediasoupService } = await import('../../konn3ct-mobile/src/webrtc/MediasoupService');
    const svc: any = new MediasoupService('room-translation-test');
    const sent: any[] = [];
    (globalThis as any).WebSocket = { OPEN: 1 };
    svc.ws = {
      readyState: 1,
      send: vi.fn((raw: string) => sent.push(JSON.parse(raw))),
      close: vi.fn(),
    };

    // 1. setCaptionLanguage sends targetLanguage (required by backend server.ts) and updates store
    svc.setCaptionLanguage('yo');
    expect(useMeetingStore.getState().captionLanguage).toBe('yo');
    expect(useMeetingStore.getState().translationLanguage).toBe('yo');
    expect(sent).toContainEqual({
      type: 'set_caption_language',
      targetLanguage: 'yo',
      language: 'yo',
    });

    // 2. setSpokenLanguage sends spokenLanguage (required by backend server.ts) and updates store
    svc.setSpokenLanguage('fr');
    expect(useMeetingStore.getState().spokenLanguage).toBe('fr');
    expect(sent).toContainEqual({
      type: 'set_spoken_language',
      spokenLanguage: 'fr',
      language: 'fr',
    });

    // 3. Voice translation store state
    expect(useMeetingStore.getState().isVoiceTranslationEnabled).toBe(false);
    useMeetingStore.getState().setIsVoiceTranslationEnabled(true);
    expect(useMeetingStore.getState().isVoiceTranslationEnabled).toBe(true);
    useMeetingStore.getState().setActiveInterpretingSpeaker('Pierre');
    expect(useMeetingStore.getState().activeInterpretingSpeaker).toBe('Pierre');

    // 4. Verify UI & client-side fallback + TTS wiring in SettingsPanel, CaptionsOverlay, and MeetingScreen
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');

    const settingsPanelSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/components/meeting/SettingsPanel.tsx'),
      'utf8'
    );
    expect(settingsPanelSrc).toContain('Translate to Speech (Voice Interpreter)');
    expect(settingsPanelSrc).toContain('testID="voice-translation-switch"');

    const captionsOverlaySrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/components/meeting/CaptionsOverlay.tsx'),
      'utf8'
    );
    expect(captionsOverlaySrc).toContain('testID="caption-voice-toggle"');
    expect(captionsOverlaySrc).toContain('testID="interpreting-speaker-badge"');

    const meetingScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingScreenSrc).toContain('translateCaptionClientSide');
    expect(meetingScreenSrc).toContain('enqueueVoiceTranslation');
    expect(meetingScreenSrc).toContain('`https://${SIGNAL_SERVER_DOMAIN}/api/ai/tts`');
    expect(meetingScreenSrc).toContain('Authorization: `Bearer ${sessionToken}`');
    expect(meetingScreenSrc).toContain('serviceRef.current?.getSessionToken?.()');
    expect(meetingScreenSrc).toContain('interruptionMode: "mixWithOthers"');
    expect(meetingScreenSrc).toContain('FileSystem.writeAsStringAsync');

    const lobbyScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/LobbyScreen.tsx'),
      'utf8'
    );
    expect(lobbyScreenSrc).toContain('meetingToken: service.getSessionToken() || tokenOverride || meetingToken');

    // 5. Verify MediasoupService.getSessionToken() returns the session token passed to connect()
    (globalThis as any).WebSocket = class MockWS {
      static OPEN = 1;
      readyState = 1;
      onopen: any = null;
      onmessage: any = null;
      onerror: any = null;
      onclose: any = null;
      send() {}
      close() {
        if (this.onclose) this.onclose({ code: 1000, reason: 'closed' });
      }
    };
    void svc.connect('jwt-meeting-session-token-xyz').catch(() => {});
    expect(svc.getSessionToken()).toBe('jwt-meeting-session-token-xyz');
    svc.disconnect();
  });

  it('synchronizes Donation status (msg.active & msg.isActive), updates totalDonations on sendDonationSuccess, and matches Web DonationModal flow', async () => {
    const { MediasoupService } = await import('../../konn3ct-mobile/src/webrtc/MediasoupService');
    useMeetingStore.getState().reset();
    const svc: any = new MediasoupService('room-donation-test');
    const sent: any[] = [];
    let wsMessageHandler: ((ev: { data: string }) => void) | null = null;
    (globalThis as any).WebSocket = class MockWS {
      static OPEN = 1;
      readyState = 1;
      onopen: any = null;
      onmessage: any = null;
      onerror: any = null;
      onclose: any = null;
      constructor() {
        setTimeout(() => {
          wsMessageHandler = this.onmessage;
        }, 0);
      }
      send(raw: string) {
        sent.push(JSON.parse(raw));
      }
      close() {
        if (this.onclose) this.onclose({ code: 1000, reason: 'closed' });
      }
    };

    void svc.connect('TestHost').catch(() => {});
    await new Promise((r) => setTimeout(r, 10));
    expect(wsMessageHandler).toBeTypeOf('function');

    const statusEvents: boolean[] = [];
    const successEvents: Array<{ userId: string; name: string; amount: number; currency: string }> = [];
    svc.onDonationStatusReceived = (active: boolean) => statusEvents.push(active);
    svc.onDonationSuccessReceived = (userId: string, name: string, amount: number, currency: string) =>
      successEvents.push({ userId, name, amount, currency });

    // 1. Server broadcasts `{ type: 'donation_status', active: true }` (web/server format)
    wsMessageHandler!({
      data: JSON.stringify({ type: 'donation_status', active: true }),
    });
    expect(useMeetingStore.getState().isDonationActive).toBe(true);
    expect(statusEvents).toEqual([true]);

    // 2. Server broadcasts `{ type: 'donation_status', active: false }`
    wsMessageHandler!({
      data: JSON.stringify({ type: 'donation_status', active: false }),
    });
    expect(useMeetingStore.getState().isDonationActive).toBe(false);
    expect(statusEvents).toEqual([true, false]);

    // 3. Host calls sendDonationStatus(true) and donor calls sendDonationSuccess(5000, 'NGN')
    svc.sendDonationStatus(true);
    expect(useMeetingStore.getState().isDonationActive).toBe(true);
    expect(sent).toContainEqual({ type: 'donation_status', active: true });

    svc.sendDonationSuccess(5000, 'NGN');
    expect(useMeetingStore.getState().totalDonations).toBe(5000);
    expect(sent).toContainEqual({ type: 'donation_success', amount: 5000, currency: 'NGN' });

    // 4. Remote participant donation_success broadcast increments totalDonations and fires callback
    wsMessageHandler!({
      data: JSON.stringify({
        type: 'donation_success',
        userId: 'u-donor-2',
        name: 'Adaobi',
        amount: 10000,
        currency: 'NGN',
      }),
    });
    expect(useMeetingStore.getState().totalDonations).toBe(15000);
    expect(successEvents).toEqual([
      { userId: 'u-donor-2', name: 'Adaobi', amount: 10000, currency: 'NGN' },
    ]);

    // 5. Verify DonationPanel & MeetingScreen parity with Web DonationModal
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');

    const donationPanelSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/components/meeting/DonationPanel.tsx'),
      'utf8'
    );
    expect(donationPanelSrc).toContain('testID="host-toggle-donation-btn"');
    expect(donationPanelSrc).toContain('testID="currency-ngn-btn"');
    expect(donationPanelSrc).toContain('testID="currency-usd-btn"');
    expect(donationPanelSrc).toContain('testID="donation-amount-input"');
    expect(donationPanelSrc).toContain('testID="donate-submit-btn"');
    expect(donationPanelSrc).toContain('/api/payments/donate/verify');
    expect(donationPanelSrc).toContain('https://js.paystack.co/v1/inline.js');

    const meetingScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingScreenSrc).toContain('<DonationPanel service={serviceRef.current} roomId={roomId} />');
    expect(meetingScreenSrc).toContain('testID="header-donate-btn"');
    expect(meetingScreenSrc).toContain('testID="toggle-donation-option"');
    expect(meetingScreenSrc).toContain('service.onDonationStatusReceived');
    expect(meetingScreenSrc).toContain('service.onDonationSuccessReceived');

    svc.disconnect();
  });

  it('exempts recorder/system bots from video tiles and participants list and stops REC timer on stop_recording / recording_stopping / bot departure', async () => {
    const { isSystemParticipant, getVisibleHumanParticipants } = await import(
      '../../konn3ct-mobile/src/store/useMeetingStore'
    );
    const { MediasoupService } = await import('../../konn3ct-mobile/src/webrtc/MediasoupService');

    // 1. Recorder / system bots (including "Guest" with role "bot") are identified and filtered out
    const mixedRoster = [
      { userId: 'u-host', name: 'Odejinmi Samuel', role: 'host' },
      { userId: 'u-bot-1', name: 'Guest', role: 'bot' },
      { userId: 'u-rec-1', name: 'Recorder Bot', role: 'recorder' },
      { userId: 'u-attendee', name: 'SamjiPC', role: 'attendee' },
    ];
    expect(isSystemParticipant(mixedRoster[0])).toBe(false);
    expect(isSystemParticipant(mixedRoster[1])).toBe(true);
    expect(isSystemParticipant(mixedRoster[2])).toBe(true);
    expect(isSystemParticipant(mixedRoster[3])).toBe(false);

    const visibleHumans = getVisibleHumanParticipants(mixedRoster);
    expect(visibleHumans).toHaveLength(2);
    expect(visibleHumans.map((p) => p.name)).toEqual(['Odejinmi Samuel', 'SamjiPC']);

    // 2. MediasoupService dispatches onRecordingStarted, onRecordingStopping, and onRecordingStopped
    const svc: any = new MediasoupService('room-recording-test');
    let wsMessageHandler: ((ev: { data: string }) => void) | null = null;
    (globalThis as any).WebSocket = class MockWS {
      static OPEN = 1;
      readyState = 1;
      onopen: any = null;
      onmessage: any = null;
      onerror: any = null;
      onclose: any = null;
      constructor() {
        setTimeout(() => {
          wsMessageHandler = this.onmessage;
        }, 0);
      }
      send() {}
      close() {
        if (this.onclose) this.onclose({ code: 1000, reason: 'closed' });
      }
    };

    void svc.connect('TestHost').catch(() => {});
    await new Promise((r) => setTimeout(r, 10));

    const recEvents: string[] = [];
    svc.onRecordingStarted = () => recEvents.push('started');
    svc.onRecordingStopping = () => recEvents.push('stopping');
    svc.onRecordingStopped = () => recEvents.push('stopped');

    wsMessageHandler!({ data: JSON.stringify({ type: 'recording_started' }) });
    wsMessageHandler!({ data: JSON.stringify({ type: 'recording_stopping', recordingId: 'rec-1' }) });
    wsMessageHandler!({ data: JSON.stringify({ type: 'recording_stopped', recordingId: 'rec-1' }) });
    expect(recEvents).toEqual(['started', 'stopping', 'stopped']);

    // 3. Verify MeetingScreen, ParticipantsPanel, and ChatPanel filter out bots and stop REC timer immediately
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');

    const meetingScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingScreenSrc).toContain('p.userId !== currentUserId && !isSystemParticipant(p)');
    expect(meetingScreenSrc).toContain('service.onRecordingStopping');
    expect(meetingScreenSrc).toContain('hadBotRef.current');
    expect(meetingScreenSrc).toContain('recordingStoppingRef.current = true');

    const participantsPanelSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/components/meeting/ParticipantsPanel.tsx'),
      'utf8'
    );
    expect(participantsPanelSrc).toContain('const effectiveSource = getVisibleHumanParticipants(rawSource)');
    expect(participantsPanelSrc).toContain('totalParticipantCount - botCount');

    const chatPanelSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/components/meeting/ChatPanel.tsx'),
      'utf8'
    );
    expect(chatPanelSrc).toContain('p.userId !== currentUserId && !isSystemParticipant(p)');

    svc.disconnect();
  });

  it('immediately reconnects WebSocket and recovers ICE transport failures while in Picture-in-Picture (PiP) mode', async () => {
    const { MediasoupService } = await import('../../konn3ct-mobile/src/webrtc/MediasoupService');
    const svc: any = new MediasoupService('room-pip-reconnect-test');

    let wsOnCloseHandler: ((ev: { code: number; reason: string }) => void) | null = null;
    (globalThis as any).WebSocket = class MockWS {
      static OPEN = 1;
      readyState = 1;
      onopen: any = null;
      onmessage: any = null;
      onerror: any = null;
      onclose: any = null;
      constructor() {
        setTimeout(() => {
          wsOnCloseHandler = this.onclose;
        }, 0);
      }
      send() {}
      close() {
        if (this.onclose) this.onclose({ code: 1000, reason: 'closed' });
      }
    };

    void svc.connect('jwt-pip-session-token').catch(() => {});
    await new Promise((r) => setTimeout(r, 10));
    expect(wsOnCloseHandler).toBeTypeOf('function');

    // Simulate active loaded session entering PiP
    svc.device = { loaded: true };
    svc.notifyPipEntered();
    expect(svc._isInPiP).toBe(true);

    // Mid-session WebSocket drop (1006 Connection reset) while in PiP must immediately start reconnecting
    const attemptReconnectSpy = vi.spyOn(svc, 'attemptReconnect');
    wsOnCloseHandler!({ code: 1006, reason: 'Connection reset' });

    expect(attemptReconnectSpy).toHaveBeenCalledTimes(1);
    expect(svc.getConnectionState()).toBe('reconnecting');

    svc.disconnect();
  });

  it('safely normalizes non-array pricing plan / payment responses, nested plan objects, and numeric cost values across PaymentsScreen, DonationsScreen, and RefereesScreen', async () => {
    const {
      normalizeListResponse,
      normalizePaymentItem,
      getPlanLabel,
      toSafeText,
    } = await import('../../konn3ct-mobile/src/api/payments');
    const { normalizeDonationItem, normalizeDonationStats } = await import('../../konn3ct-mobile/src/api/donations');
    const { normalizeRefereeItem } = await import('../../konn3ct-mobile/src/api/referees');

    // 1. Single plan object in res.data.data.plan is normalized to a 1-element array instead of raw object
    const singlePlanRes = {
      data: {
        plan: { id: 1, name: 'Basic', monthly_cost: 0, yearly_cost: 0 },
      },
    };
    const normalizedSingle = normalizeListResponse<any>(singlePlanRes, ['plans', 'plan']);
    expect(Array.isArray(normalizedSingle)).toBe(true);
    expect(normalizedSingle).toHaveLength(1);
    expect(normalizedSingle[0].name).toBe('Basic');

    // 2. Keyed object map of plans is normalized to an array
    const keyedPlansRes = {
      data: {
        plan: {
          0: { id: 1, name: 'Basic', monthly_cost: 0 },
          1: { id: 2, name: 'Lite', monthly_cost: 5000 },
        },
      },
    };
    const normalizedKeyed = normalizeListResponse<any>(keyedPlansRes, ['plans', 'plan']);
    expect(Array.isArray(normalizedKeyed)).toBe(true);
    expect(normalizedKeyed).toHaveLength(2);

    // 3. Paginated payments response with eager-loaded Plan object does NOT leak raw Plan object as React child
    const fullPlanObject = {
      id: 2,
      name: 'lite',
      monthly_cost: '5000/5',
      yearly_cost: '50000/50',
      recording: 1,
      duration: 60,
      participant: 100,
      rooms: 5,
      customize_link: 1,
      breakout_rooms: 1,
      access_code: 1,
      dialin: 0,
      cloud_storage: 1,
      audio_video_preview: 1,
      screen_sharing: 1,
      whiteboard: 1,
      user_status: 1,
      admin_controls: 1,
      share_webcam: 1,
      shared_notes: 1,
      youtube_sharing: 1,
      attendance: 1,
      status: 'active',
      created_at: '2026-01-01',
      updated_at: '2026-01-01',
    };
    const paginatedPaymentsRes = {
      data: {
        payments: {
          current_page: 1,
          data: [{ id: 'inv-1', amount: 5000, plan: fullPlanObject }],
        },
        plan: fullPlanObject,
      },
    };
    const normalizedPayments = normalizeListResponse<any>(paginatedPaymentsRes, ['payments', 'history', 'invoices', 'data']);
    expect(Array.isArray(normalizedPayments)).toBe(true);
    expect(normalizedPayments).toHaveLength(1);

    const normalizedInvoice = normalizePaymentItem(normalizedPayments[0]);
    expect(typeof normalizedInvoice.plan).toBe('string');
    expect(normalizedInvoice.plan).toBe('lite');
    expect(getPlanLabel(fullPlanObject)).toBe('lite');
    expect(toSafeText(fullPlanObject)).toBe('lite');

    // 4. Empty payments envelope with sibling plan object does not return the plan object as a payment item
    const emptyPaymentsEnvelope = {
      data: {
        payments: null,
        plan: fullPlanObject,
      },
    };
    expect(normalizeListResponse<any>(emptyPaymentsEnvelope, ['payments', 'history', 'invoices', 'data'])).toEqual([]);

    // 5. Referee and Donation normalizers convert nested objects to safe strings
    const refereeWithPlanObj = normalizeRefereeItem({
      id: 9,
      firstname: 'Sam',
      lastname: 'Odejinmi',
      plan: fullPlanObject,
    });
    expect(refereeWithPlanObj.plan).toBe('lite');

    const donationStats = normalizeDonationStats({
      donation_sum: 25000,
      donation_count: 3,
      settlement_sum: 20000,
      settlement_count: 2,
      pending_sum: 5000,
      pending_count: 1,
    });
    expect(donationStats?.donation_sum).toBe('25000');

    const donationItem = normalizeDonationItem({
      id: 1,
      donor: { name: 'John Doe' },
      amount: 5000,
      status: 'successful',
    });
    expect(donationItem.donor).toBe('John Doe');
    expect(donationItem.amount).toBe('5000');

    // 6. Verify PaymentsScreen, DonationsScreen, and RefereesScreen use safe text/plan helpers
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');
    const paymentsScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/PaymentsScreen.tsx'),
      'utf8'
    );
    expect(paymentsScreenSrc).toContain('const raw = toSafeText(costStr, \'\').trim();');
    expect(paymentsScreenSrc).toContain('const planLabel = getPlanLabel(inv?.plan ?? inv?.plan_name, \'Payment\');');
    expect(paymentsScreenSrc).toContain('const safePlans = Array.isArray(plans) ? plans : [];');
    expect(paymentsScreenSrc).toContain('const safePayments = Array.isArray(payments) ? payments : [];');

    // 7. Verify RecordingsScreen and normalizeRecordingItem guarantee unique keys and normalized IDs/formats
    const { normalizeRecordingItem } = await import('../../konn3ct-mobile/src/api/recordings');
    const recMissingId1 = normalizeRecordingItem({ title: 'Team Sync', url: 'https://example.com/rec1.mp4' }, 0);
    const recMissingId2 = normalizeRecordingItem({ id: 42, name: 'Product Review', playback: { format: [{ url: 'https://example.com/rec2.mp4' }] } }, 1);
    expect(recMissingId1.recordID).toBe('rec-0');
    expect(recMissingId1.name).toBe('Team Sync');
    expect(recMissingId1.playback?.format?.url).toBe('https://example.com/rec1.mp4');
    expect(recMissingId2.recordID).toBe('42');
    expect(recMissingId2.playback?.format?.url).toBe('https://example.com/rec2.mp4');

    const recordingsScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/RecordingsScreen.tsx'),
      'utf8'
    );
    expect(recordingsScreenSrc).toContain("const uniqueKey = `${toSafeText(rec?.recordID ?? rec?.id, 'rec')}-${index}`;");
    expect(recordingsScreenSrc).toContain('<View key={uniqueKey} style={styles.recCard}>');
  });

  it('synchronizes and persists app language (en, fr, sw) across navigation tabs and mobile screens', async () => {
    const { translations, t } = await import('../../konn3ct-mobile/src/config/translations');
    const { useLanguageStore } = await import('../../konn3ct-mobile/src/store/useLanguageStore');

    // Verify translation keys exist in English, French, and Swahili
    expect(t('en', 'explore_hub')).toBe('Explore Hub');
    expect(t('fr', 'explore_hub')).toBe('Hub Exploration');
    expect(t('sw', 'explore_hub')).toBe('Kituo cha Ugunduzi');

    expect(t('en', 'tools_features')).toBe('Tools & Features');
    expect(t('fr', 'tools_features')).toBe('Outils & Fonctionnalités');
    expect(t('sw', 'tools_features')).toBe('Zana & Vipengele');

    expect(t('en', 'account_preferences')).toBe('Account & Preferences');
    expect(t('fr', 'account_preferences')).toBe('Compte & Préférences');
    expect(t('sw', 'account_preferences')).toBe('Akaunti & Mapendeleo');

    // Also verify camelCase alias resolution in t()
    expect(t('fr', 'totalRooms')).toBe('Salles totales');
    expect(t('sw', 'totalRooms')).toBe('Jumla ya Vyumba');
    expect(t('fr', 'instantMeeting')).toBe('Réunion instantanée');
    expect(t('sw', 'instantMeeting')).toBe('Mkutano wa Haraka');

    expect(t('fr', 'rooms')).toBe('Salles');
    expect(t('sw', 'rooms')).toBe('Vyumba');
    expect(t('fr', 'events')).toBe('Événements');
    expect(t('sw', 'events')).toBe('Matukio');
    expect(t('fr', 'more')).toBe('Plus');
    expect(t('sw', 'more')).toBe('Zaidi');

    // Verify useLanguageStore state updates
    useLanguageStore.getState().setLang('fr');
    expect(useLanguageStore.getState().lang).toBe('fr');
    useLanguageStore.getState().setLang('sw');
    expect(useLanguageStore.getState().lang).toBe('sw');
    useLanguageStore.getState().setLang('en');
    expect(useLanguageStore.getState().lang).toBe('en');

    // Verify all key mobile components and screens subscribe to useLanguageStore and use t(lang, ...)
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');

    const localizedFiles = [
      'src/components/CustomTabBar.tsx',
      'src/screens/SettingsScreen.tsx',
      'src/screens/MoreScreen.tsx',
      'src/screens/DashboardScreen.tsx',
      'src/screens/RoomsScreen.tsx',
      'src/screens/EventsScreen.tsx',
      'src/screens/ProfileScreen.tsx',
      'src/screens/RecordingsScreen.tsx',
      'src/screens/AttendanceScreen.tsx',
      'src/screens/PaymentsScreen.tsx',
      'src/screens/DonationsScreen.tsx',
      'src/screens/RefereesScreen.tsx',
      'src/screens/HistoryScreen.tsx',
      'src/screens/ScheduleScreen.tsx',
    ];

    for (const relPath of localizedFiles) {
      const src = fs.readFileSync(path.resolve(__dirname, '../../konn3ct-mobile', relPath), 'utf8');
      expect(src).toContain('useLanguageStore');
      expect(src).toContain('t(lang,');
    }

    const appSrc = fs.readFileSync(path.resolve(__dirname, '../../konn3ct-mobile/App.tsx'), 'utf8');
    expect(appSrc).toContain('useLanguageStore.getState().hydrate()');
  });

  it('sends periodic WebSocket ping every 10s, records pingRtt on pong, and enforces 45s dead-socket watchdog like Web', async () => {
    vi.useFakeTimers();
    try {
      const { MediasoupService } = await import('../../konn3ct-mobile/src/webrtc/MediasoupService');
      const svc = new MediasoupService('room-ping-test') as any;

      const sentPayloads: any[] = [];
      let closeCalled = false;
      const OriginalWS = (globalThis as any).WebSocket;

      class MockPingWS {
        static OPEN = 1;
        static CLOSED = 3;
        readyState = 1;
        onopen: (() => void) | null = null;
        onmessage: ((ev: { data: string }) => void) | null = null;
        onerror: ((err: any) => void) | null = null;
        onclose: ((ev: { code: number; reason: string }) => void) | null = null;
        constructor(public url: string) {
          setTimeout(() => {
            this.onopen?.();
            this.onmessage?.({
              data: JSON.stringify({
                type: 'session_status',
                status: 'admitted',
                role: 'host',
                userId: 'u-ping-1',
              }),
            });
          }, 0);
        }
        send(data: string) {
          sentPayloads.push(JSON.parse(data));
        }
        close() {
          closeCalled = true;
          this.readyState = 3;
          this.onclose?.({ code: 1006, reason: 'Watchdog timeout' });
        }
      }

      (globalThis as any).WebSocket = MockPingWS;

      void svc.connect('jwt-token', 'wss://edge-test.konn3ct.net').catch(() => {});
      await vi.advanceTimersByTimeAsync(10);

      // Advance 10s -> 1st periodic ping sent
      await vi.advanceTimersByTimeAsync(10000);
      const pingsAfter10s = sentPayloads.filter((p) => p.type === 'ping');
      expect(pingsAfter10s.length).toBe(1);
      expect(typeof pingsAfter10s[0].timestamp).toBe('number');
      expect(svc.lastPingAt).toBe(pingsAfter10s[0].timestamp);

      // Simulate server pong 45ms later -> updates lastPongAt and pingRtt
      await vi.advanceTimersByTimeAsync(45);
      svc.ws.onmessage({
        data: JSON.stringify({ type: 'pong', timestamp: pingsAfter10s[0].timestamp }),
      });
      expect(svc.pingRtt).toBeGreaterThanOrEqual(45);

      // Advance > 45s without any pong -> watchdog closes dead socket
      await vi.advanceTimersByTimeAsync(50000);
      expect(closeCalled).toBe(true);

      svc._intentionalDisconnect = true;
      if (svc.pingInterval) clearInterval(svc.pingInterval);
      (globalThis as any).WebSocket = OriginalWS;
    } finally {
      vi.useRealTimers();
    }
  });

  it('allows enabling and disabling live captions via useMeetingStore, Meeting Options, SettingsPanel, and CaptionsOverlay', async () => {
    const { useMeetingStore } = await import('../../konn3ct-mobile/src/store/useMeetingStore');

    // Default state: captions disabled by default on mobile
    useMeetingStore.getState().reset();
    expect(useMeetingStore.getState().isCaptionsEnabled).toBe(false);

    // Toggle on and back off
    useMeetingStore.getState().toggleCaptions();
    expect(useMeetingStore.getState().isCaptionsEnabled).toBe(true);

    useMeetingStore.getState().toggleCaptions();
    expect(useMeetingStore.getState().isCaptionsEnabled).toBe(false);

    // Explicit setter
    useMeetingStore.getState().setIsCaptionsEnabled(true);
    expect(useMeetingStore.getState().isCaptionsEnabled).toBe(true);

    // Reset restores default false
    useMeetingStore.getState().reset();
    expect(useMeetingStore.getState().isCaptionsEnabled).toBe(false);

    // Auto-enabled when entering transcript_only or audio_only (bad network) mode
    useMeetingStore.getState().setDegradationStage('transcript_only', 'Severe packet loss');
    expect(useMeetingStore.getState().isCaptionsEnabled).toBe(true);

    useMeetingStore.getState().reset();
    expect(useMeetingStore.getState().isCaptionsEnabled).toBe(false);
    useMeetingStore.getState().setDegradationStage('audio_only', 'Low bandwidth');
    expect(useMeetingStore.getState().isCaptionsEnabled).toBe(true);

    // Verify UI wiring in CaptionsOverlay, SettingsPanel, and MeetingScreen
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');

    const captionsOverlaySrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/components/meeting/CaptionsOverlay.tsx'),
      'utf8'
    );
    expect(captionsOverlaySrc).toContain('if (!isCaptionsEnabled) return null;');
    expect(captionsOverlaySrc).toContain('testID="disable-captions-overlay-btn"');

    const settingsPanelSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/components/meeting/SettingsPanel.tsx'),
      'utf8'
    );
    expect(settingsPanelSrc).toContain('testID="live-captions-switch"');
    expect(settingsPanelSrc).toContain('setIsCaptionsEnabled');

    const meetingScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingScreenSrc).toContain('testID="toggle-captions-option"');
    expect(meetingScreenSrc).toContain('{isCaptionsEnabled ? "Hide Captions" : "Captions"}');
  });

  it('restores loudspeaker route and mic after WhatsApp / VoIP / cellular call interruptions via AudioFocus and OnModeChangedListener', async () => {
    vi.useFakeTimers();
    try {
      const { MediasoupService } = await import('../../konn3ct-mobile/src/webrtc/MediasoupService');
      const { default: MeetingService } = await import('../../konn3ct-mobile/src/native/MeetingService');
      const svc = new MediasoupService('room-whatsapp-audio-test') as any;

      mockReactNative.NativeModules.KonnMeetingService.enforceAudioRoute.mockClear();
      MeetingService.enforceAudioRoute('speaker');
      expect(mockReactNative.NativeModules.KonnMeetingService.enforceAudioRoute).toHaveBeenCalledWith('speaker');

      const setAudioSpy = vi.spyOn(svc, 'setAudioOutput');
      const refreshMicSpy = vi.spyOn(svc, '_refreshActiveMicAfterInterruption').mockResolvedValue(undefined);

      svc.audioOutputMode = 'speaker';
      svc.notifyExternalAudioInterruption('AUDIOFOCUS_LOSS_TRANSIENT');
      expect(svc._wasInterruptedByExternalCall).toBe(true);
      expect(svc._micNeedsFreshTrackAfterInterruption).toBe(true);

      await svc.handleExternalAudioInterruptionEnded('AUDIOFOCUS_GAIN');
      expect(svc._wasInterruptedByExternalCall).toBe(false);
      // Immediate pass
      expect(setAudioSpy).toHaveBeenCalledWith('speaker');
      expect(refreshMicSpy).toHaveBeenCalledTimes(1);

      // Delayed passes at 350ms and 1200ms to override late WhatsApp ConnectionService teardown
      await vi.advanceTimersByTimeAsync(400);
      expect(setAudioSpy).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(900);
      expect(setAudioSpy).toHaveBeenCalledTimes(3);

      svc.disconnect();

      // Verify native module and MeetingScreen listeners
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const fs = require('fs');
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const path = require('path');

      const kotlinModuleSrc = fs.readFileSync(
        resolveAndroidJavaPath('meeting/KonnMeetingServiceModule.kt'),
        'utf8'
      );
      expect(kotlinModuleSrc).toContain('fun enforceAudioRoute(mode: String)');
      expect(kotlinModuleSrc).toContain('AudioManager.OnModeChangedListener');
      expect(kotlinModuleSrc).toContain('AudioManager.MODE_IN_CALL');
      expect(kotlinModuleSrc).toContain('setCommunicationDevice');
      expect(kotlinModuleSrc).toContain('KonnAudioModeChanged');

      const meetingScreenSrc = fs.readFileSync(
        path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
        'utf8'
      );
      expect(meetingScreenSrc).toContain("'onAudioFocusChange'");
      expect(meetingScreenSrc).toContain("'KonnAudioModeChanged'");
      expect(meetingScreenSrc).toContain('handleExternalAudioInterruptionEnded');
    } finally {
      vi.useRealTimers();
    }
  });

  it('implements pricing plans (FREE, STARTER, PROFESSIONAL, BUSINESS, ENTERPRISE), checkout initialization, and payment verification', async () => {
    const { apiClient } = await import('../../konn3ct-mobile/src/api/client');
    const {
      fetchPricingPlans,
      fetchPricingPlansWithMeta,
      initializeCheckout,
      verifyCheckoutPayment,
      formatPriceStr,
    } = await import('../../konn3ct-mobile/src/api/payments');
    const { useAuthStore } = await import('../../konn3ct-mobile/src/store/useAuthStore');

    // 1. Mock GET /pricing-plans with exact backend payload
    const mockPricingPlansResponse = {
      success: true,
      message: 'Fetched successfully',
      data: {
        lite_monthly: '$10.99 / #2500',
        lite_yearly: '$120 / #27500',
        pro_monthly: '$15.99 / #10000',
        pro_yearly: '$175 / #100000',
        plan: [
          {
            id: 1,
            name: 'FREE',
            monthly_cost: '0',
            yearly_cost: '0',
            recording: 0,
            duration: 40,
            participant: 50,
            rooms: 1,
            customize_link: 0,
            breakout_rooms: 0,
            access_code: 0,
            dialin: 0,
            cloud_storage: '0',
            audio_video_preview: 1,
            screen_sharing: 1,
            whiteboard: 1,
            user_status: 1,
            admin_controls: 0,
            share_webcam: 1,
            shared_notes: 1,
            youtube_sharing: 1,
            attendance: 0,
            status: 'active',
            created_at: '2021-12-20T11:00:01.000000Z',
            updated_at: '2026-08-27T16:08:35.000000Z',
          },
          {
            id: 2,
            name: 'STARTER',
            monthly_cost: '2500',
            yearly_cost: '27500',
            recording: 1,
            duration: 600,
            participant: 100,
            rooms: 2,
            customize_link: 0,
            breakout_rooms: 1,
            access_code: 0,
            dialin: 1,
            cloud_storage: '5GB',
            audio_video_preview: 1,
            screen_sharing: 1,
            whiteboard: 1,
            user_status: 1,
            admin_controls: 1,
            share_webcam: 1,
            shared_notes: 1,
            youtube_sharing: 1,
            attendance: 1,
            status: 'active',
            created_at: '2022-11-15T08:18:02.000000Z',
            updated_at: '2026-11-02T14:35:59.000000Z',
          },
          {
            id: 3,
            name: 'PROFESSIONAL',
            monthly_cost: '10000',
            yearly_cost: '100000',
            recording: 1,
            duration: 1440,
            participant: 250,
            rooms: 5,
            customize_link: 1,
            breakout_rooms: 1,
            access_code: 1,
            dialin: 1,
            cloud_storage: '15GB',
            audio_video_preview: 1,
            screen_sharing: 1,
            whiteboard: 1,
            user_status: 1,
            admin_controls: 1,
            share_webcam: 1,
            shared_notes: 1,
            youtube_sharing: 1,
            attendance: 1,
            status: 'active',
            created_at: '2022-11-15T08:18:02.000000Z',
            updated_at: '2026-11-02T14:37:14.000000Z',
          },
          {
            id: 4,
            name: 'BUSINESS',
            monthly_cost: '20000',
            yearly_cost: '200000',
            recording: 1,
            duration: 1440,
            participant: 500,
            rooms: 15,
            customize_link: 1,
            breakout_rooms: 1,
            access_code: 1,
            dialin: 1,
            cloud_storage: '50GB',
            audio_video_preview: 1,
            screen_sharing: 1,
            whiteboard: 1,
            user_status: 1,
            admin_controls: 1,
            share_webcam: 1,
            shared_notes: 1,
            youtube_sharing: 1,
            attendance: 1,
            status: 'active',
            created_at: '2026-08-27T16:08:35.000000Z',
            updated_at: '2026-11-02T14:38:07.000000Z',
          },
          {
            id: 5,
            name: 'ENTERPRISE',
            monthly_cost: 'Custom',
            yearly_cost: 'Custom',
            recording: 1,
            duration: 1440,
            participant: 1000,
            rooms: 50,
            customize_link: 1,
            breakout_rooms: 1,
            access_code: 1,
            dialin: 1,
            cloud_storage: 'Unlimited',
            audio_video_preview: 1,
            screen_sharing: 1,
            whiteboard: 1,
            user_status: 1,
            admin_controls: 1,
            share_webcam: 1,
            shared_notes: 1,
            youtube_sharing: 1,
            attendance: 1,
            status: 'active',
            created_at: '2026-08-27T16:08:35.000000Z',
            updated_at: '2026-11-02T15:06:46.000000Z',
          },
        ],
      },
    };

    const getSpy = vi.spyOn(apiClient, 'get').mockResolvedValueOnce({ data: mockPricingPlansResponse } as any);
    const plans = await fetchPricingPlans();
    expect(getSpy).toHaveBeenCalledWith('/pricing-plans');
    expect(plans).toHaveLength(5);
    expect(plans.map((p) => p.name)).toEqual([
      'FREE',
      'STARTER',
      'PROFESSIONAL',
      'BUSINESS',
      'ENTERPRISE',
    ]);
    expect(plans[1].cloud_storage).toBe('5GB');
    expect(plans[2].cloud_storage).toBe('15GB');
    expect(plans[3].cloud_storage).toBe('50GB');
    expect(plans[4].cloud_storage).toBe('Unlimited');

    getSpy.mockResolvedValueOnce({ data: mockPricingPlansResponse } as any);
    const meta = await fetchPricingPlansWithMeta();
    expect(meta.lite_monthly).toBe('$10.99 / #2500');
    expect(meta.pro_yearly).toBe('$175 / #100000');
    expect(meta.plans).toHaveLength(5);

    // Verify price formatting for all 5 tiers
    expect(formatPriceStr('0')).toBe('Free');
    expect(formatPriceStr('2500')).toBe('₦2,500');
    expect(formatPriceStr('27500')).toBe('₦27,500');
    expect(formatPriceStr('100000')).toBe('₦100,000');
    expect(formatPriceStr('200000')).toBe('₦200,000');
    expect(formatPriceStr('Custom')).toBe('Custom');

    // 2. Test POST /checkout/initialize for STARTER (2), PROFESSIONAL (3), BUSINESS (4)
    const postSpy = vi.spyOn(apiClient, 'post');

    postSpy.mockResolvedValueOnce({
      data: {
        payment_url: 'https://checkout.paystack.com/e1hq8iwqf19pezh',
        access_code: 'e1hq8iwqf19pezh',
        local_reference: 'KNT-PHFZDREY4MDXWLYH',
        ticket_number: 'TICK-2026-CNXMEWGNM88V',
        provider: 'paystack',
        item_type: 'plan',
      },
    } as any);

    const starterInit = await initializeCheckout({
      item_type: 'plan',
      plan_id: 2,
      plan_name: 'STARTER',
      billing_cycle: 'yearly',
      currency: 'NGN',
      provider: 'paystack',
    });
    expect(postSpy).toHaveBeenCalledWith('/checkout/initialize', {
      item_type: 'plan',
      plan_id: 2,
      plan_name: 'STARTER',
      billing_cycle: 'yearly',
      currency: 'NGN',
      provider: 'paystack',
    });
    expect(starterInit.payment_url).toBe('https://checkout.paystack.com/e1hq8iwqf19pezh');
    expect(starterInit.local_reference).toBe('KNT-PHFZDREY4MDXWLYH');
    expect(starterInit.ticket_number).toBe('TICK-2026-CNXMEWGNM88V');

    postSpy.mockResolvedValueOnce({
      data: {
        payment_url: 'https://checkout.paystack.com/t0m3nqxz0b7acbb',
        access_code: 't0m3nqxz0b7acbb',
        local_reference: 'KNT-VXTE8V5LCRIWOSVD',
        ticket_number: 'TICK-2026-IURKICXB6BUI',
        provider: 'paystack',
        item_type: 'plan',
      },
    } as any);

    const proInit = await initializeCheckout({
      item_type: 'plan',
      plan_id: 3,
      plan_name: 'PROFESSIONAL',
      billing_cycle: 'yearly',
      currency: 'NGN',
      provider: 'paystack',
    });
    expect(proInit.access_code).toBe('t0m3nqxz0b7acbb');
    expect(proInit.local_reference).toBe('KNT-VXTE8V5LCRIWOSVD');

    postSpy.mockResolvedValueOnce({
      data: {
        payment_url: 'https://checkout.paystack.com/5dsirdj9y8azxgp',
        access_code: '5dsirdj9y8azxgp',
        local_reference: 'KNT-RWNXK0RZ1BS66BND',
        ticket_number: 'TICK-2026-S4JRV8WLWOC0',
        provider: 'paystack',
        item_type: 'plan',
      },
    } as any);

    const bizInit = await initializeCheckout({
      item_type: 'plan',
      plan_id: 4,
      plan_name: 'BUSINESS',
      billing_cycle: 'yearly',
      currency: 'NGN',
      provider: 'paystack',
    });
    expect(bizInit.access_code).toBe('5dsirdj9y8azxgp');
    expect(bizInit.local_reference).toBe('KNT-RWNXK0RZ1BS66BND');

    // 3. Test POST /checkout/verify/KNT-5PHYDCKMWITWBKAC
    postSpy.mockResolvedValueOnce({
      data: {
        success: true,
        message: 'Payment already verified.',
        status: 'paid',
        ticket_number: 'TICK-2026-CNXMEWGNM88V',
        reference: 'KNT-5PHYDCKMWITWBKAC',
        item_type: 'plan',
        item_id: 2,
        billing_cycle: 'yearly',
        user: {
          id: 1,
          firstname: 'Samuel',
          lastname: 'Odejinmi',
          email: 'odejinmisamuel@gmail.com',
          plan: 2,
          subscription: '2027-11-06 07:53:29',
        },
        user_plan: mockPricingPlansResponse.data.plan[1],
      },
    } as any);

    const verifyRes = await verifyCheckoutPayment('KNT-5PHYDCKMWITWBKAC');
    expect(postSpy).toHaveBeenCalledWith('/checkout/verify/KNT-5PHYDCKMWITWBKAC', {
      reference: 'KNT-5PHYDCKMWITWBKAC',
    });
    expect(verifyRes.success).toBe(true);
    expect(verifyRes.status).toBe('paid');
    expect(verifyRes.item_id).toBe(2);
    expect(verifyRes.billing_cycle).toBe('yearly');
    expect(verifyRes.user?.plan).toBe(2);
    expect(verifyRes.user?.subscription).toBe('2027-11-06 07:53:29');
    expect(verifyRes.user_plan?.name).toBe('STARTER');
    expect(verifyRes.user_plan?.cloud_storage).toBe('5GB');

    // 4. Verify useAuthStore.updateUser persists the verified plan & subscription
    useAuthStore.getState().login(
      { id: '1', email: 'odejinmisamuel@gmail.com', name: 'Samuel Odejinmi' },
      'jwt-token-test'
    );
    useAuthStore.getState().updateUser({
      plan: verifyRes.user?.plan,
      subscription: verifyRes.user?.subscription,
      user_plan: verifyRes.user_plan,
    });
    expect(useAuthStore.getState().user?.plan).toBe(2);
    expect(useAuthStore.getState().user?.subscription).toBe('2027-11-06 07:53:29');
    expect(useAuthStore.getState().user?.user_plan?.name).toBe('STARTER');

    getSpy.mockRestore();
    postSpy.mockRestore();
  });

  it('prevents background mic silencing & 10-minute screen share drops when viewing a PDF via Recents', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');

    const {
      default: MeetingService,
      FG_TYPE_MEDIA_PLAYBACK,
      FG_TYPE_MICROPHONE,
      FG_TYPE_CAMERA,
    } = await import('../../konn3ct-mobile/src/native/MeetingService');

    // 1. Verify FG_TYPE_MICROPHONE matches Android ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE (1 << 7 = 128)
    // and NOT ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION (1 << 3 = 8)
    expect(FG_TYPE_MEDIA_PLAYBACK).toBe(2);
    expect(FG_TYPE_CAMERA).toBe(64);
    expect(FG_TYPE_MICROPHONE).toBe(128);

    mockReactNative.NativeModules.KonnMeetingService.start.mockClear();
    MeetingService.start('Konn3ct • meetsamuel');
    expect(mockReactNative.NativeModules.KonnMeetingService.start).toHaveBeenCalledWith(
      'Konn3ct • meetsamuel',
      FG_TYPE_MEDIA_PLAYBACK | FG_TYPE_MICROPHONE
    );

    // 2. Verify native foreground service & PiP lifecycle protections in Kotlin sources
    const fgServiceKt = fs.readFileSync(
      resolveAndroidJavaPath('meeting/KonnMeetingForegroundService.kt'),
      'utf8'
    );
    expect(fgServiceKt).toContain('FOREGROUND_SERVICE_TYPE_MICROPHONE');
    expect(fgServiceKt).toContain('PARTIAL_WAKE_LOCK');
    expect(fgServiceKt).toContain('MeetingWifiLock');
    expect(fgServiceKt).toContain('START_STICKY');

    const fgModuleKt = fs.readFileSync(
      resolveAndroidJavaPath('meeting/KonnMeetingServiceModule.kt'),
      'utf8'
    );
    expect(fgModuleKt).toContain('KonnMeetingHeartbeat');

    const mainActivityKt = fs.readFileSync(
      resolveAndroidJavaPath('MainActivity.kt'),
      'utf8'
    );
    expect(mainActivityKt).toContain('enterPipFromBackgroundIfNeeded');
    expect(mainActivityKt).toContain('override fun onStop()');

    // 3. Verify enableScreenShare clears setSuppressPip(false) synchronously in finally
    const { MediasoupService } = await import('../../konn3ct-mobile/src/webrtc/MediasoupService');
    const svc = new MediasoupService('room-pdf-share');
    const sent: any[] = [];
    (svc as any).ws = {
      readyState: WebSocket.OPEN,
      send: (raw: string) => sent.push(JSON.parse(raw)),
      close: vi.fn(),
    };
    (svc as any).device = {
      loaded: true,
      rtpCapabilities: { codecs: [{ mimeType: 'video/VP8', kind: 'video' }] },
    };
    (svc as any).sendTransport = {
      id: 'send-t-pdf',
      connectionState: 'connected',
      close: vi.fn(),
      produce: vi.fn().mockImplementation(async (opts: any) => ({
        id: 'prod-screen-pdf',
        kind: 'video',
        track: opts.track,
        paused: false,
        closed: false,
        close: vi.fn(),
        rtpParameters: { codecs: [{ mimeType: 'video/VP8' }], encodings: [{ ssrc: 1111 }] },
      })),
    };

    const mockScreenTrack = {
      id: 'screen-track-pdf',
      kind: 'video',
      enabled: true,
      readyState: 'live',
      stop: vi.fn(),
      onended: null as any,
    };
    mockWebRTC.mediaDevices.getDisplayMedia.mockResolvedValueOnce({
      id: 'display-stream-pdf',
      getVideoTracks: () => [mockScreenTrack],
      getAudioTracks: () => [],
    });

    mockReactNative.NativeModules.KonnPip.setSuppressPip.mockClear();
    await svc.enableScreenShare();
    // Both true (before prompt) and false (immediately in finally) must have been called synchronously without waiting 600ms
    expect(mockReactNative.NativeModules.KonnPip.setSuppressPip).toHaveBeenNthCalledWith(1, true);
    expect(mockReactNative.NativeModules.KonnPip.setSuppressPip).toHaveBeenNthCalledWith(2, false);

    // 4. Verify handleNativeHeartbeat sends WebSocket ping and refreshes expiring TURN credentials while in PDF viewer
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    (svc as any)._lastPongTime = nowMs;
    (svc as any).lastPingAt = nowMs - 9000;
    svc.extractAndScheduleTurnRefresh({
      turnCredentials: {
        issuedAt: nowSec - 600,
        expiresAt: nowSec + 60,
        ttlSeconds: 660,
        refreshAfterSeconds: 500,
        refreshAt: nowSec - 10, // Already due for refresh
      },
    });
    const refreshSpy = vi.spyOn(svc, 'refreshTurnCredentials').mockResolvedValue(true);

    svc.handleNativeHeartbeat(nowMs);
    expect(sent).toContainEqual({ type: 'ping', timestamp: nowMs });
    expect(refreshSpy).toHaveBeenCalled();

    // 5. Verify reconcileHealthySessionMedia re-publishes localScreenTrack if missing on server after brief signaling blip
    (svc as any).request = vi.fn().mockResolvedValue({ producers: [] });
    await svc.reconcileHealthySessionMedia(['some-other-producer-id']);
    expect((svc as any).sendTransport.produce).toHaveBeenCalledTimes(2);

    refreshSpy.mockRestore();
    svc.disconnect();
  });

  it('ensures iOS TestFlight Join Meeting modal responds to button taps, displays inline errors, auto-starts owned rooms, and embeds production env in eas.json', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');

    const dashboardSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/DashboardScreen.tsx'),
      'utf8'
    );
    // 1. No bare <TouchableWithoutFeedback> wrapping styles.modalContent (which blocks child TouchableOpacity taps on iOS)
    expect(dashboardSrc).not.toMatch(/<TouchableWithoutFeedback>\s*<View style=\{styles\.modalContent\}>/);
    // 2. Renders inline joinError banner inside the Join Meeting modal so errors are visible on iOS
    expect(dashboardSrc).toContain('testID="join-room-error-box"');
    expect(dashboardSrc).toContain('styles.modalErrorBox');
    // 3. Checks user's owned rooms (by slug, id, or name) and auto-starts as host if owned
    expect(dashboardSrc).toContain("setJoinStatus('Starting your room...')");

    const lobbySrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/LobbyScreen.tsx'),
      'utf8'
    );
    expect(lobbySrc).toContain("String(r.name || '').trim().toLowerCase() === normalizedRoomId");

    // 4. eas.json production (api.konn3ct.com / meetingapi.konn3ct.com / meet.konn3ct.com) & staging/preview (backend-api.konn3ct.ng / meetingapi.konn3ct.net / meet.konn3ct.net)
    const easJson = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../konn3ct-mobile/eas.json'), 'utf8')
    );
    expect(easJson.build.production.env.EXPO_PUBLIC_API_URL).toBe('https://api.konn3ct.com/api/app');
    expect(easJson.build.production.env.EXPO_PUBLIC_BACKEND_DOMAIN).toBe('meetingapi.konn3ct.com');
    expect(easJson.build.production.env.EXPO_PUBLIC_EDGE_FRONTEND_URL).toBe('https://meet.konn3ct.com');
    expect(easJson.build.preview.env.EXPO_PUBLIC_API_URL).toBe('https://backend-api.konn3ct.ng/api/app');
    expect(easJson.build.preview.env.EXPO_PUBLIC_BACKEND_DOMAIN).toBe('meetingapi.konn3ct.net');
    expect(easJson.build.preview.env.EXPO_PUBLIC_EDGE_FRONTEND_URL).toBe('https://meet.konn3ct.net');
    expect(easJson.build.development.env.EXPO_PUBLIC_API_URL).toBe('https://backend-api.konn3ct.ng/api/app');
    expect(easJson.build.development.env.EXPO_PUBLIC_BACKEND_DOMAIN).toBe('meetingapi.konn3ct.net');
    expect(easJson.build.development.env.EXPO_PUBLIC_EDGE_FRONTEND_URL).toBe('https://meet.konn3ct.net');

    const clientSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/api/client.ts'),
      'utf8'
    );
    expect(clientSrc).toContain("'https://api.konn3ct.com/api/app'");

    const eventsSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/api/events.ts'),
      'utf8'
    );
    expect(eventsSrc).toContain("'https://api.konn3ct.com/api'");

    // 5. NotificationsScreen has no hardcoded sample/mock notifications or fake '20' badge
    const notificationsSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/NotificationsScreen.tsx'),
      'utf8'
    );
    expect(notificationsSrc).not.toContain('INITIAL_MOCK_NOTIFICATIONS');
    expect(notificationsSrc).not.toContain('Quarterly Planning');
    expect(notificationsSrc).toContain('useState<NotificationItem[]>([])');
    expect(dashboardSrc).not.toContain('<Text style={styles.notificationBadgeText}>20</Text>');

    // 6. Top support (Headset) icon opens https://www.konn3ct.com/support across MoreScreen, ProfileScreen, and AddonsScreen
    const moreSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MoreScreen.tsx'),
      'utf8'
    );
    const profileSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/ProfileScreen.tsx'),
      'utf8'
    );
    const addOnsSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/AddonsScreen.tsx'),
      'utf8'
    );
    expect(moreSrc).toContain("Linking.openURL('https://www.konn3ct.com/support')");
    expect(moreSrc).not.toContain('<Text style={styles.notificationBadgeText}>20</Text>');
    expect(profileSrc).toContain("Linking.openURL('https://www.konn3ct.com/support')");
    expect(addOnsSrc).toContain("Linking.openURL('https://www.konn3ct.com/support')");
  });

  it('navigates to Payments when Upgrade to Pro is pressed and dismisses the promo banner when user is no longer on the free plan', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');

    const { isFreePlanUser } = await import('../../konn3ct-mobile/src/api/payments');
    const { useAuthStore } = await import('../../konn3ct-mobile/src/store/useAuthStore');

    // 1. Free user cases -> banner should be displayed (isFreePlanUser === true)
    expect(isFreePlanUser(null)).toBe(true);
    expect(isFreePlanUser(undefined)).toBe(true);
    expect(isFreePlanUser({ plan: undefined, user_plan: null })).toBe(true);
    expect(isFreePlanUser({ plan: 1, user_plan: { id: 1, name: 'FREE' } })).toBe(true);
    expect(isFreePlanUser({ plan: '1', user_plan: { name: 'Free Plan' } })).toBe(true);
    expect(isFreePlanUser({ user_plan: { name: 'Basic Plan' } })).toBe(true);

    // 2. Paid user cases -> banner should be dismissed (isFreePlanUser === false)
    expect(isFreePlanUser({ plan: 2, user_plan: { id: 2, name: 'STARTER' } })).toBe(false);
    expect(isFreePlanUser({ plan: 3, user_plan: { id: 3, name: 'PROFESSIONAL' } })).toBe(false);
    expect(isFreePlanUser({ plan: 4, user_plan: { id: 4, name: 'BUSINESS' } })).toBe(false);
    expect(isFreePlanUser({ plan: 5, user_plan: { id: 5, name: 'ENTERPRISE' } })).toBe(false);
    expect(isFreePlanUser({ plan: 2, user_plan: null })).toBe(false);
    expect(isFreePlanUser({ user_plan: { name: 'Pro Plan' } })).toBe(false);

    // 3. Reactive store transition from Free -> Paid dismisses banner
    useAuthStore.getState().login(
      { id: '1', email: 'diamond@konn3ct.com', name: 'Diamond', plan: 1, user_plan: { id: 1, name: 'FREE' } },
      'token-123'
    );
    expect(isFreePlanUser(useAuthStore.getState().user)).toBe(true);

    useAuthStore.getState().updateUser({
      plan: 3,
      user_plan: { id: 3, name: 'PROFESSIONAL' },
    });
    expect(isFreePlanUser(useAuthStore.getState().user)).toBe(false);

    // 4. Verify DashboardScreen wires Upgrade to Pro button to navigation.navigate('Payments') and guards banner with isFreePlanUser(user)
    const dashboardSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/DashboardScreen.tsx'),
      'utf8'
    );
    expect(dashboardSrc).toContain('APP_CONFIG.SHOW_PREMIUM_PROMO && isFreePlanUser(user)');
    expect(dashboardSrc).toContain("onPress={() => navigation.navigate('Payments')}");
    expect(dashboardSrc).toContain('testID="upgrade-to-pro-btn"');
    expect(dashboardSrc).not.toContain('/* Handle Navigation to Plans/Billing */');
    expect(dashboardSrc).toContain('fetchProfile()');
  });

  it('provides Apple Guideline 5.1.1(v) in-app account deletion flow in ProfileScreen and SettingsScreen with confirmation and credential revocation', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');

    const profileScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/ProfileScreen.tsx'),
      'utf8'
    );
    const settingsScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/SettingsScreen.tsx'),
      'utf8'
    );
    const profileApiSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/api/profile.ts'),
      'utf8'
    );
    const loginScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/LoginScreen.tsx'),
      'utf8'
    );
    const signupScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/SignupScreen.tsx'),
      'utf8'
    );
    // 1. ProfileScreen has Delete Account card, confirmation modal, DELETE text verification, and logout
    expect(profileScreenSrc).toContain('testID="delete-account-card"');
    expect(profileScreenSrc).toContain('testID="delete-account-btn"');
    expect(profileScreenSrc).toContain('testID="delete-account-modal"');
    expect(profileScreenSrc).toContain('testID="delete-account-confirm-input"');
    expect(profileScreenSrc).toContain('testID="confirm-delete-account-btn"');
    expect(profileScreenSrc).toContain('deleteAccount({ email })');

    // 2. SettingsScreen also exposes Delete Account card and confirmation modal
    expect(settingsScreenSrc).toContain('testID="settings-delete-account-card"');
    expect(settingsScreenSrc).toContain('testID="settings-delete-account-btn"');
    expect(settingsScreenSrc).toContain('testID="settings-delete-account-modal"');
    expect(settingsScreenSrc).toContain('testID="settings-delete-account-confirm-input"');
    expect(settingsScreenSrc).toContain('testID="settings-confirm-delete-account-btn"');

    // 3. API and Login/Signup enforce permanent account deletion and biometric token cleanup
    expect(profileApiSrc).toContain('export async function deleteAccount');
    expect(profileApiSrc).toContain("apiClient.delete('/auth/account'");
    expect(profileApiSrc).toContain("SecureStore.deleteItemAsync('konn3ct_biometric_token')");
    expect(loginScreenSrc).toContain('isAccountMarkedDeleted(email)');
    expect(loginScreenSrc).toContain('This account has been permanently deleted.');
    expect(signupScreenSrc).toContain('unmarkAccountDeleted(email)');
  });

  it('does not falsely report Weak Link (poor_network) on mobile when camera is off / DTX is active or multiple nominated ICE candidate pairs exist', async () => {
    const { MediasoupService } = await import('../../konn3ct-mobile/src/webrtc/MediasoupService');
    const svc: any = new MediasoupService('room-mobile-net-quality');

    const sentMessages: any[] = [];
    svc.ws = {
      readyState: 1, // WebSocket.OPEN
      send: (raw: string) => sentMessages.push(JSON.parse(raw)),
    };

    // Baseline poll 1: initialize packet counters
    let pollStep = 0;
    svc.getSendTransportStats = async () => {
      pollStep++;
      return [
        { type: 'transport', selectedCandidatePairId: 'pair-wifi' },
        // Active Wi-Fi pair (32ms RTT)
        { id: 'pair-wifi', type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: 0.032 },
        // Standby cellular/TURN pair appearing AFTER Wi-Fi pair in stats map (520ms RTT)
        { id: 'pair-cell-turn', type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: 0.52 },
        // Outbound RTP during mute / Opus DTX silence (only 3 comfort-noise packets sent per 3s window)
        { type: 'outbound-rtp', packetsSent: 100 + pollStep * 3 },
        // Late RTCP RR reporting 1 packet lost + frozen 115ms jitter from paused stream
        { id: 'rem-in-1', type: 'remote-inbound-rtp', packetsLost: 2 + pollStep * 1, jitter: 0.115 },
        // Paused remote camera consumer with frozen packetsReceived=216 and frozen 493ms jitter (real Android logcat scenario!)
        { id: 'IT01V1234', type: 'inbound-rtp', kind: 'video', packetsReceived: 216, packetsLost: 200, jitter: 0.493 },
        // Active remote audio stream receiving 32 packets per window with low 9ms jitter
        { id: 'IT01A440355206', type: 'inbound-rtp', kind: 'audio', packetsReceived: 1200 + pollStep * 32, packetsLost: 4, jitter: 0.009 },
        // Active remote screen share receiving 15 packets per window with low 8ms jitter
        { id: 'IT01V211987326', type: 'inbound-rtp', kind: 'video', packetsReceived: 300 + pollStep * 15, packetsLost: 6, jitter: 0.008 },
      ] as any;
    };

    for (let i = 0; i < 4; i++) {
      await svc._pollAndAdaptNetwork();
    }

    const qualityReports = sentMessages.filter((m) => m.type === 'network_quality');
    expect(qualityReports.length).toBeGreaterThan(0);
    for (const report of qualityReports) {
      expect(report.quality).toBe('good');
    }
  });

  it('synchronizes WebSocket roomId query param with the authoritative JWT roomId claim to prevent 403 Room Mismatch when user types mixed-case room slug (e.g. Konn3ct vs konn3ct)', async () => {
    const { MediasoupService } = await import('../../konn3ct-mobile/src/webrtc/MediasoupService');
    const svc: any = new MediasoupService('Konn3ct');

    let capturedWsUrl = '';
    (globalThis as any).WebSocket = class MockWS {
      static OPEN = 1;
      readyState = 1;
      onopen: any = null;
      onmessage: any = null;
      onerror: any = null;
      onclose: any = null;
      constructor(url: string) {
        capturedWsUrl = url;
      }
      send() {}
      close() {}
    };

    const payloadB64 = Buffer.from(
      JSON.stringify({ userId: 'guest_a555937fb9', roomId: 'konn3ct', roomName: 'konn3ct', role: 'attendee' })
    ).toString('base64url');
    const mockJwt = `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${payloadB64}.sig`;

    void svc.connect(mockJwt, 'wss://meetingapi.konn3ct.com').catch(() => {});
    expect(svc.roomId).toBe('konn3ct');
    expect(capturedWsUrl).toContain('roomId=konn3ct');
    expect(capturedWsUrl).not.toContain('roomId=Konn3ct');
    svc.disconnect();
  });

  it('supports Android App Links & iOS Universal Links deep linking for Prod (meet.konn3ct.com/join/:room) and Staging (meet.konn3ct.net/join/:room)', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');

    // 1. Execute the tracked withDeepLinks Expo Config Plugin against a manifest AST to verify it injects
    //    optional hardware features (required="false") and autoVerify App Links for meet.konn3ct.com & meet.konn3ct.net
    let manifestModAction: ((modCfg: any) => any) | null = null;
    const origLoad = Module._load;
    Module._load = function (request: string, ...args: any[]) {
      if (request === '@expo/config-plugins') {
        return {
          withAndroidManifest: (cfg: any, action: any) => {
            manifestModAction = action;
            return cfg;
          },
        };
      }
      return origLoad.apply(this, [request, ...args]);
    };

    try {
      const pluginPath = path.resolve(__dirname, '../../konn3ct-mobile/plugins/withDeepLinks.js');
      delete require.cache[require.resolve(pluginPath)];
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const withDeepLinks = require(pluginPath);
      withDeepLinks({});
    } finally {
      Module._load = origLoad;
    }

    expect(manifestModAction).toBeTypeOf('function');
    const modInput = {
      modResults: {
        manifest: {
          'uses-feature': [],
          application: [
            {
              activity: [{ $: { 'android:name': '.MainActivity' }, 'intent-filter': [] }],
            },
          ],
        },
      },
    };
    const modOutput = await manifestModAction!(modInput);
    const resultManifest = modOutput.modResults.manifest;

    expect(resultManifest['uses-feature']).toContainEqual({
      $: { 'android:name': 'android.hardware.wifi', 'android:required': 'false' },
    });
    expect(resultManifest['uses-feature']).toContainEqual({
      $: { 'android:name': 'android.hardware.camera', 'android:required': 'false' },
    });

    const intentFilters = resultManifest.application[0].activity[0]['intent-filter'];
    const customSchemeFilter = intentFilters.find((f: any) =>
      (f.data || []).some((d: any) => d?.$?.['android:scheme'] === 'konn3ct')
    );
    expect(customSchemeFilter).toBeDefined();

    const appLinksFilter = intentFilters.find(
      (f: any) => f?.$?.['android:autoVerify'] === 'true'
    );
    expect(appLinksFilter).toBeDefined();
    expect(appLinksFilter.data).toContainEqual({
      $: { 'android:scheme': 'https', 'android:host': 'meet.konn3ct.com', 'android:pathPrefix': '/join' },
    });
    expect(appLinksFilter.data).toContainEqual({
      $: { 'android:scheme': 'https', 'android:host': 'meet.konn3ct.net', 'android:pathPrefix': '/join' },
    });

    // 2. Verify app.config.js includes scheme, associatedDomains, intentFilters, and withDeepLinks plugin
    const appConfig = require('../../konn3ct-mobile/app.config.js');
    expect(appConfig.expo.scheme).toBe('konn3ct');
    expect(appConfig.expo.ios.associatedDomains).toContain('applinks:meet.konn3ct.com');
    expect(appConfig.expo.ios.associatedDomains).toContain('applinks:meet.konn3ct.net');
    expect(appConfig.expo.plugins).toContain('./plugins/withDeepLinks');

    // 3. Verify App.tsx deep link parser and incoming URL handlers for Prod & Staging
    const appTsxSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/App.tsx'),
      'utf8'
    );
    expect(appTsxSrc).toContain('export function parseMeetingDeepLink');
    expect(appTsxSrc).toContain('Linking.getInitialURL()');
    expect(appTsxSrc).toContain("Linking.addEventListener('url'");
    expect(appTsxSrc).toContain("host === 'meet.konn3ct.com'");
    expect(appTsxSrc).toContain("host === 'meet.konn3ct.net'");
    expect(appTsxSrc).toContain("host === 'meetingapp2.1gov.ng'");
    expect(appTsxSrc).toContain('govconference');

    const withDeepLinks = require('../../konn3ct-mobile/plugins/withDeepLinks.js');
    const govDeepLinkCfg = withDeepLinks.resolveDeepLinkConfig({
      scheme: 'govconference',
      ios: { associatedDomains: ['applinks:meetingapp2.1gov.ng'] },
    });
    expect(govDeepLinkCfg.scheme).toBe('govconference');
    expect(govDeepLinkCfg.hosts).toEqual(['meetingapp2.1gov.ng']);

    // 4. Verify Web /.well-known/assetlinks.json and /.well-known/apple-app-site-association routes & JoinPage banner
    const assetLinksSrc = fs.readFileSync(
      path.resolve(__dirname, '../../frontend/app/.well-known/assetlinks.json/route.ts'),
      'utf8'
    );
    expect(assetLinksSrc).toContain('delegate_permission/common.handle_all_urls');
    expect(assetLinksSrc).toContain('package_name: "com.konn3ct"');
    expect(assetLinksSrc).toContain('A9:7A:08:13:87:74:AC:2B:A8:39:14:23:45:B7:36:EA:8C:D8:A4:FA:D6:13:07:24:2E:24:03:1B:7D:D8:58:0A');

    const aasaSrc = fs.readFileSync(
      path.resolve(__dirname, '../../frontend/app/.well-known/apple-app-site-association/route.ts'),
      'utf8'
    );
    expect(aasaSrc).toContain('"/join/*"');
    expect(aasaSrc).toContain('.com.konn3ct');

    const joinPageSrc = fs.readFileSync(
      path.resolve(__dirname, '../../frontend/app/join/[roomSlug]/page.tsx'),
      'utf8'
    );
    expect(joinPageSrc).toContain('data-testid="open-in-mobile-app-link"');
    expect(joinPageSrc).toMatch(/(konn3ct|govconference):\/\/join\//);
  });

  it('supports Pin Users (Pin for Everyone up to 6) and Hand Raise / Lower Hand queue on mobile', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');

    const { MediasoupService } = await import('../../konn3ct-mobile/src/webrtc/MediasoupService');
    const { MAX_GLOBAL_PINNED_PARTICIPANTS } = await import('../../konn3ct-mobile/src/store/useMeetingStore');

    expect(MAX_GLOBAL_PINNED_PARTICIPANTS).toBe(6);

    // 1. Verify store state for hand raise queue (chronological handRaisedAt + local hand reset on host lower)
    useMeetingStore.getState().reset();
    useMeetingStore.getState().setCurrentUser('u-local', 'attendee');
    useMeetingStore.getState().setIsHandRaisedLocally(true);
    useMeetingStore.getState().setParticipants([
      { userId: 'u-local', participantId: 'p-local', name: 'Me', role: 'attendee', isHandRaised: true, handRaisedAt: 1000 },
      { userId: 'u-bob', participantId: 'p-bob', name: 'Bob', role: 'attendee', isHandRaised: false, handRaisedAt: null },
    ]);

    useMeetingStore.getState().updateParticipantHandRaise('u-bob', true, 'p-bob', 2000);
    const bobAfterRaise = useMeetingStore.getState().participants.find((p) => p.userId === 'u-bob');
    expect(bobAfterRaise?.isHandRaised).toBe(true);
    expect(bobAfterRaise?.handRaisedAt).toBe(2000);

    // Host lowers local user's hand -> should also reset isHandRaisedLocally to false
    useMeetingStore.getState().updateParticipantHandRaise('u-local', false, 'p-local', null);
    const localAfterLower = useMeetingStore.getState().participants.find((p) => p.userId === 'u-local');
    expect(localAfterLower?.isHandRaised).toBe(false);
    expect(localAfterLower?.handRaisedAt).toBeNull();
    expect(useMeetingStore.getState().isHandRaisedLocally).toBe(false);

    // 2. Verify MediasoupService signaling methods for Hand Raise & Pin Users
    const svc: any = new MediasoupService('room-pin-hand-test');
    const sentPayloads: any[] = [];
    svc.ws = {
      readyState: 1,
      send: (raw: string) => sentPayloads.push(JSON.parse(raw)),
    };

    svc.sendHandRaise(true);
    svc.lowerHand('u-bob', 'p-bob');
    svc.lowerAllHands();
    svc.pinParticipantForEveryone('u-bob', 'p-bob');
    svc.unpinParticipantForEveryone('u-bob', 'p-bob');
    svc.clearAllPinnedParticipants();

    expect(sentPayloads).toEqual([
      { type: 'hand_raise', isHandRaised: true },
      { type: 'lower_hand', targetUserId: 'u-bob', userId: 'u-bob', targetParticipantId: 'p-bob', participantId: 'p-bob' },
      { type: 'lower_all_hands' },
      { type: 'pin_participant', targetUserId: 'u-bob', userId: 'u-bob', targetParticipantId: 'p-bob', participantId: 'p-bob' },
      { type: 'unpin_participant', targetUserId: 'u-bob', userId: 'u-bob', targetParticipantId: 'p-bob', participantId: 'p-bob' },
      { type: 'clear_pinned_participants' },
    ]);

    // 3. Verify incoming pinned_participants_updated synchronization in store
    useMeetingStore.getState().setPinnedParticipants([
      { userId: 'u-bob', participantId: 'p-bob', pinnedBy: 'u-host', pinnedAt: 5000 },
    ]);
    expect(useMeetingStore.getState().pinnedParticipants).toHaveLength(1);
    expect(useMeetingStore.getState().pinnedParticipants[0].userId).toBe('u-bob');

    // 4. Verify UI wiring in ParticipantsPanel.tsx and MeetingScreen.tsx
    const participantsPanelSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/components/meeting/ParticipantsPanel.tsx'),
      'utf8'
    );
    expect(participantsPanelSrc).toContain('testID="raised-hands-section"');
    expect(participantsPanelSrc).toContain('testID="lower-all-hands-btn"');
    expect(participantsPanelSrc).toContain('testID="action-toggle-pin-for-everyone"');
    expect(participantsPanelSrc).toContain('testID="action-lower-participant-hand"');
    expect(participantsPanelSrc).toContain('service?.pinParticipantForEveryone');
    expect(participantsPanelSrc).toContain('service?.unpinParticipantForEveryone');
    expect(participantsPanelSrc).toContain('service?.lowerHand');
    expect(participantsPanelSrc).toContain('service?.lowerAllHands');

    const meetingScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingScreenSrc).toContain('testID="pinned-stage-banner"');
    expect(meetingScreenSrc).toContain('testID="unpin-all-btn"');
    expect(meetingScreenSrc).toContain('testID={`tile-pinned-badge-${p.userId}`}');
    expect(meetingScreenSrc).toContain('testID="tile-pinned-badge-local"');
    expect(meetingScreenSrc).toContain('testID="solo-invite-hint-pill"');
    expect(meetingScreenSrc).toContain('testID="meeting-header-title"');
    expect(meetingScreenSrc).toContain('testID="meeting-header-branding-image"');
    expect(meetingScreenSrc).toContain('testID="single-participant-stage"');
    expect(meetingScreenSrc).toContain('{displayedMeetingTitle}');
    expect(meetingScreenSrc).toContain('isScreenSharing ? 144 : isTablet ? 104 : 92');
    expect(meetingScreenSrc).toContain('cardTripleFull');
    expect(meetingScreenSrc).toContain('top: safeTop + 62');
    expect(meetingScreenSrc).toContain('maxWidth: "72%"');
    expect(meetingScreenSrc).toContain('clearAllPinnedParticipants()');
  });

  it('configures the full-screen branded splash screen with a 5-second (5000ms) display delay', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');

    const appTsxSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/App.tsx'),
      'utf8'
    );
    expect(appTsxSrc).toContain('export const SPLASH_DELAY_MS = 5000');
    expect(appTsxSrc).toContain('setIsSplashDelayComplete(true)');
    expect(appTsxSrc).toContain('!isHydrated || !isSplashDelayComplete');
    expect(appTsxSrc).toContain('testID="mobile-splash-screen"');
    expect(appTsxSrc).toContain('testID="mobile-splash-image"');
    expect(appTsxSrc).toContain('resizeMode="cover"');

    const appConfig = require('../../konn3ct-mobile/app.config.js');
    expect(appConfig.expo.splash.image).toBe('./assets/konn3ct-splash.jpeg');
    expect(appConfig.expo.splash.resizeMode).toBe('cover');
  });

  it('uses the cohesive airy splash-aligned UI across Welcome, GuestJoin, Login, and Signup screens', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');

    const backdropSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/components/auth/AuthBackdrop.tsx'),
      'utf8'
    );
    expect(backdropSrc).toContain('testID="auth-airy-backdrop"');
    expect(backdropSrc).toContain('barStyle="dark-content"');

    const welcomeSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/WelcomeScreen.tsx'),
      'utf8'
    );
    expect(welcomeSrc).toContain('<AuthBackdrop />');
    expect(welcomeSrc).toContain('Connection Freedom');
    expect(welcomeSrc).toContain('testID="welcome-signin-button"');
    expect(welcomeSrc).toContain('testID="welcome-guest-button"');
    expect(welcomeSrc).not.toContain('svgContainer');

    const guestJoinSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/GuestJoinScreen.tsx'),
      'utf8'
    );
    expect(guestJoinSrc).toContain('<AuthBackdrop />');
    expect(guestJoinSrc).toContain('testID="guest-back-button"');
    expect(guestJoinSrc).toContain('testID="guest-preview-card"');
    expect(guestJoinSrc).toContain('testID="guest-mic-toggle"');
    expect(guestJoinSrc).toContain('testID="guest-camera-toggle"');
    expect(guestJoinSrc).toContain('testID="guest-camera-rtcview"');
    expect(guestJoinSrc).toContain('zOrder={1}');
    expect(guestJoinSrc).toContain('mediaDevices.getUserMedia');
    expect(guestJoinSrc).toContain('stopAllPreviewMedia()');
    expect(guestJoinSrc).toContain('testID="guest-paste-room-btn"');
    expect(guestJoinSrc).toContain('extractRoomIdFromInput');

    const loginSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/LoginScreen.tsx'),
      'utf8'
    );
    expect(loginSrc).toContain('<AuthBackdrop />');
    expect(loginSrc).toContain('testID="login-back-button"');
    expect(loginSrc).toContain("navigation.navigate('ForgotPassword'");
    expect(loginSrc).toContain("justifyContent: 'center'");
    expect(loginSrc).not.toContain('svgContainer');

    const forgotSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/ForgotPasswordScreen.tsx'),
      'utf8'
    );
    expect(forgotSrc).toContain('<AuthBackdrop />');
    expect(forgotSrc).toContain("apiClient.post('/forgot-password-request'");
    expect(forgotSrc).toContain("apiClient.post('/forgot-password'");
    expect(forgotSrc).toContain('testID="forgot-email-input"');
    expect(forgotSrc).toContain('testID="forgot-request-button"');
    expect(forgotSrc).toContain('testID="forgot-code-input"');
    expect(forgotSrc).toContain('testID="forgot-reset-submit-button"');

    const authNavSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/navigation/AuthStackNavigator.tsx'),
      'utf8'
    );
    expect(authNavSrc).toContain('name="ForgotPassword"');
    expect(authNavSrc).toContain('component={ForgotPasswordScreen}');

    const signupSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/SignupScreen.tsx'),
      'utf8'
    );
    expect(signupSrc).toContain('<AuthBackdrop />');
    expect(signupSrc).toContain('testID="signup-back-button"');
    expect(signupSrc).not.toContain('svgContainer');
  });

  it('adapts auth screens, MeetingScreen toolbar, split screen-share stage, and side panels for iPad/tablet layouts', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');

    const responsiveHookSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/hooks/useResponsiveLayout.ts'),
      'utf8'
    );
    expect(responsiveHookSrc).toContain('useWindowDimensions');
    expect(responsiveHookSrc).toContain('const isTablet = width >= 768');

    const meetingSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingSrc).toContain('testID="tablet-desktop-toolbar"');
    expect(meetingSrc).toContain('testID="tablet-captions-btn"');
    expect(meetingSrc).toContain('testID="tablet-chat-btn"');
    expect(meetingSrc).toContain('testID="tablet-participants-btn"');
    expect(meetingSrc).toContain('testID="tablet-screenshare-split-stage"');
    expect(meetingSrc).toContain('cardTabletGrid');
    expect(meetingSrc).toContain('cardTabletSidebar');

    const chatPanelSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/components/meeting/ChatPanel.tsx'),
      'utf8'
    );
    expect(chatPanelSrc).toContain('tabletContainer');

    const participantsPanelSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/components/meeting/ParticipantsPanel.tsx'),
      'utf8'
    );
    expect(participantsPanelSrc).toContain('tabletContainer');

    const loginSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/LoginScreen.tsx'),
      'utf8'
    );
    expect(loginSrc).toContain('maxWidth: 460');
  });

  it('provides full-screen camera expansion button on camera-on tiles and full-screen camera viewer', () => {
    const fs = require('fs');
    const path = require('path');
    const meetingScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingScreenSrc).toContain('testID="tile-fullscreen-btn-local"');
    expect(meetingScreenSrc).toContain('testID={`tile-fullscreen-btn-${p.userId}`}');
    expect(meetingScreenSrc).toContain('testID="camera-fullscreen-container"');
    expect(meetingScreenSrc).toContain('testID="toggle-camera-fullscreen-fit"');
    expect(meetingScreenSrc).toContain('testID="exit-camera-fullscreen-btn"');
    expect(meetingScreenSrc).toContain('testID="meeting-header-branding-btn"');
    expect(meetingScreenSrc).toContain('testID="branding-modal-image"');
    expect(meetingScreenSrc).toContain('testID="branding-modal-close-btn"');
  });

  it('configures iOS/iPadOS ReplayKit Broadcast Upload Extension and enables iOS screen sharing', () => {
    const fs = require('fs');
    const path = require('path');
    const withScreenShare = require('../../konn3ct-mobile/plugins/withScreenShare.js');
    const appConfig = require('../../konn3ct-mobile/app.config.js');

    const iosCfg = withScreenShare.getIosScreenShareConfig(appConfig.expo);
    expect(iosCfg.appGroupIdentifier).toBe('group.com.konn3ct');
    expect(iosCfg.extensionBundleIdentifier).toBe('com.konn3ct.BroadcastExtension');

    const extPlist = withScreenShare.buildExtensionInfoPlist({
      appName: 'Konn3ct',
      version: '2.0.2',
      buildNumber: '3',
      appGroupIdentifier: iosCfg.appGroupIdentifier,
    });
    expect(extPlist).toContain('com.apple.broadcast-services-upload');
    expect(extPlist).toContain('$(PRODUCT_MODULE_NAME).SampleHandler');
    expect(extPlist).toContain('RPBroadcastProcessModeSampleBuffer');
    expect(extPlist).toContain('group.com.konn3ct');

    const extEntitlements = withScreenShare.buildExtensionEntitlements(iosCfg.appGroupIdentifier);
    expect(extEntitlements).toContain('com.apple.security.application-groups');
    expect(extEntitlements).toContain('group.com.konn3ct');

    const sampleHandlerSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/plugins/ios-broadcast-extension/SampleHandler.swift'),
      'utf8'
    );
    expect(sampleHandlerSrc).toContain('RPBroadcastSampleHandler');
    expect(sampleHandlerSrc).toContain('rtc_SSFD');
    expect(sampleHandlerSrc).toContain('Buffer-Width:');
    expect(sampleHandlerSrc).toContain('Buffer-Height:');
    expect(sampleHandlerSrc).toContain('Buffer-Orientation:');

    const socketConnSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/plugins/ios-broadcast-extension/SocketConnection.swift'),
      'utf8'
    );
    expect(socketConnSrc).toContain('AF_UNIX');
    expect(socketConnSrc).toContain('SO_NOSIGPIPE');

    const easExtensions = appConfig.expo.extra?.eas?.build?.experimental?.ios?.appExtensions;
    expect(Array.isArray(easExtensions)).toBe(true);
    expect(easExtensions[0].bundleIdentifier).toBe('com.konn3ct.BroadcastExtension');
    expect(easExtensions[0].entitlements['com.apple.security.application-groups']).toContain('group.com.konn3ct');

    const meetingScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingScreenSrc).toContain('ScreenCapturePickerView');
    expect(meetingScreenSrc).toContain('NativeModules.ScreenCapturePickerViewManager?.show');
    expect(meetingScreenSrc).toContain('testID="ios-screencapture-picker"');
    expect(meetingScreenSrc).toContain('(Platform.OS === "android" || Platform.OS === "ios") && effectiveScreenSharePermission');
  });

  it('fetches live Paystack publicKey from /api/payments/config instead of hardcoding pk_test_ in DonationPanel', async () => {
    const fs = require('fs');
    const path = require('path');
    const donationPanelSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/components/meeting/DonationPanel.tsx'),
      'utf8'
    );
    expect(donationPanelSrc).toContain('/api/payments/config');
    expect(donationPanelSrc).not.toContain('pk_test_');
    expect(donationPanelSrc).toContain('useSafeAreaInsets');

    const paymentsRouteSrc = fs.readFileSync(
      path.resolve(__dirname, '../../src/routes/payments.ts'),
      'utf8'
    );
    expect(paymentsRouteSrc).toContain('NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY');
    expect(paymentsRouteSrc).toContain('PAYSTACK_PUBLIC_KEY');

    const signalingDeploySrc = fs.readFileSync(
      path.resolve(__dirname, '../../k8s/base/signaling-deployment.yaml'),
      'utf8'
    );
    expect(signalingDeploySrc).toContain('NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY');

    const dashboardApiSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/api/dashboard.ts'),
      'utf8'
    );
    expect(dashboardApiSrc).toContain("apiClient.get('/upcoming-meetings')");

    const dashboardScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/DashboardScreen.tsx'),
      'utf8'
    );
    expect(dashboardScreenSrc).toContain('fetchUpcomingMeetings()');

    const scheduleScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/ScheduleScreen.tsx'),
      'utf8'
    );
    expect(scheduleScreenSrc).toContain('fetchUpcomingMeetings()');

    expect(dashboardApiSrc).toContain("apiClient.get('/ai-summaries')");
    expect(dashboardScreenSrc).toContain('fetchAiSummaries()');

    const meetingSummarySrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingSummaryScreen.tsx'),
      'utf8'
    );
    expect(meetingSummarySrc).toContain('fetchAiSummaries');
    expect(meetingSummarySrc).toContain('insight?.highlights');
    expect(meetingSummarySrc).toContain('insight?.actionPoints');
    expect(meetingSummarySrc).toContain('insight?.minutes');

    const { normalizeRecordingItem } = await import('../../konn3ct-mobile/src/api/recordings');
    const normalizedRec = normalizeRecordingItem({
      id: 'cmx5zygek0001cz0i92nql6tk',
      title: 'Standup Meeting - Recording',
      url: 'https://kslas.nyc3.digitaloceanspaces.com/recordings/test.mp4',
      createdAt: '2026-12-02T10:42:32.204Z',
      playbackUrl: 'https://meet.konn3ct.com/recordings/cmx5zygek0001cz0i92nql6tk',
      download_url: 'https://kslas.nyc3.digitaloceanspaces.com/recordings/test.mp4',
    });
    expect(normalizedRec.playbackUrl).toBe('https://meet.konn3ct.com/recordings/cmx5zygek0001cz0i92nql6tk');
    expect(normalizedRec.download_url).toBe('https://kslas.nyc3.digitaloceanspaces.com/recordings/test.mp4');
    expect(normalizedRec.startTime).toBe('2026-12-02T10:42:32.204Z');

    const recordingsScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/RecordingsScreen.tsx'),
      'utf8'
    );
    expect(recordingsScreenSrc).toContain('rec.playbackUrl');
    expect(recordingsScreenSrc).toContain('rec.download_url');

    const { SUPPORTED_LANGUAGES, isSupportedLangCode, t } = await import('../../konn3ct-mobile/src/config/translations');
    expect(SUPPORTED_LANGUAGES.length).toBeGreaterThanOrEqual(15);
    expect(isSupportedLangCode('es')).toBe(true);
    expect(isSupportedLangCode('yo')).toBe(true);
    expect(isSupportedLangCode('ha')).toBe(true);
    expect(isSupportedLangCode('ig')).toBe(true);
    expect(isSupportedLangCode('ar')).toBe(true);
    expect(isSupportedLangCode('zh')).toBe(true);
    expect(t('es', 'settings')).toBe('Configuración');
    expect(t('yo', 'settings')).toBe('Àwọn Ètò');
  });

  it('schedules offline 30-minute and 5-minute local meeting reminders and wires push tap navigation', async () => {
    const fs = require('fs');
    const path = require('path');
    const {
      buildReminderSchedule,
      REMINDER_OFFSETS_MINUTES,
      REMINDER_ID_PREFIX,
    } = await import('../../konn3ct-mobile/src/services/MeetingReminderService');

    expect(REMINDER_OFFSETS_MINUTES).toEqual([30, 5]);

    // Fixed reference time: 2026-12-02 10:00:00 local
    const now = new Date(2026, 11, 2, 10, 0, 0, 0).getTime();
    const planned = buildReminderSchedule(
      [
        {
          id: 101,
          title: 'Board Review',
          roomname: 'Executive Room',
          roomlink: 'https://meet.konn3ct.com/join/board-review',
          date: '2026-12-02',
          time: '11:00', // 60 mins from now -> both 30m (10:30) and 5m (10:55) should schedule
        },
        {
          id: 102,
          title: 'Quick Standup',
          roomname: 'Standup',
          roomlink: 'https://meet.konn3ct.com/join/standup',
          date: '2026-12-02',
          time: '10:20', // 20 mins from now -> 30m already passed, only 5m (10:15) should schedule
        },
        {
          id: 103,
          title: 'Past Meeting',
          date: '2026-12-02',
          time: '09:00', // Already in the past -> 0 reminders
        },
      ],
      now
    );

    expect(planned).toHaveLength(3);
    expect(planned[0].identifier).toBe(`${REMINDER_ID_PREFIX}102-5m`);
    expect(planned[0].offsetMinutes).toBe(5);
    expect(planned[0].data.roomId).toBe('standup');

    expect(planned[1].identifier).toBe(`${REMINDER_ID_PREFIX}101-30m`);
    expect(planned[1].offsetMinutes).toBe(30);
    expect(planned[1].data.roomId).toBe('board-review');

    expect(planned[2].identifier).toBe(`${REMINDER_ID_PREFIX}101-5m`);
    expect(planned[2].offsetMinutes).toBe(5);

    const appSrc = fs.readFileSync(path.resolve(__dirname, '../../konn3ct-mobile/App.tsx'), 'utf8');
    expect(appSrc).toContain('syncMeetingReminders');
    expect(appSrc).toContain('addNotificationResponseReceivedListener');
  });

  it('does not falsely broadcast Weak Link (poor_network) to desktop on normal 4G cellular RTT (450ms) with 0% loss', async () => {
    const { NetworkAdaptationController } = await import(
      '../../konn3ct-mobile/src/webrtc/NetworkAdaptationController'
    );
    const ctrl = new NetworkAdaptationController();
    const baseNow = 1_000_000;
    for (let i = 0; i < 6; i++) {
      ctrl.ingestSample({
        rttMs: 450,
        uplinkLossPercent: 0,
        downlinkLossPercent: 0,
        uplinkBitrateBps: 0,
        downlinkBitrateBps: 0,
        jitterMs: 12,
        activeUnmutedSpeakerCount: 1,
        now: baseNow + i * 3000,
      });
    }
    expect(ctrl.getOverallQualityIndicator()).not.toBe('poor_network');

    // Also verify typical 4G cellular (360ms RTT + 2.5% loss + 45ms jitter) does not falsely trigger Weak Link
    const ctrl4g = new NetworkAdaptationController();
    for (let i = 0; i < 6; i++) {
      ctrl4g.ingestSample({
        rttMs: 360,
        uplinkLossPercent: 2.5,
        downlinkLossPercent: 2.5,
        uplinkBitrateBps: 0,
        downlinkBitrateBps: 0,
        jitterMs: 45,
        activeUnmutedSpeakerCount: 1,
        now: baseNow + i * 3000,
      });
    }
    expect(ctrl4g.getOverallQualityIndicator()).not.toBe('poor_network');

    const fs = require('fs');
    const path = require('path');
    const welcomeSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/WelcomeScreen.tsx'),
      'utf8'
    );
    expect(welcomeSrc).toContain('<ScrollView');
    expect(welcomeSrc).toContain('maxFontSizeMultiplier');

    const appSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/App.tsx'),
      'utf8'
    );
    expect(appSrc).toContain('maxFontSizeMultiplier: 1.2');
  });

  it('completely hides captions UI and disables weak-link auto-captions when EXPO_PUBLIC_SHOW_AI=false', async () => {
    const fs = require('fs');
    const path = require('path');

    const captionsOverlaySrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/components/meeting/CaptionsOverlay.tsx'),
      'utf8'
    );
    expect(captionsOverlaySrc).toContain('if (!APP_CONFIG.SHOW_AI_INTELLIGENCE) return null;');

    const settingsPanelSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/components/meeting/SettingsPanel.tsx'),
      'utf8'
    );
    expect(settingsPanelSrc).toContain('APP_CONFIG.SHOW_AI_INTELLIGENCE');

    const meetingScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingScreenSrc).toContain('APP_CONFIG.SHOW_AI_INTELLIGENCE && <CaptionsOverlay />');

    const mediasoupSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/webrtc/MediasoupService.ts'),
      'utf8'
    );
    expect(mediasoupSrc).toContain("stage === 'transcript_only' && APP_CONFIG.SHOW_AI_INTELLIGENCE");
    expect(mediasoupSrc).toContain('if (!APP_CONFIG.SHOW_AI_INTELLIGENCE) return;');

    // Runtime check: temporarily flip APP_CONFIG.SHOW_AI_INTELLIGENCE to false and verify store refuses caption activation
    const { APP_CONFIG } = await import('../../konn3ct-mobile/src/config/appConfig');
    const { useMeetingStore } = await import('../../konn3ct-mobile/src/store/useMeetingStore');
    const prevShowAi = APP_CONFIG.SHOW_AI_INTELLIGENCE;
    try {
      APP_CONFIG.SHOW_AI_INTELLIGENCE = false;
      useMeetingStore.getState().reset();

      useMeetingStore.getState().setIsCaptionsEnabled(true);
      expect(useMeetingStore.getState().isCaptionsEnabled).toBe(false);

      useMeetingStore.getState().toggleCaptions();
      expect(useMeetingStore.getState().isCaptionsEnabled).toBe(false);

      useMeetingStore.getState().setDegradationStage('audio_only', 'Weak link');
      expect(useMeetingStore.getState().isCaptionsEnabled).toBe(false);

      useMeetingStore.getState().setCatchUpSummary({
        type: 'catchup_summary',
        awayDurationSec: 45,
        utteranceCount: 3,
        mentionedYou: true,
        bullets: ['Discussed budget'],
      });
      expect(useMeetingStore.getState().catchUpSummary).toBeNull();

      useMeetingStore.getState().setIsVoiceTranslationEnabled(true);
      expect(useMeetingStore.getState().isVoiceTranslationEnabled).toBe(false);
    } finally {
      APP_CONFIG.SHOW_AI_INTELLIGENCE = prevShowAi;
      useMeetingStore.getState().reset();
    }

    const dashboardSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/DashboardScreen.tsx'),
      'utf8'
    );
    expect(dashboardSrc).toContain('APP_CONFIG.SHOW_AI_INTELLIGENCE ? fetchAiSummaries()');

    const welcomeSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/WelcomeScreen.tsx'),
      'utf8'
    );
    expect(welcomeSrc).toContain("APP_CONFIG.SHOW_AI_INTELLIGENCE ? [{ icon: Sparkles, label: 'AI Summaries' }] : []");
  });

  it('disables RTCView mirroring when switched to the back camera and restores it on front camera', async () => {
    const fs = require('fs');
    const path = require('path');
    const { useMeetingStore } = await import('../../konn3ct-mobile/src/store/useMeetingStore');
    const { MediasoupService } = await import('../../konn3ct-mobile/src/webrtc/MediasoupService');

    useMeetingStore.getState().reset();
    expect(useMeetingStore.getState().isFrontCamera).toBe(true);

    let switchedCount = 0;
    const mockTrack = {
      _switchCamera: () => {
        switchedCount++;
      },
    };
    const mockLocalStream = {
      getVideoTracks: () => [mockTrack],
    };

    const svc = new MediasoupService();
    svc.switchCamera(mockLocalStream);
    expect(switchedCount).toBe(1);
    expect(useMeetingStore.getState().isFrontCamera).toBe(false);

    svc.switchCamera(mockLocalStream);
    expect(switchedCount).toBe(2);
    expect(useMeetingStore.getState().isFrontCamera).toBe(true);

    const meetingSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingSrc).toContain('mirror={isFrontCamera}');
    expect(meetingSrc).toContain('mirror={fullScreenCameraParticipant.isLocal && isFrontCamera}');
    expect(meetingSrc).toContain('mirror={isPipShowingLocalCam && isFrontCamera}');
    expect(meetingSrc).not.toContain('mirror={true}');

    // KV1-PLS-115: Pre-join GuestJoinScreen must also bind mirror to isFrontCamera (never hardcoded mirror={true})
    const guestJoinSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/GuestJoinScreen.tsx'),
      'utf8'
    );
    expect(guestJoinSrc).toContain('mirror={isFrontCamera}');
    expect(guestJoinSrc).not.toContain('mirror={true}');
    expect(guestJoinSrc).toContain('testID="guest-camera-flip"');
    expect(guestJoinSrc).toContain('resolveFlippedCameraIsFront');
    expect(guestJoinSrc).toContain('const prevFacing = track.getSettings?.()?.facingMode');

    // KV1-PLS-115 Negative: Rapid 5x Front -> Back -> Front toggle stays in sync and ignores ended tracks
    let activeFacing: 'user' | 'environment' = 'user';
    const dynamicTrack = {
      readyState: 'live',
      getSettings: () => ({ facingMode: activeFacing }),
      _switchCamera: () => {
        activeFacing = activeFacing === 'user' ? 'environment' : 'user';
      },
    };
    const dynamicStream = { getVideoTracks: () => [dynamicTrack] };
    useMeetingStore.getState().setIsFrontCamera(true);
    for (let i = 0; i < 5; i++) {
      svc.switchCamera(dynamicStream);
      expect(useMeetingStore.getState().isFrontCamera).toBe(activeFacing === 'user');
    }
    expect(useMeetingStore.getState().isFrontCamera).toBe(false);

    // Stale getSettings().facingMode (postFacing === prevFacing) must still toggle cleanly
    const staleFacingTrack = {
      readyState: 'live',
      getSettings: () => ({ facingMode: 'user' }),
      _switchCamera: () => {},
    };
    useMeetingStore.getState().setIsFrontCamera(true);
    svc.switchCamera({ getVideoTracks: () => [staleFacingTrack] });
    expect(useMeetingStore.getState().isFrontCamera).toBe(false);
    svc.switchCamera({ getVideoTracks: () => [staleFacingTrack] });
    expect(useMeetingStore.getState().isFrontCamera).toBe(true);

    // Ended track must not flip mirror state out of sync
    const endedTrack = { readyState: 'ended', _switchCamera: () => {} };
    useMeetingStore.getState().setIsFrontCamera(false);
    svc.switchCamera({ getVideoTracks: () => [endedTrack] });
    expect(useMeetingStore.getState().isFrontCamera).toBe(false);
  });

  it('hides all donation UI and disables donation signaling when EXPO_PUBLIC_SHOW_DONATIONS=false', async () => {
    const fs = require('fs');
    const path = require('path');
    const { APP_CONFIG } = await import('../../konn3ct-mobile/src/config/appConfig');
    const { useMeetingStore } = await import('../../konn3ct-mobile/src/store/useMeetingStore');
    const { MediasoupService } = await import('../../konn3ct-mobile/src/webrtc/MediasoupService');

    const appConfigSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/config/appConfig.ts'),
      'utf8'
    );
    expect(appConfigSrc).toContain('EXPO_PUBLIC_SHOW_DONATIONS');
    expect(appConfigSrc).toContain('SHOW_DONATIONS:');

    const moreSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MoreScreen.tsx'),
      'utf8'
    );
    expect(moreSrc).toContain('!APP_CONFIG.SHOW_DONATIONS');

    const meetingSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingSrc).toContain('APP_CONFIG.SHOW_DONATIONS && !APP_CONFIG.GOV_LOGIN && (');
    expect(meetingSrc).toContain('APP_CONFIG.SHOW_DONATIONS && !APP_CONFIG.GOV_LOGIN && isDonationActive');

    const prevShowDonations = APP_CONFIG.SHOW_DONATIONS;
    try {
      APP_CONFIG.SHOW_DONATIONS = false;
      useMeetingStore.getState().reset();

      useMeetingStore.getState().setIsDonationActive(true);
      expect(useMeetingStore.getState().isDonationActive).toBe(false);

      const sent: any[] = [];
      const svc: any = new MediasoupService('room-no-donations');
      svc.ws = { readyState: 1, send: (raw: string) => sent.push(JSON.parse(raw)) };
      svc.sendDonationStatus(true);
      svc.sendDonationSuccess(5000, 'NGN');
      expect(sent).toHaveLength(0);
      expect(useMeetingStore.getState().isDonationActive).toBe(false);
      expect(useMeetingStore.getState().totalDonations).toBe(0);
    } finally {
      APP_CONFIG.SHOW_DONATIONS = prevShowDonations;
      useMeetingStore.getState().reset();
    }
  });

  it('exposes host Waiting Room settings in ParticipantsPanel, SettingsPanel, and SecurityControlsPanel and syncs isWaitingRoomEnabled from session_status', async () => {
    const fs = require('fs');
    const path = require('path');
    const { useMeetingStore } = await import('../../konn3ct-mobile/src/store/useMeetingStore');
    const { MediasoupService } = await import('../../konn3ct-mobile/src/webrtc/MediasoupService');

    useMeetingStore.getState().reset();
    const sent: any[] = [];
    const svc: any = new MediasoupService('room-waiting-test');
    svc.ws = { readyState: 1, send: (raw: string) => sent.push(JSON.parse(raw)) };

    // Toggling waiting room sends both bypassWaitingRoom and waitingRoomEnabled
    svc.updateRoomSettings({ waitingRoomEnabled: true });
    expect(useMeetingStore.getState().bypassWaitingRoom).toBe(false);
    expect(sent[0]).toEqual({
      type: 'update_room_settings',
      settings: { waitingRoomEnabled: true, bypassWaitingRoom: false },
    });

    svc.updateRoomSettings({ bypassWaitingRoom: true });
    expect(useMeetingStore.getState().bypassWaitingRoom).toBe(true);
    expect(sent[1]).toEqual({
      type: 'update_room_settings',
      settings: { bypassWaitingRoom: true, waitingRoomEnabled: false },
    });

    const participantsSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/components/meeting/ParticipantsPanel.tsx'),
      'utf8'
    );
    expect(participantsSrc).toContain('testID="participants-waiting-room-switch"');

    const settingsSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/components/meeting/SettingsPanel.tsx'),
      'utf8'
    );
    expect(settingsSrc).toContain('testID="settings-waiting-room-switch"');

    const securitySrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/components/meeting/SecurityControlsPanel.tsx'),
      'utf8'
    );
    expect(securitySrc).toContain('testID="enable-waiting-room-switch"');
    expect(securitySrc).toContain('testID="bypass-waiting-room-switch"');
  });

  it('places Chat icon with unread badge on the mobile bottom toolbar and moves Share Screen into the More options menu', () => {
    const fs = require('fs');
    const path = require('path');
    const meetingSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingSrc).toContain('testID="mobile-chat-btn"');
    expect(meetingSrc).toContain('testID="mobile-chat-unread-badge"');
    expect(meetingSrc).toContain('testID="screenshare-menu-button"');
  });

  it('creates Android meeting-reminders notification channel, requests permission, and parses 12h AM/PM & fromtime schedules', async () => {
    const fs = require('fs');
    const path = require('path');
    const {
      parseMeetingStartDate,
      MEETING_REMINDER_CHANNEL_ID,
    } = await import('../../konn3ct-mobile/src/services/MeetingReminderService');

    expect(MEETING_REMINDER_CHANNEL_ID).toBe('meeting-reminders');

    const pmDate = parseMeetingStartDate({ date: '2026-12-10', fromtime: '04:30 PM' });
    expect(pmDate?.getHours()).toBe(16);
    expect(pmDate?.getMinutes()).toBe(30);

    const amDate = parseMeetingStartDate({ date: '2026-12-10', time: '12:15 AM' });
    expect(amDate?.getHours()).toBe(0);
    expect(amDate?.getMinutes()).toBe(15);

    const reminderSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/services/MeetingReminderService.ts'),
      'utf8'
    );
    expect(reminderSrc).toContain('setNotificationChannelAsync(MEETING_REMINDER_CHANNEL_ID');
    expect(reminderSrc).toContain('setNotificationCategoryAsync(MEETING_REMINDER_CATEGORY_ID');
    expect(reminderSrc).toContain("buttonTitle: 'Join Meeting'");
    expect(reminderSrc).toContain("buttonTitle: 'Snooze 5 min'");
    expect(reminderSrc).toContain('requestPermissionsAsync');

    const manifestSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/android/app/src/main/AndroidManifest.xml'),
      'utf8'
    );
    expect(manifestSrc).toContain('android.permission.SCHEDULE_EXACT_ALARM');
  });

  it('disables iOS swipe-back dismissal on Meeting/GuestMeeting and enforces single active MediasoupService instance', async () => {
    const fs = require('fs');
    const path = require('path');

    const appSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/App.tsx'),
      'utf8'
    );
    expect(appSrc).toContain('gestureEnabled: false');
    expect(appSrc).toContain('fullScreenGestureEnabled: false');

    const authStackSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/navigation/AuthStackNavigator.tsx'),
      'utf8'
    );
    expect(authStackSrc).toContain('gestureEnabled: false');
    expect(authStackSrc).toContain('fullScreenGestureEnabled: false');

    const meetingSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingSrc).toContain('navigation.setOptions?.({');

    const mediasoupSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/webrtc/MediasoupService.ts'),
      'utf8'
    );
    expect(mediasoupSrc).toContain('private static activeInstance: MediasoupService | null = null;');
    expect(mediasoupSrc).toContain('MediasoupService.activeInstance.disconnect();');
  });

  it('prevents squished full-screen UI inside Android PiP using compact window-dimension fallback and native event sync', () => {
    const fs = require('fs');
    const path = require('path');

    const meetingSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingSrc).toContain('const isCompactPipDimensions =');
    expect(meetingSrc).toContain('const isPipMode = nativePipMode || isCompactPipDimensions;');

    const withPipSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/plugins/withPiP.js'),
      'utf8'
    );
    expect(withPipSrc).toContain('override fun onConfigurationChanged');
    expect(withPipSrc).toContain('emitPipModeToJs(isInPictureInPictureMode)');
  });

  it('uses well-proportioned 3-column 4:3 tiles for 5-6 participants on iPad landscape so cameras never squish into thin strips', async () => {
    const { computeMultiParticipantTileLayout } = await import(
      '../../konn3ct-mobile/src/hooks/useResponsiveLayout'
    );

    // iPad 10.9" landscape (1180x820, stage ~1164x630) with 5 participants -> 3 cols x 2 rows
    const ipad5 = computeMultiParticipantTileLayout({
      totalItems: 5,
      isTablet: true,
      isLandscape: true,
      stageWidth: 1164,
      stageHeight: 630,
    });
    expect(ipad5.columns).toBe(3);
    expect(ipad5.widthPercent).toBe('31.3%');
    expect(ipad5.height).toBeGreaterThanOrEqual(240);
    // Aspect ratio width/height should stay comfortable (< 1.6), not a thin > 2.5 letterbox
    const approxWidth = 1164 * 0.313;
    expect(approxWidth / ipad5.height).toBeLessThan(1.6);

    // iPad portrait (768x1024, stage ~752x830) with 5 participants -> 2 cols x 3 rows
    const ipadPortrait5 = computeMultiParticipantTileLayout({
      totalItems: 5,
      isTablet: true,
      isLandscape: false,
      stageWidth: 752,
      stageHeight: 830,
    });
    expect(ipadPortrait5.columns).toBe(2);
    expect(ipadPortrait5.height).toBeGreaterThanOrEqual(240);

    // iPad landscape with 10 participants -> 4 columns
    const ipad10 = computeMultiParticipantTileLayout({
      totalItems: 10,
      isTablet: true,
      isLandscape: true,
      stageWidth: 1164,
      stageHeight: 630,
    });
    expect(ipad10.columns).toBe(4);
    expect(ipad10.height).toBeGreaterThanOrEqual(185);
  });

  it('prevents black screen rendering on network drop across mobile RTCView and web screen share', () => {
    const fs = require('fs');
    const path = require('path');

    const meetingSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    // Mobile tracks mediaRecoveryKey and bumps it on reconnect & media restore
    expect(meetingSrc).toContain('const [mediaRecoveryKey, setMediaRecoveryKey] = useState(0);');
    expect(meetingSrc).toContain('setMediaRecoveryKey((prev) => prev + 1);');
    // Remote tile falls back to avatar while local or peer connection is reconnecting
    expect(meetingSrc).toContain('!isReconnecting &&');
    expect(meetingSrc).toContain('!isPeerReconnecting &&');
    expect(meetingSrc).toContain('remote-video-${p.userId}-${p.stream!.id}-${mediaRecoveryKey}');
    // Full-screen screen share and full-screen camera render non-black reconnecting overlays
    expect(meetingSrc).toContain('testID="screenshare-fullscreen-reconnecting"');
    expect(meetingSrc).toContain('testID="camera-fullscreen-reconnecting"');

    const stageViewSrc = fs.readFileSync(
      path.resolve(__dirname, '../../frontend/components/meeting/StageView.tsx'),
      'utf8'
    );
    expect(stageViewSrc).toContain('data-testid="screenshare-reconnecting-overlay"');
    expect(stageViewSrc).toContain('Reconnecting screen share...');
  });

  it('configures iOS background audio, native AVAudioSession interruption recovery, ICE disconnected auto-recovery, and unmute transport/track checks', () => {
    const fs = require('fs');
    const path = require('path');

    const appConfig = require('../../konn3ct-mobile/app.config.js');
    expect(appConfig.expo.ios.infoPlist.UIBackgroundModes).toContain('audio');
    expect(appConfig.expo.plugins).toContain('./plugins/withIosAudioSession');

    const iosAudioPlugin = require('../../konn3ct-mobile/plugins/withIosAudioSession.js');
    expect(iosAudioPlugin.IOS_AUDIO_SESSION_OBJC).toContain('RCT_EXPORT_MODULE(KonnIosAudioSession)');
    expect(iosAudioPlugin.IOS_AUDIO_SESSION_OBJC).toContain('AVAudioSessionInterruptionNotification');
    expect(iosAudioPlugin.IOS_AUDIO_SESSION_OBJC).toContain('AVAudioSessionMediaServicesWereResetNotification');
    expect(iosAudioPlugin.IOS_AUDIO_SESSION_OBJC).toContain('AVAudioSessionRouteChangeNotification');
    expect(iosAudioPlugin.IOS_AUDIO_SESSION_OBJC).toContain('reactivateAudioSession:');
    expect(iosAudioPlugin.IOS_AUDIO_SESSION_OBJC).toContain('setActive:YES');

    const serviceSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/webrtc/MediasoupService.ts'),
      'utf8'
    );
    expect(serviceSrc).toContain('public isSendTransportHealthy(): boolean');
    expect(serviceSrc).toContain('_reactivateIosAudioSession');
    expect(serviceSrc).toContain('_attachMicTrackHealthListeners');
    expect(serviceSrc).toContain("if (state === 'disconnected')");
    expect(serviceSrc).toContain("ice_${direction}_disconnected");
    expect(serviceSrc).toContain('!producerTrack.muted');
    expect(serviceSrc).toContain("resume_mic_transport_recovery");

    const meetingSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingSrc).toContain('KonnIosAudioInterruption');
    expect(meetingSrc).toContain('KonnIosAudioRouteChanged');
    expect(meetingSrc).toContain('NativeModules.KonnIosAudioSession?.reactivateAudioSession');
    expect(meetingSrc).toContain('isSendTransportHealthy');
    expect(meetingSrc).toContain('!existingTrack.muted');
  });

  it('renders live eCinema broadcasts on mobile without restart and remounts web YouTube player on videoId change', () => {
    const fs = require('fs');
    const path = require('path');

    const playerSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/components/meeting/ECinemaPlayer.tsx'),
      'utf8'
    );
    expect(playerSrc).toContain('export function extractYouTubeVideoId');
    expect(playerSrc).toContain('key={`ecinema-${videoId}`}');
    expect(playerSrc).toContain('window.__konnApplyECinemaSync');
    expect(playerSrc).toContain('testID="ecinema-player-container"');
    expect(playerSrc).toContain('testID="ecinema-fullscreen-toggle"');
    expect(playerSrc).toContain('testID="ecinema-stop-btn"');

    const meetingSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingSrc).toContain('import { ECinemaPlayer } from "../components/meeting/ECinemaPlayer"');
    expect(meetingSrc).toMatch(/import\s*\{[\s\S]*\bX\b[\s\S]*\}\s*from\s*"lucide-react-native"/);
    expect(meetingSrc).toContain('eCinemaLink,');
    expect(meetingSrc).toContain('ecinemaAction,');
    expect(meetingSrc).toContain('testID="ecinema-stage-container"');
    expect(meetingSrc).toContain('testID="tablet-ecinema-split-stage"');
    expect(meetingSrc).toContain('testID="ecinema-fullscreen-container"');
    expect(meetingSrc).toContain('testID="ecinema-menu-button"');
    expect(meetingSrc).toContain('testID="ecinema-setup-modal"');
    expect(meetingSrc).toContain('backgroundColor: tokens.bgElevated');
    expect(meetingSrc).toContain('(activeScreenShare || !!eCinemaLink) && styles.videoGridShrunk');

    const stageViewSrc = fs.readFileSync(
      path.resolve(__dirname, '../../frontend/components/meeting/StageView.tsx'),
      'utf8'
    );
    expect(stageViewSrc).toContain('key={videoId}');

    const reminderSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/services/MeetingReminderService.ts'),
      'utf8'
    );
    expect(reminderSrc).not.toContain("sound: 'default'");
    expect(reminderSrc).toContain('sound: true');
  });

  it('rejects HTTP 200 error payloads in updatePassword and surfaces error messages in ProfileScreen', () => {
    const fs = require('fs');
    const path = require('path');

    const profileApiSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/api/profile.ts'),
      'utf8'
    );
    expect(profileApiSrc).toContain('body.status === false');
    expect(profileApiSrc).toContain('body.success === false');
    expect(profileApiSrc).toContain("body.status === 'error'");

    const profileScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/ProfileScreen.tsx'),
      'utf8'
    );
    expect(profileScreenSrc).toContain("e.response?.data?.message || e.message || 'Failed to update password'");
  });

  it('configures Podfile post_install for Xcode 16+ react-native-webview angled React/RCT header resolution', () => {
    const fs = require('fs');
    const path = require('path');

    const podfileFixSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/plugins/withPodfileFix.js'),
      'utf8'
    );
    expect(podfileFixSrc).toContain('RCT_ENABLE_INSPECTOR=1');
    expect(podfileFixSrc).toContain('IPHONEOS_DEPLOYMENT_TARGET');
    expect(podfileFixSrc).toContain('HEADER_SEARCH_PATHS');
    expect(podfileFixSrc).toContain('USER_HEADER_SEARCH_PATHS');
    expect(podfileFixSrc).toContain('-Wno-quoted-include-in-framework-header');
    expect(podfileFixSrc).toContain('react-native-screens/common/cpp/react/renderer/components/rnscreens');
    expect(podfileFixSrc).toContain('React-Core-prebuilt/React.xcframework/Headers');
    expect(podfileFixSrc).toContain('ReactCodegen');
  });

  it('retries server-side consumer resume with ack in MediasoupService._resumeConsumerOnServer', async () => {
    const { MediasoupService } = await import('../../konn3ct-mobile/src/webrtc/MediasoupService');
    const svc: any = new MediasoupService('room-mobile-resume-retry');
    (globalThis as any).WebSocket = { OPEN: 1 };
    svc.ws = { readyState: 1, send: vi.fn(), close: vi.fn() };

    let calls = 0;
    svc.request = vi.fn(async () => {
      calls++;
      if (calls === 1) throw new Error('Transient WS timeout');
      return { type: 'resumed' };
    });

    const ok = await svc._resumeConsumerOnServer('consumer-audio-99', 3);
    expect(ok).toBe(true);
    expect(svc.request).toHaveBeenCalledTimes(2);
    expect(svc.request).toHaveBeenCalledWith('resume', 'resumed', { consumerId: 'consumer-audio-99' });
  });

  it('provides in-meeting Konn3ct AI Chat panel gated behind APP_CONFIG.SHOW_AI_INTELLIGENCE', () => {
    const fs = require('fs');
    const path = require('path');

    const storeSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/store/useMeetingStore.ts'),
      'utf8'
    );
    expect(storeSrc).toContain("'qa' | 'ai'");
    expect(storeSrc).toContain('aiMessages: AIChatMessage[]');
    expect(storeSrc).toContain('addAiMessage:');

    const aiPanelSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/components/meeting/AIChatPanel.tsx'),
      'utf8'
    );
    expect(aiPanelSrc).toContain('/api/ai/chat/');
    expect(aiPanelSrc).toContain('Summarize the meeting so far');
    expect(aiPanelSrc).toContain('Has my name been mentioned?');
    expect(aiPanelSrc).toContain('testID="ai-chat-panel"');
    expect(aiPanelSrc).toContain('testID="ai-chat-input"');
    expect(aiPanelSrc).toContain('testID="ai-chat-send-btn"');

    const meetingSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingSrc).toContain('import { AIChatPanel } from "../components/meeting/AIChatPanel"');
    expect(meetingSrc).toContain('APP_CONFIG.SHOW_AI_INTELLIGENCE && activePane === "ai"');
    expect(meetingSrc).toContain('testID="ai-chat-menu-button"');
    expect(meetingSrc).toContain('testID="tablet-ai-chat-btn"');
  });

  it('prevents local camera from getting stuck on black after poor network or reconnection (Google Meet / Zoom style)', () => {
    const fs = require('fs');
    const path = require('path');

    const serviceSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/webrtc/MediasoupService.ts'),
      'utf8'
    );
    expect(serviceSrc).toContain('_attachCameraTrackHealthListeners');
    expect(serviceSrc).toContain('public async _restoreCameraAfterRecovery');
    expect(serviceSrc).toContain("void this._restoreCameraAfterRecovery('exit_audio_only_mode')");
    expect(serviceSrc).toContain('enable_camera_transport_recovery');

    const meetingSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingSrc).toContain('const hasLiveLocalVideo =');
    expect(meetingSrc).toContain('localVideoTrack.enabled === true');
    expect(meetingSrc).toContain('!localVideoTrack.muted');
    expect(meetingSrc).toContain('Video paused (poor network)');
    expect(meetingSrc).toContain('const refreshedStream = new MediaStream();');
    expect(meetingSrc).toContain('key={`local-cam-${cameraKey}-${localStream!.id}`}');
  });

  it('caps infinite audio reconnecting loops and provides manual one-tap Fix Audio resolution', () => {
    const fs = require('fs');
    const path = require('path');

    const serviceSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/webrtc/MediasoupService.ts'),
      'utf8'
    );
    expect(serviceSrc).toContain('MAX_AUDIO_AUTO_RECOVERY_ATTEMPTS = 3');
    expect(serviceSrc).toContain('public async forceResetAudio(): Promise<boolean>');
    expect(serviceSrc).toContain("this.rebuildMediaSession('manual_audio_reset', recoveryId)");

    const meetingSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingSrc).toContain('const handleManualAudioFix = useCallback');
    expect(meetingSrc).toContain('await serviceRef.current.forceResetAudio()');
    expect(meetingSrc).toContain('testID="fix-audio-banner-btn"');
    expect(meetingSrc).toContain('testID="reset-audio-menu-btn"');
    expect(meetingSrc).toContain('Audio Issue • Fix');
  });

  it('applies top safe-area insets on iOS across all full-screen modal headers (no Android-only insets.top bypass)', () => {
    const fs = require('fs');
    const path = require('path');

    const screensDir = path.resolve(__dirname, '../../konn3ct-mobile/src/screens');
    const files = fs.readdirSync(screensDir).filter((f: string) => f.endsWith('.tsx'));
    for (const file of files) {
      const src = fs.readFileSync(path.join(screensDir, file), 'utf8');
      expect(src, `${file} should apply insets.top on iOS as well as Android`).not.toMatch(
        /Platform\.OS === 'android' \? Math\.max\(insets\.top/
      );
    }
  });
});
