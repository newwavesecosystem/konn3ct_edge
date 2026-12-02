import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { validateSecurityConfig, getJwtSecret, getTurnSecret, MIN_SECRET_LENGTH } from '../../src/config/security';
import { hashPin, verifyPin } from '../../src/utils/security';
import { publicMeetingLimiter, recordingWebhookLimiter } from '../../src/middleware/rateLimiter';

describe('KV1-001: Security Remediation Test Suite', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    // Restore baseline test secrets (both >= 32 chars)
    process.env.JWT_SECRET = 'valid_jwt_secret_at_least_32_characters_long_for_security';
    process.env.TURN_SECRET = 'valid_turn_secret_at_least_32_characters_long_for_security';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe('1. Centralized Fail-Closed Security Validation', () => {
    it('should successfully validate when both secrets are >= 32 characters', () => {
      const config = validateSecurityConfig();
      expect(config.jwtSecret).toBe(process.env.JWT_SECRET);
      expect(config.turnSecret).toBe(process.env.TURN_SECRET);
      expect(config.jwtSecret.length).toBeGreaterThanOrEqual(MIN_SECRET_LENGTH);
      expect(config.turnSecret.length).toBeGreaterThanOrEqual(MIN_SECRET_LENGTH);
    });

    it('should fail-closed (throw) when JWT_SECRET is missing', () => {
      delete process.env.JWT_SECRET;
      expect(() => validateSecurityConfig()).toThrowError(/JWT_SECRET is missing or empty/);
    });

    it('should fail-closed (throw) when JWT_SECRET is shorter than 32 characters', () => {
      process.env.JWT_SECRET = 'short_secret_only_24_chars';
      expect(() => validateSecurityConfig()).toThrowError(/JWT_SECRET must be at least 32 characters long/);
    });

    it('should fail-closed (throw) when TURN_SECRET is missing', () => {
      delete process.env.TURN_SECRET;
      expect(() => validateSecurityConfig()).toThrowError(/TURN_SECRET is missing or empty/);
    });

    it('should fail-closed (throw) when TURN_SECRET is shorter than 32 characters', () => {
      process.env.TURN_SECRET = 'short_turn_20_chars!';
      expect(() => validateSecurityConfig()).toThrowError(/TURN_SECRET must be at least 32 characters long/);
    });

    it('should retrieve secrets via getJwtSecret and getTurnSecret without fallback', () => {
      expect(getJwtSecret()).toBe(process.env.JWT_SECRET);
      expect(getTurnSecret()).toBe(process.env.TURN_SECRET);

      delete process.env.JWT_SECRET;
      expect(() => getJwtSecret()).toThrowError(/JWT_SECRET is invalid or not configured/);

      delete process.env.TURN_SECRET;
      expect(() => getTurnSecret()).toThrowError(/TURN_SECRET is invalid or not configured/);
    });

    it('should configure TURN_SECRET via Kubernetes secretKeyRef and GitHub Actions secret without hardcoding', async () => {
      const fs = await import('fs');
      const path = await import('path');
      const signalingYaml = fs.readFileSync(path.resolve(__dirname, '../../k8s/base/signaling-deployment.yaml'), 'utf8');
      const mediaYaml = fs.readFileSync(path.resolve(__dirname, '../../k8s/base/media-deployment.yaml'), 'utf8');
      const deployWorkflow = fs.readFileSync(path.resolve(__dirname, '../../.github/workflows/deploy.yml'), 'utf8');

      expect(signalingYaml).not.toContain('my-super-strong-conn3ct-secret-123');
      expect(mediaYaml).not.toContain('my-super-strong-conn3ct-secret-123');
      expect(signalingYaml).toMatch(/- name: TURN_SECRET\s+valueFrom:\s+secretKeyRef:\s+name: conn3ct-secrets\s+key: TURN_SECRET/);
      expect(mediaYaml).toMatch(/- name: TURN_SECRET\s+valueFrom:\s+secretKeyRef:\s+name: conn3ct-secrets\s+key: TURN_SECRET/);
      expect(deployWorkflow).not.toContain('kubectl create secret');
      expect(deployWorkflow).not.toContain('secrets.TURN_SECRET');
    });
  });

  describe('2. Salted Room PIN Hashing & Legacy Backward Compatibility', () => {
    it('should hash a room PIN with bcrypt (salted, non-plaintext)', async () => {
      const plainPin = '839210';
      const hashed = await hashPin(plainPin);

      expect(hashed).toBeDefined();
      expect(hashed).not.toBe(plainPin);
      // Valid bcrypt hash structure ($2a$ or $2b$)
      expect(hashed).toMatch(/^\$2[ab]\$\d{2}\$/);
    });

    it('should reject empty PIN hashing', async () => {
      await expect(hashPin('')).rejects.toThrowError(/Access PIN to hash cannot be empty/);
    });

    it('should verify a correct PIN against its bcrypt hash', async () => {
      const plainPin = '746123';
      const hashed = await hashPin(plainPin);

      const isValid = await verifyPin(plainPin, hashed);
      expect(isValid).toBe(true);

      const isInvalid = await verifyPin('wrong_pin', hashed);
      expect(isInvalid).toBe(false);
    });

    it('should provide backward compatibility for legacy plaintext PINs', async () => {
      const legacyPlaintextPin = 'legacy1234';

      // Candidate matching legacy plaintext should return true
      const matches = await verifyPin('legacy1234', legacyPlaintextPin);
      expect(matches).toBe(true);

      // Wrong candidate against legacy plaintext should return false
      const nonMatch = await verifyPin('wrong1234', legacyPlaintextPin);
      expect(nonMatch).toBe(false);
    });

    it('should safely return false when candidate or stored PIN is null/undefined', async () => {
      expect(await verifyPin(null, 'hashed')).toBe(false);
      expect(await verifyPin('1234', null)).toBe(false);
      expect(await verifyPin(undefined, undefined)).toBe(false);
    });
  });

  describe('3. Route Rate Limiting (>60 req/min/IP with HTTP 429)', () => {
    it('should allow up to 60 requests and respond with HTTP 429 on excess requests', async () => {
      const testApp = express();
      testApp.set('trust proxy', 1);

      // Custom limiter with same policy to verify 429 semantics
      testApp.use('/api/test-join-room', publicMeetingLimiter, (req, res) => {
        res.status(200).json({ success: true });
      });

      // Send 60 requests from a dedicated test IP
      const testIp = '198.51.100.42';
      for (let i = 0; i < 60; i++) {
        const res = await request(testApp)
          .get('/api/test-join-room')
          .set('X-Forwarded-For', testIp);
        expect(res.status).toBe(200);
      }

      // 61st request should be throttled with HTTP 429
      const throttledRes = await request(testApp)
        .get('/api/test-join-room')
        .set('X-Forwarded-For', testIp);

      expect(throttledRes.status).toBe(429);
      expect(throttledRes.body).toHaveProperty('error');
      expect(throttledRes.headers).toHaveProperty('retry-after');
    });

    it('should rate limit recording webhooks with HTTP 429 on excess', async () => {
      const testApp = express();
      testApp.set('trust proxy', 1);

      testApp.use('/api/test-recording-webhook', recordingWebhookLimiter, (req, res) => {
        res.status(200).json({ success: true });
      });

      const testIp = '198.51.100.43';
      for (let i = 0; i < 60; i++) {
        const res = await request(testApp)
          .post('/api/test-recording-webhook')
          .set('X-Forwarded-For', testIp);
        expect(res.status).toBe(200);
      }

      // 61st request must trigger 429
      const throttled = await request(testApp)
        .post('/api/test-recording-webhook')
        .set('X-Forwarded-For', testIp);

      expect(throttled.status).toBe(429);
    });
  });
});
