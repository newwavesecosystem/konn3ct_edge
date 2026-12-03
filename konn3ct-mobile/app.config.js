// Gov Conference — dedicated branch (gov1_mobile)
const APP_NAME = 'Konn3ct';

module.exports = {
  expo: {
    name: APP_NAME,
    slug: 'konn3ct',
    scheme: 'konn3ct',
    version: '2.0.3',
    orientation: 'portrait',
    icon: './assets/konn3ct-icon.png',
    userInterfaceStyle: 'light',
    splash: {
      image: './assets/konn3ct-splash.jpeg',
      resizeMode: 'cover',
      backgroundColor: '#ffffff',
    },
    ios: {
      icon: './assets/konn3ct-icon.png',
      supportsTablet: true,
      bundleIdentifier: 'com.konn3ct',
      buildNumber: '3',
      googleServicesFile: './GoogleService-Info.plist', // <--- Add this line
      associatedDomains: [
        'applinks:meet.konn3ct.com',
        'applinks:meet.konn3ct.net',
      ],
      infoPlist: {
        ITSAppUsesNonExemptEncryption: false,
        NSCameraUsageDescription: `Allow ${APP_NAME} to access your camera for video meetings.`,
        NSMicrophoneUsageDescription: `Allow ${APP_NAME} to access your microphone for video meetings.`,
        NSPhotoLibraryUsageDescription: `Allow ${APP_NAME} to access your photo library to upload event images.`,
      },
    },
    android: {
      package: 'com.konn3ct',
      versionCode: 23,
      googleServicesFile: './google-services.json',
      adaptiveIcon: {
        backgroundColor: '#ffffff',
        foregroundImage: './assets/konn3ct-icon.png',
      },
      permissions: [
        'CAMERA',
        'RECORD_AUDIO',
        'MODIFY_AUDIO_SETTINGS',
        'VIBRATE',
        'RECEIVE_BOOT_COMPLETED',
        'POST_NOTIFICATIONS',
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
          data: [
            { scheme: 'https', host: 'meet.konn3ct.com', pathPrefix: '/join' },
            { scheme: 'https', host: 'meet.konn3ct.com', pathPrefix: '/meeting' },
            { scheme: 'https', host: 'meet.konn3ct.net', pathPrefix: '/join' },
            { scheme: 'https', host: 'meet.konn3ct.net', pathPrefix: '/meeting' },
          ],
          category: ['BROWSABLE', 'DEFAULT'],
        },
      ],
      predictiveBackGestureEnabled: false,
    },
    web: {
      favicon: './assets/konn3ct-icon.png',
    },
    plugins: [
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
      './plugins/withScreenShare',
      './plugins/withMeetingService',
      './plugins/withNotificationSound',
      './plugins/withFirebase',
      'expo-audio',
      [
        'expo-splash-screen',
        {
          image: './assets/konn3ct-splash.png',
          backgroundColor: '#ffffff',
          imageWidth: 260,
        },
      ],
    ],
    extra: {
          "eas": {
            "projectId": "9a37c584-561d-4e54-a152-6b8a32218f2b",
            "build": {
              "experimental": {
                "ios": {
                  "appExtensions": [
                    {
                      "targetName": "BroadcastExtension",
                      "bundleIdentifier": "com.konn3ct.BroadcastExtension",
                      "entitlements": {
                        "com.apple.security.application-groups": [
                          "group.com.konn3ct"
                        ]
                      }
                    }
                  ]
                }
              }
            }
          }
        }
  },
};
