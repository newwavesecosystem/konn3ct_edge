import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock mediasoup and transcriber before importing sfu
vi.mock('mediasoup', () => ({
  createWorker: vi.fn(),
}));
vi.mock('../../src/media/transcriber', () => ({
  startTranscription: vi.fn().mockResolvedValue(undefined),
  pauseTranscription: vi.fn(),
  stopTranscription: vi.fn(),
}));

// Mock redis before importing RedisMediaController
vi.mock('../../src/redis', () => {
  const mockSub = {
    subscribe: vi.fn().mockResolvedValue(undefined),
    psubscribe: vi.fn().mockResolvedValue(undefined),
    on: vi.fn(),
  };
  const mockRedis = {
    get: vi.fn().mockResolvedValue('media-pod-1'),
    set: vi.fn().mockResolvedValue('OK'),
    keys: vi.fn().mockResolvedValue(['media:node:media-pod-1:heartbeat']),
    publish: vi.fn().mockResolvedValue(1),
  };
  return {
    redis: mockRedis,
    duplicateRedis: vi.fn(() => mockSub),
  };
});

describe('SFU Multi-Worker Relay Piping & RedisMediaController Direction Forwarding', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('forwards direction ("send" | "recv") and transportId in RedisMediaController RPC calls', async () => {
    const { RedisMediaController } = await import('../../src/services/RedisMediaController');
    const controller = new RedisMediaController();
    const rpcSpy = vi.spyOn(controller as any, 'rpcCall').mockResolvedValue({ id: 'transport-1' });

    await controller.createWebRtcTransport('room-123', 'recv');
    expect(rpcSpy).toHaveBeenCalledWith('createWebRtcTransport', ['room-123', 'recv'], 'room-123');

    await controller.canConsume('room-123', 'prod-1', { codecs: [] }, 'transport-1');
    expect(rpcSpy).toHaveBeenCalledWith('canConsume', ['room-123', 'prod-1', { codecs: [] }, 'transport-1'], 'room-123');

    await controller.closeProducer('prod-1', 'room-123');
    expect(rpcSpy).toHaveBeenCalledWith('closeProducer', ['prod-1', 'room-123'], 'room-123');
  });

  it('awaits primaryRouter.pipeToRouter before createProducer resolves so relay consumers never race', async () => {
    const sfu = await import('../../src/media/sfu');

    let pipeResolved = false;
    const mockPrimaryRouter: any = {
      id: 'primary-router-1',
      closed: false,
      close: vi.fn(),
      pipeToRouter: vi.fn().mockImplementation(async () => {
        await new Promise((r) => setTimeout(r, 30));
        pipeResolved = true;
      }),
    };

    const mockRelayRouter: any = {
      id: 'relay-router-1',
      closed: false,
      close: vi.fn(),
    };

    const mockProducer: any = {
      id: 'producer-audio-1',
      kind: 'audio',
      closed: false,
      on: vi.fn(),
      close: vi.fn(),
    };

    const mockSendTransport: any = {
      id: 'send-transport-1',
      closed: false,
      appData: { direction: 'send' },
      produce: vi.fn().mockResolvedValue(mockProducer),
      close: vi.fn(),
    };

    sfu.routers.set('room-pipe-race', mockPrimaryRouter);
    sfu.roomRelayRouters.set('room-pipe-race', [mockRelayRouter]);
    sfu.transports.set('send-transport-1', mockSendTransport);

    const producerId = await sfu.createProducer(
      'send-transport-1',
      'audio',
      { codecs: [] },
      'room-pipe-race',
      'user-1',
      'User One',
      { role: 'participant' },
      { source: 'mic' },
      true
    );

    expect(producerId).toBe('producer-audio-1');
    expect(mockPrimaryRouter.pipeToRouter).toHaveBeenCalledWith({
      producerId: 'producer-audio-1',
      router: mockRelayRouter,
    });
    // Must be true BEFORE createProducer returns!
    expect(pipeResolved).toBe(true);

    sfu.closeRouter('room-pipe-race');
    sfu.transports.delete('send-transport-1');
  });

  it('reconciles missing audio consumer when active_speaker fires on WebRTCClient', async () => {
    const { WebRTCClient } = await import('../../frontend/lib/webrtc');
    const manager = new WebRTCClient('room-1', 'token-1', 'ws://localhost:4000');
    manager.userId = 'listener-user';
    manager.participantId = 'listener-part';
    (manager as any).device = { loaded: true, rtpCapabilities: { codecs: [] } };
    (manager as any).recvTransport = { id: 'recv-t-1', closed: false };

    const reqSpy = vi.spyOn(manager as any, 'request').mockResolvedValue({
      producers: [
        {
          producerId: 'speaker-audio-prod-1',
          participantId: 'speaker-part-1',
          userId: 'speaker-user-1',
          name: 'Speaker One',
          kind: 'audio',
          appData: { source: 'mic' },
        },
      ],
    });
    const consumeSpy = vi.spyOn(manager as any, 'consumeRemoteStream').mockResolvedValue(undefined);

    (manager as any).reconcileMissingSpeakerAudio(['speaker-user-1'], ['speaker-part-1']);

    await new Promise((r) => setTimeout(r, 20));
    expect(reqSpy).toHaveBeenCalledWith('getProducers', 'producersList');
    expect(consumeSpy).toHaveBeenCalledWith(
      'speaker-audio-prod-1',
      'speaker-part-1',
      'speaker-user-1',
      'Speaker One',
      'audio',
      { source: 'mic' }
    );
  });
});
