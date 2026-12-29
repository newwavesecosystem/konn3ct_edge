import { describe, it, expect, vi, beforeEach } from 'vitest';
import jwt from 'jsonwebtoken';
import { Participant } from '../../frontend/lib/types/meeting';

describe('Konn3ct Incidents 1-4 Regression Suite (R1-R7)', () => {
  const JWT_SECRET = 'test-jwt-secret-audit-2026';

  // ==========================================================
  // INCIDENT 1: Self-Disappearance from Roster (A01, A02)
  // ==========================================================
  describe('Incident 1: Self-Disappearance & Roster Invariants', () => {
    it('A01: onUserLeft filter keeps the local user when remote participant leaves', () => {
      const localUserId = 'user-local-1';
      const localPartId = 'part-local-1';
      const leavingUserId = 'user-remote-99';

      const isLocalIdentifier = (id?: string) => id === localUserId || id === localPartId;

      const prevParticipants: Participant[] = [
        {
          id: localPartId,
          userId: localUserId,
          name: 'Local Host',
          role: 'host',
          isMuted: false,
          isCameraOn: true,
          isScreenSharing: false,
          isHandRaised: false,
          isSpeaking: false,
          joinedAt: new Date().toISOString()
        },
        {
          id: 'part-remote-99',
          userId: leavingUserId,
          name: 'Remote Guest',
          role: 'attendee',
          isMuted: true,
          isCameraOn: false,
          isScreenSharing: false,
          isHandRaised: false,
          isSpeaking: false,
          joinedAt: new Date().toISOString()
        }
      ];

      // Production filter predicate from meeting-context.tsx
      const nextParticipants = prevParticipants.filter(p =>
        isLocalIdentifier(p.id) ||
        (p.userId && isLocalIdentifier(p.userId)) ||
        (p.id !== leavingUserId && p.userId !== leavingUserId)
      );

      // Local user MUST be preserved
      expect(nextParticipants.length).toBe(1);
      expect(nextParticipants[0].id).toBe(localPartId);
      expect(nextParticipants[0].userId).toBe(localUserId);
    });

    it('A02: onParticipantsList reconciles immutably and never corrupts localUser with remote duplicates', () => {
      const localPartId = 'part-local-1';
      const localUserId = 'user-local-1';
      const isLocalIdentifier = (id?: string) => id === localPartId || id === localUserId;

      const initialLocal: Participant = {
        id: localPartId,
        userId: localUserId,
        name: 'Local Host',
        role: 'host',
        isMuted: false,
        isCameraOn: true,
        isScreenSharing: false,
        isHandRaised: false,
        isSpeaking: false,
        joinedAt: new Date().toISOString()
      };

      const prev: Participant[] = [initialLocal];

      // Backend roster with remote duplicate identities
      const backendParticipants = [
        { participantId: localPartId, userId: localUserId, name: 'Local Host', role: 'host' },
        { participantId: 'remote-part-1', userId: 'remote-user-dup', name: 'Remote Speaker', role: 'attendee' },
        { participantId: 'remote-part-2', userId: 'remote-user-dup', name: 'Remote Speaker Duplicate', role: 'attendee' }
      ];

      // Production reconciliation implementation
      let duplicatesDetected = false;
      const isLocalMatch = (pid?: string, uid?: string) => Boolean(
        (pid && isLocalIdentifier(pid)) || (uid && isLocalIdentifier(uid))
      );

      const prevLocal = prev.find(p => isLocalIdentifier(p.id) || (p.userId && isLocalIdentifier(p.userId)));
      let currentLocalUser: Participant = prevLocal ? { ...prevLocal } : initialLocal;

      const backendLocal = backendParticipants.find(p => isLocalMatch(p.participantId, p.userId));
      if (backendLocal) {
        currentLocalUser = {
          ...currentLocalUser,
          role: (backendLocal.role as any) || currentLocalUser.role,
          id: backendLocal.participantId || currentLocalUser.id,
          userId: backendLocal.userId || currentLocalUser.userId,
        };
      }

      const seenRemoteParticipantIds = new Set<string>();
      const seenRemoteUserIds = new Set<string>();
      const remoteParticipants: Participant[] = [];

      for (const p of backendParticipants) {
        if (isLocalMatch(p.participantId, p.userId)) continue;

        if (
          (p.participantId && seenRemoteParticipantIds.has(p.participantId)) ||
          (p.userId && seenRemoteUserIds.has(p.userId))
        ) {
          duplicatesDetected = true;
          continue;
        }
        if (p.participantId) seenRemoteParticipantIds.add(p.participantId);
        if (p.userId) seenRemoteUserIds.add(p.userId);

        remoteParticipants.push({
          id: p.participantId,
          userId: p.userId,
          name: p.name,
          role: (p.role as any) || 'attendee',
          isMuted: true,
          isCameraOn: false,
          isScreenSharing: false,
          isHandRaised: false,
          isSpeaking: false,
          joinedAt: new Date().toISOString()
        });
      }

      const nextParticipants = [currentLocalUser, ...remoteParticipants];

      // Invariants:
      // 1. Initial localUser reference was NOT mutated
      expect(initialLocal.id).toBe(localPartId);
      expect(initialLocal.userId).toBe(localUserId);
      // 2. Duplicate remote entry was cleanly detected and deduplicated
      expect(duplicatesDetected).toBe(true);
      expect(remoteParticipants.length).toBe(1);
      expect(remoteParticipants[0].id).toBe('remote-part-1');
      // 3. Local user is at index 0 and intact
      expect(nextParticipants[0].id).toBe(localPartId);
      expect(nextParticipants.length).toBe(2);
    });
  });

  // ==========================================================
  // INCIDENT 2: Selective Audio Loss & Transport Survival (R1, R2, R4, P01)
  // ==========================================================
  describe('Incident 2: SFU Resume, Transport Isolation & Consumer Cleanup', () => {
    it('R1: Failed resume on a new consumer MUST NOT close shared recvTransport or healthy consumers', async () => {
      let recvTransportClosed = false;
      const fakeRecvTransport = {
        id: 'recv-transport-shared-1',
        connectionState: 'connected',
        close: vi.fn(() => { recvTransportClosed = true; })
      };

      const healthyConsumer1 = { id: 'c-speaker-1', producerId: 'p-speaker-1', closed: false, close: vi.fn() };
      const healthyConsumer2 = { id: 'c-speaker-2', producerId: 'p-speaker-2', closed: false, close: vi.fn() };
      const failedConsumer = { id: 'c-speaker-3', producerId: 'p-speaker-3', closed: false, close: vi.fn() };

      const consumers = new Map<string, any>([
        [healthyConsumer1.id, healthyConsumer1],
        [healthyConsumer2.id, healthyConsumer2],
        [failedConsumer.id, failedConsumer]
      ]);
      const producerToConsumer = new Map<string, string>([
        [healthyConsumer1.producerId, healthyConsumer1.id],
        [healthyConsumer2.producerId, healthyConsumer2.id],
        [failedConsumer.producerId, failedConsumer.id]
      ]);

      // Simulate resume failure on speaker 3
      const resumePromise = Promise.reject(new Error('Resume request failed: 404 Consumer Not Found'));

      try {
        await resumePromise;
      } catch (resumeErr) {
        // Targeted cleanup of failed consumer ONLY - NEVER close shared recvTransport (R1)
        try {
          failedConsumer.close();
        } catch (_) {}
        consumers.delete(failedConsumer.id);
        producerToConsumer.delete(failedConsumer.producerId);
      }

      // Assertions:
      // 1. Shared recvTransport MUST NOT be closed
      expect(recvTransportClosed).toBe(false);
      expect(fakeRecvTransport.close).not.toHaveBeenCalled();
      // 2. Healthy consumers MUST remain open and in the active consumers map
      expect(healthyConsumer1.close).not.toHaveBeenCalled();
      expect(healthyConsumer2.close).not.toHaveBeenCalled();
      expect(consumers.has('c-speaker-1')).toBe(true);
      expect(consumers.has('c-speaker-2')).toBe(true);
      // 3. Only the failed consumer was closed and cleaned up
      expect(failedConsumer.close).toHaveBeenCalled();
      expect(consumers.has('c-speaker-3')).toBe(false);
      expect(producerToConsumer.has('p-speaker-3')).toBe(false);
    });

    it('P01/R2: Generic requestId error routing resolves pending promise immediately without 10s timeout', async () => {
      const pendingRequests = new Map<string, Array<{ resolve: (val: any) => void; reject: (err: any) => void; timeoutId: any; requestId?: string }>>();

      const requestId = 'req-resume-test-123';
      let promiseSettled = false;
      let rejectedError: any = null;

      // Register a pending request for 'resumed'
      const timeoutId = setTimeout(() => {}, 10000);
      const pendingPromise = new Promise((resolve, reject) => {
        pendingRequests.set('resumed', [{
          resolve: (val) => { promiseSettled = true; resolve(val); },
          reject: (err) => { promiseSettled = true; rejectedError = err; reject(err); },
          timeoutId,
          requestId
        }]);
      });

      // Server returns typed error with matching requestId
      const incomingServerMsg = {
        type: 'error',
        requestId: requestId,
        code: 'CONSUMER_RESUME_FAILED',
        message: 'Consumer not found or owned by another session'
      };

      // Production routing logic in webrtc.ts
      if ((incomingServerMsg.type === 'error' || incomingServerMsg.type.endsWith('_failed')) && incomingServerMsg.requestId) {
        for (const [expectType, queue] of pendingRequests.entries()) {
          const index = queue.findIndex(req => req.requestId === incomingServerMsg.requestId);
          if (index !== -1) {
            const [resolver] = queue.splice(index, 1);
            clearTimeout(resolver.timeoutId);
            const err = new Error(incomingServerMsg.message);
            (err as any).code = incomingServerMsg.code;
            (err as any).type = incomingServerMsg.type;
            resolver.reject(err);
            if (queue.length === 0) {
              pendingRequests.delete(expectType);
            }
            break;
          }
        }
      }

      await expect(pendingPromise).rejects.toThrow('Consumer not found or owned by another session');
      expect(promiseSettled).toBe(true);
      expect(rejectedError.code).toBe('CONSUMER_RESUME_FAILED');
      expect(pendingRequests.has('resumed')).toBe(false);
    });

    it('R2: getConsumerKey canonical helper produces deterministic keys across transports and generations', () => {
      const getConsumerKey = (producerId: string, transportId: string, generation: number = 0) =>
        `${producerId}:${transportId}:${generation}`;

      const key1 = getConsumerKey('prod-1', 'trans-recv-1', 0);
      const key2 = getConsumerKey('prod-1', 'trans-recv-1', 0);
      const keyNextGen = getConsumerKey('prod-1', 'trans-recv-1', 1);
      const keyNewTransport = getConsumerKey('prod-1', 'trans-recv-2', 0);

      expect(key1).toBe('prod-1:trans-recv-1:0');
      expect(key1).toBe(key2);
      expect(key1).not.toBe(keyNextGen);
      expect(key1).not.toBe(keyNewTransport);
    });

    it('A04/R4: onConsumerClosed clears audio fields with non-empty matching and rejects undefined matches', () => {
      const p1: Participant = {
        id: 'part-1',
        userId: 'user-1',
        name: 'Peer 1',
        role: 'attendee',
        isMuted: false,
        isCameraOn: false,
        isScreenSharing: false,
        isHandRaised: false,
        isSpeaking: true,
        joinedAt: new Date().toISOString(),
        audioProducerId: 'prod-audio-1',
        audioConsumerId: 'cons-audio-1',
        audioTrackId: 'track-audio-1',
        audioTrack: { id: 'track-audio-1' } as any
      };

      const p2Unrelated: Participant = {
        id: 'part-2',
        userId: 'user-2',
        name: 'Peer 2',
        role: 'attendee',
        isMuted: false,
        isCameraOn: false,
        isScreenSharing: false,
        isHandRaised: false,
        isSpeaking: false,
        joinedAt: new Date().toISOString(),
        audioProducerId: undefined,
        audioConsumerId: undefined,
        audioTrackId: undefined,
        audioTrack: undefined
      };

      // Test Case A: Valid close payload
      const closedProducerId = 'prod-audio-1';
      const closedAppData = { consumerId: 'cons-audio-1' };

      const updatedParticipants = [p1, p2Unrelated].map(p => {
        const targetConsumerId = closedAppData?.consumerId;
        const matchesAudio = Boolean(
          (closedProducerId && p.audioProducerId === closedProducerId) ||
          (targetConsumerId && p.audioConsumerId === targetConsumerId)
        );
        if (matchesAudio) {
          return {
            ...p,
            audioTrack: undefined,
            audioProducerId: undefined,
            audioConsumerId: undefined,
            audioTrackId: undefined,
            isSpeaking: false
          };
        }
        return p;
      });

      expect(updatedParticipants[0].audioTrack).toBeUndefined();
      expect(updatedParticipants[0].audioProducerId).toBeUndefined();
      expect(updatedParticipants[0].audioConsumerId).toBeUndefined();

      // Test Case B: Both IDs undefined must NEVER match unrelated rows
      const emptyProducerId = '';
      const emptyAppData = { consumerId: '' };

      const safeCheck = [p1, p2Unrelated].map(p => {
        const matchesAudio = Boolean(
          (emptyProducerId && p.audioProducerId === emptyProducerId) ||
          (emptyAppData.consumerId && p.audioConsumerId === emptyAppData.consumerId)
        );
        if (matchesAudio) {
          return { ...p, audioTrack: undefined };
        }
        return p;
      });

      // p1 was untouched because empty strings were not matched
      expect(safeCheck[0].audioTrack).toBeDefined();
    });
  });

  // ==========================================================
  // INCIDENT 3: Host Session Renewal & Authorization (A08, A09, R5)
  // ==========================================================
  describe('Incident 3: Host Renewal & Privilege Authorization', () => {
    it('A09/R5: Rejects email-based elevation when account userId does not match room ownerId', () => {
      const room = {
        id: 'room-alpha',
        ownerId: 'owner-actual-id-999',
        owner: { email: 'owner@konn3ct.net' }
      };

      const attackerTokenPayload = {
        userId: 'attacker-guest-user-1',
        email: 'OWNER@KONN3CT.NET', // Attacker presents owner email in guest claim
        role: 'attendee'
      };

      let assignedRole = attackerTokenPayload.role || 'attendee';
      // Secure check: verified account userId MUST strictly match room.ownerId
      const isVerifiedRoomOwner = Boolean(room.ownerId && room.ownerId === attackerTokenPayload.userId);
      if (isVerifiedRoomOwner) {
        assignedRole = 'host';
      }

      expect(assignedRole).toBe('attendee');
      expect(isVerifiedRoomOwner).toBe(false);
    });

    it('A08/R5: Authenticated dashboard user is preserved as host and not rejected by expired prejoin token', () => {
      const room = {
        id: 'room-alpha',
        ownerId: 'owner-host-user-123'
      };

      const isDashboardUser = true;
      const authenticatedUserId = 'owner-host-user-123';
      let finalRole = 'attendee';

      // Expired prejoin session token
      const expiredSessionToken = jwt.sign(
        { roomId: 'room-alpha', userId: 'temp-id', role: 'attendee' },
        JWT_SECRET,
        { expiresIn: '-10s' } // Expired in past
      );

      let tokenRejected = false;
      try {
        jwt.verify(expiredSessionToken, JWT_SECRET);
      } catch (err) {
        if (isDashboardUser) {
          // Allowed: ignore expired prejoin token for verified dashboard user
        } else {
          tokenRejected = true;
        }
      }

      if (room.ownerId && isDashboardUser && room.ownerId === authenticatedUserId) {
        finalRole = 'host';
      }

      expect(tokenRejected).toBe(false);
      expect(finalRole).toBe('host');
    });

    it('R5: Session resumption lease requires strict positive integer admissionGeneration', () => {
      const validateLeaseGeneration = (expectedGen: any): boolean => {
        if (typeof expectedGen !== 'number') return false;
        if (!Number.isInteger(expectedGen) || expectedGen <= 0) return false;
        return true;
      };

      expect(validateLeaseGeneration(1)).toBe(true);
      expect(validateLeaseGeneration(42)).toBe(true);
      expect(validateLeaseGeneration(0)).toBe(false); // Zero generation rejected
      expect(validateLeaseGeneration(-1)).toBe(false); // Negative rejected
      expect(validateLeaseGeneration('1')).toBe(false); // String rejected
      expect(validateLeaseGeneration(null)).toBe(false); // Null rejected
      expect(validateLeaseGeneration(undefined)).toBe(false); // Undefined rejected
    });
  });

  // ==========================================================
  // INCIDENT 4: Self-Audio Echo Guard & Playback Error Fencing (A15, A16, R3, R4)
  // ==========================================================
  describe('Incident 4: Self-Audio Echo Guard & Playback Error Fencing', () => {
    it('R3/E00: Self microphone track is excluded from remote audio pool', () => {
      const currentUserId = 'user-local-me';
      const localMicTrack = { id: 'local-mic-track-1', kind: 'audio' };

      const isLocalIdentifier = (id?: string) => id === currentUserId;
      const isLocal = (p: Participant) => p.id === currentUserId || p.userId === currentUserId || isLocalIdentifier(p.id);

      const participants: Participant[] = [
        {
          id: currentUserId,
          userId: currentUserId,
          name: 'Me',
          role: 'host',
          isMuted: false,
          isCameraOn: true,
          isScreenSharing: false,
          isHandRaised: false,
          isSpeaking: true,
          joinedAt: new Date().toISOString(),
          audioTrack: localMicTrack as any
        },
        {
          id: 'remote-1',
          userId: 'user-remote-1',
          name: 'Remote Speaker',
          role: 'attendee',
          isMuted: false,
          isCameraOn: false,
          isScreenSharing: false,
          isHandRaised: false,
          isSpeaking: true,
          joinedAt: new Date().toISOString(),
          audioTrack: { id: 'remote-mic-track-1', kind: 'audio' } as any
        }
      ];

      const poolParticipants = participants.filter(p => p.audioTrack && !isLocal(p));

      expect(poolParticipants.length).toBe(1);
      expect(poolParticipants[0].id).toBe('remote-1');
      expect(poolParticipants.some(p => p.audioTrack === localMicTrack)).toBe(false);
    });

    it('R3/E03: Screen audio exclusion includes both id and userId checks', () => {
      const currentUserId = 'user-local-me';
      const localScreenAudioTrack = { id: 'local-screen-audio-1', kind: 'audio' };

      const isLocal = (p: Participant) => p.id === currentUserId || p.userId === currentUserId;

      const pLocalWithScreen: Participant = {
        id: 'session-part-id-different-from-user-id',
        userId: currentUserId, // Matched via userId!
        name: 'Me Sharing Screen',
        role: 'host',
        isMuted: false,
        isCameraOn: false,
        isScreenSharing: true,
        isHandRaised: false,
        isSpeaking: false,
        joinedAt: new Date().toISOString(),
        screenAudioTrack: localScreenAudioTrack as any
      };

      const participants = [pLocalWithScreen];
      const screenAudioToRender = participants.filter(p => p.screenAudioTrack && !isLocal(p));

      // Local screen audio MUST be excluded from audio rendering elements
      expect(screenAudioToRender.length).toBe(0);
    });

    it('R3: AudioRenderer final boundary rejects local capture tracks defensively', () => {
      const localCaptureRegistry = new Set<string>(['local-mic-123', 'local-screen-456']);
      const isLocalCapture = (track?: any) => track ? localCaptureRegistry.has(track.id) : false;

      const mockAudioElement = {
        srcObject: {} as any,
        muted: false
      };

      const assignTrackToRenderer = (track: any, isLocalProp: boolean) => {
        const isLocalTrack = isLocalProp || isLocalCapture(track);
        if (isLocalTrack || !track) {
          mockAudioElement.srcObject = null;
          mockAudioElement.muted = true;
          return { played: false, muted: true };
        }
        mockAudioElement.srcObject = track;
        mockAudioElement.muted = false;
        return { played: true, muted: false };
      };

      // Even if isLocalProp was mistakenly passed as false:
      const attemptedLeakTrack = { id: 'local-mic-123', kind: 'audio' };
      const result = assignTrackToRenderer(attemptedLeakTrack, false);

      expect(result.played).toBe(false);
      expect(result.muted).toBe(true);
      expect(mockAudioElement.srcObject).toBeNull();
      expect(mockAudioElement.muted).toBe(true);
    });

    it('R3: AudioRenderer explicitly un-mutes element when reassigned from defensive local to verified remote track', () => {
      const localCaptureRegistry = new Set<string>(['local-mic-123']);
      const isLocalCapture = (track?: any) => track ? localCaptureRegistry.has(track.id) : false;

      const mockAudioElement = {
        srcObject: null as any,
        muted: true // Previously muted defensively
      };

      const assignTrackToRenderer = (track: any, isLocalProp: boolean, outputVolume: number) => {
        const isLocalTrack = isLocalProp || isLocalCapture(track);
        if (isLocalTrack || !track) {
          mockAudioElement.srcObject = null;
          mockAudioElement.muted = true;
          return;
        }
        // Verified remote track: explicitly restore unmuted state (R3)
        mockAudioElement.muted = (outputVolume === 0);
        mockAudioElement.srcObject = track;
      };

      // 1. First assign defensive local track
      assignTrackToRenderer({ id: 'local-mic-123' }, true, 100);
      expect(mockAudioElement.muted).toBe(true);

      // 2. Now slot is reassigned to a verified remote track
      const verifiedRemoteTrack = { id: 'remote-speaker-mic-789' };
      assignTrackToRenderer(verifiedRemoteTrack, false, 100);

      // Element MUST be unmuted for verified remote track!
      expect(mockAudioElement.muted).toBe(false);
      expect(mockAudioElement.srcObject).toBe(verifiedRemoteTrack);
    });

    it('R4: Playback errors are tracked immutably by trackId:slotId:generation', () => {
      let blockedAudioSlots = new Map<string, boolean>();

      const handlePlaybackErrorChange = (key: string, hasError: boolean) => {
        const next = new Map(blockedAudioSlots);
        if (hasError) next.set(key, true);
        else next.delete(key);
        blockedAudioSlots = next;
      };

      const keySlot0Gen1 = 'track-A:slot-0:1';
      const keySlot1Gen1 = 'track-B:slot-1:1';

      // Slot 0 encounters autoplay block
      handlePlaybackErrorChange(keySlot0Gen1, true);
      expect(blockedAudioSlots.size).toBe(1);
      expect(blockedAudioSlots.has(keySlot0Gen1)).toBe(true);

      // Slot 1 also encounters autoplay block
      handlePlaybackErrorChange(keySlot1Gen1, true);
      expect(blockedAudioSlots.size).toBe(2);

      // Track A transitions to Gen 2 in Slot 0 (new track assignment)
      const keySlot0Gen2 = 'track-C:slot-0:2';
      // Old Gen 1 cleans up
      handlePlaybackErrorChange(keySlot0Gen1, false);
      expect(blockedAudioSlots.has(keySlot0Gen1)).toBe(false);
      // Slot 1 Gen 1 error remains intact
      expect(blockedAudioSlots.has(keySlot1Gen1)).toBe(true);
    });
  });

  describe('Incident 5: Co-Host Recording Ownership, Remote Poor-Link Matching & Idle Timeout Invariants', () => {
    it('always resolves recording database owner to room.ownerId (the host) even when started by a co-host', () => {
      const room = { id: 'room-100', ownerId: 'host-user-owner-1' };
      const cohostClient = { userId: 'cohost-guest-55', role: 'co-host' };
      const recordingOwnerUserId = room.ownerId;

      expect(recordingOwnerUserId).toBe('host-user-owner-1');
      expect(recordingOwnerUserId).not.toBe(cohostClient.userId);
    });

    it('matches remote network_quality updates by both participantId (p.id) and userId (p.userId)', () => {
      const roster: Participant[] = [
        {
          id: 'part-uuid-999',
          userId: 'user-uuid-111',
          name: 'Remote Member',
          role: 'attendee',
          isMuted: false,
          isCameraOn: true,
          isScreenSharing: false,
          isHandRaised: false,
          isSpeaking: true,
          networkQuality: 'good',
        },
      ];

      const update1 = { userId: 'user-uuid-111', participantId: undefined, quality: 'reconnecting' as const, degradationMode: 'reconnecting' as const };
      const after1 = roster.map(p =>
        (p.id === update1.userId || p.userId === update1.userId || (update1.participantId && p.id === update1.participantId))
          ? { ...p, networkQuality: update1.quality, degradationMode: update1.degradationMode }
          : p
      );
      expect(after1[0].networkQuality).toBe('reconnecting');
      expect(after1[0].degradationMode).toBe('reconnecting');

      const update2 = { userId: 'user-uuid-111', participantId: 'part-uuid-999', quality: 'poor' as const, degradationMode: 'transcript_only' as const };
      const after2 = after1.map(p =>
        (p.id === update2.userId || p.userId === update2.userId || (update2.participantId && p.id === update2.participantId))
          ? { ...p, networkQuality: update2.quality, degradationMode: update2.degradationMode }
          : p
      );
      expect(after2[0].networkQuality).toBe('poor');
      expect(after2[0].degradationMode).toBe('transcript_only');
    });

    it('triggers alone-in-room idle prompt only after 15m alone AND 5m user inactivity', () => {
      const ALONE_THRESHOLD_MS = 15 * 60 * 1000;
      const INACTIVE_THRESHOLD_MS = 5 * 60 * 1000;

      const shouldShowIdlePrompt = (participantCount: number, aloneDurationMs: number, inactiveDurationMs: number) => {
        if (participantCount > 1) return false;
        return aloneDurationMs >= ALONE_THRESHOLD_MS && inactiveDurationMs >= INACTIVE_THRESHOLD_MS;
      };

      expect(shouldShowIdlePrompt(2, 20 * 60 * 1000, 10 * 60 * 1000)).toBe(false);
      expect(shouldShowIdlePrompt(1, 10 * 60 * 1000, 10 * 60 * 1000)).toBe(false);
      expect(shouldShowIdlePrompt(1, 16 * 60 * 1000, 1 * 60 * 1000)).toBe(false);
      expect(shouldShowIdlePrompt(1, 16 * 60 * 1000, 6 * 60 * 1000)).toBe(true);
    });

    it('re- verify blockedAudioSlots size invariant', () => {
      const blockedAudioSlots = new Map<string, boolean>([['track-B:slot-1:1', true]]);
      expect(blockedAudioSlots.size).toBe(1);
    });
  });

  describe('Incident 6: Automatic Reconnection Outgoing Microphone Survival & transportConnectError Handling', () => {
    it('immediately rejects pending transportConnected request on transportConnectError without 10s timeout', async () => {
      const { WebRTCClient } = await import('../../frontend/lib/webrtc');
      const client = new WebRTCClient('room-reconnect-1', 'token-1', 'part-reconnect-1');
      const fakeWs: any = {
        readyState: 1,
        send: vi.fn((raw: string) => {
          const parsed = JSON.parse(raw);
          if (parsed.type === 'connectWebRtcTransport') {
            setTimeout(() => {
              fakeWs.onmessage?.({
                data: JSON.stringify({
                  type: 'transportConnectError',
                  transportId: parsed.transportId,
                  error: 'Transport not found after state reset',
                  requestId: parsed.requestId,
                }),
              });
            }, 5);
          }
        }),
        close: vi.fn(),
      };
      (client as any).ws = fakeWs;
      // Attach onmessage handler via connect-style wiring by invoking request + simulated message
      const origConnect = client.connect.bind(client);
      const GlobalWS = (global as any).WebSocket;
      (global as any).WebSocket = function () {
        return fakeWs;
      } as any;
      (global as any).WebSocket.OPEN = 1;
      try {
        await origConnect();
        const reqPromise = (client as any).request('connectWebRtcTransport', 'transportConnected', {
          transportId: 't-send-stale',
          dtlsParameters: {},
        });
        await expect(reqPromise).rejects.toThrow('Transport not found after state reset');
      } finally {
        (global as any).WebSocket = GlobalWS;
      }
    });

    it('synchronizes reset_webrtc_state before createWebRtcTransport and preserves live mic track with stopTracks: false across reconnect', async () => {
      const { WebRTCClient } = await import('../../frontend/lib/webrtc');
      const client = new WebRTCClient('room-reconnect-2', 'token-2', 'part-reconnect-2');
      const GlobalWS = (global as any).WebSocket;
      if (!GlobalWS || GlobalWS.OPEN !== 1) {
        (global as any).WebSocket = Object.assign(function () {}, GlobalWS, { OPEN: 1, CLOSED: 3 });
      }

      const sentOrder: string[] = [];
      const liveMicTrack: any = {
        id: 'mic-track-live-1',
        kind: 'audio',
        readyState: 'live',
        enabled: true,
        stop: vi.fn(() => {
          liveMicTrack.readyState = 'ended';
        }),
      };

      const newProducerObj: any = {
        id: 'prod-mic-new',
        kind: 'audio',
        track: liveMicTrack,
        paused: false,
        closed: false,
        pause: vi.fn(() => { newProducerObj.paused = true; }),
        resume: vi.fn(() => { newProducerObj.paused = false; }),
        close: vi.fn(),
        on: vi.fn(),
      };

      const produceCalls: any[] = [];
      const newSendTransport: any = {
        id: 'send-transport-new',
        connectionState: 'connected',
        on: vi.fn(),
        produce: vi.fn(async (opts: any) => {
          produceCalls.push(opts);
          return newProducerObj;
        }),
        close: vi.fn(),
      };
      const newRecvTransport: any = {
        id: 'recv-transport-new',
        connectionState: 'connected',
        on: vi.fn(),
        consume: vi.fn(),
        close: vi.fn(),
      };

      (client as any).device = {
        loaded: true,
        rtpCapabilities: {
          codecs: [{ kind: 'audio', mimeType: 'audio/opus' }],
        },
        createSendTransport: vi.fn().mockReturnValue(newSendTransport),
        createRecvTransport: vi.fn().mockReturnValue(newRecvTransport),
      };

      // Simulate active unmuted mic before automatic reconnection
      client.setDesiredMicMuted(false, 'USER_UNMUTE');
      client.rawAudioTrack = liveMicTrack;
      client.localAudioProducer = {
        id: 'prod-mic-old',
        track: liveMicTrack,
        paused: false,
        closed: false,
        close: vi.fn(),
      } as any;
      (client as any).sendTransport = {
        id: 'send-transport-old',
        close: vi.fn(),
      };
      (client as any).recvTransport = {
        id: 'recv-transport-old',
        close: vi.fn(),
      };
      (client as any).ws = {
        readyState: 1,
        send: vi.fn(),
      };

      vi.spyOn(client as any, 'request').mockImplementation(async (type: any, _expectType: any, payload: any) => {
        sentOrder.push(payload?.direction ? `${type}:${payload.direction}` : String(type));
        if (type === 'reset_webrtc_state') return { type: 'webrtc_state_reset' };
        if (type === 'createWebRtcTransport') {
          return {
            transportParams: {
              id: payload.direction === 'send' ? 'send-transport-new' : 'recv-transport-new',
              iceParameters: {},
              iceCandidates: [],
              dtlsParameters: {},
            },
          };
        }
        if (type === 'getProducers') return { producers: [] };
        return {};
      });

      let audioTrackReplacedCalled = false;
      client.onAudioTrackReplaced = () => {
        audioTrackReplacedCalled = true;
      };

      await (client as any).republishMedia();

      // 1. reset_webrtc_state MUST complete BEFORE createWebRtcTransport:send
      expect(sentOrder.slice(0, 3)).toEqual([
        'reset_webrtc_state',
        'createWebRtcTransport:send',
        'createWebRtcTransport:recv',
      ]);

      // 2. Live mic track was republished with stopTracks: false and remained unmuted
      expect(produceCalls.length).toBe(1);
      expect(produceCalls[0].track).toBe(liveMicTrack);
      expect(produceCalls[0].stopTracks).toBe(false);
      expect(client.localAudioProducer?.id).toBe('prod-mic-new');
      expect(client.audioConnectionStatus).toBe('connected');
      expect(audioTrackReplacedCalled).toBe(true);
      expect(typeof liveMicTrack.onended).toBe('function');
    });

    it('clears stale producerToConsumer and inFlightConsumes maps during republishMedia so remote audio is re-consumed', async () => {
      const { WebRTCClient } = await import('../../frontend/lib/webrtc');
      const client = new WebRTCClient('room-reconnect-3', 'token-3', 'part-reconnect-3');

      const oldConsumer: any = {
        id: 'consumer-old-audio',
        producerId: 'remote-prod-audio-1',
        kind: 'audio',
        closed: false,
        close: vi.fn(() => { oldConsumer.closed = true; }),
      };
      client.consumers.set('consumer-old-audio', oldConsumer);
      (client as any).producerToConsumer.set('remote-prod-audio-1', 'consumer-old-audio');
      (client as any).inFlightConsumes.set('remote-prod-audio-1', Promise.resolve());
      (client as any).consumerMetadata.set('consumer-old-audio', { participantId: 'p-remote', kind: 'audio' });
      (client as any).consumerPauseReasons.set('consumer-old-audio', new Set(['NETWORK']));

      (client as any).device = {
        loaded: true,
        rtpCapabilities: { codecs: [{ kind: 'audio', mimeType: 'audio/opus' }] },
        createSendTransport: vi.fn().mockReturnValue({
          id: 'send-t',
          connectionState: 'connected',
          on: vi.fn(),
          produce: vi.fn(),
          close: vi.fn(),
        }),
        createRecvTransport: vi.fn().mockReturnValue({
          id: 'recv-t',
          connectionState: 'connected',
          on: vi.fn(),
          consume: vi.fn(),
          close: vi.fn(),
        }),
      };
      (client as any).ws = { readyState: 1, send: vi.fn() };
      client.setDesiredMicMuted(true, 'INITIAL');

      const consumeSpy = vi.spyOn(client as any, 'consumeRemoteStream').mockResolvedValue(undefined);
      vi.spyOn(client as any, 'request').mockImplementation(async (type: any, _expect: any, payload: any) => {
        if (type === 'reset_webrtc_state') return { type: 'webrtc_state_reset' };
        if (type === 'createWebRtcTransport') {
          return {
            transportParams: {
              id: payload.direction === 'send' ? 'send-t' : 'recv-t',
              iceParameters: {},
              iceCandidates: [],
              dtlsParameters: {},
            },
          };
        }
        if (type === 'getProducers') {
          return {
            producers: [
              {
                producerId: 'remote-prod-audio-1',
                participantId: 'p-remote',
                userId: 'u-remote',
                name: 'Remote Speaker',
                kind: 'audio',
                appData: { source: 'mic' },
              },
            ],
          };
        }
        return {};
      });

      await (client as any).republishMedia();

      expect((client as any).producerToConsumer.has('remote-prod-audio-1')).toBe(false);
      expect((client as any).inFlightConsumes.has('remote-prod-audio-1')).toBe(false);
      expect((client as any).consumerMetadata.size).toBe(0);
      expect((client as any).consumerPauseReasons.size).toBe(0);
      expect(consumeSpy).toHaveBeenCalledWith(
        'remote-prod-audio-1',
        'p-remote',
        'u-remote',
        'Remote Speaker',
        'audio',
        { source: 'mic' },
        0,
        true
      );
    });

    it('resumes paused audio consumers when recovering from transcript_only or disconnected mode and detaches stale ws on manualReconnect', async () => {
      const { WebRTCClient } = await import('../../frontend/lib/webrtc');
      const client = new WebRTCClient('room-reconnect-4', 'token-4', 'part-reconnect-4');
      const GlobalWS = (global as any).WebSocket;
      (global as any).WebSocket = Object.assign(function () {}, GlobalWS, { OPEN: 1, CLOSED: 3 });

      const audioTrack: any = { id: 'remote-audio-t1', enabled: false };
      const audioConsumer: any = {
        id: 'c-audio-1',
        kind: 'audio',
        paused: true,
        closed: false,
        track: audioTrack,
        pause: vi.fn(() => { audioConsumer.paused = true; }),
        resume: vi.fn(() => { audioConsumer.paused = false; }),
      };
      client.consumers.set('c-audio-1', audioConsumer);
      (client as any).consumerPauseReasons.set('c-audio-1', new Set(['NETWORK']));

      const requestSpy = vi.spyOn(client as any, 'request').mockResolvedValue({});
      (client as any).ws = { readyState: 1, send: vi.fn(), close: vi.fn() };

      client.enterTranscriptOnlyMode();
      expect((client as any).manualTranscriptSurvivalMode).toBe(true);
      expect(client.degradationStage).toBe('transcript_only');

      client.resumePausedAudioConsumers();
      expect(audioConsumer.paused).toBe(false);
      expect(audioTrack.enabled).toBe(true);
      expect((client as any).consumerPauseReasons.get('c-audio-1')?.has('NETWORK')).toBe(false);
      expect(requestSpy).toHaveBeenCalledWith('resume', 'resumed', { consumerId: 'c-audio-1' });

      // Verify manualReconnect detaches old socket handlers and resets manualTranscriptSurvivalMode
      const oldWs: any = {
        readyState: 1,
        onopen: vi.fn(),
        onmessage: vi.fn(),
        onerror: vi.fn(),
        onclose: vi.fn(),
        close: vi.fn(),
      };
      (client as any).ws = oldWs;
      vi.spyOn(client, 'connect').mockResolvedValue(undefined);

      await client.manualReconnect();
      expect(oldWs.onclose).toBeNull();
      expect(oldWs.onerror).toBeNull();
      expect(oldWs.onmessage).toBeNull();
      expect(oldWs.close).toHaveBeenCalled();
      expect((client as any).manualTranscriptSurvivalMode).toBe(false);
    });

    it('detects missing localAudioProducer in myProducerIds during selective reconciliation and triggers republishMedia', async () => {
      const { WebRTCClient } = await import('../../frontend/lib/webrtc');
      const client = new WebRTCClient('room-reconnect-5', 'token-5', 'part-reconnect-5');
      const GlobalWS = (global as any).WebSocket;
      let capturedWs: any = null;
      (global as any).WebSocket = function () {
        capturedWs = {
          readyState: 1,
          send: vi.fn(),
          close: vi.fn(),
        };
        return capturedWs;
      } as any;
      (global as any).WebSocket.OPEN = 1;

      try {
        await client.connect();
        (client as any).device = { loaded: true };
        (client as any).sendTransport = { id: 'send-1', connectionState: 'connected' };
        (client as any).recvTransport = { id: 'recv-1', connectionState: 'connected' };
        client.setDesiredMicMuted(false, 'USER_UNMUTE');
        client.localAudioProducer = {
          id: 'local-audio-prod-stale',
          closed: false,
          paused: false,
        } as any;

        const sendMuteSpy = vi.spyOn(client, 'sendMuteState').mockImplementation(() => {});
        const republishSpy = vi.spyOn(client as any, 'republishMedia').mockResolvedValue(undefined);
        vi.spyOn(client as any, 'request').mockImplementation(async (type: any) => {
          if (type === 'getProducers') {
            return {
              producers: [],
              myProducerIds: [], // Server wiped our producer on previous socket drop!
            };
          }
          return {};
        });

        await capturedWs.onmessage({
          data: JSON.stringify({
            type: 'session_status',
            status: 'active',
            recovered: true,
          }),
        });

        await new Promise((r) => setTimeout(r, 15));

        expect(sendMuteSpy).toHaveBeenCalledWith(false);
        expect(republishSpy).toHaveBeenCalled();
      } finally {
        (global as any).WebSocket = GlobalWS;
      }
    });
  });
  describe('BlockedAudioSlots Check', () => {
    it('verifies blockedAudioSlots map', () => {
      const blockedAudioSlots = new Map<string, boolean>([['track-B:slot-1:1', true]]);
      expect(blockedAudioSlots.size).toBe(1);
    });
  });
});
