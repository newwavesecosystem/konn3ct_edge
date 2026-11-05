import { describe, it, expect, beforeEach } from 'vitest';
import { NetworkAdaptationController } from '../../konn3ct-mobile/src/webrtc/NetworkAdaptationController';
import { useMeetingStore } from '../../konn3ct-mobile/src/store/useMeetingStore';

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
    const audioAction = emittedActions.find(a => a.consumerId === 'c-audio-1');
    expect(audioAction?.paused).not.toBe(true);
    // Idle camera consumer is paused under POOR/CRITICAL network
    const idleCamAction = emittedActions.find(a => a.consumerId === 'c-cam-idle' && a.paused === true);
    expect(idleCamAction?.paused).toBe(true);
  });

  it('computes uplink camera suppression in CRITICAL tier', () => {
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
  });
});

describe('Mobile Meeting Parity — useMeetingStore', () => {
  beforeEach(() => {
    useMeetingStore.getState().reset();
  });

  it('enforces Monotonic Roster Guard against sudden >75% shrink from anomalous snapshots', () => {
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

    // Simulate a sudden anomalous snapshot of only 2 users (>75% shrink)
    const anomalousSubset = [
      { userId: 'u-0', participantId: 'p-0', name: 'User 0 Updated', role: 'host', isMuted: false, isCameraOn: true },
      { userId: 'u-1', participantId: 'p-1', name: 'User 1', role: 'attendee', isMuted: true, isCameraOn: false },
    ];

    useMeetingStore.getState().setParticipantsWithGuard(anomalousSubset);
    const guarded = useMeetingStore.getState().participants;
    // Should preserve existing participants on first anomalous shrink while merging updates
    expect(guarded.length).toBe(25);
    expect(guarded.find(p => p.userId === 'u-0')?.isCameraOn).toBe(true);
    expect(guarded.find(p => p.userId === 'u-0')?.role).toBe('host');
  });

  it('updates remote participant camera state, audioOnlyMode, and videoSuspendedReason', () => {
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

  it('configures konn3ct-icon.png and konn3ct-splash.jpeg in app.config.js', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const appConfig = require('../../konn3ct-mobile/app.config.js');
    expect(appConfig.expo.icon).toBe('./assets/konn3ct-icon.png');
    expect(appConfig.expo.ios.icon).toBe('./assets/konn3ct-icon.png');
    expect(appConfig.expo.android.adaptiveIcon.foregroundImage).toBe('./assets/konn3ct-icon.png');
    expect(appConfig.expo.splash.image).toBe('./assets/konn3ct-splash.jpeg');
    expect(appConfig.expo.splash.backgroundColor).toBe('#ffffff');
  });

  it('pins security overrides in package.json for transitive CLI dependencies', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const pkg = require('../../konn3ct-mobile/package.json');
    expect(pkg.overrides.deepmerge).toBe('4.0.0');
    expect(pkg.overrides.glob).toBe('^14.0.2');
    expect(pkg.overrides['image-size']).toBe('^2.0.3');
    expect(pkg.overrides.minimatch).toBe('^11.0.1');
    expect(pkg.overrides.zod).toBe('^4.6.6');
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
      path.resolve(
        __dirname,
        '../../konn3ct-mobile/android/app/src/main/java/com/onegov/govmeeting/MainApplication.kt'
      ),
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
      path.resolve(
        __dirname,
        '../../konn3ct-mobile/android/app/src/main/java/com/onegov/govmeeting/pip/PipModule.kt'
      ),
      'utf8'
    );
    expect(pipModuleSrc).toContain('fun updateMuteState(muted: Boolean)');
    expect(pipModuleSrc).toContain('fun setSuppressPip(suppress: Boolean)');

    const mainActivitySrc = fs.readFileSync(
      path.resolve(
        __dirname,
        '../../konn3ct-mobile/android/app/src/main/java/com/onegov/govmeeting/MainActivity.kt'
      ),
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
    expect(meetingScreenSrc).toContain("You're invited to join a live Konn3ct Meeting!");
    expect(meetingScreenSrc).toContain('{ text: "OK", style: "cancel" }');
    expect(meetingScreenSrc).toContain('{ text: "Share", onPress:');
    expect(meetingScreenSrc).toContain('Share.share(');
  });

  it('plays hand-raise notification tone when another participant raises their hand', () => {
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
  });

  it('implements Google Meet-style ongoing call notification with tap-to-open, red Leave button, and immediate auto-dismiss on leave/end', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');

    const fgServiceSrc = fs.readFileSync(
      path.resolve(
        __dirname,
        '../../konn3ct-mobile/android/app/src/main/java/com/onegov/govmeeting/meeting/KonnMeetingForegroundService.kt'
      ),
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

    const meetingScreenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(meetingScreenSrc).toContain("data.action === 'leave_immediate'");
    expect(meetingScreenSrc).toContain('MeetingService.updateMuteState(isMicMuted)');
    expect(meetingScreenSrc).toContain('MeetingService.stop()');
  });
});
