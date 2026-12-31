"use client";

import React, { useState, useMemo, useRef, useCallback, useEffect } from "react";
import { useMeeting } from "@/lib/meeting-context";
import { ParticipantTile } from "./ParticipantTile";
import { cn } from "@/lib/utils";
import type { Participant } from "@/lib/types/meeting";
import { reconcileMeetingMediaState } from "@/lib/meeting-media-state";
import { computeDynamicGrid, type GridSolution } from "@/lib/grid-layout";
import {
  MonitorOff,
  MonitorUp,
  Maximize2,
  Minimize2,
  MousePointerClick,
  ChevronLeft,
  ChevronRight,
  Users,
  RefreshCw,
  AlertTriangle,
  RotateCw,
  ZoomIn,
  ZoomOut,
  ArrowLeftRight,
  Pin,
  PinOff
} from "lucide-react";
import { useVideoHealth } from "@/hooks/useVideoHealth";

import YouTube from "react-youtube";
import { useVirtualizer } from "@tanstack/react-virtual";

function getRoleSortRank(role?: string): number {
  const normalized = (role || "").toLowerCase();
  if (normalized === "host" || normalized === "admin") return 0;
  if (normalized === "co-host") return 1;
  return 2;
}

/**
 * Stable deterministic participant ordering for all stage views:
 *   1. Pinned Participants (in host pin order, up to maxPinnedParticipants)
 *   2. Host
 *   3. Co-Host
 *   4. Attendees (alphabetical, then id)
 * Never sorts by camera state (isCameraOn) so toggling camera never rearranges tiles.
 */
export function sortStageParticipants(
  participants: Participant[],
  pinnedParticipants: Array<{ userId?: string; participantId?: string }> = [],
  maxPinnedParticipants = 6
): Participant[] {
  const visible = participants.filter((p) => p.role !== "bot" && p.role !== "recorder");

  const pinRankById = new Map<string, number>();
  let rank = 0;
  for (const entry of pinnedParticipants) {
    if (rank >= maxPinnedParticipants) break;
    const match = visible.find(
      (p) =>
        !pinRankById.has(p.id) &&
        ((entry.participantId && p.id === entry.participantId) ||
          (entry.userId && p.userId === entry.userId))
    );
    if (match) {
      pinRankById.set(match.id, rank++);
    }
  }

  return [...visible].sort((a, b) => {
    const pinA = pinRankById.has(a.id) ? pinRankById.get(a.id)! : Number.MAX_SAFE_INTEGER;
    const pinB = pinRankById.has(b.id) ? pinRankById.get(b.id)! : Number.MAX_SAFE_INTEGER;
    if (pinA !== pinB) return pinA - pinB;

    const roleA = getRoleSortRank(a.role);
    const roleB = getRoleSortRank(b.role);
    if (roleA !== roleB) return roleA - roleB;

    const nameCmp = (a.name || "").localeCompare(b.name || "", undefined, { sensitivity: "base" });
    if (nameCmp !== 0) return nameCmp;

    return (a.id || "").localeCompare(b.id || "");
  });
}

export function StageView() {
  const {
    participants, layoutMode, isScreenSharing, toggleScreenShare, currentUser, eCinemaLink, webrtcClientRef, clientParticipantId,
    pinnedParticipants = [], maxPinnedParticipants = 6, clearAllPinnedParticipants
  } = useMeeting();

  const screenSharers = participants.filter((p) => p.isScreenSharing);
  const [activeScreenSharerId, setActiveScreenSharerId] = useState<string | null>(null);

  useEffect(() => {
    if (activeScreenSharerId && !screenSharers.find((p) => p.id === activeScreenSharerId)) {
      setActiveScreenSharerId(null);
    }
  }, [screenSharers, activeScreenSharerId]);

  const screenSharer = screenSharers.find(p => p.id === activeScreenSharerId) || screenSharers[0];
  const isSomeoneSharing = !!screenSharer;

  // Deterministic role ordering: Pinned -> Host -> Co-Host -> Attendees (never rearranges on camera toggle)
  const gridSorted = useMemo(
    () => sortStageParticipants(participants, pinnedParticipants, maxPinnedParticipants),
    [participants, pinnedParticipants, maxPinnedParticipants]
  );

  // Speaker view sorting: active speaker first, then deterministic Pinned -> Host -> Co-Host -> Attendees
  const speakerSorted = useMemo(() => {
    return [...gridSorted].sort((a, b) => {
      if (a.isSpeaking !== b.isSpeaking) return a.isSpeaking ? -1 : 1;
      return 0;
    });
  }, [gridSorted]);

  // Resolve globally pinned participants (preserving exact host pin order, capped at 6)
  const { globalPinnedList, unpinnedGridList } = useMemo(() => {
    const pinned: Participant[] = [];
    const pinnedIds = new Set<string>();
    for (const entry of pinnedParticipants) {
      const match = gridSorted.find(
        (p) =>
          !pinnedIds.has(p.id) &&
          ((entry.participantId && p.id === entry.participantId) ||
            (entry.userId && p.userId === entry.userId))
      );
      if (match) {
        pinned.push(match);
        pinnedIds.add(match.id);
      }
      if (pinned.length >= maxPinnedParticipants) break;
    }
    const unpinned = gridSorted.filter((p) => !pinnedIds.has(p.id));
    return { globalPinnedList: pinned, unpinnedGridList: unpinned };
  }, [gridSorted, pinnedParticipants, maxPinnedParticipants]);

  const participantsWithPinnedFirst = gridSorted;

  const canManagePins = currentUser.role === "host" || currentUser.role === "co-host";

  const activeSpeakerForStage = speakerSorted[0] || gridSorted[0];
  let stageContent: React.ReactNode;
  if (eCinemaLink) {
    stageContent = <ECinemaLayout eCinemaLink={eCinemaLink} participants={participantsWithPinnedFirst} />;
  } else if (isSomeoneSharing) {
    stageContent = (
      <ScreenShareLayout
        participants={participantsWithPinnedFirst}
        screenSharer={screenSharer}
        screenSharers={screenSharers}
        activeScreenSharerId={activeScreenSharerId || screenSharer?.id}
        setActiveScreenSharerId={setActiveScreenSharerId}
        isCurrentUserSharing={isScreenSharing}
        onStopSharing={toggleScreenShare}
        currentUserId={currentUser.id}
        clientParticipantId={clientParticipantId}
      />
    );
  } else if (globalPinnedList.length > 0) {
    stageContent = (
      <GlobalPinnedLayout
        pinned={globalPinnedList}
        others={unpinnedGridList}
        canManage={canManagePins}
        maxPins={maxPinnedParticipants}
        onClearAll={clearAllPinnedParticipants}
      />
    );
  } else if (layoutMode === "grid") {
    stageContent = <GridLayout participants={gridSorted} />;
  } else if (layoutMode === "spotlight") {
    stageContent = <SpotlightLayout participants={gridSorted} />;
  } else {
    stageContent = <SpeakerLayout activeSpeaker={activeSpeakerForStage} others={gridSorted} />;
  }

  return (
    <div className="relative flex-1 flex flex-col min-h-0 overflow-hidden">
      <ResilienceStageOverlay />
      {stageContent}
    </div>
  );
  /*
    return <ECinemaLayout eCinemaLink={eCinemaLink} participants={gridSorted} />;
  }

  if (isSomeoneSharing) {
    return (
      <ScreenShareLayout
        participants={gridSorted}
        screenSharer={screenSharer}
        screenSharers={screenSharers}
        activeScreenSharerId={activeScreenSharerId || screenSharer?.id}
        setActiveScreenSharerId={setActiveScreenSharerId}
        isCurrentUserSharing={isScreenSharing}
        onStopSharing={toggleScreenShare}
        currentUserId={currentUser.id}
        clientParticipantId={clientParticipantId}
      />
    );
  }

  const activeSpeaker = speakerSorted[0] || gridSorted[0];
  const others = gridSorted; // Keep all participants in the strip to prevent swapping/rearranging

  if (layoutMode === "grid") {
    return <GridLayout participants={gridSorted} />;
  }

  if (layoutMode === "spotlight") {
    return <SpotlightLayout participants={gridSorted} />;
  }

  */ } function __unusedStage() { const activeSpeaker: any = null, others: any = [];
  return <SpeakerLayout activeSpeaker={activeSpeaker} others={others} />;
}

