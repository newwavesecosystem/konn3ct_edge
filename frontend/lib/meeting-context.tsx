"use client";

import React, { createContext, useContext, useState, useCallback, useRef, useEffect, useMemo } from "react";
import { toast } from "sonner";
import {
  detectInitialCaptionLanguages,
  SPOKEN_LANGUAGE_STORAGE_KEY,
  TRANSLATION_LANGUAGE_STORAGE_KEY,
} from "@/lib/caption-languages";
import type {
  Participant,
  ChatMessage,
  Poll,
  MeetingInfo,
  DocNote,
  Reaction,
  SidePanel,
  LayoutMode,
  GridOverflowMode,
  ParticipantRole,
  CaptionMessage,
  RoomSettings,
} from "@/lib/types/meeting";
import {
  mockParticipants,
  mockCurrentUser,
  mockChatMessages,
  mockPolls,
  mockDocs,
  mockMeetingInfo,
} from "@/lib/mock/meeting";
import { WebRTCClient } from "./webrtc";
import { resolveRemoteAudioConsumerMuteState } from "./audio-fault-discriminator";
import { useMeetingTheme } from "./meeting-theme-context";
import { useMeetingDevicePreferences } from "./meeting-device-preferences";

let lastChatToastTime = 0;
let lastChatSoundTime = 0;
let joinLeaveBatchCount = 0;
let joinLeaveBatchTimeout: ReturnType<typeof setTimeout> | null = null;
let leaveBatchCount = 0;
let leaveBatchTimeout: ReturnType<typeof setTimeout> | null = null;
export const REACTION_DURATION = 10000;

function getParticipantIdentityKey(userId?: string): string {
  if (!userId) return 'guest:unknown';
  if (userId.startsWith('guest-') || userId.startsWith('guest_') || userId.startsWith('anon-') || userId.startsWith('anon_')) {
    const cleanId = userId.replace(/^(guest[-_]|anon[-_])/, '');
    return `guest:${cleanId}`;
  }
  return `user:${userId}`;
}

interface MeetingContextValue {
  // State
  participants: Participant[];
  waitingUsers: Array<{ userId: string, name: string }>;
  currentUser: Participant;
  chatMessages: ChatMessage[];
  polls: Poll[];
  sharedNoteContent: string;
  meetingInfo: MeetingInfo;
  reactions: Reaction[];
  activePanel: SidePanel;
  hasUnreadChat: boolean;
  markChatMessageRendered: (messageId: string) => void;
  layoutMode: LayoutMode;
  gridOverflowMode: GridOverflowMode;
  isMuted: boolean;
  isCameraOn: boolean;
  isScreenSharing: boolean;
  screenSharePolicyMode: 'EVERYONE' | 'HOSTS_ONLY' | 'SELECTED';
  participantScreenSharePermissions: Record<string, 'DEFAULT' | 'ALLOW' | 'BLOCK'>;
  effectiveScreenSharePermission: {
    allowed: boolean;
    reason: 'ALLOWED' | 'PARTICIPANT_BLOCKED' | 'HOST_DISABLED_SCREEN_SHARING' | 'NOT_SELECTED_FOR_SCREEN_SHARING' | 'ROLE_NOT_AUTHORIZED';
  };
  isRecording: boolean;
  recordingStatus: 'idle' | 'starting' | 'recording' | 'stopping' | 'processing' | 'ready' | 'failed';
  isHandRaised: boolean;
  showLeaveDialog: boolean;
  showReactionPicker: boolean;
  showDonationModal: boolean;
  meetingDuration: number; // seconds (overall meeting session)
  userDuration: number; // seconds (individual user's time in meeting)
  meetingStartedAt: number | null; // ms timestamp
  clientParticipantId: string | null;
  isMobilePanelOpen: boolean;
  webrtcStatus: string;
  eCinemaLink: string | null;
  isCaptionsEnabled: boolean;
  captions: CaptionMessage[];
  captionLanguage: string;
  roomFeatureFlags: {
    aiFeaturesEnabled: boolean;
    captionsEnabled: boolean;
    donationsEnabled: boolean;
    virtualBackgroundEnabled: boolean;
  };
  translationLanguage: string;
  spokenLanguage: string;
  isVoiceTranslationEnabled: boolean;
  activeInterpretingSpeaker: string | null;
  isDonationActive: boolean;
  totalDonations: number;
  donationsByCurrency: Record<string, number>;
  captionSize: number;
  micExempted: boolean;

  // Actions
  toggleMute: () => void;
  toggleCamera: () => void;
  toggleScreenShare: () => void;
  setScreenSharePolicy: (mode: 'EVERYONE' | 'HOSTS_ONLY' | 'SELECTED', stopExistingShares: boolean) => void;
  setParticipantScreenSharePermission: (targetParticipantId: string, permission: 'DEFAULT' | 'ALLOW' | 'BLOCK') => void;
  stopParticipantScreenShare: (targetParticipantId: string) => void;
  stopAllParticipantScreenShares: () => void;
  toggleRecording: () => void;
  toggleHandRaise: () => void;
  lowerHand?: (userId: string, participantId?: string) => void;
  lowerAllHands?: () => void;
  pinnedParticipants?: Array<{ userId: string; participantId: string }>;
  maxPinnedParticipants?: number;
  pinParticipantForEveryone?: (userId: string, participantId?: string) => void;
  unpinParticipantForEveryone?: (userId: string, participantId?: string) => void;
  clearAllPinnedParticipants?: () => void;
  toggleCaptions: () => void;
  toggleDonation: () => void;
  sendDonationSuccess: (amount: number, currency: string) => void;
  setCaptionLanguage: (lang: string) => void;
  setTranslationLanguage: (lang: string) => void;
  setSpokenLanguage: (lang: string) => void;
  setIsVoiceTranslationEnabled: (enabled: boolean) => void;
  setCaptionSize: (size: number) => void;
  setActivePanel: (panel: SidePanel) => void;
  setHasUnreadChat: (has: boolean) => void;
  setLayoutMode: (mode: LayoutMode) => void;
  setGridOverflowMode: (mode: GridOverflowMode) => void;
  sendMessage: (content: string, targetUserId?: string, fileUrl?: string) => void;
  sendReaction: (emoji: string) => void;
  votePoll: (pollId: string, optionId: string) => void;
  endPoll: (pollId: string) => void;
  createPoll: (question: string, options: string[]) => void;
  updateSharedNote: (content: string) => void;
  setShowLeaveDialog: (show: boolean) => void;
  setShowReactionPicker: (show: boolean) => void;
  setShowDonationModal: (show: boolean) => void;
  setIsMobilePanelOpen: (open: boolean) => void;
  admitUser: (userId: string) => void;
  denyUser: (userId: string) => void;
  admitAllUsers: () => void;
  denyAllUsers: () => void;
  kickUser: (userId: string) => void;
  changeUserRole: (userId: string, newRole: string) => void;
  askToUnmute: (userId: string) => void;
  clearChat: () => void;
  forceMuteUser: (userId?: string, target?: 'all' | 'all_except_presenters' | 'all_except_hosts') => void;
  endMeetingForAll: () => void;
  leaveMeeting: () => void;
  retryConnection: () => Promise<void>;
  broadcastECinema: (link: string | null) => void;
  ecinemaAction: { action: 'play' | 'pause'; time?: number } | null;
  sendECinemaAction: (action: 'play' | 'pause', time?: number) => void;
  
  // Device Management
  devices: {
    audioInputs: MediaDeviceInfo[];
    videoInputs: MediaDeviceInfo[];
    audioOutputs: MediaDeviceInfo[];
  };
  selectedDevices: {
    audioInput: string;
    videoInput: string;
    audioOutput: string;
  };
  switchDevice: (kind: 'audioInput' | 'videoInput' | 'audioOutput', deviceId: string) => void;
  isAINoiseSuppressionEnabled: boolean;
  toggleAINoiseSuppression: (enable: boolean) => Promise<void>;
  
  // Settings
  logoutUrl: string | null;
  outputVolume: number;
  setOutputVolume: (val: number) => void;
  isHDVideoEnabled: boolean;
  setIsHDVideoEnabled: (enabled: boolean) => void;
  isWidescreenEnabled: boolean;
  setIsWidescreenEnabled: (enabled: boolean) => void;
  isMirrorVideoEnabled: boolean;
  setIsMirrorVideoEnabled: (enabled: boolean) => void;
  isOriginalRatioEnabled: boolean;
  setIsOriginalRatioEnabled: (enabled: boolean) => void;
  isLowBandwidthEnabled: boolean;
  setIsLowBandwidthEnabled: (enabled: boolean) => void;
  isAudioOnlyModeEnabled: boolean;
  setIsAudioOnlyModeEnabled: (enabled: boolean) => void;
  isAlwaysMuteOnJoin: boolean;
  setIsAlwaysMuteOnJoin: (enabled: boolean) => void;
  
  // Virtual Background
  vbMode: 'none' | 'blur' | 'image';
  vbImageUrl?: string;
  handleVbSelect: (mode: 'none' | 'blur' | 'image', imageUrl?: string) => void;

  pauseRemoteVideo: (trackId: string) => void;
  resumeRemoteVideo: (trackId: string) => void;
  syncRemoteVideoVisibility?: (trackId: string, isVisible: boolean) => void;

  roomSettings: RoomSettings;
  updateRoomSettings: (settings: Partial<RoomSettings>) => void;
  forceVideoOffUser: (userId?: string) => void;

  // Q&A
  qaMessages: any[];
  askQuestion: (question: string, isAnonymous: boolean) => void;
  upvoteQuestion: (questionId: string) => void;
  answerQuestion: (questionId: string, answerText: string) => void;
  deleteQuestion: (questionId: string) => void;

  // AI Chat
  aiMessages: { role: 'user' | 'ai'; content: string }[];
  setAiMessages: React.Dispatch<React.SetStateAction<{ role: 'user' | 'ai'; content: string }[]>>;

  // Error Handling
  micError: { name: string; message: string } | null;
  setMicError: (error: { name: string; message: string } | null) => void;
  camError: { name: string; message: string } | null;
  setCamError: (error: { name: string; message: string } | null) => void;
  audioPlaybackError: boolean;
  setAudioPlaybackError: (error: boolean) => void;
  resumeAudioPlayback: () => void;

  // QA Diagnostics
  webrtcClientRef?: React.MutableRefObject<WebRTCClient | null>;
  isRecorderMode: boolean;
  playNotificationSound: (frequency: number, duration?: number, vol?: number) => void;
  pingParticipant: (targetUserId: string) => void;
  degradationStage: 'normal' | 'audio_only' | 'transcript_only' | 'disconnected';
  degradationReason: string | null;
  hasUnconfirmedRemoteVideo: boolean;
  reportRemoteVideoPaintState: (participantId: string, state: 'painting' | 'recovering' | 'stalled' | 'inactive') => void;
  enterTranscriptOnlyMode: () => void;
  exitTranscriptOnlyMode: () => void;
  exitAudioOnlyMode: () => void;
  catchUpSummary: {
    bullets: string[];
    mentionedYou: boolean;
    mentionSnippets: string[];
    utteranceCount: number;
    awayDurationSec: number;
    sinceTimestamp: number;
  } | null;
  dismissCatchUpSummary: () => void;
  totalParticipantCount: number;
  isLargeRoomRosterTruncated: boolean;
  queriedParticipants: Participant[] | null;
  queriedParticipantsTotal: number;
  queryParticipants: (search: string, offset?: number, limit?: number, roleFilter?: string) => void;
  idleWarningCountdown: number | null;
  confirmStillHere: () => void;
  sleepDisconnectReason: 'sleep_timeout' | 'new_meeting_instance' | null;
  showGroupPhotoModal: boolean;
  setShowGroupPhotoModal: (show: boolean) => void;
  groupPhotoSession: {
    sessionId: string;
    countdownSec: number;
    secondsLeft: number | null;
    templateId: string;
    posePrompt?: string;
    initiatedBy?: string;
    initiatedByName?: string;
    shutterFlash?: boolean;
  } | null;
  groupPhotoFrames: Record<string, {
    participantId: string;
    userId?: string;
    name: string;
    role?: string;
    frameDataUrl: string | null;
    hasCamera: boolean;
  }>;
  sharedGroupPhoto: {
    sessionId: string;
    photoDataUrl: string;
    templateId: string;
    title?: string;
    sharedBy?: string;
    timestamp: number;
  } | null;
  dismissSharedGroupPhoto: () => void;
  startGroupPhoto: (templateId?: string, countdownSec?: number, posePrompt?: string) => void;
  shareGroupPhoto: (sessionId: string, photoDataUrl: string, templateId: string, title?: string) => void;
}

const MeetingContext = createContext<MeetingContextValue | null>(null);

export function useMeeting() {
  const ctx = useContext(MeetingContext);
  if (!ctx) throw new Error("useMeeting must be used within MeetingProvider");
  return ctx;
}

let sharedAudioCtx: AudioContext | null = null;
function getSharedAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!sharedAudioCtx) {
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    if (AudioContextClass) {
      sharedAudioCtx = new AudioContextClass();
    }
  }
  return sharedAudioCtx;
}

