/**
 * Expo Config Plugin: withScreenShare
 *
 * 1. Android:
 *    Adds FOREGROUND_SERVICE, FOREGROUND_SERVICE_MEDIA_PROJECTION,
 *    MediaProjectionService declaration, and MainApplication initialization
 *    (`WebRTCModuleOptions.getInstance().enableMediaProjectionService = true`).
 *
 * 2. iOS / iPadOS:
 *    - Adds `RTCAppGroupIdentifier` and `RTCScreenSharingExtension` to the main app's Info.plist
 *    - Adds the shared App Group (`group.<bundleId>`) to the main app's Entitlements
 *    - Copies the ReplayKit Broadcast Upload Extension Swift sources (`SampleHandler.swift`,
 *      `SocketConnection.swift`), Info.plist, and Entitlements into `ios/BroadcastExtension/`
 *    - Adds & embeds the `BroadcastExtension` (`app_extension`) target in the Xcode project
 *      with `TARGETED_DEVICE_FAMILY = "1,2"` (iPhone & iPad) and `ReplayKit.framework`.
 */
const fs = require('fs');
const path = require('path');
const {
  withAndroidManifest,
  withMainApplication,
  withInfoPlist,
  withEntitlementsPlist,
  withDangerousMod,
  withXcodeProject,
} = require('@expo/config-plugins');

const EXTENSION_NAME = 'BroadcastExtension';

function getIosScreenShareConfig(config) {
  const bundleId = config?.ios?.bundleIdentifier || 'com.konn3ct';
  const appGroupIdentifier = `group.${bundleId}`;
  const extensionBundleIdentifier = `${bundleId}.${EXTENSION_NAME}`;
  return {
    bundleId,
    appGroupIdentifier,
    extensionName: EXTENSION_NAME,
    extensionBundleIdentifier,
  };
}

// ── Android ──────────────────────────────────────────────────────────────────

