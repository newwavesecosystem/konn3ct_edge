const { withAndroidManifest } = require('@expo/config-plugins');

/**
 * Expo Config Plugin that adds:
 * 1. Optional <uses-feature android:required="false" /> declarations for Wi-Fi, Camera, Mic, and Bluetooth
 *    (prevents Google Play Console from restricting availability on devices without those hardware flags).
 * 2. Deep linking intent filters for:
 *    - Custom scheme: konn3ct://join/<roomId> and konn3ct://meeting/<roomId>
 *    - Verified Android App Links (autoVerify="true") for:
 *        https://meet.konn3ct.com/join/<roomId>  &  https://meet.konn3ct.com/meeting/<roomId>
 *        https://meet.konn3ct.net/join/<roomId>  &  https://meet.konn3ct.net/meeting/<roomId>
 */
function withDeepLinks(config) {
  return withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults.manifest;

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
    const mainActivity = app?.activity?.find(
      (a) =>
        a?.$?.['android:name'] === '.MainActivity' ||
        a?.$?.['android:name'] === 'com.onegov.govmeeting.MainActivity'
    );

    if (mainActivity) {
      if (!mainActivity['intent-filter']) {
        mainActivity['intent-filter'] = [];
      }

      const hasCustomScheme = mainActivity['intent-filter'].some((filter) =>
        (filter.data || []).some((d) => d?.$?.['android:scheme'] === 'konn3ct')
      );
      if (!hasCustomScheme) {
        mainActivity['intent-filter'].push({
          action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
          category: [
            { $: { 'android:name': 'android.intent.category.DEFAULT' } },
            { $: { 'android:name': 'android.intent.category.BROWSABLE' } },
          ],
          data: [{ $: { 'android:scheme': 'konn3ct' } }],
        });
      }

      const hasAppLinks = mainActivity['intent-filter'].some((filter) =>
        (filter.data || []).some(
          (d) =>
            d?.$?.['android:host'] === 'meet.konn3ct.com' ||
            d?.$?.['android:host'] === 'meet.konn3ct.net'
        )
      );
      if (!hasAppLinks) {
        mainActivity['intent-filter'].push({
          $: { 'android:autoVerify': 'true' },
          action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
          category: [
            { $: { 'android:name': 'android.intent.category.DEFAULT' } },
            { $: { 'android:name': 'android.intent.category.BROWSABLE' } },
          ],
          data: [
            { $: { 'android:scheme': 'https', 'android:host': 'meet.konn3ct.com', 'android:pathPrefix': '/join' } },
            { $: { 'android:scheme': 'https', 'android:host': 'meet.konn3ct.com', 'android:pathPrefix': '/meeting' } },
            { $: { 'android:scheme': 'https', 'android:host': 'meet.konn3ct.net', 'android:pathPrefix': '/join' } },
            { $: { 'android:scheme': 'https', 'android:host': 'meet.konn3ct.net', 'android:pathPrefix': '/meeting' } },
          ],
        });
      }
    }

    return modConfig;
  });
}

module.exports = withDeepLinks;
