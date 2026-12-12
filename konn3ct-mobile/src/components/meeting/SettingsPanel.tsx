import React from 'react';
import { View, Text, TouchableOpacity, ScrollView, StyleSheet, Switch, Platform } from 'react-native';
import { Settings, Camera, Video, Volume2, X, MessageSquare, Globe, Wifi, Shield } from 'lucide-react-native';
import { MediasoupService } from '../../webrtc/MediasoupService';
import { useMeetingStore } from '../../store/useMeetingStore';
import { meetingThemeTokens } from '../../theme/meetingTheme';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSettingsStore, AudioOutputMode, VideoQualityMode } from '../../store/useSettingsStore';
import { APP_CONFIG } from '../../config/appConfig';
import AsyncStorage from '@react-native-async-storage/async-storage';

const AUDIO_OUTPUT_OPTIONS: { value: AudioOutputMode; label: string; desc: string }[] = [
  { value: 'speaker', label: 'Speaker', desc: 'Speakerphone (Loudspeaker)' },
  { value: 'earpiece', label: 'Earpiece', desc: 'Phone Receiver / Earpiece' },
  { value: 'bluetooth', label: 'Bluetooth', desc: 'Bluetooth / Wired Headset' },
  { value: 'auto', label: 'Auto', desc: 'System Default' },
];

const VIDEO_QUALITY_OPTIONS: { value: VideoQualityMode; label: string; desc: string }[] = [
  { value: 'auto', label: 'Auto', desc: 'Optimized for your network' },
  { value: 'hd', label: 'HD 720p', desc: 'High definition (720p @ 30fps)' },
  { value: 'sd', label: 'SD 360p', desc: 'Standard definition (saves data)' },
];

interface SettingsPanelProps {
  service: MediasoupService | null;
}

