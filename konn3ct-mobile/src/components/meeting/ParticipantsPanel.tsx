import React, { useState, useEffect } from 'react';
import {
  View, Text, TouchableOpacity, ScrollView, TextInput,
  StyleSheet, Platform, Modal, TouchableWithoutFeedback, Alert, Switch
} from 'react-native';
import {
   useMeetingStore, getVisibleHumanParticipants, isSystemParticipant, MAX_GLOBAL_PINNED_PARTICIPANTS
} from '../../store/useMeetingStore';
import { meetingThemeTokens } from '../../theme/meetingTheme';
import { MediasoupService } from '../../webrtc/MediasoupService';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useResponsiveLayout } from '../../hooks/useResponsiveLayout';
import {
  Mic, MicOff, Video, VideoOff, Shield, ShieldOff, UserMinus,
  ChevronRight, Search, Bell, Monitor, MonitorOff, AlertTriangle, WifiOff,
  Hand, Pin, PinOff
} from 'lucide-react-native';

interface ParticipantsPanelProps {
  service: MediasoupService | null;
}

interface ActionTarget {
  userId: string;
  participantId?: string;
  name: string;
  role: string;
  isMuted?: boolean;
  isCameraOn?: boolean;
  isHandRaised?: boolean;
}

const ROLE_LABEL: Record<string, string> = {
  host: 'Host',
  'co-host': 'Co-host',
  presenter: 'Presenter',
  attendee: 'Attendee',
  guest: 'Guest',
};

const sortAlphabetically = <T extends { name?: string }>(list: T[]): T[] =>
  [...list].sort((a, b) =>
    (a.name || '').trim().localeCompare((b.name || '').trim(), undefined, {
      sensitivity: 'base',
    })
  );

const sendWs = (service: MediasoupService | null, payload: object) => {
  const ws = (service as any)?.ws;
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
};

