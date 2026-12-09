/**
 * Expo Config Plugin: withFirebase
 *
 * Configures Google Services (FCM Push Notifications), Firebase Analytics,
 * and Firebase Crashlytics for Android:
 * 1. Copies google-services.json into android/app/google-services.json
 * 2. Adds com.google.gms:google-services and com.google.firebase:firebase-crashlytics-gradle
 *    classpaths to android/build.gradle
 * 3. Applies com.google.gms.google-services and com.google.firebase.crashlytics plugins
 *    and adds firebase-bom (analytics, crashlytics, messaging) dependencies in android/app/build.gradle
 * 4. Generates KonnFirebaseModule & KonnFirebasePackage in Kotlin and registers it in MainApplication.kt
 */
const {
  withProjectBuildGradle,
  withAppBuildGradle,
  withDangerousMod,
  withMainApplication,
} = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

const FIREBASE_MODULE_CODE = `package com.onegov.govmeeting.firebase

import android.os.Bundle
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.ReadableType
import com.google.firebase.analytics.FirebaseAnalytics
import com.google.firebase.crashlytics.FirebaseCrashlytics

class KonnFirebaseModule(private val reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "KonnFirebase"

    private val analytics: FirebaseAnalytics by lazy {
        FirebaseAnalytics.getInstance(reactContext)
    }

    private val crashlytics: FirebaseCrashlytics by lazy {
        FirebaseCrashlytics.getInstance()
    }

    @ReactMethod
    fun logEvent(name: String, params: ReadableMap?) {
        try {
            val bundle = Bundle()
            if (params != null) {
                val iterator = params.keySetIterator()
                while (iterator.hasNextKey()) {
                    val key = iterator.nextKey()
                    when (params.getType(key)) {
                        ReadableType.String -> bundle.putString(key, params.getString(key))
                        ReadableType.Number -> bundle.putDouble(key, params.getDouble(key))
                        ReadableType.Boolean -> bundle.putBoolean(key, params.getBoolean(key))
                        else -> {}
                    }
                }
            }
            analytics.logEvent(name, bundle)
        } catch (_: Exception) {}
    }

    @ReactMethod
    fun logScreenView(screenName: String, screenClass: String?) {
        try {
            val bundle = Bundle().apply {
                putString(FirebaseAnalytics.Param.SCREEN_NAME, screenName)
                putString(FirebaseAnalytics.Param.SCREEN_CLASS, screenClass ?: screenName)
            }
            analytics.logEvent(FirebaseAnalytics.Event.SCREEN_VIEW, bundle)
            crashlytics.setCustomKey("current_screen", screenName)
        } catch (_: Exception) {}
    }

    @ReactMethod
    fun setUserId(userId: String?) {
        try {
            analytics.setUserId(userId)
            crashlytics.setUserId(userId ?: "")
        } catch (_: Exception) {}
    }

    @ReactMethod
    fun setUserProperty(name: String, value: String?) {
        try {
            analytics.setUserProperty(name, value)
            if (value != null) {
                crashlytics.setCustomKey(name, value)
            }
        } catch (_: Exception) {}
    }

    @ReactMethod
    fun log(message: String) {
        try {
            crashlytics.log(message)
        } catch (_: Exception) {}
    }

    @ReactMethod
    fun recordError(message: String, stack: String?) {
        try {
            val throwable = RuntimeException(if (!stack.isNullOrBlank()) "$message\\n$stack" else message)
            crashlytics.recordException(throwable)
        } catch (_: Exception) {}
    }

    @ReactMethod
    fun setCrashlyticsCollectionEnabled(enabled: Boolean) {
        try {
            crashlytics.setCrashlyticsCollectionEnabled(enabled)
            analytics.setAnalyticsCollectionEnabled(enabled)
        } catch (_: Exception) {}
    }
}
`;

const FIREBASE_PACKAGE_CODE = `package com.onegov.govmeeting.firebase

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class KonnFirebasePackage : ReactPackage {
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
        return listOf(KonnFirebaseModule(reactContext))
    }

    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> {
        return emptyList()
    }
}
`;

