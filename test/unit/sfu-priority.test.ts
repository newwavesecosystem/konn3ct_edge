import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../../src/media/transcriber', () => ({
  startTranscription: vi.fn().mockResolvedValue(undefined),
  pauseTranscription: vi.fn(),
  stopTranscription: vi.fn(),
  updateUserSpokenLanguage: vi.fn(),
}));

import {
  consumers,
  producers,
  setConsumerPreferredLayersAndPriority,
} from '../../src/media/sfu';

describe('SFU Consumer Priority & Screen-Share BWE Starvation Guard (HF002.4)', () => {
  afterEach(() => {
    consumers.clear();
    producers.clear();
  });

  it('clamps SimpleConsumer / screen-share priority to 1 so screen-share motion never starves SimulcastConsumer cameras to spatialLayer -1, and clamps camera priority to 2..254', async () => {
    const screenSetPriority = vi.fn().mockResolvedValue(undefined);
    const screenSetPreferredLayers = vi.fn().mockResolvedValue(undefined);
    const camSetPriority = vi.fn().mockResolvedValue(undefined);
    const camSetPreferredLayers = vi.fn().mockResolvedValue(undefined);

    producers.set('prod-screen-1', {
      id: 'prod-screen-1',
      closed: false,
      paused: false,
      kind: 'video',
      appData: { source: 'screen' },
    } as any);
    consumers.set('cons-screen-1', {
      id: 'cons-screen-1',
      producerId: 'prod-screen-1',
      closed: false,
      paused: false,
      kind: 'video',
      type: 'simple',
      setPriority: screenSetPriority,
      setPreferredLayers: screenSetPreferredLayers,
    } as any);

    producers.set('prod-cam-1', {
      id: 'prod-cam-1',
      closed: false,
      paused: false,
      kind: 'video',
      appData: { source: 'camera' },
    } as any);
    consumers.set('cons-cam-1', {
      id: 'cons-cam-1',
      producerId: 'prod-cam-1',
      closed: false,
      paused: false,
      kind: 'video',
      type: 'simulcast',
      setPriority: camSetPriority,
      setPreferredLayers: camSetPreferredLayers,
    } as any);

    await setConsumerPreferredLayersAndPriority('cons-screen-1', 2, 2, 255);
    expect(screenSetPreferredLayers).not.toHaveBeenCalled();
    expect(screenSetPriority).toHaveBeenCalledWith(1);

    await setConsumerPreferredLayersAndPriority('cons-cam-1', 2, 2, 255);
    expect(camSetPreferredLayers).toHaveBeenCalledWith({ spatialLayer: 2, temporalLayer: 2 });
    expect(camSetPriority).toHaveBeenCalledWith(254);

    await setConsumerPreferredLayersAndPriority('cons-cam-1', 0, 2, 160);
    expect(camSetPriority).toHaveBeenLastCalledWith(160);
  });
});
