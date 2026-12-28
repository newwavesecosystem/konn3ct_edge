"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useMeeting } from "@/lib/meeting-context";
import {
  AudioElementSnapshot,
  AudioFaultDiagnosis,
  classifyAudioFault,
  countUnmutedRemoteAudioSources,
} from "@/lib/audio-fault-discriminator";
import { getOrCreateSessionCorrelationId } from "@/lib/session-correlation";

export interface SelectedIcePathInfo {
  localCandidateType: string;
  remoteCandidateType: string;
  protocol: string;
  relayProtocol?: string;
}

export interface AudioHealthDiagnosticsState {
  diagnosis: AudioFaultDiagnosis;
  audioElements: AudioElementSnapshot[];
  audioContextState: AudioContextState | "unknown";
  outboundAudioPacketsDelta: number;
  inboundAudioPacketsDelta: number;
  icePath: SelectedIcePathInfo | null;
  sessionCorrelationId: string;
  resumeAudio: () => Promise<void>;
}

const HEALTHY_DEFAULT: AudioFaultDiagnosis = {
  domain: "HEALTHY",
  severity: "none",
  title: "Audio healthy",
  message: "",
  isUnmutedButSilent: false,
  isAudioRtpDead: false,
  needsResumeAudio: false,
};

function readAudioElementsFromDom(): AudioElementSnapshot[] {
  if (typeof document === "undefined") return [];
  const els = Array.from(
    document.querySelectorAll<HTMLAudioElement>('audio[data-participant-audio="true"]')
  );
  return els.map((el, idx) => {
    const stream = el.srcObject instanceof MediaStream ? el.srcObject : null;
    const hasLiveTrack = Boolean(
      stream && stream.getAudioTracks().some((t) => t.readyState === "live" && t.enabled)
    );
    return {
      id: el.getAttribute("data-participant-id") || `audio-${idx}`,
      paused: el.paused,
      readyState: el.readyState,
      muted: el.muted,
      volume: el.volume,
      hasLiveTrack,
      errorCode: el.error ? el.error.code : null,
    };
  });
}

function extractSelectedIcePath(stats: RTCStatsReport | null): SelectedIcePathInfo | null {
  if (!stats) return null;
  let succeededPair: any = null;
  const localCandidates = new Map<string, any>();
  const remoteCandidates = new Map<string, any>();

  stats.forEach((report: any) => {
    if (report.type === "local-candidate") localCandidates.set(report.id, report);
    if (report.type === "remote-candidate") remoteCandidates.set(report.id, report);
    if (
      report.type === "candidate-pair" &&
      (report.nominated || report.selected) &&
      report.state === "succeeded"
    ) {
      succeededPair = report;
    }
  });

  if (!succeededPair) return null;
  const local = localCandidates.get(succeededPair.localCandidateId);
  const remote = remoteCandidates.get(succeededPair.remoteCandidateId);
  return {
    localCandidateType: local?.candidateType || "unknown",
    remoteCandidateType: remote?.candidateType || "unknown",
    protocol: local?.protocol || remote?.protocol || "unknown",
    relayProtocol: local?.relayProtocol || undefined,
  };
}

/**
 * Read-only audio & ICE health diagnostics hook per STD-RTC v1.2 (RTC12-AUD / RTC12-CON).
 * Never mutates WebRTC producers, tracks, or autoplay unlocking logic in protected files.
 */
