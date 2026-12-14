export type CpuPressureLevel = 'nominal' | 'elevated' | 'critical';

export interface DevicePressureSignals {
  computePressureState?: 'nominal' | 'fair' | 'serious' | 'critical' | null;
  qualityLimitationReason?: 'none' | 'cpu' | 'bandwidth' | 'other' | string | null;
  avgEncodeTimeMs?: number | null;
  eventLoopLagMs?: number | null;
  frameDropRate?: number | null;
}

export interface DevicePressureEvaluation {
  level: CpuPressureLevel;
  reason: string | null;
  shouldCapUplinkToLow: boolean;
  shouldCapUplinkToMedium: boolean;
}

/**
 * Evaluates local device CPU & thermal pressure signals per STD-RTC v1.2 (RTC12-ADP-003).
 */
export function evaluateDevicePressure(signals: DevicePressureSignals): DevicePressureEvaluation {
  const cp = signals.computePressureState;
  const qlr = signals.qualityLimitationReason;
  const encodeMs = signals.avgEncodeTimeMs ?? 0;
  const loopLagMs = signals.eventLoopLagMs ?? 0;
  const dropRate = signals.frameDropRate ?? 0;

  if (
    cp === 'critical' ||
    (qlr === 'cpu' && (encodeMs >= 40 || dropRate >= 0.25)) ||
    loopLagMs >= 250 ||
    dropRate >= 0.35
  ) {
    return {
      level: 'critical',
      reason:
        cp === 'critical'
          ? 'thermal_or_cpu_pressure_critical'
          : qlr === 'cpu'
            ? 'webrtc_encoder_cpu_limited_critical'
            : loopLagMs >= 250
              ? 'event_loop_lag_critical'
              : 'video_frame_drop_critical',
      shouldCapUplinkToLow: true,
      shouldCapUplinkToMedium: false,
    };
  }

  if (
    cp === 'serious' ||
    qlr === 'cpu' ||
    encodeMs >= 28 ||
    loopLagMs >= 120 ||
    dropRate >= 0.2
  ) {
    return {
      level: 'elevated',
      reason:
        cp === 'serious'
          ? 'thermal_or_cpu_pressure_serious'
          : qlr === 'cpu'
            ? 'webrtc_encoder_cpu_limited'
            : encodeMs >= 28
              ? 'high_video_encode_time'
              : loopLagMs >= 120
                ? 'event_loop_lag_elevated'
                : 'video_frame_drop_elevated',
      shouldCapUplinkToLow: false,
      shouldCapUplinkToMedium: true,
    };
  }

  return {
    level: 'nominal',
    reason: null,
    shouldCapUplinkToLow: false,
    shouldCapUplinkToMedium: false,
  };
}
