const { withPodfile } = require('@expo/config-plugins');

/**
 * Config Plugin: withPodfileFix
 * 1. Sets IPHONEOS_DEPLOYMENT_TARGET = '15.1' for all CocoaPods targets to fix Xcode 16 deployment target errors.
 * 2. Disables resource bundle code signing (CODE_SIGNING_ALLOWED = 'NO') for all pod resource targets.
 */
module.exports = function withPodfileFix(config) {
  return withPodfile(config, (modConfig) => {
    let contents = modConfig.modResults.contents;

    const fixSnippet = `
    # Fix Xcode 16 deployment targets and resource bundle code signing
    installer.pods_project.targets.each do |target|
      target.build_configurations.each do |config|
        # Bump deployment target to 15.1
        if config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'].to_f < 15.1
          config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '15.1'
        end
        # Disable code signing for resource bundle targets
        if target.respond_to?(:product_type) && target.product_type == "com.apple.product-type.bundle"
          config.build_settings['CODE_SIGNING_ALLOWED'] = 'NO'
          config.build_settings['CODE_SIGNING_REQUIRED'] = 'NO'
          config.build_settings['CODE_SIGN_IDENTITY'] = ''
        end
      end
    end
`;

    if (!contents.includes("config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '15.1'")) {
      if (contents.includes('post_install do |installer|')) {
        contents = contents.replace(
          'post_install do |installer|',
          `post_install do |installer|\n${fixSnippet}`
        );
      } else {
        contents += `\npost_install do |installer|\n${fixSnippet}\nend\n`;
      }
    }

    modConfig.modResults.contents = contents;
    return modConfig;
  });
};