export function MeetingProvider({
  children,
  roomSlug,
  isRecorderMode = false,
  recorderParticipantId = null,
}: {
  children: React.ReactNode;
  roomSlug: string;
  isRecorderMode?: boolean;
  recorderParticipantId?: string | null;
}) {
  // Safe theme extraction at top level of MeetingProvider
  let activeTheme: 'midnight' | 'soft' | 'slate' | 'sage' = 'sage';
  try {
    const themeCtx = useMeetingTheme();
    if (themeCtx && themeCtx.theme) {
      activeTheme = themeCtx.theme;
    }
  } catch (e) {
    // Fallback if not wrapped (e.g. recorder mode)
  }

  // Extract user info from sessionStorage/localStorage (passed from Join screen or URL)
  let storedJoinInfo: any = null;
  let initialUrlParams: URLSearchParams | null = null;
  
  if (typeof window !== "undefined") {
    try {
      initialUrlParams = new URLSearchParams(window.location.search);
      let sessionToken = initialUrlParams.get("t");
      
      if (sessionToken) {
        sessionStorage.setItem("conn3ct_session_token", sessionToken);
        try {
          localStorage.setItem(`konn3ct:session:${roomSlug}`, sessionToken);
        } catch (e) {}
        // Clean the URL without triggering a page reload
        const newUrl = window.location.pathname;
        window.history.replaceState({}, document.title, newUrl);
      } else {
        sessionToken = sessionStorage.getItem("conn3ct_session_token");
        if (!sessionToken) {
          try {
            sessionToken = localStorage.getItem(`konn3ct:session:${roomSlug}`);
            if (sessionToken) {
              sessionStorage.setItem("conn3ct_session_token", sessionToken);
            }
          } catch (e) {}
        }
      }
      
      if (sessionToken) {
        // Decode the JWT payload without verifying signature on client
        const base64Url = sessionToken.split('.')[1];
        const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
        const jsonPayload = decodeURIComponent(atob(base64).split('').map(function(c) {
            return '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2);
        }).join(''));
        storedJoinInfo = JSON.parse(jsonPayload);

        // Keep last user info updated in localStorage for quick lobby form restoration
        if (storedJoinInfo?.name && storedJoinInfo?.email) {
          try {
            localStorage.setItem("konn3ct:last_user_info", JSON.stringify({
              name: storedJoinInfo.name,
              email: storedJoinInfo.email,
              role: storedJoinInfo.role
            }));
          } catch (e) {}
        }
      }
    } catch (e) {
      console.error("Failed to parse session token", e);
    }
  }

  // For the initial render, use URL search params as a fallback for backwards compatibility
  const searchParams = initialUrlParams || new URLSearchParams("");
  const queryName = storedJoinInfo?.name || searchParams.get("name") || "Guest";
  const queryEmail = storedJoinInfo?.email || "guest@conn3ct.com";
  const queryRole = storedJoinInfo?.role || (searchParams.get("role") as ParticipantRole) || "attendee";
  let storedMediaState: { isMuted?: boolean; isCameraOn?: boolean } | null = null;
  let isPageRefreshReentry = false;
  if (typeof window !== "undefined") {
    try {
      const rawMediaState = sessionStorage.getItem(`konn3ct:media_state:${roomSlug}`);
      if (rawMediaState) {
        storedMediaState = JSON.parse(rawMediaState);
      }
      const hasPrejoinHandoff = sessionStorage.getItem(`konn3ct:prejoin_handoff:${roomSlug}`) === "1";
      const hasPriorRoomSession = Boolean(rawMediaState || sessionStorage.getItem(`konn3ct:participant:${roomSlug}`));
      const navEntries = typeof performance !== "undefined" && typeof performance.getEntriesByType === "function"
        ? (performance.getEntriesByType("navigation") as PerformanceNavigationTiming[])
        : [];
      const isBrowserReload = navEntries.length > 0 && navEntries[0]?.type === "reload";
      // KV1-PLS-082: Default camera and microphone to OFF after a page refresh/re-entry
      // while preserving first-time pre-join lobby selections (flagged via prejoin_handoff).
      isPageRefreshReentry = isBrowserReload || (hasPriorRoomSession && !hasPrejoinHandoff);
    } catch (e) {}
  }
  const initialCameraOn = isPageRefreshReentry
    ? false
    : (typeof storedMediaState?.isCameraOn === "boolean"
      ? storedMediaState.isCameraOn
      : (storedJoinInfo && storedJoinInfo.camera !== undefined ? storedJoinInfo.camera : searchParams.get("camera") !== "false"));
  const initialMuted = isPageRefreshReentry
    ? true
    : (typeof storedMediaState?.isMuted === "boolean"
      ? storedMediaState.isMuted
      : (storedJoinInfo && storedJoinInfo.mic !== undefined ? !storedJoinInfo.mic : searchParams.get("mic") === "false"));
  const [logoutUrl, setLogoutUrl] = useState<string | null>(storedJoinInfo?.logoutUrl || null);

  // ── State ────────────────────────────────────────────
  const { preferences } = useMeetingDevicePreferences();
  
  const effectiveIsRecorderMode = isRecorderMode || 
    (typeof window !== 'undefined' && window.location.pathname.startsWith('/recording/')) ||
    storedJoinInfo?.isRecorder ||
    queryRole === 'recorder' ||
    queryRole === 'bot';

  const prefs = effectiveIsRecorderMode ? {
    ...preferences,
    notifications: {
      ...preferences.notifications,
      enableAllToasts: false,
      enableAllSounds: false,
      showChatToasts: false,
      showJoinLeaveToasts: false,
      showMuteUnmuteToasts: false,
      showSystemToasts: false,
      playChatSound: false,
      playJoinLeaveSound: false,
      playMuteUnmuteSound: false,
      playSystemSound: false
    }
  } : preferences;

  const prefsRef = useRef(prefs);
  useEffect(() => {
    prefsRef.current = prefs;
  }, [prefs]);

  // Resume AudioContext on user interaction to unlock browser audio blocks
  useEffect(() => {
    const resumeAudio = () => {
      const ctx = getSharedAudioContext();
      if (ctx && ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
    };
    window.addEventListener('click', resumeAudio);
    window.addEventListener('touchstart', resumeAudio);
    return () => {
      window.removeEventListener('click', resumeAudio);
      window.removeEventListener('touchstart', resumeAudio);
    };
  }, []);

  // Preload virtual backgrounds
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const backgrounds = [
      '/backgrounds/modern_office.png',
      '/backgrounds/cozy_cafe.png',
      '/backgrounds/minimalist_gradient.png'
    ];
    backgrounds.forEach(url => {
      const img = new Image();
      img.src = url;
    });
  }, []);

  const playNotificationSound = useCallback((frequency: number, duration: number = 0.15, vol: number = 0.1) => {
    if (!prefsRef.current.notifications.enableAllSounds) return;
    if (webrtcClient.current?.userRole === 'bot' || webrtcClient.current?.userRole === 'recorder' || effectiveIsRecorderMode) return;
    if (typeof window === 'undefined') return;
    if ((window as any).disableAudioNotifications) return;
    
    try {
      const audioCtx = getSharedAudioContext();
      if (!audioCtx) return;
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.type = 'sine';
      osc.frequency.setValueAtTime(frequency, audioCtx.currentTime);
      
      gain.gain.setValueAtTime(0, audioCtx.currentTime);
      gain.gain.linearRampToValueAtTime(vol, audioCtx.currentTime + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + duration);
      
      osc.start(audioCtx.currentTime);
      osc.stop(audioCtx.currentTime + duration + 0.05);
    } catch(e) {
      console.log('meeting_notification_sound_blocked', e);
    }
  }, [prefsRef.current.notifications.enableAllSounds, effectiveIsRecorderMode]);
  const isMobileClient = typeof navigator !== 'undefined' ? 
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) : false;

  // ── WebRTC & Media Instance Refs ─────────────────────
  const webrtcClient = useRef<WebRTCClient | null>(null);
  const localCameraTrackRef = useRef<MediaStreamTrack | null>(null);
  const localAudioTrackRef = useRef<MediaStreamTrack | null>(null);
  const localScreenAudioTrackRef = useRef<MediaStreamTrack | null>(null);
  const localScreenTrackRef = useRef<MediaStreamTrack | null>(null);
  const localCaptureRegistryRef = useRef<Set<string>>(new Set());
  const notifiedWaitingUsersRef = useRef<Set<string>>(new Set());
  const waitingToastIdsRef = useRef<Map<string, string | number>>(new Map());

  const dismissWaitingToast = useCallback((userId: string) => {
    const toastId = waitingToastIdsRef.current.get(userId);
    if (toastId !== undefined) {
      toast.dismiss(toastId);
      waitingToastIdsRef.current.delete(userId);
    }
    notifiedWaitingUsersRef.current.delete(userId);
  }, []);

  const dismissAllWaitingToasts = useCallback(() => {
    for (const toastId of waitingToastIdsRef.current.values()) {
      toast.dismiss(toastId);
    }
    waitingToastIdsRef.current.clear();
    notifiedWaitingUsersRef.current.clear();
  }, []);
  const localIsSpeakingRef = useRef<boolean>(false);
  const hasLeftMeetingRef = useRef<boolean>(false);
  const pingDedupeRef = useRef<Set<string>>(new Set());
  const lastPingSoundTimeRef = useRef<number>(0);

  const [clientParticipantId, setClientParticipantId] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const key = `konn3ct:participant:${roomSlug}`;
    const existing = sessionStorage.getItem(key);

    if (isRecorderMode && recorderParticipantId) {
      console.log(`recorder_provider_participant_id_set: ${recorderParticipantId}`);
      setClientParticipantId(recorderParticipantId);
      return;
    }

    if (
      existing === "pending" || 
      existing === "ssr-placeholder" || 
      existing === "null" || 
      existing === "undefined" ||
      !existing
    ) {
      sessionStorage.removeItem(key);
    } else if (existing) {
      setClientParticipantId(existing);
      return;
    }

    const generated =
      typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `session-${Date.now()}-${Math.random().toString(36).slice(2)}`;

    sessionStorage.setItem(key, generated);
    setClientParticipantId(generated);
  }, [roomSlug]);

  const [initialCurrentUser, setInitialCurrentUser] = useState<Participant>({
    id: clientParticipantId || 'pending',
    userId: storedJoinInfo?.userId || `u-${Math.random().toString(36).substring(2, 9)}`,
    name: queryName,
    role: queryRole,
    isMuted: initialMuted,
    isCameraOn: initialCameraOn,
    isScreenSharing: false,
    isHandRaised: false,
    isSpeaking: false,
    networkQuality: 'good',
    joinedAt: new Date().toISOString(),
    isMobile: isMobileClient,
  });

  useEffect(() => {
    if (clientParticipantId) {
      setInitialCurrentUser(prev => ({ ...prev, id: clientParticipantId }));
    }
  }, [clientParticipantId]);

  // Start with only the current user, so real users are dynamically added
  const [participants, setParticipants] = useState<Participant[]>([initialCurrentUser]);
  const participantsRef = useRef<Participant[]>(participants);

  useEffect(() => {
    participantsRef.current = participants;
  }, [participants]);

  useEffect(() => {
    if (clientParticipantId) {
      setParticipants(prev => prev.map(p => p.id === 'pending' || p.id === 'ssr-placeholder' ? { ...p, id: clientParticipantId } : p));
    }
  }, [clientParticipantId]);

  const currentUser = useMemo(() => {
    return (
      participants.find(p =>
        p.id === clientParticipantId ||
        p.id === initialCurrentUser.id ||
        (!!webrtcClient.current?.participantId && p.id === webrtcClient.current.participantId) ||
        (!!initialCurrentUser.userId && p.userId === initialCurrentUser.userId) ||
        (!!webrtcClient.current?.userId && p.userId === webrtcClient.current.userId)
      ) || initialCurrentUser
    );
  }, [participants, clientParticipantId, initialCurrentUser]);

  const isLocalIdentifier = useCallback((id?: string | null): boolean => {
    if (!id) return false;
    return (
      id === webrtcClient.current?.userId ||
      id === webrtcClient.current?.participantId ||
      id === clientParticipantId ||
      id === initialCurrentUser.id ||
      id === initialCurrentUser.userId ||
      id === currentUser.id ||
      id === currentUser.userId
    );
  }, [clientParticipantId, initialCurrentUser.id, initialCurrentUser.userId, currentUser.id, currentUser.userId]);

  const isLocalCapture = useCallback((track?: MediaStreamTrack | null): boolean => {
    if (!track) return false;
    if (localCaptureRegistryRef.current.has(track.id)) return true;
    if (localAudioTrackRef.current && localAudioTrackRef.current.id === track.id) return true;
    if (localScreenAudioTrackRef.current && localScreenAudioTrackRef.current.id === track.id) return true;
    if (localCameraTrackRef.current && localCameraTrackRef.current.id === track.id) return true;
    if (localScreenTrackRef.current && localScreenTrackRef.current.id === track.id) return true;
    if (webrtcClient.current && (webrtcClient.current as any).isLocalTrack?.(track)) return true;
    return false;
  }, []);

  const registerLocalTrack = useCallback((track?: MediaStreamTrack | null) => {
    if (track && track.id) {
      localCaptureRegistryRef.current.add(track.id);
    }
  }, []);

  const [waitingUsers, setWaitingUsers] = useState<Array<{ userId: string, name: string }>>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [qaMessages, setQaMessages] = useState<any[]>([]);
  const [polls, setPolls] = useState<Poll[]>([]);
  const [audioPlaybackError, setAudioPlaybackError] = useState(false);
  const [degradationStage, setDegradationStage] = useState<'normal' | 'audio_only' | 'transcript_only' | 'disconnected'>('normal');
  const [degradationReason, setDegradationReason] = useState<string | null>(null);
  const [remoteVideoPaintStates, setRemoteVideoPaintStates] = useState<Record<string, 'painting' | 'recovering' | 'stalled' | 'inactive'>>({});

  const reportRemoteVideoPaintState = useCallback(
    (participantId: string, state: 'painting' | 'recovering' | 'stalled' | 'inactive') => {
      if (!participantId) return;
      setRemoteVideoPaintStates((prev) => {
        if (prev[participantId] === state) return prev;
        if (state === 'inactive') {
          if (!(participantId in prev)) return prev;
          const next = { ...prev };
          delete next[participantId];
          return next;
        }
        return { ...prev, [participantId]: state };
      });
    },
    []
  );
  const [catchUpSummary, setCatchUpSummary] = useState<{
    bullets: string[];
    mentionedYou: boolean;
    mentionSnippets: string[];
    utteranceCount: number;
    awayDurationSec: number;
    sinceTimestamp: number;
  } | null>(null);
  const [totalParticipantCount, setTotalParticipantCount] = useState<number>(1);
  const [isLargeRoomRosterTruncated, setIsLargeRoomRosterTruncated] = useState<boolean>(false);
  const [queriedParticipants, setQueriedParticipants] = useState<Participant[] | null>(null);
  const [queriedParticipantsTotal, setQueriedParticipantsTotal] = useState<number>(0);
  const [idleWarningCountdown, setIdleWarningCountdown] = useState<number | null>(null);
  const [sleepDisconnectReason, setSleepDisconnectReason] = useState<'sleep_timeout' | 'new_meeting_instance' | null>(null);
  const lastUserInteractionRef = useRef<number>(Date.now());
  const aloneSinceRef = useRef<number | null>(null);
  const peerPoorLinkToastRef = useRef<Map<string, number>>(new Map());
  const lastDegradationToastAtRef = useRef<number>(0);

  const confirmStillHere = useCallback(() => {
    lastUserInteractionRef.current = Date.now();
    aloneSinceRef.current = Date.now();
    setIdleWarningCountdown(null);
  }, []);

  const enterTranscriptOnlyMode = useCallback(() => {
    webrtcClient.current?.enterTranscriptOnlyMode();
    setIsCaptionsEnabled(true);
  }, []);

  const exitTranscriptOnlyMode = useCallback(() => {
    webrtcClient.current?.exitTranscriptOnlyMode();
    setAudioPlaybackError(false);
    const audioElements = document.querySelectorAll('audio[data-participant-audio="true"]');
    audioElements.forEach(audio => {
      const el = audio as HTMLAudioElement;
      if (el.srcObject) {
        el.play().catch(e => console.warn("Resume play failed:", e));
      }
    });
  }, []);

  const exitAudioOnlyMode = useCallback(() => {
    webrtcClient.current?.exitAudioOnlyMode();
  }, []);

  const dismissCatchUpSummary = useCallback(() => {
    setCatchUpSummary(null);
  }, []);

  const queryParticipants = useCallback((search: string, offset: number = 0, limit: number = 50, roleFilter: string = 'all') => {
    if (!search.trim() && offset === 0 && roleFilter === 'all' && !isLargeRoomRosterTruncated) {
      setQueriedParticipants(null);
      return;
    }
    webrtcClient.current?.queryParticipants(search, offset, limit, roleFilter);
  }, [isLargeRoomRosterTruncated]);
  
  const resumeAudioPlayback = useCallback(() => {
    setAudioPlaybackError(false);
    const audioElements = document.querySelectorAll('audio[data-participant-audio="true"]');
    audioElements.forEach(audio => {
      const el = audio as HTMLAudioElement;
      if (el.srcObject) {
        el.play().catch(e => console.warn("Resume play failed:", e));
      }
    });
  }, []);

  const markChatMessageRendered = useCallback((messageId: string) => {
    setChatMessages((prev) => 
      prev.map(m => {
        // Prevent contradictory states: a row cannot be rendered and timed-out
        if (m.id === messageId && m.lifecycleState !== 'timed-out' && m.lifecycleState !== 'failed') {
          return { ...m, lifecycleState: 'rendered' };
        }
        return m;
      })
    );
  }, []);

  const [sharedNoteContent, setSharedNoteContent] = useState<string>("");
  const formattedTitle = roomSlug
    .replace(/-/g, " ")
    .replace(/\b\w/g, (c: string) => c.toUpperCase());

  const [meetingInfo, setMeetingInfo] = useState<MeetingInfo>({
    ...mockMeetingInfo,
    roomName: storedJoinInfo?.roomName || formattedTitle,
    roomSlug,
    isWaitingRoomEnabled: storedJoinInfo?.isWaitingRoomEnabled !== undefined ? storedJoinInfo.isWaitingRoomEnabled : true,
    recordingSetting: storedJoinInfo?.recordingSetting ?? undefined,
    brandingImage: storedJoinInfo?.brandingImage ?? null,
    meetingMaxDuration: storedJoinInfo?.meetingMaxDuration ?? null,
  });
  const [reactions, setReactions] = useState<Reaction[]>([]);
  const [activePanel, setActivePanel] = useState<SidePanel>(null);
  const activePanelRef = useRef<SidePanel>(null);
  useEffect(() => { activePanelRef.current = activePanel; }, [activePanel]);
  const [hasUnreadChat, setHasUnreadChat] = useState<boolean>(false);
  const [layoutMode, setLayoutMode] = useState<LayoutMode>("grid");
  const [gridOverflowMode, setGridOverflowMode] = useState<GridOverflowMode>("paginate");
  const [isMuted, setIsMuted] = useState(initialMuted);
  const isMutedRef = useRef(initialMuted);
  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);
  const [isCameraOn, setIsCameraOn] = useState(initialCameraOn);
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      sessionStorage.removeItem(`konn3ct:prejoin_handoff:${roomSlug}`);
    } catch (e) {}
  }, [roomSlug]);
  useEffect(() => {
    if (typeof window === "undefined" || effectiveIsRecorderMode) return;
    try {
      sessionStorage.setItem(`konn3ct:media_state:${roomSlug}`, JSON.stringify({ isMuted, isCameraOn }));
    } catch (e) {}
  }, [roomSlug, isMuted, isCameraOn, effectiveIsRecorderMode]);
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [screenSharePolicyMode, setScreenSharePolicyMode] = useState<'EVERYONE' | 'HOSTS_ONLY' | 'SELECTED'>('EVERYONE');
  const [participantScreenSharePermissions, setParticipantScreenSharePermissions] = useState<Record<string, 'DEFAULT' | 'ALLOW' | 'BLOCK'>>({});
  
  const effectiveScreenSharePermission = useMemo<MeetingContextValue['effectiveScreenSharePermission']>(() => {
    const role = currentUser.role || webrtcClient.current?.userRole || 'attendee';
    const isHost = ['host', 'admin'].includes(role);
    const isCoHost = role === 'co-host';
    const rawIds = [
      clientParticipantId,
      initialCurrentUser.id,
      initialCurrentUser.userId,
      currentUser.id,
      currentUser.userId,
      webrtcClient.current?.participantId,
      webrtcClient.current?.userId
    ].filter(Boolean) as string[];

    const myIds: string[] = [];
    for (const id of rawIds) {
      if (!myIds.includes(id)) myIds.push(id);
      const identityKey = getParticipantIdentityKey(id);
      if (!myIds.includes(identityKey)) myIds.push(identityKey);
    }

    let explicit: 'DEFAULT' | 'ALLOW' | 'BLOCK' = 'DEFAULT';
    for (const id of myIds) {
      if (participantScreenSharePermissions[id] && participantScreenSharePermissions[id] !== 'DEFAULT') {
        explicit = participantScreenSharePermissions[id];
        break;
      }
    }

    if (isHost) return { allowed: true, reason: 'ALLOWED' };
    if (explicit === 'BLOCK') return { allowed: false, reason: 'PARTICIPANT_BLOCKED' };
    if (explicit === 'ALLOW') return { allowed: true, reason: 'ALLOWED' };
    if (isCoHost) return { allowed: true, reason: 'ALLOWED' }; // Configurable co-host policy mapped here as true by default

    switch (screenSharePolicyMode) {
      case 'EVERYONE':
        return { allowed: true, reason: 'ALLOWED' };
      case 'HOSTS_ONLY':
        return { allowed: false, reason: 'HOST_DISABLED_SCREEN_SHARING' };
      case 'SELECTED':
        return { allowed: false, reason: 'NOT_SELECTED_FOR_SCREEN_SHARING' };
      default:
        return { allowed: true, reason: 'ALLOWED' };
    }
  }, [screenSharePolicyMode, participantScreenSharePermissions, currentUser.role, currentUser.id, currentUser.userId, clientParticipantId, initialCurrentUser.id, initialCurrentUser.userId]);

  const [recordingStatus, setRecordingStatus] = useState<'idle' | 'starting' | 'recording' | 'stopping' | 'processing' | 'ready' | 'failed'>('idle');
  const [isRecording, setIsRecording] = useState(false);

  // Sync isRecording with the presence of a bot participant
  useEffect(() => {
    const hasBot = participants.some((p) => p.role === "bot" || p.role === "recorder" || p.name?.toLowerCase().includes("recording"));
    setRecordingStatus((prev) => {
      if (hasBot) {
        if (prev !== 'stopping' && prev !== 'processing') {
           setIsRecording(true);
        }
        if (prev !== 'stopping' && prev !== 'processing' && prev !== 'starting') {
          return 'recording';
        }
        return prev;
      } else {
        // If we are starting or recording (via server signaling), do NOT reset to idle while bot is spinning up
        if (prev === 'starting' || prev === 'recording') {
          return prev;
        }
        // If stopping or processing, we keep the status but drop the visual red badge
        setIsRecording(false);
        if (prev === 'stopping' || prev === 'processing') {
           return prev;
        }
        return 'idle';
      }
    });
  }, [participants]);
  const [isHandRaised, setIsHandRaised] = useState(false);
  const [pinnedParticipants, setPinnedParticipants] = useState<Array<{ userId: string; participantId: string }>>([]);
  const MAX_PINNED_PARTICIPANTS = 6;
  const [showLeaveDialog, setShowLeaveDialog] = useState(false);
  const [aiMessages, setAiMessages] = useState<{ role: 'user' | 'ai'; content: string }[]>([
    { role: "ai", content: "Hi! I am Konn3ct AI. I am actively reading the live meeting transcript. Ask me anything about what has been discussed!" }
  ]);
  const [micError, setMicError] = useState<{ name: string; message: string } | null>(null);
  const [camError, setCamError] = useState<{ name: string; message: string } | null>(null);
  const [showReactionPicker, setShowReactionPicker] = useState(false);
  const [showDonationModal, setShowDonationModal] = useState(false);
  const [meetingStartedAt, setMeetingStartedAt] = useState<number | null>(null);
  const [meetingDuration, setMeetingDuration] = useState(0);
  const [userDuration, setUserDuration] = useState(0);
  const userJoinedAtRef = useRef<number>(Date.now());
  const [isMobilePanelOpen, setIsMobilePanelOpen] = useState(false);
  const [webrtcStatus, setWebrtcStatus] = useState("disconnected");
  const webrtcStatusRef = useRef("disconnected");
  const lastServerLoadToastAtRef = useRef(0);
  const lastHandRaiseSoundAtRef = useRef(0);
  const consecutiveShrinkSnapshotsRef = useRef(0);
  useEffect(() => {
    webrtcStatusRef.current = webrtcStatus;
  }, [webrtcStatus]);
  const [eCinemaLink, setECinemaLink] = useState<string | null>(null);
  const [ecinemaAction, setEcinemaAction] = useState<{ action: 'play' | 'pause'; time?: number } | null>(null);
  const [isCaptionsEnabled, setIsCaptionsEnabled] = useState(false);
  const [isDonationActive, setIsDonationActive] = useState(false);
  const [totalDonations, setTotalDonations] = useState(0);
  const [donationsByCurrency, setDonationsByCurrency] = useState<Record<string, number>>({});
  const [captions, setCaptions] = useState<CaptionMessage[]>([]);
  const [captionLanguage, setCaptionLanguage] = useState("en-US");
  const [translationLanguage, setTranslationLanguage] = useState("original");
  const [spokenLanguage, setSpokenLanguageState] = useState("auto");
  const [isVoiceTranslationEnabled, setIsVoiceTranslationEnabledState] = useState(false);
  const [activeInterpretingSpeaker, setActiveInterpretingSpeaker] = useState<string | null>(null);
  const [duckedSpeakerIds, setDuckedSpeakerIds] = useState<Set<string>>(new Set());
  const [captionSize, setCaptionSize] = useState(1.0);
  const translationLanguageRef = useRef("original");
  const spokenLanguageRef = useRef("auto");
  const userManuallySetSpokenRef = useRef(false);
  const userManuallySetTranslationRef = useRef(false);

  // Auto-detect default spoken & translation language from Browser Locale + Cloudflare IP Country
  // (respecting any previously saved user choice in localStorage).
  useEffect(() => {
    if (typeof window === "undefined") return;
    let savedSpoken: string | null = null;
    let savedTranslation: string | null = null;
    try {
      savedSpoken = window.localStorage.getItem(SPOKEN_LANGUAGE_STORAGE_KEY);
      savedTranslation = window.localStorage.getItem(TRANSLATION_LANGUAGE_STORAGE_KEY);
    } catch {}

    const detected = detectInitialCaptionLanguages(undefined, savedSpoken, savedTranslation);
    if (detected.hasSavedSpoken) userManuallySetSpokenRef.current = true;
    if (detected.hasSavedTranslation) userManuallySetTranslationRef.current = true;

    spokenLanguageRef.current = detected.spokenLanguage;
    setSpokenLanguageState(detected.spokenLanguage);
    webrtcClient.current?.setSpokenLanguage(detected.spokenLanguage);

    translationLanguageRef.current = detected.translationLanguage;
    setTranslationLanguage(detected.translationLanguage);
    webrtcClient.current?.setCaptionLanguage(detected.translationLanguage);

    // If user hasn't explicitly saved a preference and browser locale didn't match,
    // fall back to Cloudflare IP Country official language via /api/locale.
    if ((!detected.hasSavedSpoken || !detected.hasSavedTranslation) && !detected.matchedFromBrowser) {
      const apiBase = (process.env.NEXT_PUBLIC_BACKEND_URL || process.env.NEXT_PUBLIC_API_URL || "").replace(/\/+$/, "");
      const localeUrl = apiBase ? `${apiBase}/api/locale` : "/api/locale";
      fetch(localeUrl)
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { spokenLanguage?: string; translationLanguage?: string } | null) => {
          if (!data) return;
          if (!userManuallySetSpokenRef.current && data.spokenLanguage) {
            spokenLanguageRef.current = data.spokenLanguage;
            setSpokenLanguageState(data.spokenLanguage);
            webrtcClient.current?.setSpokenLanguage(data.spokenLanguage);
          }
          if (!userManuallySetTranslationRef.current && data.translationLanguage) {
            translationLanguageRef.current = data.translationLanguage;
            setTranslationLanguage(data.translationLanguage);
            webrtcClient.current?.setCaptionLanguage(data.translationLanguage);
          }
        })
        .catch(() => {});
    }
  }, []);
  const isVoiceTranslationEnabledRef = useRef(false);
  const clientTranslationCacheRef = useRef<Map<string, string>>(new Map());
  const lastClientInterimTransAtRef = useRef<Map<string, number>>(new Map());
  const duckSpeakerHoldTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const ttsQueueRef = useRef<Array<{ userId: string; name: string; text: string; targetLang: string }>>([]);
  const isTtsPlayingRef = useRef(false);
  const ttsAudioElementRef = useRef<HTMLAudioElement | null>(null);
  const lastSpokenTtsKeyRef = useRef<string>("");

  const translateCaptionClientSide = useCallback(async (rawText: string, targetLang: string, sourceLang?: string): Promise<string | null> => {
    const clean = rawText?.trim();
    if (!clean || !targetLang || targetLang === 'original' || targetLang === 'off') {
      return null;
    }
    const baseLang = targetLang.toLowerCase().split('-')[0];
    const baseSource = sourceLang ? sourceLang.toLowerCase().split('-')[0] : undefined;
    if (baseSource && baseLang === baseSource) {
      return null;
    }
    const cacheKey = `${baseLang}:${clean}`;
    const cached = clientTranslationCacheRef.current.get(cacheKey);
    if (cached) return cached;

    const tl = baseLang === 'zh' ? 'zh-CN' : baseLang;
    try {
      const res = await fetch(
        `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(clean)}`
      );
      if (!res.ok) return null;
      const data = await res.json();
      if (Array.isArray(data) && Array.isArray(data[0])) {
        const translated = data[0]
          .map((seg: any) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
          .join('')
          .trim();
        if (translated) {
          if (clientTranslationCacheRef.current.size > 1000) {
            clientTranslationCacheRef.current.clear();
          }
          clientTranslationCacheRef.current.set(cacheKey, translated);
          return translated;
        }
      }
    } catch {
      // Ignore client-side fallback network errors
    }
    return null;
  }, []);
  const [isAINoiseSuppressionEnabled, setIsAINoiseSuppressionEnabled] = useState(false);
  
  const [roomFeatureFlags, setRoomFeatureFlags] = useState({
    aiFeaturesEnabled: storedJoinInfo?.aiFeaturesEnabled ?? true,
    captionsEnabled: storedJoinInfo?.captionsEnabled ?? true,
    donationsEnabled: storedJoinInfo?.donationsEnabled ?? true,
    virtualBackgroundEnabled: storedJoinInfo?.virtualBackgroundEnabled ?? true,
  });
  
  useEffect(() => {
    translationLanguageRef.current = translationLanguage;
  }, [translationLanguage]);

  useEffect(() => {
    spokenLanguageRef.current = spokenLanguage;
  }, [spokenLanguage]);

  useEffect(() => {
    isVoiceTranslationEnabledRef.current = isVoiceTranslationEnabled;
    if (!isVoiceTranslationEnabled) {
      if (ttsAudioElementRef.current) {
        try {
          ttsAudioElementRef.current.pause();
          ttsAudioElementRef.current.src = '';
        } catch {}
        ttsAudioElementRef.current = null;
      }
      ttsQueueRef.current = [];
      isTtsPlayingRef.current = false;
      setActiveInterpretingSpeaker(null);
      setDuckedSpeakerIds(new Set());
    }
  }, [isVoiceTranslationEnabled]);

  const outputVolumeRef = useRef(75);

  const holdSpeakerDucked = useCallback((speakerUserId: string, holdMs = 2500) => {
    if (!speakerUserId) return;
    setDuckedSpeakerIds((prev) => {
      if (prev.has(speakerUserId)) return prev;
      const next = new Set(prev);
      next.add(speakerUserId);
      return next;
    });
    const existingTimer = duckSpeakerHoldTimersRef.current.get(speakerUserId);
    if (existingTimer) clearTimeout(existingTimer);
    const timer = setTimeout(() => {
      duckSpeakerHoldTimersRef.current.delete(speakerUserId);
      setDuckedSpeakerIds((prev) => {
        if (!prev.has(speakerUserId)) return prev;
        const next = new Set(prev);
        next.delete(speakerUserId);
        return next;
      });
    }, holdMs);
    duckSpeakerHoldTimersRef.current.set(speakerUserId, timer);
  }, []);

  const processTtsQueue = useCallback(async () => {
    if (isTtsPlayingRef.current) return;
    if (!isVoiceTranslationEnabledRef.current) {
      ttsQueueRef.current = [];
      setActiveInterpretingSpeaker(null);
      return;
    }

    // Drop oldest if queue gets too deep (> 4) so live conversation never lags behind
    if (ttsQueueRef.current.length > 4) {
      ttsQueueRef.current = ttsQueueRef.current.slice(ttsQueueRef.current.length - 3);
    }

    const nextItem = ttsQueueRef.current.shift();
    if (!nextItem) {
      isTtsPlayingRef.current = false;
      setActiveInterpretingSpeaker(null);
      return;
    }

    isTtsPlayingRef.current = true;
    setActiveInterpretingSpeaker(nextItem.name);
    holdSpeakerDucked(nextItem.userId, 4500);

    try {
      const sessionToken = typeof window !== 'undefined' ? sessionStorage.getItem('conn3ct_session_token') : null;
      const res = await fetch('/api/ai/tts', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
        },
        body: JSON.stringify({
          text: nextItem.text,
          targetLanguage: nextItem.targetLang,
          speakerId: nextItem.userId,
        }),
      });

      if (!res.ok || !isVoiceTranslationEnabledRef.current) {
        isTtsPlayingRef.current = false;
        setActiveInterpretingSpeaker(null);
        if (ttsQueueRef.current.length > 0) {
          void processTtsQueue();
        }
        return;
      }

      const blob = await res.blob();
      if (!blob || blob.size === 0 || !isVoiceTranslationEnabledRef.current) {
        isTtsPlayingRef.current = false;
        setActiveInterpretingSpeaker(null);
        if (ttsQueueRef.current.length > 0) {
          void processTtsQueue();
        }
        return;
      }

      const objectUrl = URL.createObjectURL(blob);
      const audio = new Audio(objectUrl);
      ttsAudioElementRef.current = audio;

      // Adaptive playback rate catch-up based on queue depth
      const queueDepth = ttsQueueRef.current.length;
      if (queueDepth >= 2) {
        audio.playbackRate = 1.22;
      } else if (queueDepth === 1) {
        audio.playbackRate = 1.12;
      } else {
        audio.playbackRate = 1.0;
      }

      audio.volume = Math.min(1, Math.max(0, outputVolumeRef.current / 100));

      const cleanupAndNext = () => {
        try { URL.revokeObjectURL(objectUrl); } catch {}
        if (ttsAudioElementRef.current === audio) {
          ttsAudioElementRef.current = null;
        }
        isTtsPlayingRef.current = false;
        holdSpeakerDucked(nextItem.userId, 1800);
        if (ttsQueueRef.current.length > 0) {
          void processTtsQueue();
        } else {
          setActiveInterpretingSpeaker(null);
        }
      };

      audio.onended = cleanupAndNext;
      audio.onerror = cleanupAndNext;

      await audio.play();
    } catch (err) {
      console.warn('[VoiceInterpreter] Audio synthesis or playback failed:', err);
      isTtsPlayingRef.current = false;
      setActiveInterpretingSpeaker(null);
      if (ttsQueueRef.current.length > 0) {
        void processTtsQueue();
      }
    }
  }, [holdSpeakerDucked]);

  const enqueueVoiceTranslation = useCallback((userId: string, name: string, text: string, targetLang: string) => {
    if (!isVoiceTranslationEnabledRef.current) return;
    const cleanText = text?.trim();
    if (!cleanText || cleanText.length < 2) return;

    // Dedup identical consecutive utterance
    const dedupKey = `${userId}:${targetLang}:${cleanText.toLowerCase()}`;
    if (lastSpokenTtsKeyRef.current === dedupKey) return;
    lastSpokenTtsKeyRef.current = dedupKey;

    holdSpeakerDucked(userId, 3500);
    ttsQueueRef.current.push({
      userId,
      name,
      text: cleanText,
      targetLang,
    });
    void processTtsQueue();
  }, [holdSpeakerDucked, processTtsQueue]);
  
  // Settings State
  const [isHDVideoEnabled, setIsHDVideoEnabled] = useState(true);
  const [isWidescreenEnabled, setIsWidescreenEnabled] = useState(true);
  const [outputVolume, setOutputVolume] = useState(75);
  useEffect(() => {
    outputVolumeRef.current = outputVolume;
  }, [outputVolume]);
  const [isMirrorVideoEnabled, setIsMirrorVideoEnabled] = useState(true);
  const [isOriginalRatioEnabled, setIsOriginalRatioEnabled] = useState(false);
  const [isLowBandwidthEnabled, setIsLowBandwidthEnabled] = useState(false);
  const [isAudioOnlyModeEnabled, setIsAudioOnlyModeEnabled] = useState(false);
  const [isAlwaysMuteOnJoin, setIsAlwaysMuteOnJoin] = useState(false);

  // Virtual Group Photograph State
  const [showGroupPhotoModal, setShowGroupPhotoModal] = useState(false);
  const [groupPhotoSession, setGroupPhotoSession] = useState<{
    sessionId: string;
    countdownSec: number;
    secondsLeft: number | null;
    templateId: string;
    posePrompt?: string;
    initiatedBy?: string;
    initiatedByName?: string;
    shutterFlash?: boolean;
  } | null>(null);
  const [groupPhotoFrames, setGroupPhotoFrames] = useState<Record<string, {
    participantId: string;
    userId?: string;
    name: string;
    role?: string;
    frameDataUrl: string | null;
    hasCamera: boolean;
  }>>({});
  const [sharedGroupPhoto, setSharedGroupPhoto] = useState<{
    sessionId: string;
    photoDataUrl: string;
    templateId: string;
    title?: string;
    sharedBy?: string;
    timestamp: number;
  } | null>(null);
  const groupPhotoCountdownTimerRef = useRef<NodeJS.Timeout | null>(null);

  const DEFAULT_NETWORK_DETECTION_CONFIG = {
    networkDetectionEnabled: true,
    poorNetworkRttMs: 300,
    poorNetworkLossPercent: 8,
    poorNetworkJitterMs: 60,
    networkWindowSize: 5,
    networkMonitorIntervalMs: 2000,
  };

  const [roomSettings, setRoomSettings] = useState<RoomSettings>({ 
    micLocked: false, 
    videoLocked: false, 
    chatLocked: false,
    ...DEFAULT_NETWORK_DETECTION_CONFIG
  });
  const [micExempted, setMicExempted] = useState(false);

  // Virtual Background
  const [vbMode, setVbMode] = useState<'none' | 'blur' | 'image'>('none');
  const [vbImageUrl, setVbImageUrl] = useState<string | undefined>();

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const hasInitializedMediaRef = useRef(false);

  // Load preferences from localStorage
  useEffect(() => {
    if (typeof window !== "undefined") {
      const vol = localStorage.getItem("mtg_outputVolume");
      if (vol !== null) setOutputVolume(Number(vol));

      const hd = localStorage.getItem("mtg_hdVideo");
      if (hd !== null) setIsHDVideoEnabled(hd === "true");

      const widescreen = localStorage.getItem("mtg_widescreenCapture");
      if (widescreen !== null) setIsWidescreenEnabled(widescreen === "true");

      const mirror = localStorage.getItem("mtg_mirrorVideo");
      if (mirror !== null) setIsMirrorVideoEnabled(mirror === "true");

      const originalRatio = localStorage.getItem("mtg_originalRatio");
      if (originalRatio !== null) setIsOriginalRatioEnabled(originalRatio === "true");

      const lowBw = localStorage.getItem("mtg_lowBandwidth");
      if (lowBw !== null) setIsLowBandwidthEnabled(lowBw === "true");
      
      const audioOnly = localStorage.getItem("mtg_audioOnlyMode");
      if (audioOnly !== null) setIsAudioOnlyModeEnabled(audioOnly === "true");

      const alwaysMute = localStorage.getItem("mtg_alwaysMute");
      if (alwaysMute !== null) {
        const muteOn = alwaysMute === "true";
        setIsAlwaysMuteOnJoin(muteOn);
        if (muteOn) {
          setIsMuted(true);
          setParticipants((prev) =>
            prev.map((p) =>
              p.id === (clientParticipantId || initialCurrentUser.id) ? { ...p, isMuted: true } : p
            )
          );
        }
      }

      const savedVb = localStorage.getItem("mtg_vb");
      if (savedVb) {
        try {
          const parsedVb = JSON.parse(savedVb);
          if (parsedVb && parsedVb.mode) {
            setVbMode(parsedVb.mode);
            setVbImageUrl(parsedVb.image);
          }
        } catch (e) {}
      }
    }
  }, [initialCurrentUser.id]);

  // Wrappers to persist settings
  const updateHDVideo = (val: boolean) => {
    setIsHDVideoEnabled(val);
    localStorage.setItem("mtg_hdVideo", String(val));
    // Apply immediately to WebRTC if connected
    if (webrtcClient.current && webrtcClient.current.isHDVideo !== val) {
      webrtcClient.current.isHDVideo = val;
      // Restart camera with new resolution if active
      if (isCameraOn) {
        webrtcClient.current.enableCamera().then(track => {
          localCameraTrackRef.current = track;
          setParticipants(prev => prev.map(p => p.id === currentUser.id ? { ...p, videoTrack: track } : p));
        });
      }
    }
  };

  const updateWidescreen = (val: boolean) => {
    setIsWidescreenEnabled(val);
    localStorage.setItem("mtg_widescreenCapture", String(val));
    // Apply immediately to WebRTC if connected
    if (webrtcClient.current && webrtcClient.current.isWidescreenEnabled !== val) {
      webrtcClient.current.isWidescreenEnabled = val;
      // Restart camera with new aspect ratio if active
      if (isCameraOn) {
        webrtcClient.current.enableCamera().then(track => {
          localCameraTrackRef.current = track;
          setParticipants(prev => prev.map(p => p.id === currentUser.id ? { ...p, videoTrack: track } : p));
        });
      }
    }
  };

  const updateMirrorVideo = (val: boolean) => {
    setIsMirrorVideoEnabled(val);
    localStorage.setItem("mtg_mirrorVideo", String(val));
  };

  const updateOriginalRatio = (val: boolean) => {
    setIsOriginalRatioEnabled(val);
    localStorage.setItem("mtg_originalRatio", String(val));
  };

  const updateLowBandwidth = useCallback((val: boolean) => {
    setIsLowBandwidthEnabled(val);
    if (typeof window !== "undefined") {
      localStorage.setItem("mtg_lowBandwidth", String(val));
    }
    if (webrtcClient.current && webrtcClient.current.isLowBandwidth !== val) {
      webrtcClient.current.isLowBandwidth = val;
    }
  }, []);

  const updateAudioOnlyMode = useCallback((val: boolean) => {
    setIsAudioOnlyModeEnabled(val);
    if (typeof window !== "undefined") {
      localStorage.setItem("mtg_audioOnlyMode", String(val));
    }
    if (webrtcClient.current && webrtcClient.current.isAudioOnlyMode !== val) {
      if (val) {
        webrtcClient.current.isAudioOnlyMode = true;
        webrtcClient.current.disableCamera();
        localCameraTrackRef.current = null;
        webrtcClient.current.sendCameraState(false, true, 'network');
        setIsCameraOn(false);
        setParticipants(prev => prev.map(p => p.id === currentUser.id ? { ...p, isCameraOn: false, audioOnlyMode: true, videoSuspendedReason: undefined, videoTrack: undefined } : p));
      } else {
        webrtcClient.current.disableAudioOnlyMode();
        webrtcClient.current.sendCameraState(false, false);
        setParticipants(prev => prev.map(p => p.id === currentUser.id ? { ...p, audioOnlyMode: false } : p));
      }
    }
  }, [currentUser.id]);

  const updateAlwaysMute = (val: boolean) => {
    setIsAlwaysMuteOnJoin(val);
    localStorage.setItem("mtg_alwaysMute", String(val));
  };

  const [devices, setDevices] = useState<{
    audioInputs: MediaDeviceInfo[];
    videoInputs: MediaDeviceInfo[];
    audioOutputs: MediaDeviceInfo[];
  }>({ audioInputs: [], videoInputs: [], audioOutputs: [] });

  const [selectedDevices, setSelectedDevices] = useState({
    audioInput: "default",
    videoInput: "default",
    audioOutput: "default",
  });

  const [connectionRetryCount, setConnectionRetryCount] = useState(0);

  const retryConnection = useCallback(async () => {
    if (webrtcClient.current) {
      try {
        if (!webrtcClient.current.isMediasoupDeviceLoaded()) {
          hasInitializedMediaRef.current = false;
        }
        setWebrtcStatus("connecting");
        await webrtcClient.current.manualReconnect();
        return;
      } catch (e) {
        console.warn("manualReconnect failed, falling back to full token fetch & connect:", e);
      }
    }
    hasInitializedMediaRef.current = false;
    setConnectionRetryCount(prev => prev + 1);
  }, []);

  useEffect(() => {
    if (
      !clientParticipantId || 
      clientParticipantId === 'ssr-placeholder' || 
      clientParticipantId === 'pending' || 
      clientParticipantId === 'null' || 
      clientParticipantId === 'undefined'
    ) {
      console.warn("Blocked meeting connection: invalid participantId", clientParticipantId);
      return;
    }

    let client: WebRTCClient | null = null;

    const connectToMeeting = async () => {
      try {
        hasLeftMeetingRef.current = false;
        hasInitializedMediaRef.current = false;
        setWebrtcStatus("fetching-token");

        // Call our new Next.js endpoint to get a secure JWT
        const searchParamsData = new URLSearchParams(window.location.search);
        const isBot = searchParamsData.get('bot') === 'true';
        const botToken = searchParamsData.get('botToken');
        let sessionToken = typeof window !== "undefined" ? sessionStorage.getItem("conn3ct_session_token") : null;
        if (!sessionToken && typeof window !== "undefined") {
          try {
            sessionToken = localStorage.getItem(`konn3ct:session:${roomSlug}`);
            if (sessionToken) {
              sessionStorage.setItem("conn3ct_session_token", sessionToken);
            }
          } catch (e) {}
        }

        const headers: Record<string, string> = {
          "Content-Type": "application/json",
        };
        
        if (botToken) {
          headers["Authorization"] = `Bearer ${botToken}`;
        }

        const res = await fetch("/api/join", {
          method: "POST",
          headers,
          body: JSON.stringify({
            roomId: roomSlug,
            sessionToken: sessionToken || undefined,
            isBot: !!botToken,
          }),
        });

        const data = await res.json();

        let finalJoinRes = res;
        let finalJoinData = data;
        if (res.status === 403 && !botToken && typeof window !== "undefined") {
          try {
            let fallbackName = storedJoinInfo?.name || "Guest";
            let fallbackEmail = storedJoinInfo?.email || "guest@conn3ct.com";
            const savedInfoStr = localStorage.getItem("konn3ct:last_user_info");
            if (savedInfoStr) {
              const savedInfo = JSON.parse(savedInfoStr);
              if (savedInfo?.name) fallbackName = savedInfo.name;
              if (savedInfo?.email) fallbackEmail = savedInfo.email;
            }
            const prejoinRes = await fetch("/api/prejoin", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                roomId: roomSlug,
                name: fallbackName,
                email: fallbackEmail,
                isMobile: isMobileClient,
                camera: false,
                mic: false,
              }),
            });
            if (prejoinRes.ok) {
              const prejoinData = await prejoinRes.json();
              if (prejoinData?.sessionToken) {
                sessionStorage.setItem("conn3ct_session_token", prejoinData.sessionToken);
                localStorage.setItem(`konn3ct:session:${roomSlug}`, prejoinData.sessionToken);
                const retryRes = await fetch("/api/join", {
                  method: "POST",
                  headers,
                  body: JSON.stringify({
                    roomId: roomSlug,
                    sessionToken: prejoinData.sessionToken,
                    isBot: false,
                  }),
                });
                finalJoinRes = retryRes;
                finalJoinData = await retryRes.json();
              }
            }
          } catch (renewErr) {
            console.warn("Session token auto-renewal failed", renewErr);
          }
        }

        if (finalJoinRes.status === 403) {
          toast.error("Your join session is invalid or expired. Please join again.");
          setWebrtcStatus("invalid-session");
          return;
        }

        if (!finalJoinRes.ok || !finalJoinData.token) {
          toast.error(finalJoinData.error || "Failed to get connection token");
          setWebrtcStatus("failed");
          return;
        }
        if (finalJoinData.refreshedSessionToken && typeof window !== "undefined") {
          try {
            sessionStorage.setItem("conn3ct_session_token", finalJoinData.refreshedSessionToken);
            localStorage.setItem(`konn3ct:session:${roomSlug}`, finalJoinData.refreshedSessionToken);
          } catch (e) {}
        }
        data.token = finalJoinData.token;
        if (false && (!res.ok || !data.token)) {
          toast.error(data.error || "Failed to get connection token");
          setWebrtcStatus("failed");
          return;
        }

        if (data.refreshedSessionToken && typeof window !== "undefined") {
          try {
            sessionStorage.setItem("conn3ct_session_token", data.refreshedSessionToken);
            localStorage.setItem(`konn3ct:session:${roomSlug}`, data.refreshedSessionToken);
          } catch (e) {}
        }
        client = new WebRTCClient(roomSlug, data.token, clientParticipantId, isRecorderMode);
        webrtcClient.current = client;
        if (typeof window !== 'undefined') {
          (window as any).__KONN3CT_WEBRTC__ = client;
        }
        client.isHDVideo = isHDVideoEnabled;
        client.isWidescreenEnabled = isWidescreenEnabled;
        client.isLowBandwidth = isLowBandwidthEnabled;
        client.networkConfig = {
          networkDetectionEnabled: roomSettings.networkDetectionEnabled ?? true,
          poorNetworkRttMs: roomSettings.poorNetworkRttMs ?? 300,
          poorNetworkLossPercent: roomSettings.poorNetworkLossPercent ?? 8,
          poorNetworkJitterMs: roomSettings.poorNetworkJitterMs ?? 60,
          networkWindowSize: roomSettings.networkWindowSize ?? 5,
          networkMonitorIntervalMs: roomSettings.networkMonitorIntervalMs ?? 2000,
        };
        
        // Extract room limits from the JWT token and initialize flags
        if (data.token) {
          try {
            const decoded = JSON.parse(atob(data.token.split('.')[1]));
            if (decoded) {
              setRoomFeatureFlags({
                aiFeaturesEnabled: decoded.aiFeaturesEnabled ?? true,
                captionsEnabled: decoded.captionsEnabled ?? true,
                donationsEnabled: decoded.donationsEnabled ?? true,
                virtualBackgroundEnabled: decoded.virtualBackgroundEnabled ?? true,
              });
              if (
                decoded.brandingImage !== undefined ||
                decoded.meetingMaxDuration !== undefined ||
                decoded.recordingSetting !== undefined ||
                decoded.isWaitingRoomEnabled !== undefined ||
                decoded.mode === 'webinar' ||
                decoded.mode === 'meeting' ||
                decoded.roomName
              ) {
                setMeetingInfo((prev) => ({
                  ...prev,
                  ...(decoded.roomName ? { roomName: decoded.roomName } : {}),
                  ...(decoded.mode === 'webinar' || decoded.mode === 'meeting' ? { roomType: decoded.mode } : {}),
                  ...(decoded.brandingImage !== undefined ? { brandingImage: decoded.brandingImage } : {}),
                  ...(decoded.meetingMaxDuration !== undefined ? { meetingMaxDuration: decoded.meetingMaxDuration } : {}),
                  ...(decoded.recordingSetting !== undefined ? { recordingSetting: decoded.recordingSetting } : {}),
                  ...(decoded.isWaitingRoomEnabled !== undefined ? { isWaitingRoomEnabled: decoded.isWaitingRoomEnabled } : {}),
                }));
              }
              client.isVirtualBackgroundEnabled = decoded.virtualBackgroundEnabled ?? true;
              if (decoded.logoutUrl) {
                setLogoutUrl(decoded.logoutUrl);
              }
              if (decoded.role && decoded.role !== initialCurrentUser.role) {
                // DO NOT overwrite the role here! The JWT token defaults to 'attendee' and the signaling server 
                // is responsible for dynamically upgrading the user to 'host' via the session_status websocket event.
                // Overwriting it here causes the host to be incorrectly demoted.
              }
            }
          } catch (e) {
            console.error("Failed to decode token for feature flags", e);
          }
        }

        // --- Collaboration Event Listeners ---
        client.onMicError = (error: Error) => {
          if (error.message && error.message.includes("Microphones are locked")) {
            toast.error("The host has locked microphones for this meeting.");
            setIsMuted(true);
            return;
          }
          setMicError({ name: error.name || 'Microphone Error', message: error.message || 'Unable to access your microphone.' });
          // Ensure the local state reflects that mic is off if it failed to turn on
          setIsMuted(true);
        };

        client.onServerLoadHigh = () => {
          const now = Date.now();
          if (webrtcStatusRef.current === 'connected' && now - lastServerLoadToastAtRef.current > 120000) {
            lastServerLoadToastAtRef.current = now;
            toast.warning("Server is under heavy load. Optimizing video feeds to maintain stability...", {
              id: "server-load-high",
              duration: 5000,
            });
          }
          if (client) {
            client.pauseCamera();
            client.sendCameraState(false, false, 'network');
            setIsCameraOn(false);
            setParticipants(prev => prev.map(p => p.id === (clientParticipantId || initialCurrentUser.id) ? { ...p, isCameraOn: false, videoSuspendedReason: 'network' } : p));
          }
        };

        client.onServerReject = (msg) => {
          toast.error(msg);
          if (client) {
            client.pauseCamera();
            client.sendCameraState(false, false, 'network');
            setIsCameraOn(false);
            setParticipants(prev => prev.map(p => p.id === (clientParticipantId || initialCurrentUser.id) ? { ...p, isCameraOn: false, videoSuspendedReason: 'network' } : p));
          }
        };

        client.onAudioTrackReplaced = () => {
          const updatedTrack = client?.localAudioProducer?.track || client?.rawAudioTrack || null;
          if (updatedTrack) {
            localAudioTrackRef.current = updatedTrack;
            registerLocalTrack(updatedTrack);
            const currentDesiredMuted = client ? client.getDesiredMicMuted() : true;
            isMutedRef.current = currentDesiredMuted;
            setIsMuted(currentDesiredMuted);
            setParticipants(prev => prev.map(p =>
              (p.id === clientParticipantId || p.id === initialCurrentUser.id || (!!initialCurrentUser.userId && p.userId === initialCurrentUser.userId) || (!!client?.participantId && p.id === client.participantId))
                ? { ...p, audioTrack: updatedTrack, isMuted: currentDesiredMuted }
                : p
            ));
          }
          setAudioTrackVersion(v => v + 1);
        };
        client.onNetworkQualityChange = (quality) => {
          // Silent background adaptation: never play alarming beeps, show noisy weak-network toasts,
          // or override the user's manual Low Bandwidth setting.
          setParticipants(prev => {
            const targetId = clientParticipantId || client?.participantId || initialCurrentUser.id;
            let changed = false;
            const next = prev.map(p => {
              if (p.id !== targetId) return p;
              if (p.networkQuality === quality) return p;
              changed = true;
              return { ...p, networkQuality: quality };
            });
            return changed ? next : prev;
          });
        };

        client.onDirectionalNetworkQualityChange = () => {
          // Adaptation runs silently in the background; actionable audio faults are surfaced by AudioHealthBanner.
        };

        client.onDonationStatusReceived = (active) => {
          setIsDonationActive(active);
          if (prefsRef.current.notifications.enableAllToasts && prefsRef.current.notifications.showSystemToasts) {
            if (active) {
              toast.info("The host has enabled Donations/Offerings.");
            } else {
              toast.info("Donations/Offerings have been disabled.");
            }
          }
        };

        client.onDonationSuccessReceived = (userId, name, amount, currency) => {
          const numericAmount = Number(amount) || 0;
          const normCurrency = (currency || "NGN").toUpperCase();
          if (numericAmount > 0) {
            setTotalDonations((prev) => prev + numericAmount);
            setDonationsByCurrency((prev) => ({
              ...prev,
              [normCurrency]: (prev[normCurrency] || 0) + numericAmount,
            }));
          }
          if (prefsRef.current.notifications.enableAllToasts && prefsRef.current.notifications.showSystemToasts) {
            toast.success(`${name} just donated ${normCurrency} ${numericAmount}!`, {
              icon: "🎁",
              duration: 5000,
            });
          }
          if (prefsRef.current.notifications.playSystemSound) {
            playNotificationSound(800, 0.2, 0.1);
          }
        };

        client.onParticipantNetworkQuality = (userId, quality, participantId, degradationMode) => {
          setParticipants(prev => {
            const target = prev.find(p => (participantId && p.id === participantId) || p.userId === userId || p.id === userId);
            if (
              webrtcStatusRef.current === 'connected' &&
              target &&
              !isLocalIdentifier(target.id) &&
              !isLocalIdentifier(target.userId)
            ) {
              const now = Date.now();
              const lastToast = peerPoorLinkToastRef.current.get(target.id) || 0;
              const isReconnecting = quality === 'reconnecting' || degradationMode === 'reconnecting';
              // Only notify when an active speaker/sharer (or small-room peer) actually drops & reconnects;
              // never toast for transient weak-link fluctuations.
              if (isReconnecting && (target.isSpeaking || target.isScreenSharing || prev.length <= 10) && (now - lastToast > 60000)) {
                peerPoorLinkToastRef.current.set(target.id, now);
                if (prefsRef.current.notifications.enableAllToasts && prefsRef.current.notifications.showSystemToasts) {
                  toast.warning(`${target.name}'s connection dropped — reconnecting.`, { id: `peer-net-${target.id}`, duration: 4000 });
                }
              }
            }
            let changed = false;
            const next = prev.map(p => {
              if (!((participantId && p.id === participantId) || p.userId === userId || p.id === userId)) return p;
              const nextDegradationMode = (degradationMode as any) ?? (quality === 'reconnecting' ? 'reconnecting' : quality === 'good' ? 'normal' : p.degradationMode);
              if (p.networkQuality === quality && p.degradationMode === nextDegradationMode) return p;
              changed = true;
              return { ...p, networkQuality: quality, degradationMode: nextDegradationMode };
            });
            return changed ? next : prev;
          });
        };

        client.onDegradationStageChange = (stage, reason) => {
          setDegradationStage(stage);
          setDegradationReason(reason || null);
          if (webrtcStatusRef.current !== 'connected') return;
          const now = Date.now();
          const canShowToast = (now - lastDegradationToastAtRef.current) >= 15_000;
          if (stage === 'transcript_only') {
            setIsCaptionsEnabled(true);
            if (prefsRef.current.notifications.enableAllToasts && prefsRef.current.notifications.showSystemToasts) {
              toast.warning("Transcript Mode active — live captions are on so you can catch up.", {
                id: 'transcript-mode-notice',
                duration: 8000,
              });
            }
          } else if (stage === 'audio_only') {
            resumeAudioPlayback();
          } else if (stage === 'normal') {
            toast.dismiss('transcript-mode-notice');
            resumeAudioPlayback();
          }
        };

        client.onCatchUpSummaryReceived = (summary) => {
          // Do not display the "Welcome back! Here's what was discussed" banner when no spoken discussion occurred (utteranceCount === 0)
          if (
            summary &&
            typeof summary.utteranceCount === 'number' &&
            summary.utteranceCount > 0 &&
            Array.isArray(summary.bullets) &&
            summary.bullets.length > 0
          ) {
            setCatchUpSummary(summary);
          }
        };

        client.onSessionExpiredOrSlept = (reason) => {
          setSleepDisconnectReason(reason);
          setWebrtcStatus('ended');
        };

        client.onParticipantsQueryResult = (res) => {
          if (res && Array.isArray(res.participants)) {
            const mapped: Participant[] = res.participants.map((p: any) => ({
              id: p.participantId || p.id,
              userId: p.userId,
              name: p.name || 'Guest',
              role: (p.role as any) || 'attendee',
              isMuted: p.isMuted ?? true,
              isCameraOn: p.isCameraOn ?? false,
              isScreenSharing: false,
              isHandRaised: false,
              isSpeaking: false,
              networkQuality: 'good',
              joinedAt: new Date().toISOString(),
              isMobile: p.isMobile,
            }));
            setQueriedParticipants(mapped);
            setQueriedParticipantsTotal(res.filteredCount ?? mapped.length);
          }
        };
        const __oldNetworkQuality = (userId: any, quality: any) => {
          setParticipants(prev => prev.map(p => p.id === userId ? { ...p, networkQuality: quality } : p));
        };

        client.onRecordingStarted = () => {
          setIsRecording(true);
          setRecordingStatus('recording');
          if (prefsRef.current.notifications.enableAllToasts && prefsRef.current.notifications.showSystemToasts) {
            toast.info("This meeting is now being recorded.", { icon: "🔴" });
          }
        };

        client.onRecordingStopped = () => {
          setIsRecording(false);
          setRecordingStatus('idle');
          toast.info("Recording has stopped.", { id: 'recording_status' });
        };

        client.onGroupPhotoCountdown = (msg) => {
          if (groupPhotoCountdownTimerRef.current) {
            clearInterval(groupPhotoCountdownTimerRef.current);
          }
          setGroupPhotoFrames({});
          setGroupPhotoSession({
            sessionId: msg.sessionId,
            countdownSec: msg.countdownSec,
            secondsLeft: msg.countdownSec,
            templateId: msg.templateId || 'auditorium',
            posePrompt: msg.posePrompt || 'smile',
            initiatedBy: msg.initiatedBy,
            initiatedByName: msg.initiatedByName,
            shutterFlash: false,
          });
        };

        client.onGroupPhotoFrame = (msg) => {
          setGroupPhotoFrames((prev) => ({
            ...prev,
            [msg.participantId]: {
              participantId: msg.participantId,
              userId: msg.userId,
              name: msg.name,
              role: msg.role,
              frameDataUrl: msg.frameDataUrl,
              hasCamera: msg.hasCamera,
            },
          }));
        };

        client.onGroupPhotoResult = (msg) => {
          setSharedGroupPhoto({
            sessionId: msg.sessionId,
            photoDataUrl: msg.photoDataUrl,
            templateId: msg.templateId,
            title: msg.title,
            sharedBy: msg.sharedBy,
            timestamp: msg.timestamp,
          });
          toast.success(`${msg.sharedBy || 'Host'} shared the room group photo! 📸`);
        };
        client.onRecordingStopped = () => {
          setIsRecording(false);
          setRecordingStatus('idle');
          if (prefsRef.current.notifications.enableAllToasts && prefsRef.current.notifications.showSystemToasts) {
            toast.info("Recording has stopped.");
          }
        };

        client.onSyncPanel = (panel: any) => {
          // Only sync the panel view for the recording bot so it matches the host's screen
          if (client?.userRole === 'bot') {
            setActivePanel(panel);
          }
        };

        client.onCaptionReceived = (userId, name, text, isFinal, lang, translations) => {
          const tLang = translationLanguageRef.current;
          const baseLang = tLang ? tLang.toLowerCase().split('-')[0] : 'original';
          const sourceLang = (lang || 'en').toLowerCase().split('-')[0];
          const isTranslating = !!(
            tLang &&
            tLang !== 'original' &&
            tLang !== 'off' &&
            baseLang !== 'original' &&
            baseLang !== sourceLang
          );
          const isSelfSpeaker =
            userId === initialCurrentUser.id ||
            userId === initialCurrentUser.userId ||
            (!!clientParticipantId && userId === clientParticipantId) ||
            (!!client?.participantId && userId === client.participantId);

          // If voice translation is enabled and a remote speaker is talking in a foreign language, start ducking immediately
          if (isVoiceTranslationEnabledRef.current && isTranslating && !isSelfSpeaker && !effectiveIsRecorderMode) {
            holdSpeakerDucked(userId, 4500);
          }

          // 1. Check server-side pre-computed translation or local client cache
          const serverTranslated = isTranslating && translations
            ? (translations[tLang] || translations[baseLang])
            : undefined;
          const cachedClientTranslated = isTranslating
            ? clientTranslationCacheRef.current.get(`${baseLang}:${text.trim()}`)
            : undefined;

          if (serverTranslated && isTranslating) {
            clientTranslationCacheRef.current.set(`${baseLang}:${text.trim()}`, serverTranslated);
          }

          const resolvedTranslation = serverTranslated || cachedClientTranslated;
          let displayText = resolvedTranslation || text;

          const upsertCaption = (captionText: string, preserveTranslatedInterim: boolean) => {
            setCaptions(currCaptions => {
              const now = Date.now();
              const normalizedOriginal = text.trim().toLowerCase();
              const normalizedDisplay = captionText.trim().toLowerCase();
              // Auto-prune stale captions older than 8s so active speakers in multi-user meetings are never blocked
              const newCaptions = currCaptions.filter(c => now - c.timestamp <= 8000);

              // 1. Deduplicate identical consecutive captions from the same speaker within 4s (by originalText or displayed text)
              const duplicateIdx = newCaptions.findIndex(
                c =>
                  (c.userId === userId || c.name === name) &&
                  (((c.originalText || c.text).trim().toLowerCase() === normalizedOriginal) ||
                    c.text.trim().toLowerCase() === normalizedDisplay) &&
                  now - c.timestamp < 4000
              );
              if (duplicateIdx >= 0) {
                const existing = newCaptions[duplicateIdx];
                // Never overwrite an already-translated caption with untranslated text
                const bestText =
                  preserveTranslatedInterim && existing.originalText && existing.text !== existing.originalText
                    ? existing.text
                    : captionText;
                newCaptions[duplicateIdx] = {
                  ...existing,
                  text: bestText,
                  originalText: text,
                  isFinal: existing.isFinal || isFinal,
                  timestamp: now
                };
                return newCaptions;
              }

              // 2. Otherwise update active interim caption for this speaker or append new utterance
              const lastIdx = newCaptions.findIndex(c => c.userId === userId && c.name === name && !c.isFinal);
              if (lastIdx >= 0) {
                if (now - newCaptions[lastIdx].timestamp > 6000) {
                  newCaptions[lastIdx] = { ...newCaptions[lastIdx], isFinal: true };
                  newCaptions.push({ userId, name, text: captionText, originalText: text, isFinal, timestamp: now });
                } else {
                  const existingInterim = newCaptions[lastIdx];
                  const nextText =
                    preserveTranslatedInterim &&
                    !isFinal &&
                    existingInterim.originalText &&
                    existingInterim.text !== existingInterim.originalText
                      ? existingInterim.text
                      : captionText;
                  const updated = { userId, name, text: nextText, originalText: text, isFinal, timestamp: now };
                  // Move active speaker's updated caption to the bottom if newer captions were appended after it
                  if (lastIdx === newCaptions.length - 1) {
                    newCaptions[lastIdx] = updated;
                  } else {
                    newCaptions.splice(lastIdx, 1);
                    newCaptions.push(updated);
                  }
                }
              } else {
                newCaptions.push({ userId, name, text: captionText, originalText: text, isFinal, timestamp: now });
              }
              if (newCaptions.length > 5) return newCaptions.slice(newCaptions.length - 5);
              return newCaptions;
            });
          };

          const needsClientFallback = isTranslating && !resolvedTranslation;
          upsertCaption(displayText, needsClientFallback);

          // 2. Trigger Voice Interpretation TTS when final translated caption is ready
          if (isFinal && isTranslating && resolvedTranslation && !isSelfSpeaker && isVoiceTranslationEnabledRef.current) {
            enqueueVoiceTranslation(userId, name, resolvedTranslation, baseLang);
          }

          // 3. Fast client-side fallback if server payload did not include the target translation
          if (needsClientFallback) {
            const nowMs = Date.now();
            const lastInterimTs = lastClientInterimTransAtRef.current.get(userId) || 0;
            if (isFinal || nowMs - lastInterimTs >= 300) {
              if (!isFinal) lastClientInterimTransAtRef.current.set(userId, nowMs);
              translateCaptionClientSide(text, tLang, sourceLang).then(fallbackTranslated => {
                if (fallbackTranslated && translationLanguageRef.current === tLang) {
                  upsertCaption(fallbackTranslated, false);
                  if (isFinal && !isSelfSpeaker && isVoiceTranslationEnabledRef.current) {
                    enqueueVoiceTranslation(userId, name, fallbackTranslated, baseLang);
                  }
                }
              });
            }
          }
        };

        client.onChatCleared = () => {
          setChatMessages([]);
          toast.info("The chat has been cleared by a host.");
        };

        client.onChatHistory = (messages) => {
          setChatMessages(messages.map((m: any) => ({
            id: m.id,
            senderId: m.userId,
            senderName: m.senderName || `Participant ${m.userId.substring(5, 9)}`,
            senderRole: "attendee",
            content: m.content,
            timestamp: m.createdAt,
            isPrivate: m.isPrivate,
            targetUserId: m.targetUserId,
            fileUrl: m.fileUrl
          })));
        };

        client.onPollHistory = (historyPolls) => {
          if (!Array.isArray(historyPolls)) return;
          const currentUid = webrtcClient.current?.userId || currentUser.userId || initialCurrentUser.userId || initialCurrentUser.id;
          const currentPid = clientParticipantId || webrtcClient.current?.participantId || currentUser.id || initialCurrentUser.id;

          const activePolls = historyPolls.filter((p: any) => p && p.isActive !== false);
          const pollsWithDetails = activePolls.map((poll: any) => {
            let totalVotes = 0;
            let myVote = undefined;
            if (Array.isArray(poll.options)) {
              for (const opt of poll.options) {
                totalVotes += opt.votes || 0;
                if (Array.isArray(opt.votedBy) && opt.votedBy.some((v: any) => {
                  const voteId = typeof v === 'string' ? v : (v.userId || v.participantId || v.id);
                  return voteId === currentUid || voteId === currentPid;
                })) {
                  myVote = opt.id;
                }
              }
            }
            return {
              ...poll,
              isActive: true,
              totalVotes,
              myVote
            };
          });
          setPolls(pollsWithDetails);
        };

        client.onNoteHistory = (content) => {
          setSharedNoteContent(content);
        };

        client.onQAHistory = (messages) => {
          setQaMessages(messages);
        };

        client.onQAUpdated = (msg) => {
          setQaMessages(prev => {
            if (msg.action === 'ask') {
              return [msg.message, ...prev];
            } else if (msg.action === 'upvote' || msg.action === 'answer') {
              return prev.map(q => q.id === msg.message.id ? msg.message : q).sort((a, b) => b.upvotes - a.upvotes);
            } else if (msg.action === 'delete') {
              return prev.filter(q => q.id !== msg.questionId);
            }
            return prev;
          });
        };

        client.onNoteUpdate = (msg) => {
          if (msg.userId !== webrtcClient.current?.userId) {
            setSharedNoteContent(msg.content);
          }
        };

        client.onChatMessage = (msg) => {
          const isSelf = msg.userId === webrtcClient.current?.userId || 
                         msg.participantId === (clientParticipantId || initialCurrentUser.id) ||
                         msg.userId === currentUser.userId;
          if (!isSelf && webrtcStatusRef.current === 'connected') {
            const now = Date.now();
            if (prefsRef.current.notifications.enableAllToasts && prefsRef.current.notifications.showChatToasts) {
              if (activePanelRef.current !== "chat") {
                if (now - lastChatToastTime > 2000) {
                  lastChatToastTime = now;
                  const preview = msg.message.length > 80 ? msg.message.substring(0, 80) + "..." : msg.message;
                  toast(`New message from ${msg.name || 'Someone'}`, {
                    description: preview,
                    action: {
                      label: "View",
                      onClick: () => setActivePanel("chat")
                    }
                  });
                  console.log('meeting_notification_shown', 'chat');
                } else {
                  console.log('meeting_notification_suppressed', 'chat_toast_throttled');
                }
              }
            }

            if (prefsRef.current.notifications.playChatSound) {
              if (now - lastChatSoundTime > 3000) {
                lastChatSoundTime = now;
                // Double soft beep for chat
                playNotificationSound(800, 0.1, 0.1);
                setTimeout(() => playNotificationSound(1200, 0.15, 0.1), 150);
                console.log('meeting_notification_sound_played', 'chat');
              } else {
                console.log('meeting_notification_suppressed', 'chat_sound_throttled');
              }
            }

            if (activePanelRef.current !== "chat") {
              setHasUnreadChat(true);
            }
          }

          setChatMessages((prev) => {
            // PRESENCE-002: Split-brain state recovery
            setParticipants((currentParticipants) => {
              const matchId = msg.senderParticipantId || msg.participantId || msg.userId;
              if (matchId && !currentParticipants.some(p => p.id === matchId || p.userId === msg.userId)) {
                client?.emitTelemetry('chat_alive_media_dead');
                setTimeout(() => {
                  if (hasLeftMeetingRef.current) return;
                  setParticipants(curr => curr.map(p => p.id === matchId ? { ...p, isConnecting: false } : p));
                }, 4000);
                return [
                  ...currentParticipants,
                  {
                    id: matchId,
                    userId: msg.userId,
                    name: msg.name || `Participant ${msg.userId.substring(5, 9)}`,
                    role: "attendee",
                    isMuted: true,
                    isCameraOn: false,
                    isScreenSharing: false,
                    isHandRaised: false,
                    isSpeaking: false,
                    networkQuality: 'good',
                    joinedAt: new Date().toISOString(),
                    isConnecting: true,
                    isMobile: false
                  }
                ];
              }
              return currentParticipants;
            });

            if (msg.serverEventId && prev.some(m => m.serverEventId === msg.serverEventId)) {
              return prev.map(m => m.serverEventId === msg.serverEventId ? { ...m, lifecycleState: 'broadcasted' } : m);
            }
            if (msg.clientEventId && prev.some(m => m.clientEventId === msg.clientEventId)) {
               return prev.map(m => m.clientEventId === msg.clientEventId ? { ...m, serverEventId: msg.serverEventId, lifecycleState: 'broadcasted' } : m);
            }
            if (msg.id && prev.some(m => m.id === msg.id)) return prev;

            return [
              ...prev,
              {
                id: msg.serverEventId || msg.id || `m-${Date.now()}-${Math.random()}`,
                clientEventId: msg.clientEventId,
                serverEventId: msg.serverEventId,
                lifecycleState: 'observed',
                senderId: msg.userId,
                senderName: msg.userId === webrtcClient.current?.userId
                  ? webrtcClient.current?.userName || 'Guest'
                  : msg.name || `Participant ${msg.userId.substring(5, 9)}`,
                senderRole: "attendee",
                content: msg.message,
                timestamp: msg.timestamp,
                isPrivate: msg.isPrivate,
                targetUserId: msg.targetUserId,
                fileUrl: msg.fileUrl,
              },
            ];
          });
        };

        client.onActionAck = (ack) => {
          if (ack.actionType === 'chat') {
            setChatMessages(prev => prev.map(m => 
              m.clientEventId === ack.clientEventId 
                ? { ...m, serverEventId: ack.serverEventId, lifecycleState: ack.status === 'accepted' ? 'acknowledged' : 'failed' } 
                : m
            ));
          }
        };

        client.onReaction = (msg) => {
          const reaction: Reaction = {
            id: `r-${Date.now()}-${Math.random()}`,
            emoji: msg.reaction,
            senderId: msg.userId,
            senderName: msg.name || `Participant`,
            timestamp: Date.now(),
          };
          setReactions((prev) => [...prev, reaction]);
          setTimeout(() => setReactions((prev) => prev.filter((r) => r.id !== reaction.id)), REACTION_DURATION);
        };

        client.onPollCreate = (msg) => {
          setPolls((prev) => {
            if (prev.some(p => p.id === msg.pollId)) return prev;
            return [
              ...prev,
              {
                id: msg.pollId,
                question: msg.question,
                options: msg.options,
                createdBy: msg.userId,
                isActive: true,
                totalVotes: 0,
              },
            ];
          });
          
          // Automatically open the polls panel for everyone when a new poll is created
          setActivePanel("polls");
          setIsMobilePanelOpen(true);
        };

        client.onPollVote = (msg) => {
          // Ignore our own vote broadcast since we already updated it optimistically
          if (msg.userId === webrtcClient.current?.userId) return;

          setPolls((prev) =>
            prev.map((p) => {
              if (p.id !== msg.pollId) return p;
              return {
                ...p,
                totalVotes: p.totalVotes + 1,
                options: p.options.map((o) =>
                  o.id === msg.optionId ? { ...o, votes: o.votes + 1, votedBy: [...(o.votedBy || []), { userId: msg.userId, name: msg.name }] } : o
                ),
              };
            })
          );
        };

        client.onPollEnded = (msg) => {
          setPolls((prev) =>
            prev.map((p) => (p.id === msg.pollId ? { ...p, isActive: false } : p))
          );
        };

        client.onSessionStatus = (msg) => {
          if (msg.participantId) {
            setClientParticipantId(msg.participantId);
            setInitialCurrentUser(prev => ({
              ...prev,
              id: msg.participantId || prev.id,
              userId: msg.userId || prev.userId,
              name: msg.name || prev.name,
              role: (msg.role as any) || prev.role
            }));
            setParticipants(prev => prev.map(p => {
              if (
                p.id === clientParticipantId ||
                p.id === initialCurrentUser.id ||
                p.id === 'pending' ||
                p.id === 'ssr-placeholder' ||
                (p.userId && (p.userId === msg.userId || p.userId === initialCurrentUser.userId))
              ) {
                return {
                  ...p,
                  id: msg.participantId,
                  userId: msg.userId || p.userId,
                  name: msg.name || p.name,
                  role: (msg.role as any) || p.role
                };
              }
              return p;
            }));
          }
        };

        const isLocalIdentifier = (id?: string) => {
          if (!id) return false;
          return (
            id === webrtcClient.current?.userId ||
            id === webrtcClient.current?.participantId ||
            id === clientParticipantId ||
            id === initialCurrentUser.id ||
            id === initialCurrentUser.userId ||
            id === currentUser.id ||
            id === currentUser.userId
          );
        };

        const resolveUserId = (id: string) => {
          if (isLocalIdentifier(id)) {
            return clientParticipantId || webrtcClient.current?.participantId || initialCurrentUser.id;
          }
          return id;
        };

        client.onAudioStatusChanged = (status) => {
          setParticipants((prev) => prev.map(p =>
            (isLocalIdentifier(p.id) || (p.userId && isLocalIdentifier(p.userId)))
              ? { ...p, audioConnectionStatus: status as any }
              : p
          ));
        };

        client.onRemoteAudioConnectionStatus = (msg) => {
          const isLocal = isLocalIdentifier(msg.participantId) || isLocalIdentifier(msg.userId);
          const targetId = resolveUserId(msg.participantId || msg.userId);
          setParticipants((prev) => prev.map(p => {
            if (isLocal) {
              return (isLocalIdentifier(p.id) || (p.userId && isLocalIdentifier(p.userId)))
                ? { ...p, audioConnectionStatus: msg.audioConnectionStatus }
                : p;
            }
            return (p.id === targetId || p.id === msg.participantId || (msg.userId && p.userId === msg.userId))
              ? { ...p, audioConnectionStatus: msg.audioConnectionStatus }
              : p;
          }));
        };

        client.onMuteState = (msg) => {
          const isLocal = isLocalIdentifier(msg.userId) || isLocalIdentifier(msg.participantId);
          const targetId = resolveUserId(msg.participantId || msg.userId);
          const syncAudioStatus = (prevStatus: Participant['audioConnectionStatus']) => {
            if (msg.isMuted && prevStatus === 'connected') return 'muted';
            if (!msg.isMuted && prevStatus === 'muted') return 'connected';
            return prevStatus;
          };
          // World-class standard (Zoom / Google Meet / Teams): never fire a toast or audio beep
          // when remote participants mute/unmute; update their tile & roster mic indicator silently.
          setParticipants((prev) => {
            return prev.map(p => {
              if (isLocal) {
                return (isLocalIdentifier(p.id) || (p.userId && isLocalIdentifier(p.userId)))
                  ? { ...p, isMuted: msg.isMuted, audioConnectionStatus: syncAudioStatus(p.audioConnectionStatus) }
                  : p;
              }
              return (p.id === targetId || p.id === msg.participantId || (msg.userId && p.userId === msg.userId))
                ? { ...p, isMuted: msg.isMuted, audioConnectionStatus: syncAudioStatus(p.audioConnectionStatus) }
                : p;
            });
          });
        };

        client.onECinemaAction = (msg) => {
          setEcinemaAction({ action: msg.action, time: msg.time });
        };

        const cameraStateVersions = new Map<string, { gen: number; rev: number }>();
        const isStaleCameraRevision = (key: string, gen?: number, rev?: number): boolean => {
          if (typeof gen !== 'number' && typeof rev !== 'number') return false;
          const prevVer = cameraStateVersions.get(key);
          const nextGen = typeof gen === 'number' ? gen : (prevVer?.gen ?? 0);
          const nextRev = typeof rev === 'number' ? rev : 0;
          if (!prevVer) {
            cameraStateVersions.set(key, { gen: nextGen, rev: nextRev });
            return false;
          }
          if (nextGen < prevVer.gen) return true;
          if (nextGen === prevVer.gen && nextRev < prevVer.rev) return true;
          cameraStateVersions.set(key, { gen: nextGen, rev: nextRev });
          return false;
        };

        client.onCameraState = (msg) => {
          const isLocal = isLocalIdentifier(msg.userId) || isLocalIdentifier(msg.participantId);
          const targetId = resolveUserId(msg.participantId || msg.userId);
          const revKey = msg.participantId || targetId || msg.userId;
          if (revKey && isStaleCameraRevision(revKey, (msg as any).sessionGeneration, (msg as any).cameraStateRev)) {
            return;
          }
          setParticipants((prev) => prev.map(p => {
            if (isLocal) {
              return (isLocalIdentifier(p.id) || (p.userId && isLocalIdentifier(p.userId)))
                ? { ...p, isCameraOn: msg.isCameraOn, audioOnlyMode: msg.audioOnlyMode, videoSuspendedReason: msg.videoSuspendedReason }
                : p;
            }
            return (p.id === targetId || p.id === msg.participantId || (msg.userId && p.userId === msg.userId))
              ? { ...p, isCameraOn: msg.isCameraOn, audioOnlyMode: msg.audioOnlyMode, videoSuspendedReason: msg.videoSuspendedReason }
              : p;
          }));
        };

        client.onHandRaise = (msg) => {
          const isLocal = isLocalIdentifier(msg.userId) || isLocalIdentifier(msg.participantId);
          const targetId = resolveUserId(msg.participantId || msg.userId);
          const nextRaised = !!msg.isHandRaised;
          if (isLocal) {
            setIsHandRaised(nextRaised);
          }
          
          setParticipants((prev) => {
            const updated = prev.map(p => {
              const nextHandRaisedAt = nextRaised
                ? (typeof msg.handRaisedAt === 'number' ? msg.handRaisedAt : (p.handRaisedAt ?? Date.now()))
                : null;
              if (isLocal) {
                return (isLocalIdentifier(p.id) || (p.userId && isLocalIdentifier(p.userId)))
                  ? { ...p, isHandRaised: nextRaised, handRaisedAt: nextHandRaisedAt }
                  : p;
              }
              return (p.id === targetId || p.id === msg.participantId || (msg.userId && p.userId === msg.userId))
                ? { ...p, isHandRaised: nextRaised, handRaisedAt: nextHandRaisedAt }
                : p;
            });
            
            if (msg.isHandRaised && !isLocal && webrtcStatusRef.current === 'connected') {
              const now = Date.now();
              const isLargeRoom = updated.length > 25;
              const isLocalHostOrMod = currentUser.role === 'host' || currentUser.role === 'co-host' || webrtcClient.current?.userRole === 'host' || webrtcClient.current?.userRole === 'co-host';
              // Throttle hand-raise sound (max once per 10s, and in large rooms only chime for hosts/co-hosts)
              if ((!isLargeRoom || isLocalHostOrMod) && (now - lastHandRaiseSoundAtRef.current > 10000)) {
                lastHandRaiseSoundAtRef.current = now;
                playNotificationSound(880, 0.3, 0.1);
              }
              
              if (prefsRef.current.notifications.enableAllToasts && prefsRef.current.notifications.showSystemToasts) {
                const user = updated.find(p => p.id === targetId || p.id === msg.participantId || p.userId === msg.userId);
                if (user) {
                  const raisedCount = updated.filter(p => p.isHandRaised).length;
                  const bannerText = raisedCount > 1
                    ? `${user.name} and ${raisedCount - 1} other${raisedCount - 1 > 1 ? 's' : ''} raised their hand`
                    : `${user.name} raised their hand`;
                  setTimeout(() => toast.info(bannerText, { id: 'hand-raise-banner', duration: 4000 }), 0);
                }
              }
            }
            
            return updated;
          });
        };

        client.onScreenShareStarted = (userId, producerId) => {
          const targetId = resolveUserId(userId);
          setParticipants((prev) => prev.map(p =>
            (p.id === targetId || p.userId === userId) ? { ...p, isScreenSharing: true } : p
          ));
          if (prefsRef.current.notifications.enableAllToasts && prefsRef.current.notifications.showSystemToasts) {
            toast.info(`${participants.find(p => p.id === targetId || p.userId === userId)?.name || 'A participant'} started screen sharing`);
          }
        };

        client.onScreenShareStopped = (userId, producerId, participantId) => {
          const targetId = resolveUserId(userId);
          const isSelf = targetId === (clientParticipantId || initialCurrentUser.id) ||
                         (participantId && participantId === (clientParticipantId || initialCurrentUser.id)) ||
                         userId === currentUser.id ||
                         userId === currentUser.userId ||
                         targetId === currentUser.userId;

          if (isSelf) {
            setIsScreenSharing(false);
            client?.disableScreenShare({ serverAlreadyClosed: true });
            if (prefsRef.current.notifications.enableAllToasts && prefsRef.current.notifications.showSystemToasts) {
              toast.info("Your screen sharing has ended");
            }
          } else {
            if (prefsRef.current.notifications.enableAllToasts && prefsRef.current.notifications.showSystemToasts) {
              toast.info(`Screen sharing ended`);
            }
          }

          setParticipants((prev) => prev.map(p =>
            (p.id === targetId || p.userId === userId || (participantId && p.id === participantId) || (isSelf && (p.id === currentUser.id || p.id === clientParticipantId)))
              ? { ...p, isScreenSharing: false, screenTrack: null }
              : p
          ));
        };

        client.onActiveSpeaker = (userIds, participantIds) => {
          setParticipants((prev) => prev.map(p => {
            if (p.id === (clientParticipantId || initialCurrentUser.id)) {
              return { ...p, isSpeaking: localIsSpeakingRef.current || userIds.includes(p.userId) || (participantIds && participantIds.includes(p.id)) || userIds.includes(webrtcClient.current?.userId || '') };
            }
            return { ...p, isSpeaking: (participantIds && participantIds.includes(p.id)) || userIds.includes(p.userId) };
          }));
        };

        client.onMeetingStartedAt = (timestamp: number) => {
          setMeetingStartedAt(timestamp);
        };

        client.onWaitingRoomRequest = (msg) => {
          if (notifiedWaitingUsersRef.current.has(msg.userId)) {
            return;
          }
          notifiedWaitingUsersRef.current.add(msg.userId);

          // Play Doorbell Sound (Ding-Dong)
          try {
            const enableAll = prefsRef.current.notifications.enableAllSounds;
            
            if (enableAll && client?.userRole !== 'bot' && client?.userRole !== 'recorder' && !(window as any).disableAudioNotifications) {
              const audioCtx = getSharedAudioContext();
              if (audioCtx) {
                if (audioCtx.state === 'suspended') {
                  audioCtx.resume().catch(() => {});
                }
                const oscillator = audioCtx.createOscillator();
                const gainNode = audioCtx.createGain();
                oscillator.connect(gainNode);
                gainNode.connect(audioCtx.destination);
                oscillator.type = 'sine';
                // Ding
                oscillator.frequency.setValueAtTime(600, audioCtx.currentTime);
                // Dong
                oscillator.frequency.setValueAtTime(450, audioCtx.currentTime + 0.3);
                gainNode.gain.setValueAtTime(0.2, audioCtx.currentTime); // Volume
                // Fade out smoothly to avoid popping
                gainNode.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.6);
                oscillator.start(audioCtx.currentTime);
                oscillator.stop(audioCtx.currentTime + 0.8);
              }
            }
          } catch(e) {
            console.warn("Failed to play doorbell sound", e);
          }

          const toastBg = activeTheme === 'midnight' ? '#1F1F23' :
                          activeTheme === 'slate' ? '#1E293B' :
                          activeTheme === 'soft' ? '#FAFAF7' : '#FFFFFF';
          const toastColor = activeTheme === 'midnight' ? '#FAFAFA' :
                             activeTheme === 'slate' ? '#F1F5F9' :
                             activeTheme === 'soft' ? '#1C1C1A' : '#1A2B1F';
          const toastBorder = activeTheme === 'midnight' ? 'rgba(255,255,255,0.08)' :
                              activeTheme === 'slate' ? 'rgba(255,255,255,0.07)' :
                              activeTheme === 'soft' ? '#C8C7C1' : 'rgba(0,0,0,0.10)';
          const controlBg = activeTheme === 'midnight' ? 'rgba(255,255,255,0.07)' :
                            activeTheme === 'slate' ? 'rgba(255,255,255,0.06)' :
                            activeTheme === 'soft' ? 'rgba(0,0,0,0.06)' : 'rgba(0,0,0,0.07)';

          const waitingToastId = toast.custom((t) => (
            <div 
              className="p-4 rounded-xl shadow-2xl border w-full flex flex-col gap-3 backdrop-blur-2xl" 
              style={{ 
                backgroundColor: toastBg, 
                color: toastColor, 
                borderColor: toastBorder,
                pointerEvents: 'auto' 
              }}
            >
              <div className="font-medium text-sm text-balance leading-tight">{msg.name} is waiting to join</div>
              <div className="flex gap-2 justify-end">
                <button 
                  onClick={() => { 
                    webrtcClient.current?.sendAdmitUser(msg.userId); 
                    setWaitingUsers(prev => prev.filter(u => u.userId !== msg.userId));
                    dismissWaitingToast(msg.userId);
                    toast.dismiss(t);
                  }}
                  className="px-4 py-2 text-xs font-medium rounded-md transition-colors border"
                  style={{ 
                    backgroundColor: controlBg, 
                    color: toastColor,
                    borderColor: toastBorder
                  }}
                >
                  Admit
                </button>
                <button 
                  onClick={() => {
                    webrtcClient.current?.sendAdmitAll();
                    setWaitingUsers([]);
                    dismissAllWaitingToasts();
                    toast.dismiss(t);
                  }}
                  className="px-4 py-2 text-xs font-medium rounded-md transition-colors bg-brand-green hover:bg-brand-green/90 text-white"
                >
                  Admit All
                </button>
              </div>
            </div>
          ), { duration: 10000 });
          waitingToastIdsRef.current.set(msg.userId, waitingToastId);

          setWaitingUsers(prev => {
            if (prev.find(u => u.userId === msg.userId)) return prev;
            return [...prev, { userId: msg.userId, name: msg.name }];
          });
        };

        client.onWaitingRoomDenied = (msg) => {
          setWaitingUsers(prev => prev.filter(u => u.userId !== msg.userId));
          dismissWaitingToast(msg.userId);
        };

        client.onWaitingRoomDeniedAll = () => {
          setWaitingUsers([]);
          dismissAllWaitingToasts();
        };

        client.onWaitingRoomAdmittedAll = () => {
          setWaitingUsers([]);
          dismissAllWaitingToasts();
        };

        client.onPinnedParticipantsUpdated = (msg) => {
          const nextList = Array.isArray(msg?.pinnedParticipants) ? msg.pinnedParticipants : [];
          setPinnedParticipants(nextList);
          if (msg?.action === 'pin') {
            const pinnedSelf = isLocalIdentifier(msg.targetUserId) || isLocalIdentifier(msg.targetParticipantId);
            if (pinnedSelf) {
              toast.info(`${msg.actorName || 'The host'} pinned you for everyone`, { id: 'global-pin-self', duration: 4000 });
            }
          }
        };

        client.onCameraBackgroundStateChange = (state, newTrack) => {
          if (state === 'paused') {
            setParticipants(prev => prev.map(p =>
              isLocalIdentifier(p.id) || isLocalIdentifier(p.userId)
                ? { ...p, isCameraOn: false }
                : p
            ));
          } else if (state === 'recovered') {
            if (newTrack) {
              localCameraTrackRef.current = newTrack;
            }
            setIsCameraOn(true);
            setParticipants(prev => prev.map(p =>
              isLocalIdentifier(p.id) || isLocalIdentifier(p.userId)
                ? { ...p, isCameraOn: true, ...(newTrack ? { videoTrack: newTrack } : {}) }
                : p
            ));
          } else if (state === 'failed') {
            localCameraTrackRef.current = null;
            setIsCameraOn(false);
            setParticipants(prev => prev.map(p =>
              isLocalIdentifier(p.id) || isLocalIdentifier(p.userId)
                ? { ...p, isCameraOn: false, videoTrack: undefined }
                : p
            ));
          }
        };

        client.onConnectionStateChange = (state) => {
          if (webrtcClient.current === client) {
            const effectiveState = ((state === 'reconnecting' || state === 'connecting') && client?.sessionStatus === 'waiting') ? 'waiting' : state;
            setWebrtcStatus(effectiveState);
            if (['failed', 'kicked', 'denied'].includes(state)) {
              if (state === 'failed') {
                hasInitializedMediaRef.current = false;
              }
              client?.disconnect();
            }
            if (state === 'reconnecting') {
              console.log("[MeetingContext] Signaling reconnecting... preserving active meeting UI and media.");
            } else if (state === 'connected') {
              // Update local user's name and role based on server truth, preserving existing name if server userName is not ready
              setParticipants(prev => prev.map(p => 
                p.id === (clientParticipantId || initialCurrentUser.id) 
                  ? { 
                      ...p, 
                      name: webrtcClient.current?.userName?.trim() ? webrtcClient.current.userName.trim() : (p.name?.trim() ? p.name : (initialCurrentUser.name || 'Guest')), 
                      role: (webrtcClient.current?.userRole || p.role || 'attendee') as any 
                    } 
                  : p
              ));
              if (webrtcClient.current?.meetingStartedAt) {
                setMeetingStartedAt(webrtcClient.current.meetingStartedAt);
              }
              if (webrtcClient.current?.roomName || webrtcClient.current?.maxParticipants || webrtcClient.current?.isWaitingRoomEnabled !== undefined) {
                setMeetingInfo(prev => ({ 
                  ...prev, 
                  ...(webrtcClient.current?.roomName && { roomName: webrtcClient.current.roomName }),
                  ...(webrtcClient.current?.maxParticipants && { maxParticipants: webrtcClient.current.maxParticipants }),
                  ...(webrtcClient.current?.isWaitingRoomEnabled !== undefined && { isWaitingRoomEnabled: webrtcClient.current.isWaitingRoomEnabled }),
                }));
                if (webrtcClient.current?.isWaitingRoomEnabled !== undefined) {
                  setRoomSettings(prev => ({
                    ...prev,
                    bypassWaitingRoom: !webrtcClient.current!.isWaitingRoomEnabled
                  }));
                }
              }
            } else if (state === 'waiting') {
              setIsMuted(true);
              setIsCameraOn(false);
              if (webrtcClient.current?.roomName || webrtcClient.current?.maxParticipants || webrtcClient.current?.isWaitingRoomEnabled !== undefined) {
                setMeetingInfo(prev => ({ 
                  ...prev, 
                  ...(webrtcClient.current?.roomName && { roomName: webrtcClient.current.roomName }),
                  ...(webrtcClient.current?.maxParticipants && { maxParticipants: webrtcClient.current.maxParticipants }),
                  ...(webrtcClient.current?.isWaitingRoomEnabled !== undefined && { isWaitingRoomEnabled: webrtcClient.current.isWaitingRoomEnabled }),
                }));
                if (webrtcClient.current?.isWaitingRoomEnabled !== undefined) {
                  setRoomSettings(prev => ({
                    ...prev,
                    bypassWaitingRoom: !webrtcClient.current!.isWaitingRoomEnabled
                  }));
                }
              }
            } else if (state === 'kicked') {
              toast.error("You have been removed from the meeting by the host.");
            } else if (state === 'denied') {
              toast.error("Your request to join was denied by the host.");
            } else if (state === 'ended') {
              toast.info("The host has ended this meeting for everyone.");
            }
          }
        };

        client.onForceMute = (reason) => {
          if (currentUser.role === 'host' || currentUser.role === 'co-host') return;
          isMutedRef.current = true;
          setIsMuted(true);
          webrtcClient.current?.setDesiredMicMuted(true, 'HOST_MUTE');
          webrtcClient.current?.pauseMic();
          webrtcClient.current?.sendMuteState(true);
          setParticipants((prev) =>
            prev.map((p) =>
              p.id === (clientParticipantId || initialCurrentUser.id) ? { ...p, isMuted: true } : p
            )
          );
          if (reason === 'host_action') {
            toast.error("The host has muted your microphone.");
          } else {
            toast.error("You have been muted by the host.");
          }
        };

        client.onForceVideoOff = (reason) => {
          if (currentUser.role === 'host' || currentUser.role === 'co-host') return;
          setIsCameraOn(false);
          webrtcClient.current?.disableCamera();
          webrtcClient.current?.sendCameraState(false);
          if (reason === 'host_action') {
            toast.error("The host has turned off your camera.");
          }
        };

        client.onInitialPermissions = (perms) => {
          setScreenSharePolicyMode(perms.screenSharePolicyMode);
          const myParticipantId = clientParticipantId || initialCurrentUser.id || webrtcClient.current?.participantId;
          const myUserId = currentUser.userId || initialCurrentUser.userId || webrtcClient.current?.userId;
          setParticipantScreenSharePermissions(prev => {
            const next = { ...prev };
            if (perms.allParticipantPermissions) {
              Object.assign(next, perms.allParticipantPermissions);
            }
            if (myParticipantId) {
              next[myParticipantId] = perms.localScreenSharePermission;
              next[getParticipantIdentityKey(myParticipantId)] = perms.localScreenSharePermission;
            }
            if (myUserId) {
              next[myUserId] = perms.localScreenSharePermission;
              next[getParticipantIdentityKey(myUserId)] = perms.localScreenSharePermission;
            }
            return next;
          });
        };

        client.onScreenSharePolicyChanged = (mode, version) => {
          setScreenSharePolicyMode(mode);
        };

        client.onParticipantScreenSharePermissionChanged = (userId, permission, version, targetParticipantId) => {
          setParticipantScreenSharePermissions(prev => {
            const next = { ...prev };
            if (userId) {
              next[userId] = permission;
              next[getParticipantIdentityKey(userId)] = permission;
            }
            if (targetParticipantId) {
              next[targetParticipantId] = permission;
              next[getParticipantIdentityKey(targetParticipantId)] = permission;
            }
            const matchedParticipant = participantsRef.current?.find(p => 
              p.id === targetParticipantId || p.userId === userId || p.id === userId || p.userId === targetParticipantId
            );
            if (matchedParticipant) {
              if (matchedParticipant.id) {
                next[matchedParticipant.id] = permission;
                next[getParticipantIdentityKey(matchedParticipant.id)] = permission;
              }
              if (matchedParticipant.userId) {
                next[matchedParticipant.userId] = permission;
                next[getParticipantIdentityKey(matchedParticipant.userId)] = permission;
              }
            }
            return next;
          });
        };

        client.onScreenShareStoppedByHost = (userId, producerId) => {
          if (userId === (clientParticipantId || initialCurrentUser.id) || userId === client?.userId) {
            toast.error("Your screen sharing was stopped by the host.");
            setIsScreenSharing(false);
            client?.disableScreenShare({ serverAlreadyClosed: true });
            setParticipants(prev => prev.map(p =>
              p.id === (clientParticipantId || initialCurrentUser.id) ? { ...p, isScreenSharing: false, screenTrack: null } : p
            ));
          }
        };

        client.onScreenShareStopped = (userId, producerId, participantId) => {
          const isSelf = (participantId && (participantId === (clientParticipantId || initialCurrentUser.id) || participantId === client?.participantId)) ||
                         (userId && (userId === client?.userId || userId === initialCurrentUser.userId || userId === currentUser.userId));
          if (isSelf) {
            setIsScreenSharing(false);
            client?.disableScreenShare({ serverAlreadyClosed: true });
          }
          setParticipants(prev => prev.map(p => {
            const matches = (participantId && (p.id === participantId || p.userId === participantId)) ||
                            (userId && (p.id === userId || p.userId === userId)) ||
                            (producerId && (p.screenProducerId === producerId || p.screenAudioProducerId === producerId));
            if (matches) {
              return {
                ...p,
                isScreenSharing: false,
                screenTrack: undefined,
                screenAudioTrack: undefined,
                screenProducerId: undefined,
                screenConsumerId: undefined,
                screenTrackId: undefined,
                screenAudioProducerId: undefined,
                screenAudioConsumerId: undefined,
                screenAudioTrackId: undefined,
                screenStats: undefined
              };
            }
            return p;
          }));
        };

        client.onConsumerClosed = (producerId, appData) => {
          const targetConsumerId = appData?.consumerId;
          setParticipants(prev => prev.map(p => {
            // Audio producer/consumer cleanup — require non-empty ID matches (A04/R4)
            const matchesAudio = Boolean(
              (producerId && p.audioProducerId === producerId) ||
              (targetConsumerId && p.audioConsumerId === targetConsumerId)
            );
            if (matchesAudio) {
              return {
                ...p,
                audioTrack: undefined,
                audioProducerId: undefined,
                audioConsumerId: undefined,
                audioTrackId: undefined,
                isSpeaking: false,
              };
            }
            if (p.screenProducerId === producerId || p.screenAudioProducerId === producerId || (appData as any)?.source === 'screen') {
              if (
                (producerId && (p.screenProducerId === producerId || p.screenAudioProducerId === producerId)) ||
                (appData?.participantId && p.id === appData.participantId) ||
                (appData?.userId && p.userId === appData.userId)
              ) {
                return {
                  ...p,
                  isScreenSharing: false,
                  screenTrack: undefined,
                  screenAudioTrack: undefined,
                  screenProducerId: undefined,
                  screenConsumerId: undefined,
                  screenTrackId: undefined,
                  screenAudioProducerId: undefined,
                  screenAudioConsumerId: undefined,
                  screenAudioTrackId: undefined,
                  screenStats: undefined
                };
              }
            }
            if (producerId && p.cameraProducerId === producerId) {
              return {
                ...p,
                isCameraOn: false,
                videoTrack: undefined,
                cameraProducerId: undefined,
                cameraConsumerId: undefined,
                cameraTrackId: undefined,
                cameraStats: undefined
              };
            }
            return p;
          }));
        };

        client.onParticipantPingReceived = (ping) => {
          if (pingDedupeRef.current.has(ping.pingId)) return;
          pingDedupeRef.current.add(ping.pingId);
          setTimeout(() => pingDedupeRef.current.delete(ping.pingId), 15000);

          const now = Date.now();
          const shouldPlaySound = (now - lastPingSoundTimeRef.current) > 2000;
          if (shouldPlaySound) lastPingSoundTimeRef.current = now;

          const stats = {
            visualShown: true,
            audioAttempted: shouldPlaySound,
            audioPlayed: false,
            audioBlocked: false,
            hapticAttempted: false
          };

          const senderName = ping.senderDisplayName || 'The host';
          toast(
            <div className="flex flex-col gap-1">
              <span className="font-semibold">🔔 Attention requested</span>
              <span className="text-sm opacity-90">{senderName} is trying to get your attention.</span>
            </div>, 
            { duration: 5000 }
          );

          if (shouldPlaySound) {
            try {
              const ctx = getSharedAudioContext();
              if (ctx && ctx.state !== 'suspended') {
                playNotificationSound(880, 0.2, 0.15); // Attention beep
                setTimeout(() => playNotificationSound(1100, 0.2, 0.15), 250);
                stats.audioPlayed = true;
              } else {
                stats.audioBlocked = true;
              }
            } catch (e) {
              stats.audioBlocked = true;
            }
          }

          if (typeof navigator !== 'undefined' && navigator.vibrate) {
            stats.hapticAttempted = true;
            try { navigator.vibrate([200, 100, 200]); } catch (e) {}
          }

          client?.pingDeliveryAck(ping.pingId, stats);
        };

        client.onPingStatus = (status) => {
          if (status.status === 'SENT') {
            toast.success("Ping sent");
          } else if (status.status === 'DELIVERED') {
            toast.success("Ping delivered");
          } else if (status.status === 'NOT_REACHABLE') {
            toast.error("Unable to reach participant");
          } else if (status.status === 'RATE_LIMITED') {
            toast.error("You are sending pings too quickly");
          } else if (status.status === 'DENIED') {
            toast.error("Permission denied");
          }
        };

        client.onRoomSettingsUpdated = (newSettings, updatedBy) => {
          setRoomSettings(prev => {
            if (currentUser.role !== 'host' && currentUser.role !== 'co-host') {
              if (!prev.micLocked && newSettings.micLocked) {
                setIsMuted(true);
                setMicExempted(false);
                webrtcClient.current?.pauseMic();
                webrtcClient.current?.sendMuteState(true);
              }
              if (!prev.videoLocked && newSettings.videoLocked) {
                setIsCameraOn(false);
                webrtcClient.current?.disableCamera();
                webrtcClient.current?.sendCameraState(false);
              }
            }
            
            // Sync network detection config to WebRTC
            if (newSettings.networkDetectionEnabled !== undefined && webrtcClient.current) {
               webrtcClient.current.updateNetworkConfig({
                 networkDetectionEnabled: newSettings.networkDetectionEnabled,
                 poorNetworkRttMs: newSettings.poorNetworkRttMs,
                 poorNetworkLossPercent: newSettings.poorNetworkLossPercent,
                 poorNetworkJitterMs: newSettings.poorNetworkJitterMs,
                 networkWindowSize: newSettings.networkWindowSize,
                 networkMonitorIntervalMs: newSettings.networkMonitorIntervalMs,
               });
            }
            
            if (newSettings.bypassWaitingRoom !== undefined) {
              setMeetingInfo(m => ({ ...m, isWaitingRoomEnabled: !newSettings.bypassWaitingRoom }));
            }
            
            return { ...prev, ...newSettings };
          });
          if (updatedBy && updatedBy !== currentUser.name) {
            toast.info(`${updatedBy} updated the room settings.`);
          }
        };

        client.onAskToUnmute = (hostName) => {
          setMicExempted(true);
          toast.custom((t) => (
            <div className="bg-[var(--mt-bg-elevated)] text-[var(--mt-text)] p-4 rounded-xl shadow-lg border border-[var(--mt-border)] w-full flex flex-col gap-3">
              <div className="font-medium text-sm text-balance leading-tight">{hostName} would like you to unmute.</div>
              <div className="flex gap-2 justify-end">
                <button 
                  onClick={() => toast.dismiss(t)}
                  className="px-4 py-2 text-xs font-medium rounded-md transition-colors border border-[var(--mt-border)] text-[var(--mt-text)]"
                >
                  Stay Muted
                </button>
                <button 
                  onClick={() => {
                    toast.dismiss(t);
                    webrtcClient.current?.resumeMic().then(() => {
                      webrtcClient.current?.sendMuteState(false);
                      setIsMuted(false);
                    }).catch(console.error);
                  }}
                  className="px-4 py-2 text-xs font-medium rounded-md transition-colors bg-brand-green hover:bg-brand-green/90 text-white"
                >
                  Unmute Now
                </button>
              </div>
            </div>
          ), { duration: 15000 });
        };

        client.onECinemaUpdate = (link) => {
          setECinemaLink(link);
          if (link) {
            toast.success("eCinema broadcast has started!");
          }
        };

        client.onRecordingStarted = () => {
          setIsRecording(true);
          setRecordingStatus('recording');
          toast.info("Recording has started.", { id: 'recording_status' });
        };

        client.onRecordingStopping = () => {
          setIsRecording(false);
          setRecordingStatus('stopping');
          toast.info("Recording is stopping and finalizing...", { id: 'recording_status' });
        };

        client.onRecordingStopped = () => {
          setIsRecording(false);
          setRecordingStatus('idle');
          toast.info("Recording has stopped.", { id: 'recording_status' });
        };

        client.onGroupPhotoCountdown = (msg) => {
          if (groupPhotoCountdownTimerRef.current) {
            clearInterval(groupPhotoCountdownTimerRef.current);
          }
          setGroupPhotoFrames({});
          setGroupPhotoSession({
            sessionId: msg.sessionId,
            countdownSec: msg.countdownSec,
            secondsLeft: msg.countdownSec,
            templateId: msg.templateId || 'auditorium',
            posePrompt: msg.posePrompt || 'smile',
            initiatedBy: msg.initiatedBy,
            initiatedByName: msg.initiatedByName,
            shutterFlash: false,
          });
        };

        client.onGroupPhotoFrame = (msg) => {
          setGroupPhotoFrames((prev) => ({
            ...prev,
            [msg.participantId]: {
              participantId: msg.participantId,
              userId: msg.userId,
              name: msg.name,
              role: msg.role,
              frameDataUrl: msg.frameDataUrl,
              hasCamera: msg.hasCamera,
            },
          }));
        };

        client.onGroupPhotoResult = (msg) => {
          setSharedGroupPhoto({
            sessionId: msg.sessionId,
            photoDataUrl: msg.photoDataUrl,
            templateId: msg.templateId,
            title: msg.title,
            sharedBy: msg.sharedBy,
            timestamp: msg.timestamp,
          });
          toast.success(`${msg.sharedBy || 'Host'} shared the room group photo! 📸`);
        };
        client.onRecordingStopped = () => {
          setIsRecording(false);
          setRecordingStatus('idle');
          toast.info("Recording has stopped.", { id: 'recording_status' });
        };

        client.onParticipantsList = (backendParticipants, meta) => {
          setTotalParticipantCount(meta?.totalParticipantCount ?? backendParticipants.length);
          setIsLargeRoomRosterTruncated(!!meta?.isLargeRoomRosterTruncated);
          if (meta?.totalParticipantCount) {
            setMeetingInfo(prev => ({ ...prev, participantCount: meta.totalParticipantCount! }));
          }
          setParticipants((prev) => {
            let duplicatesDetected = false;
            let staleRemoved = false;
            
            const localUserId = webrtcClient.current?.userId || currentUser.userId || initialCurrentUser.userId || initialCurrentUser.id;
            const currentPartId = clientParticipantId || webrtcClient.current?.participantId || currentUser.id || initialCurrentUser.id;

            const isLocalMatch = (pid?: string, uid?: string) => {
              return Boolean(
                (pid && (pid === currentPartId || pid === initialCurrentUser.id || isLocalIdentifier(pid) || (webrtcClient.current?.participantId && pid === webrtcClient.current.participantId))) ||
                (uid && (uid === localUserId || uid === initialCurrentUser.userId || isLocalIdentifier(uid) || (webrtcClient.current?.userId && uid === webrtcClient.current.userId)))
              );
            };

            // 1. Resolve local user from prev (never mutate in-place!)
            const prevLocal = prev.find(p => isLocalIdentifier(p.id) || (p.userId && isLocalIdentifier(p.userId)));
            let currentLocalUser: Participant = prevLocal
              ? { ...prevLocal }
              : {
                  id: currentPartId,
                  userId: localUserId,
                  name: initialCurrentUser.name || "Me",
                  role: initialCurrentUser.role || "attendee",
                  isMuted: isMuted,
                  isCameraOn: isCameraOn,
                  audioTrack: localAudioTrackRef.current || undefined,
                  videoTrack: localCameraTrackRef.current || undefined,
                  isScreenSharing: isScreenSharing,
                  isHandRaised: false,
                  isSpeaking: false,
                  networkQuality: 'good',
                  joinedAt: new Date().toISOString(),
                  isConnecting: false,
                  isMobile: isMobileClient,
                };

            // Reconcile local entry from backendParticipants if present
            const backendLocal = backendParticipants.find(p => isLocalMatch(p.participantId, p.userId));
            if (backendLocal) {
              currentLocalUser = {
                ...currentLocalUser,
                role: (backendLocal.role as any) || currentLocalUser.role,
                isMobile: backendLocal.isMobile ?? currentLocalUser.isMobile,
                id: backendLocal.participantId || currentLocalUser.id,
                userId: backendLocal.userId || currentLocalUser.userId,
              };
            } else if (
              webrtcStatusRef.current === 'connected' &&
              !hasLeftMeetingRef.current &&
              !meta?.isLargeRoomRosterTruncated &&
              backendParticipants.length > 0
            ) {
              // Server authoritative roster omitted this client: verify membership so evicted clients auto-rejoin
              queueMicrotask(() => {
                webrtcClient.current?.verifyRoomMembership();
              });
            }

            // 2. Process remote participants with dedicated deduplication sets (A02, A15)
            const seenRemoteParticipantIds = new Set<string>();
            const seenRemoteUserIds = new Set<string>();
            const remoteParticipants: Participant[] = [];

            for (const p of backendParticipants) {
              if (isLocalMatch(p.participantId, p.userId)) {
                continue; // Handled in local user reconciliation above
              }

              if (
                (p.participantId && seenRemoteParticipantIds.has(p.participantId)) ||
                (p.userId && seenRemoteUserIds.has(p.userId))
              ) {
                duplicatesDetected = true;
                continue;
              }
              if (p.participantId) seenRemoteParticipantIds.add(p.participantId);
              if (p.userId) seenRemoteUserIds.add(p.userId);

              // Match existing remote participant from prev (never matching local user)
              const existing = prev.find(ep =>
                !isLocalIdentifier(ep.id) &&
                !isLocalIdentifier(ep.userId) &&
                ((p.participantId && ep.id === p.participantId) || (p.userId && ep.userId === p.userId))
              );

              const validName = p.name?.trim() ? p.name.trim() : (existing?.name?.trim() ? existing.name : `Participant ${p.participantId ? p.participantId.substring(0, 8) : ''}`);

              if (existing) {
                const snapKey = p.participantId || p.userId;
                const staleCamSnap = snapKey
                  ? isStaleCameraRevision(snapKey, (p as any).sessionGeneration, (p as any).cameraStateRev)
                  : false;
                const hasLiveVideoTrack =
                  !!existing.videoTrack &&
                  existing.videoTrack.readyState === 'live' &&
                  !p.audioOnlyMode;
                // HF003.1 Amendment 1: Do not allow a stale cross-pod snapshot to flip a live camera back to off
                const resolvedCameraOn = staleCamSnap
                  ? existing.isCameraOn
                  : (p.isCameraOn === false && hasLiveVideoTrack && typeof (p as any).cameraStateRev !== 'number')
                    ? true
                    : (p.isCameraOn ?? existing.isCameraOn);
                remoteParticipants.push({
                  ...existing,
                  id: p.participantId,
                  userId: p.userId,
                  name: validName,
                  role: (p.role as any) || existing.role,
                  isMobile: p.isMobile ?? existing.isMobile,
                  isCameraOn: resolvedCameraOn,
                  isMuted: (p as any).isMuted !== undefined ? (p as any).isMuted : existing.isMuted,
                  audioOnlyMode: staleCamSnap ? existing.audioOnlyMode : (p.audioOnlyMode ?? existing.audioOnlyMode),
                  videoSuspendedReason: staleCamSnap ? existing.videoSuspendedReason : (p.videoSuspendedReason ?? existing.videoSuspendedReason),
                  audioConnectionStatus: (p as any).audioConnectionStatus ?? existing.audioConnectionStatus,
                  isHandRaised: (p as any).isHandRaised !== undefined ? !!(p as any).isHandRaised : existing.isHandRaised,
                  handRaisedAt: (p as any).handRaisedAt !== undefined ? (p as any).handRaisedAt : existing.handRaisedAt,
                });
              } else {
                remoteParticipants.push({
                  id: p.participantId,
                  userId: p.userId,
                  name: validName,
                  role: (p.role as any) || 'attendee',
                  isMuted: (p as any).isMuted ?? true,
                  isCameraOn: p.isCameraOn || false,
                  audioOnlyMode: p.audioOnlyMode,
                  videoSuspendedReason: p.videoSuspendedReason,
                  isScreenSharing: false,
                  isHandRaised: !!(p as any).isHandRaised,
                  handRaisedAt: (p as any).handRaisedAt ?? null,
                  isSpeaking: false,
                  networkQuality: 'good',
                  joinedAt: new Date().toISOString(),
                  isConnecting: false,
                  isMobile: p.isMobile,
                });
              }
            }

            let nextParticipants: Participant[] = [currentLocalUser, ...remoteParticipants];

            // Monotonic Roster Guard (Zoom / Teams defense-in-depth):
            // If we already have a large roster (> 20) and an un-truncated snapshot suddenly drops headcount by > 75%
            // in a single tick while connected, treat the first anomalous snapshot as a transient partial shard read
            // and merge non-destructively rather than wiping the video grid.
            const incomingTotal = meta?.totalParticipantCount ?? nextParticipants.length;
            if (
              webrtcStatusRef.current === 'connected' &&
              !meta?.isLargeRoomRosterTruncated &&
              prev.length > 20 &&
              nextParticipants.length < prev.length * 0.25 &&
              incomingTotal < prev.length * 0.25 &&
              consecutiveShrinkSnapshotsRef.current < 1
            ) {
              consecutiveShrinkSnapshotsRef.current += 1;
              const nextIds = new Set(nextParticipants.map(np => np.id));
              const nextUserIds = new Set(nextParticipants.map(np => np.userId).filter(Boolean));
              for (const existingPeer of prev) {
                if (!nextIds.has(existingPeer.id) && (!existingPeer.userId || !nextUserIds.has(existingPeer.userId))) {
                  nextParticipants.push(existingPeer);
                }
              }
              setTotalParticipantCount(nextParticipants.length);
              setMeetingInfo(mPrev => ({ ...mPrev, participantCount: nextParticipants.length }));
            } else {
              consecutiveShrinkSnapshotsRef.current = 0;
            }

            if (prev.length > nextParticipants.length) {
              staleRemoved = true;
            }

            if (duplicatesDetected) client?.emitTelemetry('duplicate_participant_detected');
            if (staleRemoved) client?.emitTelemetry('stale_participant_removed');
            client?.emitTelemetry('participant_list_reconciled');

            return nextParticipants;
          });
        };

        client.onUserJoined = (user) => {
          if (hasLeftMeetingRef.current) return;
          if (user.userId === webrtcClient.current?.userId) return;
          const uniqueId = user.participantId || user.userId;
          setWaitingUsers(prev => prev.filter(u => u.userId !== user.userId));
          setParticipants((prev) => {
            const existingIndex = prev.findIndex(p => p.id === uniqueId || p.userId === user.userId || p.id === user.userId);
            const validName = user.name?.trim() ? user.name.trim() : (existingIndex >= 0 ? prev[existingIndex].name : `Participant ${uniqueId.substring(5, 9)}`);

            if (existingIndex >= 0) {
              return prev.map((p, idx) => idx === existingIndex ? { 
                ...p, 
                id: uniqueId,
                userId: user.userId,
                name: validName, 
                role: (user.role as any) || p.role, 
                isMobile: user.isMobile ?? p.isMobile, 
                isCameraOn: user.isCameraOn ?? p.isCameraOn, 
                isMuted: (user as any).isMuted !== undefined ? (user as any).isMuted : p.isMuted,
                audioOnlyMode: user.audioOnlyMode ?? p.audioOnlyMode, 
                videoSuspendedReason: user.videoSuspendedReason ?? p.videoSuspendedReason 
              } : p);
            }
            return [...prev, {
              id: uniqueId,
              userId: user.userId,
              name: validName,
              role: (user.role as any) || 'attendee',
              isMuted: (user as any).isMuted ?? true,
              isCameraOn: user.isCameraOn || false,
              audioOnlyMode: user.audioOnlyMode,
              videoSuspendedReason: user.videoSuspendedReason,
              isScreenSharing: false,
              isHandRaised: false,
              isSpeaking: false,
              networkQuality: 'good',
              joinedAt: new Date().toISOString(),
              isConnecting: true,
              isMobile: user.isMobile,
            }];
          });
          
          setTimeout(() => {
            if (hasLeftMeetingRef.current) return;
            setParticipants(curr => curr.map(p => p.id === uniqueId ? { ...p, isConnecting: false } : p));
          }, 4000);

          if (user.role !== 'bot' && webrtcStatusRef.current === 'connected') {
            setParticipants((curr) => {
              const isLargeRoom = curr.length > 25;
              if (!isLargeRoom) {
                if (prefsRef.current.notifications.enableAllToasts && prefsRef.current.notifications.showJoinLeaveToasts) {
                  joinLeaveBatchCount++;
                  if (joinLeaveBatchTimeout) clearTimeout(joinLeaveBatchTimeout);
                  joinLeaveBatchTimeout = setTimeout(() => {
                    if (joinLeaveBatchCount > 1) {
                      toast.info(`${joinLeaveBatchCount} participants joined`, { id: 'join-leave-batch' });
                    } else {
                      toast.info(`${user.name} joined the meeting`, { id: 'join-leave-batch' });
                    }
                    joinLeaveBatchCount = 0;
                  }, 1000);
                }
                if (prefsRef.current.notifications.playJoinLeaveSound) {
                  playNotificationSound(600, 0.1, 0.05); // softer beep
                }
              }
              return curr;
            });
          }
        };

        client.onRoleChanged = (userId, newRole, participantId) => {
          const targetId = resolveUserId(userId);
          setParticipants((prev) => prev.map(p => 
            (p.id === targetId || p.userId === userId || (participantId && p.id === participantId)) ? { ...p, role: newRole as any } : p
          ));
          if (targetId === (clientParticipantId || initialCurrentUser.id) || (participantId && participantId === (clientParticipantId || initialCurrentUser.id)) || userId === client?.userId) {
            toast.info(`Your role has been updated to ${newRole}`);
          }
        };

        client.onUserLeft = (userId) => {
          if (hasLeftMeetingRef.current) return;
          const isSelf = isLocalIdentifier(userId);
          if (isSelf) {
            console.warn(`[MeetingContext] Ignored user_left packet for local user identity: ${userId}`);
            return;
          }

          setParticipants((prev) => {
            const user = prev.find(p => (p.id === userId || p.userId === userId) && !isLocalIdentifier(p.id) && !isLocalIdentifier(p.userId));
            if (user && !isLocalIdentifier(user.id) && !isLocalIdentifier(user.userId)) {
               if (user.role !== 'bot' && webrtcStatusRef.current === 'connected' && prev.length <= 25) {
                 if (prefsRef.current.notifications.enableAllToasts && prefsRef.current.notifications.showJoinLeaveToasts) {
                   leaveBatchCount++;
                   if (leaveBatchTimeout) clearTimeout(leaveBatchTimeout);
                   leaveBatchTimeout = setTimeout(() => {
                     if (leaveBatchCount > 1) {
                       toast.info(`${leaveBatchCount} participants left`, { id: 'join-leave-batch' });
                     } else {
                       toast.info(`${user.name} left the meeting`, { id: 'join-leave-batch' });
                     }
                     leaveBatchCount = 0;
                   }, 1000);
                 }
                 if (prefsRef.current.notifications.playJoinLeaveSound) {
                   playNotificationSound(400, 0.15, 0.05); // slightly lower pitched beep for leaving
                 }
               }
            }
            return prev.filter(p => isLocalIdentifier(p.id) || (p.userId && isLocalIdentifier(p.userId)) || (p.id !== userId && p.userId !== userId));
          });
        };

        client.onNewConsumer = (consumer, participantId, userName) => {
          const source = (consumer.appData as any)?.source || (consumer.kind === 'audio' ? 'audio' : 'camera');
          
          setParticipants((prev) => {
            const exists = prev.find((p) => p.id === participantId || p.userId === participantId);
            if (exists) {
              return prev.map((p) => {
                if (p.id === exists.id) {
                  const updatedName = (userName?.trim() && (!p.name || p.name.startsWith('Participant '))) ? userName.trim() : p.name;
                  if (consumer.kind === 'audio') {
                    if (source === 'screen-audio') {
                      return { 
                        ...p, 
                        name: updatedName,
                        screenAudioTrack: consumer.track as MediaStreamTrack,
                        screenAudioProducerId: consumer.producerId,
                        screenAudioConsumerId: consumer.id,
                        screenAudioTrackId: consumer.track.id
                      };
                    } else {
                      const producerPaused = (consumer.appData as any)?.producerPaused;
                      const nextIsMuted = resolveRemoteAudioConsumerMuteState(
                        p.isMuted,
                        p.audioConnectionStatus,
                        producerPaused
                      );
                      const nextAudioStatus =
                        typeof producerPaused === 'boolean' &&
                        (p.audioConnectionStatus === 'muted' || p.audioConnectionStatus === 'connected')
                          ? (producerPaused ? 'muted' : 'connected')
                          : p.audioConnectionStatus;
                      return { 
                        ...p, 
                        name: updatedName, 
                        audioTrack: consumer.track as MediaStreamTrack,
                        audioProducerId: consumer.producerId,
                        audioConsumerId: consumer.id,
                        audioTrackId: consumer.track.id,
                        isMuted: nextIsMuted,
                        audioConnectionStatus: nextAudioStatus,
                      };
                    }
                  }
                  if (consumer.kind === 'video') {
                    if (source === 'screen') {
                      return { 
                        ...p, 
                        name: updatedName,
                        screenTrack: consumer.track as MediaStreamTrack, 
                        screenProducerId: consumer.producerId,
                        screenConsumerId: consumer.id,
                        screenTrackId: consumer.track.id,
                        isScreenSharing: true,
                        screenStats: {
                          ...p.screenStats,
                          consumerExists: true,
                          consumerCodec: consumer.rtpParameters?.codecs?.[0]?.mimeType,
                          consumerPayloadType: consumer.rtpParameters?.codecs?.[0]?.payloadType,
                          consumerCodecParams: consumer.rtpParameters?.codecs?.[0]?.parameters
                        }
                      };
                    } else {
                      // HF003.1 Amendment 1 + HF002.4: When a fresh, live, unpaused camera video consumer arrives
                      // and the peer is not in audioOnlyMode or server-paused, treat camera as ON so reconnect/
                      // republish clears any stale camera-off or network-suspended state.
                      const producerPaused = (consumer.appData as any)?.producerPaused;
                      const isLiveUnpausedCameraConsumer =
                        !consumer.paused &&
                        producerPaused !== true &&
                        consumer.track?.readyState === 'live' &&
                        !p.audioOnlyMode;
                      const canonicalCameraOff = Boolean(
                        p.audioOnlyMode ||
                        producerPaused === true ||
                        (!isLiveUnpausedCameraConsumer && (p.videoSuspendedReason === 'network' || p.isCameraOn === false))
                      );
                      const newCameraOn = !canonicalCameraOff;
                      return { 
                        ...p, 
                        name: updatedName, 
                        videoTrack: consumer.track as MediaStreamTrack, 
                        cameraProducerId: consumer.producerId,
                        cameraConsumerId: consumer.id,
                        cameraTrackId: consumer.track.id,
                        isCameraOn: newCameraOn,
                        videoSuspendedReason: newCameraOn ? undefined : p.videoSuspendedReason,
                        cameraStats: {
                          ...p.cameraStats,
                          consumerExists: true,
                          consumerCodec: consumer.rtpParameters?.codecs?.[0]?.mimeType,
                          consumerPayloadType: consumer.rtpParameters?.codecs?.[0]?.payloadType,
                          consumerCodecParams: consumer.rtpParameters?.codecs?.[0]?.parameters
                        }
                      };
                    }
                  }
                }
                return p;
              });
            } else {
              client?.emitTelemetry('participant_missing_but_media_active');
              const resolvedName = userName?.trim() ? userName.trim() : `Participant ${participantId.substring(5, 9)}`;
              const existingRef = prev.find(p => p.id === participantId || p.userId === participantId);
              const producerPaused = (consumer.appData as any)?.producerPaused;
              const isMutedIntent = consumer.kind === 'audio' && source !== 'screen-audio' 
                ? resolveRemoteAudioConsumerMuteState(
                    existingRef?.isMuted,
                    existingRef?.audioConnectionStatus,
                    producerPaused
                  )
                : (existingRef ? existingRef.isMuted : true);

              const newParticipant: Participant = {
                id: participantId,
                userId: participantId, // Fallback, though ideally we'd have the real userId
                name: resolvedName,
                role: "attendee",
                isMuted: isMutedIntent,
                isCameraOn: consumer.kind === "video" && source !== 'screen', // Defaults to true if video consumer is created first
                isScreenSharing: consumer.kind === "video" && source === 'screen',
                audioTrack: consumer.kind === "audio" && source !== 'screen-audio' ? (consumer.track as MediaStreamTrack) : undefined,
                audioProducerId: consumer.kind === "audio" && source !== 'screen-audio' ? consumer.producerId : undefined,
                audioConsumerId: consumer.kind === "audio" && source !== 'screen-audio' ? consumer.id : undefined,
                audioTrackId: consumer.kind === "audio" && source !== 'screen-audio' ? consumer.track.id : undefined,
                screenAudioTrack: consumer.kind === "audio" && source === 'screen-audio' ? (consumer.track as MediaStreamTrack) : undefined,
                videoTrack: consumer.kind === "video" && source !== 'screen' ? (consumer.track as MediaStreamTrack) : undefined,
                screenTrack: consumer.kind === "video" && source === 'screen' ? (consumer.track as MediaStreamTrack) : undefined,
                cameraProducerId: consumer.kind === "video" && source !== 'screen' ? consumer.producerId : undefined,
                cameraConsumerId: consumer.kind === "video" && source !== 'screen' ? consumer.id : undefined,
                cameraTrackId: consumer.kind === "video" && source !== 'screen' ? consumer.track.id : undefined,
                screenProducerId: consumer.kind === "video" && source === 'screen' ? consumer.producerId : undefined,
                screenConsumerId: consumer.kind === "video" && source === 'screen' ? consumer.id : undefined,
                screenTrackId: consumer.kind === "video" && source === 'screen' ? consumer.track.id : undefined,
                screenAudioProducerId: consumer.kind === "audio" && source === 'screen-audio' ? consumer.producerId : undefined,
                screenAudioConsumerId: consumer.kind === "audio" && source === 'screen-audio' ? consumer.id : undefined,
                screenAudioTrackId: consumer.kind === "audio" && source === 'screen-audio' ? consumer.track.id : undefined,
                isHandRaised: false,
                isSpeaking: false,
                joinedAt: new Date().toISOString(),
                isMobile: false,
                cameraStats: consumer.kind === "video" && source !== 'screen' ? {
                  consumerExists: true,
                  consumerCodec: consumer.rtpParameters?.codecs?.[0]?.mimeType,
                  consumerPayloadType: consumer.rtpParameters?.codecs?.[0]?.payloadType,
                  consumerCodecParams: consumer.rtpParameters?.codecs?.[0]?.parameters
                } : undefined,
                screenStats: consumer.kind === "video" && source === 'screen' ? {
                  consumerExists: true,
                  consumerCodec: consumer.rtpParameters?.codecs?.[0]?.mimeType,
                  consumerPayloadType: consumer.rtpParameters?.codecs?.[0]?.payloadType,
                  consumerCodecParams: consumer.rtpParameters?.codecs?.[0]?.parameters
                } : undefined
              };
              
              return [...prev, newParticipant];
            }
          });
        };

        await client.connect();
        webrtcClient.current = client;

      } catch (err) {
        console.error("WebRTC Connection Error:", err);
        setWebrtcStatus("failed");
      }
    };

    connectToMeeting();

    return () => {
      client?.disconnect();
    };
  }, [roomSlug, initialCurrentUser.name, clientParticipantId, connectionRetryCount]);

  // ── Initialize Local Media upon WebRTC connect ────────
  useEffect(() => {
    if (webrtcStatus === "connected" && webrtcClient.current && !hasInitializedMediaRef.current) {
      hasInitializedMediaRef.current = true;
      const client = webrtcClient.current;

      const initMedia = async () => {
        try {
          if (initialCurrentUser.role === 'bot' || isRecorderMode) {
            return;
          }

          let videoTrack: MediaStreamTrack | null = null;
          let audioTrack: MediaStreamTrack | null = null;

          client.emitTelemetry('join_started');

          // Audio pipeline (synchronous within the init flow, decoupled from video)
          const effectiveMuted = isMutedRef.current;
          try {
            client.setDesiredMicMuted(effectiveMuted, 'INIT_MEDIA');
            audioTrack = await client.enableMic(false, effectiveMuted);
            localAudioTrackRef.current = audioTrack;
            registerLocalTrack(audioTrack);
            const currentDesiredMuted = client.getDesiredMicMuted();
            if (currentDesiredMuted) {
              client.pauseMic();
            }
            client.sendMuteState(currentDesiredMuted);
          } catch (e) {
            console.error("Failed to enable mic:", e);
          }

          setParticipants((prev) =>
            prev.map((p) => {
              if (p.id === (clientParticipantId || initialCurrentUser.id)) {
                return { ...p, audioTrack: audioTrack || undefined, isMuted: client.getDesiredMicMuted() };
              }
              return p;
            })
          );

          // Video pipeline (asynchronous, doesn't block audio readiness)
          if (isCameraOn) {
            client.enableCamera().then(async (vTrack) => {
              videoTrack = vTrack;
              if (vbMode !== 'none') {
                const vbTrack = await client.setVirtualBackground(vbMode, vbImageUrl);
                if (vbTrack) {
                  videoTrack = vbTrack;
                }
              }
              localCameraTrackRef.current = videoTrack;
              client.sendCameraState(true);
              
              setParticipants((prev) =>
                prev.map((p) => {
                  if (p.id === (clientParticipantId || initialCurrentUser.id)) {
                    return { ...p, videoTrack: videoTrack || undefined, isCameraOn };
                  }
                  return p;
                })
              );
              client.emitTelemetry('join_media_ready');
            }).catch(e => {
              console.error("Failed to enable local camera non-blockingly:", e);
            });
          } else {
            client.emitTelemetry('join_media_ready');
          }
        } catch (e) {
          console.error("Failed to enable local media", e);
        }
      };

      initMedia();
    }
  }, [webrtcStatus, initialCurrentUser.id]);

  // ── Device Management ────────────────────────────────
  const fetchDevices = async () => {
    try {
      // Removed `tempStream` hardware request. 
      // 1. Permissions are already requested on the Join screen.
      // 2. Requesting and immediately stopping tracks on iOS Safari locks the hardware,
      //    causing `enableCamera` (which fires concurrently) to permanently fail.
      const allDevices = await navigator.mediaDevices.enumerateDevices();
      
      const audioInputs = allDevices.filter((d) => d.kind === "audioinput");
      const videoInputs = allDevices.filter((d) => d.kind === "videoinput");
      const audioOutputs = allDevices.filter((d) => d.kind === "audiooutput");

      setDevices({
        audioInputs,
        videoInputs,
        audioOutputs,
      });

      // Initialize selectedDevices from sessionStorage or defaults
      setSelectedDevices(prev => {
        const saved = typeof window !== 'undefined' ? localStorage.getItem("conn3ct_devices") : null;
        if (saved && !prev.audioInput && !prev.videoInput) {
          try {
            return JSON.parse(saved);
          } catch (e) {}
        }
        return {
          audioInput: prev.audioInput || (audioInputs[0]?.deviceId || ""),
          videoInput: prev.videoInput || (videoInputs[0]?.deviceId || ""),
          audioOutput: prev.audioOutput || (audioOutputs[0]?.deviceId || ""),
        };
      });

    } catch (e) {
      console.error("Failed to enumerate devices", e);
    }
  };

  useEffect(() => {
    fetchDevices();

    // Re-fetch when devices are plugged/unplugged
    navigator.mediaDevices.addEventListener("devicechange", fetchDevices);
    return () => {
      navigator.mediaDevices.removeEventListener("devicechange", fetchDevices);
    };
  }, []);

  useEffect(() => {
    if (webrtcClient.current) {
      if (selectedDevices.audioInput) webrtcClient.current.setAudioInputDevice(selectedDevices.audioInput);
      if (selectedDevices.videoInput) webrtcClient.current.setVideoInputDevice(selectedDevices.videoInput);
    }
  }, [selectedDevices.audioInput, selectedDevices.videoInput, webrtcStatus]);

  const switchDevice = useCallback(async (kind: 'audioInput' | 'videoInput' | 'audioOutput', deviceId: string) => {
    if (kind === 'videoInput' && cameraOperationInProgress.current) {
      console.log('camera_switch_ignored_operation_in_progress');
      return;
    }

    if (kind === 'videoInput') {
      cameraOperationInProgress.current = true;
      console.log('camera_switch_started');
    }

    setSelectedDevices(prev => {
      const next = { ...prev, [kind]: deviceId };
      localStorage.setItem("conn3ct_devices", JSON.stringify(next));
      return next;
    });

    if (kind === 'audioOutput') {
      return;
    }

    const type = kind === 'audioInput' ? 'audio' : 'video';
    try {
      const newTrack = await webrtcClient.current?.switchDevice(type, deviceId);
      
      if (newTrack) {
        if (type === 'audio') {
          localAudioTrackRef.current = newTrack;
          registerLocalTrack(newTrack);
        } else {
          localCameraTrackRef.current = newTrack;
          registerLocalTrack(newTrack);
          setParticipants(prev => prev.map(p => 
            p.id === (clientParticipantId || initialCurrentUser.id) ? { ...p, videoTrack: newTrack } : p
          ));
        }
      }
      if (kind === 'videoInput') console.log('camera_switch_completed');
    } catch (e) {
      if (kind === 'videoInput') console.log('camera_switch_failed_preserved_old_track');
      console.error(`Failed to switch ${type} device`, e);
      toast.error(`Could not switch ${type} device`);
    } finally {
      if (kind === 'videoInput') cameraOperationInProgress.current = false;
    }
  }, [initialCurrentUser.id]);

  // ── Timers (Overall Meeting Duration & Personal Time in Meeting) ───────
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => {
    const updateTimers = () => {
      const now = Date.now();
      const start = meetingStartedAt || userJoinedAtRef.current;
      setMeetingDuration(Math.max(0, Math.floor((now - start) / 1000)));
      setUserDuration(Math.max(0, Math.floor((now - userJoinedAtRef.current) / 1000)));
    };

    updateTimers();
    timerRef.current = setInterval(updateTimers, 1000);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [meetingStartedAt]);

  // Handle browser close to immediately notify server of departure.
  // Skip persisted bfcache suspensions and mobile pagehide (which fires on lock/app-switch/calls on iOS Safari).
  useEffect(() => {
    const handlePageDeparture = (event?: Event) => {
      try {
        if (event?.type === 'pagehide') {
          const isPersisted = Boolean((event as PageTransitionEvent).persisted);
          if (isPersisted || isMobileClient) {
            return;
          }
        }
        if (!hasLeftMeetingRef.current && webrtcClient.current) {
          hasLeftMeetingRef.current = true;
          webrtcClient.current.sendLeaveMeeting();
          webrtcClient.current.disconnect();
        }
      } catch (e) {}
    };
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event?.persisted && hasLeftMeetingRef.current) {
        hasLeftMeetingRef.current = false;
        void retryConnection();
      } else if (event?.persisted && webrtcClient.current) {
        webrtcClient.current.verifyRoomMembership();
      }
    };
    window.addEventListener('pagehide', handlePageDeparture);
    window.addEventListener('beforeunload', handlePageDeparture);
    window.addEventListener('pageshow', handlePageShow);
    return () => {
      window.removeEventListener('pagehide', handlePageDeparture);
      window.removeEventListener('beforeunload', handlePageDeparture);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, [isMobileClient, retryConnection]);

  // ── Mic Monitoring (Muted Talking & System Mute) ────────────────────────────
  const [audioTrackVersion, setAudioTrackVersion] = useState(0);

  useEffect(() => {
    if (webrtcClient.current?.userRole === 'bot') return;
    const trackToMonitor = webrtcClient.current?.rawAudioTrack || localAudioTrackRef.current;
    if (!trackToMonitor || trackToMonitor.readyState === 'ended') {
      webrtcClient.current?.emitTelemetry('local_vad_track_ended_detected');
      return;
    }

    webrtcClient.current?.emitTelemetry('local_vad_bind_started');

    let lastAlertTime = 0;
    let silentFrames = 0;
    let hasWarnedSystemMute = false;

    const audioContext = getSharedAudioContext();
    if (!audioContext) return;
    if (audioContext.state === 'suspended') {
      audioContext.resume().catch(() => {});
    }
    const analyser = audioContext.createAnalyser();
    const microphone = audioContext.createMediaStreamSource(new MediaStream([trackToMonitor]));
    microphone.connect(analyser);

    analyser.fftSize = 256;
    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    let vadIntervalId: ReturnType<typeof setInterval>;

    const checkVolume = () => {
      analyser.getByteFrequencyData(dataArray);
      let sum = 0;
      for (let i = 0; i < bufferLength; i++) sum += dataArray[i];
      const average = sum / bufferLength;

      if (isMuted) {
        if (localIsSpeakingRef.current) {
          localIsSpeakingRef.current = false;
          setParticipants((prev) => prev.map(p =>
            (p.id === clientParticipantId || p.id === initialCurrentUser.id || (!!initialCurrentUser.userId && p.userId === initialCurrentUser.userId) || (!!webrtcClient.current?.participantId && p.id === webrtcClient.current.participantId))
              ? { ...p, isSpeaking: false }
              : p
          ));
        }

        if (average > 15 && Date.now() - lastAlertTime > 5000) {
          toast.warning("Your mic is muted. Unmute to speak", { duration: 3000 });
          try {
            const beep = new Audio("data:audio/wav;base64,UklGRl9vT19XQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YU");
            beep.volume = 0.2;
            beep.play().catch(() => { });
          } catch (e) { }
          lastAlertTime = Date.now();
        }
      } else {
        const currentlySpeaking = average > 5;
        if (
          currentlySpeaking &&
          webrtcClient.current?.localAudioProducer &&
          !webrtcClient.current.localAudioProducer.closed &&
          webrtcClient.current.localAudioProducer.paused &&
          !webrtcClient.current.getDesiredMicMuted()
        ) {
          webrtcClient.current.resumeMic();
          webrtcClient.current.sendMuteState(false);
        }
        if (currentlySpeaking !== localIsSpeakingRef.current) {
          localIsSpeakingRef.current = currentlySpeaking;
          setParticipants((prev) => prev.map(p =>
            (p.id === clientParticipantId || p.id === initialCurrentUser.id || (!!initialCurrentUser.userId && p.userId === initialCurrentUser.userId) || (!!webrtcClient.current?.participantId && p.id === webrtcClient.current.participantId))
              ? { ...p, isSpeaking: currentlySpeaking }
              : p
          ));
        }

        if (average === 0) {
          silentFrames++;
          // At 100ms per tick, 150 ticks = 15 seconds of absolute silence
          if (silentFrames > 150 && !hasWarnedSystemMute) {
            toast.error("We aren't receiving any audio. Your system mic might be muted or blocked.", { duration: 6000 });
            hasWarnedSystemMute = true;
          }
        } else {
          silentFrames = 0;
          // Reset warning if sound is detected again
          hasWarnedSystemMute = false;
        }
      }
    };
    checkVolume();
    vadIntervalId = setInterval(checkVolume, 100);
    webrtcClient.current?.emitTelemetry('local_vad_bound_to_track');

    const handleHardwareMute = () => {
      if (!isMuted) {
        toast.error("Your microphone is muted at the system/hardware level.");
      }
    };
    trackToMonitor.addEventListener("mute", handleHardwareMute);

    return () => {
      webrtcClient.current?.emitTelemetry('local_vad_old_track_cleanup');
      clearInterval(vadIntervalId);
      try { microphone.disconnect(); } catch {}
      try { analyser.disconnect(); } catch {}
      trackToMonitor.removeEventListener("mute", handleHardwareMute);
    };
  }, [isMuted, audioTrackVersion, clientParticipantId, initialCurrentUser.id, initialCurrentUser.userId]);

  // ── Actions ──────────────────────────────────────────
  const toggleMute = useCallback(() => {
    if (isRecorderMode) return;
    const newState = !isMuted;
    isMutedRef.current = newState;
    webrtcClient.current?.setDesiredMicMuted(newState, newState ? 'USER_MUTE' : 'USER_UNMUTE');
    if (newState) {
      webrtcClient.current?.pauseMic();
      webrtcClient.current?.sendMuteState(true);
    } else {
      webrtcClient.current?.sendMuteState(false);
      webrtcClient.current?.resumeMic().then(() => {
        if (!webrtcClient.current?.getDesiredMicMuted()) {
          webrtcClient.current?.sendMuteState(false);
        }
      }).catch(console.error);
    }
    setIsMuted(newState);
    setParticipants(prev => prev.map(p =>
      (p.id === clientParticipantId || p.id === initialCurrentUser.id || (!!initialCurrentUser.userId && p.userId === initialCurrentUser.userId) || (!!webrtcClient.current?.participantId && p.id === webrtcClient.current.participantId))
        ? { ...p, isMuted: newState }
        : p
    ));
  }, [isMuted, clientParticipantId, initialCurrentUser.id, initialCurrentUser.userId]);

  const cameraOperationInProgress = useRef(false);

  const toggleCamera = useCallback(() => {
    if (isRecorderMode) return;
    if (cameraOperationInProgress.current) {
      console.log('camera_switch_ignored_operation_in_progress');
      return;
    }
    const newState = !isCameraOn;
    if (!newState) {
      cameraOperationInProgress.current = true;
      try {
        console.log('camera_switch_started');
        webrtcClient.current?.disableCamera();
        localCameraTrackRef.current = null;
        webrtcClient.current?.sendCameraState(newState);
        setIsCameraOn(newState);
        setParticipants(prev => prev.map(p =>
          (p.id === clientParticipantId || p.id === initialCurrentUser.id || (!!initialCurrentUser.userId && p.userId === initialCurrentUser.userId) || (!!webrtcClient.current?.participantId && p.id === webrtcClient.current.participantId))
            ? { ...p, isCameraOn: newState, videoTrack: undefined }
            : p
        ));
        console.log('camera_switch_completed');
      } finally {
        cameraOperationInProgress.current = false;
      }
    } else {
      cameraOperationInProgress.current = true;
      console.log('camera_switch_started');
      // Force fresh camera start on any toggle ON. No resumeCamera() usage for this flow.
      webrtcClient.current?.enableCamera().then(async track => {
        if (track.readyState !== 'live') {
          throw new Error("Track is not live");
        }
        let finalTrack = track;
        // Apply VB
        if (vbMode !== 'none' && webrtcClient.current) {
          const vbTrack = await webrtcClient.current.setVirtualBackground(vbMode, vbImageUrl);
          if (vbTrack) finalTrack = vbTrack;
        }
        localCameraTrackRef.current = finalTrack;
        webrtcClient.current?.sendCameraState(newState);
        setIsCameraOn(newState);
        setParticipants(prev => prev.map(p =>
          (p.id === clientParticipantId || p.id === initialCurrentUser.id || (!!initialCurrentUser.userId && p.userId === initialCurrentUser.userId) || (!!webrtcClient.current?.participantId && p.id === webrtcClient.current.participantId))
            ? { ...p, isCameraOn: newState, videoTrack: finalTrack, audioOnlyMode: false, videoSuspendedReason: undefined }
            : p
        ));
      }).catch(err => {
        console.log('camera_switch_failed_preserved_old_track');
        console.error("Failed to enable camera:", err);
        if (err.message && err.message.includes("Cameras are locked")) {
          toast.error("The host has locked cameras for this meeting.");
        } else {
          setCamError({ name: err.name || 'Camera Error', message: err.message || 'Unable to access your camera.' });
        }
        // Ensure UI stays off
        setIsCameraOn(false);
      }).finally(() => {
        cameraOperationInProgress.current = false;
      });
    }
  }, [isCameraOn, clientParticipantId, initialCurrentUser.id, initialCurrentUser.userId, vbMode, vbImageUrl]);

  const toggleScreenShare = useCallback(async () => {
    try {
      if (isScreenSharing) {
        await webrtcClient.current?.disableScreenShare();
        setIsScreenSharing(false);
        setParticipants(prev => prev.map(p =>
          (p.id === clientParticipantId || p.id === initialCurrentUser.id || (!!initialCurrentUser.userId && p.userId === initialCurrentUser.userId) || (!!webrtcClient.current?.participantId && p.id === webrtcClient.current.participantId))
            ? { ...p, isScreenSharing: false, screenTrack: null }
            : p
        ));
      } else {
        const screenTrack = await webrtcClient.current?.enableScreenShare();
        if (screenTrack) {
          localScreenTrackRef.current = screenTrack;
          registerLocalTrack(screenTrack);
          if (webrtcClient.current?.localScreenAudioTrack) {
            localScreenAudioTrackRef.current = webrtcClient.current.localScreenAudioTrack;
            registerLocalTrack(webrtcClient.current.localScreenAudioTrack);
          }
          setIsScreenSharing(true);
          setParticipants(prev => prev.map(p =>
            (p.id === clientParticipantId || p.id === initialCurrentUser.id || (!!initialCurrentUser.userId && p.userId === initialCurrentUser.userId) || (!!webrtcClient.current?.participantId && p.id === webrtcClient.current.participantId))
              ? { ...p, isScreenSharing: true, screenTrack }
              : p
          ));
          screenTrack.onended = async () => {
            localScreenTrackRef.current = null;
            localScreenAudioTrackRef.current = null;
            await webrtcClient.current?.disableScreenShare();
            setIsScreenSharing(false);
            setParticipants(prev => prev.map(p =>
              (p.id === clientParticipantId || p.id === initialCurrentUser.id || (!!initialCurrentUser.userId && p.userId === initialCurrentUser.userId) || (!!webrtcClient.current?.participantId && p.id === webrtcClient.current.participantId))
                ? { ...p, isScreenSharing: false, screenTrack: null }
                : p
            ));
          };
        }
      }
    } catch (e) {
      console.error("Screen share error:", e);
    }
  }, [isScreenSharing, clientParticipantId, initialCurrentUser.id, initialCurrentUser.userId]);
  const toggleRecording = useCallback(async () => {
    if (recordingStatus === 'recording') {
      webrtcClient.current?.sendStopRecording();
      setRecordingStatus('processing');
      toast.success("Recording stopping. It will be saved to cloud.", { id: 'recording_status' });
    } else if (recordingStatus === 'starting' || recordingStatus === 'processing') {
      return;
    } else {
      webrtcClient.current?.sendStartRecording();
      setRecordingStatus('starting');
      toast.success("Starting recording...", { id: 'recording_status' });
    }
  }, [recordingStatus]);
  const toggleHandRaise = useCallback(() => {
    const newState = !isHandRaised;
    const optimisticTs = newState ? Date.now() : null;
    setIsHandRaised(newState);
    webrtcClient.current?.sendHandRaise(newState);
    setParticipants(prev => prev.map(p =>
      (p.id === clientParticipantId || p.id === initialCurrentUser.id || (!!initialCurrentUser.userId && p.userId === initialCurrentUser.userId) || (!!webrtcClient.current?.participantId && p.id === webrtcClient.current.participantId))
        ? { ...p, isHandRaised: newState, handRaisedAt: optimisticTs }
        : p
    ));
  }, [isHandRaised, clientParticipantId, initialCurrentUser.id, initialCurrentUser.userId]);

  const lowerHand = useCallback((userId: string, participantId?: string) => {
    webrtcClient.current?.sendLowerHand(userId, participantId);
    setParticipants(prev => prev.map(p =>
      ((participantId && p.id === participantId) || p.userId === userId)
        ? { ...p, isHandRaised: false, handRaisedAt: null }
        : p
    ));
  }, []);

  const lowerAllHands = useCallback(() => {
    webrtcClient.current?.sendLowerAllHands();
    setIsHandRaised(false);
    setParticipants(prev => prev.map(p =>
      p.isHandRaised ? { ...p, isHandRaised: false, handRaisedAt: null } : p
    ));
  }, []);

  const pinParticipantForEveryone = useCallback((userId: string, participantId?: string) => {
    const targetPid = participantId || userId;
    const alreadyPinned = pinnedParticipants.some(
      (p) => (targetPid && p.participantId === targetPid) || (userId && p.userId === userId)
    );
    if (alreadyPinned) return;
    if (pinnedParticipants.length >= MAX_PINNED_PARTICIPANTS) {
      toast.warning(`You can pin up to ${MAX_PINNED_PARTICIPANTS} participants at once.`);
      return;
    }
    webrtcClient.current?.sendPinParticipant(userId, targetPid);
    setPinnedParticipants((prev) =>
      prev.length >= MAX_PINNED_PARTICIPANTS ? prev : [...prev, { userId, participantId: targetPid }]
    );
  }, [pinnedParticipants]);

  const unpinParticipantForEveryone = useCallback((userId: string, participantId?: string) => {
    webrtcClient.current?.sendUnpinParticipant(userId, participantId);
    setPinnedParticipants((prev) =>
      prev.filter(
        (p) =>
          !(
            (participantId && p.participantId === participantId) ||
            (userId && p.userId === userId)
          )
      )
    );
  }, []);

  const clearAllPinnedParticipants = useCallback(() => {
    webrtcClient.current?.sendClearPinnedParticipants();
    setPinnedParticipants([]);
  }, []);

  const sendMessage = useCallback(
    (content: string, targetUserId?: string, fileUrl?: string) => {
      const clientEventId = crypto.randomUUID();
      webrtcClient.current?.sendChatMessage(content, targetUserId, fileUrl, clientEventId);
      const msg: ChatMessage = {
        id: clientEventId,
        clientEventId,
        lifecycleState: 'sent',
        senderId: currentUser.id,
        senderName: currentUser.name,
        senderRole: (webrtcClient.current?.userRole as ParticipantRole) || currentUser.role,
        content,
        timestamp: new Date().toISOString(),
        targetUserId,
        isPrivate: !!targetUserId,
        fileUrl,
      };
      setChatMessages((prev) => [...prev, msg]);
    },
    [currentUser]
  );

  const toggleCaptions = useCallback(() => {
    setIsCaptionsEnabled(prev => {
      const newState = !prev;
      if (newState) {
        toast.success("Live Captions enabled");
      } else {
        setCaptions([]);
        toast.info("Live Captions disabled");
      }
      return newState;
    });
  }, []);

  const handleSetCaptionLanguage = useCallback((lang: string) => {
    setCaptionLanguage(lang);
    if (lang && lang !== 'original') {
      webrtcClient.current?.setCaptionLanguage(lang);
    }
  }, []);

  const handleSetTranslationLanguage = useCallback((lang: string) => {
    userManuallySetTranslationRef.current = true;
    try {
      if (typeof window !== "undefined") {
        window.localStorage.setItem(TRANSLATION_LANGUAGE_STORAGE_KEY, lang);
      }
    } catch {}
    translationLanguageRef.current = lang;
    setTranslationLanguage(lang);
    webrtcClient.current?.setCaptionLanguage(lang);

    if (!lang || lang === 'original' || lang === 'off') {
      setCaptions(prev =>
        prev.map(c => (c.originalText ? { ...c, text: c.originalText } : c))
      );
      return;
    }

    // Immediately translate any currently visible captions on screen into the newly selected language
    setCaptions(prev => {
      prev.forEach(c => {
        const sourceText = c.originalText || c.text;
        translateCaptionClientSide(sourceText, lang).then(translated => {
          if (translated && translationLanguageRef.current === lang) {
            setCaptions(curr =>
              curr.map(item =>
                item.userId === c.userId && (item.originalText || item.text) === sourceText
                  ? { ...item, text: translated, originalText: sourceText }
                  : item
              )
            );
          }
        });
      });
      return prev;
    });
  }, [translateCaptionClientSide]);

  const handleSetSpokenLanguage = useCallback((lang: string) => {
    userManuallySetSpokenRef.current = true;
    try {
      if (typeof window !== "undefined") {
        window.localStorage.setItem(SPOKEN_LANGUAGE_STORAGE_KEY, lang);
      }
    } catch {}
    spokenLanguageRef.current = lang;
    setSpokenLanguageState(lang);
    webrtcClient.current?.setSpokenLanguage(lang);
    toast.success(
      lang === 'auto'
        ? "Spoken language set to Auto-detect (Multilingual)"
        : `Spoken language set to ${lang.toUpperCase()}`
    );
  }, []);

  const handleSetIsVoiceTranslationEnabled = useCallback((enabled: boolean) => {
    isVoiceTranslationEnabledRef.current = enabled;
    setIsVoiceTranslationEnabledState(enabled);

    if (enabled) {
      // Automatically enable captions overlay and default target language to English if still on 'original'
      setIsCaptionsEnabled(true);
      if (translationLanguageRef.current === 'original' || !translationLanguageRef.current) {
        const fallbackTarget =
          spokenLanguageRef.current && spokenLanguageRef.current !== 'auto'
            ? spokenLanguageRef.current
            : 'en';
        handleSetTranslationLanguage(fallbackTarget);
      }
      toast.success(`Live Voice Interpretation enabled (${translationLanguageRef.current.toUpperCase()})`);
    } else {
      ttsQueueRef.current = [];
      if (ttsAudioElementRef.current) {
        ttsAudioElementRef.current.pause();
      }
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
      setActiveInterpretingSpeaker(null);
      setDuckedSpeakerIds(new Set());
      toast.info("Live Voice Interpretation disabled");
    }
  }, [handleSetTranslationLanguage]);

  const toggleDonation = useCallback(() => {
    if (webrtcClient.current?.userRole === 'host' || webrtcClient.current?.userRole === 'co-host') {
      const newState = !isDonationActive;
      setIsDonationActive(newState);
      webrtcClient.current?.sendDonationStatus(newState);
      toast.success(newState ? "Donations enabled for participants." : "Donations disabled.");
    } else {
      toast.error("Only the host can enable donations.");
    }
  }, [isDonationActive]);

  const sendDonationSuccess = useCallback((amount: number, currency: string = "NGN") => {
    const numericAmount = Number(amount) || 0;
    const normCurrency = (currency || "NGN").toUpperCase();
    if (numericAmount > 0) {
      setTotalDonations((prev) => prev + numericAmount);
      setDonationsByCurrency((prev) => ({
        ...prev,
        [normCurrency]: (prev[normCurrency] || 0) + numericAmount,
      }));
    }
    webrtcClient.current?.sendDonationSuccess(numericAmount, normCurrency);
  }, []);

  const sendReaction = useCallback(
    (emoji: string) => {
      webrtcClient.current?.sendReaction(emoji);
      const reaction: Reaction = {
        id: `r-${Date.now()}`,
        emoji,
        senderId: currentUser.id,
        senderName: currentUser.name,
        timestamp: Date.now(),
      };
      setReactions((prev) => [...prev, reaction]);
      setTimeout(() => {
        setReactions((prev) => prev.filter((r) => r.id !== reaction.id));
      }, REACTION_DURATION);
    },
    [currentUser]
  );

  const votePoll = useCallback((pollId: string, optionId: string) => {
    webrtcClient.current?.votePoll(pollId, optionId);
    setPolls((prev) =>
      prev.map((p) => {
        if (p.id !== pollId) return p;
        return {
          ...p,
          myVote: optionId,
          totalVotes: p.totalVotes + 1,
          options: p.options.map((o) =>
            o.id === optionId ? { ...o, votes: o.votes + 1, votedBy: [...(o.votedBy || []), { userId: currentUser.id, name: currentUser.name }] } : o
          ),
        };
      })
    );
  }, []);

  const endPoll = useCallback((pollId: string) => {
    webrtcClient.current?.endPoll(pollId);
    setPolls((prev) =>
      prev.map((p) => (p.id === pollId ? { ...p, isActive: false } : p))
    );
  }, []);

  const createPoll = useCallback((question: string, optionsText: string[]) => {
    const pollId = `p-${Date.now()}`;
    const options = optionsText.map((t, i) => ({ id: `o${i + 1}`, text: t, votes: 0 }));
    webrtcClient.current?.createPoll(pollId, question, options);

    setPolls(prev => [...prev, {
      id: pollId,
      question,
      options,
      createdBy: currentUser.id,
      isActive: true,
      totalVotes: 0
    }]);
  }, [currentUser]);

  const updateSharedNote = useCallback((content: string) => {
    setSharedNoteContent(content);
    webrtcClient.current?.sendNoteUpdate(content);
  }, []);

  const handleSetActivePanel = useCallback(
    (panel: SidePanel) => {
      const newPanel = activePanel === panel ? null : panel;
      setActivePanel(newPanel);
      if (newPanel !== null) {
        setIsMobilePanelOpen(true);
      }
      
      if (newPanel === "chat") {
        setHasUnreadChat(false);
      }
      
      // If host, sync the panel state so the recorder bot captures it
      // Don't sync 'participants' or 'settings' as those are private to the host
      if (webrtcClient.current?.userRole === 'host' || webrtcClient.current?.userRole === 'co-host') {
        if (newPanel !== 'participants' && newPanel !== 'settings') {
          webrtcClient.current?.sendSyncPanel(newPanel);
        } else {
          // If the host opened a private panel, tell the bot to close its panel so it doesn't get stuck
          webrtcClient.current?.sendSyncPanel(null);
        }
      }
    },
    [activePanel]
  );

  const admitUser = useCallback((userId: string) => {
    webrtcClient.current?.sendAdmitUser(userId);
    setWaitingUsers(prev => prev.filter(u => u.userId !== userId));
    dismissWaitingToast(userId);
  }, [dismissWaitingToast]);

  const denyUser = useCallback((userId: string) => {
    webrtcClient.current?.sendDenyUser(userId);
    setWaitingUsers(prev => prev.filter(u => u.userId !== userId));
    dismissWaitingToast(userId);
  }, [dismissWaitingToast]);

  const admitAllUsers = useCallback(() => {
    webrtcClient.current?.admitAllUsers();
    setWaitingUsers([]);
    dismissAllWaitingToasts();
  }, [dismissAllWaitingToasts]);

  const denyAllUsers = useCallback(() => {
    webrtcClient.current?.denyAllUsers();
    setWaitingUsers([]);
    dismissAllWaitingToasts();
  }, [dismissAllWaitingToasts]);

  const kickUser = useCallback((userId: string) => {
    webrtcClient.current?.sendKickUser(userId);
  }, []);

  const setScreenSharePolicy = useCallback((mode: 'EVERYONE' | 'HOSTS_ONLY' | 'SELECTED', stopExistingShares: boolean) => {
    webrtcClient.current?.setScreenSharePolicy(mode, stopExistingShares);
  }, []);

  const setParticipantScreenSharePermission = useCallback((targetParticipantId: string, permission: 'DEFAULT' | 'ALLOW' | 'BLOCK') => {
    const target = participants.find(p => p.id === targetParticipantId || p.userId === targetParticipantId);
    setParticipantScreenSharePermissions(prev => {
      const next = { ...prev, [targetParticipantId]: permission };
      if (target?.userId) next[target.userId] = permission;
      if (target?.id) next[target.id] = permission;
      return next;
    });
    webrtcClient.current?.setParticipantScreenSharePermission(targetParticipantId, permission);
  }, [participants]);

  const stopParticipantScreenShare = useCallback((targetParticipantId: string) => {
    webrtcClient.current?.stopParticipantScreenShare(targetParticipantId);
  }, []);

  const stopAllParticipantScreenShares = useCallback(() => {
    webrtcClient.current?.stopAllParticipantScreenShares();
  }, []);

  const changeUserRole = useCallback((userId: string, newRole: string) => {
    webrtcClient.current?.sendChangeRole(userId, newRole);
    setParticipants(prev => prev.map(p => 
      (p.id === userId || p.userId === userId) ? { ...p, role: newRole as any } : p
    ));
  }, []);

  const forceMuteUser = useCallback((userId?: string, target?: 'all' | 'all_except_presenters' | 'all_except_hosts') => {
    webrtcClient.current?.sendForceMute(userId, target);
  }, []);

  const askToUnmute = useCallback((userId: string) => {
    webrtcClient.current?.askToUnmute(userId);
  }, []);

  const clearChat = useCallback(() => {
    webrtcClient.current?.sendClearChat();
  }, []);

  const forceVideoOffUser = useCallback((userId?: string) => {
    webrtcClient.current?.sendForceVideoOff(userId);
  }, []);

  const updateRoomSettings = useCallback((settings: Partial<RoomSettings>) => {
    webrtcClient.current?.updateRoomSettings(settings);
    // Optimistic update
    setRoomSettings(prev => ({ ...prev, ...settings }));
    if (settings.bypassWaitingRoom !== undefined) {
      setMeetingInfo(prev => ({ ...prev, isWaitingRoomEnabled: !settings.bypassWaitingRoom }));
    }
  }, []);

  const endMeetingForAll = useCallback(() => {
    hasLeftMeetingRef.current = true;
    webrtcClient.current?.sendEndMeeting();
    webrtcClient.current?.disconnect();
  }, []);

  const leaveMeeting = useCallback(() => {
    hasLeftMeetingRef.current = true;
    try {
      webrtcClient.current?.sendLeaveMeeting();
    } catch (e) {
      console.warn("Failed to send leave_meeting", e);
    }
    setTimeout(() => {
      webrtcClient.current?.disconnect();
    }, 50);
  }, []);

  const broadcastECinema = useCallback((link: string | null) => {
    setECinemaLink(link); // Optimistic local update
    webrtcClient.current?.sendECinemaUpdate(link);
  }, []);

  const pingParticipant = useCallback((targetUserId: string) => {
    webrtcClient.current?.pingParticipant(targetUserId);
  }, []);

  const sendECinemaAction = useCallback((action: 'play' | 'pause', time?: number) => {
    // We don't optimistically update here because the YouTube player handles its own state for the host
    webrtcClient.current?.sendECinemaAction(action, time);
  }, []);

  const pauseRemoteVideo = useCallback((trackId: string) => {
    webrtcClient.current?.pauseRemoteVideoByTrack(trackId);
  }, []);

  const resumeRemoteVideo = useCallback((trackId: string) => {
    webrtcClient.current?.resumeRemoteVideoByTrack(trackId);
  }, []);

  const syncRemoteVideoVisibility = useCallback((trackId: string, isVisible: boolean) => {
    if (isVisible) {
      webrtcClient.current?.resumeRemoteVideoByTrack(trackId, { requestKeyframe: false });
    } else {
      webrtcClient.current?.pauseRemoteVideoByTrack(trackId);
    }
  }, []);

  // Alone-in-Room & Idle User Timeout Detector (Zoom/Google Meet standard)
  useEffect(() => {
    if (effectiveIsRecorderMode || typeof window === 'undefined') return;

    const recordActivity = () => {
      lastUserInteractionRef.current = Date.now();
    };
    window.addEventListener('mousemove', recordActivity, { passive: true });
    window.addEventListener('keydown', recordActivity, { passive: true });
    window.addEventListener('click', recordActivity, { passive: true });
    window.addEventListener('touchstart', recordActivity, { passive: true });

    const ALONE_IDLE_THRESHOLD_MS = 15 * 60 * 1000;
    const checkInterval = setInterval(() => {
      if (webrtcStatus !== 'connected') {
        aloneSinceRef.current = null;
        return;
      }
      const isAlone = participantsRef.current.length <= 1 && totalParticipantCount <= 1;
      if (isAlone) {
        if (!aloneSinceRef.current) aloneSinceRef.current = Date.now();
      } else {
        aloneSinceRef.current = null;
        setIdleWarningCountdown(null);
        return;
      }

      const now = Date.now();
      const aloneDuration = now - (aloneSinceRef.current || now);
      const inactiveDuration = now - lastUserInteractionRef.current;

      if (aloneDuration >= ALONE_IDLE_THRESHOLD_MS && inactiveDuration >= 5 * 60 * 1000) {
        setIdleWarningCountdown(prev => (prev === null ? 60 : prev));
      }
    }, 10000);

    return () => {
      window.removeEventListener('mousemove', recordActivity);
      window.removeEventListener('keydown', recordActivity);
      window.removeEventListener('click', recordActivity);
      window.removeEventListener('touchstart', recordActivity);
      clearInterval(checkInterval);
    };
  }, [effectiveIsRecorderMode, webrtcStatus, totalParticipantCount]);

  useEffect(() => {
    if (idleWarningCountdown === null) return;
    if (idleWarningCountdown <= 0) {
      setIdleWarningCountdown(null);
      leaveMeeting();
      setWebrtcStatus('ended');
      return;
    }
    const timer = setTimeout(() => {
      setIdleWarningCountdown(prev => (prev !== null ? prev - 1 : null));
    }, 1000);
    return () => clearTimeout(timer);
  }, [idleWarningCountdown, leaveMeeting]);

  const captureLocalGroupPhotoFrame = useCallback(async (sessionId: string) => {
    try {
      let frameDataUrl: string | null = null;
      const track = localCameraTrackRef.current;
      if (isCameraOn && track && track.readyState === 'live') {
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.srcObject = new MediaStream([track]);
        await video.play().catch(() => {});
        const vw = video.videoWidth || 640;
        const vh = video.videoHeight || 480;
        const scale = Math.min(1, 640 / vw, 480 / vh);
        const w = Math.max(1, Math.round(vw * scale));
        const h = Math.max(1, Math.round(vh * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(video, 0, 0, w, h);
          frameDataUrl = canvas.toDataURL('image/jpeg', 0.84);
        }
        video.pause();
        video.srcObject = null;
      }
      const myPid = clientParticipantId || webrtcClient.current?.participantId || currentUser.id;
      setGroupPhotoFrames((prev) => ({
        ...prev,
        [myPid]: {
          participantId: myPid,
          userId: currentUser.userId || currentUser.id,
          name: currentUser.name,
          role: currentUser.role,
          frameDataUrl,
          hasCamera: Boolean(frameDataUrl),
        },
      }));
      webrtcClient.current?.sendGroupPhotoFrame(sessionId, frameDataUrl, Boolean(frameDataUrl));
    } catch (err) {
      console.warn('[GroupPhoto] Failed to capture local frame:', err);
      webrtcClient.current?.sendGroupPhotoFrame(sessionId, null, false);
    }
  }, [isCameraOn, clientParticipantId, currentUser]);

  const captureLocalGroupPhotoFrameRef = useRef(captureLocalGroupPhotoFrame);
  useEffect(() => {
    captureLocalGroupPhotoFrameRef.current = captureLocalGroupPhotoFrame;
  }, [captureLocalGroupPhotoFrame]);

  useEffect(() => {
    if (!groupPhotoSession || groupPhotoSession.secondsLeft === null) return;
    if (groupPhotoSession.secondsLeft <= 0) {
      const sid = groupPhotoSession.sessionId;
      setGroupPhotoSession((prev) => prev ? { ...prev, secondsLeft: null, shutterFlash: true } : null);
      void captureLocalGroupPhotoFrameRef.current(sid);
      setTimeout(() => {
        setGroupPhotoSession((prev) =>
          prev && prev.sessionId === sid ? { ...prev, shutterFlash: false } : prev
        );
      }, 350);
      return;
    }
    const timer = setTimeout(() => {
      setGroupPhotoSession((prev) =>
        prev && prev.secondsLeft !== null ? { ...prev, secondsLeft: prev.secondsLeft - 1 } : prev
      );
    }, 1000);
    return () => clearTimeout(timer);
  }, [groupPhotoSession?.sessionId, groupPhotoSession?.secondsLeft]);

  const startGroupPhoto = useCallback((templateId: string = 'auditorium', countdownSec: number = 3, posePrompt: string = 'smile') => {
    const sessionId = `gp-${Date.now()}`;
    setGroupPhotoFrames({});
    webrtcClient.current?.sendGroupPhotoStart(sessionId, countdownSec, templateId, posePrompt);
  }, []);

  const shareGroupPhoto = useCallback((sessionId: string, photoDataUrl: string, templateId: string, title?: string) => {
    webrtcClient.current?.sendGroupPhotoShare(sessionId, photoDataUrl, templateId, title);
    // Also post a persistent card into the Meeting Chat so participants can view/download it anytime during the call
    const label = title || meetingInfo.roomName || 'Meeting Group Photo';
    webrtcClient.current?.sendChatMessage(`📸 Shared the Virtual Group Photo (${label})`, undefined, photoDataUrl);
    toast.success('Group photo shared with everyone & saved to Meeting Chat!');
  }, [meetingInfo.roomName]);

  const dismissSharedGroupPhoto = useCallback(() => {
    setSharedGroupPhoto(null);
  }, []);

  const __noopResumeTrack = () => {
  };

  return (
    <MeetingContext.Provider
      value={{
        participants,
        waitingUsers,
        currentUser,
        chatMessages,
        polls,
        audioPlaybackError,
        setAudioPlaybackError,
        resumeAudioPlayback,
        sharedNoteContent,
        meetingInfo,
        reactions,
        activePanel,
        hasUnreadChat,
        markChatMessageRendered,
        layoutMode,
        gridOverflowMode,
        micExempted,
        askToUnmute,
        clearChat,
        isMuted,
        isCameraOn,
        aiMessages,
        setAiMessages,
        isScreenSharing,
        screenSharePolicyMode,
        participantScreenSharePermissions,
        effectiveScreenSharePermission,
        isRecording,
        recordingStatus,
        isHandRaised,
        showLeaveDialog,
        showReactionPicker,
        showDonationModal,
        meetingDuration,
        userDuration,
        meetingStartedAt,
        clientParticipantId,
        isMobilePanelOpen,
        webrtcStatus,
        isCaptionsEnabled,
        captions,
        captionLanguage,
        translationLanguage,
        spokenLanguage,
        isVoiceTranslationEnabled,
        activeInterpretingSpeaker,
        isDonationActive,
        totalDonations,
        donationsByCurrency,
        captionSize,
        toggleMute,
        toggleCamera,
        toggleScreenShare,
        toggleRecording,
        toggleHandRaise,
        lowerHand,
        lowerAllHands,
        pinnedParticipants,
        maxPinnedParticipants: MAX_PINNED_PARTICIPANTS,
        pinParticipantForEveryone,
        unpinParticipantForEveryone,
        clearAllPinnedParticipants,
        toggleCaptions,
        toggleDonation,
        sendDonationSuccess,
        setCaptionLanguage: handleSetCaptionLanguage,
        setTranslationLanguage: handleSetTranslationLanguage,
        setSpokenLanguage: handleSetSpokenLanguage,
        setIsVoiceTranslationEnabled: handleSetIsVoiceTranslationEnabled,
        setCaptionSize,
        setActivePanel: handleSetActivePanel,
        setHasUnreadChat,
        setLayoutMode,
        setGridOverflowMode,
        sendMessage,
        sendReaction,
        votePoll,
        endPoll,
        createPoll,
        updateSharedNote,
        setShowLeaveDialog,
        setShowReactionPicker,
        setShowDonationModal,
        setIsMobilePanelOpen,
        admitUser,
        denyUser,
        admitAllUsers,
        denyAllUsers,
        kickUser,
        setScreenSharePolicy,
        setParticipantScreenSharePermission,
        stopParticipantScreenShare,
        stopAllParticipantScreenShares,
        changeUserRole,
        forceMuteUser,
        forceVideoOffUser,
        updateRoomSettings,
        roomSettings,
        qaMessages,
        askQuestion: (question: string, isAnonymous: boolean) => webrtcClient.current?.askQuestion(question, isAnonymous),
        upvoteQuestion: (questionId: string) => webrtcClient.current?.upvoteQuestion(questionId),
        answerQuestion: (questionId: string, answerText: string) => webrtcClient.current?.answerQuestion(questionId, answerText),
        deleteQuestion: (questionId: string) => webrtcClient.current?.deleteQuestion(questionId),
        endMeetingForAll,
        leaveMeeting,
        retryConnection,
        broadcastECinema,
        eCinemaLink,
        ecinemaAction,
        sendECinemaAction,
        devices,
        selectedDevices,
        switchDevice,
        isAINoiseSuppressionEnabled,
        toggleAINoiseSuppression: async (enable: boolean) => {
          try {
            const loadingToast = toast.loading(enable ? "Initializing AI Noise Suppression..." : "Disabling AI Noise Suppression...");
            const newTrack = await webrtcClient.current?.setAINoiseSuppression(enable);
            
            if (newTrack) {
              localAudioTrackRef.current = newTrack;
              setParticipants((prev) =>
                prev.map((p) =>
                  p.id === currentUser.id ? { ...p, audioTrack: newTrack } : p
                )
              );
            }

            setIsAINoiseSuppressionEnabled(enable);
            toast.dismiss(loadingToast);
            if (enable) {
              toast.success("AI Noise Suppression is active. Background sounds will be muted.");
            } else {
              toast.info("Reverted to basic noise suppression.");
            }
          } catch (e) {
            console.error("Failed to toggle AI Noise Suppression", e);
            toast.error("Failed to apply AI noise suppression.");
            setIsAINoiseSuppressionEnabled(false);
          }
        },
        isHDVideoEnabled,
        setIsHDVideoEnabled: updateHDVideo,
        isWidescreenEnabled,
        setIsWidescreenEnabled: updateWidescreen,
        isMirrorVideoEnabled,
        setIsMirrorVideoEnabled: updateMirrorVideo,
        isOriginalRatioEnabled,
        setIsOriginalRatioEnabled: updateOriginalRatio,
        isLowBandwidthEnabled,
        setIsLowBandwidthEnabled: updateLowBandwidth,
        isAudioOnlyModeEnabled,
        setIsAudioOnlyModeEnabled: updateAudioOnlyMode,
        isAlwaysMuteOnJoin,
        setIsAlwaysMuteOnJoin: updateAlwaysMute,
        
        roomFeatureFlags,

        vbMode,
        vbImageUrl,
        handleVbSelect: async function handleVbSelectFn(mode: 'none' | 'blur' | 'image', imageUrl?: string) {
          setVbMode(mode);
          setVbImageUrl(imageUrl);
          try {
            localStorage.setItem("mtg_vb", JSON.stringify({ mode, image: imageUrl }));
          } catch (e) {
            console.error("Failed to save virtual background to localStorage", e);
            if (e instanceof DOMException && e.name === 'QuotaExceededError') {
               toast.error("Image too large to save permanently. It will apply for this session only.");
            }
          }
          if (isCameraOn && webrtcClient.current) {
            webrtcClient.current.onVbDegraded = (severity) => {
              if (severity === 'warning' && mode === 'image') {
                toast.warning("Virtual background is slowing this device. Degraded to basic blur.");
                handleVbSelectFn('blur');
              } else {
                toast.error("Virtual background may slow this device. We switched to normal video for better meeting quality.");
                setVbMode('none');
                setVbImageUrl(undefined);
                localStorage.setItem("mtg_vb", JSON.stringify({ mode: 'none' }));
                webrtcClient.current?.setVirtualBackground('none').then(track => {
                  if (track) {
                    localCameraTrackRef.current = track;
                    setParticipants(prev => prev.map(p => 
                      p.id === currentUser.id ? { ...p, videoTrack: track } : p
                    ));
                  }
                });
              }
            };
            const track = await webrtcClient.current.setVirtualBackground(mode, imageUrl);
            if (track) {
              localCameraTrackRef.current = track;
              setParticipants(prev => prev.map(p => 
                p.id === currentUser.id ? { ...p, videoTrack: track } : p
              ));
            }
          }
        },
        outputVolume,
        setOutputVolume,
        logoutUrl,
        pauseRemoteVideo,
        resumeRemoteVideo,
        syncRemoteVideoVisibility,
        micError,
        setMicError,
        camError,
        setCamError,
        webrtcClientRef: webrtcClient,
        isRecorderMode,
        playNotificationSound,
        pingParticipant,
        degradationStage,
        degradationReason,
        hasUnconfirmedRemoteVideo:
          webrtcStatus === 'connected' &&
          degradationStage === 'normal' &&
          !currentUser.audioOnlyMode &&
          participants.some((p) => {
            const isSelfTile =
              p.id === currentUser.id ||
              (!!p.userId && !!currentUser.userId && p.userId === currentUser.userId) ||
              (!!clientParticipantId && (p.id === clientParticipantId || p.userId === clientParticipantId));
            if (isSelfTile || !p.isCameraOn || p.audioOnlyMode) return false;
            const paintState = remoteVideoPaintStates[p.id];
            return paintState === 'recovering' || paintState === 'stalled' || p.networkQuality === 'reconnecting';
          }),
        reportRemoteVideoPaintState,
        enterTranscriptOnlyMode,
        exitTranscriptOnlyMode,
        exitAudioOnlyMode,
        catchUpSummary,
        dismissCatchUpSummary,
        totalParticipantCount,
        isLargeRoomRosterTruncated,
        queriedParticipants,
        queriedParticipantsTotal,
        queryParticipants,
        idleWarningCountdown,
        confirmStillHere,
        sleepDisconnectReason,
        showGroupPhotoModal,
        setShowGroupPhotoModal,
        groupPhotoSession,
        groupPhotoFrames,
        sharedGroupPhoto,
        dismissSharedGroupPhoto,
        startGroupPhoto,
        shareGroupPhoto,
      }}
    >
      <GlobalAudioRenderer 
        participants={participants} 
        currentUserId={currentUser.id} 
        outputVolume={outputVolume} 
        duckedSpeakerIds={duckedSpeakerIds}
        setAudioPlaybackError={setAudioPlaybackError}
        isLocalIdentifier={isLocalIdentifier}
        isLocalCapture={isLocalCapture}
      />
      {idleWarningCountdown !== null && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="bg-[var(--mt-bg-elevated,#18181b)] border border-[var(--mt-border,#27272a)] rounded-2xl p-6 max-w-md w-full shadow-2xl flex flex-col gap-4 text-[var(--mt-text,#fafafa)]">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold">Are you still there?</h3>
              <span className="px-2.5 py-1 rounded-full bg-amber-500/20 text-amber-400 text-xs font-bold">
                {idleWarningCountdown}s
              </span>
            </div>
            <p className="text-sm text-[var(--mt-text-muted,#a1a1aa)]">
              You have been alone and inactive in this meeting room. To save resources and protect your microphone privacy, you will automatically leave in {idleWarningCountdown} seconds.
            </p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                onClick={() => {
                  setIdleWarningCountdown(null);
                  leaveMeeting();
                  setWebrtcStatus('ended');
                }}
                className="px-4 py-2 rounded-lg text-xs font-medium border border-[var(--mt-border,#27272a)] hover:bg-white/5 transition-colors"
              >
                Leave Now
              </button>
              <button
                onClick={confirmStillHere}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-brand-green hover:bg-brand-green/90 text-white transition-colors"
              >
                I&apos;m Still Here
              </button>
            </div>
          </div>
        </div>
      )}
      {sleepDisconnectReason !== null && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
          <div className="bg-[var(--mt-bg-elevated,#18181b)] border border-[var(--mt-border,#27272a)] rounded-2xl p-6 max-w-md w-full shadow-2xl flex flex-col gap-4 text-[var(--mt-text,#fafafa)]">
            <h3 className="text-lg font-semibold">
              {sleepDisconnectReason === 'new_meeting_instance' ? 'A New Meeting Session Has Started' : 'Disconnected While Device Was Asleep'}
            </h3>
            <p className="text-sm text-[var(--mt-text-muted,#a1a1aa)]">
              {sleepDisconnectReason === 'new_meeting_instance'
                ? 'Your previous meeting session ended while you were away, and a new session is now active in this room. Rejoin to connect your microphone and audio cleanly.'
                : 'Your device was asleep or offline for an extended period, so your session was paused to protect your privacy and prevent muted/broken audio.'}
            </p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                onClick={() => {
                  setSleepDisconnectReason(null);
                  window.location.reload();
                }}
                className="px-5 py-2.5 rounded-lg text-xs font-semibold bg-brand-green hover:bg-brand-green/90 text-white transition-colors"
              >
                Rejoin Meeting Now
              </button>
            </div>
          </div>
        </div>
      )}
      {children}
    </MeetingContext.Provider>
  );
}

