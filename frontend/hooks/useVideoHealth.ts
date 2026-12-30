import { useEffect, useRef, useState, useCallback } from 'react';

export type VideoHealthStatus = 'healthy' | 'stalled' | 'black' | 'ended' | 'muted' | 'recovering';

interface UseVideoHealthProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  track: MediaStreamTrack | null | undefined;
  isVisible: boolean;
  /** Whether the <video> element is currently mounted for this tile (defaults to true). */
  isActive?: boolean;
  onRecover?: () => void;
}

const MAX_RECOVERIES_PER_WINDOW = 3;
const RECOVERY_WINDOW_MS = 60_000; // 60s sliding window so recovery stays bounded (<=3/60s) without giving up forever
const RECOVERY_COOLDOWN_MS = 10_000; // 10 seconds minimum between recovery attempts
const POLL_INTERVAL_MS = 500; // Fast 500ms polling so stalled/black video falls back to green card within ~1.5s
const STALL_FALLBACK_MS = 1500; // Hide video behind green avatar card after 1.5s without a confirmed frame
const RECOVERY_TRIGGER_TICKS = 4; // 2.0s of stall before triggering recovery (after warm-up)
const BLACK_CHECK_INTERVAL_TICKS = 1; // Check canvas pixels every 500ms while healthy so black frames fall back to green card immediately