export function useAudioHealthDiagnostics(enabled = true): AudioHealthDiagnosticsState {
  const meeting = useMeeting();
  const [diagnosis, setDiagnosis] = useState<AudioFaultDiagnosis>(HEALTHY_DEFAULT);
  const [audioElements, setAudioElements] = useState<AudioElementSnapshot[]>([]);
  const [audioContextState, setAudioContextState] = useState<AudioContextState | "unknown">("unknown");
  const [outboundDelta, setOutboundDelta] = useState(0);
  const [inboundDelta, setInboundDelta] = useState(0);
  const [icePath, setIcePath] = useState<SelectedIcePathInfo | null>(null);
  const [sessionCorrelationId] = useState<string>(() =>
    getOrCreateSessionCorrelationId(meeting.meetingInfo?.roomSlug)
  );

  const prevOutboundPacketsRef = useRef<number | null>(null);
  const prevInboundPacketsRef = useRef<number | null>(null);
  const prevTotalEnergyRef = useRef<number | null>(null);
  const outboundZeroTicksRef = useRef(0);
  const inboundZeroTicksRef = useRef(0);
  const silenceTicksRef = useRef(0);

  const pollOnce = useCallback(async () => {
    if (!enabled) return;

    const client = meeting.webrtcClientRef?.current as any;
    const diag = (client?.getDiagnostics?.() || {}) as any;
    const domAudioEls = readAudioElementsFromDom();

    let sendStats: RTCStatsReport | null = null;
    let recvStats: RTCStatsReport | null = null;
    try {
      if (client?.sendTransport?.getStats) {
        sendStats = await client.sendTransport.getStats();
      }
    } catch {
      sendStats = null;
    }
    try {
      if (client?.recvTransport?.getStats) {
        recvStats = await client.recvTransport.getStats();
      }
    } catch {
      recvStats = null;
    }

    let outAudioPackets = 0;
    let totalAudioEnergy = 0;
    let hasMediaSourceAudio = false;
    if (sendStats) {
      sendStats.forEach((report: any) => {
        if (report.type === "outbound-rtp" && (report.kind === "audio" || report.mediaType === "audio")) {
          outAudioPackets += report.packetsSent || 0;
        }
        if (report.type === "media-source" && report.kind === "audio") {
          hasMediaSourceAudio = true;
          if (typeof report.totalAudioEnergy === "number") {
            totalAudioEnergy += report.totalAudioEnergy;
          }
        }
      });
    }

    let inAudioPackets = 0;
    if (recvStats) {
      recvStats.forEach((report: any) => {
        if (report.type === "inbound-rtp" && (report.kind === "audio" || report.mediaType === "audio")) {
          inAudioPackets += report.packetsReceived || 0;
        }
      });
    }

    const currOutDelta =
      prevOutboundPacketsRef.current === null
        ? 0
        : outAudioPackets >= prevOutboundPacketsRef.current
          ? outAudioPackets - prevOutboundPacketsRef.current
          : outAudioPackets;
    prevOutboundPacketsRef.current = outAudioPackets;

    const currInDelta =
      prevInboundPacketsRef.current === null
        ? 0
        : inAudioPackets >= prevInboundPacketsRef.current
          ? inAudioPackets - prevInboundPacketsRef.current
          : inAudioPackets;
    prevInboundPacketsRef.current = inAudioPackets;

    const energyDelta =
      prevTotalEnergyRef.current === null
        ? 0
        : totalAudioEnergy >= prevTotalEnergyRef.current
          ? totalAudioEnergy - prevTotalEnergyRef.current
          : totalAudioEnergy;
    prevTotalEnergyRef.current = totalAudioEnergy;

    if (!meeting.isMuted && diag.sendTransportState === "connected" && diag.producers?.audio?.active && !diag.producers?.audio?.paused) {
      outboundZeroTicksRef.current = currOutDelta === 0 ? outboundZeroTicksRef.current + 1 : 0;
      if (hasMediaSourceAudio && currOutDelta > 0) {
        silenceTicksRef.current = energyDelta <= 0.00001 ? silenceTicksRef.current + 1 : 0;
      } else {
        silenceTicksRef.current = 0;
      }
    } else {
      outboundZeroTicksRef.current = 0;
      silenceTicksRef.current = 0;
    }

    const activeRemoteAudioConsumers = domAudioEls.filter((el) => el.hasLiveTrack).length;
    const unmutedRemoteAudioSources = countUnmutedRemoteAudioSources(meeting.participants, [
      meeting.clientParticipantId,
      meeting.currentUser?.id,
      meeting.currentUser?.userId,
      client?.participantId,
      client?.userId,
    ]);
    if (
      diag.recvTransportState === "connected" &&
      activeRemoteAudioConsumers > 0 &&
      unmutedRemoteAudioSources > 0
    ) {
      inboundZeroTicksRef.current = currInDelta === 0 ? inboundZeroTicksRef.current + 1 : 0;
    } else {
      inboundZeroTicksRef.current = 0;
    }

    const purifyCtxState: AudioContextState | "unknown" =
      client?.purifyInstance?.audioContext?.state || "unknown";

    const nextDiagnosis = classifyAudioFault({
      isConnected: meeting.webrtcStatus === "connected",
      isMuted: meeting.isMuted,
      micError: meeting.micError,
      audioPlaybackError: meeting.audioPlaybackError,
      sendTransportState: diag.sendTransportState || null,
      recvTransportState: diag.recvTransportState || null,
      rawTrackReadyState: diag.audioTrack?.readyState || null,
      rawTrackMuted: typeof diag.audioTrack?.muted === "boolean" ? diag.audioTrack.muted : null,
      audioProducerPaused: typeof diag.producers?.audio?.paused === "boolean" ? diag.producers.audio.paused : null,
      audioProducerActive: Boolean(diag.producers?.audio?.active),
      activeRemoteAudioConsumerCount: activeRemoteAudioConsumers,
      unmutedRemoteAudioSourceCount: unmutedRemoteAudioSources,
      audioContextState: purifyCtxState,
      audioElements: domAudioEls,
      outboundZeroPacketTicks: outboundZeroTicksRef.current,
      inboundZeroPacketTicks: inboundZeroTicksRef.current,
      captureSilenceTicks: silenceTicksRef.current,
    });

    const selectedIce = extractSelectedIcePath(sendStats) || extractSelectedIcePath(recvStats);

    setAudioElements(domAudioEls);
    setAudioContextState(purifyCtxState);
    setOutboundDelta(currOutDelta);
    setInboundDelta(currInDelta);
    setIcePath(selectedIce);
    setDiagnosis(nextDiagnosis);
  }, [
    enabled,
    meeting.audioPlaybackError,
    meeting.clientParticipantId,
    meeting.currentUser,
    meeting.isMuted,
    meeting.micError,
    meeting.participants,
    meeting.webrtcClientRef,
    meeting.webrtcStatus,
  ]);

  const pollOnceRef = useRef(pollOnce);
  pollOnceRef.current = pollOnce;

  useEffect(() => {
    if (!enabled) return;
    void pollOnceRef.current();
    const interval = setInterval(() => {
      void pollOnceRef.current();
    }, 2000);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void pollOnceRef.current();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [enabled]);

  const resumeAudio = useCallback(async () => {
    try {
      meeting.resumeAudioPlayback?.();
    } catch {
      // ignore
    }
    try {
      const purifyCtx = (meeting.webrtcClientRef?.current as any)?.purifyInstance?.audioContext;
      if (purifyCtx && purifyCtx.state === "suspended" && typeof purifyCtx.resume === "function") {
        await purifyCtx.resume().catch(() => {});
      }
    } catch {
      // ignore
    }
    if (typeof document !== "undefined") {
      const els = Array.from(
        document.querySelectorAll<HTMLAudioElement>('audio[data-participant-audio="true"]')
      );
      await Promise.allSettled(
        els.map((el) => (el.paused ? el.play() : Promise.resolve()))
      );
    }
    void pollOnce();
  }, [meeting, pollOnce]);

  return {
    diagnosis,
    audioElements,
    audioContextState,
    outboundAudioPacketsDelta: outboundDelta,
    inboundAudioPacketsDelta: inboundDelta,
    icePath,
    sessionCorrelationId,
    resumeAudio,
  };
}
