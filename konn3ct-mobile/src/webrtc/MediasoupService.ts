import { Device, types } from 'mediasoup-client';
import { MediaStream, mediaDevices } from 'react-native-webrtc';
import { useAuthStore } from '../store/useAuthStore';
import { useMeetingStore, type ConnectionState, type CatchUpSummary } from '../store/useMeetingStore';
import { NetworkAdaptationController, type DirectionalStats } from './NetworkAdaptationController';
import PipService from '../native/KonnPip';
import MeetingService from '../native/MeetingService';
import { APP_CONFIG } from '../config/appConfig';

// Signal server domain — read from EXPO_PUBLIC_BACKEND_DOMAIN.
// Falls back to extracting the hostname from EXPO_PUBLIC_EDGE_FRONTEND_URL.
const EDGE_URL = process.env.EXPO_PUBLIC_EDGE_FRONTEND_URL || 'https://meet.konn3ct.com';
export const SIGNAL_SERVER_DOMAIN =
  process.env.EXPO_PUBLIC_BACKEND_DOMAIN ||
  EDGE_URL.replace(/^https?:\/\//, '').split('/')[0];
const BACKEND_DOMAIN = SIGNAL_SERVER_DOMAIN;

export interface RemoteParticipant {
  id: string;
  name: string;
  stream: MediaStream;
  screenStream?: MediaStream;
}

export interface PendingConsumeItem {
  producerId: string;
  peerId: string;
  kind: string;
  appData: any;
  userName?: string;
  retryCount?: number;
  retries?: number;
}

export class MediasoupService {
  private static activeInstance: MediasoupService | null = null;
  public participantId: string = Math.random().toString(36).substring(2, 15);
  private ws: WebSocket | null = null;
  private device: Device | null = null;
  
  private sendTransport: types.Transport | null = null;
  private recvTransport: types.Transport | null = null;
  
  private localVideoProducer: types.Producer | null = null;
  public localAudioProducer: types.Producer | null = null;
  private screenShareProducer: types.Producer | null = null;
  private screenAudioShareProducer: types.Producer | null = null;
  public localScreenTrack: MediaStreamTrack | null = null;
  public localScreenAudioTrack: MediaStreamTrack | null = null;
  private consumers: Map<string, types.Consumer> = new Map();
  private remoteStreams: Map<string, MediaStream> = new Map();
  private remoteScreenStreams = new Map<string, MediaStream>();
  private screenConsumerIds = new Set<string>();  // consumer IDs that belong to screen shares
  private consumerPeerIds = new Map<string, string>(); // consumerId → peerId
  private peerNames = new Map<string, string>();  // userId → display name cache
  private pendingRequests = new Map<string, { requestId: string; resolve: Function; reject: Function; timeoutId: any }[]>();
  private pingInterval: ReturnType<typeof setInterval> | null = null;
  private _lastPongTime: number = Date.now();
  private _lastPingWallClockTime: number = Date.now();
  public lastPingAt: number = 0;
  public lastPongAt: number = 0;
  public pingRtt: number = 0;

  // Session resumption & generation fencing (matches Web webrtc.ts)
  public meetingInstanceId: string | null = null;
  public resumeToken: string | null = null;
  public sessionGeneration: number | null = null;
  public admissionGeneration: number | null = null;
  private _sessionStateVersion = 0;

  // Priority-sorted batched consumer queue & self-healing state
  private readonly CONSUME_BATCH_SIZE = 4;
  private _consumeQueue: PendingConsumeItem[] = [];
  private _inFlightConsumes = new Set<string>();
  private _consumeQueueTimer: ReturnType<typeof setTimeout> | null = null;
  private _lastSpeakerAudioReconcileAt = 0;

  // Mic intent fencing & outbound audio health watchdog
  private _desiredMicMuted = false;
  private _micIntentVersion = 0;
  private _micNeedsFreshTrackAfterInterruption = false;
  private _outboundAudioWatchdogInterval: ReturnType<typeof setInterval> | null = null;
  private _iceDisconnectedTimers: {
    send?: ReturnType<typeof setTimeout>;
    recv?: ReturnType<typeof setTimeout>;
  } = {};
  private _lastMicTrackRecoveryAt = 0;
  private _lastCameraTrackRecoveryAt = 0;
  private _isRestoringCamera = false;
  private _audioAutoRecoveryAttempts = 0;
  private readonly MAX_AUDIO_AUTO_RECOVERY_ATTEMPTS = 3;
  private _audioAutoRecoveryCooldownUntil = 0;
  private _isResettingAudio = false;

  // Adaptive Network Controller, Survival Degradation Ladder & Telemetry
  public adaptationController = new NetworkAdaptationController();
  private _networkMonitorInterval: ReturnType<typeof setInterval> | null = null;
  private _clientStatsInterval: ReturnType<typeof setInterval> | null = null;
  private _prevBytesSent = 0;
  private _prevBytesReceived = 0;
  private _prevPacketsSent = 0;
  private _prevPacketsLostSent = 0;
  private _prevPacketsReceived = 0;
  private _prevPacketsLostRecv = 0;
  private _prevStatsTimestamp = 0;
  private _prevConsumerStats = new Map<string, {
    packetsReceived: number;
    packetsLost: number;
    concealedSamples: number;
    totalSamplesReceived: number;
    jitterBufferDelay: number;
    jitterBufferEmittedCount: number;
  }>();
  public degradationStage: 'normal' | 'audio_only' | 'transcript_only' | 'disconnected' = 'normal';
  private _manualTranscriptOnly = false;
  private _severeAudioLossWindows = 0;
  private _goodAudioRecoveryWindows = 0;
  private _degradedSinceTimestamp: number | null = null;
  private _cameraSuppressedByNetwork = false;

  // Reconnection state machine
  private _reconnectAttempts = 0;
  private _maxReconnectAttempts = 5;
  private _maxReconnectDuration = 60000; // 60 seconds total timeout
  private _reconnectStartTime = 0;
  private _isReconnecting = false;
  private _intentionalDisconnect = false;
  private _lastMeetingToken?: string;
  private _lastSignalUrl?: string;

  public getSessionToken(): string | undefined {
    return this._lastMeetingToken;
  }
  private _connectionState: ConnectionState = 'connected';
  private _reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private _inCallManagerStarted = false;
  private _recoveryGeneration = 0;
  private _activeRecoveryId: string | null = null;

  // Generation IDs — stale events from old sockets/transports are ignored
  private _socketGeneration = 0;
  private _sendTransportGeneration = 0;
  // (Note: _recvTransportGeneration exists at line 75)

  // PiP lifecycle state — prevents false reconnects on PiP entry/exit
  private _isInPiP = false;
  private _wasInPiP = false;
  private _pipTransitionUntil = 0;
  private _foregroundHealthTimer: ReturnType<typeof setTimeout> | null = null;
  private _isRequestingDisplayMedia = false;
  private _displayMediaGraceUntil = 0;
  private _screenShareWatchdogTimer: ReturnType<typeof setInterval> | null = null;

  // Receive-media restoration guard (idempotency)
  private _isRestoringReceiveMedia = false;

  // PiP-deferred reconnection: set when WS drops during PiP,
  // so we can reconnect with full retry budget when the user returns.
  private _needsReconnectOnForeground = false;

  // Transport generation — incremented each time recvTransport is recreated;
  // consumers from older generations are considered stale.
  private _recvTransportGeneration = 0;

  // Authoritative snapshot of remote producers (updated on every getProducers response)
  private _remoteProducerSnapshot: Array<{producerId: string; userId: string; kind: string; appData: any}> = [];

  // Authoritative desired media state — retained across reconnection.
  // Updated by enableMic/disableMic/enableCamera/disableCamera.
  // Recovery reads these to decide what to republish.
  private _desiredMicEnabled = false;
  private _desiredCameraEnabled = false;
  private _lastAudioTrack: MediaStreamTrack | null = null;
  private _lastVideoTrack: MediaStreamTrack | null = null;
  // Legacy compat fields — preserveMediaState() writes these for MeetingScreen
  private _wasMicEnabled = false;
  private _wasCameraEnabled = false;
  private _lastAudioRoute: string | null = null;

  // Mutex: only one rebuildMediaSession may run at a time
  private _isRebuildingMedia = false;
  // Handshake timeout for connect()
  private _handshakeTimer: ReturnType<typeof setTimeout> | null = null;

  // TURN credential refresh state
  public currentIceServers: any[] = [];
  public turnCredentialsMeta: {
    ttlSeconds: number;
    issuedAt: number;
    expiresAt: number;
    refreshAfterSeconds: number;
    refreshAt: number;
  } | null = null;
  private _turnRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private _turnRefreshRetryAttempts = 0;
  private readonly _maxTurnRefreshRetries = 5;
  private _inFlightTurnRefresh: Promise<boolean> | null = null;

  // Buffered one-shot events — cached during lobby handoff so MeetingScreen
  // can replay them after setting up its callbacks.
  private _cachedParticipantsList: any[] | null = null;
  private _cachedParticipantsMeta: { totalParticipantCount?: number; isLargeRoomRosterTruncated?: boolean } | null = null;
  private _cachedChatHistory: any[] | null = null;
  private _cachedPollHistory: any[] | null = null;
  private _cachedUserJoined: any[] = [];

  // Connection State
  
  // Callbacks
  private onStreamUpdateCallback: ((streams: RemoteParticipant[]) => void) | null = null;
  public onParticipantsList?: (participants: any[], meta?: { totalParticipantCount?: number; isLargeRoomRosterTruncated?: boolean }) => void;
  public onUserJoined?: (user: any) => void;
  public onUserLeft?: (userId: string) => void;
  public onChatMessage?: (msg: any) => void;
  public onChatHistory?: (messages: any[]) => void;
  public onChatCleared?: () => void;
  public onReaction?: (reaction: any) => void;
  public onPollCreate?: (poll: any) => void;
  public onPollVote?: (vote: any) => void;
  public onPollEnd?: (data: { pollId: string }) => void;
  public onPollHistory?: (polls: any[]) => void;
  public onWaitingRoomRequest?: (user: any) => void;
  public onWaitingRoomDenied?: (userId: string) => void;
  public onWaitingRoomDeniedAll?: () => void;
  public onForceMute?: (reason?: string) => void;
  public onAskToUnmute?: (hostName: string) => void;
  public onMuteStateChange?: (userId: string, isMuted: boolean, participantId?: string) => void;
  public onCameraStateChange?: (msg: { userId: string; participantId?: string; isCameraOn: boolean; audioOnlyMode?: boolean; videoSuspendedReason?: 'network' | 'user_off' | 'network_auto' | 'low_bandwidth_mode' | null }) => void;
  public onHandRaise?: (msg: any) => void;
  public onActiveSpeaker?: (userIds: string[], participantIds?: string[]) => void;
  public onRecordingStarted?: () => void;
  public onRecordingStopping?: () => void;
  public onRecordingStopped?: () => void;
  public onSessionStatusChange?: (status: string) => void;
  public onReconnecting?: (attempt: number) => void;
  public onReconnected?: () => void;
  public onReconnectFailed?: () => void;
  public onConnectionStateChanged?: (state: ConnectionState) => void;
  public onMediaRestored?: (replacementStream?: MediaStream) => void;
  public onCaptionReceived?: (userId: string, text: string, isFinal: boolean, lang: string, translations?: Record<string, string>, name?: string) => void;
  public onForceVideoOff?: (reason?: string) => void;
  public onRoomSettingsUpdated?: (settings: any, updatedBy?: string) => void;
  public onMuteAllResult?: (success: boolean, message?: string) => void;
  public onRoomSettingsResult?: (success: boolean, message?: string) => void;
  public onScreenShareStarted?: (userId: string, producerId: string) => void;
  public onScreenShareStopped?: (userId: string, producerId: string, participantId?: string) => void;
  public onScreenShareStoppedByHost?: (userId: string, producerId: string) => void;
  public onScreenSharePolicyChanged?: (mode: 'EVERYONE' | 'HOSTS_ONLY' | 'SELECTED', version?: number) => void;
  public onParticipantScreenSharePermissionChanged?: (userId: string, permission: 'DEFAULT' | 'ALLOW' | 'BLOCK', version?: number, targetParticipantId?: string) => void;
  public onRoleChanged?: (userId: string, newRole: string, participantId?: string) => void;
  public onParticipantPingReceived?: (ping: { pingId: string; senderId?: string; senderDisplayName?: string; fromName?: string; roomId?: string }) => void;
  public onPingStatus?: (status: { status: string; pingId?: string; targetUserId?: string }) => void;
  public onDirectionalNetworkQualityChange?: (stats: DirectionalStats) => void;
  public onParticipantNetworkQuality?: (userId: string, quality: 'good' | 'unstable_network' | 'poor_network' | 'reconnecting', participantId?: string, degradationMode?: string) => void;
  public onAudioStatusChanged?: (status: 'connected' | 'connecting' | 'reconnecting' | 'failed' | 'muted') => void;
  public onRemoteAudioConnectionStatus?: (msg: { userId: string; participantId?: string; audioConnectionStatus: 'connected' | 'connecting' | 'reconnecting' | 'failed' | 'muted' }) => void;
  public audioConnectionStatus: 'connected' | 'connecting' | 'reconnecting' | 'failed' | 'muted' = 'muted';
  public onDegradationStageChange?: (stage: 'normal' | 'audio_only' | 'transcript_only' | 'disconnected', reason?: string) => void;
  public onCatchUpSummaryReceived?: (summary: CatchUpSummary) => void;
  public onSessionExpiredOrSlept?: (reason: 'sleep_timeout' | 'new_meeting_instance') => void;
  public onMeetingStartedAt?: (timestamp: number) => void;
  public onNoteUpdate?: (content: string, userId?: string) => void;
  public onQAUpdated?: (msg: any) => void;
  public onECinemaUpdate?: (link: string | null) => void;
  public onECinemaAction?: (msg: { action: 'play' | 'pause'; time?: number; currentTime?: number; timestamp?: number }) => void;
  public onDonationStatusReceived?: (active: boolean, totalDonations?: number) => void;
  public onDonationSuccessReceived?: (userId: string, name: string, amount: number, currency: string) => void;
  public onSyncPanel?: (panel: any) => void;
  
  public roomId: string;
  public sessionStatus?: string;
  public currentUserId?: string;
  public currentUserRole?: string;
  
  constructor(roomId: string) {
    this.roomId = roomId;
  }

  // --- Collaboration Methods ---
  public sendChatMessage(message: string, targetUserId?: string, fileUrl?: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'chat', message, targetUserId, fileUrl }));
    }
  }

  public clearChat() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'clear_chat' }));
    }
  }

  public sendReaction(reaction: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'reaction', reaction }));
    }
  }

  public sendHandRaise(isRaised: boolean) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'hand_raise', isHandRaised: isRaised }));
    }
  }

  public lowerHand(targetUserId: string, targetParticipantId?: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({
        type: 'lower_hand',
        targetUserId,
        userId: targetUserId,
        targetParticipantId: targetParticipantId || targetUserId,
        participantId: targetParticipantId || targetUserId,
      }));
    }
  }

  public lowerAllHands() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'lower_all_hands' }));
    }
  }

  public pinParticipantForEveryone(targetUserId: string, targetParticipantId?: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({
        type: 'pin_participant',
        targetUserId,
        userId: targetUserId,
        targetParticipantId: targetParticipantId || targetUserId,
        participantId: targetParticipantId || targetUserId,
      }));
    }
  }

  public unpinParticipantForEveryone(targetUserId: string, targetParticipantId?: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({
        type: 'unpin_participant',
        targetUserId,
        userId: targetUserId,
        targetParticipantId: targetParticipantId || targetUserId,
        participantId: targetParticipantId || targetUserId,
      }));
    }
  }

  public clearAllPinnedParticipants() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'clear_pinned_participants' }));
    }
  }

  public sendStartRecording() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'start_recording' }));
    }
  }

  public sendStopRecording() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'stop_recording' }));
    }
  }

  public createPoll(pollId: string, question: string, options: any[]) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'poll_create', pollId, question, options }));
    }
  }

  public votePoll(pollId: string, optionId: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'poll_vote', pollId, optionId }));
    }
  }

  public endPoll(pollId: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'end_poll', pollId }));
    }
  }

  public admitUser(userId: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'admit_user', userId }));
    }
  }

  public denyUser(userId: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'deny_user', userId }));
    }
  }

  public admitAllUsers() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'admit_all' }));
      useMeetingStore.getState().clearWaitingRoom();
    }
  }

  public denyAllUsers() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'deny_all' }));
      useMeetingStore.getState().clearWaitingRoom();
    }
  }

  public kickUser(userId: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'kick_user', userId }));
    }
  }

  public changeUserRole(userId: string, newRole: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'change_role', userId, newRole }));
    }
  }

  public askToUnmute(userId: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'ask_to_unmute', userId }));
    }
  }

  public forceVideoOff(userId?: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'force_video_off', userId }));
    }
  }

  public endMeetingForAll() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'end_meeting' }));
    }
  }

  public sendLeaveMeeting() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'leave_meeting' }));
    }
  }

  public forceMute(userId?: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'force_mute', userId }));
    }
  }

  public forceMuteUser(userId?: string) {
    this.forceMute(userId);
  }

  public sendGroupPhotoStart(sessionId: string, countdownSec: number = 3, templateId: string = 'auditorium') {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'group_photo_start', sessionId, countdownSec, templateId }));
    }
  }

  public sendGroupPhotoFrame(sessionId: string, frameDataUrl: string | null, hasCamera: boolean = true) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'group_photo_frame', sessionId, frameDataUrl, hasCamera }));
    }
  }

  public sendGroupPhotoShare(sessionId: string, photoDataUrl: string, templateId: string, title?: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'group_photo_share', sessionId, photoDataUrl, templateId, title }));
    }
  }

  /**
   * Mute all participants. Uses the backend's existing force_mute handler
   * with a target group instead of a specific userId.
   * @param target - 'all_except_hosts' (default) or 'all_except_presenters' or 'all'
   */
  public muteAll(target: 'all' | 'all_except_hosts' | 'all_except_presenters' = 'all_except_hosts') {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      console.log(`[MediasoupService] Sending muteAll with target: ${target}`);
      this.ws.send(JSON.stringify({ type: 'force_mute', target }));
    }
  }

  /**
   * Update room settings. Uses the backend's existing update_room_settings handler.
   * @param settings - Partial room settings to update (e.g. { chatLocked: true })
   */
  public updateRoomSettings(settings: {
    chatLocked?: boolean;
    micLocked?: boolean;
    videoLocked?: boolean;
    bypassWaitingRoom?: boolean;
    waitingRoomEnabled?: boolean;
  }) {
    const normalized = { ...settings };
    if (normalized.waitingRoomEnabled !== undefined && normalized.bypassWaitingRoom === undefined) {
      normalized.bypassWaitingRoom = !normalized.waitingRoomEnabled;
    } else if (normalized.bypassWaitingRoom !== undefined && normalized.waitingRoomEnabled === undefined) {
      normalized.waitingRoomEnabled = !normalized.bypassWaitingRoom;
    }
    if (normalized.bypassWaitingRoom !== undefined) {
      useMeetingStore.getState().setRoomSettings({ bypassWaitingRoom: normalized.bypassWaitingRoom });
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      console.log(`[MediasoupService] Sending updateRoomSettings:`, normalized);
      this.ws.send(JSON.stringify({ type: 'update_room_settings', settings: normalized }));
    }
  }

  public setScreenSharePolicy(mode: 'EVERYONE' | 'HOSTS_ONLY' | 'SELECTED', stopExistingShares: boolean = false) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'set_screen_share_policy', mode, stopExistingShares }));
      useMeetingStore.getState().setScreenSharePolicyMode(mode);
    }
  }

  public setParticipantScreenSharePermission(targetParticipantId: string, permission: 'DEFAULT' | 'ALLOW' | 'BLOCK') {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'set_participant_screen_share_permission', targetParticipantId, permission }));
      useMeetingStore.getState().setParticipantScreenSharePermissionState(targetParticipantId, permission);
    }
  }

  public stopParticipantScreenShare(targetParticipantId: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'stop_participant_screen_share', targetParticipantId }));
    }
  }

  public stopAllParticipantScreenShares() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'stop_all_participant_screen_shares' }));
    }
  }

  public pingParticipant(targetUserId: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      const pingId = `ping-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      this.ws.send(JSON.stringify({ type: 'ping_participant', targetUserId, pingId }));
    }
  }

  public pingDeliveryAck(pingId: string, stats?: any) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'ping_delivery_ack', pingId, stats }));
    }
  }

  public queryParticipants(search: string, offset: number = 0, limit: number = 50, roleFilter: string = 'all') {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({
        type: 'query_participants',
        search,
        offset,
        limit,
        roleFilter,
      }));
    }
  }

  public setCaptionLanguage(language: string) {
    if (!APP_CONFIG.SHOW_AI_INTELLIGENCE) return;
    useMeetingStore.getState().setCaptionLanguage(language);
    useMeetingStore.getState().setTranslationLanguage(language);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({
        type: 'set_caption_language',
        targetLanguage: language,
        language,
      }));
    }
  }

  public setSpokenLanguage(language: string) {
    if (!APP_CONFIG.SHOW_AI_INTELLIGENCE) return;
    useMeetingStore.getState().setSpokenLanguage(language);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({
        type: 'set_spoken_language',
        spokenLanguage: language,
        language,
      }));
    }
  }

  public sendNoteUpdate(content: string) {
    useMeetingStore.getState().setSharedNoteContent(content);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'note_update', content }));
    }
  }

  public askQuestion(question: string, isAnonymous: boolean = false) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'qa_ask', question, isAnonymous }));
    }
  }

  public upvoteQuestion(questionId: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'qa_upvote', questionId }));
    }
  }

  public answerQuestion(questionId: string, answerText: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'qa_answer', questionId, answer: answerText }));
    }
  }

  public deleteQuestion(questionId: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'qa_delete', questionId }));
    }
  }

  public sendECinemaUpdate(link: string | null) {
    useMeetingStore.getState().setECinemaLink(link);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'ecinema_update', link }));
    }
  }

  public sendECinemaAction(action: 'play' | 'pause', time?: number) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'ecinema_action', action, time }));
    }
  }

  public sendDonationStatus(active: boolean) {
    if (!APP_CONFIG.SHOW_DONATIONS) return;
    useMeetingStore.getState().setIsDonationActive(active);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'donation_status', active }));
    }
  }

  public sendDonationSuccess(amount: number, currency: string = 'NGN') {
    if (!APP_CONFIG.SHOW_DONATIONS) return;
    if (typeof amount === 'number' && amount > 0) {
      useMeetingStore.getState().addDonationAmount(amount);
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'donation_success', amount, currency }));
    }
  }

  public sendSyncPanel(panel: string | null) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'sync_panel', panel }));
    }
  }

  // --- Connection state machine ---

  /** Get current connection state */
  public getConnectionState(): ConnectionState {
    return this._connectionState;
  }

  /** Transition to a new connection state with logging */
  private _setConnectionState(newState: ConnectionState) {
    if (this._connectionState === newState) return;
    const prev = this._connectionState;
    this._connectionState = newState;
    console.log(`[Reconnect] State transition: ${prev} → ${newState}`);
    useMeetingStore.getState().setConnectionState(newState);
    if (this.onConnectionStateChanged) this.onConnectionStateChanged(newState);
  }

  // --- Media state getters (for UI to check actual track/producer state) ---

  /** Returns true only if the audio producer exists and is not closed */
  public get isMicProducerActive(): boolean {
    return this.localAudioProducer != null && !this.localAudioProducer.closed;
  }

  /** Returns true only if the video producer exists and is not closed */
  public get isCameraProducerActive(): boolean {
    return this.localVideoProducer != null && !this.localVideoProducer.closed;
  }

  /** Preserve the current media state before backgrounding or disconnection.
   * Uses actual producer track state — not UI booleans.
   * Also captures track references for recovery reuse. */
  public preserveMediaState() {
    // Authoritative desired state already tracked by enableMic/disableMic etc.
    // Sync legacy _was* fields for MeetingScreen compat
    this._wasMicEnabled = this._desiredMicEnabled;
    this._wasCameraEnabled = this._desiredCameraEnabled;

    // Ensure track references are captured from producers if not already set
    if (!this._lastAudioTrack && this.localAudioProducer?.track) {
      this._lastAudioTrack = this.localAudioProducer.track as unknown as MediaStreamTrack;
    }
    if (!this._lastVideoTrack && this.localVideoProducer?.track) {
      this._lastVideoTrack = this.localVideoProducer.track as unknown as MediaStreamTrack;
    }

    console.log(`[MediaState] Preserved: mic=${this._desiredMicEnabled}, camera=${this._desiredCameraEnabled}, audioTrack=${!!this._lastAudioTrack}, videoTrack=${!!this._lastVideoTrack}`);
  }

  /** Get the preserved mic state (whether mic was active before disconnect) */
  public get wasMicEnabled(): boolean { return this._wasMicEnabled; }
  /** Get the preserved camera state (whether camera was active before disconnect) */
  public get wasCameraEnabled(): boolean { return this._wasCameraEnabled; }

  /** Track whether InCallManager has been started (for idempotent calls) */
  public get isInCallManagerStarted(): boolean { return this._inCallManagerStarted; }
  public set isInCallManagerStarted(v: boolean) { this._inCallManagerStarted = v; }

  // ── PiP Lifecycle Notifications ────────────────────────────────────────────

  /**
   * Called by MeetingScreen when PiP mode is entered.
   * Marks the PiP transition window so foreground health checks are not
   * misclassified as genuine background disconnections.
   */
  public notifyPipEntered(): void {
    console.log('[PiP] notifyPipEntered — marking PiP transition window');
    this._isInPiP = true;
    this._wasInPiP = true;
    this._pipTransitionUntil = Date.now() + 1500;
    // Cancel any pending deferred foreground health check
    this._cancelDeferredForegroundHealthCheck();
  }

  /**
   * Called by MeetingScreen when PiP mode is exited.
   * Does NOT clear _wasInPiP — that is cleared only after the PiP-return
   * health check completes successfully.
   */
  public notifyPipExited(): void {
    console.log('[PiP] notifyPipExited — setting PiP exit transition window');
    this._isInPiP = false;
    this._pipTransitionUntil = Date.now() + 1500;
  }

  /** Returns true while Android lifecycle events related to PiP are still settling. */
  public isPipTransitionActive(): boolean {
    return Date.now() < this._pipTransitionUntil;
  }

  /** Cancel any pending deferred foreground health check timer. */
  private _cancelDeferredForegroundHealthCheck(): void {
    if (this._foregroundHealthTimer) {
      clearTimeout(this._foregroundHealthTimer);
      this._foregroundHealthTimer = null;
    }
  }

  // ── Meeting Health Check ───────────────────────────────────────────────────

  /**
   * Authoritative meeting health snapshot.
   * Does NOT mutate any state — safe to call at any time.
   */
  private _getMeetingHealth(): {
    signallingHealthy: boolean;
    sendTransportHealthy: boolean;
    recvTransportHealthy: boolean;
    expectedAudioProducerCount: number;
    audioConsumerCount: number;
    audioConsumersHealthy: boolean;
    mediaHealthy: boolean;
  } {
    const wsOpen = this.ws?.readyState === WebSocket.OPEN;
    const wsAlive = this.isAlive();
    const sendState = this._getSendTransportState();
    const recvState = this._getRecvTransportState();

    // Transport is healthy only when ICE has fully connected.
    const sendTransportHealthy = sendState === 'connected';
    const recvTransportHealthy = recvState === 'connected';

    // Expected audio consumers: producers currently in the remote snapshot that are not local.
    const expectedAudioProducers = this._remoteProducerSnapshot.filter(
      p => p.kind === 'audio' && p.userId !== this.currentUserId
    );
    const expectedAudioProducerCount = expectedAudioProducers.length;

    const audioConsumers = Array.from(this.consumers.values()).filter(
      c => c.kind === 'audio' && !c.closed
    );

    // Consumer is healthy when:
    //   • not closed / paused
    //   • track exists and is enabled
    //   • producer ID is still in the current snapshot (not stale)
    //   • consumer belongs to the current recv transport generation
    const expectedProducerIds = new Set(expectedAudioProducers.map(p => p.producerId));
    const audioConsumersHealthy =
      expectedAudioProducerCount === 0 ||
      (audioConsumers.length > 0 &&
        expectedAudioProducers.every(ep =>
          audioConsumers.some(c =>
            c.producerId === ep.producerId &&
            !c.closed &&
            !c.paused &&
            c.track != null &&
            (c.track as any).enabled === true &&
            expectedProducerIds.has(c.producerId) &&
            (c as any)._transportGeneration === this._recvTransportGeneration
          )
        )
      );

    return {
      signallingHealthy: wsOpen && wsAlive,
      sendTransportHealthy,
      recvTransportHealthy,
      expectedAudioProducerCount,
      audioConsumerCount: audioConsumers.length,
      audioConsumersHealthy,
      mediaHealthy: sendTransportHealthy && recvTransportHealthy && audioConsumersHealthy,
    };
  }

  /** Classify a transport ICE connection state into healthy/transitional/unhealthy. */
  private _classifyTransportState(state: string): 'healthy' | 'transitional' | 'unhealthy' {
    if (state === 'connected') return 'healthy';
    if (state === 'connecting' || state === 'new') return 'transitional';
    return 'unhealthy'; // failed, closed, disconnected, unknown
  }

  // ── Clear Recovery State ───────────────────────────────────────────────────

  /**
   * Clear all reconnection timers and flags.
   * Does NOT set the connection state — callers must first verify health
   * via _completeRecoveryIfHealthy before calling this.
   */
  private _clearRecoveryState(reason: string): void {
    const prev = this._connectionState;
    this._isReconnecting = false;
    this._activeRecoveryId = null;
    this._reconnectAttempts = 0;
    this._isRestoringReceiveMedia = false;

    this._cancelDeferredForegroundHealthCheck();

    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }

    console.log(`[Recovery] State cleared (reason: ${reason}, prev: ${prev})`);
  }

  /**
   * Verify meeting health, then clear recovery state and mark connected.
   * Returns true only when health check passes AND recovery ID is still current.
   */
  private async _completeRecoveryIfHealthy(recoveryId: string, reason: string): Promise<boolean> {
    if (this._activeRecoveryId !== recoveryId) {
      console.log(`[Recovery] _completeRecoveryIfHealthy: stale recoveryId (${recoveryId})`);
      return false;
    }
    const health = this._getMeetingHealth();
    console.log(`[Recovery] Health check (${reason}):`, JSON.stringify(health));

    if (!health.signallingHealthy) {
      console.log(`[Recovery] Signalling not yet healthy — deferring clearRecoveryState`);
      return false;
    }

    if (health.expectedAudioProducerCount > 0 && !health.audioConsumersHealthy) {
      console.log(`[Recovery] Audio consumers not yet healthy — deferring clearRecoveryState`);
      return false;
    }

    this._clearRecoveryState(reason);
    this._setConnectionState('connected');
    this.syncPostRecoveryState();
    return true;
  }



  public onStreamUpdate(callback: (streams: RemoteParticipant[]) => void) {
    this.onStreamUpdateCallback = callback;
    // If streams were already consumed (e.g. during lobby handoff), fire immediately
    if (this.remoteStreams.size > 0 || this.remoteScreenStreams.size > 0) {
      this.notifyStreamUpdate();
    }
  }

  /**
   * Replay one-shot events that were cached during the lobby handoff.
   * Call this after setting up all callbacks (onParticipantsList, onChatHistory, etc.)
   * so the MeetingScreen receives events that fired before its callbacks were registered.
   */
  public replayCachedEvents() {
    if (this._cachedParticipantsList && this.onParticipantsList) {
      this.onParticipantsList(this._cachedParticipantsList, this._cachedParticipantsMeta || undefined);
      this._cachedParticipantsList = null;
      this._cachedParticipantsMeta = null;
    }
    if (this._cachedChatHistory && this.onChatHistory) {
      this.onChatHistory(this._cachedChatHistory);
      this._cachedChatHistory = null;
    }
    if (this._cachedPollHistory && this.onPollHistory) {
      this.onPollHistory(this._cachedPollHistory);
      this._cachedPollHistory = null;
    }
    // Replay any user_joined events that arrived before MeetingScreen registered callbacks
    if (this._cachedUserJoined.length > 0 && this.onUserJoined) {
      for (const user of this._cachedUserJoined) {
        this.onUserJoined(user);
      }
      this._cachedUserJoined = [];
    }
  }

  private notifyStreamUpdate() {
    if (!this.onStreamUpdateCallback) return;
    const participants: RemoteParticipant[] = [];
    const allIds = new Set([...this.remoteStreams.keys(), ...this.remoteScreenStreams.keys()]);
    
    // Look up real names from the meeting store
    const storeParticipants = useMeetingStore.getState().participants;
    
    allIds.forEach((id) => {
      const stream = this.remoteStreams.get(id);
      const screenStream = this.remoteScreenStreams.get(id);
      
      if (stream || screenStream) {
        // Name resolution priority:
        // 1. Cached name from newProducer/producersList (always available)
        // 2. Zustand store lookup (may be empty due to race condition)
        // 3. Fallback generic
        const cachedName = this.peerNames.get(id);
        const storeP = storeParticipants.find(p => p.userId === id);
        participants.push({
          id,
          name: storeP?.name || cachedName || `User ${id.substring(0, 4)}`,
          stream: stream || new MediaStream(),
          screenStream
        });
      }
    });
    this.onStreamUpdateCallback([...participants]);
  }

  private request(sendType: string, expectType: string, payload: any = {}): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        return reject(new Error('WebSocket is not connected'));
      }
      
      const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

      const timeoutId = setTimeout(() => {
        if (this.pendingRequests.has(expectType)) {
          const queue = this.pendingRequests.get(expectType)!;
          const index = queue.findIndex(req => req.requestId === requestId);
          if (index !== -1) {
            queue.splice(index, 1);
            reject(new Error(`Timeout waiting for ${expectType}`));
          }
        }
      }, 10000);

      if (!this.pendingRequests.has(expectType)) {
        this.pendingRequests.set(expectType, []);
      }
      this.pendingRequests.get(expectType)!.push({ requestId, resolve, reject, timeoutId });

      this.ws.send(JSON.stringify({ type: sendType, requestId, ...payload }));
    });
  }

  /** Reject and remove all pending requests — called on socket generation change. */
  private _rejectAllPendingRequests(reason: string): void {
    for (const [type, queue] of this.pendingRequests.entries()) {
      for (const req of queue) {
        clearTimeout(req.timeoutId);
        req.reject(new Error(`${reason} (pending: ${type})`));
      }
    }
    this.pendingRequests.clear();
  }

  public async connect(meetingToken?: string, customSignalUrl?: string) {
    if (!meetingToken) {
      throw new Error(
        'No meeting JWT provided \u2013 the signal server requires a JWT, not a Sanctum token. '
        + 'Obtain one via getAttendeeToken() or startRoom() before calling connect().'
      );
    }
    const token = meetingToken;
    this._lastMeetingToken = meetingToken;
    this._lastSignalUrl = customSignalUrl;

    // Ensure any previous zombie meeting instance is cleanly torn down before connecting
    if (MediasoupService.activeInstance && MediasoupService.activeInstance !== this) {
      try {
        MediasoupService.activeInstance.sendLeaveMeeting();
        MediasoupService.activeInstance.disconnect();
      } catch (_) {}
    }
    MediasoupService.activeInstance = this;

    // Synchronize roomId with the authoritative roomId claim inside the signed meeting JWT
    // so case differences (e.g. user typed "Konn3ct" while canonical slug is "konn3ct")
    // never trigger a 403 Forbidden (X-Conn3ct-Error: Room Mismatch) on the signaling server.
    try {
      const parts = token.split('.');
      if (parts.length === 3) {
        const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
        let jsonStr = '';
        if (typeof globalThis.atob === 'function') {
          jsonStr = globalThis.atob(padded);
        } else {
          const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
          let output = '';
          for (let bc = 0, bs = 0, buffer: any, idx = 0; (buffer = padded.charAt(idx++)); ) {
            buffer = chars.indexOf(buffer);
            if (~buffer) {
              bs = bc % 4 ? bs * 64 + buffer : buffer;
              if (bc++ % 4) output += String.fromCharCode(255 & (bs >> ((-2 * bc) & 6)));
            }
          }
          jsonStr = output;
        }
        const payload = JSON.parse(jsonStr);
        if (payload?.roomId && typeof payload.roomId === 'string' && payload.roomId.trim()) {
          this.roomId = payload.roomId.trim();
        }
        const tokenRoomName =
          (typeof payload?.roomName === 'string' && payload.roomName.trim()) ||
          (typeof payload?.room_name === 'string' && payload.room_name.trim()) ||
          (typeof payload?.title === 'string' && payload.title.trim()) ||
          null;
        if (tokenRoomName) {
          (this as any).roomName = tokenRoomName;
          useMeetingStore.getState().setRoomName(tokenRoomName);
        }
        const tokenBrandingImage =
          (typeof payload?.brandingImage === 'string' && payload.brandingImage.trim()) ||
          (typeof payload?.branding_image === 'string' && payload.branding_image.trim()) ||
          null;
        if (tokenBrandingImage) {
          useMeetingStore.getState().setBrandingImage(tokenBrandingImage);
        }
      }
    } catch (_) {
      // Ignore if token is opaque/non-JWT in unit tests
    }

    let wsUrl = '';
    const encodedName = encodeURIComponent(useAuthStore.getState().user?.name || 'Mobile User');

    if (customSignalUrl && customSignalUrl.trim()) {
      let formattedUrl = customSignalUrl.trim();

      if (!formattedUrl.startsWith('ws://') && !formattedUrl.startsWith('wss://')) {
        formattedUrl = `wss://${formattedUrl.replace(/^https?:\/\//, '')}`;
      }

      // Remove trailing slash if present
      formattedUrl = formattedUrl.replace(/\/+$/, '');

      // Ensure /signal endpoint path is present
      if (!formattedUrl.includes('/signal')) {
        formattedUrl = `${formattedUrl}/signal`;
      }

      const separator = formattedUrl.includes('?') ? '&' : '?';
      wsUrl = `${formattedUrl}${separator}roomId=${this.roomId}&isMobile=true&token=${token}&name=${encodedName}&participantId=${this.participantId}`;
    } else {
      wsUrl = `wss://${BACKEND_DOMAIN}/signal?roomId=${this.roomId}&isMobile=true&token=${token}&name=${encodedName}&participantId=${this.participantId}`;
    }
    
    // Log masked connection info \u2014 never expose the JWT
    const maskedHost = customSignalUrl ? new URL(customSignalUrl.startsWith('ws') ? customSignalUrl.replace(/^ws/, 'http') : customSignalUrl).hostname : BACKEND_DOMAIN;
    console.log(`[WS] Connecting: host=${maskedHost}, room=${this.roomId}, participantId=${this.participantId}, socketGen=${this._socketGeneration + 1}`);
    
    // Bump socket generation \u2014 stale events from old sockets will be ignored
    const socketGen = ++this._socketGeneration;
    this._rejectAllPendingRequests('Socket generation changed');

    const newWs = new WebSocket(wsUrl);
    this.ws = newWs;

    return new Promise<string>((resolve, reject) => {
      let settled = false;
      const settle = (value: string | Error) => {
        if (settled) return;
        settled = true;
        if (this._handshakeTimer) { clearTimeout(this._handshakeTimer); this._handshakeTimer = null; }
        if (value instanceof Error) reject(value);
        else resolve(value);
      };

      // 15-second handshake timeout
      this._handshakeTimer = setTimeout(() => {
        if (settled || socketGen !== this._socketGeneration) return;
        console.error(`[WS] Handshake timeout (15s) for socketGen=${socketGen}`);
        try { newWs.close(); } catch (_) {}
        settle(new Error('Signalling handshake timeout (15s)'));
      }, 15000);

      newWs.onopen = () => {
        if (socketGen !== this._socketGeneration) return;
        console.log(`[WS] Connected (socketGen=${socketGen})`);
        const userName = useAuthStore.getState().user?.name || 'Mobile User';
        newWs.send(JSON.stringify({ type: 'auth', token, name: userName, participantId: this.participantId }));

        // Attempt session resumption if we have a valid resumeToken from a previous connection
        if (this.resumeToken && this._isReconnecting) {
          newWs.send(JSON.stringify({
            type: 'resume_session',
            roomId: this.roomId,
            userId: this.currentUserId,
            participantId: this.participantId,
            resumeToken: this.resumeToken,
            sessionGeneration: this.sessionGeneration,
            admissionGeneration: this.admissionGeneration,
            meetingInstanceId: this.meetingInstanceId
          }));
        }

        const openNow = Date.now();
        this.lastPingAt = 0;
        this.lastPongAt = openNow;
        this._lastPongTime = openNow;
        this._lastPingWallClockTime = openNow;

        if (this.pingInterval) {
          clearInterval(this.pingInterval);
          this.pingInterval = null;
        }

        // Keep-alive to prevent DO Load Balancer from dropping idle connections & watchdog (matches Web 10s interval)
        this.pingInterval = setInterval(() => {
          const now = Date.now();
          const wallGap = now - this._lastPingWallClockTime;
          this._lastPingWallClockTime = now;

          // Detect deep device sleep / suspension (> 5 minutes)
          // Do NOT treat background JS timer throttling as device sleep if screen sharing is active
          // or if server messages/pongs were received within the last 90 seconds.
          const recentlyHeardFromServer = this._lastPongTime > 0 && (now - this._lastPongTime) < 90000;
          if (
            wallGap > 5 * 60 * 1000 &&
            !this._intentionalDisconnect &&
            !this.isScreenSharing &&
            !recentlyHeardFromServer
          ) {
            console.warn(`[WS] Device sleep detected (wallGap=${Math.round(wallGap / 1000)}s)`);
            useMeetingStore.getState().setSleepDisconnectReason('sleep_timeout');
            this.onSessionExpiredOrSlept?.('sleep_timeout');
          }

          if (newWs.readyState === WebSocket.OPEN && socketGen === this._socketGeneration) {
            // Watchdog: If we sent pings and haven't received a pong for >45s, socket is dead
            if (this.lastPingAt > 0 && this._lastPongTime > 0 && (now - this._lastPongTime > 45000)) {
              console.warn(`[WS] Watchdog: No pong received in ${now - this._lastPongTime}ms (threshold 45000ms). Forcing reconnect.`);
              newWs.close();
              return;
            }
            this.lastPingAt = now;
            newWs.send(JSON.stringify({ type: 'ping', timestamp: this.lastPingAt }));
          }
        }, 10000);
      };

      newWs.onerror = (err) => {
        if (socketGen !== this._socketGeneration) return;
        // Log as warn instead of error to prevent React Native red box during normal disconnection
        console.warn('WebSocket connection warning:', err);
        // Don't reject here - onclose fires right after with the actual reason
      };
      
      newWs.onclose = (e) => {
        if (socketGen !== this._socketGeneration) {
          console.log(`[WS] Ignoring onclose from stale socketGen=${socketGen} (current=${this._socketGeneration})`);
          return;
        }
        console.log(`WebSocket closed: ${e.code} ${e.reason}`);
        if (this.pingInterval) clearInterval(this.pingInterval);

        // If this was an intentional disconnect (user left), don't reconnect
        if (this._intentionalDisconnect) {
          settle(new Error(e.reason || `WebSocket closed with code ${e.code}`));
          return;
        }

        // If already connected (mid-session drop), attempt reconnection
        if (this.device?.loaded && !this._isReconnecting) {
          // If in PiP mode, DON\u2019T burn reconnect attempts \u2014 the OS throttles
          // network for PiP apps and attempts will likely fail.
          // Instead, set a flag so the user returns with full retry budget.
          if (this._isInPiP) {
            console.log('[WS onclose] Mid-session drop while in PiP \u2014 reconnecting immediately in PiP');
            this.preserveMediaState();
            this.attemptReconnect();
            return;
          }
          console.log('Mid-session WebSocket drop detected, attempting reconnection...');
          this.preserveMediaState();
          this.attemptReconnect();
          return;
        }

        // Reject with the close reason so callers can detect 404 vs other errors
        settle(new Error(e.reason || `WebSocket closed with code ${e.code}`));
      };

      newWs.onmessage = async (event) => {
        // Ignore messages from stale sockets
        if (socketGen !== this._socketGeneration) return;

        let msg: any;
        try {
          msg = JSON.parse(event.data);
        } catch (e) { return; }

        // Any message from the server proves the connection is alive
        const msgNow = Date.now();
        this._lastPongTime = msgNow;
        this.lastPongAt = msgNow;

        // Consume pong responses and record RTT like Web
        if (msg.type === 'pong') {
          if (typeof msg.timestamp === 'number') {
            this.pingRtt = msgNow - msg.timestamp;
          }
          return;
        }

        // 1. Correlate responses by requestId first, with FIFO fallback by msg.type
        if (this.pendingRequests.has(msg.type)) {
          const queue = this.pendingRequests.get(msg.type)!;
          if (queue.length > 0) {
            let matchIdx = -1;
            if (msg.requestId) {
              matchIdx = queue.findIndex(req => req.requestId === msg.requestId);
            }
            if (matchIdx === -1) matchIdx = 0; // FIFO fallback
            const [resolver] = queue.splice(matchIdx, 1);
            clearTimeout(resolver.timeoutId);
            resolver.resolve(msg);
            if (queue.length === 0) this.pendingRequests.delete(msg.type);
            return;
          }
        }
        
        // 2. Correlate failure responses by requestId first, with FIFO fallback
        const rejectPendingByRequestOrType = (expectedType: string, errorObj: Error) => {
          if (msg.requestId) {
            for (const [key, queue] of this.pendingRequests.entries()) {
              const idx = queue.findIndex(req => req.requestId === msg.requestId);
              if (idx !== -1) {
                const [resolver] = queue.splice(idx, 1);
                clearTimeout(resolver.timeoutId);
                resolver.reject(errorObj);
                if (queue.length === 0) this.pendingRequests.delete(key);
                return true;
              }
            }
          }
          if (this.pendingRequests.has(expectedType)) {
            const queue = this.pendingRequests.get(expectedType)!;
            if (queue.length > 0) {
              const resolver = queue.shift()!;
              clearTimeout(resolver.timeoutId);
              resolver.reject(errorObj);
              if (queue.length === 0) this.pendingRequests.delete(expectedType);
              return true;
            }
          }
          return false;
        };

        if (msg.type === 'consume_failed') {
          if (rejectPendingByRequestOrType('consumed', new Error(`Consume failed: ${msg.errorCode} - ${msg.reason}`))) return;
        }
        if (msg.type === 'produce_failed') {
          if (rejectPendingByRequestOrType('produced', new Error(`Produce failed: ${msg.errorCode} - ${msg.reason}`))) return;
        }
        if (msg.type === 'transportConnectError') {
          if (rejectPendingByRequestOrType('transportConnected', new Error(`Transport connect failed: ${msg.error || msg.message}`))) return;
        }
        if (msg.type === 'resume_failed') {
          if (rejectPendingByRequestOrType('resumed', new Error(`Resume failed: ${msg.reason || msg.message}`))) return;
        }
        if (msg.type === 'turn_credentials_error') {
          const err: any = new Error(msg.message || `TURN credential refresh failed: ${msg.errorCode || 'UNKNOWN'}`);
          err.code = msg.errorCode;
          err.retryAfterMs = msg.retryAfterMs;
          if (rejectPendingByRequestOrType('turn_credentials_refreshed', err)) return;
        }
        if (msg.type === 'error' && msg.requestId) {
          if (rejectPendingByRequestOrType('error', new Error(msg.message || 'Signaling request error'))) return;
        }

        switch (msg.type) {
          case 'session_resumed':
          case 'session_status': {
            // Check for meetingInstanceId mismatch (room restarted while client was disconnected)
            if (msg.meetingInstanceId && this.meetingInstanceId && msg.meetingInstanceId !== this.meetingInstanceId) {
              console.warn(`[session_status] Meeting instance changed (${this.meetingInstanceId} -> ${msg.meetingInstanceId}). Prompting rejoin.`);
              useMeetingStore.getState().setSleepDisconnectReason('new_meeting_instance');
              this.onSessionExpiredOrSlept?.('new_meeting_instance');
              this.disconnect();
              settle(new Error('Meeting instance changed'));
              break;
            }

            if (typeof msg.roomName === 'string' && msg.roomName.trim()) {
              (this as any).roomName = msg.roomName.trim();
              useMeetingStore.getState().setRoomName(msg.roomName.trim());
            } else if (typeof msg.roomTitle === 'string' && msg.roomTitle.trim()) {
              (this as any).roomName = msg.roomTitle.trim();
              useMeetingStore.getState().setRoomName(msg.roomTitle.trim());
            }
            const msgBranding =
              (typeof msg.brandingImage === 'string' && msg.brandingImage.trim()) ||
              (typeof msg.branding_image === 'string' && msg.branding_image.trim()) ||
              null;
            if (msgBranding) {
              useMeetingStore.getState().setBrandingImage(msgBranding);
            }

            // Monotonic session state version guard
            if (typeof msg.sessionStateVersion === 'number') {
              if (msg.sessionStateVersion < this._sessionStateVersion) {
                console.log(`[session_status] Ignoring stale sessionStateVersion=${msg.sessionStateVersion} (current=${this._sessionStateVersion})`);
                break;
              }
              this._sessionStateVersion = msg.sessionStateVersion;
            }

            if (msg.meetingInstanceId) this.meetingInstanceId = msg.meetingInstanceId;
            if (msg.resumeToken) this.resumeToken = msg.resumeToken;
            if (typeof msg.sessionGeneration === 'number') this.sessionGeneration = msg.sessionGeneration;
            if (typeof msg.admissionGeneration === 'number') this.admissionGeneration = msg.admissionGeneration;
            if (msg.participantId) {
              this.participantId = msg.participantId;
              useMeetingStore.getState().setCurrentParticipantId(msg.participantId);
            } else {
              useMeetingStore.getState().setCurrentParticipantId(this.participantId);
            }

            const status = msg.type === 'session_resumed' ? 'active' : msg.status;
            this.sessionStatus = status;

            if (msg.userId && msg.role) {
              this.currentUserId = msg.userId;
              this.currentUserRole = msg.role;
              useMeetingStore.getState().setCurrentUser(msg.userId, msg.role);
            }

            if (typeof msg.isWaitingRoomEnabled === 'boolean') {
              useMeetingStore.getState().setRoomSettings({
                bypassWaitingRoom: !msg.isWaitingRoomEnabled,
              });
            } else if (typeof msg.bypassWaitingRoom === 'boolean') {
              useMeetingStore.getState().setRoomSettings({
                bypassWaitingRoom: msg.bypassWaitingRoom,
              });
            }

            // Clear handshake timer immediately \u2014 server responded
            if (this._handshakeTimer) { clearTimeout(this._handshakeTimer); this._handshakeTimer = null; }
            
            if (status === 'active') {
              try {
                if (!this.device?.loaded) {
                  // Initial connection \u2014 full device + transport init
                  await this.initializeMediasoup();
                } else {
                  const sendConnected = this._getSendTransportState() === 'connected';
                  const recvConnected = this._getRecvTransportState() === 'connected';
                  if (msg.mediaState !== 'reset' && sendConnected && recvConnected) {
                    console.log('[session_status] Transports still connected \u2014 running selective reconciliation');
                    await this.reconcileHealthySessionMedia(msg.myProducerIds);
                  } else {
                    console.log('[session_status] Device already loaded \u2014 rebuilding media session');
                    const recoveryId = `${Date.now()}-${++this._recoveryGeneration}`;
                    this._activeRecoveryId = recoveryId;
                    await this.rebuildMediaSession('reconnect_session_status', recoveryId);
                  }
                }
                this._startNetworkMonitor();
                this._startClientStatsTelemetry();
                this.syncPostRecoveryState();
                if (this.onSessionStatusChange) this.onSessionStatusChange('active');
                settle('active');
              } catch (e) {
                console.error('Failed to init/rebuild mediasoup:', e);
                settle(e as Error);
              }
            } else if (status === 'waiting') {
              console.log('Waiting for host to admit...');
              if (this.onSessionStatusChange) this.onSessionStatusChange('waiting');
              settle('waiting');
            } else if (status === 'ended') {
              console.log('Meeting ended by host');
              if (this.onSessionStatusChange) this.onSessionStatusChange('ended');
              this.disconnect();
              settle('ended');
            } else if (status === 'kicked') {
              console.log('Kicked from meeting by host');
              if (this.onSessionStatusChange) this.onSessionStatusChange('kicked');
              this.disconnect();
              settle('kicked');
            } else if (status === 'denied') {
              console.log('Entry denied by host');
              if (this.onSessionStatusChange) this.onSessionStatusChange('denied');
              this.disconnect();
              settle('denied');
            }
            break;
          }

          case 'participants_list': {
            const list = msg.participants || [];
            const meta = {
              totalParticipantCount: msg.totalParticipantCount,
              isLargeRoomRosterTruncated: msg.isLargeRoomRosterTruncated
            };
            if (this.onParticipantsList) {
              this.onParticipantsList(list, meta);
              this._cachedParticipantsList = null;
              this._cachedParticipantsMeta = null;
            } else {
              this._cachedParticipantsList = list;
              this._cachedParticipantsMeta = meta;
            }
            break;
          }

          case 'mute_state':
            if (msg.userId && msg.userId !== this.currentUserId) {
              useMeetingStore.getState().updateParticipantMuteState(msg.userId, msg.isMuted, msg.participantId);
              if (this.onMuteStateChange) this.onMuteStateChange(msg.userId, msg.isMuted, msg.participantId);
            }
            break;

          case 'camera_state':
            if (msg.userId && msg.userId !== this.currentUserId) {
              useMeetingStore.getState().updateParticipantCameraState(
                msg.userId,
                !!msg.isCameraOn,
                msg.participantId,
                msg.audioOnlyMode,
                msg.videoSuspendedReason
              );
              if (this.onCameraStateChange) {
                this.onCameraStateChange({
                  userId: msg.userId,
                  participantId: msg.participantId,
                  isCameraOn: !!msg.isCameraOn,
                  audioOnlyMode: msg.audioOnlyMode,
                  videoSuspendedReason: msg.videoSuspendedReason
                });
              }
            }
            break;

          case 'user_joined': {
            const joinPayload = {
              userId: msg.userId,
              participantId: msg.participantId,
              name: msg.name,
              role: msg.role,
              isMuted: true,
              isCameraOn: false
            };
            if (msg.userId && msg.name) {
              this.peerNames.set(msg.userId, msg.name);
            }
            if (this.onUserJoined) {
              this.onUserJoined(joinPayload);
              this._cachedUserJoined = [];
            } else {
              this._cachedUserJoined.push(joinPayload);
            }
            break;
          }

          case 'user_left':
            // Clean up streams for the departed user
            this.remoteStreams.delete(msg.userId);
            this.remoteScreenStreams.delete(msg.userId);
            this.notifyStreamUpdate();
            if (this.onUserLeft) this.onUserLeft(msg.userId);
            break;

          case 'role_changed': {
            const nextRole = msg.role || msg.newRole;
            if (nextRole) {
              useMeetingStore.getState().updateParticipantRole(msg.userId, nextRole);
              if (msg.userId === this.currentUserId) {
                this.currentUserRole = nextRole;
                useMeetingStore.getState().setCurrentUser(this.currentUserId!, nextRole);
              }
              if (this.onRoleChanged) this.onRoleChanged(msg.userId, nextRole);
            }
            break;
          }

          case 'chat_history':
            if (this.onChatHistory) {
              this.onChatHistory(msg.messages || []);
              this._cachedChatHistory = null;
            } else {
              this._cachedChatHistory = msg.messages || [];
            }
            break;
          case 'chat':
            if (this.onChatMessage) this.onChatMessage(msg);
            break;
          case 'chat_cleared':
            useMeetingStore.getState().clearChatMessages();
            if (this.onChatCleared) this.onChatCleared();
            break;
          case 'reaction':
            if (this.onReaction) this.onReaction(msg);
            break;

          case 'poll_history':
            if (this.onPollHistory) {
              this.onPollHistory(msg.polls || []);
              this._cachedPollHistory = null;
            } else {
              this._cachedPollHistory = msg.polls || [];
            }
            break;
          case 'poll_create':
            if (this.onPollCreate) this.onPollCreate(msg.poll);
            break;
          case 'poll_vote':
            if (this.onPollVote) this.onPollVote(msg);
            break;
          case 'poll_ended':
            if (this.onPollEnd) this.onPollEnd(msg);
            break;

          case 'waiting_room_request':
            if (msg.userId) {
              useMeetingStore.getState().addWaitingRoomUser({
                userId: msg.userId,
                participantId: msg.participantId || msg.userId,
                name: msg.name || 'Guest',
              });
            }
            if (this.onWaitingRoomRequest) this.onWaitingRoomRequest(msg);
            break;
          case 'waiting_room_denied':
            if (msg.userId) useMeetingStore.getState().removeWaitingRoomUser(msg.userId);
            if (this.onWaitingRoomDenied) this.onWaitingRoomDenied(msg.userId);
            break;
          case 'waiting_room_denied_all':
            useMeetingStore.getState().clearWaitingRoom();
            if (this.onWaitingRoomDeniedAll) this.onWaitingRoomDeniedAll();
            break;
          case 'waiting_room_admitted_all':
            useMeetingStore.getState().clearWaitingRoom();
            break;
          case 'ask_to_unmute': {
            const hostName = msg.hostName || 'The host';
            useMeetingStore.getState().setMicExempted(true);
            useMeetingStore.getState().setAskToUnmuteHostName(hostName);
            if (this.onAskToUnmute) this.onAskToUnmute(hostName);
            break;
          }
          case 'caption':
            if (APP_CONFIG.SHOW_AI_INTELLIGENCE && this.onCaptionReceived) {
              this.onCaptionReceived(msg.userId, msg.text, msg.isFinal, msg.lang, msg.translations, msg.name);
            }
            break;
          case 'force_mute':
            if (this.onForceMute) this.onForceMute();
            break;
          case 'force_video_off':
            if (this.onForceVideoOff) this.onForceVideoOff();
            break;

          case 'mute_all_result':
            if (this.onMuteAllResult) this.onMuteAllResult(msg.success, msg.message);
            break;
          case 'room_settings_updated': {
            const settings = msg.settings || {};
            const resolvedBypass =
              typeof settings.waitingRoomEnabled === 'boolean'
                ? !settings.waitingRoomEnabled
                : !!settings.bypassWaitingRoom;
            const normalizedSettings = {
              chatLocked: !!settings.chatLocked,
              micLocked: !!settings.micLocked,
              videoLocked: !!settings.videoLocked,
              bypassWaitingRoom: resolvedBypass,
            };
            useMeetingStore.getState().setRoomSettings(normalizedSettings);
            if (this.onRoomSettingsUpdated) {
              this.onRoomSettingsUpdated(normalizedSettings);
            }
            break;
          }
          case 'room_settings_result':
            if (this.onRoomSettingsResult) this.onRoomSettingsResult(msg.success, msg.message);
            break;

          case 'hand_raise':
            if (msg.userId || msg.participantId) {
              useMeetingStore.getState().updateParticipantHandRaise(
                msg.userId || msg.participantId,
                !!msg.isHandRaised,
                msg.participantId,
                msg.handRaisedAt ?? null
              );
            }
            if (this.onHandRaise) this.onHandRaise(msg);
            break;
          case 'pinned_participants_updated':
            if (Array.isArray(msg.pinnedParticipants)) {
              useMeetingStore.getState().setPinnedParticipants(msg.pinnedParticipants);
            }
            break;
          case 'active_speaker': {
            const userIds = msg.userIds || [];
            const participantIds = msg.participantIds || [];
            this.adaptationController.markActiveSpeakers(participantIds.length > 0 ? participantIds : userIds);
            if (this.onActiveSpeaker) this.onActiveSpeaker(userIds, participantIds);
            void this.reconcileMissingSpeakerAudio(userIds);
            break;
          }

          case 'meeting_started_at':
            if (typeof msg.timestamp === 'number') {
              useMeetingStore.getState().setMeetingStartedAt(msg.timestamp);
              if (this.onMeetingStartedAt) this.onMeetingStartedAt(msg.timestamp);
            }
            break;

          case 'network_quality':
          case 'participant_network_quality':
            if ((msg.userId || msg.participantId) && msg.quality) {
              const targetUserId = msg.userId || msg.participantId;
              useMeetingStore.getState().updateParticipantNetworkQuality(
                targetUserId,
                msg.quality,
                msg.participantId,
                msg.degradationMode
              );
              if (this.onParticipantNetworkQuality) {
                this.onParticipantNetworkQuality(
                  targetUserId,
                  msg.quality,
                  msg.participantId,
                  msg.degradationMode
                );
              }
            }
            break;

          case 'audio_connection_status':
            if ((msg.userId || msg.participantId) && msg.audioConnectionStatus) {
              const targetUserId = msg.userId || msg.participantId;
              useMeetingStore.getState().updateParticipantAudioConnectionStatus(
                targetUserId,
                msg.audioConnectionStatus,
                msg.participantId
              );
              if (this.onRemoteAudioConnectionStatus) {
                this.onRemoteAudioConnectionStatus({
                  userId: targetUserId,
                  participantId: msg.participantId,
                  audioConnectionStatus: msg.audioConnectionStatus,
                });
              }
            }
            break;

          case 'catchup_summary':
            if (
              APP_CONFIG.SHOW_AI_INTELLIGENCE &&
              msg.utteranceCount > 0 &&
              Array.isArray(msg.bullets) &&
              msg.bullets.length > 0
            ) {
              useMeetingStore.getState().setCatchUpSummary(msg as CatchUpSummary);
              if (this.onCatchUpSummaryReceived) this.onCatchUpSummaryReceived(msg as CatchUpSummary);
            }
            break;

          case 'initial_permissions': {
            if (msg.screenSharePolicyMode) {
              const rawMode = String(msg.screenSharePolicyMode).toUpperCase();
              const normalizedMode: 'EVERYONE' | 'HOSTS_ONLY' | 'SELECTED' =
                rawMode === 'HOST_ONLY' || rawMode === 'HOSTS_ONLY'
                  ? 'HOSTS_ONLY'
                  : rawMode === 'SELECTED' || rawMode === 'SELECTED_PARTICIPANTS'
                  ? 'SELECTED'
                  : 'EVERYONE';
              useMeetingStore.getState().setScreenSharePolicyMode(normalizedMode);
            }
            if (msg.participantScreenSharePermissions && typeof msg.participantScreenSharePermissions === 'object') {
              Object.entries(msg.participantScreenSharePermissions).forEach(([uid, perm]) => {
                const rawPerm = String(perm).toUpperCase();
                const normalizedPerm: 'DEFAULT' | 'ALLOW' | 'BLOCK' =
                  rawPerm === 'ALLOW' || rawPerm === 'ALLOWED'
                    ? 'ALLOW'
                    : rawPerm === 'BLOCK' || rawPerm === 'BLOCKED'
                    ? 'BLOCK'
                    : 'DEFAULT';
                useMeetingStore.getState().setParticipantScreenSharePermissionState(uid, normalizedPerm);
              });
            }
            break;
          }

          case 'screen_share_policy_changed':
            if (msg.mode) {
              const rawMode = String(msg.mode).toUpperCase();
              const normalizedMode: 'EVERYONE' | 'HOSTS_ONLY' | 'SELECTED' =
                rawMode === 'HOST_ONLY' || rawMode === 'HOSTS_ONLY'
                  ? 'HOSTS_ONLY'
                  : rawMode === 'SELECTED' || rawMode === 'SELECTED_PARTICIPANTS'
                  ? 'SELECTED'
                  : 'EVERYONE';
              useMeetingStore.getState().setScreenSharePolicyMode(normalizedMode);
              if (this.onScreenSharePolicyChanged) this.onScreenSharePolicyChanged(normalizedMode);
            }
            break;

          case 'participant_screen_share_permission_changed':
            if (msg.targetUserId && msg.permission) {
              const rawPerm = String(msg.permission).toUpperCase();
              const normalizedPerm: 'DEFAULT' | 'ALLOW' | 'BLOCK' =
                rawPerm === 'ALLOW' || rawPerm === 'ALLOWED'
                  ? 'ALLOW'
                  : rawPerm === 'BLOCK' || rawPerm === 'BLOCKED'
                  ? 'BLOCK'
                  : 'DEFAULT';
              useMeetingStore.getState().setParticipantScreenSharePermissionState(msg.targetUserId, normalizedPerm);
              if (this.onParticipantScreenSharePermissionChanged) {
                this.onParticipantScreenSharePermissionChanged(msg.targetUserId, normalizedPerm);
              }
            }
            break;

          case 'screen_share_stopped_by_host':
            if (!msg.targetUserId || msg.targetUserId === this.currentUserId) {
              this.disableScreenShare({ serverAlreadyClosed: true });
            }
            if (this.onScreenShareStoppedByHost) {
              this.onScreenShareStoppedByHost(msg.reason, msg.targetUserId);
            }
            break;

          case 'PARTICIPANT_PING':
            if (this.onParticipantPingReceived) {
              this.onParticipantPingReceived({
                pingId: msg.pingId,
                senderId: msg.senderId || msg.fromUserId,
                senderDisplayName: msg.senderDisplayName || msg.fromName || 'Host',
                fromName: msg.fromName || msg.senderDisplayName || 'Host',
                roomId: msg.roomId || this.roomId
              });
            }
            break;

          case 'PING_STATUS':
            if (this.onPingStatus) this.onPingStatus(msg);
            break;

          case 'participants_query_result':
            useMeetingStore.getState().setQueriedParticipants(msg.participants || [], msg.filteredCount || 0);
            break;

          case 'note_history':
          case 'note_update':
            if (typeof msg.content === 'string') {
              useMeetingStore.getState().setSharedNoteContent(msg.content);
              if (this.onNoteUpdate) this.onNoteUpdate(msg.content);
            }
            break;

          case 'qa_history':
            useMeetingStore.getState().setQaMessages(msg.messages || []);
            break;

          case 'qa_updated':
            useMeetingStore.getState().handleQaUpdated(msg);
            if (this.onQAUpdated) this.onQAUpdated(msg);
            break;

          case 'ecinema_update':
            useMeetingStore.getState().setECinemaLink(msg.link || null);
            if (this.onECinemaUpdate) this.onECinemaUpdate(msg.link || null);
            break;

          case 'ecinema_action':
            if (msg.action) {
              useMeetingStore.getState().setEcinemaAction({
                action: msg.action,
                time: msg.time ?? msg.currentTime ?? 0
              });
              if (this.onECinemaAction) this.onECinemaAction(msg);
            }
            break;

          case 'donation_status': {
            if (!APP_CONFIG.SHOW_DONATIONS) break;
            const isActive = Boolean(msg.active ?? msg.isActive);
            useMeetingStore.getState().setIsDonationActive(isActive);
            if (this.onDonationStatusReceived) this.onDonationStatusReceived(isActive, msg.totalDonations);
            break;
          }

          case 'donation_success':
            if (!APP_CONFIG.SHOW_DONATIONS) break;
            if (typeof msg.amount === 'number') {
              useMeetingStore.getState().addDonationAmount(msg.amount);
            }
            if (this.onDonationSuccessReceived) {
              this.onDonationSuccessReceived(msg.userId || '', msg.name || 'Supporter', msg.amount || 0, msg.currency || 'NGN');
            }
            break;

          case 'sync_panel':
            if (this.onSyncPanel) this.onSyncPanel(msg.panel);
            break;

          case 'group_photo_countdown': {
            const countdownSec = typeof msg.countdownSec === 'number' ? msg.countdownSec : 3;
            useMeetingStore.getState().setGroupPhotoCountdown({
              sessionId: msg.sessionId,
              countdownSec,
              secondsLeft: countdownSec,
              templateId: msg.templateId || 'auditorium',
              initiatedByName: msg.initiatedByName || 'Host',
            });
            break;
          }

          case 'group_photo_result': {
            useMeetingStore.getState().setSharedGroupPhoto({
              sessionId: msg.sessionId,
              photoDataUrl: msg.photoDataUrl,
              templateId: msg.templateId || 'auditorium',
              title: msg.title,
              sharedBy: msg.sharedBy,
              timestamp: msg.timestamp || Date.now(),
            });
            break;
          }

          case 'recording_started':
            if (this.onRecordingStarted) this.onRecordingStarted();
            break;
          case 'recording_stopping':
            if (this.onRecordingStopping) this.onRecordingStopping();
            else if (this.onRecordingStopped) this.onRecordingStopped();
            break;
          case 'recording_stopped':
            if (this.onRecordingStopped) this.onRecordingStopped();
            break;

          case 'screen_share_started':
            if (this.onScreenShareStarted) {
              this.onScreenShareStarted(msg.userId, msg.producerId);
            }
            break;
          case 'screen_share_stopped': {
            let removedAny = false;
            this.consumers.forEach((consumer, consumerId) => {
              const peerId = this.consumerPeerIds.get(consumerId);
              const isScreen = this.screenConsumerIds.has(consumerId);
              const matchesProducer = msg.producerId && consumer.producerId === msg.producerId;
              const matchesUserScreen = !msg.producerId && isScreen && peerId === msg.userId;
              if (matchesProducer || matchesUserScreen) {
                this.adaptationController.unregisterConsumer(consumerId);
                if (peerId) this.remoteScreenStreams.delete(peerId);
                this.screenConsumerIds.delete(consumerId);
                this.consumerPeerIds.delete(consumerId);
                try { consumer.close(); } catch (_) {}
                this.consumers.delete(consumerId);
                removedAny = true;
              }
            });
            if (msg.userId && this.remoteScreenStreams.has(msg.userId)) {
              const stillHasScreenConsumer = Array.from(this.screenConsumerIds).some(
                cid => this.consumerPeerIds.get(cid) === msg.userId
              );
              if (!stillHasScreenConsumer) {
                this.remoteScreenStreams.delete(msg.userId);
                removedAny = true;
              }
            }
            if (msg.producerId) {
              this._remoteProducerSnapshot = this._remoteProducerSnapshot.filter(
                p => p.producerId !== msg.producerId
              );
            }
            if (removedAny) {
              this.notifyStreamUpdate();
            }
            if (this.onScreenShareStopped) {
              this.onScreenShareStopped(msg.userId, msg.producerId, msg.participantId);
            }
            break;
          }

          case 'newProducer': {
            // Cache the producer name for stream labelling
            if (msg.name && msg.userId) {
              this.peerNames.set(msg.userId, msg.name);
            }
            // Update authoritative snapshot
            const existing = this._remoteProducerSnapshot.find(p => p.producerId === msg.producerId);
            if (!existing) {
              this._remoteProducerSnapshot.push({
                producerId: msg.producerId,
                userId: msg.userId,
                kind: msg.kind,
                appData: msg.appData || {}
              });
            }
            // Enqueue consumer into priority-sorted batched consumer queue
            this.enqueueConsume({
              producerId: msg.producerId,
              peerId: msg.userId,
              kind: msg.kind,
              appData: msg.appData || {},
              retries: 0
            });
            break;
          }

          case 'producer_closed': {
            // Find consumers associated with this producer
            this.consumers.forEach((consumer, consumerId) => {
              if (consumer.producerId === msg.producerId) {
                const peerId = this.consumerPeerIds.get(consumerId) || 'unknown';
                const isScreen = this.screenConsumerIds.has(consumerId);
                console.log(`[producer_closed] Removing consumer ${consumerId} (producer ${msg.producerId}, peer ${peerId}, isScreen=${isScreen})`);

                this.adaptationController.unregisterConsumer(consumerId);

                // Remove from stream maps
                if (isScreen) {
                  this.remoteScreenStreams.delete(peerId);
                } else {
                  // Only remove from remote stream if this was the last consumer for this peer
                  const hasOtherConsumers = Array.from(this.consumers.entries()).some(
                    ([cid, c]) => cid !== consumerId && this.consumerPeerIds.get(cid) === peerId && !this.screenConsumerIds.has(cid)
                  );
                  if (!hasOtherConsumers) {
                    this.remoteStreams.delete(peerId);
                  } else {
                    const stream = this.remoteStreams.get(peerId);
                    if (stream && consumer.track) {
                      try { stream.removeTrack(consumer.track as any); } catch (_) {}
                    }
                  }
                }

                if (isScreen) this.screenConsumerIds.delete(consumerId);
                this.consumerPeerIds.delete(consumerId);
                consumer.close();
                this.consumers.delete(consumerId);
              }
            });
            this.notifyStreamUpdate();
            // Remove from snapshot so health checks don't expect a consumer for closed producers
            this._remoteProducerSnapshot = this._remoteProducerSnapshot.filter(
              p => p.producerId !== msg.producerId
            );
            break;
          }

        }
      };
    });
  }

  private async initializeMediasoup() {
    console.log('Requesting Router Capabilities...');
    const res = await this.request('getRouterRtpCapabilities', 'routerCapabilities');
    
    this.device = new Device();
    await this.device.load({ routerRtpCapabilities: res.rtpCapabilities });
    console.log('Mediasoup Device loaded!');

    // Send Transport
    const sendRes = await this.request('createWebRtcTransport', 'transportCreated', { direction: 'send' });
    this.extractAndScheduleTurnRefresh(sendRes);
    this.sendTransport = this.device.createSendTransport(sendRes.transportParams);
    this._ensureMobilePeerConnectionConfigCompat(this.sendTransport, sendRes.transportParams?.iceServers);
    
    this.sendTransport.on('connect', async ({ dtlsParameters }, callback, errback) => {
      try {
        console.log('[sendTransport] DTLS connect requested...');
        await this.request('connectWebRtcTransport', 'transportConnected', {
          transportId: this.sendTransport!.id,
          dtlsParameters
        });
        console.log('[sendTransport] DTLS connected successfully!');
        callback();
      } catch (err) {
        console.error('[sendTransport] DTLS connect FAILED:', err);
        errback(err as Error);
      }
    });

    this.sendTransport.on('produce', async ({ kind, rtpParameters, appData }, callback, errback) => {
      try {
        const { id } = await this.request('produce', 'produced', {
          transportId: this.sendTransport!.id,
          kind,
          rtpParameters,
          appData
        });
        callback({ id });
      } catch (err) { errback(err as Error); }
    });

    // Monitor Send Transport ICE connection state
    this.sendTransport.on('connectionstatechange', (state: string) => {
      console.log(`[Transport] Send transport ICE state: ${state}`);
      this._handleTransportIceStateChange('send', state);
    });

    // Recv Transport
    const recvRes = await this.request('createWebRtcTransport', 'transportCreated', { direction: 'recv' });
    this.extractAndScheduleTurnRefresh(recvRes);
    this.recvTransport = this.device.createRecvTransport(recvRes.transportParams);
    this._ensureMobilePeerConnectionConfigCompat(this.recvTransport, recvRes.transportParams?.iceServers);
    
    this.recvTransport.on('connect', async ({ dtlsParameters }, callback, errback) => {
      try {
        await this.request('connectWebRtcTransport', 'transportConnected', {
          transportId: this.recvTransport!.id,
          dtlsParameters
        });
        callback();
      } catch (err) { errback(err as Error); }
    });

    // Monitor Recv Transport ICE connection state
    this.recvTransport.on('connectionstatechange', (state: string) => {
      console.log(`[Transport] Recv transport ICE state: ${state}`);
      this._handleTransportIceStateChange('recv', state);
    });

    // Fetch existing producers and populate authoritative remote snapshot
    try {
      const prodRes = await this.request('getProducers', 'producersList');
      const producers: any[] = prodRes.producers || [];
      // Update authoritative snapshot (used by health checks)
      this._remoteProducerSnapshot = producers
        .filter(p => p.userId !== this.currentUserId && p.participantId !== this.participantId)
        .map(p => ({ producerId: p.producerId, userId: p.userId, kind: p.kind, appData: p.appData }));

      // Bump transport generation — new transport, new generation of consumers
      this._recvTransportGeneration++;

      const sortedProducers = this.sortProducersByPriority(producers);
      for (const p of sortedProducers) {
        if (p.userId === this.currentUserId || p.participantId === this.participantId) continue;
        // Cache the participant name from the producer list
        if (p.name && p.userId) {
          this.peerNames.set(p.userId, p.name);
        }
        this.enqueueConsume({
          producerId: p.producerId,
          peerId: p.userId,
          kind: p.kind,
          appData: p.appData || {},
          retries: 0
        });
      }
    } catch (e) { console.error('Failed to get existing producers', e); }
  }

  /**
   * Rebuild media transports on an already-loaded Device.
   * Called during reconnection when the WebSocket is fresh but the Device
   * is still loaded from the previous session.
   *
   * Sequence:
   * 1. Request server-side cleanup of stale transports/producers
   * 2. Close old local transports without stopping healthy tracks
   * 3. Create new send + recv transports
   * 4. Fetch current producers and recreate consumers
   * 5. Republish local mic/camera based on desired state
   */
  public async rebuildMediaSession(reason: string, recoveryId: string): Promise<void> {
    if (this._isRebuildingMedia) {
      console.log(`[RebuildMedia] Already rebuilding, skipping (reason=${reason})`);
      return;
    }
    this._isRebuildingMedia = true;
    const socketGen = this._socketGeneration;

    console.log(`[RebuildMedia] Starting: reason=${reason}, recoveryId=${recoveryId}, socketGen=${socketGen}`);
    this._setConnectionState('recovering_media');

    try {
      // ── 1. Request server-side cleanup of old media state ────────────────
      try {
        console.log('[RebuildMedia] Requesting server-side media cleanup...');
        await this.request('reset_webrtc_state', 'webrtc_state_reset');
        console.log('[RebuildMedia] Server acknowledged media state reset');
      } catch (e) {
        // Server may not support this yet during staggered rollout — continue
        console.warn('[RebuildMedia] Server reset_webrtc_state failed (may not be supported):', e);
      }
      if (socketGen !== this._socketGeneration || this._activeRecoveryId !== recoveryId) return;

      // ── 2. Close old transports without stopping tracks ─────────────────
      // Close producers without calling public disableMic/disableCamera
      // (which would change desired state and stop tracks)
      if (this.localVideoProducer) {
        try { this.localVideoProducer.close(); } catch (_) {}
        this.localVideoProducer = null;
      }
      if (this.localAudioProducer) {
        try { this.localAudioProducer.close(); } catch (_) {}
        this.localAudioProducer = null;
      }
      if (this.screenShareProducer) {
        try { this.screenShareProducer.close(); } catch (_) {}
        this.screenShareProducer = null;
      }
      if (this.screenAudioShareProducer) {
        try { this.screenAudioShareProducer.close(); } catch (_) {}
        this.screenAudioShareProducer = null;
      }

      // Close consumers
      this.consumers.forEach(c => { try { c.close(); } catch (_) {} });
      this.consumers.clear();
      this.remoteStreams.clear();
      this.remoteScreenStreams.clear();
      this.screenConsumerIds.clear();
      this.consumerPeerIds.clear();

      // Close old transports
      if (this.sendTransport) {
        try { this.sendTransport.close(); } catch (_) {}
        this.sendTransport = null;
      }
      if (this.recvTransport) {
        try { this.recvTransport.close(); } catch (_) {}
        this.recvTransport = null;
      }

      this.notifyStreamUpdate();
      if (socketGen !== this._socketGeneration || this._activeRecoveryId !== recoveryId) return;

      // ── 3. Create new send transport ────────────────────────────────────
      const sendTransportGen = ++this._sendTransportGeneration;
      const sendRes = await this.request('createWebRtcTransport', 'transportCreated', { direction: 'send' });
      if (socketGen !== this._socketGeneration || this._activeRecoveryId !== recoveryId) return;

      this.extractAndScheduleTurnRefresh(sendRes);
      this.sendTransport = this.device!.createSendTransport(sendRes.transportParams);
      this._ensureMobilePeerConnectionConfigCompat(this.sendTransport, sendRes.transportParams?.iceServers);

      this.sendTransport.on('connect', async ({ dtlsParameters }, callback, errback) => {
        if (this._sendTransportGeneration !== sendTransportGen) return;
        try {
          await this.request('connectWebRtcTransport', 'transportConnected', {
            transportId: this.sendTransport!.id,
            dtlsParameters
          });
          callback();
        } catch (err) { errback(err as Error); }
      });

      this.sendTransport.on('produce', async ({ kind, rtpParameters, appData }, callback, errback) => {
        if (this._sendTransportGeneration !== sendTransportGen) return;
        try {
          const { id } = await this.request('produce', 'produced', {
            transportId: this.sendTransport!.id,
            kind,
            rtpParameters,
            appData
          });
          callback({ id });
        } catch (err) { errback(err as Error); }
      });

      // Send transport ICE monitoring
      this.sendTransport.on('connectionstatechange', (state: string) => {
        if (this._sendTransportGeneration !== sendTransportGen) return;
        console.log(`[Transport] Send transport ICE state: ${state} (gen=${sendTransportGen})`);
        this._handleTransportIceStateChange('send', state);
      });

      // ── 4. Create new recv transport ────────────────────────────────────
      this._recvTransportGeneration++;
      const recvTransportGen = this._recvTransportGeneration;
      const recvRes = await this.request('createWebRtcTransport', 'transportCreated', { direction: 'recv' });
      if (socketGen !== this._socketGeneration || this._activeRecoveryId !== recoveryId) return;

      this.extractAndScheduleTurnRefresh(recvRes);
      this.recvTransport = this.device!.createRecvTransport(recvRes.transportParams);
      this._ensureMobilePeerConnectionConfigCompat(this.recvTransport, recvRes.transportParams?.iceServers);

      this.recvTransport.on('connect', async ({ dtlsParameters }, callback, errback) => {
        if (this._recvTransportGeneration !== recvTransportGen) return;
        try {
          await this.request('connectWebRtcTransport', 'transportConnected', {
            transportId: this.recvTransport!.id,
            dtlsParameters
          });
          callback();
        } catch (err) { errback(err as Error); }
      });

      // Recv transport ICE monitoring
      this.recvTransport.on('connectionstatechange', (state: string) => {
        if (this._recvTransportGeneration !== recvTransportGen) return;
        console.log(`[Transport] Recv transport ICE state: ${state} (gen=${recvTransportGen})`);
        this._handleTransportIceStateChange('recv', state);
      });

      // ── 5. Fetch current producers and consume them ─────────────────────
      try {
        const prodRes = await this.request('getProducers', 'producersList');
        if (socketGen !== this._socketGeneration || this._activeRecoveryId !== recoveryId) return;

        const producers: any[] = prodRes.producers || [];
        this._remoteProducerSnapshot = producers
          .filter(p => p.userId !== this.currentUserId && p.participantId !== this.participantId)
          .map(p => ({ producerId: p.producerId, userId: p.userId, kind: p.kind, appData: p.appData }));

        const sortedProducers = this.sortProducersByPriority(producers);
        for (const p of sortedProducers) {
          if (p.userId === this.currentUserId || p.participantId === this.participantId) continue;
          if (p.name && p.userId) this.peerNames.set(p.userId, p.name);
          this.enqueueConsume({
            producerId: p.producerId,
            peerId: p.userId,
            kind: p.kind,
            appData: p.appData || {},
            retries: 0
          });
        }
      } catch (e) { console.error('[RebuildMedia] Failed to get existing producers:', e); }

      if (socketGen !== this._socketGeneration || this._activeRecoveryId !== recoveryId) return;

      // ── 6. Republish local media based on authoritative desired state ───
      let replacementStream: MediaStream | undefined;

      // Re-assert audio communication mode & output routing after background/phone call interruption
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const InCallManager = require('react-native-incall-manager')?.default;
        InCallManager?.start?.({ media: 'video' });
        this.setAudioOutput(this.audioOutputMode);
      } catch (_) {}

      // Mark that the pre-interruption microphone track may have been silenced ONLY if an external call occurred
      if (this._wasInterruptedByExternalCall) {
        this._micNeedsFreshTrackAfterInterruption = true;
      }

      // Mic: republish if desired. Reuse existing live track first when not interrupted by a cellular/VoIP call
      // so background rebuilds (e.g. while viewing a PDF during screen share) never lose mic capture.
      if (this._desiredMicEnabled) {
        let audioTrack: MediaStreamTrack | null = null;
        const previousAudioTrack = this._lastAudioTrack;
        const shouldAcquireFreshMic =
          this._wasInterruptedByExternalCall ||
          !previousAudioTrack ||
          previousAudioTrack.readyState !== 'live';

        if (!shouldAcquireFreshMic && previousAudioTrack && previousAudioTrack.readyState === 'live') {
          audioTrack = previousAudioTrack;
        } else {
          try {
            console.log('[RebuildMedia] Acquiring fresh microphone track after session rebuild...');
            const stream = await (mediaDevices as any).getUserMedia({
              audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
              },
            });
            const freshTrack = stream?.getAudioTracks?.()?.[0] || null;
            if (freshTrack) {
              if (previousAudioTrack && previousAudioTrack !== freshTrack) {
                try { previousAudioTrack.stop(); } catch (_) {}
              }
              audioTrack = freshTrack;
              this._lastAudioTrack = freshTrack;
              this._micNeedsFreshTrackAfterInterruption = false;
              if (!replacementStream) replacementStream = new MediaStream();
              replacementStream.addTrack(freshTrack as any);
            }
          } catch (e) {
            console.warn('[RebuildMedia] Fresh audio track acquisition failed, checking fallback track:', e);
          }

          if (!audioTrack && previousAudioTrack && previousAudioTrack.readyState === 'live') {
            audioTrack = previousAudioTrack;
          }
        }

        if (audioTrack && audioTrack.readyState === 'live') {
          await this.enableMic(audioTrack, this._desiredMicMuted);
        }
      }

      // Camera: republish if desired and not suppressed by network.
      // Reacquire a fresh track whenever the old track ended, was OS-muted, or was disabled
      // (prevents Android Camera2 / iOS black GL surfaces after transport rebuilds).
      if (this._desiredCameraEnabled && !this._cameraSuppressedByNetwork) {
        let videoTrack = this._lastVideoTrack;
        const needsFreshVideo =
          !videoTrack ||
          videoTrack.readyState !== 'live' ||
          videoTrack.muted ||
          !videoTrack.enabled;
        if (needsFreshVideo) {
          console.log('[RebuildMedia] Video track stale/muted/ended — reacquiring fresh camera track...');
          try {
            if (videoTrack) {
              try { videoTrack.stop(); } catch (_) {}
            }
            const desiredFacingMode = useMeetingStore.getState().isFrontCamera ? 'user' : 'environment';
            const stream = await (mediaDevices as any).getUserMedia({
              video: { facingMode: desiredFacingMode, width: { ideal: 1280 }, height: { ideal: 720 } }
            });
            videoTrack = stream.getVideoTracks()[0];
            this._lastVideoTrack = videoTrack;
            if (!replacementStream) replacementStream = new MediaStream();
            if (videoTrack) replacementStream.addTrack(videoTrack as any);
          } catch (e) {
            console.error('[RebuildMedia] Failed to reacquire video track:', e);
            videoTrack = null;
          }
        }
        if (videoTrack && videoTrack.readyState === 'live') {
          videoTrack.enabled = true;
          await this.enableCamera(videoTrack);
        }
      }

      // Screen share: republish only if existing track is still live
      if (this.localScreenTrack && this.localScreenTrack.readyState === 'live') {
        console.log('[RebuildMedia] Re-publishing screen share...');
        try {
          const screenCodec = this.device?.rtpCapabilities.codecs?.find(
            (c: any) => c.mimeType.toLowerCase() === 'video/vp8'
          ) || this.device?.rtpCapabilities.codecs?.find(
            (c: any) => c.mimeType.toLowerCase() === 'video/h264' && c.parameters?.['profile-level-id'] === '42e01f'
          );
          this.screenShareProducer = await this.sendTransport!.produce({
            track: this.localScreenTrack as any,
            codec: screenCodec,
            appData: { source: 'screen' },
            encodings: [{ maxBitrate: 1500000, maxFramerate: 15 }],
            codecOptions: { videoGoogleStartBitrate: 1000 },
            stopTracks: false
          });

          if (this.localScreenAudioTrack && this.localScreenAudioTrack.readyState === 'live') {
            this.screenAudioShareProducer = await this.sendTransport!.produce({
              track: this.localScreenAudioTrack as any,
              appData: { source: 'screen-audio' },
              stopTracks: false
            });
          }
        } catch (e) {
          console.error('[RebuildMedia] Failed to re-publish screen share:', e);
          this.localScreenTrack = null;
          this.localScreenAudioTrack = null;
        }
      } else if (this.localScreenTrack) {
        // Track ended during background
        this.localScreenTrack = null;
        this.localScreenAudioTrack = null;
      }

      console.log(`[RebuildMedia] Complete: reason=${reason}, replacementStream=${!!replacementStream}`);

      // Broadcast healthy network quality and current media state so remote peers clear "Reconnecting..."
      this.syncPostRecoveryState();

      // Notify MeetingScreen with any replacement stream
      if (this.onMediaRestored) this.onMediaRestored(replacementStream);

    } finally {
      this._isRebuildingMedia = false;
    }
  }

  /**
   * Monitors the active local camera track for OS-level ended/mute events (e.g. Android Camera2
   * eviction or iOS interruption) and auto-recovers a fresh camera track when the user wants camera on.
   */
  private _attachCameraTrackHealthListeners(videoTrack: MediaStreamTrack): void {
    if (!videoTrack || (videoTrack as any)._konnCamHealthAttached) return;
    (videoTrack as any)._konnCamHealthAttached = true;

    const triggerCameraRecovery = (eventType: 'ended' | 'mute') => {
      if (this._intentionalDisconnect) return;
      if (this._lastVideoTrack !== videoTrack && this.localVideoProducer?.track !== (videoTrack as any)) {
        return;
      }
      if (!this._desiredCameraEnabled || this._cameraSuppressedByNetwork || this._isRebuildingMedia) {
        return;
      }
      const now = Date.now();
      if (now - this._lastCameraTrackRecoveryAt < 3500) return;
      this._lastCameraTrackRecoveryAt = now;
      console.warn(`[CameraHealth] Local video track fired '${eventType}' — auto-recovering fresh camera track`);
      void this._restoreCameraAfterRecovery(`camera_track_${eventType}`);
    };

    try {
      videoTrack.addEventListener?.('ended', () => triggerCameraRecovery('ended'));
      videoTrack.addEventListener?.('mute', () => triggerCameraRecovery('mute'));
    } catch (_) {
      (videoTrack as any).onended = () => triggerCameraRecovery('ended');
      (videoTrack as any).onmute = () => triggerCameraRecovery('mute');
    }
  }

  /**
   * Re-acquires a fresh camera track and republishes it (Google Meet / Zoom style self-healing)
   * so the local user's camera is never left stuck on a black surface after poor network or reconnect.
   */
  public async _restoreCameraAfterRecovery(reason: string = 'recovery'): Promise<void> {
    if (this._intentionalDisconnect || this._isRebuildingMedia || this._isRestoringCamera) return;
    if (!this._desiredCameraEnabled || this._cameraSuppressedByNetwork) return;
    if (!this.isSendTransportHealthy()) return;

    this._isRestoringCamera = true;
    try {
      const previousTrack = this._lastVideoTrack;
      if (previousTrack) {
        try { previousTrack.stop(); } catch (_) {}
      }
      const desiredFacingMode = useMeetingStore.getState().isFrontCamera ? 'user' : 'environment';
      const stream = await (mediaDevices as any).getUserMedia({
        video: {
          facingMode: desiredFacingMode,
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
      });
      const freshTrack = stream?.getVideoTracks?.()?.[0] || null;
      if (freshTrack && !this._intentionalDisconnect && this._desiredCameraEnabled && !this._cameraSuppressedByNetwork) {
        freshTrack.enabled = true;
        this._lastVideoTrack = freshTrack;
        await this.enableCamera(freshTrack);
        const replacementStream = new MediaStream();
        replacementStream.addTrack(freshTrack as any);
        console.log(`[CameraRecovery] Restored fresh camera track (${reason})`);
        if (this.onMediaRestored) this.onMediaRestored(replacementStream);
      }
    } catch (e) {
      console.warn(`[CameraRecovery] Failed to restore camera (${reason}):`, e);
    } finally {
      this._isRestoringCamera = false;
    }
  }

  public async enableCamera(videoTrack: MediaStreamTrack) {
    // Update authoritative desired state first
    this._desiredCameraEnabled = true;
    this._cameraSuppressedByNetwork = false;
    this._lastVideoTrack = videoTrack;
    videoTrack.enabled = true;
    this._attachCameraTrackHealthListeners(videoTrack);

    if (!this.isSendTransportHealthy()) {
      if (this.device?.loaded && this.ws?.readyState === WebSocket.OPEN && !this._isRebuildingMedia) {
        console.warn(`[enableCamera] sendTransport unhealthy (${this._getSendTransportState()}) — rebuilding media session`);
        const recoveryId = `${Date.now()}-${++this._recoveryGeneration}`;
        this._activeRecoveryId = recoveryId;
        await this.rebuildMediaSession('enable_camera_transport_recovery', recoveryId);
        if (this.localVideoProducer && !this.localVideoProducer.closed) {
          return;
        }
      }
      if (!this.sendTransport || (this.sendTransport as any).closed) {
        console.error('[enableCamera] sendTransport is NULL — cannot produce.');
        return;
      }
    }

    if (this.localVideoProducer && !this.localVideoProducer.closed) {
      console.log('[enableCamera] Replacing track on existing video producer...');
      try {
        await this.localVideoProducer.replaceTrack({ track: videoTrack as any });
        if (this.localVideoProducer.paused) {
          this.localVideoProducer.resume();
        }
        this.sendCameraState(true, false, null);
      } catch (err) {
        console.error('[enableCamera] Failed to replace video track:', err);
      }
      return;
    }
    
    console.log(`[enableCamera] Producing video track... readyState=${videoTrack.readyState}, enabled=${videoTrack.enabled}`);
    const videoCodec = this.device?.rtpCapabilities.codecs?.find(
      (c: any) => c.kind === 'video' && c.mimeType.toLowerCase() === 'video/vp8'
    ) || this.device?.rtpCapabilities.codecs?.find(
      (c: any) => c.kind === 'video' && c.mimeType.toLowerCase() === 'video/h264'
    );

    try {
      const encoding = this.getVideoEncodingForQuality(this.videoQualityMode);
      this.localVideoProducer = await this.sendTransport.produce({ 
        track: videoTrack as any, 
        codec: videoCodec,
        appData: { source: 'camera' },
        encodings: [encoding],
        codecOptions: { videoGoogleStartBitrate: 1000 },
        stopTracks: false  // Preserve track for reuse across recovery
      });
      console.log(`[enableCamera] Video producer created: id=${this.localVideoProducer.id}`);
      // Notify all other participants that our camera is now on.
      // The web frontend gates video tile display on this signal.
      this.sendCameraState(true, false, null);
    } catch (err) {
      console.error('[enableCamera] FAILED to produce video:', err);
    }
  }

  public disableCamera() {
    // Update authoritative desired state
    this._desiredCameraEnabled = false;
    this._cameraSuppressedByNetwork = false;

    if (this.localVideoProducer) {
      console.log(`[disableCamera] Closing video producer id=${this.localVideoProducer.id}`);
      // Notify all other participants that our camera is now off BEFORE closing.
      this.sendCameraState(false, false, 'user_off');
      this.localVideoProducer.close();
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ 
          type: 'stop_producer', 
          producerId: this.localVideoProducer.id,
          appData: { source: 'camera' }
        }));
      }
      this.localVideoProducer = null;
    }
    // User-initiated disable: stop the track to release the camera
    if (this._lastVideoTrack && this._lastVideoTrack.readyState === 'live') {
      this._lastVideoTrack.stop();
    }
    this._lastVideoTrack = null;
  }

  public setDesiredMicMuted(muted: boolean, reason: string = 'user'): number {
    this._desiredMicMuted = muted;
    this._desiredMicEnabled = !muted || !!this.localAudioProducer;
    this._micIntentVersion++;
    console.log(`[Mic] setDesiredMicMuted=${muted} (reason=${reason}, version=${this._micIntentVersion})`);
    return this._micIntentVersion;
  }

  public getDesiredMicMuted(): boolean {
    return this._desiredMicMuted;
  }

  public setAudioConnectionStatus(status: 'connected' | 'connecting' | 'reconnecting' | 'failed' | 'muted'): void {
    if (status === 'connected' || status === 'muted') {
      this._audioAutoRecoveryAttempts = 0;
      this._audioAutoRecoveryCooldownUntil = 0;
    }
    if (this.audioConnectionStatus === status) return;
    this.audioConnectionStatus = status;
    if (this.currentUserId) {
      useMeetingStore.getState().updateParticipantAudioConnectionStatus(
        this.currentUserId,
        status,
        this.participantId
      );
    }
    if (this.onAudioStatusChanged) {
      this.onAudioStatusChanged(status);
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({
        type: 'audio_connection_status',
        audioConnectionStatus: status,
      }));
    }
  }

  public needsFreshMicTrack(): boolean {
    return this._micNeedsFreshTrackAfterInterruption;
  }

  public clearFreshMicTrackFlag(): void {
    this._micNeedsFreshTrackAfterInterruption = false;
  }

  /**
   * Returns true when sendTransport exists, is not closed, and is not in a
   * disconnected/failed/closed ICE state.
   */
  public isSendTransportHealthy(): boolean {
    if (!this.sendTransport || (this.sendTransport as any).closed) return false;
    const state = this._getSendTransportState();
    return state === 'connected' || state === 'completed' || state === 'new' || state === 'connecting';
  }

  /**
   * Explicitly reactivates iOS AVAudioSession via native KonnIosAudioSession module.
   * Needed because react-native-incall-manager's start() is a no-op on iOS after first init.
   */
  private _reactivateIosAudioSession(mode?: 'auto' | 'speaker' | 'earpiece' | 'bluetooth'): void {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const rn = require('react-native');
      if (rn?.Platform?.OS === 'ios') {
        const iosAudio = rn?.NativeModules?.KonnIosAudioSession;
        if (iosAudio && typeof iosAudio.reactivateAudioSession === 'function') {
          void iosAudio.reactivateAudioSession(mode || this.audioOutputMode || 'speaker');
        }
      }
    } catch (_) {}
  }

  /**
   * Monitors the active mic track for OS-level mute/ended events (e.g. iOS AVAudioSession
   * interruption, Siri, Bluetooth route drop) and auto-recovers when the user is unmuted.
   */
  private _attachMicTrackHealthListeners(audioTrack: MediaStreamTrack): void {
    if (!audioTrack || (audioTrack as any)._konnMicHealthAttached) return;
    (audioTrack as any)._konnMicHealthAttached = true;

    const triggerRecovery = (eventType: 'ended' | 'mute') => {
      if (this._intentionalDisconnect) return;
      if (this._lastAudioTrack !== audioTrack && this.localAudioProducer?.track !== (audioTrack as any)) {
        return;
      }
      console.warn(`[MicHealth] Local audio track fired '${eventType}' (muted=${this._desiredMicMuted}, enabled=${this._desiredMicEnabled})`);
      this._micNeedsFreshTrackAfterInterruption = true;
      if (!this._desiredMicEnabled || this._desiredMicMuted || this._isRebuildingMedia) {
        return;
      }
      if (this._audioAutoRecoveryAttempts >= this.MAX_AUDIO_AUTO_RECOVERY_ATTEMPTS) {
        console.warn('[MicHealth] Max auto-recovery attempts reached — awaiting manual Fix Audio');
        this.setAudioConnectionStatus('failed');
        return;
      }
      const now = Date.now();
      if (now - this._lastMicTrackRecoveryAt < 3000 || now < this._audioAutoRecoveryCooldownUntil) return;
      this._lastMicTrackRecoveryAt = now;
      this.restoreAudioRouteAfterInterruption(`mic_track_${eventType}`);
      void this._refreshActiveMicAfterInterruption();
    };

    try {
      audioTrack.addEventListener?.('ended', () => triggerRecovery('ended'));
      audioTrack.addEventListener?.('mute', () => triggerRecovery('mute'));
    } catch (_) {
      (audioTrack as any).onended = () => triggerRecovery('ended');
      (audioTrack as any).onmute = () => triggerRecovery('mute');
    }
  }

  public async enableMic(audioTrack: MediaStreamTrack, startMuted: boolean = false) {
    // Update authoritative desired state FIRST so existing-producer path uses current intent
    this._desiredMicEnabled = !startMuted || !!this.localAudioProducer;
    this._desiredMicMuted = startMuted;
    this._lastAudioTrack = audioTrack;
    this._micNeedsFreshTrackAfterInterruption = false;
    this._attachMicTrackHealthListeners(audioTrack);
    this._reactivateIosAudioSession(this.audioOutputMode);

    const sendState = this._getSendTransportState();
    const isSendTransportDead =
      !this.sendTransport ||
      (this.sendTransport as any).closed ||
      sendState === 'failed' ||
      sendState === 'closed' ||
      sendState === 'disconnected';

    if (isSendTransportDead) {
      if (this.device?.loaded && this.ws?.readyState === WebSocket.OPEN && !this._isRebuildingMedia) {
        console.warn(`[enableMic] sendTransport is ${this.sendTransport ? sendState : 'NULL'} — rebuilding media session before producing`);
        const recoveryId = `${Date.now()}-${++this._recoveryGeneration}`;
        this._activeRecoveryId = recoveryId;
        await this.rebuildMediaSession('enable_mic_transport_recovery', recoveryId);
        // rebuildMediaSession already published the mic if _desiredMicEnabled was true
        if (this.localAudioProducer && !this.localAudioProducer.closed) {
          return;
        }
      }
      if (!this.sendTransport || (this.sendTransport as any).closed) {
        console.warn('[enableMic] sendTransport is unavailable — cannot produce audio yet.');
        this.setAudioConnectionStatus('failed');
        return;
      }
    }

    this.setAudioConnectionStatus(this._isReconnecting ? 'reconnecting' : 'connecting');
    if (this.localAudioProducer && !this.localAudioProducer.closed) {
      console.log('[enableMic] Mic is already producing — replacing track if needed');
      try {
        await this.localAudioProducer.replaceTrack({ track: audioTrack as any });
      } catch (_) {}
      if (startMuted) {
        this.pauseMic();
      } else {
        await this.resumeMic(audioTrack);
      }
      return;
    }

    const audioCodec = this.device?.rtpCapabilities.codecs?.find(
      (c: any) => c.kind === 'audio' && c.mimeType.toLowerCase() === 'audio/opus'
    );
    
    console.log(`[enableMic] Producing audio track... readyState=${audioTrack.readyState}, enabled=${audioTrack.enabled}, startMuted=${startMuted}`);
    try {
      this.localAudioProducer = await this.sendTransport.produce({
        track: audioTrack as any,
        codec: audioCodec,
        codecOptions: {
          opusFec: true,
          opusDtx: true,
          opusMaxAverageBitrate: 32000
        },
        disableTrackOnPause: true,
        zeroRtpOnPause: true,
        appData: { source: 'mic' },
        stopTracks: false  // Preserve track for reuse across recovery
      });
      console.log(`[enableMic] Audio producer created: id=${this.localAudioProducer.id}`);

      if (startMuted || this._desiredMicMuted) {
        audioTrack.enabled = false;
        try { this.localAudioProducer.pause(); } catch (_) {}
        this.sendMuteState(true);
        this.setAudioConnectionStatus('muted');
      } else {
        audioTrack.enabled = true;
        this.sendMuteState(false);
        this.setAudioConnectionStatus('connected');
      }
    } catch (err) {
      console.error('[enableMic] FAILED to produce audio:', err);
      this._audioAutoRecoveryAttempts++;
      const backoffMs = Math.min(3000 * Math.pow(2, Math.max(0, this._audioAutoRecoveryAttempts - 1)), 15000);
      this._audioAutoRecoveryCooldownUntil = Date.now() + backoffMs;
      this.setAudioConnectionStatus('failed');
    }
  }

  /**
   * Manual one-tap full audio reset ("Fix Audio"):
   * Breaks out of any stuck "Audio Issue" / "Reconnecting Audio" state by resetting retry counters,
   * re-asserting native audio session/route, rebuilding unhealthy transports, acquiring a fresh mic track,
   * and resuming remote audio consumers.
   */
  public async forceResetAudio(): Promise<boolean> {
    if (this._intentionalDisconnect || this._isResettingAudio) return false;
    this._isResettingAudio = true;
    this._audioAutoRecoveryAttempts = 0;
    this._audioAutoRecoveryCooldownUntil = 0;
    this._micNeedsFreshTrackAfterInterruption = true;
    this.setAudioConnectionStatus('reconnecting');

    try {
      // 1. Re-assert native iOS/Android audio session & output route
      this._reactivateIosAudioSession(this.audioOutputMode);
      this.restoreAudioRouteAfterInterruption('manual_audio_reset');

      // 2. If signaling WS is dead, trigger full reconnect
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        this.preserveMediaState();
        this._forceReconnect();
        return true;
      }

      // 3. Close stale local audio producer before rebuilding/reproducing
      if (this.localAudioProducer) {
        try { this.localAudioProducer.close(); } catch (_) {}
        this.localAudioProducer = null;
      }

      // 4. Rebuild media transports if send or recv transport is unhealthy
      const sendHealthy = this.isSendTransportHealthy();
      const recvState = this._getRecvTransportState();
      const recvHealthy =
        !!this.recvTransport &&
        !(this.recvTransport as any).closed &&
        (recvState === 'connected' || recvState === 'completed' || recvState === 'new' || recvState === 'connecting');

      if ((!sendHealthy || !recvHealthy) && this.device?.loaded && !this._isRebuildingMedia) {
        const recoveryId = `${Date.now()}-${++this._recoveryGeneration}`;
        this._activeRecoveryId = recoveryId;
        await this.rebuildMediaSession('manual_audio_reset', recoveryId);
      }

      // 5. Resume any paused remote audio consumers so incoming audio recovers too
      this.consumers.forEach((consumer, cid) => {
        if (consumer.kind === 'audio' && !consumer.closed && consumer.paused) {
          try { consumer.resume(); } catch (_) {}
          if (this.ws?.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify({ type: 'resume', consumerId: cid }));
          }
        }
      });

      // 6. Acquire a fresh microphone track and publish (respecting muted state)
      let stream: any;
      try {
        stream = await (mediaDevices as any).getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
      } catch (_firstErr) {
        stream = await (mediaDevices as any).getUserMedia({ audio: true });
      }
      const freshTrack = stream?.getAudioTracks?.()?.[0] || null;
      if (freshTrack) {
        const prevTrack = this._lastAudioTrack;
        if (prevTrack && prevTrack !== freshTrack) {
          try { prevTrack.stop(); } catch (_) {}
        }
        this._lastAudioTrack = freshTrack;
        this._desiredMicEnabled = true;
        await this.enableMic(freshTrack, this._desiredMicMuted);
        const replacementStream = new MediaStream();
        replacementStream.addTrack(freshTrack as any);
        if (this.onMediaRestored) this.onMediaRestored(replacementStream);
        return this.audioConnectionStatus === 'connected' || this.audioConnectionStatus === 'muted';
      }

      this.setAudioConnectionStatus('failed');
      return false;
    } catch (err) {
      console.error('[forceResetAudio] Manual audio reset failed:', err);
      this.setAudioConnectionStatus('failed');
      return false;
    } finally {
      this._isResettingAudio = false;
    }
  }

  /**
   * Fast-path mute: pauses the existing audio producer and disables its track
   * without tearing down the mediasoup producer on the server.
   */
  public pauseMic(): void {
    const version = this.setDesiredMicMuted(true, 'pauseMic');
    if (this._lastAudioTrack) {
      this._lastAudioTrack.enabled = false;
    }
    if (this.localAudioProducer && !this.localAudioProducer.closed) {
      if (this.localAudioProducer.track) {
        this.localAudioProducer.track.enabled = false;
      }
      try { this.localAudioProducer.pause(); } catch (_) {}
    }
    if (this._micIntentVersion === version) {
      this.sendMuteState(true);
      this.setAudioConnectionStatus('muted');
    }
  }

  /**
   * Fast-path unmute: resumes the existing audio producer or re-acquires/re-produces
   * if the track ended while backgrounded, fenced by _micIntentVersion.
   */
  public async resumeMic(fallbackTrack?: MediaStreamTrack): Promise<void> {
    const version = this.setDesiredMicMuted(false, 'resumeMic');
    this._desiredMicEnabled = true;
    const track = fallbackTrack || this._lastAudioTrack;

    // Ensure iOS AVAudioSession is active before resuming the mic
    this._reactivateIosAudioSession(this.audioOutputMode);

    // If sendTransport is disconnected/failed/closed, rebuild transport instead of silently toggling a dead producer
    if (!this.isSendTransportHealthy()) {
      console.warn(`[resumeMic] sendTransport unhealthy (${this._getSendTransportState()}) — recovering before unmute`);
      if (this.device?.loaded && this.ws?.readyState === WebSocket.OPEN && !this._isRebuildingMedia) {
        const recoveryId = `${Date.now()}-${++this._recoveryGeneration}`;
        this._activeRecoveryId = recoveryId;
        await this.rebuildMediaSession('resume_mic_transport_recovery', recoveryId);
        if (this.localAudioProducer && !this.localAudioProducer.closed && !this._desiredMicMuted) {
          this.sendMuteState(false);
          this.setAudioConnectionStatus('connected');
          return;
        }
      } else if (!this._isReconnecting && !this._intentionalDisconnect) {
        this.preserveMediaState();
        this._forceReconnect();
        return;
      }
    }

    if (this.localAudioProducer && !this.localAudioProducer.closed) {
      const producerTrack = this.localAudioProducer.track as MediaStreamTrack | null;
      if (producerTrack && producerTrack.readyState === 'live' && !producerTrack.muted && !this._micNeedsFreshTrackAfterInterruption) {
        producerTrack.enabled = true;
        try { this.localAudioProducer.resume(); } catch (_) {}
        if (this._micIntentVersion === version) {
          this.sendMuteState(false);
          this.setAudioConnectionStatus('connected');
        }
        return;
      }
      if (track && track.readyState === 'live' && !track.muted) {
        track.enabled = true;
        this._lastAudioTrack = track;
        this._attachMicTrackHealthListeners(track);
        try {
          await this.localAudioProducer.replaceTrack({ track: track as any });
          this.localAudioProducer.resume();
          this._micNeedsFreshTrackAfterInterruption = false;
        } catch (err) {
          console.warn('[resumeMic] replaceTrack failed, re-enabling mic:', err);
        }
        if (this._micIntentVersion === version && !this._desiredMicMuted) {
          this.sendMuteState(false);
          this.setAudioConnectionStatus('connected');
        } else if (this._desiredMicMuted) {
          try { this.localAudioProducer.pause(); } catch (_) {}
          this.setAudioConnectionStatus('muted');
        }
        return;
      }

      // Producer track is ended or OS-muted (common on iOS after interruption) — re-acquire fresh mic track
      await this._refreshActiveMicAfterInterruption();
      return;
    }

    if (track && track.readyState === 'live' && !track.muted) {
      track.enabled = true;
      await this.enableMic(track, false);
      if (this._desiredMicMuted && this.localAudioProducer) {
        try { this.localAudioProducer.pause(); } catch (_) {}
        this.sendMuteState(true);
        this.setAudioConnectionStatus('muted');
      }
    } else {
      await this._refreshActiveMicAfterInterruption();
    }
  }

  public disableMic() {
    // Update authoritative desired state
    this._desiredMicEnabled = false;
    this.setDesiredMicMuted(true, 'disableMic');
    this.setAudioConnectionStatus('muted');

    if (this.localAudioProducer) {
      console.log(`[disableMic] Closing audio producer id=${this.localAudioProducer.id}`);
      // Notify all other participants that we are now muted BEFORE closing.
      this.sendMuteState(true);
      this.localAudioProducer.close();
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({
          type: 'stop_producer',
          producerId: this.localAudioProducer.id,
          appData: { source: 'mic' }
        }));
      }
      this.localAudioProducer = null;
    }
    // User-initiated disable: stop the track to release the microphone
    if (this._lastAudioTrack && this._lastAudioTrack.readyState === 'live') {
      this._lastAudioTrack.stop();
    }
    this._lastAudioTrack = null;
  }

  /**
   * Broadcast the local camera on/off state to all other participants.
   * The web frontend uses this signal to show or hide the video tile for
   * this participant — without it, mobile video will never be displayed
   * on the web even though the media stream is flowing.
   */
  public sendCameraState(
    isCameraOn: boolean,
    audioOnlyMode: boolean = false,
    videoSuspendedReason: 'user_off' | 'network_auto' | 'low_bandwidth_mode' | null = null
  ) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({
        type: 'camera_state',
        isCameraOn,
        audioOnlyMode,
        videoSuspendedReason
      }));
    }
  }

  /**
   * Broadcast the local mic mute state to all other participants.
   * The web frontend uses this signal to update the mic icon on participant
   * cards — without it, all mobile users appear permanently unmuted.
   */
  public sendMuteState(isMuted: boolean) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'mute_state', isMuted }));
    }
  }

  /**
   * Broadcast local network quality to the signaling server and update local store.
   * Ensures remote web participants immediately exit "Reconnecting..." / "Reconnecting to Video"
   * after mobile recovers from a background interruption or cellular phone call.
   */
  public sendNetworkQuality(
    quality: 'good' | 'unstable_network' | 'poor_network' | 'reconnecting' = 'good',
    degradationMode: string | null = 'normal'
  ): void {
    if (this.currentUserId) {
      useMeetingStore.getState().updateParticipantNetworkQuality(
        this.currentUserId,
        quality,
        this.participantId,
        degradationMode || 'normal'
      );
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({
        type: 'network_quality',
        quality,
        degradationMode: degradationMode || 'normal'
      }));
      this.ws.send(JSON.stringify({
        type: 'network_quality_report',
        quality,
        degradationMode: degradationMode === 'normal' ? null : degradationMode
      }));
    }
  }

  /**
   * Synchronize post-recovery network quality, mute state, camera state, and audio status
   * with the server and all remote participants.
   */
  public syncPostRecoveryState(): void {
    this.adaptationController.resetMetrics();
    this._prevPacketsSent = 0;
    this._prevPacketsLostSent = 0;
    this._prevPacketsReceived = 0;
    this._prevPacketsLostRecv = 0;
    const activeDegradation = this.degradationStage === 'normal' ? 'normal' : this.degradationStage;
    this.sendNetworkQuality('good', activeDegradation);
    this.sendMuteState(this._desiredMicMuted || !this._desiredMicEnabled);
    const isCamOn = this._desiredCameraEnabled && !this._cameraSuppressedByNetwork;
    this.sendCameraState(
      isCamOn,
      this.degradationStage !== 'normal',
      isCamOn ? null : (this._cameraSuppressedByNetwork ? 'network_auto' : 'user_off')
    );
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({
        type: 'audio_connection_status',
        audioConnectionStatus: this.audioConnectionStatus,
      }));
      const storeState = useMeetingStore.getState();
      if (APP_CONFIG.SHOW_AI_INTELLIGENCE) {
        if (storeState.translationLanguage && storeState.translationLanguage !== 'original') {
          this.ws.send(JSON.stringify({
            type: 'set_caption_language',
            targetLanguage: storeState.translationLanguage,
            language: storeState.translationLanguage,
          }));
        }
        if (storeState.spokenLanguage && storeState.spokenLanguage !== 'auto') {
          this.ws.send(JSON.stringify({
            type: 'set_spoken_language',
            spokenLanguage: storeState.spokenLanguage,
            language: storeState.spokenLanguage,
          }));
        }
      }
    }
  }

  public audioOutputMode: 'auto' | 'speaker' | 'earpiece' | 'bluetooth' = 'auto';
  public videoQualityMode: 'auto' | 'hd' | 'sd' = 'auto';
  private _audioRouteRestoreTimers: ReturnType<typeof setTimeout>[] = [];
  private _wasInterruptedByExternalCall: boolean = false;
  private _btPermissionRequested: boolean = false;

  /**
   * Requests Android 12+ (API 31+) BLUETOOTH_CONNECT runtime permission once per session
   * so AudioManager.availableCommunicationDevices can enumerate and route to Bluetooth headsets.
   */
  public async ensureAndroidBluetoothPermission(): Promise<boolean> {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const rn = require('react-native');
      if (rn?.Platform?.OS !== 'android') return true;
      if (Number(rn?.Platform?.Version) < 31) return true;
      const PermissionsAndroid = rn?.PermissionsAndroid;
      const perm = PermissionsAndroid?.PERMISSIONS?.BLUETOOTH_CONNECT || 'android.permission.BLUETOOTH_CONNECT';
      if (!PermissionsAndroid) return false;
      const alreadyGranted = await PermissionsAndroid.check?.(perm);
      if (alreadyGranted) return true;
      if (this._btPermissionRequested) return false;
      this._btPermissionRequested = true;
      const result = await PermissionsAndroid.request?.(perm, {
        title: 'Bluetooth Audio Permission',
        message: 'Allow Bluetooth access so meeting audio can automatically route to your Bluetooth headset or earbuds.',
        buttonPositive: 'Allow',
        buttonNegative: 'Not Now',
      });
      return result === PermissionsAndroid.RESULTS?.GRANTED;
    } catch {
      return false;
    }
  }

  public getVideoEncodingForQuality(mode: 'auto' | 'hd' | 'sd'): { maxBitrate: number; maxFramerate: number; scaleResolutionDownBy?: number } {
    if (mode === 'hd') {
      return { maxBitrate: 1200000, maxFramerate: 30, scaleResolutionDownBy: 1 };
    }
    if (mode === 'sd') {
      return { maxBitrate: 300000, maxFramerate: 20, scaleResolutionDownBy: 2 };
    }
    return { maxBitrate: 600000, maxFramerate: 24, scaleResolutionDownBy: 1 };
  }

  public setAudioOutput(mode: 'auto' | 'speaker' | 'earpiece' | 'bluetooth'): void {
    this.audioOutputMode = mode;
    this._lastAudioRoute = mode;
    if (mode === 'bluetooth' || mode === 'auto') {
      void this.ensureAndroidBluetoothPermission();
    }
    // Always enforce on native Android AudioManager (handles MODE_IN_COMMUNICATION + Android 12+ setCommunicationDevice)
    try {
      MeetingService?.enforceAudioRoute?.(mode);
    } catch (_) {}
    // Explicitly reactivate & route iOS AVAudioSession (InCallManager.start() is a no-op after first init on iOS)
    this._reactivateIosAudioSession(mode);
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const InCallManager = require('react-native-incall-manager')?.default;
      if (InCallManager) {
        try {
          InCallManager.requestAudioFocus?.();
        } catch (_) {}
        if (mode === 'speaker') {
          // NOTE: InCallManager.chooseAudioRoute('SPEAKER_PHONE') and setForceSpeakerphoneOn(true)
          // skip calling audioManager.setSpeakerphoneOn(true) if InCallManager's internal cached
          // selectedAudioDevice is still SPEAKER_PHONE after a WhatsApp/VoIP call changed the OS
          // route to earpiece. Calling setSpeakerphoneOn(true) checks the real OS AudioManager
          // state and forces MODE_IN_COMMUNICATION + speakerphone on.
          InCallManager.setSpeakerphoneOn?.(true);
          InCallManager.setForceSpeakerphoneOn?.(true);
          InCallManager.chooseAudioRoute?.('SPEAKER_PHONE');
        } else if (mode === 'earpiece') {
          InCallManager.setSpeakerphoneOn?.(false);
          InCallManager.setForceSpeakerphoneOn?.(false);
          InCallManager.chooseAudioRoute?.('EARPIECE');
        } else if (mode === 'bluetooth') {
          InCallManager.setSpeakerphoneOn?.(false);
          InCallManager.setForceSpeakerphoneOn?.(null);
          InCallManager.chooseAudioRoute?.('BLUETOOTH');
        } else {
          // 'auto' — let native MeetingService / KonnIosAudioSession prefer Bluetooth/wired headset
          // when connected and fall back to loudspeaker when no external headset is attached.
          InCallManager.setForceSpeakerphoneOn?.(null);
        }
      }
      console.log(`[AudioOutput] Switched audio output route to: ${mode}`);
    } catch (e) {
      console.warn('[AudioOutput] Failed to switch audio route:', e);
    }
  }

  private _clearAudioRouteRestoreTimers(): void {
    for (const timer of this._audioRouteRestoreTimers) {
      clearTimeout(timer);
    }
    this._audioRouteRestoreTimers = [];
  }

  /**
   * Re-asserts audio focus, communication mode, and the user's configured audio output route
   * (e.g. Loudspeaker) immediately and with short delayed follow-ups so late hangup cleanup
   * from WhatsApp / VoIP / cellular calls cannot leave audio stuck on the earpiece.
   */
  public restoreAudioRouteAfterInterruption(reason: string = 'interruption'): void {
    if (this._intentionalDisconnect) return;
    this._clearAudioRouteRestoreTimers();

    const applyRoute = () => {
      if (this._intentionalDisconnect) return;
      this._reactivateIosAudioSession(this.audioOutputMode);
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const InCallManager = require('react-native-incall-manager')?.default;
        InCallManager?.start?.({ media: 'video' });
        InCallManager?.requestAudioFocus?.();
      } catch (_) {}
      this.setAudioOutput(this.audioOutputMode);
    };

    console.log(`[AudioOutput] Restoring audio route (${this.audioOutputMode}) after ${reason}`);
    applyRoute();

    // Follow-up passes handle asynchronous ConnectionService / Telecom teardown after WhatsApp/GSM hangup
    for (const delayMs of [350, 1200]) {
      const t = setTimeout(() => {
        applyRoute();
      }, delayMs);
      this._audioRouteRestoreTimers.push(t);
    }
  }

  /**
   * Called when an external call or transient audio focus loss begins (e.g. WhatsApp or GSM call).
   */
  public notifyExternalAudioInterruption(reason: string = 'audiofocus_loss'): void {
    if (this._intentionalDisconnect) return;
    console.log(`[AudioInterruption] External audio interruption detected (${reason})`);
    this._wasInterruptedByExternalCall = true;
    this._micNeedsFreshTrackAfterInterruption = true;
  }

  /**
   * Called when an external call ends (AUDIOFOCUS_GAIN or Android AudioManager mode return).
   * Restores the configured audio output route (e.g. Loudspeaker) and refreshes the mic track.
   */
  public async handleExternalAudioInterruptionEnded(reason: string = 'audiofocus_gain'): Promise<void> {
    if (this._intentionalDisconnect) return;
    console.log(`[AudioInterruption] External audio interruption ended (${reason}) — restoring route & mic`);
    this._wasInterruptedByExternalCall = false;
    this._micNeedsFreshTrackAfterInterruption = true;
    this.restoreAudioRouteAfterInterruption(reason);
    await this._refreshActiveMicAfterInterruption();
  }

  public async setVideoQuality(mode: 'auto' | 'hd' | 'sd'): Promise<void> {
    this.videoQualityMode = mode;
    const encoding = this.getVideoEncodingForQuality(mode);

    // 1. Apply constraints to active local camera track if supported
    const track: any = this._lastVideoTrack || this.localVideoProducer?.track;
    if (track && typeof track.applyConstraints === 'function') {
      try {
        const constraints =
          mode === 'hd'
            ? { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }
            : mode === 'sd'
            ? { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 20 } }
            : { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24 } };
        await track.applyConstraints(constraints);
      } catch (e) {
        console.warn('[VideoQuality] track.applyConstraints warning:', e);
      }
    }

    // 2. Dynamically update active RTP sender parameters on localVideoProducer
    const rtpSender: any = (this.localVideoProducer as any)?.rtpSender || (this.localVideoProducer as any)?._rtpSender;
    if (rtpSender && typeof rtpSender.getParameters === 'function' && typeof rtpSender.setParameters === 'function') {
      try {
        const params = rtpSender.getParameters() || {};
        if (Array.isArray(params.encodings) && params.encodings.length > 0) {
          params.encodings[0].maxBitrate = encoding.maxBitrate;
          params.encodings[0].maxFramerate = encoding.maxFramerate;
          if (encoding.scaleResolutionDownBy) {
            params.encodings[0].scaleResolutionDownBy = encoding.scaleResolutionDownBy;
          }
          await rtpSender.setParameters(params);
        }
      } catch (e) {
        console.warn('[VideoQuality] rtpSender.setParameters warning:', e);
      }
    }
    console.log(`[VideoQuality] Switched video quality mode to: ${mode} (maxBitrate=${encoding.maxBitrate})`);
  }

  public switchCamera(localStream?: any) {
    try {
      // Prefer the original stream track over the producer's internal reference.
      // The producer track can become stale after RTC renegotiation, causing crashes.
      const track = localStream
        ? localStream.getVideoTracks()[0]
        : (this._lastVideoTrack || this.localVideoProducer?.track);
      if (track && track.readyState !== 'ended' && typeof (track as any)._switchCamera === 'function') {
        const prevFacing = track.getSettings?.()?.facingMode?.toLowerCase?.();
        (track as any)._switchCamera();
        const postFacing = track.getSettings?.()?.facingMode?.toLowerCase?.();
        if (postFacing === 'environment' && postFacing !== prevFacing) {
          useMeetingStore.getState().setIsFrontCamera(false);
        } else if (postFacing === 'user' && postFacing !== prevFacing) {
          useMeetingStore.getState().setIsFrontCamera(true);
        } else {
          const nextIsFront = !useMeetingStore.getState().isFrontCamera;
          useMeetingStore.getState().setIsFrontCamera(nextIsFront);
        }
      }
    } catch (e) {
      console.warn('switchCamera failed:', e);
    }
  }

  /**
   * Returns the underlying mediasoup send transport, or `null` if not yet
   * created.  Used by {@link useNetworkQuality} to reach the
   * `RTCPeerConnection` for stats polling.
   */
  public getSendTransport(): types.Transport | null {
    return this.sendTransport;
  }

  // ── Priority-Sorted Batched Consumer Queue & Self-Healing ─────────────────

  /**
   * Sort producers so Audio is consumed first, then Screen Share, then Camera.
   */
  public sortProducersByPriority(producers: any[]): any[] {
    const getPriority = (p: any): number => {
      if (p.kind === 'audio' && p.appData?.source !== 'screen-audio') return 0;
      if (p.appData?.source === 'screen-audio') return 1;
      if (p.appData?.source === 'screen') return 2;
      return 3;
    };
    return [...producers].sort((a, b) => getPriority(a) - getPriority(b));
  }

  public enqueueConsume(item: PendingConsumeItem): void {
    if (this._intentionalDisconnect) return;
    // Skip if already consumed or in-flight or queued
    const alreadyConsumed = Array.from(this.consumers.values()).some(
      c => c.producerId === item.producerId && !c.closed
    );
    if (alreadyConsumed || this._inFlightConsumes.has(item.producerId)) {
      return;
    }
    if (this._consumeQueue.some(q => q.producerId === item.producerId)) {
      return;
    }

    this._consumeQueue.push(item);
    // Keep queue sorted by priority (Audio -> Screen -> Camera)
    const getPriority = (q: PendingConsumeItem): number => {
      if (q.kind === 'audio' && q.appData?.source !== 'screen-audio') return 0;
      if (q.appData?.source === 'screen-audio') return 1;
      if (q.appData?.source === 'screen') return 2;
      return 3;
    };
    this._consumeQueue.sort((a, b) => getPriority(a) - getPriority(b));

    if (!this._consumeQueueTimer) {
      this._consumeQueueTimer = setTimeout(() => {
        this._consumeQueueTimer = null;
        void this.processConsumeQueue();
      }, 10);
    }
  }

  private async processConsumeQueue(): Promise<void> {
    if (this._intentionalDisconnect || this._consumeQueue.length === 0) return;

    const batch = this._consumeQueue.splice(0, this.CONSUME_BATCH_SIZE);
    await Promise.all(
      batch.map(async (item) => {
        // In survival modes, skip video camera consumers (and screen share in transcript_only)
        if (this.degradationStage === 'transcript_only' && item.kind === 'video') {
          return;
        }
        if (this.degradationStage === 'audio_only' && item.kind === 'video' && item.appData?.source !== 'screen') {
          return;
        }

        this._inFlightConsumes.add(item.producerId);
        try {
          const ok = await this.consumeRemote(item.producerId, item.peerId, item.kind, item.appData);
          const currentRetries = item.retries ?? item.retryCount ?? 0;
          if (!ok && currentRetries < 3 && !this._intentionalDisconnect) {
            const backoffMs = 500 * Math.pow(2, currentRetries);
            setTimeout(() => {
              this.enqueueConsume({ ...item, retries: currentRetries + 1, retryCount: currentRetries + 1 });
            }, backoffMs);
          }
        } finally {
          this._inFlightConsumes.delete(item.producerId);
        }
      })
    );

    if (this._consumeQueue.length > 0 && !this._consumeQueueTimer && !this._intentionalDisconnect) {
      this._consumeQueueTimer = setTimeout(() => {
        this._consumeQueueTimer = null;
        void this.processConsumeQueue();
      }, 10);
    }
  }

  /**
   * Self-healing active speaker check: if an active speaker has no healthy local
   * audio consumer, fetch producers and consume/resume their audio immediately.
   */
  public async reconcileMissingSpeakerAudio(speakerUserIds: string[]): Promise<void> {
    if (!speakerUserIds || speakerUserIds.length === 0 || this._intentionalDisconnect) return;
    if (!this.device?.loaded || !this.recvTransport) return;

    const remoteSpeakers = speakerUserIds.filter(id => id && id !== this.currentUserId);
    if (remoteSpeakers.length === 0) return;

    const missingSpeakers = remoteSpeakers.filter(speakerId => {
      const hasLiveAudio = Array.from(this.consumers.entries()).some(
        ([cid, c]) =>
          this.consumerPeerIds.get(cid) === speakerId &&
          c.kind === 'audio' &&
          !c.closed &&
          c.track?.readyState === 'live'
      );
      return !hasLiveAudio;
    });

    if (missingSpeakers.length === 0) return;

    const now = Date.now();
    if (now - this._lastSpeakerAudioReconcileAt < 4000) return;
    this._lastSpeakerAudioReconcileAt = now;

    try {
      const prodRes = await this.request('getProducers', 'producersList');
      const producers: any[] = prodRes.producers || [];
      for (const p of producers) {
        if (p.kind === 'audio' && missingSpeakers.includes(p.userId)) {
          this.enqueueConsume({
            producerId: p.producerId,
            peerId: p.userId,
            kind: p.kind,
            appData: p.appData || {},
            retries: 0,
            retryCount: 0
          });
        }
      }
    } catch (err) {
      console.warn('[SpeakerSelfHeal] Failed to reconcile speaker audio:', err);
    }
  }

  /**
   * Selective transport reconciliation on session resume when send/recv transports
   * are still connected — avoids tearing down healthy media streams.
   */
  public async reconcileHealthySessionMedia(serverProducerIds?: string[]): Promise<void> {
    try {
      // 1. Reconcile remote producers
      const prodRes = await this.request('getProducers', 'producersList');
      const producers: any[] = prodRes.producers || [];
      this._remoteProducerSnapshot = producers
        .filter(p => p.userId !== this.currentUserId && p.participantId !== this.participantId)
        .map(p => ({ producerId: p.producerId, userId: p.userId, kind: p.kind, appData: p.appData }));

      const sorted = this.sortProducersByPriority(producers);
      for (const p of sorted) {
        if (p.userId === this.currentUserId || p.participantId === this.participantId) continue;
        if (p.name && p.userId) this.peerNames.set(p.userId, p.name);
        this.enqueueConsume({
          producerId: p.producerId,
          peerId: p.userId,
          kind: p.kind,
          appData: p.appData || {},
          retries: 0,
          retryCount: 0
        });
      }

      // 2. Verify local producers against server's myProducerIds list if provided
      if (Array.isArray(serverProducerIds)) {
        if (this.localAudioProducer && !serverProducerIds.includes(this.localAudioProducer.id)) {
          try { this.localAudioProducer.close(); } catch (_) {}
          this.localAudioProducer = null;
          if (this._desiredMicEnabled && this._lastAudioTrack?.readyState === 'live') {
            await this.enableMic(this._lastAudioTrack, this._desiredMicMuted);
          }
        }
        if (this.localVideoProducer && !serverProducerIds.includes(this.localVideoProducer.id)) {
          try { this.localVideoProducer.close(); } catch (_) {}
          this.localVideoProducer = null;
          if (this._desiredCameraEnabled && !this._cameraSuppressedByNetwork && this._lastVideoTrack?.readyState === 'live') {
            await this.enableCamera(this._lastVideoTrack);
          }
        }
        const screenMissingOnServer =
          (this.screenShareProducer && !serverProducerIds.includes(this.screenShareProducer.id)) ||
          (!this.screenShareProducer && this.localScreenTrack?.readyState === 'live');
        if (screenMissingOnServer && this.localScreenTrack?.readyState === 'live' && this.sendTransport) {
          if (this.screenShareProducer) {
            try { this.screenShareProducer.close(); } catch (_) {}
            this.screenShareProducer = null;
          }
          if (this.screenAudioShareProducer) {
            try { this.screenAudioShareProducer.close(); } catch (_) {}
            this.screenAudioShareProducer = null;
          }
          const screenCodec = this.device?.rtpCapabilities.codecs?.find(
            (c: any) => c.mimeType.toLowerCase() === 'video/vp8'
          ) || this.device?.rtpCapabilities.codecs?.find(
            (c: any) => c.mimeType.toLowerCase() === 'video/h264' && c.parameters?.['profile-level-id'] === '42e01f'
          );
          this.screenShareProducer = await this.sendTransport.produce({
            track: this.localScreenTrack as any,
            codec: screenCodec,
            appData: { source: 'screen' },
            encodings: [{ maxBitrate: 1500000, maxFramerate: 15 }],
            codecOptions: { videoGoogleStartBitrate: 1000 },
            stopTracks: false
          });
          if (this.localScreenAudioTrack?.readyState === 'live') {
            this.screenAudioShareProducer = await this.sendTransport.produce({
              track: this.localScreenAudioTrack as any,
              appData: { source: 'screen-audio' },
              stopTracks: false
            });
          }
        }
      }
      this.syncPostRecoveryState();
    } catch (err) {
      console.warn('[reconcileHealthySessionMedia] Failed, falling back to full rebuild:', err);
      const recoveryId = `${Date.now()}-${++this._recoveryGeneration}`;
      this._activeRecoveryId = recoveryId;
      await this.rebuildMediaSession('reconcile_fallback', recoveryId);
    }
  }

  private async consumeRemote(producerId: string, peerId: string, kind: string, appData: any): Promise<boolean> {
    if (!this.device || !this.recvTransport) return false;

    // Deduplication: Skip if already consuming this producerId
    const existingConsumer = Array.from(this.consumers.values()).find(
      c => c.producerId === producerId && !c.closed
    );
    if (existingConsumer) {
      console.log(`[MediasoupService] Already consuming producerId ${producerId}, skipping duplicate consume`);
      return true;
    }

    try {
      const data = await this.request('consume', 'consumed', {
        producerId,
        transportId: this.recvTransport.id,
        rtpCapabilities: this.device.rtpCapabilities
      });

      const consumer = await this.recvTransport.consume({
        id: data.id,
        producerId: data.producerId,
        kind: data.kind,
        rtpParameters: data.rtpParameters
      });

      const isScreen = appData?.source === 'screen';
      // Stamp the transport generation so health checks can detect stale consumers
      (consumer as any)._transportGeneration = this._recvTransportGeneration;
      (consumer as any).appData = { ...(appData || {}), peerId };
      this.consumers.set(consumer.id, consumer);
      this.consumerPeerIds.set(consumer.id, peerId);
      if (isScreen) this.screenConsumerIds.add(consumer.id);

      // Register with NetworkAdaptationController for downlink tiering
      this.adaptationController.registerConsumer({
        consumerId: consumer.id,
        producerId: data.producerId,
        participantId: peerId,
        kind: data.kind,
        source: isScreen ? 'screen' : appData?.source === 'screen-audio' ? 'screen-audio' : data.kind === 'audio' ? 'audio' : 'camera',
        isViewportVisible: true,
        isActiveSpeaker: false,
        isPinned: isScreen,
        isRecentSpeaker: false,
        userPaused: false
      });

      const targetMap = isScreen ? this.remoteScreenStreams : this.remoteStreams;
      
      const oldStream = targetMap.get(peerId);
      const existingTracks = oldStream ? oldStream.getTracks() : [];
      // Always create a NEW MediaStream instance in React Native! 
      // Using .addTrack() on an existing stream fails to trigger UI re-renders on RTCView.
      const newTracks = [...existingTracks, consumer.track];
      
      const newStream = new MediaStream(newTracks as any);
      targetMap.set(peerId, newStream);
      
      // Resume the consumer natively (Mobile requires explicit resume)
      consumer.resume();
      
      await this._resumeConsumerOnServer(consumer.id);
      
      this.notifyStreamUpdate();
      return true;
    } catch (err) {
      console.error('Failed to consume', err);
      return false;
    }
  }

  /**
   * Sends a server-side consumer resume request and waits for 'resumed' ack
   * with short backoff retries so transient WS/RPC drops don't leave audio permanently paused.
   */
  private async _resumeConsumerOnServer(consumerId: string, maxAttempts = 3): Promise<boolean> {
    const delays = [400, 1000];
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        return false;
      }
      try {
        await this.request('resume', 'resumed', { consumerId });
        return true;
      } catch (err) {
        console.warn(`[MediasoupService] Failed to resume consumer ${consumerId} (attempt ${attempt}/${maxAttempts}):`, err);
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, delays[attempt - 1] ?? 1000));
        }
      }
    }
    return false;
  }

  public disconnect() {
    if (MediasoupService.activeInstance === this) {
      MediasoupService.activeInstance = null;
    }
    this._intentionalDisconnect = true;
    this._clearAudioRouteRestoreTimers();
    if (this._iceDisconnectedTimers.send) {
      clearTimeout(this._iceDisconnectedTimers.send);
      this._iceDisconnectedTimers.send = undefined;
    }
    if (this._iceDisconnectedTimers.recv) {
      clearTimeout(this._iceDisconnectedTimers.recv);
      this._iceDisconnectedTimers.recv = undefined;
    }
    if (this.pingInterval) clearInterval(this.pingInterval);
    this._stopNetworkMonitor();
    this._stopClientStatsTelemetry();
    if (this._consumeQueueTimer) {
      clearTimeout(this._consumeQueueTimer);
      this._consumeQueueTimer = null;
    }
    this._consumeQueue = [];
    this._inFlightConsumes.clear();
    if (this._turnRefreshTimer) {
      clearTimeout(this._turnRefreshTimer);
      this._turnRefreshTimer = null;
    }
    this._inFlightTurnRefresh = null;
    // Stop local screen share if active
    this.disableScreenShare();
    if (this.sendTransport) this.sendTransport.close();
    if (this.recvTransport) this.recvTransport.close();
    if (this.ws) this.ws.close();
    this.remoteStreams.clear();
    this.remoteScreenStreams.clear();
    this.screenConsumerIds.clear();
    this.consumerPeerIds.clear();
    this.peerNames.clear();
    this.consumers.clear();
    this.adaptationController.reset();
    this.notifyStreamUpdate();
  }

  /**
   * Driven by the native Android KonnMeetingServiceModule main-looper heartbeat (every 8s)
   * while a meeting is active. Keeps WebSocket ping/pong, TURN credential refresh, and
   * transport watchdog alive even when React Native JS timers are throttled in the background
   * (e.g. after 10+ minutes of sharing a PDF in another app).
   */
  public handleNativeHeartbeat(nowMs: number = Date.now()): void {
    if (this._intentionalDisconnect) return;
    const now = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
    this._lastPingWallClockTime = now;

    if (this.isTurnCredentialExpired(now) || this.isTurnCredentialExpiringSoon(now)) {
      void this.refreshTurnCredentials().catch(() => false);
    }

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      if (this.lastPingAt > 0 && this._lastPongTime > 0 && (now - this._lastPongTime > 45000)) {
        console.warn(`[WS] NativeHeartbeat Watchdog: No pong in ${now - this._lastPongTime}ms. Forcing reconnect.`);
        try { this.ws.close(); } catch (_) {}
        return;
      }
      if (now - this.lastPingAt >= 7500) {
        this.lastPingAt = now;
        try {
          this.ws.send(JSON.stringify({ type: 'ping', timestamp: now }));
        } catch (_) {}
      }
    } else if (!this._isReconnecting && this._lastMeetingToken && this.device?.loaded) {
      console.warn('[WS] NativeHeartbeat detected closed WebSocket during active meeting — reconnecting');
      this.preserveMediaState();
      this._forceReconnect();
    }
  }

  /**
   * Check whether the WebSocket connection is alive.
   * Returns true if the WS is open and has received a pong within the last 45s.
   */
  public isAlive(): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    // If we haven't heard a pong in 45s, consider it dead
    return (Date.now() - this._lastPongTime) < 45000;
  }

  /**
   * Selective media recovery for receive transport and audio consumers.
   * Repairs ONLY the broken components without rebuilding healthy connections.
   * Includes recovery generation verification to ensure stale callbacks do not mutate state.
   */
  public async restoreReceiveMedia(providedRecoveryId?: string): Promise<boolean> {
    if (this._intentionalDisconnect) return false;

    // Idempotency guard — only one restoration at a time
    if (this._isRestoringReceiveMedia) {
      console.log('[MediaRecovery] Already restoring receive media, skipping concurrent call');
      return false;
    }
    this._isRestoringReceiveMedia = true;

    const recoveryId = providedRecoveryId || `${Date.now()}-${++this._recoveryGeneration}`;
    this._activeRecoveryId = recoveryId;
    console.log(`[MediaRecovery] Starting restoreReceiveMedia (recoveryId: ${recoveryId})...`);

    // NOTE: Do NOT set 'recovering_media' banner here immediately.
    // We first verify whether recovery is actually needed.

    try {
      if (this._activeRecoveryId !== recoveryId) { this._isRestoringReceiveMedia = false; return false; }

      // 1. Check if recv transport is missing or unhealthy
      const recvState = this._getRecvTransportState();
      const recvClass = this._classifyTransportState(recvState);

      if (!this.recvTransport || recvClass === 'unhealthy') {
        // Banner is now justified — genuine transport recovery needed
        this._setConnectionState('recovering_media');
        console.log(`[MediaRecovery] Recv transport is ${recvState}, creating new receive transport...`);

        // Invalidate old transport generation — stale consumers from here will fail health checks
        // Close stale consumers belonging to broken transport
        this.consumers.forEach(c => { try { c.close(); } catch (_) {} });
        this.consumers.clear();
        this.remoteStreams.clear();
        this.remoteScreenStreams.clear();
        this.screenConsumerIds.clear();
        this.consumerPeerIds.clear();

        if (this.recvTransport) {
          try { this.recvTransport.close(); } catch (_) {}
          this.recvTransport = null;
        }

        const recvRes = await this.request('createWebRtcTransport', 'transportCreated', {
          direction: 'recv'
        });
        if (this._activeRecoveryId !== recoveryId) { this._isRestoringReceiveMedia = false; return false; }

        this.extractAndScheduleTurnRefresh(recvRes);

        // Bump transport generation — old consumer health checks will now fail correctly
        this._recvTransportGeneration++;

        this.recvTransport = this.device!.createRecvTransport(recvRes.transportParams);
        this._ensureMobilePeerConnectionConfigCompat(this.recvTransport, recvRes.transportParams?.iceServers);
        this.recvTransport.on('connect', async ({ dtlsParameters }, callback, errback) => {
          try {
            await this.request('connectWebRtcTransport', 'transportConnected', {
              transportId: this.recvTransport!.id,
              dtlsParameters
            });
            callback();
          } catch (e) {
            errback(e as Error);
          }
        });

        // Re-attach Recv Transport ICE connection state listener so subsequent drops are detected
        this.recvTransport.on('connectionstatechange', (state: string) => {
          console.log(`[Transport] Restored recv transport ICE state: ${state}`);
          this._handleTransportIceStateChange('recv', state);
        });
      } else {
        // Transport is present and transitional/connected — show banner only for actual consumer repair
        const health = this._getMeetingHealth();
        if (!health.audioConsumersHealthy && health.expectedAudioProducerCount > 0) {
          this._setConnectionState('recovering_media');
        }
      }

      if (this._activeRecoveryId !== recoveryId) { this._isRestoringReceiveMedia = false; return false; }

      // 2. Fetch authoritative snapshot of current active producers on server
      console.log('[MediaRecovery] Fetching producer snapshot from server...');
      const prodRes = await this.request('getProducers', 'producersList');
      if (this._activeRecoveryId !== recoveryId) { this._isRestoringReceiveMedia = false; return false; }

      const producers: any[] = prodRes.producers || [];
      console.log(`[MediaRecovery] Server returned ${producers.length} active producers`);

      // Update authoritative snapshot
      this._remoteProducerSnapshot = producers
        .filter(p => p.userId !== this.currentUserId && p.participantId !== this.participantId)
        .map(p => ({ producerId: p.producerId, userId: p.userId, kind: p.kind, appData: p.appData }));

      // 3. Recreate missing consumers (consumeRemote handles deduplication)
      for (const p of producers) {
        if (this._activeRecoveryId !== recoveryId) { this._isRestoringReceiveMedia = false; return false; }
        if (p.userId === this.currentUserId || p.participantId === this.participantId) continue;
        await this.consumeRemote(p.producerId, p.userId, p.kind, p.appData);
      }

      // 4. Resume all remote audio consumers (with ack & retry)
      for (const consumer of Array.from(this.consumers.values())) {
        if (consumer.kind === 'audio') {
          try {
            consumer.resume();
            await this._resumeConsumerOnServer(consumer.id);
          } catch (err) {
            console.warn(`[MediaRecovery] Error resuming consumer ${consumer.id}:`, err);
          }
        }
      }

      this.notifyStreamUpdate();

      if (this._activeRecoveryId !== recoveryId) { this._isRestoringReceiveMedia = false; return false; }

      // 5. Final health verification before marking recovered
      const finalHealth = this._getMeetingHealth();
      console.log(`[MediaRecovery] Final health check:`, JSON.stringify(finalHealth));

      console.log('[MediaRecovery] Receive media restoration completed successfully!');
      this._setConnectionState('reconnected');
      this.syncPostRecoveryState();
      if (this.onMediaRestored) this.onMediaRestored();

      setTimeout(() => {
        if (this._activeRecoveryId === recoveryId && this._connectionState === 'reconnected') {
          this._setConnectionState('connected');
        }
      }, 2000);

      this._isRestoringReceiveMedia = false;
      return true;
    } catch (err) {
      console.error(`[MediaRecovery] Error during restoreReceiveMedia (recoveryId: ${recoveryId}):`, err);
      if (this._activeRecoveryId === recoveryId) {
        this._setConnectionState('failed');
      }
      this._isRestoringReceiveMedia = false;
      return false;
    }
  }


  /**
   * Component-based health check on foreground return.
   * Independently checks each connection component and recovers only what's broken.
   * Runs an automatic 3-step retry sequence before setting state to failed.
   */
  public async handleAppForeground() {
    if (this._intentionalDisconnect) return;

    if (this._isRequestingDisplayMedia || Date.now() < this._displayMediaGraceUntil) {
      console.log(
        `[ScreenShare-Diag] Suppressing handleAppForeground during MediaProjection permission dialog ` +
        `(isRequesting=${this._isRequestingDisplayMedia}, graceRemainingMs=${Math.max(0, this._displayMediaGraceUntil - Date.now())})`
      );
      return;
    }

    // Cancel any stale deferred check that might have been queued previously
    this._cancelDeferredForegroundHealthCheck();

    // ── PiP path ────────────────────────────────────────────────────────────
    if (this._wasInPiP) {
      // If the PiP transition window is still settling, defer by a small amount
      // but do NOT stack multiple timers.
      if (this.isPipTransitionActive()) {
        const deferMs = this._pipTransitionUntil - Date.now() + 100;
        console.log(`[AppState] PiP transition active — deferring PiP-return health check by ${deferMs}ms`);
        this._foregroundHealthTimer = setTimeout(() => {
          this._foregroundHealthTimer = null;
          void this.handleAppForeground();
        }, deferMs);
        return;
      }

      // PiP is settled — perform lightweight check, never force-reconnect blindly
      console.log('[AppState] Returning from PiP — running PiP-return health check');
      void this._handlePipReturn();
      return;
    }

    // ── Real background return path ─────────────────────────────────────────
    // Clear deferred PiP reconnect flag if set — the background path handles all recovery.
    this._needsReconnectOnForeground = false;
    this._micNeedsFreshTrackAfterInterruption = true;
    this.restoreAudioRouteAfterInterruption('foreground_return');
    const recoveryId = `${Date.now()}-${++this._recoveryGeneration}`;
    this._activeRecoveryId = recoveryId;

    console.log(
      `[FOREGROUND_RECOVERY_DECISION] source=real_background_return recoveryId=${recoveryId} ` +
      `ws=${this.ws?.readyState} heartbeatAge=${Date.now() - this._lastPongTime} ` +
      `sendTransport=${this._getSendTransportState()} recvTransport=${this._getRecvTransportState()} ` +
      `activeRecoveryId=${this._activeRecoveryId}`
    );

    // 1. Probe WebSocket health — send ping and wait for response
    const wsOpen = this.ws?.readyState === WebSocket.OPEN;
    if (!wsOpen) {
      if (!this._isReconnecting) {
        console.log(`[FOREGROUND_RECOVERY_DECISION] decision=full_recovery reason=websocket_closed`);
        this.preserveMediaState();
        this._forceReconnect();
      }
      return;
    }

    // Send ping and wait 3s for pong proof-of-life (timers may have paused in background)
    const preProbeTime = this._lastPongTime;
    try {
      this.ws!.send(JSON.stringify({ type: 'ping', timestamp: Date.now() }));
    } catch (e) {
      console.warn('[AppState] Failed to send ping on foreground, triggering full reconnect');
      this.preserveMediaState();
      this._forceReconnect();
      return;
    }
    await new Promise(r => setTimeout(r, 3000));
    if (this._activeRecoveryId !== recoveryId) return;

    if (this._lastPongTime <= preProbeTime) {
      // No pong received in 3s — signal is dead
      console.warn('[AppState] No pong received after 3s probe, triggering full reconnect');
      console.log(`[FOREGROUND_RECOVERY_DECISION] decision=full_recovery reason=no_pong_after_probe`);
      this.preserveMediaState();
      this._forceReconnect();
      return;
    }

    // 1b. If TURN credentials expired or entered refresh window while backgrounded, refresh before ICE checks
    if (this.isTurnCredentialExpired() || this.isTurnCredentialExpiringSoon()) {
      await this.refreshTurnCredentials().catch(() => false);
      if (this._activeRecoveryId !== recoveryId) return;
    }

    // 2. Check Send Transport — but only if we have media to send
    const sendState = this._getSendTransportState();
    const sendClass = this._classifyTransportState(sendState);
    const hasMediaToSend = this._desiredMicEnabled || this._desiredCameraEnabled ||
      (this.localScreenTrack && this.localScreenTrack.readyState === 'live');

    if (hasMediaToSend && sendClass === 'unhealthy') {
      // Try ICE restart first
      console.warn(`[AppState] Send transport unhealthy (${sendState}), attempting ICE restart...`);
      try {
        const iceRes = await this.request('restart_ice', 'ice_restarted', {
          transportId: this.sendTransport!.id
        });
        if (Array.isArray(iceRes?.iceServers) && iceRes.iceServers.length > 0) {
          this.extractAndScheduleTurnRefresh(iceRes);
          await this.updateTransportsIceServers(iceRes.iceServers);
        }
        await this.sendTransport!.restartIce({ iceParameters: iceRes.iceParameters });
        console.log('[AppState] ICE restart succeeded for send transport');
        await new Promise(r => setTimeout(r, 2000));
        if (this._activeRecoveryId !== recoveryId) return;
        const sendState2 = this._getSendTransportState();
        if (this._classifyTransportState(sendState2) !== 'healthy') {
          // ICE restart failed — acknowledged server reset + full rebuild
          console.warn(`[AppState] Send transport still unhealthy after ICE restart, rebuilding...`);
          const rebuildRecoveryId = `${Date.now()}-${++this._recoveryGeneration}`;
          this._activeRecoveryId = rebuildRecoveryId;
          await this.rebuildMediaSession('foreground_send_failed', rebuildRecoveryId);
          return;
        }
      } catch (iceErr) {
        console.warn('[AppState] ICE restart failed, triggering full reconnect:', iceErr);
        this.preserveMediaState();
        this._forceReconnect();
        return;
      }
    } else if (hasMediaToSend && sendClass === 'transitional') {
      // Brief grace: wait up to 2s for it to settle before deciding
      console.log(`[AppState] Send transport transitional (${sendState}) — waiting 2s for ICE to settle`);
      await new Promise(r => setTimeout(r, 2000));
      if (this._activeRecoveryId !== recoveryId) return;
      const sendState2 = this._getSendTransportState();
      if (this._classifyTransportState(sendState2) !== 'healthy') {
        console.warn(`[AppState] Send transport still not connected (${sendState2}), full reconnect`);
        this.preserveMediaState();
        this._forceReconnect();
        return;
      }
    }
    // If !hasMediaToSend and transport is new/null, that's expected — don't fail

    // 3. Check Recv Transport and audio consumer health using authoritative snapshot
    const recvState = this._getRecvTransportState();
    const recvClass = this._classifyTransportState(recvState);
    const health = this._getMeetingHealth();

    console.log(
      `[AppState] recv=${recvState} expectedAudio=${health.expectedAudioProducerCount} ` +
      `audioConsumers=${health.audioConsumerCount} audioHealthy=${health.audioConsumersHealthy}`
    );

    const needsMediaRecovery =
      recvClass === 'unhealthy' ||
      (!health.audioConsumersHealthy && health.expectedAudioProducerCount > 0);

    if (needsMediaRecovery) {
      console.log('[AppState] Recv transport or audio consumers unhealthy — starting 3-step media recovery');
      console.log(`[FOREGROUND_RECOVERY_DECISION] decision=receive_media_only reason=remote_audio_unhealthy`);

      const attempts = [0, 5000, 10000];
      let restored = false;

      for (let i = 0; i < attempts.length; i++) {
        if (this._activeRecoveryId !== recoveryId) return;
        if (attempts[i] > 0) {
          console.log(`[AppState] Waiting ${attempts[i] / 1000}s before media recovery attempt ${i + 1}...`);
          await new Promise(r => setTimeout(r, attempts[i]));
        }
        if (this._activeRecoveryId !== recoveryId) return;
        console.log(`[AppState] Media recovery attempt ${i + 1}/3...`);
        restored = await this.restoreReceiveMedia(recoveryId);
        if (restored) break;
      }

      if (!restored && this._activeRecoveryId === recoveryId) {
        console.error('[AppState] All 3 media recovery attempts failed');
        this._setConnectionState('failed');
      }
    } else {
      console.log(`[FOREGROUND_RECOVERY_DECISION] decision=no_action`);
      // Refresh active mic track if unmuted so pre-call silenced AudioRecord is replaced
      await this._refreshActiveMicAfterInterruption();
      // Everything healthy — ensure banner is cleared and remote peers exit 'Reconnecting...'
      if (this._connectionState !== 'connected') {
        await this._completeRecoveryIfHealthy(recoveryId, 'real_background_healthy');
      } else {
        this.syncPostRecoveryState();
      }
    }
  }

  /**
   * If the user's microphone was actively unmuted across a background/PiP/cellular call
   * interruption, re-acquire a fresh audio track from getUserMedia and replace it on the
   * active producer so Android's preempted AudioRecord does not stay silent.
   */
  public async _refreshActiveMicAfterInterruption(): Promise<void> {
    if (!this._desiredMicEnabled || this._desiredMicMuted || this._isRebuildingMedia) return;
    if (this._audioAutoRecoveryAttempts >= this.MAX_AUDIO_AUTO_RECOVERY_ATTEMPTS) return;
    if (Date.now() < this._audioAutoRecoveryCooldownUntil) return;
    if (!this.sendTransport || this._classifyTransportState(this._getSendTransportState()) === 'unhealthy') return;

    try {
      const stream = await (mediaDevices as any).getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      const freshTrack = stream?.getAudioTracks?.()?.[0] || null;
      if (freshTrack) {
        const previousTrack = this._lastAudioTrack;
        if (previousTrack && previousTrack !== freshTrack) {
          try { previousTrack.stop(); } catch (_) {}
        }
        this._lastAudioTrack = freshTrack;
        this._micNeedsFreshTrackAfterInterruption = false;
        await this.enableMic(freshTrack, false);
        const replacementStream = new MediaStream();
        replacementStream.addTrack(freshTrack as any);
        if (this.onMediaRestored) this.onMediaRestored(replacementStream);
      }
    } catch (e) {
      console.warn('[MicRecovery] _refreshActiveMicAfterInterruption warning:', e);
    }
  }

  /**
   * Lightweight health check performed on PiP return.
   * Uses a bounded stabilisation sequence before deciding to repair.
   * Never calls _forceReconnect() unless signalling is genuinely unhealthy.
   */
  private async _handlePipReturn(): Promise<void> {
    console.log(
      `[PiP Return] Entering PiP-return check — ` +
      `_isReconnecting=${this._isReconnecting} connectionState=${this._connectionState} ` +
      `_needsReconnectOnForeground=${this._needsReconnectOnForeground} ` +
      `ws=${this.ws?.readyState}`
    );

    // Returning from PiP (e.g. after an incoming phone call) may have preempted AudioRecord
    this._micNeedsFreshTrackAfterInterruption = true;
    this.restoreAudioRouteAfterInterruption('pip_return');

    // ── GUARD 1: An existing reconnect is already in progress ──────────────
    if (this._isReconnecting) {
      console.log('[PiP Return] Reconnect already in progress — not interfering.');
      this._wasInPiP = false;
      this._needsReconnectOnForeground = false; // Already handled
      return;
    }

    // ── GUARD 2: Service state already reports healthy ─────────────────────
    if (
      this._connectionState === 'connected' ||
      this._connectionState === 'reconnected'
    ) {
      const sendClass = this._classifyTransportState(this._getSendTransportState());
      const recvClass = this._classifyTransportState(this._getRecvTransportState());
      if (this.ws?.readyState === WebSocket.OPEN && sendClass !== 'unhealthy' && recvClass !== 'unhealthy') {
        console.log(`[FOREGROUND_RECOVERY_DECISION] source=pip_return decision=no_action (service_state=${this._connectionState})`);
        this._wasInPiP = false;
        this._needsReconnectOnForeground = false;
        await this._refreshActiveMicAfterInterruption();
        this.syncPostRecoveryState();
        return;
      }
    }

    // ── GUARD 3: Already in a media-recovery cycle ─────────────────────────
    if (this._isRestoringReceiveMedia) {
      console.log('[PiP Return] Media restoration already running — not interfering.');
      this._wasInPiP = false;
      return;
    }

    // ── PRIMARY PATH: WS dropped during PiP, reconnect was deferred ────────
    // This is the most common PiP-return scenario: the OS killed the WebSocket
    // while the app was in PiP. We deferred reconnection to preserve retry budget.
    // Now the user is back in the foreground with full network access.
    if (this._needsReconnectOnForeground) {
      console.log(`[FOREGROUND_RECOVERY_DECISION] source=pip_return decision=deferred_reconnect`);
      this._needsReconnectOnForeground = false;
      this._wasInPiP = false;

      // Small settle delay for Android lifecycle events
      await new Promise(r => setTimeout(r, 500));

      // Re-check: maybe another path already started reconnecting
      const currentState = this._connectionState as ConnectionState;
      if (this._isReconnecting || currentState === 'connected' || currentState === 'reconnected') {
        console.log(`[PiP Return] State changed during settle — ${this._connectionState}, no action needed`);
        return;
      }

      // Start fresh reconnect with full retry budget
      this._forceReconnect();
      return;
    }

    // ── FALLBACK: No deferred flag, but state is not connected ──────────────
    // This can happen if the WS dropped before notifyPipEntered() ran (race),
    // or if transport ICE changed state for a non-WS reason.
    // Wait briefly and re-check — the state may self-resolve.
    console.log(`[PiP Return] No deferred reconnect flag, but state=${this._connectionState}. Waiting 1s for self-resolution.`);
    this._wasInPiP = false;

    await new Promise(r => setTimeout(r, 1000));

    // If state recovered on its own (ICE restart, etc.), sync state and return
    const postWaitState = this._connectionState as ConnectionState;
    if (postWaitState === 'connected' || postWaitState === 'reconnected') {
      console.log(`[PiP Return] State self-resolved to ${this._connectionState}`);
      this.syncPostRecoveryState();
      return;
    }

    // WS is dead and we somehow missed setting the flag — do a fresh reconnect
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      console.log(`[FOREGROUND_RECOVERY_DECISION] source=pip_return_fallback decision=full_recovery`);
      this.preserveMediaState();
      this._forceReconnect();
      return;
    }

    // Check if sendTransport is unhealthy when WS is open (e.g. after a phone call in PiP)
    const sendClass = this._classifyTransportState(this._getSendTransportState());
    const recvClass = this._classifyTransportState(this._getRecvTransportState());
    if (sendClass === 'unhealthy') {
      console.log(`[FOREGROUND_RECOVERY_DECISION] source=pip_return_fallback decision=rebuild_media_session`);
      const recoveryId = `${Date.now()}-${++this._recoveryGeneration}`;
      this._activeRecoveryId = recoveryId;
      await this.rebuildMediaSession('pip_return_send_unhealthy', recoveryId);
      this._setConnectionState('connected');
      return;
    }

    // If WS is still open and both transports are healthy/transitional, clear state
    if (
      this._connectionState === 'temporarily_disconnected' &&
      this.ws?.readyState === WebSocket.OPEN &&
      recvClass !== 'unhealthy'
    ) {
      console.log('[PiP Return] WS open and transports healthy — clearing state, no reconnect');
      this._setConnectionState('connected');
      this.syncPostRecoveryState();
      return;
    }

    // WS open, recv transport or consumers need targeted media recovery
    console.log(`[FOREGROUND_RECOVERY_DECISION] source=pip_return_fallback decision=receive_media_only`);
    const recoveryId = `${Date.now()}-${++this._recoveryGeneration}`;
    this._activeRecoveryId = recoveryId;
    await this.restoreReceiveMedia(recoveryId);
  }




  // ── TURN Credential Refresh & Mobile WebRTC Compatibility ─────────────────

  public isTurnCredentialExpired(nowMs: number = Date.now()): boolean {
    if (!this.turnCredentialsMeta) return false;
    return Math.floor(nowMs / 1000) >= this.turnCredentialsMeta.expiresAt;
  }

  public isTurnCredentialExpiringSoon(nowMs: number = Date.now()): boolean {
    if (!this.turnCredentialsMeta) return false;
    const nowSec = Math.floor(nowMs / 1000);
    return nowSec >= this.turnCredentialsMeta.refreshAt || nowSec >= this.turnCredentialsMeta.expiresAt;
  }

  /**
   * Normalizes RTCIceServer entries for react-native-webrtc (lowercase string[] urls).
   */
  public normalizeIceServersForMobile(iceServers: any[]): any[] {
    if (!Array.isArray(iceServers)) return [];
    const normalized: any[] = [];
    for (const server of iceServers) {
      if (!server || typeof server !== 'object') continue;
      const rawUrls = server.urls || server.url;
      if (!rawUrls) continue;
      const urlList = (Array.isArray(rawUrls) ? rawUrls : [rawUrls])
        .filter((u: any) => typeof u === 'string' && u.trim().length > 0)
        .map((u: string) => u.trim().toLowerCase());
      if (urlList.length === 0) continue;
      const entry: Record<string, any> = { urls: urlList };
      if (typeof server.username === 'string') entry.username = server.username;
      if (typeof server.credential === 'string') entry.credential = server.credential;
      normalized.push(entry);
    }
    return normalized;
  }

  /**
   * Ensures react-native-webrtc's RTCPeerConnection instance has getConfiguration()
   * so mediasoup-client's ReactNative106 handler can execute transport.updateIceServers()
   * without throwing TypeError: this._pc.getConfiguration is not a function.
   */
  private _ensureMobilePeerConnectionConfigCompat(transport: any, initialIceServers?: any[]) {
    if (!transport) return;
    const pc = transport?.handler?._pc || transport?._handler?._pc;
    if (!pc) return;

    const normalizedInitial = this.normalizeIceServersForMobile(initialIceServers || this.currentIceServers);
    pc._cachedConfiguration = {
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
      iceTransportPolicy: 'all',
      iceServers: normalizedInitial,
    };

    if (typeof pc.getConfiguration !== 'function') {
      pc.getConfiguration = () => ({
        ...pc._cachedConfiguration,
        iceServers: [...(pc._cachedConfiguration?.iceServers || [])],
      });
    }

    if (!pc._setConfigWrapped && typeof pc.setConfiguration === 'function') {
      const origSetConfig = pc.setConfiguration.bind(pc);
      pc.setConfiguration = (config: any) => {
        const sanitizedIceServers = this.normalizeIceServersForMobile(config?.iceServers || []);
        const nextConfig = {
          bundlePolicy: 'max-bundle',
          rtcpMuxPolicy: 'require',
          iceTransportPolicy: 'all',
          ...(config || {}),
          iceServers: sanitizedIceServers,
        };
        pc._cachedConfiguration = nextConfig;
        return origSetConfig(nextConfig);
      };
      pc._setConfigWrapped = true;
    }
  }

  public extractAndScheduleTurnRefresh(payload: any) {
    if (!payload) return;
    const rawIceServers = payload.iceServers || payload.transportParams?.iceServers;
    if (Array.isArray(rawIceServers) && rawIceServers.length > 0) {
      this.currentIceServers = this.normalizeIceServersForMobile(rawIceServers);
    }

    const rawMeta =
      payload.turnCredentials ||
      payload.transportParams?.turnCredentials ||
      (typeof payload.expiresAt === 'number' && typeof payload.ttlSeconds === 'number' ? payload : null);

    if (rawMeta && typeof rawMeta.expiresAt === 'number') {
      const ttlSeconds = typeof rawMeta.ttlSeconds === 'number' ? rawMeta.ttlSeconds : 86400;
      const issuedAt = typeof rawMeta.issuedAt === 'number' ? rawMeta.issuedAt : rawMeta.expiresAt - ttlSeconds;
      const safetyMargin = Math.min(3600, Math.max(15, Math.floor(ttlSeconds * 0.2)));
      const refreshAfterSeconds =
        typeof rawMeta.refreshAfterSeconds === 'number'
          ? rawMeta.refreshAfterSeconds
          : Math.max(15, ttlSeconds - safetyMargin);
      const refreshAt =
        typeof rawMeta.refreshAt === 'number'
          ? rawMeta.refreshAt
          : issuedAt + refreshAfterSeconds;

      this.turnCredentialsMeta = {
        ttlSeconds,
        issuedAt,
        expiresAt: rawMeta.expiresAt,
        refreshAfterSeconds,
        refreshAt,
      };
      this._scheduleTurnCredentialRefresh();
      return;
    }

    const firstUser = rawIceServers?.[0]?.username;
    if (typeof firstUser === 'string' && firstUser.includes(':')) {
      const parsedExp = Number(firstUser.split(':')[0]);
      if (Number.isFinite(parsedExp) && parsedExp > 0) {
        const issuedAt = Math.floor(Date.now() / 1000);
        const ttlSeconds = Math.max(60, parsedExp - issuedAt);
        const safetyMargin = Math.min(3600, Math.max(15, Math.floor(ttlSeconds * 0.2)));
        const refreshAfterSeconds = Math.max(15, ttlSeconds - safetyMargin);
        this.turnCredentialsMeta = {
          ttlSeconds,
          issuedAt,
          expiresAt: parsedExp,
          refreshAfterSeconds,
          refreshAt: issuedAt + refreshAfterSeconds,
        };
        this._scheduleTurnCredentialRefresh();
      }
    }
  }

  private _scheduleTurnCredentialRefresh(overrideDelayMs?: number) {
    if (this._turnRefreshTimer) {
      clearTimeout(this._turnRefreshTimer);
      this._turnRefreshTimer = null;
    }
    if (this._intentionalDisconnect || !this.turnCredentialsMeta) return;

    const targetDelayMs =
      overrideDelayMs !== undefined
        ? overrideDelayMs
        : Math.max(1000, this.turnCredentialsMeta.refreshAt * 1000 - Date.now());
    const boundedDelayMs = Math.min(targetDelayMs, 2147483647);

    this._turnRefreshTimer = setTimeout(() => {
      this._turnRefreshTimer = null;
      if (this._intentionalDisconnect) return;
      void this.refreshTurnCredentials();
    }, boundedDelayMs);
  }

  public async updateTransportsIceServers(iceServers: any[]): Promise<void> {
    const normalized = this.normalizeIceServersForMobile(iceServers);
    if (normalized.length === 0) return;
    this.currentIceServers = normalized;

    const transports = [this.sendTransport, this.recvTransport].filter(
      (t): t is types.Transport => !!t && !(t as any).closed
    );

    for (const transport of transports) {
      this._ensureMobilePeerConnectionConfigCompat(transport, normalized);
      try {
        if (typeof (transport as any).updateIceServers === 'function') {
          await (transport as any).updateIceServers({ iceServers: normalized });
          continue;
        }
      } catch (err) {
        // Fallback directly to RTCPeerConnection.setConfiguration on React Native
      }
      const pc = (transport as any).handler?._pc || (transport as any)._handler?._pc;
      if (pc && typeof pc.setConfiguration === 'function') {
        pc.setConfiguration({
          bundlePolicy: 'max-bundle',
          rtcpMuxPolicy: 'require',
          iceTransportPolicy: 'all',
          iceServers: normalized,
        });
      }
    }
  }

  public async refreshTurnCredentials(): Promise<boolean> {
    if (this._intentionalDisconnect) return false;
    if (this._inFlightTurnRefresh) return this._inFlightTurnRefresh;

    this._inFlightTurnRefresh = (async () => {
      try {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
          this._turnRefreshRetryAttempts++;
          if (this._turnRefreshRetryAttempts <= this._maxTurnRefreshRetries && !this._intentionalDisconnect) {
            const retryMs = Math.min(5000 * Math.pow(2, this._turnRefreshRetryAttempts - 1), 60000);
            this._scheduleTurnCredentialRefresh(retryMs);
          }
          return false;
        }

        const res = await this.request('refresh_turn_credentials', 'turn_credentials_refreshed');
        if (!res || !Array.isArray(res.iceServers) || res.iceServers.length === 0) {
          throw new Error('Invalid turn_credentials_refreshed payload');
        }

        this._turnRefreshRetryAttempts = 0;
        this.extractAndScheduleTurnRefresh(res);
        await this.updateTransportsIceServers(res.iceServers);
        console.log(`[TURN] Credentials refreshed successfully (ttl=${this.turnCredentialsMeta?.ttlSeconds}s, expiresAt=${this.turnCredentialsMeta?.expiresAt})`);
        return true;
      } catch (err: any) {
        console.warn('[TURN] Credential refresh failed:', err?.message || 'Unknown error');
        this._turnRefreshRetryAttempts++;
        if (this._turnRefreshRetryAttempts <= this._maxTurnRefreshRetries && !this._intentionalDisconnect) {
          const retryMs = typeof err?.retryAfterMs === 'number' && err.retryAfterMs > 0
            ? err.retryAfterMs
            : Math.min(5000 * Math.pow(2, this._turnRefreshRetryAttempts - 1), 60000);
          this._scheduleTurnCredentialRefresh(retryMs);
        }
        return false;
      } finally {
        this._inFlightTurnRefresh = null;
      }
    })();

    return this._inFlightTurnRefresh;
  }

  /** Get the ICE connection state of the send transport, or 'closed' if null */
  private _getSendTransportState(): string {
    if (!this.sendTransport) return 'closed';
    try {
      return (this.sendTransport as any).connectionState || 'unknown';
    } catch { return 'unknown'; }
  }

  /** Get the ICE connection state of the recv transport, or 'closed' if null */
  private _getRecvTransportState(): string {
    if (!this.recvTransport) return 'closed';
    try {
      return (this.recvTransport as any).connectionState || 'unknown';
    } catch { return 'unknown'; }
  }

  /**
   * Handle ICE connection state changes for send/recv transports, including active recovery
   * on prolonged `disconnected` states (common on iOS network handoffs) and `failed` states
   * for both muted listeners (`recv`) and active speakers (`send`).
   */
  private _handleTransportIceStateChange(direction: 'send' | 'recv', state: string): void {
    const clearDisconnectTimer = () => {
      if (this._iceDisconnectedTimers[direction]) {
        clearTimeout(this._iceDisconnectedTimers[direction]);
        this._iceDisconnectedTimers[direction] = undefined;
      }
    };

    if (state === 'disconnected') {
      if (this._connectionState === 'connected') {
        this._setConnectionState('temporarily_disconnected');
      }
      const shouldRecoverDirection =
        direction === 'recv' ||
        this._desiredMicEnabled ||
        this._desiredCameraEnabled ||
        this.isScreenSharing ||
        this._isInPiP;

      if (shouldRecoverDirection && !this._intentionalDisconnect && !this._isReconnecting && !this._isRebuildingMedia) {
        clearDisconnectTimer();
        // Give ICE 4s to self-heal before triggering ICE restart / transport rebuild
        this._iceDisconnectedTimers[direction] = setTimeout(() => {
          this._iceDisconnectedTimers[direction] = undefined;
          if (this._intentionalDisconnect || this._isReconnecting || this._isRebuildingMedia) return;
          const currentIceState =
            direction === 'send' ? this._getSendTransportState() : this._getRecvTransportState();
          if (currentIceState !== 'disconnected' && currentIceState !== 'failed') return;

          console.warn(`[Transport] ${direction} transport still ${currentIceState} after 4s — auto-recovering`);
          if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
            this.preserveMediaState();
            void this.attemptReconnect();
            return;
          }

          const targetTransport = direction === 'send' ? this.sendTransport : this.recvTransport;
          const recoveryId = `${Date.now()}-${++this._recoveryGeneration}`;
          this._activeRecoveryId = recoveryId;

          const fallbackRebuild = () => {
            if (this._intentionalDisconnect || this._isReconnecting || this._isRebuildingMedia) return;
            void this.rebuildMediaSession(`ice_${direction}_disconnected`, recoveryId).then(() => {
              if (this._activeRecoveryId === recoveryId) {
                this._setConnectionState('connected');
              }
            });
          };

          if (targetTransport && typeof (targetTransport as any).restartIce === 'function') {
            void this.request('restart_ice', 'ice_restarted', { transportId: targetTransport.id })
              .then(async (iceRes) => {
                if (this._intentionalDisconnect || this._activeRecoveryId !== recoveryId) return;
                if (Array.isArray(iceRes?.iceServers) && iceRes.iceServers.length > 0) {
                  this.extractAndScheduleTurnRefresh(iceRes);
                  await this.updateTransportsIceServers(iceRes.iceServers);
                }
                await targetTransport.restartIce({ iceParameters: iceRes.iceParameters });
                setTimeout(() => {
                  if (this._intentionalDisconnect || this._activeRecoveryId !== recoveryId) return;
                  const afterState =
                    direction === 'send' ? this._getSendTransportState() : this._getRecvTransportState();
                  if (afterState !== 'connected' && afterState !== 'completed') {
                    fallbackRebuild();
                  }
                }, 2500);
              })
              .catch(() => fallbackRebuild());
          } else {
            fallbackRebuild();
          }
        }, 4000);
      }
    } else if (state === 'failed' && !this._isReconnecting) {
      clearDisconnectTimer();
      console.warn(`[Transport] ${direction} transport ICE failed (inPiP=${this._isInPiP})`);
      this._setConnectionState('temporarily_disconnected');
      const shouldRecover =
        direction === 'recv' ||
        this._isInPiP ||
        this.isScreenSharing ||
        this._desiredMicEnabled ||
        this._desiredCameraEnabled;
      if (shouldRecover && !this._isRebuildingMedia && !this._intentionalDisconnect) {
        setTimeout(() => {
          if (this._intentionalDisconnect || this._isReconnecting || this._isRebuildingMedia) return;
          const currentIceState =
            direction === 'send' ? this._getSendTransportState() : this._getRecvTransportState();
          if (currentIceState !== 'failed') return;
          if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
            this.preserveMediaState();
            void this.attemptReconnect();
          } else {
            const recoveryId = `${Date.now()}-${++this._recoveryGeneration}`;
            this._activeRecoveryId = recoveryId;
            void this.rebuildMediaSession(`ice_${direction}_failed`, recoveryId).then(() => {
              if (this._activeRecoveryId === recoveryId) {
                this._setConnectionState('connected');
              }
            });
          }
        }, 1500);
      }
    } else if (state === 'connected' || state === 'completed') {
      clearDisconnectTimer();
      if (this._connectionState === 'temporarily_disconnected') {
        const otherState = direction === 'send' ? this._getRecvTransportState() : this._getSendTransportState();
        if (otherState === 'connected' || otherState === 'completed' || otherState === 'new') {
          this._setConnectionState('connected');
        }
      }
    }
  }

  /**
   * Force a clean reconnection by resetting attempt counters first.
   * Preserves media state if not already preserved.
   */
  private _forceReconnect() {
    if (this._isReconnecting) {
      console.log('[Reconnect] Already reconnecting, skip _forceReconnect');
      return;
    }
    this._reconnectAttempts = 0;
    this._isReconnecting = false;
    // Close stale socket if it's lingering in CLOSING state
    try { this.ws?.close(); } catch (_) {}
    this.ws = null;
    if (this.pingInterval) clearInterval(this.pingInterval);
    if (this._reconnectTimer) { clearTimeout(this._reconnectTimer); this._reconnectTimer = null; }
    this.attemptReconnect();
  }

  // ── Reconnection Logic ────────────────────────────────────────────────────

  /**
   * Attempt WebSocket reconnection with exponential backoff.
   * Uses the reconnection state machine: reconnecting → recovering_media → reconnected | failed.
   * Prevents multiple simultaneous reconnect attempts via _isReconnecting mutex.
   * Has a maximum total duration timeout (60s) and maximum retry count (5).
   * Cancels if the meeting has ended (_intentionalDisconnect).
   */
  private async attemptReconnect() {
    // Mutex guard: prevent concurrent reconnection
    if (this._isReconnecting || this._intentionalDisconnect) {
      console.log(`[Reconnect] Skipped: isReconnecting=${this._isReconnecting}, intentional=${this._intentionalDisconnect}`);
      return;
    }
    this._isReconnecting = true;
    this._reconnectStartTime = Date.now();
    this._setConnectionState('reconnecting');

    // Absolute 60-second deadline — fires regardless of attempt state
    let deadlineExceeded = false;
    const deadlineTimer = setTimeout(() => {
      deadlineExceeded = true;
      console.error('[Reconnect] Absolute 60s deadline exceeded');
    }, this._maxReconnectDuration);

    try {
      while (this._reconnectAttempts < this._maxReconnectAttempts && !deadlineExceeded) {
        this._reconnectAttempts++;
        const delay = Math.min(1000 * Math.pow(2, this._reconnectAttempts - 1), 10000);
        console.log(`[Reconnect] Attempt ${this._reconnectAttempts}/${this._maxReconnectAttempts} in ${delay}ms...`);
        
        if (this.onReconnecting) this.onReconnecting(this._reconnectAttempts);

        await new Promise(r => { this._reconnectTimer = setTimeout(r, delay); });
        this._reconnectTimer = null;

        // Check termination conditions after delay
        if (this._intentionalDisconnect) {
          console.log('[Reconnect] Meeting ended during reconnect, aborting');
          return;
        }
        if (deadlineExceeded) break;

        try {
          // Try ICE restart first if transports still exist and signal is healthy
          if (this.ws?.readyState === WebSocket.OPEN && this.sendTransport) {
            console.log('[Reconnect] Attempting ICE restart before full reconnect...');
            try {
              if (this.isTurnCredentialExpired() || this.isTurnCredentialExpiringSoon()) {
                await this.refreshTurnCredentials().catch(() => false);
              }
              const iceRes = await this.request('restart_ice', 'ice_restarted', {
                transportId: this.sendTransport.id
              });
              if (iceRes && !deadlineExceeded) {
                if (Array.isArray(iceRes.iceServers) && iceRes.iceServers.length > 0) {
                  this.extractAndScheduleTurnRefresh(iceRes);
                  await this.updateTransportsIceServers(iceRes.iceServers);
                }
                await this.sendTransport.restartIce({ iceParameters: iceRes.iceParameters });
                console.log('[Reconnect] ICE restart succeeded');
                this._reconnectAttempts = 0;
                this._setConnectionState('reconnected');
                if (this.onReconnected) this.onReconnected();
                setTimeout(() => {
                  if (this._connectionState === 'reconnected') {
                    this._setConnectionState('connected');
                  }
                }, 3000);
                return;
              }
            } catch (iceErr) {
              console.warn('[Reconnect] ICE restart failed, proceeding with full reconnect:', iceErr);
            }
          }

          if (deadlineExceeded || this._intentionalDisconnect) break;

          // Full reconnect: connect() will open new WS, and session_status 'active'
          // handler will call rebuildMediaSession() (since device is already loaded)
          if (this._lastMeetingToken) {
            const result = await this.connect(this._lastMeetingToken, this._lastSignalUrl);
            
            if (result === 'active') {
              // rebuildMediaSession was called inside connect's session_status handler
              console.log('[Reconnect] Successfully reconnected!');
              this._reconnectAttempts = 0;
              this._setConnectionState('reconnected');
              if (this.onReconnected) this.onReconnected();

              // After brief UI feedback, transition to fully connected
              setTimeout(() => {
                if (this._connectionState === 'reconnected') {
                  this._setConnectionState('connected');
                }
              }, 3000);
              return;
            } else if (result === 'ended' || result === 'kicked' || result === 'denied') {
              console.log(`[Reconnect] Server returned ${result}, stopping reconnection`);
              return;
            }
            // 'waiting' — keep trying
          }
        } catch (err) {
          console.warn(`[Reconnect] Attempt ${this._reconnectAttempts} failed:`, err);
        }
      }

      // All attempts exhausted or deadline exceeded
      console.error('[Reconnect] All reconnection attempts failed');
      if (this._isInPiP) {
        // If all attempts failed while in PiP (e.g. prolonged total signal loss),
        // set _needsReconnectOnForeground so returning to full screen gets a fresh retry budget.
        this._needsReconnectOnForeground = true;
      }
      this._setConnectionState('failed');
      if (this.onReconnectFailed) this.onReconnectFailed();
    } finally {
      // GUARANTEED cleanup — _isReconnecting is always cleared
      clearTimeout(deadlineTimer);
      this._isReconnecting = false;
      this._reconnectAttempts = 0;
      if (this._reconnectTimer) {
        clearTimeout(this._reconnectTimer);
        this._reconnectTimer = null;
      }
    }
  }

  /**
   * Re-publish local audio and video tracks after a WebSocket reconnection.
   * Called by attemptReconnect() once a new transport pair has been created.
   */
  public async broadcast(localStream: MediaStream) {
    const videoTrack = localStream.getVideoTracks()[0];
    const audioTrack = localStream.getAudioTracks()[0];

    // Ensure stale producer references are cleared before re-publishing on new transport
    this.localVideoProducer = null;
    this.localAudioProducer = null;

    if (videoTrack && videoTrack.readyState === 'live' && videoTrack.enabled) {
      await this.enableCamera(videoTrack as any);
    }
    if (audioTrack && audioTrack.readyState === 'live') {
      const wasEnabled = audioTrack.enabled;
      await this.enableMic(audioTrack as any);
      if (!wasEnabled && this.localAudioProducer) {
        // Retain muted state if user was muted before reconnect
        audioTrack.enabled = false;
        try { (this.localAudioProducer as any).pause(); } catch (_) {}
        this.sendMuteState(true);
      }
    }
  }

  // ── Screen Share ────────────────────────────────────────────────────────────

  /**
   * Start sharing the device screen.
   * Calls getDisplayMedia() which triggers the Android MediaProjection permission
   * dialog. Creates a separate mediasoup producer with `appData: { source: 'screen' }`
   * so the server and remote peers identify it as a screen share (not camera).
   *
   * Uses conservative encoding (500 Kbps, 10 fps) to preserve mobile data.
   */
  public async enableScreenShare(): Promise<MediaStreamTrack> {
    if (!this.device || !this.sendTransport) {
      console.error('[ScreenShare-Diag] Cannot start screen share: device or sendTransport is null', {
        hasDevice: !!this.device,
        hasSendTransport: !!this.sendTransport,
      });
      throw new Error('Device not initialized — cannot start screen share');
    }
    if (this.screenShareProducer && !this.screenShareProducer.closed) {
      console.warn(`[ScreenShare-Diag] Closing stale screenShareProducer (${this.screenShareProducer.id}) before starting new share`);
      this.disableScreenShare();
    }

    const sendStateBefore = this._getSendTransportState();
    console.log(
      `[ScreenShare-Diag] 1/5 Requesting getDisplayMedia... ` +
      `sendTransportId=${this.sendTransport.id}, sendTransportState=${sendStateBefore}, wsState=${this.ws?.readyState}`
    );

    this._isRequestingDisplayMedia = true;
    try {
      PipService?.setSuppressPip?.(true);
    } catch (_) {}
    let stream: any;
    try {
      // react-native-webrtc's GetUserMediaImpl.java reads `constraints.android.resolutionScale`.
      // Scaling by 0.5 keeps high-DPI phone screens (e.g. 1080x2400 -> 540x1200) within
      // Android hardware VP8/H264 encoder macroblock limits so frames encode reliably.
      stream = await (mediaDevices as any).getDisplayMedia({
        android: {
          resolutionScale: 0.5,
        },
        video: { frameRate: { ideal: 15, max: 30 } },
        audio: true,
      });
    } catch (err: any) {
      console.error('[ScreenShare-Diag] getDisplayMedia rejected:', {
        name: err?.name,
        message: err?.message,
        stack: err?.stack,
      });
      throw err;
    } finally {
      this._isRequestingDisplayMedia = false;
      this._displayMediaGraceUntil = Date.now() + 4000;
      try {
        PipService?.setSuppressPip?.(false);
      } catch (_) {}
    }

    const screenTrack = stream.getVideoTracks()[0];
    if (!screenTrack) {
      console.error('[ScreenShare-Diag] getDisplayMedia returned stream without video tracks:', {
        streamId: stream?.id,
        audioTracks: stream?.getAudioTracks?.()?.length,
      });
      throw new Error('No video track from getDisplayMedia');
    }

    screenTrack.enabled = true;
    this.localScreenTrack = screenTrack;
    const trackSettings = (screenTrack as any)._settings || (screenTrack as any).getSettings?.() || {};
    console.log(
      `[ScreenShare-Diag] 2/5 Got screen track: id=${screenTrack.id}, ` +
      `readyState=${screenTrack.readyState}, enabled=${screenTrack.enabled}, muted=${(screenTrack as any).muted}, ` +
      `settings=${JSON.stringify(trackSettings)}`
    );

    // Prioritize VP8, fallback to H264 Baseline for cross-platform compatibility
    const screenCodec = this.device.rtpCapabilities.codecs?.find(
      (c: any) => c.mimeType.toLowerCase() === 'video/vp8'
    ) || this.device.rtpCapabilities.codecs?.find(
      (c: any) => c.mimeType.toLowerCase() === 'video/h264' && c.parameters?.['profile-level-id'] === '42e01f'
    );
    console.log(
      `[ScreenShare-Diag] 3/5 Selected screenCodec: ${screenCodec?.mimeType || 'default'} ` +
      `pt=${screenCodec?.preferredPayloadType} params=${JSON.stringify(screenCodec?.parameters || {})}`
    );

    // Create a SEPARATE producer — camera producer stays untouched
    try {
      this.screenShareProducer = await this.sendTransport.produce({
        track: screenTrack as any,
        stopTracks: false,
        codec: screenCodec,
        appData: { source: 'screen' },
        encodings: [{ maxBitrate: 1500000, maxFramerate: 15 }],
        codecOptions: { videoGoogleStartBitrate: 1000 }
      });
    } catch (produceErr: any) {
      console.error('[ScreenShare-Diag] sendTransport.produce(screen) FAILED:', produceErr);
      try { screenTrack.stop(); } catch (_) {}
      this.localScreenTrack = null;
      throw produceErr;
    }

    console.log(
      `[ScreenShare-Diag] 4/5 Screen producer created: id=${this.screenShareProducer.id}, ` +
      `paused=${this.screenShareProducer.paused}, closed=${this.screenShareProducer.closed}, ` +
      `sendTransportState=${this._getSendTransportState()}, ` +
      `rtpCodecs=${JSON.stringify(this.screenShareProducer.rtpParameters?.codecs?.map((c: any) => c.mimeType))}`
    );

    // Check for system audio track from display media and produce if available
    const screenAudioTrack = stream.getAudioTracks()[0];
    if (screenAudioTrack) {
      this.localScreenAudioTrack = screenAudioTrack;
      this.screenAudioShareProducer = await this.sendTransport.produce({
        track: screenAudioTrack as any,
        stopTracks: false,
        appData: { source: 'screen-audio' }
      });
      console.log(`[ScreenShare-Diag] Screen audio producer created: id=${this.screenAudioShareProducer.id}`);
      screenAudioTrack.onended = () => {
        console.log('[ScreenShare-Diag] Screen audio track ended by OS');
        this.disableScreenShare();
      };
    }

    // Auto-stop when the OS stops the screen capture (e.g. notification bar "Stop")
    screenTrack.onended = () => {
      console.log('[ScreenShare-Diag] Screen track ended by OS — stopping producer');
      this.disableScreenShare();
    };

    // Start outbound RTP diagnostic watchdog to trace frame capture, encoding, and transmission
    this._startScreenShareStatsWatchdog();

    return screenTrack;
  }

  /**
   * Periodically inspects outbound-rtp WebRTC stats for the active screen share producer
   * so we can trace whether frames are being captured by Android MediaProjection, encoded,
   * and transmitted over the sendTransport. If 0 frames are encoded after 3s while the track
   * is live, nudges the native ScreenCaptureController to restart capture and emit a keyframe.
   */
  private _startScreenShareStatsWatchdog() {
    this._stopScreenShareStatsWatchdog();
    let checkCount = 0;
    let nudgedCapture = false;

    const runCheck = async () => {
      checkCount++;
      if (!this.screenShareProducer || this.screenShareProducer.closed) {
        console.log(`[ScreenShare-Diag] Watchdog stopping: screenShareProducer is null or closed (check #${checkCount})`);
        this._stopScreenShareStatsWatchdog();
        return;
      }

      const track = this.localScreenTrack;
      const trackSettings = (track as any)?._settings || (track as any)?.getSettings?.() || {};
      const sendState = this._getSendTransportState();

      try {
        const statsReport = await this.getSendTransportStats();
        const videoOutboundReports: any[] = [];
        let candidatePairReport: any = null;

        if (statsReport) {
          const entries: any[] = [];
          if (typeof (statsReport as any).forEach === 'function') {
            (statsReport as any).forEach((v: any) => entries.push(v));
          } else if (Array.isArray(statsReport)) {
            entries.push(...statsReport);
          } else if (typeof statsReport === 'object') {
            entries.push(...Object.values(statsReport));
          }

          for (const r of entries) {
            if (r.type === 'outbound-rtp' && (r.kind === 'video' || r.mediaType === 'video')) {
              videoOutboundReports.push({
                id: r.id,
                ssrc: r.ssrc,
                packetsSent: r.packetsSent ?? 0,
                bytesSent: r.bytesSent ?? 0,
                framesEncoded: r.framesEncoded ?? 0,
                framesSent: r.framesSent ?? r.framesEncoded ?? 0,
                keyFramesEncoded: r.keyFramesEncoded ?? 0,
                frameWidth: r.frameWidth ?? 0,
                frameHeight: r.frameHeight ?? 0,
                framesPerSecond: r.framesPerSecond ?? 0,
                qualityLimitationReason: r.qualityLimitationReason || 'none',
                encoderImplementation: r.encoderImplementation || 'unknown',
                pliCount: r.pliCount ?? 0,
                nackCount: r.nackCount ?? 0,
              });
            } else if (r.type === 'candidate-pair' && (r.state === 'succeeded' || r.nominated)) {
              candidatePairReport = {
                state: r.state,
                currentRoundTripTime: r.currentRoundTripTime,
                bytesSent: r.bytesSent,
                availableOutgoingBitrate: r.availableOutgoingBitrate,
              };
            }
          }
        }

        const expectedSsrc = this.screenShareProducer.rtpParameters?.encodings?.[0]?.ssrc;
        const matchedReport =
          videoOutboundReports.find((r) => expectedSsrc && r.ssrc === expectedSsrc) ||
          videoOutboundReports[videoOutboundReports.length - 1] ||
          null;

        console.log(
          `[ScreenShare-Diag] 5/5 Stats check #${checkCount} | ` +
          `producerId=${this.screenShareProducer.id} paused=${this.screenShareProducer.paused} ` +
          `expectedSsrc=${expectedSsrc} sendTransport=${sendState} | ` +
          `track=(id=${track?.id}, readyState=${track?.readyState}, enabled=${track?.enabled}, settings=${JSON.stringify(trackSettings)}) | ` +
          `outboundRtp=${JSON.stringify(matchedReport)} | ` +
          `allVideoOutboundCount=${videoOutboundReports.length} | ` +
          `iceCandidatePair=${JSON.stringify(candidatePairReport)}`
        );

        // Emit telemetry to backend so server logs also record mobile screen share health
        if (this.ws && this.ws.readyState === WebSocket.OPEN && checkCount <= 6) {
          this.ws.send(JSON.stringify({
            type: 'client_telemetry',
            event: 'mobile_screen_share_outbound_stats',
            details: {
              checkCount,
              producerId: this.screenShareProducer.id,
              sendTransportState: sendState,
              trackReadyState: track?.readyState,
              trackEnabled: track?.enabled,
              trackSettings,
              outboundRtp: matchedReport,
            },
          }));
        }

        // Self-healing nudge: if 0 frames encoded after check #1 (2.5s) while track is live,
        // toggle track.enabled false -> true so GetUserMediaImpl restarts ScreenCaptureController
        const framesEncoded = matchedReport?.framesEncoded ?? 0;
        const packetsSent = matchedReport?.packetsSent ?? 0;
        if (
          !nudgedCapture &&
          checkCount >= 1 &&
          framesEncoded === 0 &&
          packetsSent === 0 &&
          track &&
          track.readyState === 'live'
        ) {
          nudgedCapture = true;
          console.warn(
            '[ScreenShare-Diag] 0 frames encoded after initial check! ' +
            'Possible causes: (1) Native APK needs rebuild so enableMediaProjectionService=true takes effect, ' +
            'or (2) Android VirtualDisplay is waiting for screen movement. ' +
            'Toggling track.enabled false->true to force ScreenCaptureController restart...'
          );
          try {
            track.enabled = false;
            setTimeout(() => {
              if (this.localScreenTrack === track && track.readyState === 'live') {
                track.enabled = true;
                console.log('[ScreenShare-Diag] Re-enabled screenTrack to trigger fresh capture frame');
              }
            }, 150);
          } catch (nudgeErr) {
            console.warn('[ScreenShare-Diag] Failed to nudge screenTrack:', nudgeErr);
          }
        }
      } catch (statsErr) {
        console.warn(`[ScreenShare-Diag] Stats check #${checkCount} error:`, statsErr);
      }
    };

    // Run first check after 2.5s, then every 4s
    setTimeout(() => {
      if (this.screenShareProducer && !this.screenShareProducer.closed) {
        void runCheck();
      }
    }, 2500);
    this._screenShareWatchdogTimer = setInterval(() => {
      void runCheck();
    }, 4000);
  }

  private _stopScreenShareStatsWatchdog() {
    if (this._screenShareWatchdogTimer) {
      clearInterval(this._screenShareWatchdogTimer);
      this._screenShareWatchdogTimer = null;
    }
  }

  /**
   * Stop sharing the device screen.
   * Sends `stop_producer` to the server, stops the track, and closes the producer.
   */
  public disableScreenShare(options?: { serverAlreadyClosed?: boolean }) {
    this._stopScreenShareStatsWatchdog();
    const serverAlreadyClosed = !!options?.serverAlreadyClosed;
    if (this.screenShareProducer) {
      const producerId = this.screenShareProducer.id;
      console.log(`[ScreenShare-Diag] Stopping screen share producer: id=${producerId} (serverAlreadyClosed=${serverAlreadyClosed})`);

      // Tell the server FIRST so it can broadcast screen_share_stopped
      if (!serverAlreadyClosed && this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({
          type: 'stop_producer',
          producerId,
          appData: { source: 'screen' }
        }));
      }

      // Stop the track so the OS screen capture indicator disappears
      if (this.localScreenTrack) {
        try { this.localScreenTrack.stop(); } catch (_) {}
        this.localScreenTrack = null;
      }

      try { this.screenShareProducer.close(); } catch (_) {}
      this.screenShareProducer = null;

      if (!serverAlreadyClosed) {
        this.onScreenShareStopped?.(this.currentUserId || '', producerId);
      }
    } else if (this.localScreenTrack) {
      try { this.localScreenTrack.stop(); } catch (_) {}
      this.localScreenTrack = null;
    }

    if (this.screenAudioShareProducer) {
      const audioProducerId = this.screenAudioShareProducer.id;
      console.log(`[ScreenShare] Stopping screen audio producer: id=${audioProducerId}`);

      if (!serverAlreadyClosed && this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({
          type: 'stop_producer',
          producerId: audioProducerId,
          appData: { source: 'screen-audio' }
        }));
      }

      if (this.localScreenAudioTrack) {
        this.localScreenAudioTrack.stop();
        this.localScreenAudioTrack = null;
      }

      try { this.screenAudioShareProducer.close(); } catch (_) {}
      this.screenAudioShareProducer = null;
    }
  }

  /**
   * Returns true if the local user is currently sharing their screen.
   */
  public get isScreenSharing(): boolean {
    return this.screenShareProducer != null && !this.screenShareProducer.closed;
  }

  // ── Adaptive Network Controller & Survival Degradation Ladder ──────────────

  private _adaptationEpoch: number = 0;
  private _manualDegradationCooldownUntil: number = 0;

  private _sendConsumerAdaptationChanges(changes: Array<{
    consumerId: string;
    spatialLayer?: number;
    temporalLayer?: number;
    priority?: number;
    pausedByNetwork?: boolean;
  }>): void {
    if (!changes.length || this.ws?.readyState !== WebSocket.OPEN) return;
    this._adaptationEpoch += 1;
    this.ws.send(JSON.stringify({
      type: 'set_consumer_adaptation',
      adaptationEpoch: this._adaptationEpoch,
      changes,
    }));
  }

  private _setDegradationStage(stage: 'normal' | 'audio_only' | 'transcript_only', reason?: string) {
    if (this.degradationStage === stage) return;
    this.degradationStage = stage;
    useMeetingStore.getState().setDegradationStage(stage, reason || null);
    if (stage === 'transcript_only' && APP_CONFIG.SHOW_AI_INTELLIGENCE) {
      useMeetingStore.getState().setIsCaptionsEnabled(true);
    }
    this.onDegradationStageChange?.(stage, reason);
  }

  /**
   * Enter Audio-Only Mode (low bandwidth): suspends outgoing camera and pauses remote camera consumers.
   */
  public enterAudioOnlyMode(reason: string = 'Weak internet — video paused to keep your audio clear'): void {
    if (this.degradationStage === 'transcript_only') {
      this.exitTranscriptOnlyMode(false);
    }
    this._setDegradationStage('audio_only', reason);
    this._degradedSinceTimestamp = Date.now();

    // Suspend local camera if active
    if (this.localVideoProducer && !this.localVideoProducer.closed) {
      this._cameraSuppressedByNetwork = true;
      try { this.localVideoProducer.pause(); } catch (_) {}
      this.sendCameraState(false, true, 'low_bandwidth_mode');
    }

    // Pause remote camera consumers (keep audio & screen share)
    const changes: Array<{ consumerId: string; pausedByNetwork: boolean }> = [];
    this.consumers.forEach((consumer, cid) => {
      if (consumer.kind === 'video' && !this.screenConsumerIds.has(cid)) {
        try { consumer.pause(); } catch (_) {}
        changes.push({ consumerId: cid, pausedByNetwork: true });
      }
    });
    this._sendConsumerAdaptationChanges(changes);
  }

  /**
   * Exit Audio-Only Mode and restore normal video.
   */
  public exitAudioOnlyMode(manual: boolean = true): void {
    if (this.degradationStage !== 'audio_only') return;
    if (manual) {
      this._manualDegradationCooldownUntil = Date.now() + 60_000;
    }
    this._severeAudioLossWindows = 0;
    this._goodAudioRecoveryWindows = 0;
    this._setDegradationStage('normal');
    this._cameraSuppressedByNetwork = false;

    if (this._desiredCameraEnabled) {
      const producerTrack = this.localVideoProducer?.track as MediaStreamTrack | null | undefined;
      if (
        this.localVideoProducer &&
        !this.localVideoProducer.closed &&
        producerTrack &&
        producerTrack.readyState === 'live' &&
        !producerTrack.muted
      ) {
        producerTrack.enabled = true;
        try { this.localVideoProducer.resume(); } catch (_) {}
        this.sendCameraState(true, false, null);
        // Notify UI to remount local RTCView surface cleanly
        if (this.onMediaRestored) this.onMediaRestored(undefined);
      } else {
        // Producer was closed during a mid-degradation reconnect or hardware track stalled:
        // re-acquire a fresh camera track and republish automatically.
        void this._restoreCameraAfterRecovery('exit_audio_only_mode');
      }
    }

    const changes: Array<{ consumerId: string; pausedByNetwork: boolean }> = [];
    this.consumers.forEach((consumer, cid) => {
      if (consumer.kind === 'video' && !this.screenConsumerIds.has(cid) && consumer.paused) {
        try { consumer.resume(); } catch (_) {}
        changes.push({ consumerId: cid, pausedByNetwork: false });
        if (this.ws?.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({ type: 'resume', consumerId: cid }));
        }
      }
    });
    this._sendConsumerAdaptationChanges(changes);

    // Do NOT request AI Catch-Up after audio_only — the user heard the entire meeting.
    this._degradedSinceTimestamp = null;
  }

  /**
   * Enter Transcript-Only Survival Mode: pauses all video + audio consumers and relies on live captions.
   */
  public enterTranscriptOnlyMode(manual: boolean = true, reason?: string): void {
    if (!APP_CONFIG.SHOW_AI_INTELLIGENCE) return;
    this._manualTranscriptOnly = manual;
    if (!this._degradedSinceTimestamp) {
      this._degradedSinceTimestamp = Date.now();
    }
    this._setDegradationStage(
      'transcript_only',
      reason || (manual ? 'Live captions mode is on' : 'Very weak internet — showing live captions so you don\'t miss anything')
    );

    if (this.localVideoProducer && !this.localVideoProducer.closed) {
      this._cameraSuppressedByNetwork = true;
      try { this.localVideoProducer.pause(); } catch (_) {}
      this.sendCameraState(false, true, 'network_auto');
    }

    const changes: Array<{ consumerId: string; pausedByNetwork: boolean }> = [];
    this.consumers.forEach((consumer, cid) => {
      try { consumer.pause(); } catch (_) {}
      changes.push({ consumerId: cid, pausedByNetwork: true });
    });
    this._sendConsumerAdaptationChanges(changes);
  }

  /**
   * Exit Transcript-Only Survival Mode and request an AI Catch-Up Summary of missed speech.
   */
  public exitTranscriptOnlyMode(manual: boolean = true): void {
    this._manualTranscriptOnly = false;
    if (manual) {
      this._manualDegradationCooldownUntil = Date.now() + 60_000;
    }
    this._severeAudioLossWindows = 0;
    this._goodAudioRecoveryWindows = 0;
    this._cameraSuppressedByNetwork = false;
    this._setDegradationStage('normal');

    if (this._desiredCameraEnabled) {
      const producerTrack = this.localVideoProducer?.track as MediaStreamTrack | null | undefined;
      if (
        this.localVideoProducer &&
        !this.localVideoProducer.closed &&
        producerTrack &&
        producerTrack.readyState === 'live' &&
        !producerTrack.muted
      ) {
        producerTrack.enabled = true;
        try { this.localVideoProducer.resume(); } catch (_) {}
        this.sendCameraState(true, false, null);
        // Notify UI to remount local RTCView surface cleanly
        if (this.onMediaRestored) this.onMediaRestored(undefined);
      } else {
        // Producer was closed during a mid-degradation reconnect or hardware track stalled:
        // re-acquire a fresh camera track and republish automatically.
        void this._restoreCameraAfterRecovery('exit_audio_only_mode');
      }
    }

    const changes: Array<{ consumerId: string; pausedByNetwork: boolean }> = [];
    this.consumers.forEach((consumer, cid) => {
      try { consumer.resume(); } catch (_) {}
      changes.push({ consumerId: cid, pausedByNetwork: false });
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'resume', consumerId: cid }));
      }
    });
    this._sendConsumerAdaptationChanges(changes);

    if (
      this._degradedSinceTimestamp &&
      Date.now() - this._degradedSinceTimestamp >= 30_000 &&
      this.ws?.readyState === WebSocket.OPEN
    ) {
      if (APP_CONFIG.SHOW_AI_INTELLIGENCE) {
        this.ws.send(JSON.stringify({
          type: 'request_catchup_summary',
          sinceTimestamp: this._degradedSinceTimestamp
        }));
      }
    }
    this._degradedSinceTimestamp = null;
  }

  private _startNetworkMonitor(): void {
    this._stopNetworkMonitor();
    this._networkMonitorInterval = setInterval(() => {
      if (this._intentionalDisconnect) return;
      void this._pollAndAdaptNetwork();
    }, 3000);
  }

  private _stopNetworkMonitor(): void {
    if (this._networkMonitorInterval) {
      clearInterval(this._networkMonitorInterval);
      this._networkMonitorInterval = null;
    }
  }

  private async _pollAndAdaptNetwork(): Promise<void> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this._isReconnecting) return;
    try {
      const sendStats = await this.getSendTransportStats();
      if (!sendStats) return;

      const entries: any[] = [];
      const appendStats = (reportObj: any) => {
        if (!reportObj) return;
        if (typeof reportObj.forEach === 'function') {
          reportObj.forEach((v: any) => entries.push(v));
        } else if (Array.isArray(reportObj)) {
          entries.push(...reportObj);
        } else if (typeof reportObj === 'object') {
          entries.push(...Object.values(reportObj));
        }
      };

      appendStats(sendStats);

      // Also collect recvTransport stats if distinct from sendTransport
      try {
        const recvPc =
          (this.recvTransport as any)?._handler?._pc ||
          (this.recvTransport as any)?.handler?._pc ||
          (this.recvTransport as any)?.handler?.pc;
        const sendPc =
          (this.sendTransport as any)?._handler?._pc ||
          (this.sendTransport as any)?.handler?._pc ||
          (this.sendTransport as any)?.handler?.pc;
        if (recvPc && recvPc !== sendPc && typeof recvPc.getStats === 'function') {
          const recvStats = await recvPc.getStats();
          appendStats(recvStats);
        }
      } catch (_) {}

      let rttMs = 0;
      let selectedRttFound = false;
      let nominatedRttFound = false;
      let jitterMs = 0;
      let activeStreamJitterFound = false;
      let fallbackJitterMs = 0;
      let totalPacketsSent = 0;
      let totalPacketsLostSent = 0;
      let totalPacketsReceived = 0;
      let totalPacketsLostRecv = 0;
      let perStreamDeltaRecv = 0;
      let perStreamDeltaLostRecv = 0;
      let perStreamDeltaLostSent = 0;

      // Identify active selectedCandidatePairId from transport stats if present
      const selectedPairIds = new Set<string>();
      for (const report of entries) {
        if (report.type === 'transport' && typeof report.selectedCandidatePairId === 'string') {
          selectedPairIds.add(report.selectedCandidatePairId);
        }
      }

      for (const report of entries) {
        if (report.type === 'candidate-pair' && (report.state === 'succeeded' || report.nominated)) {
          if (typeof report.currentRoundTripTime === 'number' && report.currentRoundTripTime > 0) {
            const candidateRtt = report.currentRoundTripTime * 1000;
            const isExplicitlySelected =
              (report.id && selectedPairIds.has(report.id)) ||
              report.selected === true ||
              report.googActiveConnection === true ||
              report.googActiveConnection === 'true';

            if (isExplicitlySelected) {
              rttMs = selectedRttFound ? Math.min(rttMs, candidateRtt) : candidateRtt;
              selectedRttFound = true;
              nominatedRttFound = true;
            } else if (!selectedRttFound && report.nominated === true) {
              // On mobile dual-interface (Wi-Fi + Cellular / TURN), pick the best active nominated pair rather than overwriting with the last map entry
              rttMs = nominatedRttFound ? Math.min(rttMs, candidateRtt) : candidateRtt;
              nominatedRttFound = true;
            } else if (!nominatedRttFound) {
              rttMs = rttMs > 0 ? Math.min(rttMs, candidateRtt) : candidateRtt;
            }
          }
        }
        if (report.type === 'outbound-rtp') {
          if (typeof report.packetsSent === 'number') {
            totalPacketsSent += report.packetsSent;
          }
        }
        if (report.type === 'remote-inbound-rtp') {
          const streamKey = `remote-in:${report.id || report.ssrc || report.kind || 'default'}`;
          const prevStream = this._prevConsumerStats.get(streamKey);
          const currLost = typeof report.packetsLost === 'number' ? Math.max(0, report.packetsLost) : 0;
          if (typeof report.jitter === 'number') {
            const streamJitterMs = report.jitter * 1000;
            // Only include remote-inbound jitter if outbound packets were actually sent in this window
            if (this._prevPacketsSent > 0 && totalPacketsSent - this._prevPacketsSent >= 10) {
              jitterMs = Math.max(jitterMs, streamJitterMs);
              activeStreamJitterFound = true;
            } else {
              fallbackJitterMs = Math.max(fallbackJitterMs, Math.min(streamJitterMs, 15));
            }
          }
          if (prevStream && currLost >= prevStream.packetsLost) {
            perStreamDeltaLostSent += currLost - prevStream.packetsLost;
          }
          this._prevConsumerStats.set(streamKey, {
            packetsReceived: 0,
            packetsLost: currLost,
            concealedSamples: 0,
            totalSamplesReceived: 0,
            jitterBufferDelay: 0,
            jitterBufferEmittedCount: 0,
          });
          totalPacketsLostSent += currLost;
        }
        if (report.type === 'inbound-rtp') {
          const streamKey = `in:${report.id || report.ssrc || report.trackIdentifier || 'default'}`;
          const prevStream = this._prevConsumerStats.get(streamKey);
          const currRecv = typeof report.packetsReceived === 'number' ? report.packetsReceived : 0;
          const currLost = typeof report.packetsLost === 'number' ? Math.max(0, report.packetsLost) : 0;
          const streamDeltaRecv = prevStream && currRecv >= prevStream.packetsReceived
            ? currRecv - prevStream.packetsReceived
            : 0;
          const streamDeltaLost = prevStream && currLost >= prevStream.packetsLost
            ? currLost - prevStream.packetsLost
            : 0;
          if (prevStream && streamDeltaRecv > 0) {
            perStreamDeltaRecv += streamDeltaRecv;
            perStreamDeltaLostRecv += streamDeltaLost;
          }

          if (typeof report.jitter === 'number') {
            const streamJitterMs = report.jitter * 1000;
            // CRITICAL FIX: Only include a stream's jitter if that specific stream actively received packets (>= 5) in this 3s poll window!
            // Paused or stopped remote video consumers (e.g. packetsReceived frozen at 216 with frozen jitter=0.493s = 493ms)
            // must NEVER poison the active audio/screen-share jitter reading!
            if (prevStream && streamDeltaRecv >= 5) {
              jitterMs = Math.max(jitterMs, streamJitterMs);
              activeStreamJitterFound = true;
            } else if (!prevStream && currRecv > 0) {
              fallbackJitterMs = Math.max(fallbackJitterMs, Math.min(streamJitterMs, 25));
            }
          }

          this._prevConsumerStats.set(streamKey, {
            packetsReceived: currRecv,
            packetsLost: currLost,
            concealedSamples: 0,
            totalSamplesReceived: 0,
            jitterBufferDelay: 0,
            jitterBufferEmittedCount: 0,
          });
          totalPacketsReceived += currRecv;
          totalPacketsLostRecv += currLost;
        }
      }

      if (!activeStreamJitterFound) {
        jitterMs = fallbackJitterMs;
      }

      // Google Meet / Zoom / LiveKit minimum packet sample floor (>= 20 packets in window):
      // During mute, camera-off, or Opus DTX silence, fewer than 20 packets are sent in 3s.
      // Never divide 1-2 late RTCP loss packets by a tiny DTX packet count (which falsely yields 50%-100% loss).
      const MIN_PACKETS_SAMPLE_THRESHOLD = 20;
      const dSent =
        this._prevPacketsSent > 0 && totalPacketsSent >= this._prevPacketsSent
          ? totalPacketsSent - this._prevPacketsSent
          : 0;
      const dLostSent = perStreamDeltaLostSent;

      let uplinkLossPercent = 0;
      if (dSent + dLostSent >= MIN_PACKETS_SAMPLE_THRESHOLD) {
        uplinkLossPercent = Math.min(100, (dLostSent / (dSent + dLostSent)) * 100);
      }

      const dRecv = perStreamDeltaRecv;
      const dLostRecv = perStreamDeltaLostRecv;

      let downlinkLossPercent = 0;
      if (dRecv + dLostRecv >= MIN_PACKETS_SAMPLE_THRESHOLD) {
        downlinkLossPercent = Math.min(100, (dLostRecv / (dRecv + dLostRecv)) * 100);
      }

      // Ignore frozen jitter readings on paused / DTX-silent tracks when packet volume is below the active sample floor
      if (dSent < MIN_PACKETS_SAMPLE_THRESHOLD && dRecv < MIN_PACKETS_SAMPLE_THRESHOLD) {
        jitterMs = Math.min(jitterMs, 15);
      }

      this._prevPacketsSent = totalPacketsSent;
      this._prevPacketsLostSent = totalPacketsLostSent;
      this._prevPacketsReceived = totalPacketsReceived;
      this._prevPacketsLostRecv = totalPacketsLostRecv;

      // Ingest a single directional sample per poll (avoids double EWMA/hysteresis mutation)
      this.adaptationController.ingestSample({
        rttMs,
        uplinkLossPercent,
        downlinkLossPercent,
        uplinkBitrateBps: 0,
        downlinkBitrateBps: 0,
        jitterMs,
        activeUnmutedSpeakerCount: 1,
      });
      const uplink = this.adaptationController.getUplinkStats();
      const downlink = this.adaptationController.getDownlinkStats();
      const overallQuality = this.adaptationController.getOverallQualityIndicator();

      // Report network quality to server so remote badges update
      this.ws.send(JSON.stringify({
        type: 'network_quality',
        quality: overallQuality,
        degradationMode: this.degradationStage === 'normal' ? undefined : this.degradationStage
      }));
      this.ws.send(JSON.stringify({
        type: 'network_quality_report',
        quality: overallQuality,
        degradationMode: this.degradationStage === 'normal' ? null : this.degradationStage
      }));

      // Downlink consumer adaptation (batched in exact SFU `changes` schema)
      if (this.degradationStage === 'normal') {
        const actions = this.adaptationController.computeDownlinkActions();
        this._sendConsumerAdaptationChanges(
          actions.map((action) => ({
            consumerId: action.consumerId,
            spatialLayer: action.maxSpatialLayer,
            temporalLayer: action.maxTemporalLayer,
            priority: action.priority,
            pausedByNetwork: action.paused,
          }))
        );
      }

      // Automatic survival ladder for extreme packet loss (>35% sustained over 3 windows),
      // respecting a 60s cooldown after manual Exit and stepping smoothly back up through audio_only.
      const inManualCooldown = Date.now() < this._manualDegradationCooldownUntil;
      if (!this._manualTranscriptOnly && !inManualCooldown) {
        if (downlink.packetLossPercent > 35 || uplink.packetLossPercent > 35) {
          this._severeAudioLossWindows++;
          this._goodAudioRecoveryWindows = 0;
          if (this._severeAudioLossWindows >= 3 && this.degradationStage === 'normal') {
            this.enterAudioOnlyMode('Weak internet — video paused to keep your audio clear');
          } else if (APP_CONFIG.SHOW_AI_INTELLIGENCE && this._severeAudioLossWindows >= 6 && this.degradationStage === 'audio_only') {
            this.enterTranscriptOnlyMode(false, 'Very weak internet — showing live captions so you don\'t miss anything');
          }
        } else if (this.degradationStage === 'transcript_only' && downlink.packetLossPercent < 20 && uplink.packetLossPercent < 20) {
          // Step up from transcript_only -> audio_only as soon as loss drops below 20% (regardless of RTT)
          // so users are never trapped in silence on 300ms+ mobile networks.
          this._severeAudioLossWindows = 0;
          this._goodAudioRecoveryWindows++;
          if (this._goodAudioRecoveryWindows >= 2) {
            this._goodAudioRecoveryWindows = 0;
            this.enterAudioOnlyMode('Connection improving — audio is back');
          }
        } else if (downlink.packetLossPercent < 10 && uplink.packetLossPercent < 10 && rttMs < 450) {
          this._severeAudioLossWindows = 0;
          if (this.degradationStage !== 'normal') {
            this._goodAudioRecoveryWindows++;
            if (this._goodAudioRecoveryWindows >= 4) {
              this._goodAudioRecoveryWindows = 0;
              if (this.degradationStage === 'transcript_only') {
                this.exitTranscriptOnlyMode(false);
              } else if (this.degradationStage === 'audio_only') {
                this.exitAudioOnlyMode(false);
              }
            }
          }
        }
      }
    } catch (_) {}
  }

  private _startClientStatsTelemetry(): void {
    this._stopClientStatsTelemetry();
    this._clientStatsInterval = setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this._intentionalDisconnect) return;
      const uplink = this.adaptationController.getUplinkStats();
      const downlink = this.adaptationController.getDownlinkStats();
      this.ws.send(JSON.stringify({
        type: 'client_stats',
        rttMs: Math.round(uplink.rttMs),
        uplinkLossPercent: Number(uplink.packetLossPercent.toFixed(2)),
        downlinkLossPercent: Number(downlink.packetLossPercent.toFixed(2)),
        uplinkTier: uplink.tier,
        downlinkTier: downlink.tier,
        degradationStage: this.degradationStage,
        consumerCount: this.consumers.size,
        timestamp: Date.now()
      }));
    }, 10000);
  }

  private _stopClientStatsTelemetry(): void {
    if (this._clientStatsInterval) {
      clearInterval(this._clientStatsInterval);
      this._clientStatsInterval = null;
    }
  }

  // ── Transport Stats (for network quality monitoring) ───────────────────────

  /**
   * Get RTCPeerConnection stats from the send transport.
   * Used by the useNetworkQuality hook to calculate RTT and packet loss.
   */
  public async getSendTransportStats(): Promise<RTCStatsReport | null> {
    try {
      const pc = (this.sendTransport as any)?._handler?._pc
                || (this.sendTransport as any)?.handler?._pc
                || (this.sendTransport as any)?.handler?.pc
                || (this.recvTransport as any)?._handler?._pc
                || (this.recvTransport as any)?.handler?._pc
                || (this.recvTransport as any)?.handler?.pc;
      if (pc && typeof pc.getStats === 'function') {
        return await pc.getStats();
      }
    } catch (e) {
      console.warn('Failed to get send transport stats:', e);
    }
    return null;
  }

  // ── Consumer Pause / Resume (for visibility optimisation) ──────────────────

  /**
   * Pause a remote consumer by its consumer ID.
   * Used to save bandwidth for off-screen participants.
   */
  public async pauseRemoteConsumer(consumerId: string) {
    const consumer = this.consumers.get(consumerId);
    if (consumer && !consumer.paused) {
      consumer.pause();
      try {
        await this.request('pauseConsumer', 'consumerPaused', { consumerId });
      } catch (e) {
        // Server may not support this message — pause locally anyway
        console.warn('Server pauseConsumer not acknowledged:', e);
      }
    }
  }

  /**
   * Resume a remote consumer by its consumer ID.
   */
  public async resumeRemoteConsumer(consumerId: string) {
    const consumer = this.consumers.get(consumerId);
    if (consumer && consumer.paused) {
      consumer.resume();
      try {
        await this.request('resume', 'resumed', { consumerId });
      } catch (e) {
        console.warn('Server resumeConsumer not acknowledged:', e);
      }
    }
  }

  /**
   * Get all consumer IDs for a given peer (for visibility optimisation).
   */
  public getConsumerIdsForPeer(peerId: string): string[] {
    const ids: string[] = [];
    this.consumers.forEach((consumer, consumerId) => {
      // Match consumers whose appData or peerId relates to this peer
      if ((consumer as any).appData?.peerId === peerId || this.consumerPeerIds.get(consumerId) === peerId) {
        ids.push(consumerId);
      }
    });
    return ids;
  }
}
