"use client";

import React, { useEffect, useRef, useState, useCallback } from "react";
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
} from "lucide-react";
import { useMeeting } from "@/lib/meeting-context";
import {
  GROUP_PHOTO_TEMPLATES,
  GroupPhotoTemplateId,
  ParticipantPhotoInput,
  ParticipantCutoutResult,
  captureVideoElementFrame,
  segmentParticipantFrame,
  renderGroupPhotoCanvas,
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
  const [customBgImage, setCustomBgImage] = useState<HTMLImageElement | null>(null);
  const [customBgName, setCustomBgName] = useState<string | null>(null);
  const [cutouts, setCutouts] = useState<ParticipantCutoutResult[]>([]);
  const [isProcessingCutouts, setIsProcessingCutouts] = useState(false);
  const [compositeDataUrl, setCompositeDataUrl] = useState<string | null>(null);
  const [shareableDataUrl, setShareableDataUrl] = useState<string | null>(null);
  const [activeSessionId, setActiveSessionId] = useState<string>(`gp-${Date.now()}`);
  const [showShutterFlash, setShowShutterFlash] = useState(false);

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cutoutCacheRef = useRef<Map<string, { frameKey: string; result: ParticipantCutoutResult }>>(
    new Map()
  );
  const lastFlashedSessionRef = useRef<string | null>(null);

  const isHostOrCoHost = currentUser.role === "host" || currentUser.role === "co-host";

  // Transient 280ms camera shutter flash when countdown finishes — guaranteed to auto-clear
  useEffect(() => {
    if (!groupPhotoSession?.shutterFlash) {
      setShowShutterFlash(false);
      return;
    }
    if (lastFlashedSessionRef.current === groupPhotoSession.sessionId) {
      return;
    }
    lastFlashedSessionRef.current = groupPhotoSession.sessionId;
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
    } catch (err) {
      console.warn("[GroupPhotoModal] Segmentation pipeline error:", err);
    } finally {
      setIsProcessingCutouts(false);
    }
  }, [buildParticipantInputs]);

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

  // Re-composite canvas whenever cutouts, template, celebration text, or custom background changes
  useEffect(() => {
    if (!showGroupPhotoModal || cutouts.length === 0) return;
    const canvas = previewCanvasRef.current || document.createElement("canvas");
    const rendered = renderGroupPhotoCanvas({
      cutouts,
      templateId: selectedTemplate,
      meetingTitle: meetingInfo.roomName || "Konn3ct Meeting",
      customBgImage,
      customBannerText: selectedTemplate === "party" ? celebrationText : undefined,
      targetCanvas: canvas,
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
    cutouts,
    selectedTemplate,
    celebrationText,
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
      {isCountingDown && (
        <div className="fixed inset-0 z-[120] pointer-events-none flex flex-col items-center justify-between py-12 px-4 bg-black/35 backdrop-blur-[2px] animate-in fade-in duration-200">
          <div className="pointer-events-auto bg-zinc-900/95 border border-emerald-500/40 text-white px-6 py-3 rounded-2xl shadow-2xl flex items-center gap-3">
            <Camera className="w-5 h-5 text-emerald-400 animate-pulse" />
            <div className="text-sm font-medium">
              <span className="font-bold text-emerald-400">
                {groupPhotoSession?.initiatedByName || "Host"}
              </span>{" "}
              started a Virtual Group Photo! Look at your camera & smile 📸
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
            <p className="mt-4 text-white font-bold text-xl drop-shadow-md">
              Smile! Capturing in {groupPhotoSession?.secondsLeft}…
            </p>
          </div>

          <div />
        </div>
      )}

      {/* White Shutter Flash (auto-unmounts after 280ms so it never lingers) */}
      {showShutterFlash && (
        <div
          className="fixed inset-0 z-[130] pointer-events-none bg-white/80 transition-opacity duration-300"
          aria-hidden="true"
        />
      )}

      {/* 2. Host Group Photo Studio Modal */}
      {showGroupPhotoModal && (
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
                      <p className="text-[11px] sm:text-xs text-zinc-300 mb-3.5 sm:mb-5 leading-relaxed">
                        Start a synchronized 3-second countdown so everyone in the room can look at their camera and smile, or capture current feeds immediately.
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-2 sm:gap-3 w-full">
                        {isHostOrCoHost && (
                          <button
                            onClick={() => startGroupPhoto(selectedTemplate, 3)}
                            className="px-3.5 py-2 sm:px-4 sm:py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs flex items-center justify-center gap-2 shadow-lg transition-all"
                          >
                            <Camera className="w-4 h-4 shrink-0" />
                            Start 3s Room Countdown
                          </button>
                        )}
                        <button
                          onClick={() => void runSegmentationPipeline(true)}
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
                        onClick={() => startGroupPhoto(selectedTemplate, 3)}
                        className="px-3 py-2 sm:px-3.5 rounded-xl bg-[var(--mt-bg-control,rgba(255,255,255,0.07))] hover:bg-[var(--mt-bg-control-hover,rgba(255,255,255,0.12))] border border-[var(--mt-border-strong,#374151)] text-[var(--mt-text,#f9fafb)] text-xs font-semibold flex items-center gap-1.5 sm:gap-2 transition-colors"
                      >
                        <Camera className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                        {cutouts.length > 0 ? "Retake (3s Countdown)" : "3s Room Countdown"}
                      </button>
                    )}
                    <button
                      onClick={() => void runSegmentationPipeline(true)}
                      className="px-3 py-2 sm:px-3.5 rounded-xl bg-[var(--mt-bg-control,rgba(255,255,255,0.07))] hover:bg-[var(--mt-bg-control-hover,rgba(255,255,255,0.12))] border border-[var(--mt-border-strong,#374151)] text-[var(--mt-text,#f9fafb)] text-xs font-semibold flex items-center gap-1.5 sm:gap-2 transition-colors"
                    >
                      <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                      Refresh Feeds
                    </button>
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

                {/* Party Mode Custom Celebration Headline */}
                {selectedTemplate === "party" && (
                  <div className="p-3.5 rounded-xl bg-pink-500/10 border border-pink-500/30 flex flex-col gap-2">
                    <label className="text-xs font-semibold text-pink-600 dark:text-pink-300 flex items-center gap-1.5">
                      <PartyPopper className="w-3.5 h-3.5" />
                      Party Celebration Banner
                    </label>
                    <input
                      type="text"
                      value={celebrationText}
                      onChange={(e) => setCelebrationText(e.target.value)}
                      placeholder="🎉 Happy Birthday / Milestone Celebration! 🎉"
                      className="w-full px-3 py-1.5 rounded-lg bg-[var(--mt-bg-input,#111827)] border border-pink-500/30 text-xs text-[var(--mt-text,#fff)] focus:outline-none focus:border-pink-400"
                    />
                  </div>
                )}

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
