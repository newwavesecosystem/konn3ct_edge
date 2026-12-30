import React, {
  useEffect,
  useState,
  useRef,
  useCallback,
  useMemo,
} from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  StyleSheet,
  Alert,
  Platform,
  NativeModules,
  NativeEventEmitter,
  DeviceEventEmitter,
  Modal,
  TouchableWithoutFeedback,
  BackHandler,
  AppState,
  Vibration,
  Share,
  StatusBar,
  PanResponder,
  Image,
  findNodeHandle,
} from "react-native";
import { NativeStackScreenProps } from "@react-navigation/native-stack";
import { RootStackParamList } from "../../App";
import { MediaStream } from "react-native-webrtc";
import {
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import {
  MediasoupService,
  RemoteParticipant,
  SIGNAL_SERVER_DOMAIN,
} from "../webrtc/MediasoupService";
import { consumeActiveMeetingService } from "../webrtc/activeMeetingService";
import { ECinemaPlayer } from "../components/meeting/ECinemaPlayer";
import * as FileSystem from "expo-file-system/legacy";
import { WebView } from "react-native-webview";

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let output = "";
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b1 = bytes[i];
    const b2 = i + 1 < len ? bytes[i + 1] : 0;
    const b3 = i + 2 < len ? bytes[i + 2] : 0;
    output += BASE64_CHARS[b1 >> 2];
    output += BASE64_CHARS[((b1 & 3) << 4) | (b2 >> 4)];
    output += i + 1 < len ? BASE64_CHARS[((b2 & 15) << 2) | (b3 >> 6)] : "=";
    output += i + 2 < len ? BASE64_CHARS[b3 & 63] : "=";
  }
  return output;
}

let RTCView: any = View;
let ScreenCapturePickerView: any = null;
let mediaDevices: any = null;
let InCallManager: any = {
  start: () => {},
  stop: () => {},
  setKeepScreenOn: () => {},
  setForceSpeakerphoneOn: () => {},
};
if (Platform.OS !== "web") {
  const webrtc = require("react-native-webrtc");
  RTCView = webrtc.RTCView;
  ScreenCapturePickerView = webrtc.ScreenCapturePickerView ?? null;
  mediaDevices = webrtc.mediaDevices;
  InCallManager = require("react-native-incall-manager").default;
}

import * as Clipboard from "expo-clipboard";
import {
  useMeetingStore,
  isSystemParticipant,
  getVisibleHumanParticipants,
  MAX_GLOBAL_PINNED_PARTICIPANTS,
} from "../store/useMeetingStore";
import {
  Settings,
  Users,
  Tv,
  X,
  MessageSquare,
  Hand,
  Mic,
  MicOff,
  Video as VideoIcon,
  VideoOff,
  PhoneOff,
  Phone,
  Radio,
  Volume2,
  Bluetooth,
  Headphones,
  BarChart2,
  Disc,
  Square,
  UserPlus,
  Presentation,
  FileText,
  Gift,
  Copy,
  MoreVertical,
  SwitchCamera,
  Sun,
  Moon,
  Lock,
  MonitorUp,
  MonitorOff,
  HelpCircle,
  Sparkles,
  WifiOff,
  Clock,
  AlertTriangle,
  Maximize2,
  Minimize2,
  ArrowLeftRight,
  ZoomIn,
  ZoomOut,
  Subtitles,
  Pin,
  PinOff,
} from "lucide-react-native";
import { useAuthStore } from "../store/useAuthStore";
import PipService from "../native/KonnPip";
import MeetingService, { FG_TYPE_MEDIA_PLAYBACK, FG_TYPE_MICROPHONE, FG_TYPE_CAMERA } from "../native/MeetingService";
import { LinearGradient } from "expo-linear-gradient";
import { meetingThemeTokens } from "../theme/meetingTheme";
// Components
import { ChatPanel } from "../components/meeting/ChatPanel";
import { AIChatPanel } from "../components/meeting/AIChatPanel";
import { ParticipantsPanel } from "../components/meeting/ParticipantsPanel";
import { PollsPanel } from "../components/meeting/PollsPanel";
import { SettingsPanel } from "../components/meeting/SettingsPanel";
import { StreamingPanel } from "../components/meeting/StreamingPanel";
import { WhiteboardPanel } from "../components/meeting/WhiteboardPanel";
import { DocsPanel } from "../components/meeting/DocsPanel";
import { DonationPanel } from "../components/meeting/DonationPanel";
import { QAPanel } from "../components/meeting/QAPanel";
import { ReactionsLayer } from "../components/meeting/ReactionsLayer";
import { CaptionsOverlay } from "../components/meeting/CaptionsOverlay";
import { APP_CONFIG } from "../config/appConfig";
import { useNetworkQuality } from "../hooks/useNetworkQuality";
import {
  useResponsiveLayout,
  computeMultiParticipantTileLayout,
} from "../hooks/useResponsiveLayout";
import { ReconnectionOverlay } from "../components/meeting/ReconnectionOverlay";
import { ChatToast, ChatToastMessage } from "../components/meeting/ChatToast";
import { ImagePreviewModal } from "../components/meeting/ImagePreviewModal";
import NotificationSoundService from "../services/NotificationSoundService";
import { useSettingsStore } from "../store/useSettingsStore";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { detectDeviceCaptionLanguages } from "../utils/localeLanguage";
import { Shield } from "lucide-react-native";
import { SecurityControlsPanel } from "../components/meeting/SecurityControlsPanel";

type Props = NativeStackScreenProps<RootStackParamList, "Meeting">;

