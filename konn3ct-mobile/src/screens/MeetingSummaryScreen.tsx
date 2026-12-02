import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, ActivityIndicator } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import { RootStackParamList } from '../../App';
import { Brain, FileText, CheckCircle, Sparkles, Clock } from 'lucide-react-native';
import { fetchAiSummaries, AiSummaryInsight } from '../api/dashboard';

type Props = NativeStackScreenProps<RootStackParamList, 'MeetingSummary'>;

function formatMarkdownText(raw?: string | null): string {
  if (!raw) return '';
  return raw
    .replace(/^###\s+/gm, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .trim();
}

export function MeetingSummaryScreen({ route }: Props) {
  const { roomId, insight: passedInsight } = route.params;
  const [insight, setInsight] = useState<AiSummaryInsight | null>(passedInsight ?? null);
  const [isLoading, setIsLoading] = useState(!passedInsight);

  useEffect(() => {
    if (passedInsight) {
      setInsight(passedInsight);
      setIsLoading(false);
      return;
    }

    let cancelled = false;
    fetchAiSummaries()
      .then((list) => {
        if (cancelled) return;
        const matched = list.find((item) => item.roomId === roomId) || list[0] || null;
        setInsight(matched);
      })
      .catch(() => {
        if (!cancelled) setInsight(null);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [roomId, passedInsight]);

  let actionPoints: string[] = [];
  if (Array.isArray(insight?.actionPoints)) {
    actionPoints = insight.actionPoints;
  } else if (typeof (insight as any)?.actionItems === 'string') {
    try {
      const parsed = JSON.parse((insight as any).actionItems);
      if (Array.isArray(parsed)) actionPoints = parsed;
    } catch {}
  }

  const highlights: string[] = Array.isArray(insight?.highlights) ? insight.highlights : [];
  const summaryText = formatMarkdownText(insight?.summary);
  const minutesText = formatMarkdownText(insight?.minutes);

  const dateSource = insight?.generatedAt || insight?.createdAt || insight?.startedAt;
  const formattedDate = dateSource && !isNaN(new Date(dateSource).getTime())
    ? new Date(dateSource).toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : '';

  if (isLoading) {
    return (
      <SafeAreaView style={styles.loadingContainer}>
        <ActivityIndicator size="large" color="#10b981" />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={['bottom']}>
      <ScrollView contentContainerStyle={styles.scrollContent}>
        {/* Meeting Title Header */}
        <View style={styles.headerCard}>
          <Text style={styles.meetingTitle}>
            {insight?.title || insight?.roomName || roomId}
          </Text>
          {formattedDate ? (
            <View style={styles.metaRow}>
              <Clock color="#94a3b8" size={13} />
              <Text style={styles.metaText}>{formattedDate}</Text>
            </View>
          ) : null}
        </View>

        {/* AI Summary Section */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Brain color="#3b82f6" size={22} />
            <Text style={styles.sectionTitle}>AI Summary</Text>
          </View>
          {summaryText ? (
            <Text style={styles.summaryText}>{summaryText}</Text>
          ) : (
            <Text style={styles.emptyText}>No summary available.</Text>
          )}
        </View>

        {/* Key Highlights Section */}
        {highlights.length > 0 && (
          <View style={styles.section}>
            <View style={styles.sectionHeader}>
              <Sparkles color="#a855f7" size={22} />
              <Text style={styles.sectionTitle}>Key Highlights</Text>
            </View>
            {highlights.map((item, i) => (
              <View key={i} style={styles.bulletRow}>
                <View style={styles.bulletDot} />
                <Text style={styles.actionItemText}>{item}</Text>
              </View>
            ))}
          </View>
        )}

        {/* Action Points Section */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <CheckCircle color="#10b981" size={22} />
            <Text style={styles.sectionTitle}>Action Items</Text>
          </View>
          {actionPoints.length > 0 ? (
            actionPoints.map((item, i) => (
              <View key={i} style={styles.actionItem}>
                <View style={styles.checkbox} />
                <Text style={styles.actionItemText}>{item}</Text>
              </View>
            ))
          ) : (
            <Text style={styles.emptyText}>No action items identified.</Text>
          )}
        </View>

        {/* Meeting Minutes Section */}
        {minutesText ? (
          <View style={styles.section}>
            <View style={styles.sectionHeader}>
              <FileText color="#f59e0b" size={22} />
              <Text style={styles.sectionTitle}>Meeting Minutes</Text>
            </View>
            <Text style={styles.summaryText}>{minutesText}</Text>
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0f172a',
  },
  loadingContainer: {
    flex: 1,
    backgroundColor: '#0f172a',
    justifyContent: 'center',
    alignItems: 'center',
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 40,
  },
  headerCard: {
    backgroundColor: '#1e293b',
    borderRadius: 16,
    padding: 16,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: '#334155',
  },
  meetingTitle: {
    color: '#ffffff',
    fontSize: 20,
    fontWeight: '700',
    marginBottom: 6,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  metaText: {
    color: '#94a3b8',
    fontSize: 13,
  },
  section: {
    backgroundColor: '#1e293b',
    borderRadius: 16,
    padding: 16,
    marginBottom: 16,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 12,
  },
  sectionTitle: {
    color: 'white',
    fontSize: 17,
    fontWeight: 'bold',
    marginLeft: 8,
  },
  summaryText: {
    color: '#cbd5e1',
    fontSize: 14,
    lineHeight: 22,
  },
  emptyText: {
    color: '#64748b',
    fontStyle: 'italic',
  },
  bulletRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 8,
    backgroundColor: 'rgba(0,0,0,0.2)',
    padding: 12,
    borderRadius: 8,
  },
  bulletDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    backgroundColor: '#a855f7',
    marginRight: 10,
    marginTop: 7,
  },
  actionItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 8,
    backgroundColor: 'rgba(0,0,0,0.2)',
    padding: 12,
    borderRadius: 8,
  },
  checkbox: {
    width: 18,
    height: 18,
    borderRadius: 4,
    borderWidth: 2,
    borderColor: '#10b981',
    marginRight: 10,
    marginTop: 2,
  },
  actionItemText: {
    color: '#cbd5e1',
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
  },
});
