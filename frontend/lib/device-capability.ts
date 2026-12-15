export type DeviceCapabilityTier = 'low' | 'mid' | 'high';

export interface DeviceCapabilityProfile {
  tier: DeviceCapabilityTier;
  hardwareConcurrency: number;
  deviceMemoryGB: number | null;
  isMobile: boolean;
  maxDecodedVideoTiles: number;
  virtualBackgroundRecommended: boolean;
}

export interface DeviceCapabilityInput {
  hardwareConcurrency?: number;
  deviceMemoryGB?: number | null;
  userAgent?: string;
}

/**
 * Classifies client device capability per STD-RTC v1.2 (RTC12-VID-005 / RTC12-DEV)
 * to cap simultaneously decoded video tiles on low-end Android & laptop hardware.
 */
export function detectDeviceCapability(input?: DeviceCapabilityInput): DeviceCapabilityProfile {
  const hw =
    input?.hardwareConcurrency ??
    (typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
      ? navigator.hardwareConcurrency
      : 4);

  const mem =
    input?.deviceMemoryGB !== undefined
      ? input.deviceMemoryGB
      : typeof navigator !== 'undefined' && typeof (navigator as any).deviceMemory === 'number'
        ? ((navigator as any).deviceMemory as number)
        : null;

  const ua =
    input?.userAgent ??
    (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  const isMobile = /android|iphone|ipad|ipod|mobile/i.test(ua);

  let tier: DeviceCapabilityTier = 'high';
  if (hw <= 2 || (mem !== null && mem <= 2) || (isMobile && hw <= 4 && (mem === null || mem <= 3))) {
    tier = 'low';
  } else if (hw <= 4 || (mem !== null && mem <= 4) || isMobile) {
    tier = 'mid';
  }

  const maxDecodedVideoTiles = tier === 'low' ? 4 : tier === 'mid' ? 9 : 25;

  return {
    tier,
    hardwareConcurrency: hw,
    deviceMemoryGB: mem,
    isMobile,
    maxDecodedVideoTiles,
    virtualBackgroundRecommended: tier !== 'low',
  };
}