export const ParticipantsPanel: React.FC<ParticipantsPanelProps> = ({ service }) => {
  const participants  = useMeetingStore(state => state.participants);
  const totalParticipantCount = useMeetingStore(state => state.totalParticipantCount);
  const isLargeRoomRosterTruncated = useMeetingStore(state => state.isLargeRoomRosterTruncated);
  const queriedParticipants = useMeetingStore(state => state.queriedParticipants);
  const waitingRoom   = useMeetingStore(state => state.waitingRoom);
  const bypassWaitingRoom = useMeetingStore(state => state.bypassWaitingRoom);
  const setActivePane = useMeetingStore(state => state.setActivePane);
  const isHost        = useMeetingStore(state => state.isHost);
  const currentUserId = useMeetingStore(state => state.currentUserId);
  const currentUserRole = useMeetingStore(state => state.currentUserRole);
  const participantScreenSharePermissions = useMeetingStore(state => state.participantScreenSharePermissions);
  const pinnedParticipants = useMeetingStore(state => state.pinnedParticipants);

  const theme  = useMeetingStore(state => state.theme);
  const tokens = meetingThemeTokens[theme];
  const styles = getStyles(tokens);

  const insets    = useSafeAreaInsets();
  const safeBottom = Platform.OS === 'android' ? Math.max(insets.bottom, 24) : insets.bottom;

  const [actionTarget, setActionTarget] = useState<ActionTarget | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Server-backed search when roster is truncated for large rooms
  useEffect(() => {
    if (!isLargeRoomRosterTruncated || !service) return;
    const timer = setTimeout(() => {
      if (searchQuery.trim().length > 0) {
        service.queryParticipants(searchQuery.trim(), 0, 50);
      } else {
        useMeetingStore.getState().setQueriedParticipants(null, 0);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery, isLargeRoomRosterTruncated, service]);

  // Whether the current user can manage others
  const canManage = currentUserRole === 'host' || currentUserRole === 'co-host' || isHost;
  const isActualHost = currentUserRole === 'host' || isHost;

  /* ── handlers ─────────────────────────────────────────────────────────── */
  const handleAdmit = (userId: string) => {
    service?.admitUser(userId);
    useMeetingStore.getState().removeWaitingRoomUser(userId);
  };
  const handleDeny = (userId: string) => {
    service?.denyUser(userId);
    useMeetingStore.getState().removeWaitingRoomUser(userId);
  };
  const handleAdmitAll = () => {
    service?.admitAllUsers();
    useMeetingStore.getState().clearWaitingRoom();
  };
  const handleDenyAll = () => {
    service?.denyAllUsers();
    useMeetingStore.getState().clearWaitingRoom();
  };
  const handleToggleWaitingRoom = (enabled: boolean) => {
    const nextBypass = !enabled;
    useMeetingStore.getState().setRoomSettings({ bypassWaitingRoom: nextBypass });
    if (service?.updateRoomSettings) {
      service.updateRoomSettings({
        bypassWaitingRoom: nextBypass,
        waitingRoomEnabled: enabled,
      });
    } else {
      sendWs(service, {
        type: 'update_room_settings',
        settings: { bypassWaitingRoom: nextBypass, waitingRoomEnabled: enabled },
      });
    }
  };

  const handleMuteUser = (userId: string) => {
    if (service?.forceMuteUser) {
      service.forceMuteUser(userId);
    } else {
      sendWs(service, { type: 'force_mute', userId });
    }
    setActionTarget(null);
  };

  const handleAskToUnmute = (userId: string) => {
    if (service?.askToUnmute) {
      service.askToUnmute(userId);
    } else {
      sendWs(service, { type: 'ask_to_unmute', userId });
    }
    setActionTarget(null);
  };

  const handleForceVideoOff = (userId: string) => {
    if (service?.forceVideoOff) {
      service.forceVideoOff(userId);
    } else {
      sendWs(service, { type: 'force_video_off', userId });
    }
    setActionTarget(null);
  };

  const handlePingParticipant = (userId: string, name: string) => {
    if (service?.pingParticipant) {
      service.pingParticipant(userId);
    } else {
      sendWs(service, { type: 'ping_participant', targetUserId: userId });
    }
    Alert.alert('Nudge Sent', `Sent an attention nudge to ${name}.`);
    setActionTarget(null);
  };

  const handleToggleScreenSharePerm = (userId: string) => {
    const currentPerm = participantScreenSharePermissions[userId];
    const nextPerm: 'ALLOW' | 'BLOCK' = currentPerm === 'ALLOW' ? 'BLOCK' : 'ALLOW';
    useMeetingStore.getState().setParticipantScreenSharePermissionState(userId, nextPerm);
    if (service?.setParticipantScreenSharePermission) {
      service.setParticipantScreenSharePermission(userId, nextPerm);
    } else {
      sendWs(service, {
        type: 'set_participant_screen_share_permission',
        targetUserId: userId,
        permission: nextPerm
      });
    }
    setActionTarget(null);
  };

  const handleStopParticipantScreenShare = (userId: string) => {
    if (service?.stopParticipantScreenShare) {
      service.stopParticipantScreenShare(userId);
    } else {
      sendWs(service, { type: 'stop_participant_screen_share', targetUserId: userId });
    }
    setActionTarget(null);
  };

  const handleMakeCoHost = (userId: string) => {
    if (service?.changeUserRole) {
      service.changeUserRole(userId, 'co-host');
    } else {
      sendWs(service, { type: 'change_role', userId, newRole: 'co-host' });
    }
    setActionTarget(null);
  };

  const handleRemoveCoHost = (userId: string) => {
    if (service?.changeUserRole) {
      service.changeUserRole(userId, 'attendee');
    } else {
      sendWs(service, { type: 'change_role', userId, newRole: 'attendee' });
    }
    setActionTarget(null);
  };

  const handleKick = (userId: string) => {
    if (service?.kickUser) {
      service.kickUser(userId);
    } else {
      sendWs(service, { type: 'kick_user', userId });
    }
    setActionTarget(null);
  };

  const isParticipantPinned = (user: { userId?: string; participantId?: string }): boolean => {
    if (!user) return false;
    return pinnedParticipants.some(
      (p) =>
        (user.participantId && p.participantId === user.participantId) ||
        (user.userId && p.userId === user.userId)
    );
  };

  const handleLowerHand = (userId: string, participantId?: string) => {
    useMeetingStore.getState().updateParticipantHandRaise(userId, false, participantId, null);
    if (service?.lowerHand) {
      service.lowerHand(userId, participantId);
    } else {
      sendWs(service, {
        type: 'lower_hand',
        targetUserId: userId,
        userId,
        targetParticipantId: participantId || userId,
        participantId: participantId || userId,
      });
    }
    setActionTarget(null);
  };

  const handleLowerAllHands = () => {
    const currentList = useMeetingStore.getState().participants;
    for (const p of currentList) {
      if (p.isHandRaised) {
        useMeetingStore.getState().updateParticipantHandRaise(p.userId, false, p.participantId, null);
      }
    }
    useMeetingStore.getState().setIsHandRaisedLocally(false);
    if (service?.lowerAllHands) {
      service.lowerAllHands();
    } else {
      sendWs(service, { type: 'lower_all_hands' });
    }
  };

  const handleTogglePinForEveryone = (user: ActionTarget) => {
    const pinned = isParticipantPinned(user);
    if (pinned) {
      if (service?.unpinParticipantForEveryone) {
        service.unpinParticipantForEveryone(user.userId, user.participantId);
      } else {
        sendWs(service, {
          type: 'unpin_participant',
          targetUserId: user.userId,
          targetParticipantId: user.participantId || user.userId,
        });
      }
    } else {
      if (pinnedParticipants.length >= MAX_GLOBAL_PINNED_PARTICIPANTS) {
        Alert.alert(
          'Pin Limit Reached',
          `You can pin up to ${MAX_GLOBAL_PINNED_PARTICIPANTS} participants for everyone at once.`
        );
        return;
      }
      if (service?.pinParticipantForEveryone) {
        service.pinParticipantForEveryone(user.userId, user.participantId);
      } else {
        sendWs(service, {
          type: 'pin_participant',
          targetUserId: user.userId,
          targetParticipantId: user.participantId || user.userId,
        });
      }
    }
    setActionTarget(null);
  };

  /* ── role badge ────────────────────────────────────────────────────────── */
  const getRoleBadgeStyle = (role: string) => {
    if (role === 'host')     return { bg: 'rgba(234,179,8,0.15)',  text: '#eab308' };
    if (role === 'co-host')  return { bg: 'rgba(59,130,246,0.15)', text: '#60a5fa' };
    if (role === 'presenter')return { bg: 'rgba(168,85,247,0.15)', text: '#a855f7' };
    return null;
  };

  /* ── participant row ────────────────────────────────────────────────────── */
  const renderParticipant = (user: any, handOrder?: number) => {
    const isMe = user.userId === currentUserId;
    const badge = getRoleBadgeStyle(user.role);
    const isPinned = isParticipantPinned(user);
    const canAct = canManage && (!isMe ? user.role !== 'host' || isActualHost : true);

    return (
      <TouchableOpacity
        key={user.participantId || user.userId}
        style={styles.userRow}
        activeOpacity={canAct ? 0.7 : 1}
        onPress={() => {
          if (canAct) setActionTarget(user);
        }}
        testID={`participant-row-${user.userId}`}
      >
        {/* Avatar */}
        <View style={styles.avatarCircle}>
          <Text style={styles.avatarText}>
            {user.name?.trim().split(/\s+/).map((w: string) => w[0]).slice(0, 2).join('').toUpperCase()}
          </Text>
        </View>

        {/* Info */}
        <View style={styles.userInfo}>
          <View style={styles.nameRow}>
            <Text style={styles.userName} numberOfLines={1}>
              {user.name}{isMe ? ' (You)' : ''}
            </Text>
            {user.isMuted ? (
              <MicOff size={12} color={tokens.danger} style={{ marginLeft: 4 }} />
            ) : (
              <Mic size={12} color={tokens.success} style={{ marginLeft: 4 }} />
            )}
            {user.isCameraOn ? (
              <Video size={12} color={tokens.success} style={{ marginLeft: 4 }} />
            ) : (
              <VideoOff size={12} color={tokens.textMuted} style={{ marginLeft: 4 }} />
            )}
            {isPinned && (
              <View style={[styles.roleBadge, styles.statusBadgePinned]} testID={`participant-row-pinned-${user.userId}`}>
                <Pin size={10} color="#60a5fa" style={{ marginRight: 3 }} />
                <Text style={styles.statusBadgeTextPinned}>Pinned</Text>
              </View>
            )}
            {user.isHandRaised && (
              <View style={[styles.roleBadge, styles.statusBadgeHandRaised]} testID={`participant-row-hand-${user.userId}`}>
                <Hand size={10} color="#f59e0b" fill="#f59e0b" style={{ marginRight: 3 }} />
                <Text style={styles.statusBadgeTextWarning}>
                  {typeof handOrder === 'number' ? `#${handOrder}` : 'Raised'}
                </Text>
              </View>
            )}
          </View>
          <View style={styles.roleRow}>
            {badge ? (
              <View style={[styles.roleBadge, { backgroundColor: badge.bg }]}>
                <Text style={[styles.roleBadgeText, { color: badge.text }]}>
                  {ROLE_LABEL[user.role] ?? user.role}
                </Text>
              </View>
            ) : (
              <Text style={styles.roleText}>{ROLE_LABEL[user.role] ?? user.role}</Text>
            )}
            {(user.networkQuality === 'reconnecting' ||
              user.degradationMode === 'reconnecting' ||
              user.degradationMode === 'disconnected') && (
              <View
                style={[styles.roleBadge, styles.statusBadgeReconnecting]}
                testID={`participant-row-reconnecting-${user.userId}`}
              >
                <Text style={styles.statusBadgeTextDanger}>Reconnecting</Text>
              </View>
            )}
            {user.audioConnectionStatus === 'failed' && (
              <View
                style={[styles.roleBadge, styles.statusBadgeAudioIssue]}
                testID={`participant-row-audio-issue-${user.userId}`}
              >
                <AlertTriangle size={10} color="#f87171" style={{ marginRight: 3 }} />
                <Text style={styles.statusBadgeTextDanger}>Audio Issue</Text>
              </View>
            )}
            {(user.audioConnectionStatus === 'reconnecting' ||
              user.audioConnectionStatus === 'connecting') && (
              <View
                style={[styles.roleBadge, styles.statusBadgeWarning]}
                testID={`participant-row-audio-reconnecting-${user.userId}`}
              >
                <Text style={styles.statusBadgeTextWarning}>
                  {user.audioConnectionStatus === 'connecting' ? 'Connecting Audio' : 'Reconnecting Audio'}
                </Text>
              </View>
            )}
            {user.degradationMode === 'transcript_only' &&
              user.networkQuality !== 'reconnecting' && (
                <View style={[styles.roleBadge, styles.statusBadgeWarning]}>
                  <Text style={styles.statusBadgeTextWarning}>Transcript Only</Text>
                </View>
              )}
            {user.networkQuality === 'poor_network' &&
              user.degradationMode !== 'transcript_only' && (
                <View style={[styles.roleBadge, styles.statusBadgeReconnecting]}>
                  <WifiOff size={10} color="#f87171" style={{ marginRight: 3 }} />
                  <Text style={styles.statusBadgeTextDanger}>Weak Link</Text>
                </View>
              )}
          </View>
        </View>

        {/* Quick Lower Hand button for hosts in Raised Hands section or chevron */}
        {canManage && user.isHandRaised && typeof handOrder === 'number' && (
          <TouchableOpacity
            onPress={() => handleLowerHand(user.userId, user.participantId)}
            style={[styles.actionBtn, styles.lowerHandInlineBtn]}
            testID={`lower-hand-btn-${user.userId}`}
          >
            <Text style={styles.lowerHandInlineText}>Lower</Text>
          </TouchableOpacity>
        )}
        {canAct && (
          <ChevronRight size={16} color={tokens.textMuted} style={{ marginLeft: 4 }} />
        )}
      </TouchableOpacity>
    );
  };

  /* ── action sheet ─────────────────────────────────────────────────────── */
  const renderActionSheet = () => {
    if (!actionTarget) return null;
    const isCoHost = actionTarget.role === 'co-host';
    const currentScreenPerm = participantScreenSharePermissions[actionTarget.userId];

    return (
      <Modal transparent animationType="slide" visible={!!actionTarget} onRequestClose={() => setActionTarget(null)}>
        <TouchableWithoutFeedback onPress={() => setActionTarget(null)}>
          <View style={styles.modalBackdrop} />
        </TouchableWithoutFeedback>

        <View style={[styles.actionSheet, { paddingBottom: safeBottom + 8 }]}>
          {/* Handle */}
          <View style={styles.sheetHandle} />

          {/* Participant header */}
          <View style={styles.sheetHeader}>
            <View style={styles.sheetAvatar}>
              <Text style={styles.sheetAvatarText}>
                {actionTarget.name?.trim().split(/\s+/).map((w: string) => w[0]).slice(0, 2).join('').toUpperCase()}
              </Text>
            </View>
            <View>
              <Text style={styles.sheetName}>{actionTarget.name}</Text>
              <Text style={styles.sheetRole}>{ROLE_LABEL[actionTarget.role] ?? actionTarget.role}</Text>
            </View>
          </View>

          <View style={styles.sheetDivider} />

          {/* Mute / Ask to unmute */}
          {!actionTarget.isMuted ? (
            <TouchableOpacity style={styles.sheetAction} onPress={() => handleMuteUser(actionTarget.userId)} testID="action-mute-participant">
              <View style={[styles.sheetActionIcon, { backgroundColor: 'rgba(239,68,68,0.12)' }]}>
                <MicOff size={18} color={tokens.danger} />
              </View>
              <Text style={styles.sheetActionText}>Mute Participant</Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity style={styles.sheetAction} onPress={() => handleAskToUnmute(actionTarget.userId)} testID="action-ask-to-unmute">
              <View style={[styles.sheetActionIcon, { backgroundColor: 'rgba(34,197,94,0.12)' }]}>
                <Mic size={18} color={tokens.success} />
              </View>
              <Text style={styles.sheetActionText}>Ask to Unmute</Text>
            </TouchableOpacity>
          )}

          {/* Turn off Camera */}
          {actionTarget.isCameraOn && (
            <TouchableOpacity style={styles.sheetAction} onPress={() => handleForceVideoOff(actionTarget.userId)} testID="action-force-video-off">
              <View style={[styles.sheetActionIcon, { backgroundColor: 'rgba(239,68,68,0.12)' }]}>
                <VideoOff size={18} color={tokens.danger} />
              </View>
              <Text style={styles.sheetActionText}>Turn Off Camera</Text>
            </TouchableOpacity>
          )}

          {/* Pin / Unpin for Everyone (Host & Co-Host, max 6) */}
          {canManage && (
            <TouchableOpacity
              style={[
                styles.sheetAction,
                !isParticipantPinned(actionTarget) &&
                  pinnedParticipants.length >= MAX_GLOBAL_PINNED_PARTICIPANTS && { opacity: 0.45 },
              ]}
              disabled={
                !isParticipantPinned(actionTarget) &&
                pinnedParticipants.length >= MAX_GLOBAL_PINNED_PARTICIPANTS
              }
              onPress={() => handleTogglePinForEveryone(actionTarget)}
              testID="action-toggle-pin-for-everyone"
            >
              <View style={[styles.sheetActionIcon, { backgroundColor: 'rgba(59,130,246,0.12)' }]}>
                {isParticipantPinned(actionTarget) ? (
                  <PinOff size={18} color="#60a5fa" />
                ) : (
                  <Pin size={18} color="#60a5fa" />
                )}
              </View>
              <Text style={styles.sheetActionText}>
                {isParticipantPinned(actionTarget)
                  ? 'Unpin for Everyone'
                  : pinnedParticipants.length >= MAX_GLOBAL_PINNED_PARTICIPANTS
                    ? `Pin for Everyone (Max ${MAX_GLOBAL_PINNED_PARTICIPANTS})`
                    : 'Pin for Everyone'}
              </Text>
            </TouchableOpacity>
          )}

          {/* Lower Hand (Host & Co-Host when participant has hand raised) */}
          {canManage && actionTarget.isHandRaised && (
            <TouchableOpacity
              style={styles.sheetAction}
              onPress={() => handleLowerHand(actionTarget.userId, actionTarget.participantId)}
              testID="action-lower-participant-hand"
            >
              <View style={[styles.sheetActionIcon, { backgroundColor: 'rgba(245,158,11,0.12)' }]}>
                <Hand size={18} color="#f59e0b" />
              </View>
              <Text style={styles.sheetActionText}>Lower Hand</Text>
            </TouchableOpacity>
          )}

          {/* Nudge / Ping Participant */}
          <TouchableOpacity
            style={styles.sheetAction}
            onPress={() => handlePingParticipant(actionTarget.userId, actionTarget.name)}
            testID="action-ping-participant"
          >
            <View style={[styles.sheetActionIcon, { backgroundColor: 'rgba(234,179,8,0.12)' }]}>
              <Bell size={18} color="#eab308" />
            </View>
            <Text style={styles.sheetActionText}>Nudge / Ping Participant</Text>
          </TouchableOpacity>

          {/* Screen share permission toggle */}
          <TouchableOpacity
            style={styles.sheetAction}
            onPress={() => handleToggleScreenSharePerm(actionTarget.userId)}
            testID="action-toggle-screenshare-perm"
          >
            <View style={[styles.sheetActionIcon, { backgroundColor: 'rgba(168,85,247,0.12)' }]}>
              <Monitor size={18} color="#a855f7" />
            </View>
            <Text style={styles.sheetActionText}>
              {currentScreenPerm === 'ALLOW' ? 'Block Screen Sharing' : 'Allow Screen Sharing'}
            </Text>
          </TouchableOpacity>

          {/* Stop active screen share for this participant */}
          <TouchableOpacity
            style={styles.sheetAction}
            onPress={() => handleStopParticipantScreenShare(actionTarget.userId)}
            testID="action-stop-participant-screenshare"
          >
            <View style={[styles.sheetActionIcon, { backgroundColor: 'rgba(239,68,68,0.12)' }]}>
              <MonitorOff size={18} color={tokens.danger} />
            </View>
            <Text style={styles.sheetActionText}>Stop Screen Share</Text>
          </TouchableOpacity>

          {/* Co-host toggle — only actual host can do this */}
          {isActualHost && (
            isCoHost ? (
              <TouchableOpacity style={styles.sheetAction} onPress={() => handleRemoveCoHost(actionTarget.userId)}>
                <View style={[styles.sheetActionIcon, { backgroundColor: 'rgba(239,68,68,0.12)' }]}>
                  <ShieldOff size={18} color={tokens.danger} />
                </View>
                <Text style={styles.sheetActionText}>Remove Co-host</Text>
              </TouchableOpacity>
            ) : (
              <TouchableOpacity style={styles.sheetAction} onPress={() => handleMakeCoHost(actionTarget.userId)}>
                <View style={[styles.sheetActionIcon, { backgroundColor: 'rgba(59,130,246,0.12)' }]}>
                  <Shield size={18} color="#60a5fa" />
                </View>
                <Text style={styles.sheetActionText}>Make Co-host</Text>
              </TouchableOpacity>
            )
          )}

          {/* Kick */}
          <TouchableOpacity style={styles.sheetAction} onPress={() => handleKick(actionTarget.userId)} testID="action-kick-participant">
            <View style={[styles.sheetActionIcon, { backgroundColor: 'rgba(239,68,68,0.12)' }]}>
              <UserMinus size={18} color={tokens.danger} />
            </View>
            <Text style={[styles.sheetActionText, { color: tokens.danger }]}>Remove from Meeting</Text>
          </TouchableOpacity>

          {/* Cancel */}
          <TouchableOpacity style={styles.cancelBtn} onPress={() => setActionTarget(null)}>
            <Text style={styles.cancelText}>Cancel</Text>
          </TouchableOpacity>
        </View>
      </Modal>
    );
  };

  /* ── main render ──────────────────────────────────────────────────────── */
  const rawSource =
    isLargeRoomRosterTruncated && searchQuery.trim().length > 0 && queriedParticipants
      ? queriedParticipants
      : participants;
  const effectiveSource = getVisibleHumanParticipants(rawSource);

  const filteredList = searchQuery.trim().length > 0 && !isLargeRoomRosterTruncated
    ? effectiveSource.filter(p => p.name?.toLowerCase().includes(searchQuery.trim().toLowerCase()))
    : effectiveSource;

  const raisedHands = [...filteredList]
    .filter((p) => p.isHandRaised)
    .sort((a, b) => {
      const tsA = typeof a.handRaisedAt === 'number' && a.handRaisedAt > 0 ? a.handRaisedAt : Number.MAX_SAFE_INTEGER;
      const tsB = typeof b.handRaisedAt === 'number' && b.handRaisedAt > 0 ? b.handRaisedAt : Number.MAX_SAFE_INTEGER;
      if (tsA !== tsB) return tsA - tsB;
      return (a.name || '').localeCompare(b.name || '');
    });
  const hosts      = sortAlphabetically(filteredList.filter(p => p.role === 'host' || p.role === 'co-host'));
  const presenters = sortAlphabetically(filteredList.filter(p => p.role === 'presenter'));
  const attendees  = sortAlphabetically(filteredList.filter(p => p.role === 'attendee' || p.role === 'guest' || !ROLE_LABEL[p.role]));
  const sortedWaitingRoom = sortAlphabetically(waitingRoom);

  const botCount = participants.filter(p => isSystemParticipant(p)).length;
  const humanParticipants = getVisibleHumanParticipants(participants);
  const displayedTotal = Math.max(Math.max(0, totalParticipantCount - botCount), humanParticipants.length);

  const { isTablet } = useResponsiveLayout();

  return (
    <View style={[styles.container, isTablet && styles.tabletContainer]}>
      <View style={styles.header}>
        <Text style={styles.title}>Participants ({displayedTotal})</Text>
        <TouchableOpacity onPress={() => setActivePane('none')} style={styles.closeBtn}>
          <Text style={styles.closeText}>✕</Text>
        </TouchableOpacity>
      </View>

      {/* Search Bar */}
      <View style={styles.searchBarWrap}>
        <Search size={15} color={tokens.textMuted} />
        <TextInput
          style={styles.searchInput}
          placeholder="Search participants..."
          placeholderTextColor={tokens.textMuted}
          value={searchQuery}
          onChangeText={setSearchQuery}
          testID="participants-search-input"
        />
      </View>

      <ScrollView style={styles.listContainer} contentContainerStyle={{ paddingBottom: safeBottom + 16 }}>

        {/* Host Waiting Room Settings & Admission Queue */}
        {canManage && (
          <View style={styles.section} testID="participants-waiting-room-section">
            <View style={styles.waitingToggleCard}>
              <View style={styles.waitingToggleLeft}>
                <View style={styles.waitingToggleTitleRow}>
                  <Shield
                    size={15}
                    color={!bypassWaitingRoom ? tokens.primary : tokens.textMuted}
                  />
                  <Text style={styles.waitingToggleTitle}>Waiting Room</Text>
                  <View
                    style={[
                      styles.roleBadge,
                      !bypassWaitingRoom
                        ? { backgroundColor: 'rgba(16,185,129,0.16)' }
                        : { backgroundColor: 'rgba(148,163,184,0.16)' },
                    ]}
                  >
                    <Text
                      style={{
                        fontSize: 10,
                        fontWeight: '700',
                        color: !bypassWaitingRoom ? tokens.primary : tokens.textMuted,
                      }}
                    >
                      {!bypassWaitingRoom ? 'ON' : 'OFF'}
                    </Text>
                  </View>
                </View>
                <Text style={styles.waitingToggleSub}>
                  {!bypassWaitingRoom
                    ? 'Hold guests & attendees until admitted by a host'
                    : 'Direct entry enabled — anyone with the link joins immediately'}
                </Text>
              </View>
              <Switch
                value={!bypassWaitingRoom}
                onValueChange={handleToggleWaitingRoom}
                trackColor={{ false: tokens.border, true: tokens.primary }}
                thumbColor="#fff"
                accessibilityLabel="Enable or disable waiting room"
                testID="participants-waiting-room-switch"
              />
            </View>

            {waitingRoom.length > 0 && (
              <View style={{ marginTop: 12 }}>
                <View style={styles.waitingHeaderRow}>
                  <Text style={styles.sectionTitle}>Waiting to Join ({waitingRoom.length})</Text>
                  <View style={styles.bulkWaitingActions}>
                    <TouchableOpacity onPress={handleDenyAll} style={[styles.actionBtn, styles.denyBtn]} testID="deny-all-btn">
                      <Text style={styles.denyText}>Deny All</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={handleAdmitAll} style={[styles.actionBtn, styles.admitBtn]} testID="admit-all-btn">
                      <Text style={styles.admitText}>Admit All</Text>
                    </TouchableOpacity>
                  </View>
                </View>
                {sortedWaitingRoom.map(user => (
                  <View key={user.userId} style={styles.userRow}>
                    <View style={styles.avatarCircle}>
                      <Text style={styles.avatarText}>
                        {user.name?.trim().split(/\s+/).map((w: string) => w[0]).slice(0, 2).join('').toUpperCase()}
                      </Text>
                    </View>
                    <View style={styles.userInfo}>
                      <Text style={styles.userName}>{user.name}</Text>
                    </View>
                    <View style={styles.actions}>
                      <TouchableOpacity onPress={() => handleDeny(user.userId)} style={[styles.actionBtn, styles.denyBtn]}>
                        <Text style={styles.denyText}>Deny</Text>
                      </TouchableOpacity>
                      <TouchableOpacity onPress={() => handleAdmit(user.userId)} style={[styles.actionBtn, styles.admitBtn]}>
                        <Text style={styles.admitText}>Admit</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                ))}
              </View>
            )}
          </View>
        )}

        {/* Raised Hands Queue (Chronological, with numbered badges and Host Lower / Lower All) */}
        {raisedHands.length > 0 && (
          <View style={styles.section} testID="raised-hands-section">
            <View style={styles.waitingHeaderRow}>
              <Text style={styles.sectionTitle}>Raised Hands ({raisedHands.length})</Text>
              {canManage && (
                <TouchableOpacity
                  onPress={handleLowerAllHands}
                  style={[styles.actionBtn, styles.lowerHandInlineBtn]}
                  testID="lower-all-hands-btn"
                >
                  <Text style={styles.lowerHandInlineText}>Lower All</Text>
                </TouchableOpacity>
              )}
            </View>
            {raisedHands.map((user, idx) => renderParticipant(user, idx + 1))}
          </View>
        )}

        {/* Hosts / Co-hosts */}
        {hosts.length > 0 && (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Host{hosts.length > 1 ? 's' : ''} ({hosts.length})</Text>
            {hosts.map(renderParticipant)}
          </View>
        )}

        {/* Presenters */}
        {presenters.length > 0 && (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Presenters ({presenters.length})</Text>
            {presenters.map(renderParticipant)}
          </View>
        )}

        {/* Attendees */}
        {attendees.length > 0 && (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Attendees ({attendees.length})</Text>
            {attendees.map(renderParticipant)}
          </View>
        )}
      </ScrollView>

      {renderActionSheet()}
    </View>
  );
};

const getStyles = (t: any) => StyleSheet.create({
  container: {
    position: 'absolute',
    bottom: 0, left: 0, right: 0,
    height: '75%',
    backgroundColor: t.bgElevated,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    shadowColor: '#000', shadowOffset: { width: 0, height: -5 },
    shadowOpacity: t.shadowOpacity, shadowRadius: 10, elevation: 10,
    zIndex: 100,
  },
  tabletContainer: {
    left: undefined,
    right: 16,
    bottom: 92,
    width: 400,
    height: '76%',
    borderRadius: 22,
    borderWidth: 1,
    borderColor: t.border,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: t.border,
  },
  title: { color: t.textPrimary, fontSize: 18, fontWeight: 'bold', fontFamily: 'Inter' },
  closeBtn: { padding: 4 },
  closeText: { color: t.textMuted, fontSize: 20 },
  searchBarWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: t.bg,
    marginHorizontal: 16,
    marginTop: 12,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: t.border,
    height: 40,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    color: t.textPrimary,
    fontSize: 14,
    paddingVertical: 0,
  },
  listContainer: { flex: 1, padding: 16 },
  waitingHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  waitingToggleCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 12,
    borderRadius: 14,
    backgroundColor: t.bg,
    borderWidth: 1,
    borderColor: t.border,
    gap: 12,
  },
  waitingToggleLeft: {
    flex: 1,
  },
  waitingToggleTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 3,
  },
  waitingToggleTitle: {
    color: t.textPrimary,
    fontSize: 14,
    fontWeight: '700',
    fontFamily: 'Inter',
  },
  waitingToggleSub: {
    color: t.textMuted,
    fontSize: 11.5,
    lineHeight: 15,
  },
  bulkWaitingActions: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  section: { marginBottom: 20 },
  sectionTitle: {
    color: t.textMuted, fontSize: 11, fontWeight: '700',
    marginBottom: 10, textTransform: 'uppercase', letterSpacing: 0.8,
  },
  userRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    backgroundColor: t.bgElevated,
    borderRadius: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: t.border,
  },
  avatarCircle: {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: t.bgActive,
    justifyContent: 'center', alignItems: 'center',
    marginRight: 12,
  },
  avatarText: { color: t.textPrimary, fontSize: 13, fontWeight: '700' },
  userInfo: { flex: 1 },
  nameRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 2 },
  userName: { color: t.textPrimary, fontSize: 14, fontWeight: '600', fontFamily: 'Inter', flexShrink: 1 },
  roleRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 4 },
  roleText: { color: t.textMuted, fontSize: 11, marginTop: 0 },
  roleBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 6, paddingVertical: 2,
    borderRadius: 4,
  },
  roleBadgeText: { fontSize: 10, fontWeight: '700', fontFamily: 'Inter' },
  statusBadgeReconnecting: {
    backgroundColor: 'rgba(239,68,68,0.16)',
    borderWidth: 1,
    borderColor: 'rgba(239,68,68,0.35)',
  },
  statusBadgeAudioIssue: {
    backgroundColor: 'rgba(239,68,68,0.16)',
    borderWidth: 1,
    borderColor: 'rgba(239,68,68,0.35)',
  },
  statusBadgeWarning: {
    backgroundColor: 'rgba(245,158,11,0.16)',
    borderWidth: 1,
    borderColor: 'rgba(245,158,11,0.35)',
  },
  statusBadgeHandRaised: {
    backgroundColor: 'rgba(245,158,11,0.18)',
    borderWidth: 1,
    borderColor: 'rgba(245,158,11,0.4)',
    marginLeft: 6,
  },
  statusBadgePinned: {
    backgroundColor: 'rgba(59,130,246,0.16)',
    borderWidth: 1,
    borderColor: 'rgba(59,130,246,0.35)',
    marginLeft: 6,
  },
  statusBadgeTextPinned: {
    color: '#60a5fa',
    fontSize: 10,
    fontWeight: '700',
    fontFamily: 'Inter',
  },
  lowerHandInlineBtn: {
    backgroundColor: 'rgba(245,158,11,0.16)',
    borderWidth: 1,
    borderColor: 'rgba(245,158,11,0.4)',
  },
  lowerHandInlineText: {
    color: '#f59e0b',
    fontWeight: '700',
    fontSize: 11,
  },
  statusBadgeTextDanger: {
    color: '#f87171',
    fontSize: 10,
    fontWeight: '700',
    fontFamily: 'Inter',
  },
  statusBadgeTextWarning: {
    color: '#fbbf24',
    fontSize: 10,
    fontWeight: '700',
    fontFamily: 'Inter',
  },

  actions: { flexDirection: 'row' },
  actionBtn: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 6, marginLeft: 8 },
  admitBtn: { backgroundColor: t.success },
  admitText: { color: '#fff', fontWeight: '700', fontSize: 12 },
  denyBtn: { backgroundColor: t.danger },
  denyText: { color: '#fff', fontWeight: '700', fontSize: 12 },

  // Action sheet modal
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
  },
  actionSheet: {
    backgroundColor: t.bgElevated,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 16,
    paddingTop: 12,
  },
  sheetHandle: {
    width: 40, height: 4, borderRadius: 2,
    backgroundColor: t.border,
    alignSelf: 'center',
    marginBottom: 16,
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 16,
    paddingHorizontal: 4,
  },
  sheetAvatar: {
    width: 44, height: 44, borderRadius: 22,
    backgroundColor: t.bgActive,
    justifyContent: 'center', alignItems: 'center',
    marginRight: 12,
  },
  sheetAvatarText: { color: t.textPrimary, fontSize: 16, fontWeight: '700' },
  sheetName: { color: t.textPrimary, fontSize: 16, fontWeight: '700', fontFamily: 'Inter' },
  sheetRole: { color: t.textMuted, fontSize: 12, marginTop: 2 },
  sheetDivider: { height: 1, backgroundColor: t.border, marginBottom: 8 },

  sheetAction: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 8,
    borderRadius: 12,
    marginBottom: 2,
  },
  sheetActionIcon: {
    width: 36, height: 36, borderRadius: 18,
    justifyContent: 'center', alignItems: 'center',
    marginRight: 12,
  },
  sheetActionText: {
    color: t.textPrimary,
    fontSize: 15,
    fontWeight: '600',
    fontFamily: 'Inter',
  },
  cancelBtn: {
    marginTop: 8,
    paddingVertical: 14,
    borderRadius: 12,
    backgroundColor: t.bg,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: t.border,
  },
  cancelText: {
    color: t.textMuted,
    fontSize: 15,
    fontWeight: '600',
    fontFamily: 'Inter',
  },
});
