import { db } from '../db';
import { logger } from '../logger';

export interface RetentionPurgeResult {
  retentionDays: number;
  cutoffIso: string;
  deletedMeetingMetrics: number;
  deletedAuditLogs: number;
}

/**
 * Enforces STD-RTC v1.2 diagnostic retention window (14–30 days).
 */
export function resolveRetentionDays(raw?: string | number): number {
  const parsed = typeof raw === 'number' ? raw : parseInt(String(raw ?? process.env.DIAGNOSTIC_RETENTION_DAYS ?? '30'), 10);
  if (!Number.isFinite(parsed)) return 30;
  return Math.min(30, Math.max(14, parsed));
}

export async function purgeExpiredDiagnostics(
  retentionDaysInput?: number,
  now: Date = new Date()
): Promise<RetentionPurgeResult> {
  const retentionDays = resolveRetentionDays(retentionDaysInput);
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);

  let deletedMeetingMetrics = 0;
  let deletedAuditLogs = 0;

  if (typeof (db as any).meetingMetrics?.deleteMany === 'function') {
    const res = await (db as any).meetingMetrics.deleteMany({
      where: { createdAt: { lt: cutoff } },
    });
    deletedMeetingMetrics = res?.count ?? 0;
  }

  if (typeof (db as any).auditLog?.deleteMany === 'function') {
    const res = await (db as any).auditLog.deleteMany({
      where: { createdAt: { lt: cutoff } },
    });
    deletedAuditLogs = res?.count ?? 0;
  }

  logger.info(
    `[RetentionPurge] Purged diagnostics older than ${retentionDays}d (cutoff=${cutoff.toISOString()}): metrics=${deletedMeetingMetrics}, auditLogs=${deletedAuditLogs}`
  );

  return {
    retentionDays,
    cutoffIso: cutoff.toISOString(),
    deletedMeetingMetrics,
    deletedAuditLogs,
  };
}
