const { withPodfile } = require('@expo/config-plugins');

/**
 * Config Plugin: withPodfileFix
 * 1. Sets IPHONEOS_DEPLOYMENT_TARGET = '15.1' for all CocoaPods targets to fix Xcode 16 deployment target errors.
 * 2. Disables resource bundle code signing (CODE_SIGNING_ALLOWED = 'NO') for all pod resource targets.
 * 3. Allows non-modular includes and adds React/RCTRequired/RCTTypeSafety header search paths for
 *    react-native-webview on Xcode 16+ / React Native 0.85+.
 */
module.exports = function withPodfileFix(config) {
  return withPodfile(config, (modConfig) => {
    let contents = modConfig.modResults.contents;

    const fixSnippet = `
    # Fix Xcode 16 deployment targets, non-modular includes, react-native-webview headers, and resource bundle code signing
    installer.pods_project.targets.each do |target|
      target.build_configurations.each do |config|
        # Bump deployment target to 15.1
        if config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'].to_f < 15.1
          config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '15.1'
        end
        # Allow angled React/RCT* imports inside Pod targets on Xcode 16+
        config.build_settings['CLANG_ALLOW_NON_MODULAR_INCLUDES_IN_FRAMEWORK_MODULES'] = 'YES'
        config.build_settings['CLANG_WARN_QUOTED_INCLUDE_IN_FRAMEWORK_HEADER'] = 'NO'
        if target.name == 'react-native-webview'
          headers = config.build_settings['HEADER_SEARCH_PATHS']
          headers = headers.is_a?(Array) ? headers : (headers ? [headers] : ['$(inherited)'])
          [
            '"$(PODS_ROOT)/Headers/Public/React-Core"',
            '"$(PODS_ROOT)/Headers/Public/RCTRequired"',
            '"$(PODS_ROOT)/Headers/Public/RCTTypeSafety"',
            '"$(PODS_ROOT)/Headers/Public/ReactCommon"'
          ].each do |p|
            headers << p unless headers.include?(p)
          end
          config.build_settings['HEADER_SEARCH_PATHS'] = headers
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

    if (!contents.includes("CLANG_ALLOW_NON_MODULAR_INCLUDES_IN_FRAMEWORK_MODULES")) {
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
