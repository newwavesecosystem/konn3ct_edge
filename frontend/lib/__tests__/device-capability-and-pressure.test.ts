import { describe, it, expect } from 'vitest';
import { detectDeviceCapability } from '../device-capability';
import { evaluateDevicePressure } from '../device-pressure-monitor';

describe('STD-RTC v1.2 Device Capability & Pressure Evaluation', () => {
  it('caps decoded video tiles to 4 on low-end hardware, 9 on mid, and 25 on high', () => {
    const low = detectDeviceCapability({ hardwareConcurrency: 2, deviceMemoryGB: 2, userAgent: 'Mozilla/5.0 (Linux; Android 11)' });
    expect(low.tier).toBe('low');
    expect(low.maxDecodedVideoTiles).toBe(4);
    expect(low.virtualBackgroundRecommended).toBe(false);

    const mid = detectDeviceCapability({ hardwareConcurrency: 4, deviceMemoryGB: 4, userAgent: 'Mozilla/5.0 (Windows NT 10.0)' });
    expect(mid.tier).toBe('mid');
    expect(mid.maxDecodedVideoTiles).toBe(9);

    const high = detectDeviceCapability({ hardwareConcurrency: 8, deviceMemoryGB: 16, userAgent: 'Mozilla/5.0 (Macintosh)' });
    expect(high.tier).toBe('high');
    expect(high.maxDecodedVideoTiles).toBe(25);
  });

  it('evaluates CPU/thermal pressure into nominal, elevated, and critical levels', () => {
    expect(evaluateDevicePressure({}).level).toBe('nominal');

    const elevated = evaluateDevicePressure({ qualityLimitationReason: 'cpu', avgEncodeTimeMs: 30 });
    expect(elevated.level).toBe('elevated');
    expect(elevated.shouldCapUplinkToMedium).toBe(true);

    const critical = evaluateDevicePressure({ computePressureState: 'critical' });
    expect(critical.level).toBe('critical');
    expect(critical.shouldCapUplinkToLow).toBe(true);
  });
});
