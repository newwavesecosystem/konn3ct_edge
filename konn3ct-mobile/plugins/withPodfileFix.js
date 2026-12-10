const { withPodfile } = require('@expo/config-plugins');

/**
 * Config Plugin: withPodfileFix
 * 1. Sets IPHONEOS_DEPLOYMENT_TARGET = '16.4' for ALL CocoaPods targets (including resource bundle targets) to fix Xcode 16 deployment target errors.
 * 2. Disables resource bundle code signing (CODE_SIGNING_ALLOWED = 'NO') for all pod resource targets.
 * 3. Injects React.xcframework prebuilt headers and all required header search paths into ALL Pod targets.
 */
module.exports = function withPodfileFix(config) {
  return withPodfile(config, (modConfig) => {
    let contents = modConfig.modResults.contents;

    const fixSnippet = `
    # Fix Xcode 16 deployment targets, universal React & Codegen header search paths, and resource bundle code signing
    installer.pods_project.targets.each do |target|
      target.build_configurations.each do |config|
        config.build_settings['ENABLE_USER_SCRIPT_SANDBOXING'] = 'NO'
        config.build_settings['USE_HEADERMAP'] = 'NO'
        config.build_settings['ALWAYS_SEARCH_USER_PATHS'] = 'YES'
        config.build_settings['CLANG_WARN_QUOTED_INCLUDE_IN_FRAMEWORK_HEADER'] = 'NO'
        config.build_settings['CLANG_ALLOW_NON_MODULAR_INCLUDES_IN_FRAMEWORK_MODULES'] = 'YES'
        config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '16.4'

        # Fix RCTDefines.h preprocessor flags
        defs = Array(config.build_settings['GCC_PREPROCESSOR_DEFINITIONS'])
        defs << '$(inherited)' unless defs.include?('$(inherited)')
        defs << 'RCT_ENABLE_INSPECTOR=1' unless defs.include?('RCT_ENABLE_INSPECTOR=1')
        defs << 'RCT_PROFILE=1' unless defs.include?('RCT_PROFILE=1')
        config.build_settings['GCC_PREPROCESSOR_DEFINITIONS'] = defs

        if target.respond_to?(:product_type) && target.product_type == "com.apple.product-type.bundle"
          config.build_settings['CODE_SIGNING_ALLOWED'] = 'NO'
          config.build_settings['CODE_SIGNING_REQUIRED'] = 'NO'
          config.build_settings['CODE_SIGN_IDENTITY'] = ''
        end

        header_paths = Array(config.build_settings['HEADER_SEARCH_PATHS'])
        user_header_paths = Array(config.build_settings['USER_HEADER_SEARCH_PATHS'])
        additional_paths = [
          '"$(PODS_ROOT)/../node_modules/@react-native-community/datetimepicker/ios"',
          '"$(PODS_ROOT)/../node_modules/@react-native-community/datetimepicker/ios/fabric"',
          '"$(PODS_ROOT)/Headers/Public/RNDateTimePicker"',
          '"$(PODS_ROOT)/Headers/Private/RNDateTimePicker"',
          '"$(PODS_ROOT)/../node_modules/react-native-screens/common/cpp/react/renderer/components/rnscreens"',
          '"$(PODS_ROOT)/../node_modules/react-native-screens/common/cpp"',
          '"$(PODS_ROOT)/Headers/Public/RNScreens/react/renderer/components/rnscreens"',
          '"$(PODS_ROOT)/Headers/Private/RNScreens/react/renderer/components/rnscreens"',
          '"$(PODS_ROOT)/Headers/Public/RNScreens"',
          '"$(PODS_ROOT)/Headers/Private/RNScreens"',
          '"$(PODS_ROOT)/../node_modules/react-native-svg/apple"',
          '"$(PODS_ROOT)/../node_modules/react-native-svg/apple/Utils"',
          '"$(PODS_ROOT)/Headers/Public/RNSVG"',
          '"$(PODS_ROOT)/Headers/Private/RNSVG"',
          '"$(PODS_ROOT)/../node_modules/react-native-webrtc/ios/RCTWebRTC"',
          '"$(PODS_ROOT)/../node_modules/react-native-webrtc/ios/RCTWebRTC/videoEffects"',
          '"$(PODS_ROOT)/ReactNativeDependencies/Headers"',
          '"$(PODS_ROOT)/ReactNativeDependencies/framework/packages/react-native/ReactNativeDependencies.xcframework/Headers"',
          '"$(PODS_ROOT)/Headers/Public/ReactNativeDependencies"',
          '"$(PODS_ROOT)/Headers/Private/ReactNativeDependencies"',
          '"$(PODS_ROOT)/../node_modules/react-native-safe-area-context/common/cpp"',
          '"$(PODS_ROOT)/Headers/Public/react-native-safe-area-context"',
          '"$(PODS_ROOT)/Headers/Private/react-native-safe-area-context"',
          '"$(PODS_ROOT)/React-Core-prebuilt/React.xcframework/Headers"',
          '"$(PODS_ROOT)/React-Core-prebuilt/React.xcframework/Headers/FBLazyVector"',
          '"$(PODS_ROOT)/React-Core-prebuilt/React.xcframework/Headers/FBLazyVector/FBLazyVector"',
          '"$(PODS_ROOT)/React-Core-prebuilt/React.xcframework/ios-arm64/React.framework/Headers"',
          '"$(PODS_ROOT)/React-Core-prebuilt/React.xcframework/ios-arm64/React.framework/Headers/FBLazyVector"',
          '"$(PODS_ROOT)/React-Core-prebuilt/React.xcframework/ios-arm64/React.framework/Headers/FBLazyVector/FBLazyVector"',
          '"$(PODS_ROOT)/React-Core-prebuilt/React.xcframework/ios-arm64_x86_64-simulator/React.framework/Headers"',
          '"$(PODS_ROOT)/React-Core-prebuilt/React.xcframework/ios-arm64_x86_64-simulator/React.framework/Headers/FBLazyVector"',
          '"$(PODS_ROOT)/React-Core-prebuilt/React.xcframework/ios-arm64_x86_64-simulator/React.framework/Headers/FBLazyVector/FBLazyVector"',
          '"$(PODS_ROOT)/../node_modules/react-native/Libraries/FBLazyVector/FBLazyVector"',
          '"$(PODS_ROOT)/../node_modules/react-native/Libraries/FBLazyVector"',
          '"$(PODS_ROOT)/../node_modules/react-native/Libraries/TypeSafety"',
          '"$(PODS_ROOT)/../node_modules/react-native/ReactCommon"',
          '"$(PODS_ROOT)/../node_modules/react-native/React"',
          '"$(PODS_ROOT)/../node_modules/react-native/React/Base"',
          '"$(PODS_ROOT)/../node_modules/react-native/React/CoreModules"',
          '"$(PODS_ROOT)/../build/generated/ios/ReactCodegen"',
          '"$(PODS_ROOT)/Headers/Public"',
          '"$(PODS_ROOT)/Headers/Private"',
        ]
        additional_paths.each do |p|
          header_paths << p unless header_paths.include?(p)
          user_header_paths << p unless user_header_paths.include?(p)
        end
        config.build_settings['HEADER_SEARCH_PATHS'] = header_paths
        config.build_settings['USER_HEADER_SEARCH_PATHS'] = user_header_paths

        cflags = Array(config.build_settings['OTHER_CFLAGS'])
        cppflags = Array(config.build_settings['OTHER_CPLUSPLUSFLAGS'])
        cflags << '-Wno-quoted-include-in-framework-header' unless cflags.include?('-Wno-quoted-include-in-framework-header')
        cppflags << '-Wno-quoted-include-in-framework-header' unless cppflags.include?('-Wno-quoted-include-in-framework-header')
        config.build_settings['OTHER_CFLAGS'] = cflags
        config.build_settings['OTHER_CPLUSPLUSFLAGS'] = cppflags
      end
    end
`;

    if (!contents.includes("IPHONEOS_DEPLOYMENT_TARGET'] = '16.4'")) {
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
