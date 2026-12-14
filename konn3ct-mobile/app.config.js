// Environment-driven Expo configuration shared across branches (main & gov1_mobile)
// All branch/brand-specific values come from environment variables (.env / eas.json)
// so merging between branches never creates config conflicts.

const APP_NAME = process.env.EXPO_PUBLIC_APP_NAME || 'Konn3ct';
const APP_SLUG = process.env.EXPO_APP_SLUG || 'konn3ct';
const APP_SCHEME = process.env.EXPO_APP_SCHEME || 'konn3ct';
const APP_VERSION = process.env.EXPO_APP_VERSION || '2.0.5';
const APP_ICON = process.env.EXPO_APP_ICON || './assets/konn3ct-icon.png';
const ANDROID_ADAPTIVE_ICON = process.env.EXPO_ANDROID_ADAPTIVE_ICON || APP_ICON;
const SPLASH_IMAGE = process.env.EXPO_SPLASH_IMAGE || './assets/konn3ct-splash.jpeg';
const SPLASH_PLUGIN_IMAGE = process.env.EXPO_SPLASH_PLUGIN_IMAGE || './assets/konn3ct-icon.png';
const SPLASH_BG_COLOR = process.env.EXPO_SPLASH_BG_COLOR || '#ffffff';

const IOS_BUNDLE_ID = process.env.EXPO_IOS_BUNDLE_ID || 'com.konn3ct';
const IOS_BUILD_NUMBER = String(process.env.EXPO_IOS_BUILD_NUMBER || '8');
const ANDROID_PACKAGE = process.env.EXPO_ANDROID_PACKAGE || 'com.konn3ct';
const ANDROID_VERSION_CODE = Number.parseInt(process.env.EXPO_ANDROID_VERSION_CODE || '25', 10) || 25;
const GOOGLE_SERVICES_FILE = process.env.EXPO_GOOGLE_SERVICES_FILE || './google-services.json';
const EAS_PROJECT_ID = process.env.EXPO_EAS_PROJECT_ID || '9a37c584-561d-4e54-a152-6b8a32218f2b';

const DEEP_LINK_HOSTS = (process.env.EXPO_DEEP_LINK_HOSTS || 'meet.konn3ct.com,meet.konn3ct.net')
  .split(',')
  .map((h) => h.trim())
  .filter(Boolean);

const IOS_ASSOCIATED_DOMAINS = DEEP_LINK_HOSTS.map((host) => `applinks:${host}`);
const ANDROID_INTENT_FILTER_DATA = DEEP_LINK_HOSTS.flatMap((host) => [
  { scheme: 'https', host, pathPrefix: '/join' },
  { scheme: 'https', host, pathPrefix: '/meeting' },
]);

module.exports = {
  expo: {
    name: APP_NAME,
    slug: APP_SLUG,
    scheme: APP_SCHEME,
    version: APP_VERSION,
    orientation: 'portrait',
    icon: APP_ICON,
    userInterfaceStyle: 'light',
    splash: {
      image: SPLASH_IMAGE,
      resizeMode: 'cover',
      backgroundColor: SPLASH_BG_COLOR,
    },
    ios: {
      icon: APP_ICON,
      supportsTablet: true,
      bundleIdentifier: IOS_BUNDLE_ID,
      appleTeamId: 'Y7QBSMGG9Z',
      buildNumber: IOS_BUILD_NUMBER,
      associatedDomains: IOS_ASSOCIATED_DOMAINS,
      infoPlist: {
        UIApplicationSceneManifest: {
                UIApplicationSupportsMultipleScenes: false,
                UISceneConfigurations: {
                  UIWindowSceneSessionRoleApplication: [
                    {
                      UISceneConfigurationName: 'Default Configuration',
                      UISceneDelegateClassName: '$(PRODUCT_MODULE_NAME).SceneDelegate',
                    },
                  ],
                },
              },
        ITSAppUsesNonExemptEncryption: false,
        UIBackgroundModes: ['audio'],
        NSCameraUsageDescription: `Allow ${APP_NAME} to access your camera for video meetings.`,
        NSMicrophoneUsageDescription: `Allow ${APP_NAME} to access your microphone for video meetings.`,
        NSPhotoLibraryUsageDescription: `Allow ${APP_NAME} to access your photo library to upload event images.`,
      },
    },
    android: {
      package: ANDROID_PACKAGE,
      versionCode: ANDROID_VERSION_CODE,
      googleServicesFile: GOOGLE_SERVICES_FILE,
      adaptiveIcon: {
        backgroundColor: SPLASH_BG_COLOR,
        foregroundImage: ANDROID_ADAPTIVE_ICON,
      },
      permissions: [
        'CAMERA',
        'RECORD_AUDIO',
        'MODIFY_AUDIO_SETTINGS',
        'BLUETOOTH_CONNECT',
        'VIBRATE',
        'RECEIVE_BOOT_COMPLETED',
        'POST_NOTIFICATIONS',
        'SCHEDULE_EXACT_ALARM',
        'READ_EXTERNAL_STORAGE',
        'WRITE_EXTERNAL_STORAGE',
        'FOREGROUND_SERVICE',
        'FOREGROUND_SERVICE_MEDIA_PROJECTION',
        'FOREGROUND_SERVICE_MICROPHONE',
      ],
      intentFilters: [
        {
          action: 'VIEW',
          autoVerify: true,
          data: ANDROID_INTENT_FILTER_DATA,
          category: ['BROWSABLE', 'DEFAULT'],
        },
      ],
      predictiveBackGestureEnabled: false,
    },
    web: {
      favicon: APP_ICON,
    },
    plugins: [
      ...(() => {
        try {
          require.resolve('expo-build-properties');
          return [
            [
              'expo-build-properties',
              {
                ios: {
                  deploymentTarget: '16.4',
                },
              },
            ],
          ];
        } catch (_) {
          return [];
        }
      })(),
      [
        '@config-plugins/react-native-webrtc',
        {
          cameraPermission: `Allow ${APP_NAME} to access your camera for video meetings.`,
          microphonePermission: `Allow ${APP_NAME} to access your microphone for video meetings.`,
        },
      ],
      'expo-secure-store',
      [
        'expo-local-authentication',
        {
          faceIDPermission: `Allow ${APP_NAME} to use Face ID for secure login.`,
        },
      ],
      'expo-notifications',
      [
        'expo-image-picker',
        {
          photosPermission: `Allow ${APP_NAME} to access your photos to upload event images.`,
        },
      ],
      './plugins/withPiP',
      './plugins/withDeepLinks',
      './plugins/withIosSceneDelegate',
      './plugins/withScreenShare',
      './plugins/withIosAudioSession',
      './plugins/withPodfileFix',
      './plugins/withMeetingService',
      './plugins/withNotificationSound',
      './plugins/withFirebase',
      'expo-audio',
      [
        'expo-splash-screen',
        {
          image: SPLASH_PLUGIN_IMAGE,
          backgroundColor: SPLASH_BG_COLOR,
          imageWidth: 260,
        },
      ],
    ],
    extra: {
      eas: {
        projectId: EAS_PROJECT_ID,
        build: {
          experimental: {
            ios: {
              appExtensions: [
                {
                  targetName: 'BroadcastExtension',
                  bundleIdentifier: `${IOS_BUNDLE_ID}.BroadcastExtension`,
                  entitlements: {
                    'com.apple.security.application-groups': [
                      `group.${IOS_BUNDLE_ID}`,
                    ],
                  },
                },
              ],
            },
          },
        },
      },
    },
  },
};
