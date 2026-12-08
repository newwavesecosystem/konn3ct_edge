const {
  withInfoPlist,
  withDangerousMod,
  withXcodeProject,
} = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

/**
 * Config Plugin: withIosSceneDelegate
 * Adds UISceneDelegate adoption to satisfy iOS 18 / Xcode 16 SDK runtime requirements.
 */
module.exports = function withIosSceneDelegate(config) {
  // 1. Configure Info.plist UIApplicationSceneManifest
  config = withInfoPlist(config, (modConfig) => {
    modConfig.modResults.UIApplicationSceneManifest = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          {
            UISceneConfigurationName: 'Default Configuration',
            UISceneDelegateClassName: '$(PRODUCT_MODULE_NAME).SceneDelegate',
          },
        ],
      },
    };
    return modConfig;
  });

  // 2. Inject SceneDelegate.swift & update AppDelegate.swift
  config = withDangerousMod(config, [
    'ios',
    async (modConfig) => {
      const projectRoot = modConfig.modRequest.platformProjectRoot;
      const appName = modConfig.modRequest.projectName || 'GovConference';
      const appDir = path.join(projectRoot, appName);

      if (fs.existsSync(appDir)) {
        // Create SceneDelegate.swift
        const sceneDelegatePath = path.join(appDir, 'SceneDelegate.swift');
        const sceneDelegateContent = `import UIKit
internal import Expo

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = (scene as? UIWindowScene) else { return }
    let window = UIWindow(windowScene: windowScene)
    self.window = window

    if let appDelegate = UIApplication.shared.delegate as? AppDelegate {
      appDelegate.window = window
      if let factory = appDelegate.reactNativeFactory {
        factory.startReactNative(withModuleName: "main", in: window, launchOptions: nil)
      }
    }
  }
}
`;
        fs.writeFileSync(sceneDelegatePath, sceneDelegateContent, 'utf8');

        // Update AppDelegate.swift
        const appDelegatePath = path.join(appDir, 'AppDelegate.swift');
        if (fs.existsSync(appDelegatePath)) {
          let appDelegateContent = fs.readFileSync(appDelegatePath, 'utf8');
          const sceneMethod = `
  // UIScene Session Lifecycle for iOS 18+
  func application(
    _ application: UIApplication,
    configurationForConnecting connectingSceneSession: UISceneSession,
    options: UIScene.ConnectionOptions
  ) -> UISceneConfiguration {
    let config = UISceneConfiguration(name: "Default Configuration", sessionRole: connectingSceneSession.role)
    config.delegateClass = SceneDelegate.self
    return config
  }
`;
          if (!appDelegateContent.includes('configurationForConnecting')) {
            const lastBraceIndex = appDelegateContent.lastIndexOf('}');
            if (lastBraceIndex !== -1) {
              appDelegateContent =
                appDelegateContent.substring(0, lastBraceIndex) +
                sceneMethod +
                '\n}\n';
            }
            fs.writeFileSync(appDelegatePath, appDelegateContent, 'utf8');
          }
        }
      }

      return modConfig;
    },
  ]);

  // 3. Register SceneDelegate.swift in Xcode project PBXSourcesBuildPhase
  config = withXcodeProject(config, (modConfig) => {
    const xcodeProject = modConfig.modResults;
    const appName = modConfig.modRequest.projectName || 'GovConference';
    const filePath = `${appName}/SceneDelegate.swift`;

    const target = xcodeProject.getFirstTarget();
    if (target && !xcodeProject.hasFile(filePath)) {
      const pbxGroupKey = xcodeProject.findPBXGroupKey({ name: appName });
      xcodeProject.addSourceFile(filePath, { target: target.uuid }, pbxGroupKey);
    }

    return modConfig;
  });

  return config;
};
