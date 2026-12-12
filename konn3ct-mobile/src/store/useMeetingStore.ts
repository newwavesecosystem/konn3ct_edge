import { create } from 'zustand';
import { APP_CONFIG } from '../config/appConfig';
import { detectDeviceCaptionLanguages } from '../utils/localeLanguage';

const INITIAL_CAPTION_LANGS = detectDeviceCaptionLanguages();

export interface ChatMessage {
  id: string;
  userId: string;
  name: string;
  message: string;
  timestamp: string;
  isPrivate?: boolean;
  fileUrl?: string;
}

export interface Poll {
  id: string;
  question: string;
  options: { id: string; text: string; votes: number; votedBy?: { userId: string; name: string }[] }[];
  votedOptionId?: string;
  isActive: boolean;
}

export interface PinnedParticipantEntry {
  userId: string;
  participantId: string;
  pinnedAt: number;
  pinnedBy: string;
}

export const MAX_GLOBAL_PINNED_PARTICIPANTS = 6;

export interface Participant {
  userId: string;
  participantId?: string;  // session-level routing ID used by signal server for private messages
  name: string;
  role: string;
  isMobile?: boolean;
  status?: 'active' | 'waiting';
  isHandRaised?: boolean;
  handRaisedAt?: number | null;
  isSpeaking?: boolean;
  isMuted?: boolean;
  isCameraOn?: boolean;
  isScreenSharing?: boolean;
  audioOnlyMode?: boolean;
  videoSuspendedReason?: 'network' | 'user_off' | 'network_auto' | 'low_bandwidth_mode' | null;
  networkQuality?: 'good' | 'unstable_network' | 'poor_network' | 'reconnecting';
  degradationMode?: 'normal' | 'audio_only' | 'transcript_only' | 'reconnecting' | 'disconnected';
  audioConnectionStatus?: 'connected' | 'connecting' | 'reconnecting' | 'failed' | 'muted';
  isRecorder?: boolean;
  isSystemParticipant?: boolean;
  isBot?: boolean;
}

/**
 * Returns true if the participant is an internal bot, recorder, or system entity.
 * Matches Web frontend/lib/participants.ts.
 */
export function isSystemParticipant(p: Partial<Participant> | any): boolean {
  if (!p) return false;
  const role = String(p.role || '').toLowerCase().trim();
  const name = String(p.name || '').toLowerCase().trim();
  const id = String(p.id || p.participantId || '').toLowerCase().trim();
  const userId = String(p.userId || '').toLowerCase().trim();

  if (
    role === 'recorder' ||
    role === 'bot' ||
    p.isRecorder === true ||
    p.isSystemParticipant === true ||
    p.isBot === true ||
    id === 'bot_recorder' ||
    userId === 'bot_recorder' ||
    id.startsWith('recorder_') ||
    userId.startsWith('recorder_') ||
    id.startsWith('bot_') ||
    userId.startsWith('bot_') ||
    name.includes('recordingbot') ||
    name.includes('recorder_bot') ||
    name === 'recorder bot' ||
    name === 'recording bot' ||
    name.includes('recorder')
  ) {
    return true;
  }

  const hasGenericBotName =
    !name ||
    name === 'guest' ||
    name === 'bot' ||
    name.startsWith('bot_') ||
    name.startsWith('bot ') ||
    name.includes('recording');

  if (
    hasGenericBotName &&
    (role === 'bot' || p.isBot === true || id.startsWith('bot_') || userId.startsWith('bot_'))
  ) {
    return true;
  }

  return false;
}

/**
 * Canonical selector for visible human participants in meeting surfaces (excludes bots/recorders).
 */
export function getVisibleHumanParticipants<T = Participant>(participants: T[]): T[] {
  if (!Array.isArray(participants)) return [];
  return participants.filter((p) => !isSystemParticipant(p));
}

export interface Reaction {
  id: string;
  userId: string;
  name: string;
  emoji: string;
  timestamp: number;
}

export interface CaptionMessage {
  userId: string;
  name: string;
  text: string;
  originalText?: string;
  lang?: string;
  isFinal: boolean;
  timestamp: number;
}

export interface QAMessage {
  id: string;
  userId: string;
  name: string;
  question: string;
  isAnonymous?: boolean;
  upvotes: number;
  upvotedBy?: string[];
  answer?: string;
  answeredBy?: string;
  createdAt?: string;
}

export interface CatchUpSummary {
  bullets: string[];
  mentionedYou: boolean;
  mentionSnippets: string[];
  utteranceCount: number;
  awayDurationSec: number;
  sinceTimestamp: number;
}