function ResilienceStageOverlay() {
  const {
    currentUser,
    clientParticipantId,
    degradationStage,
    degradationReason,
    hasUnconfirmedRemoteVideo,
    enterTranscriptOnlyMode,
    exitTranscriptOnlyMode,
    exitAudioOnlyMode,
    catchUpSummary,
    dismissCatchUpSummary,
    captions,
    participants,
    sendMessage,
  } = useMeeting();
  const [quickReply, setQuickReply] = useState("");
  const [catchUpExpanded, setCatchUpExpanded] = useState(false);
  const [weakBannerDismissed, setWeakBannerDismissed] = useState(false);

  const localVideoSuspendedByNetwork = currentUser?.videoSuspendedReason === "network";
  const screenShareActive = participants.some((p) => Boolean(p.isScreenSharing || p.screenTrack));
  const hasRemoteCameraParticipants = participants.some((p) => {
    const isSelfTile =
      p.id === currentUser?.id ||
      (!!p.userId && !!currentUser?.userId && p.userId === currentUser.userId) ||
      (!!clientParticipantId && (p.id === clientParticipantId || p.userId === clientParticipantId));
    if (isSelfTile || p.audioOnlyMode) return false;
    return Boolean(p.isCameraOn) || p.videoSuspendedReason === "network";
  });

  React.useEffect(() => {
    if (degradationStage === "normal" && !localVideoSuspendedByNetwork) {
      setWeakBannerDismissed(false);
    }
  }, [degradationStage, localVideoSuspendedByNetwork]);

  const reconciledMediaState = reconcileMeetingMediaState({
    degradationStage,
    manualAudioOnlyMode: Boolean(currentUser?.audioOnlyMode),
    localCameraOn: Boolean(currentUser?.isCameraOn),
    localCameraHasTrack: Boolean(currentUser?.videoTrack),
    localVideoSuspendedByNetwork,
    hasRemoteCameraParticipants,
    hasUnconfirmedRemoteVideo: Boolean(hasUnconfirmedRemoteVideo),
    screenShareActive,
    bannerDismissed: weakBannerDismissed,
  });

  const activeSpeakers = participants.filter((p) => p.isSpeaking && !p.isMuted);

  const handleSendQuickReply = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickReply.trim()) return;
    sendMessage(quickReply.trim());
    setQuickReply("");
  };

  return (
    <>
      {/* Stage 4: Compact Floating AI Catch-Up Chip (expands on click — never blocks the video stage) */}
      {catchUpSummary && (
        <div
          data-testid="ai-catchup-banner"
          className="fixed top-14 left-1/2 -translate-x-1/2 z-40 w-[calc(100vw-24px)] max-w-md rounded-2xl border border-brand-green/40 bg-zinc-900/95 backdrop-blur-md px-3.5 py-2 text-white shadow-2xl"
        >
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setCatchUpExpanded((v) => !v)}
              className="flex items-center gap-2 min-w-0 text-left flex-1"
            >
              <span className="px-2 py-0.5 rounded-full bg-brand-green/20 text-brand-green text-[10px] font-bold uppercase tracking-wide shrink-0">
                AI Catch-Up
              </span>
              <span className="text-xs font-medium text-zinc-100 truncate">
                {catchUpSummary.mentionedYou
                  ? `You were mentioned (${catchUpSummary.awayDurationSec}s)`
                  : `Missed ${catchUpSummary.awayDurationSec}s • Tap to view`}
              </span>
            </button>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setCatchUpExpanded((v) => !v)}
                className="px-2 py-0.5 rounded-lg text-[11px] font-semibold bg-brand-green/20 hover:bg-brand-green/30 text-brand-green transition-colors"
              >
                {catchUpExpanded ? "Hide" : "View"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setCatchUpExpanded(false);
                  dismissCatchUpSummary();
                }}
                aria-label="Dismiss AI Catch-Up"
                className="px-1.5 py-0.5 rounded-lg text-xs font-medium bg-white/10 hover:bg-white/20 text-white transition-colors"
              >
                ✕
              </button>
            </div>
          </div>

          {catchUpExpanded && (
            <div className="mt-2 pt-2 border-t border-white/10 max-h-48 overflow-y-auto">
              <ul className="space-y-1 text-xs text-zinc-200 list-disc list-inside">
                {catchUpSummary.bullets.map((b, idx) => (
                  <li key={idx}>{b}</li>
                ))}
              </ul>
              {catchUpSummary.mentionedYou && catchUpSummary.mentionSnippets.length > 0 && (
                <div className="mt-2 p-2 rounded-lg bg-amber-500/10 border border-amber-500/25 text-xs text-amber-200">
                  <span className="font-semibold">Direct mention: </span>
                  {catchUpSummary.mentionSnippets[0]}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Stage 1: Compact Dismissible Capability-Loss Notice derived from Reconciled MeetingMediaState (E03 / E07 / E09) */}
      {reconciledMediaState.shouldShowNotice && reconciledMediaState.noticeText && (
        <div
          data-testid="weak-connection-banner"
          data-incoming-video={reconciledMediaState.incomingVideo}
          data-outgoing-video={reconciledMediaState.outgoingVideo}
          data-screen-share-active={reconciledMediaState.screenShareActive ? "true" : "false"}
          role="status"
          aria-live="polite"
          className={cn(
            "fixed left-1/2 -translate-x-1/2 z-40 w-[calc(100vw-24px)] max-w-md flex items-center justify-between gap-2 flex-wrap rounded-2xl border border-white/15 bg-zinc-900/92 backdrop-blur-md px-3.5 py-2 text-xs text-zinc-100 shadow-lg",
            catchUpSummary ? "top-28" : "top-14"
          )}
        >
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />
            <span className="font-medium leading-snug break-words">
              {reconciledMediaState.noticeText}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={exitAudioOnlyMode}
              className="px-2.5 py-0.5 rounded-full bg-brand-green hover:bg-brand-green/90 text-white text-[11px] font-semibold transition-colors"
            >
              Restore Video
            </button>
            <button
              type="button"
              onClick={enterTranscriptOnlyMode}
              className="px-2 py-0.5 rounded-full bg-white/10 hover:bg-white/20 text-zinc-200 text-[11px] font-medium transition-colors"
            >
              Captions
            </button>
            <button
              type="button"
              onClick={() => setWeakBannerDismissed(true)}
              aria-label="Dismiss audio-only notice"
              title="Dismiss"
              className="px-1.5 py-0.5 rounded-full bg-white/10 hover:bg-white/20 text-zinc-200 text-[11px] transition-colors"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Stage 2: Dignified Transcript-Only Survival Mode ("Text Radio") */}
      {degradationStage === "transcript_only" && (
        <div className="mx-3 mt-2 z-30 rounded-2xl border border-amber-500/40 bg-zinc-950/95 backdrop-blur-xl p-4 text-white shadow-2xl flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-amber-400 animate-ping" />
              <span className="text-xs font-bold uppercase tracking-wider text-amber-400">
                Live Captions Mode
              </span>
            </div>
            <button
              onClick={exitTranscriptOnlyMode}
              className="px-3 py-1 rounded-lg bg-brand-green hover:bg-brand-green/90 text-white text-xs font-semibold transition-colors"
            >
              Restore Audio &amp; Video Now
            </button>
          </div>

          <p className="text-xs text-zinc-400">
            Your internet is currently too weak for audio, so we&apos;ve switched to live captions. Follow along below and reply in chat — we&apos;ll restore audio automatically once your signal improves.
          </p>

          {activeSpeakers.length > 0 && (
            <div className="flex items-center gap-2 text-xs text-brand-green font-medium">
              <span>🎙️ Currently speaking:</span>
              <span>{activeSpeakers.map((s) => s.name).join(", ")}</span>
            </div>
          )}

          <div className="max-h-36 overflow-y-auto rounded-xl bg-black/60 border border-white/10 p-3 space-y-1.5">
            {captions.length === 0 ? (
              <p className="text-xs text-zinc-500 italic">
                Listening for live speech transcripts...
              </p>
            ) : (
              captions.map((c, i) => (
                <div key={`${c.timestamp}-${i}`} className="text-xs leading-relaxed">
                  <span className="font-semibold text-brand-green">{c.name}: </span>
                  <span className="text-zinc-100">{c.text}</span>
                </div>
              ))
            )}
          </div>

          <form onSubmit={handleSendQuickReply} className="flex items-center gap-2">
            <input
              type="text"
              value={quickReply}
              onChange={(e) => setQuickReply(e.target.value)}
              placeholder="Type a message to the room while in Transcript Mode..."
              className="flex-1 bg-white/5 border border-white/15 rounded-lg px-3 py-1.5 text-xs text-white outline-none focus:border-brand-green"
            />
            <button
              type="submit"
              className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold text-white transition-colors"
            >
              Send to Room
            </button>
          </form>
        </div>
      )}
    </>
  );
}

// ═══════════════════════════════════════════════════════════
// ── Tile shell — static (no join/leave/rearrange animations) ─
// ═══════════════════════════════════════════════════════════

function MotionTile({
  participant,
  isLarge,
  fixedAspect,
}: {
  participant: Participant;
  isLarge?: boolean;
  fixedAspect?: boolean;
  disableLayoutAnimation?: boolean;
}) {
  return (
    <div className="w-full h-full min-h-0 min-w-0 rounded-2xl overflow-hidden shadow-lg hover:shadow-2xl transition-shadow duration-300">
      <ParticipantTile
        participant={participant}
        isLarge={isLarge}
        fixedAspect={fixedAspect}
      />
    </div>
  );
}

// ═══════════════════════════════════════════════════════════
// ── ADAPTIVE GRID — scrollable tiles with fixed min size ──
// ═══════════════════════════════════════════════════════════
//
// Strategy:
//   - For ≤6 participants, use bespoke "feature" layouts (hero, 2-col, 3-col,
//     3+2, etc.) that fill the viewport without scrolling.
//   - For 7+ participants, tiles maintain a comfortable minimum size and the
//     grid scrolls vertically with a themed scrollbar — just like the
//     reference image. No pagination, no shrinking tiles to unreadable sizes.
//   - Column count is computed from container width ÷ ideal tile width.

const TILE_GAP = 10;
const TILE_PADDING_X = 16;
const TILE_PADDING_Y = 16;
const IDEAL_TILE_WIDTH = 220;
const IDEAL_TILE_HEIGHT = 160;



function computeBestGrid(
  count: number,
  containerW: number,
  containerH: number,
): GridSolution {
  const availW = Math.max(0, containerW - TILE_PADDING_X * 2);
  const availH = Math.max(0, containerH - TILE_PADDING_Y * 2);

  let best: GridSolution = { cols: 1, rows: count, tileW: 0, tileH: 0 };
  let bestScore = -Infinity;

  const maxCols = Math.min(count, 6);

  for (let cols = 1; cols <= maxCols; cols++) {
    const rows = Math.ceil(count / cols);
    const tileW = (availW - TILE_GAP * (cols - 1)) / cols;
    const tileH = (availH - TILE_GAP * (rows - 1)) / rows;

    if (tileW < 80 || tileH < 60) continue;

    const area = tileW * tileH;
    const aspect = tileW / tileH;
    const targetAspect = 16 / 9;
    const aspectPenalty = Math.abs(Math.log(aspect / targetAspect));
    const score = area - aspectPenalty * 8000;

    if (score > bestScore) {
      bestScore = score;
      best = { cols, rows, tileW, tileH };
    }
  }

  return best;
}

/**
 * Compute optimal columns for the scrollable grid.
 * Tiles stay at a comfortable width; grid scrolls vertically.
 * On narrow mobile screens, drops to 1 column for readability.
 */
function computeScrollableGrid(containerW: number) {
  const availW = Math.max(0, containerW - TILE_PADDING_X * 2 - 12); // 12 = scrollbar space
  const minCols = containerW < 400 ? 1 : 2; // single column on very narrow phones
  const cols = Math.max(minCols, Math.min(6, Math.floor((availW + TILE_GAP) / (IDEAL_TILE_WIDTH + TILE_GAP))));
  const tileW = (availW - TILE_GAP * (cols - 1)) / cols;
  // Shorter tiles on mobile for better scrollability
  const tileH = containerW < 500 ? 130 : IDEAL_TILE_HEIGHT;
  return { cols, tileW, tileH };
}

import { detectDeviceCapability } from "@/lib/device-capability";

const MIN_TILE_WIDTH = 160;
const MIN_TILE_HEIGHT = 110;
const MAX_TILES_PER_PAGE = 25;

function GridLayout({ participants }: { participants: Participant[] }) {
  const { gridOverflowMode } = useMeeting();
  const deviceMaxTiles = useMemo(
    () => Math.min(MAX_TILES_PER_PAGE, detectDeviceCapability().maxDecodedVideoTiles),
    []
  );
  const count = participants.length;
  const containerRef = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(0);
  const [containerSize, setContainerSize] = useState({ w: 960, h: 540 });

  // Hoist hooks for scroll mode to avoid conditional hook call errors
  const { cols, tileH } = computeScrollableGrid(containerSize.w);
  const rowCount = Math.ceil(count / cols);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => tileH + TILE_GAP,
    overscan: 2,
  });

  // Measure container
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const obs = new ResizeObserver((entries) => {
      const { width, height } = entries[0].contentRect;
      if (width > 0 && height > 0) setContainerSize({ w: width, h: height });
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  // Only reset page when gridOverflowMode changes; do NOT reset to page 0 when count changes (currentPage already clamps to totalPages - 1)
  useEffect(() => {
    setPage(0);
  }, [gridOverflowMode]);

  // Can everything fit without scrolling/paging? (bounded by deviceMaxTiles on low-end hardware)
  const fitsInViewport = useMemo(() => {
    if (count > deviceMaxTiles) return false;
    if (count <= 6) return true;
    const solution = computeBestGrid(count, containerSize.w, containerSize.h);
    return solution.tileW >= IDEAL_TILE_WIDTH * 0.75 && solution.tileH >= IDEAL_TILE_HEIGHT * 0.75;
  }, [count, containerSize, deviceMaxTiles]);

  // ── Bespoke layout for small counts ──
  if (fitsInViewport) {
    return (
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden" ref={containerRef}>
        <div className="flex-1 min-h-0 relative">
          <GridInner
            participants={participants}
            containerW={containerSize.w}
            containerH={containerSize.h}
          />
        </div>
      </div>
    );
  }

  // ═══════════════════════════════════════════════════════
  // ── PAGINATE mode ──────────────────────────────────────
  // ═══════════════════════════════════════════════════════
  if (gridOverflowMode === "paginate") {
    const perPage = (() => {
      const fullSolution = computeBestGrid(count, containerSize.w, containerSize.h);
      if (
        fullSolution.tileW >= MIN_TILE_WIDTH &&
        fullSolution.tileH >= MIN_TILE_HEIGHT &&
        count <= deviceMaxTiles
      ) {
        return count;
      }
      for (let pp = deviceMaxTiles; pp >= 4; pp--) {
        const s = computeBestGrid(pp, containerSize.w, containerSize.h);
        if (s.tileW >= MIN_TILE_WIDTH && s.tileH >= MIN_TILE_HEIGHT) return pp;
      }
      return Math.min(count, deviceMaxTiles);
    })();

    const totalPages = Math.max(1, Math.ceil(count / perPage));
    const currentPage = Math.min(page, totalPages - 1);
    const visibleParticipants = participants.slice(
      currentPage * perPage,
      currentPage * perPage + perPage,
    );

    return (
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden" ref={containerRef}>
        <div className="flex-1 min-h-0 relative">
          <GridInner
            participants={visibleParticipants}
            containerW={containerSize.w}
            containerH={containerSize.h - (totalPages > 1 ? 48 : 0)}
          />
        </div>

        {/* Pagination controls */}
        {totalPages > 1 && (
          <div className="shrink-0 flex items-center justify-center gap-3 py-2 px-4">
            <button
              onClick={() => setPage(Math.max(0, currentPage - 1))}
              disabled={currentPage === 0}
              className="p-1.5 rounded-lg transition-colors disabled:opacity-30 hover:bg-[var(--mt-bg-hover)]"
              style={{ color: "var(--mt-text-muted)", backgroundColor: "var(--mt-bg-control)" }}
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <div className="flex items-center gap-1.5">
              {Array.from({ length: totalPages }, (_, i) => (
                <button
                  key={i}
                  onClick={() => setPage(i)}
                  className={cn(
                    "rounded-full transition-all duration-200",
                    i === currentPage ? "w-6 h-2 bg-brand-green" : "w-2 h-2",
                  )}
                  style={i !== currentPage ? { backgroundColor: "var(--mt-text-ghost)" } : undefined}
                />
              ))}
            </div>

            <button
              onClick={() => setPage(Math.min(totalPages - 1, currentPage + 1))}
              disabled={currentPage === totalPages - 1}
              className="p-1.5 rounded-lg transition-colors disabled:opacity-30 hover:bg-[var(--mt-bg-hover)]"
              style={{ color: "var(--mt-text-muted)", backgroundColor: "var(--mt-bg-control)" }}
            >
              <ChevronRight className="w-4 h-4" />
            </button>

            <span className="text-[11px] ml-2" style={{ color: "var(--mt-text-faint)" }}>
              {currentPage * perPage + 1}–{Math.min((currentPage + 1) * perPage, count)} of {count}
            </span>
          </div>
        )}
      </div>
    );
  }

  // ═══════════════════════════════════════════════════════
  // ── SCROLL mode (default) ─────────────────────────────
  // ═══════════════════════════════════════════════════════
  // (Hooks hoisted to top to avoid conditional call errors)

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden" ref={containerRef}>
      <div
        ref={scrollContainerRef}
        className="flex-1 min-h-0 overflow-y-auto"
        style={{
          scrollbarWidth: "thin",
          scrollbarColor: "var(--mt-scrollbar-thumb, rgba(0,0,0,0.15)) transparent",
          paddingRight: 4,
        }}
      >
        <div
          style={{
            height: `${virtualizer.getTotalSize() + TILE_PADDING_Y * 2}px`,
            width: "100%",
            position: "relative",
          }}
        >
          {virtualizer.getVirtualItems().map((virtualRow) => {
            const rowStartIndex = virtualRow.index * cols;
            const rowParticipants = participants.slice(rowStartIndex, rowStartIndex + cols);
            
            return (
              <div
                key={virtualRow.key}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  height: `${tileH}px`,
                  transform: `translateY(${virtualRow.start + TILE_PADDING_Y}px)`,
                  padding: `0 ${TILE_PADDING_X}px`,
                  display: "grid",
                  gridTemplateColumns: `repeat(${cols}, 1fr)`,
                  gap: `${TILE_GAP}px`,
                }}
              >
                {rowParticipants.map((p) => (
                  <MotionTile key={p.id} participant={p} disableLayoutAnimation={count > 25} />
                ))}
              </div>
            );
          })}
        </div>

        {/* Bottom breathing room */}
        <div className="h-2 shrink-0" />
      </div>

      {/* Participant count badge */}
      {count > 12 && (
        <div
          className="shrink-0 flex items-center justify-center gap-2 py-1.5 px-4"
          style={{ color: "var(--mt-text-faint)" }}
        >
          <Users className="w-3.5 h-3.5" />
          <span className="text-[11px] font-medium">{count} participants</span>
        </div>
      )}
    </div>
  );
}

