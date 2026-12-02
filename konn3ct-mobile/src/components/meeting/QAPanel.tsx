import React, { useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, ScrollView,
  StyleSheet, Platform, Switch
} from 'react-native';
import { HelpCircle, ThumbsUp, Trash2, MessageSquare, Send, X } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMeetingStore, QAMessage } from '../../store/useMeetingStore';
import { meetingThemeTokens } from '../../theme/meetingTheme';
import { MediasoupService } from '../../webrtc/MediasoupService';

interface QAPanelProps {
  service: MediasoupService | null;
}

export const QAPanel: React.FC<QAPanelProps> = ({ service }) => {
  const qaMessages = useMeetingStore(state => state.qaMessages);
  const setActivePane = useMeetingStore(state => state.setActivePane);
  const currentUserId = useMeetingStore(state => state.currentUserId);
  const isHost = useMeetingStore(state => state.isHost);
  const currentUserRole = useMeetingStore(state => state.currentUserRole);
  const theme = useMeetingStore(state => state.theme);
  const tokens = meetingThemeTokens[theme];
  const styles = getStyles(tokens);

  const insets = useSafeAreaInsets();
  const safeBottom = Platform.OS === 'android' ? Math.max(insets.bottom, 24) : insets.bottom;

  const [questionText, setQuestionText] = useState('');
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [answeringId, setAnsweringId] = useState<string | null>(null);
  const [answerText, setAnswerText] = useState('');

  const canManageQA = isHost || currentUserRole === 'co-host' || currentUserRole === 'moderator';

  const handleAsk = () => {
    const trimmed = questionText.trim();
    if (!trimmed || !service) return;
    service.askQuestion(trimmed, isAnonymous);
    setQuestionText('');
  };

  const handleUpvote = (questionId: string) => {
    service?.upvoteQuestion(questionId);
  };

  const handleDelete = (questionId: string) => {
    service?.deleteQuestion(questionId);
  };

  const handleAnswerSubmit = (questionId: string) => {
    const trimmed = answerText.trim();
    if (!trimmed || !service) return;
    service.answerQuestion(questionId, trimmed);
    setAnsweringId(null);
    setAnswerText('');
  };

  // Sort questions by upvotes descending, then createdAt descending
  const sortedQuestions = [...qaMessages].sort((a, b) => {
    const aVotes = typeof a.upvotes === 'number' ? a.upvotes : (a.upvotedBy?.length || 0);
    const bVotes = typeof b.upvotes === 'number' ? b.upvotes : (b.upvotedBy?.length || 0);
    const diff = bVotes - aVotes;
    if (diff !== 0) return diff;
    const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    return bTime - aTime;
  });

  return (
    <View style={styles.container} testID="qa-panel">
      <View style={styles.header}>
        <View style={styles.headerTitleRow}>
          <HelpCircle size={20} color={tokens.primary} />
          <Text style={styles.title}>Q&A ({qaMessages.length})</Text>
        </View>
        <TouchableOpacity onPress={() => setActivePane('none')} style={styles.closeBtn} testID="close-qa-btn">
          <X size={20} color={tokens.textMuted} />
        </TouchableOpacity>
      </View>

      <ScrollView style={styles.listContainer} contentContainerStyle={{ paddingBottom: 20 }}>
        {sortedQuestions.length === 0 ? (
          <Text style={styles.emptyText}>No questions asked yet. Be the first to ask!</Text>
        ) : (
          sortedQuestions.map((q: QAMessage) => {
            const hasUpvoted = currentUserId ? !!q.upvotedBy?.includes(currentUserId) : false;
            const upvoteCount = typeof q.upvotes === 'number' ? q.upvotes : (q.upvotedBy?.length || 0);
            const canDelete = canManageQA || q.userId === currentUserId;

            return (
              <View key={q.id} style={styles.questionCard} testID={`qa-item-${q.id}`}>
                <View style={styles.questionHeader}>
                  <Text style={styles.authorText}>
                    {q.isAnonymous ? 'Anonymous' : q.name || 'Participant'}
                  </Text>
                  <View style={styles.questionActions}>
                    <TouchableOpacity
                      style={[styles.upvoteBtn, hasUpvoted && styles.upvoteBtnActive]}
                      onPress={() => handleUpvote(q.id)}
                      testID={`qa-upvote-${q.id}`}
                    >
                      <ThumbsUp size={13} color={hasUpvoted ? '#fff' : tokens.primary} />
                      <Text style={[styles.upvoteCount, hasUpvoted && { color: '#fff' }]}>
                        {upvoteCount}
                      </Text>
                    </TouchableOpacity>

                    {canDelete && (
                      <TouchableOpacity
                        style={styles.deleteBtn}
                        onPress={() => handleDelete(q.id)}
                        testID={`qa-delete-${q.id}`}
                      >
                        <Trash2 size={14} color={tokens.danger} />
                      </TouchableOpacity>
                    )}
                  </View>
                </View>

                <Text style={styles.questionBody}>{q.question}</Text>

                {q.answer && (
                  <View style={styles.answersContainer}>
                    <View style={styles.answerBubble}>
                      <Text style={styles.answerAuthor}>{q.answeredBy || 'Host'} (Host)</Text>
                      <Text style={styles.answerBody}>{q.answer}</Text>
                    </View>
                  </View>
                )}

                {canManageQA && (
                  answeringId === q.id ? (
                    <View style={styles.answerInputRow}>
                      <TextInput
                        style={styles.answerInput}
                        placeholder="Write an answer..."
                        placeholderTextColor={tokens.textMuted}
                        value={answerText}
                        onChangeText={setAnswerText}
                        testID={`qa-answer-input-${q.id}`}
                      />
                      <TouchableOpacity
                        style={styles.answerSendBtn}
                        onPress={() => handleAnswerSubmit(q.id)}
                        testID={`qa-answer-submit-${q.id}`}
                      >
                        <Send size={14} color="#fff" />
                      </TouchableOpacity>
                    </View>
                  ) : (
                    <TouchableOpacity
                      style={styles.replyTriggerBtn}
                      onPress={() => { setAnsweringId(q.id); setAnswerText(''); }}
                      testID={`qa-reply-btn-${q.id}`}
                    >
                      <MessageSquare size={12} color={tokens.primary} />
                      <Text style={styles.replyTriggerText}>Answer</Text>
                    </TouchableOpacity>
                  )
                )}
              </View>
            );
          })
        )}
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: safeBottom + 12 }]}>
        <View style={styles.anonRow}>
          <Text style={styles.anonLabel}>Ask anonymously</Text>
          <Switch
            value={isAnonymous}
            onValueChange={setIsAnonymous}
            trackColor={{ false: tokens.border, true: tokens.primary }}
            thumbColor="#fff"
            testID="qa-anonymous-switch"
          />
        </View>
        <View style={styles.askRow}>
          <TextInput
            style={styles.askInput}
            placeholder="Ask a question..."
            placeholderTextColor={tokens.textMuted}
            value={questionText}
            onChangeText={setQuestionText}
            onSubmitEditing={handleAsk}
            testID="qa-question-input"
          />
          <TouchableOpacity
            style={[styles.askBtn, !questionText.trim() && { opacity: 0.5 }]}
            onPress={handleAsk}
            disabled={!questionText.trim()}
            testID="qa-ask-btn"
          >
            <Send size={18} color="#fff" />
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
};

