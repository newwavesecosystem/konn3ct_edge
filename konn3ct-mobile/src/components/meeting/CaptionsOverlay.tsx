import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, Animated, TouchableOpacity } from 'react-native';
import { Globe, Volume2, VolumeX, Headphones, X } from 'lucide-react-native';
import { useMeetingStore } from '../../store/useMeetingStore';
import { APP_CONFIG } from '../../config/appConfig';

export const CaptionsOverlay: React.FC = () => {
  const captions = useMeetingStore(state => state.captions);
  const isCaptionsEnabled = useMeetingStore(state => state.isCaptionsEnabled);
  const setIsCaptionsEnabled = useMeetingStore(state => state.setIsCaptionsEnabled);
  const translationLanguage = useMeetingStore(state => state.translationLanguage);
  const setTranslationLanguage = useMeetingStore(state => state.setTranslationLanguage);
  const setCaptionLanguage = useMeetingStore(state => state.setCaptionLanguage);
  const isVoiceTranslationEnabled = useMeetingStore(state => state.isVoiceTranslationEnabled);
  const setIsVoiceTranslationEnabled = useMeetingStore(state => state.setIsVoiceTranslationEnabled);
  const activeInterpretingSpeaker = useMeetingStore(state => state.activeInterpretingSpeaker);
  const [fadeAnim] = useState(new Animated.Value(1));

  // Auto-hide captions after a few seconds of no updates
  useEffect(() => {
    fadeAnim.setValue(1);
    const timeout = setTimeout(() => {
      if (!activeInterpretingSpeaker) {
        Animated.timing(fadeAnim, {
          toValue: 0,
          duration: 500,
          useNativeDriver: true,
        }).start();
      }
    }, 8000);

    return () => clearTimeout(timeout);
  }, [captions, activeInterpretingSpeaker, fadeAnim]);

  if (!APP_CONFIG.SHOW_AI_INTELLIGENCE) return null;
  if (!isCaptionsEnabled) return null;
  if (captions.length === 0 && !activeInterpretingSpeaker) return null;

  const isTranslated = Boolean(translationLanguage && translationLanguage !== 'original');

  const handleToggleVoice = () => {
    const next = !isVoiceTranslationEnabled;
    setIsVoiceTranslationEnabled(next);
    if (next && (!translationLanguage || translationLanguage === 'original')) {
      setTranslationLanguage('en');
      setCaptionLanguage('en');
    }
  };

  return (
    <Animated.View style={[styles.container, { opacity: fadeAnim }]} pointerEvents="box-none">
      <View style={styles.captionsContainer}>
        <View style={styles.headerRow}>
          <View style={styles.headerLeft}>
            <Globe size={13} color="#10b981" />
            <Text style={styles.headerTitle}>
              {isTranslated
                ? `LIVE TRANSLATION (${translationLanguage.toUpperCase()})`
                : 'LIVE CAPTIONS'}
            </Text>
          </View>
          <View style={styles.headerRight}>
            {activeInterpretingSpeaker && (
              <View style={styles.interpretingPill} testID="interpreting-speaker-badge">
                <Headphones size={11} color="#10b981" />
                <Text style={styles.interpretingText} numberOfLines={1}>
                  Interpreting {activeInterpretingSpeaker}...
                </Text>
              </View>
            )}
            <TouchableOpacity
              style={[
                styles.voiceTogglePill,
                isVoiceTranslationEnabled && styles.voiceTogglePillActive,
              ]}
              onPress={handleToggleVoice}
              activeOpacity={0.8}
              testID="caption-voice-toggle"
            >
              {isVoiceTranslationEnabled ? (
                <Volume2 size={12} color="#062e22" />
              ) : (
                <VolumeX size={12} color="rgba(255,255,255,0.8)" />
              )}
              <Text
                style={[
                  styles.voiceToggleText,
                  isVoiceTranslationEnabled && styles.voiceToggleTextActive,
                ]}
              >
                {isVoiceTranslationEnabled ? 'Voice ON' : 'Voice OFF'}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.closeCaptionBtn}
              onPress={() => setIsCaptionsEnabled(false)}
              activeOpacity={0.8}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              testID="disable-captions-overlay-btn"
              accessibilityLabel="Disable captions"
            >
              <X size={13} color="rgba(255,255,255,0.85)" />
            </TouchableOpacity>
          </View>
        </View>
        {captions.map((caption, idx) => (
          <View key={`${caption.userId}-${caption.timestamp}-${idx}`} style={styles.captionRow}>
            <Text style={styles.captionName} numberOfLines={1}>{caption.name}: </Text>
            <Text style={[styles.captionText, !caption.isFinal && styles.captionTextDraft]}>
              {caption.text}
            </Text>
          </View>
        ))}
      </View>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    bottom: 120, // Sit above the toolbar
    left: 16,
    right: 16,
    alignItems: 'center',
    zIndex: 50,
  },
  captionsContainer: {
    backgroundColor: 'rgba(0,0,0,0.78)',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 16,
    width: '100%',
    maxWidth: 500,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 8,
    paddingBottom: 6,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255,255,255,0.1)',
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  headerTitle: {
    color: '#10b981',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  interpretingPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
    backgroundColor: 'rgba(16, 185, 129, 0.2)',
    borderWidth: 1,
    borderColor: 'rgba(16, 185, 129, 0.35)',
    maxWidth: 160,
  },
  interpretingText: {
    color: '#10b981',
    fontSize: 10,
    fontWeight: '600',
  },
  voiceTogglePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  voiceTogglePillActive: {
    backgroundColor: '#10b981',
    borderColor: '#10b981',
  },
  voiceToggleText: {
    color: 'rgba(255,255,255,0.85)',
    fontSize: 10,
    fontWeight: '700',
  },
  voiceToggleTextActive: {
    color: '#062e22',
  },
  closeCaptionBtn: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  captionRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 4,
    flexWrap: 'wrap',
  },
  captionName: {
    color: '#10b981', // brand-green
    fontWeight: 'bold',
    fontSize: 14,
    marginRight: 4,
  },
  captionText: {
    color: 'white',
    fontSize: 14,
    fontWeight: '500',
    flexShrink: 1,
  },
  captionTextDraft: {
    color: 'rgba(255,255,255,0.7)',
    fontStyle: 'italic',
  },
});
