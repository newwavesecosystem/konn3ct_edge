import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  Platform,
  Animated,
  Keyboard,
  ActivityIndicator,
} from 'react-native';
import { Sparkles, Bot, User, Send, X } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMeetingStore } from '../../store/useMeetingStore';
import { useAuthStore } from '../../store/useAuthStore';
import { MediasoupService, SIGNAL_SERVER_DOMAIN } from '../../webrtc/MediasoupService';
import { meetingThemeTokens } from '../../theme/meetingTheme';
import { useResponsiveLayout } from '../../hooks/useResponsiveLayout';

export interface AIChatPanelProps {
  service: MediasoupService | null;
  roomSlug: string;
  userName: string;
}

export const AI_COMMON_QUESTIONS = [
  'Summarize the meeting so far',
  'Has my name been mentioned?',
  'What are the action items?',
  'What was the last decision made?',
];

export const AIChatPanel: React.FC<AIChatPanelProps> = ({
  service,
  roomSlug,
  userName,
}) => {
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  const aiMessages = useMeetingStore((s) => s.aiMessages);
  const addAiMessage = useMeetingStore((s) => s.addAiMessage);
  const setActivePane = useMeetingStore((s) => s.setActivePane);
  const theme = useMeetingStore((s) => s.theme);
  const tokens = meetingThemeTokens[theme];
  const styles = getStyles(tokens);

  const insets = useSafeAreaInsets();
  const safeBottom = Platform.OS === 'android' ? Math.max(insets.bottom, 24) : insets.bottom;
  const { isTablet } = useResponsiveLayout();

  const scrollViewRef = useRef<ScrollView>(null);
  const keyboardHeightAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, (e) => {
      Animated.timing(keyboardHeightAnim, {
        toValue: e.endCoordinates.height,
        duration: e.duration || 250,
        useNativeDriver: false,
      }).start();
    });
    const hideSub = Keyboard.addListener(hideEvent, (e) => {
      Animated.timing(keyboardHeightAnim, {
        toValue: 0,
        duration: e.duration || 250,
        useNativeDriver: false,
      }).start();
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [keyboardHeightAnim]);

  useEffect(() => {
    const t = setTimeout(() => {
      scrollViewRef.current?.scrollToEnd({ animated: true });
    }, 60);
    return () => clearTimeout(t);
  }, [aiMessages.length, isLoading]);

  const askKonn3ctAI = async (question: string) => {
    const userMsg = question.trim();
    if (!userMsg || isLoading) return;

    const effectiveName = (userName || 'Unknown').trim() || 'Unknown';
    const promptForAI =
      userMsg.toLowerCase() === 'has my name been mentioned?'
        ? `Has my name (${effectiveName}) or my first/last name been mentioned by other participants in the meeting? Please do not count speaker labels where I was the one speaking. If my name was mentioned, list who mentioned me, when, and explain in detail what topic, question, or task my name was mentioned for.`
        : userMsg;

    addAiMessage({
      id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      content: userMsg,
      timestamp: Date.now(),
    });
    setInput('');
    setIsLoading(true);

    try {
      const sessionToken =
        service?.getSessionToken?.() ||
        useAuthStore.getState().token;

      const res = await fetch(
        `https://${SIGNAL_SERVER_DOMAIN}/api/ai/chat/${encodeURIComponent(roomSlug)}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
          },
          body: JSON.stringify({
            question: promptForAI,
            userName: effectiveName,
          }),
        }
      );

      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.answer) {
        addAiMessage({
          id: `ai-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: 'ai',
          content: String(data.answer),
          timestamp: Date.now(),
        });
      } else {
        addAiMessage({
          id: `ai-err-${Date.now()}`,
          role: 'ai',
          content: data?.error || data?.message || 'Sorry, I encountered an error processing your request.',
          timestamp: Date.now(),
        });
      }
    } catch (_err) {
      addAiMessage({
        id: `ai-net-${Date.now()}`,
        role: 'ai',
        content: 'Sorry, I am unable to reach Konn3ct AI right now. Please try again.',
        timestamp: Date.now(),
      });
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <Animated.View
      style={[
        styles.container,
        isTablet && styles.tabletContainer,
        { bottom: keyboardHeightAnim },
      ]}
      testID="ai-chat-panel"
    >
      {/* Header */}
      <View style={styles.header}>
        <View style={styles.headerTitleRow}>
          <View style={styles.aiBadgeIcon}>
            <Sparkles size={16} color={tokens.primary} />
          </View>
          <View>
            <Text style={styles.title}>Konn3ct AI</Text>
            <Text style={styles.subtitle}>Your in-meeting assistant</Text>
          </View>
        </View>
        <TouchableOpacity
          onPress={() => setActivePane('none')}
          style={styles.closeBtn}
          testID="ai-chat-close-btn"
        >
          <X size={20} color={tokens.textSecondary} />
        </TouchableOpacity>
      </View>

      {/* Messages */}
      <ScrollView
        ref={scrollViewRef}
        style={styles.messagesList}
        contentContainerStyle={styles.messagesContent}
        keyboardShouldPersistTaps="handled"
      >
        {aiMessages.map((msg) => {
          const isUser = msg.role === 'user';
          return (
            <View
              key={msg.id}
              style={[styles.messageRow, isUser ? styles.messageRowUser : styles.messageRowAi]}
            >
              <View style={[styles.avatarCircle, isUser ? styles.avatarUser : styles.avatarAi]}>
                {isUser ? (
                  <User size={14} color={tokens.textSecondary} />
                ) : (
                  <Bot size={14} color={tokens.primary} />
                )}
              </View>
              <View
                style={[
                  styles.bubble,
                  isUser ? styles.bubbleUser : styles.bubbleAi,
                ]}
              >
                <Text
                  style={[
                    styles.bubbleText,
                    isUser ? styles.bubbleTextUser : styles.bubbleTextAi,
                  ]}
                  selectable
                >
                  {msg.content}
                </Text>
              </View>
            </View>
          );
        })}

        {isLoading && (
          <View style={[styles.messageRow, styles.messageRowAi]}>
            <View style={[styles.avatarCircle, styles.avatarAi]}>
              <ActivityIndicator size="small" color={tokens.primary} />
            </View>
            <View style={[styles.bubble, styles.bubbleAi]}>
              <Text style={styles.thinkingText}>Thinking...</Text>
            </View>
          </View>
        )}
      </ScrollView>

      {/* Quick Prompts + Input */}
      <View style={[styles.footer, { paddingBottom: safeBottom + 10 }]}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.quickPromptsRow}
          keyboardShouldPersistTaps="handled"
        >
          {AI_COMMON_QUESTIONS.map((q) => (
            <TouchableOpacity
              key={q}
              style={styles.quickPromptChip}
              disabled={isLoading}
              onPress={() => askKonn3ctAI(q)}
              activeOpacity={0.75}
            >
              <Text style={styles.quickPromptText}>{q}</Text>
            </TouchableOpacity>
          ))}
        </ScrollView>

        <View style={styles.inputRow}>
          <TextInput
            style={styles.input}
            value={input}
            onChangeText={setInput}
            placeholder="Ask Konn3ct AI..."
            placeholderTextColor={tokens.textMuted}
            editable={!isLoading}
            returnKeyType="send"
            onSubmitEditing={() => askKonn3ctAI(input)}
            testID="ai-chat-input"
          />
          <TouchableOpacity
            style={[
              styles.sendBtn,
              (!input.trim() || isLoading) && styles.sendBtnDisabled,
            ]}
            disabled={!input.trim() || isLoading}
            onPress={() => askKonn3ctAI(input)}
            testID="ai-chat-send-btn"
          >
            <Send size={16} color="#ffffff" />
          </TouchableOpacity>
        </View>
      </View>
    </Animated.View>
  );
};