/** Reconnection state machine states */
export type ConnectionState =
  | 'connected'
  | 'temporarily_disconnected'
  | 'reconnecting'
  | 'recovering_media'
  | 'reconnected'
  | 'failed';

export interface AIChatMessage {
  id: string;
  role: 'user' | 'ai';
  content: string;
  timestamp: number;
}

const DEFAULT_AI_WELCOME_MESSAGE: AIChatMessage = {
  id: 'ai-welcome',
  role: 'ai',
  content:
    "Hi! I'm Konn3ct AI. Ask me anything about this meeting — summaries, action items, or whether your name was mentioned.",
  timestamp: 0,
};

/** All possible side-panel panes (includes 'manage' for host controls) */
export type ActivePane =
  | 'none' | 'chat' | 'participants' | 'polls' | 'settings'
  | 'streaming' | 'whiteboard' | 'docs' | 'donation' | 'manage' | 'security' | 'qa' | 'ai';

let consecutiveShrinkSnapshots = 0;

export function getParticipantIdentityKey(userId?: string): string {
  if (!userId) return 'guest:unknown';
  if (
    userId.startsWith('guest-') ||
    userId.startsWith('guest_') ||
    userId.startsWith('anon-') ||
    userId.startsWith('anon_')
  ) {
    const cleanId = userId.replace(/^(guest[-_]|anon[-_])/, '');
    return `guest:${cleanId}`;
  }
  return `user:${userId}`;
}

interface MeetingState {
  chatMessages: ChatMessage[];
  polls: Poll[];
  participants: Participant[];
  waitingRoom: Participant[];
  reactions: Reaction[];
  captions: CaptionMessage[];
  unreadChatCount: number;
  
  currentUserRole: string | null;
  currentUserId: string | null;
  currentParticipantId: string | null;
  isHost: boolean;
  isHandRaisedLocally: boolean;
  isLocalUserSpeaking: boolean;
  screenSharingUserId: string | null;

  /** Reconnection lifecycle state */
  connectionState: ConnectionState;
  /** Whether the host has locked chat for non-privileged participants */
  chatLocked: boolean;
  micLocked: boolean;
  videoLocked: boolean;
  bypassWaitingRoom: boolean;

  /** Synchronized timer & adaptive survival states */
  roomName: string | null;
  brandingImage: string | null;
  meetingStartedAt: number | null;
  degradationStage: 'normal' | 'audio_only' | 'transcript_only' | 'disconnected';
  degradationReason: string | null;
  catchUpSummary: CatchUpSummary | null;
  sleepDisconnectReason: 'sleep_timeout' | 'new_meeting_instance' | null;

  /** Screen share governance & moderation */
  screenSharePolicyMode: 'EVERYONE' | 'HOSTS_ONLY' | 'SELECTED';
  participantScreenSharePermissions: Record<string, 'DEFAULT' | 'ALLOW' | 'BLOCK'>;
  micExempted: boolean;
  askToUnmuteHostName: string | null;

  /** Large room roster scaling */
  totalParticipantCount: number;
  isLargeRoomRosterTruncated: boolean;
  queriedParticipants: Participant[] | null;
  queriedParticipantsTotal: number;

  /** Camera facing state (true = front/selfie mirrored, false = back/environment unmirrored) */
  isFrontCamera: boolean;

  /** Captions & collaboration panels */
  isCaptionsEnabled: boolean;
  captionLanguage: string;
  translationLanguage: string;
  spokenLanguage: string;
  isVoiceTranslationEnabled: boolean;
  activeInterpretingSpeaker: string | null;
  sharedNoteContent: string;
  qaMessages: QAMessage[];
  aiMessages: AIChatMessage[];
  eCinemaLink: string | null;
  ecinemaAction: { action: 'play' | 'pause'; time?: number } | null;
  isDonationActive: boolean;
  totalDonations: number;

  /** Virtual Group Photograph state */
  groupPhotoCountdown: {
    sessionId: string;
    countdownSec: number;
    secondsLeft: number | null;
    templateId: string;
    initiatedByName?: string;
  } | null;
  sharedGroupPhoto: {
    sessionId: string;
    photoDataUrl: string;
    templateId: string;
    title?: string;
    sharedBy?: string;
    timestamp: number;
  } | null;

  /** Globally pinned participants (up to 6, controlled by Host & Co-Host) */
  pinnedParticipants: PinnedParticipantEntry[];

