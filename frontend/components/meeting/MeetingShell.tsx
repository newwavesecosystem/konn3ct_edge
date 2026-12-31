"use client";

import React from "react";
import { useMeeting } from "@/lib/meeting-context";
import { getVisibleHumanParticipants } from "@/lib/participants";
import { getAppBranding } from "@/lib/branding";
import { useSearchParams, useRouter } from "next/navigation";
import { StageView } from "./StageView";
import { MeetingControls } from "./MeetingControls";
import { ChatPanel } from "./ChatPanel";
import { ParticipantsPanel } from "./ParticipantsPanel";
import { PollsPanel } from "./PollsPanel";
import { DocsPanel } from "./DocsPanel";
import { MeetingInfoPanel } from "./MeetingInfoPanel";
import { SettingsPanel } from "./SettingsPanel";
import { Konn3ctAIPanel } from "./panels/Konn3ctAIPanel";
import StreamingPanel from "./StreamingPanel";
import { ReactionsLayer } from "./ReactionsLayer";
import { LeaveDialog } from "./LeaveDialog";
import { RecordingConsentModal } from "./RecordingConsentModal";
import { MicIssueDialog } from "./MicIssueDialog";
import { CamIssueDialog } from "./CamIssueDialog";
import { AudioHealthBanner } from "./AudioHealthBanner";
import { useAudioHealthDiagnostics } from "@/hooks/useAudioHealthDiagnostics";
import { useSessionDataUsage } from "@/hooks/useSessionDataUsage";
import { CaptionsOverlay } from "./CaptionsOverlay";
import { QAPanel } from "./QAPanel";
import { SecurityPanel } from "./SecurityPanel";
import { QADiagnosticsOverlay } from "./QADiagnosticsOverlay";
import { NetworkDebugOverlay } from "./NetworkDebugOverlay";
import dynamic from "next/dynamic";

const DonationModal = dynamic(() => import("./DonationModal").then(mod => mod.DonationModal), { ssr: false });
const GroupPhotoModal = dynamic(() => import("./GroupPhotoModal").then(mod => mod.GroupPhotoModal), { ssr: false });
import { motion, AnimatePresence } from "framer-motion";
import { X, Circle, RefreshCw, Clock, Video } from "lucide-react";
import { parseMeetingDestination } from "@/lib/parse-meeting-destination";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useWakeLock } from "@/hooks/useWakeLock";

