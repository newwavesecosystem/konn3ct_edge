"use client";

import React, { useState } from "react";
import { AlertTriangle, Volume2, MicOff, X } from "lucide-react";
import type { AudioFaultDiagnosis } from "@/lib/audio-fault-discriminator";

interface AudioHealthBannerProps {
  diagnosis: AudioFaultDiagnosis;
  onResumeAudio: () => Promise<void> | void;
}

export function AudioHealthBanner({ diagnosis, onResumeAudio }: AudioHealthBannerProps) {
  const [dismissedDomain, setDismissedDomain] = useState<string | null>(null);

  if (diagnosis.domain === "HEALTHY") {
    return null;
  }

  // Never allow dismissing critical autoplay/suspension prompt; allow dismissing non-critical warnings
  if (!diagnosis.needsResumeAudio && dismissedDomain === diagnosis.domain) {
    return null;
  }

  // HARDWARE_OS_PERMISSION is already handled by MicIssueDialog + micError banner
  if (diagnosis.domain === "HARDWARE_OS_PERMISSION") {
    return null;
  }

  const isCritical = diagnosis.severity === "critical";

  return (
    <div
      role="alert"
      data-testid="audio-health-banner"
      data-fault-domain={diagnosis.domain}
      className={`shrink-0 z-50 px-4 py-2.5 text-sm flex items-center justify-between gap-3 ${
        diagnosis.needsResumeAudio
          ? "bg-amber-500 text-slate-950 font-medium"
          : isCritical
            ? "bg-red-600 text-white font-medium"
            : "bg-amber-600/95 text-white font-medium"
      }`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        {diagnosis.needsResumeAudio ? (
          <Volume2 className="w-4 h-4 shrink-0" />
        ) : diagnosis.isUnmutedButSilent ? (
          <MicOff className="w-4 h-4 shrink-0" />
        ) : (
          <AlertTriangle className="w-4 h-4 shrink-0" />
        )}
        <div className="min-w-0">
          <span className="font-semibold">{diagnosis.title}: </span>
          <span className="opacity-95">{diagnosis.message}</span>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {diagnosis.needsResumeAudio && (
          <button
            type="button"
            data-testid="resume-audio-button"
            onClick={() => void onResumeAudio()}
            className="bg-slate-950 text-white hover:bg-slate-800 px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors shadow-sm"
          >
            {diagnosis.actionLabel || "Resume Audio"}
          </button>
        )}
        {!diagnosis.needsResumeAudio && (
          <button
            type="button"
            aria-label="Dismiss audio warning"
            onClick={() => setDismissedDomain(diagnosis.domain)}
            className="p-1 rounded hover:bg-black/15 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>
    </div>
  );
}