  // Active UI Panes
  activePane: ActivePane;
  theme: 'sage' | 'midnight';
  
  // Actions
  setCurrentUser: (userId: string, role: string) => void;
  setCurrentParticipantId: (participantId: string | null) => void;
  addChatMessage: (msg: ChatMessage) => void;
  setChatHistory: (msgs: ChatMessage[]) => void;
  clearChatMessages: () => void;
  addReaction: (reaction: Reaction) => void;
  removeReaction: (id: string) => void;
  setPolls: (polls: Poll[]) => void;
  addPoll: (poll: Poll) => void;
  updatePollVote: (pollId: string, optionId: string, voter?: { userId: string; name: string }) => void;
  endPoll: (pollId: string) => void;
  setParticipants: (participants: Participant[]) => void;
  setParticipantsWithGuard: (
    participants: Participant[],
    meta?: { totalParticipantCount?: number; isLargeRoomRosterTruncated?: boolean }
  ) => void;
  addParticipant: (participant: Participant) => void;
  removeParticipant: (userId: string) => void;
  updateParticipantHandRaise: (userId: string, isRaised: boolean, participantId?: string, handRaisedAt?: number | null) => void;
  setPinnedParticipants: (pinned: PinnedParticipantEntry[]) => void;
  updateParticipantSpeaking: (userIds: string[], participantIds?: string[]) => void;
  updateParticipantMuteState: (userId: string, isMuted: boolean, participantId?: string) => void;
  updateParticipantCameraState: (
    userId: string,
    isCameraOn: boolean,
    participantId?: string,
    audioOnlyMode?: boolean,
    videoSuspendedReason?: 'network' | 'user_off' | 'network_auto' | 'low_bandwidth_mode' | null
  ) => void;
  updateParticipantNetworkQuality: (
    userId: string,
    quality: 'good' | 'unstable_network' | 'poor_network' | 'reconnecting',
    participantId?: string,
    degradationMode?: string
  ) => void;
  updateParticipantAudioConnectionStatus: (
    userId: string,
    status: 'connected' | 'connecting' | 'reconnecting' | 'failed' | 'muted',
    participantId?: string
  ) => void;
  updateParticipantRole: (userId: string, newRole: string, participantId?: string) => void;
  setIsHandRaisedLocally: (isRaised: boolean) => void;
  addWaitingRoomUser: (user: Participant) => void;
  removeWaitingRoomUser: (userId: string) => void;
  clearWaitingRoom: () => void;
  setWaitingRoom: (users: Participant[]) => void;
  setActivePane: (pane: ActivePane) => void;
  setTheme: (theme: 'sage' | 'midnight') => void;
  setCaptions: (updater: (curr: CaptionMessage[]) => CaptionMessage[]) => void;
  setScreenSharing: (userId: string | null) => void;
  setConnectionState: (state: ConnectionState) => void;
  setChatLocked: (locked: boolean) => void;
  setRoomSettings: (settings: Partial<{ micLocked: boolean; videoLocked: boolean; chatLocked: boolean; bypassWaitingRoom: boolean }>) => void;
  setRoomName: (roomName: string | null) => void;
  setBrandingImage: (brandingImage: string | null) => void;
  setMeetingStartedAt: (ts: number | null) => void;
  setDegradationStage: (
    stage: 'normal' | 'audio_only' | 'transcript_only' | 'disconnected',
    reason?: string | null
  ) => void;
  setCatchUpSummary: (summary: CatchUpSummary | null) => void;
  setSleepDisconnectReason: (reason: 'sleep_timeout' | 'new_meeting_instance' | null) => void;
  setScreenSharePolicyMode: (mode: 'EVERYONE' | 'HOSTS_ONLY' | 'SELECTED') => void;
  setParticipantScreenSharePermissionState: (
    targetId: string,
    permission: 'DEFAULT' | 'ALLOW' | 'BLOCK',
    allPerms?: Record<string, 'DEFAULT' | 'ALLOW' | 'BLOCK'>
  ) => void;
  setParticipantScreenSharePermission: (
    targetId: string,
    permission: 'DEFAULT' | 'ALLOW' | 'BLOCK',
    allPerms?: Record<string, 'DEFAULT' | 'ALLOW' | 'BLOCK'>
  ) => void;
  setMicExempted: (exempted: boolean) => void;
  setAskToUnmuteHostName: (hostName: string | null) => void;
  setQueriedParticipants: (participants: Participant[] | null, total?: number) => void;
  setIsFrontCamera: (isFrontCamera: boolean) => void;
  setIsCaptionsEnabled: (enabled: boolean) => void;
  toggleCaptions: () => void;
  setCaptionLanguage: (lang: string) => void;
  setTranslationLanguage: (lang: string) => void;
  setSpokenLanguage: (lang: string) => void;
  setIsVoiceTranslationEnabled: (enabled: boolean) => void;
  setActiveInterpretingSpeaker: (speaker: string | null) => void;
  setSharedNoteContent: (content: string) => void;
  setQaMessages: (msgs: QAMessage[]) => void;
  addAiMessage: (msg: AIChatMessage) => void;
  clearAiMessages: () => void;
  handleQaUpdated: (msg: { action: string; message?: QAMessage; questionId?: string }) => void;
  setECinemaLink: (link: string | null) => void;
  setEcinemaAction: (action: { action: 'play' | 'pause'; time?: number } | null) => void;
  setIsDonationActive: (active: boolean) => void;
  addDonationAmount: (amount: number) => void;
  setGroupPhotoCountdown: (
    countdown: {
      sessionId: string;
      countdownSec: number;
      secondsLeft: number | null;
      templateId: string;
      initiatedByName?: string;
    } | null
  ) => void;
  setSharedGroupPhoto: (
    photo: {
      sessionId: string;
      photoDataUrl: string;
      templateId: string;
      title?: string;
      sharedBy?: string;
      timestamp: number;
    } | null
  ) => void;
  reset: () => void;
}