const getStyles = (t: any) =>
  StyleSheet.create({
    container: {
      position: 'absolute',
      left: 0,
      right: 0,
      height: '78%',
      backgroundColor: t.bgElevated,
      borderTopLeftRadius: 20,
      borderTopRightRadius: 20,
      borderTopWidth: 1,
      borderColor: t.borderStrong,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: -4 },
      shadowOpacity: 0.18,
      shadowRadius: 12,
      elevation: 18,
      zIndex: 60,
      overflow: 'hidden',
    },
    tabletContainer: {
      left: undefined,
      right: 12,
      top: 72,
      bottom: 92,
      height: undefined,
      width: 380,
      borderRadius: 18,
      borderWidth: 1,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 16,
      paddingVertical: 14,
      borderBottomWidth: 1,
      borderBottomColor: t.border,
      backgroundColor: t.bgSurface,
    },
    headerTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    aiBadgeIcon: {
      width: 34,
      height: 34,
      borderRadius: 17,
      backgroundColor: t.primarySoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    title: {
      fontSize: 15,
      fontWeight: '700',
      color: t.textPrimary,
    },
    subtitle: {
      fontSize: 11,
      color: t.textMuted,
    },
    closeBtn: {
      padding: 6,
      borderRadius: 16,
      backgroundColor: t.iconBtnBg,
    },
    messagesList: {
      flex: 1,
      backgroundColor: t.bgElevated,
    },
    messagesContent: {
      padding: 14,
      gap: 12,
    },
    messageRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 8,
    },
    messageRowUser: {
      flexDirection: 'row-reverse',
    },
    messageRowAi: {
      flexDirection: 'row',
    },
    avatarCircle: {
      width: 28,
      height: 28,
      borderRadius: 14,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 2,
    },
    avatarUser: {
      backgroundColor: t.bgHover,
    },
    avatarAi: {
      backgroundColor: t.primarySoft,
    },
    bubble: {
      maxWidth: '82%',
      paddingHorizontal: 13,
      paddingVertical: 9,
      borderRadius: 16,
    },
    bubbleUser: {
      backgroundColor: t.primary,
      borderTopRightRadius: 4,
    },
    bubbleAi: {
      backgroundColor: t.bgSurface,
      borderWidth: 1,
      borderColor: t.border,
      borderTopLeftRadius: 4,
    },
    bubbleText: {
      fontSize: 13.5,
      lineHeight: 19,
    },
    bubbleTextUser: {
      color: '#ffffff',
    },
    bubbleTextAi: {
      color: t.textPrimary,
    },
    thinkingText: {
      fontSize: 13,
      color: t.textMuted,
      fontStyle: 'italic',
    },
    footer: {
      borderTopWidth: 1,
      borderTopColor: t.border,
      backgroundColor: t.bgSurface,
      paddingTop: 10,
      paddingHorizontal: 12,
      gap: 10,
    },
    quickPromptsRow: {
      gap: 8,
      paddingRight: 8,
    },
    quickPromptChip: {
      paddingHorizontal: 11,
      paddingVertical: 6,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: t.borderStrong,
      backgroundColor: t.bgElevated,
    },
    quickPromptText: {
      fontSize: 11.5,
      fontWeight: '600',
      color: t.textSecondary,
    },
    inputRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    input: {
      flex: 1,
      backgroundColor: t.inputBg,
      color: t.textPrimary,
      borderWidth: 1,
      borderColor: t.borderStrong,
      borderRadius: 12,
      paddingHorizontal: 13,
      paddingVertical: 10,
      fontSize: 14,
    },
    sendBtn: {
      width: 40,
      height: 40,
      borderRadius: 12,
      backgroundColor: t.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    sendBtnDisabled: {
      opacity: 0.45,
    },
  });
