import { NativeModules, Platform } from 'react-native';

const { NativeNotificationSound } = NativeModules;
let lastPlayTime = 0;
let lastHandRaisePlayTime = 0;
let fallbackPlayer: any = null;

function playFallbackAudio() {
  try {
    const expoAudio = require('expo-audio');
    if (expoAudio && typeof expoAudio.createAudioPlayer === 'function') {
      if (!fallbackPlayer) {
        fallbackPlayer = expoAudio.createAudioPlayer(require('../../assets/sounds/notification.mp3'));
      }
      fallbackPlayer.seekTo?.(0);
      fallbackPlayer.play?.();
    }
  } catch (_) {}
}

const NotificationSoundService = {
  async initialize(): Promise<void> {
    console.log('[NotificationSoundService] Initialized native sound module');
  },

  async playNotificationSound(): Promise<void> {
    const now = Date.now();
    if (now - lastPlayTime < 300) {
      return; // Debounce 300ms
    }
    lastPlayTime = now;

    if (Platform.OS === 'android' && NativeNotificationSound?.playNotificationSound) {
      try {
        NativeNotificationSound.playNotificationSound();
        return;
      } catch (e) {
        console.warn('[NotificationSoundService] Native sound playback failed:', e);
      }
    }
    playFallbackAudio();
  },

  async playHandRaiseSound(): Promise<void> {
    const now = Date.now();
    if (now - lastHandRaisePlayTime < 1500) {
      return; // Debounce rapid hand-raise toggles
    }
    lastHandRaisePlayTime = now;

    if (Platform.OS === 'android' && NativeNotificationSound) {
      try {
        if (typeof NativeNotificationSound.playHandRaiseSound === 'function') {
          NativeNotificationSound.playHandRaiseSound();
          return;
        }
        if (typeof NativeNotificationSound.playNotificationSound === 'function') {
          NativeNotificationSound.playNotificationSound();
          return;
        }
      } catch (e) {
        console.warn('[NotificationSoundService] Hand-raise sound playback failed:', e);
      }
    }
    playFallbackAudio();
  },

  async cleanup(): Promise<void> {
    if (fallbackPlayer) {
      try {
        fallbackPlayer.remove?.();
      } catch (_) {}
      fallbackPlayer = null;
    }
  },
};

export default NotificationSoundService;