interface AudioSlot {
  participantId: string | null;
  lastActive: number;
}

const MAX_AUDIO_SLOTS = process.env.NEXT_PUBLIC_MAX_AUDIO_SLOTS ? parseInt(process.env.NEXT_PUBLIC_MAX_AUDIO_SLOTS, 10) : 8;

function GlobalAudioRenderer({ 
  participants, 
  currentUserId, 
  outputVolume, 
  duckedSpeakerIds,
  setAudioPlaybackError,
  isLocalIdentifier,
  isLocalCapture
}: { 
  participants: Participant[]; 
  currentUserId: string; 
  outputVolume: number; 
  duckedSpeakerIds?: Set<string>;
  setAudioPlaybackError: (val: boolean) => void;
  isLocalIdentifier?: (id?: string | null) => boolean;
  isLocalCapture?: (track?: MediaStreamTrack | null) => boolean;
}) {
  const { selectedDevices, meetingInfo } = useMeeting();
  
  const isLocal = useCallback((p: Participant) => {
    return (
      p.id === currentUserId || 
      p.userId === currentUserId || 
      (isLocalIdentifier ? isLocalIdentifier(p.id) || (!!p.userId && isLocalIdentifier(p.userId)) : false)
    );
  }, [currentUserId, isLocalIdentifier]);

  const audioParticipants = useMemo(() => {
    if (meetingInfo?.roomType === 'webinar') {
      return participants.filter(p => p.role === 'host' || p.role === 'co-host' || p.role === 'presenter');
    }
    return participants;
  }, [participants, meetingInfo?.roomType]);

  const [slots, setSlots] = useState<AudioSlot[]>(
    Array(MAX_AUDIO_SLOTS).fill(null).map(() => ({ participantId: null, lastActive: 0 }))
  );

  const [blockedAudioSlots, setBlockedAudioSlots] = useState<Map<string, boolean>>(new Map());

  const handlePlaybackErrorChange = useCallback((key: string, hasError: boolean) => {
    setBlockedAudioSlots(prev => {
      const next = new Map(prev);
      if (hasError) {
        next.set(key, true);
      } else {
        next.delete(key);
      }
      return next;
    });
  }, []);

  useEffect(() => {
    setAudioPlaybackError(blockedAudioSlots.size > 0);
  }, [blockedAudioSlots, setAudioPlaybackError]);

  useEffect(() => {
    setSlots(prevSlots => {
      let newSlots = [...prevSlots];
      const now = Date.now();
      let changed = false;

      const currentParticipantIds = new Set(audioParticipants.filter(p => p.audioTrack && !isLocal(p)).map(p => p.id));
      
      // 1. Remove participants that left the room or don't have an audioTrack anymore
      for (let i = 0; i < MAX_AUDIO_SLOTS; i++) {
        if (newSlots[i].participantId && !currentParticipantIds.has(newSlots[i].participantId!)) {
          newSlots[i] = { participantId: null, lastActive: 0 };
          changed = true;
        }
      }

      // 2. Update lastActive for anyone currently speaking
      const speakingIds = new Set(audioParticipants.filter(p => p.audioTrack && !isLocal(p) && p.isSpeaking).map(p => p.id));
      for (let i = 0; i < MAX_AUDIO_SLOTS; i++) {
        if (newSlots[i].participantId && speakingIds.has(newSlots[i].participantId!)) {
          if (newSlots[i].lastActive !== now) {
             newSlots[i] = { ...newSlots[i], lastActive: now };
             changed = true;
          }
        }
      }

      // 3. Assign tracks to empty slots or evict oldest silent participant
      const allAudioParticipants = audioParticipants.filter(p => p.audioTrack && !isLocal(p));
      
      // Sort candidates: Speakers first, then Hosts/Presenters, then others
      const candidates = [...allAudioParticipants].sort((a, b) => {
         if (a.isSpeaking && !b.isSpeaking) return -1;
         if (!a.isSpeaking && b.isSpeaking) return 1;
         
         const aIsHost = a.role === 'host' || a.role === 'co-host' || a.role === 'presenter';
         const bIsHost = b.role === 'host' || b.role === 'co-host' || b.role === 'presenter';
         if (aIsHost && !bIsHost) return -1;
         if (!aIsHost && bIsHost) return 1;
         return 0;
      });

      for (const p of candidates) {
        // Is p already in a slot?
        if (newSlots.some(s => s.participantId === p.id)) {
           continue; 
        }

        // Try to find an empty slot
        const emptySlotIndex = newSlots.findIndex(s => s.participantId === null);
        if (emptySlotIndex !== -1) {
           newSlots[emptySlotIndex] = { participantId: p.id, lastActive: p.isSpeaking ? now : 0 };
           changed = true;
           continue;
        }

        // No empty slots. If p is NOT speaking, we don't force an eviction.
        if (!p.isSpeaking) continue;

        // p IS speaking, we must evict someone! Find the slot with the lowest "warmth" weight.
        let victimIndex = -1;
        let lowestWeight = Infinity;
        
        for (let i = 0; i < MAX_AUDIO_SLOTS; i++) {
          const slot = newSlots[i];
          const slotParticipant = allAudioParticipants.find(ap => ap.id === slot.participantId);
          
          let weight = slot.lastActive; 
          
          if (slotParticipant && (slotParticipant.role === 'host' || slotParticipant.role === 'co-host' || slotParticipant.role === 'presenter')) {
             weight += 10000000; // High immunity for VIPs
          }
          if (slotParticipant?.isSpeaking) {
             weight += 50000000; // Almost impossible to evict an active speaker
          }
          
          if (weight < lowestWeight) {
             lowestWeight = weight;
             victimIndex = i;
          }
        }

        // Only evict if the victim is not currently speaking (or if we strictly must, which means all 8 are speaking)
        if (victimIndex !== -1) {
           newSlots[victimIndex] = { participantId: p.id, lastActive: now };
           changed = true;
        }
      }

      return changed ? newSlots : prevSlots;
    });
  }, [audioParticipants, isLocal]);

  return (
    <>
      {/* Render the 8 fixed warm pool slots */}
      {slots.map((slot, index) => {
        const participant = slot.participantId ? audioParticipants.find(p => p.id === slot.participantId) : null;
        const participantIsLocal = !participant || isLocal(participant);
        const isDucked = !!(
          participant &&
          duckedSpeakerIds &&
          (duckedSpeakerIds.has(participant.userId) || duckedSpeakerIds.has(participant.id))
        );
        const effectiveSlotVolume = isDucked ? Math.max(5, Math.round(outputVolume * 0.15)) : outputVolume;
        return (
          <AudioRenderer 
            key={`pool-slot-${index}`}
            slotId={`pool-slot-${index}`}
            track={participant?.audioTrack} 
            isLocal={participantIsLocal} 
            audioOutput={selectedDevices.audioOutput} 
            outputVolume={effectiveSlotVolume} 
            setAudioPlaybackError={setAudioPlaybackError}
            isLocalCapture={isLocalCapture}
            onPlaybackErrorChange={handlePlaybackErrorChange}
          />
        );
      })}
      
      {/* Screen share audio is rendered separately as there's usually only 1 */}
      {audioParticipants.filter(p => p.screenAudioTrack && !isLocal(p)).map(p => (
        <AudioRenderer 
          key={`screen-audio-${p.id}`} 
          slotId={`screen-audio-${p.id}`}
          track={p.screenAudioTrack} 
          isLocal={false} 
          audioOutput={selectedDevices.audioOutput} 
          outputVolume={outputVolume} 
          setAudioPlaybackError={setAudioPlaybackError}
          isLocalCapture={isLocalCapture}
          onPlaybackErrorChange={handlePlaybackErrorChange}
        />
      ))}
    </>
  );
}

