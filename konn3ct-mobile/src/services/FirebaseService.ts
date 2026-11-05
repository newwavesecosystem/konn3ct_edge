import { NativeModules, Platform } from 'react-native';

const NativeFirebase = NativeModules.KonnFirebase;

class FirebaseServiceClass {
  private initialized = false;

  public initialize() {
    if (this.initialized) return;
    this.initialized = true;

    try {
      if (Platform.OS === 'android' && NativeFirebase?.setCrashlyticsCollectionEnabled) {
        NativeFirebase.setCrashlyticsCollectionEnabled(true);
      }

      // Hook into React Native's global ErrorUtils so unhandled JS exceptions are reported to Crashlytics
      const globalAny = globalThis as any;
      if (globalAny.ErrorUtils && typeof globalAny.ErrorUtils.getGlobalHandler === 'function') {
        const defaultHandler = globalAny.ErrorUtils.getGlobalHandler();
        globalAny.ErrorUtils.setGlobalHandler((error: any, isFatal?: boolean) => {
          this.recordError(error, isFatal ? 'fatal_js_exception' : 'unhandled_js_exception');
          if (typeof defaultHandler === 'function') {
            defaultHandler(error, isFatal);
          }
        });
      }
    } catch (e) {
      console.warn('[FirebaseService] initialize warning:', e);
    }
  }

  public logEvent(name: string, params?: Record<string, string | number | boolean>) {
    try {
      if (Platform.OS === 'android' && NativeFirebase?.logEvent) {
        NativeFirebase.logEvent(name, params || {});
      }
    } catch (_) {}
  }

  public logScreenView(screenName: string, screenClass?: string) {
    if (!screenName) return;
    try {
      if (Platform.OS === 'android' && NativeFirebase?.logScreenView) {
        NativeFirebase.logScreenView(screenName, screenClass || screenName);
      }
    } catch (_) {}
  }

  public setUser(user: { id: string; email?: string; name?: string } | null) {
    try {
      if (Platform.OS === 'android' && NativeFirebase) {
        if (user) {
          NativeFirebase.setUserId?.(String(user.id));
          if (user.email) NativeFirebase.setUserProperty?.('email', user.email);
          if (user.name) NativeFirebase.setUserProperty?.('name', user.name);
        } else {
          NativeFirebase.setUserId?.(null);
        }
      }
    } catch (_) {}
  }

  public log(message: string) {
    try {
      if (Platform.OS === 'android' && NativeFirebase?.log) {
        NativeFirebase.log(message);
      }
    } catch (_) {}
  }

  public recordError(error: any, context?: string) {
    try {
      const msg = error instanceof Error ? error.message : String(error || 'Unknown error');
      const stack = error instanceof Error ? error.stack || '' : '';
      const prefix = context ? `[${context}] ${msg}` : msg;
      if (Platform.OS === 'android' && NativeFirebase?.recordError) {
        NativeFirebase.recordError(prefix, stack);
      }
    } catch (_) {}
  }

  public async getFcmToken(): Promise<string | null> {
    try {
      if (Platform.OS === 'android' && NativeFirebase?.getFcmToken) {
        return await NativeFirebase.getFcmToken();
      }
    } catch (_) {}
    return null;
  }

  public async subscribeToTopic(topic: string): Promise<boolean> {
    try {
      if (Platform.OS === 'android' && NativeFirebase?.subscribeToTopic) {
        return await NativeFirebase.subscribeToTopic(topic);
      }
    } catch (_) {}
    return false;
  }

  public async unsubscribeFromTopic(topic: string): Promise<boolean> {
    try {
      if (Platform.OS === 'android' && NativeFirebase?.unsubscribeFromTopic) {
        return await NativeFirebase.unsubscribeFromTopic(topic);
      }
    } catch (_) {}
    return false;
  }
}

export const FirebaseService = new FirebaseServiceClass();
export default FirebaseService;
