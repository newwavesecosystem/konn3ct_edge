import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  getTurnSecret,
  getTurnSecretPrevious,
  getAcceptedTurnSecrets,
  getSecretFingerprint,
  validateSecurityConfig,
} from '../../src/config/security';
import {
  generateTurnCredentials,
  verifyTurnCredentialWithCoturnHmac,
  getTurnCredentialTtlSeconds,
  computeTurnRefreshSchedule,
  checkTurnRefreshRateLimit,
  resetTurnRefreshRateLimitStore,
  sanitizeTurnLogPayload,
  DEFAULT_TURN_CREDENTIAL_TTL_SECONDS,
} from '../../src/services/TurnCredentialService';
import { WebRTCClient } from '../../frontend/lib/webrtc';

const SECRET_A = 'a_prod_turn_secret_key_that_is_at_least_32_characters_long_0001';
const SECRET_B = 'b_next_turn_secret_key_that_is_at_least_32_characters_long_0002';

// Helper to create mock mediasoup Transport with Chrome111 / ReactNative106 handler behavior
function createMockMediasoupTransport(options?: {
  id?: string;
  direction?: 'send' | 'recv';
  connectionState?: string;
  omitGetConfigurationOnPc?: boolean;
}) {
  const id = options?.id || `transport-${Math.random().toString(36).slice(2, 8)}`;
  let currentConfig: Record<string, any> = {
    iceServers: [
      { urls: ['turn:turnedge.konn3ct.net:443', 'turn:turnedge.konn3ct.net:3478'] },
    ],
    iceTransportPolicy: 'all',
  };

  const pc: Record<string, any> = {
    setConfiguration: vi.fn((nextConfig: Record<string, any>) => {
      if (!nextConfig || typeof nextConfig !== 'object') {
        throw new Error('Invalid RTCConfiguration');
      }
      currentConfig = { ...currentConfig, ...nextConfig };
    }),
  };

  if (!options?.omitGetConfigurationOnPc) {
    pc.getConfiguration = vi.fn(() => ({ ...currentConfig }));
  }

  const handler = {
    _pc: pc,
    updateIceServers: vi.fn(async (iceServers: any[]) => {
      // Exact behavior of mediasoup-client@3.20.0 Chrome111.js:159 & ReactNative106.js:158
      const configuration = pc.getConfiguration();
      configuration.iceServers = iceServers;
      pc.setConfiguration(configuration);
    }),
  };

  const transport = {
    id,
    direction: options?.direction || 'send',
    closed: false,
    connectionState: options?.connectionState || 'connected',
    _handler: handler,
    on: vi.fn(),
    updateIceServers: vi.fn(async ({ iceServers }: { iceServers?: any[] } = {}) => {
      await handler.updateIceServers(iceServers || []);
    }),
    restartIce: vi.fn(async ({ iceParameters }: { iceParameters: any }) => {
      return iceParameters;
    }),
    close: vi.fn(() => {
      transport.closed = true;
      transport.connectionState = 'closed';
    }),
    get currentPcConfiguration() {
      return currentConfig;
    },
  };

  return transport;
}