const withFirebaseRootGradle = (config) => {
  return withProjectBuildGradle(config, (config) => {
    let contents = config.modResults.contents;
    if (!contents.includes('com.google.gms:google-services')) {
      contents = contents.replace(
        "classpath('org.jetbrains.kotlin:kotlin-gradle-plugin')",
        "classpath('org.jetbrains.kotlin:kotlin-gradle-plugin')\n    classpath('com.google.gms:google-services:4.4.2')"
      );
    }
    if (!contents.includes('com.google.firebase:firebase-crashlytics-gradle')) {
      contents = contents.replace(
        "classpath('org.jetbrains.kotlin:kotlin-gradle-plugin')",
        "classpath('org.jetbrains.kotlin:kotlin-gradle-plugin')\n    classpath('com.google.firebase:firebase-crashlytics-gradle:3.0.2')"
      );
    }
    config.modResults.contents = contents;
    return config;
  });
};

const withFirebaseAppGradle = (config) => {
  return withAppBuildGradle(config, (config) => {
    let contents = config.modResults.contents;
    if (!contents.includes('com.google.gms.google-services')) {
      contents = contents.replace(
        'apply plugin: "com.facebook.react"',
        'apply plugin: "com.facebook.react"\napply plugin: "com.google.gms.google-services"'
      );
    }
    if (!contents.includes('com.google.firebase.crashlytics')) {
      contents = contents.replace(
        'apply plugin: "com.facebook.react"',
        'apply plugin: "com.facebook.react"\napply plugin: "com.google.firebase.crashlytics"'
      );
    }
    if (!contents.includes('com.google.firebase:firebase-bom')) {
      contents = contents.replace(
        'implementation("com.facebook.react:react-android")',
        'implementation("com.facebook.react:react-android")\n    implementation(platform("com.google.firebase:firebase-bom:33.7.0"))\n    implementation("com.google.firebase:firebase-analytics")\n    implementation("com.google.firebase:firebase-crashlytics")\n    implementation("com.google.firebase:firebase-messaging")'
      );
    }
    config.modResults.contents = contents;
    return config;
  });
};

const withFirebaseKotlinAndGoogleServices = (config) => {
  return withDangerousMod(config, [
    'android',
    async (config) => {
      const projectRoot = config.modRequest.projectRoot;
      const platformRoot = config.modRequest.platformProjectRoot;

      const srcGoogleServices = path.join(projectRoot, 'google-services.json');
      const destGoogleServices = path.join(platformRoot, 'app', 'google-services.json');
      if (fs.existsSync(srcGoogleServices)) {
        fs.copyFileSync(srcGoogleServices, destGoogleServices);
      }

      const pkg = config.android?.package || 'com.konn3ct';
      const pkgPath = pkg.replace(/\./g, '/');
      const dir = path.join(platformRoot, `app/src/main/java/${pkgPath}/firebase`);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'KonnFirebaseModule.kt'), FIREBASE_MODULE_CODE.replace(/com\.onegov\.govmeeting/g, pkg));
      fs.writeFileSync(path.join(dir, 'KonnFirebasePackage.kt'), FIREBASE_PACKAGE_CODE.replace(/com\.onegov\.govmeeting/g, pkg));

      return config;
    },
  ]);
};

const withFirebaseMainApplication = (config) => {
  return withMainApplication(config, (config) => {
    let content = config.modResults.contents;
    const pkg = config.android?.package || 'com.konn3ct';
    if (!content.includes('KonnFirebasePackage()')) {
      content = content.replace(
        'PackageList(this).packages.apply {',
        `PackageList(this).packages.apply {\n          add(${pkg}.firebase.KonnFirebasePackage())`
      );
    }
    config.modResults.contents = content;
    return config;
  });
};

const withFirebase = (config) => {
  config = withFirebaseRootGradle(config);
  config = withFirebaseAppGradle(config);
  config = withFirebaseKotlinAndGoogleServices(config);
  config = withFirebaseMainApplication(config);
  return config;
};

module.exports = withFirebase;
