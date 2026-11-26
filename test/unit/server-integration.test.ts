import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer, Server as HttpServer } from 'http';
import WebSocket from 'ws';
import express from 'express';

vi.mock('ioredis', () => {
  const globalHandlers: Record<string, Array<(...args: any[]) => void>> = {};
  const mockHashes: Record<string, Record<string, string>> = {};
  const mockStrings: Record<string, string> = {};
  class MockRedis {
    on = vi.fn().mockImplementation((event: string, fn: (...args: any[]) => void) => {
      if (!globalHandlers[event]) globalHandlers[event] = [];
      globalHandlers[event].push(fn);
      return this;
    });
    publish = vi.fn().mockImplementation(async (channel: string, message: string) => {
      const list = globalHandlers['message'] || [];
      list.forEach(fn => fn(channel, message));
      return 1;
    });
    get = vi.fn().mockImplementation(async (key: string) => mockStrings[key] || null);
    set = vi.fn().mockImplementation(async (key: string, val: string) => { mockStrings[key] = val; return 'OK'; });
    expire = vi.fn().mockResolvedValue(1);
    subscribe = vi.fn().mockResolvedValue(1);
    psubscribe = vi.fn().mockResolvedValue(1);
    del = vi.fn().mockResolvedValue(1);
    hget = vi.fn().mockImplementation(async (key: string, field: string) => {
      return mockHashes[key] ? mockHashes[key][field] || null : null;
    });
    hset = vi.fn().mockImplementation(async (key: string, field: string, value: string) => {
      if (!mockHashes[key]) mockHashes[key] = {};
      if (typeof field === 'object' && field !== null) Object.assign(mockHashes[key], field); else mockHashes[key][field] = value;
      return 1;
    });
    hdel = vi.fn().mockImplementation(async (key: string, field: string) => {
      if (mockHashes[key] && mockHashes[key][field]) {
        delete mockHashes[key][field];
        return 1;
      }
      return 0;
    });
    hgetall = vi.fn().mockImplementation(async (key: string) => {
      return mockHashes[key] || {};
    });
    eval = vi.fn().mockResolvedValue(null);
    multi = vi.fn().mockReturnValue({
      hset: vi.fn().mockReturnThis(),
      hget: vi.fn().mockReturnThis(),
      hgetall: vi.fn().mockReturnThis(),
      del: vi.fn().mockReturnThis(),
      exec: vi.fn().mockResolvedValue([]),
    });
    setnx = vi.fn().mockResolvedValue(1);
    keys = vi.fn().mockResolvedValue([]);
    lrange = vi.fn().mockResolvedValue([]);
    ping = vi.fn().mockResolvedValue('PONG');
    pipeline = vi.fn().mockImplementation(() => {
      const p: any = { exec: vi.fn().mockResolvedValue([]) };
      return new Proxy(p, {
        get(target, prop) {
          if (prop in target) return target[prop];
          return vi.fn().mockReturnValue(p);
        }
      });
    });
    duplicate = vi.fn().mockImplementation(() => this);
  }
  return { default: MockRedis };
});

