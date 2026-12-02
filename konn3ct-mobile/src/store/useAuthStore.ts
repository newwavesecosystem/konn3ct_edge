import { create } from 'zustand';
import * as Device from 'expo-device';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import * as SecureStore from './secureStore';
import FirebaseService from '../services/FirebaseService';

export interface User {
  id: string;
  email: string;
  name: string;
  plan?: number | string;
  subscription?: string | null;
  user_plan?: {
    id?: number;
    name?: string;
    [key: string]: any;
  } | null;
}

interface AuthState {
  user: User | null;
  token: string | null;
  isLoading: boolean;
  /** True once the startup SecureStore check has completed. */
  isHydrated: boolean;
  login: (user: User, token: string) => void;
  updateUser: (partial: Partial<User>) => void;
  logout: () => void;
  /** Read persisted credentials from SecureStore and restore session. */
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

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  token: null,
  isLoading: false,
  isHydrated: false,
  login: (user, token) => {
    FirebaseService.setUser(user);
    FirebaseService.logEvent('login', { method: 'credentials' });
    set({ user, token });
  },
  updateUser: (partial) => {
    set((state) => {
      if (!state.user) return state;
      const updatedUser: User = { ...state.user, ...partial };
      const serialized = JSON.stringify(updatedUser);
      SecureStore.setItemAsync('konn3ct_user', serialized).catch(() => {});
      SecureStore.setItemAsync('konn3ct_biometric_user', serialized).catch(() => {});
      return { user: updatedUser };
    });
  },
  logout: () => {
    // Best-effort unregister push token & clear scheduled offline meeting reminders
    try {
      const { apiClient } = require('../api/client');
      apiClient.delete('/auth/push-token').catch(() => {});
    } catch {}
    try {
      const { cancelAllMeetingReminders } = require('../services/MeetingReminderService');
      void cancelAllMeetingReminders();
    } catch {}
    // Clear persisted credentials on explicit logout
    SecureStore.deleteItemAsync('konn3ct_token').catch(() => {});
    SecureStore.deleteItemAsync('konn3ct_user').catch(() => {});
    FirebaseService.logEvent('logout');
    FirebaseService.setUser(null);
    set({ user: null, token: null });
  },
  hydrate: async () => {
    try {
      const savedToken = await withTimeout(SecureStore.getItemAsync('konn3ct_token'), 2000, null);
      const savedUserStr = await withTimeout(SecureStore.getItemAsync('konn3ct_user'), 2000, null);
      if (savedToken && savedUserStr) {
        const parsed = JSON.parse(savedUserStr);
        const safeUser: User = {
          id: String(parsed?.id || 'unknown-id'),
          email: parsed?.email || '',
          name: parsed?.name || parsed?.email || 'User',
          plan: parsed?.plan,
          subscription: parsed?.subscription ?? null,
          user_plan: parsed?.user_plan ?? null,
        };
        FirebaseService.setUser(safeUser);
        set({ user: safeUser, token: savedToken });
      }
    } catch (e) {
      console.warn('[useAuthStore] hydrate failed:', e);
    } finally {
      set({ isHydrated: true });
    }
  },
}));

export async function registerForPushNotificationsAsync() {
  let token: string | undefined;
  const Notifications = require('expo-notifications');
  try {
    const autoReg = require('expo-notifications/build/DevicePushTokenAutoRegistration.fx');
    await autoReg?.setAutoServerRegistrationEnabledAsync?.(false);
  } catch {
    // Ignore if unavailable
  }

  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', {
      name: 'default',
      importance: Notifications.AndroidImportance.MAX,
      vibrationPattern: [0, 250, 250, 250],
      lightColor: '#FF231F7C',
    });
  }

  if (Device.isDevice) {
    const { status: existingStatus } = await Notifications.getPermissionsAsync();
    let finalStatus = existingStatus;
    if (existingStatus !== 'granted') {
      const { status } = await Notifications.requestPermissionsAsync();
      finalStatus = status;
    }
    if (finalStatus !== 'granted') {
      console.log('Failed to get push token for push notification!');
      return;
    }
    
    const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
    if (!projectId) {
      console.log('Project ID not found');
    }
    
    try {
      let fcmToken: string | undefined;
      try {
        const nativeFcm = await FirebaseService.getFcmToken();
        if (nativeFcm) {
          fcmToken = nativeFcm;
        } else {
          const devicePushToken = await Notifications.getDevicePushTokenAsync();
          if (devicePushToken?.data) {
            fcmToken = String(devicePushToken.data);
          }
        }
        if (fcmToken) {
          console.log('[Push] Firebase/Device Push Token:', fcmToken);
        }
      } catch (fcmErr) {
        console.warn('[Push] Could not retrieve native FCM device token:', fcmErr);
      }

      if (!fcmToken && projectId) {
        try {
          token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
          // Ensure expo-notifications does not persist background auto-registration to exp.host
          const autoReg = require('expo-notifications/build/DevicePushTokenAutoRegistration.fx');
          await autoReg?.setAutoServerRegistrationEnabledAsync?.(false)?.catch?.(() => {});
          console.log('[Push] Expo Push Token:', token);
        } catch (expoTokenErr) {
          console.warn('[Push] Could not retrieve Expo push token:', expoTokenErr);
        }
      } else if (fcmToken) {
        token = fcmToken;
      }

      if (token || fcmToken) {
        // Lazy require apiClient to avoid circular dependency with src/api/client.ts
        const { apiClient } = require('../api/client');
        try {
          await apiClient.post('/auth/push-token', {
            expoPushToken: token || fcmToken,
            fcmToken,
            platform: Platform.OS,
          });
          FirebaseService.logEvent('push_token_registered', {
            has_expo_token: !!token,
            has_fcm_token: !!fcmToken,
          });
          console.log('[Push] Push token sent to backend successfully');
        } catch (pushErr: any) {
          const status = pushErr?.response?.status;
          if (status !== 404) {
            console.warn('[Push] Could not register push token with backend:', pushErr?.message || pushErr);
          }
        }
      }
    } catch (e) {
      console.log('Error getting push token', e);
      FirebaseService.recordError(e, 'registerForPushNotificationsAsync');
    }
  } else {
    console.log('Must use physical device for Push Notifications');
  }

  return token;
}