function addScreenShareSupport(androidManifest) {
  const manifest = androidManifest.manifest;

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

// ── iOS / iPadOS (ReplayKit Broadcast Upload Extension) ──────────────────────

function buildExtensionInfoPlist({ appName, version, buildNumber, appGroupIdentifier }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>$(DEVELOPMENT_LANGUAGE)</string>
  <key>CFBundleDisplayName</key>
  <string>${appName} Screen Share</string>
  <key>CFBundleExecutable</key>
  <string>$(EXECUTABLE_NAME)</string>
  <key>CFBundleIdentifier</key>
  <string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>$(PRODUCT_NAME)</string>
  <key>CFBundlePackageType</key>
  <string>$(PRODUCT_BUNDLE_PACKAGE_TYPE)</string>
  <key>CFBundleShortVersionString</key>
  <string>${version}</string>
  <key>CFBundleVersion</key>
  <string>${buildNumber}</string>
  <key>NSExtension</key>
  <dict>
    <key>NSExtensionPointIdentifier</key>
    <string>com.apple.broadcast-services-upload</string>
    <key>NSExtensionPrincipalClass</key>
    <string>$(PRODUCT_MODULE_NAME).SampleHandler</string>
    <key>RPBroadcastProcessMode</key>
    <string>RPBroadcastProcessModeSampleBuffer</string>
  </dict>
  <key>RTCAppGroupIdentifier</key>
  <string>${appGroupIdentifier}</string>
</dict>
</plist>
`;
}

function buildExtensionEntitlements(appGroupIdentifier) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.application-groups</key>
  <array>
    <string>${appGroupIdentifier}</string>
  </array>
</dict>
</plist>
`;
}

const withIosScreenShareInfoPlist = (config) => {
  return withInfoPlist(config, (modConfig) => {
    const { appGroupIdentifier, extensionBundleIdentifier } = getIosScreenShareConfig(modConfig);
    modConfig.modResults.RTCAppGroupIdentifier = appGroupIdentifier;
    modConfig.modResults.RTCScreenSharingExtension = extensionBundleIdentifier;
    return modConfig;
  });
};

const withIosScreenShareEntitlements = (config) => {
  return withEntitlementsPlist(config, (modConfig) => {
    const { appGroupIdentifier } = getIosScreenShareConfig(modConfig);
    const existing = modConfig.modResults['com.apple.security.application-groups'];
    const groups = Array.isArray(existing) ? [...existing] : [];
    if (!groups.includes(appGroupIdentifier)) {
      groups.push(appGroupIdentifier);
    }
    modConfig.modResults['com.apple.security.application-groups'] = groups;
    return modConfig;
  });
};

const withIosBroadcastExtensionFiles = (config) => {
  return withDangerousMod(config, [
    'ios',
    async (modConfig) => {
      const { appGroupIdentifier, extensionName } = getIosScreenShareConfig(modConfig);
      const iosRoot = modConfig.modRequest.platformProjectRoot;
      const extDir = path.join(iosRoot, extensionName);
      fs.mkdirSync(extDir, { recursive: true });

      const templateDir = path.join(__dirname, 'ios-broadcast-extension');
      for (const fileName of ['SampleHandler.swift', 'SocketConnection.swift']) {
        const src = path.join(templateDir, fileName);
        const dest = path.join(extDir, fileName);
        fs.copyFileSync(src, dest);
      }

      const appName = modConfig.name || 'Konn3ct';
      const version = modConfig.version || '1.0.0';
      const buildNumber = modConfig.ios?.buildNumber || '1';

      fs.writeFileSync(
        path.join(extDir, 'Info.plist'),
        buildExtensionInfoPlist({ appName, version, buildNumber, appGroupIdentifier }),
        'utf8'
      );

      fs.writeFileSync(
        path.join(extDir, `${extensionName}.entitlements`),
        buildExtensionEntitlements(appGroupIdentifier),
        'utf8'
      );

      return modConfig;
    },
  ]);
};

const withIosBroadcastExtensionXcodeTarget = (config) => {
  return withXcodeProject(config, (modConfig) => {
    const xcodeProject = modConfig.modResults;
    const { extensionName, extensionBundleIdentifier } = getIosScreenShareConfig(modConfig);

    // Idempotent check: skip if target already exists
    const existingTarget = xcodeProject.pbxTargetByName(extensionName);
    if (existingTarget) {
      return modConfig;
    }

    const version = modConfig.version || '1.0.0';
    const buildNumber = modConfig.ios?.buildNumber || '1';

    const target = xcodeProject.addTarget(
      extensionName,
      'app_extension',
      extensionName,
      extensionBundleIdentifier
    );

    const extFiles = [
      'SampleHandler.swift',
      'SocketConnection.swift',
      'Info.plist',
      `${extensionName}.entitlements`,
    ];

    const extGroup = xcodeProject.addPbxGroup(extFiles, extensionName, extensionName);
    const groups = xcodeProject.hash.project.objects.PBXGroup;
    const mainGroupKey = Object.keys(groups).find(
      (key) => typeof groups[key] === 'object' && groups[key].name === undefined && groups[key].path === undefined
    );
    if (mainGroupKey) {
      xcodeProject.addToPbxGroup(extGroup.uuid, mainGroupKey);
    }

    xcodeProject.addBuildPhase(
      ['SampleHandler.swift', 'SocketConnection.swift'],
      'PBXSourcesBuildPhase',
      'Sources',
      target.uuid
    );

    xcodeProject.addBuildPhase([], 'PBXResourcesBuildPhase', 'Resources', target.uuid);
    xcodeProject.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', target.uuid);

    xcodeProject.addFramework('ReplayKit.framework', {
      target: target.uuid,
      link: true,
    });

    // Apply iOS + iPadOS Swift extension build settings to all configurations of the extension target
    const configurations = xcodeProject.pbxXCBuildConfigurationSection();
    const targetConfigListUuid = target.pbxNativeTarget.buildConfigurationList;
    const configLists = xcodeProject.pbxXCConfigurationList();
    const targetConfigList = configLists[targetConfigListUuid];
    const targetConfigUuids = new Set(
      (targetConfigList?.buildConfigurations || []).map((c) => c.value)
    );

    for (const [uuid, cfg] of Object.entries(configurations)) {
      if (!targetConfigUuids.has(uuid) || !cfg || typeof cfg !== 'object' || !cfg.buildSettings) {
        continue;
      }
      cfg.buildSettings.PRODUCT_BUNDLE_IDENTIFIER = `"${extensionBundleIdentifier}"`;
      cfg.buildSettings.INFOPLIST_FILE = `"${extensionName}/Info.plist"`;
      cfg.buildSettings.CODE_SIGN_ENTITLEMENTS = `"${extensionName}/${extensionName}.entitlements"`;
      cfg.buildSettings.SWIFT_VERSION = '5.0';
      cfg.buildSettings.TARGETED_DEVICE_FAMILY = '"1,2"';
      cfg.buildSettings.IPHONEOS_DEPLOYMENT_TARGET = '16.4';
      cfg.buildSettings.DEVELOPMENT_TEAM = '"Y7QBSMGG9Z"';
      cfg.buildSettings.APPLICATION_EXTENSION_API_ONLY = 'YES';
      cfg.buildSettings.SKIP_INSTALL = 'YES';
      cfg.buildSettings.MARKETING_VERSION = `"${version}"`;
      cfg.buildSettings.CURRENT_PROJECT_VERSION = `"${buildNumber}"`;
      cfg.buildSettings.CODE_SIGN_STYLE = 'Automatic';
      cfg.buildSettings.GENERATE_INFOPLIST_FILE = 'NO';
    }

    return modConfig;
  });
};

// ── Combined Plugin Export ───────────────────────────────────────────────────

const withScreenShare = (config) => {
  // Android
  config = withAndroidManifest(config, (modConfig) => {
    modConfig.modResults = addScreenShareSupport(modConfig.modResults);
    return modConfig;
  });
  config = withScreenShareMainApplication(config);

  // iOS & iPadOS
  config = withIosScreenShareInfoPlist(config);
  config = withIosScreenShareEntitlements(config);
  config = withIosBroadcastExtensionFiles(config);
  config = withIosBroadcastExtensionXcodeTarget(config);

  return config;
};

withScreenShare.addScreenShareSupport = addScreenShareSupport;
withScreenShare.getIosScreenShareConfig = getIosScreenShareConfig;
withScreenShare.buildExtensionInfoPlist = buildExtensionInfoPlist;
withScreenShare.buildExtensionEntitlements = buildExtensionEntitlements;

module.exports = withScreenShare;
