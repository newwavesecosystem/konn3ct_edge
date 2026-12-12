import { Platform } from 'react-native';
if (Platform.OS !== 'web') {
  const { registerGlobals } = require('react-native-webrtc');
  // Polyfill WebRTC globals for mediasoup-client
  registerGlobals();
}

import React, { useEffect, useRef, useCallback, useState } from 'react';
import { View, Text, TextInput, ScrollView, Alert, Image, ActivityIndicator, Dimensions, StatusBar, Linking } from 'react-native';
import * as SplashScreen from 'expo-splash-screen';

// Cap extreme OS accessibility font scaling globally (e.g. Samsung 1.8x display/font zoom)
// while still respecting moderate larger text so buttons and tiles never clip off-screen.
try {
  const TextAny = Text as any;
  if (TextAny) {
    TextAny.defaultProps = { ...(TextAny.defaultProps || {}), maxFontSizeMultiplier: 1.2 };
  }
  const TextInputAny = TextInput as any;
  if (TextInputAny) {
    TextInputAny.defaultProps = { ...(TextInputAny.defaultProps || {}), maxFontSizeMultiplier: 1.2 };
  }
} catch {
  // Ignore in test environments
}

export const SPLASH_DELAY_MS = 5000;

// Keep the native splash screen visible while we transition to the 5-second branded splash screen
try {
  SplashScreen.preventAutoHideAsync().catch(() => {});
} catch {
  // Ignore in test environments where native SplashScreen is stubbed
}
import { SafeAreaProvider, initialWindowMetrics, type Metrics } from 'react-native-safe-area-context';
import { NavigationContainer, NavigationContainerRef } from '@react-navigation/native';
import { useAlertStore } from './src/store/useAlertStore';
import { CustomAlert } from './src/components/CustomAlert';
import FirebaseService from './src/services/FirebaseService';

/**
 * Parse a Konn3ct / Gov Conference meeting deep link URL into a target roomId (and optional sessionToken / signalUrl).
 * Supports:
 *   - https://meet.konn3ct.com/join/<roomId>
 *   - https://meet.konn3ct.net/join/<roomId>
 *   - https://meetingapp2.1gov.ng/join/<roomId>
 *   - https://meetingapp2.1gov.ng/meeting/<roomId>?t=<token>
 *   - konn3ct://join/<roomId>  &  govconference://join/<roomId>
 *   - Any host configured via EXPO_PUBLIC_EDGE_FRONTEND_URL / EXPO_DEEP_LINK_HOSTS
 */
