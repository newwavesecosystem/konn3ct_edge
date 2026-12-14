import { describe, it, expect } from 'vitest';
import {
  parseRegionalTurnPools,
  selectRegionalTurnDomain,
  generateTurnCredentials,
} from '../../src/services/TurnCredentialService';
import {
  parsePrometheusMetric,
  evaluateSoakTelemetry,
} from '../soak/rtc-soak-runner';
import { evaluateChaosAdmissionResults } from '../soak/n-recorder-chaos';

describe('STD-RTC v1.2 Phase 3: Regional TURN, Soak & Chaos Harnesses', () => {
  it('parses TURN_REGIONS_JSON and selects Nigeria (ng-lagos) or Kenya (ke-nairobi) TURN pools', () => {
    const rawJson = JSON.stringify([
      { region: 'ng-lagos', domain: 'turn-ng.konn3ct.net', costPerGbUsd: 0.08, priority: 10 },
      { region: 'ke-nairobi', domain: 'turn-ke.konn3ct.net', costPerGbUsd: 0.09, priority: 20 },
    ]);
    const pools = parseRegionalTurnPools(rawJson);
    expect(pools).toHaveLength(2);

    expect(selectRegionalTurnDomain('ng-lagos', pools)).toEqual({
      domain: 'turn-ng.konn3ct.net',
      region: 'ng-lagos',
    });
    expect(selectRegionalTurnDomain('ke', pools)).toEqual({
      domain: 'turn-ke.konn3ct.net',
      region: 'ke-nairobi',
    });

    const bundle = generateTurnCredentials('user-123', {
      secret: 'super-secret-turn-key-for-testing-32chars!',
      preferredRegion: 'ng-lagos',
      regionalPools: pools,
      sessionCorrelationId: 'scid_1122334455667788',
    });
    expect(bundle.selectedRegion).toBe('ng-lagos');
    expect(bundle.iceServers[0].urls[0]).toBe('turns:turn-ng.konn3ct.net:443?transport=tcp');
  });

  it('evaluates 2h/6-8h soak telemetry and catches memory leaks or ICE spikes', () => {
    const promText = `
# HELP process_resident_memory_bytes Resident memory size in bytes.
process_resident_memory_bytes 209715200
nodejs_eventloop_lag_seconds 0.015
konn3ct_ice_failure_total 2
`;
    expect(parsePrometheusMetric(promText, 'process_resident_memory_bytes')).toBe(209715200);
    expect(parsePrometheusMetric(promText, 'nodejs_eventloop_lag_seconds')).toBe(0.015);

    const healthyVerdict = evaluateSoakTelemetry([
      { timestampMs: 1000, healthOk: true, rssBytes: 200_000_000, eventLoopLagMs: 12, iceFailuresTotal: 1, redisLatencyMs: 8, pgLatencyMs: 12 },
      { timestampMs: 2000, healthOk: true, rssBytes: 220_000_000, eventLoopLagMs: 18, iceFailuresTotal: 2, redisLatencyMs: 10, pgLatencyMs: 14 },
    ]);
    expect(healthyVerdict.passed).toBe(true);
    expect(healthyVerdict.violations).toHaveLength(0);

    const leakVerdict = evaluateSoakTelemetry([
      { timestampMs: 1000, healthOk: true, rssBytes: 200_000_000, eventLoopLagMs: 12, iceFailuresTotal: 1, redisLatencyMs: 8, pgLatencyMs: 12 },
      { timestampMs: 2000, healthOk: true, rssBytes: 420_000_000, eventLoopLagMs: 320, iceFailuresTotal: 25, redisLatencyMs: 10, pgLatencyMs: 14 },
    ]);
    expect(leakVerdict.passed).toBe(false);
    expect(leakVerdict.violations.length).toBeGreaterThanOrEqual(3);
  });

  it('evaluates N-recorder chaos admission results accurately', () => {
    const clean = evaluateChaosAdmissionResults(
      [
        { roomSlug: 'r1', httpStatus: 202 },
        { roomSlug: 'r2', httpStatus: 202 },
        { roomSlug: 'r3', httpStatus: 503, code: 'RECORDING_CAPACITY_EXCEEDED' },
        { roomSlug: 'r4', httpStatus: 503, code: 'RECORDING_CAPACITY_EXCEEDED' },
      ],
      2
    );
    expect(clean.passed).toBe(true);
    expect(clean.admittedCount).toBe(2);
    expect(clean.rejected503Count).toBe(2);

    const crashed = evaluateChaosAdmissionResults(
      [
        { roomSlug: 'r1', httpStatus: 202 },
        { roomSlug: 'r2', httpStatus: 500 },
      ],
      2
    );
    expect(crashed.passed).toBe(false);
    expect(crashed.unexpectedErrors).toBe(1);
  });
});