export function useVideoHealth({
  videoRef,
  track,
  isVisible,
  isActive = true,
  onRecover,
}: UseVideoHealthProps) {
  const [health, setHealth] = useState<VideoHealthStatus>('healthy');
  const [hasConfirmedFrame, setHasConfirmedFrame] = useState(false);
  // Keep remountKey stable (0) — recovery never destroys/remounts <video>, avoiding black flashes & decoder wipes.
  const [remountKey] = useState(0);

  const lastTimeRef = useRef<number>(0);
  const lastFrameAtRef = useRef<number>(0);
  const lastPresentedFramesRef = useRef<number>(-1);
  const hasConfirmedFrameRef = useRef<boolean>(false);
  const healthRef = useRef<VideoHealthStatus>('healthy');
  const stallCountRef = useRef<number>(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Bounded sliding-window recovery state (<= 3 attempts per 60s, never permanently gives up after 60s)
  const recoveryTimestampsRef = useRef<number[]>([]);
  const lastRecoveryTimeRef = useRef<number>(0);
  const recoveryStartTimeRef = useRef<number>(0);
  const healthyStartTimeRef = useRef<number>(0);
  const trackAttachTimeRef = useRef<number>(Date.now());
  const lastBlackCheckAtRef = useRef<number>(0);

  const updateHealth = useCallback((next: VideoHealthStatus) => {
    healthRef.current = next;
    setHealth((prev) => (prev === next ? prev : next));
  }, []);

  const updateConfirmedFrame = useCallback((confirmed: boolean) => {
    hasConfirmedFrameRef.current = confirmed;
    setHasConfirmedFrame((prev) => (prev === confirmed ? prev : confirmed));
  }, []);

  // Reset per-track confirmation & recovery budget whenever track changes or <video> remounts
  useEffect(() => {
    trackAttachTimeRef.current = Date.now();
    stallCountRef.current = 0;
    lastTimeRef.current = 0;
    lastFrameAtRef.current = 0;
    lastPresentedFramesRef.current = -1;
    lastBlackCheckAtRef.current = 0;
    recoveryTimestampsRef.current = [];
    lastRecoveryTimeRef.current = 0;
    recoveryStartTimeRef.current = 0;
    updateConfirmedFrame(false);
    if (!track) {
      updateHealth('healthy');
    } else if (track.readyState === 'ended') {
      updateHealth('ended');
    } else if (track.muted || !track.enabled) {
      updateHealth('muted');
    } else {
      updateHealth('healthy');
    }
  }, [track?.id, isActive, updateConfirmedFrame, updateHealth]);

  const logDev = (msg: string) => {
    if (process.env.NODE_ENV !== 'production') {
      console.log(`[VideoHealth] ${msg}`);
    }
  };

  const checkBlackFrame = useCallback((video: HTMLVideoElement) => {
    if (video.videoWidth === 0 || video.videoHeight === 0 || video.readyState < 2) {
      return false;
    }
    if (!canvasRef.current) {
      canvasRef.current = document.createElement('canvas');
      canvasRef.current.width = 32;
      canvasRef.current.height = 32;
    }
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return false;

    try {
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let nonBlackPixels = 0;
      let sumLuma = 0;
      const totalPixels = canvas.width * canvas.height;
      for (let i = 0; i < imageData.length; i += 4) {
        // Compute BT.601 luma — aligned with QA black-screen detector (meanLuma < 12 or <5% pixels above luma 18)
        const luma = 0.299 * imageData[i] + 0.587 * imageData[i + 1] + 0.114 * imageData[i + 2];
        sumLuma += luma;
        if (luma > 18) {
          nonBlackPixels += 1;
        }
      }
      const meanLuma = sumLuma / totalPixels;
      const nonBlackRatio = nonBlackPixels / totalPixels;
      return meanLuma < 12 || nonBlackRatio < 0.05;
    } catch {
      return false;
    }
  }, []);

  const triggerRecovery = useCallback((reason: string) => {
    const now = Date.now();
    if (now - lastRecoveryTimeRef.current < RECOVERY_COOLDOWN_MS) {
      logDev(`Skipping recovery for ${reason}: in cooldown`);
      return;
    }

    // Sliding 60s window preserves <=3 recoveries/60s while allowing retries after the window rolls
    const recent = recoveryTimestampsRef.current.filter((ts) => now - ts < RECOVERY_WINDOW_MS);
    recoveryTimestampsRef.current = recent;
    if (recent.length >= MAX_RECOVERIES_PER_WINDOW) {
      logDev(`Skipping recovery for ${reason}: sliding 60s cap reached`);
      return;
    }

    logDev(`Initiating non-destructive recovery due to: ${reason}`);
    recoveryTimestampsRef.current.push(now);
    lastRecoveryTimeRef.current = now;
    recoveryStartTimeRef.current = now;

    // Immediately hide video behind green avatar card while recovering; never destroy <video>
    updateConfirmedFrame(false);
    updateHealth('recovering');
    stallCountRef.current = 0;
    if (onRecover) onRecover();
  }, [onRecover, updateConfirmedFrame, updateHealth]);

  useEffect(() => {
    if (!track || !isActive) {
      updateConfirmedFrame(false);
      if (!track) updateHealth('healthy');
      return;
    }

    const video = videoRef.current;
    if (!video || !isVisible) {
      return;
    }

    let cancelled = false;
    let rvfcId: number | null = null;
    let tickCounter = 0;

    const markConfirmedPainting = (now: number, fromFreshFrame = true) => {
      if (fromFreshFrame) {
        lastFrameAtRef.current = now;
      }
      stallCountRef.current = 0;
      if (!hasConfirmedFrameRef.current || healthRef.current !== 'healthy') {
        if (healthRef.current !== 'healthy') {
          console.log('participant_tile_video_recovered');
        }
        updateConfirmedFrame(true);
        updateHealth('healthy');
        recoveryStartTimeRef.current = 0;
        healthyStartTimeRef.current = now;
      } else if (
        recoveryTimestampsRef.current.length > 0 &&
        now - healthyStartTimeRef.current > RECOVERY_WINDOW_MS
      ) {
        logDev('Video has been healthy for >60s. Resetting recovery window.');
        recoveryTimestampsRef.current = [];
      }
    };

    const verifyFrameNow = (forceBlackCheck = false) => {
      if (cancelled) return;
      const now = Date.now();
      if (track.readyState === 'ended') {
        updateConfirmedFrame(false);
        updateHealth('ended');
        return;
      }
      if (track.muted || !track.enabled) {
        updateConfirmedFrame(false);
        updateHealth('muted');
        return;
      }
      if (video.videoWidth > 0 && video.videoHeight > 0 && video.readyState >= 2) {
        const shouldRunCanvasCheck =
          forceBlackCheck ||
          !hasConfirmedFrameRef.current ||
          now - lastBlackCheckAtRef.current >= 500;
        if (shouldRunCanvasCheck) {
          lastBlackCheckAtRef.current = now;
          if (checkBlackFrame(video)) {
            if (healthRef.current !== 'black') {
              console.log('participant_tile_video_black');
            }
            updateConfirmedFrame(false);
            updateHealth('black');
            return;
          }
        }
        if (typeof video.currentTime === 'number') {
          lastTimeRef.current = video.currentTime;
        }
        markConfirmedPainting(now);
      }
    };

    // 1. Primary path: requestVideoFrameCallback confirms real newly-presented frames immediately
    const anyVideo = video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: (now: number, metadata?: { presentedFrames?: number }) => void) => number;
      cancelVideoFrameCallback?: (id: number) => void;
    };
    const hasRvfc = typeof anyVideo.requestVideoFrameCallback === 'function';
    if (hasRvfc) {
      const onVideoFrame = (_now: number, metadata?: { presentedFrames?: number }) => {
        if (cancelled) return;
        const presented = metadata?.presentedFrames;
        const isFreshFrame =
          typeof presented !== 'number' || presented !== lastPresentedFramesRef.current;
        if (typeof presented === 'number') {
          lastPresentedFramesRef.current = presented;
        }
        if (isFreshFrame) {
          verifyFrameNow(!hasConfirmedFrameRef.current);
        }
        try {
          rvfcId = anyVideo.requestVideoFrameCallback!(onVideoFrame);
        } catch {
          rvfcId = null;
        }
      };
      try {
        rvfcId = anyVideo.requestVideoFrameCallback!(onVideoFrame);
      } catch {
        rvfcId = null;
      }
    }

    const onLoadedOrPlaying = () => {
      verifyFrameNow(true);
    };
    if (typeof video.addEventListener === 'function') {
      video.addEventListener('loadeddata', onLoadedOrPlaying);
      video.addEventListener('playing', onLoadedOrPlaying);
    }

    // 2. 500ms health monitor: enforces 1.5s stall fallback to green card & bounded recovery
    const checkHealth = () => {
      tickCounter++;
      const now = Date.now();
      const isWarmingUp = now - trackAttachTimeRef.current < 3000;

      // Timeout for recovering state (5 seconds)
      if (healthRef.current === 'recovering' && recoveryStartTimeRef.current > 0) {
        if (now - recoveryStartTimeRef.current > 5000) {
          logDev('Recovery timed out, marking as stalled (green avatar remains shown).');
          console.log('participant_tile_video_stalled');
          updateConfirmedFrame(false);
          updateHealth('stalled');
          recoveryStartTimeRef.current = 0;
          return;
        }
      }

      if (track.readyState === 'ended') {
        updateConfirmedFrame(false);
        updateHealth('ended');
        return;
      }
      if (track.muted || !track.enabled) {
        updateConfirmedFrame(false);
        updateHealth('muted');
        return;
      }

      const hasDimensionsAndData =
        video.videoWidth > 0 && video.videoHeight > 0 && video.readyState >= 2;

      if (hasDimensionsAndData) {
        // Periodic black-frame verification while painting (every 1s) or immediately when unconfirmed
        const shouldCheckBlack =
          !hasConfirmedFrameRef.current || tickCounter % BLACK_CHECK_INTERVAL_TICKS === 0;
        if (shouldCheckBlack) {
          lastBlackCheckAtRef.current = now;
          if (checkBlackFrame(video)) {
            if (healthRef.current !== 'black') {
              console.log('participant_tile_video_black');
            }
            updateConfirmedFrame(false);
            updateHealth('black');
            stallCountRef.current++;
            if (!isWarmingUp && stallCountRef.current >= RECOVERY_TRIGGER_TICKS) {
              triggerRecovery('Black video frame detected');
            }
            return;
          } else if (healthRef.current === 'black') {
            markConfirmedPainting(now);
            return;
          }
        }

        const currentTime = Number(video.currentTime || 0);
        const recentRvfcFrame = hasRvfc && lastFrameAtRef.current > 0 && now - lastFrameAtRef.current < STALL_FALLBACK_MS;
        const currentTimeAdvanced =
          currentTime > lastTimeRef.current ||
          (currentTime !== lastTimeRef.current && currentTime > 0);
        const isSafariQuirk = !hasRvfc && currentTime === 0 && !video.paused && !checkBlackFrame(video);

        // When requestVideoFrameCallback is supported (Chrome/Edge/Safari/Firefox), treat rVFC as the
        // authoritative liveness signal — MediaStream video.currentTime keeps advancing with wall clock
        // even after RTP stops, so currentTime must NOT mask a stalled remote video stream.
        const frameProgressing = hasRvfc
          ? (!video.paused && recentRvfcFrame)
          : (!video.paused && currentTimeAdvanced);

        if (frameProgressing) {
          lastTimeRef.current = currentTime;
          // In rVFC mode, NEVER refresh lastFrameAtRef from the 500ms timer — only real rVFC
          // frame callbacks may advance lastFrameAtRef, otherwise recentRvfcFrame self-refreshes forever.
          markConfirmedPainting(now, !hasRvfc);
        } else if (isSafariQuirk) {
          markConfirmedPainting(now);
        } else {
          // Video is paused OR no fresh frame/time progress
          if (currentTime < lastTimeRef.current) {
            lastTimeRef.current = currentTime;
          }
          stallCountRef.current++;
          const elapsedSinceFrame =
            lastFrameAtRef.current > 0
              ? now - lastFrameAtRef.current
              : stallCountRef.current * POLL_INTERVAL_MS;

          // After 1.5s without confirmed frames (including when paused), immediately fall back to green card
          if (elapsedSinceFrame >= STALL_FALLBACK_MS) {
            if (hasConfirmedFrameRef.current) {
              updateConfirmedFrame(false);
            }
            if (!isWarmingUp && healthRef.current !== 'recovering') {
              if (healthRef.current !== 'stalled') {
                console.log('participant_tile_video_stalled');
                updateHealth('stalled');
              }
              if (stallCountRef.current >= RECOVERY_TRIGGER_TICKS) {
                triggerRecovery(video.paused ? 'Video element paused' : 'Playback frames stalled');
              }
            }
          }
        }
      } else {
        // Zero dimensions or readyState < 2: never show black <video>; keep green avatar visible
        if (hasConfirmedFrameRef.current) {
          updateConfirmedFrame(false);
        }
        if (isWarmingUp) {
          return;
        }
        stallCountRef.current++;
        if (stallCountRef.current >= RECOVERY_TRIGGER_TICKS * 2) {
          triggerRecovery(video.readyState < 2 ? 'readyState stuck below 2' : 'Zero dimensions');
        }
      }
    };

    const handleMute = () => {
      updateConfirmedFrame(false);
      updateHealth('muted');
    };
    const handleUnmute = () => {
      trackAttachTimeRef.current = Date.now();
      stallCountRef.current = 0;
      updateHealth('healthy');
      verifyFrameNow(true);
    };
    const handleEnded = () => {
      updateConfirmedFrame(false);
      updateHealth('ended');
    };

    track.addEventListener('mute', handleMute);
    track.addEventListener('unmute', handleUnmute);
    track.addEventListener('ended', handleEnded);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        logDev('Tab became visible, checking video playback without wiping srcObject...');
        if (video.paused && !track.muted && track.readyState === 'live') {
          video.play().catch((e) => logDev(`Play failed on visibility change: ${e}`));
        }
        verifyFrameNow(true);
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // Run one immediate check in case video already had frames ready on attach
    verifyFrameNow(true);

    const checkInterval = setInterval(checkHealth, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearInterval(checkInterval);
      if (rvfcId !== null && typeof anyVideo.cancelVideoFrameCallback === 'function') {
        try {
          anyVideo.cancelVideoFrameCallback(rvfcId);
        } catch {
          // ignore
        }
      }
      if (typeof video.removeEventListener === 'function') {
        video.removeEventListener('loadeddata', onLoadedOrPlaying);
        video.removeEventListener('playing', onLoadedOrPlaying);
      }
      track.removeEventListener('mute', handleMute);
      track.removeEventListener('unmute', handleUnmute);
      track.removeEventListener('ended', handleEnded);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [track, videoRef, isVisible, isActive, checkBlackFrame, triggerRecovery, updateConfirmedFrame, updateHealth]);

  const isVideoVisiblyPainting = hasConfirmedFrame && health === 'healthy';

  return { health, remountKey, hasConfirmedFrame, isVideoVisiblyPainting, triggerRecovery };
}
