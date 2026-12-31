"use client";

/* eslint-disable react-hooks/immutability */
import React, { useState } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  Mic,
  MicOff,
  VideoOff,
  MonitorUp,
  Hand,
  Crown,
  Shield,
  SignalHigh,
  SignalMedium,
  SignalLow,
  Loader2,
  AlertTriangle,
  Maximize,
  MoreVertical,
  BellRing,
  Pin,
  PinOff
} from "lucide-react";
import type { Participant } from "@/lib/types/meeting";
import { useMeeting } from "@/lib/meeting-context";
import { useVideoHealth } from "../../hooks/useVideoHealth";
import { computeVideoFitMode, type VideoFitMode } from "@/lib/video-aspect";

interface ParticipantTileProps {
  participant: Participant;
  isLarge?: boolean;
  /** When true, the tile constrains itself to 16:9 (used in filmstrips). */
  fixedAspect?: boolean;
  /** Compact density for narrow 2-column sidebars (smaller avatar, tighter badges, hover-only menu). */
  compact?: boolean;
  className?: string;
}

const roleIcon: Record<string, React.ReactNode> = {
  host: <Crown className="w-3 h-3 text-yellow-400" />,
  "co-host": <Shield className="w-3 h-3 text-blue-400" />,
};

/**
 * Returns true when a MediaStreamTrack belongs to a rear/back ("environment") camera.
 * Rear cameras must never be horizontally mirrored so printed text and scenes render naturally (KV1-PLS-115).
 */
export function isRearCameraTrack(
  track?: MediaStreamTrack | null,
  fallbackDeviceLabel?: string | null
): boolean {
  if (track) {
    try {
      const facing = track.getSettings?.()?.facingMode;
      if (typeof facing === "string") {
        if (facing.toLowerCase() === "environment") return true;
        if (facing.toLowerCase() === "user") return false;
      }
    } catch {
      // Ignore getSettings errors on synthetic or unsupported tracks
    }
    const label = typeof track.label === "string" ? track.label : "";
    if (/\b(back|rear|environment)\b/i.test(label)) return true;
  }
  if (typeof fallbackDeviceLabel === "string" && fallbackDeviceLabel) {
    return /\b(back|rear|environment)\b/i.test(fallbackDeviceLabel);
  }
  return false;
}

/**
 * A single participant tile.
 *
 * The tile is *fluid* by default — it fills 100% of its parent on both axes.
 * The parent layout decides the shape (tall, wide, square). This is the key
 * difference from the old version, which forced every tile to `aspect-video`
 * regardless of context.
 *
 * Pass `fixedAspect` to opt into a 16:9 box (used in filmstrips / spotlight
 * thumbnails, where a uniform tile shape matters).
 */
export function getEffectiveVideoState(participant: Participant) {
  if (participant.audioOnlyMode) return 'audio-only';
  if (!participant.isCameraOn) return 'camera-off';
  if (participant.networkQuality === 'reconnecting') return 'reconnecting';
  if (
    participant.videoTrack &&
    participant.videoTrack.readyState !== 'ended' &&
    !participant.videoTrack.muted
  ) {
    return 'video-active';
  }
  return 'stalled';
}

