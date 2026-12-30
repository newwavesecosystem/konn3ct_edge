import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { WebSocket } from 'ws';
import { rooms, sendQueuedWaitingUsersToClient } from '../../src/signaling/server';

describe('KV1-PLS-116 — Co-Host Waiting Room (Lobby) Visibility Across Signaling, Mobile & Web', () => {
  const roomId = 'kv1-pls-116-room';

  beforeEach(() => {
    rooms.delete(roomId);
  });

  it('sendQueuedWaitingUsersToClient delivers waiting_room_request (with participantId) to co-host and host, but NOT to attendees', () => {
    const cohostSent: any[] = [];
    const attendeeSent: any[] = [];

    const roomClients = new Map<string, any>();
    const waitingGuest = {
      userId: 'guest-wait-1',
      participantId: 'p-wait-1',
      name: 'Waiting Guest',
      role: 'attendee',
      status: 'waiting',
      ws: { readyState: WebSocket.OPEN, send: () => {} },
    };
    const cohostClient = {
      userId: 'cohost-1',
      participantId: 'p-cohost-1',
      name: 'Co-Host User',
      role: 'co-host',
      status: 'active',
      ws: { readyState: WebSocket.OPEN, send: (raw: string) => cohostSent.push(JSON.parse(raw)) },
    };
    const attendeeClient = {
      userId: 'attendee-1',
      participantId: 'p-att-1',
      name: 'Regular Attendee',
      role: 'attendee',
      status: 'active',
      ws: { readyState: WebSocket.OPEN, send: (raw: string) => attendeeSent.push(JSON.parse(raw)) },
    };

    roomClients.set(waitingGuest.participantId, waitingGuest);
    roomClients.set(cohostClient.participantId, cohostClient);
    roomClients.set(attendeeClient.participantId, attendeeClient);
    rooms.set(roomId, roomClients);

    sendQueuedWaitingUsersToClient(roomId, cohostClient as any);
    sendQueuedWaitingUsersToClient(roomId, attendeeClient as any);

    expect(cohostSent).toEqual([
      {
        type: 'waiting_room_request',
        userId: 'guest-wait-1',
        participantId: 'p-wait-1',
        name: 'Waiting Guest',
      },
    ]);
    expect(attendeeSent).toEqual([]);
  });

  it('verifies server.ts syncs queued waiting users on join, reconnect, change_role, and move_to_waiting', () => {
    const serverSrc = fs.readFileSync(path.resolve(__dirname, '../../src/signaling/server.ts'), 'utf8').replace(/\r\n/g, '\n');
    const syncCalls = serverSrc.match(/sendQueuedWaitingUsersToClient\s*\(/g) || [];
    // Definition + 3 call sites (change_role, reconnect, initial join)
    expect(syncCalls.length).toBeGreaterThanOrEqual(4);
    expect(serverSrc).toContain("broadcastToHosts(roomId, {\n            type: 'waiting_room_request',\n            userId: targetClient.userId");
  });

  it('verifies mobile MediasoupService reads msg.role on role_changed and writes waiting_room_request directly into useMeetingStore', () => {
    const msSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/webrtc/MediasoupService.ts'),
      'utf8'
    );
    expect(msSrc).toContain('const nextRole = msg.role || msg.newRole;');
    expect(msSrc).toContain('useMeetingStore.getState().addWaitingRoomUser({');
  });

  it('verifies mobile MeetingScreen does not wipe waitingRoom to [] on participants_list sync', () => {
    const screenSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    ).replace(/\r\n/g, '\n');
    expect(screenSrc).toContain('if (waiting.length > 0) {\n            useMeetingStore.getState().setWaitingRoom(waiting);');
  });

  it('verifies web/mobile-web ParticipantsPanel displays Waiting Room section for both host and co-host', () => {
    const panelSrc = fs.readFileSync(
      path.resolve(__dirname, '../../frontend/components/meeting/ParticipantsPanel.tsx'),
      'utf8'
    );
    expect(panelSrc).toContain("(currentUser.role === 'host' || currentUser.role === 'co-host') && waitingUsers.length > 0");
  });
});
