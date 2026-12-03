const { withDangerousMod } = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

/**
 * Config Plugin: withPodfileFix
 * Disables resource bundle code signing (CODE_SIGNING_ALLOWED = 'NO')
 * for CocoaPods targets in Xcode 14+ / Xcode 15+ to prevent build failures.
 */
module.exports = function withPodfileFix(config) {
  return withDangerousMod(config, [
    'ios',
    async (modConfig) => {
      const podfilePath = path.join(modConfig.modRequest.platformProjectRoot, 'Podfile');
      if (fs.existsSync(podfilePath)) {
        let podfileContent = fs.readFileSync(podfilePath, 'utf8');

        const fixSnippet = `
    # Fix Xcode 14+ / Xcode 15+ resource bundle code signing
    installer.pods_project.targets.each do |target|
      if target.respond_to?(:product_type) && target.product_type == "com.apple.product-type.bundle"
        target.build_configurations.each do |config|
          config.build_settings['CODE_SIGNING_ALLOWED'] = 'NO'
        end
      end
    end
`;

        if (!podfileContent.includes("config.build_settings['CODE_SIGNING_ALLOWED'] = 'NO'")) {
          if (podfileContent.includes('post_install do |installer|')) {
            podfileContent = podfileContent.replace(
              'post_install do |installer|',
              `post_install do |installer|${fixSnippet}`
            );
          } else {
            podfileContent += `\npost_install do |installer|${fixSnippet}\nend\n`;
          }
          fs.writeFileSync(podfilePath, podfileContent, 'utf8');
        }
      }
      return modConfig;
    },
  ]);
};
