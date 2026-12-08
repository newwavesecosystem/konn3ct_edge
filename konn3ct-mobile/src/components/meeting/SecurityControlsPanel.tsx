import React from "react";
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Switch,
  ScrollView,
  Alert,
  Platform,
} from "react-native";
import {
  Shield,
  X,
  MicOff,
  Users,
  Monitor,
  MonitorOff,
} from "lucide-react-native";
import { meetingThemeTokens } from "../../theme/meetingTheme";
import { useMeetingStore } from "../../store/useMeetingStore";
import { MediasoupService } from "../../webrtc/MediasoupService";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useResponsiveLayout } from "../../hooks/useResponsiveLayout";

interface Props {
  service: MediasoupService | null;
  onClose: () => void;
}

export function SecurityControlsPanel({ service, onClose }: Props) {
  const theme = useMeetingStore((state) => state.theme);
  const micLocked = useMeetingStore((state) => state.micLocked);
  const videoLocked = useMeetingStore((state) => state.videoLocked);
  const chatLocked = useMeetingStore((state) => state.chatLocked);
  const bypassWaitingRoom = useMeetingStore((state) => state.bypassWaitingRoom);
  const waitingRoom = useMeetingStore((state) => state.waitingRoom);
  const screenSharePolicyMode = useMeetingStore((state) => state.screenSharePolicyMode);
  const { isTablet } = useResponsiveLayout();

  const tokens = meetingThemeTokens[theme];
  const styles = getStyles(tokens);

  const insets = useSafeAreaInsets();
  const safeBottom =
    Platform.OS === "android" ? Math.max(insets.bottom, 24) : insets.bottom;

  const handleUpdateSetting = (
    setting: Partial<{
      micLocked: boolean;
      videoLocked: boolean;
      chatLocked: boolean;
      bypassWaitingRoom: boolean;
      waitingRoomEnabled: boolean;
    }>
  ) => {
    const normalized = { ...setting };
    if (normalized.waitingRoomEnabled !== undefined && normalized.bypassWaitingRoom === undefined) {
      normalized.bypassWaitingRoom = !normalized.waitingRoomEnabled;
    } else if (normalized.bypassWaitingRoom !== undefined && normalized.waitingRoomEnabled === undefined) {
      normalized.waitingRoomEnabled = !normalized.bypassWaitingRoom;
    }
    // Optimistically update store immediately so toggle reflects instantly
    useMeetingStore.getState().setRoomSettings(normalized);
    // Send to server — server will echo back room_settings_updated to confirm
    service?.updateRoomSettings(normalized);
  };

  const handleSetScreenSharePolicy = (mode: 'EVERYONE' | 'HOSTS_ONLY' | 'SELECTED') => {
    useMeetingStore.getState().setScreenSharePolicyMode(mode);
    service?.setScreenSharePolicy(mode);
  };

  const handleStopAllScreenShares = () => {
    service?.stopAllParticipantScreenShares();
    Alert.alert("Screen Shares Stopped", "All participant screen shares have been stopped.");
  };

  const handleMuteAttendees = () => {
    Alert.alert(
      "Mute Attendees",
      "Mute all participants except hosts?",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Mute All",
          style: "destructive",
          onPress: () => service?.muteAll("all_except_hosts"),
        },
      ]
    );
  };

  const handleMuteExceptPresenters = () => {
    Alert.alert(
      "Mute Except Presenters",
      "Mute everyone except participants currently sharing their screen?",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Mute",
          style: "destructive",
          onPress: () => service?.muteAll("all_except_presenters"),
        },
      ]
    );
  };

  return (
    <View style={[styles.container, isTablet && styles.tabletContainer]}>
      {/* Drag Handle */}
      {!isTablet && <View style={styles.handle} />}

      {/* Header */}
      <View style={styles.header}>
        <View style={styles.headerTitle}>
          <Shield color={tokens.textPrimary} size={20} />
          <Text style={styles.titleText}>Security & Controls</Text>
        </View>
        <TouchableOpacity
          onPress={onClose}
          style={styles.closeBtn}
          testID="close-security-btn"
        >
          <Text style={styles.closeText}>✕</Text>
        </TouchableOpacity>
      </View>

      <Text style={styles.description}>
        Manage room security and participant permissions.
      </Text>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: safeBottom + 32 },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Action Buttons */}
        <View style={styles.actionRow}>
          <TouchableOpacity
            style={styles.actionCard}
            onPress={handleMuteAttendees}
            testID="mute-attendees-btn"
          >
            <View style={styles.actionIconWrap}>
              <Users color={tokens.primary} size={20} />
            </View>
            <Text style={styles.actionLabel}>Mute Attendees</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.actionCard}
            onPress={handleMuteExceptPresenters}
            testID="mute-except-presenters-btn"
          >
            <View style={styles.actionIconWrap}>
              <MicOff color={tokens.primary} size={20} />
            </View>
            <Text style={styles.actionLabel}>Mute Except{"\n"}Presenters</Text>
          </TouchableOpacity>
        </View>

        {/* Waiting Room Controls */}
        <View style={styles.toggleCard}>
          <View style={styles.toggleRow}>
            <View style={styles.toggleInfo}>
              <Text style={styles.toggleTitle}>Enable Waiting Room</Text>
              <Text style={styles.toggleDesc}>
                Hold attendees in lobby until host admits them
              </Text>
            </View>
            <Switch
              value={!bypassWaitingRoom}
              onValueChange={(enabled) =>
                handleUpdateSetting({
                  waitingRoomEnabled: enabled,
                  bypassWaitingRoom: !enabled,
                })
              }
              trackColor={{ false: tokens.border, true: tokens.primary }}
              thumbColor="#fff"
              testID="enable-waiting-room-switch"
            />
          </View>

          <View style={[styles.toggleRow, waitingRoom.length === 0 && styles.toggleRowNoBorder]}>
            <View style={styles.toggleInfo}>
              <Text style={styles.toggleTitle}>Bypass Waiting Room</Text>
              <Text style={styles.toggleDesc}>Allow direct entry for all</Text>
            </View>
            <Switch
              value={bypassWaitingRoom}
              onValueChange={(val) =>
                handleUpdateSetting({
                  bypassWaitingRoom: val,
                  waitingRoomEnabled: !val,
                })
              }
              trackColor={{ false: tokens.border, true: tokens.primary }}
              thumbColor="#fff"
              testID="bypass-waiting-room-switch"
            />
          </View>

          {waitingRoom.length > 0 && (
            <View style={[styles.toggleRow, styles.toggleRowNoBorder]}>
              <View style={styles.toggleInfo}>
                <Text style={styles.toggleTitle}>
                  Waiting ({waitingRoom.length})
                </Text>
                <Text style={styles.toggleDesc}>
                  Admit all waiting participants now
                </Text>
              </View>
              <TouchableOpacity
                onPress={() => {
                  service?.admitAllUsers();
                  useMeetingStore.getState().clearWaitingRoom();
                }}
                style={{
                  backgroundColor: tokens.primary,
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 10,
                }}
                testID="security-admit-all-btn"
              >
                <Text style={{ color: "#fff", fontWeight: "700", fontSize: 12 }}>
                  Admit All
                </Text>
              </TouchableOpacity>
            </View>
          )}
        </View>

        {/* Toggle Rows */}
        <View style={styles.toggleCard}>
          <View style={styles.toggleRow}>
            <View style={styles.toggleInfo}>
              <Text style={styles.toggleTitle}>Lock Microphones</Text>
              <Text style={styles.toggleDesc}>
                Prevent attendees from unmuting
              </Text>
            </View>
            <Switch
              value={micLocked}
              onValueChange={(val) => handleUpdateSetting({ micLocked: val })}
              trackColor={{ false: tokens.border, true: tokens.primary }}
              thumbColor="#fff"
              testID="lock-mic-switch"
            />
          </View>

          <View style={[styles.toggleRow, styles.toggleRowNoBorder]}>
            <View style={styles.toggleInfo}>
              <Text style={styles.toggleTitle}>Lock Cameras</Text>
              <Text style={styles.toggleDesc}>
                Prevent attendees from sharing video
              </Text>
            </View>
            <Switch
              value={videoLocked}
              onValueChange={(val) => handleUpdateSetting({ videoLocked: val })}
              trackColor={{ false: tokens.border, true: tokens.primary }}
              thumbColor="#fff"
              testID="lock-camera-switch"
            />
          </View>
        </View>

        <View style={styles.toggleCard}>
          <View style={[styles.toggleRow, styles.toggleRowNoBorder]}>
            <View style={styles.toggleInfo}>
              <Text style={styles.toggleTitle}>Lock Chat</Text>
              <Text style={styles.toggleDesc}>
                Disable text chat for attendees
              </Text>
            </View>
            <Switch
              value={chatLocked}
              onValueChange={(val) => handleUpdateSetting({ chatLocked: val })}
              trackColor={{ false: tokens.border, true: tokens.primary }}
              thumbColor="#fff"
              testID="lock-chat-switch"
            />
          </View>
        </View>

        {/* Screen Share Policy */}
        <View style={styles.toggleCard}>
          <View style={styles.policyHeader}>
            <Monitor color={tokens.primary} size={18} />
            <Text style={styles.toggleTitle}>Screen Share Policy</Text>
          </View>
          <View style={styles.policyBtnRow}>
            {(
              [
                { key: "EVERYONE", testKey: "everyone", label: "Everyone" },
                { key: "HOSTS_ONLY", testKey: "host_only", label: "Hosts Only" },
                { key: "SELECTED", testKey: "selected_participants", label: "Selected" },
              ] as const
            ).map((opt) => {
              const active = screenSharePolicyMode === opt.key;
              return (
                <TouchableOpacity
                  key={opt.key}
                  style={[styles.policyPill, active && styles.policyPillActive]}
                  onPress={() => handleSetScreenSharePolicy(opt.key)}
                  testID={`screenshare-policy-${opt.testKey}`}
                >
                  <Text style={[styles.policyPillText, active && styles.policyPillTextActive]}>
                    {opt.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <TouchableOpacity
            style={styles.stopAllSharesBtn}
            onPress={handleStopAllScreenShares}
            testID="stop-all-screenshares-btn"
          >
            <MonitorOff color={tokens.danger} size={16} />
            <Text style={styles.stopAllSharesText}>Stop All Screen Shares</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </View>
  );
}

const getStyles = (t: any) =>
  StyleSheet.create({
    // Matches ChatPanel: absolute bottom sheet, covers toolbar
    container: {
      position: "absolute",
      bottom: 0,
      left: 0,
      right: 0,
      height: "85%",
      backgroundColor: t.bgElevated,
      borderTopLeftRadius: 24,
      borderTopRightRadius: 24,
      shadowColor: "#000",
      shadowOffset: { width: 0, height: -5 },
      shadowOpacity: t.shadowOpacity,
      shadowRadius: 10,
      elevation: 20,
      zIndex: 100,
    },
    tabletContainer: {
      left: undefined,
      right: 16,
      bottom: 92,
      width: 400,
      height: "76%",
      borderRadius: 22,
      borderWidth: 1,
      borderColor: t.border,
    },
    handle: {
      width: 40,
      height: 4,
      backgroundColor: t.border,
      borderRadius: 2,
      alignSelf: "center",
      marginTop: 12,
      marginBottom: 4,
    },
    header: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      padding: 16,
      borderBottomWidth: 1,
      borderBottomColor: t.border,
    },
    headerTitle: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
    },
    titleText: {
      fontSize: 18,
      fontWeight: "bold",
      color: t.textPrimary,
    },
    closeBtn: { padding: 4 },
    closeText: { color: t.textMuted, fontSize: 20 },
    description: {
      paddingHorizontal: 16,
      paddingTop: 10,
      paddingBottom: 4,
      fontSize: 13,
      color: t.textMuted,
    },
    scroll: { flex: 1 },
    scrollContent: {
      paddingHorizontal: 16,
      paddingTop: 12,
      gap: 12,
    },
    actionRow: {
      flexDirection: "row",
      gap: 12,
      marginBottom: 4,
    },
    actionCard: {
      flex: 1,
      backgroundColor: t.bgTile,
      borderRadius: 16,
      padding: 16,
      alignItems: "center",
      borderWidth: 1,
      borderColor: t.border,
    },
    actionIconWrap: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: t.bgHover,
      justifyContent: "center",
      alignItems: "center",
      marginBottom: 8,
    },
    actionLabel: {
      fontSize: 13,
      fontWeight: "600",
      color: t.textPrimary,
      textAlign: "center",
    },
    toggleCard: {
      backgroundColor: t.bgTile,
      borderRadius: 16,
      paddingHorizontal: 16,
      borderWidth: 1,
      borderColor: t.border,
      marginBottom: 4,
    },
    toggleRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingVertical: 16,
      borderBottomWidth: 1,
      borderBottomColor: t.border,
    },
    toggleRowNoBorder: {
      borderBottomWidth: 0,
    },
    toggleInfo: {
      flex: 1,
      paddingRight: 16,
    },
    toggleTitle: {
      fontSize: 15,
      fontWeight: "600",
      color: t.textPrimary,
      marginBottom: 3,
    },
    toggleDesc: {
      fontSize: 12,
      color: t.textMuted,
    },
    policyHeader: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingTop: 14,
      paddingBottom: 10,
    },
    policyBtnRow: {
      flexDirection: "row",
      gap: 8,
      paddingBottom: 12,
    },
    policyPill: {
      flex: 1,
      paddingVertical: 8,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: t.border,
      alignItems: "center",
      backgroundColor: t.bgElevated,
    },
    policyPillActive: {
      backgroundColor: t.primary,
      borderColor: t.primary,
    },
    policyPillText: {
      fontSize: 12,
      fontWeight: "600",
      color: t.textMuted,
    },
    policyPillTextActive: {
      color: "#fff",
    },
    stopAllSharesBtn: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
      paddingVertical: 12,
      marginBottom: 12,
      borderRadius: 10,
      backgroundColor: "rgba(239,68,68,0.12)",
      borderWidth: 1,
      borderColor: "rgba(239,68,68,0.3)",
    },
    stopAllSharesText: {
      color: t.danger,
      fontSize: 13,
      fontWeight: "700",
    },
  });