export function parseMeetingDeepLink(rawUrl?: string | null): {
  roomId: string;
  meetingToken?: string;
  signalUrl?: string;
} | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  const configuredEdgeHost = (() => {
    try {
      const edgeUrl = process.env.EXPO_PUBLIC_EDGE_FRONTEND_URL?.trim();
      return edgeUrl ? new URL(edgeUrl).hostname.toLowerCase() : '';
    } catch {
      return '';
    }
  })();

  const extraHosts = (process.env.EXPO_DEEP_LINK_HOSTS || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);

  try {
    // Normalize custom schemes (konn3ct://, govconference://) to https:// for URL parsing
    let normalized = trimmed;
    let isGovScheme = false;
    if (/^govconference:\/\//i.test(normalized)) {
      isGovScheme = true;
      normalized = normalized.replace(
        /^govconference:\/\//i,
        `https://${configuredEdgeHost || 'meetingapp2.1gov.ng'}/`
      );
    } else if (/^konn3ct:\/\//i.test(normalized)) {
      normalized = normalized.replace(/^konn3ct:\/\//i, 'https://meet.konn3ct.com/');
    }

    const parsed = new URL(normalized);
    const host = (parsed.hostname || '').toLowerCase();
    const isStagingHost = host.endsWith('.konn3ct.net');
    const isGovHost = isGovScheme || host.endsWith('.1gov.ng');

    const isAllowedHost =
      host === 'meet.konn3ct.com' ||
      host === 'meet.konn3ct.net' ||
      host === 'meetingapp2.1gov.ng' ||
      (configuredEdgeHost !== '' && host === configuredEdgeHost) ||
      extraHosts.includes(host) ||
      host === 'join' ||
      host === 'meeting';
    if (!isAllowedHost) return null;

    const segments = parsed.pathname
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean);

    let roomId = '';
    if ((host === 'join' || host === 'meeting') && segments.length >= 1) {
      roomId = decodeURIComponent(segments[0]);
    } else if (segments.length >= 2 && (segments[0] === 'join' || segments[0] === 'meeting')) {
      roomId = decodeURIComponent(segments[1]);
    }

    if (!roomId) return null;

    const meetingToken =
      parsed.searchParams.get('t') ||
      parsed.searchParams.get('token') ||
      undefined;
    const explicitSignalUrl =
      parsed.searchParams.get('signalUrl') ||
      parsed.searchParams.get('signal_url') ||
      undefined;
    const govSignalHost = process.env.EXPO_PUBLIC_BACKEND_DOMAIN?.trim() || 'meetingapi.1gov.ng';
    const signalUrl =
      explicitSignalUrl ||
      (isStagingHost
        ? 'wss://meetingapi.konn3ct.net'
        : isGovHost
          ? `wss://${govSignalHost}`
          : undefined);

    return {
      roomId,
      ...(meetingToken ? { meetingToken } : {}),
      ...(signalUrl ? { signalUrl } : {}),
    };
  } catch {
    // Fallback regex parser if URL constructor fails on custom scheme
    const match = trimmed.match(
      /(?:meet\.konn3ct\.(?:com|net)\/|meetingapp2\.1gov\.ng\/|(?:konn3ct|govconference):\/\/)(?:join|meeting)\/([^?&/#]+)/i
    );
    if (!match || !match[1]) return null;
    const roomId = decodeURIComponent(match[1].trim());
    if (!roomId) return null;
    const tokenMatch = trimmed.match(/[?&](?:t|token)=([^&#]+)/i);
    const isStaging = /meet\.konn3ct\.net/i.test(trimmed);
    const isGov = /1gov\.ng|govconference:\/\//i.test(trimmed);
    const govSignalHost = process.env.EXPO_PUBLIC_BACKEND_DOMAIN?.trim() || 'meetingapi.1gov.ng';
    return {
      roomId,
      ...(tokenMatch?.[1] ? { meetingToken: decodeURIComponent(tokenMatch[1]) } : {}),
      ...(isStaging
        ? { signalUrl: 'wss://meetingapi.konn3ct.net' }
        : isGov
          ? { signalUrl: `wss://${govSignalHost}` }
          : {}),
    };
  }
}

const windowDims = Dimensions.get('window');
const SAFE_INITIAL_METRICS: Metrics = initialWindowMetrics ?? {
  frame: {
    x: 0,
    y: 0,
    width: windowDims.width || 360,
    height: windowDims.height || 800,
  },
  insets: {
    top: Platform.OS === 'android' ? (StatusBar.currentHeight ?? 24) : 44,
    left: 0,
    right: 0,
    bottom: 0,
  },
};

// Override React Native's default Alert.alert globally with modern custom modal dialogs
Alert.alert = (title, message, buttons) => {
  const formattedButtons = buttons?.map(btn => ({
    text: btn.text || 'OK',
    onPress: btn.onPress,
    style: btn.style,
  })) || [{ text: 'OK' }];

  useAlertStore.getState().showAlert(title || '', message || '', formattedButtons);
};
import { createNativeStackNavigator } from '@react-navigation/native-stack';

import MainTabNavigator from './src/navigation/MainTabNavigator';
import AuthStackNavigator from './src/navigation/AuthStackNavigator';
import MeetingScreen from './src/screens/MeetingScreen';
import LobbyScreen from './src/screens/LobbyScreen';
import { MeetingSummaryScreen } from './src/screens/MeetingSummaryScreen';
import StreamingScreen from './src/screens/StreamingScreen';
import RecordingsScreen from './src/screens/RecordingsScreen';
import EventsScreen from './src/screens/EventsScreen';
import AttendanceScreen from './src/screens/AttendanceScreen';
import PaymentsScreen from './src/screens/PaymentsScreen';
import DonationsScreen from './src/screens/DonationsScreen';
import RefereesScreen from './src/screens/RefereesScreen';
import PastMeetingsScreen from './src/screens/PastMeetingsScreen';
import NotificationsScreen from './src/screens/NotificationsScreen';
import HistoryScreen from './src/screens/HistoryScreen';
import SettingsScreen from './src/screens/SettingsScreen';
import { useAuthStore, registerForPushNotificationsAsync } from './src/store/useAuthStore';
import { APP_CONFIG, APP_LOGO, APP_SPLASH, IS_GOV_BRAND } from './src/config/appConfig';
import { useSettingsStore } from './src/store/useSettingsStore';
import { useLanguageStore } from './src/store/useLanguageStore';
import NotificationSoundService from './src/services/NotificationSoundService';

export type RootStackParamList = {
  MainTabs: undefined;
  Lobby: { roomId: string; meetingToken?: string; signalUrl?: string; micOn?: boolean; cameraOn?: boolean };
  Meeting: { roomId: string; meetingToken?: string; signalUrl?: string; micOn?: boolean; cameraOn?: boolean };
  MeetingSummary: { roomId: string; insight?: any };
  Streaming: undefined;
  Recordings: undefined;
  Events: undefined;
  Attendance: undefined;
  Payments: undefined;
  Donations: undefined;
  Referees: undefined;
  PastMeetings: undefined;
  Notifications: undefined;
  History: undefined;
  Settings: undefined;
};

const Stack = createNativeStackNavigator<RootStackParamList>();

class ErrorBoundary extends React.Component<{ children?: React.ReactNode }> {
  state = { hasError: false, error: null };
  static getDerivedStateFromError(error: any) { return { hasError: true, error }; }
  componentDidCatch(error: any, errorInfo: any) {
    console.error("FATAL ERROR:", error, errorInfo);
    FirebaseService.recordError(error, 'ErrorBoundary');
  }
  render() {
    if (this.state.hasError) {
      return (
        <View style={{ flex: 1, backgroundColor: 'red', padding: 40, justifyContent: 'center' }}>
          <Text style={{ color: 'white', fontSize: 24, fontWeight: 'bold' }}>APP CRASHED!</Text>
          <ScrollView><Text style={{ color: 'white', marginTop: 20 }}>{String(this.state.error)}</Text></ScrollView>
        </View>
      );
    }
    return this.props.children as React.ReactNode;
  }
}

export default function App() {
  const token       = useAuthStore((state) => state.token);
  const isHydrated  = useAuthStore((state) => state.isHydrated);
  const hydrate     = useAuthStore((state) => state.hydrate);
  const [isSplashDelayComplete, setIsSplashDelayComplete] = useState(false);
  const navigationRef = useRef<NavigationContainerRef<RootStackParamList>>(null);
  const routeNameRef  = useRef<string | undefined>(undefined);
  const pendingDeepLinkRef = useRef<string | null>(null);
  const lastHandledDeepLinkRef = useRef<{ url: string; at: number } | null>(null);
  const isNavigationReadyRef = useRef(false);

  const handleIncomingDeepLinkUrl = useCallback((rawUrl?: string | null) => {
    const parsed = parseMeetingDeepLink(rawUrl);
    if (!parsed) return;

    if (!useAuthStore.getState().isHydrated || !isNavigationReadyRef.current || !navigationRef.current) {
      pendingDeepLinkRef.current = rawUrl || null;
      return;
    }

    // Deduplicate identical deep-link URLs delivered back-to-back by getInitialURL() + Linking 'url'
    const normalizedUrl = (rawUrl || '').trim();
    const now = Date.now();
    if (
      lastHandledDeepLinkRef.current &&
      lastHandledDeepLinkRef.current.url === normalizedUrl &&
      now - lastHandledDeepLinkRef.current.at < 5000
    ) {
      return;
    }

    // Never re-navigate into Lobby/GuestJoin if the user is ALREADY in Lobby or Meeting for this exact room
    // (otherwise popping/replacing Meeting triggers MeetingScreen's beforeRemove "Leave meeting?" dialog)
    const currentRoute = navigationRef.current.getCurrentRoute?.() as
      | { name?: string; params?: { roomId?: string } }
      | undefined;
    const currentRoomId = (currentRoute?.params?.roomId || '').trim().toLowerCase();
    const incomingRoomId = parsed.roomId.trim().toLowerCase();
    if (
      currentRoute?.name &&
      ['Meeting', 'GuestMeeting', 'Lobby', 'GuestLobby'].includes(currentRoute.name) &&
      currentRoomId === incomingRoomId
    ) {
      pendingDeepLinkRef.current = null;
      lastHandledDeepLinkRef.current = { url: normalizedUrl, at: now };
      return;
    }

    lastHandledDeepLinkRef.current = { url: normalizedUrl, at: now };
    pendingDeepLinkRef.current = null;
    const hasAuthToken = Boolean(useAuthStore.getState().token);

    if (hasAuthToken) {
      // Authenticated user: navigate directly into Lobby -> Meeting
      (navigationRef.current as any).navigate('Lobby', {
        roomId: parsed.roomId,
        ...(parsed.meetingToken ? { meetingToken: parsed.meetingToken } : {}),
        ...(parsed.signalUrl ? { signalUrl: parsed.signalUrl } : {}),
        micOn: true,
        cameraOn: true,
      });
    } else if (parsed.meetingToken) {
      // Guest with pre-signed sessionToken in URL (?t=...): navigate directly to GuestLobby
      (navigationRef.current as any).navigate('GuestLobby', {
        roomId: parsed.roomId,
        meetingToken: parsed.meetingToken,
        ...(parsed.signalUrl ? { signalUrl: parsed.signalUrl } : {}),
        micOn: false,
        cameraOn: false,
      });
    } else {
      // Guest clicking https://meet.konn3ct.com/join/<roomId>: open GuestJoin with roomId pre-filled
      (navigationRef.current as any).navigate('GuestJoin', {
        roomId: parsed.roomId,
        ...(parsed.signalUrl ? { signalUrl: parsed.signalUrl } : {}),
      });
    }
  }, []);

  useEffect(() => {
    // 1. Handle cold-start initial deep link URL
    Linking.getInitialURL()
      .then((initialUrl) => {
        if (initialUrl) {
          handleIncomingDeepLinkUrl(initialUrl);
        }
      })
      .catch(() => {});

    // 2. Listen for warm/foreground deep link URL events
    const sub = Linking.addEventListener('url', (event) => {
      if (event?.url) {
        handleIncomingDeepLinkUrl(event.url);
      }
    });

    return () => {
      sub.remove();
    };
  }, [handleIncomingDeepLinkUrl]);

  useEffect(() => {
    if (isHydrated && isNavigationReadyRef.current && pendingDeepLinkRef.current) {
      handleIncomingDeepLinkUrl(pendingDeepLinkRef.current);
    }
  }, [isHydrated, token, handleIncomingDeepLinkUrl]);

  useEffect(() => {
    FirebaseService.initialize();

    try {
      // Stop expo-notifications from auto-posting device push tokens to exp.host on every JS reload
      const autoReg = require('expo-notifications/build/DevicePushTokenAutoRegistration.fx');
      autoReg?.setAutoServerRegistrationEnabledAsync?.(false)?.catch?.(() => {});
      const Notifications = require('expo-notifications');
      Notifications.setNotificationHandler({
        handleNotification: async () => ({
          shouldShowAlert: true,
          shouldShowBanner: true,
          shouldShowList: true,
          shouldPlaySound: true,
          shouldSetBadge: false,
        }),
      });
    } catch {
      // Ignore if expo-notifications native module is unavailable
    }

    // Hold the splash screen for 5 seconds (SPLASH_DELAY_MS) before entering the app
    const splashDelayTimer = setTimeout(() => {
      setIsSplashDelayComplete(true);
      SplashScreen.hideAsync().catch(() => {});
    }, SPLASH_DELAY_MS);

    // Safety fallback so a hanging native module during JS reload can never leave the screen blank
    const fallbackTimer = setTimeout(() => {
      if (!useAuthStore.getState().isHydrated) {
        useAuthStore.setState({ isHydrated: true });
      }
    }, 1500);

    // Restore saved session from SecureStore, then hide the native splash screen so the full-screen branded splash shows for the full 5s
    Promise.allSettled([
      hydrate(),
      useSettingsStore.getState().hydrate(),
      useLanguageStore.getState().hydrate(),
      NotificationSoundService.initialize(),
    ]).finally(() => {
      clearTimeout(fallbackTimer);
      if (!useAuthStore.getState().isHydrated) {
        useAuthStore.setState({ isHydrated: true });
      }
      SplashScreen.hideAsync().catch(() => {});
    });

    return () => {
      clearTimeout(fallbackTimer);
      clearTimeout(splashDelayTimer);
    };
  }, []);

  useEffect(() => {
    if (!token) return;
    registerForPushNotificationsAsync();

    // Sync offline 30m & 5m local reminders on login/startup
    const { fetchUpcomingMeetings } = require('./src/api/dashboard');
    const { syncMeetingReminders } = require('./src/services/MeetingReminderService');
    fetchUpcomingMeetings()
      .then((list: any[]) => syncMeetingReminders(list))
      .catch(() => {});

    if (Platform.OS === 'web') return;
    let receivedSub: any;
    let responseSub: any;
    try {
      const Notifications = require('expo-notifications');
      receivedSub = Notifications.addNotificationReceivedListener((notification: any) => {
        const data = notification?.request?.content?.data;
        if (data?.type === 'meeting_invite') {
          fetchUpcomingMeetings()
            .then((list: any[]) => syncMeetingReminders(list))
            .catch(() => {});
        }
      });

      responseSub = Notifications.addNotificationResponseReceivedListener((response: any) => {
        const actionId = response?.actionIdentifier;
        const notificationId = response?.notification?.request?.identifier;
        const data = response?.notification?.request?.content?.data;

        if (actionId === 'DISMISS_REMINDER') {
          if (notificationId) {
            Notifications.dismissNotificationAsync?.(notificationId)?.catch?.(() => {});
          }
          return;
        }

        if (actionId === 'SNOOZE_5M') {
          const { snoozeMeetingReminder } = require('./src/services/MeetingReminderService');
          void snoozeMeetingReminder(data || {});
          if (notificationId) {
            Notifications.dismissNotificationAsync?.(notificationId)?.catch?.(() => {});
          }
          return;
        }

        const targetRoomId = typeof data?.roomId === 'string' ? data.roomId.trim() : '';
        if (
          targetRoomId &&
          (data?.type === 'meeting_invite' || data?.type === 'meeting_reminder') &&
          isNavigationReadyRef.current &&
          navigationRef.current
        ) {
          navigationRef.current.navigate('Lobby', { roomId: targetRoomId });
        }
      });
    } catch {
      // Ignore in test environments where expo-notifications is stubbed
    }

    return () => {
      receivedSub?.remove?.();
      responseSub?.remove?.();
    };
  }, [token]);

  return (
    <ErrorBoundary>
      <SafeAreaProvider initialMetrics={SAFE_INITIAL_METRICS}>
        {!isHydrated || !isSplashDelayComplete ? (
          <View
            style={{
              flex: 1,
              backgroundColor: '#ffffff',
              justifyContent: 'center',
              alignItems: 'center',
            }}
            testID="mobile-splash-screen"
          >
            <StatusBar translucent backgroundColor="transparent" barStyle="dark-content" />
            {IS_GOV_BRAND ? (
              <Image
                source={APP_LOGO}
                style={{ width: 180, height: 180 }}
                resizeMode="contain"
                testID="mobile-splash-image"
              />
            ) : (
              <Image
                source={APP_SPLASH}
                style={{ width: '100%', height: '100%' }}
                resizeMode="cover"
                testID="mobile-splash-image"
              />
            )}
          </View>
        ) : (
        <NavigationContainer
          ref={navigationRef}
          onReady={() => {
            isNavigationReadyRef.current = true;
            const currentRouteName = navigationRef.current?.getCurrentRoute()?.name;
            routeNameRef.current = currentRouteName;
            if (currentRouteName) {
              FirebaseService.logScreenView(currentRouteName);
            }
            if (pendingDeepLinkRef.current) {
              handleIncomingDeepLinkUrl(pendingDeepLinkRef.current);
            }
          }}
          onStateChange={() => {
            const previousRouteName = routeNameRef.current;
            const currentRouteName = navigationRef.current?.getCurrentRoute()?.name;
            if (currentRouteName && previousRouteName !== currentRouteName) {
              FirebaseService.logScreenView(currentRouteName);
            }
            routeNameRef.current = currentRouteName;
          }}
        >
          {token ? (
            <Stack.Navigator initialRouteName="MainTabs">
              <Stack.Screen 
                name="MainTabs" 
                component={MainTabNavigator} 
                options={{ headerShown: false }} 
              />
              <Stack.Screen
                name="Lobby"
                component={LobbyScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen 
                name="Meeting" 
                component={MeetingScreen} 
                options={{
                  title: 'Meeting Room',
                  headerShown: false,
                  gestureEnabled: false,
                  fullScreenGestureEnabled: false,
                }} 
              />
              {APP_CONFIG.SHOW_AI_INTELLIGENCE && (
                <Stack.Screen 
                  name="MeetingSummary" 
                  component={MeetingSummaryScreen} 
                  options={{ title: 'AI Intelligence', headerShown: true, headerStyle: { backgroundColor: '#1e293b' }, headerTintColor: 'white' }} 
                />
              )}
              <Stack.Screen 
                name="Streaming" 
                component={StreamingScreen} 
                options={{ headerShown: false }} 
              />
              <Stack.Screen 
                name="Recordings" 
                component={RecordingsScreen} 
                options={{ headerShown: false }} 
              />
              <Stack.Screen 
                name="Events" 
                component={EventsScreen} 
                options={{ headerShown: false }} 
              />
              <Stack.Screen 
                name="Attendance" 
                component={AttendanceScreen} 
                options={{ headerShown: false }} 
              />
              <Stack.Screen 
                name="Payments" 
                component={PaymentsScreen} 
                options={{ headerShown: false }} 
              />
              {APP_CONFIG.SHOW_DONATIONS && !APP_CONFIG.GOV_LOGIN && (
                <Stack.Screen 
                  name="Donations" 
                  component={DonationsScreen} 
                  options={{ headerShown: false }} 
                />
              )}
              <Stack.Screen 
                name="Referees" 
                component={RefereesScreen} 
                options={{ headerShown: false }} 
              />
              <Stack.Screen 
                name="PastMeetings" 
                component={PastMeetingsScreen} 
                options={{ headerShown: false }} 
              />
              <Stack.Screen 
                name="Notifications" 
                component={NotificationsScreen} 
                options={{ headerShown: false }} 
              />
              <Stack.Screen 
                name="History" 
                component={HistoryScreen} 
                options={{ headerShown: false }} 
              />
              <Stack.Screen 
                name="Settings" 
                component={SettingsScreen} 
                options={{ headerShown: false }} 
              />
            </Stack.Navigator>
          ) : (
            <AuthStackNavigator />
          )}
        </NavigationContainer>
        )}
        <CustomAlert />
      </SafeAreaProvider>
    </ErrorBoundary>
  );
}