export function MeetingShell() {
  useWakeLock();

  const {
    activePanel,
    setActivePanel,
    isMobilePanelOpen,
    setIsMobilePanelOpen,
    isMuted,
    isCameraOn,
    isScreenSharing,
    isRecording,
    recordingStatus,
    meetingInfo,
    participants,
    totalParticipantCount,
    meetingDuration,
    webrtcStatus,
    showDonationModal,
    setShowDonationModal,
    currentUser,
    logoutUrl,
    micError,
    audioPlaybackError,
    resumeAudioPlayback,
    retryConnection,
    endMeetingForAll,
    leaveMeeting,
    webrtcClientRef,
    degradationStage = 'normal',
    hasUnconfirmedRemoteVideo = false,
  } = useMeeting();

  const formatDuration = (s: number) => {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
    return `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  };

  const searchParams = useSearchParams();
  const router = useRouter();
  const isBot = !!searchParams?.get('botToken');
  const [isRetrying, setIsRetrying] = React.useState(false);
  const [joinAnotherInput, setJoinAnotherInput] = React.useState("");
  const [joinAnotherError, setJoinAnotherError] = React.useState<string | null>(null);
  const [hasBeenAdmitted, setHasBeenAdmitted] = React.useState(webrtcStatus === 'connected');

  const handleJoinAnotherMeeting = (e: React.FormEvent) => {
    e.preventDefault();
    const allowedHosts = [
      typeof window !== "undefined" ? window.location.hostname : "",
      process.env.NEXT_PUBLIC_FRONTEND_DOMAIN || "",
      process.env.NEXT_PUBLIC_FRONTEND_URL || "",
    ].filter(Boolean);

    const parsed = parseMeetingDestination(joinAnotherInput, allowedHosts);
    if (!parsed.ok) {
      setJoinAnotherError(parsed.error);
      return;
    }

    setJoinAnotherError(null);
    try {
      webrtcClientRef?.current?.disconnect?.();
    } catch {
      // Best-effort cleanup; session is already ended
    }
    router.push(parsed.path);
  };
  const firedDurationWarningsRef = React.useRef<Set<number>>(new Set());
  const hasForcedMaxDurationEndRef = React.useRef(false);
  const [durationWarningBanner, setDurationWarningBanner] = React.useState<string | null>(null);
  const [showBrandingModal, setShowBrandingModal] = React.useState(false);
  const [brandingImageFailed, setBrandingImageFailed] = React.useState(false);

  React.useEffect(() => {
    setBrandingImageFailed(false);
  }, [meetingInfo.brandingImage]);

  React.useEffect(() => {
    if (!showBrandingModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowBrandingModal(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showBrandingModal]);

  const maxDurationMinutes = meetingInfo?.meetingMaxDuration ? Number(meetingInfo.meetingMaxDuration) : 0;
  const maxDurationSeconds = maxDurationMinutes > 0 ? maxDurationMinutes * 60 : 0;
  const remainingSeconds = maxDurationSeconds > 0 ? Math.max(0, maxDurationSeconds - meetingDuration) : null;

  React.useEffect(() => {
    if (isBot || webrtcStatus !== 'connected' || maxDurationSeconds <= 0 || meetingDuration <= 0) {
      return;
    }

    const remaining = maxDurationSeconds - meetingDuration;

    if (remaining <= 0) {
      if (!hasForcedMaxDurationEndRef.current) {
        hasForcedMaxDurationEndRef.current = true;
        toast.error("Maximum meeting duration reached. This meeting has ended.");
        const isHostUser = ['host', 'admin', 'co-host'].includes(currentUser?.role || '');
        if (isHostUser && typeof endMeetingForAll === 'function') {
          endMeetingForAll();
        } else if (typeof leaveMeeting === 'function') {
          leaveMeeting();
        }
        const params = new URLSearchParams();
        if (currentUser?.role) params.set("role", currentUser.role);
        if (logoutUrl) params.set("logoutUrl", logoutUrl);
        router.push(`/post-meeting/${meetingInfo.roomSlug}?${params.toString()}`);
      }
      return;
    }

    const milestones = [
      { mins: 30, secs: 1800, label: "30 minutes remaining before this meeting reaches its maximum duration." },
      { mins: 15, secs: 900, label: "15 minutes remaining before this meeting ends automatically." },
      { mins: 5, secs: 300, label: "5 minutes remaining — please wrap up your discussion." },
      { mins: 1, secs: 60, label: "1 minute remaining! The meeting will end automatically in 60 seconds." },
    ];

    for (const m of milestones) {
      if (maxDurationSeconds >= m.secs && remaining <= m.secs && !firedDurationWarningsRef.current.has(m.mins)) {
        firedDurationWarningsRef.current.add(m.mins);
        const lowerReached = milestones.some((other) => other.secs < m.secs && remaining <= other.secs);
        if (!lowerReached) {
          setDurationWarningBanner(m.label);
          if (m.mins === 1) {
            toast.error(m.label, { duration: 10000 });
          } else {
            toast.warning(m.label, { duration: 8000 });
          }
        }
      }
    }
  }, [
    isBot,
    webrtcStatus,
    maxDurationSeconds,
    meetingDuration,
    currentUser?.role,
    endMeetingForAll,
    leaveMeeting,
    logoutUrl,
    meetingInfo.roomSlug,
    router,
  ]);

  React.useEffect(() => {
    if (webrtcStatus === 'connected') {
      setHasBeenAdmitted(true);
    }
  }, [webrtcStatus]);

  React.useEffect(() => {
    if (webrtcStatus === 'ended') {
      const params = new URLSearchParams();
      if (currentUser?.role) params.set("role", currentUser.role);
      if (logoutUrl) params.set("logoutUrl", logoutUrl);
      router.push(`/post-meeting/${meetingInfo.roomSlug}?${params.toString()}`);
    }
  }, [webrtcStatus, router, currentUser?.role, logoutUrl, meetingInfo.roomSlug]);

  React.useEffect(() => {
    const isRecorderBot =
      isBot ||
      currentUser?.role === 'bot' ||
      currentUser?.role === 'recorder' ||
      currentUser?.isBot === true ||
      currentUser?.isRecorder === true;

    if (isRecorderBot && webrtcStatus === 'connected' && meetingInfo.roomSlug) {
      (window as any).__KONN3CT_RECORDER_READY__ = {
        joined: true,
        roomId: meetingInfo.roomSlug,
        participantId: currentUser?.id,
        signalingConnected: true,
        mediaReady: true,
        timestamp: Date.now()
      };
    }
  }, [isBot, webrtcStatus, meetingInfo.roomSlug, currentUser?.id, currentUser?.role, currentUser?.isBot, currentUser?.isRecorder]);

  const panelContent: Record<string, React.ReactNode> = {
    chat: <ChatPanel />,
    participants: <ParticipantsPanel />,
    polls: <PollsPanel />,
    docs: <DocsPanel />,
    info: <MeetingInfoPanel />,
    settings: <SettingsPanel />,
    ai: <Konn3ctAIPanel />,
    streaming: <StreamingPanel />,
    qa: <QAPanel />,
    security: <SecurityPanel />,
  };

  const { appName, iconPath } = getAppBranding();

  const isPreAdmissionConnecting = !hasBeenAdmitted && !isBot && searchParams?.get('bot') !== 'true' && ['disconnected', 'fetching-token', 'connecting', 'reconnecting'].includes(webrtcStatus);
  const isMeetingStageActive =
    webrtcStatus !== 'waiting' &&
    !isPreAdmissionConnecting &&
    !['denied', 'kicked', 'failed', 'invalid-session', 'ended'].includes(webrtcStatus);

  // Hooks MUST be called unconditionally before any early returns (prevents React error #310)
  const audioHealth = useAudioHealthDiagnostics(!isBot && isMeetingStageActive);
  useSessionDataUsage(!isBot && isMeetingStageActive);

  if (webrtcStatus === 'waiting' || isPreAdmissionConnecting) {
    const isWaitingForHost = webrtcStatus === 'waiting';
    return (
      <div className="flex flex-col items-center justify-center h-[100dvh]" style={{ backgroundColor: "var(--mt-bg)", color: "var(--mt-text)" }}>
        <div className="p-8 rounded-2xl max-w-md w-full text-center" style={{ backgroundColor: "var(--mt-bg-elevated)", border: "1px solid var(--mt-border)" }}>
          <img
            src={iconPath}
            alt={appName}
            className="w-16 h-16 rounded-2xl object-contain mx-auto mb-6"
          />
          <h2 className="text-xl font-semibold mb-2">
            {isWaitingForHost ? "Waiting for the host to let you in" : "Connecting to meeting..."}
          </h2>
          <p style={{ color: "var(--mt-text-faint)" }} className="mb-6">
            {isWaitingForHost
              ? "You will join the meeting automatically once the host admits you."
              : "Please wait while we connect you to the room."}
          </p>
          <div className="flex justify-center">
            <div className="flex gap-1">
              <div className="w-2 h-2 rounded-full bg-brand-green animate-bounce" style={{ animationDelay: '0ms' }} />
              <div className="w-2 h-2 rounded-full bg-brand-green animate-bounce" style={{ animationDelay: '150ms' }} />
              <div className="w-2 h-2 rounded-full bg-brand-green animate-bounce" style={{ animationDelay: '300ms' }} />
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (['denied', 'kicked', 'failed', 'invalid-session', 'ended'].includes(webrtcStatus)) {
    const errorDetails = {
      denied: { title: "Entry Denied", desc: "The host has declined your request to join this meeting." },
      kicked: { title: "Removed from Meeting", desc: "You have been removed from this meeting by the host." },
      failed: { title: "Connection Failed", desc: "We couldn't connect you to the meeting. Please try again." },
      'invalid-session': { title: "Invalid Session", desc: "Your join session is invalid or expired. Please start over from the join page." },
      ended: { title: "Meeting Ended", desc: "The host has ended this meeting for everyone." },
    }[webrtcStatus as 'denied' | 'kicked' | 'failed' | 'invalid-session' | 'ended'];

    return (
      <div className="flex flex-col items-center justify-center min-h-[100dvh] overflow-y-auto px-4 py-6" style={{ backgroundColor: "var(--mt-bg)", color: "var(--mt-text)" }}>
        <div className="p-6 sm:p-8 rounded-3xl max-w-md w-full text-center shadow-2xl flex flex-col items-center" style={{ backgroundColor: "var(--mt-dialog-bg)", border: "1px solid var(--mt-border-strong)" }}>
          <div className="w-16 h-16 rounded-full bg-red-500/10 text-red-500 flex items-center justify-center mb-5 ring-8 ring-red-500/5 shrink-0">
            <X className="w-8 h-8" />
          </div>
          <h2 className="text-xl font-bold mb-2" style={{ color: "var(--mt-text)" }}>{errorDetails.title}</h2>
          <p className="text-sm mb-6" style={{ color: "var(--mt-text-muted)" }}>
            {errorDetails.desc}
          </p>
          {webrtcStatus === 'failed' || webrtcStatus === 'invalid-session' ? (
            <div className="w-full space-y-3">
              <button
                disabled={isRetrying}
                onClick={async () => {
                  try {
                    setIsRetrying(true);
                    await retryConnection();
                  } catch (err) {
                    console.error("Retry connection error:", err);
                  } finally {
                    setTimeout(() => setIsRetrying(false), 2000);
                  }
                }}
                className="w-full flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-brand-green hover:bg-brand-green/90 text-white font-medium transition-all duration-200 active:scale-95 shadow-lg shadow-brand-green/20 disabled:opacity-50"
              >
                <RefreshCw className={cn("w-4 h-4", isRetrying && "animate-spin")} />
                {isRetrying ? "Reconnecting..." : "Retry Connection"}
              </button>
              <button
                onClick={() => {
                  const slug = window.location.pathname.split('/').pop();
                  router.push(`/join/${slug}`);
                }}
                className="w-full text-xs text-white/50 hover:text-white transition-colors py-1"
              >
                Go to join lobby instead
              </button>
            </div>
          ) : (
            <div className="w-full space-y-4">
              <form onSubmit={handleJoinAnotherMeeting} className="w-full space-y-2.5 text-left">
                <label
                  htmlFor="meeting-ended-join-another"
                  className="block text-xs font-medium"
                  style={{ color: "var(--mt-text-muted)" }}
                >
                  Enter a meeting link or room code
                </label>
                <input
                  id="meeting-ended-join-another"
                  type="text"
                  value={joinAnotherInput}
                  onChange={(e) => {
                    setJoinAnotherInput(e.target.value);
                    if (joinAnotherError) setJoinAnotherError(null);
                  }}
                  placeholder="Enter meeting link or room code..."
                  className="w-full px-4 py-2.5 rounded-xl text-sm border focus:outline-none focus:ring-2 focus:ring-brand-green/50"
                  style={{
                    backgroundColor: "var(--mt-bg)",
                    borderColor: "var(--mt-border-strong)",
                    color: "var(--mt-text)",
                  }}
                />
                {joinAnotherError && (
                  <p className="text-xs text-red-400" role="alert">
                    {joinAnotherError}
                  </p>
                )}
                <button
                  type="submit"
                  className="w-full flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-brand-green hover:bg-brand-green/90 text-white font-medium transition-all duration-200 active:scale-95 shadow-lg shadow-brand-green/20"
                >
                  <Video className="w-4 h-4 shrink-0" />
                  <span>Join Another Meeting</span>
                </button>
              </form>
              <button
                type="button"
                onClick={() => {
                  if (logoutUrl) {
                    window.location.href = logoutUrl;
                  } else {
                    router.push('/dashboard');
                  }
                }}
                className="w-full px-5 py-2.5 rounded-xl text-sm font-medium border transition-all duration-200 active:scale-95 hover:opacity-90"
                style={{
                  borderColor: "var(--mt-border-strong)",
                  color: "var(--mt-text)",
                }}
              >
                Return to Dashboard
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex flex-col h-[100dvh] overflow-hidden"
      style={{ backgroundColor: "var(--mt-bg)", color: "var(--mt-text)" }}
    >
      {!isBot && (
        <AudioHealthBanner
          diagnosis={audioHealth.diagnosis}
          onResumeAudio={audioHealth.resumeAudio}
        />
      )}
      {audioPlaybackError && !audioHealth.diagnosis.needsResumeAudio && (
        <div className="bg-red-500 text-white text-sm font-medium py-2.5 px-4 flex items-center justify-between shrink-0 z-50">
          <span>Your browser blocked incoming audio.</span>
          <button 
            onClick={resumeAudioPlayback}
            className="bg-white/20 hover:bg-white/30 px-4 py-1.5 rounded-md transition-colors"
          >
            Click to Enable Audio
          </button>
        </div>
      )}
      {micError && (
        <div className="bg-orange-500 text-white text-sm font-medium py-2 px-4 flex items-center justify-between shrink-0 z-50">
          <span><strong>{micError.name}:</strong> {micError.message}</span>
        </div>
      )}
      {/* Top bar — minimal */}
      {!isBot && (
      <div
        className="shrink-0 flex items-center justify-between px-3 sm:px-4 py-2"
        style={{
          backgroundColor: "var(--mt-bg)",
          borderBottom: "1px solid var(--mt-border)",
        }}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2">
            <img
              src={iconPath}
              alt={appName}
              className="w-7 h-7 rounded-lg object-contain shrink-0"
            />
            <span
              className="text-sm font-semibold truncate max-w-[120px] sm:max-w-[200px] lg:max-w-none"
              style={{ color: "var(--mt-text)" }}
            >
              {meetingInfo.roomName}
            </span>
          </div>

          {recordingStatus !== 'idle' && recordingStatus !== 'failed' && (
            <span className={cn(
              "flex items-center gap-1.5 text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0 transition-all duration-300",
              recordingStatus === 'starting' ? "text-amber-400 bg-amber-400/10 border border-amber-400/20" :
              recordingStatus === 'recording' ? "text-red-400 bg-red-400/10 border border-red-400/20" :
              recordingStatus === 'processing' ? "text-blue-400 bg-blue-400/10 border border-blue-400/20" :
              "text-emerald-400 bg-emerald-400/10 border border-emerald-400/20"
            )}>
              <Circle className={cn(
                "w-2 h-2",
                recordingStatus === 'starting' && "fill-amber-400 animate-pulse",
                recordingStatus === 'recording' && "fill-red-400 animate-pulse",
                recordingStatus === 'processing' && "fill-blue-400 animate-spin",
                recordingStatus === 'ready' && "fill-emerald-400"
              )} />
              <span className="hidden sm:inline">
                {recordingStatus === 'starting' ? 'Initializing...' :
                 recordingStatus === 'recording' ? 'Recording' :
                 recordingStatus === 'processing' ? 'Processing...' :
                 recordingStatus === 'ready' ? 'Ready' : ''}
              </span>
              <span className="sm:hidden">
                {recordingStatus === 'starting' ? 'Init...' :
                 recordingStatus === 'recording' ? 'Rec' :
                 recordingStatus === 'processing' ? '...' :
                 recordingStatus === 'ready' ? 'Done' : ''}
              </span>
            </span>
          )}

          {/* WebRTC Connection Status Badge — never show green Connected if audio RTP is dead, signaling is degraded, or expected remote video is still recovering (STD-RTC v1.2 / HF002.5 E07) */}
          {(() => {
            const isVideoRecovering = webrtcStatus === 'connected' && !audioHealth.diagnosis.isAudioRtpDead && degradationStage !== 'disconnected' && hasUnconfirmedRemoteVideo;
            const isDegradedDisconnected = webrtcStatus === 'connected' && degradationStage === 'disconnected';
            const isHealthyConnected =
              webrtcStatus === 'connected' &&
              !audioHealth.diagnosis.isAudioRtpDead &&
              !isDegradedDisconnected &&
              !isVideoRecovering;
            const isAmberWarning =
              (webrtcStatus === 'connected' && (audioHealth.diagnosis.isAudioRtpDead || isDegradedDisconnected || isVideoRecovering)) ||
              webrtcStatus === 'connecting' ||
              webrtcStatus === 'reconnecting';
            const badgeText =
              webrtcStatus === 'connected' && audioHealth.diagnosis.isAudioRtpDead
                ? 'Audio problem'
                : isDegradedDisconnected
                ? 'Reconnecting...'
                : isVideoRecovering
                ? 'Recovering video...'
                : webrtcStatus === 'connected'
                ? 'Connected'
                : webrtcStatus === 'reconnecting'
                ? 'Reconnecting...'
                : webrtcStatus === 'connecting'
                ? 'Connecting...'
                : 'Disconnected';

            return (
              <div
                data-testid="webrtc-connection-badge"
                className={cn(
                  "hidden sm:flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold border shrink-0",
                  isHealthyConnected
                    ? "bg-brand-green/10 text-brand-green border-brand-green/20"
                    : isAmberWarning
                    ? "bg-yellow-400/10 text-yellow-400 border-yellow-400/20"
                    : "bg-red-400/10 text-red-400 border-red-400/20"
                )}
              >
                <div
                  className={cn(
                    "w-1.5 h-1.5 rounded-full",
                    isHealthyConnected
                      ? "bg-brand-green"
                      : isAmberWarning
                      ? "bg-yellow-400 animate-pulse"
                      : "bg-red-400"
                  )}
                />
                {badgeText}
              </div>
            );
          })()}

          {/* Meeting duration timer badge beside Connected status (Desktop & Mobile) */}
          <span
            data-testid="top-bar-meeting-timer"
            className={cn(
              "flex items-center gap-1.5 text-[10px] sm:text-xs font-mono tabular-nums px-2 py-0.5 rounded-full shrink-0",
              remainingSeconds !== null && remainingSeconds <= 60
                ? "bg-red-600 text-white border border-red-700 animate-pulse font-semibold shadow-sm"
                : remainingSeconds !== null && remainingSeconds <= 300
                ? "bg-amber-500 text-slate-950 border border-amber-600 font-semibold shadow-sm"
                : ""
            )}
            style={
              remainingSeconds === null || remainingSeconds > 300
                ? {
                    color: "var(--mt-text-muted)",
                    backgroundColor: "var(--mt-bg-control, rgba(255,255,255,0.06))",
                  }
                : undefined
            }
          >
            <span className={cn(
              "w-1.5 h-1.5 rounded-full sm:hidden",
              remainingSeconds !== null && remainingSeconds <= 60
                ? "bg-white"
                : remainingSeconds !== null && remainingSeconds <= 300
                ? "bg-slate-950"
                : "bg-brand-green animate-pulse"
            )} />
            {formatDuration(meetingDuration)}
            {remainingSeconds !== null && remainingSeconds <= 300 && (
              <span className="text-[10px]">
                ({formatDuration(remainingSeconds)} left)
              </span>
            )}
          </span>

        </div>

        <div className="flex items-center gap-2 shrink-0">
          {meetingInfo.brandingImage && !brandingImageFailed && (
            <button
              type="button"
              onClick={() => setShowBrandingModal(true)}
              title="Click to expand branding image"
              aria-label="Expand branding image"
              className="flex sm:hidden items-center justify-center h-8 max-h-8 max-w-[120px] overflow-hidden shrink-0 cursor-pointer rounded transition-transform duration-150 hover:opacity-90 active:scale-95 focus:outline-none"
              data-testid="meeting-branding-mobile"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={meetingInfo.brandingImage}
                alt="Meeting Branding"
                onError={() => setBrandingImageFailed(true)}
                className="max-h-8 max-w-[120px] w-auto h-full object-contain rounded"
              />
            </button>
          )}
          <span
            className="text-[11px] hidden sm:block"
            style={{ color: "var(--mt-text-faint)" }}
          >
            {meetingInfo.roomType === "webinar" ? "Webinar" : "Meeting"} ·{" "}
            {Math.max(totalParticipantCount || 0, getVisibleHumanParticipants(participants).length)} participants
          </span>
        </div>
      </div>
      )}

      {/* Maximum Duration Warning Banner */}
      {!isBot && durationWarningBanner && (
        <div
          data-testid="max-duration-warning-banner"
          className={cn(
            "px-4 py-2 text-xs sm:text-sm flex items-center justify-between gap-2 font-semibold z-30 border-b shadow-sm",
            remainingSeconds !== null && remainingSeconds <= 60
              ? "bg-red-600 border-red-700 text-white"
              : "bg-amber-400 border-amber-500 text-slate-950"
          )}
        >
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 shrink-0" />
            <span>{durationWarningBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setDurationWarningBanner(null)}
            className="p-1 rounded hover:bg-black/15 transition-colors"
            aria-label="Dismiss duration warning"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Reconnecting Signaling Banner */}
      {webrtcStatus === 'reconnecting' && (
        <div className="bg-amber-500/20 border-b border-amber-500/30 text-amber-300 px-4 py-1.5 text-xs flex items-center justify-center gap-2 font-medium z-30">
          <div className="w-2 h-2 rounded-full bg-amber-400 animate-ping" />
          <span>Reconnecting signaling... Audio & meeting session remain active.</span>
        </div>
      )}

      {/* Main content */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Video stage */}
        <div className="flex-1 flex flex-col min-w-0 relative">
          <StageView />
          <CaptionsOverlay />
        </div>

        {/* Desktop side panel */}
        <AnimatePresence mode="wait">
          {activePanel && (
            <motion.div
              key={activePanel}
              initial={{ width: 0, opacity: 0 }}
              animate={{ width: 340, opacity: 1 }}
              exit={{ width: 0, opacity: 0 }}
              transition={{ duration: 0.25, ease: "easeInOut" }}
              className="hidden md:flex flex-col shrink-0 overflow-hidden"
              style={{
                backgroundColor: "var(--mt-bg-elevated)",
                borderLeft: "1px solid var(--mt-border)",
              }}
            >
              {!isBot && (
              <div className="flex items-center justify-end p-2">
                <button
                  onClick={() => setActivePanel(null)}
                  className="p-1.5 rounded-lg transition-colors"
                  style={{ color: "var(--mt-text-faint)" }}
                  onMouseEnter={(e) => e.currentTarget.style.backgroundColor = "var(--mt-bg-hover)"}
                  onMouseLeave={(e) => e.currentTarget.style.backgroundColor = "transparent"}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              )}
              <div className="flex-1 overflow-hidden">
                {panelContent[activePanel]}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Mobile bottom sheet panel */}
      {!isBot && (
      <AnimatePresence>
        {activePanel && isMobilePanelOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-40 md:hidden"
              style={{ backgroundColor: "var(--mt-overlay)" }}
              onClick={() => {
                setIsMobilePanelOpen(false);
                setActivePanel(null);
              }}
            />
            <motion.div
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={{ type: "spring" as const, damping: 30, stiffness: 300 }}
              className="fixed bottom-0 left-0 right-0 z-50 md:hidden rounded-t-3xl max-h-[75vh] flex flex-col"
              style={{
                backgroundColor: "var(--mt-bg-elevated)",
                borderTop: "1px solid var(--mt-border-strong)",
              }}
            >
              {/* Handle bar */}
              <div className="flex items-center justify-center py-2">
                <div
                  className="w-10 h-1 rounded-full"
                  style={{ backgroundColor: "var(--mt-text-ghost)" }}
                />
              </div>
              {/* Close */}
              <div className="flex items-center justify-end px-4">
                <button
                  onClick={() => {
                    setIsMobilePanelOpen(false);
                    setActivePanel(null);
                  }}
                  className="p-1.5 rounded-lg transition-colors"
                  style={{ color: "var(--mt-text-faint)" }}
                  onMouseEnter={(e) => e.currentTarget.style.backgroundColor = "var(--mt-bg-hover)"}
                  onMouseLeave={(e) => e.currentTarget.style.backgroundColor = "transparent"}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              {/* Panel content */}
              <div className="flex-1 overflow-y-auto min-h-0">
                {panelContent[activePanel]}
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
      )}

      {/* Meeting controls */}
      {!isBot && <MeetingControls />}

      {/* Floating layers */}
      <QADiagnosticsOverlay />
      <NetworkDebugOverlay />
      <ReactionsLayer />
      <LeaveDialog />
      <RecordingConsentModal />
      <MicIssueDialog />
      <CamIssueDialog />
      {showDonationModal && <DonationModal onClose={() => setShowDonationModal(false)} />}
      <GroupPhotoModal />

      {showBrandingModal && meetingInfo.brandingImage && (
        <div
          data-testid="branding-image-modal"
          onClick={() => setShowBrandingModal(false)}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-150"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-[90vw] max-h-[85vh] flex items-center justify-center"
          >
            <button
              type="button"
              data-testid="close-branding-modal"
              onClick={() => setShowBrandingModal(false)}
              aria-label="Close branding image preview"
              className="absolute -top-3 -right-3 z-10 flex items-center justify-center w-8 h-8 rounded-full bg-black/80 text-white border border-white/20 shadow-lg hover:bg-black transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={meetingInfo.brandingImage}
              alt="Meeting Branding Preview"
              className="max-w-[90vw] max-h-[85vh] w-auto h-auto object-contain rounded-xl shadow-2xl"
            />
          </div>
        </div>
      )}
    </div>
  );
}