const getStyles = (t: any) => StyleSheet.create({
  container: {
    position: 'absolute',
    bottom: 0, left: 0, right: 0,
    height: '78%',
    backgroundColor: t.bgElevated,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -5 },
    shadowOpacity: t.shadowOpacity,
    shadowRadius: 10,
    elevation: 12,
    zIndex: 100,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: t.border,
  },
  headerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  title: { color: t.textPrimary, fontSize: 18, fontWeight: 'bold' },
  closeBtn: { padding: 4 },
  listContainer: { flex: 1, padding: 16 },
  emptyText: {
    color: t.textMuted,
    textAlign: 'center',
    marginTop: 40,
    fontSize: 14,
  },
  questionCard: {
    backgroundColor: t.bg,
    borderRadius: 14,
    padding: 14,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: t.border,
  },
  questionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  authorText: {
    color: t.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  questionActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  upvoteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: t.primary,
  },
  upvoteBtnActive: {
    backgroundColor: t.primary,
  },
  upvoteCount: {
    color: t.primary,
    fontSize: 12,
    fontWeight: '700',
  },
  deleteBtn: {
    padding: 4,
  },
  questionBody: {
    color: t.textPrimary,
    fontSize: 15,
    lineHeight: 20,
  },
  answersContainer: {
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: t.border,
    gap: 8,
  },
  answerBubble: {
    backgroundColor: t.bgElevated,
    padding: 10,
    borderRadius: 10,
  },
  answerAuthor: {
    color: t.primary,
    fontSize: 11,
    fontWeight: '700',
    marginBottom: 2,
  },
  answerBody: {
    color: t.textPrimary,
    fontSize: 13,
  },
  replyTriggerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 10,
  },
  replyTriggerText: {
    color: t.primary,
    fontSize: 12,
    fontWeight: '600',
  },
  answerInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 10,
  },
  answerInput: {
    flex: 1,
    backgroundColor: t.bgElevated,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    color: t.textPrimary,
    fontSize: 13,
    borderWidth: 1,
    borderColor: t.border,
  },
  answerSendBtn: {
    backgroundColor: t.primary,
    padding: 9,
    borderRadius: 10,
  },
  footer: {
    paddingHorizontal: 16,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: t.border,
    backgroundColor: t.bgElevated,
  },
  anonRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  anonLabel: {
    color: t.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  askRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  askInput: {
    flex: 1,
    backgroundColor: t.bg,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
    color: t.textPrimary,
    fontSize: 14,
    borderWidth: 1,
    borderColor: t.border,
  },
  askBtn: {
    backgroundColor: t.primary,
    width: 42,
    height: 42,
    borderRadius: 21,
    justifyContent: 'center',
    alignItems: 'center',
  },
});