export const useMeetingStore = create<MeetingState>((set) => ({
  chatMessages: [],
  polls: [],
  participants: [],
  waitingRoom: [],
  reactions: [],
  captions: [],
  unreadChatCount: 0,
  activePane: 'none',
  theme: 'sage',
  currentUserRole: null,
  currentUserId: null,
  currentParticipantId: null,
  isHost: false,
  isHandRaisedLocally: false,
  isLocalUserSpeaking: false,
  connectionState: 'connected',
  chatLocked: false,
  micLocked: false,
  videoLocked: false,
  bypassWaitingRoom: false,
  screenSharingUserId: null,
  meetingStartedAt: null,
  roomName: null,
  brandingImage: null,
  degradationStage: 'normal',
  degradationReason: null,
  catchUpSummary: null,
  sleepDisconnectReason: null,
  screenSharePolicyMode: 'EVERYONE',
  participantScreenSharePermissions: {},
  micExempted: false,
  askToUnmuteHostName: null,
  totalParticipantCount: 0,
  isLargeRoomRosterTruncated: false,
  queriedParticipants: null,
  queriedParticipantsTotal: 0,
  isFrontCamera: true,
  isCaptionsEnabled: false,
  captionLanguage: 'en-US',
  translationLanguage: INITIAL_CAPTION_LANGS.translationLanguage,
  spokenLanguage: INITIAL_CAPTION_LANGS.spokenLanguage,
  isVoiceTranslationEnabled: false,
  activeInterpretingSpeaker: null,
  sharedNoteContent: '',
  qaMessages: [],
  aiMessages: [DEFAULT_AI_WELCOME_MESSAGE],
  eCinemaLink: null,
  ecinemaAction: null,
  isDonationActive: false,
  totalDonations: 0,
  groupPhotoCountdown: null,
  sharedGroupPhoto: null,
  pinnedParticipants: [],

  setCurrentUser: (userId, role) => set({ 
    currentUserId: userId, 
    currentUserRole: role,
    isHost: role === 'host' || role === 'co-host' || role === 'moderator' || role === 'owner' || role === 'admin' 
  }),
  setCurrentParticipantId: (currentParticipantId) => set({ currentParticipantId }),
  setTheme: (theme) => set({ theme }),
  setIsHandRaisedLocally: (isRaised) => set({ isHandRaisedLocally: isRaised }),
  setCaptions: (updater) => set((state) => ({ captions: updater(state.captions) })),

  addChatMessage: (msg) => set((state) => {
    // Prevent duplicates
    if (state.chatMessages.find(m => m.id === msg.id)) return state;
    
    return {
      chatMessages: [...state.chatMessages, msg],
      unreadChatCount: state.activePane === 'chat' ? state.unreadChatCount : state.unreadChatCount + 1
    };
  }),

  setChatHistory: (msgs) => set({ chatMessages: msgs }),
  clearChatMessages: () => set({ chatMessages: [], unreadChatCount: 0 }),

  addReaction: (reaction) => set((state) => ({
    reactions: [...state.reactions, reaction]
  })),

  removeReaction: (id) => set((state) => ({
    reactions: state.reactions.filter(r => r.id !== id)
  })),

  setPolls: (polls) => set({ polls }),

  addPoll: (poll) => set((state) => {
    if (state.polls.find(p => p.id === poll.id)) return state;
    return { polls: [...state.polls, poll] };
  }),

  updatePollVote: (pollId, optionId, voter) => set((state) => ({
    polls: state.polls.map(p => {
      if (p.id === pollId) {
        return {
          ...p,
          options: p.options.map(opt => 
            opt.id === optionId 
              ? { 
                  ...opt, 
                  votes: opt.votes + 1,
                  votedBy: voter ? [...(opt.votedBy || []), voter] : opt.votedBy
                } 
              : opt
          )
        };
      }
      return p;
    })
  })),

  endPoll: (pollId) => set((state) => ({
    polls: state.polls.map(p =>
      p.id === pollId ? { ...p, isActive: false } : p
    )
  })),

  setParticipants: (participants) => set({
    participants,
    totalParticipantCount: participants.length,
  }),

  setParticipantsWithGuard: (incoming, meta) => set((state) => {
    // Preserve existing media/camera/mute attributes when merging backend snapshot
    const merged: Participant[] = [];
    const seenUserIds = new Set<string>();
    const seenParticipantIds = new Set<string>();

    for (const p of incoming) {
      if (p.participantId && seenParticipantIds.has(p.participantId)) continue;
      if (p.userId && seenUserIds.has(p.userId)) continue;
      if (p.participantId) seenParticipantIds.add(p.participantId);
      if (p.userId) seenUserIds.add(p.userId);

      const existing = state.participants.find(
        ep =>
          (p.participantId && ep.participantId === p.participantId) ||
          ep.userId === p.userId ||
          (p.participantId && ep.userId === p.participantId)
      );

      if (existing) {
        merged.push({
          ...existing,
          ...p,
          isCameraOn: p.isCameraOn !== undefined ? p.isCameraOn : existing.isCameraOn,
          isMuted: p.isMuted !== undefined ? p.isMuted : existing.isMuted,
          isHandRaised: p.isHandRaised !== undefined ? p.isHandRaised : existing.isHandRaised,
          handRaisedAt: p.handRaisedAt !== undefined ? p.handRaisedAt : existing.handRaisedAt,
          isScreenSharing: p.isScreenSharing !== undefined ? p.isScreenSharing : existing.isScreenSharing,
          audioOnlyMode: p.audioOnlyMode !== undefined ? p.audioOnlyMode : existing.audioOnlyMode,
          videoSuspendedReason: p.videoSuspendedReason !== undefined ? p.videoSuspendedReason : existing.videoSuspendedReason,
          networkQuality: p.networkQuality !== undefined ? p.networkQuality : existing.networkQuality,
          degradationMode: p.degradationMode !== undefined ? p.degradationMode : existing.degradationMode,
          audioConnectionStatus: p.audioConnectionStatus !== undefined ? p.audioConnectionStatus : existing.audioConnectionStatus,
        });
      } else {
        merged.push(p);
      }
    }

    // Monotonic Roster Guard (Zoom / Teams defense-in-depth):
    // If we already have a large roster (> 20) and an un-truncated snapshot suddenly drops headcount by > 75%
    // in a single tick while connected, treat the first anomalous snapshot as a transient partial shard read.
    const incomingTotal = meta?.totalParticipantCount ?? merged.length;
    if (
      state.connectionState === 'connected' &&
      !meta?.isLargeRoomRosterTruncated &&
      state.participants.length > 20 &&
      merged.length < state.participants.length * 0.25 &&
      incomingTotal < state.participants.length * 0.25 &&
      consecutiveShrinkSnapshots < 1
    ) {
      consecutiveShrinkSnapshots += 1;
      for (const existingPeer of state.participants) {
        const alreadyPresent =
          (existingPeer.participantId && seenParticipantIds.has(existingPeer.participantId)) ||
          (existingPeer.userId && seenUserIds.has(existingPeer.userId));
        if (!alreadyPresent) {
          merged.push(existingPeer);
        }
      }
      return {
        participants: merged,
        totalParticipantCount: merged.length,
        isLargeRoomRosterTruncated: false,
      };
    }

    consecutiveShrinkSnapshots = 0;
    return {
      participants: merged,
      totalParticipantCount: meta?.totalParticipantCount ?? merged.length,
      isLargeRoomRosterTruncated: !!meta?.isLargeRoomRosterTruncated,
    };
  }),

  addParticipant: (participant) => set((state) => {
    const existingIdx = state.participants.findIndex(
      p =>
        p.userId === participant.userId ||
        (participant.participantId && p.participantId === participant.participantId)
    );
    if (existingIdx >= 0) {
      const updated = [...state.participants];
      updated[existingIdx] = {
        ...updated[existingIdx],
        ...participant,
        isCameraOn: participant.isCameraOn ?? updated[existingIdx].isCameraOn,
        isMuted: participant.isMuted ?? updated[existingIdx].isMuted,
        networkQuality: participant.networkQuality ?? updated[existingIdx].networkQuality,
        degradationMode: participant.degradationMode ?? updated[existingIdx].degradationMode,
        audioConnectionStatus: participant.audioConnectionStatus ?? updated[existingIdx].audioConnectionStatus,
      };
      return { participants: updated };
    }
    const next = [...state.participants, participant];
    return {
      participants: next,
      totalParticipantCount: Math.max(state.totalParticipantCount, next.length),
    };
  }),

  removeParticipant: (userId) => set((state) => {
    // Never remove local user on remote user_left packet
    if (
      (state.currentUserId && userId === state.currentUserId) ||
      (state.currentParticipantId && userId === state.currentParticipantId)
    ) {
      return state;
    }
    const next = state.participants.filter(
      p => p.userId !== userId && p.participantId !== userId
    );
    return {
      participants: next,
      totalParticipantCount: Math.max(next.length, state.totalParticipantCount - 1),
    };
  }),

  updateParticipantHandRaise: (userId, isRaised, participantId, handRaisedAt) => set((state) => {
    const isLocalMatch =
      (state.currentUserId && userId === state.currentUserId) ||
      (state.currentParticipantId && (participantId === state.currentParticipantId || userId === state.currentParticipantId));
    const resolvedTs = isRaised ? (handRaisedAt || Date.now()) : null;
    return {
      ...(isLocalMatch ? { isHandRaisedLocally: isRaised } : {}),
      participants: state.participants.map(p => 
        (p.userId === userId || (participantId && (p.participantId === participantId || p.userId === participantId)))
          ? { ...p, isHandRaised: isRaised, handRaisedAt: isRaised ? (handRaisedAt || p.handRaisedAt || resolvedTs) : null }
          : p
      )
    };
  }),

  setPinnedParticipants: (pinnedParticipants) => set({ pinnedParticipants }),

  updateParticipantMuteState: (userId, isMuted, participantId) => set((state) => ({
    participants: state.participants.map(p =>
      (p.userId === userId || (participantId && (p.participantId === participantId || p.userId === participantId)))
        ? { ...p, isMuted }
        : p
    )
  })),

  updateParticipantCameraState: (userId, isCameraOn, participantId, audioOnlyMode, videoSuspendedReason) => set((state) => ({
    participants: state.participants.map(p =>
      (p.userId === userId || (participantId && (p.participantId === participantId || p.userId === participantId)))
        ? {
            ...p,
            isCameraOn,
            ...(audioOnlyMode !== undefined ? { audioOnlyMode } : {}),
            videoSuspendedReason,
          }
        : p
    )
  })),

  updateParticipantNetworkQuality: (userId, quality, participantId, degradationMode) => set((state) => ({
    participants: state.participants.map(p =>
      (p.userId === userId || (participantId && (p.participantId === participantId || p.userId === participantId)))
        ? {
            ...p,
            networkQuality: quality,
            degradationMode: (degradationMode as any) ?? (quality === 'reconnecting' ? 'reconnecting' : quality === 'good' ? 'normal' : p.degradationMode),
          }
        : p
    )
  })),

  updateParticipantAudioConnectionStatus: (userId, status, participantId) => set((state) => ({
    participants: state.participants.map(p =>
      (p.userId === userId || (participantId && (p.participantId === participantId || p.userId === participantId)))
        ? {
            ...p,
            audioConnectionStatus: status,
          }
        : p
    )
  })),

  updateParticipantRole: (userId, newRole, participantId) => set((state) => {
    const isMe =
      (state.currentUserId && userId === state.currentUserId) ||
      (state.currentParticipantId && (participantId === state.currentParticipantId || userId === state.currentParticipantId));
    return {
      participants: state.participants.map(p =>
        (p.userId === userId || (participantId && (p.participantId === participantId || p.userId === participantId)))
          ? { ...p, role: newRole }
          : p
      ),
      ...(isMe
        ? {
            currentUserRole: newRole,
            isHost: newRole === 'host' || newRole === 'co-host' || newRole === 'moderator' || newRole === 'owner' || newRole === 'admin',
          }
        : {}),
    };
  }),

  updateParticipantSpeaking: (userIds, participantIds) => set((state) => ({
    participants: state.participants.map(p => ({
      ...p,
      isSpeaking:
        userIds.includes(p.userId) ||
        (!!p.participantId && (userIds.includes(p.participantId) || (!!participantIds && participantIds.includes(p.participantId)))) ||
        (!!participantIds && participantIds.includes(p.userId))
    })),
    isLocalUserSpeaking:
      (state.currentUserId ? userIds.includes(state.currentUserId) : false) ||
      (state.currentParticipantId ? (userIds.includes(state.currentParticipantId) || (!!participantIds && participantIds.includes(state.currentParticipantId))) : false)
  })),

  addWaitingRoomUser: (user) => set((state) => {
    if (state.waitingRoom.find(u => u.userId === user.userId)) return state;
    return { waitingRoom: [...state.waitingRoom, user] };
  }),

  removeWaitingRoomUser: (userId) => set((state) => ({
    waitingRoom: state.waitingRoom.filter(u => u.userId !== userId)
  })),

  clearWaitingRoom: () => set({ waitingRoom: [] }),

  setWaitingRoom: (users) => set({ waitingRoom: users }),

  setActivePane: (pane) => set((state) => ({
    activePane: pane,
    unreadChatCount: pane === 'chat' ? 0 : state.unreadChatCount
  })),

  setScreenSharing: (userId) => set((state) => ({
    screenSharingUserId: userId,
    participants: state.participants.map(p => ({
      ...p,
      isScreenSharing: userId !== null && (p.userId === userId || p.participantId === userId)
    }))
  })),

  setConnectionState: (connectionState) => set({ connectionState }),
  setChatLocked: (chatLocked) => set({ chatLocked }),
  setRoomSettings: (settings) => set((state) => ({ ...state, ...settings })),
  setRoomName: (roomName) => set({ roomName }),
  setBrandingImage: (brandingImage) => set({ brandingImage }),
  setMeetingStartedAt: (meetingStartedAt) => set({ meetingStartedAt }),
  setDegradationStage: (degradationStage, degradationReason = null) =>
    set((state) => ({
      degradationStage,
      degradationReason,
      ...((degradationStage === 'transcript_only' || degradationStage === 'audio_only') &&
      APP_CONFIG.SHOW_AI_INTELLIGENCE
        ? { isCaptionsEnabled: true }
        : {}),
    })),
  setCatchUpSummary: (catchUpSummary) =>
    set({ catchUpSummary: APP_CONFIG.SHOW_AI_INTELLIGENCE ? catchUpSummary : null }),
  setSleepDisconnectReason: (sleepDisconnectReason) => set({ sleepDisconnectReason }),
  setScreenSharePolicyMode: (screenSharePolicyMode) => set({ screenSharePolicyMode }),
  setParticipantScreenSharePermissionState: (targetId, permission, allPerms) => set((state) => {
    const next = { ...state.participantScreenSharePermissions, ...(allPerms || {}) };
    if (targetId) {
      next[targetId] = permission;
      next[getParticipantIdentityKey(targetId)] = permission;
    }
    return { participantScreenSharePermissions: next };
  }),
  setParticipantScreenSharePermission: (targetId, permission, allPerms) => set((state) => {
    const next = { ...state.participantScreenSharePermissions, ...(allPerms || {}) };
    if (targetId) {
      next[targetId] = permission;
      next[getParticipantIdentityKey(targetId)] = permission;
    }
    return { participantScreenSharePermissions: next };
  }),
  setMicExempted: (micExempted) => set({ micExempted }),
  setAskToUnmuteHostName: (askToUnmuteHostName) => set({ askToUnmuteHostName }),
  setQueriedParticipants: (queriedParticipants, queriedParticipantsTotal = 0) => set({
    queriedParticipants,
    queriedParticipantsTotal,
  }),
  setIsFrontCamera: (isFrontCamera) => set({ isFrontCamera }),
  setIsCaptionsEnabled: (isCaptionsEnabled) =>
    set({ isCaptionsEnabled: APP_CONFIG.SHOW_AI_INTELLIGENCE ? isCaptionsEnabled : false }),
  toggleCaptions: () =>
    set((state) => ({
      isCaptionsEnabled: APP_CONFIG.SHOW_AI_INTELLIGENCE ? !state.isCaptionsEnabled : false,
    })),
  setCaptionLanguage: (captionLanguage) => set({ captionLanguage }),
  setTranslationLanguage: (translationLanguage) => set({ translationLanguage }),
  setSpokenLanguage: (spokenLanguage) => set({ spokenLanguage }),
  setIsVoiceTranslationEnabled: (isVoiceTranslationEnabled) =>
    set({
      isVoiceTranslationEnabled: APP_CONFIG.SHOW_AI_INTELLIGENCE
        ? isVoiceTranslationEnabled
        : false,
    }),
  setActiveInterpretingSpeaker: (activeInterpretingSpeaker) => set({ activeInterpretingSpeaker }),
  setSharedNoteContent: (sharedNoteContent) => set({ sharedNoteContent }),
  setQaMessages: (qaMessages) => set({ qaMessages }),
  handleQaUpdated: (msg) => set((state) => {
    if (msg.action === 'ask' && msg.message) {
      if (state.qaMessages.some(q => q.id === msg.message!.id)) return state;
      return { qaMessages: [msg.message, ...state.qaMessages] };
    }
    if ((msg.action === 'upvote' || msg.action === 'answer') && msg.message) {
      return {
        qaMessages: state.qaMessages
          .map(q => (q.id === msg.message!.id ? msg.message! : q))
          .sort((a, b) => (b.upvotes || 0) - (a.upvotes || 0)),
      };
    }
    if (msg.action === 'delete' && msg.questionId) {
      return {
        qaMessages: state.qaMessages.filter(q => q.id !== msg.questionId),
      };
    }
    return state;
  }),
  setECinemaLink: (eCinemaLink) => set({ eCinemaLink }),
  setEcinemaAction: (ecinemaAction) => set({ ecinemaAction }),
  addAiMessage: (msg) =>
    set((state) => ({
      aiMessages: [...state.aiMessages, msg],
    })),
  clearAiMessages: () => set({ aiMessages: [DEFAULT_AI_WELCOME_MESSAGE] }),
  setIsDonationActive: (isDonationActive) =>
    set({ isDonationActive: APP_CONFIG.SHOW_DONATIONS ? isDonationActive : false }),
  addDonationAmount: (amount) => set((state) => ({ totalDonations: state.totalDonations + amount })),
  setGroupPhotoCountdown: (groupPhotoCountdown) => set({ groupPhotoCountdown }),
  setSharedGroupPhoto: (sharedGroupPhoto) => set({ sharedGroupPhoto }),

  reset: () => {
    consecutiveShrinkSnapshots = 0;
    return set({
      chatMessages: [],
      polls: [],
      participants: [],
      waitingRoom: [],
      reactions: [],
      captions: [],
      unreadChatCount: 0,
      activePane: 'none',
      theme: 'sage',
      connectionState: 'connected',
      chatLocked: false,
      micLocked: false,
      videoLocked: false,
      bypassWaitingRoom: false,
      currentUserRole: null,
      currentUserId: null,
      currentParticipantId: null,
      isHost: false,
      isHandRaisedLocally: false,
      isLocalUserSpeaking: false,
      screenSharingUserId: null,
      roomName: null,
      brandingImage: null,
      meetingStartedAt: null,
      degradationStage: 'normal',
      degradationReason: null,
      catchUpSummary: null,
      sleepDisconnectReason: null,
      screenSharePolicyMode: 'EVERYONE',
      participantScreenSharePermissions: {},
      micExempted: false,
      askToUnmuteHostName: null,
      totalParticipantCount: 0,
      isLargeRoomRosterTruncated: false,
      queriedParticipants: null,
      queriedParticipantsTotal: 0,
      isFrontCamera: true,
      isCaptionsEnabled: false,
      captionLanguage: 'en-US',
      translationLanguage: detectDeviceCaptionLanguages().translationLanguage,
      spokenLanguage: detectDeviceCaptionLanguages().spokenLanguage,
      isVoiceTranslationEnabled: false,
      activeInterpretingSpeaker: null,
      sharedNoteContent: '',
      qaMessages: [],
      aiMessages: [DEFAULT_AI_WELCOME_MESSAGE],
      eCinemaLink: null,
      ecinemaAction: null,
      isDonationActive: false,
      totalDonations: 0,
      groupPhotoCountdown: null,
      sharedGroupPhoto: null,
      pinnedParticipants: [],
    });
  }
}));
