"use client";

import { useEffect, useState } from "react";
import { useMeeting } from "@/lib/meeting-context";
import {
  MediaDataUsageSnapshot,
  SessionDataTracker,
  saveSessionDataSnapshot,
} from "@/lib/session-data-tracker";

const EMPTY_SNAPSHOT: MediaDataUsageSnapshot = {
  audioBytesSent: 0,
  videoBytesSent: 0,
  audioBytesReceived: 0,
  videoBytesReceived: 0,
  totalUploadBytes: 0,
  totalDownloadBytes: 0,
  totalBytes: 0,
  uploadMB: 0,
  downloadMB: 0,
  totalMB: 0,
  audioMB: 0,
  videoMB: 0,
  updatedAt: 0,
};

// Shared per-room tracker so MeetingShell, MeetingInfoPanel, and SettingsPanel read consistent totals
const roomTrackers = new Map<string, SessionDataTracker>();
const roomSnapshots = new Map<string, MediaDataUsageSnapshot>();
const listeners = new Set<() => void>();

function getOrCreateTracker(roomSlug: string): SessionDataTracker {
  let tracker = roomTrackers.get(roomSlug);
  if (!tracker) {
    tracker = new SessionDataTracker();
    roomTrackers.set(roomSlug, tracker);
  }
  return tracker;
}

function notifyListeners() {
  listeners.forEach((fn) => fn());
}

/**
 * Read-only hook that tracks measured WebRTC upload/download media MB across the meeting
 * and persists the final snapshot for the post-meeting summary screen.
 */
export function useSessionDataUsage(shouldPoll = false): MediaDataUsageSnapshot {
  const meeting = useMeeting();
  const roomSlug = meeting.meetingInfo?.roomSlug || "default";
  const [snapshot, setSnapshot] = useState<MediaDataUsageSnapshot>(
    () => roomSnapshots.get(roomSlug) || EMPTY_SNAPSHOT
  );

  useEffect(() => {
    const onUpdate = () => {
      const latest = roomSnapshots.get(roomSlug);
      if (latest) setSnapshot(latest);
    };
    listeners.add(onUpdate);
    onUpdate();
    return () => {
      listeners.delete(onUpdate);
    };
  }, [roomSlug]);

  useEffect(() => {
    if (!shouldPoll) return;
    const tracker = getOrCreateTracker(roomSlug);

    const sample = async () => {
      const client = meeting.webrtcClientRef?.current as any;
      let sendStats: RTCStatsReport | null = null;
      let recvStats: RTCStatsReport | null = null;
      try {
        if (client?.sendTransport?.getStats) sendStats = await client.sendTransport.getStats();
      } catch {
        sendStats = null;
      }
      try {
        if (client?.recvTransport?.getStats) recvStats = await client.recvTransport.getStats();
      } catch {
        recvStats = null;
      }
      if (!sendStats && !recvStats) return;
      const next = tracker.ingestStatsReports(sendStats, recvStats);
      roomSnapshots.set(roomSlug, next);
      saveSessionDataSnapshot(roomSlug, next);
      notifyListeners();
    };

    const interval = setInterval(() => {
      void sample();
    }, 4000);
    const onBeforeUnload = () => {
      const current = roomSnapshots.get(roomSlug);
      if (current) saveSessionDataSnapshot(roomSlug, current);
    };
    window.addEventListener("beforeunload", onBeforeUnload);

    return () => {
      clearInterval(interval);
      window.removeEventListener("beforeunload", onBeforeUnload);
      const current = roomSnapshots.get(roomSlug);
      if (current) saveSessionDataSnapshot(roomSlug, current);
    };
  }, [meeting.webrtcClientRef, roomSlug, shouldPoll]);

  return snapshot;
}