const CORE_LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'en-IN', label: 'English (India)' },
  { code: 'ha', label: 'Hausa' },
  { code: 'yo', label: 'Yoruba' },
  { code: 'ig', label: 'Igbo' },
  // Indian Official & Regional Languages (Deepgram Nova-3)
  { code: 'hi', label: 'Hindi' },
  { code: 'bn', label: 'Bengali' },
  { code: 'gu', label: 'Gujarati' },
  { code: 'kn', label: 'Kannada' },
  { code: 'ml', label: 'Malayalam' },
  { code: 'mr', label: 'Marathi' },
  { code: 'pa', label: 'Punjabi' },
  { code: 'ta', label: 'Tamil' },
  { code: 'te', label: 'Telugu' },
  { code: 'ur', label: 'Urdu' },
  // Global Deepgram Nova-3 Languages
  { code: 'ar', label: 'Arabic' },
  { code: 'be', label: 'Belarusian' },
  { code: 'bs', label: 'Bosnian' },
  { code: 'bg', label: 'Bulgarian' },
  { code: 'ca', label: 'Catalan' },
  { code: 'zh', label: 'Chinese' },
  { code: 'hr', label: 'Croatian' },
  { code: 'cs', label: 'Czech' },
  { code: 'da', label: 'Danish' },
  { code: 'nl', label: 'Dutch' },
  { code: 'et', label: 'Estonian' },
  { code: 'fi', label: 'Finnish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'el', label: 'Greek' },
  { code: 'hu', label: 'Hungarian' },
  { code: 'id', label: 'Indonesian' },
  { code: 'it', label: 'Italian' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
  { code: 'lv', label: 'Latvian' },
  { code: 'lt', label: 'Lithuanian' },
  { code: 'ms', label: 'Malay' },
  { code: 'no', label: 'Norwegian' },
  { code: 'pl', label: 'Polish' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'ro', label: 'Romanian' },
  { code: 'ru', label: 'Russian' },
  { code: 'sr', label: 'Serbian' },
  { code: 'sk', label: 'Slovak' },
  { code: 'es', label: 'Spanish' },
  { code: 'sv', label: 'Swedish' },
  { code: 'tl', label: 'Tagalog' },
  { code: 'th', label: 'Thai' },
  { code: 'tr', label: 'Turkish' },
  { code: 'uk', label: 'Ukrainian' },
  { code: 'vi', label: 'Vietnamese' },
];

const CAPTION_LANGUAGES = [
  { code: 'original', label: 'Original' },
  ...CORE_LANGUAGES.filter((l) => l.code !== 'en-IN'),
];

const SPOKEN_LANGUAGES = [
  { code: 'auto', label: 'Auto-detect' },
  ...CORE_LANGUAGES,
];

export const SettingsPanel: React.FC<SettingsPanelProps> = ({ service }) => {
  const setActivePane = useMeetingStore(state => state.setActivePane);
  const theme = useMeetingStore(state => state.theme);
  const degradationStage = useMeetingStore(state => state.degradationStage);
  const isCaptionsEnabled = useMeetingStore(state => state.isCaptionsEnabled);
  const setIsCaptionsEnabled = useMeetingStore(state => state.setIsCaptionsEnabled);
  const translationLanguage = useMeetingStore(state => state.translationLanguage);
  const setTranslationLanguage = useMeetingStore(state => state.setTranslationLanguage);
  const setCaptionLanguage = useMeetingStore(state => state.setCaptionLanguage);
  const spokenLanguage = useMeetingStore(state => state.spokenLanguage);
  const setSpokenLanguage = useMeetingStore(state => state.setSpokenLanguage);
  const isVoiceTranslationEnabled = useMeetingStore(state => state.isVoiceTranslationEnabled);
  const setIsVoiceTranslationEnabled = useMeetingStore(state => state.setIsVoiceTranslationEnabled);
  const isHost = useMeetingStore(state => state.isHost);
  const currentUserRole = useMeetingStore(state => state.currentUserRole);
  const bypassWaitingRoom = useMeetingStore(state => state.bypassWaitingRoom);
  const waitingRoom = useMeetingStore(state => state.waitingRoom);
  const canManageWaitingRoom =
    isHost || currentUserRole === 'host' || currentUserRole === 'co-host';

  const handleToggleWaitingRoom = (enabled: boolean) => {
    const nextBypass = !enabled;
    useMeetingStore.getState().setRoomSettings({ bypassWaitingRoom: nextBypass });
    service?.updateRoomSettings({
      bypassWaitingRoom: nextBypass,
      waitingRoomEnabled: enabled,
    });
  };

  const tokens = meetingThemeTokens[theme];
  const styles = getStyles(tokens);

  const chatNotificationSound = useSettingsStore(state => state.chatNotificationSound);
  const setChatNotificationSound = useSettingsStore(state => state.setChatNotificationSound);
  const chatToastEnabled = useSettingsStore(state => state.chatToastEnabled);
  const setChatToastEnabled = useSettingsStore(state => state.setChatToastEnabled);
  const audioOutputMode = useSettingsStore(state => state.audioOutputMode);
  const setAudioOutputMode = useSettingsStore(state => state.setAudioOutputMode);
  const videoQualityMode = useSettingsStore(state => state.videoQualityMode);
  const setVideoQualityMode = useSettingsStore(state => state.setVideoQualityMode);

  const insets = useSafeAreaInsets();
  const safeBottom = Platform.OS === 'android' ? Math.max(insets.bottom, 24) : insets.bottom;

  const handleSwitchCamera = () => {
    if (service) {
      service.switchCamera();
    }
  };

  const handleSelectAudioOutput = (mode: AudioOutputMode) => {
    setAudioOutputMode(mode);
    if (service) {
      service.setAudioOutput(mode);
    } else if (Platform.OS !== 'web') {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const InCallManager = require('react-native-incall-manager')?.default;
        if (InCallManager) {
          if (mode === 'speaker') {
            InCallManager.setForceSpeakerphoneOn?.(true);
            InCallManager.chooseAudioRoute?.('SPEAKER_PHONE');
          } else if (mode === 'earpiece') {
            InCallManager.setForceSpeakerphoneOn?.(false);
            InCallManager.chooseAudioRoute?.('EARPIECE');
          } else if (mode === 'bluetooth') {
            InCallManager.setForceSpeakerphoneOn?.(null);
            InCallManager.chooseAudioRoute?.('BLUETOOTH');
          } else {
            InCallManager.setForceSpeakerphoneOn?.(null);
          }
        }
      } catch (_) {}
    }
  };

  const handleCycleAudioOutput = () => {
    const idx = AUDIO_OUTPUT_OPTIONS.findIndex(o => o.value === audioOutputMode);
    const next = AUDIO_OUTPUT_OPTIONS[(idx + 1) % AUDIO_OUTPUT_OPTIONS.length];
    handleSelectAudioOutput(next.value);
  };

  const handleSelectVideoQuality = (mode: VideoQualityMode) => {
    setVideoQualityMode(mode);
    if (service) {
      void service.setVideoQuality(mode);
    }
  };

  const handleCycleVideoQuality = () => {
    const idx = VIDEO_QUALITY_OPTIONS.findIndex(o => o.value === videoQualityMode);
    const next = VIDEO_QUALITY_OPTIONS[(idx + 1) % VIDEO_QUALITY_OPTIONS.length];
    handleSelectVideoQuality(next.value);
  };

  const currentAudioOutputMeta =
    AUDIO_OUTPUT_OPTIONS.find(o => o.value === audioOutputMode) || AUDIO_OUTPUT_OPTIONS[0];
  const currentVideoQualityMeta =
    VIDEO_QUALITY_OPTIONS.find(o => o.value === videoQualityMode) || VIDEO_QUALITY_OPTIONS[0];

  const handleSelectTranslationLang = (code: string) => {
    if (!isCaptionsEnabled) {
      setIsCaptionsEnabled(true);
    }
    setTranslationLanguage(code);
    setCaptionLanguage(code);
    service?.setCaptionLanguage(code);
    AsyncStorage.setItem('@konn3ct_translation_language', code).catch(() => {});
  };

  const handleSelectSpokenLang = (code: string) => {
    setSpokenLanguage(code);
    service?.setSpokenLanguage(code);
    AsyncStorage.setItem('@konn3ct_spoken_language', code).catch(() => {});
  };

  const handleToggleVoiceTranslation = (enabled: boolean) => {
    setIsVoiceTranslationEnabled(enabled);
    if (enabled && (!translationLanguage || translationLanguage === 'original')) {
      handleSelectTranslationLang('en');
    }
  };

  const handleToggleAudioOnly = (enabled: boolean) => {
    if (enabled) {
      service?.enterAudioOnlyMode('Low bandwidth mode enabled');
    } else {
      service?.exitAudioOnlyMode();
    }
  };

  const handleToggleTranscriptOnly = (enabled: boolean) => {
    if (enabled) {
      service?.enterTranscriptOnlyMode(true, 'Transcript-Only Mode enabled manually');
    } else {
      service?.exitTranscriptOnlyMode();
    }
  };

  return (
    <View style={styles.container}>
      <View style={styles.dragIndicatorContainer}>
        <View style={styles.dragIndicator} />
      </View>
      
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <View style={styles.headerIconWrapper}>
            <Settings size={22} color={tokens.primary} />
          </View>
          <Text style={styles.headerTitle}>Settings</Text>
        </View>
        <TouchableOpacity onPress={() => setActivePane('none')} style={styles.closeBtn}>
          <X size={20} color={tokens.textMuted} />
        </TouchableOpacity>
      </View>

      <ScrollView style={styles.scrollContent} contentContainerStyle={[styles.scrollInner, { paddingBottom: safeBottom + 40 }]}>
        {canManageWaitingRoom && (
          <View style={styles.section} testID="settings-waiting-room-section">
            <Text style={styles.sectionTitle}>WAITING ROOM (HOST)</Text>
            <View style={styles.cardGroup}>
              <View style={styles.settingRow}>
                <View style={styles.settingInfo}>
                  <View
                    style={[
                      styles.iconWrapper,
                      { backgroundColor: !bypassWaitingRoom ? tokens.bgActiveBadge : tokens.border },
                    ]}
                  >
                    <Shield
                      size={20}
                      color={!bypassWaitingRoom ? tokens.primary : tokens.textSecondary}
                    />
                  </View>
                  <View style={styles.textContainer}>
                    <Text style={styles.settingTitle}>Enable Waiting Room</Text>
                    <Text style={styles.settingDesc}>
                      {!bypassWaitingRoom
                        ? 'Guests & attendees wait for host approval to enter'
                        : 'Off — anyone with the link enters immediately'}
                    </Text>
                  </View>
                </View>
                <Switch
                  value={!bypassWaitingRoom}
                  onValueChange={handleToggleWaitingRoom}
                  trackColor={{ false: tokens.border, true: tokens.primary }}
                  thumbColor="#fff"
                  accessibilityLabel="Toggle waiting room"
                  testID="settings-waiting-room-switch"
                />
              </View>

              {waitingRoom.length > 0 && (
                <>
                  <View style={styles.divider} />
                  <TouchableOpacity
                    style={styles.settingRow}
                    activeOpacity={0.75}
                    onPress={() => setActivePane('participants')}
                    testID="settings-open-waiting-room-btn"
                  >
                    <View style={styles.settingInfo}>
                      <View style={styles.textContainer}>
                        <Text style={[styles.settingTitle, { color: tokens.primary }]}>
                          {waitingRoom.length} {waitingRoom.length === 1 ? 'person' : 'people'} waiting
                        </Text>
                        <Text style={styles.settingDesc}>
                          Tap to review, admit, or deny waiting participants
                        </Text>
                      </View>
                    </View>
                  </TouchableOpacity>
                </>
              )}
            </View>
          </View>
        )}
        
        {/* Notifications Settings */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>NOTIFICATIONS</Text>
          
          <View style={styles.cardGroup}>
            <View style={styles.settingRow}>
              <View style={styles.settingInfo}>
                <View style={[styles.iconWrapper, { backgroundColor: tokens.border }]}>
                  <Volume2 size={20} color={tokens.textSecondary} />
                </View>
                <View style={styles.textContainer}>
                  <Text style={styles.settingTitle}>Notification Sound</Text>
                  <Text style={styles.settingDesc}>Play a chime when a new message arrives</Text>
                </View>
              </View>
              <Switch
                value={chatNotificationSound}
                onValueChange={setChatNotificationSound}
                trackColor={{ false: tokens.border, true: tokens.primary }}
                thumbColor="#fff"
                accessibilityLabel="Toggle chat notification sound"
              />
            </View>

            <View style={styles.divider} />

            <View style={styles.settingRow}>
              <View style={styles.settingInfo}>
                <View style={[styles.iconWrapper, { backgroundColor: tokens.border }]}>
                  <MessageSquare size={20} color={tokens.textSecondary} />
                </View>
                <View style={styles.textContainer}>
                  <Text style={styles.settingTitle}>Chat Toast</Text>
                  <Text style={styles.settingDesc}>Show a pop-up banner for new messages</Text>
                </View>
              </View>
              <Switch
                value={chatToastEnabled}
                onValueChange={setChatToastEnabled}
                trackColor={{ false: tokens.border, true: tokens.primary }}
                thumbColor="#fff"
                accessibilityLabel="Toggle chat toast notifications"
              />
            </View>
          </View>
        </View>

        {/* Captions & Multi-Language Translation */}
        {APP_CONFIG.SHOW_AI_INTELLIGENCE && (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>CAPTIONS & TRANSLATION</Text>
            <View style={styles.cardGroup}>
              <View style={styles.settingRow}>
                <View style={styles.settingInfo}>
                  <View style={[styles.iconWrapper, { backgroundColor: tokens.border }]}>
                    <MessageSquare size={20} color={isCaptionsEnabled ? tokens.primary : tokens.textSecondary} />
                  </View>
                  <View style={styles.textContainer}>
                    <Text style={styles.settingTitle}>Live Captions</Text>
                    <Text style={styles.settingDesc}>
                      Show real-time speech captions on screen
                    </Text>
                  </View>
                </View>
                <Switch
                  value={isCaptionsEnabled}
                  onValueChange={setIsCaptionsEnabled}
                  trackColor={{ false: tokens.border, true: tokens.primary }}
                  thumbColor="#fff"
                  accessibilityLabel="Toggle live captions"
                  testID="live-captions-switch"
                />
              </View>

              <View style={styles.dividerFull} />

              <View style={styles.langBlock}>
                <View style={styles.langHeaderRow}>
                  <Globe size={16} color={tokens.primary} />
                  <Text style={styles.settingTitle}>Translate Captions Into</Text>
                </View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.langPillsRow}>
                  {CAPTION_LANGUAGES.map(lang => {
                    const active = translationLanguage === lang.code;
                    return (
                      <TouchableOpacity
                        key={lang.code}
                        style={[styles.langPill, active && styles.langPillActive]}
                        onPress={() => handleSelectTranslationLang(lang.code)}
                        testID={`caption-lang-${lang.code}`}
                      >
                        <Text style={[styles.langPillText, active && styles.langPillTextActive]}>
                          {lang.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              </View>

              <View style={styles.dividerFull} />

              <View style={styles.langBlock}>
                <View style={styles.langHeaderRow}>
                  <Globe size={16} color={tokens.textSecondary} />
                  <Text style={styles.settingTitle}>My Spoken Language</Text>
                </View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.langPillsRow}>
                  {SPOKEN_LANGUAGES.map(lang => {
                    const active = spokenLanguage === lang.code;
                    return (
                      <TouchableOpacity
                        key={lang.code}
                        style={[styles.langPill, active && styles.langPillActive]}
                        onPress={() => handleSelectSpokenLang(lang.code)}
                        testID={`spoken-lang-${lang.code}`}
                      >
                        <Text style={[styles.langPillText, active && styles.langPillTextActive]}>
                          {lang.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
                <Text style={[styles.settingDesc, { marginTop: 8 }]}>
                  Auto-detect supports English, Hindi, Spanish, French, German, Italian, Japanese, Dutch, Portuguese, and Russian. For other regional or local languages (e.g., Tamil, Bengali, Yoruba), select your spoken language directly.
                </Text>
              </View>

              <View style={styles.dividerFull} />

              <View style={styles.settingRow}>
                <View style={styles.settingInfo}>
                  <View style={[styles.iconWrapper, { backgroundColor: tokens.border }]}>
                    <Volume2 size={20} color={isVoiceTranslationEnabled ? tokens.primary : tokens.textSecondary} />
                  </View>
                  <View style={styles.textContainer}>
                    <Text style={styles.settingTitle}>Translate to Speech (Voice Interpreter)</Text>
                    <Text style={styles.settingDesc}>
                      Speaks translated captions aloud in your selected language
                    </Text>
                  </View>
                </View>
                <Switch
                  value={isVoiceTranslationEnabled}
                  onValueChange={handleToggleVoiceTranslation}
                  trackColor={{ false: tokens.border, true: tokens.primary }}
                  thumbColor="#fff"
                  accessibilityLabel="Toggle live voice translation"
                  testID="voice-translation-switch"
                />
              </View>
            </View>
          </View>
        )}

        {/* Network & Survival Modes */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>BANDWIDTH & SURVIVAL MODES</Text>
          <View style={styles.cardGroup}>
            <View style={styles.settingRow}>
              <View style={styles.settingInfo}>
                <View style={[styles.iconWrapper, { backgroundColor: tokens.border }]}>
                  <Wifi size={20} color={tokens.textSecondary} />
                </View>
                <View style={styles.textContainer}>
                  <Text style={styles.settingTitle}>Audio-Only (Low Data)</Text>
                  <Text style={styles.settingDesc}>Pause incoming & outgoing video to save data</Text>
                </View>
              </View>
              <Switch
                value={degradationStage === 'audio_only'}
                onValueChange={handleToggleAudioOnly}
                trackColor={{ false: tokens.border, true: tokens.primary }}
                thumbColor="#fff"
                testID="audio-only-mode-switch"
              />
            </View>

            {APP_CONFIG.SHOW_AI_INTELLIGENCE && (
              <>
                <View style={styles.divider} />

                <View style={styles.settingRow}>
                  <View style={styles.settingInfo}>
                    <View style={[styles.iconWrapper, { backgroundColor: tokens.border }]}>
                      <MessageSquare size={20} color={tokens.textSecondary} />
                    </View>
                    <View style={styles.textContainer}>
                      <Text style={styles.settingTitle}>Transcript-Only Survival Mode</Text>
                      <Text style={styles.settingDesc}>Ultra-low bandwidth live text captions only</Text>
                    </View>
                  </View>
                  <Switch
                    value={degradationStage === 'transcript_only'}
                    onValueChange={handleToggleTranscriptOnly}
                    trackColor={{ false: tokens.border, true: tokens.primary }}
                    thumbColor="#fff"
                    testID="transcript-only-mode-switch"
                  />
                </View>
              </>
            )}
          </View>
        </View>

        {/* Device Settings */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>DEVICE</Text>
          
          <View style={styles.cardGroup}>
            <View style={styles.settingRow}>
              <View style={styles.settingInfo}>
                <View style={[styles.iconWrapper, { backgroundColor: tokens.bgActiveBadge }]}>
                  <Camera size={20} color={tokens.primary} />
                </View>
                <View style={styles.textContainer}>
                  <Text style={styles.settingTitle}>Switch Camera</Text>
                  <Text style={styles.settingDesc}>Flip between front and rear</Text>
                </View>
              </View>
              <TouchableOpacity style={styles.actionBtn} onPress={handleSwitchCamera}>
                <Text style={styles.actionBtnText}>Flip</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.divider} />

            <View style={styles.expandableSettingBlock}>
              <TouchableOpacity
                style={styles.settingRow}
                activeOpacity={0.75}
                onPress={handleCycleAudioOutput}
                testID="audio-output-cycle-btn"
              >
                <View style={styles.settingInfo}>
                  <View style={[styles.iconWrapper, { backgroundColor: tokens.bgActiveBadge }]}>
                    <Volume2 size={20} color={tokens.primary} />
                  </View>
                  <View style={styles.textContainer}>
                    <Text style={styles.settingTitle}>Audio Output</Text>
                    <Text style={styles.settingDesc}>{currentAudioOutputMeta.desc}</Text>
                  </View>
                </View>
                <View style={styles.actionBtn}>
                  <Text style={styles.actionBtnText}>{currentAudioOutputMeta.label}</Text>
                </View>
              </TouchableOpacity>

              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.inlineOptionPillsRow}
              >
                {AUDIO_OUTPUT_OPTIONS.map(opt => {
                  const active = audioOutputMode === opt.value;
                  return (
                    <TouchableOpacity
                      key={opt.value}
                      style={[styles.langPill, active && styles.langPillActive]}
                      onPress={() => handleSelectAudioOutput(opt.value)}
                      testID={`audio-output-${opt.value}`}
                    >
                      <Text style={[styles.langPillText, active && styles.langPillTextActive]}>
                        {opt.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>
          </View>
        </View>

        {/* Video Quality Settings */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>QUALITY</Text>
          
          <View style={styles.cardGroup}>
            <View style={styles.expandableSettingBlock}>
              <TouchableOpacity
                style={styles.settingRow}
                activeOpacity={0.75}
                onPress={handleCycleVideoQuality}
                testID="hd-video-cycle-btn"
              >
                <View style={styles.settingInfo}>
                  <View style={[styles.iconWrapper, { backgroundColor: tokens.bgActiveBadge }]}>
                    <Video size={20} color={tokens.primary} />
                  </View>
                  <View style={styles.textContainer}>
                    <Text style={styles.settingTitle}>HD Video</Text>
                    <Text style={styles.settingDesc}>{currentVideoQualityMeta.desc}</Text>
                  </View>
                </View>
                <View style={styles.actionBtn}>
                  <Text style={styles.actionBtnText}>{currentVideoQualityMeta.label}</Text>
                </View>
              </TouchableOpacity>

              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.inlineOptionPillsRow}
              >
                {VIDEO_QUALITY_OPTIONS.map(opt => {
                  const active = videoQualityMode === opt.value;
                  return (
                    <TouchableOpacity
                      key={opt.value}
                      style={[styles.langPill, active && styles.langPillActive]}
                      onPress={() => handleSelectVideoQuality(opt.value)}
                      testID={`video-quality-${opt.value}`}
                    >
                      <Text style={[styles.langPillText, active && styles.langPillTextActive]}>
                        {opt.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>
          </View>
        </View>

      </ScrollView>
    </View>
  );
};

const getStyles = (t: any) => StyleSheet.create({
  container: {
    position: 'absolute',
    bottom: 0, left: 0, right: 0,
    height: '75%',
    backgroundColor: t.bgElevated,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    shadowColor: '#000', shadowOffset: { width: 0, height: -5 }, shadowOpacity: t.shadowOpacity, shadowRadius: 15, elevation: 10,
    zIndex: 100,
  },
  dragIndicatorContainer: {
    alignItems: 'center',
    paddingTop: 12,
    paddingBottom: 8,
  },
  dragIndicator: {
    width: 48,
    height: 5,
    backgroundColor: t.border,
    borderRadius: 3,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingBottom: 16,
    borderBottomWidth: 1,
    borderBottomColor: t.border,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  headerIconWrapper: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: t.bgActiveBadge,
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerTitle: {
    color: t.textPrimary,
    fontSize: 20,
    fontWeight: 'bold',
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: t.bg,
    justifyContent: 'center',
    alignItems: 'center',
  },
  scrollContent: {
    flex: 1,
  },
  scrollInner: {
    padding: 20,
  },
  section: {
    marginBottom: 24,
  },
  sectionTitle: {
    color: t.textMuted,
    fontSize: 13,
    fontWeight: 'bold',
    letterSpacing: 0.8,
    marginBottom: 10,
    marginLeft: 8,
  },
  cardGroup: {
    backgroundColor: t.bg,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: t.border,
    overflow: 'hidden',
  },
  settingRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
  },
  divider: {
    height: 1,
    backgroundColor: t.border,
    marginLeft: 72,
  },
  dividerFull: {
    height: 1,
    backgroundColor: t.border,
  },
  settingInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
  },
  iconWrapper: {
    width: 44,
    height: 44,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 16,
  },
  textContainer: {
    flex: 1,
    paddingRight: 12,
  },
  settingTitle: {
    color: t.textPrimary,
    fontSize: 16,
    fontWeight: 'bold',
    marginBottom: 4,
  },
  settingDesc: {
    color: t.textMuted,
    fontSize: 13,
    lineHeight: 18,
  },
  langBlock: {
    padding: 16,
  },
  langHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 10,
  },
  langPillsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  expandableSettingBlock: {
    paddingBottom: 14,
  },
  inlineOptionPillsRow: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 16,
  },
  langPill: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 16,
    backgroundColor: t.bgElevated,
    borderWidth: 1,
    borderColor: t.border,
  },
  langPillActive: {
    backgroundColor: t.primary,
    borderColor: t.primary,
  },
  langPillText: {
    color: t.textSecondary,
    fontSize: 13,
    fontWeight: '600',
  },
  langPillTextActive: {
    color: '#fff',
  },
  actionBtn: {
    backgroundColor: t.primary,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 20,
    shadowColor: t.primary,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 2,
  },
  actionBtnText: {
    color: '#fff',
    fontWeight: 'bold',
    fontSize: 14,
  },
  badge: {
    backgroundColor: t.border,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 12,
  },
  badgeText: {
    color: t.textMuted,
    fontSize: 12,
    fontWeight: 'bold',
  }
});