export function AudioRenderer({ 
  track, 
  isLocal, 
  slotId,
  audioOutput, 
  outputVolume, 
  setAudioPlaybackError,
  isLocalCapture,
  onPlaybackErrorChange
}: { 
  track?: MediaStreamTrack | null; 
  isLocal: boolean; 
  slotId?: string;
  audioOutput: string; 
  outputVolume: number; 
  setAudioPlaybackError: (val: boolean) => void;
  isLocalCapture?: (track?: MediaStreamTrack | null) => boolean;
  onPlaybackErrorChange?: (key: string, hasError: boolean) => void;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const assignmentGenRef = useRef<number>(0);
  const setAudioPlaybackErrorRef = useRef(setAudioPlaybackError);
  const onPlaybackErrorChangeRef = useRef(onPlaybackErrorChange);
  setAudioPlaybackErrorRef.current = setAudioPlaybackError;
  onPlaybackErrorChangeRef.current = onPlaybackErrorChange;

  const applyAudioSink = async (el: HTMLAudioElement, sinkId: string) => {
    if (sinkId && typeof (el as any).setSinkId === "function") {
      try {
        await (el as any).setSinkId(sinkId);
      } catch (e) {
        console.warn("Failed to set audio output device, falling back to default:", e);
        try {
          await (el as any).setSinkId("");
        } catch (fallbackErr) {
          console.error("Fallback to default audio device also failed", fallbackErr);
        }
      }
    }
  };

  const volumeRef = useRef(outputVolume);
  useEffect(() => {
    volumeRef.current = outputVolume;
    if (audioRef.current) {
      audioRef.current.muted = isLocal || outputVolume === 0;
      audioRef.current.volume = outputVolume / 100;
    }
  }, [outputVolume, isLocal]);

  useEffect(() => {
    if (audioRef.current) {
      applyAudioSink(audioRef.current, audioOutput);
    }
  }, [audioOutput]);

  const isLocalTrack = isLocal || (track ? (isLocalCapture ? isLocalCapture(track) : false) : false);

  useEffect(() => {
    assignmentGenRef.current += 1;
    const currentGen = assignmentGenRef.current;
    const errorKey = `${track?.id || 'none'}:${slotId || 'default'}:${currentGen}`;

    if (isLocalTrack || !track) {
      if (audioRef.current) {
        audioRef.current.srcObject = null;
        audioRef.current.muted = true;
      }
      onPlaybackErrorChangeRef.current?.(errorKey, false);
      return;
    }

    if (audioRef.current && track && !isLocalTrack) {
      // Reconcile mute state: explicitly restore unmuted state for verified remote track (R3)
      audioRef.current.muted = (volumeRef.current === 0);
      audioRef.current.volume = volumeRef.current / 100;

      if (audioRef.current.srcObject) {
        const stream = audioRef.current.srcObject as MediaStream;
        if (stream.getAudioTracks()[0] !== track) {
          audioRef.current.srcObject = new MediaStream([track]);


        }
      } else {
        audioRef.current.srcObject = new MediaStream([track]);
      }
      
      let retryTimer: ReturnType<typeof setTimeout> | null = null;
      let abortRetryCount = 0;
      const MAX_ABORT_RETRIES = 3;

      const attemptPlay = () => {
        if (!audioRef.current || !track || isLocalTrack || assignmentGenRef.current !== currentGen) return;
        audioRef.current.play().then(() => {
          abortRetryCount = 0;
          if (assignmentGenRef.current === currentGen) {
            setAudioPlaybackErrorRef.current(false);
            onPlaybackErrorChangeRef.current?.(errorKey, false);
          }
        }).catch((e) => {
          if (assignmentGenRef.current !== currentGen) return;
          if (e.name === 'AbortError') {
            if (abortRetryCount < MAX_ABORT_RETRIES) {
              abortRetryCount += 1;
              if (retryTimer) clearTimeout(retryTimer);
              retryTimer = setTimeout(() => {
                retryTimer = null;
                attemptPlay();
              }, 150);
            }
          } else if (e.name === 'NotAllowedError') {
            console.warn("Autoplay blocked for global audio:", e);
            if (retryTimer) clearTimeout(retryTimer);
            retryTimer = setTimeout(() => {
              retryTimer = null;
              if (!audioRef.current || assignmentGenRef.current !== currentGen) return;
              // Retry play() on THIS blocked element rather than assuming another playing element means this one succeeded
              audioRef.current.play().then(() => {
                if (assignmentGenRef.current === currentGen) {
                  setAudioPlaybackErrorRef.current(false);
                  onPlaybackErrorChangeRef.current?.(errorKey, false);
                }
              }).catch(() => {
                if (assignmentGenRef.current !== currentGen) return;
                const anyPlaying = Array.from(document.querySelectorAll('audio[data-participant-audio="true"]'))
                  .some(a => !(a as HTMLAudioElement).paused);
                if (!anyPlaying) {
                  setAudioPlaybackErrorRef.current(true);
                  onPlaybackErrorChangeRef.current?.(errorKey, true);
                } else {
                  setAudioPlaybackErrorRef.current(false);
                  onPlaybackErrorChangeRef.current?.(errorKey, false);
                }
              });
            }, 300);
          } else {
            console.warn("Global audio play failed:", e);
          }
        });
      };

      attemptPlay();

      const onPause = () => {
        if (audioRef.current && track && !isLocalTrack && audioRef.current.srcObject) {
          console.log("Audio paused unexpectedly, attempting to resume...");
          attemptPlay();
        }
      };

      const handleVisibility = () => {
        if (document.visibilityState === 'visible' && audioRef.current && track && !isLocalTrack) {
          console.log("App returned to foreground, resuming audio...");
          attemptPlay();
        }
      };

      const audioEl = audioRef.current;
      audioEl.addEventListener('pause', onPause);
      document.addEventListener('visibilitychange', handleVisibility);
      window.addEventListener('pageshow', handleVisibility);

      return () => {
        if (retryTimer) clearTimeout(retryTimer);
        if (audioEl) audioEl.removeEventListener('pause', onPause);
        document.removeEventListener('visibilitychange', handleVisibility);
        window.removeEventListener('pageshow', handleVisibility);
        onPlaybackErrorChangeRef.current?.(errorKey, false);
      };
    }
  }, [track, isLocalTrack, slotId]);

  return <audio data-participant-audio="true" ref={audioRef} autoPlay playsInline muted={isLocalTrack || outputVolume === 0} style={{ display: 'none' }} />;
}
