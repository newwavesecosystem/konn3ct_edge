/**
 * Expo Config Plugin: withScreenShare
 *
 * Adds the required Android permissions, foreground service declaration,
 * and MainApplication initialization (`WebRTCModuleOptions.getInstance().enableMediaProjectionService = true`)
 * for screen sharing via react-native-webrtc's built-in MediaProjectionService.
 *
 * Android 10+ / 14+ (API 29-34+) requires:
 * - FOREGROUND_SERVICE permission
 * - FOREGROUND_SERVICE_MEDIA_PROJECTION permission
 * - A <service> declaration with foregroundServiceType="mediaProjection"
 * - WebRTCModuleOptions.getInstance().enableMediaProjectionService = true in MainApplication.onCreate()
 */
const { withAndroidManifest, withMainApplication } = require('@expo/config-plugins');

function addScreenShareSupport(androidManifest) {
  const manifest = androidManifest.manifest;

  // ── 1. Add permissions ──────────────────────────────────────────────────
  if (!manifest['uses-permission']) {
    manifest['uses-permission'] = [];
  }

  const permissions = manifest['uses-permission'];
  const requiredPermissions = [
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION',
  ];

  for (const perm of requiredPermissions) {
    const exists = permissions.some(
      (p) => p.$?.['android:name'] === perm
    );
    if (!exists) {
      permissions.push({ $: { 'android:name': perm } });
    }
  }

  // ── 2. Register MediaProjectionService inside <application> ─────────────
  const app = manifest.application[0];
  if (!app.service) {
    app.service = [];
  }

  const serviceName = 'com.oney.WebRTCModule.MediaProjectionService';
  const serviceExists = app.service.some(
    (s) => s.$?.['android:name'] === serviceName
  );

  if (!serviceExists) {
    app.service.push({
      $: {
        'android:name': serviceName,
        'android:foregroundServiceType': 'mediaProjection',
        'android:exported': 'false',
      },
    });
  }

  return androidManifest;
}

const withScreenShareMainApplication = (config) => {
  return withMainApplication(config, (config) => {
    let contents = config.modResults.contents;

    if (!contents.includes('com.oney.WebRTCModule.WebRTCModuleOptions')) {
      contents = contents.replace(
        'import android.app.Application',
        'import android.app.Application\nimport com.oney.WebRTCModule.WebRTCModuleOptions'
      );
    }

    if (!contents.includes('enableMediaProjectionService = true')) {
      contents = contents.replace(
        'super.onCreate()',
        'super.onCreate()\n    WebRTCModuleOptions.getInstance().enableMediaProjectionService = true'
      );
    }

    config.modResults.contents = contents;
    return config;
  });
};

const withScreenShare = (config) => {
  config = withAndroidManifest(config, (config) => {
    config.modResults = addScreenShareSupport(config.modResults);
    return config;
  });
  config = withScreenShareMainApplication(config);
  return config;
};

module.exports = withScreenShare;
