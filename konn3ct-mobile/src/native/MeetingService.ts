import { NativeModules, Platform } from 'react-native';

const { KonnMeetingService } = NativeModules;

// Foreground service type flags matching Android ServiceInfo constants
export const FG_TYPE_MEDIA_PLAYBACK = 1 << 1;    // 2   (ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
export const FG_TYPE_MEDIA_PROJECTION = 1 << 5;  // 32  (ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
export const FG_TYPE_CAMERA = 1 << 6;            // 64  (ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA)
export const FG_TYPE_MICROPHONE = 1 << 7;        // 128 (ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)

/**
 * JS bridge for the Android MeetingForegroundService.
 *
 * When a meeting is active, starting this service shows a Google Meet–style
 * ongoing call notification (with a live chronometer, Mute/Unmute button,
 * and Red "Leave" button) and keeps the app's WebSocket / audio connections
 * alive when minimized.
 */
const MeetingService = {
  /**
   * Check whether the native module is available on this platform.
   */
  isAvailable(): boolean {
    if (Platform.OS !== 'android') return false;
    return !!NativeModules.KonnMeetingService;
  },

  /**
   * Start the foreground service with an ongoing call notification.
   * Call this when entering a meeting.
   *
   * @param meetingTitle  - Notification title (defaults to 'Konn3ct Meeting')
   * @param serviceTypeFlags - Bitmask of FOREGROUND_SERVICE_TYPE flags (defaults to MEDIA_PLAYBACK)
   */
  start(meetingTitle?: string, serviceTypeFlags?: number): void {
    if (Platform.OS === 'android' && KonnMeetingService) {
      const flags = serviceTypeFlags ?? (FG_TYPE_MEDIA_PLAYBACK | FG_TYPE_MICROPHONE);
      KonnMeetingService.start(meetingTitle ?? 'Konn3ct Meeting', flags);
    } else if (Platform.OS === 'android') {
      console.warn('[MeetingService] KonnMeetingService native module not available');
    }
  },

  /**
   * Update the Mute / Unmute state displayed on the ongoing meeting notification.
   */
  updateMuteState(isMuted: boolean): void {
    if (Platform.OS === 'android' && KonnMeetingService?.updateMuteState) {
      KonnMeetingService.updateMuteState(isMuted);
    }
  },

  /**
   * Enforce the desired audio output route natively via Android AudioManager
   * (including MODE_IN_COMMUNICATION, setSpeakerphoneOn, and Android 12+ setCommunicationDevice).
   */
  enforceAudioRoute(mode: 'auto' | 'speaker' | 'earpiece' | 'bluetooth'): void {
    if (Platform.OS === 'android' && KonnMeetingService?.enforceAudioRoute) {
      KonnMeetingService.enforceAudioRoute(mode);
    }
  },

  /**
   * Stop the foreground service and immediately dismiss the notification.
   * Call this when leaving a meeting or when the meeting ends.
   */
  stop(): void {
    if (Platform.OS === 'android' && KonnMeetingService) {
      KonnMeetingService.stop();
    }
  },
};

export default MeetingService;