export function ParticipantTile({
  participant,
  isLarge = false,
  fixedAspect = false,
  compact = false,
  className,
}: ParticipantTileProps) {
  const {
    roomSettings, currentUser, selectedDevices, devices, webrtcClientRef, isMirrorVideoEnabled, pauseRemoteVideo, resumeRemoteVideo, syncRemoteVideoVisibility,
    isRecorderMode, isOriginalRatioEnabled, stopParticipantScreenShare, pingParticipant, clientParticipantId,
    pinnedParticipants = [], maxPinnedParticipants = 6, pinParticipantForEveryone, unpinParticipantForEveryone,
    participants = [], webrtcStatus, degradationStage = 'normal', reportRemoteVideoPaintState,
  } = useMeeting();
  const isTightTile = compact || fixedAspect;
  const handOrder = React.useMemo(() => {
    if (!participant.isHandRaised) return undefined;
    const raised = participants
      .filter((item) => item.isHandRaised)
      .sort((a, b) => {
        const tA = a.handRaisedAt ?? Number.MAX_SAFE_INTEGER;
        const tB = b.handRaisedAt ?? Number.MAX_SAFE_INTEGER;
        if (tA !== tB) return tA - tB;
        return (a.name || '').localeCompare(b.name || '');
      });
    const idx = raised.findIndex((item) => item.id === participant.id);
    return idx >= 0 ? idx + 1 : undefined;
  }, [participant.isHandRaised, participant.id, participants]);
  const isHostOrCoHost = currentUser.role === 'host' || currentUser.role === 'co-host';
  const isGloballyPinned = pinnedParticipants.some(
    (entry) =>
      (participant.id && entry.participantId === participant.id) ||
      (participant.userId && entry.userId === participant.userId)
  );
  const isPinLimitReached = !isGloballyPinned && pinnedParticipants.length >= maxPinnedParticipants;
  const [showMenu, setShowMenu] = useState(false);

  const containerRef = React.useRef<HTMLDivElement>(null);
  const videoRef = React.useRef<HTMLVideoElement>(null);
  const [isVisible, setIsVisible] = React.useState(true);
  const [playError, setPlayError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (isRecorderMode || (typeof navigator !== 'undefined' && navigator.webdriver)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setIsVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        setIsVisible(entry.isIntersecting);
      },
      { root: null, rootMargin: "200px" } // Preload slightly before it enters view
    );
    if (containerRef.current) observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [isRecorderMode]);

  // Orientation-aware Google Meet framing: track incoming video & tile dimensions
  const [videoDims, setVideoDims] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [tileDims, setTileDims] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [tileFitOverride, setTileFitOverride] = useState<VideoFitMode | null>(null);

  React.useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const syncTileSize = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      setTileDims((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    syncTileSize();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(syncTileSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const syncVideoDimensions = React.useCallback((el: HTMLVideoElement | null) => {
    if (!el) return;
    const w = el.videoWidth || 0;
    const h = el.videoHeight || 0;
    if (w > 0 && h > 0) {
      setVideoDims((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    }
  }, []);

  const effectiveFitMode = computeVideoFitMode({
    videoWidth: videoDims.w,
    videoHeight: videoDims.h,
    tileWidth: tileDims.w,
    tileHeight: tileDims.h,
    forceOriginalRatio: isOriginalRatioEnabled,
    userOverride: tileFitOverride,
  });

  const isSelf =
    participant.id === currentUser.id ||
    (!!participant.userId && !!currentUser.userId && participant.userId === currentUser.userId) ||
    (!!clientParticipantId && (participant.id === clientParticipantId || participant.userId === clientParticipantId));

  const isLocalAudioOnly = Boolean(
    currentUser.audioOnlyMode ||
    degradationStage === 'audio_only' ||
    degradationStage === 'transcript_only'
  );

  const baseVideoState =
    isRecorderMode && participant.videoTrack
      ? 'video-active'
      : getEffectiveVideoState(participant);

  const effectiveVideoState =
    isLocalAudioOnly && !isSelf && (baseVideoState !== 'camera-off' || participant.videoSuspendedReason === 'network')
      ? 'audio-only'
      : baseVideoState;

  const isRemoteConnectionDropped =
    !isSelf && (webrtcStatus === 'reconnecting' || webrtcStatus === 'disconnected');

  const shouldMountVideoElement =
    effectiveVideoState === 'video-active' &&
    participant.networkQuality !== 'reconnecting' &&
    !isRemoteConnectionDropped &&
    (isVisible || isSelf);

  const handleRecover = React.useCallback(() => {
    // Non-destructive recovery: keep <video> mounted & decoder intact; ensure track attached, play(), and request bounded PLI
    if (videoRef.current && participant.videoTrack) {
      if (!isSelf) {
        resumeRemoteVideo(participant.videoTrack.id);
      }
      console.log('participant_tile_video_recovered');
      const existingStream = videoRef.current.srcObject as MediaStream | null;
      const existingTrack = existingStream?.getVideoTracks?.()[0];
      if (existingTrack !== participant.videoTrack) {
        videoRef.current.srcObject = new MediaStream([participant.videoTrack]);
      }
      videoRef.current.play().catch(e => {
        const isAbort = e.name === 'AbortError' || (e.message && e.message.includes('interrupted by a new load request'));
        if (!isAbort) {
          console.warn("Play failed on recover:", e);
          console.log('participant_tile_video_play_rejected');
          setPlayError(e.message || e.name);
        }
      });
    }
  }, [participant.videoTrack, isSelf, resumeRemoteVideo]);

  const { health, remountKey, hasConfirmedFrame, isVideoVisiblyPainting } = useVideoHealth({
    videoRef,
    track: participant.videoTrack,
    isVisible,
    isActive: shouldMountVideoElement,
    onRecover: handleRecover
  });

  const wasHiddenByViewportRef = React.useRef(false);
  React.useEffect(() => {
    wasHiddenByViewportRef.current = false;
  }, [participant.videoTrack?.id]);

  React.useEffect(() => {
    if (!isSelf && participant.videoTrack) {
      const trackId = participant.videoTrack.id;
      if (!isVisible) {
        wasHiddenByViewportRef.current = true;
        if (syncRemoteVideoVisibility) {
          syncRemoteVideoVisibility(trackId, false);
        } else {
          pauseRemoteVideo(trackId);
        }
      } else if (wasHiddenByViewportRef.current) {
        wasHiddenByViewportRef.current = false;
        if (syncRemoteVideoVisibility) {
          syncRemoteVideoVisibility(trackId, true);
        } else {
          resumeRemoteVideo(trackId);
        }
      }
    }
  }, [isVisible, isSelf, participant.videoTrack, pauseRemoteVideo, resumeRemoteVideo, syncRemoteVideoVisibility]);

  React.useEffect(() => {
    if (isSelf || !participant.videoTrack) return;
    const trackId = participant.videoTrack.id;
    return () => {
      if (wasHiddenByViewportRef.current) {
        wasHiddenByViewportRef.current = false;
        if (syncRemoteVideoVisibility) {
          syncRemoteVideoVisibility(trackId, true);
        }
      }
    };
  }, [isSelf, participant.videoTrack, syncRemoteVideoVisibility]);

  const initials = (participant.name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((n) => n[0])
    .join("")
    .slice(0, 2)
    .toUpperCase() || (participant.name ? participant.name.slice(0, 2).toUpperCase() : "?");

  const toggleFullscreen = React.useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    if (!videoRef.current) return;
    
    const elem = videoRef.current as any;
    if (document.fullscreenElement || (document as any).webkitFullscreenElement) {
      if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
      else if ((document as any).webkitExitFullscreen) (document as any).webkitExitFullscreen();
    } else {
      if (elem.requestFullscreen) elem.requestFullscreen().catch(() => {});
      else if (elem.webkitRequestFullscreen) elem.webkitRequestFullscreen();
      else if (elem.webkitEnterFullscreen) elem.webkitEnterFullscreen();
    }
  }, []);

  // Camera video ref
  const lastVideoElRef = React.useRef<HTMLVideoElement | null>(null);
  const setVideoRef = React.useCallback(
    (el: HTMLVideoElement | null) => {
      // Clean up previous event listeners if needed
      if (lastVideoElRef.current) {
        lastVideoElRef.current.onloadedmetadata = null;
        lastVideoElRef.current.oncanplay = null;
      }

      videoRef.current = el;
      if (el) {
        lastVideoElRef.current = el;

        const attemptPlay = () => {
          if (!el) return;
          participant.cameraStats = participant.cameraStats || {};
          participant.cameraStats.lastVideoPlayAttemptAt = new Date().toISOString();
          
          // Force DOM properties to prevent browser autoplay blocking
          // React sometimes fails to apply the 'muted' attribute in time for play()
          el.muted = true;
          el.playsInline = true;
          
          el.play().then(() => {
             console.log('participant_tile_video_play_started');
             setPlayError(null);
             if (participant.cameraStats) {
               participant.cameraStats.lastVideoPlayResult = 'success';
               participant.cameraStats.lastVideoError = undefined;
             }
          }).catch((e) => {
            console.log('participant_tile_video_play_rejected');
            if (participant.cameraStats) {
              participant.cameraStats.lastVideoPlayResult = 'error';
              const isAbort = e.name === 'AbortError' || 
                              (e.message && e.message.includes('interrupted by a new load request'));
              if (!isAbort) {
                console.warn("Video play failed:", e);
                (el as any)._lastError = e.message || e.name;
                participant.cameraStats.lastVideoError = e.message || e.name;
                console.log('participant_tile_video_error');
                setPlayError(e.message || e.name);
              }
            }
          });
        };

        el.onloadedmetadata = attemptPlay;
        el.oncanplay = attemptPlay;

        if (participant.videoTrack) {
          if (el.srcObject) {
            const stream = el.srcObject as MediaStream;
            if (stream.getVideoTracks()[0] === participant.videoTrack) {
              attemptPlay();
              return;
            }
          }
          el.srcObject = new MediaStream([participant.videoTrack]);
          console.log('participant_tile_video_attached');
          attemptPlay();
        } else {
          el.srcObject = null;
        }
      } else {
        if (lastVideoElRef.current) lastVideoElRef.current.srcObject = null;
        lastVideoElRef.current = null;
      }
    },
    [participant.videoTrack]
  );

  // Handle tab/app foreground return without wiping the active decoder pipeline
  React.useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && videoRef.current && participant.videoTrack) {
        const el = videoRef.current;
        const track = participant.videoTrack;
        const existingStream = el.srcObject as MediaStream | null;
        const existingTrack = existingStream?.getVideoTracks?.()[0];
        if (existingTrack !== track) {
          el.srcObject = new MediaStream([track]);
        }
        if (el.paused && !track.muted && track.readyState === 'live') {
          el.play().catch(e => {
            if (e.name !== 'AbortError') console.warn("Visibility video play failed:", e);
          });
        }
        if (!isSelf && track.readyState === 'live' && !track.muted) {
          if (syncRemoteVideoVisibility) {
            syncRemoteVideoVisibility(track.id, true);
          }
          if (el.readyState < 2 || el.videoWidth === 0 || !hasConfirmedFrame || health !== 'healthy') {
            resumeRemoteVideo(track.id);
          }
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pageshow', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pageshow', handleVisibility);
    };
  }, [participant.videoTrack, isSelf, syncRemoteVideoVisibility, resumeRemoteVideo, hasConfirmedFrame, health]);

  // Video is only revealed over the green avatar card once real non-black frames are confirmed painting
  const isCameraEffectivelyOn =
    shouldMountVideoElement && (isRecorderMode || isVideoVisiblyPainting);

  // Report truthful remote video painting state so MeetingShell never shows green "Connected"
  // while an expected remote camera tile is stalled, black, or still recovering.
  React.useEffect(() => {
    if (isSelf || !reportRemoteVideoPaintState) return;
    if (!participant.isCameraOn || participant.audioOnlyMode || isLocalAudioOnly) {
      reportRemoteVideoPaintState(participant.id, 'inactive');
      return;
    }
    if (isCameraEffectivelyOn) {
      reportRemoteVideoPaintState(participant.id, 'painting');
      return;
    }
    if (
      health === 'black' ||
      health === 'stalled' ||
      health === 'recovering' ||
      effectiveVideoState === 'reconnecting'
    ) {
      reportRemoteVideoPaintState(participant.id, health === 'stalled' || health === 'black' ? 'stalled' : 'recovering');
      return;
    }
    // Brief 1.5s startup grace when a peer first toggles camera ON before flagging as recovering
    const timer = setTimeout(() => {
      reportRemoteVideoPaintState(participant.id, 'recovering');
    }, 1500);
    return () => clearTimeout(timer);
  }, [
    isSelf,
    participant.id,
    participant.isCameraOn,
    participant.audioOnlyMode,
    isLocalAudioOnly,
    isCameraEffectivelyOn,
    health,
    effectiveVideoState,
    reportRemoteVideoPaintState,
  ]);

  React.useEffect(() => {
    if (isSelf || !reportRemoteVideoPaintState) return;
    return () => {
      reportRemoteVideoPaintState(participant.id, 'inactive');
    };
  }, [isSelf, participant.id, reportRemoteVideoPaintState]);

  // Determine diagnosis hint
  let diagnosisHint = 'video-healthy';
  if (participant.audioOnlyMode) diagnosisHint = 'audio-only';
  else if (participant.isCameraOn === false) diagnosisHint = 'camera-off';
  else if (!participant.videoTrack && !participant.cameraStats?.consumerExists) diagnosisHint = 'no-consumer';
  else if (!participant.videoTrack && participant.cameraStats?.consumerExists) diagnosisHint = 'consumer-no-track';
  else if (participant.videoTrack && effectiveVideoState !== 'video-active') diagnosisHint = 'state-blocked-video';
  else if (participant.videoTrack && effectiveVideoState === 'video-active' && health === 'recovering') diagnosisHint = 'safari-playback-stalled';
  else if (participant.videoTrack && effectiveVideoState === 'video-active' && health === 'stalled') diagnosisHint = 'recovery-timeout-unconfirmed';

  // Mutate QA stats for diagnostics overlay
  React.useEffect(() => {
    participant.cameraStats = participant.cameraStats || {};
    
    // Check if time progressed
    if (videoRef.current) {
       const currentTime = videoRef.current.currentTime;
       if (currentTime !== (videoRef.current as any)._lastReportedTime) {
          participant.cameraStats.currentTimeProgressing = true;
          (videoRef.current as any)._lastReportedTime = currentTime;
       } else {
          participant.cameraStats.currentTimeProgressing = false;
       }
       if (health === 'healthy') {
          participant.cameraStats.lastHealthyAt = new Date().toISOString();
       }
    }
    
    participant.cameraStats.videoTrackExists = !!participant.videoTrack;
    participant.cameraStats.remoteTrackReadyState = participant.videoTrack?.readyState;
    participant.cameraStats.remoteTrackMuted = participant.videoTrack?.muted;
    participant.cameraStats.remoteTrackEnabled = participant.videoTrack?.enabled;
    participant.cameraStats.tileRenderMode = effectiveVideoState;
    participant.cameraStats.videoDimensions = videoRef.current ? `${videoRef.current.videoWidth}x${videoRef.current.videoHeight}` : '0x0';
    participant.cameraStats.currentTime = videoRef.current?.currentTime || 0;
    participant.cameraStats.readyState = videoRef.current?.readyState || 0;
    participant.cameraStats.videoElementAttached = !!videoRef.current?.srcObject;
    participant.cameraStats.isRecovering = health === 'recovering';
    participant.cameraStats.playbackRecoveryCount = remountKey;
    participant.cameraStats.diagnosisHint = diagnosisHint;
  });

  React.useEffect(() => {
    if (!participant.cameraStats) return;

    if (effectiveVideoState === 'video-active') {
      participant.cameraStats.tileRenderMode = 'video';
    } else if (effectiveVideoState === 'audio-only') {
      participant.cameraStats.tileRenderMode = 'audio-only';
    } else {
      participant.cameraStats.tileRenderMode = 'avatar';
    }
  }, [participant, effectiveVideoState, health]);

  const expectsMedia = isSelf || participant.isCameraOn || !participant.isMuted;
  let mediaConnectionState: string | null = null;
  
  if (expectsMedia && !currentUser.audioOnlyMode) {
    if (participant.networkQuality === 'connecting_to_media_server') {
      mediaConnectionState = "Connecting to Video";
    } else if (participant.networkQuality === 'reconnecting') {
      mediaConnectionState = "Reconnecting to Video";
    } else if (participant.isConnecting) {
      mediaConnectionState = "Connecting...";
    } else if (health === 'black') {
      mediaConnectionState = isSelf 
        ? "Your camera hardware failed." 
        : null; // Remote viewers just see avatar
    } else if (health === 'stalled' || (!isSelf && effectiveVideoState === 'stalled')) {
      mediaConnectionState = null; // Remote viewers see avatar, local user gets toast
    } else if (health === 'recovering') {
      mediaConnectionState = null; // Remote viewers see avatar
    }
  }

  // Toast notifications for the local user
  React.useEffect(() => {
    if (!isSelf) return;

    if (health === 'black') {
      toast.error("Your camera stopped responding. Do you have another meeting/app using your camera?", { id: 'cam-hardware-fail' });
    } else if (health === 'stalled') {
      toast.error("Your video feed seems stuck. Give it a moment to catch up!", { id: 'cam-stalled' });
    } else if (participant.networkQuality === 'reconnecting') {
      toast.error("Your camera connection dropped. We're trying to reconnect it behind the scenes!", { id: 'cam-network-drop' });
    }
  }, [health, participant.networkQuality, isSelf]);

  React.useEffect(() => {
    if (!participant.cameraStats) return;

    if (health === 'healthy') {
      participant.cameraStats.diagnosisHint = 'video-healthy';
    } else if (health === 'stalled') {
      participant.cameraStats.diagnosisHint = 'safari-playback-stalled';
    } else if (health === 'recovering') {
      participant.cameraStats.diagnosisHint = 'recovering-playback';
    }
  }, [health, participant.cameraStats]);

  return (
    <div
      ref={containerRef}
      data-participant-id={participant.id}
      data-participant-name={participant.name || 'Guest'}
      data-is-local={isSelf ? "true" : "false"}
      data-tile-mode={isCameraEffectivelyOn ? "video" : "avatar"}
      className={cn(
        "relative w-full h-full rounded-2xl overflow-hidden group",
        "transition-shadow duration-300",
        fixedAspect && "aspect-video",
        className,
      )}
      style={{
        backgroundColor: "var(--mt-bg-tile)",
      }}
    >
      {/* ── Speaking ring (inset, never clipped by overflow-hidden parents) ── */}
      {participant.isSpeaking && !participant.isMuted && (
        <div className="absolute inset-0 z-20 pointer-events-none rounded-2xl border-[3px] border-brand-green shadow-[inset_0_0_12px_rgba(34,197,94,0.4)]" />
      )}

      {/* ── Green avatar card (always rendered underneath so a black/unconfirmed <video> is never shown) ── */}
      <div
        data-testid="participant-avatar-fallback"
        aria-hidden={isCameraEffectivelyOn}
        className="absolute inset-0 z-0 flex items-center justify-center"
        style={{
          background:
            "linear-gradient(135deg, var(--mt-bg-tile-alt), var(--mt-bg-tile), var(--mt-bg-tile-alt2))",
        }}
      >
        <div className="relative flex flex-col items-center gap-2">
          <div
            className={cn(
              "rounded-full flex items-center justify-center font-bold shadow-lg",
              isLarge ? "w-32 h-32 text-5xl" : compact ? "w-10 h-10 text-sm" : "w-28 h-28 text-3xl",
            )}
            style={{
              backgroundColor: "var(--mt-avatar-bg, var(--mt-bg-tile-alt))",
              color: "var(--mt-avatar-text, var(--mt-text))",
              border: compact ? "2px solid rgba(255,255,255,0.18)" : "3px solid rgba(255,255,255,0.18)",
            }}
          >
            {initials}
          </div>
          {participant.isSpeaking && !participant.isMuted && (
            <div className="absolute inset-0 rounded-full border-4 border-brand-green/30 animate-pulse-fast scale-110 pointer-events-none" />
          )}
        </div>
        {effectiveVideoState === 'audio-only' && (
          <div className="absolute bottom-6 flex flex-col items-center gap-1">
            <span className="text-white/80 text-xs flex items-center gap-1 bg-black/60 backdrop-blur-sm px-3 py-1 rounded-full shadow-lg">
              <SignalLow className="w-3 h-3 text-red-400" /> Audio Only
            </span>
            {participant.videoSuspendedReason === 'network' && (
              <span className="text-yellow-300 text-[10px] font-medium px-2 py-0.5 rounded-full bg-black/40">
                Poor Network
              </span>
            )}
          </div>
        )}
        {effectiveVideoState !== 'audio-only' && shouldMountVideoElement && !isCameraEffectivelyOn && (health === 'stalled' || health === 'recovering' || health === 'black') && (
          <div className="absolute bottom-6 flex flex-col items-center gap-1">
            <span
              data-testid="video-reconnecting-pill"
              className="text-white/85 text-[11px] flex items-center gap-1.5 bg-black/55 backdrop-blur-sm px-2.5 py-1 rounded-full shadow-md"
            >
              <Loader2 className="w-3 h-3 animate-spin text-brand-green" />
              Reconnecting video...
            </span>
          </div>
        )}
      </div>

      {/* ── Video layer: mounted when active so WebRTC decodes continuously (HF003.1 deadlock guard), faded in ONLY once frames paint ── */}
      {shouldMountVideoElement && (
        <div
          className={cn(
            "absolute inset-0 z-[1] flex items-center justify-center transition-opacity duration-200",
            isCameraEffectivelyOn && "opacity-100",
            !isCameraEffectivelyOn && "opacity-0 pointer-events-none"
          )}
          style={
            isCameraEffectivelyOn
              ? (isLarge || effectiveFitMode === "contain"
                  ? { backgroundColor: "#14171a" }
                  : {
                      background:
                        "linear-gradient(135deg, var(--mt-bg-tile-camera), var(--mt-bg-tile), var(--mt-bg-tile-alt2))",
                    })
              : undefined
          }
        >
          <video
            key={`main-video-${remountKey}`}
            data-participant-id={participant.id}
            data-participant-name={participant.name || 'Guest'}
            data-is-local={isSelf ? "true" : "false"}
            data-video-painting={isCameraEffectivelyOn ? "true" : "false"}
            ref={setVideoRef}
            autoPlay
            playsInline
            muted
            onLoadedMetadata={(e) => syncVideoDimensions(e.currentTarget)}
            onResize={(e) => syncVideoDimensions(e.currentTarget)}
            className={cn(
              "w-full h-full",
              effectiveFitMode === "contain" ? "object-contain" : "object-cover"
            )}
            style={{
              transform: (() => {
                if (!isSelf || !isMirrorVideoEnabled) return "none";
                const rawCameraTrack = webrtcClientRef?.current?.getRawCameraTrack?.() ?? null;
                const selectedVideoLabel =
                  devices?.videoInputs?.find((d) => d.deviceId === selectedDevices?.videoInput)?.label ?? null;
                const isRear =
                  isRearCameraTrack(rawCameraTrack) ||
                  isRearCameraTrack(participant.videoTrack, selectedVideoLabel);
                return isRear ? "none" : "scaleX(-1)";
              })(),
            }}
          />
        </div>
      )}

      {/* ── Hand raised (with chronological queue number) ── */}
      {participant.isHandRaised && (
        <div className={cn("absolute z-20", isTightTile ? "top-1.5 right-1.5" : "top-3 right-3")}>
          <div
            data-testid={`tile-hand-raised-${participant.id}`}
            title={handOrder !== undefined ? `Raised hand ${handOrder}` : "Hand raised"}
            className={cn(
              "bg-amber-500 text-white rounded-full flex items-center gap-1 font-bold shadow-lg ring-1 ring-black/15",
              isTightTile ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-1 text-xs"
            )}
          >
            <Hand className={isTightTile ? "w-3 h-3" : "w-3.5 h-3.5"} />
            {handOrder !== undefined && <span>{handOrder}</span>}
          </div>
        </div>
      )}

      {/* ── Top-Left Overlays (single horizontal row so badges never cover the bottom name pill) ── */}
      <div
        data-testid={`tile-top-left-overlays-${participant.id}`}
        className={cn(
          "absolute z-20 flex flex-row items-center pointer-events-none max-w-[calc(100%-4.25rem)]",
          isTightTile ? "top-1.5 left-1.5 gap-1" : "top-3 left-3 gap-1.5"
        )}
      >
        {((['host', 'admin', 'co-host'].includes(currentUser.role) && participant.id !== currentUser.id) || (isHostOrCoHost && !!(pinParticipantForEveryone || unpinParticipantForEveryone))) && (
          <div className="pointer-events-auto relative shrink-0">
            <button
              className={cn(
                "bg-black/55 hover:bg-black/75 rounded-full text-white backdrop-blur-sm transition-all shadow-sm",
                isTightTile ? "p-1" : "p-1.5",
                compact && !showMenu && "opacity-0 group-hover:opacity-100 focus:opacity-100"
              )}
              onClick={(e) => { e.stopPropagation(); setShowMenu(!showMenu); }}
              title="More options"
            >
              <MoreVertical className={isTightTile ? "w-3 h-3" : "w-4 h-4"} />
            </button>

            {showMenu && (
              <>
                <div className="fixed inset-0 z-40" onClick={(e) => { e.stopPropagation(); setShowMenu(false); }} />
                <div className="absolute left-0 top-full mt-1 w-48 bg-[var(--mt-bg-elevated)] border border-[var(--mt-border)] rounded-md shadow-lg z-50 py-1 flex flex-col text-sm">
                  {isHostOrCoHost && (pinParticipantForEveryone || unpinParticipantForEveryone) && (
                    isGloballyPinned ? (
                      <button
                        type="button"
                        className="w-full text-left px-3 py-1.5 text-[var(--mt-text)] hover:bg-[var(--mt-bg-hover)] flex items-center gap-2"
                        onClick={(e) => {
                          e.stopPropagation();
                          unpinParticipantForEveryone?.(participant.userId, participant.id);
                          setShowMenu(false);
                        }}
                      >
                        <PinOff className="w-4 h-4 text-red-600" />
                        Unpin for Everyone
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isPinLimitReached}
                        className={cn(
                          "w-full text-left px-3 py-1.5 flex items-center gap-2",
                          isPinLimitReached
                            ? "text-[var(--mt-text-faint)] opacity-50 cursor-not-allowed"
                            : "text-[var(--mt-text)] hover:bg-[var(--mt-bg-hover)]"
                        )}
                        onClick={(e) => {
                          e.stopPropagation();
                          pinParticipantForEveryone?.(participant.userId, participant.id);
                          setShowMenu(false);
                        }}
                      >
                        <Pin className="w-4 h-4 text-brand-green" />
                        {isPinLimitReached ? `Pin (Max ${maxPinnedParticipants})` : "Pin for Everyone"}
                      </button>
                    )
                  )}
                  {participant.isScreenSharing && ['host', 'admin', 'co-host'].includes(currentUser.role) && participant.id !== currentUser.id && (
                    <button
                      type="button"
                      className="w-full text-left px-3 py-1.5 text-red-600 hover:bg-red-500/10 flex items-center gap-2 font-medium"
                      onClick={(e) => {
                        e.stopPropagation();
                        stopParticipantScreenShare(participant.userId);
                        setShowMenu(false);
                      }}
                    >
                      <MonitorUp className="w-4 h-4 text-red-600" />
                      Stop Share
                    </button>
                  )}
                  {isCameraEffectivelyOn && (
                    <button
                      type="button"
                      className="w-full text-left px-3 py-1.5 text-[var(--mt-text)] hover:bg-[var(--mt-bg-hover)] flex items-center gap-2"
                      onClick={(e) => {
                        e.stopPropagation();
                        setTileFitOverride(effectiveFitMode === "contain" ? "cover" : "contain");
                        setShowMenu(false);
                      }}
                    >
                      <Maximize className="w-4 h-4 text-[var(--mt-text-muted)]" />
                      {effectiveFitMode === "contain" ? "Crop to fill tile" : "Show full video"}
                    </button>
                  )}
                  {participant.id !== currentUser.id && (
                    <button
                      type="button"
                      className="w-full text-left px-3 py-1.5 text-[var(--mt-text)] hover:bg-[var(--mt-bg-hover)] flex items-center gap-2"
                      onClick={(e) => { e.stopPropagation(); pingParticipant(participant.userId); setShowMenu(false); }}
                    >
                      <BellRing className="w-4 h-4 text-[var(--mt-text-muted)]" />
                      Ping participant
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        )}
        {isGloballyPinned && (
          <div
            data-testid={`tile-pinned-badge-${participant.id}`}
            title="Pinned for everyone"
            className={cn(
              "bg-brand-green/95 backdrop-blur-sm rounded-full flex items-center gap-1 text-white font-medium shadow-md shrink-0",
              compact ? "p-1" : isTightTile ? "px-1.5 py-0.5 text-[10px]" : "px-2.5 py-1 text-xs"
            )}
          >
            <Pin className={isTightTile ? "w-2.5 h-2.5" : "w-3 h-3"} />
            {!compact && <span>Pinned</span>}
          </div>
        )}
        {participant.isScreenSharing && (
          <div
            title="Sharing screen"
            className={cn(
              "bg-blue-600/95 backdrop-blur-sm rounded-full flex items-center gap-1 text-white font-medium shadow-md shrink-0",
              compact ? "p-1" : isTightTile ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-1 text-xs"
            )}
          >
            <MonitorUp className={isTightTile ? "w-2.5 h-2.5" : "w-3 h-3"} />
            {!compact && <span>Sharing</span>}
          </div>
        )}
        {isCameraEffectivelyOn && (
          <button
            onClick={toggleFullscreen}
            title="Full Screen"
            className={cn(
              "pointer-events-auto bg-black/55 hover:bg-black/75 transition-all backdrop-blur-md rounded-full text-white/90 shadow-md shrink-0",
              isTightTile ? "p-1 opacity-0 group-hover:opacity-100 focus:opacity-100" : "p-1.5"
            )}
          >
            <Maximize className={isTightTile ? "w-3 h-3" : "w-3.5 h-3.5"} />
          </button>
        )}
      </div>

      {/* ── Audio Connection Status (Top-right) ── */}
      {(!participant.isHandRaised) && (() => {
        // Fallback to legacy isMuted if audioConnectionStatus is missing
        const status = participant.audioConnectionStatus || (participant.isMuted ? 'muted' : 'connected');
        
        if (status === 'connected' && !participant.isMuted) return null; // Normal active mic is not shown here

        let icon = null;
        let tooltip = '';
        let wrapperClass = cn("bg-black/55 backdrop-blur-md rounded-full shadow-md", compact ? "p-1" : "p-1.5");
        const iconSize = compact ? "w-3 h-3" : "w-3.5 h-3.5";

        if (status === 'muted' || (status === 'connected' && participant.isMuted)) {
          icon = <MicOff className={cn(iconSize, "text-red-500")} />;
          tooltip = 'Muted';
        } else if (status === 'failed') {
          icon = <AlertTriangle className={cn(iconSize, "text-red-500")} />;
          tooltip = isSelf ? 'Audio connection failed' : 'Audio unavailable';
          wrapperClass = cn("bg-red-950/80 backdrop-blur-md rounded-full shadow-md border border-red-500/50", compact ? "p-1" : "p-1.5");
        } else if (status === 'connecting' || status === 'reconnecting') {
          icon = <Mic className={cn(iconSize, "text-amber-400 animate-pulse")} />;
          tooltip = status === 'connecting' ? 'Connecting audio...' : 'Reconnecting audio...';
        }

        if (!icon) return null;

        return (
          <div className={cn("absolute z-10", compact ? "top-1.5 right-1.5" : "top-3 right-3")} title={tooltip}>
            <div className={wrapperClass}>
              {icon}
            </div>
            {isSelf && status === 'failed' && (
              <div className="absolute top-8 right-0 bg-red-950/90 text-white text-[10px] px-2 py-1 rounded-md whitespace-nowrap border border-red-900/50">
                Check device / retry
              </div>
            )}
          </div>
        );
      })()}

      {/* ── Name pill (bottom-left, no full-width gradient strip) ── */}
      <div className={cn("absolute z-10 flex items-end justify-between pointer-events-none", compact ? "bottom-1.5 left-1.5 right-1.5 gap-1" : "bottom-3 left-3 right-3 gap-2")}>
        <div
          className={cn("flex items-center min-w-0 max-w-full backdrop-blur-md", compact ? "gap-1 px-1.5 py-0.5 rounded-md" : "gap-1.5 px-2.5 py-1 rounded-lg")}
          style={{ backgroundColor: "rgba(0,0,0,0.45)" }}
        >
          {roleIcon[participant.role] && (
            <span className="shrink-0">{roleIcon[participant.role]}</span>
          )}
          <span className={cn("text-white font-medium truncate", compact ? "text-[10px]" : "text-xs")}>
            {participant.name || 'Guest'}
          </span>
          {isSelf && (
            <span className={cn("text-white/60 shrink-0", compact ? "text-[9px]" : "text-[10px]")}>(You)</span>
          )}
        </div>
        {/* Network quality + camera off indicators */}
        <div className="flex items-center gap-1 shrink-0">
          {(!participant.isCameraOn || effectiveVideoState === 'audio-only') && (
            <VideoOff className={cn("text-red-400 drop-shadow-md", compact ? "w-3 h-3" : "w-3.5 h-3.5")} />
          )}
          {isCameraEffectivelyOn && !isSelf && health === 'stalled' && (
            <span
              data-testid="frozen-video-badge"
              className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-600/90 text-white text-[10px] font-semibold shadow-md"
              title="Last video frame frozen due to packet loss or weak connection"
            >
              Video frozen
            </span>
          )}
          {(participant.networkQuality === 'reconnecting' || participant.degradationMode === 'reconnecting' || participant.degradationMode === 'disconnected') && (
            <span className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-600/90 text-white text-[10px] font-semibold shadow-md animate-pulse" title="Participant connection dropped — reconnecting">
              <Loader2 className="w-3 h-3 animate-spin" />
              Reconnecting...
            </span>
          )}
          {participant.degradationMode === 'transcript_only' && participant.networkQuality !== 'reconnecting' && (
            <span className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-600/90 text-white text-[10px] font-semibold shadow-md" title="Poor link — participant is reading live transcripts (audio paused)">
              <SignalLow className="w-3 h-3" />
              Transcript Mode
            </span>
          )}
          {roomSettings?.networkDetectionEnabled && participant.networkQuality === 'unstable_network' && (
            <span title="Moderate signal"><SignalMedium className="w-3.5 h-3.5 text-yellow-400/80 drop-shadow-md" /></span>
          )}
          {roomSettings?.networkDetectionEnabled && participant.networkQuality === 'poor_network' && participant.degradationMode !== 'transcript_only' && (
            <span title="Low signal"><SignalLow className="w-3.5 h-3.5 text-amber-400/90 drop-shadow-md" /></span>
          )}
          {roomSettings?.networkDetectionEnabled && participant.networkQuality === 'device_performance_issue' && (
            <span title="Device Performance Issue"><AlertTriangle className="w-3.5 h-3.5 text-purple-400 drop-shadow-md" /></span>
          )}
          {roomSettings?.networkDetectionEnabled && participant.networkQuality === 'screen_share_performance_issue' && (
            <span title="Screen Share Lag"><MonitorUp className="w-3.5 h-3.5 text-orange-400 drop-shadow-md" /></span>
          )}
          {roomSettings?.networkDetectionEnabled && participant.networkQuality === 'good' && (
            <span title="Good Connection"><SignalHigh className="w-3.5 h-3.5 text-brand-green drop-shadow-md" /></span>
          )}
        </div>
      </div>

      {/* ── Media Connection State Overlay ── */}
      {mediaConnectionState && (
        <div className="absolute inset-0 z-[5] flex items-center justify-center bg-black/70 text-white font-medium text-sm text-center px-4">
          <div className="flex flex-col items-center gap-2">
            {health === 'black' ? (
               <AlertTriangle className="w-5 h-5 text-red-400" />
            ) : health === 'stalled' ? (
               <AlertTriangle className="w-5 h-5 text-yellow-400" />
            ) : (
               <Loader2 className="w-5 h-5 animate-spin text-brand-green" />
            )}
            <span>{mediaConnectionState}</span>
          </div>
        </div>
      )}
      {/* ── Playback Error Overlay ── */}
      {playError && participant.videoTrack && (
        <div className="absolute top-2 inset-x-2 flex flex-col items-center gap-1 z-40">
          <span className="text-white text-[10px] text-center bg-red-600/90 px-2 py-1 rounded shadow-lg border border-red-400">
            Playback Failed: {playError}
          </span>
          <button 
            onClick={(e) => {
              e.stopPropagation();
              setPlayError(null);
              if (videoRef.current) videoRef.current.play().catch(console.error);
            }}
            className="text-[10px] bg-white/20 hover:bg-white/30 px-2 py-0.5 rounded text-white cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

    </div>
  );
}