import { describe, it, expect } from 'vitest';
import { NetworkAdaptationController } from '../lib/network-adaptation-controller';

describe('Web NetworkAdaptationController — Google Meet / Zoom Congestion Standards', () => {
  it('keeps a healthy fiber connection receiving a 250 kbps 360p webcam (0% loss) at GOOD', () => {
    const controller = new NetworkAdaptationController(0);

    // Warm-up tick
    controller.processStatsSnapshot({
      nowMs: 1000,
      rttMs: 25,
      jitterMs: 3,
      totalBytesSent: 50000,
      totalBytesRecv: 62500,
      totalPacketsSent: 100,
      totalPacketsRecv: 100,
      inboundPacketsLost: 0,
      outboundPacketsLost: 0,
      framesEncoded: 30,
      framesDropped: 0,
      availableOutgoingBitrate: 2500000,
      iceState: 'connected',
    });

    // 5 consecutive 2s ticks receiving ~250 kbps (62,500 bytes per 2s) with 0% loss
    let bytesRecv = 62500;
    let bytesSent = 50000;
    let pkts = 100;
    let lastQuality = controller.getCurrentQuality();

    for (let i = 1; i <= 5; i++) {
      bytesRecv += 62500; // 250 kbps
      bytesSent += 62500;
      pkts += 100;
      lastQuality = controller.processStatsSnapshot({
        nowMs: 4000 + i * 2000,
        rttMs: 25,
        jitterMs: 4,
        totalBytesSent: bytesSent,
        totalBytesRecv: bytesRecv,
        totalPacketsSent: pkts,
        totalPacketsRecv: pkts,
        inboundPacketsLost: 0,
        outboundPacketsLost: 0,
        framesEncoded: 30 * (i + 1),
        framesDropped: 0,
        availableOutgoingBitrate: 2500000,
        iceState: 'connected',
      });
    }

    expect(lastQuality.downlink).toBe('GOOD');
    expect(lastQuality.uplink).toBe('GOOD');
    expect(lastQuality.overall).toBe('GOOD');
  });

  it('keeps steady international cross-continent RTT (160ms–260ms, 0% loss) at GOOD', () => {
    const controller = new NetworkAdaptationController(0);

    let pkts = 0;
    let bytes = 0;
    let lastQuality = controller.getCurrentQuality();

    // Establish 250ms steady cross-continent baseline with 0% loss
    for (let i = 0; i < 6; i++) {
      pkts += 100;
      bytes += 150000;
      lastQuality = controller.processStatsSnapshot({
        nowMs: 3500 + i * 2000,
        rttMs: 250,
        jitterMs: 8,
        totalBytesSent: bytes,
        totalBytesRecv: bytes,
        totalPacketsSent: pkts,
        totalPacketsRecv: pkts,
        inboundPacketsLost: 0,
        outboundPacketsLost: 0,
        framesEncoded: 50 * (i + 1),
        framesDropped: 0,
        availableOutgoingBitrate: 2000000,
        iceState: 'connected',
      });
    }

    expect(lastQuality.uplink).toBe('GOOD');
    expect(lastQuality.downlink).toBe('GOOD');
    expect(lastQuality.overall).toBe('GOOD');
  });

  it('degrades on real packet loss + RTT inflation and recovers cleanly once congestion clears', () => {
    const controller = new NetworkAdaptationController(0);

    // 1. Healthy baseline at 40ms RTT
    let pkts = 100;
    let lost = 0;
    controller.processStatsSnapshot({
      nowMs: 4000,
      rttMs: 40,
      jitterMs: 3,
      totalBytesSent: 100000,
      totalBytesRecv: 100000,
      totalPacketsSent: pkts,
      totalPacketsRecv: pkts,
      inboundPacketsLost: lost,
      outboundPacketsLost: 0,
      framesEncoded: 30,
      framesDropped: 0,
      availableOutgoingBitrate: 2000000,
      iceState: 'connected',
    });

    // 2. Real congestion: 10% packet loss + 320ms RTT (+280ms inflation) after dwell time
    let t = 13000;
    let degraded = controller.getCurrentQuality();
    for (let i = 0; i < 3; i++) {
      pkts += 90;
      lost += 10; // 10% loss
      t += 2000;
      degraded = controller.processStatsSnapshot({
        nowMs: t,
        rttMs: 320,
        jitterMs: 45,
        totalBytesSent: 100000 + (i + 1) * 50000,
        totalBytesRecv: 100000 + (i + 1) * 50000,
        totalPacketsSent: pkts,
        totalPacketsRecv: pkts,
        inboundPacketsLost: lost,
        outboundPacketsLost: 0,
        framesEncoded: 60 + i * 30,
        framesDropped: 0,
        availableOutgoingBitrate: 1500000,
        iceState: 'connected',
      });
    }

    expect(['POOR', 'CRITICAL']).toContain(degraded.downlink);

    // 3. Congestion clears (0% loss, 40ms RTT) -> recovers smoothly back to GOOD
    let recovered = degraded;
    for (let i = 0; i < 20; i++) {
      pkts += 100;
      t += 2000;
      recovered = controller.processStatsSnapshot({
        nowMs: t,
        rttMs: 40,
        jitterMs: 3,
        totalBytesSent: 300000 + (i + 1) * 100000,
        totalBytesRecv: 300000 + (i + 1) * 100000,
        totalPacketsSent: pkts,
        totalPacketsRecv: pkts,
        inboundPacketsLost: lost,
        outboundPacketsLost: 0,
        framesEncoded: 200 + i * 30,
        framesDropped: 0,
        availableOutgoingBitrate: 2000000,
        iceState: 'connected',
      });
    }

    expect(recovered.downlink).toBe('GOOD');
    expect(recovered.overall).toBe('GOOD');
  });

  it('keeps routine mobile 4G 4% packet loss + 40ms jitter at FAIR (not POOR) so weak-connection alarms do not spam', () => {
    const controller = new NetworkAdaptationController(0);

    let pkts = 100;
    let lost = 0;
    let lastQuality = controller.getCurrentQuality();

    for (let i = 0; i < 6; i++) {
      pkts += 96;
      lost += 4; // 4% packet loss (routine 4G)
      lastQuality = controller.processStatsSnapshot({
        nowMs: 4000 + i * 2000,
        rttMs: 110,
        jitterMs: 40,
        totalBytesSent: 100000 + i * 150000,
        totalBytesRecv: 100000 + i * 150000,
        totalPacketsSent: pkts,
        totalPacketsRecv: pkts,
        inboundPacketsLost: lost,
        outboundPacketsLost: 0,
        framesEncoded: 30 * (i + 1),
        framesDropped: 0,
        availableOutgoingBitrate: 1200000,
        iceState: 'connected',
      });
    }

    expect(['GOOD', 'FAIR']).toContain(lastQuality.downlink);
    expect(lastQuality.overall).not.toBe('POOR');
    expect(lastQuality.overall).not.toBe('CRITICAL');
  });
});
