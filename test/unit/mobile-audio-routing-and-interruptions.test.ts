import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const mobileRoot = path.resolve(__dirname, '../../konn3ct-mobile');

describe('Mobile Audio Routing, Bluetooth SCO/BLE & Interruption Recovery', () => {
  it('declares BLUETOOTH_CONNECT in app.config.js and both BLUETOOTH_CONNECT + legacy BLUETOOTH (maxSdkVersion 30) in withMeetingService.js', () => {
    const appConfig = fs.readFileSync(path.join(mobileRoot, 'app.config.js'), 'utf8');
    expect(appConfig).toContain("'BLUETOOTH_CONNECT'");

    const pluginSrc = fs.readFileSync(path.join(mobileRoot, 'plugins/withMeetingService.js'), 'utf8');
    expect(pluginSrc).toContain('android.permission.BLUETOOTH_CONNECT');
    expect(pluginSrc).toContain('android.permission.BLUETOOTH');
    expect(pluginSrc).toContain("'android:maxSdkVersion': '30'");
  });

  it('implements Android Bluetooth SCO (API < 31), speaker fallback (API 31+), OnAudioFocusChangeListener, and AudioDeviceCallback in withMeetingService.js', () => {
    const pluginSrc = fs.readFileSync(path.join(mobileRoot, 'plugins/withMeetingService.js'), 'utf8');

    // Legacy SCO start/stop & speaker fallback
    expect(pluginSrc).toContain('startBluetoothSco()');
    expect(pluginSrc).toContain('stopBluetoothSco()');
    expect(pluginSrc).toContain('isBluetoothScoAvailableOffCall');
    expect(pluginSrc).toContain('routeToSpeaker(audioManager)');

    // AudioFocus watchdog for all Android versions (WhatsApp / GSM / alarm interruptions)
    expect(pluginSrc).toContain('registerAudioFocusWatchdog()');
    expect(pluginSrc).toContain('unregisterAudioFocusWatchdog()');
    expect(pluginSrc).toContain('AudioManager.OnAudioFocusChangeListener');
    expect(pluginSrc).toContain('AudioManager.AUDIOFOCUS_LOSS_TRANSIENT');
    expect(pluginSrc).toContain('AudioManager.AUDIOFOCUS_GAIN');

    // AudioDeviceCallback for mid-call Bluetooth / wired headset hot-plug
    expect(pluginSrc).toContain('registerAudioDeviceWatchdog()');
    expect(pluginSrc).toContain('unregisterAudioDeviceWatchdog()');
    expect(pluginSrc).toContain('AudioDeviceCallback');
    expect(pluginSrc).toContain('KonnAudioRouteChanged');
  });

  it('prevents iOS KonnIosAudioSession from forcibly overriding AirPods/headsets in auto mode and prefers HFP input for bluetooth mode', () => {
    const iosPluginSrc = fs.readFileSync(path.join(mobileRoot, 'plugins/withIosAudioSession.js'), 'utf8');

    expect(iosPluginSrc).toContain('_lastRequestedMode = @"auto"');
    expect(iosPluginSrc).toContain('hasExternalAudioDevice:(AVAudioSession *)session');
    expect(iosPluginSrc).toContain('AVAudioSessionPortBluetoothHFP');
    expect(iosPluginSrc).toContain('setPreferredInput:btInput');
    expect(iosPluginSrc).toContain('reasonName');
    expect(iosPluginSrc).toContain('@"new_device"');
    expect(iosPluginSrc).toContain('@"old_device_unavailable"');
  });

  it('defaults audioOutputMode to auto in useSettingsStore and MediasoupService and requests BLUETOOTH_CONNECT on Android 12+', () => {
    const settingsSrc = fs.readFileSync(path.join(mobileRoot, 'src/store/useSettingsStore.ts'), 'utf8');
    expect(settingsSrc).toContain("audioOutputMode: 'auto'");

    const serviceSrc = fs.readFileSync(path.join(mobileRoot, 'src/webrtc/MediasoupService.ts'), 'utf8');
    expect(serviceSrc).toContain("public audioOutputMode: 'auto' | 'speaker' | 'earpiece' | 'bluetooth' = 'auto'");
    expect(serviceSrc).toContain('ensureAndroidBluetoothPermission');
    expect(serviceSrc).toContain('android.permission.BLUETOOTH_CONNECT');
  });

  it('wires Android KonnAudioRouteChanged, iOS new_device AirPods handoff, and the top-bar Audio Output quick toggle in MeetingScreen', () => {
    const screenSrc = fs.readFileSync(path.join(mobileRoot, 'src/screens/MeetingScreen.tsx'), 'utf8');

    expect(screenSrc).toContain("'KonnAudioRouteChanged'");
    expect(screenSrc).toContain("data?.reasonName === 'new_device'");
    expect(screenSrc).toContain('testID="header-audio-output-btn"');
    expect(screenSrc).toContain('accessibilityLabel={`Audio output: ${audioOutputMode}`}');
  });
});
