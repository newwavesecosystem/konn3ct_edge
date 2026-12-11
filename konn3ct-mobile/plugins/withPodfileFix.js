const { withPodfile } = require('@expo/config-plugins');

/**
 * Config Plugin: withPodfileFix
 * 1. Sets IPHONEOS_DEPLOYMENT_TARGET = '16.4' for all CocoaPods targets to fix Xcode 16 deployment target errors.
 * 2. Disables resource bundle code signing (CODE_SIGNING_ALLOWED = 'NO') for all pod resource targets.
 * 3. Adds -I search paths to OTHER_CPLUSPLUSFLAGS and HEADER_SEARCH_PATHS so ReactCodegen / C++ files resolve
 *    <react/renderer/components/...> headers even when React-Core-prebuilt framework is loaded.
 * 4. Fixes JitsiWebRTC rsync path issue if script exists.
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
        # Bump deployment target to 16.4 for all pod targets (including resource bundle targets)
        if config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'].to_f < 16.4
          config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '16.4'
        end

        # Allow angled React/RCT*/react/renderer includes inside Pod targets on Xcode 16+
        config.build_settings['CLANG_ENABLE_EXPLICIT_MODULES'] = 'NO'
        config.build_settings['SWIFT_ENABLE_EXPLICIT_MODULES'] = 'NO'
        config.build_settings['ALWAYS_SEARCH_USER_PATHS'] = 'YES'
        config.build_settings['USE_HEADERMAP'] = 'YES'
        config.build_settings['CLANG_ALLOW_NON_MODULAR_INCLUDES_IN_FRAMEWORK_MODULES'] = 'YES'
        config.build_settings['CLANG_WARN_QUOTED_INCLUDE_IN_FRAMEWORK_HEADER'] = 'NO'

        # Add explicit -I flags to C++ flags for ReactCodegen and other C++ pod targets
        cxx_flags = config.build_settings['OTHER_CPLUSPLUSFLAGS']
        cxx_flags = cxx_flags.is_a?(Array) ? cxx_flags : (cxx_flags ? cxx_flags.split : ['$(inherited)'])
        [
          '-I$(PODS_ROOT)/../build/generated/ios/ReactCodegen',
          '-I$(PODS_ROOT)/../build/generated/ios',
          '-I$(PODS_ROOT)/Headers/Public/ReactCodegen',
          '-I$(PODS_ROOT)/Headers/Private/ReactCodegen'
        ].each do |flag|
          cxx_flags << flag unless cxx_flags.include?(flag)
        end
        config.build_settings['OTHER_CPLUSPLUSFLAGS'] = cxx_flags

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
      updated = content.gsub('"\${source}"/*', '"\${source}/"')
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
