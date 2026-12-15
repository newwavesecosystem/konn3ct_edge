"use client";

import { useState, useEffect, useRef, useCallback, useMemo, use } from "react";
import { useRouter } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import {
  Download, Share2, Info, MessageSquare, FileText,
  Clock, Calendar, Users, Sun, Moon, X, Copy, Check,
  RotateCcw, RotateCw, RefreshCw, AlertTriangle, Lock, Sparkles, LayoutDashboard, Search
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { apiClient, type User } from "@/lib/api-client";
import { getAppBranding } from "@/lib/branding";

const PLAYBACK_SPEEDS = [0.75, 1, 1.25, 1.5, 2];

function formatDuration(seconds?: number | null): string | null {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return null;
  const totalSecs = Math.round(seconds);
  const hrs = Math.floor(totalSecs / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  const secs = totalSecs % 60;
  if (hrs > 0) return `${hrs}h ${mins}m ${secs}s`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export interface ParsedTranscriptTurn {
  id: string;
  speaker: string;
  timestamp: string;
  text: string;
}

/**
 * Splits raw transcript blobs containing inline "[7:40:25 AM] Speaker Name: text" entries
 * into structured speaker turns and merges consecutive turns by the same speaker.
 */
export function parseTranscriptEntries(entries: any[]): ParsedTranscriptTurn[] {
  const rawTurns: Array<{ speaker: string; timestamp: string; text: string }> = [];
  const turnPattern = /\[(\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?)\]\s*([^:\n\]]+?):\s*/gi;

  for (const entry of entries) {
    const content = typeof entry?.content === "string" ? entry.content.trim() : "";
    if (!content) continue;

    const matches: RegExpMatchArray[] = Array.from(content.matchAll(turnPattern));
    if (matches.length === 0) {
      const fallbackTime = entry?.createdAt
        ? new Date(entry.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        : "";
      rawTurns.push({
        speaker: entry?.speakerName || "Speaker",
        timestamp: fallbackTime,
        text: content,
      });
      continue;
    }

    for (let i = 0; i < matches.length; i++) {
      const match = matches[i];
      const start = (match.index ?? 0) + match[0].length;
      const end = i + 1 < matches.length ? (matches[i + 1].index ?? content.length) : content.length;
      const text = content.slice(start, end).replace(/\s+/g, " ").trim();
      if (!text) continue;
      rawTurns.push({
        timestamp: match[1].trim(),
        speaker: match[2].trim(),
        text,
      });
    }
  }

  // Merge consecutive turns by the same speaker for cleaner readability
  const merged: ParsedTranscriptTurn[] = [];
  for (let i = 0; i < rawTurns.length; i++) {
    const turn = rawTurns[i];
    const prev = merged[merged.length - 1];
    if (prev && prev.speaker.toLowerCase() === turn.speaker.toLowerCase()) {
      prev.text = `${prev.text} ${turn.text}`;
    } else {
      merged.push({
        id: `turn-${i}`,
        speaker: turn.speaker,
        timestamp: turn.timestamp,
        text: turn.text,
      });
    }
  }
  return merged;
}

function renderInlineMarkdown(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={idx} className="font-semibold text-current">{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code key={idx} className="px-1.5 py-0.5 rounded bg-black/15 dark:bg-white/10 text-xs font-mono">
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
      return <em key={idx}>{part.slice(1, -1)}</em>;
    }
    return <span key={idx}>{part}</span>;
  });
}

function FormattedMarkdown({
  content,
  textClass,
  mutedClass,
}: {
  content: string;
  textClass: string;
  mutedClass: string;
}) {
  const lines = content.split(/\r?\n/);
  const blocks: React.ReactNode[] = [];
  let listItems: string[] = [];
  let listType: "ul" | "ol" | null = null;

  const flushList = () => {
    if (listItems.length === 0) return;
    const key = `list-${blocks.length}`;
    if (listType === "ol") {
      blocks.push(
        <ol key={key} className="space-y-1.5 pl-5 list-decimal">
          {listItems.map((item, idx) => (
            <li key={idx} className={`text-sm ${mutedClass} leading-relaxed`}>
              {renderInlineMarkdown(item)}
            </li>
          ))}
        </ol>
      );
    } else {
      blocks.push(
        <ul key={key} className="space-y-1.5">
          {listItems.map((item, idx) => (
            <li key={idx} className={`text-sm ${mutedClass} leading-relaxed flex items-start gap-2`}>
              <span className="text-brand-green mt-1 shrink-0">•</span>
              <span>{renderInlineMarkdown(item)}</span>
            </li>
          ))}
        </ul>
      );
    }
    listItems = [];
    listType = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) {
      flushList();
      continue;
    }

    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      flushList();
      blocks.push(
        <h4 key={`h-${i}`} className={`text-sm sm:text-base font-semibold ${textClass} pt-2 first:pt-0`}>
          {renderInlineMarkdown(headingMatch[2])}
        </h4>
      );
      continue;
    }

    const bulletMatch = line.match(/^[-*•]\s+(.+)$/);
    if (bulletMatch) {
      if (listType === "ol") flushList();
      listType = "ul";
      listItems.push(bulletMatch[1]);
      continue;
    }

    const orderedMatch = line.match(/^\d+\.\s+(.+)$/);
    if (orderedMatch) {
      if (listType === "ul") flushList();
      listType = "ol";
      listItems.push(orderedMatch[1]);
      continue;
    }

    flushList();
    blocks.push(
      <p key={`p-${i}`} className={`text-sm ${mutedClass} leading-relaxed`}>
        {renderInlineMarkdown(line)}
      </p>
    );
  }
  flushList();

  return <div className="space-y-2.5">{blocks}</div>;
}

