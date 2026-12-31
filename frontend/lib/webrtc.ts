import type { Device } from 'mediasoup-client';
// @ts-ignore
import type { Transport, Producer, Consumer } from 'mediasoup-client/lib/types';
import { VideoProcessor, VirtualBackgroundMode } from './video-processor';
import { NetworkDetectionConfig } from './types/meeting';
import { 
  NetworkAdaptationController, 
  DirectionalNetworkStats, 
  ConsumerMetadata, 
  QualityTier 
} from './network-adaptation-controller';
import { MeetingMetricsReporter, SpatialLayerLabel } from './meeting-metrics-reporter';


export type NetworkQualityLabel = 'good' | 'unstable_network' | 'poor_network' | 'reconnecting' | 'connecting_to_media_server' | 'device_performance_issue' | 'remote_receiver_issue' | 'screen_share_performance_issue';

export interface NetworkDebugSnapshot {
  label: NetworkQualityLabel;
  rtt: number;
  packetLoss: number;
  jitter: number;
  sendBitrate: number;
  recvBitrate: number;
  availableOutgoingBitrate: number | null;
  framesEncoded: number;
  framesDropped: number;
  fps: number;
  iceState: string;
  reconnectCount: number;
  diagnosticType: 'local_outbound' | 'local_inbound' | 'remote_receiver' | 'device' | 'media_server_recovery' | 'healthy';
}

export class WebRTCClient {
  private ws: WebSocket | null = null;
  private device: Device | null = null;
  public sendTransport: Transport | null = null;
  public receiveTransport: Transport | null = null;
  private recvTransport: Transport | null = null;
  private pingInterval: NodeJS.Timeout | null = null;
  private statsInterval: NodeJS.Timeout | null = null;
  private isVisibilityListenerAttached: boolean = false;
  
  // NETWORK-RESILIENCE-003 Adaptive Controller
  public adaptationController = new NetworkAdaptationController(
    typeof performance !== 'undefined' ? performance.now() : Date.now()
  );
  public onDirectionalNetworkQualityChange?: (stats: DirectionalNetworkStats) => void;
  private consumerMetadata = new Map<string, ConsumerMetadata>();
  private consumerPauseReasons = new Map<string, Set<'NETWORK' | 'PRODUCER' | 'POLICY' | 'USER' | 'VISIBILITY'>>();
  private desiredCameraOn: boolean = false;
  private cameraSuppressedByNetwork: boolean = false;
  private hostCameraBlocked: boolean = false;

  public localVideoProducer: Producer | null = null;
  public localAudioProducer: Producer | null = null;
  public localScreenTrack: MediaStreamTrack | null = null;
  public localScreenAudioTrack: MediaStreamTrack | null = null;
  public screenShareProducer: Producer | null = null;
  public screenAudioShareProducer: Producer | null = null;
  public consumers: Map<string, Consumer> = new Map();
  
  private pendingRequests: Map<string, { resolve: (val: any) => void, reject: (err: any) => void, timeoutId?: any, requestId?: string }[]> = new Map();
  
  // Media
  public rawAudioTrack: MediaStreamTrack | null = null;
  private rawCameraStream: MediaStream | null = null;
  private videoProcessor: VideoProcessor | null = null;
  public isVirtualBackgroundEnabled: boolean = true;
  private purifyInstance: any = null;
  public isAINoiseSuppressionEnabled = false;
  private messageIdCounter = 0;
  private isIntentionalDisconnect = false;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 10;
  private reconnectTimeoutId?: NodeJS.Timeout;
  private lastExpeditedReconnectAt = 0;
  private lastMonitorPacketsRecv: number | null = null;
  private isOnlineListenerAttached = false;
  private iceReconnectAttempts = 0;
  private sendIceReconnectAttempts = 0;
  private recvIceReconnectAttempts = 0;
  private maxIceReconnectAttempts = 5;
  private isRepublishing = false;
  private pendingMediaRepublishOnReconnect = false;
  private wakePongTimer?: ReturnType<typeof setTimeout>;
  private readonly WAKE_PONG_TIMEOUT_MS = 5000;
  private lastEvictionReconnectAt = 0;
  private lastBroadcastedNetworkLabel?: NetworkQualityLabel;
  private lastBroadcastedDegradationStage?: string;
  private lastBroadcastedNetworkAt = 0;
  private readonly NETWORK_QUALITY_HEARTBEAT_MS = 30000;
  // Priority 2: Send & Receive Transport 'disconnected' ICE recovery timers (independently configurable, Amendment 5)
  private static parseClampedTimerMs(raw: string | undefined, fallbackMs: number, minMs = 1500, maxMs = 15000): number {
    if (!raw) return fallbackMs;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return fallbackMs;
    return Math.min(maxMs, Math.max(minMs, Math.round(parsed)));
  }

  public static buildCameraVideoEncodings(
    track: MediaStreamTrack | null | undefined,
    isLowBandwidth: boolean,
    isSVC: boolean,
    isHDVideo: boolean = false,
    isMobileDevice: boolean = false
  ): Array<Record<string, any>> {
    if (isLowBandwidth) {
      return [{ maxBitrate: 150000 }];
    }
    if (isMobileDevice) {
      return [{ maxBitrate: 600000, maxFramerate: 30 }];
    }
    if (isSVC) {
      return [{ scalabilityMode: 'L3T3_KEY', maxBitrate: isHDVideo ? 2500000 : 1200000 }];
    }
    const settings = typeof track?.getSettings === 'function' ? track.getSettings() : undefined;
    const w = typeof settings?.width === 'number' && settings.width > 0 ? settings.width : 0;
    const h = typeof settings?.height === 'number' && settings.height > 0 ? settings.height : 0;
    const topBitrate = isHDVideo ? 2500000 : 1500000;

    // Avoid emitting unusable <160x90 layers (e.g. 80x60 on 320x240) while preserving
    // multi-layer simulcast on both portrait and landscape devices (HF003.1 Amendment 4).
    if (w > 0 && h > 0) {
      const longSide = Math.max(w, h);
      const shortSide = Math.min(w, h);
      const layers: Array<Record<string, any>> = [];
      if (Math.floor(longSide / 4) >= 160 && Math.floor(shortSide / 4) >= 90) {
        layers.push({ scaleResolutionDownBy: 4, maxBitrate: 150000, maxFramerate: 15 });
      }
      if (Math.floor(longSide / 2) >= 160 && Math.floor(shortSide / 2) >= 90) {
        layers.push({ scaleResolutionDownBy: 2, maxBitrate: 500000, maxFramerate: 30 });
      }
      layers.push({ scaleResolutionDownBy: 1, maxBitrate: topBitrate, maxFramerate: 30 });
      return layers;
    }

    return [
      { scaleResolutionDownBy: 4, maxBitrate: 150000, maxFramerate: 15 },
      { scaleResolutionDownBy: 2, maxBitrate: 500000, maxFramerate: 30 },
      { scaleResolutionDownBy: 1, maxBitrate: topBitrate, maxFramerate: 30 }
    ];
  }

  private sendIceDisconnectedTimer?: ReturnType<typeof setTimeout>;
  private readonly SEND_ICE_DISCONNECTED_RECOVERY_MS = WebRTCClient.parseClampedTimerMs(
    process.env.NEXT_PUBLIC_SEND_ICE_RECOVERY_MS,
    6000
  );
  private recvIceDisconnectedTimer?: ReturnType<typeof setTimeout>;
  private readonly RECV_ICE_DISCONNECTED_RECOVERY_MS = WebRTCClient.parseClampedTimerMs(
    process.env.NEXT_PUBLIC_RECV_ICE_RECOVERY_MS,
    6000
  );
  private readonly ICE_RESTART_VERIFY_MS = 2500;
  private iceRestartVerifyTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  private iceRestartInFlight: Set<string> = new Set();
  private transportDisconnectedSince: Map<string, number> = new Map();
  private deferredIceRestartTransports: Set<string> = new Set();
  private staleWsIceFallbackTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  private readonly ICE_DISCONNECTED_STALE_WS_FALLBACK_MS = WebRTCClient.parseClampedTimerMs(
    process.env.NEXT_PUBLIC_ICE_STALE_WS_FALLBACK_MS,
    8000
  );
  private prevVideoConsumerRtpState = new Map<string, { packets: number; frames: number; gapTicks: number }>();
  // Priority 2 & 3: Zombie-track (muted > 3s) & Unmuted-Only Outbound Audio Flow Watchdog
  private rawAudioMutedSince: number | null = null;
  private readonly RAW_AUDIO_MUTED_RECOVERY_MS = 3000;
  private lastAudioPacketsSent: number | null = null;
  private audioStallConsecutiveTicks = 0;
  private readonly AUDIO_STALL_THRESHOLD_TICKS = 4; // 4 x 2s = 8s of 0 new audio packets while unmuted
  private lastAudioWatchdogHealAt = 0;
  private readonly AUDIO_WATCHDOG_COOLDOWN_MS = 45000; // 45s anti-flap cooldown
  private audioWatchdogHealCount = 0;
  private readonly AUDIO_WATCHDOG_MAX_RETRIES = 3;
  private audioSelfHealInFlight = false;
  public currentIceServers: any[] = [];
  public turnCredentialsMeta: {
    ttlSeconds: number;
    issuedAt: number;
    expiresAt: number;
    refreshAfterSeconds: number;
    refreshAt: number;
  } | null = null;
  private turnRefreshTimer?: ReturnType<typeof setTimeout>;
  private turnRefreshRetryAttempts = 0;
  private readonly maxTurnRefreshRetries = 5;
  private inFlightTurnRefresh: Promise<boolean> | null = null;
  private pendingConsumes: any[] = [];
  private inFlightConsumes: Map<string, Promise<any>> = new Map();
  private inFlightConsumerResumes: Map<string, Promise<any>> = new Map();
  private producerToConsumer: Map<string, string> = new Map();
  private lastSpeakerAudioReconcileAt: Map<string, number> = new Map();
  private prevRemoteInboundRttMeasurements: Map<string, number> = new Map();
  private prevInboundPacketsByStatId: Map<string, number> = new Map();
  private prevInboundLossByStatId: Map<string, number> = new Map();
  private prevInboundActiveByStatId: Map<string, boolean> = new Map();
  private cumulativeActiveInboundLoss: number = 0;

  public getConsumerKey(producerId: string, transportId: string, generation: number = 0): string {
    return `${producerId}:${transportId}:${generation}`;
  }

  public isLocalTrack(trackOrId?: MediaStreamTrack | string | null): boolean {
    if (!trackOrId) return false;
    const id = typeof trackOrId === 'string' ? trackOrId : trackOrId.id;
    return (
      (!!this.localAudioProducer?.track && this.localAudioProducer.track.id === id) ||
      (!!this.rawAudioTrack && this.rawAudioTrack.id === id) ||
      (!!this.localScreenAudioTrack && this.localScreenAudioTrack.id === id) ||
      (!!this.localVideoProducer?.track && this.localVideoProducer.track.id === id) ||
      (!!this.localScreenTrack && this.localScreenTrack.id === id)
    );
  }
  
  // Event-Driven Consume Queue Telemetry & State
  private consumeQueue: any[] = [];
  private consumeQueueProcessing = false;
  private readonly MAX_CONSUMES_PER_BATCH = 4;
  private readonly BATCH_INTERVAL_MS = 10;
  private consumeQueueMaxDepth = 0;
  private consumeWaitTimes: number[] = [];

  // Telemetry state
  private firstAudioEmitted = false;
  private firstVideoEmitted = false;
  private iceDisconnectedTickCount = 0;

  // Camera state tracking
  public lastCameraErrorName: string | null = null;
  public lastCameraErrorMessage: string | null = null;
  public lastCameraConstraintAttempt: string | null = null;
  public cameraSwitchInProgress: boolean = false;
  public cameraStartInProgress: boolean = false;
  public cameraStartAttemptCount: number = 0;
  public cameraFallbackReachedVideoTrue: boolean = false;

