import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'events';
import * as sfu from '../../src/media/sfu';

function createMockTransport(id: string) {
  const transport = new EventEmitter() as any;
  transport.id = id;
  transport.appData = {};
  transport.closed = false;
  transport.iceParameters = {};
  transport.iceCandidates = [];
  transport.dtlsParameters = {};
  transport.setMaxIncomingBitrate = vi.fn().mockResolvedValue(undefined);
  transport.close = vi.fn(() => {
    transport.closed = true;
  });

  let producerCounter = 0;
  let consumerCounter = 0;

  transport.produce = vi.fn(async (opts: any) => {
    const prod = new EventEmitter() as any;
    prod.id = `${id}-prod-${++producerCounter}`;
    prod.kind = opts.kind;
    prod.paused = !!opts.paused;
    prod.closed = false;
    prod.appData = opts.appData || {};
    prod.pause = vi.fn(async () => { prod.paused = true; });
    prod.resume = vi.fn(async () => { prod.paused = false; });
    prod.close = vi.fn(() => { prod.closed = true; });
    return prod;
  });

  const createdConsumers: any[] = [];
  transport.consume = vi.fn(async (opts: any) => {
    const cons = new EventEmitter() as any;
    cons.id = `${id}-cons-${++consumerCounter}`;
    cons.producerId = opts.producerId;
    cons.kind = opts.producerId.includes('video') ? 'video' : 'audio';
    cons.paused = !!opts.paused;
    cons.closed = false;
    cons.rtpParameters = { codecs: [] };
    cons.resume = vi.fn(async () => { cons.paused = false; });
    cons.pause = vi.fn(async () => { cons.paused = true; });
    cons.close = vi.fn(() => { cons.closed = true; });
    createdConsumers.push(cons);
    return cons;
  });

  return { transport, createdConsumers };
}

function createMockRouter(transport: any) {
  return {
    id: `router-${transport.id}`,
    closed: false,
    canConsume: vi.fn(() => true),
    createWebRtcTransport: vi.fn(async () => transport),
  } as any;
}

describe('SFU Audio Consumers Start Unpaused (Zero Resume Round-Trip Race)', () => {
  it('starts local audio consumers unpaused (paused: false) in both createConsumer and createConsumerWithCallback', async () => {
    const { transport } = createMockTransport('t-audio');
    const router = createMockRouter(transport);

    sfu.transports.set('t-audio', transport);
    const audioProducerId = await sfu.createProducer('t-audio', 'audio', {});

    // 1. createConsumer
    const res1 = await sfu.createConsumer('t-audio', audioProducerId, {}, router);
    expect(res1.kind).toBe('audio');
    expect(transport.consume).toHaveBeenLastCalledWith(
      expect.objectContaining({ producerId: audioProducerId, paused: false })
    );

    // 2. createConsumerWithCallback
    const res2 = await sfu.createConsumerWithCallback('t-audio', audioProducerId, {}, router, vi.fn());
    expect(res2.kind).toBe('audio');
    expect(transport.consume).toHaveBeenLastCalledWith(
      expect.objectContaining({ producerId: audioProducerId, paused: false })
    );

    sfu.closeTransport('t-audio');
  });

  it('keeps video consumers paused (paused: true) until client attaches and sends resume', async () => {
    const { transport, createdConsumers } = createMockTransport('t-video');
    const router = createMockRouter(transport);

    sfu.transports.set('t-video', transport);
    const videoProducerId = await sfu.createProducer('t-video', 'video', {});

    // Override consumer kind detection to match video producer ID
    transport.consume.mockImplementationOnce(async (opts: any) => {
      const cons = new EventEmitter() as any;
      cons.id = 't-video-cons-1';
      cons.producerId = opts.producerId;
      cons.kind = 'video';
      cons.paused = !!opts.paused;
      cons.closed = false;
      cons.rtpParameters = { codecs: [] };
      cons.resume = vi.fn(async () => { cons.paused = false; });
      cons.close = vi.fn(() => { cons.closed = true; });
      createdConsumers.push(cons);
      return cons;
    });

    const res = await sfu.createConsumerWithCallback('t-video', videoProducerId, {}, router, vi.fn());
    expect(res.kind).toBe('video');
    expect(transport.consume).toHaveBeenLastCalledWith(
      expect.objectContaining({ producerId: videoProducerId, paused: true })
    );
    expect(createdConsumers[0].paused).toBe(true);
    expect(createdConsumers[0].resume).not.toHaveBeenCalled();

    // Resuming the paused video consumer works normally
    const resumeRes = await sfu.resumeConsumer(res.id);
    expect(resumeRes).toEqual({ success: true });
    expect(createdConsumers[0].resume).toHaveBeenCalledTimes(1);
    expect(createdConsumers[0].paused).toBe(false);

    sfu.closeTransport('t-video');
  });

  it('immediately unpauses piped/relay audio consumers not present in local producers map, while keeping piped video paused', async () => {
    const { transport, createdConsumers } = createMockTransport('t-relay');
    const router = createMockRouter(transport);

    sfu.transports.set('t-relay', transport);

    // Piped audio producer not registered in local `producers` map
    const pipedAudioId = 'piped-audio-remote-1';
    await sfu.createConsumerWithCallback('t-relay', pipedAudioId, {}, router, vi.fn());
    expect(createdConsumers[0].kind).toBe('audio');
    expect(createdConsumers[0].resume).toHaveBeenCalledTimes(1);
    expect(createdConsumers[0].paused).toBe(false);

    // Piped video producer not registered in local `producers` map
    const pipedVideoId = 'piped-video-remote-1';
    await sfu.createConsumerWithCallback('t-relay', pipedVideoId, {}, router, vi.fn());
    expect(createdConsumers[1].kind).toBe('video');
    expect(createdConsumers[1].resume).not.toHaveBeenCalled();
    expect(createdConsumers[1].paused).toBe(true);

    sfu.closeTransport('t-relay');
  });

  it('treats resumeConsumer() on an already-unpaused audio consumer as a fast no-op success', async () => {
    const { transport, createdConsumers } = createMockTransport('t-noop');
    const router = createMockRouter(transport);

    sfu.transports.set('t-noop', transport);
    const audioProducerId = await sfu.createProducer('t-noop', 'audio', {});
    const res = await sfu.createConsumerWithCallback('t-noop', audioProducerId, {}, router, vi.fn());

    expect(createdConsumers[0].paused).toBe(false);
    const resumeRes = await sfu.resumeConsumer(res.id);
    expect(resumeRes).toEqual({ success: true });
    expect(createdConsumers[0].resume).not.toHaveBeenCalled();

    sfu.closeTransport('t-noop');
  });

  it('preserves muted-on-join behavior at the Producer level (paused: true on producer)', async () => {
    const { transport } = createMockTransport('t-muted-join');
    const router = createMockRouter(transport);

    sfu.transports.set('t-muted-join', transport);
    const mutedProducerId = await sfu.createProducer('t-muted-join', 'audio', {}, undefined, undefined, undefined, undefined, undefined, true);

    expect(transport.produce).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'audio', paused: true })
    );
    expect(sfu.getProducer(mutedProducerId)?.paused).toBe(true);

    sfu.closeTransport('t-muted-join');
  });
});
