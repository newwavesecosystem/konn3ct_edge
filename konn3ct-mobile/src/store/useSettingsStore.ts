/**
 * useSettingsStore.ts
 *
 * Persisted user preferences for meeting behaviour.
 * Backed by AsyncStorage so values survive app restarts.
 */

import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';

const STORAGE_KEY = '@konn3ct_settings';

export type AudioOutputMode = 'auto' | 'speaker' | 'earpiece' | 'bluetooth';
export type VideoQualityMode = 'auto' | 'hd' | 'sd';

interface SettingsState {
  /** Play a short chime when a new chat message is received. Default: true */
  chatNotificationSound: boolean;
  /** Show an in-app toast/banner for incoming chat messages. Default: true */
  chatToastEnabled: boolean;
  /** Preferred audio output routing during meetings. Default: 'auto' (headset/Bluetooth if connected, otherwise loudspeaker) */
  audioOutputMode: AudioOutputMode;
  /** Preferred outgoing/incoming video quality mode. Default: 'auto' */
  videoQualityMode: VideoQualityMode;
  /** Whether settings have been loaded from disk */
  isHydrated: boolean;

  setChatNotificationSound: (enabled: boolean) => void;
  setChatToastEnabled: (enabled: boolean) => void;
  setAudioOutputMode: (mode: AudioOutputMode) => void;
  setVideoQualityMode: (mode: VideoQualityMode) => void;
  /** Load settings from AsyncStorage — call once at app start */
  hydrate: () => Promise<void>;
}

const withTimeout = <T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(fallback);
      });
  });

export const useSettingsStore = create<SettingsState>((set, get) => ({
  chatNotificationSound: true,
  chatToastEnabled: true,
  audioOutputMode: 'auto',
  videoQualityMode: 'auto',
  isHydrated: false,

  setChatNotificationSound: (enabled: boolean) => {
    set({ chatNotificationSound: enabled });
    _persist(get());
  },

  setChatToastEnabled: (enabled: boolean) => {
    set({ chatToastEnabled: enabled });
    _persist(get());
  },

  setAudioOutputMode: (mode: AudioOutputMode) => {
    set({ audioOutputMode: mode });
    _persist(get());
  },

  setVideoQualityMode: (mode: VideoQualityMode) => {
    set({ videoQualityMode: mode });
    _persist(get());
  },

  hydrate: async () => {
    try {
      const raw = await withTimeout(AsyncStorage.getItem(STORAGE_KEY), 2000, null);
      if (raw) {
        const parsed = JSON.parse(raw);
        set({
          chatNotificationSound: parsed.chatNotificationSound ?? true,
          chatToastEnabled: parsed.chatToastEnabled ?? true,
          audioOutputMode: parsed.audioOutputMode ?? 'speaker',
          videoQualityMode: parsed.videoQualityMode ?? 'auto',
          isHydrated: true,
        });
      } else {
        set({ isHydrated: true });
      }
    } catch (e) {
      console.warn('[SettingsStore] Failed to hydrate settings:', e);
      set({ isHydrated: true });
    }
  },
}));

/** Persist only the user-facing preferences (not isHydrated) */
function _persist(state: SettingsState) {
  const data = {
    chatNotificationSound: state.chatNotificationSound,
    chatToastEnabled: state.chatToastEnabled,
    audioOutputMode: state.audioOutputMode,
    videoQualityMode: state.videoQualityMode,
  };
  AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(data)).catch((e) =>
    console.warn('[SettingsStore] Failed to persist settings:', e)
  );
}