function parseActionItems(raw: unknown): Array<{ text: string; assignee?: string }> {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw
      .map((item: any) => {
        if (typeof item === "string") return { text: item };
        if (item && typeof item === "object") {
          return {
            text: item.task || item.text || item.description || JSON.stringify(item),
            assignee: item.assignee || item.owner,
          };
        }
        return null;
      })
      .filter(Boolean) as Array<{ text: string; assignee?: string }>;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parseActionItems(parsed);
    } catch {
      // Plain newline-separated text
    }
    return raw
      .split(/\r?\n/)
      .map((line) => line.replace(/^[-•*]\s*/, "").trim())
      .filter(Boolean)
      .map((text) => ({ text }));
  }
  return [];
}

function parseHighlights(raw: unknown): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((h) => (typeof h === "string" ? h : String(h))).filter(Boolean);
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parseHighlights(parsed);
    } catch {
      return raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    }
  }
  return [];
}

export default function RecordingViewerPage({ params }: { params: Promise<{ recordingId: string }> }) {
  const { recordingId } = use(params);
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const branding = getAppBranding();

  const [data, setData] = useState<any>(null);
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoaded, setIsLoaded] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [videoDurationSeconds, setVideoDurationSeconds] = useState<number | null>(null);
  const [transcriptQuery, setTranscriptQuery] = useState<string>("");
  const [isDarkMode, setIsDarkMode] = useState(true);
  const [drawerTab, setDrawerTab] = useState<"chat" | "transcript" | null>(null);
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);

  const loadData = useCallback(async (showSpinner = false) => {
    if (showSpinner) setIsRefreshing(true);
    try {
      const details = await apiClient.recordings.getDetails(recordingId);
      setData(details);
      setError(null);
      setPlaybackError(null);
    } catch (err: any) {
      setError(err?.message || "Failed to load recording");
    } finally {
      setIsLoaded(true);
      if (showSpinner) setIsRefreshing(false);
    }
  }, [recordingId]);

  useEffect(() => {
    void loadData(false);
    apiClient.auth.getMe().then((u) => setCurrentUser(u)).catch(() => setCurrentUser(null));
  }, [loadData]);

  useEffect(() => {
    if (typeof document !== "undefined" && data?.recording?.title) {
      document.title = `${data.recording.title} | ${branding.appName}`;
    }
  }, [data?.recording?.title, branding.appName]);

  const handleSpeedChange = (speed: number) => {
    setPlaybackRate(speed);
    if (videoRef.current) {
      videoRef.current.playbackRate = speed;
    }
  };

  const handleSkip = (deltaSeconds: number) => {
    if (!videoRef.current) return;
    const next = Math.max(0, Math.min(videoRef.current.duration || Infinity, videoRef.current.currentTime + deltaSeconds));
    videoRef.current.currentTime = next;
  };

  const handleCopyShareLink = async () => {
    if (typeof window === "undefined") return;
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback ignored if clipboard blocked
    }
  };

  const handleSignIn = () => {
    router.push(`/login?redirect=${encodeURIComponent(`/recordings/${recordingId}`)}`);
  };

  const handleDownloadRecording = async () => {
    const rec = data?.recording;
    const directDownloadUrl: string | undefined = data?.downloadUrl || rec?.downloadUrl;
    const fallbackMediaUrl: string | undefined = rec?.url;
    const safeName = ((rec?.title || recordingId || "recording") as string)
      .replace(/[<>:"/\\|?*\x00-\x1F]+/g, "")
      .replace(/\s+/g, "_")
      .slice(0, 100);
    const filename = safeName.toLowerCase().endsWith(".mp4") ? safeName : `${safeName || "recording"}.mp4`;

    // Preferred path: S3 presigned URL with ResponseContentDisposition=attachment triggers
    // an instant native browser download without opening a new tab or buffering into RAM.
    if (directDownloadUrl) {
      const link = document.createElement("a");
      link.href = directDownloadUrl;
      link.download = filename;
      link.rel = "noopener noreferrer";
      document.body.appendChild(link);
      link.click();
      link.remove();
      return;
    }

    if (!fallbackMediaUrl) return;
    setIsDownloading(true);
    try {
      const res = await fetch(fallbackMediaUrl);
      if (!res.ok) throw new Error("Download failed");
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
    } catch {
      const link = document.createElement("a");
      link.href = fallbackMediaUrl;
      link.download = filename;
      link.rel = "noopener noreferrer";
      document.body.appendChild(link);
      link.click();
      link.remove();
    } finally {
      setIsDownloading(false);
    }
  };

  const recording = data?.recording;
  const summary = data?.summary;
  const chatMessages: any[] = Array.isArray(data?.chatMessages) ? data.chatMessages : [];
  const transcriptions: any[] = Array.isArray(data?.transcriptions) ? data.transcriptions : [];
  const parsedTranscriptTurns = useMemo(() => parseTranscriptEntries(transcriptions), [transcriptions]);
  const filteredTranscriptTurns = useMemo(() => {
    const q = transcriptQuery.trim().toLowerCase();
    if (!q) return parsedTranscriptTurns;
    return parsedTranscriptTurns.filter(
      (t) => t.speaker.toLowerCase().includes(q) || t.text.toLowerCase().includes(q)
    );
  }, [parsedTranscriptTurns, transcriptQuery]);

  const fallbackTimestampDuration = useMemo(() => {
    if (recording?.startedAt && recording?.endedAt) {
      const diff = (new Date(recording.endedAt).getTime() - new Date(recording.startedAt).getTime()) / 1000;
      return diff > 0 ? diff : null;
    }
    if (recording?.createdAt && recording?.endedAt) {
      const diff = (new Date(recording.endedAt).getTime() - new Date(recording.createdAt).getTime()) / 1000;
      return diff > 0 ? diff : null;
    }
    return null;
  }, [recording?.startedAt, recording?.createdAt, recording?.endedAt]);

  const effectiveDurationLabel = formatDuration(
    videoDurationSeconds || (recording?.duration > 0 ? recording.duration : fallbackTimestampDuration)
  );

  if (!isLoaded) {
    return (
      <div className={`min-h-screen ${isDarkMode ? "bg-[#0A0A0A]" : "bg-[#F8FAFC]"} flex items-center justify-center transition-colors duration-500`}>
        <div className="w-12 h-12 border-4 border-brand-green/30 border-t-brand-green rounded-full animate-spin" />
      </div>
    );
  }

  if (error) {
    const isNotFound = /not found/i.test(error);
    const isPaymentRequired = /payment/i.test(error);
    const heading = isNotFound
      ? "Recording Not Found"
      : isPaymentRequired
        ? "Paid Recording"
        : "Access Denied";

    return (
      <div className={`min-h-screen ${isDarkMode ? "bg-[#0A0A0A]" : "bg-[#F8FAFC]"} flex flex-col items-center justify-center px-6 text-center transition-colors duration-500`}>
        <div className={`mb-4 p-4 rounded-2xl ${isPaymentRequired ? "bg-amber-500/15 text-amber-500" : "bg-red-500/15 text-red-500"}`}>
          {isPaymentRequired ? <Lock className="w-10 h-10" /> : <Info className="w-10 h-10" />}
        </div>
        <h2 className={`text-xl font-bold ${isDarkMode ? "text-white" : "text-slate-900"} mb-2`}>{heading}</h2>
        <p className={`${isDarkMode ? "text-white/60" : "text-slate-500"} mb-6 max-w-md`}>{error}</p>
        <div className="flex items-center gap-3">
          {/* {!currentUser ? (
            <Button onClick={handleSignIn} className="bg-brand-green hover:bg-[#287854] text-white rounded-xl h-10 px-6">
              Sign In
            </Button>
          ) : (
            <Button onClick={() => router.push("/dashboard/recordings")} className="bg-brand-green hover:bg-[#287854] text-white rounded-xl h-10 px-6">
              Go to Recordings
            </Button>
          )} */}
          <Button
            onClick={() => void loadData(true)}
            variant="outline"
            className={`rounded-xl h-10 px-5 ${isDarkMode ? "border-white/15 text-white hover:bg-white/10" : "border-slate-300 text-slate-800 hover:bg-slate-100"}`}
          >
            <RefreshCw className={`w-4 h-4 mr-2 ${isRefreshing ? "animate-spin" : ""}`} />
            Retry
          </Button>
        </div>
      </div>
    );
  }

  const actionItems = parseActionItems(summary?.actionItems);
  const highlights = parseHighlights(summary?.highlights);
  const isCompleted = !recording?.status || ["completed", "partial", "degraded"].includes(recording.status);
  const isPartialOrDegraded = recording?.status === "partial" || recording?.status === "degraded";
  const isFailed = recording?.status === "failed";
  const canPlayVideo = isCompleted && Boolean(recording?.url) && !playbackError;

  // Theme variables
  const theme = {
    bg: isDarkMode ? "bg-[#0A0A0A]" : "bg-[#F8FAFC]",
    text: isDarkMode ? "text-white" : "text-slate-900",
    textMuted: isDarkMode ? "text-white/60" : "text-slate-500",
    textSubtle: isDarkMode ? "text-white/40" : "text-slate-400",
    border: isDarkMode ? "border-white/10" : "border-slate-200",
    cardBg: isDarkMode ? "bg-white/[0.02]" : "bg-white",
    navBg: isDarkMode ? "from-black/80" : "from-[#F8FAFC]/90",
    iconBg: isDarkMode ? "bg-white/5" : "bg-slate-100",
    hoverIconBg: isDarkMode ? "hover:bg-white/10" : "hover:bg-slate-200",
    cardShadow: isDarkMode ? "shadow-none" : "shadow-sm",
  };

  return (
    <div className={`min-h-screen ${theme.bg} ${theme.text} selection:bg-brand-green/30 font-sans transition-colors duration-500`}>
      {/* Top Navigation */}
      <nav className={`fixed top-0 w-full z-50 bg-gradient-to-b ${theme.navBg} to-transparent p-4 sm:p-6 flex justify-between items-center transition-colors duration-500`}>
        <div className="flex items-center gap-3 sm:gap-4 min-w-0">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={branding.logoPath}
            alt={branding.logoAlt}
            data-testid="recording-brand-logo"
            className="w-10 h-10 rounded-xl object-contain shrink-0 shadow-sm"
          />
          <div className="hidden sm:block min-w-0">
            <p className={`text-xs ${theme.textMuted} font-medium tracking-wider uppercase`}>Recording Playback</p>
            <p className="text-sm font-semibold truncate max-w-[260px]">
              {recording?.title || recording?.room?.name || recordingId}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <button
            type="button"
            aria-label={isDarkMode ? "Switch to light mode" : "Switch to dark mode"}
            onClick={() => setIsDarkMode(!isDarkMode)}
            className={`w-10 h-10 rounded-xl flex items-center justify-center ${theme.iconBg} ${theme.hoverIconBg} transition-colors`}
          >
            {isDarkMode ? <Sun className="w-5 h-5 text-white/80" /> : <Moon className="w-5 h-5 text-slate-700" />}
          </button>
          <Button
            onClick={() => setIsShareModalOpen(true)}
            variant="outline"
            className={`${theme.iconBg} ${theme.border} ${theme.hoverIconBg} ${isDarkMode ? "hover:text-white text-white" : "hover:text-slate-900 text-slate-800"} rounded-xl h-10 px-4 backdrop-blur-md transition-colors`}
          >
            <Share2 className="w-4 h-4 mr-2" /> Share
          </Button>
          {currentUser ? (
            <Button
              onClick={() => router.push("/dashboard/recordings")}
              className="bg-brand-green hover:bg-[#287854] text-white rounded-xl h-10 px-4 shadow-[0_4px_14px_rgba(32,116,80,0.4)] transition-all"
            >
              <LayoutDashboard className="w-4 h-4 mr-2" /> Dashboard
            </Button>
          ) : (
            <Button
              onClick={handleSignIn}
              className="bg-brand-green hover:bg-[#287854] text-white rounded-xl h-10 px-4 shadow-[0_4px_14px_rgba(32,116,80,0.4)] transition-all"
            >
              Sign In
            </Button>
          )}
        </div>
      </nav>

      {/* Main Content Layout */}
      <main className="max-w-[1600px] mx-auto pt-24 pb-12 px-4 sm:px-6 lg:px-8 grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Video Column */}
        <div className="lg:col-span-2 space-y-6">
          {isPartialOrDegraded && (
            <div
              role="alert"
              data-testid="recording-completeness-banner"
              className="flex items-start gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-amber-200"
            >
              <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div className="text-sm">
                <p className="font-semibold text-amber-300">
                  {recording?.status === "partial"
                    ? "Partial Recording — Some intervals were not captured"
                    : "Degraded Recording — Quality warnings detected"}
                </p>
                <p className="text-xs text-amber-200/80 mt-0.5">
                  {typeof (recording as any)?.coveragePercent === "number"
                    ? `Captured ${(recording as any).coveragePercent}% of expected meeting duration`
                    : "Some segments may be missing or affected by network/recorder recovery"}
                  {Array.isArray((recording as any)?.missingIntervals) &&
                  (recording as any).missingIntervals.length > 0
                    ? ` (${(recording as any).missingIntervals.length} missing interval${(recording as any).missingIntervals.length === 1 ? "" : "s"}).`
                    : "."}
                </p>
              </div>
            </div>
          )}
          {/* Video Player Container */}
          <div
            className={`relative w-full aspect-video bg-black rounded-3xl overflow-hidden shadow-2xl ring-1 ${isDarkMode ? "ring-white/10" : "ring-black/5"} group`}
          >
            {canPlayVideo ? (
              <video
                ref={videoRef}
                data-testid="recording-video-player"
                src={recording.url}
                controls
                playsInline
                preload="metadata"
                className="w-full h-full object-contain"
                crossOrigin="anonymous"
                onLoadedMetadata={() => {
                  if (videoRef.current) {
                    videoRef.current.playbackRate = playbackRate;
                    if (Number.isFinite(videoRef.current.duration) && videoRef.current.duration > 0) {
                      setVideoDurationSeconds(videoRef.current.duration);
                    }
                  }
                }}
                onError={() => {
                  setPlaybackError("Video playback failed or the temporary media link expired.");
                }}
              />
            ) : playbackError ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center gap-3">
                <AlertTriangle className="w-10 h-10 text-amber-400" />
                <p className="text-white font-semibold">Unable to Play Video</p>
                <p className="text-white/60 text-sm max-w-md">{playbackError}</p>
                <Button
                  onClick={() => void loadData(true)}
                  disabled={isRefreshing}
                  className="bg-brand-green hover:bg-[#287854] text-white rounded-xl h-10 px-5 mt-1"
                >
                  <RefreshCw className={`w-4 h-4 mr-2 ${isRefreshing ? "animate-spin" : ""}`} />
                  Refresh Video Link
                </Button>
              </div>
            ) : isFailed ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center gap-2">
                <AlertTriangle className="w-10 h-10 text-red-400" />
                <p className="text-white font-semibold">Recording Failed</p>
                <p className="text-white/60 text-sm max-w-md">
                  {recording?.failureReason || "This recording could not be finalized."}
                </p>
              </div>
            ) : (
              <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center gap-3">
                <div className="w-10 h-10 border-4 border-brand-green/30 border-t-brand-green rounded-full animate-spin" />
                <p className="text-white/80 font-medium">
                  Video is still {recording?.status || "processing"}...
                </p>
                <Button
                  onClick={() => void loadData(true)}
                  disabled={isRefreshing}
                  variant="outline"
                  className="border-white/20 text-white hover:bg-white/10 rounded-xl h-9 px-4 text-xs"
                >
                  <RefreshCw className={`w-3.5 h-3.5 mr-2 ${isRefreshing ? "animate-spin" : ""}`} />
                  Check Status
                </Button>
              </div>
            )}
          </div>

          {/* Quick Player Controls Bar (Skip & Playback Speed) */}
          {canPlayVideo && (
            <div className={`flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-2xl ${theme.cardBg} border ${theme.border} ${theme.cardShadow}`}>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleSkip(-10)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium ${theme.iconBg} ${theme.hoverIconBg} ${theme.text} transition-colors`}
                >
                  <RotateCcw className="w-3.5 h-3.5" /> -10s
                </button>
                <button
                  type="button"
                  onClick={() => handleSkip(10)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium ${theme.iconBg} ${theme.hoverIconBg} ${theme.text} transition-colors`}
                >
                  +10s <RotateCw className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex items-center gap-1.5">
                <span className={`text-xs ${theme.textMuted} mr-1`}>Speed:</span>
                {PLAYBACK_SPEEDS.map((speed) => (
                  <button
                    key={speed}
                    type="button"
                    onClick={() => handleSpeedChange(speed)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors ${
                      playbackRate === speed
                        ? "bg-brand-green text-white"
                        : `${theme.iconBg} ${theme.hoverIconBg} ${theme.textMuted}`
                    }`}
                  >
                    {speed}x
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Details Section */}
          <div className="space-y-6">
            <div>
              <h1 className={`text-2xl sm:text-4xl font-extrabold ${theme.text} tracking-tight mb-4`}>
                {recording?.title || "Recording"}
              </h1>

              <div className={`flex flex-wrap items-center gap-3 text-sm ${theme.textMuted} font-medium`}>
                <div className={`flex items-center gap-1.5 ${theme.iconBg} px-3 py-1.5 rounded-lg border ${theme.border}`}>
                  <Calendar className="w-4 h-4" />{" "}
                  {recording?.createdAt ? new Date(recording.createdAt).toLocaleDateString() : "N/A"}
                </div>
                {effectiveDurationLabel && (
                  <div className={`flex items-center gap-1.5 ${theme.iconBg} px-3 py-1.5 rounded-lg border ${theme.border}`}>
                    <Clock className="w-4 h-4" /> {effectiveDurationLabel}
                  </div>
                )}
                <div className={`flex items-center gap-1.5 ${theme.iconBg} px-3 py-1.5 rounded-lg border ${theme.border}`}>
                  <Users className="w-4 h-4" /> {recording?.room?.name || "N/A"}
                </div>
                <div className={`flex items-center gap-1.5 ${theme.iconBg} px-3 py-1.5 rounded-lg border ${theme.border}`}>
                  <span className="w-2 h-2 rounded-full bg-brand-green" />
                  Hosted by {recording?.owner?.name || recording?.owner?.email || "Unknown"}
                </div>
              </div>
            </div>

            {/* AI Summary & Highlights */}
            <div className={`p-6 rounded-2xl ${theme.cardBg} border ${theme.border} ${theme.cardShadow} space-y-5`}>
              <div>
                <h3 className={`text-lg font-semibold mb-3 flex items-center gap-2 ${theme.text}`}>
                  <Info className="w-5 h-5 text-brand-green" /> Summary
                </h3>
                {summary?.summary ? (
                  <FormattedMarkdown content={summary.summary} textClass={theme.text} mutedClass={theme.textMuted} />
                ) : (
                  <p className={`text-sm ${theme.textMuted}`}>No AI summary available for this recording.</p>
                )}
              </div>

              {highlights.length > 0 && (
                <div className={`pt-4 border-t ${theme.border}`}>
                  <h4 className={`text-sm font-semibold mb-2.5 flex items-center gap-2 ${theme.text}`}>
                    <Sparkles className="w-4 h-4 text-brand-green" /> Key Highlights
                  </h4>
                  <ul className="space-y-1.5">
                    {highlights.map((item, idx) => (
                      <li key={idx} className={`text-sm ${theme.textMuted} flex items-start gap-2`}>
                        <span className="text-brand-green mt-0.5">•</span>
                        <span>{renderInlineMarkdown(item)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {summary?.minutes && (
                <div className={`pt-4 border-t ${theme.border}`}>
                  <h4 className={`text-sm font-semibold mb-3 flex items-center gap-2 ${theme.text}`}>
                    <FileText className="w-4 h-4 text-brand-green" /> Meeting Minutes
                  </h4>
                  <FormattedMarkdown content={summary.minutes} textClass={theme.text} mutedClass={theme.textMuted} />
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Sidebar Column */}
        <div className="space-y-6">
          {/* Action Cards */}
          <div className={`p-6 rounded-3xl ${theme.cardBg} border ${theme.border} backdrop-blur-md ${theme.cardShadow}`}>
            <h3 className={`text-lg font-semibold mb-4 ${theme.text}`}>Recording Options</h3>
            <div className="space-y-3">
              <Button
                disabled={(!data?.downloadUrl && !recording?.downloadUrl && !recording?.url) || isDownloading}
                onClick={() => void handleDownloadRecording()}
                className={`w-full h-12 ${theme.iconBg} ${theme.hoverIconBg} ${theme.text} justify-start px-4 border ${theme.border} rounded-xl transition-all shadow-none disabled:opacity-40`}
              >
                <Download className="w-4 h-4 mr-3 text-brand-green" />
                {isDownloading ? "Downloading..." : "Download Recording"}
              </Button>
              <Button
                onClick={() => setDrawerTab("chat")}
                className={`w-full h-12 ${theme.iconBg} ${theme.hoverIconBg} ${theme.text} justify-start px-4 border ${theme.border} rounded-xl transition-all shadow-none`}
              >
                <MessageSquare className="w-4 h-4 mr-3 text-brand-green" /> View Meeting Chat ({chatMessages.length})
              </Button>
              <Button
                onClick={() => setDrawerTab("transcript")}
                className={`w-full h-12 ${theme.iconBg} ${theme.hoverIconBg} ${theme.text} justify-start px-4 border ${theme.border} rounded-xl transition-all shadow-none`}
              >
                <FileText className="w-4 h-4 mr-3 text-brand-green" /> View Transcript ({parsedTranscriptTurns.length})
              </Button>
            </div>
          </div>

          {/* Action Items */}
          <div className={`p-6 rounded-3xl ${theme.cardBg} border ${theme.border} backdrop-blur-md ${theme.cardShadow}`}>
            <h3 className={`text-lg font-semibold mb-4 ${theme.text}`}>Action Items</h3>
            {actionItems.length > 0 ? (
              <ul className="space-y-2.5">
                {actionItems.map((item, idx) => (
                  <li
                    key={idx}
                    className={`text-sm ${theme.textMuted} flex items-start gap-2.5 p-2.5 rounded-xl ${theme.iconBg}`}
                  >
                    <span className="text-brand-green font-bold mt-0.5">•</span>
                    <div className="min-w-0">
                      {item.assignee && (
                        <span className="text-xs font-semibold text-brand-green block mb-0.5">
                          {item.assignee}
                        </span>
                      )}
                      <span>{item.text}</span>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={`text-sm ${theme.textMuted}`}>No action items available.</p>
            )}
          </div>
        </div>
      </main>

      {/* Chat & Transcript Drawer Overlay */}
      <AnimatePresence>
        {drawerTab && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 bg-black/30 backdrop-blur-sm z-40"
              onClick={() => setDrawerTab(null)}
            />
            <motion.div
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={{ type: "spring", stiffness: 300, damping: 30 }}
              className={`fixed right-0 top-0 h-full w-full max-w-[420px] z-50 ${theme.bg} border-l ${theme.border} shadow-2xl flex flex-col`}
            >
              <div className={`p-5 border-b ${theme.border} flex items-center justify-between gap-2`}>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setDrawerTab("chat")}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                      drawerTab === "chat"
                        ? "bg-brand-green text-white"
                        : `${theme.iconBg} ${theme.textMuted}`
                    }`}
                  >
                    Chat ({chatMessages.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setDrawerTab("transcript")}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                      drawerTab === "transcript"
                        ? "bg-brand-green text-white"
                        : `${theme.iconBg} ${theme.textMuted}`
                    }`}
                  >
                    Transcript ({parsedTranscriptTurns.length})
                  </button>
                </div>
                <button
                  type="button"
                  aria-label="Close drawer"
                  onClick={() => setDrawerTab(null)}
                  className={`p-2 rounded-lg ${theme.hoverIconBg} ${theme.textMuted} transition-colors`}
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-6 space-y-5">
                {drawerTab === "chat" ? (
                  chatMessages.length > 0 ? (
                    chatMessages.map((msg: any, i: number) => (
                      <div key={msg.id || i} className="flex gap-3">
                        <div className="w-9 h-9 rounded-full bg-brand-green/20 flex items-center justify-center font-bold text-brand-green shrink-0 text-sm">
                          {msg.senderName?.charAt(0)?.toUpperCase() || "U"}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-baseline justify-between mb-1 gap-2">
                            <span className={`font-semibold text-sm truncate ${theme.text}`}>{msg.senderName}</span>
                            <span className={`text-xs shrink-0 ${theme.textSubtle}`}>
                              {msg.createdAt ? new Date(msg.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : ""}
                            </span>
                          </div>
                          <p className={`text-sm ${theme.textMuted} leading-relaxed ${isDarkMode ? "bg-white/5" : "bg-black/5"} p-3 rounded-xl rounded-tl-none break-words`}>
                            {msg.content}
                          </p>
                        </div>
                      </div>
                    ))
                  ) : (
                    <p className={`text-sm ${theme.textMuted} text-center mt-10`}>
                      No chat messages found for this meeting.
                    </p>
                  )
                ) : parsedTranscriptTurns.length > 0 ? (
                  <div className="space-y-4">
                    <div className="relative">
                      <Search className={`w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 ${theme.textSubtle}`} />
                      <input
                        type="text"
                        value={transcriptQuery}
                        onChange={(e) => setTranscriptQuery(e.target.value)}
                        placeholder="Search transcript or speaker..."
                        className={`w-full pl-9 pr-3 py-2 rounded-xl border text-xs outline-none ${
                          isDarkMode
                            ? "bg-white/5 border-white/10 text-white placeholder:text-white/40"
                            : "bg-slate-50 border-slate-200 text-slate-900 placeholder:text-slate-400"
                        }`}
                      />
                    </div>

                    {filteredTranscriptTurns.length > 0 ? (
                      filteredTranscriptTurns.map((turn) => (
                        <div key={turn.id} className="flex gap-3">
                          <div className="w-8 h-8 rounded-full bg-brand-green/20 flex items-center justify-center font-bold text-brand-green shrink-0 text-xs mt-0.5">
                            {turn.speaker.charAt(0).toUpperCase()}
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between gap-2 mb-1">
                              <span className={`text-xs font-semibold truncate ${theme.text}`}>
                                {turn.speaker}
                              </span>
                              {turn.timestamp && (
                                <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${theme.iconBg} ${theme.textSubtle} shrink-0`}>
                                  {turn.timestamp}
                                </span>
                              )}
                            </div>
                            <p className={`text-sm ${theme.textMuted} leading-relaxed break-words`}>
                              {turn.text}
                            </p>
                          </div>
                        </div>
                      ))
                    ) : (
                      <p className={`text-sm ${theme.textMuted} text-center mt-8`}>
                        No transcript lines match &ldquo;{transcriptQuery}&rdquo;.
                      </p>
                    )}
                  </div>
                ) : (
                  <p className={`text-sm ${theme.textMuted} text-center mt-10`}>
                    No transcript available for this recording.
                  </p>
                )}
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* Share Link Modal */}
      <Modal
        isOpen={isShareModalOpen}
        onClose={() => setIsShareModalOpen(false)}
        className={isDarkMode ? "bg-[#111] border-white/10" : "bg-white border-slate-200"}
      >
        <div className="flex flex-col gap-6">
          <div>
            <h2 className={`text-xl font-bold ${isDarkMode ? "text-white" : "text-slate-900"}`}>Share Recording</h2>
            <p className={`text-sm ${isDarkMode ? "text-white/60" : "text-slate-500"} mt-1`}>
              Copy the link below to share this recording playback page.
            </p>
          </div>

          <div className={`p-4 rounded-xl border ${isDarkMode ? "border-white/10 bg-white/[0.02]" : "border-slate-200 bg-slate-50"} space-y-3`}>
            <div className="flex gap-2">
              <input
                aria-label="Recording playback link"
                value={typeof window !== "undefined" ? window.location.href : ""}
                readOnly
                className={`flex-1 px-4 py-2 rounded-xl border outline-none text-sm ${isDarkMode ? "bg-black/20 text-white border-white/10" : "bg-white text-slate-900 border-slate-200"}`}
              />
              <Button
                onClick={handleCopyShareLink}
                className="h-10 bg-brand-green hover:bg-[#287854] shrink-0 text-white rounded-xl px-4"
              >
                {copied ? <Check className="w-4 h-4 mr-2" /> : <Copy className="w-4 h-4 mr-2" />}
                {copied ? "Copied!" : "Copy"}
              </Button>
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );
}