  public userId: string | undefined;
  public participantId: string = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2, 15);
  public userName: string | undefined;
  public userRole: string | undefined;
  public roomName: string | undefined;
  public maxParticipants: number | undefined;
  public isWaitingRoomEnabled?: boolean;
  public sessionStatus?: string;
  public meetingInstanceId: string | null = null;
  public resumeToken: string | null = null;
  public sessionGeneration: number = 0;
  public admissionGeneration: number = 0;
  public sessionStateVersion: number = 0;
  public lastPingAt: number = 0;
  public lastPongAt: number = 0;
  public pingRtt: number = 0;
  public socketConnectTime: number = 0;
  public lastCloseCode: number = 0;
  public lastCloseReason: string = '';
  public joinSessionId: string = Math.random().toString(36).substring(2, 15);
  public joinStartTime: number = Date.now();

  public emitTelemetry(event: string, data?: any) {
    console.log(JSON.stringify({
      event,
      joinSessionId: this.joinSessionId,
      participantId: this.userId || 'unknown',
      elapsedMs: Date.now() - this.joinStartTime
    }));
  }

  public onNewConsumer?: (consumer: Consumer, userId: string, userName?: string) => void;
  public onConnectionStateChange?: (state: string) => void;
  public onSessionStatus?: (msg: any) => void;
  
  // Participant Management Callbacks
  public onUserJoined?: (user: { userId: string, participantId?: string, name: string, role: string, isMobile?: boolean, isCameraOn?: boolean, audioOnlyMode?: boolean, videoSuspendedReason?: 'network' }) => void;
  public onUserLeft?: (userId: string) => void;
  public onParticipantsList?: (participants: Array<{ userId: string, participantId: string, name: string, role: string, isMobile?: boolean, isCameraOn?: boolean, audioOnlyMode?: boolean, videoSuspendedReason?: 'network' }>, meta?: { totalParticipantCount?: number, audienceCount?: number, isLargeRoomRosterTruncated?: boolean }) => void;
  public onParticipantsQueryResult?: (res: { participants: any[], totalCount: number, filteredCount: number, offset: number, limit: number, search: string }) => void;
  public onSessionExpiredOrSlept?: (reason: 'sleep_timeout' | 'new_meeting_instance') => void;
  public degradationStage: 'normal' | 'audio_only' | 'transcript_only' | 'disconnected' = 'normal';
  public degradedSinceTimestamp: number | null = null;
  private audioUnavailableSinceTimestamp: number | null = null;
  private lastWallClockAt: number = Date.now();
  private disconnectedSince: number | null = null;
  private criticalStrikeCount: number = 0;
  private recoveryStrikeCount: number = 0;
  private manualTranscriptSurvivalMode: boolean = false;
  private manualDegradationCooldownUntil: number = 0;
  private cameraWasOnBeforeAudioOnly: boolean = false;
  private cameraWasOnBeforeTranscriptOnly: boolean = false;
  public onDegradationStageChange?: (stage: 'normal' | 'audio_only' | 'transcript_only' | 'disconnected', reason?: string) => void;
  public onCatchUpSummaryReceived?: (summary: { bullets: string[]; mentionedYou: boolean; mentionSnippets: string[]; utteranceCount: number; awayDurationSec: number; sinceTimestamp: number }) => void;
  public onRoleChanged?: (userId: string, role: string, participantId?: string) => void;
  public onAudioTrackReplaced?: () => void;
  public onCameraBackgroundStateChange?: (state: 'paused' | 'recovered' | 'failed', newTrack?: MediaStreamTrack) => void;
  private cameraPausedByMobileBackground: boolean = false;
  private mobileCameraRecoveryInProgress: boolean = false;
  
  // Collaboration Callbacks
  public onChatMessage?: (msg: any) => void;
  public onActionAck?: (ack: any) => void;
  public onReaction?: (reaction: any) => void;
  public onPollCreate?: (poll: any) => void;
  public onPollVote?: (msg: any) => void;
  public onPollEnded?: (msg: any) => void;
  public onPollHistory?: (polls: any[]) => void;
  public onMuteState?: (msg: any) => void;
  public onRemoteAudioConnectionStatus?: (msg: any) => void;
  public onCameraState?: (msg: any) => void;
  public onHandRaise?: (msg: any) => void;
  public onWaitingRoomRequest?: (msg: any) => void;
  public onChatHistory?: (messages: any[]) => void;
  public onNoteHistory?: (content: string) => void;
  public onChatCleared?: () => void;
  public onGroupPhotoCountdown?: (msg: { sessionId: string; initiatedBy?: string; initiatedByName?: string; countdownSec: number; templateId: string; posePrompt?: string; timestamp: number }) => void;
  public onGroupPhotoFrame?: (msg: { sessionId: string; participantId: string; userId?: string; name: string; role?: string; frameDataUrl: string | null; hasCamera: boolean; timestamp: number }) => void;
  public onGroupPhotoResult?: (msg: { sessionId: string; photoDataUrl: string; templateId: string; title?: string; sharedBy?: string; timestamp: number }) => void;
  
  public onForceMute?: (reason?: string) => void;
  public onForceVideoOff?: (reason?: string) => void;
  public onMicError?: (error: Error) => void;
  public audioConnectionStatus: string = 'not_started';
  public onAudioStatusChanged?: (status: string) => void;
  private audioConnectionTimeoutId?: NodeJS.Timeout;

  // Explicit User/Host Mute Intent State Machine (Single Source of Truth)
  private desiredMicMuted: boolean = true;
  private micIntentVersion: number = 0;

  public setDesiredMicMuted(muted: boolean, reason: string = 'USER_ACTION') {
    const prev = this.desiredMicMuted;
    this.desiredMicMuted = muted;
    this.micIntentVersion++;
    console.log(`[WebRTC] [MIC_INTENT_TRANSITION] prev=${prev} -> next=${muted} | Version=${this.micIntentVersion} | Reason=${reason} | UserId=${this.userId || 'self'}`);
  }

  public getDesiredMicMuted(): boolean {
    return this.desiredMicMuted;
  }

  public getMicIntentVersion(): number {
    return this.micIntentVersion;
  }

  private setAudioConnectionStatus(status: string) {
    if (this.audioConnectionStatus === status) return;
    this.audioConnectionStatus = status;
    this.onAudioStatusChanged?.(status);

    if (this.ws?.readyState === 1) {
      this.ws.send(JSON.stringify({
        type: 'audio_connection_status',
        audioConnectionStatus: status
      }));
    }
  }
  public onNoteUpdate?: (msg: any) => void;
  public onServerLoadHigh?: () => void;
  public onServerReject?: (msg: string) => void;
  public onWaitingRoomDenied?: (msg: any) => void;
  public onWaitingRoomDeniedAll?: () => void;
  public onWaitingRoomAdmittedAll?: () => void;
  public onPinnedParticipantsUpdated?: (msg: {
    pinnedParticipants: Array<{ userId: string; participantId: string; pinnedAt?: number; pinnedBy?: string }>;
    action?: string;
    targetUserId?: string;
    targetParticipantId?: string;
    actorName?: string;
  }) => void;
  public onRoomSettingsUpdated?: (settings: any, updatedBy?: string) => void;
  public onQAHistory?: (messages: any[]) => void;
  public onQAUpdated?: (msg: any) => void;
  public onECinemaUpdate?: (link: string | null) => void;
  public onECinemaAction?: (msg: any) => void;
  public onDonationStatusReceived?: (active: boolean) => void;
  public onDonationSuccessReceived?: (userId: string, name: string, amount: number, currency: string) => void;
  public onParticipantNetworkQuality?: (userId: string, quality: NetworkQualityLabel, participantId?: string, degradationMode?: string) => void;
  public onCaptionReceived?: (userId: string, name: string, text: string, isFinal: boolean, lang?: string, translations?: Record<string, string>) => void;
  private preferredCaptionLanguage: string = 'original';
  private preferredSpokenLanguage: string = 'auto';
  public onAskToUnmute?: (hostName: string) => void;
  // Screen share state callbacks
  public onScreenShareStarted?: (userId: string, producerId: string) => void;
  public onScreenShareStopped?: (userId: string, producerId: string, participantId?: string) => void;
  public onScreenSharePolicyChanged?: (mode: 'EVERYONE' | 'HOSTS_ONLY' | 'SELECTED', version: number) => void;
  public onParticipantScreenSharePermissionChanged?: (userId: string, permission: 'DEFAULT' | 'ALLOW' | 'BLOCK', version: number, targetParticipantId?: string) => void;
  public onScreenShareStoppedByHost?: (userId: string, producerId: string) => void;
  public onInitialPermissions?: (permissions: any) => void;
  public onConsumerClosed?: (producerId: string, appData: Record<string, any>) => void;
  public onParticipantPingReceived?: (ping: any) => void;
  public onPingStatus?: (status: any) => void;
  // Talking indicator
  public onActiveSpeaker?: (userIds: string[], participantIds: string[]) => void;
  // Meeting start time
  public meetingStartedAt?: number;
  public onMeetingStartedAt?: (timestamp: number) => void;
  // Recording
  public onRecordingStarted?: () => void;
  public onRecordingStopping?: () => void;
  public onRecordingStopped?: () => void;
  public onSyncPanel?: (panel: string | null) => void;
  public onVbDegraded?: (severity: 'warning' | 'emergency') => void;

  // Network monitoring
  public onNetworkQualityChange?: (quality: NetworkQualityLabel) => void;
  public onNetworkDebugSnapshot?: (snapshot: NetworkDebugSnapshot) => void;
  private networkInterval?: NodeJS.Timeout;
  private joinedAtTime: number = performance.now();
  
  // Audio-only toggle mode
  public isAudioOnlyMode: boolean = false;
  
  public networkConfig: NetworkDetectionConfig = {
    networkDetectionEnabled: true,
    poorNetworkRttMs: 300,
    poorNetworkLossPercent: 8,
    poorNetworkJitterMs: 60,
    networkWindowSize: 5,
    networkMonitorIntervalMs: 2000,
  };

  // Settings
  public isHDVideo: boolean = true;
  public isWidescreenEnabled: boolean = true;
  public isLowBandwidth: boolean = false;
  private needsRepublish: boolean = false;

  public selectedVideoInputId?: string;
  public selectedAudioInputId?: string;
  private metricsReporter = new MeetingMetricsReporter(12000);

  public reportFirstVideoRendered(): void {
    this.metricsReporter.markFirstVideoRendered((payload) => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify(payload));
      }
    });
  }

  public getDiagnostics() {
    return {
      wsState: this.ws?.readyState,
      sendTransportState: this.sendTransport?.connectionState,
      recvTransportState: this.recvTransport?.connectionState,
      iceConnectionState: this.sendTransport?.iceState || this.recvTransport?.iceState,
      reconnectAttempts: this.reconnectAttempts,
      producers: {
        audio: this.localAudioProducer ? { 
          active: true, 
          paused: this.localAudioProducer.paused, 
          closed: this.localAudioProducer.closed,
          codec: this.localAudioProducer.rtpParameters?.codecs?.[0]?.mimeType
        } : null,
        video: this.localVideoProducer ? { 
          active: true, 
          paused: this.localVideoProducer.paused, 
          closed: this.localVideoProducer.closed,
          codec: this.localVideoProducer.rtpParameters?.codecs?.[0]?.mimeType,
          payloadType: this.localVideoProducer.rtpParameters?.codecs?.[0]?.payloadType,
          codecParams: this.localVideoProducer.rtpParameters?.codecs?.[0]?.parameters,
          encodings: this.localVideoProducer.rtpParameters?.encodings
        } : null,
        screen: this.screenShareProducer ? {
          active: true,
          paused: this.screenShareProducer.paused,
          closed: this.screenShareProducer.closed,
          codec: this.screenShareProducer.rtpParameters?.codecs?.[0]?.mimeType,
          payloadType: this.screenShareProducer.rtpParameters?.codecs?.[0]?.payloadType,
          codecParams: this.screenShareProducer.rtpParameters?.codecs?.[0]?.parameters,
          encodings: this.screenShareProducer.rtpParameters?.encodings
        } : null
      },
      consumersCount: this.consumers.size,
      consumersCodecs: Array.from(this.consumers.values()).map(c => ({
        id: c.id,
        producerId: c.producerId,
        kind: c.kind,
        codec: c.rtpParameters?.codecs?.[0]?.mimeType,
        payloadType: c.rtpParameters?.codecs?.[0]?.payloadType,
        codecParams: c.rtpParameters?.codecs?.[0]?.parameters,
        paused: c.paused,
        closed: c.closed
      })),
      audioOnlyMode: this.isAudioOnlyMode,
      lastCameraStateBroadcast: this.lastCameraStateBroadcast,
      lastCameraStateReceived: this.lastCameraStateReceived,
      audioTrack: {
        readyState: this.rawAudioTrack?.readyState,
        enabled: this.rawAudioTrack?.enabled,
        muted: this.rawAudioTrack?.muted
      },
      videoProcessor: {
        active: !!this.videoProcessor,
        mode: (this.videoProcessor as any)?.mode,
        degradations: 0,
        lastDegradation: "none",
        fallbackMode: false
      },
      camera: {
        lastErrorName: this.lastCameraErrorName,
        lastErrorMessage: this.lastCameraErrorMessage,
        lastConstraintAttempt: this.lastCameraConstraintAttempt,
        selectedVideoInputId: this.selectedVideoInputId ? `${this.selectedVideoInputId.substring(0, 4)}...${this.selectedVideoInputId.substring(this.selectedVideoInputId.length - 4)}` : "default",
        cameraSwitchInProgress: this.cameraSwitchInProgress,
        cameraStartAttemptCount: this.cameraStartAttemptCount,
        fallbackReachedVideoTrue: this.cameraFallbackReachedVideoTrue
      }
    };
  }

  public setVideoInputDevice(deviceId: string) {
    this.selectedVideoInputId = deviceId;
  }
  
  public setAudioInputDevice(deviceId: string) {
    this.selectedAudioInputId = deviceId;
  }

  public lastCameraStateBroadcast?: string;
  public lastCameraStateReceived?: string;

  constructor(private roomId: string, private token: string, participantId?: string | null, public readonly isRecorderMode: boolean = false) {
    if (participantId !== undefined) {
      if (
        !participantId || 
        participantId === "pending" || 
        participantId === "ssr-placeholder" || 
        participantId === "null" || 
        participantId === "undefined"
      ) {
        console.error(`Invalid participantId provided to WebRTCClient: ${participantId}`);
        throw new Error(`Invalid participantId: ${participantId}`);
      }
      this.participantId = participantId;
      console.log(`recorder_webrtc_participant_id_used: ${this.participantId}`);
    }
  }

  public async connect() {
    this.metricsReporter.markJoinStart();
    this.onConnectionStateChange?.('connecting');
    
    // Detect mobile
    const isMobile = typeof navigator !== 'undefined' && /Mobi|Android|iPhone/i.test(navigator.userAgent);
    
    // Connect WebSocket — passing token in URL is required by backend upgrade handler
    const domain = process.env.NEXT_PUBLIC_BACKEND_DOMAIN || 'konn3ctedge.konn3ct.net';
    const isLocalPlaintextBackend = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?$/i.test(domain);
    const wsProtocol = ((typeof window !== 'undefined' && window.location.protocol === 'https:') || !isLocalPlaintextBackend) ? 'wss' : 'ws';
    const wsUrl = `${wsProtocol}://${domain}/signal?roomId=${this.roomId}&token=${this.token}&isMobile=${isMobile}&participantId=${this.participantId}`;
    this.ws = new WebSocket(wsUrl);

    this.ws.onopen = async () => {
      try {
        if (this.reconnectTimeoutId) {
          clearTimeout(this.reconnectTimeoutId);
          this.reconnectTimeoutId = undefined;
        }
        this.reconnectAttempts = 0; // Reset on success
        this.socketConnectTime = Date.now();
        this.lastPingAt = 0;
        this.lastPongAt = Date.now();

        // If we have an existing session and resumeToken, send resume_session immediately
        if (this.meetingInstanceId && this.resumeToken) {
          this.ws?.send(JSON.stringify({
            type: 'resume_session',
            meetingInstanceId: this.meetingInstanceId,
            resumeToken: this.resumeToken,
            lastSessionGeneration: this.sessionGeneration
          }));
        }

        // Keep-alive to prevent DO Load Balancer from dropping idle connections & watchdog
        if (this.pingInterval) {
          clearInterval(this.pingInterval);
          this.pingInterval = null;
        }
        if (this.statsInterval) {
          clearInterval(this.statsInterval);
          this.statsInterval = null;
        }
        this.pingInterval = setInterval(() => {
          const wallNow = Date.now();
          const wallGap = wallNow - this.lastWallClockAt;
          this.lastWallClockAt = wallNow;
          if (wallGap > 5 * 60 * 1000) {
            console.warn(`[WebRTC] System sleep/freeze detected (${Math.round(wallGap / 1000)}s). Halting silent session and prompting rejoin.`);
            this.isIntentionalDisconnect = true;
            this.disconnect();
            this.onSessionExpiredOrSlept?.('sleep_timeout');
            return;
          }
          if (this.ws?.readyState === WebSocket.OPEN) {
            const now = Date.now();
            // Watchdog: If we sent pings and haven't received a pong for >45s, socket is dead
            if (this.lastPingAt > 0 && this.lastPongAt > 0 && (now - this.lastPongAt > 45000)) {
              console.warn(`[WebRTC] Watchdog: No pong received in ${now - this.lastPongAt}ms (threshold 45000ms). Forcing reconnect.`);
              this.forceStaleSignalingReconnect('watchdog_pong_timeout');
              return;
            }
            this.lastPingAt = now;
            this.ws.send(JSON.stringify({ type: 'ping', timestamp: this.lastPingAt }));
          }
        }, 10000);

        if (typeof document !== 'undefined' && !this.isVisibilityListenerAttached) {
          document.addEventListener('visibilitychange', this.handleVisibilityChange);
          this.isVisibilityListenerAttached = true;
        }
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !this.isOnlineListenerAttached) {
          window.addEventListener('online', this.handleWindowOnline);
          this.isOnlineListenerAttached = true;
        }

        // WebRTC Client Stats Collection (Every 30s)
        this.statsInterval = setInterval(() => this.collectAndSendStats(), 30000);
      } catch (err) {
        console.error("Connection failed:", err);
        this.onConnectionStateChange?.('failed');
      }
    };

    this.ws.onmessage = async (event) => {
      let msg: any;
      try {
        msg = JSON.parse(typeof event.data === 'string' ? event.data : event.data.toString());
      } catch (e) {
        console.warn('Received non-JSON WS message, ignoring');
        return;
      }
      
      // Generic requestId error routing across all pending request queues (P01/R2)
      if ((msg.type === 'error' || msg.type === 'transportConnectError' || msg.type === 'resume_failed' || msg.type === 'consume_failed' || msg.type === 'turn_credentials_error' || msg.type.endsWith('_failed') || msg.type.endsWith('_error') || msg.type.endsWith('Error')) && msg.requestId) {
        for (const [expectType, queue] of this.pendingRequests.entries()) {
          const index = queue.findIndex(req => req.requestId === msg.requestId);
          if (index !== -1) {
            const [resolver] = queue.splice(index, 1);
            clearTimeout(resolver.timeoutId);
            const err = new Error(msg.error || msg.message || msg.reason || `Request failed with ${msg.type}`);
            (err as any).code = msg.code || msg.errorCode || msg.error || msg.reason;
            (err as any).type = msg.type;
            resolver.reject(err);
            if (queue.length === 0) {
              this.pendingRequests.delete(expectType);
            }
            return;
          }
        }
      }

      // Handle Response matching by event type
      if (this.pendingRequests.has(msg.type)) {
        const queue = this.pendingRequests.get(msg.type)!;
        if (queue.length > 0) {
          if (msg.requestId) {
            const index = queue.findIndex(req => req.requestId === msg.requestId);
            if (index !== -1) {
              const [resolver] = queue.splice(index, 1);
              clearTimeout(resolver.timeoutId);
              resolver.resolve(msg);
              if (queue.length === 0) {
                this.pendingRequests.delete(msg.type);
              }
              return;
            } else {
              console.warn('Received response for unknown requestId:', msg.requestId);
            }
          } else {
            // Fallback for requests that don't echo requestId
            const resolver = queue.shift()!;
            clearTimeout(resolver.timeoutId);
            resolver.resolve(msg);
            if (queue.length === 0) {
              this.pendingRequests.delete(msg.type);
            }
            return;
          }
        }
      }

      // Handle server-initiated events
      switch (msg.type) {
        case 'pong':
          this.lastPongAt = Date.now();
          this.clearWakePongTimer();
          if (msg.timestamp) {
            this.pingRtt = this.lastPongAt - msg.timestamp;
          }
          if (this.deferredIceRestartTransports && this.deferredIceRestartTransports.size > 0) {
            const deferredIds = Array.from(this.deferredIceRestartTransports);
            this.deferredIceRestartTransports.clear();
            for (const tid of deferredIds) {
              this.clearStaleWsIceFallbackTimer?.(tid);
              const target =
                this.sendTransport?.id === tid
                  ? this.sendTransport
                  : this.recvTransport?.id === tid
                    ? this.recvTransport
                    : null;
              if (!target) {
                this.transportDisconnectedSince?.delete(tid);
                continue;
              }
              if (target.connectionState === 'connected' || target.connectionState === 'closed') {
                this.markTransportConnectedOrClosed?.(tid);
              } else if (target.connectionState === 'disconnected' || target.connectionState === 'failed') {
                void this.restartTransportIce(target);
              }
            }
          }
          if (
            msg.inRoom === false &&
            msg.status !== 'waiting' &&
            this.sessionStatus === 'active' &&
            !this.isIntentionalDisconnect &&
            this.socketConnectTime > 0 &&
            Date.now() - this.socketConnectTime > 5000 &&
            Date.now() - this.lastEvictionReconnectAt > 5000
          ) {
            this.lastEvictionReconnectAt = Date.now();
            this.pendingMediaRepublishOnReconnect = true;
            console.warn('[WebRTC] Server pong reports participant missing from active room roster. Rejoining session cleanly...');
            this.forceStaleSignalingReconnect('evicted_from_room_roster');
          }
          break;
        case 'transportConnectError':
          if (this.pendingRequests.has('transportConnected')) {
            const queue = this.pendingRequests.get('transportConnected')!;
            if (queue.length > 0) {
              const resolver = queue.shift()!;
              clearTimeout(resolver.timeoutId);
              resolver.reject(new Error(msg.error || 'Failed to connect WebRTC transport'));
              if (queue.length === 0) {
                this.pendingRequests.delete('transportConnected');
              }
            }
          }
          break;
        case 'produce_failed':
          if (this.pendingRequests.has('produced')) {
            const queue = this.pendingRequests.get('produced')!;
            if (queue.length > 0) {
              const resolver = queue.shift()!;
              clearTimeout(resolver.timeoutId);
              resolver.reject(new Error(msg.message || msg.errorCode || 'Failed to produce media'));
              if (queue.length === 0) {
                this.pendingRequests.delete('produced');
              }
            }
          }
          break;
        case 'consume_failed':
          if (this.pendingRequests.has('consumed')) {
            const queue = this.pendingRequests.get('consumed')!;
            if (msg.requestId) {
              const index = queue.findIndex(req => req.requestId === msg.requestId);
              if (index !== -1) {
                const [resolver] = queue.splice(index, 1);
                clearTimeout(resolver.timeoutId);
                resolver.reject(new Error(`Failed to consume: ${msg.errorCode || msg.reason}`));
                if (queue.length === 0) {
                  this.pendingRequests.delete('consumed');
                }
              }
            } else if (queue.length > 0) {
              const resolver = queue.shift()!;
              clearTimeout(resolver.timeoutId);
              resolver.reject(new Error(`Failed to consume: ${msg.errorCode || msg.reason}`));
              if (queue.length === 0) {
                this.pendingRequests.delete('consumed');
              }
            }
          }
          break;
        case 'produce_failed':
          if (this.pendingRequests.has('produced')) {
            const queue = this.pendingRequests.get('produced')!;
            if (msg.requestId) {
              const index = queue.findIndex(req => req.requestId === msg.requestId);
              if (index !== -1) {
                const [resolver] = queue.splice(index, 1);
                clearTimeout(resolver.timeoutId);
                resolver.reject(new Error(msg.message || msg.errorCode || 'Failed to produce'));
                if (queue.length === 0) {
                  this.pendingRequests.delete('produced');
                }
              }
            } else if (queue.length > 0) {
              const resolver = queue.shift()!;
              clearTimeout(resolver.timeoutId);
              resolver.reject(new Error(msg.message || msg.errorCode || 'Failed to produce'));
              if (queue.length === 0) {
                this.pendingRequests.delete('produced');
              }
            }
          }
          break;
        case 'action:ack':
          this.onActionAck?.(msg);
          break;
        case 'session_status':
          if (typeof msg.sessionStateVersion === 'number') {
            const isSameWaitingVersion = msg.status === 'waiting' && this.sessionStatus === 'waiting' && msg.sessionStateVersion === this.sessionStateVersion;
            if (msg.sessionStateVersion <= this.sessionStateVersion && !isSameWaitingVersion) {
              console.warn(`[WebRTC] Ignoring stale session_status version ${msg.sessionStateVersion} (current: ${this.sessionStateVersion})`);
              return;
            }
            this.sessionStateVersion = msg.sessionStateVersion;
          }

          this.sessionStatus = msg.status;
          if (msg.userId) this.userId = msg.userId;
          if (msg.participantId) this.participantId = msg.participantId;
          if (msg.name) this.userName = msg.name;
          if (msg.role) this.userRole = msg.role;
          if (msg.roomName) this.roomName = msg.roomName;
          if (msg.meetingInstanceId) {
            if (this.meetingInstanceId && this.meetingInstanceId !== msg.meetingInstanceId) {
              console.warn(`[WebRTC] Meeting instance changed (${this.meetingInstanceId} -> ${msg.meetingInstanceId}). Prompting clean rejoin.`);
              this.isIntentionalDisconnect = true;
              this.disconnect();
              this.onSessionExpiredOrSlept?.('new_meeting_instance');
              return;
            }
            this.meetingInstanceId = msg.meetingInstanceId;
          }
          if (msg.resumeToken) this.resumeToken = msg.resumeToken;
          if (typeof msg.sessionGeneration === 'number') this.sessionGeneration = msg.sessionGeneration;
          if (typeof msg.admissionGeneration === 'number') this.admissionGeneration = msg.admissionGeneration;
          if (msg.permissions) {
             this.onInitialPermissions?.(msg.permissions);
          }
          if (msg.maxParticipants) this.maxParticipants = msg.maxParticipants;
          if (typeof msg.isWaitingRoomEnabled === 'boolean') {
            this.isWaitingRoomEnabled = msg.isWaitingRoomEnabled;
          } else if (typeof msg.bypassWaitingRoom === 'boolean') {
            this.isWaitingRoomEnabled = !msg.bypassWaitingRoom;
          }
          if (msg.settings) {
            this.onRoomSettingsUpdated?.(msg.settings, 'Server');
          }
          if (typeof msg.meetingStartedAt === 'number') {
            this.meetingStartedAt = msg.meetingStartedAt;
            this.onMeetingStartedAt?.(msg.meetingStartedAt);
          }
          this.onSessionStatus?.(msg);
          
          if (msg.status === 'denied') {
            if (this.userRole === 'host') {
              console.warn('[WebRTC] Ignoring denied status for host');
              return;
            }
            this.onConnectionStateChange?.('denied');
            this.isIntentionalDisconnect = true;
            this.disconnect();
            return;
          }
          if (msg.status === 'kicked') {
            this.onConnectionStateChange?.('kicked');
            this.isIntentionalDisconnect = true;
            this.disconnect();
            return;
          }
          if (msg.status === 'ended') {
            this.onConnectionStateChange?.('ended');
            this.isIntentionalDisconnect = true;
            this.disconnect();
            return;
          }
          if (msg.status === 'waiting') {
            this.onConnectionStateChange?.('waiting');
            return; // Don't republish yet
          }
          if (msg.status === 'active') {
            this.iceReconnectAttempts = 0;
            this.sendIceReconnectAttempts = 0;
            this.recvIceReconnectAttempts = 0;
            this.disconnectedSince = null;
            if (this.degradedSinceTimestamp && (Date.now() - this.degradedSinceTimestamp >= 15000)) {
              const sinceTs = this.degradedSinceTimestamp;
              this.degradedSinceTimestamp = null;
              setTimeout(() => this.requestCatchUpSummary(sinceTs), 1200);
            }
            this.manualTranscriptSurvivalMode = false;
            this.criticalStrikeCount = 0;
            const shouldRestoreDegradationOnHealthyResume =
              this.degradationStage === 'disconnected' || this.degradationStage === 'transcript_only';
            if (
              this.preferredCaptionLanguage &&
              this.preferredCaptionLanguage !== 'original' &&
              this.preferredCaptionLanguage !== 'off'
            ) {
              this.setCaptionLanguage(this.preferredCaptionLanguage);
            }
            if (this.preferredSpokenLanguage && this.preferredSpokenLanguage !== 'auto') {
              this.setSpokenLanguage(this.preferredSpokenLanguage);
            }
            if (this.device?.loaded) {
              // Selective reconciliation: Check if existing transports AND local audio producer are still healthy
              const expectsLocalAudio =
                !this.isRecorderMode &&
                (!!this.rawAudioTrack || !this.desiredMicMuted || this.audioConnectionStatus !== 'not_started');
              const hasHealthyLocalAudioProducer =
                !expectsLocalAudio || (!!this.localAudioProducer && !this.localAudioProducer.closed);
              const sendHealthy =
                this.isRecorderMode ||
                (!!this.sendTransport &&
                  (this.sendTransport.connectionState === 'connected' ||
                    this.sendTransport.connectionState === 'connecting' ||
                    (this.sendTransport.connectionState === 'new' && hasHealthyLocalAudioProducer)) &&
                  hasHealthyLocalAudioProducer);
              const recvHealthy =
                !!this.recvTransport &&
                (this.recvTransport.connectionState === 'connected' ||
                  this.recvTransport.connectionState === 'connecting' ||
                  this.recvTransport.connectionState === 'new');
              const requiresDeferredRepublish =
                this.pendingMediaRepublishOnReconnect &&
                ((!this.isRecorderMode && this.sendTransport?.connectionState !== 'connected') ||
                  this.recvTransport?.connectionState !== 'connected' ||
                  !hasHealthyLocalAudioProducer);
              if (!this.isRepublishing) {
                this.pendingMediaRepublishOnReconnect = false;
              } else {
                // Keep deferred republish armed so if the in-flight republish belongs to a stale
                // socket or fails mid-flight, a clean follow-up reconciliation still executes.
                this.pendingMediaRepublishOnReconnect = true;
              }

              if (msg.mediaState !== 'reset' && sendHealthy && recvHealthy && !requiresDeferredRepublish) {
                console.log("[WebRTC] Session resumed with healthy existing transports. Reconciling remote producers without duplicate republish...");
                if (shouldRestoreDegradationOnHealthyResume) {
                  this.adaptationController?.recoverFromTransientBlackout?.(performance.now());
                  this.resumePausedAudioConsumers();
                  this.restoreNetworkPausedVideo();
                  this.setDegradationStage('normal', 'Connection restored');
                }
                if (!this.isRecorderMode) {
                  if (this.localAudioProducer && !this.localAudioProducer.closed && this.rawAudioTrack?.readyState === 'live') {
                    if (this.audioConnectionTimeoutId) {
                      clearTimeout(this.audioConnectionTimeoutId);
                      this.audioConnectionTimeoutId = undefined;
                    }
                    if (this.desiredMicMuted) {
                      if (!this.localAudioProducer.paused) this.localAudioProducer.pause();
                      this.rawAudioTrack.enabled = false;
                      if (this.localAudioProducer.track) this.localAudioProducer.track.enabled = false;
                      if (this.audioConnectionStatus === 'failed' || this.audioConnectionStatus === 'reconnecting' || this.audioConnectionStatus === 'connecting') {
                        this.setAudioConnectionStatus('muted');
                      }
                    } else if (!this.localAudioProducer.paused && (this.audioConnectionStatus === 'failed' || this.audioConnectionStatus === 'reconnecting' || this.audioConnectionStatus === 'connecting')) {
                      this.setAudioConnectionStatus('connected');
                    }
                  }
                  this.sendMuteState(this.desiredMicMuted);
                }
                this.resumePausedAudioConsumers();
                if (this.isTurnCredentialExpired() || this.isTurnCredentialExpiringSoon()) {
                  this.refreshTurnCredentials().catch(() => {});
                }
                this.request('getProducers', 'producersList').then((res) => {
                  if (
                    res?.inRoom === false &&
                    !this.isIntentionalDisconnect &&
                    this.socketConnectTime > 0 &&
                    Date.now() - this.socketConnectTime > 5000 &&
                    Date.now() - this.lastEvictionReconnectAt > 5000
                  ) {
                    this.lastEvictionReconnectAt = Date.now();
                    this.pendingMediaRepublishOnReconnect = true;
                    console.warn('[WebRTC] getProducers reports participant missing from active room roster. Rejoining session cleanly...');
                    this.forceStaleSignalingReconnect('missing_from_server_roster');
                    return;
                  }
                  if (
                    !this.isRecorderMode &&
                    this.localAudioProducer &&
                    !this.localAudioProducer.closed &&
                    Array.isArray(res?.myProducerIds) &&
                    !res.myProducerIds.includes(this.localAudioProducer.id)
                  ) {
                    console.warn('[WebRTC] Local audio producer missing from server registry after reconnect. Forcing media republish...');
                    this.republishMedia().catch((err) => this.logRecoverableSignalingError('republishMedia after missing producer', err));
                    return;
                  }
                  if (res?.producers && Array.isArray(res.producers)) {
                    const sortedProducers = this.sortProducersByPriority(res.producers);
                    for (const p of sortedProducers) {
                      const existingCid = this.producerToConsumer.get(p.producerId);
                      const hasLiveConsumer = existingCid ? (this.consumers.get(existingCid) && !this.consumers.get(existingCid)!.closed) : false;
                      if (!hasLiveConsumer) {
                        this.consumeRemoteStream(p.producerId, p.participantId, p.userId, p.name, p.kind, p.appData).catch((err) => this.logRecoverableSignalingError('consumeRemoteStream on resume', err));
                      }
                    }
                  }
                }).catch((err) => this.logRecoverableSignalingError('getProducers on resume', err));
              } else {
                console.log("[WebRTC] Media state reset by server or transports interrupted. Performing selective media recovery...");
                if (this.ws && this.ws.readyState === WebSocket.OPEN) {
                  // reset_webrtc_state is sent and awaited inside republishMedia()
                }
                this.republishMedia().catch((err) => this.logRecoverableSignalingError('republishMedia on session_status active', err));
              }
              this.onConnectionStateChange?.('connected');
            } else {
              // First time active or fresh device load
              this.initializeMediasoup().then(async () => {
                if (shouldRestoreDegradationOnHealthyResume) {
                  this.setDegradationStage('normal', 'Connection restored');
                }
                // Transition to 'connected' as soon as local Mediasoup device & transports are ready
                // so the user enters the meeting stage immediately (matching Zoom / Meet / Teams)
                // while existing remote streams attach progressively in parallel batches.
                this.onConnectionStateChange?.('connected');
                try {
                  const res = await this.request('getProducers', 'producersList');
                  if (res.producers && Array.isArray(res.producers)) {
                    // Prioritize: Audio (1) -> Screen Share (2) -> Camera Video (3) -> Others (4)
                    const sortedProducers = this.sortProducersByPriority(res.producers);
                    const CONSUME_BATCH_SIZE = 4;
                    for (let i = 0; i < sortedProducers.length; i += CONSUME_BATCH_SIZE) {
                      const batch = sortedProducers.slice(i, i + CONSUME_BATCH_SIZE);
                      await Promise.allSettled(
                        batch.map((p: any) =>
                          this.consumeRemoteStream(p.producerId, p.participantId, p.userId, p.name, p.kind, p.appData)
                        )
                      );
                    }
                  }
                } catch (e) {
                  console.error("Failed to load existing producers:", e);
                }
              }).catch(err => {
                console.error("Failed to initialize mediasoup", err); 
                this.onConnectionStateChange?.('failed');
              });
            }
          }
          break;
        case 'newProducer':
          this.enqueueConsume(msg);
          break;
        case 'user_joined':
          this.onUserJoined?.(msg);
          break;
        case 'participants_list':
          this.onParticipantsList?.(msg.participants, {
            totalParticipantCount: msg.totalParticipantCount,
            audienceCount: msg.audienceCount,
            isLargeRoomRosterTruncated: msg.isLargeRoomRosterTruncated,
          });
          break;
        case 'participants_query_result':
          this.onParticipantsQueryResult?.(msg);
          break;
        case 'catchup_summary':
          this.onCatchUpSummaryReceived?.(msg);
          break;
        case 'user_left': {
          const departedPid = msg.participantId;
          const departedUid = msg.userId;
          // Clean up consumers and adaptation metadata for the departed participant
          for (const [consumerId, meta] of Array.from(this.consumerMetadata.entries())) {
            if (
              (departedPid && meta.participantId === departedPid) ||
              (departedUid && meta.userId === departedUid)
            ) {
              const c = this.consumers.get(consumerId);
              if (c) {
                try { c.close(); } catch {}
                this.consumers.delete(consumerId);
                this.producerToConsumer.delete(c.producerId);
              } else if (meta.producerId) {
                this.producerToConsumer.delete(meta.producerId);
              }
              this.unregisterConsumerMetadata(consumerId);
            }
          }
          this.onUserLeft?.(departedPid || departedUid);
          break;
        }
        case 'role_changed':
          this.onRoleChanged?.(msg.userId, msg.role, msg.participantId);
          if (msg.userId === this.userId || (msg.participantId && msg.participantId === this.userId)) {
            this.userRole = msg.role;
          }
          break;
        case 'chat':
          this.onChatMessage?.(msg);
          break;
        case 'chat_cleared':
          this.onChatCleared?.();
          break;
        case 'reaction':
          this.onReaction?.(msg);
          break;
        case 'poll_create':
          this.onPollCreate?.(msg);
          break;
        case 'poll_vote':
          this.onPollVote?.(msg);
          break;
        case 'poll_ended':
          this.onPollEnded?.(msg);
          break;
        case 'poll_history':
          this.onPollHistory?.(msg.polls);
          break;
        case 'mute_state':
          this.onMuteState?.(msg);
          break;
        case 'audio_connection_status':
          this.onRemoteAudioConnectionStatus?.(msg);
          break;
        case 'camera_state':
        this.lastCameraStateReceived = new Date().toISOString() + ' ' + JSON.stringify(msg);
        this.onCameraState?.(msg);
        break;
        case 'connection_poor':
          // Auto-Degrade to Audio-Only
          if (this.isLowBandwidth) {
            const consumer = this.consumers.get(msg.producerId);
            // DO NOT pause screen shares
            if (consumer && consumer.kind === 'video' && consumer.appData?.source !== 'screen' && !consumer.paused) {
              consumer.pause();
              console.warn("Connection poor: Paused video consumer", msg.producerId);
            }
          }
          break;
        case 'connection_recovered':
          if (this.isLowBandwidth) {
            const consumer = this.consumers.get(msg.producerId);
            if (consumer && consumer.kind === 'video' && consumer.paused) {
              consumer.resume();
              console.log("Connection recovered: Resumed video consumer", msg.producerId);
            }
          }
          break;
        case 'hand_raise':
          this.onHandRaise?.(msg);
          break;
        case 'waiting_room_request':
          this.onWaitingRoomRequest?.(msg);
          break;
        case 'waiting_room_denied':
          this.onWaitingRoomDenied?.(msg);
          break;
        case 'waiting_room_denied_all':
          this.onWaitingRoomDeniedAll?.();
          break;
        case 'waiting_room_admitted_all':
          this.onWaitingRoomAdmittedAll?.();
          break;
        case 'pinned_participants_updated':
          this.onPinnedParticipantsUpdated?.(msg);
          break;
        case 'chat_history':
          this.onChatHistory?.(msg.messages);
          break;
        case 'chat_cleared':
          this.onChatCleared?.();
          break;
        case 'poll_history':
          this.onPollHistory?.(msg.polls);
          break;
        case 'note_history':
          this.onNoteHistory?.(msg.content);
          break;
        case 'qa_history':
          this.onQAHistory?.(msg.messages);
          break;
        case 'qa_updated':
          this.onQAUpdated?.(msg);
          break;
        case 'note_history':
          this.onNoteHistory?.(msg.content);
          break;
        case 'note_update':
          this.onNoteUpdate?.(msg);
          break;
        case 'ecinema_action':
          this.onECinemaAction?.(msg);
          break;
        case 'screen_share_stopped': {
          const isSelf = (msg.participantId && msg.participantId === this.participantId) || 
                         (msg.userId && msg.userId === this.userId);
          if (isSelf && (this.screenShareProducer || this.localScreenTrack)) {
            this.stopScreenShareProducer({ serverAlreadyClosed: true });
          }
          if (msg.producerId) {
            for (const [consumerId, consumer] of Array.from(this.consumers.entries())) {
              if (consumer.producerId === msg.producerId) {
                try { consumer.close(); } catch {}
                this.consumers.delete(consumerId);
                this.unregisterConsumerMetadata(consumerId);
              }
            }
            this.producerToConsumer.delete(msg.producerId);
          }
          this.onScreenShareStopped?.(msg.userId, msg.producerId, msg.participantId);
          break;
        }
        case 'producer_closed': {
          // The remote producer was closed — clean up our local consumer and adaptation metadata
          let closedConsumerId = msg.consumerId;
          for (const [consumerId, consumer] of Array.from(this.consumers.entries())) {
            if (consumerId === msg.consumerId || (msg.producerId && consumer.producerId === msg.producerId)) {
              closedConsumerId = consumerId;
              try { consumer.close(); } catch {}
              this.consumers.delete(consumerId);
              this.producerToConsumer.delete(consumer.producerId);
              this.unregisterConsumerMetadata(consumerId);
            }
          }
          if (closedConsumerId) {
            this.unregisterConsumerMetadata(closedConsumerId);
          }
          if (msg.producerId) {
            this.producerToConsumer.delete(msg.producerId);
          }
          this.onConsumerClosed?.(msg.producerId, { ...(msg.appData || {}), consumerId: closedConsumerId });
          break;
        }
        case 'active_speaker':
          this.onActiveSpeaker?.(msg.userIds, msg.participantIds || []);
          this.reconcileMissingSpeakerAudio(msg.userIds || [], msg.participantIds || []);
          break;
        case 'meeting_started_at':
          if (typeof msg.meetingStartedAt === 'number') {
            this.meetingStartedAt = msg.meetingStartedAt;
            this.onMeetingStartedAt?.(msg.meetingStartedAt);
          }
          break;
        case 'server_load_high':
          this.onServerLoadHigh?.();
          break;
        case 'error':
          if (msg.message && msg.message.includes("Maximum number of active cameras")) {
            this.onServerReject?.(msg.message);
          }
          if (msg.message && (msg.message.includes("Microphones are locked") || msg.message.includes("Cameras are locked"))) {
            if (this.pendingRequests.has('produced')) {
              const queue = this.pendingRequests.get('produced')!;
              while (queue.length > 0) {
                const resolver = queue.shift()!;
                clearTimeout(resolver.timeoutId);
                resolver.reject(new Error(msg.message));
              }
              this.pendingRequests.delete('produced');
            }
          }
          break;
        case 'ask_to_unmute':
          this.onAskToUnmute?.(msg.hostName);
          break;
        case 'force_mute':
          this.onForceMute?.(msg.reason);
          break;
        case 'force_video_off':
          this.onForceVideoOff?.(msg.reason);
          break;
        case 'room_settings_updated':
          this.onRoomSettingsUpdated?.(msg.settings, msg.updatedBy);
          break;
        case 'screen_share_policy_changed':
          this.onScreenSharePolicyChanged?.(msg.mode, msg.version);
          break;
        case 'participant_screen_share_permission_changed':
          this.onParticipantScreenSharePermissionChanged?.(msg.targetUserId, msg.permission, msg.version, msg.targetParticipantId);
          break;
        case 'screen_share_stopped':
          // Existing handling might be generic, but we explicitly handle host stops
          this.onScreenShareStoppedByHost?.(msg.userId, msg.producerId);
          break;
        case 'PARTICIPANT_PING':
          this.onParticipantPingReceived?.(msg);
          break;
        case 'PING_STATUS':
          this.onPingStatus?.(msg);
          break;
        case 'ecinema_update':
          this.onECinemaUpdate?.(msg.link);
          break;
        case 'network_quality':
          this.onParticipantNetworkQuality?.(msg.userId, msg.quality, msg.participantId, msg.degradationMode);
          break;
        case 'caption':
          this.onCaptionReceived?.(msg.userId, msg.name, msg.text, msg.isFinal, msg.lang, msg.translations);
          break;
        case 'donation_status':
          this.onDonationStatusReceived?.(msg.active);
          break;
        case 'donation_success':
          this.onDonationSuccessReceived?.(msg.userId, msg.name, msg.amount, msg.currency);
          break;
        case 'recording_started':
          this.onRecordingStarted?.();
          break;
        case 'recording_stopping':
          this.onRecordingStopping?.();
          break;
        case 'recording_stopped':
          this.onRecordingStopped?.();
          break;
        case 'sync_panel':
          this.onSyncPanel?.(msg.panel);
          break;
        case 'group_photo_countdown':
          this.onGroupPhotoCountdown?.(msg);
          break;
        case 'group_photo_frame':
          this.onGroupPhotoFrame?.(msg);
          break;
        case 'group_photo_result':
          this.onGroupPhotoResult?.(msg);
          break;
      }
    };

    this.ws.onerror = (err) => {
      if (this.isIntentionalDisconnect || this.reconnectAttempts < this.maxReconnectAttempts) {
        console.warn('[WebRTC] Transient WebSocket error during active/recovering session:', err);
      } else {
        console.error('WebSocket Error:', err);
      }
    };

    this.ws.onclose = (event: CloseEvent) => {
      if (this.pingInterval) clearInterval(this.pingInterval);
      if (this.statsInterval) clearInterval(this.statsInterval);
      this.clearWakePongTimer();
      this.lastCloseCode = event.code;
      this.lastCloseReason = event.reason;
      console.log(`[WebRTC] Signaling socket closed (code=${event.code}, reason="${event.reason}", intentional=${this.isIntentionalDisconnect})`);
      this.pendingRequests.forEach((queue, expectType) => {
        queue.forEach(req => {
          clearTimeout(req.timeoutId);
          req.reject(new Error(`Signaling socket closed before receiving ${expectType}`));
        });
      });
      this.pendingRequests.clear();
      this.inFlightConsumes.clear();

      if (!this.isIntentionalDisconnect) {
        if (!this.disconnectedSince) this.disconnectedSince = Date.now();
        if (!this.degradedSinceTimestamp) this.degradedSinceTimestamp = Date.now();
        this.audioUnavailableSinceTimestamp = this.audioUnavailableSinceTimestamp || Date.now();
        this.setDegradationStage('disconnected', 'Connection interrupted — holding your seat');
        this.onConnectionStateChange?.('reconnecting');
        this.attemptReconnect();
      }
    };
  }

  private attemptReconnect() {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      console.error('Max reconnect attempts reached. Giving up.');
      this.onConnectionStateChange?.('failed');
      return;
    }

    this.reconnectAttempts++;
    const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts), 10000); // Max 10s backoff
    console.log(`Reconnecting signaling in ${delay}ms (Attempt ${this.reconnectAttempts})...`);
    
    if (this.reconnectTimeoutId) {
      clearTimeout(this.reconnectTimeoutId);
      this.reconnectTimeoutId = undefined;
    }
    this.reconnectTimeoutId = setTimeout(() => {
      this.reconnectTimeoutId = undefined;
      this.connect();
    }, delay);
  }

  public manualReconnect(): Promise<void> {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
    if (this.statsInterval) {
      clearInterval(this.statsInterval);
      this.statsInterval = null;
    }
    this.clearWakePongTimer();
    this.manualTranscriptSurvivalMode = false;
    this.criticalStrikeCount = 0;
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onmessage = null;
        this.ws.onerror = null;
        this.ws.onclose = null;
        this.ws.close();
      } catch {}
      this.ws = null;
    }
    if (this.reconnectTimeoutId) {
      clearTimeout(this.reconnectTimeoutId);
      this.reconnectTimeoutId = undefined;
    }
    if (this.turnRefreshTimer) {
      clearTimeout(this.turnRefreshTimer);
      this.turnRefreshTimer = undefined;
    }
    this.inFlightTurnRefresh = null;
    this.reconnectAttempts = 0;
    this.iceReconnectAttempts = 0;
    this.sendIceReconnectAttempts = 0;
    this.recvIceReconnectAttempts = 0;
    this.pendingMediaRepublishOnReconnect = false;
    this.isIntentionalDisconnect = false;
    this.onConnectionStateChange?.('connecting');
    return this.connect();
  }

  public isMediasoupDeviceLoaded(): boolean {
    return Boolean(this.device?.loaded);
  }

  private getWsOpenState(): number {
    return typeof WebSocket !== 'undefined' && typeof WebSocket.OPEN === 'number' ? WebSocket.OPEN : 1;
  }

  private getWsClosedState(): number {
    return typeof WebSocket !== 'undefined' && typeof WebSocket.CLOSED === 'number' ? WebSocket.CLOSED : 3;
  }

  private isSignalingOfflineOrReconnecting(): boolean {
    const openState = this.getWsOpenState();
    if (this.ws && this.ws.readyState !== openState) {
      return true;
    }
    if (!this.ws && (this.reconnectTimeoutId !== undefined || this.disconnectedSince !== null)) {
      return true;
    }
    return false;
  }

  private ensureSignalingReconnectScheduled() {
    if (this.isIntentionalDisconnect) return;
    const hasActiveSessionContext = this.ws !== null || this.disconnectedSince !== null;
    const wsClosed = !this.ws || this.ws.readyState === this.getWsClosedState();
    if (
      hasActiveSessionContext &&
      wsClosed &&
      !this.reconnectTimeoutId &&
      this.reconnectAttempts < this.maxReconnectAttempts
    ) {
      if (!this.disconnectedSince) this.disconnectedSince = Date.now();
      this.onConnectionStateChange?.('reconnecting');
      this.attemptReconnect();
    }
  }

  private expediteSignalingReconnectIfOffline(reason: string) {
    if (this.isIntentionalDisconnect) return;
    const wsClosedOrMissing = !this.ws || this.ws.readyState === this.getWsClosedState();
    if (!wsClosedOrMissing || !this.reconnectTimeoutId) return;
    const now = Date.now();
    if (now - (this.lastExpeditedReconnectAt || 0) < 1500) return;
    this.lastExpeditedReconnectAt = now;
    clearTimeout(this.reconnectTimeoutId);
    this.reconnectTimeoutId = setTimeout(() => {
      this.reconnectTimeoutId = undefined;
      if (!this.isIntentionalDisconnect) {
        this.connect();
      }
    }, 50);
    console.log(`[WebRTC] Expediting signaling reconnect (${reason})...`);
  }

  private handleWindowOnline = () => {
    this.expediteSignalingReconnectIfOffline('window_online');
  };

  private clearWakePongTimer() {
    if (this.wakePongTimer) {
      clearTimeout(this.wakePongTimer);
      this.wakePongTimer = undefined;
    }
  }

  private sendWakePingWithTimeout() {
    this.clearWakePongTimer();
    if (!this.ws || this.ws.readyState !== this.getWsOpenState()) return;
    const pingSentAt = Date.now();
    this.lastPingAt = pingSentAt;
    try {
      this.ws.send(JSON.stringify({ type: 'ping', timestamp: pingSentAt }));
    } catch {
      this.forceStaleSignalingReconnect('wake_ping_send_failed');
      return;
    }
    const timeoutMs = this.WAKE_PONG_TIMEOUT_MS ?? 5000;
    this.wakePongTimer = setTimeout(() => {
      this.wakePongTimer = undefined;
      if (this.isIntentionalDisconnect) return;
      if (this.lastPongAt < pingSentAt) {
        console.warn(`[WebRTC] No pong received within ${timeoutMs}ms of wake/membership check. Forcing clean reconnect...`);
        this.pendingMediaRepublishOnReconnect = true;
        this.forceStaleSignalingReconnect('wake_pong_timeout');
      }
    }, timeoutMs);
  }

  public verifyRoomMembership() {
    const connectTime = this.socketConnectTime || 0;
    const lastEvict = this.lastEvictionReconnectAt || 0;
    if (
      this.isIntentionalDisconnect ||
      this.sessionStatus !== 'active' ||
      !this.ws ||
      this.ws.readyState !== this.getWsOpenState() ||
      (connectTime > 0 && Date.now() - connectTime <= 5000) ||
      Date.now() - lastEvict <= 5000
    ) {
      return;
    }
    this.sendWakePingWithTimeout();
  }

  private forceStaleSignalingReconnect(reason: string) {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
    if (this.statsInterval) {
      clearInterval(this.statsInterval);
      this.statsInterval = null;
    }
    this.clearWakePongTimer();
    this.pendingRequests?.forEach((queue, expectType) => {
      queue.forEach(req => {
        clearTimeout(req.timeoutId);
        req.reject(new Error(`Signaling socket closed before receiving ${expectType}`));
      });
    });
    this.pendingRequests?.clear();
    this.inFlightConsumes?.clear();

    if (this.ws) {
      const staleWs = this.ws;
      try {
        staleWs.onopen = null;
        staleWs.onmessage = null;
        staleWs.onerror = null;
        staleWs.onclose = null;
      } catch {}
      this.ws = null;
      try {
        staleWs.close();
      } catch {}
    }

    if (!this.isIntentionalDisconnect) {
      if (!this.disconnectedSince) this.disconnectedSince = Date.now();
      if (!this.degradedSinceTimestamp) this.degradedSinceTimestamp = Date.now();
      this.audioUnavailableSinceTimestamp = this.audioUnavailableSinceTimestamp || Date.now();
      this.setDegradationStage?.('disconnected', 'Connection interrupted — holding your seat');
      console.warn(`[WebRTC] Forced stale signaling socket detach (${reason}); scheduling immediate reconnect.`);
      this.ensureSignalingReconnectScheduled();
    }
  }

  private request(sendType: string, expectType: string, payload: any = {}): Promise<any> {
    const requestId = payload.requestId || Math.random().toString(36).substring(2, 15);
    if (!payload.requestId) payload.requestId = requestId;

    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        return reject(new Error('WebSocket is not connected'));
      }
      
      const timeoutId = setTimeout(() => {
        if (this.pendingRequests.has(expectType)) {
          const queue = this.pendingRequests.get(expectType)!;
          const index = queue.findIndex(req => req.resolve === resolve);
          if (index !== -1) {
            queue.splice(index, 1);
            reject(new Error(`Timeout waiting for ${expectType}`));
            if (queue.length === 0) {
              this.pendingRequests.delete(expectType);
            }
          }
        }
      }, 10000);

      if (!this.pendingRequests.has(expectType)) {
        this.pendingRequests.set(expectType, []);
      }
      this.pendingRequests.get(expectType)!.push({ resolve, reject, timeoutId, requestId });

      this.ws.send(JSON.stringify({
        type: sendType,
        ...payload
      }));
    });
  }

  // --- Collaboration Methods ---
  
  public sendChatMessage(message: string, targetUserId?: string, fileUrl?: string, clientEventId?: string): string {
    const eventId = clientEventId || crypto.randomUUID();
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'chat', message, targetUserId, fileUrl, clientEventId: eventId }));
    }
    return eventId;
  }

  public sendClearChat() {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'clear_chat' }));
    }
  }

  public changeUserRole(userId: string, newRole: string) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'change_role', userId, newRole }));
    }
  }

  public admitAllUsers() {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'admit_all' }));
    }
  }

  public denyAllUsers() {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'deny_all' }));
    }
  }

  public updateRoomSettings(settings: { micLocked?: boolean, videoLocked?: boolean, chatLocked?: boolean, bypassWaitingRoom?: boolean }) {
    this.sendUpdateRoomSettings(settings);
  }

  public forceMuteUser(userId?: string, target?: 'all' | 'all_except_presenters' | 'all_except_hosts') {
    if (this.ws?.readyState === WebSocket.OPEN) {
      const finalTarget = target || (userId ? 'specific' : 'all');
      this.ws.send(JSON.stringify({ type: 'force_mute', userId, target: finalTarget }));
    }
  }

  public askToUnmute(userId: string) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'ask_to_unmute', userId }));
    }
  }

  public forceVideoOffUser(userId?: string) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'force_video_off', userId }));
    }
  }

  public askQuestion(question: string, isAnonymous: boolean) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'ask_question', question, isAnonymous }));
    }
  }

  public upvoteQuestion(questionId: string) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'upvote_question', questionId }));
    }
  }

  public answerQuestion(questionId: string, answerText: string) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'answer_question', questionId, answerText }));
    }
  }

  public deleteQuestion(questionId: string) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'delete_question', questionId }));
    }
  }

  public sendReaction(reaction: string, clientEventId?: string): string {
    const eventId = clientEventId || crypto.randomUUID();
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'reaction', reaction, clientEventId: eventId }));
    }
    return eventId;
  }

  public sendNoteUpdate(content: string) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'note_update', content }));
    }
  }

  public sendECinemaAction(action: 'play' | 'pause', time?: number) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'ecinema_action', action, time }));
    }
  }

  public createPoll(pollId: string, question: string, options: any[]) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'poll_create', pollId, question, options }));
    }
  }

  public votePoll(pollId: string, optionId: string) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'poll_vote', pollId, optionId }));
    }
  }

  public endPoll(pollId: string) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'end_poll', pollId }));
    }
  }

  public sendMuteState(isMuted: boolean, clientEventId?: string): string {
    const eventId = clientEventId || crypto.randomUUID();
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'mute_state', isMuted, clientEventId: eventId }));
    }
    return eventId;
  }

  public sendCameraState(isCameraOn: boolean, audioOnlyMode: boolean = false, videoSuspendedReason?: 'network', clientEventId?: string): string {
    const eventId = clientEventId || crypto.randomUUID();
    if (this.ws?.readyState === WebSocket.OPEN) {
      const payload = { type: 'camera_state', isCameraOn, audioOnlyMode, videoSuspendedReason, clientEventId: eventId };
      this.lastCameraStateBroadcast = new Date().toISOString() + ' ' + JSON.stringify(payload);
      this.ws.send(JSON.stringify(payload));
    }
    return eventId;
  }

  public sendHandRaise(isHandRaised: boolean, clientEventId?: string): string {
    const eventId = clientEventId || crypto.randomUUID();
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'hand_raise', isHandRaised, clientEventId: eventId }));
    }
    return eventId;
  }

  public sendLowerHand(targetUserId: string, targetParticipantId?: string) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'lower_hand', targetUserId, targetParticipantId }));
    }
  }

  public sendLowerAllHands() {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'lower_all_hands' }));
    }
  }

  public sendPinParticipant(targetUserId: string, targetParticipantId?: string) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'pin_participant', targetUserId, targetParticipantId }));
    }
  }

  public sendUnpinParticipant(targetUserId: string, targetParticipantId?: string) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'unpin_participant', targetUserId, targetParticipantId }));
    }
  }

  public sendClearPinnedParticipants() {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'clear_pinned_participants' }));
    }
  }

  public admitUser(userId: string) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'admit_user', userId }));
    }
  }

  public admitAll() {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'admit_all' }));
    }
  }

  public denyUser(userId: string) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'deny_user', userId }));
    }
  }

  public sendLeaveMeeting() {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'leave_meeting' }));
    }
  }

  public sendChangeRole(userId: string, newRole: string) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'change_role', userId, newRole }));
    }
  }

  public async getRouterRtpCapabilities() {
    console.log('[WebRTC] Requesting Router RTP Capabilities from server...');
    const res = await this.request('getRouterRtpCapabilities', 'routerCapabilities');
    console.log('[WebRTC] Received Router RTP Capabilities:', res.rtpCapabilities);
    return res.rtpCapabilities;
  }

  public async createDevice() {
    console.log('[WebRTC] Creating Mediasoup Device...');
    const routerRtpCapabilities = await this.getRouterRtpCapabilities();
    const mediasoupClient = await import('mediasoup-client');
    this.device = new mediasoupClient.Device();
    await this.device.load({ routerRtpCapabilities });
    console.log('[WebRTC] Mediasoup Device loaded successfully. Client RTP Capabilities:', this.device.rtpCapabilities);
  }

  public async initializeMediasoup() {
    console.log('[WebRTC] Initiating WebRTC connection flow...');
    await this.createDevice();

    if (!this.device) throw new Error("Device not initialized");

    if (!this.isRecorderMode) {
      // 1. Create Send Transport
      console.log('[WebRTC] Requesting Send Transport creation...');
      const sendTransportData = await this.request('createWebRtcTransport', 'transportCreated', { direction: 'send' });
      console.log('[WebRTC] Send Transport created on server:', sendTransportData.transportParams.id);
      this.extractAndScheduleTurnRefresh(sendTransportData);
      this.sendTransport = this.device.createSendTransport(sendTransportData.transportParams);

      this.sendTransport.on('connect', async ({ dtlsParameters }: any, callback: any, errback: any) => {
        console.log('[WebRTC] Send Transport connecting with DTLS parameters...');
        try {
          await this.request('connectWebRtcTransport', 'transportConnected', {
            transportId: this.sendTransport!.id,
            dtlsParameters
          });
          console.log('[WebRTC] Send Transport connected successfully!');
          callback();
        } catch (error: any) {
          console.error('[WebRTC] Send Transport connect error:', error);
          errback(error);
        }
      });

      this.sendTransport.on('produce', async ({ kind, rtpParameters, appData }: any, callback: any, errback: any) => {
        const isAudioMic = kind === 'audio' && (appData as any)?.source !== 'screen-audio';
        const shouldStartPaused = isAudioMic ? this.desiredMicMuted : false;
        console.log(`[WebRTC] Producing local media (${kind}, source: ${(appData as any)?.source || 'unknown'}, paused: ${shouldStartPaused})...`);
        try {
          const { id } = await this.request('produce', 'produced', {
            transportId: this.sendTransport!.id,
            kind,
            rtpParameters,
            appData, // Forward source tag ('camera' | 'screen' | 'mic') to server
            paused: shouldStartPaused
          });
          console.log(`[WebRTC] Producer created on server. Producer ID: ${id} (paused: ${shouldStartPaused})`);
          callback({ id });
        } catch (error: any) {
          console.error(`[WebRTC] Produce error (${kind}):`, error);
          errback(error);
        }
      });

      this.sendTransport.on('connectionstatechange', (state: any) => {
        console.log(`[WebRTC] Send Transport ICE State changed to: ${state}`);
        if (state === 'connected') {
          this.sendIceReconnectAttempts = 0;
          if (!this.recvTransport || this.recvTransport.connectionState === 'connected') {
            this.iceReconnectAttempts = 0;
          }
          this.clearSendTransportDisconnectedRecovery();
          this.markTransportConnectedOrClosed(this.sendTransport?.id, true);
          this.expediteSignalingReconnectIfOffline?.('send_transport_connected');
        } else if (state === 'disconnected') {
          console.warn('[WebRTC] Send Transport ICE State disconnected. Scheduling 6s ICE restart recovery...');
          this.scheduleSendTransportDisconnectedRecovery(this.sendTransport);
        } else if (state === 'failed') {
          this.clearSendTransportDisconnectedRecovery();
          const logFn = this.iceReconnectAttempts < this.maxIceReconnectAttempts ? console.warn : console.error;
          logFn('[WebRTC] Send Transport connection failed! (Possible firewall/UDP port issue). Triggering ICE recovery...');
          this.restartTransportIce(this.sendTransport);
        } else if (state === 'closed') {
          this.clearSendTransportDisconnectedRecovery();
          this.markTransportConnectedOrClosed(this.sendTransport?.id);
        }
      });
    }

    // 4. Create Receive Transport
    console.log('[WebRTC] Requesting Receive Transport creation...');
    const recvTransportData = await this.request('createWebRtcTransport', 'transportCreated', { direction: 'recv' });
    console.log('[WebRTC] Receive Transport created on server:', recvTransportData.transportParams.id);
    this.extractAndScheduleTurnRefresh(recvTransportData);
    this.recvTransport = this.device.createRecvTransport(recvTransportData.transportParams);

    this.recvTransport.on('connect', async ({ dtlsParameters }: any, callback: any, errback: any) => {
      console.log('[WebRTC] Receive Transport connecting with DTLS parameters...');
      try {
        await this.request('connectWebRtcTransport', 'transportConnected', {
          transportId: this.recvTransport!.id,
          dtlsParameters
        });
        console.log('[WebRTC] Receive Transport connected successfully!');
        callback();
      } catch (error: any) {
        console.error('[WebRTC] Receive Transport connect error:', error);
        errback(error);
      }
    });

    this.recvTransport.on('connectionstatechange', (state: any) => {
      console.log(`[WebRTC] Receive Transport ICE State changed to: ${state}`);
      if (state === 'connected') {
        this.recvIceReconnectAttempts = 0;
        if (!this.sendTransport || this.sendTransport.connectionState === 'connected') {
          this.iceReconnectAttempts = 0;
        }
        this.clearRecvTransportDisconnectedRecovery();
        this.markTransportConnectedOrClosed(this.recvTransport?.id, true);
        this.expediteSignalingReconnectIfOffline?.('recv_transport_connected');
      } else if (state === 'disconnected') {
        console.warn('[WebRTC] Receive Transport ICE State disconnected. Scheduling 6s ICE restart recovery...');
        this.scheduleRecvTransportDisconnectedRecovery(this.recvTransport);
      } else if (state === 'failed') {
        this.clearRecvTransportDisconnectedRecovery();
        const logFn = this.iceReconnectAttempts < this.maxIceReconnectAttempts ? console.warn : console.error;
        logFn('[WebRTC] Receive Transport connection failed! (Possible firewall/UDP port issue). Triggering ICE restart...');
        this.restartTransportIce(this.recvTransport);
      } else if (state === 'closed') {
        this.clearRecvTransportDisconnectedRecovery();
        this.markTransportConnectedOrClosed(this.recvTransport?.id);
      }
    });

    // 5. Drain any queued consume requests that arrived while initializing
    if (this.pendingConsumes.length > 0) {
      console.log(`[WebRTC] Draining ${this.pendingConsumes.length} queued consume requests...`);
      for (const req of this.pendingConsumes) {
        this.consumeRemoteStream(req.producerId, req.producerParticipantId, req.producerUserId, req.userName, req.kind, req.appData).catch(console.error);
      }
      this.pendingConsumes = [];
    }

    this.startNetworkMonitor();
  }

  public stopNetworkMonitor() {
    if (this.networkInterval) {
      clearInterval(this.networkInterval);
      this.networkInterval = undefined;
    }
    // Clear states
    (this as any).pendingCandidate = undefined;
    (this as any).pendingStreak = 0;
    this.lastMonitorPacketsRecv = null;
    this.lastBroadcastedNetworkLabel = undefined;
    this.lastBroadcastedDegradationStage = undefined;
    this.lastBroadcastedNetworkAt = 0;
    console.log('[WebRTC] network_monitor_stopped');
    console.log('[WebRTC] network_quality_state_cleared');
    this.broadcastNetworkLabelChange('good');
  }

  public updateNetworkConfig(newConfig: NetworkDetectionConfig) {
    const oldConfig = this.networkConfig;
    this.networkConfig = { ...newConfig };
    console.log('[WebRTC] network_detection_config_updated', this.networkConfig);

    if (!this.networkConfig.networkDetectionEnabled) {
      if (oldConfig.networkDetectionEnabled) {
        console.log('[WebRTC] network_detection_disabled');
        this.stopNetworkMonitor();
      }
      return;
    }

    if (!oldConfig.networkDetectionEnabled) {
      console.log('[WebRTC] network_detection_enabled');
    }

    // Restart if intervals or window changed, or if it was just enabled
    if (
      !oldConfig.networkDetectionEnabled ||
      oldConfig.networkMonitorIntervalMs !== this.networkConfig.networkMonitorIntervalMs ||
      oldConfig.networkWindowSize !== this.networkConfig.networkWindowSize ||
      oldConfig.poorNetworkRttMs !== this.networkConfig.poorNetworkRttMs ||
      oldConfig.poorNetworkLossPercent !== this.networkConfig.poorNetworkLossPercent ||
      oldConfig.poorNetworkJitterMs !== this.networkConfig.poorNetworkJitterMs
    ) {
      console.log('[WebRTC] network_monitor_restarted_with_new_config', this.networkConfig);
      this.startNetworkMonitor();
    }
  }

  private resumeConsumerOnServer(consumerId: string): Promise<any> {
    if (!this.inFlightConsumerResumes) {
      this.inFlightConsumerResumes = new Map();
    }
    const existing = this.inFlightConsumerResumes.get(consumerId);
    if (existing) {
      return existing;
    }
    const basePromise = this.request('resume', 'resumed', { consumerId });
    const cleanup = () => {
      this.inFlightConsumerResumes?.delete(consumerId);
    };
    basePromise.then(cleanup, cleanup);
    this.inFlightConsumerResumes.set(consumerId, basePromise);
    return basePromise;
  }

  public setConsumerPauseReason(
    consumerId: string, 
    reason: 'NETWORK' | 'PRODUCER' | 'POLICY' | 'USER' | 'VISIBILITY', 
    isPaused: boolean,
    skipSignaling: boolean = false
  ) {
    let reasons = this.consumerPauseReasons.get(consumerId);
    if (!reasons) {
      reasons = new Set();
      this.consumerPauseReasons.set(consumerId, reasons);
    }

    if (isPaused) {
      reasons.add(reason);
    } else {
      reasons.delete(reason);
    }

    const consumer = this.consumers.get(consumerId);
    if (!consumer || consumer.closed) return;

    const shouldBePaused = reasons.size > 0;
    if (shouldBePaused && !consumer.paused) {
      consumer.pause();
      if (!skipSignaling) {
        this.request('pause_consumer', 'consumer_paused', { consumerId }).catch((err) => this.logRecoverableSignalingError(`pause_consumer(${consumerId})`, err));
      }
    } else if (!shouldBePaused && consumer.paused) {
      if (skipSignaling) {
        consumer.resume();
      } else {
        this.resumeConsumerOnServer(consumerId).then(() => {
          consumer.resume();
        }).catch((err) => this.logRecoverableSignalingError(`resume(${consumerId})`, err));
      }
    }
  }

  public registerConsumerMetadata(meta: ConsumerMetadata) {
    this.consumerMetadata.set(meta.consumerId, meta);
  }

  public unregisterConsumerMetadata(consumerId: string) {
    this.consumerMetadata.delete(consumerId);
    this.consumerPauseReasons.delete(consumerId);
    this.adaptationController.removeConsumer(consumerId);
  }

  public updateConsumerVisibility(consumerId: string, isVisible: boolean) {
    const meta = this.consumerMetadata.get(consumerId);
    if (meta) {
      meta.isVisibleOnScreen = isVisible;
    }
  }

  private reconcileMissingSpeakerAudio(userIds: string[], participantIds: string[]) {
    if (!this.device?.loaded || !this.recvTransport || this.recvTransport.closed || this.isRepublishing || this.isIntentionalDisconnect) {
      return;
    }
    const now = Date.now();
    let needsReconcile = false;

    const allSpeakers = [...new Set([...(participantIds || []), ...(userIds || [])])];
    for (const speakerId of allSpeakers) {
      if (!speakerId || speakerId === this.participantId || speakerId === this.userId) continue;

      let hasActiveAudioConsumer = false;
      for (const [, meta] of this.consumerMetadata.entries()) {
        if (meta.kind === 'audio' && (meta.participantId === speakerId || meta.userId === speakerId)) {
          const c = this.consumers.get(meta.consumerId);
          if (c && !c.closed) {
            hasActiveAudioConsumer = true;
            break;
          }
        }
      }

      if (!hasActiveAudioConsumer) {
        const lastAttempt = this.lastSpeakerAudioReconcileAt.get(speakerId) || 0;
        if (now - lastAttempt >= 5000) {
          this.lastSpeakerAudioReconcileAt.set(speakerId, now);
          needsReconcile = true;
        }
      }
    }

    if (needsReconcile) {
      console.warn(`[WebRTC] Detected active speaker without local audio consumer. Reconciling producers...`);
      this.request('getProducers', 'producersList').then((res) => {
        if (res?.producers) {
          for (const p of res.producers) {
            const existingCid = this.producerToConsumer.get(p.producerId);
            const hasLiveConsumer = existingCid ? (this.consumers.get(existingCid) && !this.consumers.get(existingCid)!.closed) : false;
            if (!hasLiveConsumer) {
              this.consumeRemoteStream(p.producerId, p.participantId, p.userId, p.name, p.kind, p.appData).catch(console.error);
            }
          }
        }
      }).catch(() => {});
    }
  }

  public updateActiveSpeaker(userId: string) {
    for (const [, meta] of this.consumerMetadata.entries()) {
      meta.isActiveSpeaker = (meta.userId === userId);
    }
  }

  private startNetworkMonitor() {
    this.stopNetworkMonitor();
    
    if (!this.networkConfig.networkDetectionEnabled) {
      console.log('[WebRTC] Network detection is disabled, skipping startNetworkMonitor.');
      return;
    }
    
    console.log('[WebRTC] network_monitor_started_adaptive', this.networkConfig);

    this.networkInterval = setInterval(async () => {
      if (!this.sendTransport && !this.recvTransport) return;
      
      try {
        const now = performance.now();
        let candidatePairRtt = 0;
        let freshAudioRemoteRtt = 0;
        let freshAnyRemoteRtt = 0;
        let activeAudioJitter = 0;
        let hasActiveAudioJitter = false;
        let activeVideoJitter = 0;
        let freshRemoteJitter = 0;
        let bytesSent = 0;
        let bytesRecv = 0;
        let packetsSent = 0;
        let audioPacketsSent: number | null = null;
        let packetsRecv = 0;
        let inboundLoss = 0;
        let outboundLoss = 0;
        let framesDropped = 0;
        let framesEncoded = 0;
        let availableOutgoingBitrate: number | null = null;
        const sendState = this.sendTransport?.connectionState;
        const recvState = this.recvTransport?.connectionState;
        let iceState =
          (sendState === 'failed' || recvState === 'failed') ? 'failed' :
          (sendState === 'disconnected' || recvState === 'disconnected') ? 'disconnected' :
          (sendState || recvState || 'new');

        if (!this.prevRemoteInboundRttMeasurements) this.prevRemoteInboundRttMeasurements = new Map();
        if (!this.prevInboundPacketsByStatId) this.prevInboundPacketsByStatId = new Map();
        if (!this.prevInboundLossByStatId) this.prevInboundLossByStatId = new Map();
        if (!this.prevInboundActiveByStatId) this.prevInboundActiveByStatId = new Map();
        if (typeof this.cumulativeActiveInboundLoss !== 'number') this.cumulativeActiveInboundLoss = 0;

        const outboundScreenSsrcs = new Set<number>();
        const outboundScreenMids = new Set<string>();
        const outboundScreenTrackIds = new Set<string>();
        if (this.screenShareProducer && !this.screenShareProducer.closed) {
          if (this.screenShareProducer.track?.id) {
            outboundScreenTrackIds.add(String(this.screenShareProducer.track.id));
          }
          const outMid = this.screenShareProducer.rtpParameters?.mid;
          if (outMid !== undefined && outMid !== null) {
            outboundScreenMids.add(String(outMid));
          }
          const outLocalId = (this.screenShareProducer as any).localId;
          if (outLocalId !== undefined && outLocalId !== null) {
            outboundScreenMids.add(String(outLocalId));
          }
          for (const enc of this.screenShareProducer.rtpParameters?.encodings ?? []) {
            if (typeof enc?.ssrc === 'number') {
              outboundScreenSsrcs.add(enc.ssrc);
            }
            if (typeof enc?.rtx?.ssrc === 'number') {
              outboundScreenSsrcs.add(enc.rtx.ssrc);
            }
          }
        }
        const hasNonScreenOutboundProducers = Boolean(
          (this.localAudioProducer && !this.localAudioProducer.closed && !this.localAudioProducer.paused) ||
          (this.localVideoProducer && !this.localVideoProducer.closed && !this.localVideoProducer.paused)
        );

        if (this.sendTransport) {
          const sendStats = await this.sendTransport.getStats();
          sendStats.forEach((stat: any) => {
            if (stat.type === 'candidate-pair' && stat.state === 'succeeded') {
              const pairRttMs = stat.currentRoundTripTime ? stat.currentRoundTripTime * 1000 : 0;
              if (pairRttMs > 0 && (stat.nominated === true || candidatePairRtt === 0)) {
                candidatePairRtt = stat.nominated === true ? pairRttMs : Math.max(candidatePairRtt, pairRttMs);
              }
              if (stat.availableOutgoingBitrate) availableOutgoingBitrate = stat.availableOutgoingBitrate;
            }
            const isOutboundScreenStat = Boolean(
              (typeof stat.ssrc === 'number' && outboundScreenSsrcs.has(stat.ssrc)) ||
              (stat.mid !== undefined && stat.mid !== null && outboundScreenMids.has(String(stat.mid))) ||
              (stat.trackIdentifier && outboundScreenTrackIds.has(String(stat.trackIdentifier)))
            );
            if (stat.type === 'remote-inbound-rtp') {
              if (!(isOutboundScreenStat && hasNonScreenOutboundProducers)) {
                outboundLoss += Math.max(0, stat.packetsLost || 0);
              }
              const statKey = String(stat.id || stat.ssrc || '');
              const meas = typeof stat.roundTripTimeMeasurements === 'number' ? stat.roundTripTimeMeasurements : null;
              const prevMeas = statKey ? this.prevRemoteInboundRttMeasurements.get(statKey) : undefined;
              const isFresh = meas !== null ? (prevMeas === undefined ? meas > 0 : meas > prevMeas) : true;
              if (statKey && meas !== null) {
                this.prevRemoteInboundRttMeasurements.set(statKey, meas);
              }
              if (isFresh) {
                const rrRttMs = stat.roundTripTime ? stat.roundTripTime * 1000 : 0;
                const isAudioStat = stat.kind === 'audio' || stat.mediaType === 'audio';
                if (rrRttMs > 0 && !(isOutboundScreenStat && hasNonScreenOutboundProducers)) {
                  freshAnyRemoteRtt = Math.max(freshAnyRemoteRtt, rrRttMs);
                  if (isAudioStat) {
                    freshAudioRemoteRtt = Math.max(freshAudioRemoteRtt, rrRttMs);
                  }
                }
                if (isAudioStat && stat.jitter) {
                  freshRemoteJitter = Math.max(freshRemoteJitter, stat.jitter * 1000);
                }
              }
            }
            if (stat.type === 'outbound-rtp') {
              bytesSent += stat.bytesSent || 0;
              if (!(isOutboundScreenStat && hasNonScreenOutboundProducers)) {
                packetsSent += stat.packetsSent || 0;
              }
              if (stat.kind === 'audio' || stat.mediaType === 'audio') {
                audioPacketsSent = (audioPacketsSent ?? 0) + (stat.packetsSent || 0);
              } else if (stat.kind === 'video') {
                framesEncoded += stat.framesEncoded || 0;
              }
            }
            if (stat.type === 'media-source' && stat.kind === 'video') {
              framesDropped += stat.droppedFrames || 0;
            }
          });
        }

        const screenShareTrackIds = new Set<string>();
        const screenShareSsrcs = new Set<number>();
        const screenShareMids = new Set<string>();
        let hasNonScreenInboundConsumers = false;
        for (const [cid, consumer] of this.consumers.entries()) {
          if (!consumer || consumer.closed) continue;
          const meta = this.consumerMetadata.get(cid);
          if (meta?.source === 'screen' || meta?.isScreenShare || consumer.appData?.source === 'screen') {
            if (consumer.track?.id) {
              screenShareTrackIds.add(String(consumer.track.id));
            }
            const mid = consumer.rtpParameters?.mid;
            if (mid !== undefined && mid !== null) {
              screenShareMids.add(String(mid));
            }
            const localId = (consumer as any).localId;
            if (localId !== undefined && localId !== null) {
              screenShareMids.add(String(localId));
            }
            for (const enc of consumer.rtpParameters?.encodings ?? []) {
              if (typeof enc?.ssrc === 'number') {
                screenShareSsrcs.add(enc.ssrc);
              }
              if (typeof enc?.rtx?.ssrc === 'number') {
                screenShareSsrcs.add(enc.rtx.ssrc);
              }
            }
          } else {
            hasNonScreenInboundConsumers = true;
          }
        }
        let totalInboundRtpPackets = 0;
        let pendingScreenBurstLossDelta = 0;

        if (this.recvTransport) {
          const recvStats = await this.recvTransport.getStats();
          recvStats.forEach((stat: any) => {
            if (stat.type === 'candidate-pair' && stat.state === 'succeeded') {
              const pairRttMs = stat.currentRoundTripTime ? stat.currentRoundTripTime * 1000 : 0;
              if (pairRttMs > 0 && (stat.nominated === true || candidatePairRtt === 0)) {
                candidatePairRtt = Math.max(candidatePairRtt, pairRttMs);
              }
            }
            if (stat.type === 'inbound-rtp') {
              const isAudioStat = stat.kind === 'audio' || stat.mediaType === 'audio';
              // Ignore mediasoup-client synthetic BWE probator receiver (RTP_PROBATOR_MID='probator', RTP_PROBATOR_SSRC=1234),
              // which intentionally sends oversize bursts above bottleneck bandwidth to probe Transport-CC ceiling.
              if (!isAudioStat && (stat.mid === 'probator' || Number(stat.ssrc) === 1234)) {
                return;
              }
              const pkts = Number(stat.packetsReceived || 0);
              const rawLost = Math.max(0, Number(stat.packetsLost || 0));
              const statKey = String(stat.id || stat.ssrc || '');
              // Match screen-share inbound-rtp across Chromium 159+ (ssrc / mid) and legacy WebRTC stats (trackIdentifier).
              const isScreenStat =
                !isAudioStat &&
                Boolean(
                  (typeof stat.ssrc === 'number' && screenShareSsrcs.has(stat.ssrc)) ||
                  (stat.mid !== undefined && stat.mid !== null && screenShareMids.has(String(stat.mid))) ||
                  (stat.trackIdentifier && screenShareTrackIds.has(String(stat.trackIdentifier)))
                );
              const prevPkts = statKey ? this.prevInboundPacketsByStatId.get(statKey) : undefined;
              const prevLost = statKey ? this.prevInboundLossByStatId.get(statKey) : undefined;
              const wasActive = statKey ? (this.prevInboundActiveByStatId.get(statKey) ?? false) : false;
              const isActive = prevPkts === undefined ? pkts > 0 : pkts > prevPkts;
              if (statKey) {
                this.prevInboundPacketsByStatId.set(statKey, pkts);
                this.prevInboundLossByStatId.set(statKey, rawLost);
                this.prevInboundActiveByStatId.set(statKey, isActive);
              }
              totalInboundRtpPackets += pkts;
              bytesRecv += stat.bytesReceived || 0;
              // Isolate unpaced SimpleConsumer screen-share IDR burst packet counts & tail-drops from audio/camera link-loss ratio
              // whenever active audio or camera consumers exist; audio (50 pkt/s) and simulcast camera measure true link loss directly.
              if (!(isScreenStat && hasNonScreenInboundConsumers)) {
                packetsRecv += pkts;
              }
              // Only accumulate packet loss deltas for streams that were already actively receiving
              // on the prior tick, so resuming a paused consumer never counts its pause-gap sequence jump as loss.
              if (statKey && wasActive && isActive && prevLost !== undefined && rawLost > prevLost) {
                const lossDelta = rawLost - prevLost;
                if (isAudioStat) {
                  this.cumulativeActiveInboundLoss += lossDelta;
                } else if (isScreenStat) {
                  if (!hasNonScreenInboundConsumers) {
                    pendingScreenBurstLossDelta += lossDelta;
                  }
                } else {
                  this.cumulativeActiveInboundLoss += lossDelta;
                }
              } else if (!statKey && !(isScreenStat && hasNonScreenInboundConsumers)) {
                inboundLoss += rawLost;
              }
              if (isActive && stat.jitter) {
                const jitterMs = stat.jitter * 1000;
                if (isAudioStat) {
                  activeAudioJitter = Math.max(activeAudioJitter, jitterMs);
                  hasActiveAudioJitter = true;
                } else if (!isScreenStat) {
                  activeVideoJitter = Math.max(activeVideoJitter, jitterMs);
                }
              }
            }
          });
        }
        // Fallback for screen-only rooms (zero audio/camera consumers): only count screen burst loss if RTT inflation shows real queueing.
        if (pendingScreenBurstLossDelta > 0) {
          const baselineRtt = this.adaptationController?.getBaselineRttMs?.() ?? null;
          const rttInflation =
            baselineRtt !== null && candidatePairRtt > 0
              ? Math.max(0, candidatePairRtt - baselineRtt)
              : 0;
          const rttHealthy =
            candidatePairRtt === 0 ||
            (baselineRtt !== null
              ? rttInflation < 250 && candidatePairRtt < 700
              : candidatePairRtt < 550);
          if (!rttHealthy) {
            this.cumulativeActiveInboundLoss += pendingScreenBurstLossDelta;
          }
        }
        inboundLoss += this.cumulativeActiveInboundLoss;

        // Prefer live ICE candidate-pair RTT + fresh audio RTCP RTT (ignoring frozen inactive simulcast-layer reports),
        // and prefer active Opus audio jitter (capping fallback video cadence jitter when everyone is muted/DTX-silent).
        const rtt = candidatePairRtt > 0
          ? Math.max(candidatePairRtt, freshAudioRemoteRtt)
          : (freshAudioRemoteRtt > 0 ? freshAudioRemoteRtt : freshAnyRemoteRtt);
        const jitter = hasActiveAudioJitter
          ? Math.max(activeAudioJitter, freshRemoteJitter)
          : Math.max(Math.min(activeVideoJitter, 20), freshRemoteJitter);

        if (this.lastMonitorPacketsRecv !== null && totalInboundRtpPackets > this.lastMonitorPacketsRecv) {
          this.expediteSignalingReconnectIfOffline?.('inbound_rtp_active');
        }
        this.lastMonitorPacketsRecv = totalInboundRtpPackets;

        // 1. Process directional stats snapshot with EWMA & 3-stage classification
        const directionalStats = this.adaptationController.processStatsSnapshot({
          nowMs: now,
          rttMs: rtt,
          jitterMs: jitter,
          totalBytesSent: bytesSent,
          totalBytesRecv: bytesRecv,
          totalPacketsSent: packetsSent,
          totalPacketsRecv: packetsRecv,
          inboundPacketsLost: inboundLoss,
          outboundPacketsLost: outboundLoss,
          framesEncoded,
          framesDropped,
          availableOutgoingBitrate,
          iceState,
          isRepublishing: this.isRepublishing
        });

        // 2. Generate and apply differential adaptation plan only when signaling is open
        // so appliedConsumerState never diverges from actual server consumer state during blackouts.
        const wsIsOpen = Boolean(this.ws && this.ws.readyState === this.getWsOpenState());
        const consumersList = Array.from(this.consumerMetadata.values()).filter((meta) => {
          const consumer = this.consumers.get(meta.consumerId);
          return Boolean(consumer && !consumer.closed);
        });
        const plan = wsIsOpen
          ? this.adaptationController.generateAdaptationPlan(
              consumersList, 
              directionalStats.availableDownlinkBps
            )
          : {
              adaptationEpoch: this.adaptationController.getEpoch(),
              downlinkTier: directionalStats.downlink,
              uplinkTier: directionalStats.uplink,
              uplinkMaxSpatialLayer: directionalStats.uplink === 'GOOD' ? 2 : directionalStats.uplink === 'FAIR' ? 1 : 0,
              uplinkPausedByNetwork: directionalStats.uplink === 'CRITICAL',
              changes: [] as any[],
            };

        // 2b. Evaluate degradation ladder BEFORE applying consumer unpauses so camera consumers stay
        // server-paused while <video> is unmounted in audio_only, and resume cleanly with an SFU keyframe on exit.
        this.evaluateDegradationLadder(directionalStats, iceState);

        // 3. Dispatch batched differential layer/pause updates if changes exist
        if (wsIsOpen && plan.changes.length > 0 && this.ws) {
          const isStageSuppressingCamera =
            this.isAudioOnlyMode ||
            this.degradationStage === 'audio_only' ||
            this.degradationStage === 'transcript_only';
          const effectiveChanges = plan.changes.filter((change) => {
            if (isStageSuppressingCamera && change.pausedByNetwork === false) {
              const meta = this.consumerMetadata.get(change.consumerId);
              const consumer = this.consumers.get(change.consumerId);
              const isScreen = meta?.source === 'screen' || consumer?.appData?.source === 'screen';
              if (!isScreen) {
                this.adaptationController.deferConsumerResume(change.consumerId);
                return false;
              }
            }
            return true;
          });

          if (effectiveChanges.length > 0) {
            // Apply local pause reasons (skip duplicate pause_consumer/resume WS frames because set_consumer_adaptation is sent immediately)
            for (const change of effectiveChanges) {
              if (typeof change.pausedByNetwork === 'boolean') {
                this.setConsumerPauseReason(change.consumerId, 'NETWORK', change.pausedByNetwork, true);
              }
            }

            this.ws.send(JSON.stringify({
              type: 'set_consumer_adaptation',
              adaptationEpoch: plan.adaptationEpoch,
              changes: effectiveChanges
            }));
          }
        }

        // 4. Adapt local webcam uplink (skip while republishMedia is rebuilding transports so pre-reconnect CRITICAL cannot pause the freshly republished camera producer)
        if (!this.isRepublishing && this.localVideoProducer && !this.localVideoProducer.closed) {
          if (plan.uplinkPausedByNetwork && !this.cameraSuppressedByNetwork) {
            this.cameraSuppressedByNetwork = true;
            this.localVideoProducer.pause();
            this.sendCameraState(false, false, 'network');
            console.log('[ADAPTATION] Camera publication paused by network due to uplink CRITICAL');
          } else if (!plan.uplinkPausedByNetwork && this.cameraSuppressedByNetwork) {
            this.cameraSuppressedByNetwork = false;
            if (this.desiredCameraOn && !this.hostCameraBlocked && !this.isAudioOnlyMode && !this.cameraPausedByMobileBackground) {
              if (this.localVideoProducer.track && this.localVideoProducer.track.enabled === false) {
                this.localVideoProducer.track.enabled = true;
              }
              this.localVideoProducer.resume();
              this.sendCameraState(true, false);
              console.log('[ADAPTATION] Camera publication resumed after uplink recovery');
            }
          }

          if (typeof (this.localVideoProducer as any).setMaxSpatialLayer === 'function') {
            (this.localVideoProducer as any).setMaxSpatialLayer(plan.uplinkMaxSpatialLayer).catch(() => {});
          }
        }

        // 5. Emit directional telemetry and UI callbacks
        // 4b. Outbound audio health & self-healing watchdog (prevents long-session silent mic / VAD-only drift)
        if (!this.isRecorderMode && !this.isRepublishing && !this.desiredMicMuted) {
          const rawEnded = !!this.rawAudioTrack && this.rawAudioTrack.readyState === 'ended';
          const prodTrackEnded = !!this.localAudioProducer?.track && this.localAudioProducer.track.readyState === 'ended';
          if (rawEnded || prodTrackEnded) {
            console.warn('[WebRTC] Outbound audio watchdog detected ended microphone track while unmuted. Re-acquiring...');
            this.enableMic(true, false).catch((err) => {
              console.error('[WebRTC] Outbound audio watchdog failed to re-acquire mic:', err);
            });
          } else if (this.localAudioProducer && !this.localAudioProducer.closed) {
            if (this.localAudioProducer.paused) {
              console.warn('[WebRTC] Outbound audio watchdog detected paused localAudioProducer while desiredMicMuted=false. Resuming...');
              try {
                this.localAudioProducer.resume();
                if (this.rawAudioTrack) this.rawAudioTrack.enabled = true;
                if (this.localAudioProducer.track) this.localAudioProducer.track.enabled = true;
                this.sendMuteState(false);
              } catch {}
            } else {
              if (this.rawAudioTrack && !this.rawAudioTrack.enabled) this.rawAudioTrack.enabled = true;
              if (this.localAudioProducer.track && !this.localAudioProducer.track.enabled) this.localAudioProducer.track.enabled = true;
            }
          }
          if (this.isAINoiseSuppressionEnabled && (this.purifyInstance as any)?.audioContext?.state === 'suspended') {
            (this.purifyInstance as any).audioContext.resume().catch(() => {});
          }
        }
        this.evaluateOutboundAudioHealth(now, audioPacketsSent);

        // 5. Emit directional telemetry and UI callbacks
        this.onDirectionalNetworkQualityChange?.(directionalStats);

        const mappedLabel: NetworkQualityLabel = 
          directionalStats.overall === 'CRITICAL' ? 'poor_network' :
          directionalStats.overall === 'POOR' ? 'poor_network' :
          directionalStats.overall === 'FAIR' ? 'unstable_network' : 'good';

        this.broadcastNetworkLabelChange(mappedLabel);

        if (this.onNetworkDebugSnapshot) {
          this.onNetworkDebugSnapshot({
            label: mappedLabel,
            rtt: directionalStats.rttMs,
            packetLoss: directionalStats.downlinkLossPercent,
            jitter: directionalStats.jitterMs,
            sendBitrate: directionalStats.sendBitrateBps,
            recvBitrate: directionalStats.recvBitrateBps,
            availableOutgoingBitrate: directionalStats.availableUplinkBps,
            framesEncoded,
            framesDropped,
            fps: framesEncoded > 0 ? framesEncoded / 2 : 0,
            iceState,
            reconnectCount: 0,
            diagnosticType: directionalStats.diagnosticType === 'local_uplink' ? 'local_outbound' :
                            directionalStats.diagnosticType === 'local_downlink' ? 'local_inbound' :
                            directionalStats.diagnosticType === 'device' ? 'device' :
                            directionalStats.diagnosticType === 'server_recovery' ? 'media_server_recovery' : 'healthy'
          });
        }

        // Throttled read-only client metrics heartbeat (12s interval) for External API real-time metrics
        const inferredLayer: SpatialLayerLabel =
          directionalStats.downlink === 'GOOD' ? 'high' :
          directionalStats.downlink === 'FAIR' ? 'medium' : 'low';
        this.metricsReporter.recordSample(
          {
            rttMs: directionalStats.rttMs,
            packetLossPct: Math.max(directionalStats.downlinkLossPercent, directionalStats.uplinkLossPercent),
            jitterMs: directionalStats.jitterMs,
            spatialLayer: inferredLayer,
            audioOnly: this.degradationStage === 'audio_only' || this.degradationStage === 'transcript_only',
            networkQuality: mappedLabel,
          },
          (payload) => {
            if (this.ws && this.ws.readyState === WebSocket.OPEN) {
              this.ws.send(JSON.stringify(payload));
            }
          }
        );
      } catch (e) {
      }
    }, 2000);
  }
  
  private broadcastNetworkLabelChange(label: NetworkQualityLabel) {
    const now = Date.now();
    const changed =
      label !== this.lastBroadcastedNetworkLabel ||
      this.degradationStage !== this.lastBroadcastedDegradationStage;
    const heartbeatMs = this.NETWORK_QUALITY_HEARTBEAT_MS ?? 30000;
    const heartbeatDue = now - (this.lastBroadcastedNetworkAt || 0) >= heartbeatMs;
    if (!changed && !heartbeatDue) {
      return;
    }
    this.lastBroadcastedNetworkLabel = label;
    this.lastBroadcastedDegradationStage = this.degradationStage;
    this.lastBroadcastedNetworkAt = now;
    if (changed) {
      this.onNetworkQualityChange?.(label);
    }
    if (this.ws && this.ws.readyState === this.getWsOpenState()) {
      this.ws.send(JSON.stringify({ type: 'network_quality', quality: label, degradationMode: this.degradationStage }));
    }
  }

  public setDegradationStage(stage: 'normal' | 'audio_only' | 'transcript_only' | 'disconnected', reason?: string) {
    if (this.degradationStage === stage) return;
    this.degradationStage = stage;
    this.onDegradationStageChange?.(stage, reason);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      const quality: NetworkQualityLabel =
        stage === 'transcript_only' || stage === 'audio_only' ? 'poor_network' :
        stage === 'disconnected' ? 'reconnecting' : 'good';
      this.ws.send(JSON.stringify({ type: 'network_quality', quality, degradationMode: stage }));
    }
  }

  public resumePausedAudioConsumers() {
    for (const [consumerId, consumer] of this.consumers.entries()) {
      if (consumer.kind === 'audio' && !consumer.closed) {
        const reasons = this.consumerPauseReasons.get(consumerId);
        if (reasons) {
          reasons.delete('NETWORK');
        }
        const hasExplicitPause = reasons && (reasons.has('USER') || reasons.has('PRODUCER') || reasons.has('POLICY'));
        if (!hasExplicitPause) {
          try {
            if (consumer.paused) {
              consumer.resume();
            }
            if (consumer.track) {
              consumer.track.enabled = true;
            }
          } catch {}
          if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.request('resume', 'resumed', { consumerId: consumer.id }).catch(() => {});
          }
        }
      }
    }
  }

  private evaluateDegradationLadder(directionalStats: DirectionalNetworkStats, iceState: string) {
    if (this.manualTranscriptSurvivalMode) return;
    if (Date.now() < this.manualDegradationCooldownUntil) return;

    // Only auto-enter transcript_only (which mutes broken remote audio) on sustained
    // catastrophic packet loss (>= 30% for 5 consecutive ticks = ~10s) — never on a
    // brief 4s RTT spike or transient ICE disconnected event where Opus FEC is still intelligible.
    const isAudioBreaking =
      directionalStats.overall === 'CRITICAL' && directionalStats.downlinkLossPercent >= 30;

    if (iceState === 'disconnected') {
      this.iceDisconnectedTickCount++;
    } else {
      this.iceDisconnectedTickCount = 0;
    }

    if (isAudioBreaking) {
      this.criticalStrikeCount++;
      this.recoveryStrikeCount = 0;
      if (this.criticalStrikeCount >= 5 && this.degradationStage !== 'transcript_only') {
        if (!this.degradedSinceTimestamp) this.degradedSinceTimestamp = Date.now();
        if (!this.audioUnavailableSinceTimestamp) this.audioUnavailableSinceTimestamp = Date.now();
        // Mute broken remote audio consumers so user isn't subjected to robotic/choppy noise
        for (const [, consumer] of this.consumers.entries()) {
          if (consumer.kind === 'audio' && !consumer.paused) {
            try { consumer.pause(); } catch {}
          }
        }
        this.setDegradationStage('transcript_only', 'Very weak internet — switched to Live Captions Mode');
      }
    } else if (directionalStats.overall === 'CRITICAL' || this.iceDisconnectedTickCount >= 2 || iceState === 'failed') {
      // Only show the audio_only banner on genuine CRITICAL congestion (when video is actually paused),
      // failed ICE, or sustained ICE disconnected (>= 2 ticks / ~4s) — never on a single-tick 320ms RTT blip (HF003.1).
      this.criticalStrikeCount = 0;
      this.recoveryStrikeCount = 0;
      if (!this.degradedSinceTimestamp) this.degradedSinceTimestamp = Date.now();
      if (this.degradationStage === 'transcript_only') {
        // Restore audio consumers when stepping up from transcript_only to audio_only
        this.resumePausedAudioConsumers();
      }
      if (this.degradationStage !== 'audio_only') {
        this.setDegradationStage('audio_only', 'Weak internet — video paused to keep your audio clear');
      }
    } else if (directionalStats.overall === 'POOR' || directionalStats.overall === 'FAIR') {
      this.criticalStrikeCount = 0;
      if (this.degradationStage === 'transcript_only') {
        // Never leave inbound audio paused when connection recovers to POOR/FAIR
        this.recoveryStrikeCount = 0;
        this.resumePausedAudioConsumers();
        this.setDegradationStage('audio_only', 'Connection improving — audio is back');
      } else if (this.degradationStage === 'audio_only') {
        const recvTransportBroken =
          Boolean(this.recvTransport) &&
          (this.recvTransport.connectionState === 'disconnected' || this.recvTransport.connectionState === 'failed');
        if (this.isRepublishing || recvTransportBroken) {
          this.recoveryStrikeCount = 0;
          return;
        }
        // Immediate exit on verified transient-blackout recovery (~4s) so 2-3s stalls & 5-cycle drops
        // remount <video> immediately without an extra 8s recoveryStrikeCount wait.
        const isTransientBlackoutRecovered = Boolean(
          directionalStats.lastTransitionReason &&
          directionalStats.lastTransitionReason.includes('transient_blackout_recover')
        );
        // Allow audio_only -> normal recovery after 4 consecutive non-CRITICAL ticks (~8s) after NetworkAdaptationController's 12s dwell (>= 18s total STD-RTC v1.2 anti-oscillation dwell),
        // or immediately (1 tick = ~4s total) when NetworkAdaptationController confirms transient_blackout_recover (short 2-3s stall).
        this.recoveryStrikeCount++;
        const requiredRecoveryStrikes = isTransientBlackoutRecovered ? 1 : 4;
        if (this.recoveryStrikeCount >= requiredRecoveryStrikes) {
          this.recoveryStrikeCount = 0;
          this.degradedSinceTimestamp = null;
          // Transition stage to 'normal' FIRST so React mounts <video> before/as SFU resume IDR keyframe arrives
          this.setDegradationStage('normal', 'Connection restored');
          this.resumePausedAudioConsumers();
          this.restoreNetworkPausedVideo();
          if (this.audioUnavailableSinceTimestamp && (Date.now() - this.audioUnavailableSinceTimestamp >= 30_000)) {
            const sinceTs = this.audioUnavailableSinceTimestamp;
            this.audioUnavailableSinceTimestamp = null;
            this.requestCatchUpSummary(sinceTs);
          } else {
            this.audioUnavailableSinceTimestamp = null;
          }
        }
      }
    } else if (directionalStats.overall === 'GOOD') {
      this.criticalStrikeCount = 0;
      if (this.degradationStage !== 'normal' && this.degradationStage !== 'disconnected') {
        const recvTransportBroken =
          Boolean(this.recvTransport) &&
          (this.recvTransport.connectionState === 'disconnected' || this.recvTransport.connectionState === 'failed');
        if (this.isRepublishing || recvTransportBroken) {
          this.recoveryStrikeCount = 0;
          return;
        }
        this.recoveryStrikeCount++;
        if (this.recoveryStrikeCount >= 2) {
          this.recoveryStrikeCount = 0;
          this.degradedSinceTimestamp = null;
          this.setDegradationStage('normal', 'Connection restored');
          this.resumePausedAudioConsumers();
          this.restoreNetworkPausedVideo();
          if (this.audioUnavailableSinceTimestamp && (Date.now() - this.audioUnavailableSinceTimestamp >= 30_000)) {
            const sinceTs = this.audioUnavailableSinceTimestamp;
            this.audioUnavailableSinceTimestamp = null;
            this.requestCatchUpSummary(sinceTs);
          } else {
            this.audioUnavailableSinceTimestamp = null;
          }
        }
      }
    }
  }

  public enterTranscriptOnlyMode() {
    this.manualTranscriptSurvivalMode = true;
    this.cameraWasOnBeforeTranscriptOnly = Boolean(
      this.desiredCameraOn || (this.localVideoProducer && !this.localVideoProducer.closed && !this.localVideoProducer.paused)
    );
    if (!this.degradedSinceTimestamp) this.degradedSinceTimestamp = Date.now();
    if (!this.audioUnavailableSinceTimestamp) this.audioUnavailableSinceTimestamp = Date.now();
    for (const [, consumer] of this.consumers.entries()) {
      if (consumer.kind === 'audio' && !consumer.paused) {
        try { consumer.pause(); } catch {}
      }
    }
    this.enableAudioOnlyMode();
    this.setDegradationStage('transcript_only', 'Live Captions Mode active');
  }

  public exitAudioOnlyMode() {
    this.manualDegradationCooldownUntil = Date.now() + 60_000;
    this.criticalStrikeCount = 0;
    this.recoveryStrikeCount = 0;
    this.resumePausedAudioConsumers();
    this.disableAudioOnlyMode();
    this.degradedSinceTimestamp = null;
    this.audioUnavailableSinceTimestamp = null;
    this.setDegradationStage('normal', 'Video restored');
  }

  public exitTranscriptOnlyMode() {
    this.manualTranscriptSurvivalMode = false;
    this.manualDegradationCooldownUntil = Date.now() + 60_000;
    this.criticalStrikeCount = 0;
    this.recoveryStrikeCount = 0;
    this.resumePausedAudioConsumers();
    this.disableAudioOnlyMode();
    if (this.cameraWasOnBeforeTranscriptOnly && !this.hostCameraBlocked) {
      this.cameraWasOnBeforeTranscriptOnly = false;
      this.enableCamera().catch(() => {});
    } else {
      this.cameraWasOnBeforeTranscriptOnly = false;
    }
    if (this.audioUnavailableSinceTimestamp && (Date.now() - this.audioUnavailableSinceTimestamp >= 30_000)) {
      const sinceTs = this.audioUnavailableSinceTimestamp;
      this.audioUnavailableSinceTimestamp = null;
      this.requestCatchUpSummary(sinceTs);
    } else {
      this.audioUnavailableSinceTimestamp = null;
    }
    this.degradedSinceTimestamp = null;
    this.setDegradationStage('normal', 'Restored full audio & video');
  }

  public requestCatchUpSummary(sinceTimestamp: number) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({
        type: 'request_catchup_summary',
        sinceTimestamp,
      }));
    }
  }

  public queryParticipants(search: string = '', offset: number = 0, limit: number = 50, roleFilter: string = 'all') {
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

  public isTurnCredentialExpired(nowMs: number = Date.now()): boolean {
    if (!this.turnCredentialsMeta) return false;
    return Math.floor(nowMs / 1000) >= this.turnCredentialsMeta.expiresAt;
  }

  public isTurnCredentialExpiringSoon(nowMs: number = Date.now()): boolean {
    if (!this.turnCredentialsMeta) return false;
    const nowSec = Math.floor(nowMs / 1000);
    return nowSec >= this.turnCredentialsMeta.refreshAt || nowSec >= this.turnCredentialsMeta.expiresAt;
  }

  private extractAndScheduleTurnRefresh(payload: any) {
    if (!payload) return;
    const iceServers = payload.iceServers || payload.transportParams?.iceServers;
    if (Array.isArray(iceServers) && iceServers.length > 0) {
      this.currentIceServers = iceServers;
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
      this.scheduleTurnCredentialRefresh();
      return;
    }

    // Fallback: parse Unix expiry timestamp from username "<expiresAt>:<userId>"
    const firstUser = iceServers?.[0]?.username;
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
        this.scheduleTurnCredentialRefresh();
      }
    }
  }

  private scheduleTurnCredentialRefresh(overrideDelayMs?: number) {
    if (this.turnRefreshTimer) {
      clearTimeout(this.turnRefreshTimer);
      this.turnRefreshTimer = undefined;
    }
    if (this.isIntentionalDisconnect || !this.turnCredentialsMeta) return;

    const targetDelayMs =
      overrideDelayMs !== undefined
        ? overrideDelayMs
        : Math.max(1000, this.turnCredentialsMeta.refreshAt * 1000 - Date.now());
    const boundedDelayMs = Math.min(targetDelayMs, 2147483647);

    this.turnRefreshTimer = setTimeout(() => {
      this.turnRefreshTimer = undefined;
      if (this.isIntentionalDisconnect) return;
      this.refreshTurnCredentials().catch(() => {});
    }, boundedDelayMs);
  }

  public async updateTransportsIceServers(iceServers: any[]): Promise<void> {
    if (!Array.isArray(iceServers) || iceServers.length === 0) return;
    this.currentIceServers = iceServers;

    const transports = [this.sendTransport, this.recvTransport].filter(
      (t): t is Transport => !!t && !(t as any).closed
    );

    for (const transport of transports) {
      if (typeof (transport as any).updateIceServers === 'function') {
        await (transport as any).updateIceServers({ iceServers });
      } else {
        const pc = (transport as any).handler?._pc || (transport as any)._handler?._pc;
        if (pc && typeof pc.setConfiguration === 'function') {
          const currentConfig = typeof pc.getConfiguration === 'function' ? pc.getConfiguration() : {};
          pc.setConfiguration({ ...currentConfig, iceServers });
        }
      }
    }
  }

  public async refreshTurnCredentials(): Promise<boolean> {
    if (this.isIntentionalDisconnect) return false;
    if (this.inFlightTurnRefresh) return this.inFlightTurnRefresh;

    this.inFlightTurnRefresh = (async () => {
      try {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
          this.turnRefreshRetryAttempts++;
          if (this.turnRefreshRetryAttempts <= this.maxTurnRefreshRetries && !this.isIntentionalDisconnect) {
            const retryMs = Math.min(5000 * Math.pow(2, this.turnRefreshRetryAttempts - 1), 60000);
            this.scheduleTurnCredentialRefresh(retryMs);
          }
          return false;
        }

        const wasExpiredBeforeRefresh = this.isTurnCredentialExpired();
        const res = await this.request('refresh_turn_credentials', 'turn_credentials_refreshed');
        if (!res || !Array.isArray(res.iceServers) || res.iceServers.length === 0) {
          throw new Error('Invalid turn_credentials_refreshed payload');
        }

        this.turnRefreshRetryAttempts = 0;
        this.extractAndScheduleTurnRefresh(res);
        await this.updateTransportsIceServers(res.iceServers);
        this.emitTelemetry('turn_credentials_refreshed');

        // If credentials had already expired and a transport is currently degraded, coordinate an ICE restart
        if (wasExpiredBeforeRefresh) {
          if (
            this.sendTransport &&
            !(this.sendTransport as any).closed &&
            (this.sendTransport.connectionState === 'failed' || this.sendTransport.connectionState === 'disconnected')
          ) {
            await this.restartTransportIce(this.sendTransport);
          }
          if (
            this.recvTransport &&
            !(this.recvTransport as any).closed &&
            (this.recvTransport.connectionState === 'failed' || this.recvTransport.connectionState === 'disconnected')
          ) {
            await this.restartTransportIce(this.recvTransport);
          }
        }

        return true;
      } catch (err: any) {
        console.warn('[WebRTC] TURN credential refresh failed:', err?.message || 'Unknown error');
        this.turnRefreshRetryAttempts++;
        if (this.turnRefreshRetryAttempts <= this.maxTurnRefreshRetries && !this.isIntentionalDisconnect) {
          const retryMs = Math.min(5000 * Math.pow(2, this.turnRefreshRetryAttempts - 1), 60000);
          this.scheduleTurnCredentialRefresh(retryMs);
        }
        return false;
      } finally {
        this.inFlightTurnRefresh = null;
      }
    })();

    return this.inFlightTurnRefresh;
  }

  private isTransientSignalingError(err: any): boolean {
    if (this.isIntentionalDisconnect) return true;
    if (this.isSignalingOfflineOrReconnecting?.()) return true;
    const msg = typeof err?.message === 'string' ? err.message : String(err || '');
    return /WebSocket is not connected|Signaling socket closed|Disconnected before receiving|Timeout waiting for/i.test(msg);
  }

  private logRecoverableSignalingError(context: string, err: any) {
    if (this.isTransientSignalingError(err)) {
      console.warn(`[WebRTC] Transient signaling error during ${context}:`, err?.message || err);
    } else {
      console.error(`[WebRTC] ${context}:`, err);
    }
  }

  private sendThrottledLivenessPing() {
    if (!this.ws || this.ws.readyState !== this.getWsOpenState() || typeof this.ws.send !== 'function') return;
    const now = Date.now();
    if (this.lastPingAt > 0 && now - this.lastPingAt < 1500) return;
    this.lastPingAt = now;
    try {
      this.ws.send(JSON.stringify({ type: 'ping', timestamp: now }));
    } catch {
      // ignore send errors; onclose/fallback timer handles stale WS
    }
  }

  private clearStaleWsIceFallbackTimer(transportId?: string) {
    if (!transportId || !this.staleWsIceFallbackTimers) return;
    const timer = this.staleWsIceFallbackTimers.get(transportId);
    if (timer) {
      clearTimeout(timer);
      this.staleWsIceFallbackTimers.delete(transportId);
    }
  }

  private clearAllStaleWsIceFallbackTimers() {
    if (!this.staleWsIceFallbackTimers) return;
    for (const timer of this.staleWsIceFallbackTimers.values()) {
      clearTimeout(timer);
    }
    this.staleWsIceFallbackTimers.clear();
  }

  private markTransportConnectedOrClosed(transportId?: string, recoveredToConnected: boolean = false) {
    if (!transportId) return;
    const wasDisconnected = Boolean(this.transportDisconnectedSince?.has(transportId));
    this.clearIceRestartVerifyTimer?.(transportId);
    this.clearStaleWsIceFallbackTimer?.(transportId);
    this.transportDisconnectedSince?.delete(transportId);
    this.deferredIceRestartTransports?.delete(transportId);
    if (recoveredToConnected && wasDisconnected) {
      this.adaptationController?.recoverFromIceReconnect?.(performance.now());
      this.criticalStrikeCount = 0;
      this.recoveryStrikeCount = 0;
      this.restoreNetworkPausedVideo?.();
      if (this.degradationStage === 'audio_only' && !this.isAudioOnlyMode) {
        this.setDegradationStage?.('normal', 'Connection restored');
      }
    }
  }

  private clearSendTransportDisconnectedRecovery() {
    if (this.sendIceDisconnectedTimer) {
      clearTimeout(this.sendIceDisconnectedTimer);
      this.sendIceDisconnectedTimer = undefined;
    }
  }

  private scheduleSendTransportDisconnectedRecovery(transport: any) {
    this.clearSendTransportDisconnectedRecovery();
    if (!transport || this.isIntentionalDisconnect) return;
    if (!this.transportDisconnectedSince) this.transportDisconnectedSince = new Map();
    if (transport.id && !this.transportDisconnectedSince.has(transport.id)) {
      this.transportDisconnectedSince.set(transport.id, Date.now());
    }
    this.sendThrottledLivenessPing();
    this.sendIceDisconnectedTimer = setTimeout(() => {
      this.sendIceDisconnectedTimer = undefined;
      if (this.isIntentionalDisconnect) return;
      if (this.sendTransport === transport && transport.connectionState === 'disconnected') {
        console.warn(`[WebRTC] Send Transport remained disconnected for ${this.SEND_ICE_DISCONNECTED_RECOVERY_MS}ms. Triggering ICE restart...`);
        this.restartTransportIce(transport);
      }
    }, this.SEND_ICE_DISCONNECTED_RECOVERY_MS);
  }

  private clearRecvTransportDisconnectedRecovery() {
    if (this.recvIceDisconnectedTimer) {
      clearTimeout(this.recvIceDisconnectedTimer);
      this.recvIceDisconnectedTimer = undefined;
    }
  }

  private scheduleRecvTransportDisconnectedRecovery(transport: any) {
    this.clearRecvTransportDisconnectedRecovery();
    if (!transport || this.isIntentionalDisconnect) return;
    if (!this.transportDisconnectedSince) this.transportDisconnectedSince = new Map();
    if (transport.id && !this.transportDisconnectedSince.has(transport.id)) {
      this.transportDisconnectedSince.set(transport.id, Date.now());
    }
    this.sendThrottledLivenessPing();
    this.recvIceDisconnectedTimer = setTimeout(() => {
      this.recvIceDisconnectedTimer = undefined;
      if (this.isIntentionalDisconnect) return;
      if (this.recvTransport === transport && transport.connectionState === 'disconnected') {
        console.warn(`[WebRTC] Receive Transport remained disconnected for ${this.RECV_ICE_DISCONNECTED_RECOVERY_MS}ms. Triggering ICE restart...`);
        this.restartTransportIce(transport);
      }
    }, this.RECV_ICE_DISCONNECTED_RECOVERY_MS);
  }

  private clearIceRestartVerifyTimer(transportId?: string) {
    if (!transportId || !this.iceRestartVerifyTimers) return;
    const timer = this.iceRestartVerifyTimers.get(transportId);
    if (timer) {
      clearTimeout(timer);
      this.iceRestartVerifyTimers.delete(transportId);
    }
  }

  private clearAllIceRestartVerifyTimers() {
    if (!this.iceRestartVerifyTimers) return;
    for (const timer of this.iceRestartVerifyTimers.values()) {
      clearTimeout(timer);
    }
    this.iceRestartVerifyTimers.clear();
  }

  private resetAudioFlowWatchdog(resetRetryCap = false) {
    this.lastAudioPacketsSent = null;
    this.audioStallConsecutiveTicks = 0;
    this.rawAudioMutedSince = null;
    if (resetRetryCap) {
      this.audioWatchdogHealCount = 0;
    }
  }

  private async rebuildPurifyVoicePipeline() {
    if (!this.isAINoiseSuppressionEnabled) return;
    try {
      const oldInstance = this.purifyInstance;
      this.purifyInstance = null;
      if (oldInstance) {
        try {
          if (typeof oldInstance.destroy === 'function') {
            await oldInstance.destroy();
          }
          if (oldInstance.audioContext && oldInstance.audioContext.state !== 'closed') {
            await oldInstance.audioContext.close().catch(() => {});
          }
        } catch {}
      }
      const { Purify } = await import('purify-voice');
      const freshInstance = new Purify();
      await freshInstance.initialize();
      this.purifyInstance = freshInstance;
      console.log('[WebRTC] Rebuilt purify-voice AI noise suppression pipeline during mic self-heal.');
    } catch (err) {
      console.warn('[WebRTC] Failed to rebuild purify-voice pipeline; continuing with raw mic recovery:', err);
      this.purifyInstance = null;
    }
  }

  private async selfHealStaleMicrophone(
    reason: 'zombie_muted_track' | 'outbound_audio_stall' | 'resume_muted_track',
    bypassCooldown = false
  ): Promise<boolean> {
    if (this.audioSelfHealInFlight || this.isRecorderMode || this.isRepublishing || this.desiredMicMuted) {
      return false;
    }
    const now = Date.now();
    if (!bypassCooldown) {
      if (this.audioWatchdogHealCount >= this.AUDIO_WATCHDOG_MAX_RETRIES) {
        return false;
      }
      if (this.lastAudioWatchdogHealAt > 0 && now - this.lastAudioWatchdogHealAt < this.AUDIO_WATCHDOG_COOLDOWN_MS) {
        return false;
      }
    }

    this.audioSelfHealInFlight = true;
    this.lastAudioWatchdogHealAt = now;
    if (!bypassCooldown) {
      this.audioWatchdogHealCount += 1;
    }
    this.lastAudioPacketsSent = null;
    this.audioStallConsecutiveTicks = 0;
    this.rawAudioMutedSince = null;

    console.warn(
      `[WebRTC] Self-healing stale microphone (reason=${reason}, attempt=${this.audioWatchdogHealCount}/${this.AUDIO_WATCHDOG_MAX_RETRIES}, aiNoiseSuppression=${this.isAINoiseSuppressionEnabled})`
    );

    try {
      if (this.isAINoiseSuppressionEnabled) {
        await this.rebuildPurifyVoicePipeline();
      }
      await this.enableMic(true, false);
      return true;
    } catch (err) {
      console.error(`[WebRTC] Microphone self-heal failed (reason=${reason}):`, err);
      return false;
    } finally {
      this.audioSelfHealInFlight = false;
    }
  }

  private evaluateOutboundAudioHealth(now: number, audioPacketsSent: number | null) {
    // Strictly skip & reset when muted, recorder mode, republishing, or no active unmuted audio producer
    if (
      this.isRecorderMode ||
      this.isRepublishing ||
      this.desiredMicMuted ||
      !this.localAudioProducer ||
      this.localAudioProducer.closed ||
      this.localAudioProducer.paused
    ) {
      this.lastAudioPacketsSent = null;
      this.audioStallConsecutiveTicks = 0;
      if (this.desiredMicMuted) {
        this.rawAudioMutedSince = null;
      }
      return;
    }

    // Priority 2: Zombie-track detection (rawAudioTrack.muted === true persists > 3s while unmuted)
    if (this.rawAudioTrack && this.rawAudioTrack.readyState === 'live' && this.rawAudioTrack.muted === true) {
      if (this.rawAudioMutedSince === null) {
        this.rawAudioMutedSince = now;
      } else if (now - this.rawAudioMutedSince >= this.RAW_AUDIO_MUTED_RECOVERY_MS) {
        this.selfHealStaleMicrophone('zombie_muted_track').catch(() => {});
        return;
      }
    } else {
      this.rawAudioMutedSince = null;
    }

    // Priority 3: Unmuted-only outbound audio flow watchdog (strictly gated to connected sendTransport)
    if (this.sendTransport?.connectionState !== 'connected') {
      this.lastAudioPacketsSent = null;
      this.audioStallConsecutiveTicks = 0;
      return;
    }

    if (audioPacketsSent === null) {
      return;
    }

    if (this.lastAudioPacketsSent !== null) {
      if (audioPacketsSent > this.lastAudioPacketsSent) {
        // Audio RTP packets are actively flowing — reset stall counter and retry budget
        this.audioStallConsecutiveTicks = 0;
        this.audioWatchdogHealCount = 0;
      } else {
        this.audioStallConsecutiveTicks += 1;
        if (this.audioStallConsecutiveTicks >= this.AUDIO_STALL_THRESHOLD_TICKS) {
          this.selfHealStaleMicrophone('outbound_audio_stall').catch(() => {});
        }
      }
    }
    this.lastAudioPacketsSent = audioPacketsSent;
  }

  private async restartTransportIce(transport: any) {
    if (!transport || this.isIntentionalDisconnect || this.isRepublishing) return;
    if (
      transport.connectionState === 'connected' &&
      (this.transportDisconnectedSince?.has(transport.id) || this.deferredIceRestartTransports?.has(transport.id))
    ) {
      this.markTransportConnectedOrClosed?.(transport.id);
      return;
    }
    if (!this.iceRestartInFlight) {
      this.iceRestartInFlight = new Set();
    }
    if (this.iceRestartInFlight.has(transport.id)) {
      console.log(`[WebRTC] ICE restart already in flight for transport ${transport.id}; skipping duplicate trigger.`);
      return;
    }
    if (this.isSignalingOfflineOrReconnecting()) {
      console.warn(`[WebRTC] Signaling is offline/reconnecting; deferring ICE restart & media recovery for transport ${transport.id} until WebSocket resumes.`);
      this.pendingMediaRepublishOnReconnect = true;
      this.clearIceRestartVerifyTimer(transport.id);
      this.ensureSignalingReconnectScheduled();
      return;
    }

    const disconnectedAt = this.transportDisconnectedSince?.get(transport.id);
    const signalingUnverifiedDuringDisconnect =
      typeof disconnectedAt === 'number' &&
      this.lastPongAt > 0 &&
      this.lastPongAt < disconnectedAt &&
      Date.now() - disconnectedAt >= 4000;
    if (signalingUnverifiedDuringDisconnect) {
      if (transport.connectionState === 'failed') {
        console.warn(`[WebRTC] Transport ${transport.id} failed while signaling is unresponsive since disconnect; detaching stale socket for clean reconnect.`);
        this.markTransportConnectedOrClosed?.(transport.id);
        this.pendingMediaRepublishOnReconnect = true;
        this.forceStaleSignalingReconnect('ice_failed_stale_ws');
        return;
      }
      if (!this.deferredIceRestartTransports) this.deferredIceRestartTransports = new Set();
      if (!this.staleWsIceFallbackTimers) this.staleWsIceFallbackTimers = new Map();
      this.deferredIceRestartTransports.add(transport.id);
      this.sendThrottledLivenessPing();
      this.clearStaleWsIceFallbackTimer(transport.id);
      const fallbackMs = this.ICE_DISCONNECTED_STALE_WS_FALLBACK_MS ?? 8000;
      const fallbackTimer = setTimeout(() => {
        this.staleWsIceFallbackTimers?.delete(transport.id);
        if (this.isIntentionalDisconnect || this.isRepublishing) return;
        const stillActive = this.sendTransport === transport || this.recvTransport === transport;
        if (!stillActive || transport.connectionState === 'connected' || transport.connectionState === 'closed') {
          this.markTransportConnectedOrClosed?.(transport.id);
          return;
        }
        const currentDisconnectedAt = this.transportDisconnectedSince?.get(transport.id);
        if (typeof currentDisconnectedAt === 'number' && this.lastPongAt > 0 && this.lastPongAt < currentDisconnectedAt) {
          console.warn(`[WebRTC] Signaling remained unresponsive during ${transport.id} disconnect; detaching stale WebSocket.`);
          this.deferredIceRestartTransports?.delete(transport.id);
          this.pendingMediaRepublishOnReconnect = true;
          this.forceStaleSignalingReconnect('ice_disconnected_stale_ws');
        } else {
          this.deferredIceRestartTransports?.delete(transport.id);
          void this.restartTransportIce(transport);
        }
      }, fallbackMs);
      this.staleWsIceFallbackTimers.set(transport.id, fallbackTimer);
      console.warn(`[WebRTC] Deferring restart_ice for ${transport.id} until signaling liveness is confirmed (avoiding half-open TCP queue).`);
      return;
    }

    const isSend = transport === this.sendTransport;
    const isRecv = transport === this.recvTransport;
    if (isSend) this.sendIceReconnectAttempts++;
    if (isRecv) this.recvIceReconnectAttempts++;

    // If a prior ICE restart on this exact transport already failed to reconnect, replace transports via republishMedia()
    // instead of looping restart_ice every 15s forever (HF002.4 infinite ICE-restart fix).
    const attemptsForDirection = isSend ? this.sendIceReconnectAttempts : isRecv ? this.recvIceReconnectAttempts : 0;
    if (attemptsForDirection > 2) {
      console.warn(
        `[WebRTC] Transport ${transport.id} exceeded ${attemptsForDirection - 1} ICE restart attempts without connecting; falling back to republishMedia().`
      );
      this.clearIceRestartVerifyTimer(transport.id);
      this.republishMedia().catch((e) => this.logRecoverableSignalingError('fallback republishMedia after repeated ICE restart', e));
      return;
    }

    this.iceRestartInFlight.add(transport.id);
    this.emitTelemetry?.('ice_restart_started', {
      transportId: transport.id,
      direction: isSend ? 'send' : isRecv ? 'recv' : 'unknown',
    });

    try {
      if (this.isTurnCredentialExpired() || this.isTurnCredentialExpiringSoon()) {
        await this.refreshTurnCredentials().catch(() => false);
      }
      console.log(`[WebRTC] Requesting ICE Restart for transport ${transport.id}`);
      const res = await this.request('restart_ice', 'ice_restarted', { transportId: transport.id });
      if (this.isIntentionalDisconnect || this.isRepublishing) return;
      if (this.sendTransport?.id !== transport.id && this.recvTransport?.id !== transport.id) {
        console.log(`[WebRTC] Transport ${transport.id} was replaced while restart_ice was in flight; ignoring stale response.`);
        return;
      }
      if (Array.isArray(res?.iceServers) && res.iceServers.length > 0) {
        this.extractAndScheduleTurnRefresh(res);
        await this.updateTransportsIceServers(res.iceServers);
      }
      if (res.iceParameters) {
        await transport.restartIce({ iceParameters: res.iceParameters });
        console.log(`[WebRTC] ICE Restart successful for transport ${transport.id}`);
        if (isSend) {
          this.resetAudioFlowWatchdog?.();
        }
        this.emitTelemetry?.('ice_restart_succeeded', {
          transportId: transport.id,
          direction: isSend ? 'send' : isRecv ? 'recv' : 'unknown',
        });

        // Verify ICE actually reconnects; if still disconnected/failed after 2.5s (or stuck connecting after 6.5s), fall back to republishMedia()
        this.clearIceRestartVerifyTimer(transport.id);
        const scheduleVerify = (delayMs: number, allowConnectingGrace: boolean) => {
          const verifyTimer = setTimeout(() => {
            this.iceRestartVerifyTimers.delete(transport.id);
            if (this.isIntentionalDisconnect || this.isRepublishing) return;
            if (this.isSignalingOfflineOrReconnecting()) {
              this.pendingMediaRepublishOnReconnect = true;
              this.ensureSignalingReconnectScheduled();
              return;
            }
            const stillActive = this.sendTransport === transport || this.recvTransport === transport;
            const state = transport.connectionState;
            if (!stillActive || state === 'connected' || state === 'closed') return;
            if (state === 'disconnected' || state === 'failed') {
              console.warn(`[WebRTC] Transport ${transport.id} remained ${state} after ICE restart. Falling back to republishMedia()...`);
              this.republishMedia().catch((e) => this.logRecoverableSignalingError('fallback republishMedia after verify timer', e));
            } else if (state === 'connecting' && allowConnectingGrace) {
              scheduleVerify(4000, false);
            } else if (state !== 'connected') {
              console.warn(`[WebRTC] Transport ${transport.id} remained stuck in '${state}' after ICE restart grace. Falling back to republishMedia()...`);
              this.republishMedia().catch((e) => this.logRecoverableSignalingError('fallback republishMedia after connecting grace', e));
            }
          }, delayMs);
          this.iceRestartVerifyTimers.set(transport.id, verifyTimer);
        };
        scheduleVerify(this.ICE_RESTART_VERIFY_MS, true);
      }
    } catch (err: any) {
      this.clearIceRestartVerifyTimer(transport.id);
      if (this.isIntentionalDisconnect || this.isRepublishing) return;
      if (this.sendTransport?.id !== transport.id && this.recvTransport?.id !== transport.id) {
        return;
      }
      if (transport.connectionState === 'connected') {
        console.log(`[WebRTC] Transport ${transport.id} already recovered to connected while restart_ice failed/timed out; skipping fallback republish.`);
        this.markTransportConnectedOrClosed?.(transport.id);
        return;
      }

      const errMsg = typeof err?.message === 'string' ? err.message : '';
      this.logRecoverableSignalingError(`ICE Restart failed for transport ${transport.id}`, err);
      this.emitTelemetry?.('ice_restart_failed', {
        transportId: transport.id,
        direction: isSend ? 'send' : isRecv ? 'recv' : 'unknown',
        reason: errMsg || 'unknown',
      });
      if (
        this.isSignalingOfflineOrReconnecting() ||
        errMsg.includes('WebSocket is not connected') ||
        errMsg.includes('Signaling socket closed')
      ) {
        console.warn(`[WebRTC] Deferring media recovery until signaling WebSocket reconnects.`);
        this.pendingMediaRepublishOnReconnect = true;
        this.ensureSignalingReconnectScheduled();
        return;
      }

      if (
        errMsg.includes('Timeout waiting for') &&
        this.ws &&
        this.ws.readyState === this.getWsOpenState() &&
        this.lastPongAt > 0 &&
        (Date.now() - this.lastPongAt >= 15000)
      ) {
        console.warn(`[WebRTC] ICE restart timed out on stale WebSocket; closing socket to trigger clean reconnect & media recovery.`);
        this.pendingMediaRepublishOnReconnect = true;
        this.forceStaleSignalingReconnect('ice_restart_stale_ws');
        return;
      }

      this.republishMedia().catch((e) => this.logRecoverableSignalingError('fallback republishMedia after ICE restart error', e));
    } finally {
      this.iceRestartInFlight?.delete(transport.id);
    }
  }

  private async republishMedia() {
    if (!this.device || this.isRepublishing || this.isIntentionalDisconnect) return;

    if (this.isSignalingOfflineOrReconnecting()) {
      console.warn('[WebRTC] Signaling is offline/reconnecting; deferring republishMedia() until WebSocket resumes.');
      this.pendingMediaRepublishOnReconnect = true;
      this.ensureSignalingReconnectScheduled();
      return;
    }

    if (this.iceReconnectAttempts >= this.maxIceReconnectAttempts) {
      console.error(`[WebRTC] Exceeded max ICE reconnect attempts (${this.maxIceReconnectAttempts}). Halting recovery.`);
      this.onConnectionStateChange?.('failed');
      return;
    }
    this.pendingMediaRepublishOnReconnect = false;
    this.iceReconnectAttempts++;
    
    this.isRepublishing = true;
    this.clearSendTransportDisconnectedRecovery?.();
    this.clearRecvTransportDisconnectedRecovery?.();
    this.clearAllIceRestartVerifyTimers?.();
    this.clearAllStaleWsIceFallbackTimers?.();
    this.transportDisconnectedSince?.clear();
    this.deferredIceRestartTransports?.clear();
    this.iceRestartInFlight?.clear();
    this.resetAudioFlowWatchdog?.();
    this.adaptationController?.resetForFreshTransports?.(performance.now());
    this.emitTelemetry('media_recovery_started');
    try {
    // Save current tracks
    const videoTrack = this.localVideoProducer?.track;
    const audioTrack = (this.localAudioProducer?.track && this.localAudioProducer.track.readyState === 'live')
      ? this.localAudioProducer.track
      : (this.rawAudioTrack && this.rawAudioTrack.readyState === 'live'
          ? this.rawAudioTrack
          : (this.localAudioProducer?.track || this.rawAudioTrack || undefined));
    if (audioTrack && !this.rawAudioTrack) {
      this.rawAudioTrack = audioTrack;
    }
    const shouldRecoverAudio = !this.isRecorderMode && (!!audioTrack || !this.desiredMicMuted || this.audioConnectionStatus !== 'not_started');
    // HF003.1: Do not carry over automatic network-adaptation pause onto freshly republished transports
    // (20s/30s blackout recovery). Only preserve pause if user explicitly enabled Audio-Only or backgrounded mobile.
    const wasPausedOnlyByNetwork = this.cameraSuppressedByNetwork && !this.isAudioOnlyMode && !this.cameraPausedByMobileBackground;
    const isVideoPaused = wasPausedOnlyByNetwork ? false : this.localVideoProducer?.paused;
    
    // Check screen share track
    const screenTrack = this.localScreenTrack;

    // Clean up old transports and old consumers BEFORE creating new transports so in-flight
    // newProducer events can never be consumed on the new recvTransport and then wiped at the end.
    // Preserve lastVideoKeyframeRequestAt & videoKeyframeRequestHistory across republishMedia()
    // so transport/consumer replacement never resets the 5s cooldown or 3-PLI/60s cap (HF002.4 / GOV-006).
    this.consumers?.forEach((consumer) => {
      try { consumer.close(); } catch { /* ignore */ }
    });
    this.consumers?.clear();
    this.producerToConsumer?.clear();
    this.inFlightConsumes?.clear();
    this.inFlightConsumerResumes?.clear();
    this.consumerMetadata?.clear();
    this.consumerPauseReasons?.clear();
    this.prevRemoteInboundRttMeasurements?.clear();
    this.prevInboundPacketsByStatId?.clear();
    this.prevInboundLossByStatId?.clear();
    this.prevInboundActiveByStatId?.clear();
    this.cumulativeActiveInboundLoss = 0;
    this.consumeQueue = [];
    this.sendIceReconnectAttempts = 0;
    this.recvIceReconnectAttempts = 0;

    if (this.sendTransport) this.sendTransport.close();
    if (this.recvTransport) this.recvTransport.close();
    
    this.localVideoProducer = null;
    this.localAudioProducer = null;
    this.sendTransport = null;
    this.recvTransport = null;

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      await this.request('reset_webrtc_state', 'webrtc_state_reset').catch((err) => {
        console.warn('[WebRTC] reset_webrtc_state warning during republish:', err);
      });
    }

    // Recreate transports (skip sendTransport in receive-only Recorder Mode)
    if (!this.isRecorderMode) {
      const sendTransportData = await this.request('createWebRtcTransport', 'transportCreated', { direction: 'send' });
      this.extractAndScheduleTurnRefresh(sendTransportData);
      this.sendTransport = this.device.createSendTransport(sendTransportData.transportParams);
      
      this.sendTransport.on('connect', async ({ dtlsParameters }: any, callback: any, errback: any) => {
        try {
          await this.request('connectWebRtcTransport', 'transportConnected', {
            transportId: this.sendTransport!.id,
            dtlsParameters
          });
          callback();
        } catch (error: any) { errback(error); }
      });

      this.sendTransport.on('produce', async ({ kind, rtpParameters, appData }: any, callback: any, errback: any) => {
        try {
          const isAudioMic = kind === 'audio' && (appData as any)?.source !== 'screen-audio';
          const shouldStartPaused = isAudioMic ? this.desiredMicMuted : false;
          const { id } = await this.request('produce', 'produced', {
            transportId: this.sendTransport!.id,
            kind,
            rtpParameters,
            appData,
            paused: shouldStartPaused
          });
          callback({ id });
        } catch (error: any) { errback(error); }
      });

      this.sendTransport.on('connectionstatechange', (state: any) => {
        console.log(`[WebRTC] Republish Send Transport ICE State changed to: ${state}`);
        if (state === 'connected') {
          this.sendIceReconnectAttempts = 0;
          if (!this.recvTransport || this.recvTransport.connectionState === 'connected') {
            this.iceReconnectAttempts = 0;
          }
          this.clearSendTransportDisconnectedRecovery();
          this.markTransportConnectedOrClosed(this.sendTransport?.id, true);
          this.expediteSignalingReconnectIfOffline?.('send_transport_connected');
        } else if (state === 'disconnected') {
          console.warn('[WebRTC] Republish Send Transport ICE State disconnected. Scheduling 6s ICE restart recovery...');
          this.scheduleSendTransportDisconnectedRecovery(this.sendTransport);
        } else if (state === 'failed') {
          this.clearSendTransportDisconnectedRecovery();
          const logFn = this.iceReconnectAttempts < this.maxIceReconnectAttempts ? console.warn : console.error;
          logFn('[WebRTC] Send Transport connection failed! Triggering ICE recovery...');
          this.restartTransportIce(this.sendTransport);
        } else if (state === 'closed') {
          this.clearSendTransportDisconnectedRecovery();
          this.markTransportConnectedOrClosed(this.sendTransport?.id);
        }
      });
    }

    const recvTransportData = await this.request('createWebRtcTransport', 'transportCreated', { direction: 'recv' });
    this.extractAndScheduleTurnRefresh(recvTransportData);
    this.recvTransport = this.device.createRecvTransport(recvTransportData.transportParams);

    this.recvTransport.on('connect', async ({ dtlsParameters }: any, callback: any, errback: any) => {
      try {
        await this.request('connectWebRtcTransport', 'transportConnected', {
          transportId: this.recvTransport!.id,
          dtlsParameters
        });
        callback();
      } catch (error: any) { errback(error); }
    });

    this.recvTransport.on('connectionstatechange', (state: any) => {
      console.log(`[WebRTC] Republish Receive Transport ICE State changed to: ${state}`);
      if (state === 'connected') {
        this.recvIceReconnectAttempts = 0;
        if (!this.sendTransport || this.sendTransport.connectionState === 'connected') {
          this.iceReconnectAttempts = 0;
        }
        this.clearRecvTransportDisconnectedRecovery();
        this.markTransportConnectedOrClosed(this.recvTransport?.id, true);
        this.expediteSignalingReconnectIfOffline?.('recv_transport_connected');
      } else if (state === 'disconnected') {
        console.warn('[WebRTC] Republish Receive Transport ICE State disconnected. Scheduling 6s ICE restart recovery...');
        this.scheduleRecvTransportDisconnectedRecovery(this.recvTransport);
      } else if (state === 'failed') {
        this.clearRecvTransportDisconnectedRecovery();
        const logFn = this.iceReconnectAttempts < this.maxIceReconnectAttempts ? console.warn : console.error;
        logFn('[WebRTC] Receive Transport connection failed! Triggering ICE restart...');
        this.restartTransportIce(this.recvTransport);
      } else if (state === 'closed') {
        this.clearRecvTransportDisconnectedRecovery();
        this.markTransportConnectedOrClosed(this.recvTransport?.id);
      }
    });

    // Republish saved tracks
    if (videoTrack) {
      if (videoTrack.readyState === 'live') {
        console.log('camera_reconnect_republish_started');
        const firstVideoCodec = this.device.rtpCapabilities.codecs?.find(c => c.kind === 'video');
        const isSVC = firstVideoCodec?.mimeType.toLowerCase().includes('av1') || firstVideoCodec?.mimeType.toLowerCase().includes('vp9');
        
        const encodings = WebRTCClient.buildCameraVideoEncodings(
          videoTrack,
          this.isLowBandwidth,
          Boolean(isSVC),
          this.isHDVideo,
          false
        );

        try {
          const videoCodec = this.device?.rtpCapabilities?.codecs?.find(
            (c: any) => c.mimeType.toLowerCase() === 'video/vp8'
          ) || this.device?.rtpCapabilities?.codecs?.find(
            (c: any) => c.mimeType.toLowerCase() === 'video/h264' && c.parameters?.['profile-level-id'] === '42e01f'
          );

          // HF003.1: mediasoup-client producer.pause() sets track.enabled = false on the underlying
          // MediaStreamTrack. Re-enable the track before republishing unpaused video after a blackout.
          if (!isVideoPaused && videoTrack.enabled === false) {
            videoTrack.enabled = true;
          }

          this.localVideoProducer = await this.sendTransport.produce({ 
            track: videoTrack,
            stopTracks: false,
            appData: { source: 'camera' },
            encodings,
            codec: videoCodec,
            codecOptions: { videoGoogleStartBitrate: 1000 },
            zeroRtpOnPause: true
          });
          // Do not carry over transient network-induced pause into a freshly republished camera producer
          const shouldStayPaused = Boolean(
            this.hostCameraBlocked ||
            this.isAudioOnlyMode ||
            this.cameraPausedByMobileBackground ||
            isVideoPaused
          );
          if (shouldStayPaused) {
            this.localVideoProducer.pause();
          } else {
            this.cameraSuppressedByNetwork = false;
            // HF003.1: Notify peers that camera is active after republish so stale network-suspended UI clears
            this.sendCameraState(true, false);
          }
          console.log('camera_reconnect_republish_completed');
        } catch (err) {
          console.log('camera_reconnect_republish_failed', err);
        }
      } else {
        console.log('camera_reconnect_republish_failed: track not live');
      }
    } else {
      console.log('camera_reconnect_skipped_camera_was_off');
    }
    
    if (shouldRecoverAudio) {
      if (audioTrack && audioTrack.readyState === 'live') {
        const handleAudioEnded = async () => {
          const onendedSnapshotVersion = this.micIntentVersion;
          console.warn(`[WebRTC] [MIC_INTENT: TRACK_ENDED] Microphone track ended unexpectedly after republish. Re-initializing hardware while preserving desiredMicMuted=${this.desiredMicMuted} (v${onendedSnapshotVersion})`);
          try {
            await this.enableMic(true, this.desiredMicMuted);
            if (this.desiredMicMuted) {
              this.pauseMic();
              this.sendMuteState(true);
            }
          } catch (err) {
            console.error('Failed to re-initialize mic after track ended:', err);
          }
        };
        if (!audioTrack.onended) {
          audioTrack.onended = handleAudioEnded;
        }
        if (this.rawAudioTrack && this.rawAudioTrack !== audioTrack && !this.rawAudioTrack.onended) {
          this.rawAudioTrack.onended = handleAudioEnded;
        }
        const opusCodec = this.device?.rtpCapabilities?.codecs?.find(
          (c: any) => c.mimeType.toLowerCase() === 'audio/opus'
        );
        if (this.desiredMicMuted) {
          audioTrack.enabled = false;
          if (this.rawAudioTrack) this.rawAudioTrack.enabled = false;
        }
        this.localAudioProducer = await this.sendTransport.produce({ 
          track: audioTrack,
          stopTracks: false,
          codecOptions: {
            opusFec: true,
            opusDtx: true,
            opusMaxAverageBitrate: 32000
          },
          appData: { source: 'mic' },
          codec: opusCodec,
          disableTrackOnPause: true,
          zeroRtpOnPause: true
        });
        this.onAudioTrackReplaced?.();
        this.resetAudioFlowWatchdog?.();
        this.emitTelemetry?.('audio_producer_republished', {
          producerId: this.localAudioProducer?.id,
          trackId: audioTrack?.id,
          desiredMicMuted: this.desiredMicMuted,
        });
        if (this.audioConnectionTimeoutId) {
          clearTimeout(this.audioConnectionTimeoutId);
          this.audioConnectionTimeoutId = undefined;
        }
        if (this.desiredMicMuted) {
          this.localAudioProducer.pause();
          if (this.rawAudioTrack) this.rawAudioTrack.enabled = false;
          if (audioTrack) audioTrack.enabled = false;
          if (this.localAudioProducer.track) this.localAudioProducer.track.enabled = false;
          this.setAudioConnectionStatus('muted');
          this.sendMuteState(true);
        } else {
          if (this.localAudioProducer.paused) this.localAudioProducer.resume();
          if (this.rawAudioTrack) this.rawAudioTrack.enabled = true;
          if (audioTrack) audioTrack.enabled = true;
          if (this.localAudioProducer.track) this.localAudioProducer.track.enabled = true;
          this.setAudioConnectionStatus('connected');
          this.sendMuteState(false);
        }
      } else {
        console.warn("[WebRTC] Mic track is closed during reconnect. Reacquiring hardware with desiredMicMuted=" + this.desiredMicMuted);
        this.emitTelemetry('mic_track_closed_detected');
        this.emitTelemetry('mic_reacquire_started');
        try {
          // Preserve explicit user mute intent during reconnect
          await this.enableMic(true, this.desiredMicMuted);
          this.emitTelemetry('mic_reacquire_success');
          if (this.desiredMicMuted) {
            this.pauseMic();
            this.sendMuteState(true);
          } else {
            this.sendMuteState(false);
          }
        } catch (e) {
          console.error("Failed to reacquire mic during reconnect:", e);
          this.emitTelemetry('mic_reacquire_failed');
          const errObj = e as any;
          const isHardwareOrPermissionError = ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'OverconstrainedError', 'SecurityError', 'AbortError'].includes(errObj?.name) ||
            (typeof errObj?.message === 'string' && errObj.message.includes('Microphones are locked'));
          if (!isHardwareOrPermissionError) {
            throw e;
          }
        }
      }
    }
    
    // SCREEN-002: Screen-share republish
    if (screenTrack) {
      this.emitTelemetry('screen_recovery_started');
      if (screenTrack.readyState === 'live') {
        this.emitTelemetry('screen_track_live_detected');
        
        let screenCodec;
        if (this.device.rtpCapabilities.codecs) {
          screenCodec = this.device.rtpCapabilities.codecs.find(
            (c: any) => c.mimeType.toLowerCase() === 'video/h264' && c.parameters?.['packetization-mode'] === 1
          );
        }

        // Clear screen share producer if exists
        if (this.screenShareProducer) {
          try {
            this.screenShareProducer.close();
          } catch (e) {
            console.warn('[WebRTC] Failed to close previous screen share producer', e);
          }
        }
        if (this.screenAudioShareProducer) {
          try {
            this.screenAudioShareProducer.close();
          } catch (e) {
            console.warn('[WebRTC] Failed to close previous screen audio producer', e);
          }
        }

        try {
          // Republish screen track
          this.screenShareProducer = await this.sendTransport.produce({
            track: screenTrack,
            stopTracks: false,
            codec: screenCodec,
            appData: { source: 'screen' },
            encodings: [{ maxBitrate: 1500000, maxFramerate: 15 }],
            codecOptions: { videoGoogleStartBitrate: 1000 }
          });
          this.emitTelemetry('screen_republish_success');
          // No need to manually request keyframe here since the server automatically asks for one on new producer creation,
          // but we can emit a log anyway
          this.emitTelemetry('screen_remote_consumers_recreated');
        } catch (e) {
          console.error("Failed to republish screen share:", e);
          this.emitTelemetry('screen_republish_failed');
          this.localScreenTrack = null;
        }
      } else {
        this.emitTelemetry('screen_track_ended_detected');
        this.localScreenTrack = null;
        if (this.screenShareProducer) {
          this.screenShareProducer.close();
          this.screenShareProducer = null;
        }
      }
      this.emitTelemetry('screen_recovery_completed');
    }
    
    this.emitTelemetry('media_recovery_completed');

    this.cameraSuppressedByNetwork = false;
    this.criticalStrikeCount = 0;
    this.recoveryStrikeCount = 0;
    this.adaptationController?.resetForFreshTransports?.(performance.now());
    if (
      this.localVideoProducer &&
      !this.localVideoProducer.closed &&
      this.localVideoProducer.paused &&
      !isVideoPaused &&
      this.desiredCameraOn &&
      !this.hostCameraBlocked &&
      !this.isAudioOnlyMode &&
      !this.cameraPausedByMobileBackground
    ) {
      if (this.localVideoProducer.track && this.localVideoProducer.track.enabled === false) {
        this.localVideoProducer.track.enabled = true;
      }
      this.localVideoProducer.resume();
      this.sendCameraState(true, false);
    }
    if (
      (this.degradationStage === 'audio_only' ||
        this.degradationStage === 'disconnected' ||
        this.degradationStage === 'transcript_only') &&
      !this.isAudioOnlyMode
    ) {
      this.setDegradationStage('normal', 'Connection restored');
    }

    // Re-fetch consumers on the fresh recvTransport (allowDuringRepublish=true so queued external newProducer events don't race)
    try {
      const res = await this.request('getProducers', 'producersList');
      for (const p of res.producers || []) {
        try {
          await this.consumeRemoteStream(p.producerId, p.participantId, p.userId, p.name, p.kind, p.appData, 0, true);
        } catch (err) {
          console.error(`Failed to consume producer ${p.producerId}:`, err);
        }
      }

      // Drain any newProducer events queued while republishMedia() was rebuilding transports
      if (this.pendingConsumes.length > 0) {
        const queued = this.pendingConsumes.splice(0, this.pendingConsumes.length);
        console.log(`[WebRTC] Draining ${queued.length} queued consume requests after republishMedia()...`);
        for (const req of queued) {
          if (this.producerToConsumer.has(req.producerId) || this.inFlightConsumes.has(req.producerId)) {
            continue;
          }
          try {
            await this.consumeRemoteStream(req.producerId, req.producerParticipantId, req.producerUserId, req.userName, req.kind, req.appData, 0, true);
          } catch (err) {
            console.error(`Failed to consume queued producer ${req.producerId}:`, err);
          }
        }
      }
    } catch (e) {
      this.logRecoverableSignalingError("Failed to re-sync producers after republish", e);
      throw e; // Throw so the main catch block can trigger a retry
    }
    
    } catch (err: any) {
      this.logRecoverableSignalingError("republishMedia failed", err);
      this.isRepublishing = false;
      if (this.isIntentionalDisconnect) return;

      const errMsg = typeof err?.message === 'string' ? err.message : '';
      if (this.ws && this.ws.readyState === this.getWsOpenState()) {
        const pongStaleMs = this.lastPongAt > 0 ? (Date.now() - this.lastPongAt) : 0;
        if (pongStaleMs > 15000) {
          // Half-open TCP socket during silent blackout (e.g. 30s netem drop):
          // Do not burn iceReconnectAttempts into permanent 'failed'; detach stale WS so reconnect recovers cleanly.
          this.iceReconnectAttempts = Math.max(0, this.iceReconnectAttempts - 1);
          this.pendingMediaRepublishOnReconnect = true;
          console.warn(`[WebRTC] republishMedia failed on stale signaling socket (no pong for ${pongStaleMs}ms). Closing socket to trigger clean reconnect...`);
          this.forceStaleSignalingReconnect('republish_stale_ws');
          return;
        }
        setTimeout(() => {
          if (!this.isIntentionalDisconnect) {
            console.warn("[WebRTC] Retrying republishMedia after failure...");
            this.republishMedia().catch((e) => this.logRecoverableSignalingError('republishMedia retry', e));
          }
        }, 2000);
      } else if (
        (this.isSignalingOfflineOrReconnecting() ||
          errMsg.includes('WebSocket is not connected') ||
          errMsg.includes('Signaling socket closed')) &&
        this.reconnectAttempts < this.maxReconnectAttempts
      ) {
        // Signaling socket is already closed/reconnecting (e.g. during 30s blackout):
        // Preserve 'reconnecting' state and defer republish until WebSocket reconnects.
        this.iceReconnectAttempts = Math.max(0, this.iceReconnectAttempts - 1);
        console.warn("[WebRTC] republishMedia interrupted by signaling disconnect; deferring until WebSocket reconnects.");
        this.pendingMediaRepublishOnReconnect = true;
        this.onConnectionStateChange?.('reconnecting');
        this.ensureSignalingReconnectScheduled();
      } else {
        this.onConnectionStateChange?.('failed');
      }
      return;
    } finally {
      this.isRepublishing = false;
      if (
        this.pendingMediaRepublishOnReconnect &&
        !this.isIntentionalDisconnect &&
        this.ws &&
        this.ws.readyState === this.getWsOpenState()
      ) {
        setTimeout(() => {
          if (!this.isIntentionalDisconnect && !this.isRepublishing && this.pendingMediaRepublishOnReconnect) {
            this.republishMedia().catch((e) => this.logRecoverableSignalingError('deferred republishMedia', e));
          }
        }, 250);
      }
    }
  }

  private async acquireCameraStream(deviceId?: string): Promise<MediaStream> {
    if (this.isRecorderMode) {
      throw new Error("Recorder mode cannot acquire camera stream");
    }
    
    this.cameraStartAttemptCount++;
    this.lastCameraErrorName = null;
    this.lastCameraErrorMessage = null;
    this.cameraFallbackReachedVideoTrue = false;

    // A. Selected device with safe ideal constraints
    const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
    const targetAspect = this.isWidescreenEnabled ? 16 / 9 : 4 / 3;
    
    // Cap mobile to 720p/960p max, desktop can go up to 1080p in HD
    const idealWidth = this.isHDVideo 
      ? (isMobile ? 1280 : (this.isWidescreenEnabled ? 1920 : 1280)) 
      : (this.isWidescreenEnabled ? 640 : 640);
    const idealHeight = this.isHDVideo 
      ? (isMobile ? 720 : (this.isWidescreenEnabled ? 1080 : 960)) 
      : (this.isWidescreenEnabled ? 360 : 480);

    const constraintsA: MediaStreamConstraints = {
      video: deviceId 
        ? { deviceId: { exact: deviceId }, width: { ideal: idealWidth }, height: { ideal: idealHeight }, aspectRatio: { ideal: targetAspect }, frameRate: { ideal: 24, max: 30 } }
        : { facingMode: "user", width: { ideal: idealWidth }, height: { ideal: idealHeight }, aspectRatio: { ideal: targetAspect }, frameRate: { ideal: 24, max: 30 } },
      audio: false
    };

    // B. Selected device only
    const constraintsB: MediaStreamConstraints = {
      video: deviceId ? { deviceId: { exact: deviceId } } : { facingMode: "user" },
      audio: false
    };

    // C. General safe camera fallback
    const constraintsC: MediaStreamConstraints = {
      video: { 
        width: { ideal: this.isWidescreenEnabled ? 640 : 640 }, 
        height: { ideal: this.isWidescreenEnabled ? 360 : 480 }, 
        aspectRatio: { ideal: targetAspect },
        frameRate: { ideal: 15, max: 24 } 
      },
      audio: false
    };

    // D. Absolute fallback
    const constraintsD: MediaStreamConstraints = {
      video: true,
      audio: false
    };

    const attempts = [
      { name: 'A (Ideal)', constraints: constraintsA },
      { name: 'B (Device Only)', constraints: constraintsB },
      { name: 'C (Safe)', constraints: constraintsC },
      { name: 'D (Fallback)', constraints: constraintsD }
    ];

    for (const attempt of attempts) {
      this.lastCameraConstraintAttempt = attempt.name;
      if (attempt.name === 'C (Safe)') console.log('camera_fallback_to_safe_profile');
      if (attempt.name === 'D (Fallback)') {
        this.cameraFallbackReachedVideoTrue = true;
        console.log('camera_fallback_to_video_true');
      }

      let retries = 2;
      while (retries > 0) {
        try {
          console.log(`camera_permission_requested`);
          console.log(`camera_constraint_attempt: ${attempt.name}`);
          const stream = await navigator.mediaDevices.getUserMedia(attempt.constraints);
          console.log(`camera_permission_granted`);
          console.log(`camera_constraint_success: ${attempt.name}`);
          return stream;
        } catch (err: any) {
          this.lastCameraErrorName = err.name;
          this.lastCameraErrorMessage = err.message;
          console.log(`camera_constraint_failed: ${attempt.name}`, err.name);
          retries--;
          
          if (err.name === 'NotAllowedError') {
            console.log(`camera_permission_denied`);
            console.log(`camera_permission_error: ${err.name}`);
            throw new Error("Permission denied: Please allow camera access in your browser or system settings.");
          } else if (err.name === 'NotFoundError') {
            console.log(`camera_permission_error: ${err.name}`);
            throw new Error("No camera found: Please connect a camera or continue audio-only.");
          } else if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
            console.log(`camera_permission_error: ${err.name}`);
            throw new Error("Camera busy: Another app may be using the camera, or the OS blocked it.");
          } else if (err.name === 'SecurityError') {
            console.log(`camera_permission_error: ${err.name}`);
            throw new Error("Security Error: Camera cannot be accessed in this context.");
          }
          
          if (err.name === 'AbortError' && retries > 0) {
            console.warn(`Camera start timeout (${attempt.name}), retrying... (${retries} left)`);
            
            // Release stuck camera hardware before retry only when necessary
            if (this.rawCameraStream) {
              this.rawCameraStream.getTracks().forEach(t => t.stop());
            }
            if (this.videoProcessor) {
              this.videoProcessor.stopProcessing();
            }
            await new Promise(r => setTimeout(r, 400));
          } else if (err.name === 'OverconstrainedError') {
            console.warn(`OverconstrainedError on attempt ${attempt.name}, falling back to next...`);
            break; 
          } else if (retries === 0 || err.name !== 'AbortError') {
             console.warn(`Camera error on attempt ${attempt.name}: ${err.name} - ${err.message}`);
             break;
          }
        }
      }
    }
    
    // Improve user-facing recovery
    throw new Error("Camera could not start. Please close other apps using the camera, check browser permission, and try again.");
  }

  public async enableCamera(): Promise<MediaStreamTrack> {
    if (!this.device || !this.sendTransport) throw new Error("Device not initialized");
    if (this.cameraStartInProgress) throw new Error("Camera start already in progress");
    
    this.cameraStartInProgress = true;
    try {
      this.emitTelemetry('video_permission_requested');
      // Cleanup existing camera producer if replacing
      if (this.localVideoProducer) {
        try { this.localVideoProducer.track?.stop(); } catch (_) {}
      this.localVideoProducer.close();
        console.log('camera_stale_track_cleared');
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({
            type: 'stop_producer',
            producerId: this.localVideoProducer.id,
            appData: { source: 'camera' }
          }));
        }
      }

      this.rawCameraStream = await this.acquireCameraStream(this.selectedVideoInputId);

    if (!this.rawCameraStream) {
      throw new Error("Failed to initialize camera stream");
    }
    this.emitTelemetry('video_track_ready');
    console.log('camera_track_ready');
    this.cameraPausedByMobileBackground = false;
    let videoTrack = this.rawCameraStream.getVideoTracks()[0];
    if (videoTrack) {
      this.attachMobileCameraTrackListeners(videoTrack);
    }

    // Initialize VideoProcessor lazily only when an active virtual background (blur/image) is selected;
    // when mode is 'none', publish the raw hardware camera track directly so backgrounding/occluding Chrome
    // behind another app while screen sharing never stalls camera frames on main-thread JS / 2D canvas work.
    let activeMode: VirtualBackgroundMode = 'none';
    if (this.isVirtualBackgroundEnabled) {
      if (this.videoProcessor) {
        activeMode = this.videoProcessor.getMode();
      } else {
        try {
          const saved = typeof localStorage !== 'undefined' ? localStorage.getItem("mtg_vb") : null;
          if (saved) {
            const parsed = JSON.parse(saved);
            if (parsed?.mode === 'blur' || parsed?.mode === 'image') {
              activeMode = parsed.mode;
              this.videoProcessor = new VideoProcessor();
              this.videoProcessor.onDegraded = (severity) => {
                if (this.onVbDegraded) this.onVbDegraded(severity);
              };
              this.videoProcessor.setMode(parsed.mode, parsed.image);
            }
          }
        } catch (e) {}
      }
    } else if (this.videoProcessor) {
      this.videoProcessor.stopProcessing();
    }

    if (this.isVirtualBackgroundEnabled && activeMode !== 'none' && this.videoProcessor) {
      const processedStream = this.videoProcessor.startProcessing(this.rawCameraStream);
      videoTrack = processedStream.getVideoTracks()[0];
    } else {
      if (this.videoProcessor) {
        this.videoProcessor.stopProcessing();
      }
      videoTrack = this.rawCameraStream.getVideoTracks()[0];
    }
    
    // 4. Robust Simulcast/SVC Configuration (Spatial & Temporal Scalability)
    const firstVideoCodec = this.device.rtpCapabilities.codecs?.find(c => c.kind === 'video');
    const isSVC = firstVideoCodec?.mimeType.toLowerCase().includes('av1') || firstVideoCodec?.mimeType.toLowerCase().includes('vp9');
    const isMobileDevice = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
    const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent);
    
    if (isIOS) console.log('ios_safari_camera_safeguards_enabled');

    const encodings = WebRTCClient.buildCameraVideoEncodings(
      videoTrack,
      this.isLowBandwidth,
      Boolean(isSVC),
      this.isHDVideo,
      isMobileDevice
    );

    // If a live producer already exists, just swap the track — no second produce()
    if (this.localVideoProducer && !this.localVideoProducer.closed) {
      this.emitTelemetry('video_producer_replacing_track');
      await this.localVideoProducer.replaceTrack({ track: videoTrack }).catch(() => {});
      console.log('camera_producer_track_replaced');
    } else {
      this.emitTelemetry('video_producer_creating');
      const videoCodec = isSVC
        ? firstVideoCodec
        : (this.device?.rtpCapabilities?.codecs?.find(
            (c: any) => c.mimeType?.toLowerCase() === 'video/vp8'
          ) || this.device?.rtpCapabilities?.codecs?.find(
            (c: any) => c.mimeType?.toLowerCase() === 'video/h264' && c.parameters?.['profile-level-id'] === '42e01f'
          ));
      this.localVideoProducer = await this.sendTransport.produce({ 
        track: videoTrack,
        stopTracks: false,
        encodings,
        ...(videoCodec ? { codec: videoCodec } : {}),
        codecOptions: { videoGoogleStartBitrate: 1000 },
        appData: { source: 'camera' },
        zeroRtpOnPause: true
      });

      this.localVideoProducer.on('trackended', () => {
        console.warn('camera_track_ended_unexpectedly');
      });

      this.localVideoProducer.on('transportclose', () => {
        this.localVideoProducer = null;
      });
      console.log('camera_producer_created_successfully');
    }

    if (this.ws?.readyState === WebSocket.OPEN) {
      console.log('camera_producer_id_sent_to_server');
      this.ws.send(JSON.stringify({ 
        type: 'new_producer', 
        producerId: this.localVideoProducer.id,
        appData: { source: 'camera' }
      }));
    }

    this.desiredCameraOn = true;
    this.cameraSuppressedByNetwork = false;
    this.adaptationController?.recoverFromTransientBlackout?.(performance.now());
    this.cameraStartInProgress = false;
    return videoTrack;
    } catch (e) {
      this.cameraStartInProgress = false;
      throw e;
    }
  }

  public async setVirtualBackground(mode: VirtualBackgroundMode, imageUrl?: string): Promise<MediaStreamTrack | null> {
    if (!this.isVirtualBackgroundEnabled && mode !== 'none') {
      console.warn("[webrtc] virtual_background_disabled_for_room: skipping model load");
      console.warn("[webrtc] virtual_background_model_load_skipped");
      return null;
    }

    if (mode === 'none') {
      if (this.videoProcessor) {
        this.videoProcessor.setMode('none');
        this.videoProcessor.stopProcessing();
      }
      if (!this.rawCameraStream) return null;
      const rawTrack = this.rawCameraStream.getVideoTracks()[0] || null;
      if (rawTrack && this.localVideoProducer && !this.localVideoProducer.closed) {
        await this.localVideoProducer.replaceTrack({ track: rawTrack }).catch(() => {});
      }
      return rawTrack;
    }

    if (!this.videoProcessor) {
      this.videoProcessor = new VideoProcessor();
      this.videoProcessor.onDegraded = (severity) => {
        if (this.onVbDegraded) this.onVbDegraded(severity);
      };
    }
    this.videoProcessor.setMode(mode, imageUrl);
    
    if (!this.rawCameraStream) return null;

    const processedStream = this.videoProcessor.startProcessing(this.rawCameraStream);
    const newTrack = processedStream.getVideoTracks()[0];
    
    if (this.localVideoProducer && !this.localVideoProducer.closed) {
      await this.localVideoProducer.replaceTrack({ track: newTrack }).catch(() => {});
    }
    return newTrack;
  }

  public disableCamera(preserveDesiredState: boolean = false) {
    if (!preserveDesiredState) {
      this.desiredCameraOn = false;
      this.cameraSuppressedByNetwork = false;
    }
    this.cameraPausedByMobileBackground = false;
    if (this.videoProcessor) {
      this.videoProcessor.stopProcessing();
    }
    if (this.rawCameraStream) {
      this.rawCameraStream.getTracks().forEach(t => t.stop());
      this.rawCameraStream = null;
    }
    if (this.localVideoProducer) {
      try { this.localVideoProducer.track?.stop(); } catch (_) {}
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
  }

  private isMobileBrowser(): boolean {
    return (
      typeof navigator !== 'undefined' &&
      /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent)
    );
  }

  private attachMobileCameraTrackListeners(rawTrack: MediaStreamTrack) {
    if (!this.isMobileBrowser()) return;
    const onSystemRevoke = (reason: 'track_muted' | 'track_ended') => {
      if (typeof document !== 'undefined' && document.hidden) {
        this.handleMobileCameraBackgroundSuspended(reason);
      }
    };
    rawTrack.onmute = () => onSystemRevoke('track_muted');
    rawTrack.onended = () => onSystemRevoke('track_ended');
  }

  private handleMobileCameraBackgroundSuspended(reason: string) {
    if (!this.isMobileBrowser()) return;
    if (!this.localVideoProducer || this.localVideoProducer.closed) return;
    if (this.cameraPausedByMobileBackground) return;

    console.log(`[WebRTC] Mobile browser backgrounded (${reason}): softly pausing camera to prevent frozen frame.`);
    this.cameraPausedByMobileBackground = true;
    try {
      if (!this.localVideoProducer.paused) {
        this.localVideoProducer.pause();
      }
    } catch (_) {}
    this.sendCameraState(false, false);
    this.onCameraBackgroundStateChange?.('paused');
  }

  public async recoverMobileBackgroundCamera(): Promise<void> {
    if (!this.cameraPausedByMobileBackground || this.mobileCameraRecoveryInProgress) return;
    this.mobileCameraRecoveryInProgress = true;

    try {
      const rawTrack = this.rawCameraStream?.getVideoTracks?.()[0];
      const trackStillAlive = !!rawTrack && rawTrack.readyState === 'live' && !rawTrack.muted;

      if (trackStillAlive && this.localVideoProducer && !this.localVideoProducer.closed) {
        console.log('[WebRTC] Mobile foreground return: camera track still live, resuming producer.');
        this.localVideoProducer.resume();
        this.cameraPausedByMobileBackground = false;
        this.sendCameraState(true, false);
        this.onCameraBackgroundStateChange?.('recovered', this.localVideoProducer.track || rawTrack);
        return;
      }

      console.log('[WebRTC] Mobile foreground return: camera track was revoked by OS, re-acquiring...');
      if (this.videoProcessor) {
        this.videoProcessor.stopProcessing();
      }
      if (this.rawCameraStream) {
        this.rawCameraStream.getTracks().forEach((t) => {
          try { t.stop(); } catch (_) {}
        });
        this.rawCameraStream = null;
      }

      const freshStream = await this.acquireCameraStream(this.selectedVideoInputId);
      if (!freshStream) {
        throw new Error('Failed to re-acquire camera stream');
      }
      this.rawCameraStream = freshStream;
      let freshTrack = freshStream.getVideoTracks()[0];
      if (freshTrack) {
        this.attachMobileCameraTrackListeners(freshTrack);
      }

      if (this.isVirtualBackgroundEnabled && this.videoProcessor && this.videoProcessor.getMode() !== 'none') {
        const processedStream = this.videoProcessor.startProcessing(this.rawCameraStream);
        freshTrack = processedStream.getVideoTracks()[0];
      }

      if (this.localVideoProducer && !this.localVideoProducer.closed && freshTrack) {
        await this.localVideoProducer.replaceTrack({ track: freshTrack });
        if (this.localVideoProducer.paused) {
          this.localVideoProducer.resume();
        }
        this.cameraPausedByMobileBackground = false;
        this.sendCameraState(true, false);
        this.onCameraBackgroundStateChange?.('recovered', freshTrack);
      } else {
        this.cameraPausedByMobileBackground = false;
        const recoveredTrack = await this.enableCamera();
        this.sendCameraState(true, false);
        this.onCameraBackgroundStateChange?.('recovered', recoveredTrack);
      }
    } catch (err) {
      console.error('[WebRTC] Mobile camera foreground recovery failed:', err);
      this.cameraPausedByMobileBackground = false;
      this.sendCameraState(false, false);
      this.onCameraBackgroundStateChange?.('failed');
    } finally {
      this.mobileCameraRecoveryInProgress = false;
    }
  }


  public disableMic() {
    if (this.audioConnectionTimeoutId) {
      clearTimeout(this.audioConnectionTimeoutId);
      this.audioConnectionTimeoutId = undefined;
    }
    this.setAudioConnectionStatus('not_started');
    if (this.rawAudioTrack) {
      this.rawAudioTrack.stop();
      this.rawAudioTrack = null;
    }
    if (this.localAudioProducer) {
      try { this.localAudioProducer.track?.stop(); } catch (_) {}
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
  }

  public async enableMic(isReconnect = false, startMuted?: boolean): Promise<MediaStreamTrack> {
    if (!this.device || !this.sendTransport) throw new Error("Device not initialized");
    if (startMuted !== undefined) {
      this.setDesiredMicMuted(startMuted, isReconnect ? 'RECONNECT_ENABLE_MIC' : 'INITIAL_ENABLE_MIC');
    }
    const snapshotIntentVersion = this.micIntentVersion;

    // Clear any pending timeout
    if (this.audioConnectionTimeoutId) {
      clearTimeout(this.audioConnectionTimeoutId);
      this.audioConnectionTimeoutId = undefined;
    }

    this.setAudioConnectionStatus(isReconnect ? 'reconnecting' : 'connecting');
    this.emitTelemetry('audio_connection_started');
    
    // 15-second timeout for audio connection
    this.audioConnectionTimeoutId = setTimeout(() => {
      this.emitTelemetry('audio_connection_timeout');
      this.setAudioConnectionStatus('failed');
    }, 15000);
    
    if (this.isRecorderMode) {
      throw new Error("Recorder mode cannot acquire microphone");
    }
    
    try {
      this.emitTelemetry('audio_permission_requested');
      let audioConstraints: any = { 
        deviceId: this.selectedAudioInputId ? { exact: this.selectedAudioInputId } : undefined,
        noiseSuppression: !this.isAINoiseSuppressionEnabled, // Turn off native if AI is active
        echoCancellation: true 
      };

      let stream: MediaStream | null = null;
      let retries = 2;
      while (retries > 0) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
          break;
        } catch (err: any) {
          retries--;
          if (err.name === 'OverconstrainedError' && retries > 0) {
            console.warn("OverconstrainedError on mic, falling back to default device...");
            delete audioConstraints.deviceId;
          } else {
            throw err;
          }
        }
      }
      
      if (!stream) throw new Error("Failed to initialize mic");

      // Check intent fencing after async getUserMedia
      if (this.micIntentVersion !== snapshotIntentVersion) {
        console.warn(`[WebRTC] [MIC_FENCING] enableMic getUserMedia completed with stale intent version (started at v${snapshotIntentVersion}, currently v${this.micIntentVersion}). Adopting latest desiredMicMuted=${this.desiredMicMuted}`);
      }
      let currentDesiredMuted = this.desiredMicMuted;

      const nextRawTrack = stream.getAudioTracks()[0];
      if (isReconnect && this.rawAudioTrack && this.rawAudioTrack !== nextRawTrack) {
        try {
          this.rawAudioTrack.onended = null;
          this.rawAudioTrack.stop();
        } catch {}
      }
      this.rawAudioTrack = nextRawTrack;
      this.rawAudioTrack.enabled = !currentDesiredMuted;
      this.emitTelemetry('audio_track_ready');
      
      let activeTrack = this.rawAudioTrack;
      
      // Apply AI Noise Suppression if enabled
      if (this.isAINoiseSuppressionEnabled && this.purifyInstance) {
        const rawStream = new MediaStream([this.rawAudioTrack]);
        const denoisedStream = await this.purifyInstance.processStream(rawStream);
        activeTrack = denoisedStream.getAudioTracks()[0];
        activeTrack.enabled = !currentDesiredMuted;
      }
      
      if (!this.localAudioProducer || this.localAudioProducer.closed) {
        this.emitTelemetry('audio_produce_started');
        const opusCodec = this.device?.rtpCapabilities?.codecs?.find(
          (c: any) => c.mimeType.toLowerCase() === 'audio/opus'
        );
        this.localAudioProducer = await this.sendTransport.produce({ 
          track: activeTrack,
          stopTracks: false,
          appData: { source: 'mic' },
          codec: opusCodec,
          codecOptions: {
            opusFec: true,
            opusDtx: true,
            opusMaxAverageBitrate: 32000
          },
          disableTrackOnPause: true,
          zeroRtpOnPause: true
        });
        this.emitTelemetry('audio_producer_created');
      } else {
        const prevProducerTrack = this.localAudioProducer.track;
        await this.localAudioProducer.replaceTrack({ track: activeTrack });
        if (prevProducerTrack && prevProducerTrack !== activeTrack && prevProducerTrack !== this.rawAudioTrack) {
          try {
            prevProducerTrack.onended = null;
            prevProducerTrack.stop();
          } catch {}
        }
      }

      // Final post-produce fencing re-evaluation
      if (this.micIntentVersion !== snapshotIntentVersion) {
        currentDesiredMuted = this.desiredMicMuted;
      }

      // Enforce producer pause and track disabled state immediately if desiredMicMuted
      if (currentDesiredMuted) {
        this.localAudioProducer.pause();
        if (this.rawAudioTrack) this.rawAudioTrack.enabled = false;
        if (activeTrack) activeTrack.enabled = false;
      } else {
        if (this.localAudioProducer.paused) this.localAudioProducer.resume();
        if (this.rawAudioTrack) this.rawAudioTrack.enabled = true;
        if (activeTrack) activeTrack.enabled = true;
      }

      // Handle unexpected track ends (e.g. mic unplugged)
      activeTrack.onended = async () => {
        const onendedSnapshotVersion = this.micIntentVersion;
        console.warn(`[WebRTC] [MIC_INTENT: TRACK_ENDED] Microphone track ended unexpectedly. Re-initializing hardware while preserving desiredMicMuted=${this.desiredMicMuted} (v${onendedSnapshotVersion})`);
        try {
          await this.enableMic(true, this.desiredMicMuted);
          if (this.desiredMicMuted) {
            this.pauseMic();
            this.sendMuteState(true);
          }
        } catch (err) {
          console.error("Failed to re-initialize mic:", err);
        }
      };

      if (this.rawAudioTrack && this.rawAudioTrack !== activeTrack) {
        this.rawAudioTrack.onended = activeTrack.onended;
      }
      this.emitTelemetry('audio_connection_ready');
      this.onAudioTrackReplaced?.();
      if (this.audioConnectionTimeoutId) {
        clearTimeout(this.audioConnectionTimeoutId);
        this.audioConnectionTimeoutId = undefined;
      }
      this.setAudioConnectionStatus(currentDesiredMuted || this.localAudioProducer?.paused ? 'muted' : 'connected');
      return activeTrack;
    } catch (err: any) {
      this.emitTelemetry('audio_connection_failed');
      if (this.audioConnectionTimeoutId) {
        clearTimeout(this.audioConnectionTimeoutId);
        this.audioConnectionTimeoutId = undefined;
      }
      this.setAudioConnectionStatus('failed');
      const isHardwareOrPermissionError = ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'OverconstrainedError', 'SecurityError'].includes(err?.name) ||
        (typeof err?.message === 'string' && err.message.includes('Microphones are locked'));
      if (!isReconnect || isHardwareOrPermissionError || this.iceReconnectAttempts >= this.maxIceReconnectAttempts) {
        this.onMicError?.(err);
      }
      throw err;
    }
  }

  public async setAINoiseSuppression(enable: boolean) {
    if (enable && !this.purifyInstance) {
      // Dynamically import to avoid SSR issues
      const { Purify } = await import('purify-voice');
      this.purifyInstance = new Purify();
      await this.purifyInstance.initialize();
    }
    
    this.isAINoiseSuppressionEnabled = enable;
    const noiseSnapshotVersion = this.micIntentVersion;
    
    if (this.localAudioProducer) {
      // Clean up old tracks
      if (this.localAudioProducer.track) {
        this.localAudioProducer.track.stop();
      }
      if (this.rawAudioTrack) {
        this.rawAudioTrack.stop();
      }

      // Re-acquire fresh microphone with correct constraints
      const stream = await navigator.mediaDevices.getUserMedia({ 
        audio: { 
          noiseSuppression: !enable, // Turn off native if AI is active
          echoCancellation: true 
        } 
      });
      
      if (this.micIntentVersion !== noiseSnapshotVersion) {
        console.warn(`[WebRTC] [MIC_FENCING] setAINoiseSuppression completed with stale intent version (started at v${noiseSnapshotVersion}, currently v${this.micIntentVersion}). Adopting latest desiredMicMuted=${this.desiredMicMuted}`);
      }
      const currentDesiredMuted = this.desiredMicMuted;

      this.rawAudioTrack = stream.getAudioTracks()[0];
      this.rawAudioTrack.enabled = !currentDesiredMuted;
      let activeTrack = this.rawAudioTrack;

      if (enable) {
        const rawStream = new MediaStream([this.rawAudioTrack]);
        const denoisedStream = await this.purifyInstance.processStream(rawStream);
        activeTrack = denoisedStream.getAudioTracks()[0];
        activeTrack.enabled = !currentDesiredMuted;
      }

      if (!this.localAudioProducer.closed) {
        await this.localAudioProducer.replaceTrack({ track: activeTrack });
      } else {
        const opusCodec = this.device?.rtpCapabilities?.codecs?.find(
          (c: any) => c.mimeType.toLowerCase() === 'audio/opus'
        );
        this.localAudioProducer = await this.sendTransport.produce({ 
          track: activeTrack,
          stopTracks: false, 
          appData: { source: 'mic' }, 
          codec: opusCodec, 
          codecOptions: {
            opusFec: true,
            opusDtx: true,
            opusMaxAverageBitrate: 32000
          },
          disableTrackOnPause: true, 
          zeroRtpOnPause: true 
        });
      }
      if (currentDesiredMuted || this.localAudioProducer.paused || this.audioConnectionStatus === 'muted') {
        if (this.rawAudioTrack) this.rawAudioTrack.enabled = false;
        activeTrack.enabled = false;
        this.localAudioProducer.pause();
      } else {
        if (this.rawAudioTrack) this.rawAudioTrack.enabled = true;
        activeTrack.enabled = true;
        if (this.localAudioProducer.paused) this.localAudioProducer.resume();
      }
      this.onAudioTrackReplaced?.();
      return activeTrack;
    }
    return undefined;
  }

  public getRawCameraTrack(): MediaStreamTrack | null {
    return this.rawCameraStream?.getVideoTracks?.()?.[0] ?? null;
  }

  public async switchDevice(kind: 'audio' | 'video', deviceId: string): Promise<MediaStreamTrack> {
    if (!this.device || !this.sendTransport) throw new Error("Device not initialized");

    if (kind === 'video' && this.cameraSwitchInProgress) {
      throw new Error("Camera switch already in progress");
    }

    const switchSnapshotVersion = this.micIntentVersion;
    let stream: MediaStream;
    let newTrack: MediaStreamTrack;

    if (kind === 'audio') {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: deviceId } } });
      newTrack = stream.getAudioTracks()[0];
      if (this.desiredMicMuted) {
        newTrack.enabled = false;
      }
    } else {
      this.cameraSwitchInProgress = true;
      try {
        stream = await this.acquireCameraStream(deviceId);
        newTrack = stream.getVideoTracks()[0];
      } catch (e) {
        this.cameraSwitchInProgress = false;
        throw e;
      }
    }

    const producer = kind === 'audio' ? this.localAudioProducer : this.localVideoProducer;

    if (producer && !producer.closed) {
      const oldTrack = producer.track;

      if (kind === 'audio') {
        if (this.micIntentVersion !== switchSnapshotVersion) {
          console.warn(`[WebRTC] [MIC_FENCING] switchDevice completed with stale intent version (started at v${switchSnapshotVersion}, currently v${this.micIntentVersion}). Adopting latest desiredMicMuted=${this.desiredMicMuted}`);
        }
        const currentDesiredMuted = this.desiredMicMuted;
        this.rawAudioTrack = newTrack;
        this.rawAudioTrack.enabled = !currentDesiredMuted;
        if (this.isAINoiseSuppressionEnabled && this.purifyInstance) {
          const rawStream = new MediaStream([this.rawAudioTrack]);
          const denoisedStream = await this.purifyInstance.processStream(rawStream);
          newTrack = denoisedStream.getAudioTracks()[0];
          newTrack.enabled = !currentDesiredMuted;
        }
      }

      // Replace the track in the Mediasoup producer
      if (kind === 'video') {
        try {
          this.rawCameraStream = stream;
          if (this.videoProcessor) {
            if (this.videoProcessor.getMode() !== 'none') {
              const processedStream = this.videoProcessor.startProcessing(this.rawCameraStream);
              newTrack = processedStream.getVideoTracks()[0];
            } else {
              this.videoProcessor.stopProcessing();
            }
          }
          await producer.replaceTrack({ track: newTrack });
          this.selectedVideoInputId = deviceId;
          // Only stop old track AFTER successful replacement
          if (oldTrack && oldTrack !== newTrack) {
            oldTrack.stop();
          }
        } catch (e) {
          // If replacement fails, keep the old track running
          console.error("Failed to replace video track, restoring old track", e);
          throw e;
        } finally {
          this.cameraSwitchInProgress = false;
        }
      } else {
        await producer.replaceTrack({ track: newTrack });
        const currentDesiredMuted = this.desiredMicMuted;
        if (currentDesiredMuted || producer.paused || this.audioConnectionStatus === 'muted') {
          if (this.rawAudioTrack) this.rawAudioTrack.enabled = false;
          newTrack.enabled = false;
          producer.pause();
        } else {
          if (this.rawAudioTrack) this.rawAudioTrack.enabled = true;
          newTrack.enabled = true;
          if (producer.paused) producer.resume();
        }
        if (oldTrack) {
          oldTrack.stop();
        }
        if (kind === 'audio') this.onAudioTrackReplaced?.();
      }
    } else {
      if (kind === 'audio') {
        if (this.micIntentVersion !== switchSnapshotVersion) {
          console.warn(`[WebRTC] [MIC_FENCING] switchDevice create completed with stale intent version (started at v${switchSnapshotVersion}, currently v${this.micIntentVersion}). Adopting latest desiredMicMuted=${this.desiredMicMuted}`);
        }
        const currentDesiredMuted = this.desiredMicMuted;
        this.rawAudioTrack = newTrack;
        this.rawAudioTrack.enabled = !currentDesiredMuted;
        let activeTrack = newTrack;
        if (this.isAINoiseSuppressionEnabled && this.purifyInstance) {
          const rawStream = new MediaStream([this.rawAudioTrack]);
          const denoisedStream = await this.purifyInstance.processStream(rawStream);
          activeTrack = denoisedStream.getAudioTracks()[0];
          activeTrack.enabled = !currentDesiredMuted;
        }
        const opusCodec = this.device?.rtpCapabilities?.codecs?.find(
          (c: any) => c.mimeType.toLowerCase() === 'audio/opus'
        );
        this.localAudioProducer = await this.sendTransport.produce({ 
          track: activeTrack,
          stopTracks: false, 
          appData: { source: 'mic' }, 
          codec: opusCodec, 
          codecOptions: {
            opusFec: true,
            opusDtx: true,
            opusMaxAverageBitrate: 32000
          },
          disableTrackOnPause: true, 
          zeroRtpOnPause: true 
        });
        if (currentDesiredMuted || this.localAudioProducer.paused || this.audioConnectionStatus === 'muted') {
          if (this.rawAudioTrack) this.rawAudioTrack.enabled = false;
          activeTrack.enabled = false;
          this.localAudioProducer.pause();
        } else {
          if (this.rawAudioTrack) this.rawAudioTrack.enabled = true;
          activeTrack.enabled = true;
          if (this.localAudioProducer.paused) this.localAudioProducer.resume();
        }
        this.onAudioTrackReplaced?.();
        this.resetAudioFlowWatchdog?.();
      } else {
        this.rawCameraStream = stream;
        if (this.videoProcessor && this.videoProcessor.getMode() !== 'none') {
           const processedStream = this.videoProcessor.startProcessing(this.rawCameraStream);
           newTrack = processedStream.getVideoTracks()[0];
        }
        const isMobileDevice = /android|webos|iphone|ipad|ipod|blackberry|iemobile|opera mini/i.test(navigator.userAgent);
        const encodings = this.isLowBandwidth 
          ? [{ maxBitrate: 150000 }] 
          : isMobileDevice
            ? [{ maxBitrate: 600000, maxFramerate: 30 }]
            : [
                { scaleResolutionDownBy: 4, maxBitrate: 150000, maxFramerate: 15 },
                { scaleResolutionDownBy: 2, maxBitrate: 500000, maxFramerate: 30 },
                { scaleResolutionDownBy: 1, maxBitrate: 1500000, maxFramerate: 30 }
              ];
          
        const videoCodec = this.device?.rtpCapabilities?.codecs?.find(
          (c: any) => c.mimeType.toLowerCase() === 'video/vp8'
        ) || this.device?.rtpCapabilities?.codecs?.find(
          (c: any) => c.mimeType.toLowerCase() === 'video/h264' && c.parameters?.['profile-level-id'] === '42e01f'
        );

        this.localVideoProducer = await this.sendTransport.produce({ 
          track: newTrack, 
          appData: { source: 'camera' },
          encodings,
          codec: videoCodec,
          codecOptions: { videoGoogleStartBitrate: this.isLowBandwidth ? 50 : 1000 },
          zeroRtpOnPause: true
        });
        this.selectedVideoInputId = deviceId;
        this.cameraSwitchInProgress = false;
      }
    }

    return newTrack;
  }

  // --- Media Controls ---
  
  public pauseMic() {
    this.setDesiredMicMuted(true, 'USER_PAUSE_MIC');
    this.resetAudioFlowWatchdog(true);
    if (this.localAudioProducer && !this.localAudioProducer.paused) {
      this.localAudioProducer.pause();
    }
    if (this.rawAudioTrack) {
      this.rawAudioTrack.enabled = false;
    }
    if (this.localAudioProducer?.track) {
      this.localAudioProducer.track.enabled = false;
    }
    if (this.audioConnectionTimeoutId) {
      clearTimeout(this.audioConnectionTimeoutId);
      this.audioConnectionTimeoutId = undefined;
      this.emitTelemetry('audio_connection_status_reset_on_mute');
    }
    this.setAudioConnectionStatus('muted');
  }

  public async resumeMic() {
    this.setDesiredMicMuted(false, 'USER_RESUME_MIC');
    this.resetAudioFlowWatchdog(true);
    const isRawTrackZombieMuted = this.rawAudioTrack?.muted === true;
    if (
      !this.localAudioProducer ||
      this.localAudioProducer.closed ||
      this.localAudioProducer.track?.readyState === 'ended' ||
      this.rawAudioTrack?.readyState === 'ended' ||
      isRawTrackZombieMuted
    ) {
      console.warn(
        isRawTrackZombieMuted
          ? "[WebRTC] Microphone track is OS/hardware muted (zombie track) on resume. Re-acquiring hardware..."
          : "[WebRTC] Microphone track is ended or producer is closed. Re-initializing hardware."
      );
      try {
        if (isRawTrackZombieMuted && this.isAINoiseSuppressionEnabled) {
          await this.rebuildPurifyVoicePipeline();
        }
        await this.enableMic(true, false);
      } catch (e) {
        console.error("[WebRTC] Failed to re-initialize mic during resume:", e);
      }
    } else if (this.localAudioProducer.paused) {
      this.localAudioProducer.resume();
      this.setAudioConnectionStatus('connected');
    } else if (this.audioConnectionStatus === 'failed' || this.audioConnectionStatus === 'muted') {
      this.setAudioConnectionStatus('connected');
    }
    if (this.rawAudioTrack) {
      this.rawAudioTrack.enabled = true;
    }
    if (this.localAudioProducer?.track) {
      this.localAudioProducer.track.enabled = true;
    }
  }

  public pauseCamera() {
    if (this.localVideoProducer && !this.localVideoProducer.paused) {
      this.localVideoProducer.pause();
    }
  }

  public requestScreenKeyframe(consumerId: string) {
    this.requestBoundedVideoKeyframe(consumerId, 'request_screen_keyframe');
  }

  public resumeCamera() {
    if (this.localVideoProducer && this.localVideoProducer.paused) {
      this.localVideoProducer.resume();
    }
  }

  private isStartingScreenShare: boolean = false;
  private screenShareAbortRequested: boolean = false;

  public async enableScreenShare(
    mode: 'detail' | 'motion' = 'detail',
    onTrackReady?: (track: MediaStreamTrack) => void
  ): Promise<MediaStreamTrack> {
    if (!this.device || !this.sendTransport) throw new Error("Device not initialized");
    if ((this.screenShareProducer && !this.screenShareProducer.closed) || this.isStartingScreenShare) {
      throw new Error("Screen share already active");
    }
    if (!navigator.mediaDevices?.getDisplayMedia || /android|webos|iphone|ipad|ipod|blackberry|iemobile|opera mini|samsungbrowser/i.test(navigator.userAgent)) {
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'action_unsupported', reason: 'SCREEN_SHARE_UNSUPPORTED' }));
      }
      throw new Error("SCREEN_SHARE_UNSUPPORTED");
    }

    this.isStartingScreenShare = true;
    this.screenShareAbortRequested = false;
    try {
      const isMotion = mode === 'motion';
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: isMotion ? { ideal: 30, max: 30 } : { ideal: 15, max: 20 } },
        audio: true
      });
      const screenTrack = stream.getVideoTracks()[0];
      const screenAudioTrack = stream.getAudioTracks()[0];
      if (this.screenShareAbortRequested || this.isIntentionalDisconnect) {
        try { screenTrack?.stop(); } catch {}
        try { screenAudioTrack?.stop(); } catch {}
        throw new Error("SCREEN_SHARE_CANCELLED");
      }
      try {
        if ('contentHint' in screenTrack) {
          (screenTrack as any).contentHint = mode;
        }
      } catch {
        // Browser does not support contentHint
      }
      this.localScreenTrack = screenTrack;
      if (screenAudioTrack) {
        this.localScreenAudioTrack = screenAudioTrack;
      }
      onTrackReady?.(screenTrack);

      // Prioritize VP8, fallback to H264 Baseline for Safari/iOS compatibility
      const screenCodec = this.device.rtpCapabilities.codecs?.find(
        (c: any) => c.mimeType.toLowerCase() === 'video/vp8'
      ) || this.device.rtpCapabilities.codecs?.find(
        (c: any) => c.mimeType.toLowerCase() === 'video/h264' && c.parameters?.['profile-level-id'] === '42e01f'
      );

      // Create a SEPARATE producer — camera producer stays untouched
      this.screenShareProducer = await this.sendTransport.produce({
        track: screenTrack,
        stopTracks: false,
        codec: screenCodec,
        appData: { source: 'screen', contentMode: mode }, // Tag so remote peers render in screen overlay, not tile
        encodings: [
          isMotion
            ? { maxBitrate: 2500000, maxFramerate: 30 }
            : { maxBitrate: 1500000, maxFramerate: 15 }
        ],
        codecOptions: { videoGoogleStartBitrate: 1000 }
      });

      if (this.screenShareAbortRequested || this.isIntentionalDisconnect) {
        this.stopScreenShareProducer();
        throw new Error("SCREEN_SHARE_CANCELLED");
      }

      // Check for audio track and produce it
      if (screenAudioTrack) {
        this.screenAudioShareProducer = await this.sendTransport.produce({
          track: screenAudioTrack,
          appData: { source: 'screen-audio' }
        });
        if (this.screenShareAbortRequested || this.isIntentionalDisconnect) {
          this.stopScreenShareProducer();
          throw new Error("SCREEN_SHARE_CANCELLED");
        }
        // Optionally stop sharing when audio track ends (unlikely unless video track ends too)
        screenAudioTrack.onended = () => {
          this.stopScreenShareProducer();
        };
      }

      // Auto-stop when user clicks browser's native "Stop sharing" button
      screenTrack.onended = () => {
        this.stopScreenShareProducer();
      };

      return screenTrack;
    } finally {
      this.isStartingScreenShare = false;
    }
  }

  public async disableScreenShare(options?: { serverAlreadyClosed?: boolean }): Promise<void> {
    this.stopScreenShareProducer(options);
  }

  private stopScreenShareProducer(options?: { serverAlreadyClosed?: boolean }) {
    this.screenShareAbortRequested = true;
    if (this.screenShareProducer) {
      const producerId = this.screenShareProducer.id;
      // Tell the server FIRST so it can broadcast screen_share_stopped to all peers
      // and trigger producerclose on all remote consumers
      if (!options?.serverAlreadyClosed && this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({
          type: 'stop_producer',
          producerId,
          appData: { source: 'screen' }
        }));
      }
      // Stop the track so the OS browser sharing indicator disappears
      try {
        this.screenShareProducer.track?.stop();
      } catch (e) {}
      try {
        this.screenShareProducer.close();
      } catch (e) {}
      this.screenShareProducer = null;
      
      if (!options?.serverAlreadyClosed) {
        this.onScreenShareStopped?.(this.userId || '', producerId, this.participantId);
      }
    }

    if (this.localScreenTrack) {
      try {
        this.localScreenTrack.stop();
      } catch (e) {}
      this.localScreenTrack = null;
    }
    
    if (this.screenAudioShareProducer) {
      const audioProducerId = this.screenAudioShareProducer.id;
      if (!options?.serverAlreadyClosed && this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({
          type: 'stop_producer',
          producerId: audioProducerId,
          appData: { source: 'screen-audio' }
        }));
      }
      try {
        this.screenAudioShareProducer.track?.stop();
      } catch (e) {}
      try {
        this.screenAudioShareProducer.close();
      } catch (e) {}
      this.screenAudioShareProducer = null;
    }

    if (this.localScreenAudioTrack) {
      try {
        this.localScreenAudioTrack.stop();
      } catch (e) {}
      this.localScreenAudioTrack = null;
    }
  }

  public sortProducersByPriority(producers: any[]): any[] {
    const getPriority = (msg: any): number => {
      if (msg?.kind === 'audio') return 1; // Audio (mic & screen-audio) first
      if (msg?.kind === 'video' && msg?.appData?.source === 'screen') return 2; // Screen share second
      if (msg?.kind === 'video') return 3; // Camera video third
      return 4; // Others last
    };
    return [...producers].sort((a, b) => getPriority(a) - getPriority(b));
  }

  private enqueueConsume(msg: any) {
    // Priority: Audio (1) > Screenshare (2) > Camera (3) > Other (4)
    let priority = 4;
    if (msg.kind === 'audio') priority = 1;
    else if (msg.kind === 'video' && msg.appData?.source === 'screen') priority = 2;
    else if (msg.kind === 'video') priority = 3;

    this.consumeQueue.push({ ...msg, priority, enqueuedAt: Date.now() });
    if (this.consumeQueue.length > this.consumeQueueMaxDepth) {
      this.consumeQueueMaxDepth = this.consumeQueue.length;
    }

    // Sort by priority (lower number first)
    this.consumeQueue.sort((a, b) => a.priority - b.priority);

    if (!this.consumeQueueProcessing) {
      this.processConsumeQueue();
    }
  }

  private async processConsumeQueue() {
    this.consumeQueueProcessing = true;
    
    while (this.consumeQueue.length > 0) {
      const batch = this.consumeQueue.splice(0, this.MAX_CONSUMES_PER_BATCH);
      const promises = batch.map(async (msg) => {
        const waitTime = Date.now() - msg.enqueuedAt;
        this.consumeWaitTimes.push(waitTime);
        if (this.consumeWaitTimes.length > 100) this.consumeWaitTimes.shift(); // Keep recent 100
        
        try {
          await this.consumeRemoteStream(msg.producerId, msg.participantId, msg.userId, msg.name, msg.kind, msg.appData);
        } catch (error) {
          console.error(`[WebRTC] Error consuming queued stream for ${msg.producerId}:`, error);
        }
      });
      
      await Promise.allSettled(promises);
      
      // Log telemetry periodically
      if (this.consumeWaitTimes.length >= 10 && this.consumeWaitTimes.length % 10 === 0) {
        const avg = this.consumeWaitTimes.reduce((a, b) => a + b, 0) / this.consumeWaitTimes.length;
        const max = Math.max(...this.consumeWaitTimes);
        console.log(`[WebRTC] Consume Queue Stats: Size=${this.consumeQueue.length}, MaxDepth=${this.consumeQueueMaxDepth}, AvgWait=${avg.toFixed(1)}ms, MaxWait=${max}ms`);
      }
      
      if (this.consumeQueue.length > 0) {
        await new Promise(resolve => setTimeout(resolve, this.BATCH_INTERVAL_MS));
      }
    }
    
    this.consumeQueueProcessing = false;
  }

  private async consumeRemoteStream(producerId: string, producerParticipantId: string | undefined, producerUserId: string, userName: string | undefined, kind: string, appData?: Record<string, any>, retryCount: number = 0, allowDuringRepublish: boolean = false) {
    if (this.participantId && producerParticipantId === this.participantId) {
      console.log(`[WebRTC] consume_request_skipped_self_producer for ${kind} (producer: ${producerId})`);
      return;
    }
    if (!this.device || !this.recvTransport || (this.isRepublishing && !allowDuringRepublish)) {
      console.log(`[WebRTC] Queuing consume request for ${kind} (producer: ${producerId}) until transport is ready`);
      this.pendingConsumes.push({ producerId, producerParticipantId, producerUserId, userName, kind, appData });
      return;
    }

    const transportId = this.recvTransport.id;
    const generation = this.sessionGeneration || 0;
    const canonicalKey = this.getConsumerKey(producerId, transportId, generation);

    if (this.inFlightConsumes.has(canonicalKey)) {
      console.log(`[WebRTC] Consume already in flight for ${canonicalKey}`);
      return this.inFlightConsumes.get(canonicalKey);
    }

    const existingConsumerId = this.producerToConsumer.get(producerId);
    if (existingConsumerId) {
      const existingConsumer = this.consumers.get(existingConsumerId);
      if (existingConsumer && !existingConsumer.closed) {
        console.log(`[WebRTC] Existing active consumer ${existingConsumerId} already present for producer ${producerId}`);
        return;
      }
    }

    const source = appData?.source || (kind === 'audio' ? 'audio' : 'camera');
    console.log(`[WebRTC] Requesting to consume ${kind} (source: ${source}) from user ${producerParticipantId || producerUserId} (Producer ID: ${producerId})...`);

    const consumePromise = (async () => {
      let consumer: Consumer | null = null;
      try {
        const { id, kind: consumerKind, rtpParameters, producerPaused } = await this.request('consume', 'consumed', {
          transportId: this.recvTransport!.id,
          producerId,
          rtpCapabilities: this.device!.rtpCapabilities
        });

        console.log(`[WebRTC] Creating local consumer for ${kind} (source: ${source})... (Consumer ID: ${id})`);
        consumer = await this.recvTransport!.consume({
          id,
          producerId,
          kind: consumerKind,
          rtpParameters,
          // Carry source tag and authoritative SFU producer pause state forward to onNewConsumer callback
          appData: {
            source,
            ...(typeof producerPaused === 'boolean' ? { producerPaused } : {}),
          }
        });

        this.consumers.set(consumer.id, consumer);
        this.producerToConsumer.set(producerId, consumer.id);

        this.registerConsumerMetadata({
          consumerId: consumer.id,
          producerId,
          participantId: producerParticipantId,
          userId: producerUserId,
          kind: consumerKind as 'audio' | 'video',
          source: source as 'camera' | 'screen' | 'mic' | 'screen-audio',
          isScreenShare: source === 'screen',
          isActiveSpeaker: false,
          isPinned: false,
          isVisibleOnScreen: true,
          maxSpatialLayers: source === 'screen' ? 1 : 3
        });

        consumer.on('transportclose', () => {
          this.consumers.delete(consumer!.id);
          this.unregisterConsumerMetadata(consumer!.id);
          this.producerToConsumer.delete(producerId);
        });
        
        consumer.on('pause', () => {
          console.log(`[WebRTC] Consumer ${id} paused by SFU`);
        });

        consumer.on('resume', () => {
          console.log(`[WebRTC] Consumer ${id} resumed by SFU`);
        });

        if (consumerKind === 'audio' && !this.firstAudioEmitted) {
          this.firstAudioEmitted = true;
          this.emitTelemetry('time_to_first_audio');
        }
        if (consumerKind === 'video' && !this.firstVideoEmitted) {
          this.firstVideoEmitted = true;
          this.emitTelemetry('time_to_first_video');
          this.reportFirstVideoRendered();
        }

        this.onNewConsumer?.(consumer, producerParticipantId || producerUserId, userName);
        
        // Tell the backend to resume sending media (unpause the consumer)
        if (this.isAudioOnlyMode && consumerKind === 'video' && source !== 'screen') {
          console.log(`[WebRTC] Audio-only mode active. Keeping video consumer ${id} paused.`);
        } else {
          console.log(`[WebRTC] Resuming consumer ${id} on server...`);
          try {
            await this.resumeConsumerOnServer(consumer.id);
            console.log(`[WebRTC] Consumer ${id} successfully resumed! Media should flow now.`);
            // HF003.1: Immediately request High layer on GOOD downlink so 2-party calls don't start at 80x60 Layer 0
            if (
              consumerKind === 'video' &&
              this.adaptationController.getCurrentQuality().downlink === 'GOOD' &&
              this.ws?.readyState === this.getWsOpenState()
            ) {
              this.ws.send(JSON.stringify({
                type: 'set_consumer_adaptation',
                adaptationEpoch: this.adaptationController.getCurrentQuality().epoch,
                changes: [{
                  consumerId: consumer.id,
                  spatialLayer: 2,
                  temporalLayer: 2,
                  priority: source === 'screen' ? 255 : 192,
                  pausedByNetwork: false,
                }],
              }));
            }
          } catch (resumeErr) {
            console.error(`[WebRTC] Failed to resume consumer ${id}, closing consumer only (R1):`, resumeErr);
            // Targeted cleanup of failed consumer ONLY — NEVER close shared recvTransport (R1)
            try {
              consumer.close();
            } catch (_) {}
            this.consumers.delete(consumer.id);
            this.producerToConsumer.delete(producerId);
            this.unregisterConsumerMetadata(consumer.id);
            throw resumeErr;
          }
        }
      } catch (e) {
        console.warn(`[WebRTC] Failed to consume stream (it may have been closed):`, e);
        const errMsg = String((e as any)?.message || e || '');
        const isTerminal = errMsg.includes('PRODUCER_CLOSED') || errMsg.includes('SELF_CONSUME_NOT_ALLOWED');
        if (!isTerminal && retryCount < 3 && !this.isIntentionalDisconnect) {
          const delayMs = 500 * Math.pow(2, retryCount);
          setTimeout(() => {
            if (!this.isIntentionalDisconnect && this.recvTransport && !this.recvTransport.closed) {
              this.consumeRemoteStream(producerId, producerParticipantId, producerUserId, userName, kind, appData, retryCount + 1).catch(() => {});
            }
          }, delayMs);
        }
      } finally {
        this.inFlightConsumes.delete(canonicalKey);
      }
    })();

    this.inFlightConsumes.set(canonicalKey, consumePromise);
    return consumePromise;
  }

  public enableAudioOnlyMode() {
    this.isAudioOnlyMode = true;
    this.cameraWasOnBeforeAudioOnly = Boolean(
      this.desiredCameraOn || (this.localVideoProducer && !this.localVideoProducer.closed)
    );
    this.disableCamera(true);
    
    // Pause all existing video consumers locally and on server, EXCEPT screenshares
    for (const [id, consumer] of this.consumers.entries()) {
      if (consumer.kind === 'video' && consumer.appData?.source !== 'screen') {
        consumer.pause();
        this.request('pause_consumer', 'consumer_paused', { consumerId: id }).catch((err) => this.logRecoverableSignalingError(`pause_consumer(${id})`, err));
      }
    }
  }

  private restoreNetworkPausedVideo() {
    // Respect user-selected manual Audio-Only Mode in Settings
    if (this.isAudioOnlyMode) return;

    for (const [id, consumer] of this.consumers.entries()) {
      if (consumer.kind === 'video' && consumer.appData?.source !== 'screen') {
        const reasons = this.consumerPauseReasons?.get(id);
        const hadNetworkPause = reasons?.delete('NETWORK') ?? false;
        const remainingReasons = reasons?.size ?? 0;
        if (hadNetworkPause && remainingReasons === 0 && consumer.paused) {
          this.resumeConsumerOnServer(id)
            .then(() => {
              consumer.resume();
              this.requestBoundedVideoKeyframe(id);
            })
            .catch((err) => {
              this.logRecoverableSignalingError(`restoreNetworkPausedVideo resume(${id})`, err);
            });
        }
      }
    }

    // Outgoing camera restoration (strictly separated from incoming video, Amendment 2):
    // Only resume if camera was paused solely by network adaptation AND user/host/mobile policy allows it.
    if (this.cameraSuppressedByNetwork && this.localVideoProducer && !this.localVideoProducer.closed) {
      this.cameraSuppressedByNetwork = false;
      if (this.desiredCameraOn && !this.hostCameraBlocked && !this.isAudioOnlyMode && !this.cameraPausedByMobileBackground) {
        if (this.localVideoProducer.track && this.localVideoProducer.track.enabled === false) {
          this.localVideoProducer.track.enabled = true;
        }
        this.localVideoProducer.resume();
        this.sendCameraState(true, false);
        console.log('[ADAPTATION] Camera publication resumed after network recovery');
      }
    }
  }

  public disableAudioOnlyMode() {
    this.isAudioOnlyMode = false;
    
    // 1. Incoming video restoration (BOT-08): resume all non-user-paused video consumers
    // even if 'NETWORK' pause reason was already cleared by automatic recovery, and request a bounded keyframe.
    for (const [id, consumer] of this.consumers.entries()) {
      if (consumer.kind === 'video' && consumer.appData?.source !== 'screen') {
        const reasons = this.consumerPauseReasons?.get(id);
        reasons?.delete('NETWORK');
        const remainingReasons = reasons?.size ?? 0;
        if (remainingReasons === 0) {
          this.resumeConsumerOnServer(id)
            .then(() => {
              if (consumer.paused) {
                consumer.resume();
              }
              this.requestBoundedVideoKeyframe(id);
            })
            .catch((err) => {
              this.logRecoverableSignalingError(`disableAudioOnlyMode resume(${id})`, err);
            });
        }
      }
    }

    // 2. Outgoing camera restoration (Amendment 2): strictly preserve explicit user camera intent,
    // host camera locks, and mobile background state — never unconditionally enable or broadcast camera ON.
    if (this.cameraSuppressedByNetwork && this.localVideoProducer && !this.localVideoProducer.closed) {
      this.cameraSuppressedByNetwork = false;
      if (this.desiredCameraOn && !this.hostCameraBlocked && !this.cameraPausedByMobileBackground) {
        if (this.localVideoProducer.track && this.localVideoProducer.track.enabled === false) {
          this.localVideoProducer.track.enabled = true;
        }
        this.localVideoProducer.resume();
        this.sendCameraState(true, false);
        console.log('[ADAPTATION] Camera publication resumed via Restore Video');
      }
    } else if (this.cameraWasOnBeforeAudioOnly && this.desiredCameraOn && !this.localVideoProducer && !this.hostCameraBlocked && !this.cameraPausedByMobileBackground) {
      this.cameraWasOnBeforeAudioOnly = false;
      this.enableCamera().then(() => {
        if (this.localVideoProducer && !this.localVideoProducer.closed && !this.localVideoProducer.paused) {
          this.sendCameraState(true, false);
        }
      }).catch(() => {});
    } else {
      this.cameraWasOnBeforeAudioOnly = false;
    }
  }

  public async setScreenShareContentMode(mode: 'detail' | 'motion'): Promise<void> {
    if (this.localScreenTrack && 'contentHint' in this.localScreenTrack) {
      try {
        (this.localScreenTrack as any).contentHint = mode;
      } catch {
        // ignore unsupported browser
      }
    }
    const sender = this.screenShareProducer?.rtpSender;
    if (sender && typeof sender.getParameters === 'function' && typeof sender.setParameters === 'function') {
      try {
        const params = sender.getParameters();
        if (params.encodings && params.encodings.length > 0) {
          params.encodings[0].maxBitrate = mode === 'motion' ? 2500000 : 1500000;
          params.encodings[0].maxFramerate = mode === 'motion' ? 30 : 15;
          await sender.setParameters(params);
        }
      } catch {
        // ignore dynamic setParameters failure
      }
    }
  }

  public async pauseRemoteVideoByTrack(trackId: string) {
    const consumer = Array.from(this.consumers.values()).find(c => c.track?.id === trackId && c.kind === 'video');
    if (consumer && consumer.appData?.source !== 'screen') {
      this.updateConsumerVisibility(consumer.id, false);
      if (!this.consumerPauseReasons) this.consumerPauseReasons = new Map();
      let reasons = this.consumerPauseReasons.get(consumer.id);
      if (!reasons) {
        reasons = new Set();
        this.consumerPauseReasons.set(consumer.id, reasons);
      }
      reasons.add('VISIBILITY');
      if (!consumer.paused) {
        consumer.pause();
        this.request('pause_consumer', 'consumer_paused', { consumerId: consumer.id }).catch((err) => this.logRecoverableSignalingError(`pauseRemoteVideoByTrack(${consumer.id})`, err));
      }
    }
  }

  private lastVideoKeyframeRequestAt = new Map<string, number>();
  private videoKeyframeRequestHistory = new Map<string, number[]>();
  private static readonly VIDEO_KEYFRAME_COOLDOWN_MS = 5000;
  private static readonly VIDEO_KEYFRAME_WINDOW_MS = 60000;
  private static readonly VIDEO_KEYFRAME_MAX_PER_WINDOW = 3;

  private getKeyframeRateLimitScopeKey(
    consumerId: string,
    type: 'request_video_keyframe' | 'request_screen_keyframe' = 'request_video_keyframe'
  ): string {
    const fallbackSource = type === 'request_screen_keyframe' ? 'screen' : 'camera';
    const meta = this.consumerMetadata?.get(consumerId);
    const consumer = this.consumers?.get(consumerId);
    const peerId = meta?.participantId || meta?.userId;
    const source = meta?.source || (consumer?.appData?.source as string | undefined) || fallbackSource;
    return peerId ? `${peerId}:${source}` : consumerId;
  }

  private requestBoundedVideoKeyframe(
    consumerId: string,
    type: 'request_video_keyframe' | 'request_screen_keyframe' = 'request_video_keyframe'
  ): boolean {
    if (!consumerId || this.ws?.readyState !== this.getWsOpenState()) {
      return false;
    }
    const consumer = this.consumers?.get(consumerId);
    if (consumer && (consumer.closed || consumer.track?.readyState === 'ended')) {
      return false;
    }

    const now = Date.now();
    if (!this.lastVideoKeyframeRequestAt) this.lastVideoKeyframeRequestAt = new Map();
    if (!this.videoKeyframeRequestHistory) this.videoKeyframeRequestHistory = new Map();

    const scopeKey = this.getKeyframeRateLimitScopeKey(consumerId, type);
    const keysToCheck = scopeKey === consumerId ? [scopeKey] : [scopeKey, consumerId];

    for (const key of keysToCheck) {
      const lastReqAt = this.lastVideoKeyframeRequestAt.get(key) ?? -Infinity;
      const history = (this.videoKeyframeRequestHistory.get(key) ?? []).filter(
        ts => now - ts < WebRTCClient.VIDEO_KEYFRAME_WINDOW_MS
      );
      if (history.length > 0) {
        this.videoKeyframeRequestHistory.set(key, history);
      } else {
        this.videoKeyframeRequestHistory.delete(key);
      }

      if (
        now - lastReqAt < WebRTCClient.VIDEO_KEYFRAME_COOLDOWN_MS ||
        history.length >= WebRTCClient.VIDEO_KEYFRAME_MAX_PER_WINDOW
      ) {
        return false;
      }
    }

    for (const key of keysToCheck) {
      this.lastVideoKeyframeRequestAt.set(key, now);
      const history = (this.videoKeyframeRequestHistory.get(key) ?? []).filter(
        ts => now - ts < WebRTCClient.VIDEO_KEYFRAME_WINDOW_MS
      );
      history.push(now);
      this.videoKeyframeRequestHistory.set(key, history);
    }

    this.ws.send(JSON.stringify({ type, consumerId }));
    return true;
  }

  public async resumeRemoteVideoByTrack(trackId: string, options?: { requestKeyframe?: boolean }) {
    const shouldRequestKeyframe = options?.requestKeyframe !== false;
    const consumer = Array.from(this.consumers.values()).find(c => c.track?.id === trackId && c.kind === 'video');
    if (consumer) {
      this.updateConsumerVisibility(consumer.id, true);
      this.consumerPauseReasons?.get(consumer.id)?.delete('VISIBILITY');
      if (this.isAudioOnlyMode) return;
      const remainingPauseReasons = this.consumerPauseReasons?.get(consumer.id)?.size ?? 0;
      if (remainingPauseReasons > 0) return;

      if (consumer.paused) {
        let resumedOnServer = true;
        await this.resumeConsumerOnServer(consumer.id).catch((err) => {
          resumedOnServer = false;
          this.logRecoverableSignalingError(`resumeRemoteVideoByTrack(${consumer.id})`, err);
        });
        if (!resumedOnServer) return;
        consumer.resume();
      }
      if (shouldRequestKeyframe) {
        this.requestBoundedVideoKeyframe(consumer.id);
      }
    }
  }

  public disconnect() {
    console.log('[WebRTC] Disconnecting gracefully...');
    this.isIntentionalDisconnect = true;
    if (this.reconnectTimeoutId) {
      clearTimeout(this.reconnectTimeoutId);
      this.reconnectTimeoutId = undefined;
    }
    this.clearSendTransportDisconnectedRecovery();
    this.clearRecvTransportDisconnectedRecovery();
    this.clearAllIceRestartVerifyTimers();
    this.clearAllStaleWsIceFallbackTimers();
    this.transportDisconnectedSince?.clear();
    this.deferredIceRestartTransports?.clear();
    this.clearWakePongTimer();
    this.lastVideoKeyframeRequestAt.clear();
    this.videoKeyframeRequestHistory.clear();
    this.sendIceReconnectAttempts = 0;
    this.recvIceReconnectAttempts = 0;
    this.pendingMediaRepublishOnReconnect = false;
    this.resetAudioFlowWatchdog(true);
    if (this.pingInterval) clearInterval(this.pingInterval);
    if (this.networkInterval) clearInterval(this.networkInterval);
    if (this.statsInterval) clearInterval(this.statsInterval);
    if (typeof document !== 'undefined' && this.isVisibilityListenerAttached) {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
      this.isVisibilityListenerAttached = false;
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function' && this.isOnlineListenerAttached) {
      window.removeEventListener('online', this.handleWindowOnline);
      this.isOnlineListenerAttached = false;
    }
    this.ws?.close();
    
    // Clear all pending requests and timeouts
    this.pendingRequests.forEach((queue, expectType) => {
      queue.forEach(req => {
        clearTimeout(req.timeoutId);
        req.reject(new Error(`Disconnected before receiving ${expectType}`));
      });
    });
    this.pendingRequests.clear();
    this.pendingConsumes = [];
    this.inFlightConsumes.clear();
    this.inFlightConsumerResumes?.clear();
    this.producerToConsumer.clear();
    this.prevRemoteInboundRttMeasurements?.clear();
    this.prevInboundPacketsByStatId?.clear();
    this.prevInboundLossByStatId?.clear();
    this.prevInboundActiveByStatId?.clear();
    this.cumulativeActiveInboundLoss = 0;
    this.sessionGeneration = (this.sessionGeneration || 0) + 1;
    
    this.disableCamera();
    this.disableMic();
    this.stopScreenShareProducer();
    
    if (this.sendTransport) this.sendTransport.close();
    if (this.recvTransport) this.recvTransport.close();
    this.sendTransport = null;
    this.recvTransport = null;
    this.ws = null;
    this.device = null;
  }

  private handleVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      if (this.isMobileBrowser() && this.localVideoProducer && !this.localVideoProducer.closed) {
        this.handleMobileCameraBackgroundSuspended('visibility_hidden');
      }
      return;
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      console.log('[WebRTC] Tab became visible. Checking signaling connection health...');
      const now = Date.now();
      const sleepGap = now - this.lastWallClockAt;
      this.lastWallClockAt = now;
      const offlineDuration = this.disconnectedSince ? (now - this.disconnectedSince) : 0;
      if (sleepGap > 5 * 60 * 1000 || offlineDuration > 5 * 60 * 1000) {
        console.warn(`[WebRTC] Device woke from long sleep/disconnect (sleepGap=${Math.round(sleepGap / 1000)}s, offline=${Math.round(offlineDuration / 1000)}s). Halting silent auto-reconnect.`);
        this.isIntentionalDisconnect = true;
        this.disconnect();
        this.onSessionExpiredOrSlept?.('sleep_timeout');
        return;
      }
      if (!this.desiredMicMuted) {
        const rawNeedsRecovery = !!this.rawAudioTrack && (this.rawAudioTrack.readyState === 'ended' || this.rawAudioTrack.muted === true);
        const producerTrackEnded = !!this.localAudioProducer?.track && this.localAudioProducer.track.readyState === 'ended';
        if (rawNeedsRecovery || producerTrackEnded) {
          console.warn('[WebRTC] Hardware mic track ended or OS-muted while tab was hidden/asleep. Re-acquiring microphone...');
          this.enableMic(true, false).catch((err) => {
            console.error('[WebRTC] Background mic re-acquire failed on wake:', err);
            this.setAudioConnectionStatus('failed');
          });
        }
        if (this.isAINoiseSuppressionEnabled && (this.purifyInstance as any)?.audioContext?.state === 'suspended') {
          (this.purifyInstance as any).audioContext.resume().catch(() => {});
        }
      }
      if (this.cameraPausedByMobileBackground) {
        void this.recoverMobileBackgroundCamera();
      }
      const wsOpenState = this.getWsOpenState();
      const wsClosedState = this.getWsClosedState();
      const wsClosingState = typeof WebSocket !== 'undefined' && typeof WebSocket.CLOSING === 'number' ? WebSocket.CLOSING : 2;
      if (!this.ws || this.ws.readyState === wsClosedState || this.ws.readyState === wsClosingState) {
        console.warn('[WebRTC] Socket dead or closed while backgrounded. Triggering reconnect.');
        if (this.ws && this.ws.readyState === wsClosingState) {
          this.pendingMediaRepublishOnReconnect = true;
          this.forceStaleSignalingReconnect('wake_ws_closing');
        } else if (!this.reconnectTimeoutId) {
          this.attemptReconnect();
        }
      } else if (this.ws.readyState === wsOpenState) {
        this.sendWakePingWithTimeout();
        if (this.sendTransport && (this.sendTransport.connectionState === 'disconnected' || this.sendTransport.connectionState === 'failed')) {
          void this.restartTransportIce(this.sendTransport);
        }
        if (this.recvTransport && (this.recvTransport.connectionState === 'disconnected' || this.recvTransport.connectionState === 'failed')) {
          void this.restartTransportIce(this.recvTransport);
        }
        if (this.isTurnCredentialExpired() || this.isTurnCredentialExpiringSoon()) {
          this.refreshTurnCredentials().catch(() => {});
        }
        // HF003.1 (J4): Resume any network-paused remote video consumers when returning from background tab
        if (!this.isAudioOnlyMode && this.degradationStage === 'normal') {
          this.restoreNetworkPausedVideo();
        }
      }
    }
  };

  private async collectAndSendStats() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    for (const [consumerId, consumer] of this.consumers.entries()) {
      if (!consumer || consumer.closed) {
        this.consumers.delete(consumerId);
        this.unregisterConsumerMetadata(consumerId);
        continue;
      }
      try {
        const stats = await consumer.getStats();
        let jitter = 0, packetsLost = 0, concealedSamples = 0, roundTripTime = 0, jitterBufferDelay = 0;
        let packetsReceived = 0, framesDecoded = 0;
        
        stats.forEach((report: any) => {
          if (report.type === 'inbound-rtp') {
            jitter = report.jitter || 0;
            packetsLost = report.packetsLost || 0;
            concealedSamples = report.concealedSamples || 0;
            jitterBufferDelay = report.jitterBufferDelay || 0;
            if (typeof report.packetsReceived === 'number') packetsReceived = report.packetsReceived;
            if (typeof report.framesDecoded === 'number') framesDecoded = report.framesDecoded;
          }
          if (report.type === 'remote-inbound-rtp') {
            roundTripTime = report.roundTripTime || 0;
          }
          if (report.type === 'candidate-pair' && report.state === 'succeeded') {
            if (!roundTripTime) roundTripTime = report.currentRoundTripTime || 0;
          }
        });

        // HF003.1 Amendment 5: Bounded keyframe recovery when a remote video consumer resumes
        // receiving RTP packets after a short-outage gap while framesDecoded is still stalled.
        if (consumer.kind === 'video' && !consumer.paused) {
          const prev = this.prevVideoConsumerRtpState.get(consumerId);
          if (prev) {
            if (packetsReceived <= prev.packets) {
              prev.gapTicks += 1;
            } else {
              if (prev.gapTicks >= 1 && framesDecoded <= prev.frames) {
                this.requestBoundedVideoKeyframe(
                  consumerId,
                  consumer.appData?.source === 'screen' ? 'request_screen_keyframe' : 'request_video_keyframe'
                );
              }
              prev.gapTicks = 0;
            }
            prev.packets = packetsReceived;
            prev.frames = framesDecoded;
          } else {
            this.prevVideoConsumerRtpState.set(consumerId, { packets: packetsReceived, frames: framesDecoded, gapTicks: 0 });
          }
        }
        
        const payload = {
          type: 'webrtc_client_stats',
          roomId: this.roomId,
          participantId: this.participantId,
          consumerId,
          timestamp: Date.now(),
          jitter,
          packetsLost,
          concealedSamples,
          roundTripTime,
          jitterBufferDelay
        };
        
        this.ws.send(JSON.stringify(payload));
      } catch (err: any) {
        const errName = err?.name || '';
        const errMsg = String(err?.message || err || '');
        if (consumer.closed || errName === 'InvalidStateError' || errMsg.includes('closed')) {
          this.consumers.delete(consumerId);
          this.unregisterConsumerMetadata(consumerId);
          continue;
        }
        console.warn(`[WebRTC] Failed to collect stats for consumer ${consumerId}`, err);
      }
    }
  }

  // --- Host Controls ---
  public sendAdmitUser(userId: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'admit_user', userId }));
    }
  }

  public sendAdmitAll() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'admit_all' }));
    }
  }

  public sendDenyUser(userId: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'deny_user', userId }));
    }
  }

  public sendKickUser(userId: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'kick_user', userId }));
    }
  }

  public pingParticipant(targetUserId: string, clientPingId?: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'ping_participant', targetUserId, clientPingId }));
    }
  }

  public pingDeliveryAck(pingId: string, stats: { visualShown: boolean, audioAttempted: boolean, audioPlayed: boolean, audioBlocked: boolean, hapticAttempted: boolean }) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'ping_delivery_ack', pingId, ...stats }));
    }
  }

  public setScreenSharePolicy(mode: 'EVERYONE' | 'HOSTS_ONLY' | 'SELECTED', stopExistingShares: boolean) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'set_screen_share_policy', mode, stopExistingShares }));
    }
  }

  public setParticipantScreenSharePermission(targetParticipantId: string, permission: 'DEFAULT' | 'ALLOW' | 'BLOCK') {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'set_participant_screen_share_permission', targetParticipantId, permission }));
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

  public sendForceMute(targetUserId?: string, target?: 'all' | 'all_except_presenters' | 'all_except_hosts') {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'force_mute', userId: targetUserId, target }));
    }
  }

  public sendForceVideoOff(targetUserId?: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'force_video_off', userId: targetUserId }));
    }
  }

  public sendUpdateRoomSettings(settings: { micLocked?: boolean, videoLocked?: boolean, chatLocked?: boolean, bypassWaitingRoom?: boolean }) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'update_room_settings', settings }));
    }
  }

  public sendEndMeeting() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'end_meeting' }));
    }
  }

  public setCaptionLanguage(targetLanguage: string) {
    this.preferredCaptionLanguage = targetLanguage || 'original';
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'set_caption_language', targetLanguage }));
    }
  }

  public setSpokenLanguage(spokenLanguage: string) {
    this.preferredSpokenLanguage = spokenLanguage || 'auto';
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'set_spoken_language', spokenLanguage }));
    }
  }

  public sendECinemaUpdate(link: string | null) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'ecinema_update', link }));
    }
  }

  public sendCaption(text: string, isFinal: boolean, lang: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'caption', text, isFinal, lang }));
    }
  }

  public sendDonationStatus(active: boolean) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'donation_status', active }));
    }
  }

  public sendDonationSuccess(amount: number, currency: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'donation_success', amount, currency }));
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

  public sendGroupPhotoStart(sessionId: string, countdownSec: number = 3, templateId: string = 'auditorium', posePrompt: string = 'smile') {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'group_photo_start', sessionId, countdownSec, templateId, posePrompt }));
    }
  }

  public sendGroupPhotoFrame(sessionId: string, frameDataUrl: string | null, hasCamera: boolean) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'group_photo_frame', sessionId, frameDataUrl, hasCamera }));
    }
  }

  public sendGroupPhotoShare(sessionId: string, photoDataUrl: string, templateId: string = 'auditorium', title?: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'group_photo_share', sessionId, photoDataUrl, templateId, title }));
    }
  }

  public sendSyncPanel(panel: string | null) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'sync_panel', panel }));
    }
  }
}