vi.mock('../../src/db', () => ({
  db: {
    room: {
      findUnique: vi.fn().mockImplementation(async ({ where }) => {
        if (where?.slug === 'ispon' || where?.slug === 'missing-room-404') return null;
        return { id: where?.id || where?.slug || 'test-room-1', aiFeaturesEnabled: true, slug: where?.slug || 'test-slug', settings: {}, isWaitingRoomEnabled: where?.slug === 'waiting-room-test' };
      }),
      findFirst: vi.fn().mockImplementation(async ({ where }) => {
        if (where?.slug?.equals?.toLowerCase() === 'ispon') {
          return { id: 'room-ispon-1', aiFeaturesEnabled: true, slug: 'ISPON', name: 'ISPON Live', settings: {}, isWaitingRoomEnabled: false };
        }
        return null;
      }),
    },
    chatMessage: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    meetingPoll: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockImplementation(async ({ data }) => data),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    sharedNote: {
      findUnique: vi.fn().mockResolvedValue(null),
    },
    meetingQA: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    recording: {
      findFirst: vi.fn().mockResolvedValue(null),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    liveStream: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    $transaction: vi.fn((cb) => cb()),
  },
}));

vi.mock('../../src/media/sfu', () => ({
  setupAudioObserver: vi.fn().mockResolvedValue(undefined),
  cleanupAudioObserver: vi.fn(),
  getProducer: vi.fn(),
  closeProducer: vi.fn(),
  closeTransport: vi.fn(),
  closeRouter: vi.fn(),
  getOrCreateRouter: vi.fn().mockResolvedValue({}),
}));

import jwt from 'jsonwebtoken';
import { initializeSignaling, buildParticipantsListPayload } from '../../src/signaling/server';
import { logger } from '../../src/logger';

describe('Signaling Server Integration', { timeout: 15000 }, () => {
  let server: HttpServer;
  let port: number;
  let wsUrl: string;

  beforeAll(async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    process.env.JWT_SECRET = 'dummy_secret_that_is_at_least_32_characters_long';
    process.env.TURN_SECRET = 'dummy_turn';
    const app = express();
    server = createServer(app);
    initializeSignaling(server);
    
    await new Promise<void>((resolve) => {
      server.listen(0, () => {
        const address = server.address() as any;
        port = address.port;
        wsUrl = `ws://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    vi.useRealTimers();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it('rejects connection without roomId or token', async () => {
    return new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`${wsUrl}/signal?token=invalid`);
      
      ws.on('unexpected-response', (req, res) => {
        expect(res.statusCode).toBe(401);
        resolve();
      });

      ws.on('open', () => {
        reject(new Error('Connection should not have opened'));
      });
    });
  });

  it('logs user-agent and device on connection', async () => {
    return new Promise<void>((resolve, reject) => {
      const infoSpy = vi.spyOn(logger, 'info');

      const secret = process.env.JWT_SECRET || 'your-secret-key';
      const validToken = jwt.sign({ userId: 'test-user-agent', email: 'ua@conn3ct', name: 'UA', role: 'audience' }, secret);
      const ws = new WebSocket(`${wsUrl}/signal?token=${validToken}&roomId=test-slug&participantId=ua-1`, {
        headers: {
          'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'
        }
      });
      
      ws.on('open', () => {
        setTimeout(() => {
          const logCall = infoSpy.mock.calls.find((call: any) => call[0] && call[0].includes('agent="Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)"'));
          expect(logCall).toBeDefined();
          ws.close();
          resolve();
        }, 50);
      });

      ws.on('error', reject);
    });
  });

  it('connects to bot test room', async () => {
    return new Promise<void>((resolve, reject) => {
      const secret = process.env.JWT_SECRET || 'your-secret-key';
      const validToken = jwt.sign({ userId: 'bot-1', email: 'bot@conn3ct', name: 'Bot', role: 'bot' }, secret);
      const url = `${wsUrl}/signal?roomId=test-room-1&token=${validToken}&participantId=part-1`;
      
      const ws = new WebSocket(url);
      
      ws.on('open', () => {
        // Send a ping message
        ws.send(JSON.stringify({ type: 'ping' }));
        
        // Send a chat message
        ws.send(JSON.stringify({ type: 'chat', message: 'Hello server' }));
        
        // Send mute state
        ws.send(JSON.stringify({ type: 'mute_state', isMicOn: false }));
        
        // Send camera state
        ws.send(JSON.stringify({ type: 'camera_state', isCameraOn: false }));

        // Send hand raise
        ws.send(JSON.stringify({ type: 'hand_raise', hasRaisedHand: true }));
        
        // Start recording
        ws.send(JSON.stringify({ type: 'start_recording' }));

        // Stop recording
        ws.send(JSON.stringify({ type: 'stop_recording' }));
        
        // Other actions
        ws.send(JSON.stringify({ type: 'reaction', reaction: '👍' }));
        ws.send(JSON.stringify({ type: 'poll_create', poll: { question: '?', options: [] } }));
        ws.send(JSON.stringify({ type: 'sync_panel', activePanel: 'chat' }));
        ws.send(JSON.stringify({ type: 'admit_user', userId: 'user-2' }));
        
        // Leave meeting
        ws.send(JSON.stringify({ type: 'leave_meeting' }));

        // Give server a moment to process before closing
        setTimeout(() => {
          ws.close();
          resolve();
        }, 50);
      });

      ws.on('unexpected-response', (req, res) => {
        reject(new Error(`Unexpected response: ${res.statusCode}`));
      });
    });
  });

  it('allows co-host to create polls and retains role on reconnect', async () => {
    return new Promise<void>(async (resolve, reject) => {
      // Create a mock co-host token
      const secret = process.env.JWT_SECRET || 'your-secret-key';
      const cohostToken = jwt.sign({ userId: 'cohost-1', email: 'cohost@conn3ct', name: 'Co-Host', role: 'co-host' }, secret);
      const url = `${wsUrl}/signal?roomId=test-room-1&token=${cohostToken}&participantId=part-cohost`;
      
      const ws = new WebSocket(url);
      
      ws.on('open', () => {
        // Send a poll create message
        ws.send(JSON.stringify({ 
          type: 'poll_create', 
          pollId: 'poll-123',
          question: 'Is this working?',
          options: ['Yes', 'No']
        }));
        
        setTimeout(() => {
          ws.close();
        }, 50);
      });

      ws.on('close', () => {
        // Reconnect with same participantId
        const reconnectUrl = `${wsUrl}/signal?roomId=test-room-1&token=${cohostToken}&participantId=part-cohost`;
        const wsReconnect = new WebSocket(reconnectUrl);
        
        let receivedSessionStatus = false;
        
        wsReconnect.on('message', (data: Buffer) => {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'session_status') {
             expect(msg.role).toBe('co-host');
             wsReconnect.close();
             resolve();
          }
        });

        wsReconnect.on('open', () => {});
      });
      
      ws.on('unexpected-response', (req, res) => {
        reject(new Error(`Unexpected response: ${res.statusCode}`));
      });
    });
  });

  it('allows co-host to broadcast poll creation successfully', async () => {
    return new Promise<void>((resolve, reject) => {
      // Client 1 (Viewer)
      const secret = process.env.JWT_SECRET || 'your-secret-key';
      const viewerToken = jwt.sign({ userId: 'viewer-1', email: 'viewer@conn3ct', name: 'Viewer', role: 'audience' }, secret);
      
      const wsViewer = new WebSocket(`${wsUrl}/signal?roomId=test-room-1&token=${viewerToken}&participantId=part-viewer`);

      wsViewer.on('open', () => {
        // Client 2 (Co-Host)
        const cohostToken = jwt.sign({ userId: 'cohost-2', email: 'cohost@conn3ct', name: 'Co-Host', role: 'co-host' }, secret);
        const wsCohost = new WebSocket(`${wsUrl}/signal?roomId=test-room-1&token=${cohostToken}&participantId=part-cohost-2`);
        
        wsViewer.on('message', (data: Buffer) => {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'poll_create') {
            expect(msg.question).toBe('Is the test working?');
            wsViewer.close();
            wsCohost.close();
            resolve();
          }
        });

        wsCohost.on('open', () => {
          // Send a poll create message
          wsCohost.send(JSON.stringify({ 
            type: 'poll_create', 
            pollId: 'poll-456',
            question: 'Is the test working?',
            options: ['Yes', 'No']
          }));
        });
      });
    });
  });

  it('syncs isMuted state in participants_list and user_joined', async () => {
    return new Promise<void>((resolve, reject) => {
      const secret = process.env.JWT_SECRET || 'your-secret-key';
      const viewerToken = jwt.sign({ userId: 'test-viewer', email: 'v@conn3ct', name: 'Viewer', role: 'attendee' }, secret);
      const wsViewer = new WebSocket(`${wsUrl}/signal?roomId=test-room-1&token=${viewerToken}&participantId=part-viewer-mute`);

      wsViewer.on('message', (data: any) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'participants_list') {
          const me = msg.participants.find((p: any) => p.participantId === 'part-viewer-mute');
          console.log('TEST: participants list size =', msg.participants.length, 'me found?', !!me);
          if (me) {
            expect(me.isMuted).toBeDefined();

            // Send mute_state to false
            console.log('TEST SENDING MUTE_STATE');
            wsViewer.send(JSON.stringify({
              type: 'mute_state',
              isMuted: false
            }));
          }
        }

        if (msg.type === 'mute_state' && msg.participantId === 'part-viewer-mute' || msg.senderParticipantId === 'test-viewer') {
           if (msg.isMuted === false) {
             wsViewer.close();
             resolve();
           }
        }
      });
      
      wsViewer.on('error', reject);
    });
  });

  it('allows co-hosts to broadcast ecinema_update', async () => {
    return new Promise<void>((resolve, reject) => {
      const secret = process.env.JWT_SECRET || 'your-secret-key';
      const hostToken = jwt.sign({ userId: 'ecinema-host', email: 'host@conn3ct', name: 'Host', role: 'host' }, secret);
      const cohostToken = jwt.sign({ userId: 'ecinema-cohost', email: 'cohost@conn3ct', name: 'CoHost', role: 'co-host' }, secret);
      
      const wsHost = new WebSocket(`${wsUrl}/signal?roomId=test-room-ecinema&token=${hostToken}&participantId=part-ecinema-host`);
      const wsCohost = new WebSocket(`${wsUrl}/signal?roomId=test-room-ecinema&token=${cohostToken}&participantId=part-ecinema-cohost`);

      let hostConnected = false;
      let cohostConnected = false;

      const attemptAction = () => {
        if (hostConnected && cohostConnected) {
          // Cohost broadcasts an ecinema update
          wsCohost.send(JSON.stringify({ 
            type: 'ecinema_update', 
            link: 'https://youtube.com/watch?v=123'
          }));
        }
      };

      wsHost.on('open', () => { hostConnected = true; attemptAction(); });
      wsCohost.on('open', () => { cohostConnected = true; attemptAction(); });

      // Host listens for the broadcast
      wsHost.on('message', (data: any) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'ecinema_update' && msg.link === 'https://youtube.com/watch?v=123') {
          wsHost.close();
          wsCohost.close();
          resolve();
        }
      });
      
      wsHost.on('error', reject);
      wsCohost.on('error', reject);
    });
  });

  it('responds with pong to ping messages from waiting-room participants and increments sessionStateVersion on reconnect', async () => {
    return new Promise<void>((resolve, reject) => {
      const secret = process.env.JWT_SECRET || 'your-secret-key';
      const waitingToken = jwt.sign({ userId: 'waiting-user-1', email: 'w@conn3ct', name: 'WaitingUser', role: 'attendee' }, secret);
      const ws1 = new WebSocket(`${wsUrl}/signal?roomId=waiting-room-test&token=${waitingToken}&participantId=part-waiting-1`);

      let initialVersion = 0;

      ws1.on('message', (data: Buffer) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'session_status') {
          expect(msg.status).toBe('waiting');
          initialVersion = msg.sessionStateVersion;
          ws1.send(JSON.stringify({ type: 'ping', timestamp: 12345 }));
        } else if (msg.type === 'pong') {
          expect(msg.timestamp).toBe(12345);
          ws1.close();
        }
      });

      ws1.on('close', () => {
        const ws2 = new WebSocket(`${wsUrl}/signal?roomId=waiting-room-test&token=${waitingToken}&participantId=part-waiting-1`);
        ws2.on('message', (data: Buffer) => {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'session_status') {
            expect(msg.status).toBe('waiting');
            expect(msg.sessionStateVersion).toBeGreaterThan(initialVersion);
            ws2.close();
            resolve();
          }
        });
        ws2.on('error', reject);
      });

      ws1.on('error', reject);
    });
  });

  it('does not resurrect left or reconnected users when a new user joins later', async () => {
    return new Promise<void>((resolve, reject) => {
      const secret = process.env.JWT_SECRET || 'your-secret-key';
      const userAToken = jwt.sign({ userId: 'user-a-ghost', email: 'a@conn3ct', name: 'User A', role: 'attendee' }, secret);
      const userBToken = jwt.sign({ userId: 'user-b-fresh', email: 'b@conn3ct', name: 'User B', role: 'attendee' }, secret);

      const wsA1 = new WebSocket(`${wsUrl}/signal?roomId=test-room-1&token=${userAToken}&participantId=part-a-1`);
      wsA1.on('open', () => {
        const wsA2 = new WebSocket(`${wsUrl}/signal?roomId=test-room-1&token=${userAToken}&participantId=part-a-2`);
        wsA2.on('message', (data: Buffer) => {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'session_status' && msg.status === 'active') {
            wsA2.send(JSON.stringify({ type: 'leave_meeting' }));
          }
        });

        wsA2.on('close', () => {
          const wsB = new WebSocket(`${wsUrl}/signal?roomId=test-room-1&token=${userBToken}&participantId=part-b-1`);
          wsB.on('message', (data: Buffer) => {
            const msg = JSON.parse(data.toString());
            if (msg.type === 'participants_list') {
              const ghostFound = msg.participants.some((p: any) => p.userId === 'user-a-ghost' || p.participantId === 'part-a-1' || p.participantId === 'part-a-2');
              expect(ghostFound).toBe(false);
              const userBFound = msg.participants.some((p: any) => p.userId === 'user-b-fresh' && p.participantId === 'part-b-1');
              expect(userBFound).toBe(true);
              wsB.close();
              resolve();
            }
          });
          wsB.on('error', reject);
        });
        wsA2.on('error', reject);
      });
      wsA1.on('error', reject);
    });
  });

  it('truncates participants_list at 500+ participants while preserving full list below 500', () => {
    const under500 = Array.from({ length: 499 }, (_, i) => ({
      participantId: `p-${i}`,
      userId: `u-${i}`,
      name: `User ${i}`,
      role: i === 0 ? 'host' : 'attendee',
      isMuted: true,
      isCameraOn: false,
    }));
    const resUnder = buildParticipantsListPayload('room-test', under500);
    expect(resUnder.isLargeRoomRosterTruncated).toBe(false);
    expect(resUnder.participants.length).toBe(499);
    expect(resUnder.totalParticipantCount).toBe(499);

    const over500 = Array.from({ length: 650 }, (_, i) => ({
      participantId: `p-${i}`,
      userId: `u-${i}`,
      name: `User ${i}`,
      role: i === 0 ? 'host' : i === 1 ? 'co-host' : 'attendee',
      isMuted: i !== 500, // User 500 is unmuted speaker
      isCameraOn: false,
    }));
    const resOver = buildParticipantsListPayload('room-test', over500, 'p-640');
    expect(resOver.isLargeRoomRosterTruncated).toBe(true);
    expect(resOver.totalParticipantCount).toBe(650);
    expect(resOver.participants.length).toBe(100);
    expect(resOver.audienceCount).toBe(550);
    expect(resOver.participants.some((p: any) => p.participantId === 'p-0')).toBe(true);
    expect(resOver.participants.some((p: any) => p.participantId === 'p-1')).toBe(true);
    expect(resOver.participants.some((p: any) => p.participantId === 'p-500')).toBe(true);
    expect(resOver.participants.some((p: any) => p.participantId === 'p-640')).toBe(true);
  });

  it('supports query_participants, request_catchup_summary, and immediate reconnecting broadcast on drop', async () => {
    return new Promise<void>((resolve, reject) => {
      const secret = process.env.JWT_SECRET || 'your-secret-key';
      const hostToken = jwt.sign({ userId: 'host-q', email: 'hq@conn3ct', name: 'Host Alice', role: 'host' }, secret);
      const peerToken = jwt.sign({ userId: 'peer-q', email: 'pq@conn3ct', name: 'Bob Peer', role: 'attendee' }, secret);

      const wsHost = new WebSocket(`${wsUrl}/signal?roomId=test-room-1&token=${hostToken}&participantId=part-hq`);
      let gotQueryResult = false;
      let gotCatchUp = false;
      let gotReconnecting = false;

      const checkDone = () => {
        if (gotQueryResult && gotCatchUp && gotReconnecting) {
          wsHost.close();
          resolve();
        }
      };

      wsHost.on('message', (data: Buffer) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'session_status' && msg.status === 'active') {
          const wsPeer = new WebSocket(`${wsUrl}/signal?roomId=test-room-1&token=${peerToken}&participantId=part-pq`);
          wsPeer.on('message', (pData: Buffer) => {
            const pMsg = JSON.parse(pData.toString());
            if (pMsg.type === 'session_status' && pMsg.status === 'active') {
              wsHost.send(JSON.stringify({ type: 'query_participants', search: 'Bob', offset: 0, limit: 20 }));
              wsHost.send(JSON.stringify({ type: 'request_catchup_summary', sinceTimestamp: Date.now() - 60000 }));
              setTimeout(() => {
                wsPeer.terminate();
              }, 30);
            }
          });
          wsPeer.on('error', reject);
        } else if (msg.type === 'participants_query_result') {
          gotQueryResult = true;
          expect(Array.isArray(msg.participants)).toBe(true);
          checkDone();
        } else if (msg.type === 'catchup_summary') {
          gotCatchUp = true;
          expect(Array.isArray(msg.bullets)).toBe(true);
          expect(msg.bullets.length).toBeGreaterThan(0);
          checkDone();
        } else if (msg.type === 'network_quality' && msg.userId === 'peer-q' && msg.quality === 'reconnecting') {
          gotReconnecting = true;
          expect(msg.participantId).toBe('part-pq');
          expect(msg.degradationMode).toBe('reconnecting');
          checkDone();
        }
      });
      wsHost.on('error', reject);
    });
  });

  it('allows co-host to end_meeting for all participants and sends mediaState: reset on fresh join', async () => {
    return new Promise<void>((resolve, reject) => {
      const secret = process.env.JWT_SECRET || 'your-secret-key';
      const cohostToken = jwt.sign({ userId: 'cohost-end-1', email: 'ch@conn3ct', name: 'CoHost Sam', role: 'co-host' }, secret);
      const attendeeToken = jwt.sign({ userId: 'att-end-1', email: 'att@conn3ct', name: 'Attendee Pat', role: 'attendee' }, secret);

      const wsCohost = new WebSocket(`${wsUrl}/signal?roomId=test-room-1&token=${cohostToken}&participantId=part-ch-end`);
      let gotResetMediaState = false;

      wsCohost.on('message', (data: Buffer) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'session_status' && msg.status === 'active') {
          expect(msg.mediaState).toBe('reset');
          gotResetMediaState = true;

          const wsAttendee = new WebSocket(`${wsUrl}/signal?roomId=test-room-1&token=${attendeeToken}&participantId=part-att-end`);
          wsAttendee.on('message', (aData: Buffer) => {
            const aMsg = JSON.parse(aData.toString());
            if (aMsg.type === 'session_status' && aMsg.status === 'active') {
              wsCohost.send(JSON.stringify({ type: 'end_meeting' }));
            } else if (aMsg.type === 'session_status' && aMsg.status === 'ended') {
              expect(gotResetMediaState).toBe(true);
              wsAttendee.close();
              wsCohost.close();
              resolve();
            }
          });
          wsAttendee.on('error', reject);
        }
      });
      wsCohost.on('error', reject);
    });
  });

  it('resolves room slugs case-insensitively on WebSocket upgrade and accepts case-variant JWT roomId', async () => {
    return new Promise<void>((resolve, reject) => {
      const secret = process.env.JWT_SECRET || 'your-secret-key';
      const token = jwt.sign(
        { userId: 'ispon-user-1', email: 'ispon@conn3ct', name: 'ISPON User', role: 'attendee', roomId: 'ISPON' },
        secret
      );
      const ws = new WebSocket(`${wsUrl}/signal?roomId=ispon&token=${token}&participantId=part-ispon-1`);

      ws.on('message', (data: Buffer) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'session_status' && msg.status === 'active') {
          ws.close();
          resolve();
        }
      });
      ws.on('error', reject);
    });
  });

  it('rejects missing room on WebSocket upgrade with 404 and logs a warning', async () => {
    const warnSpy = vi.spyOn(logger, 'warn');
    const secret = process.env.JWT_SECRET || 'your-secret-key';
    const token = jwt.sign(
      { userId: 'missing-user-1', email: 'missing@conn3ct', name: 'Missing User', role: 'attendee', roomId: 'missing-room-404' },
      secret
    );

    const statusCode = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`${wsUrl}/signal?roomId=missing-room-404&token=${token}&participantId=part-missing-1`);
      ws.on('unexpected-response', (_req, res) => {
        resolve(res.statusCode || 0);
      });
      ws.on('open', () => {
        ws.close();
        reject(new Error('Expected 404 upgrade rejection, but socket opened'));
      });
      ws.on('error', () => {
        // expected after unexpected-response
      });
    });

    expect(statusCode).toBe(404);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('404 Room Not Found'));
    warnSpy.mockRestore();
  });

  it('mutes everyone except participants with an active screen share on force_mute all_except_presenters', async () => {
    const { redis } = await import('../../src/redis');
    const secret = process.env.JWT_SECRET || 'your-secret-key';
    const roomId = 'screen-presenter-mute-room';

    const hostToken = jwt.sign({ userId: 'mep-host', email: 'h@conn3ct', name: 'Host', role: 'host' }, secret);
    const presenterRoleToken = jwt.sign({ userId: 'mep-pres-no-screen', email: 'p@conn3ct', name: 'Presenter No Screen', role: 'presenter' }, secret);
    const attendeeToken = jwt.sign({ userId: 'mep-att-no-screen', email: 'a@conn3ct', name: 'Attendee No Screen', role: 'attendee' }, secret);
    const screenSharerToken = jwt.sign({ userId: 'mep-screen-sharer', email: 's@conn3ct', name: 'Screen Sharer', role: 'attendee' }, secret);

    const connectClient = (token: string, participantId: string) =>
      new Promise<{ ws: WebSocket; receivedForceMute: () => boolean }>((resolve, reject) => {
        const ws = new WebSocket(`${wsUrl}/signal?roomId=${roomId}&token=${token}&participantId=${participantId}`);
        let gotForceMute = false;
        ws.on('message', (raw: Buffer) => {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'session_status' && msg.status === 'active') {
            resolve({ ws, receivedForceMute: () => gotForceMute });
          } else if (msg.type === 'force_mute') {
            gotForceMute = true;
          }
        });
        ws.on('error', reject);
      });

    const host = await connectClient(hostToken, 'part-mep-host');
    const presenterNoScreen = await connectClient(presenterRoleToken, 'part-mep-pres');
    const attendeeNoScreen = await connectClient(attendeeToken, 'part-mep-att');
    const screenSharer = await connectClient(screenSharerToken, 'part-mep-screen');

    // Register active screen share producer for mep-screen-sharer in Redis
    await redis.hset(
      `room:${roomId}:producers`,
      'prod-screen-1',
      JSON.stringify({
        producerId: 'prod-screen-1',
        userId: 'mep-screen-sharer',
        participantId: 'part-mep-screen',
        kind: 'video',
        appData: { source: 'screen' },
      })
    );

    host.ws.send(JSON.stringify({ type: 'force_mute', target: 'all_except_presenters' }));

    await new Promise((r) => setTimeout(r, 200));

    expect(host.receivedForceMute()).toBe(true);
    expect(presenterNoScreen.receivedForceMute()).toBe(true);
    expect(attendeeNoScreen.receivedForceMute()).toBe(true);
    expect(screenSharer.receivedForceMute()).toBe(false);

    host.ws.close();
    presenterNoScreen.ws.close();
    attendeeNoScreen.ws.close();
    screenSharer.ws.close();
  });

  it('tracks chronological handRaisedAt timestamps and supports host lower_hand and lower_all_hands', async () => {
    const secret = process.env.JWT_SECRET || 'your-secret-key';
    const roomId = 'hand-raise-order-room';

    const hostToken = jwt.sign({ userId: 'hr-host', email: 'hrh@conn3ct', name: 'Host', role: 'host' }, secret);
    const user1Token = jwt.sign({ userId: 'hr-user-1', email: 'hr1@conn3ct', name: 'Zara', role: 'attendee' }, secret);
    const user2Token = jwt.sign({ userId: 'hr-user-2', email: 'hr2@conn3ct', name: 'Aaron', role: 'attendee' }, secret);

    const handEvents: any[] = [];
    const connectClient = (token: string, participantId: string, recordEvents = false) =>
      new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(`${wsUrl}/signal?roomId=${roomId}&token=${token}&participantId=${participantId}`);
        ws.on('message', (raw: Buffer) => {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'session_status' && msg.status === 'active') {
            resolve(ws);
          } else if (recordEvents && msg.type === 'hand_raise') {
            handEvents.push(msg);
          }
        });
        ws.on('error', reject);
      });

    const hostWs = await connectClient(hostToken, 'part-hr-host', true);
    const u1Ws = await connectClient(user1Token, 'part-hr-1');
    const u2Ws = await connectClient(user2Token, 'part-hr-2');

    u1Ws.send(JSON.stringify({ type: 'hand_raise', isHandRaised: true }));
    await new Promise((r) => setTimeout(r, 30));
    u2Ws.send(JSON.stringify({ type: 'hand_raise', isHandRaised: true }));
    await new Promise((r) => setTimeout(r, 100));

    const u1Raise = handEvents.find(e => e.userId === 'hr-user-1' && e.isHandRaised === true);
    const u2Raise = handEvents.find(e => e.userId === 'hr-user-2' && e.isHandRaised === true);
    expect(typeof u1Raise?.handRaisedAt).toBe('number');
    expect(typeof u2Raise?.handRaisedAt).toBe('number');
    expect(u1Raise.handRaisedAt).toBeLessThanOrEqual(u2Raise.handRaisedAt);

    // Host lowers u1's hand individually
    hostWs.send(JSON.stringify({ type: 'lower_hand', targetUserId: 'hr-user-1', targetParticipantId: 'part-hr-1' }));
    await new Promise((r) => setTimeout(r, 100));
    const u1Lower = handEvents.find(e => e.userId === 'hr-user-1' && e.isHandRaised === false);
    expect(u1Lower).toBeDefined();
    expect(u1Lower.handRaisedAt).toBeNull();

    // Host lowers all remaining hands (u2)
    hostWs.send(JSON.stringify({ type: 'lower_all_hands' }));
    await new Promise((r) => setTimeout(r, 100));
    const u2Lower = handEvents.find(e => e.userId === 'hr-user-2' && e.isHandRaised === false);
    expect(u2Lower).toBeDefined();
    expect(u2Lower.handRaisedAt).toBeNull();

    hostWs.close();
    u1Ws.close();
    u2Ws.close();
  });

  it('auto-admits all subsequent guests and notifies hosts with waiting_room_admitted_all after Admit All', async () => {
    const secret = process.env.JWT_SECRET || 'your-secret-key';
    const roomId = 'waiting-room-test';

    const hostToken = jwt.sign({ userId: 'aa-host', email: 'aah@conn3ct', name: 'Host', role: 'host' }, secret);
    const guest1Token = jwt.sign({ userId: 'aa-guest-1', email: 'g1@conn3ct', name: 'Guest 1', role: 'attendee' }, secret);
    const guest2Token = jwt.sign({ userId: 'aa-guest-2', email: 'g2@conn3ct', name: 'Guest 2', role: 'attendee' }, secret);

    let gotAdmittedAllEvent = false;
    let gotBypassSetting = false;

    const hostWs = await new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(`${wsUrl}/signal?roomId=${roomId}&token=${hostToken}&participantId=part-aa-host`);
      ws.on('message', (raw: Buffer) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'session_status' && msg.status === 'active') {
          resolve(ws);
        } else if (msg.type === 'waiting_room_admitted_all') {
          gotAdmittedAllEvent = true;
        } else if (msg.type === 'room_settings_updated' && msg.settings?.bypassWaitingRoom === true) {
          gotBypassSetting = true;
        }
      });
      ws.on('error', reject);
    });

    // Guest 1 joins while waiting room is enabled -> placed in waiting room
    let guest1BecameActive = false;
    const guest1Ws = await new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(`${wsUrl}/signal?roomId=${roomId}&token=${guest1Token}&participantId=part-aa-g1`);
      ws.on('message', (raw: Buffer) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'session_status' && msg.status === 'waiting') {
          resolve(ws);
        } else if (msg.type === 'session_status' && msg.status === 'active') {
          guest1BecameActive = true;
        }
      });
      ws.on('error', reject);
    });

    // Host clicks Admit All
    hostWs.send(JSON.stringify({ type: 'admit_all' }));
    await new Promise((r) => setTimeout(r, 150));

    expect(guest1BecameActive).toBe(true);
    expect(gotAdmittedAllEvent).toBe(true);
    expect(gotBypassSetting).toBe(true);

    // Subsequent Guest 2 joins -> automatically admitted as active without waiting
    const guest2Status = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(`${wsUrl}/signal?roomId=${roomId}&token=${guest2Token}&participantId=part-aa-g2`);
      ws.on('message', (raw: Buffer) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'session_status') {
          ws.close();
          resolve(msg.status);
        }
      });
      ws.on('error', reject);
    });

    expect(guest2Status).toBe('active');

    hostWs.terminate();
    guest1Ws.terminate();
  });

  it('allows Host & Co-Host to globally pin up to 6 participants, rejects attendees & 7th pin, and syncs to late joiners', async () => {
    const secret = process.env.JWT_SECRET || 'your-secret-key';
    const roomId = 'global-pin-room';

    const hostToken = jwt.sign({ userId: 'pin-host', email: 'ph@conn3ct', name: 'Host', role: 'host' }, secret);
    const cohostToken = jwt.sign({ userId: 'pin-cohost', email: 'pch@conn3ct', name: 'CoHost', role: 'co-host' }, secret);
    const attendeeToken = jwt.sign({ userId: 'pin-att', email: 'pa@conn3ct', name: 'Attendee', role: 'attendee' }, secret);
    const lateToken = jwt.sign({ userId: 'pin-late', email: 'pl@conn3ct', name: 'Late Joiner', role: 'attendee' }, secret);

    const hostErrors: any[] = [];
    const attendeeErrors: any[] = [];
    const pinUpdates: any[] = [];

    const connect = (token: string, pid: string, errorArr?: any[], recordPins = false) =>
      new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(`${wsUrl}/signal?roomId=${roomId}&token=${token}&participantId=${pid}`);
        ws.on('message', (raw: Buffer) => {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'session_status' && msg.status === 'active') {
            resolve(ws);
          } else if (msg.type === 'error' && errorArr) {
            errorArr.push(msg);
          } else if (msg.type === 'pinned_participants_updated' && recordPins) {
            pinUpdates.push(msg);
          }
        });
        ws.on('error', reject);
      });

    const hostWs = await connect(hostToken, 'part-pin-host', hostErrors, true);
    const cohostWs = await connect(cohostToken, 'part-pin-cohost');
    const attWs = await connect(attendeeToken, 'part-pin-att', attendeeErrors);

    // 1. Attendee cannot pin -> FORBIDDEN
    attWs.send(JSON.stringify({ type: 'pin_participant', targetUserId: 'u1', targetParticipantId: 'p1' }));
    await new Promise((r) => setTimeout(r, 80));
    expect(attendeeErrors.some(e => e.code === 'FORBIDDEN')).toBe(true);

    // 2. Host pins 5, Co-Host pins 6th -> succeeds
    for (let i = 1; i <= 5; i++) {
      hostWs.send(JSON.stringify({ type: 'pin_participant', targetUserId: `u${i}`, targetParticipantId: `p${i}` }));
      await new Promise((r) => setTimeout(r, 25));
    }
    cohostWs.send(JSON.stringify({ type: 'pin_participant', targetUserId: 'u6', targetParticipantId: 'p6' }));
    await new Promise((r) => setTimeout(r, 80));

    const latestUpdate = pinUpdates[pinUpdates.length - 1];
    expect(latestUpdate?.pinnedParticipants).toHaveLength(6);

    // 3. 7th pin rejected with PIN_LIMIT_REACHED
    hostWs.send(JSON.stringify({ type: 'pin_participant', targetUserId: 'u7', targetParticipantId: 'p7' }));
    await new Promise((r) => setTimeout(r, 80));
    expect(hostErrors.some(e => e.code === 'PIN_LIMIT_REACHED')).toBe(true);

    // 4. Late joiner immediately receives the 6 pinned participants
    const latePins = await new Promise<any[]>((resolve, reject) => {
      const ws = new WebSocket(`${wsUrl}/signal?roomId=${roomId}&token=${lateToken}&participantId=part-pin-late`);
      ws.on('message', (raw: Buffer) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'pinned_participants_updated') {
          ws.terminate();
          resolve(msg.pinnedParticipants);
        }
      });
      ws.on('error', reject);
    });
    expect(latePins).toHaveLength(6);

    // 5. Unpin 1 -> 5 left; Clear all -> 0 left
    cohostWs.send(JSON.stringify({ type: 'unpin_participant', targetUserId: 'u6', targetParticipantId: 'p6' }));
    await new Promise((r) => setTimeout(r, 80));
    expect(pinUpdates[pinUpdates.length - 1]?.pinnedParticipants).toHaveLength(5);

    hostWs.send(JSON.stringify({ type: 'clear_pinned_participants' }));
    await new Promise((r) => setTimeout(r, 80));
    expect(pinUpdates[pinUpdates.length - 1]?.pinnedParticipants).toHaveLength(0);

    hostWs.terminate();
    cohostWs.terminate();
    attWs.terminate();
  });
});