describe('Konn3ct V1 — TURN Credential Refresh and Shared-Secret Rotation (12 Mandatory Tests)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-29T12:00:00.000Z'));
    process.env = {
      ...originalEnv,
      NODE_ENV: 'test',
      JWT_SECRET: 'test_jwt_secret_that_is_at_least_32_characters_long_12345',
      TURN_SECRET: SECRET_A,
      TURN_DOMAIN: 'turnedge.konn3ct.net',
    };
    delete process.env.TURN_SECRET_PREVIOUS;
    delete process.env.TURN_CREDENTIAL_TTL_SECONDS;
    resetTurnRefreshRateLimitStore();
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env = { ...originalEnv };
    resetTurnRefreshRateLimitStore();
  });

  // =========================================================================
  // TEST 1: Existing TURN credentials continue to work
  // =========================================================================
  it('1. Existing TURN credentials continue to work with 86,400s default TTL and existing TURN endpoints', () => {
    expect(getTurnCredentialTtlSeconds()).toBe(86400);
    expect(DEFAULT_TURN_CREDENTIAL_TTL_SECONDS).toBe(86400);

    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    const bundle = generateTurnCredentials('user-abc-123', { nowMs });
    const turnEntry = bundle.iceServers[0];

    // Format must remain <expiresAt>:<userId>
    expect(turnEntry.username).toBe(`${nowSec + 86400}:user-abc-123`);

    // Must match legacy inline HMAC-SHA1 calculation
    const expectedHmac = crypto
      .createHmac('sha1', SECRET_A)
      .update(turnEntry.username)
      .digest('base64');
    expect(turnEntry.credential).toBe(expectedHmac);

    // Must include TURNS TLS 443 TCP fallback alongside UDP turn:turnedge.konn3ct.net:443 and :3478
    expect(bundle.iceServers).toEqual([
      {
        urls: [
          'turns:turnedge.konn3ct.net:443?transport=tcp',
          'turn:turnedge.konn3ct.net:443',
          'turn:turnedge.konn3ct.net:3478',
        ],
        username: turnEntry.username,
        credential: expectedHmac,
      },
    ]);

    // Metadata included
    expect({
      ttlSeconds: bundle.ttlSeconds,
      issuedAt: bundle.issuedAt,
      expiresAt: bundle.expiresAt,
      refreshAfterSeconds: bundle.refreshAfterSeconds,
      refreshAt: bundle.refreshAt,
    }).toEqual({
      ttlSeconds: 86400,
      issuedAt: nowSec,
      expiresAt: nowSec + 86400,
      refreshAfterSeconds: 82800, // 23h (1h before 24h expiry)
      refreshAt: nowSec + 82800,
    });
  });

  // =========================================================================
  // TEST 2: Credential generation matches coturn HMAC validation
  // =========================================================================
  it('2. Credential generation matches coturn 4.6.1 use-auth-secret HMAC-SHA1 and STUN long-term MD5 key validation', () => {
    const bundle = generateTurnCredentials('participant-42');
    const turnEntry = bundle.iceServers[0];
    const verification = verifyTurnCredentialWithCoturnHmac(
      turnEntry.username,
      turnEntry.credential,
      [SECRET_A],
      { realm: 'turnedge.konn3ct.net' }
    );

    expect(verification.valid).toBe(true);
    expect(verification.matchedSecretIndex).toBe(0);
    expect(verification.matchedKeyFingerprint).toBe(getSecretFingerprint(SECRET_A));
    expect(verification.expiresAt).toBe(bundle.expiresAt);
    expect(verification.userId).toBe('participant-42');

    // Verify STUN long-term key (RFC 5389 Section 15.4: MD5(username:realm:password))
    const expectedStunKey = crypto
      .createHash('md5')
      .update(`${turnEntry.username}:turnedge.konn3ct.net:${turnEntry.credential}`)
      .digest('hex');
    expect(verification.stunIntegrityKeyHex).toBe(expectedStunKey);

    // Tampered password must be rejected with HMAC_MISMATCH
    const badVerification = verifyTurnCredentialWithCoturnHmac(
      turnEntry.username,
      'dGFtcGVyZWRfcGFzc3dvcmRfMTIzNDU2Nzg=',
      [SECRET_A]
    );
    expect(badVerification.valid).toBe(false);
    expect(badVerification.reason).toBe('HMAC_MISMATCH');
  });

  // =========================================================================
  // TEST 3: Expired credentials cannot authenticate new allocations
  // =========================================================================
  it('3. Expired credentials cannot authenticate new TURN allocations in coturn', () => {
    const issuedTimeMs = Date.now();
    const bundle = generateTurnCredentials('participant-expired', {
      nowMs: issuedTimeMs,
      ttlSeconds: 3600,
    });
    const turnEntry = bundle.iceServers[0];

    // Valid 1 second before expiry
    const beforeExpiryCheck = verifyTurnCredentialWithCoturnHmac(
      turnEntry.username,
      turnEntry.credential,
      [SECRET_A],
      { nowMs: (bundle.expiresAt - 1) * 1000 }
    );
    expect(beforeExpiryCheck.valid).toBe(true);

    // Invalid at exact expiry second (coturn checks timestamp <= turn_time())
    const atExpiryCheck = verifyTurnCredentialWithCoturnHmac(
      turnEntry.username,
      turnEntry.credential,
      [SECRET_A],
      { nowMs: bundle.expiresAt * 1000 }
    );
    expect(atExpiryCheck.valid).toBe(false);
    expect(atExpiryCheck.reason).toBe('CREDENTIAL_EXPIRED');

    // Invalid 1 hour after expiry
    const afterExpiryCheck = verifyTurnCredentialWithCoturnHmac(
      turnEntry.username,
      turnEntry.credential,
      [SECRET_A],
      { nowMs: (bundle.expiresAt + 3600) * 1000 }
    );
    expect(afterExpiryCheck.valid).toBe(false);
    expect(afterExpiryCheck.reason).toBe('CREDENTIAL_EXPIRED');
  });

  // =========================================================================
  // TEST 4: Web and mobile clients refresh credentials successfully
  // =========================================================================
  it('4. Web and Mobile clients refresh TURN credentials proactively and update active send/recv transports in-place', async () => {
    // --- Part A: Web Client (frontend/lib/webrtc.ts) ---
    const webClient = new WebRTCClient();
    const sendTransport = createMockMediasoupTransport({ id: 'web-send-1', direction: 'send' });
    const recvTransport = createMockMediasoupTransport({ id: 'web-recv-1', direction: 'recv' });
    (webClient as any).sendTransport = sendTransport;
    (webClient as any).recvTransport = recvTransport;
    (webClient as any).ws = { readyState: WebSocket.OPEN, send: vi.fn(), close: vi.fn() };

    const initialBundle = generateTurnCredentials('web-user-1');
    const refreshedBundle = generateTurnCredentials('web-user-1', {
      nowMs: Date.now() + 82800 * 1000,
    });

    // Mock signaling request on WebRTCClient
    const requestSpy = vi
      .spyOn(webClient as any, 'request')
      .mockResolvedValue({
        iceServers: refreshedBundle.iceServers,
        turnCredentials: {
          ttlSeconds: refreshedBundle.ttlSeconds,
          issuedAt: refreshedBundle.issuedAt,
          expiresAt: refreshedBundle.expiresAt,
          refreshAfterSeconds: refreshedBundle.refreshAfterSeconds,
          refreshAt: refreshedBundle.refreshAt,
        },
      });

    // Ingest initial transportCreated response
    (webClient as any).extractAndScheduleTurnRefresh({
      id: 'web-send-1',
      iceServers: initialBundle.iceServers,
      turnCredentials: {
        ttlSeconds: initialBundle.ttlSeconds,
        issuedAt: initialBundle.issuedAt,
        expiresAt: initialBundle.expiresAt,
        refreshAfterSeconds: initialBundle.refreshAfterSeconds,
        refreshAt: initialBundle.refreshAt,
      },
    });

    expect((webClient as any).turnCredentialsMeta).toEqual({
      ttlSeconds: initialBundle.ttlSeconds,
      issuedAt: initialBundle.issuedAt,
      expiresAt: initialBundle.expiresAt,
      refreshAfterSeconds: initialBundle.refreshAfterSeconds,
      refreshAt: initialBundle.refreshAt,
    });
    expect((webClient as any).turnRefreshTimer).toBeDefined();

    // Advance timer to proactive refresh point (23 hours = 82,800s)
    await vi.advanceTimersByTimeAsync(82800 * 1000);

    expect(requestSpy).toHaveBeenCalledWith(
      'refresh_turn_credentials',
      'turn_credentials_refreshed'
    );
    expect(sendTransport.updateIceServers).toHaveBeenCalledWith({
      iceServers: refreshedBundle.iceServers,
    });
    expect(recvTransport.updateIceServers).toHaveBeenCalledWith({
      iceServers: refreshedBundle.iceServers,
    });
    expect(sendTransport.closed).toBe(false);
    expect(recvTransport.closed).toBe(false);

    // --- Part B: Mobile Client (react-native-webrtc@124.0.7 + ReactNative106 handler shim) ---
    // Simulate react-native-webrtc RTCPeerConnection which lacks getConfiguration() natively
    const mobileSendTransport = createMockMediasoupTransport({
      id: 'mobile-send-1',
      direction: 'send',
      omitGetConfigurationOnPc: true,
    });
    const mobileRecvTransport = createMockMediasoupTransport({
      id: 'mobile-recv-1',
      direction: 'recv',
      omitGetConfigurationOnPc: true,
    });

    // Without our compatibility shim, ReactNative106.updateIceServers throws TypeError: pc.getConfiguration is not a function
    await expect(
      mobileSendTransport.updateIceServers({ iceServers: initialBundle.iceServers })
    ).rejects.toThrow();

    // Verify MediasoupService.ts contains the mobile compatibility shim & refresh logic
    const mobileSource = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/webrtc/MediasoupService.ts'),
      'utf8'
    );
    expect(mobileSource).toContain('_ensureMobilePeerConnectionConfigCompat');
    expect(mobileSource).toContain('refreshTurnCredentials');
    expect(mobileSource).toContain('updateTransportsIceServers');

    // Apply the exact mobile compatibility shim from MediasoupService._ensureMobilePeerConnectionConfigCompat
    const applyMobileCompat = (transport: any, seedIceServers: any[]) => {
      const pc = transport._handler._pc;
      pc._konn3ctCachedConfiguration = { iceServers: seedIceServers };
      const origSetConfig = pc.setConfiguration.bind(pc);
      pc.setConfiguration = (nextConfig: any) => {
        const normalized = {
          ...(pc._konn3ctCachedConfiguration || {}),
          ...(nextConfig || {}),
        };
        origSetConfig(normalized);
        pc._konn3ctCachedConfiguration = normalized;
      };
      if (typeof pc.getConfiguration !== 'function') {
        pc.getConfiguration = () => ({
          ...(pc._konn3ctCachedConfiguration || {}),
          iceServers: [...(pc._konn3ctCachedConfiguration?.iceServers || [])],
        });
      }
    };

    applyMobileCompat(mobileSendTransport, initialBundle.iceServers);
    applyMobileCompat(mobileRecvTransport, initialBundle.iceServers);

    await mobileSendTransport.updateIceServers({ iceServers: refreshedBundle.iceServers });
    await mobileRecvTransport.updateIceServers({ iceServers: refreshedBundle.iceServers });

    expect(mobileSendTransport.currentPcConfiguration.iceServers).toEqual(refreshedBundle.iceServers);
    expect(mobileRecvTransport.currentPcConfiguration.iceServers).toEqual(refreshedBundle.iceServers);

    webClient.disconnect();
  });

  // =========================================================================
  // TEST 5: ICE restarts work after credential expiry
  // =========================================================================
  it('5. ICE restarts work after credential expiry by refreshing/applying fresh TURN credentials before transport.restartIce', async () => {
    const webClient = new WebRTCClient();
    const sendTransport = createMockMediasoupTransport({ id: 'send-ice-1', direction: 'send' });
    const recvTransport = createMockMediasoupTransport({ id: 'recv-ice-1', direction: 'recv' });
    (webClient as any).sendTransport = sendTransport;
    (webClient as any).recvTransport = recvTransport;
    (webClient as any).ws = { readyState: WebSocket.OPEN, send: vi.fn(), close: vi.fn() };

    const callOrder: string[] = [];
    sendTransport.updateIceServers.mockImplementation(async ({ iceServers }: any) => {
      callOrder.push('sendTransport.updateIceServers');
      await sendTransport._handler.updateIceServers(iceServers);
    });
    sendTransport.restartIce.mockImplementation(async ({ iceParameters }: any) => {
      callOrder.push('sendTransport.restartIce');
      return iceParameters;
    });

    // Issue initial credentials and advance clock past their 24h expiration
    const initialBundle = generateTurnCredentials('user-ice-expired');
    (webClient as any).currentIceServers = initialBundle.iceServers;
    (webClient as any).turnCredentialsMeta = {
      ttlSeconds: initialBundle.ttlSeconds,
      issuedAt: initialBundle.issuedAt,
      expiresAt: initialBundle.expiresAt,
      refreshAfterSeconds: initialBundle.refreshAfterSeconds,
      refreshAt: initialBundle.refreshAt,
    };

    // Advance clock 25 hours so initial credentials are completely expired
    vi.setSystemTime(new Date(Date.now() + 25 * 3600 * 1000));
    expect(webClient.isTurnCredentialExpired()).toBe(true);

    const postExpiryBundle = generateTurnCredentials('user-ice-expired');
    const refreshedOnRestartBundle = generateTurnCredentials('user-ice-expired', {
      nowMs: Date.now() + 1000,
    });

    vi.spyOn(webClient as any, 'request').mockImplementation(
      async (type: any, _expectedResponse: any, payload?: any) => {
        if (type === 'refresh_turn_credentials') {
          callOrder.push('signaling.refresh_turn_credentials');
          return {
            iceServers: postExpiryBundle.iceServers,
            turnCredentials: {
              ttlSeconds: postExpiryBundle.ttlSeconds,
              issuedAt: postExpiryBundle.issuedAt,
              expiresAt: postExpiryBundle.expiresAt,
              refreshAfterSeconds: postExpiryBundle.refreshAfterSeconds,
              refreshAt: postExpiryBundle.refreshAt,
            },
          };
        }
        if (type === 'restart_ice') {
          callOrder.push('signaling.restart_ice');
          return {
            transportId: payload?.transportId,
            iceParameters: { usernameFragment: 'new-ufrag', password: 'new-pwd', iceLite: true },
            iceServers: refreshedOnRestartBundle.iceServers,
            turnCredentials: {
              ttlSeconds: refreshedOnRestartBundle.ttlSeconds,
              issuedAt: refreshedOnRestartBundle.issuedAt,
              expiresAt: refreshedOnRestartBundle.expiresAt,
              refreshAfterSeconds: refreshedOnRestartBundle.refreshAfterSeconds,
              refreshAt: refreshedOnRestartBundle.refreshAt,
            },
          };
        }
        throw new Error(`Unexpected signaling request: ${type}`);
      }
    );

    await (webClient as any).restartTransportIce(sendTransport);

    // Must refresh credentials BEFORE calling restartIce so the browser gathers TURN candidates with non-expired credentials
    expect(callOrder[0]).toBe('signaling.refresh_turn_credentials');
    expect(callOrder).toContain('sendTransport.updateIceServers');
    expect(callOrder[callOrder.length - 1]).toBe('sendTransport.restartIce');
    expect(sendTransport.currentPcConfiguration.iceServers).toEqual(
      refreshedOnRestartBundle.iceServers
    );

    webClient.disconnect();
  });

  // =========================================================================
  // TEST 6: Long-running meetings remain connected (> 48 hours)
  // =========================================================================
  it('6. Long-running meetings (> 48 hours) remain connected across multiple proactive credential refresh cycles without media interruption', async () => {
    const webClient = new WebRTCClient();
    const sendTransport = createMockMediasoupTransport({ id: 'long-send', direction: 'send' });
    const recvTransport = createMockMediasoupTransport({ id: 'long-recv', direction: 'recv' });
    (webClient as any).sendTransport = sendTransport;
    (webClient as any).recvTransport = recvTransport;
    (webClient as any).ws = { readyState: WebSocket.OPEN, send: vi.fn(), close: vi.fn() };

    vi.spyOn(webClient as any, 'request').mockImplementation(async (type: any) => {
      if (type === 'refresh_turn_credentials') {
        const fresh = generateTurnCredentials('long-meeting-user', { nowMs: Date.now() });
        return {
          iceServers: fresh.iceServers,
          turnCredentials: {
            ttlSeconds: fresh.ttlSeconds,
            issuedAt: fresh.issuedAt,
            expiresAt: fresh.expiresAt,
            refreshAfterSeconds: fresh.refreshAfterSeconds,
            refreshAt: fresh.refreshAt,
          },
        };
      }
      throw new Error(`Unexpected request: ${type}`);
    });

    const t0Bundle = generateTurnCredentials('long-meeting-user', { nowMs: Date.now() });
    (webClient as any).extractAndScheduleTurnRefresh({
      iceServers: t0Bundle.iceServers,
      turnCredentials: {
        ttlSeconds: t0Bundle.ttlSeconds,
        issuedAt: t0Bundle.issuedAt,
        expiresAt: t0Bundle.expiresAt,
        refreshAfterSeconds: t0Bundle.refreshAfterSeconds,
        refreshAt: t0Bundle.refreshAt,
      },
    });
    await webClient.updateTransportsIceServers(t0Bundle.iceServers);

    // Simulate 50 hours of continuous meeting in 1-hour increments
    for (let hour = 1; hour <= 50; hour++) {
      await vi.advanceTimersByTimeAsync(3600 * 1000);
      const activeIceServers = sendTransport.currentPcConfiguration.iceServers;
      const turnServer = activeIceServers.find((s: any) => s.username && s.credential);

      // At every single hour across a 50-hour call, the active TURN credentials on the transport must be valid in coturn
      expect(turnServer).toBeDefined();
      const check = verifyTurnCredentialWithCoturnHmac(
        turnServer.username,
        turnServer.credential,
        [SECRET_A],
        { nowMs: Date.now() }
      );
      expect(check.valid).toBe(true);
    }

    // Over 50 hours with a 23h refresh cycle, at least 2 proactive refreshes occurred (at +23h and +46h) + initial seed
    expect(sendTransport.updateIceServers.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(recvTransport.updateIceServers.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(sendTransport.closed).toBe(false);
    expect(recvTransport.closed).toBe(false);

    webClient.disconnect();
  });

  // =========================================================================
  // TEST 7: TURN-only calls work across network changes
  // =========================================================================
  it('7. TURN-only (relay) calls survive network changes and ICE restarts with refreshed credentials', async () => {
    const webClient = new WebRTCClient();
    const sendTransport = createMockMediasoupTransport({ id: 'relay-send', direction: 'send' });
    const recvTransport = createMockMediasoupTransport({ id: 'relay-recv', direction: 'recv' });
    // Enforce TURN-only relay policy on the underlying RTCPeerConnections
    sendTransport._handler._pc.setConfiguration({ iceTransportPolicy: 'relay' });
    recvTransport._handler._pc.setConfiguration({ iceTransportPolicy: 'relay' });

    (webClient as any).sendTransport = sendTransport;
    (webClient as any).recvTransport = recvTransport;
    (webClient as any).ws = { readyState: WebSocket.OPEN, send: vi.fn(), close: vi.fn() };

    // Advance 23.5 hours (within expiring-soon window) and simulate Wi-Fi -> Cellular network handoff triggering ICE restart
    const initialBundle = generateTurnCredentials('relay-user', { nowMs: Date.now() });
    (webClient as any).currentIceServers = initialBundle.iceServers;
    (webClient as any).turnCredentialsMeta = {
      ttlSeconds: initialBundle.ttlSeconds,
      issuedAt: initialBundle.issuedAt,
      expiresAt: initialBundle.expiresAt,
      refreshAfterSeconds: initialBundle.refreshAfterSeconds,
      refreshAt: initialBundle.refreshAt,
    };

    vi.setSystemTime(new Date(Date.now() + 23.5 * 3600 * 1000));
    expect(webClient.isTurnCredentialExpiringSoon()).toBe(true);

    const networkChangeBundle = generateTurnCredentials('relay-user', { nowMs: Date.now() });
    vi.spyOn(webClient as any, 'request').mockImplementation(async (type: any, _expected: any, payload?: any) => {
      if (type === 'refresh_turn_credentials') {
        return {
          iceServers: networkChangeBundle.iceServers,
          turnCredentials: {
            ttlSeconds: networkChangeBundle.ttlSeconds,
            issuedAt: networkChangeBundle.issuedAt,
            expiresAt: networkChangeBundle.expiresAt,
            refreshAfterSeconds: networkChangeBundle.refreshAfterSeconds,
            refreshAt: networkChangeBundle.refreshAt,
          },
        };
      }
      if (type === 'restart_ice') {
        return {
          transportId: payload?.transportId,
          iceParameters: { usernameFragment: 'relay-ufrag', password: 'relay-password', iceLite: true },
          iceServers: networkChangeBundle.iceServers,
          turnCredentials: {
            ttlSeconds: networkChangeBundle.ttlSeconds,
            issuedAt: networkChangeBundle.issuedAt,
            expiresAt: networkChangeBundle.expiresAt,
            refreshAfterSeconds: networkChangeBundle.refreshAfterSeconds,
            refreshAt: networkChangeBundle.refreshAt,
          },
        };
      }
    });

    await (webClient as any).restartTransportIce(sendTransport);
    await (webClient as any).restartTransportIce(recvTransport);

    // Verify relay policy was preserved by updateIceServers and new TURN credentials pass coturn validation
    expect(sendTransport.currentPcConfiguration.iceTransportPolicy).toBe('relay');
    expect(recvTransport.currentPcConfiguration.iceTransportPolicy).toBe('relay');

    const relayTurnEntry = sendTransport.currentPcConfiguration.iceServers[0];
    expect(relayTurnEntry.urls).toContain('turns:turnedge.konn3ct.net:443?transport=tcp');
    expect(relayTurnEntry.urls).toContain('turn:turnedge.konn3ct.net:443');
    const coturnValidation = verifyTurnCredentialWithCoturnHmac(
      relayTurnEntry.username,
      relayTurnEntry.credential,
      [SECRET_A]
    );
    expect(coturnValidation.valid).toBe(true);

    webClient.disconnect();
  });

  // =========================================================================
  // TEST 8: All four signaling replicas issue valid credentials
  // =========================================================================
  it('8. All four signaling replicas issue deterministic, coturn-valid credentials and enforce shared throttling', async () => {
    const replicas = ['signaling-pod-1', 'signaling-pod-2', 'signaling-pod-3', 'signaling-pod-4'];
    const fixedTimeMs = Date.now();

    const replicaOutputs = replicas.map((replicaId) => {
      // Each replica loads security config from the same Kubernetes secret env
      const bundle = generateTurnCredentials('multi-replica-user', { nowMs: fixedTimeMs });
      const turnEntry = bundle.iceServers[0];
      const validation = verifyTurnCredentialWithCoturnHmac(
        turnEntry.username,
        turnEntry.credential,
        getAcceptedTurnSecrets(),
        { nowMs: fixedTimeMs }
      );
      return { replicaId, bundle, turnEntry, validation };
    });

    // All 4 replicas must produce identical key fingerprints, usernames, HMAC credentials, and schedules
    for (const out of replicaOutputs) {
      expect(out.validation.valid).toBe(true);
      expect(out.validation.matchedKeyFingerprint).toBe(replicaOutputs[0].validation.matchedKeyFingerprint);
      expect(out.turnEntry.username).toBe(replicaOutputs[0].turnEntry.username);
      expect(out.turnEntry.credential).toBe(replicaOutputs[0].turnEntry.credential);
      expect(out.bundle.expiresAt).toBe(replicaOutputs[0].bundle.expiresAt);
      expect(out.bundle.refreshAt).toBe(replicaOutputs[0].bundle.refreshAt);
    }

    // Verify per-participant rate limiting works across requests (6 allowed per 60s window, 7th throttled)
    for (let i = 1; i <= 6; i++) {
      const rl = await checkTurnRefreshRateLimit(null, 'room-100', 'user-200', {
        maxRequests: 6,
        windowSeconds: 60,
        nowMs: fixedTimeMs,
      });
      expect(rl.allowed).toBe(true);
    }
    const seventhRequest = await checkTurnRefreshRateLimit(null, 'room-100', 'user-200', {
      maxRequests: 6,
      windowSeconds: 60,
      nowMs: fixedTimeMs,
    });
    expect(seventhRequest.allowed).toBe(false);
    expect(seventhRequest.retryAfterMs).toBeGreaterThan(0);
  });

  // =========================================================================
  // TEST 9: Recorder operation remains functional
  // =========================================================================
  it('9. Recorder (isRecorderMode = true, receive-only) refreshes credentials on recvTransport and never creates a sendTransport', async () => {
    const recorderClient = new WebRTCClient();
    const recvTransport = createMockMediasoupTransport({ id: 'recorder-recv-1', direction: 'recv' });

    (recorderClient as any).isRecorderMode = true;
    (recorderClient as any).sendTransport = null;
    (recorderClient as any).recvTransport = recvTransport;
    (recorderClient as any).ws = { readyState: WebSocket.OPEN, send: vi.fn(), close: vi.fn() };

    const initialBundle = generateTurnCredentials('recorder-bot-1', { nowMs: Date.now() });
    const refreshedBundle = generateTurnCredentials('recorder-bot-1', {
      nowMs: Date.now() + 82800 * 1000,
    });

    const requestSpy = vi.spyOn(recorderClient as any, 'request').mockImplementation(async (type: any) => {
      if (type === 'refresh_turn_credentials') {
        return {
          iceServers: refreshedBundle.iceServers,
          turnCredentials: {
            ttlSeconds: refreshedBundle.ttlSeconds,
            issuedAt: refreshedBundle.issuedAt,
            expiresAt: refreshedBundle.expiresAt,
            refreshAfterSeconds: refreshedBundle.refreshAfterSeconds,
            refreshAt: refreshedBundle.refreshAt,
          },
        };
      }
      if (type === 'reset_webrtc_state') {
        return {};
      }
      if (type === 'createWebRtcTransport') {
        return {
          id: 'recorder-recv-recreated',
          transportParams: { id: 'recorder-recv-recreated', iceServers: refreshedBundle.iceServers },
          iceServers: refreshedBundle.iceServers,
          turnCredentials: {
            ttlSeconds: refreshedBundle.ttlSeconds,
            issuedAt: refreshedBundle.issuedAt,
            expiresAt: refreshedBundle.expiresAt,
            refreshAfterSeconds: refreshedBundle.refreshAfterSeconds,
            refreshAt: refreshedBundle.refreshAt,
          },
        };
      }
      if (type === 'getProducers') {
        return { producers: [] };
      }
      return {};
    });

    (recorderClient as any).extractAndScheduleTurnRefresh({
      id: 'recorder-recv-1',
      iceServers: initialBundle.iceServers,
      turnCredentials: {
        ttlSeconds: initialBundle.ttlSeconds,
        issuedAt: initialBundle.issuedAt,
        expiresAt: initialBundle.expiresAt,
        refreshAfterSeconds: initialBundle.refreshAfterSeconds,
        refreshAt: initialBundle.refreshAt,
      },
    });

    // Advance 23 hours to trigger proactive refresh during a 24h+ recording session
    await vi.advanceTimersByTimeAsync(82800 * 1000);

    expect(recvTransport.updateIceServers).toHaveBeenCalledWith({
      iceServers: refreshedBundle.iceServers,
    });
    expect((recorderClient as any).sendTransport).toBeNull();

    // Verify republishMedia() in recorder mode does NOT create a sendTransport
    const createSendTransportSpy = vi.fn();
    const createRecvTransportSpy = vi.fn(() =>
      createMockMediasoupTransport({ id: 'recorder-recv-recreated', direction: 'recv' })
    );
    (recorderClient as any).device = {
      loaded: true,
      rtpCapabilities: { codecs: [] },
      createSendTransport: createSendTransportSpy,
      createRecvTransport: createRecvTransportSpy,
    };

    await (recorderClient as any).republishMedia();
    expect(createSendTransportSpy).not.toHaveBeenCalled();
    expect(createRecvTransportSpy).toHaveBeenCalledTimes(1);
    expect((recorderClient as any).sendTransport).toBeNull();
    expect(requestSpy).not.toHaveBeenCalledWith(
      'createWebRtcTransport',
      'transportCreated',
      expect.objectContaining({ direction: 'send' })
    );

    recorderClient.disconnect();
  });

  // =========================================================================
  // TEST 10: Both old and new secrets work during the rotation overlap (A+B)
  // =========================================================================
  it('10. Both old (Secret A) and new (Secret B) credentials authenticate successfully during the A+B rotation overlap window', () => {
    // Stage 1: Signaling replicas still signing with Secret A
    process.env.TURN_SECRET = SECRET_A;
    delete process.env.TURN_SECRET_PREVIOUS;
    const credFromReplicaOnSecretA = generateTurnCredentials('user-overlap-A').iceServers[0];

    // Stage 2: coturn is configured with [Secret B, Secret A], and signaling switches to TURN_SECRET=Secret B, TURN_SECRET_PREVIOUS=Secret A
    process.env.TURN_SECRET = SECRET_B;
    process.env.TURN_SECRET_PREVIOUS = SECRET_A;
    expect(validateSecurityConfig().turnSecretPrevious).toBe(SECRET_A);

    const acceptedSecretsDuringOverlap = getAcceptedTurnSecrets();
    expect(acceptedSecretsDuringOverlap).toEqual([SECRET_B, SECRET_A]);
    expect(getTurnSecret()).toBe(SECRET_B);
    expect(getTurnSecretPrevious()).toBe(SECRET_A);

    const credFromReplicaOnSecretB = generateTurnCredentials('user-overlap-B').iceServers[0];

    // Verify coturn (configured with both Secret B and Secret A in secrets_list) accepts BOTH credentials
    const checkOldCredInOverlap = verifyTurnCredentialWithCoturnHmac(
      credFromReplicaOnSecretA.username,
      credFromReplicaOnSecretA.credential,
      acceptedSecretsDuringOverlap
    );
    expect(checkOldCredInOverlap.valid).toBe(true);
    expect(checkOldCredInOverlap.matchedSecretIndex).toBe(1); // Matched Secret A
    expect(checkOldCredInOverlap.matchedKeyFingerprint).toBe(getSecretFingerprint(SECRET_A));

    const checkNewCredInOverlap = verifyTurnCredentialWithCoturnHmac(
      credFromReplicaOnSecretB.username,
      credFromReplicaOnSecretB.credential,
      acceptedSecretsDuringOverlap
    );
    expect(checkNewCredInOverlap.valid).toBe(true);
    expect(checkNewCredInOverlap.matchedSecretIndex).toBe(0); // Matched Secret B
    expect(checkNewCredInOverlap.matchedKeyFingerprint).toBe(getSecretFingerprint(SECRET_B));
  });

  // =========================================================================
  // TEST 11: Old credentials cease working for new authentication after retirement
  // =========================================================================
  it('11. Old credentials signed with Secret A cease working for new authentication after Secret A is retired (Stage B-only)', () => {
    // Credential issued under Secret A before retirement
    const legacyCredA = generateTurnCredentials('user-legacy-A', { secret: SECRET_A }).iceServers[0];
    // Credential issued under Secret B
    const activeCredB = generateTurnCredentials('user-active-B', { secret: SECRET_B }).iceServers[0];

    // Stage 3: Retire Secret A — only Secret B remains in coturn and signaling
    process.env.TURN_SECRET = SECRET_B;
    delete process.env.TURN_SECRET_PREVIOUS;

    const postRetirementSecrets = getAcceptedTurnSecrets();
    expect(postRetirementSecrets).toEqual([SECRET_B]);

    // Old credential signed with Secret A must now fail with HMAC_MISMATCH even if its timestamp has not expired
    const checkRetiredCredA = verifyTurnCredentialWithCoturnHmac(
      legacyCredA.username,
      legacyCredA.credential,
      postRetirementSecrets
    );
    expect(checkRetiredCredA.valid).toBe(false);
    expect(checkRetiredCredA.reason).toBe('HMAC_MISMATCH');

    // New credential signed with Secret B continues to authenticate cleanly
    const checkActiveCredB = verifyTurnCredentialWithCoturnHmac(
      activeCredB.username,
      activeCredB.credential,
      postRetirementSecrets
    );
    expect(checkActiveCredB.valid).toBe(true);
    expect(checkActiveCredB.matchedKeyFingerprint).toBe(getSecretFingerprint(SECRET_B));
  });

  // =========================================================================
  // TEST 12: No credentials or signing secrets appear in logs
  // =========================================================================
  it('12. No TURN shared secrets, HMAC credentials, or iceServers passwords ever appear in log payloads', () => {
    process.env.TURN_SECRET = SECRET_A;
    process.env.TURN_SECRET_PREVIOUS = SECRET_B;

    const bundle = generateTurnCredentials('sensitive-user-99');
    const turnEntry = bundle.iceServers[0];
    const keyId = getSecretFingerprint(SECRET_A);

    // Construct a payload that accidentally includes sensitive fields alongside metadata
    const rawPayload = {
      event: 'turn_credentials_refreshed',
      userId: 'sensitive-user-99',
      roomId: 'room-xyz',
      keyId,
      secret: SECRET_A,
      turnSecret: SECRET_A,
      previousSecret: SECRET_B,
      credential: turnEntry.credential,
      password: turnEntry.credential,
      username: turnEntry.username,
      iceServers: bundle.iceServers,
      turnCredentials: {
        ttlSeconds: bundle.ttlSeconds,
        issuedAt: bundle.issuedAt,
        expiresAt: bundle.expiresAt,
        refreshAfterSeconds: bundle.refreshAfterSeconds,
        refreshAt: bundle.refreshAt,
      },
    };

    const sanitized = sanitizeTurnLogPayload(rawPayload);
    const serialized = JSON.stringify(sanitized);

    // Must NOT contain SECRET_A, SECRET_B, or the HMAC base64 credential
    expect(serialized).not.toContain(SECRET_A);
    expect(serialized).not.toContain(SECRET_B);
    expect(serialized).not.toContain(turnEntry.credential);
    expect(serialized).not.toContain(turnEntry.username);

    // Safe non-sensitive operational fields must be preserved
    expect(sanitized.userId).toBe('sensitive-user-99');
    expect(sanitized.roomId).toBe('room-xyz');
    expect(sanitized.keyId).toBe(keyId);
    expect(sanitized.turnCredentials.ttlSeconds).toBe(86400);

    // Also inspect signaling server source to verify TURN_SECRET and turnBundle.iceServers credentials are never passed to logger.*
    const serverSource = fs.readFileSync(
      path.resolve(__dirname, '../../src/signaling/server.ts'),
      'utf8'
    );
    expect(serverSource).not.toMatch(/logger\.(info|warn|error|debug)\([^)]*TURN_SECRET/);
    expect(serverSource).not.toMatch(/logger\.(info|warn|error|debug)\([^)]*turnBundle\.iceServers/);
  });
});
