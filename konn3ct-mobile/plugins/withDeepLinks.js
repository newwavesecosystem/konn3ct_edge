const { withAndroidManifest } = require('@expo/config-plugins');

/**
 * Expo Config Plugin that adds:
 * 1. Optional <uses-feature android:required="false" /> declarations for Wi-Fi, Camera, Mic, and Bluetooth
 *    (prevents Google Play Console from restricting availability on devices without those hardware flags).
 * 2. Deep linking intent filters driven by app.config.js / env vars:
 *    - Custom scheme: <scheme>://join/<roomId> and <scheme>://meeting/<roomId>
 *      (defaults to `konn3ct`, or `govconference` when EXPO_APP_SCHEME=govconference)
 *    - Verified Android App Links (autoVerify="true") for all configured hosts
 *      (defaults to meet.konn3ct.com & meet.konn3ct.net, or EXPO_DEEP_LINK_HOSTS / ios.associatedDomains)
 */
function resolveDeepLinkConfig(config) {
  const rawScheme =
    (typeof config?.scheme === 'string' && config.scheme.trim()) ||
    (typeof process.env.EXPO_APP_SCHEME === 'string' && process.env.EXPO_APP_SCHEME.trim()) ||
    'konn3ct';

  let hosts = [];
  if (typeof process.env.EXPO_DEEP_LINK_HOSTS === 'string' && process.env.EXPO_DEEP_LINK_HOSTS.trim()) {
    hosts = process.env.EXPO_DEEP_LINK_HOSTS.split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean);
  } else if (Array.isArray(config?.ios?.associatedDomains) && config.ios.associatedDomains.length > 0) {
    hosts = config.ios.associatedDomains
      .map((d) => String(d).replace(/^applinks:/i, '').trim().toLowerCase())
      .filter(Boolean);
  }

  if (hosts.length === 0) {
    hosts = ['meet.konn3ct.com', 'meet.konn3ct.net'];
  }

  return { scheme: rawScheme.toLowerCase(), hosts: Array.from(new Set(hosts)) };
}

function withDeepLinks(config) {
  return withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults.manifest;
    const { scheme, hosts } = resolveDeepLinkConfig(modConfig);

    // 1. Ensure optional hardware features are declared with android:required="false"
    const optionalFeatures = [
      'android.hardware.wifi',
      'android.hardware.camera',
      'android.hardware.camera.autofocus',
      'android.hardware.microphone',
      'android.hardware.bluetooth',
    ];
    if (!manifest['uses-feature']) {
      manifest['uses-feature'] = [];
    }
    for (const featureName of optionalFeatures) {
      const exists = manifest['uses-feature'].some(
        (f) => f?.$?.['android:name'] === featureName
      );
      if (!exists) {
        manifest['uses-feature'].push({
          $: {
            'android:name': featureName,
            'android:required': 'false',
          },
        });
      }
    }

    // 2. Ensure MainActivity has App Links and custom scheme intent-filters
    const app = manifest.application?.[0];
    const pkg = config.android?.package || 'com.konn3ct';
    const mainActivity = app?.activity?.find(
      (a) =>
        a?.$?.['android:name'] === '.MainActivity' ||
        a?.$?.['android:name'] === `${pkg}.MainActivity` ||
        a?.$?.['android:name'] === 'com.onegov.govmeeting.MainActivity'
    );

    if (mainActivity) {
      if (!mainActivity['intent-filter']) {
        mainActivity['intent-filter'] = [];
      }

      const hasCustomScheme = mainActivity['intent-filter'].some((filter) =>
        (filter.data || []).some((d) => d?.$?.['android:scheme'] === scheme)
      );
      if (!hasCustomScheme) {
        mainActivity['intent-filter'].push({
          action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
          category: [
            { $: { 'android:name': 'android.intent.category.DEFAULT' } },
            { $: { 'android:name': 'android.intent.category.BROWSABLE' } },
          ],
          data: [{ $: { 'android:scheme': scheme } }],
        });
      }

      const hasAppLinks = mainActivity['intent-filter'].some((filter) =>
        (filter.data || []).some((d) => hosts.includes(String(d?.$?.['android:host'] || '').toLowerCase()))
      );
      if (!hasAppLinks) {
        mainActivity['intent-filter'].push({
          $: { 'android:autoVerify': 'true' },
          action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
          category: [
            { $: { 'android:name': 'android.intent.category.DEFAULT' } },
            { $: { 'android:name': 'android.intent.category.BROWSABLE' } },
          ],
          data: hosts.flatMap((host) => [
            { $: { 'android:scheme': 'https', 'android:host': host, 'android:pathPrefix': '/join' } },
            { $: { 'android:scheme': 'https', 'android:host': host, 'android:pathPrefix': '/meeting' } },
          ]),
        });
      }
    }

    return modConfig;
  });
}

withDeepLinks.resolveDeepLinkConfig = resolveDeepLinkConfig;

module.exports = withDeepLinks;
