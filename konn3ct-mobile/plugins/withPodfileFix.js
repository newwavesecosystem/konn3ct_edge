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
    # Fix Xcode 16+ deployment targets, explicit modules, angled React/ReactCodegen includes, and resource bundle signing
    installer.pods_project.build_configurations.each do |config|
      config.build_settings['CLANG_ENABLE_EXPLICIT_MODULES'] = 'NO'
      config.build_settings['SWIFT_ENABLE_EXPLICIT_MODULES'] = 'NO'
      config.build_settings['ALWAYS_SEARCH_USER_PATHS'] = 'YES'
      config.build_settings['USE_HEADERMAP'] = 'YES'
      config.build_settings['CLANG_ALLOW_NON_MODULAR_INCLUDES_IN_FRAMEWORK_MODULES'] = 'YES'
      config.build_settings['CLANG_WARN_QUOTED_INCLUDE_IN_FRAMEWORK_HEADER'] = 'NO'
    end

    installer.pods_project.targets.each do |target|
      target.build_configurations.each do |config|
        # Bump deployment target to 15.1
        if config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'].to_f < 15.1
          config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '15.1'
        end
        # Allow angled React/RCT*/react/renderer includes inside Pod targets on Xcode 16+
        config.build_settings['CLANG_ENABLE_EXPLICIT_MODULES'] = 'NO'
        config.build_settings['SWIFT_ENABLE_EXPLICIT_MODULES'] = 'NO'
        config.build_settings['ALWAYS_SEARCH_USER_PATHS'] = 'YES'
        config.build_settings['USE_HEADERMAP'] = 'YES'
        config.build_settings['CLANG_ALLOW_NON_MODULAR_INCLUDES_IN_FRAMEWORK_MODULES'] = 'YES'
        config.build_settings['CLANG_WARN_QUOTED_INCLUDE_IN_FRAMEWORK_HEADER'] = 'NO'
        if target.name == 'react-native-webview' || target.name == 'ReactCodegen' || target.name == 'RNScreens'
          headers = config.build_settings['HEADER_SEARCH_PATHS']
          headers = headers.is_a?(Array) ? headers : (headers ? [headers] : ['$(inherited)'])
          headers = [headers] if headers.is_a?(String)
          headers ||= ['$(inherited)']
          [
            '"$(PODS_ROOT)/Headers/Public/React-Core"',
            '"$(PODS_ROOT)/Headers/Public/React-Fabric"',
            '"$(PODS_ROOT)/Headers/Public/React-graphics"',
            '"$(PODS_ROOT)/Headers/Public/RCTRequired"',
            '"$(PODS_ROOT)/Headers/Public/RCTTypeSafety"',
            '"$(PODS_ROOT)/Headers/Public/ReactCommon"',
            '"$(PODS_ROOT)/../build/generated/ios"',
            '"$(PODS_ROOT)/../../node_modules/react-native-screens/common/cpp"'
            '$(PODS_ROOT)/Headers/Public/React-Core',
            '$(PODS_ROOT)/Headers/Public/React-Fabric',
            '$(PODS_ROOT)/Headers/Public/React-graphics',
            '$(PODS_ROOT)/Headers/Public/RCTRequired',
            '$(PODS_ROOT)/Headers/Public/RCTTypeSafety',
            '$(PODS_ROOT)/Headers/Public/ReactCommon',
            '$(PODS_ROOT)/Headers/Public/ReactCodegen',
            '$(PODS_ROOT)/Headers/Private/ReactCodegen',
            '$(PODS_ROOT)/../build/generated/ios/ReactCodegen'
          ].each do |p|
            headers << p unless headers.include?(p)
            headers << p unless headers.include?(p) || headers.include?("\"#{p}\"")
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

    # Fix JitsiWebRTC rsync space path bug
    script_path = File.join(installer.sandbox.root, 'Target Support Files/JitsiWebRTC/JitsiWebRTC-xcframeworks.sh')
    if File.exist?(script_path)
      content = File.read(script_path)
      updated = content.gsub('"${source}"/*', '"${source}/"')
      File.write(script_path, updated) if content != updated
    end
`;

    if (!contents.includes("CLANG_ENABLE_EXPLICIT_MODULES")) {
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

