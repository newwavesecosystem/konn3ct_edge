"use client";

import React, { useEffect, useRef, useState, useCallback, useMemo } from "react";
import {
  Camera,
  Download,
  Share2,
  Sparkles,
  RefreshCw,
  X,
  Upload,
  Check,
  Video,
  PartyPopper,
  Users,
  ChevronLeft,
  ChevronRight,
  UserPlus,
  Crown,
  RotateCcw,
  Sun,
  FlipHorizontal2,
  Ratio,
  Tag,
} from "lucide-react";
import { useMeeting } from "@/lib/meeting-context";
import {
  GROUP_PHOTO_TEMPLATES,
  GROUP_PHOTO_ASPECT_RATIOS,
  GROUP_PHOTO_POSE_PROMPTS,
  GroupPhotoTemplateId,
  GroupPhotoAspectRatio,
  GroupPhotoNameTagMode,
  GroupPhotoPosePromptId,
  ParticipantCutoutStyle,
  ParticipantPhotoInput,
  ParticipantCutoutResult,
  captureVideoElementFrame,
  segmentParticipantFrame,
  renderGroupPhotoCanvas,
  playCameraShutterSound,
} from "@/lib/group-photo-compositor";

export function GroupPhotoModal() {
  const {
    participants,
    currentUser,
    meetingInfo,
    isCameraOn,
    toggleCamera,
    showGroupPhotoModal,
    setShowGroupPhotoModal,
    groupPhotoSession,
    groupPhotoFrames,
    sharedGroupPhoto,
    dismissSharedGroupPhoto,
    startGroupPhoto,
    shareGroupPhoto,
  } = useMeeting();

  const [selectedTemplate, setSelectedTemplate] = useState<GroupPhotoTemplateId>("auditorium");
  const [celebrationText, setCelebrationText] = useState<string>("🎉 Team Celebration! 🎉");
  const [customHeadlineText, setCustomHeadlineText] = useState<string>("");
  const [customSubtitleText, setCustomSubtitleText] = useState<string>("");
  const [aspectRatio, setAspectRatio] = useState<GroupPhotoAspectRatio>("16:9");
  const [nameTagMode, setNameTagMode] = useState<GroupPhotoNameTagMode>("full");
  const [posePrompt, setPosePrompt] = useState<GroupPhotoPosePromptId>("smile");
  const [enhanceLighting, setEnhanceLighting] = useState<boolean>(false);
  const [participantOverrides, setParticipantOverrides] = useState<
    Record<string, { style?: ParticipantCutoutStyle; flipped?: boolean }>
  >({});
  const [customBgImage, setCustomBgImage] = useState<HTMLImageElement | null>(null);
  const [customBgName, setCustomBgName] = useState<string | null>(null);
  const [cutouts, setCutouts] = useState<ParticipantCutoutResult[]>([]);
  const [isProcessingCutouts, setIsProcessingCutouts] = useState(false);
  const [compositeDataUrl, setCompositeDataUrl] = useState<string | null>(null);
  const [shareableDataUrl, setShareableDataUrl] = useState<string | null>(null);
  const [activeSessionId, setActiveSessionId] = useState<string>(`gp-${Date.now()}`);
  const [showShutterFlash, setShowShutterFlash] = useState(false);
  const [excludedIds, setExcludedIds] = useState<Set<string>>(new Set());
  const [orderedIds, setOrderedIds] = useState<string[]>([]);
  const [hasCustomOrder, setHasCustomOrder] = useState(false);
  const [activeQuickFilter, setActiveQuickFilter] = useState<"all" | "hosts" | "cameras" | "custom">("all");
  const [draggedParticipantId, setDraggedParticipantId] = useState<string | null>(null);

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cutoutCacheRef = useRef<Map<string, { frameKey: string; result: ParticipantCutoutResult }>>(
    new Map()
  );
  const lastFlashedSessionRef = useRef<string | null>(null);

  const isHostOrCoHost =
    currentUser.role === "host" ||
    currentUser.role === "co-host" ||
    (currentUser.role as string) === "admin";

  // Transient 280ms camera shutter flash + authentic DSLR shutter sound when countdown finishes
  useEffect(() => {
    if (!groupPhotoSession?.shutterFlash) {
      setShowShutterFlash(false);
      return;
    }
    if (lastFlashedSessionRef.current === groupPhotoSession.sessionId) {
      return;
    }
    lastFlashedSessionRef.current = groupPhotoSession.sessionId;
    playCameraShutterSound();
    setShowShutterFlash(true);
    const t = setTimeout(() => {
      setShowShutterFlash(false);
    }, 280);
    return () => clearTimeout(t);
  }, [groupPhotoSession?.shutterFlash, groupPhotoSession?.sessionId]);

  // Collect frames from signaling + fallback to live DOM video tracks for any participant
  const buildParticipantInputs = useCallback((): ParticipantPhotoInput[] => {
    return participants.map((p) => {
      const signaled = groupPhotoFrames[p.id];
      let frameDataUrl = signaled?.frameDataUrl || null;

      // Fallback: if participant has a live videoTrack, grab directly from DOM camera tile
      if (!frameDataUrl && p.isCameraOn && typeof document !== "undefined") {
        const domVideo = document.querySelector(
          `video[data-participant-id="${p.id}"]`
        ) as HTMLVideoElement | null;
        if (domVideo) {
          frameDataUrl = captureVideoElementFrame(domVideo);
        }
      }

      return {
        participantId: p.id,
        name: p.name || "Participant",
        role: p.role,
        frameDataUrl,
        hasCamera: Boolean(frameDataUrl),
      };
    });
  }, [participants, groupPhotoFrames]);

  const runSegmentationPipeline = useCallback(async (forceRecapture = false) => {
    if (forceRecapture) {
      cutoutCacheRef.current.clear();
    }
    setIsProcessingCutouts(true);
    try {
      const inputs = buildParticipantInputs();
      const segmented: ParticipantCutoutResult[] = [];
      for (const input of inputs) {
        const frameKey = `${input.participantId}:${input.frameDataUrl ? input.frameDataUrl.length + ":" + input.frameDataUrl.slice(-32) : "no-cam"}`;
        const cached = cutoutCacheRef.current.get(input.participantId);
        if (cached && cached.frameKey === frameKey) {
          segmented.push({
            ...cached.result,
            participant: input,
          });
          continue;
        }
        // Yield briefly to keep UI animations & countdown responsive
        await new Promise((r) => setTimeout(r, 0));
        const res = await segmentParticipantFrame(input);
        cutoutCacheRef.current.set(input.participantId, { frameKey, result: res });
        segmented.push(res);
      }
      setCutouts(segmented);
      setOrderedIds((prev) => {
        const defaultSorted = [...segmented]
          .sort((a, b) => {
            const rank = (r?: string) => (r === "host" ? 0 : r === "co-host" ? 1 : 2);
            const diff = rank(a.participant.role) - rank(b.participant.role);
            if (diff !== 0) return diff;
            return (a.participant.name || "").localeCompare(b.participant.name || "");
          })
          .map((c) => c.participant.participantId);
        if (prev.length === 0) return defaultSorted;
        const incomingSet = new Set(defaultSorted);
        const kept = prev.filter((id) => incomingSet.has(id));
        const keptSet = new Set(kept);
        const added = defaultSorted.filter((id) => !keptSet.has(id));
        return [...kept, ...added];
      });
    } catch (err) {
      console.warn("[GroupPhotoModal] Segmentation pipeline error:", err);
    } finally {
      setIsProcessingCutouts(false);
    }
  }, [buildParticipantInputs]);

  // Curated (ordered + filtered) cutouts for rendering
  const visibleCutouts = useMemo(() => {
    if (cutouts.length === 0) return [];
    const byId = new Map<string, ParticipantCutoutResult>();
    for (const c of cutouts) {
      byId.set(c.participant.participantId, c);
    }
    const baseList: ParticipantCutoutResult[] = [];
    for (const id of orderedIds) {
      const item = byId.get(id);
      if (item && !excludedIds.has(id)) {
        baseList.push(item);
        byId.delete(id);
      }
    }
    for (const [id, item] of byId.entries()) {
      if (!excludedIds.has(id)) {
        baseList.push(item);
      }
    }
    return baseList;
  }, [cutouts, orderedIds, excludedIds]);

  const excludedCutouts = useMemo(() => {
    return cutouts.filter((c) => excludedIds.has(c.participant.participantId));
  }, [cutouts, excludedIds]);

  const applyFilterPreset = useCallback(
    (preset: "all" | "hosts" | "cameras") => {
      setActiveQuickFilter(preset);
      if (preset === "all") {
        setExcludedIds(new Set());
        return;
      }
      if (preset === "hosts") {
        const nextExcluded = new Set<string>();
        for (const c of cutouts) {
          const isHostRole = c.participant.role === "host" || c.participant.role === "co-host";
          if (!isHostRole) {
            nextExcluded.add(c.participant.participantId);
          }
        }
        // If somehow no one matched, keep everyone so canvas isn't blank
        if (nextExcluded.size < cutouts.length) {
          setExcludedIds(nextExcluded);
        }
        return;
      }
      if (preset === "cameras") {
        const nextExcluded = new Set<string>();
        for (const c of cutouts) {
          if (!c.participant.hasCamera && !c.cutoutCanvas) {
            nextExcluded.add(c.participant.participantId);
          }
        }
        if (nextExcluded.size < cutouts.length) {
          setExcludedIds(nextExcluded);
        }
      }
    },
    [cutouts]
  );

  const toggleParticipantIncluded = useCallback((participantId: string) => {
    setActiveQuickFilter("custom");
    setExcludedIds((prev) => {
      const next = new Set(prev);
      if (next.has(participantId)) {
        next.delete(participantId);
      } else {
        next.add(participantId);
      }
      return next;
    });
  }, []);

  const moveParticipantOrder = useCallback(
    (participantId: string, direction: "left" | "right" | "front") => {
      setHasCustomOrder(true);
      setOrderedIds((prev) => {
        const currentList =
          prev.length > 0 ? [...prev] : cutouts.map((c) => c.participant.participantId);
        // Operate only within currently included IDs so 1 click always swaps visible neighbors
        const visibleIds = currentList.filter((id) => !excludedIds.has(id));
        const vIdx = visibleIds.indexOf(participantId);
        if (vIdx === -1) return currentList;

        if (direction === "front") {
          const remaining = visibleIds.filter((id) => id !== participantId);
          const centerIdx = Math.floor(Math.min(remaining.length, 4) / 2);
          remaining.splice(centerIdx, 0, participantId);
          const hiddenIds = currentList.filter((id) => excludedIds.has(id));
          return [...remaining, ...hiddenIds];
        }

        const targetVIdx = direction === "left" ? vIdx - 1 : vIdx + 1;
        if (targetVIdx < 0 || targetVIdx >= visibleIds.length) return currentList;
        const neighborId = visibleIds[targetVIdx];
        const idxA = currentList.indexOf(participantId);
        const idxB = currentList.indexOf(neighborId);
        if (idxA === -1 || idxB === -1) return currentList;
        const next = [...currentList];
        next[idxA] = neighborId;
        next[idxB] = participantId;
        return next;
      });
    },
    [cutouts, excludedIds]
  );

  const handleDropParticipant = useCallback(
    (targetParticipantId: string) => {
      if (!draggedParticipantId || draggedParticipantId === targetParticipantId) {
        setDraggedParticipantId(null);
        return;
      }
      setHasCustomOrder(true);
      setOrderedIds((prev) => {
        const currentList =
          prev.length > 0 ? [...prev] : cutouts.map((c) => c.participant.participantId);
        const fromIdx = currentList.indexOf(draggedParticipantId);
        const toIdx = currentList.indexOf(targetParticipantId);
        if (fromIdx === -1 || toIdx === -1) return currentList;
        const next = [...currentList];
        const [moved] = next.splice(fromIdx, 1);
        next.splice(toIdx, 0, moved);
        return next;
      });
      setDraggedParticipantId(null);
    },
    [draggedParticipantId, cutouts]
  );

  const resetSeatingAndFilter = useCallback(() => {
    setExcludedIds(new Set());
    setHasCustomOrder(false);
    setActiveQuickFilter("all");
    setParticipantOverrides({});
    const defaultSorted = [...cutouts]
      .sort((a, b) => {
        const rank = (r?: string) => (r === "host" ? 0 : r === "co-host" ? 1 : 2);
        const diff = rank(a.participant.role) - rank(b.participant.role);
        if (diff !== 0) return diff;
        return (a.participant.name || "").localeCompare(b.participant.name || "");
      })
      .map((c) => c.participant.participantId);
    setOrderedIds(defaultSorted);
  }, [cutouts]);

  const cycleParticipantStyle = useCallback((participantId: string) => {
    setParticipantOverrides((prev) => {
      const current = prev[participantId]?.style || "cutout";
      const nextStyle: ParticipantCutoutStyle =
        current === "cutout" ? "oval" : current === "oval" ? "avatar" : "cutout";
      return {
        ...prev,
        [participantId]: {
          ...prev[participantId],
          style: nextStyle,
        },
      };
    });
  }, []);

  const toggleParticipantFlip = useCallback((participantId: string) => {
    setParticipantOverrides((prev) => ({
      ...prev,
      [participantId]: {
        ...prev[participantId],
        flipped: !prev[participantId]?.flipped,
      },
    }));
  }, []);

  // Trigger segmentation automatically after countdown reaches 0 (when participant frames arrive)
  useEffect(() => {
    if (!groupPhotoSession) return;
    setActiveSessionId(groupPhotoSession.sessionId);
    if (groupPhotoSession.secondsLeft === null && showGroupPhotoModal) {
      const timer = setTimeout(() => {
        void runSegmentationPipeline(false);
      }, 650);
      return () => clearTimeout(timer);
    }
  }, [groupPhotoSession?.sessionId, groupPhotoSession?.secondsLeft, showGroupPhotoModal, runSegmentationPipeline]);

  // Also refresh cutouts incrementally if late participant frames arrive while modal is open
  useEffect(() => {
    if (!showGroupPhotoModal || groupPhotoSession?.secondsLeft !== null) return;
    if (Object.keys(groupPhotoFrames).length > 0) {
      const timer = setTimeout(() => {
        void runSegmentationPipeline(false);
      }, 300);
      return () => clearTimeout(timer);
    }
  }, [groupPhotoFrames, showGroupPhotoModal, groupPhotoSession?.secondsLeft, runSegmentationPipeline]);

  // Re-composite canvas whenever visibleCutouts, ordering, template, celebration text, aspect ratio, lighting, or custom background changes
  useEffect(() => {
    if (!showGroupPhotoModal || visibleCutouts.length === 0) return;
    const canvas = previewCanvasRef.current || document.createElement("canvas");
    const effectiveHeadline =
      selectedTemplate === "party"
        ? customHeadlineText.trim() || celebrationText
        : customHeadlineText.trim() || undefined;
    const rendered = renderGroupPhotoCanvas({
      cutouts: visibleCutouts,
      templateId: selectedTemplate,
      meetingTitle: meetingInfo.roomName || "Konn3ct Meeting",
      customBgImage,
      customBannerText: effectiveHeadline,
      customSubtitleText: customSubtitleText.trim() || undefined,
      aspectRatio,
      nameTagMode,
      enhanceLighting,
      participantOverrides,
      targetCanvas: canvas,
      preserveOrder: hasCustomOrder,
    });
    const pngDataUrl = rendered.toDataURL("image/png");
    const jpegShareUrl = rendered.toDataURL("image/jpeg", 0.84);
    if (pngDataUrl) {
      setCompositeDataUrl(pngDataUrl);
    }
    if (jpegShareUrl) {
      setShareableDataUrl(jpegShareUrl);
    }
  }, [
    showGroupPhotoModal,
    visibleCutouts,
    hasCustomOrder,
    selectedTemplate,
    celebrationText,
    customHeadlineText,
    customSubtitleText,
    aspectRatio,
    nameTagMode,
    enhanceLighting,
    participantOverrides,
    customBgImage,
    meetingInfo.roomName,
    meetingInfo.roomSlug,
  ]);

  const handleUploadCustomBg = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        setCustomBgImage(img);
        setCustomBgName(file.name);
        setSelectedTemplate("sage_studio");
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  };

  const handleDownload = (dataUrl: string | null, prefix = "konn3ct-group-photo") => {
    if (!dataUrl) return;
    const link = document.createElement("a");
    const dateSlug = new Date().toISOString().slice(0, 10);
    link.download = `${prefix}-${selectedTemplate}-${dateSlug}.png`;
    link.href = dataUrl;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const isCountingDown =
    groupPhotoSession !== null &&
    groupPhotoSession.secondsLeft !== null &&
    groupPhotoSession.secondsLeft > 0;

  return (
    <>
      {/* 1. Synchronized Room-Wide Countdown Overlay */}
      {isCountingDown && (() => {
        const activePose =
          GROUP_PHOTO_POSE_PROMPTS.find((p) => p.id === (groupPhotoSession?.posePrompt || posePrompt)) ||
          GROUP_PHOTO_POSE_PROMPTS[0];
        return (
          <div className="fixed inset-0 z-[120] pointer-events-none flex flex-col items-center justify-between py-12 px-4 bg-black/35 backdrop-blur-[2px] animate-in fade-in duration-200">
            <div className="pointer-events-auto bg-zinc-900/95 border border-emerald-500/40 text-white px-6 py-3 rounded-2xl shadow-2xl flex items-center gap-3">
              <Camera className="w-5 h-5 text-emerald-400 animate-pulse" />
              <div className="text-sm font-medium">
                <span className="font-bold text-emerald-400">
                  {groupPhotoSession?.initiatedByName || "Host"}
                </span>{" "}
                started a Virtual Group Photo! {activePose.instruction}
              </div>
              {!isCameraOn && (
                <button
                  onClick={() => toggleCamera()}
                  className="ml-2 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white flex items-center gap-1.5 transition-colors"
                >
                  <Video className="w-3.5 h-3.5" />
                  Turn On Camera
                </button>
              )}
            </div>

            <div className="flex flex-col items-center justify-center my-auto">
              <div className="w-36 h-36 rounded-full bg-emerald-600/90 border-4 border-white shadow-[0_0_60px_rgba(16,185,129,0.7)] flex items-center justify-center text-white text-7xl font-black tracking-tighter animate-bounce">
                {groupPhotoSession?.secondsLeft}
              </div>
              <p className="mt-4 text-white font-bold text-xl drop-shadow-md flex items-center gap-2">
                <span>{activePose.emoji}</span>
                <span>{activePose.label} — Capturing in {groupPhotoSession?.secondsLeft}…</span>
              </p>
            </div>

            <div />
          </div>
        );
      })()}

      {/* White Shutter Flash (auto-unmounts after 280ms so it never lingers) */}
      {showShutterFlash && (
        <div
          className="fixed inset-0 z-[130] pointer-events-none bg-white/80 transition-opacity duration-300"
          aria-hidden="true"
        />
      )}

      {/* 2. Host & Co-Host Group Photo Studio Modal */}
      {showGroupPhotoModal && isHostOrCoHost && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/75 backdrop-blur-sm p-3 sm:p-4 overflow-y-auto">
          <div className="bg-[var(--mt-bg-elevated,#111827)] border border-[var(--mt-border,#1f2937)] text-[var(--mt-text,#f9fafb)] rounded-2xl max-w-5xl w-full shadow-2xl overflow-hidden flex flex-col max-h-[90dvh] sm:max-h-[92vh]">
            {/* Header */}
            <div className="px-4 py-3.5 sm:px-6 sm:py-4 border-b border-[var(--mt-border,#1f2937)] flex items-start sm:items-center justify-between gap-2 shrink-0">
              <div className="flex items-start sm:items-center gap-3 min-w-0">
                <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-500 shrink-0 mt-0.5 sm:mt-0">
                  <Camera className="w-4 h-4 sm:w-5 sm:h-5" />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                    <h2 className="text-sm sm:text-base font-bold leading-snug">
                      Konn3ct Virtual Group Photo Studio
                    </h2>
                    <span className="text-[10px] sm:text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 whitespace-nowrap">
                      AI Cutout & Scene Compositor
                    </span>
                  </div>
                  <p className="text-[11px] sm:text-xs text-[var(--mt-text-secondary,#9ca3af)] mt-0.5 leading-snug">
                    Capture everyone in a single shared scene — switch templates anytime without retaking.
                  </p>
                </div>
              </div>
              <button
                onClick={() => setShowGroupPhotoModal(false)}
                className="p-2 rounded-lg bg-[var(--mt-bg-control,rgba(255,255,255,0.07))] hover:bg-[var(--mt-bg-control-hover,rgba(255,255,255,0.12))] text-[var(--mt-text-secondary,#9ca3af)] transition-colors shrink-0"
                aria-label="Close Group Photo Studio"
              >
                <X className="w-4 h-4 sm:w-5 sm:h-5" />
              </button>
            </div>

            {/* Body */}
            <div className="p-4 sm:p-6 overflow-y-auto grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6">
              {/* Left Column: Canvas Preview */}
              <div className="lg:col-span-8 flex flex-col gap-3">
                <div className="relative min-h-[230px] sm:min-h-0 sm:aspect-video w-full rounded-xl overflow-hidden bg-zinc-950 border border-[var(--mt-border-strong,#1f2937)] shadow-inner flex items-center justify-center">
                  <canvas
                    ref={previewCanvasRef}
                    className={`w-full h-full object-contain ${cutouts.length > 0 ? "block" : "hidden"}`}
                  />

                  {cutouts.length === 0 && !isProcessingCutouts && (
                    <div className="flex flex-col items-center justify-center text-center p-4 sm:p-8 max-w-md text-white">
                      <div className="w-11 h-11 sm:w-16 sm:h-16 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 mb-2.5 sm:mb-4 shrink-0">
                        <Users className="w-5 h-5 sm:w-8 sm:h-8" />
                      </div>
                      <h3 className="text-sm sm:text-base font-bold text-white mb-1">
                        Ready to Capture ({participants.length} Participant{participants.length === 1 ? "" : "s"})
                      </h3>
                      <p className="text-[11px] sm:text-xs text-zinc-300 mb-3 sm:mb-4 leading-relaxed">
                        Choose a pose prompt for the room, then start a synchronized 3-second countdown or capture current feeds immediately.
                      </p>
                      {isHostOrCoHost && (
                        <div className="flex flex-wrap items-center justify-center gap-1.5 mb-3.5">
                          {GROUP_PHOTO_POSE_PROMPTS.map((p) => {
                            const active = posePrompt === p.id;
                            return (
                              <button
                                key={p.id}
                                type="button"
                                onClick={() => setPosePrompt(p.id)}
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border flex items-center gap-1 transition-all ${
                                  active
                                    ? "bg-emerald-500/25 border-emerald-400 text-emerald-300"
                                    : "bg-zinc-900 border-zinc-700 text-zinc-300 hover:border-zinc-500"
                                }`}
                              >
                                <span>{p.emoji}</span>
                                <span>{p.label}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center justify-center gap-2 sm:gap-3 w-full">
                        {isHostOrCoHost && (
                          <button
                            onClick={() => startGroupPhoto(selectedTemplate, 3, posePrompt)}
                            className="px-3.5 py-2 sm:px-4 sm:py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs flex items-center justify-center gap-2 shadow-lg transition-all"
                          >
                            <Camera className="w-4 h-4 shrink-0" />
                            Start 3s Room Countdown
                          </button>
                        )}
                        <button
                          onClick={() => {
                            playCameraShutterSound();
                            void runSegmentationPipeline(true);
                          }}
                          className="px-3.5 py-2 sm:px-4 sm:py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-white text-xs font-semibold flex items-center justify-center gap-2 transition-all"
                        >
                          <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
                          Instant Capture Now
                        </button>
                      </div>
                    </div>
                  )}

                  {isProcessingCutouts && (
                    <div className="absolute inset-0 bg-black/75 backdrop-blur-sm flex flex-col items-center justify-center gap-3 text-white p-4 text-center">
                      <RefreshCw className="w-8 h-8 text-emerald-400 animate-spin" />
                      <p className="text-xs sm:text-sm font-semibold">
                        Segmenting participants & composing 1080p scene…
                      </p>
                    </div>
                  )}
                </div>

                {/* Action bar under preview */}
                <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {isHostOrCoHost && (
                      <button
                        onClick={() => startGroupPhoto(selectedTemplate, 3, posePrompt)}
                        className="px-3 py-2 sm:px-3.5 rounded-xl bg-[var(--mt-bg-control,rgba(255,255,255,0.07))] hover:bg-[var(--mt-bg-control-hover,rgba(255,255,255,0.12))] border border-[var(--mt-border-strong,#374151)] text-[var(--mt-text,#f9fafb)] text-xs font-semibold flex items-center gap-1.5 sm:gap-2 transition-colors"
                      >
                        <Camera className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                        {cutouts.length > 0 ? "Retake (3s Countdown)" : "3s Room Countdown"}
                      </button>
                    )}
                    <button
                      onClick={() => {
                        playCameraShutterSound();
                        void runSegmentationPipeline(true);
                      }}
                      className="px-3 py-2 sm:px-3.5 rounded-xl bg-[var(--mt-bg-control,rgba(255,255,255,0.07))] hover:bg-[var(--mt-bg-control-hover,rgba(255,255,255,0.12))] border border-[var(--mt-border-strong,#374151)] text-[var(--mt-text,#f9fafb)] text-xs font-semibold flex items-center gap-1.5 sm:gap-2 transition-colors"
                    >
                      <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                      Refresh Feeds
                    </button>
                    {cutouts.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setEnhanceLighting((prev) => !prev)}
                        className={`px-3 py-2 sm:px-3.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 sm:gap-2 transition-colors ${
                          enhanceLighting
                            ? "bg-amber-500/20 border-amber-500 text-amber-600 dark:text-amber-300 shadow-sm"
                            : "bg-[var(--mt-bg-control,rgba(255,255,255,0.07))] hover:bg-[var(--mt-bg-control-hover,rgba(255,255,255,0.12))] border-[var(--mt-border-strong,#374151)] text-[var(--mt-text,#f9fafb)]"
                        }`}
                        title="Harmonize portrait brightness, shadows, and white balance across all participants"
                      >
                        <Sun className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                        {enhanceLighting ? "Studio Lighting: ON" : "Harmonize Lighting"}
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      disabled={!compositeDataUrl}
                      onClick={() => handleDownload(compositeDataUrl)}
                      className="px-3.5 py-2 sm:px-4 rounded-xl bg-[var(--mt-bg-control,rgba(255,255,255,0.07))] hover:bg-[var(--mt-bg-control-hover,rgba(255,255,255,0.12))] disabled:opacity-40 border border-[var(--mt-border-strong,#374151)] text-[var(--mt-text,#f9fafb)] text-xs font-semibold flex items-center gap-1.5 sm:gap-2 transition-colors"
                    >
                      <Download className="w-3.5 h-3.5 shrink-0" />
                      Download HD PNG
                    </button>
                    {isHostOrCoHost && (
                      <button
                        disabled={!compositeDataUrl}
                        onClick={() => {
                          const payloadUrl = shareableDataUrl || compositeDataUrl;
                          if (!payloadUrl) return;
                          shareGroupPhoto(
                            activeSessionId,
                            payloadUrl,
                            selectedTemplate,
                            meetingInfo.roomName
                          );
                        }}
                        className="px-3.5 py-2 sm:px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-1.5 sm:gap-2 shadow-md transition-colors"
                      >
                        <Share2 className="w-3.5 h-3.5 shrink-0" />
                        Share with Everyone
                      </button>
                    )}
                  </div>
                </div>

                {/* Participant Seating & Include / Exclude Manager */}
                {cutouts.length > 0 && (
                  <div className="mt-1 p-3.5 rounded-xl bg-[var(--mt-bg-control,rgba(255,255,255,0.05))] border border-[var(--mt-border,#374151)] flex flex-col gap-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="text-xs font-bold flex items-center gap-1.5">
                          <Users className="w-3.5 h-3.5 text-emerald-500" />
                          Participants & Seating ({visibleCutouts.length} of {cutouts.length} in photo)
                        </span>
                        <p className="text-[11px] text-[var(--mt-text-secondary,#9ca3af)]">
                          Drag or use arrows to rearrange seats, or click × to remove anyone from the shot.
                        </p>
                      </div>

                      {/* Quick Include / Exclude Presets */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          onClick={() => applyFilterPreset("all")}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${
                            activeQuickFilter === "all" && excludedIds.size === 0
                              ? "bg-emerald-500/20 border-emerald-500 text-emerald-600 dark:text-emerald-300"
                              : "bg-[var(--mt-bg-elevated,#1f2937)] border-[var(--mt-border,#374151)] text-[var(--mt-text-secondary,#9ca3af)] hover:text-[var(--mt-text,#fff)]"
                          }`}
                        >
                          Everyone ({cutouts.length})
                        </button>
                        <button
                          onClick={() => applyFilterPreset("hosts")}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border flex items-center gap-1 transition-colors ${
                            activeQuickFilter === "hosts"
                              ? "bg-emerald-500/20 border-emerald-500 text-emerald-600 dark:text-emerald-300"
                              : "bg-[var(--mt-bg-elevated,#1f2937)] border-[var(--mt-border,#374151)] text-[var(--mt-text-secondary,#9ca3af)] hover:text-[var(--mt-text,#fff)]"
                          }`}
                        >
                          <Crown className="w-3 h-3 text-amber-500" />
                          Host & Co-Host Only
                        </button>
                        <button
                          onClick={() => applyFilterPreset("cameras")}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border flex items-center gap-1 transition-colors ${
                            activeQuickFilter === "cameras"
                              ? "bg-emerald-500/20 border-emerald-500 text-emerald-600 dark:text-emerald-300"
                              : "bg-[var(--mt-bg-elevated,#1f2937)] border-[var(--mt-border,#374151)] text-[var(--mt-text-secondary,#9ca3af)] hover:text-[var(--mt-text,#fff)]"
                          }`}
                        >
                          <Video className="w-3 h-3 text-emerald-500" />
                          Camera-On Only
                        </button>
                        {(excludedIds.size > 0 || hasCustomOrder) && (
                          <button
                            onClick={resetSeatingAndFilter}
                            className="px-2 py-1 rounded-lg text-[11px] font-medium text-rose-500 hover:bg-rose-500/10 flex items-center gap-1 transition-colors"
                            title="Reset seating order and restore all participants"
                          >
                            <RotateCcw className="w-3 h-3" />
                            Reset
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Included Participants Strip (Reorderable via Drag & Drop or Arrows) */}
                    <div className="flex items-center gap-2 overflow-x-auto pb-1 chat-menu-scrollbar">
                      {visibleCutouts.map((item, idx) => {
                        const pid = item.participant.participantId;
                        const isHostRole =
                          item.participant.role === "host" || item.participant.role === "co-host";
                        return (
                          <div
                            key={pid}
                            draggable
                            onDragStart={() => setDraggedParticipantId(pid)}
                            onDragOver={(e) => e.preventDefault()}
                            onDrop={() => handleDropParticipant(pid)}
                            className={`shrink-0 w-36 p-2 rounded-xl border bg-[var(--mt-bg-elevated,#1f2937)] flex flex-col gap-1.5 transition-all cursor-grab active:cursor-grabbing ${
                              draggedParticipantId === pid
                                ? "opacity-50 border-emerald-500"
                                : "border-[var(--mt-border,#374151)] hover:border-emerald-500/50"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                                #{idx + 1}
                              </span>
                              <div className="flex items-center gap-0.5">
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={() => moveParticipantOrder(pid, "left")}
                                  className="p-0.5 rounded hover:bg-[var(--mt-bg-control,rgba(255,255,255,0.1))] disabled:opacity-30"
                                  title="Move left / earlier seat"
                                >
                                  <ChevronLeft className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === visibleCutouts.length - 1}
                                  onClick={() => moveParticipantOrder(pid, "right")}
                                  className="p-0.5 rounded hover:bg-[var(--mt-bg-control,rgba(255,255,255,0.1))] disabled:opacity-30"
                                  title="Move right / later seat"
                                >
                                  <ChevronRight className="w-3.5 h-3.5" />
                                </button>
                                {visibleCutouts.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => toggleParticipantIncluded(pid)}
                                    className="p-0.5 rounded text-rose-500 hover:bg-rose-500/15"
                                    title={`Remove ${item.participant.name} from photo`}
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </div>

                            <div className="flex items-center gap-2 min-w-0">
                              {item.participant.frameDataUrl ? (
                                <img
                                  src={item.participant.frameDataUrl}
                                  alt={item.participant.name}
                                  className="w-8 h-8 rounded-lg object-cover border border-emerald-500/30 shrink-0"
                                />
                              ) : (
                                <div className="w-8 h-8 rounded-lg bg-emerald-600/20 border border-emerald-500/30 flex items-center justify-center text-[11px] font-bold text-emerald-500 shrink-0">
                                  {(item.participant.name || "P").slice(0, 2).toUpperCase()}
                                </div>
                              )}
                              <div className="min-w-0 flex-1">
                                <p className="text-xs font-semibold truncate">
                                  {item.participant.name}
                                </p>
                                <p className="text-[10px] text-[var(--mt-text-secondary,#9ca3af)] truncate flex items-center gap-1">
                                  {isHostRole && <Crown className="w-2.5 h-2.5 text-amber-500 shrink-0" />}
                                  {item.participant.role === "host"
                                    ? "Host"
                                    : item.participant.role === "co-host"
                                    ? "Co-Host"
                                    : "Participant"}
                                </p>
                              </div>
                            </div>

                            {/* Per-Participant Cutout Style & Mirror Flip Controls */}
                            <div className="flex items-center justify-between gap-1 pt-1 border-t border-[var(--mt-border,#374151)]">
                              <button
                                type="button"
                                onClick={() => cycleParticipantStyle(pid)}
                                className="px-1.5 py-0.5 rounded bg-[var(--mt-bg-control,rgba(255,255,255,0.07))] hover:bg-emerald-500/15 text-[10px] font-semibold text-[var(--mt-text-secondary,#9ca3af)] hover:text-emerald-500 transition-colors"
                                title="Switch between AI Cutout, Portrait Oval, or Initials Badge"
                              >
                                {participantOverrides[pid]?.style === "oval"
                                  ? "Oval Frame"
                                  : participantOverrides[pid]?.style === "avatar"
                                  ? "Initials"
                                  : "AI Cutout"}
                              </button>
                              <button
                                type="button"
                                onClick={() => toggleParticipantFlip(pid)}
                                className={`p-1 rounded transition-colors ${
                                  participantOverrides[pid]?.flipped
                                    ? "bg-emerald-500/20 text-emerald-500"
                                    : "hover:bg-[var(--mt-bg-control,rgba(255,255,255,0.1))] text-[var(--mt-text-secondary,#9ca3af)]"
                                }`}
                                title="Flip participant horizontally (face inward)"
                              >
                                <FlipHorizontal2 className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* Excluded / Hidden Participants (1-Click Restore) */}
                    {excludedCutouts.length > 0 && (
                      <div className="pt-2 border-t border-[var(--mt-border,#374151)] flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] text-[var(--mt-text-secondary,#9ca3af)] mr-1">
                          Excluded ({excludedCutouts.length}):
                        </span>
                        {excludedCutouts.map((item) => (
                          <button
                            key={item.participant.participantId}
                            type="button"
                            onClick={() => toggleParticipantIncluded(item.participant.participantId)}
                            className="px-2 py-1 rounded-lg bg-[var(--mt-bg-elevated,#1f2937)] hover:bg-emerald-500/15 border border-[var(--mt-border,#374151)] hover:border-emerald-500/40 text-[11px] flex items-center gap-1 transition-colors"
                            title="Click to include back in group photo"
                          >
                            <UserPlus className="w-3 h-3 text-emerald-500" />
                            <span className="truncate max-w-[110px]">{item.participant.name}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Right Column: Scene Template Switcher & Customizations */}
              <div className="lg:col-span-4 flex flex-col gap-4">
                <div>
                  <label className="text-xs font-bold uppercase tracking-wider text-[var(--mt-text-secondary,#9ca3af)] block mb-2.5">
                    Scene Template (Switch Live)
                  </label>
                  <div className="flex flex-col gap-2">
                    {GROUP_PHOTO_TEMPLATES.map((tpl) => {
                      const active = selectedTemplate === tpl.id;
                      return (
                        <button
                          key={tpl.id}
                          onClick={() => setSelectedTemplate(tpl.id)}
                          className={`w-full text-left p-3 rounded-xl border transition-all flex items-start justify-between gap-2 ${
                            active
                              ? "bg-emerald-500/15 border-emerald-500 text-[var(--mt-text,#fff)] shadow-sm"
                              : "bg-[var(--mt-bg-control,rgba(255,255,255,0.05))] hover:bg-[var(--mt-bg-control-hover,rgba(255,255,255,0.1))] border-[var(--mt-border,#374151)] text-[var(--mt-text,#e5e7eb)]"
                          }`}
                        >
                          <div>
                            <div className="text-xs font-bold flex flex-wrap items-center gap-1.5">
                              {tpl.id === "party" && (
                                <PartyPopper className="w-3.5 h-3.5 text-pink-500 shrink-0" />
                              )}
                              <span>{tpl.label}</span>
                              {tpl.badge && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border border-emerald-500/25 font-semibold">
                                  {tpl.badge}
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-[var(--mt-text-secondary,#9ca3af)] mt-0.5 leading-snug">
                              {tpl.description}
                            </p>
                          </div>
                          {active && <Check className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Aspect Ratio & Social Format Switcher */}
                <div className="p-3.5 rounded-xl bg-[var(--mt-bg-control,rgba(255,255,255,0.05))] border border-[var(--mt-border,#374151)] flex flex-col gap-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold flex items-center gap-1.5">
                      <Ratio className="w-3.5 h-3.5 text-emerald-500" />
                      Aspect Ratio & Social Format
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {GROUP_PHOTO_ASPECT_RATIOS.map((ar) => {
                      const active = aspectRatio === ar.id;
                      return (
                        <button
                          key={ar.id}
                          type="button"
                          onClick={() => setAspectRatio(ar.id)}
                          className={`p-2 rounded-lg border text-center transition-all flex flex-col items-center gap-0.5 ${
                            active
                              ? "bg-emerald-500/15 border-emerald-500 text-[var(--mt-text,#fff)]"
                              : "bg-[var(--mt-bg-elevated,#1f2937)] border-[var(--mt-border,#374151)] text-[var(--mt-text-secondary,#9ca3af)] hover:text-[var(--mt-text,#fff)]"
                          }`}
                        >
                          <span className="text-[11px] font-bold">{ar.id}</span>
                          <span className="text-[9px] opacity-80">{ar.badge}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Universal Event Banner, Subtitle / Hashtag & Name Tag Mode */}
                <div className="p-3.5 rounded-xl bg-[var(--mt-bg-control,rgba(255,255,255,0.05))] border border-[var(--mt-border,#374151)] flex flex-col gap-2.5">
                  <span className="text-xs font-semibold flex items-center gap-1.5">
                    <Tag className="w-3.5 h-3.5 text-emerald-500" />
                    Event Banner & Name Tags
                  </span>
                  <input
                    type="text"
                    value={selectedTemplate === "party" ? celebrationText : customHeadlineText}
                    onChange={(e) => {
                      if (selectedTemplate === "party") {
                        setCelebrationText(e.target.value);
                      } else {
                        setCustomHeadlineText(e.target.value);
                      }
                    }}
                    placeholder={
                      selectedTemplate === "party"
                        ? "🎉 Team Celebration! 🎉"
                        : meetingInfo.roomName || "Custom Event Title (optional)"
                    }
                    className="w-full px-3 py-1.5 rounded-lg bg-[var(--mt-bg-input,#111827)] border border-[var(--mt-border,#374151)] text-xs text-[var(--mt-text,#fff)] focus:outline-none focus:border-emerald-500"
                  />
                  <input
                    type="text"
                    value={customSubtitleText}
                    onChange={(e) => setCustomSubtitleText(e.target.value)}
                    placeholder="Subtitle or Hashtag (e.g. #Konn3ctSummit2026)"
                    className="w-full px-3 py-1.5 rounded-lg bg-[var(--mt-bg-input,#111827)] border border-[var(--mt-border,#374151)] text-xs text-[var(--mt-text,#fff)] focus:outline-none focus:border-emerald-500"
                  />
                  <div className="flex items-center justify-between gap-1 pt-0.5">
                    <span className="text-[11px] text-[var(--mt-text-secondary,#9ca3af)]">Name Tags:</span>
                    <div className="flex items-center gap-1">
                      {(
                        [
                          { id: "full", label: "Full Name" },
                          { id: "first_name", label: "First Name" },
                          { id: "hidden", label: "Hidden" },
                        ] as { id: GroupPhotoNameTagMode; label: string }[]
                      ).map((nt) => (
                        <button
                          key={nt.id}
                          type="button"
                          onClick={() => setNameTagMode(nt.id)}
                          className={`px-2 py-1 rounded-md text-[10px] font-semibold border transition-colors ${
                            nameTagMode === nt.id
                              ? "bg-emerald-500/20 border-emerald-500 text-emerald-600 dark:text-emerald-300"
                              : "bg-[var(--mt-bg-elevated,#1f2937)] border-[var(--mt-border,#374151)] text-[var(--mt-text-secondary,#9ca3af)]"
                          }`}
                        >
                          {nt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Custom Background Upload for Studio */}
                <div className="p-3.5 rounded-xl bg-[var(--mt-bg-control,rgba(255,255,255,0.05))] border border-[var(--mt-border,#374151)] flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">Custom Brand Backdrop</span>
                    {customBgImage && (
                      <button
                        onClick={() => {
                          setCustomBgImage(null);
                          setCustomBgName(null);
                        }}
                        className="text-[11px] text-rose-500 hover:underline font-medium"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                  <p className="text-[11px] text-[var(--mt-text-secondary,#9ca3af)]">
                    Upload a company banner or event stage image (16:9 recommended).
                  </p>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handleUploadCustomBg}
                    className="hidden"
                  />
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    className="w-full py-2 px-3 rounded-lg bg-[var(--mt-bg-elevated,#1f2937)] hover:bg-[var(--mt-bg-hover,rgba(255,255,255,0.1))] border border-[var(--mt-border-strong,#374151)] text-[var(--mt-text,#f9fafb)] text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    {customBgName ? `Loaded: ${customBgName}` : "Upload Backdrop Image"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 3. Shared Group Photo Lightbox for Participants */}
      {sharedGroupPhoto && !showGroupPhotoModal && (
        <div className="fixed inset-0 z-[115] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="bg-[var(--mt-bg-elevated,#111827)] border border-[var(--mt-border,#1f2937)] text-[var(--mt-text,#f9fafb)] rounded-2xl max-w-3xl w-full shadow-2xl overflow-hidden flex flex-col">
            <div className="px-5 py-3.5 border-b border-[var(--mt-border,#1f2937)] flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Camera className="w-5 h-5 text-emerald-400" />
                <div>
                  <h3 className="text-sm font-bold">
                    {sharedGroupPhoto.title || "Meeting Group Photograph"}
                  </h3>
                  <p className="text-[11px] text-[var(--mt-text-secondary,#9ca3af)]">
                    Shared by {sharedGroupPhoto.sharedBy || "Host"}
                  </p>
                </div>
              </div>
              <button
                onClick={dismissSharedGroupPhoto}
                className="p-1.5 rounded-lg hover:bg-white/10 text-[var(--mt-text-secondary,#9ca3af)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 bg-zinc-950 flex items-center justify-center">
              <img
                src={sharedGroupPhoto.photoDataUrl}
                alt="Meeting Group Photograph"
                className="max-h-[68vh] w-auto rounded-lg object-contain"
              />
            </div>
            <div className="px-5 py-3.5 border-t border-[var(--mt-border,#1f2937)] flex items-center justify-end gap-2.5">
              <button
                onClick={dismissSharedGroupPhoto}
                className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-semibold"
              >
                Close
              </button>
              <button
                onClick={() =>
                  handleDownload(sharedGroupPhoto.photoDataUrl, "konn3ct-shared-group-photo")
                }
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-2"
              >
                <Download className="w-3.5 h-3.5" />
                Download HD PNG
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
