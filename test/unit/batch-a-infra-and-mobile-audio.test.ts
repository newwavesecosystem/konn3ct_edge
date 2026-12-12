import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { LocalMediaController } from '../../src/services/LocalMediaController';
import * as sfu from '../../src/media/sfu';

describe('Batch A — Cross-Pod PipeTransport IP, K8s Media Anti-Affinity & Mobile Audio Recovery', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('preserves 0.0.0.0 listenIp and returns 10.x VPC announcedIp on Linux in LocalMediaController.rpcCreatePipeTransport', async () => {
    const origPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });

    try {
      let capturedOptions: any = null;
      const mockRouter: any = {
        createPipeTransport: vi.fn(async (opts: any) => {
          capturedOptions = opts;
          return {
            id: 'pipe-relay-1',
            tuple: { localIp: '10.108.0.15', localPort: 14567 },
            srtpParameters: undefined,
          };
        }),
      };
      vi.spyOn(sfu, 'getRouter').mockReturnValue(mockRouter);

      const ctrl = new LocalMediaController();
      const res = await ctrl.rpcCreatePipeTransport({
        roomId: 'room-linux-pipe',
        primaryRouterKey: 'pod-1:r1',
        relayRouterKey: 'pod-2:r2',
        listenIp: '0.0.0.0',
        announcedIp: '10.108.0.15',
      });

      expect(capturedOptions.listenIp).toBe('0.0.0.0');
      expect(capturedOptions.announcedIp).toBe('10.108.0.15');
      expect(res.tuple.localIp).toBe('10.108.0.15');
      expect(res.tuple.localPort).toBe(14567);
    } finally {
      if (origPlatform) {
        Object.defineProperty(process, 'platform', origPlatform);
      }
    }
  });

  it('enforces requiredDuringSchedulingIgnoredDuringExecution anti-affinity for conn3ct-media in prod overlay', () => {
    const patchYaml = fs.readFileSync(
      path.resolve(__dirname, '../../k8s/overlays/prod/patch-prod-resources.yaml'),
      'utf8'
    );
    expect(patchYaml).toContain('requiredDuringSchedulingIgnoredDuringExecution:');
    expect(patchYaml).toContain('- conn3ct-media');
    expect(patchYaml).toContain('preferredDuringSchedulingIgnoredDuringExecution:');
    expect(patchYaml).toContain('- conn3ct-recorder');
  });

  it('re-attaches recvTransport connectionstatechange in Mobile restoreReceiveMedia() and retries server consumer resume', async () => {
    const mobileSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/webrtc/MediasoupService.ts'),
      'utf8'
    );

    // 1. Verify restoreReceiveMedia attaches connectionstatechange -> _handleTransportIceStateChange('recv', state)
    const restoreFnStart = mobileSrc.indexOf('async restoreReceiveMedia(');
    expect(restoreFnStart).toBeGreaterThan(-1);
    const restoreStart = mobileSrc.indexOf('this.recvTransport = this.device!.createRecvTransport(recvRes.transportParams);', restoreFnStart);
    expect(restoreStart).toBeGreaterThan(restoreFnStart);
    const restoreSlice = mobileSrc.slice(restoreStart, restoreStart + 1200);
    expect(restoreSlice).toContain("this.recvTransport.on('connectionstatechange'");
    expect(restoreSlice).toContain("this._handleTransportIceStateChange('recv', state)");

    // 2. Verify _resumeConsumerOnServer uses request('resume', 'resumed', ...) with retry backoff
    expect(mobileSrc).toContain('private async _resumeConsumerOnServer(consumerId: string, maxAttempts = 3)');
    expect(mobileSrc).toContain("await this.request('resume', 'resumed', { consumerId });");
    expect(mobileSrc).toContain('await this._resumeConsumerOnServer(consumer.id);');
  });
});
