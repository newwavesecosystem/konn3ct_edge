import { db } from '../db';
import { redis } from '../redis';
import { logger } from '../logger';

export interface RecordingAdmissionResult {
  admitted: boolean;
  reason?: string;
  activeRecordings: number;
  queuedJobs: number;
  maxClusterCapacity: number;
  availableSlots: number;
}

interface WorkerHeartbeat {
  activeBrowsers?: number;
  maxBrowsers?: number;
  memoryPct?: number;
  updatedAt?: number;
}

const DEFAULT_MAX_CLUSTER_RECORDINGS = 4;
const WORKER_HEARTBEAT_STALE_MS = 30_000;

/**
 * Evaluates cluster-wide recording concurrency admission limits per STD-RTC v1.2
 * to prevent recorder pod OOM overload and unbounded queue buildup.
 */
export async function checkRecordingAdmission(): Promise<RecordingAdmissionResult> {
  const envCap = parseInt(process.env.MAX_CLUSTER_CONCURRENT_RECORDINGS || '', 10);
  const maxQueueDepth = parseInt(process.env.MAX_RECORDER_QUEUE_DEPTH || '10', 10);

  let activeRecordings = 0;
  try {
    if (typeof (db.recording as any).count === 'function') {
      activeRecordings = await db.recording.count({
        where: { status: { in: ['starting', 'recording'] } },
      });
    }
  } catch (err) {
    logger.warn('[RecordingAdmission] Failed to count active recordings; falling back to 0', err);
  }

  let queuedJobs = 0;
  try {
    if (typeof (redis as any).llen === 'function') {
      queuedJobs = await (redis as any).llen('recorder:queue');
    }
  } catch {
    queuedJobs = 0;
  }

  // Inspect live recorder worker capacity heartbeats if available
  let liveWorkerCapacity = 0;
  let liveWorkerActive = 0;
  let allWorkersHighMemory = false;
  try {
    if (typeof (redis as any).hgetall === 'function') {
      const heartbeats: Record<string, string> = await (redis as any).hgetall('recorder:workers:heartbeat');
      const now = Date.now();
      let liveCount = 0;
      let highMemCount = 0;
      for (const raw of Object.values(heartbeats || {})) {
        try {
          const hb: WorkerHeartbeat = JSON.parse(raw);
          if (hb.updatedAt && now - hb.updatedAt <= WORKER_HEARTBEAT_STALE_MS) {
            liveCount++;
            liveWorkerCapacity += Math.max(0, hb.maxBrowsers || 0);
            liveWorkerActive += Math.max(0, hb.activeBrowsers || 0);
            if ((hb.memoryPct || 0) >= 80) highMemCount++;
          }
        } catch {
          // Ignore malformed heartbeat
        }
      }
      if (liveCount > 0 && highMemCount === liveCount) {
        allWorkersHighMemory = true;
      }
    }
  } catch {
    // Heartbeat inspection is best-effort
  }

  const configuredCap = Number.isFinite(envCap) && envCap > 0 ? envCap : DEFAULT_MAX_CLUSTER_RECORDINGS;
  const maxClusterCapacity = liveWorkerCapacity > 0 ? Math.min(configuredCap, liveWorkerCapacity) : configuredCap;
  const effectiveActive = Math.max(activeRecordings, liveWorkerActive);
  const availableSlots = Math.max(0, maxClusterCapacity - effectiveActive);

  if (allWorkersHighMemory) {
    return {
      admitted: false,
      reason: 'All recorder workers are currently under high memory pressure',
      activeRecordings: effectiveActive,
      queuedJobs,
      maxClusterCapacity,
      availableSlots: 0,
    };
  }

  if (queuedJobs >= maxQueueDepth) {
    return {
      admitted: false,
      reason: `Recorder queue depth (${queuedJobs}) reached limit (${maxQueueDepth})`,
      activeRecordings: effectiveActive,
      queuedJobs,
      maxClusterCapacity,
      availableSlots,
    };
  }

  if (effectiveActive >= maxClusterCapacity) {
    return {
      admitted: false,
      reason: `Cluster recording concurrency limit reached (${effectiveActive}/${maxClusterCapacity})`,
      activeRecordings: effectiveActive,
      queuedJobs,
      maxClusterCapacity,
      availableSlots: 0,
    };
  }

  return {
    admitted: true,
    activeRecordings: effectiveActive,
    queuedJobs,
    maxClusterCapacity,
    availableSlots,
  };
}