export default function MeetingScreen({ route, navigation }: Props) {
  const { roomId, meetingToken, signalUrl, micOn, cameraOn } =
    route.params as any;
  const initialMicOn = micOn ?? true;
  const initialCameraOn = cameraOn ?? true;

  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [survivalBannerDismissed, setSurvivalBannerDismissed] = useState(false);
  const [catchUpExpanded, setCatchUpExpanded] = useState(false);
  const audioOutputMode = useSettingsStore((s) => s.audioOutputMode);
  const setAudioOutputMode = useSettingsStore((s) => s.setAudioOutputMode);
  const [remoteStreams, setRemoteStreams] = useState<RemoteParticipant[]>([]);
  const [isConnected, setIsConnected] = useState(false);
  const [isMicMuted, setIsMicMuted] = useState(!initialMicOn);
  const [isCameraOff, setIsCameraOff] = useState(!initialCameraOn);
  const [cameraKey, setCameraKey] = useState(0); // bumped on every toggle to force RTCView remount
  const [mediaRecoveryKey, setMediaRecoveryKey] = useState(0); // bumped on reconnect/media-restore to remount RTCView surfaces
  const [isRecording, setIsRecording] = useState(false);
  const [recordingTime, setRecordingTime] = useState(0);
  const [meetingElapsedSeconds, setMeetingElapsedSeconds] = useState(0);
  const [idleCountdown, setIdleCountdown] = useState<number | null>(null);
  const [nativePipMode, setNativePipMode] = useState(false);
  const [isMoreMenuVisible, setIsMoreMenuVisible] = useState(false);
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [isFixingAudio, setIsFixingAudio] = useState(false);
  const [isAudioStuckReconnecting, setIsAudioStuckReconnecting] = useState(false);
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const screenCapturePickerRef = useRef<any>(null);
  const [selectedScreenShareUserId, setSelectedScreenShareUserId] = useState<string | null>(null);
  const [isScreenShareFullScreen, setIsScreenShareFullScreen] = useState(false);
  const [screenShareFitMode, setScreenShareFitMode] = useState<"contain" | "cover">("contain");
  const [showFullScreenChrome, setShowFullScreenChrome] = useState(true);
  const [fullScreenCameraTargetId, setFullScreenCameraTargetId] = useState<string | null>(null);
  const [cameraFullScreenFitMode, setCameraFullScreenFitMode] = useState<"contain" | "cover">("contain");
  const [showCameraFullScreenChrome, setShowCameraFullScreenChrome] = useState(true);
  const [screenShareZoom, setScreenShareZoom] = useState<number>(1);
  const [screenSharePan, setScreenSharePan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const screenShareZoomRef = useRef<number>(1);
  const screenSharePanRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const pinchInitialDistRef = useRef<number | null>(null);
  const pinchInitialZoomRef = useRef<number>(1);
  const panStartOffsetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const lastScreenShareTapRef = useRef<number>(0);
  const [chatToastMessages, setChatToastMessages] = useState<ChatToastMessage[]>([]);
  const chatToastTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Settings store
  const chatNotificationSound = useSettingsStore((s) => s.chatNotificationSound);
  const chatToastEnabled = useSettingsStore((s) => s.chatToastEnabled);

  const insets = useSafeAreaInsets();
  const { isTablet, isLandscape, width: winWidth, height: winHeight } = useResponsiveLayout();
  const isCompactPipDimensions =
    Platform.OS === "android" &&
    winWidth > 0 &&
    winHeight > 0 &&
    (winHeight < 300 || Math.min(winWidth, winHeight) < 260);
  const isPipMode = nativePipMode || isCompactPipDimensions;
  const isTabletLandscape = isTablet && isLandscape;
  const serviceRef = useRef<MediasoupService | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null); // Fix 10: ref for cleanup
  const recordingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordingStoppingRef = useRef<boolean>(false);
  const hadBotRef = useRef<boolean>(false);
  const toggleMicRef = useRef<(() => void) | null>(null);
  const handleLeaveRef = useRef<(() => void) | null>(null);
  const doLeaveRef = useRef<(() => void) | null>(null);

  // Zustand Store
  const {
    activePane,
    setActivePane,
    unreadChatCount,
    reset,
    currentUserRole,
    isHost,
    participants,
    waitingRoom,
    isHandRaisedLocally,
    setIsHandRaisedLocally,
    theme,
    setTheme,
    meetingStartedAt,
    degradationStage,
    degradationReason,
    catchUpSummary,
    setCatchUpSummary,
    sleepDisconnectReason,
    setSleepDisconnectReason,
    screenSharePolicyMode,
    participantScreenSharePermissions,
    askToUnmuteHostName,
    setAskToUnmuteHostName,
    totalParticipantCount,
    isDonationActive,
    groupPhotoCountdown,
    setGroupPhotoCountdown,
    sharedGroupPhoto,
    setSharedGroupPhoto,
    pinnedParticipants,
    roomName,
    brandingImage,
    isFrontCamera,
    eCinemaLink,
    ecinemaAction,
  } = useMeetingStore();
  const [isECinemaFullScreen, setIsECinemaFullScreen] = useState(false);
  const [showECinemaModal, setShowECinemaModal] = useState(false);
  const [eCinemaLinkInput, setECinemaLinkInput] = useState("");
  const canManageECinema =
    isHost ||
    currentUserRole === "host" ||
    currentUserRole === "co-host" ||
    currentUserRole === "presenter" ||
    currentUserRole === "admin";
  useEffect(() => {
    if (!eCinemaLink) {
      setIsECinemaFullScreen(false);
    }
  }, [eCinemaLink]);
  const [brandingImageFailed, setBrandingImageFailed] = useState(false);
  const [isBrandingModalVisible, setIsBrandingModalVisible] = useState(false);
  useEffect(() => {
    setBrandingImageFailed(false);
    if (!brandingImage) {
      setIsBrandingModalVisible(false);
    }
  }, [brandingImage]);
  const routeRoomName = (route.params as any)?.roomName as string | undefined;
  const displayedMeetingTitle =
    (typeof routeRoomName === "string" && routeRoomName.trim()) ||
    (typeof roomName === "string" && roomName.trim()) ||
    roomId ||
    "Meeting";
  const currentUserId = useMeetingStore((state) => state.currentUserId);
  const isLocalUserSpeaking = useMeetingStore(
    (state) => state.isLocalUserSpeaking,
  );
  const user = useAuthStore((s) => s.user);
  const localParticipant = participants.find((p) => p.userId === currentUserId);
  const localUserName = localParticipant?.name || user?.name || "Me";
  const tokens = meetingThemeTokens[theme];
  const styles = getStyles(tokens);

  // Synchronized Room Group Photo countdown timer for mobile participants
  useEffect(() => {
    if (!groupPhotoCountdown || groupPhotoCountdown.secondsLeft === null) return;
    if (groupPhotoCountdown.secondsLeft <= 0) {
      serviceRef.current?.sendGroupPhotoFrame(
        groupPhotoCountdown.sessionId,
        null,
        !isCameraOff
      );
      setGroupPhotoCountdown(null);
      return;
    }
    const timer = setTimeout(() => {
      const curr = useMeetingStore.getState().groupPhotoCountdown;
      if (curr && curr.secondsLeft !== null) {
        setGroupPhotoCountdown({ ...curr, secondsLeft: curr.secondsLeft - 1 });
      }
    }, 1000);
    return () => clearTimeout(timer);
  }, [groupPhotoCountdown?.sessionId, groupPhotoCountdown?.secondsLeft, isCameraOff, setGroupPhotoCountdown]);

  const effectiveScreenSharePermission = useMemo(() => {
    if (
      isHost ||
      currentUserRole === "host" ||
      currentUserRole === "co-host" ||
      currentUserRole === "presenter"
    ) {
      return true;
    }
    const override = currentUserId
      ? participantScreenSharePermissions[currentUserId]
      : undefined;
    if (override === "ALLOW") return true;
    if (override === "BLOCK") return false;
    return screenSharePolicyMode === "EVERYONE";
  }, [
    isHost,
    currentUserRole,
    currentUserId,
    participantScreenSharePermissions,
    screenSharePolicyMode,
  ]);

  const safeBottom =
    Platform.OS === "android" ? Math.max(insets.bottom, 24) : insets.bottom;
  const safeTop = insets.top > 0 ? insets.top + 8 : 16;

  const activeScreenShares = useMemo(
    () =>
      remoteStreams
        .filter((p) => p.screenStream != null)
        .map((p) => {
          const storeP = participants.find((sp) => sp.userId === p.id);
          return {
            ...p,
            name: storeP?.name || p.name || `User ${p.id?.substring(0, 4)}`,
          };
        }),
    [remoteStreams, participants],
  );

  const activeScreenShare = useMemo(() => {
    if (activeScreenShares.length === 0) return undefined;
    if (selectedScreenShareUserId) {
      const matched = activeScreenShares.find(
        (s) => s.id === selectedScreenShareUserId,
      );
      if (matched) return matched;
    }
    return activeScreenShares[0];
  }, [activeScreenShares, selectedScreenShareUserId]);

  useEffect(() => {
    if (activeScreenShares.length === 0) {
      if (selectedScreenShareUserId !== null) {
        setSelectedScreenShareUserId(null);
      }
      if (isScreenShareFullScreen) {
        setIsScreenShareFullScreen(false);
        setShowFullScreenChrome(true);
      }
      setScreenShareZoom(1);
      screenShareZoomRef.current = 1;
      setScreenSharePan({ x: 0, y: 0 });
      screenSharePanRef.current = { x: 0, y: 0 };
      return;
    }
    const stillExists = activeScreenShares.some(
      (s) => s.id === selectedScreenShareUserId,
    );
    if (!stillExists) {
      setSelectedScreenShareUserId(activeScreenShares[0].id);
    }
  }, [activeScreenShares, selectedScreenShareUserId, isScreenShareFullScreen]);

  // Reset zoom/pan when switching between screen sharers
  useEffect(() => {
    setScreenShareZoom(1);
    screenShareZoomRef.current = 1;
    setScreenSharePan({ x: 0, y: 0 });
    screenSharePanRef.current = { x: 0, y: 0 };
  }, [selectedScreenShareUserId]);

  // Lock screen orientation to Landscape when entering Full Screen, and restore Portrait on exit/unmount
  useEffect(() => {
    PipService.setOrientation(isScreenShareFullScreen);
    return () => {
      if (isScreenShareFullScreen) {
        PipService.setOrientation(false);
      }
    };
  }, [isScreenShareFullScreen]);

  // Auto-hide Full Screen overlay controls after 3.5s so the shared screen is completely unobstructed
  useEffect(() => {
    if (!isScreenShareFullScreen || !showFullScreenChrome) return;
    const hideTimer = setTimeout(() => {
      setShowFullScreenChrome(false);
    }, 3500);
    return () => clearTimeout(hideTimer);
  }, [isScreenShareFullScreen, showFullScreenChrome]);

  const applyScreenShareZoom = useCallback((nextZoom: number) => {
    const clamped = Math.max(1, Math.min(4, Math.round(nextZoom * 100) / 100));
    screenShareZoomRef.current = clamped;
    setScreenShareZoom(clamped);
    if (clamped <= 1.01) {
      screenSharePanRef.current = { x: 0, y: 0 };
      setScreenSharePan({ x: 0, y: 0 });
    } else {
      const maxOffset = (clamped - 1) * 160;
      const clampedPan = {
        x: Math.max(-maxOffset, Math.min(maxOffset, screenSharePanRef.current.x)),
        y: Math.max(-maxOffset, Math.min(maxOffset, screenSharePanRef.current.y)),
      };
      screenSharePanRef.current = clampedPan;
      setScreenSharePan(clampedPan);
    }
  }, []);

  const handleScreenShareZoomIn = useCallback(() => {
    applyScreenShareZoom(screenShareZoomRef.current + 0.5);
  }, [applyScreenShareZoom]);

  const handleScreenShareZoomOut = useCallback(() => {
    applyScreenShareZoom(screenShareZoomRef.current - 0.5);
  }, [applyScreenShareZoom]);

  const handleScreenShareZoomReset = useCallback(() => {
    applyScreenShareZoom(1);
  }, [applyScreenShareZoom]);

  const screenSharePanResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_, gestureState) => {
          return (
            gestureState.numberActiveTouches >= 2 ||
            (screenShareZoomRef.current > 1 &&
              (Math.abs(gestureState.dx) > 4 || Math.abs(gestureState.dy) > 4))
          );
        },
        onPanResponderGrant: (evt) => {
          const touches = evt.nativeEvent.touches;
          if (touches && touches.length >= 2) {
            const dx = touches[0].pageX - touches[1].pageX;
            const dy = touches[0].pageY - touches[1].pageY;
            pinchInitialDistRef.current = Math.hypot(dx, dy);
            pinchInitialZoomRef.current = screenShareZoomRef.current;
          } else {
            pinchInitialDistRef.current = null;
            panStartOffsetRef.current = { ...screenSharePanRef.current };
          }
        },
        onPanResponderMove: (evt, gestureState) => {
          const touches = evt.nativeEvent.touches;
          if (touches && touches.length >= 2) {
            const dx = touches[0].pageX - touches[1].pageX;
            const dy = touches[0].pageY - touches[1].pageY;
            const dist = Math.hypot(dx, dy);
            if (!pinchInitialDistRef.current || pinchInitialDistRef.current < 10) {
              pinchInitialDistRef.current = dist;
              pinchInitialZoomRef.current = screenShareZoomRef.current;
              return;
            }
            const scaleRatio = dist / pinchInitialDistRef.current;
            applyScreenShareZoom(pinchInitialZoomRef.current * scaleRatio);
          } else if (screenShareZoomRef.current > 1 && pinchInitialDistRef.current === null) {
            const maxOffset = (screenShareZoomRef.current - 1) * 160;
            const nextPan = {
              x: Math.max(-maxOffset, Math.min(maxOffset, panStartOffsetRef.current.x + gestureState.dx)),
              y: Math.max(-maxOffset, Math.min(maxOffset, panStartOffsetRef.current.y + gestureState.dy)),
            };
            screenSharePanRef.current = nextPan;
            setScreenSharePan(nextPan);
          }
        },
        onPanResponderRelease: (_, gestureState) => {
          const wasTap =
            pinchInitialDistRef.current === null &&
            Math.abs(gestureState.dx) < 8 &&
            Math.abs(gestureState.dy) < 8;
          pinchInitialDistRef.current = null;
          if (wasTap) {
            const now = Date.now();
            if (now - lastScreenShareTapRef.current < 280) {
              lastScreenShareTapRef.current = 0;
              applyScreenShareZoom(screenShareZoomRef.current > 1.05 ? 1 : 2);
            } else {
              lastScreenShareTapRef.current = now;
              setShowFullScreenChrome((prev) => !prev);
            }
          }
        },
      }),
    [applyScreenShareZoom],
  );

  // Fix 13: Network quality monitoring
  const { quality: networkQuality } = useNetworkQuality({
    service: serviceRef.current,
    isConnected,
    onQualityBad: () => {
      if (APP_CONFIG.SHOW_AI_INTELLIGENCE) {
        useMeetingStore.getState().setIsCaptionsEnabled(true);
      }
      Alert.alert(
        "Poor Connection",
        "Your network connection is unstable. Video quality may be reduced.",
      );
    },
    onQualityGood: () => {
      // Silently recover — no need to alert on good connection
      console.log("Network quality recovered to good");
    },
  });

  const handleAdmitUser = (userId: string) => {
    if (serviceRef.current) serviceRef.current.admitUser(userId);
    useMeetingStore.getState().removeWaitingRoomUser(userId);
  };

  const handleDenyUser = (userId: string) => {
    if (serviceRef.current) serviceRef.current.denyUser(userId);
    useMeetingStore.getState().removeWaitingRoomUser(userId);
  };

  // ── Live Caption Translation & Voice Interpreter (TTS) ────────────────────
  const isCaptionsEnabled = useMeetingStore((s) => s.isCaptionsEnabled);
  const toggleCaptions = useMeetingStore((s) => s.toggleCaptions);
  const translationLanguage = useMeetingStore((s) => s.translationLanguage);
  const isVoiceTranslationEnabled = useMeetingStore((s) => s.isVoiceTranslationEnabled);
  const clientTranslationCacheRef = useRef<Map<string, string>>(new Map());
  const lastClientInterimTransAtRef = useRef<Map<string, number>>(new Map());
  const ttsQueueRef = useRef<Array<{ userId: string; name: string; text: string; targetLang: string }>>([]);
  const isTtsPlayingRef = useRef(false);
  const ttsPlayerRef = useRef<any>(null);
  const ttsCurrentFileRef = useRef<string | null>(null);
  const ttsOnDoneRef = useRef<(() => void) | null>(null);
  const lastSpokenTtsKeyRef = useRef<string>("");
  const [ttsWebFallbackPayload, setTtsWebFallbackPayload] = useState<{
    id: number;
    dataUri?: string;
    text: string;
    lang: string;
    rate: number;
  } | null>(null);

  const cleanupTtsTempFile = useCallback((fileUri: string | null) => {
    if (!fileUri) return;
    try {
      void FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => {});
    } catch (_) {}
  }, []);

  const stopAndCleanupTts = useCallback(() => {
    ttsQueueRef.current = [];
    isTtsPlayingRef.current = false;
    ttsOnDoneRef.current = null;
    setTtsWebFallbackPayload(null);
    if (ttsPlayerRef.current) {
      try {
        ttsPlayerRef.current.pause?.();
        ttsPlayerRef.current.remove?.();
      } catch (_) {}
      ttsPlayerRef.current = null;
    }
    if (ttsCurrentFileRef.current) {
      cleanupTtsTempFile(ttsCurrentFileRef.current);
      ttsCurrentFileRef.current = null;
    }
    useMeetingStore.getState().setActiveInterpretingSpeaker(null);
  }, [cleanupTtsTempFile]);

  useEffect(() => {
    if (!isVoiceTranslationEnabled) {
      stopAndCleanupTts();
    }
  }, [isVoiceTranslationEnabled, stopAndCleanupTts]);

  const translateCaptionClientSide = useCallback(
    async (rawText: string, targetLang: string, sourceLang?: string): Promise<string | null> => {
      const clean = rawText?.trim();
      if (!clean || !targetLang || targetLang === "original" || targetLang === "off") {
        return null;
      }
      const baseLang = targetLang.toLowerCase().split("-")[0];
      const baseSource = sourceLang ? sourceLang.toLowerCase().split("-")[0] : undefined;
      if (baseSource && baseLang === baseSource) {
        return null;
      }
      const cacheKey = `${baseLang}:${clean}`;
      const cached = clientTranslationCacheRef.current.get(cacheKey);
      if (cached) return cached;

      const tl = baseLang === "zh" ? "zh-CN" : baseLang;
      try {
        const res = await fetch(
          `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(clean)}`
        );
        if (!res.ok) return null;
        const data = await res.json();
        if (Array.isArray(data) && Array.isArray(data[0])) {
          const translated = data[0]
            .map((seg: any) => (Array.isArray(seg) && typeof seg[0] === "string" ? seg[0] : ""))
            .join("")
            .trim();
          if (translated) {
            if (clientTranslationCacheRef.current.size > 1000) {
              clientTranslationCacheRef.current.clear();
            }
            clientTranslationCacheRef.current.set(cacheKey, translated);
            return translated;
          }
        }
      } catch (_) {
        // Ignore fallback network errors
      }
      return null;
    },
    []
  );

  // Re-translate any currently visible captions immediately when the user switches target language
  useEffect(() => {
    const currCaptions = useMeetingStore.getState().captions;
    if (!currCaptions || currCaptions.length === 0) return;

    if (!translationLanguage || translationLanguage === "original") {
      useMeetingStore.getState().setCaptions((list) =>
        list.map((c) => ({ ...c, text: c.originalText || c.text }))
      );
      return;
    }

    const activeLang = translationLanguage;
    currCaptions.forEach((cap) => {
      const srcText = cap.originalText || cap.text;
      if (!srcText) return;
      void translateCaptionClientSide(srcText, activeLang, cap.lang).then((translated) => {
        if (translated && useMeetingStore.getState().translationLanguage === activeLang) {
          useMeetingStore.getState().setCaptions((list) =>
            list.map((c) =>
              c.userId === cap.userId && c.timestamp === cap.timestamp
                ? { ...c, text: translated }
                : c
            )
          );
        }
      });
    });
  }, [translationLanguage, translateCaptionClientSide]);

  const processTtsQueue = useCallback(async () => {
    if (isTtsPlayingRef.current) return;
    if (!useMeetingStore.getState().isVoiceTranslationEnabled) {
      stopAndCleanupTts();
      return;
    }

    if (ttsQueueRef.current.length > 4) {
      ttsQueueRef.current = ttsQueueRef.current.slice(ttsQueueRef.current.length - 3);
    }

    const nextItem = ttsQueueRef.current.shift();
    if (!nextItem) {
      isTtsPlayingRef.current = false;
      useMeetingStore.getState().setActiveInterpretingSpeaker(null);
      return;
    }

    isTtsPlayingRef.current = true;
    useMeetingStore.getState().setActiveInterpretingSpeaker(nextItem.name);

    const queueDepth = ttsQueueRef.current.length;
    const playbackRate = queueDepth >= 2 ? 1.22 : queueDepth === 1 ? 1.12 : 1.0;
    const tl = nextItem.targetLang === "zh" ? "zh-CN" : nextItem.targetLang;
    const truncated = nextItem.text.slice(0, 260);
    const wordCount = Math.max(1, truncated.split(/\s+/).length);
    const estimatedMs = Math.min(10000, Math.max(2200, wordCount * 450));

    let finished = false;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

    const finishCurrentUtterance = () => {
      if (finished) return;
      finished = true;
      if (fallbackTimer) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      ttsOnDoneRef.current = null;
      setTtsWebFallbackPayload(null);
      if (ttsPlayerRef.current) {
        try {
          ttsPlayerRef.current.pause?.();
          ttsPlayerRef.current.remove?.();
        } catch (_) {}
        ttsPlayerRef.current = null;
      }
      if (ttsCurrentFileRef.current) {
        cleanupTtsTempFile(ttsCurrentFileRef.current);
        ttsCurrentFileRef.current = null;
      }
      isTtsPlayingRef.current = false;
      if (ttsQueueRef.current.length > 0 && useMeetingStore.getState().isVoiceTranslationEnabled) {
        void processTtsQueue();
      } else {
        useMeetingStore.getState().setActiveInterpretingSpeaker(null);
      }
    };

    ttsOnDoneRef.current = finishCurrentUtterance;

    // 1. Synthesize speech via backend /api/ai/tts (supports Yoruba, Igbo, Hausa, French, Spanish, etc.)
    let base64Audio: string | null = null;
    let mimeType = "audio/mpeg";
    let fileExt = "mp3";

    const sessionToken =
      meetingToken ||
      serviceRef.current?.getSessionToken?.() ||
      (serviceRef.current as any)?._lastMeetingToken ||
      useAuthStore.getState().token ||
      "";
    try {
      const ttsRes = await fetch(`https://${SIGNAL_SERVER_DOMAIN}/api/ai/tts`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
        },
        body: JSON.stringify({
          text: nextItem.text,
          targetLanguage: nextItem.targetLang,
          speakerId: nextItem.userId,
        }),
      });

      if (ttsRes.ok) {
        const buf = await ttsRes.arrayBuffer();
        if (buf && buf.byteLength > 64) {
          const headerBytes = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
          const isWav =
            (headerBytes.length === 4 &&
              headerBytes[0] === 0x52 && // 'R'
              headerBytes[1] === 0x49 && // 'I'
              headerBytes[2] === 0x46 && // 'F'
              headerBytes[3] === 0x46) || // 'F'
            Boolean(ttsRes.headers?.get?.("content-type")?.includes("wav"));
          mimeType = isWav ? "audio/wav" : "audio/mpeg";
          fileExt = isWav ? "wav" : "mp3";
          base64Audio = arrayBufferToBase64(buf);
        }
      }
    } catch (err) {
      console.warn("[VoiceInterpreter] Backend /api/ai/tts request failed, trying fallback:", err);
    }

    // 2. Fallback to Google GTX TTS endpoint with browser User-Agent if backend TTS is unavailable
    if (!base64Audio) {
      try {
        const fallbackUrl = `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=gtx&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(truncated)}`;
        const fallbackRes = await fetch(fallbackUrl, {
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
          },
        });
        if (fallbackRes.ok) {
          const buf = await fallbackRes.arrayBuffer();
          if (buf && buf.byteLength > 64) {
            mimeType = "audio/mpeg";
            fileExt = "mp3";
            base64Audio = arrayBufferToBase64(buf);
          }
        }
      } catch (_) {}
    }

    if (!useMeetingStore.getState().isVoiceTranslationEnabled) {
      finishCurrentUtterance();
      return;
    }

    const triggerWebAudioFallback = () => {
      if (finished) return;
      const dataUri = base64Audio ? `data:${mimeType};base64,${base64Audio}` : undefined;
      setTtsWebFallbackPayload({
        id: Date.now(),
        dataUri,
        text: truncated,
        lang: tl,
        rate: playbackRate,
      });
      if (fallbackTimer) clearTimeout(fallbackTimer);
      fallbackTimer = setTimeout(finishCurrentUtterance, estimatedMs + 1500);
    };

    // 3. Primary playback via expo-audio using local cache file + mixWithOthers audio focus mode
    if (base64Audio) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const expoAudio = require("expo-audio");
        if (expoAudio && typeof expoAudio.createAudioPlayer === "function") {
          const currentOutputMode = useSettingsStore.getState().audioOutputMode;
          const isEarpiece = currentOutputMode === "earpiece";
          try {
            await expoAudio.setAudioModeAsync?.({
              playsInSilentMode: true,
              interruptionMode: "mixWithOthers",
              shouldRouteThroughEarpiece: isEarpiece,
            });
            if (currentOutputMode === "speaker") {
              InCallManager.setForceSpeakerphoneOn(true);
            } else if (currentOutputMode === "earpiece") {
              InCallManager.setForceSpeakerphoneOn(false);
            } else {
              InCallManager.setForceSpeakerphoneOn(null);
            }
          } catch (_) {}

          let playUri = `data:${mimeType};base64,${base64Audio}`;
          const cacheDir = FileSystem.cacheDirectory || FileSystem.documentDirectory;
          if (cacheDir && typeof FileSystem.writeAsStringAsync === "function") {
            const localFileUri = `${cacheDir}tts_interp_${Date.now()}_${Math.random()
              .toString(36)
              .slice(2, 7)}.${fileExt}`;
            await FileSystem.writeAsStringAsync(localFileUri, base64Audio, {
              encoding: (FileSystem as any).EncodingType?.Base64 || "base64",
            });
            ttsCurrentFileRef.current = localFileUri;
            playUri = localFileUri;
          }

          const player = expoAudio.createAudioPlayer(
            { uri: playUri },
            { updateInterval: 200, keepAudioSessionActive: true }
          );
          ttsPlayerRef.current = player;

          try {
            player.volume = 1.0;
            if (playbackRate > 1.0 && typeof player.setPlaybackRate === "function") {
              player.setPlaybackRate(playbackRate);
            }
          } catch (_) {}

          let switchedToWebFallback = false;
          try {
            player.addListener?.("playbackStatusUpdate", (status: any) => {
              if (status?.error && !switchedToWebFallback) {
                switchedToWebFallback = true;
                triggerWebAudioFallback();
                return;
              }
              if (status?.didJustFinish) {
                finishCurrentUtterance();
              }
            });
          } catch (_) {}

          player.play?.();
          fallbackTimer = setTimeout(finishCurrentUtterance, estimatedMs);
          return;
        }
      } catch (err) {
        console.warn("[VoiceInterpreter] expo-audio playback failed, using WebView fallback:", err);
      }
    }

    // 4. Secondary fallback via hidden WebView HTML5 Audio / SpeechSynthesis
    triggerWebAudioFallback();
  }, [cleanupTtsTempFile, meetingToken, stopAndCleanupTts]);

  const enqueueVoiceTranslation = useCallback(
    (userId: string, name: string, text: string, targetLang: string) => {
      if (!useMeetingStore.getState().isVoiceTranslationEnabled) return;
      const cleanText = text?.trim();
      if (!cleanText || cleanText.length < 2) return;

      const dedupKey = `${userId}:${targetLang}:${cleanText.toLowerCase()}`;
      if (lastSpokenTtsKeyRef.current === dedupKey) return;
      lastSpokenTtsKeyRef.current = dedupKey;

      ttsQueueRef.current.push({
        userId,
        name,
        text: cleanText,
        targetLang,
      });
      void processTtsQueue();
    },
    [processTtsQueue]
  );

  useEffect(() => {
    let isMounted = true;
    reset(); // Reset global store when joining

    // Setup PiP Listener for Android
    let pipListener: any = null;
    let pipActionListener: any = null;
    if (PipService.isAvailable()) {
      // Tell native side a meeting is active — enables auto-PiP on Home press
      PipService.setMeetingActive(true);
      pipListener = PipService.onModeChanged((isInPip: boolean) => {
        if (isMounted) {
          setNativePipMode(isInPip);
          if (isInPip) {
            // Notify service BEFORE setting PiP mode so the transition window is
            // established before any AppState change events arrive
            serviceRef.current?.notifyPipEntered();
            setIsMoreMenuVisible(false);
            setActivePane("none");
          } else {
            // Notify service of PiP exit so the next AppState-active event
            // triggers a lightweight health check rather than a full reconnect
            serviceRef.current?.notifyPipExited();
          }
        }
      });
      // Listen for PiP and Ongoing Notification action button presses (mute/unmute toggle and leave)
      pipActionListener = PipService.onPipAction((data: { action: string }) => {
        if (!isMounted) return;
        if (data.action === 'toggle_mute') {
          toggleMicRef.current?.();
        } else if (data.action === 'leave_immediate') {
          doLeaveRef.current?.();
        } else if (data.action === 'leave') {
          handleLeaveRef.current?.();
        }
      });
    }

    // Default to Speakerphone
    InCallManager.start({ media: "video" });
    InCallManager.setForceSpeakerphoneOn(true);

    if (PipService.isAvailable()) {
      PipService.updateMuteState(isMicMuted);
    }

    async function init() {
      try {
        // We no longer aggressively grab the camera/mic on load!
        // We initialize with an empty MediaStream to bind the RTCView.
        const emptyStream = new MediaStream();
        if (isMounted) {
          setLocalStream(emptyStream);
          localStreamRef.current = emptyStream;
        }

        // ── Reuse pre-connected service from LobbyScreen if available ────────
        // When a user is admitted from the lobby, LobbyScreen stores the live
        // service via setActiveMeetingService() before navigating here.
        // Consuming it skips the WebSocket reconnect entirely.
        const handedOffService = consumeActiveMeetingService();
        const service = handedOffService ?? new MediasoupService(roomId);
        serviceRef.current = service;

        const savedSettings = useSettingsStore.getState();
        service.videoQualityMode = savedSettings.videoQualityMode;
        service.setAudioOutput(savedSettings.audioOutputMode);

        // Auto-detect default spoken & translation language (saved AsyncStorage -> Device Locale -> Cloudflare /api/locale)
        (async () => {
          try {
            const [savedSpoken, savedTranslation] = await Promise.all([
              AsyncStorage.getItem("@konn3ct_spoken_language").catch(() => null),
              AsyncStorage.getItem("@konn3ct_translation_language").catch(() => null),
            ]);
            const detected = detectDeviceCaptionLanguages(undefined, savedSpoken, savedTranslation);
            useMeetingStore.getState().setSpokenLanguage(detected.spokenLanguage);
            useMeetingStore.getState().setTranslationLanguage(detected.translationLanguage);
            service.setSpokenLanguage(detected.spokenLanguage);
            service.setCaptionLanguage(detected.translationLanguage);

            if ((!detected.hasSavedSpoken || !detected.hasSavedTranslation) && !detected.matchedFromDevice) {
              const rawBase = (signalUrl || APP_CONFIG.SIGNALING_URL || "").replace(/^ws(s?):\/\//, "http$1://").replace(/\/+$/, "");
              if (rawBase) {
                const res = await fetch(`${rawBase}/api/locale`).catch(() => null);
                const data = res && res.ok ? await res.json().catch(() => null) : null;
                if (data) {
                  if (!detected.hasSavedSpoken && data.spokenLanguage) {
                    useMeetingStore.getState().setSpokenLanguage(data.spokenLanguage);
                    service.setSpokenLanguage(data.spokenLanguage);
                  }
                  if (!detected.hasSavedTranslation && data.translationLanguage) {
                    useMeetingStore.getState().setTranslationLanguage(data.translationLanguage);
                    service.setCaptionLanguage(data.translationLanguage);
                  }
                }
              }
            }
          } catch {}
        })();

        // Setup Media Callbacks
        service.onStreamUpdate((participants) => {
          if (isMounted) setRemoteStreams(participants);
        });

        service.onSessionStatusChange = async (status) => {
          if (!isMounted) return;
          if (status === "active") {
            setIsConnected(true);
          } else if (status === "ended" || status === "kicked" || status === "denied") {
            forceExitMeetingRef.current?.(status);
          }
        };

        // Fix 11: Reconnection UI callbacks
        service.onReconnecting = (attempt) => {
          if (isMounted) {
            setIsReconnecting(true);
            setReconnectAttempt(attempt);
          }
        };
        service.onReconnected = () => {
          if (isMounted) {
            setIsReconnecting(false);
            setReconnectAttempt(0);
            setMediaRecoveryKey((prev) => prev + 1);
            setCameraKey((prev) => prev + 1);
          }
        };
        service.onReconnectFailed = () => {
          if (isMounted) {
            setIsReconnecting(false);
            // ReconnectionOverlay handles UI for failed state now
          }
        };

        service.onMediaRestored = (replacementStream?: MediaStream) => {
          console.log(`[MeetingScreen] Media restored, replacementStream=${!!replacementStream}`);
          // If tracks were reacquired during recovery, update local stream references
          if (replacementStream) {
            const newAudioTrack = replacementStream.getAudioTracks()[0];
            const newVideoTrack = replacementStream.getVideoTracks()[0];
            if (newAudioTrack && localStreamRef.current) {
              // Stop and replace stale audio track in local stream
              const oldAudioTracks = localStreamRef.current.getAudioTracks();
              oldAudioTracks.forEach(t => {
                if (t !== newAudioTrack) {
                  try { t.stop(); } catch (_) {}
                }
                localStreamRef.current?.removeTrack(t);
              });
              localStreamRef.current.addTrack(newAudioTrack);
            }
            if (newVideoTrack) {
              // Stop stale video tracks, replace with fresh track, and create a new MediaStream
              // so streamURL changes and Android/iOS RTCView binds a fresh hardware surface.
              if (localStreamRef.current) {
                const oldVideoTracks = localStreamRef.current.getVideoTracks();
                oldVideoTracks.forEach(t => {
                  if (t !== newVideoTrack) {
                    try { t.stop(); } catch (_) {}
                  }
                  localStreamRef.current?.removeTrack(t);
                });
                localStreamRef.current.addTrack(newVideoTrack);
              }
            }
            if (localStreamRef.current) {
              const refreshedStream = new MediaStream();
              localStreamRef.current.getTracks().forEach((t) => refreshedStream.addTrack(t));
              localStreamRef.current = refreshedStream;
              setLocalStream(refreshedStream);
            }
          } else if (localStreamRef.current && isMounted) {
            // Even when reusing an existing track (e.g. exitAudioOnlyMode resume),
            // mint a fresh MediaStream reference so React + RTCView always rebind cleanly.
            const refreshedStream = new MediaStream();
            localStreamRef.current.getTracks().forEach((t) => refreshedStream.addTrack(t));
            localStreamRef.current = refreshedStream;
            setLocalStream(refreshedStream);
          }
          if (isMounted) {
            setMediaRecoveryKey((prev) => prev + 1);
            setCameraKey((prev) => prev + 1);
          }
          // Reassert communication audio mode and configured audio output route after interruption/call
          try {
            InCallManager.start({ media: "video" });
            serviceRef.current?.setAudioOutput(useSettingsStore.getState().audioOutputMode);
          } catch (e) {
            console.warn('[MeetingScreen] Failed to reassert audio route:', e);
          }
        };

        // Setup Collaboration Callbacks
        service.onChatMessage = (msg) => {
          const state = useMeetingStore.getState();
          if (msg.userId === state.currentUserId) return;
          const messageId = msg.serverEventId || msg.id || `m-${Date.now()}`;
          state.addChatMessage({
            id: messageId,
            userId: msg.userId,
            name: msg.name || msg.senderName || "Someone",
            message: msg.message || msg.content || "",
            timestamp: msg.timestamp || new Date().toISOString(),
            isPrivate: !!msg.isPrivate,
            fileUrl: msg.fileUrl,
          });

          // Chat toast notification (only when chat panel is closed)
          const currentPane = useMeetingStore.getState().activePane;
          if (currentPane !== 'chat' && isMounted) {
            const toastMsg: ChatToastMessage = {
              id: messageId,
              senderName: msg.name || msg.senderName || 'Someone',
              content: msg.message || msg.content || '',
              isFile: !!msg.fileUrl && !msg.message,
              isImage: false, // Will be determined by extension if needed
              timestamp: Date.now(),
            };
            setChatToastMessages(prev => [toastMsg, ...prev].slice(0, 5));

            // Play notification sound
            if (useSettingsStore.getState().chatNotificationSound) {
              NotificationSoundService.playNotificationSound();
            }
          }
        };
        service.onChatHistory = (msgs) =>
          useMeetingStore.getState().setChatHistory(msgs);
        service.onReaction = (msg) => {
          const state = useMeetingStore.getState();
          // The local client already optimistically added this reaction, ignore the server echo
          if (msg.userId === state.currentUserId) return;

          const reactionObj = {
            id: Math.random().toString(36).substring(7),
            userId: msg.userId,
            name: msg.name || "Participant",
            emoji: msg.reaction || msg.emoji,
            timestamp: msg.timestamp || Date.now(),
          };
          state.addReaction(reactionObj);
        };
        service.onParticipantsList = (list, meta) => {
          const existingParticipants = useMeetingStore.getState().participants;
          const mapP = (p: any) => {
            const existing = existingParticipants.find(
              (ep) => ep.userId === p.userId,
            );
            return {
              userId: p.userId,
              participantId: p.participantId || existing?.participantId || p.userId,
              name: p.name,
              role: p.role,
              isMobile: p.isMobile,
              isMuted: p.isMuted ?? existing?.isMuted ?? true,
              isCameraOn: p.isCameraOn ?? existing?.isCameraOn ?? false,
              audioOnlyMode: p.audioOnlyMode ?? existing?.audioOnlyMode,
              videoSuspendedReason:
                p.videoSuspendedReason ?? existing?.videoSuspendedReason,
              networkQuality: p.networkQuality ?? existing?.networkQuality,
              degradationMode: p.degradationMode ?? existing?.degradationMode,
              audioConnectionStatus:
                p.audioConnectionStatus ?? existing?.audioConnectionStatus,
              status: p.status,
            };
          };
          const inMeeting = list
            .filter((p: any) => p.status !== "waiting")
            .map(mapP);
          const waiting = list
            .filter((p: any) => p.status === "waiting")
            .map(mapP);
          useMeetingStore
            .getState()
            .setParticipantsWithGuard(inMeeting, meta);
          // KV1-PLS-116: participants_list only carries active members from the SFU,
          // so only replace waitingRoom if waiting entries are explicitly present;
          // otherwise prune newly admitted users without wiping waiting participants.
          if (waiting.length > 0) {
            useMeetingStore.getState().setWaitingRoom(waiting);
          } else {
            const activeIds = new Set(inMeeting.map((p: any) => p.userId));
            const currentWaiting = useMeetingStore.getState().waitingRoom;
            if (currentWaiting.some((w) => activeIds.has(w.userId))) {
              useMeetingStore
                .getState()
                .setWaitingRoom(currentWaiting.filter((w) => !activeIds.has(w.userId)));
            }
          }
        };
        service.onUserJoined = (user) => {
          useMeetingStore.getState().addParticipant({
            userId: user.userId,
            participantId: user.participantId || user.userId,
            name: user.name,
            role: user.role,
            isMobile: user.isMobile,
            isMuted: true,
            isCameraOn: false,
            status: "active",
          });
          useMeetingStore.getState().removeWaitingRoomUser(user.userId);
        };
        service.onCaptionReceived = (
          userId,
          text,
          isFinal,
          lang,
          translations,
          senderNameFromServer,
        ) => {
          if (!APP_CONFIG.SHOW_AI_INTELLIGENCE) return;
          const storeState = useMeetingStore.getState();
          const sender = storeState.participants.find((p) => p.userId === userId);
          const senderName =
            senderNameFromServer ||
            sender?.name ||
            `Participant ${userId.substring(0, 6)}`;

          const targetLang = storeState.translationLanguage;
          const baseLang = targetLang ? targetLang.toLowerCase().split("-")[0] : "original";
          const sourceLang = (lang || "en").toLowerCase().split("-")[0];
          const isTranslating = Boolean(
            targetLang &&
              targetLang !== "original" &&
              targetLang !== "off" &&
              baseLang !== "original" &&
              baseLang !== sourceLang
          );
          const isSelfSpeaker =
            userId === storeState.currentUserId ||
            userId === service.currentUserId ||
            userId === service.participantId;

          const serverTranslated =
            isTranslating && translations
              ? translations[targetLang] || translations[baseLang]
              : undefined;
          const cachedClientTranslated = isTranslating
            ? clientTranslationCacheRef.current.get(`${baseLang}:${text.trim()}`)
            : undefined;

          if (serverTranslated && isTranslating) {
            clientTranslationCacheRef.current.set(`${baseLang}:${text.trim()}`, serverTranslated);
          }

          const resolvedTranslation = serverTranslated || cachedClientTranslated;
          const displayText = resolvedTranslation || text;

          const upsertCaption = (captionText: string, preserveTranslatedInterim: boolean) => {
            const now = Date.now();
            useMeetingStore.getState().setCaptions((currCaptions: any[]) => {
              // Auto-prune captions older than 8s
              const fresh = currCaptions.filter(
                (c) => now - (c.timestamp || now) < 8000,
              );
              // Deduplicate identical final text within 4s
              if (
                isFinal &&
                fresh.some(
                  (c) =>
                    c.userId === userId &&
                    c.isFinal &&
                    (c.originalText === text || c.text === captionText) &&
                    now - (c.timestamp || now) < 4000,
                )
              ) {
                return fresh.map((c) =>
                  c.userId === userId && c.originalText === text
                    ? { ...c, text: captionText, isFinal: true }
                    : c
                );
              }
              const newCaptions = [...fresh];
              const lastIdx = newCaptions.findIndex(
                (c) => c.userId === userId && !c.isFinal,
              );
              const existingInterim = lastIdx >= 0 ? newCaptions[lastIdx] : null;
              const effectiveText =
                preserveTranslatedInterim &&
                !isFinal &&
                existingInterim?.originalText &&
                existingInterim.text !== existingInterim.originalText
                  ? existingInterim.text
                  : captionText;
              const entry = {
                userId,
                name: senderName,
                text: effectiveText,
                originalText: text,
                lang: sourceLang,
                isFinal,
                timestamp: now,
              };
              if (lastIdx >= 0) {
                newCaptions[lastIdx] = entry;
              } else {
                newCaptions.push(entry);
              }
              if (newCaptions.length > 4)
                return newCaptions.slice(newCaptions.length - 4);
              return newCaptions;
            });
          };

          const needsClientFallback =
            isTranslating &&
            !resolvedTranslation &&
            (storeState.isCaptionsEnabled || storeState.isVoiceTranslationEnabled);
          upsertCaption(displayText, needsClientFallback);

          // Speak translated final caption if Voice Translation is enabled
          if (
            isFinal &&
            isTranslating &&
            resolvedTranslation &&
            !isSelfSpeaker &&
            useMeetingStore.getState().isVoiceTranslationEnabled
          ) {
            enqueueVoiceTranslation(userId, senderName, resolvedTranslation, baseLang);
          }

          // Client-side translation fallback when server payload does not include targetLang
          if (needsClientFallback) {
            const nowMs = Date.now();
            const lastInterimTs = lastClientInterimTransAtRef.current.get(userId) || 0;
            if (isFinal || nowMs - lastInterimTs >= 300) {
              if (!isFinal) lastClientInterimTransAtRef.current.set(userId, nowMs);
              void translateCaptionClientSide(text, targetLang, sourceLang).then(
                (fallbackTranslated) => {
                  if (
                    fallbackTranslated &&
                    useMeetingStore.getState().translationLanguage === targetLang
                  ) {
                    upsertCaption(fallbackTranslated, false);
                    if (
                      isFinal &&
                      !isSelfSpeaker &&
                      useMeetingStore.getState().isVoiceTranslationEnabled
                    ) {
                      enqueueVoiceTranslation(userId, senderName, fallbackTranslated, baseLang);
                    }
                  }
                }
              );
            }
          }
        };
        service.onUserLeft = (userId) => {
          useMeetingStore.getState().removeParticipant(userId);
          useMeetingStore.getState().removeWaitingRoomUser(userId);
        };
        service.onPollCreate = (poll) =>
          useMeetingStore
            .getState()
            .addPoll({ ...poll, id: poll.pollId || poll.id, isActive: true });
        service.onPollVote = (vote) =>
          useMeetingStore
            .getState()
            .updatePollVote(
              vote.pollId,
              vote.optionId,
              vote.userId
                ? { userId: vote.userId, name: vote.name || "Someone" }
                : undefined,
            );
        service.onPollEnd = (data) =>
          useMeetingStore.getState().endPoll(data.pollId);
        service.onPollHistory = (polls) =>
          useMeetingStore
            .getState()
            .setPolls(
              polls.map((p: any) => ({
                ...p,
                id: p.pollId || p.id,
                isActive: p.isActive !== false,
              })),
            );
        service.onWaitingRoomRequest = (user) =>
          useMeetingStore.getState().addWaitingRoomUser(user);
        service.onForceMute = () => {
          setIsMicMuted(true);
          useMeetingStore.getState().setMicExempted(false);
          if (serviceRef.current?.localAudioProducer) {
            serviceRef.current.pauseMic();
          } else if (serviceRef.current) {
            serviceRef.current.disableMic();
          }
          if (PipService.isAvailable()) {
            PipService.updateMuteState(true);
          }
          Alert.alert("Muted by Host", "The host has muted your microphone.");
        };
        service.onForceVideoOff = () => {
          setIsCameraOff(true);
          if (localStreamRef.current) {
            const track = localStreamRef.current.getVideoTracks()[0];
            if (track) {
              track.stop();
              localStreamRef.current.removeTrack(track);
            }
          }
          if (serviceRef.current) serviceRef.current.disableCamera();
          setCameraKey((k) => k + 1);
          Alert.alert("Camera Disabled", "The host has turned off your camera.");
        };
        service.onRoomSettingsUpdated = (settings) => {
          useMeetingStore.getState().setRoomSettings(settings);
        };
        service.onHandRaise = (msg) => {
          if (msg.userId) {
            const state = useMeetingStore.getState();
            const isLocal =
              msg.userId === state.currentUserId ||
              msg.userId === service.currentUserId;
            state.updateParticipantHandRaise(msg.userId, msg.isHandRaised);

            if (msg.isHandRaised && !isLocal) {
              const isLargeRoom = state.participants.length > 25;
              const isLocalHostOrMod =
                state.isHost ||
                state.currentUserRole === "host" ||
                state.currentUserRole === "co-host";
              if (!isLargeRoom || isLocalHostOrMod) {
                void NotificationSoundService.playHandRaiseSound();
              }
            }
          }
        };
        service.onActiveSpeaker = (userIds) => {
          useMeetingStore.getState().updateParticipantSpeaking(userIds);
        };
        service.onRecordingStarted = () => {
          recordingStoppingRef.current = false;
          setIsRecording(true);
          setRecordingTime(0);
          if (recordingIntervalRef.current)
            clearInterval(recordingIntervalRef.current);
          recordingIntervalRef.current = setInterval(() => {
            setRecordingTime((prev) => prev + 1);
          }, 1000);
          Alert.alert("Recording Started", "Cloud recording has started.");
        };
        service.onRecordingStopping = () => {
          recordingStoppingRef.current = true;
          setIsRecording(false);
          if (recordingIntervalRef.current) {
            clearInterval(recordingIntervalRef.current);
            recordingIntervalRef.current = null;
          }
          setRecordingTime(0);
        };
        service.onRecordingStopped = () => {
          recordingStoppingRef.current = false;
          setIsRecording(false);
          if (recordingIntervalRef.current) {
            clearInterval(recordingIntervalRef.current);
            recordingIntervalRef.current = null;
          }
          setRecordingTime(0);
          Alert.alert("Recording Stopped", "Cloud recording has been stopped.");
        };

        // Screen share callbacks
        service.onScreenShareStarted = (userId, producerId) => {
          console.log(`[MeetingScreen] Screen share started by ${userId}`);
          useMeetingStore.getState().setScreenSharing(userId);
          if (userId && userId !== service.currentUserId) {
            setSelectedScreenShareUserId(userId);
          }
        };
        service.onScreenShareStopped = (userId, producerId) => {
          console.log(`[MeetingScreen] Screen share stopped by ${userId}`);
          if (useMeetingStore.getState().screenSharingUserId === userId) {
            useMeetingStore.getState().setScreenSharing(null);
          }
          // If it was the local user's share that stopped (e.g. OS killed it)
          if (userId === service.currentUserId) {
            setIsScreenSharing(false);
          }
        };
        service.onScreenShareStoppedByHost = (reason) => {
          setIsScreenSharing(false);
          useMeetingStore.getState().setScreenSharing(null);
          Alert.alert(
            "Screen Share Stopped",
            reason || "The host has stopped your screen share.",
          );
        };

        // Participant attention ping / nudge
        service.onParticipantPingReceived = (data) => {
          try {
            Vibration.vibrate([0, 300, 150, 300]);
          } catch (_) {}
          if (useSettingsStore.getState().chatNotificationSound) {
            NotificationSoundService.playNotificationSound();
          }
          service.pingDeliveryAck(data.pingId, data.roomId);
          Alert.alert(
            "Attention Nudge 👋",
            `${data.fromName || data.senderDisplayName || "Host"} is requesting your attention in the meeting.`,
          );
        };

        // Sync active panel from host (Q&A, Whiteboard, Docs disabled on mobile)
        service.onSyncPanel = (panel) => {
          if (panel === "none") {
            useMeetingStore.getState().setActivePane("none");
          }
        };

        // Donation status & live donation celebration notifications (matches Web meeting-context.tsx)
        service.onDonationStatusReceived = (active) => {
          if (!isMounted || !APP_CONFIG.SHOW_DONATIONS || APP_CONFIG.GOV_LOGIN) return;
          const toastMsg: ChatToastMessage = {
            id: `donation-status-${Date.now()}`,
            senderName: "Support & Offering 🎁",
            content: active
              ? "The host has enabled Donations/Offerings."
              : "Donations/Offerings have been disabled.",
            isFile: false,
            isImage: false,
            timestamp: Date.now(),
          };
          setChatToastMessages((prev) => [toastMsg, ...prev].slice(0, 5));
        };

        service.onDonationSuccessReceived = (userId, name, amount, currency) => {
          if (!isMounted || !APP_CONFIG.SHOW_DONATIONS || APP_CONFIG.GOV_LOGIN) return;
          const toastMsg: ChatToastMessage = {
            id: `donation-success-${Date.now()}`,
            senderName: "New Donation 🎁",
            content: `${name || "Supporter"} just donated ${currency || "NGN"} ${Number(amount || 0).toLocaleString()}!`,
            isFile: false,
            isImage: false,
            timestamp: Date.now(),
          };
          setChatToastMessages((prev) => [toastMsg, ...prev].slice(0, 5));
          if (useSettingsStore.getState().chatNotificationSound) {
            NotificationSoundService.playNotificationSound();
          }
        };

        // Role change notification
        service.onRoleChanged = (userId, newRole) => {
          if (userId === service.currentUserId) {
            const roleLabel: Record<string, string> = {
              host: "Host",
              "co-host": "Co-host",
              presenter: "Presenter",
              attendee: "Attendee",
              guest: "Guest",
            };
            Alert.alert(
              "Role Updated",
              `Your role has been updated to ${roleLabel[newRole] || newRole}.`,
            );
          }
        };

        const applyInitialMedia = async () => {
          if (!localStreamRef.current || !serviceRef.current || !isMounted)
            return;

          let audioTrack = null;
          if (initialMicOn) {
            try {
              const audioStream = await mediaDevices.getUserMedia({
                audio: {
                  echoCancellation: true,
                  noiseSuppression: true,
                  autoGainControl: true,
                } as any,
              });
              const track = audioStream.getAudioTracks()[0];
              if (track) {
                localStreamRef.current.addTrack(track);
                await serviceRef.current.enableMic(track);
                setIsMicMuted(false);
                audioTrack = track;
              }
            } catch (err) {
              console.error("Failed to get initial mic", err);
            }
          }

          let videoTrack = null;
          if (initialCameraOn) {
            try {
              const videoStream = await mediaDevices.getUserMedia({
                video: {
                  width: { ideal: 1280 },
                  height: { ideal: 720 },
                  frameRate: { ideal: 24, max: 30 },
                  facingMode: "user",
                },
              });
              const track = videoStream.getVideoTracks()[0];
              if (track) {
                localStreamRef.current.addTrack(track);
                await serviceRef.current.enableCamera(track);
                useMeetingStore.getState().setIsFrontCamera(true);
                setIsCameraOff(false);
                setCameraKey((k) => k + 1);
                videoTrack = track;
              }
            } catch (err) {
              console.error("Failed to get initial camera", err);
            }
          }

          // Start foreground service with appropriate type flags (only if meeting is still active)
          // Always include FG_TYPE_MICROPHONE so Android 11-14 keeps mic capture alive in background/Recents
          if (isMounted && !leavingRef.current) {
            let serviceFlags = FG_TYPE_MEDIA_PLAYBACK | FG_TYPE_MICROPHONE;
            if (videoTrack) serviceFlags |= FG_TYPE_CAMERA;
            MeetingService.start(
              displayedMeetingTitle
                ? `${APP_CONFIG.APP_NAME} • ${displayedMeetingTitle}`
                : `${APP_CONFIG.APP_NAME} Meeting`,
              serviceFlags,
            );
            MeetingService.updateMuteState(!audioTrack);
          }
        };

        if (handedOffService) {
          // Already connected and admitted via LobbyScreen — start broadcasting immediately
          // Replay events (participants_list, chat_history, etc.) that fired
          // during the admit flow before these callbacks were registered.
          //
          // IMPORTANT: reset() above wiped currentUserId/currentUserRole from
          // the Zustand store, but the service still has the values from the
          // session_status message (which won't fire again). Restore them BEFORE
          // replaying events so the participant filter can exclude the local user.
          if (service.currentUserId) {
            useMeetingStore
              .getState()
              .setCurrentUser(
                service.currentUserId,
                service.currentUserRole || "attendee",
              );
          }
          service.replayCachedEvents();
          if (isMounted) {
            await applyInitialMedia();
            setIsConnected(true);
          }
        } else {
          // Normal path: connect fresh (e.g. host starting a meeting directly)
          const initialStatus = await service.connect(meetingToken, signalUrl);
          if (!isMounted) return;

          if (initialStatus === "active") {
            await applyInitialMedia();
            setIsConnected(true);
          }
        }
      } catch (err: any) {
        console.error("Meeting failed to initialize", err);
        if (isMounted) {
          const reason = err?.message || "";
          // The WS close reason contains HTTP status when upgrade fails
          const is404 = reason.includes("404");
          Alert.alert(
            is404 ? "Room Not Found" : "Connection Failed",
            is404
              ? `Could not find room "${roomId}".\n\nRoom IDs are case-sensitive — make sure the capitalisation matches exactly.`
              : "Failed to connect to the meeting. Please check your connection and try again.",
            [{ text: "OK", onPress: () => navigation.goBack() }],
          );
        }
      }
    }

    init();

    return () => {
      isMounted = false;
      stopAndCleanupTts();
      InCallManager.stop();
      NotificationSoundService.cleanup();
      if (serviceRef.current) {
        serviceRef.current.disconnect();
      }
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((track) => track.stop());
      }
      if (pipListener) {
        pipListener.remove();
      }
      if (pipActionListener) {
        pipActionListener.remove();
      }
      // Tell native side meeting is no longer active — disables auto-PiP on Home
      PipService.setMeetingActive(false);
      // Stop the foreground service
      MeetingService.stop();
      if (recordingIntervalRef.current) {
        clearInterval(recordingIntervalRef.current);
      }
      reset();
    };
  }, []);

  // Keep native PiP and ongoing call notification mute action synchronized whenever isMicMuted changes
  useEffect(() => {
    if (PipService.isAvailable()) {
      PipService.updateMuteState(isMicMuted);
    }
    MeetingService.updateMuteState(isMicMuted);
  }, [isMicMuted]);

  // ── AppState foreground/background handler ────────────────────────────────
  // When the app comes back from background, the WebSocket may have been
  // killed by the OS. This proactively checks and reconnects if needed.
  // Preserves media state on background to restore after reconnection.
  useEffect(() => {
    const appStateRef = { current: AppState.currentState };
    const subscription = AppState.addEventListener('change', (nextAppState) => {
      if (
        appStateRef.current === 'active' &&
        nextAppState.match(/inactive|background/)
      ) {
        // Going to background — preserve media state and ensure PiP enters if eligible
        console.log('[MeetingScreen] App going to background, preserving media state...');
        serviceRef.current?.preserveMediaState();
        if (!leavingRef.current && PipService.isAvailable()) {
          PipService.enter();
        }
      }
      if (
        appStateRef.current.match(/inactive|background/) &&
        nextAppState === 'active'
      ) {
        console.log('[MeetingScreen] App returned to foreground, checking WS...');
        serviceRef.current?.handleAppForeground();
      }
      appStateRef.current = nextAppState;
    });

    // Listen to Android AudioFocus & AudioManager mode changes (WhatsApp / VoIP / cellular calls)
    // so loudspeaker and microphone recover automatically even if the app stayed in PiP or foreground
    const audioFocusSub = DeviceEventEmitter.addListener(
      'onAudioFocusChange',
      (data: { eventText?: string; eventCode?: number }) => {
        if (leavingRef.current || !serviceRef.current) return;
        const eventText = data?.eventText || '';
        if (
          eventText === 'AUDIOFOCUS_LOSS' ||
          eventText === 'AUDIOFOCUS_LOSS_TRANSIENT' ||
          eventText === 'AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK'
        ) {
          serviceRef.current.notifyExternalAudioInterruption(eventText);
        } else if (
          eventText === 'AUDIOFOCUS_GAIN' ||
          eventText === 'AUDIOFOCUS_GAIN_TRANSIENT' ||
          eventText === 'AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK'
        ) {
          void serviceRef.current.handleExternalAudioInterruptionEnded(eventText);
        }
      },
    );

    const audioModeSub = DeviceEventEmitter.addListener(
      'KonnAudioModeChanged',
      (data: { mode?: number; state?: string }) => {
        if (leavingRef.current || !serviceRef.current) return;
        if (data?.state === 'call_active') {
          serviceRef.current.notifyExternalAudioInterruption(`audio_mode_${data.mode}`);
        } else if (data?.state === 'call_ended') {
          void serviceRef.current.handleExternalAudioInterruptionEnded(`audio_mode_${data.mode}`);
        }
      },
    );

    // Android Bluetooth / wired headset hot-plug route change recovery
    const androidAudioRouteSub = DeviceEventEmitter.addListener(
      'KonnAudioRouteChanged',
      (data?: { action?: string; desiredRoute?: string }) => {
        if (leavingRef.current || !serviceRef.current) return;
        if (data?.action === 'added') {
          const currentMode = useSettingsStore.getState().audioOutputMode;
          if (currentMode === 'speaker') {
            useSettingsStore.getState().setAudioOutputMode('auto');
            serviceRef.current.setAudioOutput('auto');
            return;
          }
        }
        serviceRef.current.restoreAudioRouteAfterInterruption(`android_route_${data?.action || 'change'}`);
        void serviceRef.current._refreshActiveMicAfterInterruption?.();
      },
    );

    // Native foreground-service heartbeat (fires every 8s on Android main Looper even when
    // JS timers are throttled while viewing a PDF or another app during screen share)
    const heartbeatSub = DeviceEventEmitter.addListener(
      'KonnMeetingHeartbeat',
      (data?: { timestamp?: number }) => {
        if (leavingRef.current || !serviceRef.current) return;
        serviceRef.current.handleNativeHeartbeat(data?.timestamp);
      },
    );

    // iOS AVAudioSession interruption, media-services reset & route-change recovery
    let iosAudioInterruptionSub: { remove?: () => void } | null = null;
    let iosAudioRouteSub: { remove?: () => void } | null = null;
    if (Platform.OS === 'ios' && NativeModules.KonnIosAudioSession) {
      try {
        const iosAudioEmitter = new NativeEventEmitter(NativeModules.KonnIosAudioSession);
        iosAudioInterruptionSub = iosAudioEmitter.addListener(
          'KonnIosAudioInterruption',
          (data?: { state?: string; reason?: string }) => {
            if (leavingRef.current || !serviceRef.current) return;
            if (data?.state === 'began') {
              serviceRef.current.notifyExternalAudioInterruption(
                data.reason || 'ios_av_interruption_began',
              );
            } else if (data?.state === 'ended' || data?.state === 'reset') {
              void serviceRef.current.handleExternalAudioInterruptionEnded(
                data.reason || 'ios_av_interruption_ended',
              );
            }
          },
        );
        iosAudioRouteSub = iosAudioEmitter.addListener(
          'KonnIosAudioRouteChanged',
          (data?: { reason?: number; reasonName?: string }) => {
            if (leavingRef.current || !serviceRef.current) return;
            // When AirPods/Bluetooth/wired headset is newly connected on iOS, avoid overriding it
            // back to loudspeaker if the user was on default 'speaker' mode.
            if (data?.reasonName === 'new_device') {
              const currentMode = useSettingsStore.getState().audioOutputMode;
              if (currentMode === 'speaker') {
                useSettingsStore.getState().setAudioOutputMode('auto');
                serviceRef.current.setAudioOutput('auto');
                return;
              }
            }
            serviceRef.current.restoreAudioRouteAfterInterruption(
              `ios_route_${data?.reasonName || 'change'}`,
            );
          },
        );
      } catch (err) {
        console.warn('[MeetingScreen] Failed to attach iOS audio session listeners:', err);
      }
    }

    return () => {
      subscription.remove();
      audioFocusSub?.remove?.();
      audioModeSub?.remove?.();
      androidAudioRouteSub?.remove?.();
      heartbeatSub?.remove?.();
      iosAudioInterruptionSub?.remove?.();
      iosAudioRouteSub?.remove?.();
    };
  }, []);

  const leavingRef = useRef(false);
  const hasForcedExitRef = useRef(false);
  const forceExitMeetingRef = useRef<((reason: string) => void) | null>(null);

  const forceExitMeeting = useCallback((reason: string) => {
    if (hasForcedExitRef.current) return;
    hasForcedExitRef.current = true;
    leavingRef.current = true;
    
    setIsReconnecting(false);
    setIsMoreMenuVisible(false);
    useMeetingStore.getState().setActivePane("none");
    if (PipService.isAvailable()) {
      PipService.setMeetingActive(false);
    }
    
    if (serviceRef.current) {
      serviceRef.current.disconnect();
      serviceRef.current = null;
    }
    MeetingService.stop();
    
    const isGuest = !useAuthStore.getState().token;
    if (isGuest) {
      navigation.reset({ index: 0, routes: [{ name: "GuestJoin" as any }] });
    } else {
      navigation.reset({ index: 0, routes: [{ name: "MainTabs" as any }] });
    }
    
    const messages: Record<string, string> = {
      ended: "The host has ended this meeting for everyone.",
      kicked: "You have been removed from the meeting by the host.",
      denied: "Your request to join was denied by the host.",
    };
    
    setTimeout(() => {
      const targetRoute = isGuest ? "GuestJoin" : "MainTabs";
      const buttons: Array<{ text: string; onPress?: () => void }> = [
        {
          text: "Join Another Meeting",
          onPress: () => navigation.reset({ index: 0, routes: [{ name: targetRoute as any }] }),
        },
        { text: "OK" },
      ];
      Alert.alert(
        reason === 'ended' ? "Meeting Ended" : reason === 'kicked' ? "Removed from Meeting" : "Entry Denied",
        messages[reason] || messages.ended,
        buttons
      );
    }, 500);
  }, [navigation]);

  forceExitMeetingRef.current = forceExitMeeting;

  const doLeave = useCallback(() => {
    leavingRef.current = true; // signal the beforeRemove guard to allow this navigation
    if (PipService.isAvailable()) {
      PipService.setMeetingActive(false);
    }
    MeetingService.stop();
    if (serviceRef.current) {
      serviceRef.current.sendLeaveMeeting();
      serviceRef.current.disconnect();
      serviceRef.current = null;
    }
    // Guest users (no token) go back to the GuestJoin screen; logged-in users go to MainTabs
    const isGuest = !useAuthStore.getState().token;
    if (isGuest) {
      navigation.reset({ index: 0, routes: [{ name: "GuestJoin" as any }] });
    } else {
      navigation.replace("MainTabs");
    }
  }, [navigation]);

  doLeaveRef.current = doLeave;

  const handleLeave = useCallback(() => {
    if (currentUserRole === "host" || currentUserRole === "co-host") {
      Alert.alert(
        "End or Leave Meeting?",
        "As a host or co-host, you can end the meeting for everyone or just leave the meeting.",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Leave Meeting",
            onPress: doLeave,
          },
          {
            text: "End Meeting for All",
            style: "destructive",
            onPress: () => {
              if (serviceRef.current) {
                serviceRef.current.endMeetingForAll();
              }
              doLeave();
            },
          },
        ],
      );
    } else {
      Alert.alert(
        "Leave meeting?",
        "Are you sure you want to leave this meeting?",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Leave Meeting",
            style: "destructive",
            onPress: doLeave,
          },
        ],
      );
    }
  }, [currentUserRole, doLeave]);

  handleLeaveRef.current = handleLeave;

  // Intercept hardware back (Android) and swipe-back gesture to show leave dialog
  useEffect(() => {
    if (isPipMode) {
      serviceRef.current?.notifyPipEntered();
      setIsMoreMenuVisible(false);
      setActivePane("none");
    }
  }, [isPipMode, setActivePane]);

  useEffect(() => {
    // Disable iOS native edge swipe-back gesture so UIKit cannot visually pop the
    // meeting screen behind React's back while audio/WebRTC stays connected
    navigation.setOptions?.({
      gestureEnabled: false,
      fullScreenGestureEnabled: false,
    });

    // React Navigation: fires before the screen is removed by gesture or header back button
    const unsubscribe = navigation.addListener("beforeRemove", (e) => {
      if (leavingRef.current) return; // doLeave set this — let the navigation through
      e.preventDefault();
      handleLeave();
    });

    // Android hardware back button
    const backSub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (fullScreenCameraTargetId !== null) {
        setFullScreenCameraTargetId(null);
        setShowCameraFullScreenChrome(true);
        return true;
      }
      if (isScreenShareFullScreen) {
        setIsScreenShareFullScreen(false);
        setShowFullScreenChrome(true);
        return true;
      }
      handleLeave();
      return true; // prevent default back behaviour
    });

    return () => {
      unsubscribe();
      backSub.remove();
    };
  }, [navigation, handleLeave, isScreenShareFullScreen, fullScreenCameraTargetId]);

  const copyMeetingLink = async () => {
    const edgeFrontendUrl =
      process.env.EXPO_PUBLIC_EDGE_FRONTEND_URL ||
      "https://meet.konn3ct.com";
    const meetingUrl = `${edgeFrontendUrl}/join/${roomId}`;
    await Clipboard.setStringAsync(meetingUrl);

    const shareMeetingInvite = async () => {
      const inviter = localUserName && localUserName !== "Me" ? localUserName : "Your colleague";
      const shareMessage =
        `🎥 You're invited to join a live ${APP_CONFIG.APP_NAME} Meeting!\n\n` +
        `✨ Room: ${roomId}\n` +
        `👤 Invited by: ${inviter}\n` +
        `🟢 Status: Live now — we're waiting for you!\n\n` +
        `🔗 Tap below to join instantly:\n${meetingUrl}`;

      try {
        if (PipService.isAvailable()) PipService.setSuppressPip(true);
        await Share.share({
          title: `Join Live Meeting: ${roomId}`,
          message: shareMessage,
          url: meetingUrl,
        });
      } catch (error) {
        console.error("[MeetingScreen] Error sharing meeting link:", error);
      } finally {
        setTimeout(() => {
          if (PipService.isAvailable()) PipService.setSuppressPip(false);
        }, 500);
      }
    };

    Alert.alert(
      "Meeting Link Copied! 🎉",
      `${meetingUrl}\n\nShare this link with others so they can join your meeting.`,
      [
        { text: "OK", style: "cancel" },
        { text: "Share", onPress: () => { void shareMeetingInvite(); } },
      ],
    );
  };

  const handleManualAudioFix = useCallback(async () => {
    if (!serviceRef.current || isFixingAudio) return;
    setIsFixingAudio(true);
    setIsAudioStuckReconnecting(false);
    try {
      await serviceRef.current.forceResetAudio();
    } finally {
      setIsFixingAudio(false);
    }
  }, [isFixingAudio]);

  const localAudioStatusForWatchdog = useMeetingStore(
    (s) => s.participants.find((p) => p.userId === s.currentUserId)?.audioConnectionStatus,
  );
  useEffect(() => {
    if (localAudioStatusForWatchdog === "connecting" || localAudioStatusForWatchdog === "reconnecting") {
      const timer = setTimeout(() => {
        setIsAudioStuckReconnecting(true);
      }, 8000);
      return () => clearTimeout(timer);
    }
    setIsAudioStuckReconnecting(false);
  }, [localAudioStatusForWatchdog]);

  const toggleMic = async () => {
    const activeStream = localStream || localStreamRef.current || new MediaStream();
    if (!localStream) {
      localStreamRef.current = activeStream;
      setLocalStream(activeStream);
    }

    if (isMicMuted) {
      // Turning ON
      const state = useMeetingStore.getState();
      const isPrivileged =
        state.currentUserRole === "host" || state.currentUserRole === "co-host";
      if (state.micLocked && !isPrivileged && !state.micExempted) {
        Alert.alert("Microphones Locked", "Microphones are locked by the host.");
        return;
      }

      // Clear host ask-to-unmute prompt if active
      if (state.askToUnmuteHostName) {
        state.setAskToUnmuteHostName(null);
      }

      try {
        // Re-assert audio session & route (explicitly reactivates iOS AVAudioSession)
        const currentAudioMode = useSettingsStore.getState().audioOutputMode;
        try {
          if (Platform.OS === "ios" && NativeModules.KonnIosAudioSession?.reactivateAudioSession) {
            await NativeModules.KonnIosAudioSession.reactivateAudioSession(currentAudioMode);
          }
          InCallManager.start({ media: "video" });
          serviceRef.current?.setAudioOutput(currentAudioMode);
        } catch (_) {}

        // Fast-path: only resume existing producer when no interruption occurred,
        // the track is live & not OS-muted, AND sendTransport ICE is healthy.
        const existingTrack = activeStream.getAudioTracks()[0];
        const needsFreshTrack = serviceRef.current?.needsFreshMicTrack?.() ?? false;
        const isTransportHealthy = serviceRef.current?.isSendTransportHealthy?.() ?? false;
        if (
          !needsFreshTrack &&
          isTransportHealthy &&
          serviceRef.current?.localAudioProducer &&
          !serviceRef.current.localAudioProducer.closed &&
          existingTrack &&
          existingTrack.readyState === "live" &&
          !existingTrack.muted
        ) {
          await serviceRef.current.resumeMic(existingTrack as any);
          setIsMicMuted(false);
          if (PipService.isAvailable()) PipService.updateMuteState(false);
          return;
        }

        // Stop and remove any stale pre-call/interrupted audio tracks before requesting a new mic track
        activeStream.getAudioTracks().forEach((t) => {
          try { t.stop(); } catch (_) {}
          activeStream.removeTrack(t);
        });

        let stream: any;
        try {
          stream = await mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            } as any,
          });
        } catch (_firstErr) {
          stream = await mediaDevices.getUserMedia({ audio: true } as any);
        }
        const track = stream.getAudioTracks()[0];
        if (track) {
          activeStream.addTrack(track);
          if (serviceRef.current) await serviceRef.current.enableMic(track, false);
          setIsMicMuted(false);
          if (PipService.isAvailable()) PipService.updateMuteState(false);
        }
      } catch (err) {
        console.error("Failed to get mic", err);
        Alert.alert("Microphone Error", "Could not access the microphone.");
      }
    } else {
      // Turning OFF — fast-path pause producer without tearing it down on the server
      if (
        serviceRef.current?.localAudioProducer &&
        !serviceRef.current.localAudioProducer.closed
      ) {
        serviceRef.current.pauseMic();
      } else {
        const track = activeStream.getAudioTracks()[0];
        if (track) {
          track.stop();
          activeStream.removeTrack(track);
        }
        if (serviceRef.current) serviceRef.current.disableMic();
      }
      setIsMicMuted(true);
      if (PipService.isAvailable()) PipService.updateMuteState(true);
    }
  };

  // Keep PiP action handler ref up to date
  toggleMicRef.current = toggleMic;

  const toggleCamera = async () => {
    if (!localStream) return;

    if (isCameraOff) {
      // Turning ON
      const state = useMeetingStore.getState();
      const isPrivileged = state.currentUserRole === "host" || state.currentUserRole === "co-host";
      if (state.videoLocked && !isPrivileged) {
        Alert.alert("Cameras Locked", "Cameras are locked by the host.");
        return;
      }

      try {
        const qualityMode = useSettingsStore.getState().videoQualityMode;
        const desiredFacingMode = useMeetingStore.getState().isFrontCamera ? "user" : "environment";
        const videoConstraints =
          qualityMode === "sd"
            ? {
                width: { ideal: 640 },
                height: { ideal: 360 },
                frameRate: { ideal: 20, max: 24 },
                facingMode: desiredFacingMode,
              }
            : {
                width: { ideal: 1280 },
                height: { ideal: 720 },
                frameRate: {
                  ideal: qualityMode === "hd" ? 30 : 24,
                  max: 30,
                },
                facingMode: desiredFacingMode,
              };
        const stream = await mediaDevices.getUserMedia({
          video: videoConstraints,
        });
        const track = stream.getVideoTracks()[0];
        if (track) {
          localStream.addTrack(track);
          if (serviceRef.current) await serviceRef.current.enableCamera(track);
          setIsCameraOff(false);
          setCameraKey((k) => k + 1); // bump key to remount RTCView
        }
      } catch (err) {
        console.error("Failed to get camera", err);
        Alert.alert("Camera Error", "Could not access the camera.");
      }
    } else {
      // Turning OFF
      const track = localStream.getVideoTracks()[0];
      if (track) {
        track.stop();
        localStream.removeTrack(track);
      }
      if (serviceRef.current) serviceRef.current.disableCamera();
      setIsCameraOff(true);
      setCameraKey((k) => k + 1);
    }
  };

  const toggleHandRaise = () => {
    const newState = !isHandRaisedLocally;
    setIsHandRaisedLocally(newState);
    if (serviceRef.current) {
      serviceRef.current.sendHandRaise(newState);
    }
  };

  const toggleScreenShare = async () => {
    if (!serviceRef.current) return;

    if (Platform.OS !== "android" && Platform.OS !== "ios") {
      Alert.alert(
        "Not Supported",
        "Screen sharing is only available on iOS, iPadOS, and Android.",
      );
      return;
    }

    if (!isScreenSharing && !effectiveScreenSharePermission) {
      Alert.alert(
        "Screen Share Restricted",
        "The host has restricted screen sharing in this meeting.",
      );
      return;
    }

    try {
      if (isScreenSharing) {
        // Stop sharing (on iOS, closing the Unix socket also terminates the ReplayKit Broadcast Extension)
        console.log("[ScreenShare-Diag] User requested stop screen share from MeetingScreen");
        serviceRef.current.disableScreenShare();
        setIsScreenSharing(false);
        useMeetingStore.getState().setScreenSharing(null);
      } else {
        // Start sharing:
        // On iOS/iPadOS, enableScreenShare() calls getDisplayMedia() which binds the App Group
        // AF_UNIX server socket (`rtc_SSFD`), then we show ReplayKit's native Broadcast Picker sheet.
        console.log("[ScreenShare-Diag] User requested start screen share from MeetingScreen");
        const screenTrack = await serviceRef.current.enableScreenShare();
        if (screenTrack) {
          setIsScreenSharing(true);
          useMeetingStore
            .getState()
            .setScreenSharing(serviceRef.current.currentUserId || "local");
          // Chain onto MediasoupService's onended handler instead of overwriting it
          const prevOnEnded = screenTrack.onended;
          screenTrack.onended = (ev?: any) => {
            if (typeof prevOnEnded === "function") {
              prevOnEnded.call(screenTrack, ev);
            } else {
              serviceRef.current?.disableScreenShare();
            }
            setIsScreenSharing(false);
            useMeetingStore.getState().setScreenSharing(null);
          };

          if (Platform.OS === "ios") {
            const reactTag = screenCapturePickerRef.current
              ? findNodeHandle(screenCapturePickerRef.current)
              : null;
            if (reactTag && NativeModules.ScreenCapturePickerViewManager?.show) {
              NativeModules.ScreenCapturePickerViewManager.show(reactTag);
            } else {
              console.warn(
                "[ScreenShare-Diag] iOS ScreenCapturePickerViewManager.show unavailable — rebuild native iOS app with BroadcastExtension.",
              );
            }
          }
        }
      }
    } catch (err: any) {
      console.error("[ScreenShare-Diag] MeetingScreen toggleScreenShare error:", err);
      setIsScreenSharing(false);
      useMeetingStore.getState().setScreenSharing(null);
      if (err?.message !== "Screen share already active") {
        Alert.alert(
          "Screen Share Failed",
          "Could not start screen sharing. Please try again.",
        );
      }
    }
  };

  // Synchronized Meeting Duration Timer (based on server meetingStartedAt or local join time)
  useEffect(() => {
    if (!isConnected) return;
    const baseStart = meetingStartedAt || Date.now();
    const tick = () => {
      const elapsed = Math.max(0, Math.floor((Date.now() - baseStart) / 1000));
      setMeetingElapsedSeconds(elapsed);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [isConnected, meetingStartedAt]);

  // Alone-in-Room Idle Timeout (30 minutes alone -> 60s countdown prompt)
  useEffect(() => {
    if (!isConnected) return;
    const nonBotParticipants = participants.filter(
      (p) => p.role !== "bot" && p.role !== "recorder",
    );
    const isAlone = nonBotParticipants.length <= 1 && remoteStreams.length === 0;
    if (!isAlone) {
      setIdleCountdown(null);
      return;
    }

    const idleTimer = setTimeout(() => {
      setIdleCountdown(60);
    }, 30 * 60 * 1000);

    return () => clearTimeout(idleTimer);
  }, [isConnected, participants, remoteStreams.length]);

  useEffect(() => {
    if (idleCountdown === null) return;
    if (idleCountdown <= 0) {
      doLeave();
      return;
    }
    const cdTimer = setTimeout(() => {
      setIdleCountdown((prev) => (prev !== null ? prev - 1 : null));
    }, 1000);
    return () => clearTimeout(cdTimer);
  }, [idleCountdown, doLeave]);

  // Sync recording state with the presence of a recording bot participant (matches Web meeting-context.tsx).
  // - Activates recording UI if a bot is present and recording is not currently stopping.
  // - Stops recording UI and clears the REC timer when the bot leaves the meeting.
  useEffect(() => {
    const hasBot = participants.some((p) => isSystemParticipant(p));
    if (hasBot) {
      hadBotRef.current = true;
      if (!isRecording && !recordingStoppingRef.current) {
        setIsRecording(true);
        setRecordingTime(0);
        if (recordingIntervalRef.current)
          clearInterval(recordingIntervalRef.current);
        recordingIntervalRef.current = setInterval(() => {
          setRecordingTime((prev) => prev + 1);
        }, 1000);
      }
    } else if (hadBotRef.current) {
      hadBotRef.current = false;
      recordingStoppingRef.current = false;
      setIsRecording(false);
      if (recordingIntervalRef.current) {
        clearInterval(recordingIntervalRef.current);
        recordingIntervalRef.current = null;
      }
      setRecordingTime(0);
    }
  }, [participants, isRecording]);

  const toggleRecording = () => {
    if (serviceRef.current) {
      if (!isRecording) {
        recordingStoppingRef.current = false;
        serviceRef.current.sendStartRecording();
      } else {
        recordingStoppingRef.current = true;
        serviceRef.current.sendStopRecording();
        setIsRecording(false);
        if (recordingIntervalRef.current) {
          clearInterval(recordingIntervalRef.current);
          recordingIntervalRef.current = null;
        }
        setRecordingTime(0);
      }
    }
  };

  const sendReaction = (emoji: string) => {
    if (serviceRef.current) {
      serviceRef.current.sendReaction(emoji);
      // Show it locally
      useMeetingStore.getState().addReaction({
        id: Math.random().toString(36).substr(7),
        userId: "me",
        name: "You",
        emoji,
        timestamp: Date.now(),
      });
    }
  };

  const enterPip = () => {
    console.log(
      "[PiP] enterPip called. isAvailable:",
      PipService.isAvailable(),
    );
    if (PipService.isAvailable()) {
      console.log("[PiP] Calling PipService.enter(16, 9)...");
      PipService.enter(16, 9);
    } else {
      Alert.alert(
        "Not Supported",
        "Picture-in-Picture is only supported on Android.",
      );
    }
  };

  const formatTime = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  };

  // Build a unified list of remote participants by merging the Zustand store
  // (authoritative list of who is in the meeting) with remoteStreams (media tracks).
  // This ensures participants with mic+camera OFF still get a visible card.
  // Excludes system/recorder bots (matches Web getVisibleHumanParticipants).
  const mergedRemoteParticipants = useMemo(() => {
    // Start with store participants, excluding the local user and any system/recorder bots
    const remoteParticipants = participants.filter(
      (p) => p.userId !== currentUserId && !isSystemParticipant(p),
    );
    const mapped = remoteParticipants.map((p) => {
      const stream = remoteStreams.find((rs) => rs.id === p.userId);
      const pinEntry = pinnedParticipants.find(
        (pin) =>
          pin.userId === p.userId ||
          (p.participantId && pin.participantId === p.participantId),
      );
      return {
        userId: p.userId,
        participantId: p.participantId,
        name: p.name || stream?.name || `User ${p.userId?.substring(0, 4)}`,
        stream: stream?.stream || null,
        screenStream: stream?.screenStream || null,
        isMuted: p.isMuted,
        isCameraOn: p.isCameraOn,
        isHandRaised: p.isHandRaised,
        handRaisedAt: p.handRaisedAt,
        isSpeaking: p.isSpeaking,
        role: p.role,
        networkQuality: p.networkQuality,
        degradationMode: p.degradationMode,
        audioConnectionStatus: p.audioConnectionStatus,
        audioOnlyMode: p.audioOnlyMode,
        videoSuspendedReason: p.videoSuspendedReason,
        isPinned: Boolean(pinEntry),
        pinnedAt: pinEntry?.pinnedAt ?? null,
      };
    });

    return mapped.sort((a, b) => {
      if (a.isPinned !== b.isPinned) {
        return a.isPinned ? -1 : 1;
      }
      if (a.isPinned && b.isPinned) {
        return (a.pinnedAt || 0) - (b.pinnedAt || 0);
      }
      return 0;
    });
  }, [participants, remoteStreams, currentUserId, pinnedParticipants]);

  const localPinEntry = useMemo(
    () =>
      pinnedParticipants.find(
        (pin) =>
          pin.userId === currentUserId ||
          (localParticipant?.participantId &&
            pin.participantId === localParticipant.participantId),
      ) || null,
    [pinnedParticipants, currentUserId, localParticipant?.participantId],
  );
  const isLocalParticipantPinned = Boolean(localPinEntry);

  const canModeratePins =
    isHost || currentUserRole === "host" || currentUserRole === "co-host";

  const totalItems = mergedRemoteParticipants.length + (isPipMode ? 0 : 1);
  const botParticipantCount = useMemo(
    () => participants.filter((p) => isSystemParticipant(p)).length,
    [participants],
  );
  const displayedHumanCount = Math.max(
    Math.max(0, totalParticipantCount - botParticipantCount),
    getVisibleHumanParticipants(participants).length,
    totalItems,
  );
  const multiParticipantTileLayout = useMemo(() => {
    const stageTop = safeTop + 62;
    const stageBottom = safeBottom + (isScreenSharing ? 144 : isTablet ? 104 : 92);
    return computeMultiParticipantTileLayout({
      totalItems,
      isTablet,
      isLandscape,
      stageWidth: Math.max(300, winWidth - 16),
      stageHeight: Math.max(320, winHeight - stageTop - stageBottom),
    });
  }, [totalItems, isTablet, isLandscape, winWidth, winHeight, safeTop, safeBottom, isScreenSharing]);

  const getCardStyle = (index?: number) => {
    if (activeScreenShare || eCinemaLink) {
      if (isTabletLandscape) return styles.cardTabletSidebar;
      if (isTablet) return styles.cardTabletGrid;
      return styles.cardGrid;
    }
    switch (totalItems) {
      case 1:
        return styles.cardSingle;
      case 2:
        return isTabletLandscape ? styles.cardTabletDoubleLandscape : styles.cardDouble;
      case 3:
        // On phone portrait, give the 3rd tile full width (2-over-1) so there are no awkward empty side margins
        if (!isTablet && index === 2) {
          return styles.cardTripleFull;
        }
        return styles.cardQuad;
      case 4:
        return styles.cardQuad;
      default:
        return [
          isTablet ? styles.cardTabletGrid : styles.cardGrid,
          {
            width: multiParticipantTileLayout.widthPercent,
            height: multiParticipantTileLayout.height,
            margin: multiParticipantTileLayout.marginPercent,
          },
        ];
    }
  };

  const getInitials = (name: string) => {
    if (!name) return "?";
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return parts[0].substring(0, 1).toUpperCase();
  };

  const localParticipantEntry = useMemo(
    () => participants.find((p) => p.userId === currentUserId),
    [participants, currentUserId],
  );

  const fullScreenCameraParticipant = useMemo(() => {
    if (!fullScreenCameraTargetId) return null;
    if (fullScreenCameraTargetId === "__local__") {
      if (!localStream || isCameraOff) return null;
      return {
        id: "__local__",
        name: localUserName,
        role: currentUserRole,
        stream: localStream,
        isLocal: true,
        isMuted: isMicMuted,
        isSpeaking: isLocalUserSpeaking,
      };
    }
    const remote = mergedRemoteParticipants.find(
      (p) => p.userId === fullScreenCameraTargetId,
    );
    if (!remote || !remote.stream) return null;
    const videoTrack = remote.stream.getVideoTracks?.()?.[0];
    const hasLiveVideo =
      !!videoTrack &&
      videoTrack.enabled &&
      !videoTrack.muted &&
      videoTrack.readyState === "live";
    if (!hasLiveVideo) return null;
    const isRemoteMicMuted =
      remote.isMuted !== undefined
        ? remote.isMuted
        : remote.stream.getAudioTracks().length === 0;
    return {
      id: remote.userId,
      name: remote.name,
      role: remote.role,
      stream: remote.stream,
      isLocal: false,
      isMuted: isRemoteMicMuted,
      isSpeaking: remote.isSpeaking,
    };
  }, [
    fullScreenCameraTargetId,
    localStream,
    isCameraOff,
    localUserName,
    currentUserRole,
    isMicMuted,
    isLocalUserSpeaking,
    mergedRemoteParticipants,
  ]);

  useEffect(() => {
    if (fullScreenCameraTargetId !== null && !fullScreenCameraParticipant) {
      setFullScreenCameraTargetId(null);
      setShowCameraFullScreenChrome(true);
    }
  }, [fullScreenCameraTargetId, fullScreenCameraParticipant]);

  const renderCards = () => {
    type OrderedTile =
      | { kind: "remote"; key: string; isPinned: boolean; pinnedAt: number; participant: (typeof mergedRemoteParticipants)[number] }
      | { kind: "local"; key: string; isPinned: boolean; pinnedAt: number };

    const tiles: OrderedTile[] = mergedRemoteParticipants.map((p) => ({
      kind: "remote",
      key: p.userId,
      isPinned: p.isPinned,
      pinnedAt: p.pinnedAt || 0,
      participant: p,
    }));

    if (!isPipMode) {
      tiles.push({
        kind: "local",
        key: "__local__",
        isPinned: isLocalParticipantPinned,
        pinnedAt: localPinEntry?.pinnedAt || 0,
      });
    }

    // Always place all Pinned tiles (including local user when pinned) together at the top
    tiles.sort((a, b) => {
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      if (a.isPinned && b.isPinned) return a.pinnedAt - b.pinnedAt;
      return 0;
    });

    return (
      <>
        {tiles.map((tile, tileIndex) => {
          if (tile.kind === "local") {
            const localVideoTrack = localStream?.getVideoTracks?.()?.[0];
            const isLocalVideoPausedByNetwork =
              !isCameraOff &&
              (degradationStage === "audio_only" || degradationStage === "transcript_only");
            const hasLiveLocalVideo =
              !!localStream &&
              !isCameraOff &&
              !isReconnecting &&
              !isLocalVideoPausedByNetwork &&
              !!localVideoTrack &&
              localVideoTrack.enabled === true &&
              !localVideoTrack.muted &&
              localVideoTrack.readyState === "live";

            return (
              <View
                key="__local__"
                style={[
                  getCardStyle(tileIndex),
                  isLocalParticipantPinned && styles.pinnedCardBorder,
                  isLocalUserSpeaking && styles.activeSpeakerBorder,
                ]}
              >
                {hasLiveLocalVideo ? (
                  // key includes stream.id + cameraKey to guarantee a fresh GL/Metal surface on every recovery.
                  <RTCView
                    key={`local-cam-${cameraKey}-${localStream!.id}`}
                    streamURL={localStream!.toURL ? localStream!.toURL() : ""}
                    style={[styles.rtcView, { backgroundColor: "#111417" }]}
                    objectFit="contain"
                    mirror={isFrontCamera}
                    zOrder={0}
                  />
                ) : (
                  <View style={styles.cameraOff}>
                    <View style={styles.avatarRing}>
                      <View style={styles.avatarCircle}>
                        <Text style={styles.avatarText}>
                          {getInitials(localUserName)}
                        </Text>
                      </View>
                    </View>
                    {!isCameraOff && !isReconnecting && (
                      <View
                        style={styles.audioOnlyPill}
                        testID={
                          isLocalVideoPausedByNetwork
                            ? "local-video-paused-network-pill"
                            : "local-video-restoring-pill"
                        }
                      >
                        <WifiOff size={10} color="#fbbf24" />
                        <Text style={styles.audioOnlyPillText}>
                          {isLocalVideoPausedByNetwork
                            ? "Video paused (poor network)"
                            : "Restoring camera..."}
                        </Text>
                      </View>
                    )}
                    {displayedHumanCount <= 1 && !activeScreenShare && !eCinemaLink && !isPipMode && (
                      <TouchableOpacity
                        style={styles.soloInvitePill}
                        activeOpacity={0.78}
                        onPress={copyMeetingLink}
                        testID="solo-invite-hint-pill"
                      >
                        <UserPlus size={12} color="rgba(255,255,255,0.9)" strokeWidth={2.2} />
                        <Text style={styles.soloInvitePillText}>
                          Waiting for others • Tap to invite
                        </Text>
                      </TouchableOpacity>
                    )}
                  </View>
                )}
                {hasLiveLocalVideo && (
                  <LinearGradient
                    colors={["transparent", "rgba(0,0,0,0.6)"]}
                    style={styles.videoGradient}
                    pointerEvents="none"
                  />
                )}
                {isReconnecting && (
                  <View
                    style={styles.tileReconnectOverlay}
                    testID="tile-reconnecting-overlay-local"
                  >
                    <ActivityIndicator size="small" color="#10b981" />
                    <Text style={styles.tileReconnectOverlayText}>
                      Reconnecting...
                    </Text>
                  </View>
                )}
                <View style={styles.nameBadgeContainer}>
                  <Text style={styles.nameText} numberOfLines={1}>
                    {localUserName}
                  </Text>
                  {(currentUserRole === "host" || currentUserRole === "co-host") && (
                    <View
                      style={[
                        styles.rolePill,
                        currentUserRole === "host"
                          ? styles.rolePillHost
                          : styles.rolePillCoHost,
                      ]}
                    >
                      <Text
                        style={[
                          styles.rolePillText,
                          currentUserRole === "host"
                            ? styles.rolePillTextHost
                            : styles.rolePillTextCoHost,
                        ]}
                      >
                        {currentUserRole === "host" ? "Host" : "Co-host"}
                      </Text>
                    </View>
                  )}
                  {isReconnecting && (
                    <View
                      style={styles.tileReconnectPill}
                      testID="tile-reconnecting-pill-local"
                    >
                      <Text style={styles.tileReconnectPillText}>
                        Reconnecting...
                      </Text>
                    </View>
                  )}
                </View>
                {isHandRaisedLocally && (
                  <View style={styles.raisedHandBadge} testID="tile-raised-hand-local">
                    <Hand size={12} color="#a83b00" fill="#a83b00" />
                    <Text style={styles.raisedHandText}>Raised</Text>
                  </View>
                )}
                {isLocalParticipantPinned && (
                  <TouchableOpacity
                    activeOpacity={canModeratePins ? 0.75 : 1}
                    disabled={!canModeratePins}
                    onPress={() => {
                      if (canModeratePins && currentUserId) {
                        serviceRef.current?.unpinParticipantForEveryone(
                          currentUserId,
                          localParticipant?.participantId,
                        );
                      }
                    }}
                    style={[
                      styles.pinnedTileBadge,
                      isHandRaisedLocally && { top: 40 },
                    ]}
                    testID="tile-pinned-badge-local"
                  >
                    <Pin size={11} color="#fde047" />
                    <Text style={styles.pinnedTileBadgeText}>Pinned</Text>
                  </TouchableOpacity>
                )}
                {localStream && !isCameraOff && !isPipMode && (
                  <TouchableOpacity
                    style={styles.tileFullScreenBtn}
                    activeOpacity={0.78}
                    onPress={() => {
                      setCameraFullScreenFitMode("contain");
                      setShowCameraFullScreenChrome(true);
                      setFullScreenCameraTargetId("__local__");
                    }}
                    accessibilityLabel="Expand camera to full screen"
                    testID="tile-fullscreen-btn-local"
                  >
                    <Maximize2 size={13} color="#ffffff" strokeWidth={2.3} />
                  </TouchableOpacity>
                )}
                {isLocalUserSpeaking && (
                  <View
                    style={[
                      styles.activeSpeakerBadge,
                      localStream && !isCameraOff && !isPipMode && { right: 46 },
                    ]}
                  >
                    <Volume2 size={12} color="#0b57d0" />
                  </View>
                )}
                {localParticipantEntry?.audioConnectionStatus === "failed" ? (
                  <TouchableOpacity
                    style={styles.audioIssueBadge}
                    testID="tile-audio-issue-local"
                    onPress={handleManualAudioFix}
                    disabled={isFixingAudio}
                    activeOpacity={0.8}
                  >
                    <AlertTriangle size={12} color="#f87171" />
                    <Text style={styles.audioIssueBadgeText}>
                      {isFixingAudio ? "Fixing Audio..." : "Audio Issue • Fix"}
                    </Text>
                  </TouchableOpacity>
                ) : localParticipantEntry?.audioConnectionStatus === "connecting" ||
                  localParticipantEntry?.audioConnectionStatus === "reconnecting" ? (
                  <TouchableOpacity
                    style={styles.audioReconnectingBadge}
                    testID="tile-audio-reconnecting-local"
                    onPress={handleManualAudioFix}
                    disabled={isFixingAudio}
                    activeOpacity={0.8}
                  >
                    <Mic size={12} color="#fbbf24" />
                    <Text style={styles.audioReconnectingBadgeText}>
                      {isFixingAudio
                        ? "Fixing Audio..."
                        : isAudioStuckReconnecting
                          ? "Audio Stuck • Tap to Fix"
                          : localParticipantEntry.audioConnectionStatus === "connecting"
                            ? "Connecting Audio..."
                            : "Reconnecting Audio..."}
                    </Text>
                  </TouchableOpacity>
                ) : (
                  isMicMuted && (
                    <View style={styles.mutedBadge}>
                      <MicOff size={14} color="white" />
                    </View>
                  )
                )}
              </View>
            );
          }

          const p = tile.participant;
          const isPeerReconnecting =
            p.networkQuality === "reconnecting" ||
            p.degradationMode === "reconnecting" ||
            p.degradationMode === "disconnected";

          // Check if stream has an active, enabled, unmuted video track and neither
          // local nor remote connection is reconnecting (prevents black RTCView surface on network drop)
          const videoTrack = p.stream?.getVideoTracks()?.[0];
          const hasVideo =
            !isReconnecting &&
            !isPeerReconnecting &&
            !!videoTrack &&
            videoTrack.enabled &&
            !videoTrack.muted &&
            videoTrack.readyState === "live";

          // Prefer the server-signalled mute state (via mute_state WS message) stored in
          // the Zustand store. Fall back to track-existence check only when no signal has
          // been received yet (e.g. the participant joined before the handler was set up).
          const isRemoteMicMuted =
            p.isMuted !== undefined
              ? p.isMuted
              : !p.stream || p.stream.getAudioTracks().length === 0;

          const audioStatus =
            p.audioConnectionStatus || (isRemoteMicMuted ? "muted" : "connected");
          const hasAudioIssue = audioStatus === "failed";
          const isAudioReconnecting =
            audioStatus === "connecting" || audioStatus === "reconnecting";

          return (
            <View
              key={p.userId}
              style={[
                getCardStyle(tileIndex),
                p.isPinned && styles.pinnedCardBorder,
                p.isSpeaking && styles.activeSpeakerBorder,
              ]}
            >
              {!hasVideo ? (
                <View style={styles.cameraOff}>
                  <View style={styles.avatarRing}>
                    <View style={styles.avatarCircle}>
                      <Text style={styles.avatarText}>{getInitials(p.name)}</Text>
                    </View>
                  </View>
                  {p.audioOnlyMode && !isPeerReconnecting && (
                    <View style={styles.audioOnlyPill}>
                      <WifiOff size={10} color="#fbbf24" />
                      <Text style={styles.audioOnlyPillText}>Audio Only</Text>
                    </View>
                  )}
                </View>
              ) : (
                <RTCView
                  key={`remote-video-${p.userId}-${p.stream!.id}-${mediaRecoveryKey}`}
                  streamURL={typeof p.stream!.toURL === "function" ? p.stream!.toURL() : ""}
                  style={[styles.rtcView, { backgroundColor: "#111417" }]}
                  objectFit="contain"
                  zOrder={0}
                />
              )}
              {hasVideo && (
                <LinearGradient
                  colors={["transparent", "rgba(0,0,0,0.6)"]}
                  style={styles.videoGradient}
                  pointerEvents="none"
                />
              )}
              {isPeerReconnecting && (
                <View
                  style={styles.tileReconnectOverlay}
                  testID={`tile-reconnecting-overlay-${p.userId}`}
                >
                  <ActivityIndicator size="small" color="#10b981" />
                  <Text style={styles.tileReconnectOverlayText}>
                    Reconnecting...
                  </Text>
                </View>
              )}
              <View style={styles.nameBadgeContainer}>
                <Text style={styles.nameText} numberOfLines={1}>
                  {p.name}
                </Text>
                {(p.role === "host" || p.role === "co-host") && (
                  <View
                    style={[
                      styles.rolePill,
                      p.role === "host"
                        ? styles.rolePillHost
                        : styles.rolePillCoHost,
                    ]}
                  >
                    <Text
                      style={[
                        styles.rolePillText,
                        p.role === "host"
                          ? styles.rolePillTextHost
                          : styles.rolePillTextCoHost,
                      ]}
                    >
                      {p.role === "host" ? "Host" : "Co-host"}
                    </Text>
                  </View>
                )}
                {isPeerReconnecting && (
                  <View
                    style={styles.tileReconnectPill}
                    testID={`tile-reconnecting-pill-${p.userId}`}
                  >
                    <Text style={styles.tileReconnectPillText}>
                      Reconnecting...
                    </Text>
                  </View>
                )}
                {!isPeerReconnecting &&
                  p.degradationMode === "transcript_only" && (
                    <View style={styles.transcriptModePill}>
                      <Text style={styles.transcriptModePillText}>
                        Transcript Mode
                      </Text>
                    </View>
                  )}
                {!isPeerReconnecting &&
                  p.networkQuality === "poor_network" &&
                  p.degradationMode !== "transcript_only" && (
                    <View style={styles.weakLinkPill}>
                      <WifiOff size={10} color="#f87171" />
                      <Text style={styles.weakLinkPillText}>Poor Network</Text>
                    </View>
                  )}
              </View>
              {p.isHandRaised && (
                <View style={styles.raisedHandBadge} testID={`tile-raised-hand-${p.userId}`}>
                  <Hand size={12} color="#a83b00" fill="#a83b00" />
                  <Text style={styles.raisedHandText}>Raised</Text>
                </View>
              )}
              {p.isPinned && (
                <TouchableOpacity
                  activeOpacity={canModeratePins ? 0.75 : 1}
                  disabled={!canModeratePins}
                  onPress={() => {
                    if (canModeratePins) {
                      serviceRef.current?.unpinParticipantForEveryone(
                        p.userId,
                        p.participantId,
                      );
                    }
                  }}
                  style={[
                    styles.pinnedTileBadge,
                    p.isHandRaised && { top: 40 },
                  ]}
                  testID={`tile-pinned-badge-${p.userId}`}
                >
                  <Pin size={11} color="#fde047" />
                  <Text style={styles.pinnedTileBadgeText}>Pinned</Text>
                </TouchableOpacity>
              )}
              {hasVideo && !isPipMode && (
                <TouchableOpacity
                  style={styles.tileFullScreenBtn}
                  activeOpacity={0.78}
                  onPress={() => {
                    setCameraFullScreenFitMode("contain");
                    setShowCameraFullScreenChrome(true);
                    setFullScreenCameraTargetId(p.userId);
                  }}
                  accessibilityLabel={`Expand ${p.name}'s camera to full screen`}
                  testID={`tile-fullscreen-btn-${p.userId}`}
                >
                  <Maximize2 size={13} color="#ffffff" strokeWidth={2.3} />
                </TouchableOpacity>
              )}
              {p.isSpeaking && (
                <View
                  style={[
                    styles.activeSpeakerBadge,
                    hasVideo && !isPipMode && { right: 46 },
                  ]}
                >
                  <Volume2 size={12} color="#0b57d0" />
                </View>
              )}
              {hasAudioIssue ? (
                <View
                  style={styles.audioIssueBadge}
                  testID={`tile-audio-issue-${p.userId}`}
                >
                  <AlertTriangle size={12} color="#f87171" />
                  <Text style={styles.audioIssueBadgeText}>Audio Issue</Text>
                </View>
              ) : isAudioReconnecting ? (
                <View
                  style={styles.audioReconnectingBadge}
                  testID={`tile-audio-reconnecting-${p.userId}`}
                >
                  <Mic size={12} color="#fbbf24" />
                  <Text style={styles.audioReconnectingBadgeText}>
                    {audioStatus === "connecting"
                      ? "Connecting Audio..."
                      : "Reconnecting Audio..."}
                  </Text>
                </View>
              ) : (
                isRemoteMicMuted && (
                  <View style={styles.mutedBadge}>
                    <MicOff size={14} color="white" />
                  </View>
                )
              )}
            </View>
          );
        })}
      </>
    );
  };

  /* ── PiP mode: show only the most relevant video ──────────────────────── */
  if (isPipMode) {
    // Priority: screen share → first remote with video → local camera (only if on)
    const pipScreenShare = activeScreenShare?.screenStream;
    const firstRemoteWithVideo = remoteStreams.find((p) => {
      const vt = p.stream?.getVideoTracks()?.[0];
      return vt && vt.enabled && !vt.muted && vt.readyState === "live";
    });
    // Only use localStream if the camera is actually on and has a live video track
    const localHasVideo =
      !isCameraOff && localStream?.getVideoTracks()?.[0]?.readyState === "live";
    const pipStream =
      pipScreenShare ||
      firstRemoteWithVideo?.stream ||
      (localHasVideo ? localStream : null);
    const isPipShowingLocalCam =
      !pipScreenShare && !firstRemoteWithVideo?.stream && Boolean(localHasVideo && localStream);
    const pipName = firstRemoteWithVideo?.name || localUserName;

    return (
      <View style={{ flex: 1, backgroundColor: "#000" }}>
        {pipStream ? (
          <RTCView
            key={`pip-video-${pipStream.id}`}
            streamURL={pipStream.toURL ? pipStream.toURL() : ""}
            style={{ flex: 1 }}
            objectFit={pipScreenShare ? "contain" : "cover"}
            mirror={isPipShowingLocalCam && isFrontCamera}
            zOrder={0}
          />
        ) : (
          <View
            style={{
              flex: 1,
              justifyContent: "center",
              alignItems: "center",
              backgroundColor: tokens.bgTile,
            }}
          >
            <View style={styles.avatarCircle}>
              <Text style={styles.avatarText}>{getInitials(pipName)}</Text>
            </View>
          </View>
        )}
      </View>
    );
  }

  if (eCinemaLink && isECinemaFullScreen) {
    return (
      <View
        key="fullscreen-ecinema-root"
        style={{
          flex: 1,
          width: "100%",
          height: "100%",
          backgroundColor: "#000000",
          paddingTop: safeTop,
          paddingBottom: safeBottom,
        }}
        testID="ecinema-fullscreen-container"
      >
        <StatusBar hidden={true} translucent backgroundColor="#000000" />
        <ECinemaPlayer
          link={eCinemaLink}
          action={ecinemaAction}
          isHostOrCoHost={canManageECinema}
          isFullScreen={true}
          onToggleFullScreen={() => setIsECinemaFullScreen(false)}
          onStop={canManageECinema ? () => serviceRef.current?.sendECinemaUpdate(null) : undefined}
          onSendAction={
            canManageECinema
              ? (act, time) => serviceRef.current?.sendECinemaAction(act, time)
              : undefined
          }
        />
        {APP_CONFIG.SHOW_AI_INTELLIGENCE && <CaptionsOverlay />}
      </View>
    );
  }

  if (isScreenShareFullScreen && activeScreenShare && activeScreenShare.screenStream) {
    return (
      <View
        key="fullscreen-screenshare-root"
        style={{
          flex: 1,
          width: "100%",
          height: "100%",
          backgroundColor: "#000000",
        }}
        testID="remote-screenshare-container"
      >
        <StatusBar hidden={true} translucent backgroundColor="#000000" />

        {showFullScreenChrome && (
          <View
            style={styles.screenShareTopBarFullScreen}
            testID="screenshare-tabs-bar"
          >
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.screenShareTabsPill}
            >
              {activeScreenShares.map((sharer) => {
                const isSelected = sharer.id === activeScreenShare.id;
                return (
                  <TouchableOpacity
                    key={sharer.id}
                    style={[
                      styles.screenShareTabBtn,
                      isSelected && styles.screenShareTabBtnActive,
                    ]}
                    activeOpacity={0.85}
                    onPress={() => setSelectedScreenShareUserId(sharer.id)}
                    testID={`screenshare-tab-${sharer.id}`}
                  >
                    <Text
                      style={[
                        styles.screenShareTabText,
                        isSelected && styles.screenShareTabTextActive,
                      ]}
                      numberOfLines={1}
                    >
                      {sharer.name}'s Screen
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            {activeScreenShares.length > 1 && (
              <TouchableOpacity
                style={styles.screenShareSwitchCompactBtn}
                activeOpacity={0.8}
                onPress={() => {
                  const currentIdx = activeScreenShares.findIndex(
                    (s) => s.id === activeScreenShare.id,
                  );
                  const nextIdx =
                    (currentIdx + 1) % activeScreenShares.length;
                  setSelectedScreenShareUserId(
                    activeScreenShares[nextIdx].id,
                  );
                }}
                testID="cycle-screenshare-btn"
              >
                <ArrowLeftRight size={13} color="#ffffff" strokeWidth={2.3} />
              </TouchableOpacity>
            )}
          </View>
        )}

        <View
          style={styles.screenShareViewport}
          {...screenSharePanResponder.panHandlers}
        >
          <View
            style={[
              styles.screenShareView,
              {
                transform: [
                  { scale: screenShareZoom },
                  { translateX: screenSharePan.x / screenShareZoom },
                  { translateY: screenSharePan.y / screenShareZoom },
                ],
              },
            ]}
          >
            {isReconnecting ? (
              <View
                testID="screenshare-fullscreen-reconnecting"
                style={{
                  flex: 1,
                  width: "100%",
                  height: "100%",
                  backgroundColor: "#0f172a",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 12,
                }}
              >
                <ActivityIndicator size="large" color="#38bdf8" />
                <Text style={{ color: "#f8fafc", fontSize: 15, fontWeight: "600" }}>
                  Reconnecting screen share...
                </Text>
              </View>
            ) : (
              <RTCView
                key={`screen-share-${activeScreenShare.id}-${activeScreenShare.screenStream.id}-fullscreen-${mediaRecoveryKey}`}
                streamURL={
                  activeScreenShare.screenStream.toURL
                    ? activeScreenShare.screenStream.toURL()
                    : ""
                }
                style={{ flex: 1, width: "100%", height: "100%", backgroundColor: "#000000" }}
                objectFit={screenShareFitMode}
                zOrder={0}
              />
            )}
          </View>
        </View>

        {showFullScreenChrome && (
          <View style={styles.screenShareControlsRow}>
            <View style={styles.screenShareZoomPill}>
              <TouchableOpacity
                style={[
                  styles.screenShareZoomBtn,
                  screenShareZoom <= 1.01 && { opacity: 0.45 },
                ]}
                disabled={screenShareZoom <= 1.01}
                onPress={handleScreenShareZoomOut}
                testID="screenshare-zoom-out"
              >
                <ZoomOut size={13} color="#ffffff" strokeWidth={2.3} />
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.screenShareZoomResetBtn}
                onPress={handleScreenShareZoomReset}
                testID="screenshare-zoom-reset"
              >
                <Text style={styles.screenShareZoomText}>
                  {Math.round(screenShareZoom * 100)}%
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.screenShareZoomBtn,
                  screenShareZoom >= 3.99 && { opacity: 0.45 },
                ]}
                disabled={screenShareZoom >= 3.99}
                onPress={handleScreenShareZoomIn}
                testID="screenshare-zoom-in"
              >
                <ZoomIn size={13} color="#ffffff" strokeWidth={2.3} />
              </TouchableOpacity>
            </View>

            <TouchableOpacity
              style={styles.screenShareActionBtn}
              activeOpacity={0.8}
              onPress={() =>
                setScreenShareFitMode((prev) =>
                  prev === "contain" ? "cover" : "contain",
                )
              }
              testID="toggle-screenshare-fit"
            >
              <Text style={styles.screenShareActionBtnText}>
                {screenShareFitMode === "contain" ? "Fill" : "Fit"}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.screenShareActionBtn,
                styles.screenShareExitFullBtn,
              ]}
              activeOpacity={0.8}
              onPress={() => {
                setIsScreenShareFullScreen(false);
                setShowFullScreenChrome(true);
              }}
              testID="toggle-screenshare-fullscreen"
            >
              <Minimize2 size={14} color="#ffffff" strokeWidth={2.3} />
              <Text style={styles.screenShareActionBtnText}>
                Exit Full Screen
              </Text>
            </TouchableOpacity>
          </View>
        )}

        {APP_CONFIG.SHOW_AI_INTELLIGENCE && <CaptionsOverlay />}
      </View>
    );
  }

  if (fullScreenCameraParticipant && fullScreenCameraParticipant.stream) {
    return (
      <View
        key={`fullscreen-camera-${fullScreenCameraParticipant.id}`}
        style={{
          flex: 1,
          width: "100%",
          height: "100%",
          backgroundColor: "#000000",
        }}
        testID="camera-fullscreen-container"
      >
        <StatusBar hidden={true} translucent backgroundColor="#000000" />

        <TouchableWithoutFeedback
          onPress={() => setShowCameraFullScreenChrome((prev) => !prev)}
        >
          <View style={{ flex: 1, width: "100%", height: "100%" }}>
            {!fullScreenCameraParticipant.isLocal && isReconnecting ? (
              <View
                testID="camera-fullscreen-reconnecting"
                style={{
                  flex: 1,
                  width: "100%",
                  height: "100%",
                  backgroundColor: "#0f172a",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 14,
                }}
              >
                <View style={styles.avatarRing}>
                  <View style={styles.avatarCircle}>
                    <Text style={styles.avatarText}>
                      {getInitials(fullScreenCameraParticipant.name)}
                    </Text>
                  </View>
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <ActivityIndicator size="small" color="#38bdf8" />
                  <Text style={{ color: "#f8fafc", fontSize: 14, fontWeight: "600" }}>
                    Reconnecting...
                  </Text>
                </View>
              </View>
            ) : (
              <RTCView
                key={`camera-fs-${fullScreenCameraParticipant.id}-${fullScreenCameraParticipant.stream.id}-${fullScreenCameraParticipant.isLocal ? cameraKey : mediaRecoveryKey}`}
                streamURL={
                  typeof fullScreenCameraParticipant.stream.toURL === "function"
                    ? fullScreenCameraParticipant.stream.toURL()
                    : ""
                }
                style={{
                  flex: 1,
                  width: "100%",
                  height: "100%",
                  backgroundColor: "#000000",
                }}
                objectFit={cameraFullScreenFitMode}
                mirror={fullScreenCameraParticipant.isLocal && isFrontCamera}
                zOrder={0}
              />
            )}
          </View>
        </TouchableWithoutFeedback>

        {showCameraFullScreenChrome && (
          <View style={[styles.cameraFullScreenTopBar, { top: safeTop + 6 }]}>
            <View style={styles.cameraFullScreenNamePill}>
              <Text
                style={styles.cameraFullScreenNameText}
                numberOfLines={1}
                testID="camera-fullscreen-name"
              >
                {fullScreenCameraParticipant.name}
              </Text>
              {(fullScreenCameraParticipant.role === "host" ||
                fullScreenCameraParticipant.role === "co-host") && (
                <View
                  style={[
                    styles.rolePill,
                    fullScreenCameraParticipant.role === "host"
                      ? styles.rolePillHost
                      : styles.rolePillCoHost,
                  ]}
                >
                  <Text
                    style={[
                      styles.rolePillText,
                      fullScreenCameraParticipant.role === "host"
                        ? styles.rolePillTextHost
                        : styles.rolePillTextCoHost,
                    ]}
                  >
                    {fullScreenCameraParticipant.role === "host"
                      ? "Host"
                      : "Co-host"}
                  </Text>
                </View>
              )}
              {fullScreenCameraParticipant.isMuted && (
                <MicOff
                  size={12}
                  color="#f87171"
                  style={{ marginLeft: 6 }}
                />
              )}
            </View>

            {fullScreenCameraParticipant.isLocal && (
              <TouchableOpacity
                style={styles.cameraFullScreenIconBtn}
                activeOpacity={0.8}
                onPress={() => {
                  if (!isCameraOff && serviceRef.current) {
                    serviceRef.current.switchCamera(localStream);
                  }
                }}
                testID="camera-fullscreen-switch-btn"
              >
                <SwitchCamera size={16} color="#ffffff" strokeWidth={2.2} />
              </TouchableOpacity>
            )}
          </View>
        )}

        {showCameraFullScreenChrome && (
          <View
            style={[
              styles.screenShareControlsRow,
              { bottom: safeBottom + 14 },
            ]}
          >
            <TouchableOpacity
              style={styles.screenShareActionBtn}
              activeOpacity={0.8}
              onPress={() =>
                setCameraFullScreenFitMode((prev) =>
                  prev === "contain" ? "cover" : "contain",
                )
              }
              testID="toggle-camera-fullscreen-fit"
            >
              <Text style={styles.screenShareActionBtnText}>
                {cameraFullScreenFitMode === "contain" ? "Fill" : "Fit"}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.screenShareActionBtn,
                styles.screenShareExitFullBtn,
              ]}
              activeOpacity={0.8}
              onPress={() => {
                setFullScreenCameraTargetId(null);
                setShowCameraFullScreenChrome(true);
              }}
              testID="exit-camera-fullscreen-btn"
            >
              <Minimize2 size={14} color="#ffffff" strokeWidth={2.3} />
              <Text style={styles.screenShareActionBtnText}>
                Exit Full Screen
              </Text>
            </TouchableOpacity>
          </View>
        )}

        {APP_CONFIG.SHOW_AI_INTELLIGENCE && <CaptionsOverlay />}
      </View>
    );
  }

  return (
    <View
      style={[
        styles.container,
        isScreenShareFullScreen && { backgroundColor: "#000000" },
      ]}
    >
      <StatusBar hidden={isScreenShareFullScreen} />
      {!isPipMode && <ReactionsLayer />}

      {/* Header Bar */}
      {!isPipMode && !isScreenShareFullScreen && (
        <View style={[styles.headerBar, { marginTop: safeTop + 6 }]}>
          <View style={styles.headerRow}>
            {/* Meeting Info */}
            <View style={styles.headerInfoGroup}>
              {brandingImage && !brandingImageFailed ? (
                <TouchableOpacity
                  style={styles.headerBrandingWrap}
                  activeOpacity={0.8}
                  onPress={() => setIsBrandingModalVisible(true)}
                  accessibilityLabel="Expand meeting branding image"
                  testID="meeting-header-branding-btn"
                >
                  <Image
                    source={{ uri: brandingImage }}
                    style={styles.headerBrandingImage}
                    resizeMode="cover"
                    onError={() => setBrandingImageFailed(true)}
                    testID="meeting-header-branding-image"
                  />
                </TouchableOpacity>
              ) : (
                <View style={styles.securityIcon}>
                  <Lock size={10} color={tokens.primary} strokeWidth={2.5} />
                </View>
              )}
              <View style={styles.headerTextStack}>
                <Text
                  style={styles.headerTitle}
                  numberOfLines={1}
                  testID="meeting-header-title"
                >
                  {displayedMeetingTitle}
                </Text>
                <View style={styles.headerMeta}>
                  <View
                    style={[
                      styles.liveDot,
                      isConnected
                        ? styles.liveDotActive
                        : styles.liveDotInactive,
                    ]}
                  />
                  <Text
                    style={[
                      styles.headerMetaText,
                      isConnected && { color: tokens.success },
                    ]}
                  >
                    {isConnected ? "Live" : "Waiting"}
                  </Text>
                  {isConnected && (
                    <>
                      <View style={styles.metaDivider} />
                      <Clock size={10} color={tokens.textMuted} strokeWidth={2.5} />
                      <Text style={styles.headerMetaText}>
                        {" "}
                        {formatTime(meetingElapsedSeconds)}
                      </Text>
                    </>
                  )}
                  <View style={styles.metaDivider} />
                  <Users size={10} color={tokens.textMuted} strokeWidth={2.5} />
                  <Text style={styles.headerMetaText}>
                    {" "}
                    {displayedHumanCount}
                  </Text>

                  {isRecording && (
                    <>
                      <View style={styles.metaDivider} />
                      <View
                        style={[
                          styles.liveDot,
                          { backgroundColor: tokens.danger, opacity: 0.8 },
                        ]}
                      />
                      <Text
                        style={[
                          styles.headerMetaText,
                          { color: tokens.danger },
                        ]}
                      >
                        {" "}
                        REC {formatTime(recordingTime)}
                      </Text>
                    </>
                  )}
                </View>
              </View>
            </View>

            {/* Actions */}
            <View style={styles.headerActions}>
              {APP_CONFIG.SHOW_DONATIONS && !APP_CONFIG.GOV_LOGIN && isDonationActive && (
                <TouchableOpacity
                  style={[
                    styles.headerInviteBtn,
                    { backgroundColor: tokens.primarySoft },
                  ]}
                  activeOpacity={0.7}
                  onPress={() =>
                    setActivePane(activePane === "donation" ? "none" : "donation")
                  }
                  testID="header-donate-btn"
                >
                  <Gift size={14} color={tokens.primary} strokeWidth={2.5} />
                </TouchableOpacity>
              )}
              <TouchableOpacity
                style={styles.headerInviteBtn}
                activeOpacity={0.7}
                onPress={copyMeetingLink}
              >
                <UserPlus size={14} color={tokens.primary} strokeWidth={2.5} />
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.headerIconBtn}
                activeOpacity={0.7}
                testID="header-audio-output-btn"
                accessibilityLabel={`Audio output: ${audioOutputMode}`}
                onPress={() => {
                  const order: Array<"auto" | "speaker" | "bluetooth" | "earpiece"> = [
                    "auto",
                    "speaker",
                    "bluetooth",
                    "earpiece",
                  ];
                  const next = order[(order.indexOf(audioOutputMode) + 1) % order.length];
                  setAudioOutputMode(next);
                  serviceRef.current?.setAudioOutput(next);
                }}
              >
                {audioOutputMode === "bluetooth" ? (
                  <Bluetooth size={14} color={tokens.primary} strokeWidth={2.2} />
                ) : audioOutputMode === "earpiece" ? (
                  <Phone size={14} color={tokens.textPrimary} strokeWidth={2} />
                ) : audioOutputMode === "auto" ? (
                  <Headphones size={14} color={tokens.primary} strokeWidth={2.2} />
                ) : (
                  <Volume2 size={14} color={tokens.textPrimary} strokeWidth={2} />
                )}
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.headerIconBtn}
                activeOpacity={0.7}
                onPress={() => {
                  if (!isCameraOff && serviceRef.current) {
                    serviceRef.current.switchCamera(localStream);
                  }
                }}
              >
                <SwitchCamera
                  size={14}
                  color={isCameraOff ? tokens.textMuted : tokens.textPrimary}
                  strokeWidth={2}
                />
              </TouchableOpacity>
            </View>
          </View>
        </View>
      )}

      {/* Transcript Mode Banner — shown ONLY in transcript_only so user can catch up; disappears automatically when network returns to good/normal */}
      {!isPipMode && degradationStage === "transcript_only" && !survivalBannerDismissed && (
        <View style={[styles.survivalBanner, { top: safeTop + 62 }]} testID="survival-mode-banner">
          <View style={styles.survivalBannerInfo}>
            <WifiOff size={14} color="#f59e0b" />
            <Text style={styles.survivalBannerText} numberOfLines={2}>
              Transcript Mode — showing live captions so you can catch up
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <TouchableOpacity
              style={styles.survivalExitBtn}
              onPress={() => serviceRef.current?.exitTranscriptOnlyMode()}
              testID="exit-survival-mode-btn"
            >
              <Text style={styles.survivalExitBtnText}>Restore Audio</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => setSurvivalBannerDismissed(true)}
              testID="dismiss-survival-mode-btn"
              style={{ paddingHorizontal: 6, paddingVertical: 4 }}
            >
              <Text style={{ color: "#fef3c7", fontSize: 13, fontWeight: "700" }}>✕</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* AI Catch-Up Summary Chip (starts collapsed — expands on tap so it never blocks the meeting) */}
      {!isPipMode && APP_CONFIG.SHOW_AI_INTELLIGENCE && catchUpSummary && (
        <View style={[styles.catchUpCard, { top: safeTop + 110 }]} testID="catchup-summary-card">
          <View style={[styles.catchUpHeader, !catchUpExpanded && { marginBottom: 0 }]}>
            <TouchableOpacity
              style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}
              onPress={() => setCatchUpExpanded((v) => !v)}
              activeOpacity={0.7}
            >
              <Sparkles size={15} color={tokens.primary} />
              <Text style={styles.catchUpTitle} numberOfLines={1}>
                AI Catch-Up ({catchUpSummary.awayDurationSec}s missed) • {catchUpExpanded ? "Hide" : "Tap to view"}
              </Text>
              {catchUpSummary.mentionedYou && (
                <View style={styles.mentionPill}>
                  <Text style={styles.mentionPillText}>@You</Text>
                </View>
              )}
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => {
                setCatchUpExpanded(false);
                setCatchUpSummary(null);
              }}
              testID="dismiss-catchup-btn"
            >
              <Text style={styles.catchUpClose}>✕</Text>
            </TouchableOpacity>
          </View>
          {catchUpExpanded &&
            catchUpSummary.bullets.slice(0, 4).map((b, idx) => (
              <Text key={idx} style={styles.catchUpBullet}>
                • {b}
              </Text>
            ))}
        </View>
      )}

      {/* Manual One-Tap Fix Audio Banner when audio fails or stalls in Reconnecting */}
      {!isPipMode &&
        (localAudioStatusForWatchdog === "failed" || isAudioStuckReconnecting) && (
          <View
            style={[
              styles.survivalBanner,
              {
                top: safeTop + (degradationStage !== "normal" ? 112 : 64),
                backgroundColor: "rgba(127, 29, 29, 0.94)",
                borderColor: "rgba(248, 113, 113, 0.55)",
              },
            ]}
            testID="fix-audio-banner"
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
              <AlertTriangle size={15} color="#fca5a5" />
              <Text style={styles.survivalBannerText} numberOfLines={2}>
                Audio connection issue detected
              </Text>
            </View>
            <TouchableOpacity
              style={[
                styles.survivalExitBtn,
                { backgroundColor: "#ef4444", opacity: isFixingAudio ? 0.65 : 1 },
              ]}
              onPress={handleManualAudioFix}
              disabled={isFixingAudio}
              testID="fix-audio-banner-btn"
            >
              <Text style={[styles.survivalExitBtnText, { color: "#ffffff" }]}>
                {isFixingAudio ? "Fixing..." : "Fix Audio"}
              </Text>
            </TouchableOpacity>
          </View>
        )}

      {/* Waiting Room Prompt overlay */}
      {!isPipMode &&
        (isHost || currentUserRole === "host" || currentUserRole === "co-host") &&
        waitingRoom &&
        waitingRoom.length > 0 && (
        <View style={styles.waitingRoomPrompt}>
          <View style={styles.waitingRoomPromptContent}>
            <Text style={styles.waitingRoomPromptTitle}>Waiting Room</Text>
            <Text style={styles.waitingRoomPromptText} numberOfLines={1}>
              <Text style={{ fontWeight: "bold" }}>{waitingRoom[0].name}</Text>{" "}
              is waiting to join.
              {waitingRoom.length > 1 && ` (+${waitingRoom.length - 1} more)`}
            </Text>
          </View>
          <View style={styles.waitingRoomPromptActions}>
            <TouchableOpacity
              style={styles.waitingRoomPromptBtnDeny}
              onPress={() => handleDenyUser(waitingRoom[0].userId)}
            >
              <Text style={styles.waitingRoomPromptBtnTextDeny}>Deny</Text>
            </TouchableOpacity>
            {waitingRoom.length > 1 && (
              <TouchableOpacity
                style={styles.waitingRoomPromptBtnAdmit}
                onPress={() => {
                  serviceRef.current?.admitAllUsers();
                  useMeetingStore.getState().clearWaitingRoom();
                }}
                testID="waiting-prompt-admit-all"
              >
                <Text style={styles.waitingRoomPromptBtnTextAdmit}>
                  Admit All
                </Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity
              style={styles.waitingRoomPromptBtnAdmit}
              onPress={() => handleAdmitUser(waitingRoom[0].userId)}
            >
              <Text style={styles.waitingRoomPromptBtnTextAdmit}>Admit</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* eCinema Broadcast Stage (Tablet Landscape Split Stage) */}
      {eCinemaLink && !isECinemaFullScreen && isTabletLandscape ? (
        <View
          style={[
            styles.tabletSplitStage,
            {
              paddingTop: degradationStage !== "normal" ? safeTop + 114 : safeTop + 66,
              paddingBottom: safeBottom + 94,
            },
          ]}
          testID="tablet-ecinema-split-stage"
        >
          <View style={styles.tabletScreenSharePane} testID="ecinema-stage-container">
            <ECinemaPlayer
              link={eCinemaLink}
              action={ecinemaAction}
              isHostOrCoHost={canManageECinema}
              isFullScreen={false}
              onToggleFullScreen={() => setIsECinemaFullScreen(true)}
              onStop={canManageECinema ? () => serviceRef.current?.sendECinemaUpdate(null) : undefined}
              onSendAction={
                canManageECinema
                  ? (act, time) => serviceRef.current?.sendECinemaAction(act, time)
                  : undefined
              }
            />
          </View>
          <View style={styles.tabletParticipantSidebar}>
            <ScrollView
              showsVerticalScrollIndicator={true}
              contentContainerStyle={styles.tabletSidebarScroll}
            >
              {renderCards()}
            </ScrollView>
          </View>
        </View>
      ) : null}

      {/* eCinema Broadcast Stage (Phone / Portrait) */}
      {eCinemaLink && !isECinemaFullScreen && !isTabletLandscape ? (
        <View
          style={[
            styles.screenShareContainer,
            {
              marginTop:
                degradationStage !== "normal" ? safeTop + 110 : safeTop + 54,
            },
          ]}
          testID="ecinema-stage-container"
        >
          <ECinemaPlayer
            link={eCinemaLink}
            action={ecinemaAction}
            isHostOrCoHost={canManageECinema}
            isFullScreen={false}
            onToggleFullScreen={() => setIsECinemaFullScreen(true)}
            onStop={canManageECinema ? () => serviceRef.current?.sendECinemaUpdate(null) : undefined}
            onSendAction={
              canManageECinema
                ? (act, time) => serviceRef.current?.sendECinemaAction(act, time)
                : undefined
            }
          />
        </View>
      ) : null}

      {/* Desktop-Style Split Screen-Share Stage on iPad / Tablet Landscape */}
      {!eCinemaLink && isTabletLandscape && activeScreenShare && activeScreenShare.screenStream && !isScreenShareFullScreen ? (
        <View
          style={[
            styles.tabletSplitStage,
            {
              paddingTop: degradationStage !== "normal" ? safeTop + 114 : safeTop + 66,
              paddingBottom: safeBottom + 94,
            },
          ]}
          testID="tablet-screenshare-split-stage"
        >
          <View
            style={styles.tabletScreenSharePane}
            testID="remote-screenshare-container"
          >
            <View style={styles.screenShareTopBar} testID="screenshare-tabs-bar">
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.screenShareTabsPill}
              >
                {activeScreenShares.map((sharer) => {
                  const isSelected = sharer.id === activeScreenShare.id;
                  return (
                    <TouchableOpacity
                      key={sharer.id}
                      style={[
                        styles.screenShareTabBtn,
                        isSelected && styles.screenShareTabBtnActive,
                      ]}
                      activeOpacity={0.85}
                      onPress={() => setSelectedScreenShareUserId(sharer.id)}
                      testID={`screenshare-tab-${sharer.id}`}
                    >
                      <Text
                        style={[
                          styles.screenShareTabText,
                          isSelected && styles.screenShareTabTextActive,
                        ]}
                        numberOfLines={1}
                      >
                        {sharer.name}'s Screen
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>

            <View
              style={styles.screenShareViewport}
              {...screenSharePanResponder.panHandlers}
            >
              <View
                style={[
                  styles.screenShareView,
                  {
                    transform: [
                      { scale: screenShareZoom },
                      { translateX: screenSharePan.x / screenShareZoom },
                      { translateY: screenSharePan.y / screenShareZoom },
                    ],
                  },
                ]}
              >
                {isReconnecting ? (
                  <View
                    style={[
                      styles.screenShareView,
                      {
                        backgroundColor: "#0f172a",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 10,
                      },
                    ]}
                  >
                    <ActivityIndicator size="large" color="#38bdf8" />
                    <Text style={{ color: "#f8fafc", fontSize: 14, fontWeight: "600" }}>
                      Reconnecting screen share...
                    </Text>
                  </View>
                ) : (
                  <RTCView
                    key={`screen-share-${activeScreenShare.id}-${activeScreenShare.screenStream.id}-tablet-split-${mediaRecoveryKey}`}
                    streamURL={
                      activeScreenShare.screenStream.toURL
                        ? activeScreenShare.screenStream.toURL()
                        : ""
                    }
                    style={styles.screenShareView}
                    objectFit={screenShareFitMode}
                    zOrder={1}
                  />
                )}
              </View>
            </View>

            <View style={styles.screenShareControlsRow}>
              <View style={styles.screenShareZoomPill}>
                <TouchableOpacity
                  style={[
                    styles.screenShareZoomBtn,
                    screenShareZoom <= 1.01 && { opacity: 0.45 },
                  ]}
                  disabled={screenShareZoom <= 1.01}
                  onPress={handleScreenShareZoomOut}
                  testID="screenshare-zoom-out"
                >
                  <ZoomOut size={14} color="#ffffff" strokeWidth={2.3} />
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.screenShareZoomResetBtn}
                  onPress={handleScreenShareZoomReset}
                  testID="screenshare-zoom-reset"
                >
                  <Text style={styles.screenShareZoomText}>
                    {Math.round(screenShareZoom * 100)}%
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[
                    styles.screenShareZoomBtn,
                    screenShareZoom >= 3.99 && { opacity: 0.45 },
                  ]}
                  disabled={screenShareZoom >= 3.99}
                  onPress={handleScreenShareZoomIn}
                  testID="screenshare-zoom-in"
                >
                  <ZoomIn size={14} color="#ffffff" strokeWidth={2.3} />
                </TouchableOpacity>
              </View>

              <TouchableOpacity
                style={styles.screenShareActionBtn}
                activeOpacity={0.8}
                onPress={() =>
                  setScreenShareFitMode((prev) =>
                    prev === "contain" ? "cover" : "contain",
                  )
                }
                testID="toggle-screenshare-fit"
              >
                <Text style={styles.screenShareActionBtnText}>
                  {screenShareFitMode === "contain" ? "Fill" : "Fit"}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.screenShareActionBtn}
                activeOpacity={0.8}
                onPress={() => {
                  setIsScreenShareFullScreen(true);
                  setShowFullScreenChrome(true);
                }}
                testID="toggle-screenshare-fullscreen"
              >
                <Maximize2 size={14} color="#ffffff" strokeWidth={2.3} />
                <Text style={styles.screenShareActionBtnText}>Full Screen</Text>
              </TouchableOpacity>
            </View>
          </View>

          {/* Right Participant Sidebar (Desktop-style filmstrip) */}
          <View style={styles.tabletParticipantSidebar}>
            <ScrollView
              showsVerticalScrollIndicator={true}
              contentContainerStyle={styles.tabletSidebarScroll}
            >
              {renderCards()}
            </ScrollView>
          </View>
        </View>
      ) : null}

      {!eCinemaLink && !isTabletLandscape && activeScreenShare && activeScreenShare.screenStream && (
        <View
          key={isScreenShareFullScreen ? "screenshare-fullscreen" : "screenshare-portrait"}
          style={[
            styles.screenShareContainer,
            {
              marginTop: isScreenShareFullScreen
                ? 0
                : degradationStage !== "normal"
                  ? safeTop + 110
                  : safeTop + 54,
            },
            isScreenShareFullScreen && styles.screenShareContainerFullScreen,
          ]}
          testID="remote-screenshare-container"
        >
          {/* Top Bar: Docked ABOVE the video canvas in normal mode so it never blocks the presentation;
              floating & auto-hidden at the top edge in Full Screen Landscape mode */}
          {(!isScreenShareFullScreen || showFullScreenChrome) && (
            <View
              style={[
                styles.screenShareTopBar,
                isScreenShareFullScreen && styles.screenShareTopBarFullScreen,
              ]}
              testID="screenshare-tabs-bar"
            >
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.screenShareTabsPill}
              >
                {activeScreenShares.map((sharer) => {
                  const isSelected = sharer.id === activeScreenShare.id;
                  return (
                    <TouchableOpacity
                      key={sharer.id}
                      style={[
                        styles.screenShareTabBtn,
                        isSelected && styles.screenShareTabBtnActive,
                      ]}
                      activeOpacity={0.85}
                      onPress={() => setSelectedScreenShareUserId(sharer.id)}
                      testID={`screenshare-tab-${sharer.id}`}
                    >
                      <Text
                        style={[
                          styles.screenShareTabText,
                          isSelected && styles.screenShareTabTextActive,
                        ]}
                        numberOfLines={1}
                      >
                        {sharer.name}'s Screen
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>

              {activeScreenShares.length > 1 && (
                <TouchableOpacity
                  style={styles.screenShareSwitchCompactBtn}
                  activeOpacity={0.8}
                  onPress={() => {
                    const currentIdx = activeScreenShares.findIndex(
                      (s) => s.id === activeScreenShare.id,
                    );
                    const nextIdx =
                      (currentIdx + 1) % activeScreenShares.length;
                    setSelectedScreenShareUserId(
                      activeScreenShares[nextIdx].id,
                    );
                  }}
                  testID="cycle-screenshare-btn"
                >
                  <ArrowLeftRight size={13} color="#ffffff" strokeWidth={2.3} />
                </TouchableOpacity>
              )}
            </View>
          )}

          {/* Presentation Viewport with Pinch-to-Zoom, Pan & Double-Tap Zoom */}
          <View
            style={styles.screenShareViewport}
            {...screenSharePanResponder.panHandlers}
          >
            <View
              style={[
                styles.screenShareView,
                {
                  transform: [
                    { scale: screenShareZoom },
                    { translateX: screenSharePan.x / screenShareZoom },
                    { translateY: screenSharePan.y / screenShareZoom },
                  ],
                },
              ]}
            >
              {isReconnecting ? (
                <View
                  style={[
                    styles.screenShareView,
                    {
                      backgroundColor: "#0f172a",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 10,
                    },
                  ]}
                >
                  <ActivityIndicator size="large" color="#38bdf8" />
                  <Text style={{ color: "#f8fafc", fontSize: 14, fontWeight: "600" }}>
                    Reconnecting screen share...
                  </Text>
                </View>
              ) : (
                <RTCView
                  key={`screen-share-${activeScreenShare.id}-${activeScreenShare.screenStream.id}-${isScreenShareFullScreen ? "full" : "portrait"}-${mediaRecoveryKey}`}
                  streamURL={
                    activeScreenShare.screenStream.toURL
                      ? activeScreenShare.screenStream.toURL()
                      : ""
                  }
                  style={styles.screenShareView}
                  objectFit={screenShareFitMode}
                  zOrder={1}
                />
              )}
            </View>
          </View>

          {/* Bottom-Right Zoom, Fit/Fill & Full Screen Controls */}
          {(!isScreenShareFullScreen || showFullScreenChrome) && (
            <View style={styles.screenShareControlsRow}>
              {/* Zoom Group (- 100% +) */}
              <View style={styles.screenShareZoomPill}>
                <TouchableOpacity
                  style={[
                    styles.screenShareZoomBtn,
                    screenShareZoom <= 1.01 && { opacity: 0.45 },
                  ]}
                  disabled={screenShareZoom <= 1.01}
                  onPress={handleScreenShareZoomOut}
                  testID="screenshare-zoom-out"
                >
                  <ZoomOut size={13} color="#ffffff" strokeWidth={2.3} />
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.screenShareZoomResetBtn}
                  onPress={handleScreenShareZoomReset}
                  testID="screenshare-zoom-reset"
                >
                  <Text style={styles.screenShareZoomText}>
                    {Math.round(screenShareZoom * 100)}%
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[
                    styles.screenShareZoomBtn,
                    screenShareZoom >= 3.99 && { opacity: 0.45 },
                  ]}
                  disabled={screenShareZoom >= 3.99}
                  onPress={handleScreenShareZoomIn}
                  testID="screenshare-zoom-in"
                >
                  <ZoomIn size={13} color="#ffffff" strokeWidth={2.3} />
                </TouchableOpacity>
              </View>

              <TouchableOpacity
                style={styles.screenShareActionBtn}
                activeOpacity={0.8}
                onPress={() =>
                  setScreenShareFitMode((prev) =>
                    prev === "contain" ? "cover" : "contain",
                  )
                }
                testID="toggle-screenshare-fit"
              >
                <Text style={styles.screenShareActionBtnText}>
                  {screenShareFitMode === "contain" ? "Fill" : "Fit"}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.screenShareActionBtn,
                  isScreenShareFullScreen && styles.screenShareExitFullBtn,
                ]}
                activeOpacity={0.8}
                onPress={() => {
                  setIsScreenShareFullScreen((prev) => {
                    const next = !prev;
                    if (next) setShowFullScreenChrome(true);
                    return next;
                  });
                }}
                testID="toggle-screenshare-fullscreen"
              >
                {isScreenShareFullScreen ? (
                  <>
                    <Minimize2 size={14} color="#ffffff" strokeWidth={2.3} />
                    <Text style={styles.screenShareActionBtnText}>
                      Exit Full Screen
                    </Text>
                  </>
                ) : (
                  <>
                    <Maximize2 size={14} color="#ffffff" strokeWidth={2.3} />
                    <Text style={styles.screenShareActionBtnText}>
                      Full Screen
                    </Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          )}
        </View>
      )}

      {/* Local screen share active banner */}
      {isScreenSharing && !isPipMode && !isScreenShareFullScreen && (
        <View style={[styles.screenShareBanner, { bottom: safeBottom + 80 }]}>
          <View style={styles.screenShareBannerContent}>
            <MonitorUp size={16} color="#60a5fa" strokeWidth={2.5} />
            <Text style={styles.screenShareBannerText}>
              You are sharing your screen
            </Text>
          </View>
          <TouchableOpacity
            style={styles.screenShareStopBtn}
            onPress={toggleScreenShare}
            activeOpacity={0.8}
          >
            <MonitorOff size={14} color="#ffffff" strokeWidth={2.5} />
            <Text style={styles.screenShareStopText}>Stop</Text>
          </TouchableOpacity>
        </View>
      )}

      {!isScreenShareFullScreen && !(isTabletLandscape && eCinemaLink) && !(isTabletLandscape && activeScreenShare && activeScreenShare.screenStream) && (
        <View
          style={[
            styles.videoGrid,
            !activeScreenShare &&
              !eCinemaLink &&
              !isPipMode && {
                position: "absolute",
                top: safeTop + 62,
                left: 0,
                right: 0,
                bottom:
                  safeBottom +
                  (isScreenSharing ? 144 : isTablet ? 104 : 92),
              },
            (activeScreenShare || !!eCinemaLink) && styles.videoGridShrunk,
          ]}
        >
          {!isPipMode && pinnedParticipants.length > 0 && (
            <View
              style={styles.pinnedStageBanner}
              testID="pinned-stage-banner"
            >
              <View style={styles.pinnedStageBannerLeft}>
                <Pin size={12} color="#eab308" />
                <Text style={styles.pinnedStageBannerText}>
                  Pinned for everyone ({pinnedParticipants.length}/
                  {MAX_GLOBAL_PINNED_PARTICIPANTS})
                </Text>
              </View>
              {canModeratePins && (
                <TouchableOpacity
                  style={styles.unpinAllStageBtn}
                  onPress={() =>
                    serviceRef.current?.clearAllPinnedParticipants()
                  }
                  testID="unpin-all-btn"
                >
                  <PinOff size={11} color="#fef08a" />
                  <Text style={styles.unpinAllStageBtnText}>Unpin All</Text>
                </TouchableOpacity>
              )}
            </View>
          )}
          {totalItems === 1 && !activeScreenShare && !eCinemaLink ? (
            <View style={styles.singleCardStage} testID="single-participant-stage">
              {renderCards()}
            </View>
          ) : totalItems <= 4 && !activeScreenShare && !eCinemaLink ? (
            <View
              style={[
                styles.gridInner,
                styles.remoteGrid,
                { flex: 1, alignContent: "flex-start" },
              ]}
            >
              {renderCards()}
            </View>
          ) : (
            <ScrollView
              style={styles.remoteGrid}
              contentContainerStyle={[
                styles.gridInnerScroll,
                !isPipMode && {
                  paddingBottom: isTablet && totalItems <= 6 ? 12 : safeBottom + 48,
                },
              ]}
              showsVerticalScrollIndicator={true}
            >
              <View style={styles.gridInner}>
                {renderCards()}
              </View>
            </ScrollView>
          )}
        </View>
      )}

      {!isPipMode && !isScreenShareFullScreen && (
        <View
          style={[styles.bottomToolbarContainer, { bottom: safeBottom + (isTablet ? 14 : 16) }, isTablet && styles.tabletToolbarContainer]}
        >
          {isTablet ? (
            <View style={styles.tabletToolbarRow} testID="tablet-desktop-toolbar">
              {/* Left: Live Captions toggle (matches desktop bar) */}
              <View style={styles.tabletSideGroup}>
                {APP_CONFIG.SHOW_AI_INTELLIGENCE && (
                  <TouchableOpacity
                    style={[
                      styles.tabletUtilityBtn,
                      isCaptionsEnabled && styles.tabletUtilityBtnActive,
                    ]}
                    onPress={toggleCaptions}
                    testID="tablet-captions-btn"
                  >
                    <Subtitles
                      size={21}
                      color={isCaptionsEnabled ? tokens.textInverse : tokens.textPrimary}
                      strokeWidth={2}
                    />
                  </TouchableOpacity>
                )}
              </View>

              {/* Center: Spacious Desktop-Style Media Controls Pill */}
              <View style={styles.tabletCenterPill}>
                <TouchableOpacity
                  style={!isMicMuted ? styles.tabletToolBtnActive : styles.tabletToolBtnMuted}
                  onPress={toggleMic}
                  testID="toggle-mic"
                >
                  {isMicMuted ? (
                    <MicOff size={22} color={tokens.danger} />
                  ) : (
                    <Mic size={22} color={tokens.textInverse} strokeWidth={2.2} />
                  )}
                </TouchableOpacity>

                {(() => {
                  const videoTrack = localStream?.getVideoTracks()?.[0];
                  const isCameraActive =
                    !isCameraOff &&
                    (serviceRef.current?.isCameraProducerActive ?? false) &&
                    videoTrack?.readyState === "live" &&
                    videoTrack?.enabled === true;

                  return (
                    <TouchableOpacity
                      style={isCameraActive ? styles.tabletToolBtnActive : styles.tabletToolBtnMuted}
                      onPress={toggleCamera}
                      testID="toggle-camera"
                    >
                      {!isCameraActive ? (
                        <VideoOff size={22} color={tokens.danger} />
                      ) : (
                        <VideoIcon
                          size={22}
                          color={tokens.textInverse}
                          strokeWidth={2.2}
                        />
                      )}
                    </TouchableOpacity>
                  );
                })()}

                <TouchableOpacity
                  style={
                    isHandRaisedLocally
                      ? styles.tabletToolBtnActive
                      : styles.tabletToolBtnNeutral
                  }
                  onPress={toggleHandRaise}
                  testID="tablet-hand-btn"
                >
                  <Hand
                    size={22}
                    color={
                      isHandRaisedLocally ? tokens.textInverse : tokens.textPrimary
                    }
                    fill={isHandRaisedLocally ? tokens.textInverse : "none"}
                    strokeWidth={2}
                  />
                </TouchableOpacity>

                {(Platform.OS === "android" || Platform.OS === "ios") && effectiveScreenSharePermission && (
                  <TouchableOpacity
                    style={
                      isScreenSharing
                        ? styles.tabletToolBtnScreenActive
                        : styles.tabletToolBtnNeutral
                    }
                    onPress={toggleScreenShare}
                    testID="toggle-screenshare"
                  >
                    {isScreenSharing ? (
                      <MonitorOff size={22} color="#ffffff" strokeWidth={2} />
                    ) : (
                      <MonitorUp
                        size={22}
                        color={tokens.textPrimary}
                        strokeWidth={2}
                      />
                    )}
                  </TouchableOpacity>
                )}

                <TouchableOpacity
                  style={styles.tabletToolBtnNeutral}
                  onPress={() => setIsMoreMenuVisible(true)}
                  testID="more-button"
                >
                  <MoreVertical
                    size={22}
                    color={tokens.textPrimary}
                    strokeWidth={2}
                  />
                </TouchableOpacity>

                <View style={styles.toolbarDivider} />

                <TouchableOpacity
                  style={styles.tabletEndCallBtn}
                  onPress={handleLeave}
                  testID="leave-button"
                >
                  <View style={{ transform: [{ rotate: "135deg" }] }}>
                    <Phone size={20} color={tokens.textInverse} strokeWidth={2.2} />
                  </View>
                  <Text style={styles.tabletEndCallText}>End</Text>
                </TouchableOpacity>
              </View>

              {/* Right: Direct Desktop-Style Panel Shortcuts */}
              <View style={styles.tabletSideGroup}>
                <TouchableOpacity
                  style={[
                    styles.tabletUtilityBtn,
                    activePane === "chat" && styles.tabletUtilityBtnActive,
                  ]}
                  onPress={() =>
                    setActivePane(activePane === "chat" ? "none" : "chat")
                  }
                  testID="tablet-chat-btn"
                >
                  <MessageSquare
                    size={20}
                    color={activePane === "chat" ? tokens.textInverse : tokens.textPrimary}
                    strokeWidth={2}
                  />
                  {unreadChatCount > 0 && (
                    <View style={styles.tabletCountBadge}>
                      <Text style={styles.tabletCountBadgeText}>
                        {unreadChatCount > 9 ? "9+" : unreadChatCount}
                      </Text>
                    </View>
                  )}
                </TouchableOpacity>

                {APP_CONFIG.SHOW_AI_INTELLIGENCE && (
                  <TouchableOpacity
                    style={[
                      styles.tabletUtilityBtn,
                      activePane === "ai" && styles.tabletUtilityBtnActive,
                    ]}
                    onPress={() =>
                      setActivePane(activePane === "ai" ? "none" : "ai")
                    }
                    testID="tablet-ai-chat-btn"
                  >
                    <Sparkles
                      size={20}
                      color={activePane === "ai" ? tokens.textInverse : tokens.textPrimary}
                      strokeWidth={2}
                    />
                  </TouchableOpacity>
                )}

                <TouchableOpacity
                  style={[
                    styles.tabletUtilityBtn,
                    activePane === "participants" && styles.tabletUtilityBtnActive,
                  ]}
                  onPress={() =>
                    setActivePane(
                      activePane === "participants" ? "none" : "participants",
                    )
                  }
                  testID="tablet-participants-btn"
                >
                  <Users
                    size={20}
                    color={
                      activePane === "participants"
                        ? tokens.textInverse
                        : tokens.textPrimary
                    }
                    strokeWidth={2}
                  />
                  <View style={styles.tabletCountBadgeNeutral}>
                    <Text style={styles.tabletCountBadgeNeutralText}>
                      {displayedHumanCount}
                    </Text>
                  </View>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[
                    styles.tabletUtilityBtn,
                    activePane === "polls" && styles.tabletUtilityBtnActive,
                  ]}
                  onPress={() =>
                    setActivePane(activePane === "polls" ? "none" : "polls")
                  }
                  testID="tablet-polls-btn"
                >
                  <BarChart2
                    size={20}
                    color={activePane === "polls" ? tokens.textInverse : tokens.textPrimary}
                    strokeWidth={2}
                  />
                </TouchableOpacity>

                {canModeratePins && (
                  <TouchableOpacity
                    style={[
                      styles.tabletUtilityBtn,
                      activePane === "security" && styles.tabletUtilityBtnActive,
                    ]}
                    onPress={() =>
                      setActivePane(activePane === "security" ? "none" : "security")
                    }
                    testID="tablet-security-btn"
                  >
                    <Shield
                      size={20}
                      color={
                        activePane === "security"
                          ? tokens.textInverse
                          : tokens.textPrimary
                      }
                      strokeWidth={2}
                    />
                  </TouchableOpacity>
                )}

                <TouchableOpacity
                  style={[
                    styles.tabletUtilityBtn,
                    activePane === "settings" && styles.tabletUtilityBtnActive,
                  ]}
                  onPress={() =>
                    setActivePane(activePane === "settings" ? "none" : "settings")
                  }
                  testID="tablet-settings-btn"
                >
                  <Settings
                    size={20}
                    color={
                      activePane === "settings"
                        ? tokens.textInverse
                        : tokens.textPrimary
                    }
                    strokeWidth={2}
                  />
                </TouchableOpacity>
              </View>
            </View>
          ) : (
            <View style={[styles.floatingBar, { gap: 6 }]}>
            <TouchableOpacity
              style={!isMicMuted ? styles.toolBtnActive : styles.toolBtnMuted}
              onPress={toggleMic}
              testID="toggle-mic"
            >
              {isMicMuted ? (
                <MicOff size={20} color={tokens.danger} />
              ) : (
                <Mic size={20} color={tokens.textInverse} strokeWidth={2.2} />
              )}
            </TouchableOpacity>

            {(() => {
              const videoTrack = localStream?.getVideoTracks()?.[0];
              const isCameraActive = !isCameraOff &&
                (serviceRef.current?.isCameraProducerActive ?? false) &&
                videoTrack?.readyState === 'live' &&
                videoTrack?.enabled === true;

              return (
                <TouchableOpacity
                  style={isCameraActive ? styles.toolBtnActive : styles.toolBtnMuted}
                  onPress={toggleCamera}
                  testID="toggle-camera"
                >
                  {!isCameraActive ? (
                    <VideoOff size={20} color={tokens.danger} />
                  ) : (
                    <VideoIcon
                      size={20}
                      color={tokens.textInverse}
                      strokeWidth={2.2}
                    />
                  )}
                </TouchableOpacity>
              );
            })()}

            <TouchableOpacity
              style={
                isHandRaisedLocally
                  ? styles.toolBtnActive
                  : styles.toolBtnNeutral
              }
              onPress={toggleHandRaise}
            >
              <Hand
                size={20}
                color={
                  isHandRaisedLocally ? tokens.textInverse : tokens.textPrimary
                }
                fill={isHandRaisedLocally ? tokens.textInverse : "none"}
                strokeWidth={2}
              />
            </TouchableOpacity>

            {/* Chat button on mobile toolbar for quick accessibility */}
            <TouchableOpacity
              style={
                activePane === "chat"
                  ? styles.toolBtnActive
                  : styles.toolBtnNeutral
              }
              onPress={() =>
                setActivePane(activePane === "chat" ? "none" : "chat")
              }
              testID="mobile-chat-btn"
            >
              <MessageSquare
                size={20}
                color={
                  activePane === "chat"
                    ? tokens.textInverse
                    : tokens.textPrimary
                }
                strokeWidth={2}
              />
              {unreadChatCount > 0 && activePane !== "chat" && (
                <View style={styles.tabletCountBadge} testID="mobile-chat-unread-badge">
                  <Text style={styles.tabletCountBadgeText}>
                    {unreadChatCount > 99 ? "99+" : unreadChatCount}
                  </Text>
                </View>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={
                isScreenSharing
                  ? styles.toolBtnScreenActive
                  : styles.toolBtnNeutral
              }
              onPress={() => setIsMoreMenuVisible(true)}
              testID="more-button"
            >
              <MoreVertical
                size={20}
                color={isScreenSharing ? "#ffffff" : tokens.textPrimary}
                strokeWidth={2}
              />
            </TouchableOpacity>

            <View style={styles.toolbarDivider} />

            <TouchableOpacity
              style={styles.endCallBtn}
              onPress={handleLeave}
              testID="leave-button"
            >
              <View style={{ transform: [{ rotate: "135deg" }] }}>
                <Phone size={20} color={tokens.textInverse} strokeWidth={2.2} />
              </View>
            </TouchableOpacity>
          </View>
          )}
        </View>
      )}

      {/* Side Panels Overlay */}
      {!isPipMode && activePane === "chat" && (
        <ChatPanel service={serviceRef.current} />
      )}
      {!isPipMode && APP_CONFIG.SHOW_AI_INTELLIGENCE && activePane === "ai" && (
        <AIChatPanel
          service={serviceRef.current}
          roomSlug={roomId}
          userName={localUserName}
        />
      )}
      {!isPipMode && activePane === "participants" && (
        <ParticipantsPanel service={serviceRef.current} />
      )}
      {!isPipMode && activePane === "polls" && (
        <PollsPanel service={serviceRef.current} />
      )}
      {!isPipMode && activePane === "qa" && (
        <QAPanel service={serviceRef.current} />
      )}
      {!isPipMode && activePane === "whiteboard" && <WhiteboardPanel />}
      {!isPipMode && activePane === "docs" && (
        <DocsPanel service={serviceRef.current} />
      )}
      {!isPipMode && APP_CONFIG.SHOW_DONATIONS && !APP_CONFIG.GOV_LOGIN && activePane === "donation" && (
        <DonationPanel service={serviceRef.current} roomId={roomId} />
      )}
      {!isPipMode && activePane === "settings" && (
        <SettingsPanel service={serviceRef.current} />
      )}
      {!isPipMode && activePane === "streaming" && (
        <StreamingPanel roomId={roomId} />
      )}
      {!isPipMode && activePane === "security" && (
        <SecurityControlsPanel 
          service={serviceRef.current} 
          onClose={() => setActivePane("none")} 
        />
      )}

      {/* Overlays */}
      {!isPipMode && APP_CONFIG.SHOW_AI_INTELLIGENCE && <CaptionsOverlay />}
      {APP_CONFIG.SHOW_AI_INTELLIGENCE && isVoiceTranslationEnabled && ttsWebFallbackPayload && (
        <View
          style={{ width: 0, height: 0, opacity: 0, position: "absolute" }}
          pointerEvents="none"
        >
          <WebView
            key={`tts-fallback-${ttsWebFallbackPayload.id}`}
            originWhitelist={["*"]}
            mediaPlaybackRequiresUserAction={false}
            allowsInlineMediaPlayback
            javaScriptEnabled
            source={{
              html: `<!DOCTYPE html><html><body><script>
                (function() {
                  var done = function() {
                    if (window.ReactNativeWebView) {
                      window.ReactNativeWebView.postMessage("tts_done");
                    }
                  };
                  var dataUri = ${JSON.stringify(ttsWebFallbackPayload.dataUri || "")};
                  var text = ${JSON.stringify(ttsWebFallbackPayload.text || "")};
                  var lang = ${JSON.stringify(ttsWebFallbackPayload.lang || "en")};
                  var rate = ${Number(ttsWebFallbackPayload.rate || 1.0)};
                  var playSpeechSynthesis = function() {
                    try {
                      if (window.speechSynthesis && window.SpeechSynthesisUtterance) {
                        window.speechSynthesis.cancel();
                        var u = new SpeechSynthesisUtterance(text);
                        u.lang = lang;
                        u.rate = rate;
                        u.onend = done;
                        u.onerror = done;
                        window.speechSynthesis.speak(u);
                        return;
                      }
                    } catch (e) {}
                    done();
                  };
                  if (dataUri) {
                    try {
                      var a = new Audio(dataUri);
                      a.playbackRate = rate;
                      a.onended = done;
                      a.onerror = playSpeechSynthesis;
                      var p = a.play();
                      if (p && p.catch) {
                        p.catch(playSpeechSynthesis);
                      }
                    } catch (e) {
                      playSpeechSynthesis();
                    }
                  } else {
                    playSpeechSynthesis();
                  }
                })();
              </script></body></html>`,
            }}
            onMessage={(e) => {
              if (e?.nativeEvent?.data === "tts_done") {
                ttsOnDoneRef.current?.();
              }
            }}
          />
        </View>
      )}

      {/* Ask-to-Unmute Modal */}
      <Modal
        visible={!!askToUnmuteHostName && isMicMuted}
        transparent
        animationType="fade"
        onRequestClose={() => setAskToUnmuteHostName(null)}
      >
        <View style={styles.dialogBackdrop}>
          <View style={styles.dialogCard} testID="ask-to-unmute-modal">
            <Text style={styles.dialogTitle}>Unmute Request</Text>
            <Text style={styles.dialogBody}>
              {askToUnmuteHostName} would like you to unmute your microphone.
            </Text>
            <View style={styles.dialogActions}>
              <TouchableOpacity
                style={styles.dialogSecondaryBtn}
                onPress={() => setAskToUnmuteHostName(null)}
                testID="stay-muted-btn"
              >
                <Text style={styles.dialogSecondaryText}>Stay Muted</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.dialogPrimaryBtn}
                onPress={() => {
                  setAskToUnmuteHostName(null);
                  void toggleMic();
                }}
                testID="unmute-now-btn"
              >
                <Text style={styles.dialogPrimaryText}>Unmute Now</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Sleep / New Meeting Instance Rejoin Modal */}
      <Modal
        visible={!!sleepDisconnectReason}
        transparent
        animationType="fade"
        onRequestClose={() => setSleepDisconnectReason(null)}
      >
        <View style={styles.dialogBackdrop}>
          <View style={styles.dialogCard} testID="sleep-rejoin-modal">
            <Text style={styles.dialogTitle}>
              {sleepDisconnectReason === "new_meeting_instance"
                ? "Meeting Restarted"
                : "Session Paused"}
            </Text>
            <Text style={styles.dialogBody}>
              {sleepDisconnectReason === "new_meeting_instance"
                ? "A new session of this meeting has started. Rejoin to connect to the live room."
                : "Your device was asleep or inactive for an extended period. Would you like to rejoin?"}
            </Text>
            <View style={styles.dialogActions}>
              <TouchableOpacity
                style={styles.dialogSecondaryBtn}
                onPress={() => {
                  setSleepDisconnectReason(null);
                  doLeave();
                }}
              >
                <Text style={styles.dialogSecondaryText}>Leave</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.dialogPrimaryBtn}
                onPress={() => {
                  setSleepDisconnectReason(null);
                  navigation.replace("Meeting", route.params as any);
                }}
                testID="rejoin-after-sleep-btn"
              >
                <Text style={styles.dialogPrimaryText}>Rejoin Now</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Alone-in-Room Idle Timeout Modal */}
      <Modal
        visible={idleCountdown !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setIdleCountdown(null)}
      >
        <View style={styles.dialogBackdrop}>
          <View style={styles.dialogCard} testID="idle-timeout-modal">
            <Text style={styles.dialogTitle}>Still in the meeting?</Text>
            <Text style={styles.dialogBody}>
              You have been the only participant for 30 minutes. Leaving
              automatically in {idleCountdown ?? 0}s.
            </Text>
            <View style={styles.dialogActions}>
              <TouchableOpacity
                style={styles.dialogSecondaryBtn}
                onPress={doLeave}
              >
                <Text style={styles.dialogSecondaryText}>Leave Now</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.dialogPrimaryBtn}
                onPress={() => setIdleCountdown(null)}
                testID="idle-stay-btn"
              >
                <Text style={styles.dialogPrimaryText}>I'm Still Here</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Reconnection Overlay (state-machine driven) */}
      <ReconnectionOverlay
        isInPipMode={isPipMode}
        onRejoin={() => {
          // Attempt to rejoin by re-navigating to Meeting
          navigation.replace('Meeting', route.params as any);
        }}
        onRestoreAudio={() => {
          serviceRef.current?.restoreReceiveMedia();
        }}
        onLeave={doLeave}
      />

      {/* Chat Toast Notification */}
      {chatToastMessages.length > 0 && chatToastEnabled && !isPipMode && (
        <ChatToast
          messages={chatToastMessages}
          theme={theme}
          onDismiss={() => setChatToastMessages([])}
          onOpenChat={() => {
            setChatToastMessages([]);
            setActivePane('chat');
          }}
        />
      )}

      {/* eCinema Broadcast Setup Modal (Host / Co-Host / Presenter) */}
      <Modal
        visible={showECinemaModal}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setShowECinemaModal(false)}
      >
        <View
          style={{
            flex: 1,
            backgroundColor: "rgba(0,0,0,0.65)",
            justifyContent: "center",
            alignItems: "center",
            padding: 20,
          }}
        >
          <View
            style={{
              width: "100%",
              maxWidth: 420,
              backgroundColor: tokens.bgElevated,
              borderRadius: 18,
              padding: 20,
              borderWidth: 1,
              borderColor: tokens.borderStrong,
              shadowColor: "#000",
              shadowOffset: { width: 0, height: 8 },
              shadowOpacity: 0.25,
              shadowRadius: 16,
              elevation: 12,
              gap: 14,
            }}
            testID="ecinema-setup-modal"
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Tv size={18} color={tokens.primary} />
                <Text style={{ fontSize: 16, fontWeight: "700", color: tokens.textPrimary }}>
                  eCinema Broadcast
                </Text>
              </View>
              <TouchableOpacity onPress={() => setShowECinemaModal(false)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                <X size={20} color={tokens.textSecondary} />
              </TouchableOpacity>
            </View>
            <Text style={{ fontSize: 13, lineHeight: 18, color: tokens.textSecondary }}>
              Paste a YouTube link to stream synchronized video to everyone in this meeting.
            </Text>
            <TextInput
              value={eCinemaLinkInput}
              onChangeText={setECinemaLinkInput}
              placeholder="https://www.youtube.com/watch?v=..."
              placeholderTextColor={tokens.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              style={{
                borderWidth: 1,
                borderColor: tokens.borderStrong,
                borderRadius: 10,
                paddingHorizontal: 12,
                paddingVertical: 11,
                fontSize: 14,
                color: tokens.textPrimary,
                backgroundColor: tokens.inputBg,
              }}
              testID="ecinema-url-input"
            />
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 10 }}>
              {!!eCinemaLink && (
                <TouchableOpacity
                  style={{
                    paddingHorizontal: 14,
                    paddingVertical: 10,
                    borderRadius: 10,
                    backgroundColor: tokens.danger,
                  }}
                  onPress={() => {
                    serviceRef.current?.sendECinemaUpdate(null);
                    setShowECinemaModal(false);
                  }}
                  testID="ecinema-modal-stop-btn"
                >
                  <Text style={{ color: "#ffffff", fontWeight: "700", fontSize: 13 }}>
                    Stop Broadcast
                  </Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                style={{
                  paddingHorizontal: 16,
                  paddingVertical: 10,
                  borderRadius: 10,
                  backgroundColor: tokens.primary,
                  opacity: eCinemaLinkInput.trim() ? 1 : 0.5,
                }}
                disabled={!eCinemaLinkInput.trim()}
                onPress={() => {
                  const trimmed = eCinemaLinkInput.trim();
                  if (!trimmed) return;
                  serviceRef.current?.sendECinemaUpdate(trimmed);
                  setShowECinemaModal(false);
                }}
                testID="ecinema-modal-start-btn"
              >
                <Text style={{ color: "#ffffff", fontWeight: "700", fontSize: 13 }}>
                  {eCinemaLink ? "Update Video" : "Start Broadcast"}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* More Options Modal Bottom Sheet */}
      <Modal
        visible={isMoreMenuVisible}
        transparent={true}
        animationType="slide"
        onRequestClose={() => setIsMoreMenuVisible(false)}
      >
        <TouchableWithoutFeedback onPress={() => setIsMoreMenuVisible(false)}>
          <View style={styles.modalOverlay}>
            <TouchableWithoutFeedback>
              <View
                style={[
                  styles.sheetContent,
                  { paddingBottom: safeBottom + 32 },
                ]}
              >
                {/* Drag Handle */}
                <View style={styles.dragHandle} />

                <Text style={styles.sheetTitle}>Meeting Options</Text>

                {/* Quick Reactions */}
                <View style={styles.reactionsRow}>
                  {["👏", "👍", "❤️", "😂", "🎉", "😮"].map((emoji) => (
                    <TouchableOpacity
                      key={emoji}
                      style={styles.reactionBtn}
                      onPress={() => {
                        sendReaction(emoji);
                        setIsMoreMenuVisible(false);
                      }}
                    >
                      <Text style={styles.reactionText}>{emoji}</Text>
                    </TouchableOpacity>
                  ))}
                </View>

                {/* Grid Options */}
                <View style={styles.optionsGrid}>
                  <TouchableOpacity
                    style={[
                      styles.gridOption,
                      isHandRaisedLocally && styles.gridOptionActive,
                    ]}
                    onPress={() => {
                      toggleHandRaise();
                      setIsMoreMenuVisible(false);
                    }}
                  >
                    <View
                      style={[
                        styles.optionIconContainer,
                        isHandRaisedLocally && styles.optionIconContainerActive,
                      ]}
                    >
                      <Hand
                        size={22}
                        color={
                          isHandRaisedLocally
                            ? tokens.textInverse
                            : tokens.textSecondary
                        }
                        fill={isHandRaisedLocally ? tokens.textInverse : "none"}
                      />
                    </View>
                    <Text style={styles.optionLabel}>
                      {isHandRaisedLocally ? "Lower Hand" : "Raise Hand"}
                    </Text>
                  </TouchableOpacity>

                  {(Platform.OS === "android" || Platform.OS === "ios") && effectiveScreenSharePermission && (
                    <TouchableOpacity
                      style={[
                        styles.gridOption,
                        isScreenSharing && styles.gridOptionActive,
                      ]}
                      onPress={() => {
                        setIsMoreMenuVisible(false);
                        toggleScreenShare();
                      }}
                      testID="screenshare-menu-button"
                    >
                      <View
                        style={[
                          styles.optionIconContainer,
                          isScreenSharing && styles.optionIconContainerActive,
                        ]}
                      >
                        {isScreenSharing ? (
                          <MonitorOff size={22} color={tokens.textInverse} />
                        ) : (
                          <MonitorUp size={22} color={tokens.textSecondary} />
                        )}
                      </View>
                      <Text style={styles.optionLabel}>
                        {isScreenSharing ? "Stop Share" : "Share Screen"}
                      </Text>
                    </TouchableOpacity>
                  )}

                  {APP_CONFIG.SHOW_AI_INTELLIGENCE && (
                    <TouchableOpacity
                      style={[
                        styles.gridOption,
                        activePane === "ai" && styles.gridOptionActive,
                      ]}
                      onPress={() => {
                        setIsMoreMenuVisible(false);
                        setActivePane(activePane === "ai" ? "none" : "ai");
                      }}
                      testID="ai-chat-menu-button"
                    >
                      <View
                        style={[
                          styles.optionIconContainer,
                          activePane === "ai" && styles.optionIconContainerActive,
                        ]}
                      >
                        <Sparkles
                          size={22}
                          color={activePane === "ai" ? tokens.textInverse : tokens.textSecondary}
                        />
                      </View>
                      <Text style={styles.optionLabel}>AI Chat</Text>
                    </TouchableOpacity>
                  )}

                  {canManageECinema && (
                    <TouchableOpacity
                      style={[
                        styles.gridOption,
                        !!eCinemaLink && styles.gridOptionActive,
                      ]}
                      onPress={() => {
                        setIsMoreMenuVisible(false);
                        setECinemaLinkInput(eCinemaLink || "");
                        setShowECinemaModal(true);
                      }}
                      testID="ecinema-menu-button"
                    >
                      <View
                        style={[
                          styles.optionIconContainer,
                          !!eCinemaLink && styles.optionIconContainerActive,
                        ]}
                      >
                        <Tv
                          size={22}
                          color={eCinemaLink ? tokens.textInverse : tokens.textSecondary}
                        />
                      </View>
                      <Text style={styles.optionLabel}>
                        {eCinemaLink ? "eCinema Live" : "eCinema"}
                      </Text>
                    </TouchableOpacity>
                  )}

                  <TouchableOpacity
                    style={styles.gridOption}
                    onPress={() => {
                      setIsMoreMenuVisible(false);
                      void handleManualAudioFix();
                    }}
                    disabled={isFixingAudio}
                    testID="reset-audio-menu-btn"
                  >
                    <View style={styles.optionIconContainer}>
                      <Volume2 size={22} color={tokens.textSecondary} />
                    </View>
                    <Text style={styles.optionLabel}>
                      {isFixingAudio ? "Fixing..." : "Fix Audio"}
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.gridOption}
                    onPress={() => {
                      setIsMoreMenuVisible(false);
                      setActivePane(
                        activePane === "participants" ? "none" : "participants",
                      );
                    }}
                  >
                    <View style={styles.optionIconContainer}>
                      <Users size={22} color={tokens.textSecondary} />
                    </View>
                    <Text style={styles.optionLabel}>Participants</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.gridOption}
                    onPress={() => {
                      setIsMoreMenuVisible(false);
                      setActivePane(activePane === "polls" ? "none" : "polls");
                    }}
                  >
                    <View style={styles.optionIconContainer}>
                      <BarChart2 size={22} color={tokens.textSecondary} />
                    </View>
                    <Text style={styles.optionLabel}>Polls</Text>
                  </TouchableOpacity>

                  {APP_CONFIG.SHOW_DONATIONS && !APP_CONFIG.GOV_LOGIN && (
                    <>
                      {isHost && (
                        <TouchableOpacity
                          style={[
                            styles.gridOption,
                            isDonationActive && styles.gridOptionActive,
                          ]}
                          onPress={() => {
                            const nextActive = !isDonationActive;
                            if (serviceRef.current) {
                              serviceRef.current.sendDonationStatus(nextActive);
                            } else {
                              useMeetingStore.getState().setIsDonationActive(nextActive);
                            }
                            setIsMoreMenuVisible(false);
                          }}
                          testID="toggle-donation-option"
                        >
                          <View
                            style={[
                              styles.optionIconContainer,
                              isDonationActive && styles.optionIconContainerActive,
                            ]}
                          >
                            <Gift
                              size={22}
                              color={
                                isDonationActive
                                  ? tokens.textInverse
                                  : tokens.textSecondary
                              }
                            />
                          </View>
                          <Text style={styles.optionLabel}>
                            {isDonationActive ? "Stop Donation" : "Start Donation"}
                          </Text>
                        </TouchableOpacity>
                      )}

                      <TouchableOpacity
                        style={[
                          styles.gridOption,
                          isDonationActive && !isHost && styles.gridOptionActive,
                        ]}
                        onPress={() => {
                          setIsMoreMenuVisible(false);
                          setActivePane(
                            activePane === "donation" ? "none" : "donation",
                          );
                        }}
                        testID="donation-menu-button"
                      >
                        <View
                          style={[
                            styles.optionIconContainer,
                            isDonationActive && !isHost && styles.optionIconContainerActive,
                          ]}
                        >
                          <Gift
                            size={22}
                            color={
                              isDonationActive && !isHost
                                ? tokens.textInverse
                                : tokens.textSecondary
                            }
                          />
                        </View>
                        <Text style={styles.optionLabel}>
                          {isDonationActive ? "Donate" : "Donation"}
                        </Text>
                      </TouchableOpacity>
                    </>
                  )}

                  {isHost && (
                    <TouchableOpacity
                      style={styles.gridOption}
                      onPress={() => {
                        toggleRecording();
                        setIsMoreMenuVisible(false);
                      }}
                    >
                      <View
                        style={[
                          styles.optionIconContainer,
                          isRecording && styles.recordingActiveContainer,
                        ]}
                      >
                        {isRecording ? (
                          <Square
                            size={22}
                            color={tokens.danger}
                            fill={tokens.danger}
                          />
                        ) : (
                          <Disc size={22} color={tokens.textSecondary} />
                        )}
                      </View>
                      <Text style={styles.optionLabel}>
                        {isRecording ? "Stop Rec" : "Record"}
                      </Text>
                    </TouchableOpacity>
                  )}

                  {/* Options items */}

                  {(isHost || currentUserRole === "host" || currentUserRole === "co-host") && (
                    <TouchableOpacity
                      style={styles.gridOption}
                      onPress={() => {
                        setIsMoreMenuVisible(false);
                        setActivePane(activePane === "security" ? "none" : "security");
                      }}
                      testID="security-menu-btn"
                    >
                      <View style={styles.optionIconContainer}>
                        <Shield size={22} color={tokens.textSecondary} />
                      </View>
                      <Text style={styles.optionLabel}>Security</Text>
                    </TouchableOpacity>
                  )}

                  {PipService.isAvailable() && (
                    <TouchableOpacity
                      style={styles.gridOption}
                      onPress={() => {
                        setIsMoreMenuVisible(false);
                        setTimeout(() => {
                          enterPip();
                        }, 300);
                      }}
                    >
                      <View style={styles.optionIconContainer}>
                        <View style={styles.pipIconWrapper}>
                          <View style={styles.pipIconDot} />
                        </View>
                      </View>
                      <Text style={styles.optionLabel}>PiP Mode</Text>
                    </TouchableOpacity>
                  )}

                  <TouchableOpacity
                    style={styles.gridOption}
                    onPress={() => {
                      setTheme(theme === "sage" ? "midnight" : "sage");
                    }}
                  >
                    <View style={styles.optionIconContainer}>
                      {theme === "sage" ? (
                        <Moon size={22} color={tokens.textSecondary} />
                      ) : (
                        <Sun size={22} color={tokens.textSecondary} />
                      )}
                    </View>
                    <Text style={styles.optionLabel}>
                      {theme === "sage" ? "Dark Mode" : "Light Mode"}
                    </Text>
                  </TouchableOpacity>

                  {APP_CONFIG.SHOW_AI_INTELLIGENCE && (
                    <TouchableOpacity
                      style={[
                        styles.gridOption,
                        isCaptionsEnabled && styles.gridOptionActive,
                      ]}
                      onPress={() => {
                        toggleCaptions();
                        setIsMoreMenuVisible(false);
                      }}
                      testID="toggle-captions-option"
                    >
                      <View
                        style={[
                          styles.optionIconContainer,
                          isCaptionsEnabled && styles.optionIconContainerActive,
                        ]}
                      >
                        <Subtitles
                          size={22}
                          color={
                            isCaptionsEnabled
                              ? tokens.textInverse
                              : tokens.textSecondary
                          }
                        />
                      </View>
                      <Text style={styles.optionLabel}>
                        {isCaptionsEnabled ? "Hide Captions" : "Captions"}
                      </Text>
                    </TouchableOpacity>
                  )}

                  <TouchableOpacity
                    style={styles.gridOption}
                    onPress={() => {
                      setIsMoreMenuVisible(false);
                      setActivePane(
                        activePane === "settings" ? "none" : "settings",
                      );
                    }}
                  >
                    <View style={styles.optionIconContainer}>
                      <Settings size={22} color={tokens.textSecondary} />
                    </View>
                    <Text style={styles.optionLabel}>Settings</Text>
                  </TouchableOpacity>
                </View>
              </View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </Modal>

      {/* Virtual Group Photograph Countdown Overlay */}
      {groupPhotoCountdown && groupPhotoCountdown.secondsLeft !== null && groupPhotoCountdown.secondsLeft > 0 && (
        <View
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: "rgba(0,0,0,0.45)",
            justifyContent: "center",
            alignItems: "center",
            zIndex: 999,
            padding: 24,
          }}
          pointerEvents="box-none"
        >
          <View
            style={{
              backgroundColor: tokens.bgSurface || tokens.bgElevated,
              borderColor: tokens.primary,
              borderWidth: 2,
              borderRadius: 24,
              paddingVertical: 24,
              paddingHorizontal: 28,
              alignItems: "center",
              maxWidth: 320,
            }}
          >
            <Text
              style={{
                color: tokens.primary,
                fontSize: 13,
                fontWeight: "700",
                marginBottom: 8,
                textAlign: "center",
              }}
            >
              📸 {groupPhotoCountdown.initiatedByName || "Host"} started a Group Photo!
            </Text>
            <View
              style={{
                width: 88,
                height: 88,
                borderRadius: 44,
                backgroundColor: tokens.primary,
                justifyContent: "center",
                alignItems: "center",
                marginVertical: 10,
              }}
            >
              <Text style={{ color: "#ffffff", fontSize: 44, fontWeight: "900" }}>
                {groupPhotoCountdown.secondsLeft}
              </Text>
            </View>
            <Text
              style={{
                color: tokens.textPrimary,
                fontSize: 15,
                fontWeight: "700",
                textAlign: "center",
              }}
            >
              Look at your camera & smile!
            </Text>
          </View>
        </View>
      )}

      {/* Shared Virtual Group Photograph Modal */}
      <Modal
        visible={Boolean(sharedGroupPhoto)}
        transparent
        animationType="fade"
        onRequestClose={() => setSharedGroupPhoto(null)}
      >
        <View
          style={{
            flex: 1,
            backgroundColor: "rgba(0,0,0,0.82)",
            justifyContent: "center",
            alignItems: "center",
            padding: 16,
          }}
        >
          <View
            style={{
              width: "100%",
              maxWidth: 420,
              backgroundColor: tokens.bgSurface || tokens.bgElevated,
              borderRadius: 20,
              borderWidth: 1,
              borderColor: tokens.borderStrong || tokens.border,
              overflow: "hidden",
              padding: 16,
            }}
          >
            <Text
              style={{
                color: tokens.textPrimary,
                fontSize: 16,
                fontWeight: "700",
                marginBottom: 4,
              }}
            >
              📸 {sharedGroupPhoto?.title || "Meeting Group Photograph"}
            </Text>
            <Text
              style={{
                color: tokens.textSecondary,
                fontSize: 12,
                marginBottom: 12,
              }}
            >
              Shared by {sharedGroupPhoto?.sharedBy || "Host"}
            </Text>
            {sharedGroupPhoto?.photoDataUrl ? (
              <Image
                source={{ uri: sharedGroupPhoto.photoDataUrl }}
                style={{
                  width: "100%",
                  height: 220,
                  borderRadius: 12,
                  backgroundColor: "#090d16",
                }}
                resizeMode="contain"
              />
            ) : null}
            <View
              style={{
                flexDirection: "row",
                justifyContent: "flex-end",
                gap: 10,
                marginTop: 16,
              }}
            >
              <TouchableOpacity
                onPress={() => setSharedGroupPhoto(null)}
                style={{
                  paddingVertical: 10,
                  paddingHorizontal: 16,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: tokens.border,
                }}
              >
                <Text style={{ color: tokens.textPrimary, fontWeight: "600", fontSize: 13 }}>
                  Close
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Hidden iOS/iPadOS ReplayKit Broadcast Picker mounted for programmatic .show() */}
      {Platform.OS === "ios" && ScreenCapturePickerView ? (
        <ScreenCapturePickerView
          ref={screenCapturePickerRef}
          style={{
            position: "absolute",
            width: 1,
            height: 1,
            opacity: 0,
            pointerEvents: "none",
          }}
          testID="ios-screencapture-picker"
        />
      ) : null}

      {/* Expanded Meeting Branding Image Lightbox Modal */}
      <Modal
        visible={isBrandingModalVisible && !!brandingImage && !brandingImageFailed}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setIsBrandingModalVisible(false)}
      >
        <TouchableWithoutFeedback
          onPress={() => setIsBrandingModalVisible(false)}
        >
          <View
            style={styles.brandingModalBackdrop}
            testID="branding-modal-backdrop"
          >
            <TouchableWithoutFeedback>
              <View style={styles.brandingModalCard}>
                <View style={styles.brandingModalHeader}>
                  <Text style={styles.brandingModalTitle} numberOfLines={1}>
                    {displayedMeetingTitle}
                  </Text>
                  <TouchableOpacity
                    style={styles.brandingModalCloseBtn}
                    activeOpacity={0.78}
                    onPress={() => setIsBrandingModalVisible(false)}
                    accessibilityLabel="Close branding preview"
                    testID="branding-modal-close-btn"
                  >
                    <Text style={styles.brandingModalCloseText}>✕</Text>
                  </TouchableOpacity>
                </View>
                {brandingImage ? (
                  <Image
                    source={{ uri: brandingImage }}
                    style={styles.brandingModalImage}
                    resizeMode="contain"
                    onError={() => {
                      setBrandingImageFailed(true);
                      setIsBrandingModalVisible(false);
                    }}
                    testID="branding-modal-image"
                  />
                ) : null}
              </View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </Modal>
    </View>
  );
}

