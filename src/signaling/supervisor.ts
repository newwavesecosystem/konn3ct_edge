import { db } from '../db';
import { logger } from '../logger';
import jwt from 'jsonwebtoken';
import Redis from 'ioredis';
import crypto from 'crypto';
import { getJwtSecret } from '../config/security';
import { stitchRecording } from '../services/recordingStitcher';
import { redis } from '../redis';

export function startRecordingSupervisor() {
  if (process.env.NODE_ENV === 'test') return;
  setInterval(async () => {
    try {
      // Leader election: Only one signaling replica runs the supervisor sweep per interval
      const isLeader = await redis.set('supervisor:leader-lock', 'locked', 'EX', 12, 'NX');
      if (!isLeader) return;

      const activeRecordings = await db.recording.findMany({
        where: { 
          status: { in: ['starting', 'recording'] }
        },
        orderBy: { createdAt: 'desc' },
        take: 50
      });
      
      for (const rec of activeRecordings) {
        // Startup grace period: newly created recordings get 45 seconds to spin up browser & claim initial lease
        const ageMs = rec.createdAt ? (Date.now() - new Date(rec.createdAt).getTime()) : Number.POSITIVE_INFINITY;
        if (rec.status === 'starting' && ageMs < 45000) {
          continue;
        }

        const leaseKey = `recording:${rec.id}:lease`;
        const hasLease = await redis.exists(leaseKey);
        
        if (!hasLease) {
          const controlState = await redis.get(`recording:${rec.id}:control`);
          if (!controlState && ageMs > 2 * 60 * 60 * 1000) {
            // Orphaned DB row whose Redis control state expired (>2h old, no worker lease).
            // Move to 'stopping' so the stitcher finalizes any uploaded segments or marks it failed,
            // preventing stale rows from crowding out active recordings.
            if (typeof (db.recording as any).update === 'function') {
              await db.recording.update({
                where: { id: rec.id },
                data: { status: 'stopping' },
              }).catch(() => {});
              logger.warn(`[Supervisor] Marked orphaned recording ${rec.id} (no lease/control, age=${Math.round(ageMs / 60000)}m) as stopping.`);
            }
            continue;
          }
          if (controlState === 'STARTING' || controlState === 'RECORDING' || controlState === 'RECOVERING') {
             
             // Atomic recovery lock
             const lockKey = `recording:${rec.id}:recovery-lock`;
             const lockAcquired = await redis.set(lockKey, 'locked', 'EX', 10, 'NX');
             
             if (lockAcquired) {
                 logger.warn(`[Supervisor] Lease expired for recording ${rec.id}. Claiming recovery lock and re-queueing job.`);
                 
                 // Update control state to RECOVERING
                 await redis.set(`recording:${rec.id}:control`, 'RECOVERING');
                 
                 const room = await db.room.findUnique({ where: { id: rec.roomId || '' } });
                 if (!room) continue;

                 const currentMaxSegment = await db.recordingSegment.findFirst({
                   where: { recordingId: rec.id },
                   orderBy: { workerGeneration: 'desc' }
                 });
                 const nextWorkerGeneration = (currentMaxSegment?.workerGeneration || 0) + 1;
                 const maxRecoveryAttempts = parseInt(process.env.RECORDING_MAX_RECOVERY_ATTEMPTS || '5', 10);

                 if (nextWorkerGeneration > maxRecoveryAttempts + 1) {
                   logger.error(`[Supervisor] Recording ${rec.id} exceeded max recovery attempts (${maxRecoveryAttempts}). Moving to stopping for partial finalization.`);
                   await redis.set(`recording:${rec.id}:control`, 'STOP_REQUESTED', 'EX', 86400);
                   if (typeof (db.recording as any).update === 'function') {
                     await db.recording.update({
                       where: { id: rec.id },
                       data: { status: 'stopping', failureReason: `Exceeded max recorder recovery attempts (${maxRecoveryAttempts})` },
                     }).catch(() => {});
                   }
                   continue;
                 }

                 // Record explicit worker_restart gap in Redis for the expected-timeline manifest
                 const gapEndMs = Date.now();
                 const lastSegEnd = (currentMaxSegment as any)?.endedAt
                   ? new Date((currentMaxSegment as any).endedAt).getTime()
                   : (currentMaxSegment as any)?.createdAt
                     ? new Date((currentMaxSegment as any).createdAt).getTime()
                     : gapEndMs - 30_000;
                 const gapEntry = {
                   startMs: Math.min(lastSegEnd, gapEndMs),
                   endMs: gapEndMs,
                   durationMs: Math.max(1000, gapEndMs - lastSegEnd),
                   reason: 'worker_restart',
                   workerGeneration: nextWorkerGeneration,
                   detail: `Supervisor re-queued recording after lease expiry (Gen ${nextWorkerGeneration})`,
                 };
                 if (typeof (redis as any).rpush === 'function') {
                   await (redis as any).rpush(`recording:${rec.id}:gaps`, JSON.stringify(gapEntry)).catch(() => {});
                   await (redis as any).expire(`recording:${rec.id}:gaps`, 86400).catch(() => {});
                 }
                 if (typeof (db.recording as any).update === 'function') {
                   await db.recording.update({
                     where: { id: rec.id },
                     data: { restartCount: { increment: 1 } } as any,
                   }).catch(() => {});
                 }
                 
                 // Authoritative current worker generation in Redis
                 await redis.set(`recording:${rec.id}:current-worker-generation`, nextWorkerGeneration);
                 
                 // Atomic collision-proof range allocation
                 const nextSegmentIndex = nextWorkerGeneration * 10000;
                 
                 // Mint new credential matching standard recording bot token structure
                 const participantId = crypto.randomUUID();
                 const validToken = jwt.sign(
                    { role: 'recorder', purpose: 'recording_bot', roomId: room.id, roomSlug: room.slug, recordingId: rec.id, participantId }, 
                    getJwtSecret(),
                    { expiresIn: '4h' }
                 );

                 const frontendDomain = process.env.NEXT_PUBLIC_FRONTEND_DOMAIN || process.env.FRONTEND_DOMAIN || 'meet.konn3ct.com';
                 const protocol = frontendDomain.includes('localhost') ? 'http' : 'https';
                 const botUrl = `${protocol}://${frontendDomain}/recording/${room.slug}?botToken=${validToken}`;
                 
                 const job = {
                    roomId: room.id,
                    roomSlug: room.slug,
                    recordingId: rec.id,
                    url: botUrl,
                    botToken: validToken,
                    workerGeneration: nextWorkerGeneration,
                    nextSegmentIndex: nextSegmentIndex,
                    sessionCorrelationId: (rec as any).sessionCorrelationId || null,
                    jobId: `rec_job_${Date.now()}`
                 };

                 await redis.lpush('recorder:queue', JSON.stringify(job));
                 
                 logger.info(`[Supervisor] Re-queued recording job for ${rec.id} (Gen: ${nextWorkerGeneration}, NextSegment: ${nextSegmentIndex})`);
             }
          }
        }
      }

      // Check for stopped/stopping recordings that need final stitching (prioritize newest first)
      const stoppingRecordings = await db.recording.findMany({
        where: { 
          status: { in: ['stopping', 'processing'] }
        },
        orderBy: { createdAt: 'desc' },
        take: 20
      });

      for (const rec of stoppingRecordings) {
        const leaseKey = `recording:${rec.id}:lease`;
        const hasLease = await redis.exists(leaseKey);
        if (!hasLease) {
          const pendingUploads = typeof (redis as any).scard === 'function'
            ? await (redis as any).scard(`recording:${rec.id}:pending-uploads`).catch(() => 0)
            : 0;
          const stopAgeMs = rec.endedAt ? Date.now() - new Date(rec.endedAt).getTime() : 0;
          if (pendingUploads > 0 && stopAgeMs < 300_000) {
            logger.info(`[Supervisor] Waiting for ${pendingUploads} in-flight transcoder upload(s) before stitching ${rec.id}.`);
            continue;
          }
          // Worker is done capturing and uploads are settled, trigger stitching sequentially by exact recordingId
          await stitchRecording(rec.id).catch(e => logger.error(`[Supervisor] Stitching failed for ${rec.id}:`, e));
        }
      }
    } catch (err) {
      logger.error('[Supervisor] Error checking leases', err);
    }
  }, 15000);
}