/** Picks the right inner layout for small participant counts (≤ ~12). */
function GridInner({
  participants,
  containerW,
  containerH,
}: {
  participants: Participant[];
  containerW: number;
  containerH: number;
}) {
  const { currentUser } = useMeeting();
  const count = participants.length;
  const paddingX = TILE_PADDING_X;
  const paddingY = TILE_PADDING_Y;
  const gap = TILE_GAP;

  // Hooks always run.
  const solution = useMemo(
    () => computeDynamicGrid(count, containerW, containerH, paddingX, paddingY, gap),
    [count, containerW, containerH, paddingX, paddingY, gap],
  );

  if (count === 0) {
    return (
      <div className="absolute inset-0 flex items-center justify-center" />
    );
  }

  // ── 1 participant: hero ─────────────────────────────────
  if (count === 1) {


    return (
      <div className="absolute inset-0 p-3 sm:p-4 flex items-center justify-center">
        <div className="w-full aspect-video max-h-full flex justify-center">
          <MotionTile participant={participants[0]} isLarge />
        </div>
      </div>
    );
  }

  // ── 2 participants: side-by-side on wide, stacked on narrow ──
  if (count === 2) {
    const isPortrait = containerW < containerH * 1.1;
    return (
      <div className="absolute inset-0 flex items-center justify-center p-3 sm:p-4">
        <div
          className={cn(
            "w-full flex gap-2.5 sm:gap-3",
            isPortrait ? "flex-col h-full items-center" : "flex-row items-center",
          )}
        >
          {participants.map((p) => (
            <div key={p.id} className="flex-1 min-w-0 min-h-0 w-full flex justify-center">
              <div className="w-full max-h-full aspect-video">
                <MotionTile participant={p} isLarge />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // ── General case: use computed best grid (4, 6, 7+) ──────
  const { cols, tileW, tileH } = solution;

  return (
    <div className="absolute inset-0 flex items-center justify-center" style={{ padding: paddingY }}>
      <div
        className="grid"
        style={{
          gridTemplateColumns: `repeat(${cols}, ${tileW}px)`,
          gridAutoRows: `${tileH}px`,
          gap: `${gap}px`,
        }}
      >
        {participants.map((p) => (
          <MotionTile key={p.id} participant={p} disableLayoutAnimation />
        ))}
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════
// ── SPEAKER LAYOUT — dominant speaker + scrollable strip ─
// ═══════════════════════════════════════════════════════════

function SpeakerLayout({
  activeSpeaker,
  others,
}: {
  activeSpeaker: Participant;
  others: Participant[];
}) {
  const stripRef = useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const updateScrollState = useCallback(() => {
    const el = stripRef.current;
    if (!el) return;
    setCanScrollLeft(el.scrollLeft > 4);
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, []);

  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    updateScrollState();
    el.addEventListener("scroll", updateScrollState, { passive: true });
    const obs = new ResizeObserver(updateScrollState);
    obs.observe(el);
    return () => {
      el.removeEventListener("scroll", updateScrollState);
      obs.disconnect();
    };
  }, [updateScrollState, others.length]);

  const scroll = (dir: "left" | "right") => {
    const el = stripRef.current;
    if (!el) return;
    el.scrollBy({ left: dir === "left" ? -300 : 300, behavior: "smooth" });
  };

  return (
    <div className="flex-1 flex flex-col gap-2 p-2 sm:p-3 overflow-hidden">
      {/* Main speaker */}
      <div className="flex-1 min-h-0 relative">
        <div
          key={activeSpeaker.id}
          className="absolute inset-0 w-full h-full"
        >
          <ParticipantTile participant={activeSpeaker} isLarge />
        </div>
      </div>

      {/* Filmstrip — clean avatar cards */}
      {others.length > 0 && (
        <div className="shrink-0 relative group">
          {canScrollLeft && (
            <button
              onClick={() => scroll("left")}
              className="absolute left-0 top-1/2 -translate-y-1/2 z-10 w-7 h-7 rounded-full flex items-center justify-center shadow-lg transition-opacity opacity-0 group-hover:opacity-100"
              style={{
                backgroundColor: "var(--mt-bg-elevated)",
                color: "var(--mt-text)",
                border: "1px solid var(--mt-border)",
              }}
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
          )}

          <div ref={stripRef} className="flex gap-2.5 overflow-x-auto no-scrollbar py-1.5 px-1 scroll-smooth">
            {others.map((p) => (
              <div
                key={p.id}
                className="shrink-0 w-40 h-24 rounded-xl overflow-hidden shadow-sm"
              >
                <ParticipantTile participant={p} fixedAspect />
              </div>
            ))}
          </div>

          {canScrollRight && (
            <button
              onClick={() => scroll("right")}
              className="absolute right-0 top-1/2 -translate-y-1/2 z-10 w-7 h-7 rounded-full flex items-center justify-center shadow-lg transition-opacity opacity-0 group-hover:opacity-100"
              style={{
                backgroundColor: "var(--mt-bg-elevated)",
                color: "var(--mt-text)",
                border: "1px solid var(--mt-border)",
              }}
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          )}

          {others.length > 5 && (
            <div
              className="absolute -top-2 -right-1 z-10 flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold shadow-sm"
              style={{
                backgroundColor: "var(--mt-bg-elevated)",
                color: "var(--mt-text-muted)",
                border: "1px solid var(--mt-border)",
              }}
            >
              <Users className="w-3 h-3" />
              {others.length + 1}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════
// ── SPOTLIGHT LAYOUT ─────────────────────────────────────
// ═══════════════════════════════════════════════════════════

function SpotlightLayout({ participants }: { participants: Participant[] }) {
  const [focusIndex, setFocusIndex] = useState(0);
  const count = participants.length;
  const idx = Math.min(focusIndex, count - 1);
  const focused = participants[idx];

  const prev = useCallback(() => setFocusIndex((i) => (i - 1 + count) % count), [count]);
  const next = useCallback(() => setFocusIndex((i) => (i + 1) % count), [count]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") prev();
      if (e.key === "ArrowRight") next();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [prev, next]);

  if (!focused) return null;

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <div className="flex-1 flex items-center justify-center p-2 sm:p-4 relative min-h-0">
        <div className="w-full aspect-video max-h-full max-w-6xl">
          <ParticipantTile participant={focused} isLarge />
        </div>

        {count > 1 && (
          <>
            <button
              onClick={prev}
              className="absolute left-3 sm:left-5 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full flex items-center justify-center transition-all duration-200 hover:scale-110 active:scale-95 z-10"
              style={{
                backgroundColor: "var(--mt-bg-elevated)",
                color: "var(--mt-text)",
                border: "1px solid var(--mt-border)",
              }}
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            <button
              onClick={next}
              className="absolute right-3 sm:right-5 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full flex items-center justify-center transition-all duration-200 hover:scale-110 active:scale-95 z-10"
              style={{
                backgroundColor: "var(--mt-bg-elevated)",
                color: "var(--mt-text)",
                border: "1px solid var(--mt-border)",
              }}
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          </>
        )}
      </div>

      {count > 1 && (
        <div className="shrink-0 flex items-center justify-center gap-3 px-4 py-3 overflow-x-auto no-scrollbar">
          {participants.map((p, i) => {
            const initials = p.name
              .split(" ")
              .map((n) => n[0])
              .join("")
              .slice(0, 2)
              .toUpperCase();
            const isActive = i === idx;
            return (
              <button
                key={p.id}
                onClick={() => setFocusIndex(i)}
                className={cn(
                  "shrink-0 flex flex-col items-center gap-1.5 transition-all duration-200",
                  isActive ? "opacity-100 scale-105" : "opacity-50 hover:opacity-80",
                )}
              >
                {/* Circular avatar */}
                <div
                  className={cn(
                    "relative rounded-full flex items-center justify-center font-semibold text-sm transition-all duration-200",
                    isActive ? "w-12 h-12 ring-2 ring-brand-green ring-offset-2" : "w-10 h-10",
                  )}
                  style={{
                    backgroundColor: "var(--mt-avatar-bg, var(--mt-bg-tile-alt))",
                    color: "var(--mt-avatar-text, var(--mt-text))",
                    ["--tw-ring-offset-color" as string]: "var(--mt-bg)",
                  }}
                >
                  {initials}
                  {/* Mute indicator dot */}
                  {p.isMuted && (
                    <span
                      className="absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full flex items-center justify-center"
                      style={{ backgroundColor: "var(--mt-bg-elevated)", border: "1.5px solid var(--mt-border)" }}
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-red-400" />
                    </span>
                  )}
                </div>
                {/* Name */}
                <span
                  className={cn(
                    "text-[10px] font-medium truncate max-w-[56px]",
                    isActive ? "font-semibold" : "",
                  )}
                  style={{ color: isActive ? "var(--mt-text)" : "var(--mt-text-muted)" }}
                >
                  {p.name.split(" ")[0]}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════
// ── SCREEN SHARE LAYOUT (unchanged behaviour, polished tiles) ─
// ═══════════════════════════════════════════════════════════

const TWO_COLUMN_SIDEBAR_THRESHOLD = 5;

/**
 * Adaptive sidebar filmstrip layout (Microsoft Teams style):
 * - <= 5 participants: single vertical column on desktop (lg:w-44 xl:w-52)
 * - > 5 participants: compact 2-column grid on desktop (lg:w-64 xl:w-72 2xl:w-80)
 * - Auto-fallback: when a side drawer (Chat / Participants / etc.) is open,
 *   revert to 1 column on < 2xl laptops so the primary stage isn't squeezed.
 */
function getSidebarFilmstripConfig(
  participantCount: number,
  isDrawerOpen: boolean,
  isFullscreen = false
) {
  const wantsTwoCols = participantCount > TWO_COLUMN_SIDEBAR_THRESHOLD;
  const useTwoColsAtLg = wantsTwoCols && !isDrawerOpen;
  const useTwoColsAt2xlOnly = wantsTwoCols && isDrawerOpen;

  const containerClassName = cn(
    "shrink-0 overflow-auto no-scrollbar",
    isFullscreen && "hidden",
    "py-1 lg:py-0 h-auto lg:h-full",
    useTwoColsAtLg
      ? "flex gap-1.5 sm:gap-2 w-full lg:grid lg:grid-cols-2 lg:auto-rows-max lg:content-start lg:gap-1.5 lg:w-64 xl:w-72 2xl:w-80"
      : useTwoColsAt2xlOnly
        ? "flex lg:flex-col gap-1.5 sm:gap-2 w-full lg:w-44 xl:w-52 2xl:grid 2xl:grid-cols-2 2xl:auto-rows-max 2xl:content-start 2xl:gap-1.5 2xl:w-80"
        : "flex lg:flex-col gap-1.5 sm:gap-2 w-full lg:w-44 xl:w-52"
  );

  return {
    containerClassName,
    compact: wantsTwoCols,
  };
}

function ScreenShareLayout({
  participants,
  screenSharer,
  screenSharers,
  activeScreenSharerId,
  setActiveScreenSharerId,
  isCurrentUserSharing,
  onStopSharing,
  currentUserId,
  clientParticipantId,
}: {
  participants: Participant[];
  screenSharer: Participant | undefined;
  screenSharers: Participant[];
  activeScreenSharerId: string | undefined;
  setActiveScreenSharerId: (id: string) => void;
  isCurrentUserSharing: boolean;
  onStopSharing: () => void;
  currentUserId: string;
  clientParticipantId?: string | null;
}) {
  const { webrtcClientRef, currentUser, activePanel, webrtcStatus } = useMeeting();
  const [isFullscreen, setIsFullscreen] = React.useState(false);
  const sidebarConfig = getSidebarFilmstripConfig(participants.length, Boolean(activePanel), isFullscreen);
  const [rotation, setRotation] = React.useState<0 | 90 | 180 | 270>(0);
  const [primaryView, setPrimaryView] = React.useState<"screen" | "participants">("screen");
  const contentContainerRef = React.useRef<HTMLDivElement | null>(null);
  const [containerSize, setContainerSize] = React.useState<{ width: number; height: number }>({ width: 0, height: 0 });

  // Zoom & Pan state (Cross-platform)
  const ZOOM_STEPS = [1, 1.25, 1.5, 2, 2.5, 3];
  const [zoomIndex, setZoomIndex] = React.useState(0);
  const zoom = ZOOM_STEPS[zoomIndex];
  const [pan, setPan] = React.useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = React.useState(false);
  const dragStartRef = React.useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);

  const handleZoomIn = React.useCallback(() => {
    setZoomIndex((prev) => Math.min(prev + 1, ZOOM_STEPS.length - 1));
  }, [ZOOM_STEPS.length]);

  const handleZoomOut = React.useCallback(() => {
    setZoomIndex((prev) => {
      const next = Math.max(prev - 1, 0);
      if (next === 0) setPan({ x: 0, y: 0 });
      return next;
    });
  }, []);

  const handleResetZoom = React.useCallback(() => {
    setZoomIndex(0);
    setPan({ x: 0, y: 0 });
  }, []);

  React.useEffect(() => {
    setRotation(0);
    setZoomIndex(0);
    setPan({ x: 0, y: 0 });
    setPrimaryView("screen");
  }, [activeScreenSharerId]);

  React.useEffect(() => {
    const el = contentContainerRef.current;
    if (!el) return;
    const updateSize = () => {
      setContainerSize({ width: el.clientWidth, height: el.clientHeight });
    };
    updateSize();
    if (typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver(updateSize);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const handlePointerDown = React.useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (zoom <= 1) return;
    setIsDragging(true);
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      panX: pan.x,
      panY: pan.y,
    };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  }, [zoom, pan]);

  const handlePointerMove = React.useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging || !dragStartRef.current || zoom <= 1) return;
    const deltaX = e.clientX - dragStartRef.current.x;
    const deltaY = e.clientY - dragStartRef.current.y;

    const maxPanX = ((zoom - 1) * (containerSize.width || 400)) / 2;
    const maxPanY = ((zoom - 1) * (containerSize.height || 300)) / 2;

    const newPanX = Math.max(-maxPanX, Math.min(maxPanX, dragStartRef.current.panX + deltaX));
    const newPanY = Math.max(-maxPanY, Math.min(maxPanY, dragStartRef.current.panY + deltaY));

    setPan({ x: newPanX, y: newPanY });
  }, [isDragging, zoom, containerSize]);

  const handlePointerUp = React.useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    setIsDragging(false);
    dragStartRef.current = null;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
    } catch {}
  }, []);

  const isViewingMyOwnScreen = Boolean(
    screenSharer && (
      screenSharer.id === currentUserId ||
      (clientParticipantId && screenSharer.id === clientParticipantId) ||
      (screenSharer.userId && (screenSharer.userId === currentUserId || (currentUser?.userId && screenSharer.userId === currentUser.userId)))
    )
  );
  const sharerName = isViewingMyOwnScreen ? "You" : (screenSharer?.name ?? "Participant");
  const isMe = isViewingMyOwnScreen;

  const videoRef = React.useRef<HTMLVideoElement | null>(null);

  const { health, remountKey } = useVideoHealth({
    videoRef,
    track: screenSharer?.screenTrack,
    isVisible: true
  });

  const isScreenReconnecting = Boolean(
    webrtcStatus === "reconnecting" ||
    webrtcStatus === "disconnected" ||
    screenSharer?.networkQuality === "reconnecting" ||
    screenSharer?.screenTrack?.muted === true ||
    screenSharer?.screenTrack?.readyState === "ended"
  );

  const lastVideoElRef = React.useRef<HTMLVideoElement | null>(null);

  const videoCallbackRef = React.useCallback(
    (el: HTMLVideoElement | null) => {
      videoRef.current = el;
      if (el) {
        lastVideoElRef.current = el;
        const attemptPlay = () => {
          if (!el) return;
          el.play().then(() => {
            if (screenSharer && screenSharer.screenStats) {
              screenSharer.screenStats.lastVideoPlayResult = 'success';
              screenSharer.screenStats.lastVideoError = undefined;
            }
          }).catch((e) => {
            if (screenSharer && screenSharer.screenStats) {
              screenSharer.screenStats.lastVideoPlayResult = 'error';
              if (e.name !== 'AbortError') {
                console.warn("Screen share play failed:", e);
                (el as any)._lastError = e.message || e.name;
                screenSharer.screenStats.lastVideoError = e.message || e.name;
              }
            }
          });
        };

        el.onloadedmetadata = attemptPlay;
        el.onloadeddata = () => {
          if (screenSharer && screenSharer.screenStats) {
            screenSharer.screenStats.firstFrameRendered = true;
          }
          attemptPlay();
        };
        el.onplaying = () => {
          if (screenSharer && screenSharer.screenStats) {
            screenSharer.screenStats.firstFrameRendered = true;
          }
        };
        el.oncanplay = attemptPlay;

        if (screenSharer?.screenTrack) {
          if (el.srcObject) {
            const stream = el.srcObject as MediaStream;
            if (stream.getVideoTracks()[0] === screenSharer.screenTrack) {
              attemptPlay();
              return;
            }
            stream.getTracks().forEach(t => stream.removeTrack(t));
            stream.addTrack(screenSharer.screenTrack);
          } else {
            el.srcObject = new MediaStream([screenSharer.screenTrack]);
          }
          attemptPlay();
        } else {
          el.srcObject = null;
        }
      } else {
        if (lastVideoElRef.current) lastVideoElRef.current.srcObject = null;
        lastVideoElRef.current = null;
      }
    },
    [screenSharer?.screenTrack]
  );

  // Auto-retry play on visibility changes
  React.useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && videoRef.current && screenSharer?.screenTrack) {
        videoRef.current.play().catch(e => {
          if (e.name !== 'AbortError') console.warn('Safari rebind screen-share play failed', e);
        });
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pageshow', handleVisibilityChange);
    window.addEventListener('focus', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pageshow', handleVisibilityChange);
      window.removeEventListener('focus', handleVisibilityChange);
    };
  }, [screenSharer?.screenTrack]);

  // SCREEN-002: Screen share first frame timeout and keyframe request
  const [screenTimeoutState, setScreenTimeoutState] = useState<'normal' | 'recovering' | 'failed'>('normal');
  React.useEffect(() => {
    if (isMe || !screenSharer?.screenConsumerId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setScreenTimeoutState('normal');
      return;
    }

    if (screenSharer?.screenTrack && screenSharer?.screenStats?.firstFrameRendered) {
      setScreenTimeoutState('normal');
      return;
    }

    webrtcClientRef?.current?.emitTelemetry('screen_first_frame_wait_started');

    const timeout1 = setTimeout(() => {
      // 10 seconds: request keyframe
      if (!screenSharer?.screenStats?.firstFrameRendered) {
        setScreenTimeoutState('recovering');
        webrtcClientRef?.current?.emitTelemetry('screen_keyframe_requested');
        webrtcClientRef?.current?.requestScreenKeyframe(screenSharer.screenConsumerId!);
      }
    }, 10000);

    const timeout2 = setTimeout(() => {
      // 25 seconds: fail
      if (!screenSharer?.screenStats?.firstFrameRendered) {
        setScreenTimeoutState('failed');
        webrtcClientRef?.current?.emitTelemetry('screen_first_frame_timeout');
      }
    }, 25000);

    return () => {
      clearTimeout(timeout1);
      clearTimeout(timeout2);
    };
  }, [isMe, screenSharer?.screenConsumerId, screenSharer?.screenTrack, screenSharer?.screenStats?.firstFrameRendered]);
  const isRotated90or270 = rotation === 90 || rotation === 270;
  const transformParts: string[] = [];
  if (rotation !== 0) transformParts.push(`rotate(${rotation}deg)`);
  if (pan.x !== 0 || pan.y !== 0) transformParts.push(`translate(${pan.x}px, ${pan.y}px)`);
  if (zoom !== 1) transformParts.push(`scale(${zoom})`);
  const transformString = transformParts.length > 0 ? transformParts.join(' ') : undefined;

  return (
    <div className="flex-1 flex flex-col lg:flex-row gap-1.5 sm:gap-2 p-1.5 sm:p-3 overflow-hidden">
      {/* When participants are primary: Large Participant Grid on the left */}
      {primaryView === "participants" && !isFullscreen && (
        <div className="flex-1 min-h-0 min-w-0 rounded-2xl overflow-hidden flex flex-col">
          <GridLayout participants={participants} />
        </div>
      )}

      {/* Screenshare stage box */}
      <div
        className={cn(
          "relative rounded-2xl overflow-hidden transition-all duration-300 flex flex-col",
          isFullscreen
            ? "fixed inset-2 z-50"
            : primaryView === "screen"
            ? "flex-1 min-h-0 min-w-0"
            : "w-full lg:w-72 xl:w-84 h-64 lg:h-full shrink-0"
        )}
        style={{
          backgroundColor: "var(--mt-bg-screen)",
          border: "1px solid var(--mt-border)",
        }}
      >
        {screenSharers.length > 1 && (
          <div className="absolute top-4 left-0 right-0 z-30 px-4 flex justify-center pointer-events-none">
            <div className="flex items-center gap-2 p-1.5 bg-black/40 backdrop-blur-md rounded-full border border-white/10 shadow-xl overflow-x-auto w-max max-w-full no-scrollbar pointer-events-auto snap-x">
              {screenSharers.map((sharer) => {
                const isThisSharerMe = Boolean(
                  sharer.id === currentUserId ||
                  (clientParticipantId && sharer.id === clientParticipantId) ||
                  (sharer.userId && (sharer.userId === currentUserId || (currentUser?.userId && sharer.userId === currentUser.userId)))
                );
                return (
                  <button
                    key={sharer.id}
                    onClick={() => setActiveScreenSharerId(sharer.id)}
                    className={cn(
                      "px-4 py-1.5 rounded-full text-sm font-medium transition-all shrink-0 snap-center max-w-[120px] sm:max-w-[180px]",
                      (activeScreenSharerId ? activeScreenSharerId === sharer.id : screenSharer?.id === sharer.id)
                        ? "bg-[var(--color-brand-green)] text-[var(--mt-bg-base)] shadow-md"
                        : "bg-white/10 text-white hover:bg-white/20"
                    )}
                  >
                    <span className="truncate block">{isThisSharerMe ? "Your Screen" : `${sharer.name}'s Screen`}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        <div className="absolute inset-0 flex flex-col">
          <div
            className="flex items-center justify-between px-3 sm:px-4 py-2 sm:py-2.5 backdrop-blur-sm shrink-0 z-10"
            style={{
              backgroundColor: "var(--mt-bg-screen)",
              borderBottom: "1px solid var(--mt-border)",
            }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <div className="flex items-center gap-1.5 bg-blue-500/15 text-blue-400 px-2 sm:px-2.5 py-1 rounded-lg min-w-0">
                <MonitorUp className="w-3.5 h-3.5 shrink-0" />
                <span className="text-[11px] sm:text-xs font-semibold truncate">
                  {isMe ? "You are sharing" : `${sharerName} is sharing`}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
              {/* Zoom controls: Out, Reset/Indicator, In (Cross-platform) */}
              <div className="flex items-center bg-black/20 hover:bg-black/40 rounded-lg p-0.5 border border-white/5 transition-colors">
                <button
                  onClick={handleZoomOut}
                  disabled={zoomIndex === 0}
                  className={cn(
                    "p-1 sm:p-1.5 rounded-md transition-colors",
                    zoomIndex === 0 ? "opacity-30 cursor-not-allowed text-gray-400" : "hover:bg-white/10 text-white/80 active:scale-95"
                  )}
                  title="Zoom Out"
                  aria-label="Zoom Out"
                >
                  <ZoomOut className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                </button>

                <button
                  onClick={handleResetZoom}
                  disabled={zoomIndex === 0 && pan.x === 0 && pan.y === 0}
                  className={cn(
                    "px-1.5 py-0.5 rounded text-[10px] sm:text-xs font-mono font-medium transition-colors select-none",
                    zoomIndex !== 0 || pan.x !== 0 || pan.y !== 0
                      ? "text-brand-green hover:bg-white/10 font-bold"
                      : "text-white/60"
                  )}
                  title="Click to reset zoom & pan (100%)"
                  aria-label="Reset zoom and pan"
                >
                  {Math.round(zoom * 100)}%
                </button>

                <button
                  onClick={handleZoomIn}
                  disabled={zoomIndex === ZOOM_STEPS.length - 1}
                  className={cn(
                    "p-1 sm:p-1.5 rounded-md transition-colors",
                    zoomIndex === ZOOM_STEPS.length - 1 ? "opacity-30 cursor-not-allowed text-gray-400" : "hover:bg-white/10 text-white/80 active:scale-95"
                  )}
                  title="Zoom In"
                  aria-label="Zoom In"
                >
                  <ZoomIn className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                </button>
              </div>

              {/* Swap Sides button: Toggle Screenshare Main Stage vs Participant Grid Main Stage */}
              <button
                onClick={() => setPrimaryView((prev) => (prev === "screen" ? "participants" : "screen"))}
                className={cn(
                  "p-1.5 rounded-lg transition-colors hover:bg-white/10 flex items-center justify-center",
                  primaryView === "participants" ? "text-brand-green bg-brand-green/10" : "text-green/60"
                )}
                title={
                  primaryView === "screen"
                    ? "Focus audience (show participants large on the left)"
                    : "Focus screenshare (show screenshare large on the left)"
                }
                aria-label="Swap screenshare and participant view sizes"
              >
                <ArrowLeftRight className="w-4 h-4" />
              </button>

              {/* Mobile-only in-box Rotate button */}
              <button
                onClick={() => setRotation((prev) => ((prev + 90) % 360) as 0 | 90 | 180 | 270)}
                className="md:hidden p-1.5 rounded-lg transition-colors flex items-center justify-center gap-0.5 hover:bg-white/10"
                style={{ color: rotation !== 0 ? "var(--color-brand-green)" : "var(--mt-text-faint)" }}
                title={`Rotate screenshare (${rotation}°)`}
                aria-label="Rotate screenshare"
              >
                <RotateCw className={cn("w-4 h-4 transition-transform duration-300", rotation !== 0 && "text-brand-green")} />
                {rotation !== 0 && (
                  <span className="text-[9px] font-bold text-brand-green leading-none">{rotation}°</span>
                )}
              </button>

              <button
                onClick={() => setIsFullscreen(!isFullscreen)}
                className="p-1.5 rounded-lg transition-colors hover:bg-white/10"
                style={{ color: "var(--mt-text-faint)" }}
                title={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
              >
                {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
              </button>
              {isCurrentUserSharing && (
                <button
                  onClick={onStopSharing}
                  className="flex items-center gap-1.5 px-2 sm:px-3 py-1.5 rounded-lg bg-red-500/90 hover:bg-red-500 text-white text-xs font-semibold transition-all duration-200 active:scale-95 shrink-0"
                >
                  <MonitorOff className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{isViewingMyOwnScreen ? "Stop Sharing" : "Stop My Share"}</span>
                  <span className="sm:hidden">Stop</span>
                </button>
              )}
            </div>
          </div>

          {/* Screen content */}
          <div
            ref={contentContainerRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className="flex-1 relative flex items-center justify-center overflow-hidden touch-none"
            style={{ 
              backgroundColor: "var(--mt-bg-screen)",
              cursor: zoom > 1 ? (isDragging ? "grabbing" : "grab") : "default"
            }}
          >
            <div
              className="flex items-center justify-center pointer-events-auto"
              style={
                isRotated90or270 && containerSize.width > 0 && containerSize.height > 0
                  ? {
                      width: `${containerSize.height}px`,
                      height: `${containerSize.width}px`,
                      transform: transformString,
                      transformOrigin: "center center",
                      transition: isDragging ? "none" : "transform 0.25s cubic-bezier(0.4, 0, 0.2, 1), width 0.3s ease, height 0.3s ease",
                      userSelect: zoom > 1 ? "none" : "auto",
                    }
                  : {
                      width: "100%",
                      height: "100%",
                      transform: transformString,
                      transformOrigin: "center center",
                      transition: isDragging ? "none" : "transform 0.25s cubic-bezier(0.4, 0, 0.2, 1)",
                      userSelect: zoom > 1 ? "none" : "auto",
                    }
              }
            >
              {isMe ? (
                // Show mock UI for the person sharing (to avoid infinity mirror effect)
                <div
                  className="flex-1 flex items-center justify-center w-full h-full"
                  style={{
                    background:
                      "linear-gradient(to bottom right, var(--mt-bg-screen-grad1), var(--mt-bg-screen), var(--mt-bg-screen-grad2))",
                  }}
                >
                  <div className="flex flex-col items-center gap-3 sm:gap-4 text-center px-4 sm:px-6 max-w-lg">
                    <div
                      className="w-full max-w-md aspect-[16/10] rounded-xl p-4 sm:p-6 flex flex-col gap-2 sm:gap-3 shadow-2xl"
                      style={{
                        backgroundColor: "var(--mt-bg-screen-content)",
                        border: "1px solid var(--mt-border)",
                      }}
                    >
                      <div className="flex items-center gap-1.5 shrink-0">
                        <div className="w-2 h-2 sm:w-2.5 sm:h-2.5 rounded-full bg-red-400/60" />
                        <div className="w-2 h-2 sm:w-2.5 sm:h-2.5 rounded-full bg-yellow-400/60" />
                        <div className="w-2 h-2 sm:w-2.5 sm:h-2.5 rounded-full bg-green-400/60" />
                        <div className="ml-2 sm:ml-3 h-3 sm:h-4 w-24 sm:w-40 rounded" style={{ backgroundColor: "var(--mt-bg-control)" }} />
                      </div>
                      <div className="flex-1 flex flex-col gap-1.5 sm:gap-2 pt-1 sm:pt-2">
                        <div className="h-4 sm:h-5 w-3/4 rounded" style={{ backgroundColor: "var(--mt-text-whisper)" }} />
                        <div className="h-2.5 sm:h-3 w-full rounded" style={{ backgroundColor: "var(--mt-bg-control)" }} />
                        <div className="h-2.5 sm:h-3 w-5/6 rounded" style={{ backgroundColor: "var(--mt-bg-control)" }} />
                        <div className="h-2.5 sm:h-3 w-2/3 rounded" style={{ backgroundColor: "var(--mt-bg-control)" }} />
                        <div className="mt-2 sm:mt-3 flex gap-1.5 sm:gap-2">
                          <div className="h-10 sm:h-16 flex-1 rounded-lg bg-blue-500/10 border border-blue-500/10" />
                          <div className="h-10 sm:h-16 flex-1 rounded-lg bg-green-500/10 border border-green-500/10" />
                          <div className="h-10 sm:h-16 flex-1 rounded-lg bg-purple-500/10 border border-purple-500/10" />
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2" style={{ color: "var(--mt-text-ghost)" }}>
                      <MousePointerClick className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                      <span className="text-[11px] sm:text-xs">
                        Your screen is being shared to the room
                      </span>
                    </div>
                  </div>
                </div>
              ) : (
                // Show actual video feed for viewers
                <div className="relative w-full h-full">
                  {isScreenReconnecting ? (
                    <div
                      data-testid="screenshare-reconnecting-overlay"
                      className="absolute inset-0 flex items-center justify-center bg-slate-950/90 backdrop-blur-sm z-30"
                    >
                      <div className="flex flex-col items-center gap-3 text-white text-center px-4">
                        <RefreshCw className="w-6 h-6 animate-spin text-blue-400" />
                        <span className="text-sm font-medium">Reconnecting screen share...</span>
                      </div>
                    </div>
                  ) : (!screenSharer?.screenStats?.consumerExists || !screenSharer?.screenTrack) && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/80 z-30">
                      <div className="flex flex-col items-center gap-3 text-white">
                        <RefreshCw className="w-6 h-6 animate-spin text-blue-400" />
                        <span className="text-sm font-medium">Connecting screen share...</span>
                      </div>
                    </div>
                  )}
                  {!isScreenReconnecting && screenSharer?.screenTrack && (health === 'recovering' || screenTimeoutState === 'recovering') && screenTimeoutState !== 'failed' && (
                    <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-20">
                      <div className="flex items-center gap-2 px-3 py-2 bg-black/60 backdrop-blur-md rounded-lg text-white">
                        <RefreshCw className="w-4 h-4 animate-spin text-blue-400" />
                        <span className="text-sm font-medium drop-shadow-md">
                          Recovering screen share...
                        </span>
                      </div>
                    </div>
                  )}
                  {!isScreenReconnecting && screenSharer?.screenTrack && screenTimeoutState === 'failed' && (
                    <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-20">
                      <div className="flex items-center gap-2 px-4 py-3 bg-red-900/80 backdrop-blur-md rounded-lg text-white border border-red-500/50">
                        <span className="text-sm font-medium drop-shadow-md">
                          Screen share failed to load. Please ask the presenter to restart it.
                        </span>
                      </div>
                    </div>
                  )}

                  <video
                    key={remountKey}
                    ref={videoCallbackRef}
                    autoPlay
                    playsInline
                    muted
                    className={cn(
                      "w-full h-full object-contain",
                      isScreenReconnecting && "opacity-0",
                      !isScreenReconnecting && health === 'recovering' && "opacity-50"
                    )}
                  />
                  
                  {!isScreenReconnecting && health === 'stalled' && (
                    <div className="absolute bottom-4 left-1/2 -translate-x-1/2 pointer-events-none z-20">
                      <div className="flex items-center gap-2 px-3 py-2 bg-yellow-900/80 border border-yellow-500/50 rounded-lg text-yellow-100 shadow-lg">
                        <AlertTriangle className="w-4 h-4 text-yellow-400" />
                        <span className="text-xs font-medium">Screen share connection is slow</span>
                      </div>
                    </div>
                  )}
                  
                  {!isScreenReconnecting && health === 'black' && (
                    <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-20 bg-black/80">
                      <div className="flex flex-col items-center gap-2 px-6 py-4 bg-red-900/40 rounded-lg text-white border border-red-500/50">
                        <AlertTriangle className="w-6 h-6 text-red-500" />
                        <span className="text-sm font-medium drop-shadow-md">
                          Screen share feed failed (Black Screen).
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* When screen is primary: render the Participant filmstrip on the right (1-col <= 5, compact 2-col > 5) */}
      {primaryView === "screen" && (
        <div
          data-testid="screenshare-sidebar"
          className={sidebarConfig.containerClassName}
        >
          {participants.map((p) => (
            <div key={p.id} className="w-24 sm:w-32 lg:w-full shrink-0">
              <ParticipantTile participant={p} fixedAspect compact={sidebarConfig.compact} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════
// ── eCinema Layout (unchanged) ───────────────────────────
// ═══════════════════════════════════════════════════════════

function ECinemaLayout({ eCinemaLink, participants }: { eCinemaLink: string; participants: Participant[] }) {
  const [isFullscreen, setIsFullscreen] = React.useState(false);
  const [isPlayerReady, setIsPlayerReady] = React.useState(false);
  const { broadcastECinema, currentUser, sendECinemaAction, ecinemaAction, activePanel } = useMeeting();
  const eCinemaSidebar = getSidebarFilmstripConfig(participants.length, Boolean(activePanel), isFullscreen);
  const playerRef = React.useRef<any>(null);
  const isProgrammaticActionRef = React.useRef(false);
  const programmaticTimerRef = React.useRef<NodeJS.Timeout | null>(null);

  const isHostOrCoHost = ['host', 'admin', 'co-host', 'presenter'].includes(currentUser.role || '');

  const extractVideoId = (url: string) => {
    if (!url) return null;
    const match = url.match(/(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?|live|shorts)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/i);
    if (match && match[1]) {
      return match[1];
    }
    // Fallback: check if the string itself is an 11-char video ID
    if (/^[a-zA-Z0-9_-]{11}$/.test(url.trim())) {
      return url.trim();
    }
    return null;
  };

  const videoId = extractVideoId(eCinemaLink);

  React.useEffect(() => {
    setIsPlayerReady(false);
  }, [videoId]);

  // Sync player when receiving remote actions
  React.useEffect(() => {
    if (isPlayerReady && ecinemaAction && playerRef.current) {
      isProgrammaticActionRef.current = true;
      if (programmaticTimerRef.current) clearTimeout(programmaticTimerRef.current);
      programmaticTimerRef.current = setTimeout(() => {
        isProgrammaticActionRef.current = false;
      }, 1000);

      try {
        let currentTime: number | null = null;
        if (typeof playerRef.current.getCurrentTime === 'function') {
          currentTime = playerRef.current.getCurrentTime();
        }

        if (ecinemaAction.time !== undefined) {
          const drift = currentTime !== null ? Math.abs(currentTime - ecinemaAction.time) : 999;
          if (ecinemaAction.action === 'pause' || drift > 2.0) {
            playerRef.current.seekTo(ecinemaAction.time, true);
          }
        }

        if (ecinemaAction.action === 'play') {
          playerRef.current.playVideo();
        } else if (ecinemaAction.action === 'pause') {
          playerRef.current.pauseVideo();
        }
      } catch (err) {
        console.warn('eCinema sync error:', err);
      }
    }
  }, [ecinemaAction, isPlayerReady]);

  const handlePlay = (e: any) => {
    if (isProgrammaticActionRef.current) return;
    if (isHostOrCoHost) {
      sendECinemaAction('play', e.target.getCurrentTime());
    }
  };

  const handlePause = (e: any) => {
    if (isProgrammaticActionRef.current) return;
    if (isHostOrCoHost) {
      sendECinemaAction('pause', e.target.getCurrentTime());
    }
  };

  return (
    <div className="flex-1 flex flex-col lg:flex-row gap-1.5 sm:gap-2 p-1.5 sm:p-3 overflow-hidden">
      <div
        className={cn(
          "relative rounded-2xl overflow-hidden transition-all duration-300 flex-1 flex flex-col",
          isFullscreen ? "fixed inset-2 z-50" : "min-h-0 min-w-0",
        )}
        style={{
          backgroundColor: "black",
          border: "1px solid var(--mt-border)",
        }}
      >
        <div
          className="flex items-center justify-between px-3 py-2 backdrop-blur-sm shrink-0 z-10 absolute top-0 w-full pointer-events-none"
          style={{ background: "linear-gradient(to bottom, rgba(0,0,0,0.7), transparent)" }}
        >
          <div className="flex items-center gap-2 pointer-events-auto">
            <span className="text-white text-xs font-semibold drop-shadow-md">eCinema Broadcast</span>
          </div>
          <div className="flex items-center gap-1.5 pointer-events-auto">
            <button
              onClick={() => setIsFullscreen(!isFullscreen)}
              className="p-1.5 rounded-lg transition-colors text-white hover:bg-white/20"
              title={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
            {isHostOrCoHost && (
              <button
                onClick={() => broadcastECinema(null)}
                className="px-2 py-1.5 rounded-lg bg-red-500 hover:bg-red-600 text-white text-xs font-semibold transition-colors"
              >
                Stop
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 w-full h-full bg-black">
          {videoId ? (
            <YouTube
              key={videoId}
              videoId={videoId}
              opts={{
                width: '100%',
                height: '100%',
                playerVars: {
                  autoplay: 1,
                  controls: isHostOrCoHost ? 1 : 0, // Only hosts/co-hosts see controls
                  disablekb: isHostOrCoHost ? 0 : 1, // Disable keyboard for non-hosts
                  rel: 0,
                  modestbranding: 1
                },
              }}
              className="w-full h-full"
              iframeClassName="w-full h-full border-0 pointer-events-auto"
              onReady={(e) => { 
                playerRef.current = e.target; 
                setIsPlayerReady(true);
                if (ecinemaAction) {
                  isProgrammaticActionRef.current = true;
                  if (programmaticTimerRef.current) clearTimeout(programmaticTimerRef.current);
                  programmaticTimerRef.current = setTimeout(() => {
                    isProgrammaticActionRef.current = false;
                  }, 1500);

                  if (typeof ecinemaAction.time === 'number') {
                    e.target.seekTo(ecinemaAction.time, true);
                  }
                  if (ecinemaAction.action === 'play') {
                    e.target.playVideo();
                  } else if (ecinemaAction.action === 'pause') {
                    e.target.pauseVideo();
                  }
                }
              }}
              onPlay={handlePlay}
              onPause={handlePause}
            />
          ) : (
            <div className="flex items-center justify-center h-full text-white">
              Invalid Video Link
            </div>
          )}
        </div>
      </div>

      <div className={eCinemaSidebar.containerClassName}>
        {participants.map((p) => (
          <div key={p.id} className="w-24 sm:w-32 lg:w-full shrink-0">
            <ParticipantTile participant={p} fixedAspect compact={eCinemaSidebar.compact} />
          </div>
        ))}
      </div>
    </div>
  );
}

// ── GLOBAL PINNED STAGE LAYOUT (Host / Co-Host, up to 6) ─────────────────────

function GlobalPinnedLayout({
  pinned,
  others,
  canManage,
  maxPins,
  onClearAll,
}: {
  pinned: Participant[];
  others: Participant[];
  canManage: boolean;
  maxPins: number;
  onClearAll?: () => void;
}) {
  const { activePanel } = useMeeting();
  const pinnedSidebar = getSidebarFilmstripConfig(others.length, Boolean(activePanel), false);
  const count = pinned.length;
  const gridColsClass =
    count === 1
      ? "grid-cols-1"
      : count === 2
        ? "grid-cols-1 md:grid-cols-2"
        : count <= 4
          ? "grid-cols-1 sm:grid-cols-2"
          : "grid-cols-2 lg:grid-cols-3";

  return (
    <div className="flex-1 flex flex-col min-h-0 p-2 sm:p-3 gap-2 overflow-hidden" data-testid="global-pinned-layout">
      <div className="flex items-center justify-between px-2 py-1 rounded-lg bg-[var(--mt-bg-elevated)] border border-[var(--mt-border)] shrink-0">
        <div className="flex items-center gap-2 text-xs font-medium" style={{ color: "var(--mt-text-secondary)" }}>
          <Pin className="w-3.5 h-3.5 text-brand-green" />
          <span>Pinned for everyone ({count}/{maxPins})</span>
        </div>
        {canManage && onClearAll && (
          <button
            type="button"
            onClick={onClearAll}
            className="inline-flex items-center gap-1.5 text-xs px-3 py-1 rounded-md bg-red-600 hover:bg-red-700 text-white font-semibold shadow-sm transition-colors"
          >
            <PinOff className="w-3.5 h-3.5" />
            Unpin All
          </button>
        )}
      </div>

      <div className="flex-1 flex flex-col lg:flex-row gap-2 min-h-0 overflow-hidden">
        <div className={cn("flex-1 grid gap-2 min-h-0 auto-rows-fr", gridColsClass)}>
          {pinned.map((p) => (
            <div key={p.id} className="min-h-0 min-w-0 h-full">
              <ParticipantTile participant={p} isLarge={count === 1} />
            </div>
          ))}
        </div>

        {others.length > 0 && (
          <div className={pinnedSidebar.containerClassName}>
            {others.map((p) => (
              <div key={p.id} className="w-28 sm:w-36 lg:w-full shrink-0">
                <ParticipantTile participant={p} fixedAspect compact={pinnedSidebar.compact} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}