const getStyles = (t: any) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: t.bg },

    // ── Meeting UI styles below ──────────────────────────────────────────────
    // Header Bar — Compact floating pill
    headerBar: {
      position: "absolute",
      left: 16,
      right: 16,
      zIndex: 20,
      backgroundColor: t.toolbarBg,
      borderRadius: 20,
      paddingVertical: 8,
      paddingHorizontal: 12,
    },
    headerRow: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
    },
    headerInfoGroup: {
      flexDirection: "row",
      alignItems: "center",
      flex: 1,
      marginRight: 10,
    },
    securityIcon: {
      width: 28,
      height: 28,
      borderRadius: 9,
      backgroundColor: t.bgActiveBadge,
      justifyContent: "center",
      alignItems: "center",
      marginRight: 8,
    },
    headerBrandingWrap: {
      width: 34,
      height: 34,
      borderRadius: 10,
      overflow: "hidden",
      backgroundColor: t.bgActiveBadge,
      borderWidth: 1,
      borderColor: t.border,
      marginRight: 9,
    },
    headerBrandingImage: {
      width: "100%",
      height: "100%",
    },
    brandingModalBackdrop: {
      flex: 1,
      backgroundColor: "rgba(15, 23, 42, 0.86)",
      justifyContent: "center",
      alignItems: "center",
      padding: 20,
    },
    brandingModalCard: {
      width: "100%",
      maxWidth: 520,
      backgroundColor: "#0f172a",
      borderRadius: 22,
      borderWidth: 1,
      borderColor: "rgba(255, 255, 255, 0.14)",
      padding: 16,
      shadowColor: "#000",
      shadowOffset: { width: 0, height: 12 },
      shadowOpacity: 0.4,
      shadowRadius: 24,
      elevation: 16,
    },
    brandingModalHeader: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      marginBottom: 12,
      gap: 12,
    },
    brandingModalTitle: {
      flex: 1,
      color: "#ffffff",
      fontSize: 15,
      fontWeight: "700",
      fontFamily: "Inter",
    },
    brandingModalCloseBtn: {
      width: 32,
      height: 32,
      borderRadius: 16,
      backgroundColor: "rgba(255, 255, 255, 0.14)",
      justifyContent: "center",
      alignItems: "center",
    },
    brandingModalCloseText: {
      color: "#ffffff",
      fontSize: 14,
      fontWeight: "700",
    },
    brandingModalImage: {
      width: "100%",
      height: 360,
      borderRadius: 14,
      backgroundColor: "rgba(255, 255, 255, 0.04)",
    },
    headerTextStack: {
      flex: 1,
    },
    headerTitle: {
      fontSize: 13,
      fontWeight: "700",
      color: t.textPrimary,
      fontFamily: "Inter",
      letterSpacing: -0.2,
      marginBottom: 1,
    },
    headerMeta: {
      flexDirection: "row",
      alignItems: "center",
    },
    liveDot: {
      width: 5,
      height: 5,
      borderRadius: 2.5,
      marginRight: 4,
    },
    liveDotActive: {
      backgroundColor: "#10B981",
      shadowColor: "#10B981",
      shadowOffset: { width: 0, height: 0 },
      shadowOpacity: 0.8,
      shadowRadius: 4,
      elevation: 2,
    },
    liveDotInactive: {
      backgroundColor: t.textMuted,
    },
    headerMetaText: {
      fontSize: 10,
      fontWeight: "600",
      color: t.textSecondary,
      fontFamily: "Inter",
      letterSpacing: 0.2,
    },
    metaDivider: {
      width: 2.5,
      height: 2.5,
      borderRadius: 1.25,
      backgroundColor: t.textMuted,
      marginHorizontal: 6,
      opacity: 0.5,
    },
    headerActions: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
    },
    headerInviteBtn: {
      width: 32,
      height: 32,
      borderRadius: 10,
      backgroundColor: t.bgTile,
      justifyContent: "center",
      alignItems: "center",
    },
    headerIconBtn: {
      width: 32,
      height: 32,
      borderRadius: 10,
      backgroundColor: t.bgElevated,
      justifyContent: "center",
      alignItems: "center",
      borderWidth: 1,
      borderColor: t.border,
    },

    // Screen Share
    screenShareContainer: {
      height: 295,
      backgroundColor: "#000",
      width: "100%",
      position: "relative",
    },
    screenShareContainerFullScreen: {
      flex: 1,
      marginTop: 0,
      height: "100%",
      width: "100%",
      backgroundColor: "#000",
      zIndex: 30,
    },
    screenShareTopBar: {
      position: "absolute",
      top: 10,
      left: 12,
      flexDirection: "row",
      alignItems: "center",
      backgroundColor: "transparent",
      borderBottomWidth: 0,
      borderWidth: 0,
      paddingHorizontal: 0,
      paddingVertical: 0,
      zIndex: 18,
    },
    screenShareTopBarFullScreen: {
      position: "absolute",
      top: 12,
      left: 16,
      backgroundColor: "transparent",
      borderBottomWidth: 0,
      borderWidth: 0,
      paddingHorizontal: 0,
      paddingVertical: 0,
      zIndex: 35,
    },
    screenShareViewport: {
      flex: 1,
      width: "100%",
      overflow: "hidden",
      backgroundColor: "#000",
    },
    screenShareView: { width: "100%", height: "100%" },
    screenShareSwitchCompactBtn: {
      marginLeft: 8,
      paddingHorizontal: 9,
      paddingVertical: 6,
      borderRadius: 14,
      backgroundColor: "rgba(15, 23, 42, 0.85)",
      borderWidth: 1,
      borderColor: "rgba(255, 255, 255, 0.16)",
    },
    screenShareControlsRow: {
      position: "absolute",
      bottom: 14,
      right: 16,
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      zIndex: 35,
    },
    screenShareZoomPill: {
      flexDirection: "row",
      alignItems: "center",
      backgroundColor: "rgba(15, 23, 42, 0.85)",
      borderRadius: 10,
      borderWidth: 1,
      borderColor: "rgba(255, 255, 255, 0.18)",
      overflow: "hidden",
    },
    screenShareZoomBtn: {
      paddingHorizontal: 8,
      paddingVertical: 7,
      justifyContent: "center",
      alignItems: "center",
    },
    screenShareZoomResetBtn: {
      paddingHorizontal: 6,
      paddingVertical: 7,
      borderLeftWidth: 1,
      borderRightWidth: 1,
      borderColor: "rgba(255, 255, 255, 0.12)",
      minWidth: 44,
      alignItems: "center",
    },
    screenShareZoomText: {
      color: "#ffffff",
      fontSize: 11,
      fontWeight: "700",
      fontFamily: "Inter",
    },
    screenShareActionBtn: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      backgroundColor: "rgba(15, 23, 42, 0.85)",
      paddingHorizontal: 11,
      paddingVertical: 7,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: "rgba(255, 255, 255, 0.18)",
    },
    screenShareExitFullBtn: {
      backgroundColor: "rgba(30, 41, 59, 0.92)",
      borderColor: "rgba(96, 165, 250, 0.45)",
    },
    screenShareActionBtnText: {
      color: "#ffffff",
      fontSize: 12,
      fontWeight: "600",
      fontFamily: "Inter",
    },
    screenShareTabsPill: {
      flexDirection: "row",
      alignItems: "center",
      backgroundColor: "rgba(30, 34, 42, 0.88)",
      borderRadius: 20,
      padding: 3,
      gap: 4,
      borderWidth: 1,
      borderColor: "rgba(255, 255, 255, 0.14)",
    },
    screenShareTabBtn: {
      paddingHorizontal: 12,
      paddingVertical: 5,
      borderRadius: 16,
      maxWidth: 170,
    },
    screenShareTabBtnActive: {
      backgroundColor: t.primary,
    },
    screenShareTabText: {
      color: "rgba(255, 255, 255, 0.78)",
      fontSize: 11,
      fontWeight: "600",
      fontFamily: "Inter",
    },
    screenShareTabTextActive: {
      color: "#ffffff",
      fontWeight: "700",
    },

    // Grid
    videoGrid: { flex: 1, backgroundColor: t.bg },
    videoGridShrunk: { flex: 1 },
    remoteGrid: { flex: 1, padding: 4 },
    gridInnerScroll: { flexGrow: 1 },
    gridInner: {
      flexDirection: "row",
      flexWrap: "wrap",
      justifyContent: "center",
      alignContent: "flex-start",
    },
    gridInnerHorizontal: { flexDirection: "row", flexWrap: "nowrap" },

    // Card Sizes — Modern rounded cards
    singleCardStage: {
      flex: 1,
      paddingHorizontal: 14,
      paddingVertical: 10,
      justifyContent: "center",
    },
    cardSingle: {
      flex: 1,
      width: "100%",
      backgroundColor: t.bgTile,
      borderRadius: 20,
      overflow: "hidden",
      position: "relative",
      borderWidth: 2.5,
      borderColor: "transparent",
    },
    cardDouble: {
      width: "96%",
      height: "47%",
      backgroundColor: t.bgTile,
      marginHorizontal: "2%",
      marginVertical: "1.5%",
      borderRadius: 20,
      overflow: "hidden",
      position: "relative",
      borderWidth: 2.5,
      borderColor: "transparent",
    },
    cardQuad: {
      width: "47%",
      height: "47%",
      backgroundColor: t.bgTile,
      margin: "1.5%",
      borderRadius: 20,
      overflow: "hidden",
      position: "relative",
      borderWidth: 2.5,
      borderColor: "transparent",
    },
    cardTripleFull: {
      width: "96%",
      height: "47%",
      backgroundColor: t.bgTile,
      marginHorizontal: "2%",
      marginVertical: "1.5%",
      borderRadius: 20,
      overflow: "hidden",
      position: "relative",
      borderWidth: 2.5,
      borderColor: "transparent",
    },
    cardGrid: {
      width: "47%",
      height: 180,
      backgroundColor: t.bgTile,
      margin: "1.5%",
      borderRadius: 20,
      overflow: "hidden",
      position: "relative",
      borderWidth: 2.5,
      borderColor: "transparent",
    },
    cardTabletDoubleLandscape: {
      width: "47%",
      height: "86%",
      backgroundColor: t.bgTile,
      margin: "1.5%",
      borderRadius: 22,
      overflow: "hidden",
      position: "relative",
      borderWidth: 2.5,
      borderColor: "transparent",
    },
    cardTabletGrid: {
      width: "31%",
      height: 220,
      backgroundColor: t.bgTile,
      margin: "1%",
      borderRadius: 20,
      overflow: "hidden",
      position: "relative",
      borderWidth: 2.5,
      borderColor: "transparent",
    },
    cardTabletSidebar: {
      width: "100%",
      height: 152,
      backgroundColor: t.bgTile,
      marginBottom: 10,
      borderRadius: 16,
      overflow: "hidden",
      position: "relative",
      borderWidth: 2.5,
      borderColor: "transparent",
    },
    tabletSplitStage: {
      flex: 1,
      flexDirection: "row",
      paddingHorizontal: 16,
      gap: 12,
      backgroundColor: t.bg,
    },
    tabletScreenSharePane: {
      flex: 1,
      backgroundColor: "#000000",
      borderRadius: 20,
      overflow: "hidden",
      position: "relative",
    },
    tabletParticipantSidebar: {
      width: 248,
      height: "100%",
    },
    tabletSidebarScroll: {
      paddingBottom: 12,
    },
    tabletToolbarContainer: {
      paddingHorizontal: 20,
    },
    tabletToolbarRow: {
      width: "100%",
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
    },
    tabletSideGroup: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
    },
    tabletCenterPill: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      backgroundColor: t.toolbarBg,
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRadius: 26,
      borderWidth: 1,
      borderColor: t.border,
      shadowColor: "#000",
      shadowOffset: { width: 0, height: 8 },
      shadowOpacity: t.shadowOpacity * 1.5,
      shadowRadius: 24,
      elevation: 10,
    },
    tabletToolBtnActive: {
      width: 50,
      height: 50,
      borderRadius: 16,
      justifyContent: "center",
      alignItems: "center",
      backgroundColor: t.bgActive,
    },
    tabletToolBtnMuted: {
      width: 50,
      height: 50,
      borderRadius: 16,
      justifyContent: "center",
      alignItems: "center",
      backgroundColor: t.dangerHover,
      borderWidth: 1.5,
      borderColor: t.danger,
    },
    tabletToolBtnNeutral: {
      width: 50,
      height: 50,
      borderRadius: 16,
      backgroundColor: t.bgElevated,
      justifyContent: "center",
      alignItems: "center",
      borderWidth: 1,
      borderColor: t.border,
    },
    tabletToolBtnScreenActive: {
      width: 50,
      height: 50,
      borderRadius: 16,
      backgroundColor: "#ef4444",
      justifyContent: "center",
      alignItems: "center",
    },
    tabletEndCallBtn: {
      height: 50,
      paddingHorizontal: 22,
      borderRadius: 16,
      backgroundColor: t.danger,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
      shadowColor: t.danger,
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.32,
      shadowRadius: 8,
      elevation: 4,
    },
    tabletEndCallText: {
      color: t.textInverse,
      fontSize: 15,
      fontWeight: "700",
      fontFamily: "Inter",
    },
    tabletUtilityBtn: {
      width: 46,
      height: 46,
      borderRadius: 14,
      backgroundColor: t.toolbarBg,
      borderWidth: 1,
      borderColor: t.border,
      justifyContent: "center",
      alignItems: "center",
      position: "relative",
      shadowColor: "#000",
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: t.shadowOpacity,
      shadowRadius: 10,
      elevation: 4,
    },
    tabletUtilityBtnActive: {
      backgroundColor: t.bgActive,
      borderColor: t.bgActive,
    },
    tabletCountBadge: {
      position: "absolute",
      top: -4,
      right: -4,
      minWidth: 18,
      height: 18,
      borderRadius: 9,
      backgroundColor: t.danger,
      justifyContent: "center",
      alignItems: "center",
      paddingHorizontal: 4,
    },
    tabletCountBadgeText: {
      color: "#ffffff",
      fontSize: 10,
      fontWeight: "700",
    },
    tabletCountBadgeNeutral: {
      position: "absolute",
      top: -4,
      right: -4,
      minWidth: 18,
      height: 18,
      borderRadius: 9,
      backgroundColor: t.primary,
      justifyContent: "center",
      alignItems: "center",
      paddingHorizontal: 4,
    },
    tabletCountBadgeNeutralText: {
      color: "#ffffff",
      fontSize: 10,
      fontWeight: "700",
    },
    remoteVideoWrapperHorizontal: {
      width: 140,
      height: 140,
      backgroundColor: t.bgTile,
      marginHorizontal: 6,
      borderRadius: 20,
      overflow: "hidden",
      position: "relative",
    },
    activeSpeakerBorder: { borderColor: t.primary },
    rtcView: { width: "100%", height: "100%" },
    videoGradient: {
      position: "absolute",
      bottom: 0,
      left: 0,
      right: 0,
      height: 70,
    },

    // Badges
    nameBadgeContainer: {
      position: "absolute",
      bottom: 10,
      left: 10,
      maxWidth: "72%",
      backgroundColor: "rgba(15, 23, 42, 0.56)",
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 12,
      flexDirection: "row",
      alignItems: "center",
    },
    nameText: {
      color: "white",
      fontSize: 11,
      fontWeight: "600",
      fontFamily: "Inter",
      flexShrink: 1,
    },
    rolePill: {
      marginLeft: 4,
      paddingHorizontal: 5,
      paddingVertical: 1.5,
      borderRadius: 6,
      flexShrink: 0,
    },
    rolePillHost: { backgroundColor: "rgba(234,179,8,0.25)" },
    rolePillCoHost: { backgroundColor: "rgba(59,130,246,0.25)" },
    rolePillText: {
      fontSize: 8,
      fontWeight: "700",
      fontFamily: "Inter",
      letterSpacing: 0.2,
    },
    rolePillTextHost: { color: "#facc15" },
    rolePillTextCoHost: { color: "#60a5fa" },
    raisedHandBadge: {
      position: "absolute",
      top: 10,
      left: 10,
      backgroundColor: "#FFF3E0",
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 14,
      flexDirection: "row",
      alignItems: "center",
      shadowColor: "#000",
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.08,
      shadowRadius: 4,
      elevation: 2,
    },
    raisedHandText: {
      color: "#E65100",
      fontSize: 10,
      fontWeight: "700",
      marginLeft: 5,
      fontFamily: "Inter",
      letterSpacing: 0.2,
    },
    pinnedCardBorder: {
      borderWidth: 2,
      borderColor: "rgba(234, 179, 8, 0.75)",
    },
    pinnedTileBadge: {
      position: "absolute",
      top: 10,
      left: 10,
      backgroundColor: "rgba(113, 63, 18, 0.88)",
      borderWidth: 1,
      borderColor: "rgba(250, 204, 21, 0.55)",
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: 12,
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      zIndex: 11,
    },
    pinnedTileBadgeText: {
      color: "#fef08a",
      fontSize: 10,
      fontWeight: "700",
      fontFamily: "Inter",
    },
    pinnedStageBanner: {
      marginHorizontal: 14,
      marginBottom: 6,
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 10,
      backgroundColor: "rgba(234, 179, 8, 0.14)",
      borderWidth: 1,
      borderColor: "rgba(234, 179, 8, 0.35)",
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
    },
    pinnedStageBannerLeft: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
    },
    pinnedStageBannerText: {
      color: "#eab308",
      fontSize: 11,
      fontWeight: "700",
      fontFamily: "Inter",
    },
    unpinAllStageBtn: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      backgroundColor: "rgba(113, 63, 18, 0.85)",
      borderWidth: 1,
      borderColor: "rgba(250, 204, 21, 0.45)",
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 8,
    },
    unpinAllStageBtnText: {
      color: "#fef08a",
      fontSize: 10,
      fontWeight: "700",
      fontFamily: "Inter",
    },
    activeSpeakerBadge: {
      position: "absolute",
      top: 10,
      right: 10,
      backgroundColor: t.bgActiveBadge,
      padding: 6,
      borderRadius: 14,
      shadowColor: "#000",
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.08,
      shadowRadius: 4,
      elevation: 2,
    },
    tileFullScreenBtn: {
      position: "absolute",
      top: 10,
      right: 10,
      width: 30,
      height: 30,
      borderRadius: 15,
      backgroundColor: "rgba(15, 23, 42, 0.58)",
      borderWidth: 1,
      borderColor: "rgba(255, 255, 255, 0.22)",
      justifyContent: "center",
      alignItems: "center",
      zIndex: 12,
    },
    cameraFullScreenTopBar: {
      position: "absolute",
      left: 14,
      right: 14,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      zIndex: 20,
    },
    cameraFullScreenNamePill: {
      flexDirection: "row",
      alignItems: "center",
      maxWidth: "78%",
      backgroundColor: "rgba(15, 23, 42, 0.68)",
      borderWidth: 1,
      borderColor: "rgba(255, 255, 255, 0.16)",
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: 18,
    },
    cameraFullScreenNameText: {
      color: "#ffffff",
      fontSize: 13,
      fontWeight: "600",
      fontFamily: "Inter",
      flexShrink: 1,
    },
    cameraFullScreenIconBtn: {
      width: 36,
      height: 36,
      borderRadius: 18,
      backgroundColor: "rgba(15, 23, 42, 0.68)",
      borderWidth: 1,
      borderColor: "rgba(255, 255, 255, 0.18)",
      justifyContent: "center",
      alignItems: "center",
    },
    mutedBadge: {
      position: "absolute",
      bottom: 10,
      right: 10,
      backgroundColor: "rgba(0, 0, 0, 0.45)",
      padding: 6,
      borderRadius: 14,
    },
    audioIssueBadge: {
      position: "absolute",
      bottom: 10,
      right: 10,
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      backgroundColor: "rgba(127, 29, 29, 0.9)",
      borderWidth: 1,
      borderColor: "rgba(239, 68, 68, 0.45)",
      paddingHorizontal: 8,
      paddingVertical: 5,
      borderRadius: 12,
      zIndex: 12,
    },
    audioIssueBadgeText: {
      color: "#fca5a5",
      fontSize: 10,
      fontWeight: "700",
      fontFamily: "Inter",
    },
    audioReconnectingBadge: {
      position: "absolute",
      bottom: 10,
      right: 10,
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      backgroundColor: "rgba(120, 53, 15, 0.9)",
      borderWidth: 1,
      borderColor: "rgba(245, 158, 11, 0.45)",
      paddingHorizontal: 8,
      paddingVertical: 5,
      borderRadius: 12,
      zIndex: 12,
    },
    audioReconnectingBadgeText: {
      color: "#fde68a",
      fontSize: 10,
      fontWeight: "700",
      fontFamily: "Inter",
    },
    tileReconnectOverlay: {
      ...StyleSheet.absoluteFillObject,
      backgroundColor: "rgba(15, 23, 42, 0.68)",
      justifyContent: "center",
      alignItems: "center",
      zIndex: 10,
      gap: 6,
    },
    tileReconnectOverlayText: {
      color: "#e2e8f0",
      fontSize: 12,
      fontWeight: "600",
      fontFamily: "Inter",
    },
    tileReconnectPill: {
      marginLeft: 6,
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: 8,
      backgroundColor: "rgba(239, 68, 68, 0.25)",
      borderWidth: 1,
      borderColor: "rgba(239, 68, 68, 0.45)",
    },
    tileReconnectPillText: {
      color: "#fca5a5",
      fontSize: 9,
      fontWeight: "700",
      fontFamily: "Inter",
    },
    transcriptModePill: {
      marginLeft: 6,
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: 8,
      backgroundColor: "rgba(245, 158, 11, 0.22)",
      borderWidth: 1,
      borderColor: "rgba(245, 158, 11, 0.4)",
    },
    transcriptModePillText: {
      color: "#fde68a",
      fontSize: 9,
      fontWeight: "700",
      fontFamily: "Inter",
    },
    weakLinkPill: {
      marginLeft: 6,
      flexDirection: "row",
      alignItems: "center",
      gap: 3,
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: 8,
      backgroundColor: "rgba(239, 68, 68, 0.22)",
      borderWidth: 1,
      borderColor: "rgba(239, 68, 68, 0.4)",
    },
    weakLinkPillText: {
      color: "#fca5a5",
      fontSize: 9,
      fontWeight: "700",
      fontFamily: "Inter",
    },
    audioOnlyPill: {
      marginTop: 8,
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 10,
      backgroundColor: "rgba(245, 158, 11, 0.18)",
      borderWidth: 1,
      borderColor: "rgba(245, 158, 11, 0.35)",
    },
    audioOnlyPillText: {
      color: "#fbbf24",
      fontSize: 10,
      fontWeight: "700",
      fontFamily: "Inter",
    },
    cameraOff: {
      flex: 1,
      backgroundColor: t.cameraOffBg,
      justifyContent: "center",
      alignItems: "center",
    },
    avatarRing: {
      width: 96,
      height: 96,
      borderRadius: 48,
      borderWidth: 2,
      borderColor: "rgba(255, 255, 255, 0.28)",
      justifyContent: "center",
      alignItems: "center",
    },
    avatarCircle: {
      width: 80,
      height: 80,
      borderRadius: 40,
      backgroundColor: t.avatarBg,
      justifyContent: "center",
      alignItems: "center",
    },
    soloInvitePill: {
      marginTop: 18,
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      backgroundColor: "rgba(15, 23, 42, 0.34)",
      borderWidth: 1,
      borderColor: "rgba(255, 255, 255, 0.18)",
      paddingHorizontal: 14,
      paddingVertical: 7,
      borderRadius: 999,
    },
    soloInvitePillText: {
      color: "rgba(255, 255, 255, 0.92)",
      fontSize: 12,
      fontWeight: "600",
      fontFamily: "Inter",
    },
    avatarText: {
      color: t.textInverse,
      fontSize: 28,
      fontWeight: "700",
      fontFamily: "Inter",
      letterSpacing: 1,
    },

    // Toolbar — Modern floating pill bar
    bottomToolbarContainer: {
      position: "absolute",
      left: 0,
      right: 0,
      alignItems: "center",
      zIndex: 20,
    },
    floatingBar: {
      flexDirection: "row",
      alignItems: "center",
      backgroundColor: t.toolbarBg,
      paddingHorizontal: 6,
      paddingVertical: 6,
      borderRadius: 28,
      borderWidth: 1,
      borderColor: t.border,
      shadowColor: "#000",
      shadowOffset: { width: 0, height: 8 },
      shadowOpacity: t.shadowOpacity * 1.5,
      shadowRadius: 24,
      elevation: 10,
    },
    toolBtnActive: {
      width: 42,
      height: 42,
      borderRadius: 21,
      justifyContent: "center",
      alignItems: "center",
      backgroundColor: t.bgActive,
      ...Platform.select({ web: { outlineStyle: "none" as any } }),
    },
    toolBtnMuted: {
      width: 42,
      height: 42,
      borderRadius: 21,
      justifyContent: "center",
      alignItems: "center",
      backgroundColor: t.dangerHover,
      borderWidth: 1.5,
      borderColor: t.danger,
      ...Platform.select({ web: { outlineStyle: "none" as any } }),
    },
    toolBtnNeutral: {
      width: 42,
      height: 42,
      borderRadius: 21,
      backgroundColor: t.bgElevated,
      justifyContent: "center",
      alignItems: "center",
      borderWidth: 1,
      borderColor: t.border,
      ...Platform.select({ web: { outlineStyle: "none" as any } }),
    },
    menuBadge: {
      position: "absolute",
      top: 8,
      right: 8,
      width: 9,
      height: 9,
      borderRadius: 4.5,
      backgroundColor: t.danger,
      borderWidth: 2,
      borderColor: t.bgElevated,
    },
    toolbarDivider: {
      width: 1,
      height: 28,
      backgroundColor: t.border,
      marginHorizontal: 6,
      borderRadius: 1,
    },
    endCallBtn: {
      width: 58,
      height: 42,
      borderRadius: 21,
      backgroundColor: t.danger,
      justifyContent: "center",
      alignItems: "center",
      shadowColor: t.danger,
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.35,
      shadowRadius: 8,
      elevation: 4,
      ...Platform.select({ web: { outlineStyle: "none" as any } }),
    },
    endCallText: {
      color: t.textInverse,
      fontSize: 16,
      fontWeight: "600",
      fontFamily: "Inter",
    },
    captionSubtext: {
      color: t.textPrimary,
      fontSize: 13,
      lineHeight: 18,
      fontFamily: "Inter",
      opacity: 0.8,
    },
    waitingRoomPrompt: {
      position: "absolute",
      top: 90,
      left: 16,
      right: 16,
      backgroundColor: t.bgElevated,
      borderRadius: 12,
      padding: 12,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      zIndex: 100,
      shadowColor: "#000",
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.25,
      shadowRadius: 12,
      elevation: 8,
      borderWidth: 1,
      borderColor: t.border,
    },
    waitingRoomPromptContent: { flex: 1, marginRight: 12 },
    waitingRoomPromptTitle: {
      color: t.textMuted,
      fontSize: 11,
      fontWeight: "600",
      marginBottom: 2,
      textTransform: "uppercase",
      letterSpacing: 0.5,
    },
    waitingRoomPromptText: { color: t.textPrimary, fontSize: 14 },
    waitingRoomPromptActions: { flexDirection: "row", gap: 8 },
    waitingRoomPromptBtnDeny: {
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: 8,
      backgroundColor: t.dangerHover,
    },
    waitingRoomPromptBtnTextDeny: {
      color: t.danger,
      fontSize: 13,
      fontWeight: "bold",
    },
    waitingRoomPromptBtnAdmit: {
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: 8,
      backgroundColor: t.primary,
    },
    waitingRoomPromptBtnTextAdmit: {
      color: "#ffffff",
      fontSize: 13,
      fontWeight: "bold",
    },

    // Modal Sheet — Modern bottom sheet
    modalOverlay: {
      flex: 1,
      backgroundColor: "rgba(0, 0, 0, 0.45)",
      justifyContent: "flex-end",
    },
    sheetContent: {
      backgroundColor: t.bgElevated,
      borderTopLeftRadius: 28,
      borderTopRightRadius: 28,
      paddingHorizontal: 20,
      paddingTop: 12,
    },
    dragHandle: {
      width: 36,
      height: 4,
      borderRadius: 2,
      backgroundColor: t.border,
      alignSelf: "center",
      marginBottom: 18,
    },
    sheetTitle: {
      fontSize: 17,
      fontWeight: "700",
      color: t.textPrimary,
      marginBottom: 16,
      textAlign: "center",
      fontFamily: "Inter",
      letterSpacing: -0.2,
    },
    reactionsRow: {
      flexDirection: "row",
      justifyContent: "space-around",
      paddingVertical: 14,
      borderBottomWidth: 1,
      borderBottomColor: t.border,
      marginBottom: 18,
    },
    reactionBtn: {
      width: 48,
      height: 48,
      borderRadius: 24,
      backgroundColor: t.iconBtnBg,
      justifyContent: "center",
      alignItems: "center",
    },
    reactionText: { fontSize: 24 },
    optionsGrid: {
      flexDirection: "row",
      flexWrap: "wrap",
      justifyContent: "space-between",
      paddingBottom: 16,
    },
    gridOption: { width: "22%", alignItems: "center", marginVertical: 14 },
    gridOptionActive: { opacity: 0.9 },
    optionIconContainer: {
      width: 52,
      height: 52,
      borderRadius: 16,
      backgroundColor: t.iconBtnBg,
      justifyContent: "center",
      alignItems: "center",
      marginBottom: 8,
      position: "relative",
    },
    optionIconContainerActive: { backgroundColor: t.bgActive },
    recordingActiveContainer: { backgroundColor: t.dangerHover },
    optionLabel: {
      fontSize: 11,
      fontWeight: "600",
      color: t.textSecondary,
      textAlign: "center",
      fontFamily: "Inter",
      letterSpacing: 0.1,
    },
    optionBadge: {
      position: "absolute",
      top: -4,
      right: -4,
      backgroundColor: t.danger,
      borderRadius: 9,
      minWidth: 18,
      height: 18,
      justifyContent: "center",
      alignItems: "center",
      paddingHorizontal: 4,
      borderWidth: 1.5,
      borderColor: t.bgElevated,
    },
    optionBadgeText: { color: t.textInverse, fontSize: 9, fontWeight: "bold" },

    // Misc
    pipIconWrapper: {
      width: 18,
      height: 14,
      borderWidth: 1.5,
      borderColor: t.textSecondary,
      borderRadius: 3,
      alignItems: "flex-end",
      justifyContent: "flex-end",
      padding: 1,
    },
    pipIconDot: {
      width: 7,
      height: 5,
      backgroundColor: t.textSecondary,
      borderRadius: 1,
    },

    // Reconnecting overlay
    reconnectingOverlay: {
      ...(StyleSheet.absoluteFill as object),
      backgroundColor: "rgba(0, 0, 0, 0.5)",
      justifyContent: "center",
      alignItems: "center",
      zIndex: 999,
    },
    reconnectingBox: {
      backgroundColor: t.bgElevated,
      paddingHorizontal: 24,
      paddingVertical: 16,
      borderRadius: 16,
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      borderWidth: 1,
      borderColor: t.border,
      shadowColor: "#000",
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.25,
      shadowRadius: 12,
      elevation: 8,
    },
    reconnectingText: {
      color: t.textPrimary,
      fontSize: 14,
      fontWeight: "600",
      fontFamily: "Inter",
    },
    // Screen share toolbar button (active state)
    toolBtnScreenActive: {
      width: 42,
      height: 42,
      borderRadius: 21,
      backgroundColor: "#ef4444",
      justifyContent: "center",
      alignItems: "center",
      shadowColor: "#ef4444",
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.3,
      shadowRadius: 4,
      elevation: 3,
      ...Platform.select({ web: { outlineStyle: "none" as any } }),
    },
    // Screen share active banner
    screenShareBanner: {
      position: "absolute",
      left: 16,
      right: 16,
      zIndex: 25,
      backgroundColor: "rgba(30, 64, 175, 0.85)",
      borderRadius: 14,
      paddingVertical: 10,
      paddingHorizontal: 14,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      shadowColor: "#1e40af",
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.3,
      shadowRadius: 8,
      elevation: 6,
    },
    screenShareBannerContent: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
    },
    screenShareBannerText: {
      color: "#ffffff",
      fontSize: 13,
      fontWeight: "600",
      fontFamily: "Inter",
    },
    screenShareStopBtn: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      backgroundColor: "#ef4444",
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: 10,
    },
    screenShareStopText: {
      color: "#ffffff",
      fontSize: 12,
      fontWeight: "700",
      fontFamily: "Inter",
    },
    // Survival Mode Banner
    survivalBanner: {
      position: "absolute",
      left: 16,
      right: 16,
      zIndex: 30,
      backgroundColor: "rgba(120, 53, 15, 0.92)",
      borderRadius: 12,
      paddingVertical: 8,
      paddingHorizontal: 12,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      borderWidth: 1,
      borderColor: "rgba(245, 158, 11, 0.45)",
    },
    survivalBannerInfo: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      flex: 1,
      marginRight: 8,
    },
    survivalBannerText: {
      color: "#fef3c7",
      fontSize: 12,
      fontWeight: "600",
      flex: 1,
    },
    survivalExitBtn: {
      backgroundColor: "#f59e0b",
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 8,
    },
    survivalExitBtnText: {
      color: "#111827",
      fontSize: 11,
      fontWeight: "700",
    },
    // AI Catch-Up Summary Card
    catchUpCard: {
      position: "absolute",
      left: 16,
      right: 16,
      zIndex: 35,
      backgroundColor: t.bgElevated,
      borderRadius: 16,
      padding: 14,
      borderWidth: 1,
      borderColor: t.primary,
      shadowColor: "#000",
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.3,
      shadowRadius: 10,
      elevation: 8,
    },
    catchUpHeader: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      marginBottom: 8,
    },
    catchUpTitle: {
      color: t.textPrimary,
      fontSize: 13,
      fontWeight: "700",
    },
    catchUpClose: {
      color: t.textMuted,
      fontSize: 16,
      paddingHorizontal: 4,
    },
    catchUpBullet: {
      color: t.textSecondary,
      fontSize: 12,
      lineHeight: 18,
      marginBottom: 4,
    },
    mentionPill: {
      backgroundColor: "rgba(239, 68, 68, 0.2)",
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: 6,
    },
    mentionPillText: {
      color: "#f87171",
      fontSize: 10,
      fontWeight: "700",
    },
    // Dialog Modals (Ask to Unmute, Sleep Rejoin, Idle Timeout)
    dialogBackdrop: {
      flex: 1,
      backgroundColor: "rgba(0, 0, 0, 0.55)",
      justifyContent: "center",
      alignItems: "center",
      paddingHorizontal: 24,
    },
    dialogCard: {
      width: "100%",
      maxWidth: 360,
      backgroundColor: t.bgElevated,
      borderRadius: 20,
      padding: 20,
      borderWidth: 1,
      borderColor: t.border,
    },
    dialogTitle: {
      color: t.textPrimary,
      fontSize: 17,
      fontWeight: "700",
      marginBottom: 8,
    },
    dialogBody: {
      color: t.textSecondary,
      fontSize: 14,
      lineHeight: 20,
      marginBottom: 18,
    },
    dialogActions: {
      flexDirection: "row",
      justifyContent: "flex-end",
      gap: 10,
    },
    dialogSecondaryBtn: {
      paddingHorizontal: 14,
      paddingVertical: 10,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: t.border,
    },
    dialogSecondaryText: {
      color: t.textSecondary,
      fontSize: 13,
      fontWeight: "600",
    },
    dialogPrimaryBtn: {
      paddingHorizontal: 16,
      paddingVertical: 10,
      borderRadius: 10,
      backgroundColor: t.primary,
    },
    dialogPrimaryText: {
      color: "#ffffff",
      fontSize: 13,
      fontWeight: "700",
    },
  });
