import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import {
  resolveVerifiedClientIp,
  isCloudflareIp,
  isInternalClusterProxyIp,
} from '../../src/utils/clientIp';
import { publicMeetingLimiter, authLimiter } from '../../src/middleware/rateLimiter';

describe('Client-IP Trust Boundary & Spoof-Resistant Rate Limiting', () => {
  describe('1. CIDR Trust Classification', () => {
    it('correctly identifies official Cloudflare IPv4 and IPv6 edge addresses', () => {
      expect(isCloudflareIp('172.64.0.15')).toBe(true);
      expect(isCloudflareIp('104.16.123.45')).toBe(true);
      expect(isCloudflareIp('2606:4700::6810:1')).toBe(true);

      // Non-Cloudflare public IPs
      expect(isCloudflareIp('198.51.100.42')).toBe(false);
      expect(isCloudflareIp('8.8.8.8')).toBe(false);
    });

    it('correctly identifies internal cluster/Envoy proxy addresses', () => {
      expect(isInternalClusterProxyIp('127.0.0.1')).toBe(true);
      expect(isInternalClusterProxyIp('::ffff:10.244.1.18')).toBe(true);
      expect(isInternalClusterProxyIp('192.168.1.10')).toBe(true);
      expect(isInternalClusterProxyIp('203.0.113.5')).toBe(false);
    });
  });

  describe('2. Forwarded Header Spoofing Resistance (Direct-Origin Bypass Protection)', () => {
    it('ignores forged X-Forwarded-For and CF-Connecting-IP when request bypasses Cloudflare', () => {
      // Attacker (198.51.100.77) connects directly to Gateway LB IP, sending forged headers.
      // Cilium Envoy (10.244.0.5) appends attacker's real IP (198.51.100.77) to the right of XFF.
      const mockReq: any = {
        socket: { remoteAddress: '::ffff:10.244.0.5' },
        headers: {
          'x-forwarded-for': '203.0.113.1, 203.0.113.2, 198.51.100.77',
          'cf-connecting-ip': '203.0.113.99',
        },
      };

      // Because 198.51.100.77 is NOT a Cloudflare IP, both 203.0.113.* and CF-Connecting-IP are rejected.
      expect(resolveVerifiedClientIp(mockReq)).toBe('198.51.100.77');
    });

    it('ignores forged X-Forwarded-For prefix even when request arrives legitimately through Cloudflare', () => {
      // Attacker (198.51.100.88) sends forged X-Forwarded-For: 1.2.3.4 to Cloudflare (172.64.0.20).
      // Cloudflare appends 198.51.100.88; Envoy (10.244.0.5) appends Cloudflare IP 172.64.0.20.
      const mockReq: any = {
        socket: { remoteAddress: '::ffff:10.244.0.5' },
        headers: {
          'x-forwarded-for': '1.2.3.4, 198.51.100.88, 172.64.0.20',
          'cf-connecting-ip': '198.51.100.88',
        },
      };

      expect(resolveVerifiedClientIp(mockReq)).toBe('198.51.100.88');
    });

    it('ignores all forwarded headers if socket peer is an untrusted external IP', () => {
      const mockReq: any = {
        socket: { remoteAddress: '203.0.113.55' },
        headers: {
          'x-forwarded-for': '10.0.0.1, 172.64.0.20',
          'cf-connecting-ip': '8.8.4.4',
        },
      };

      expect(resolveVerifiedClientIp(mockReq)).toBe('203.0.113.55');
    });
  });

  describe('3. Rate Limiter Bucket Isolation & Anti-Evasion Enforcement', () => {
    it('prevents rate-limit evasion when an attacker rotates forged XFF and CF-Connecting-IP headers on direct origin', async () => {
      const app = express();
      app.use('/api/join-test', publicMeetingLimiter, (_req, res) => {
        res.status(200).json({ ok: true });
      });

      const realAttackerIp = '198.51.100.200';

      // Attacker sends 60 requests rotating fake XFF prefixes and fake CF-Connecting-IP on every request,
      // while Envoy appends realAttackerIp as the rightmost hop.
      for (let i = 1; i <= 60; i++) {
        const res = await request(app)
          .get('/api/join-test')
          .set('X-Forwarded-For', `203.0.113.${i}, ${realAttackerIp}`)
          .set('CF-Connecting-IP', `192.0.2.${i}`);
        expect(res.status).toBe(200);
      }

      // 61st request MUST be throttled (HTTP 429) despite a brand-new forged XFF & CF-Connecting-IP!
      const blockedRes = await request(app)
        .get('/api/join-test')
        .set('X-Forwarded-For', `203.0.113.250, ${realAttackerIp}`)
        .set('CF-Connecting-IP', '192.0.2.250');

      expect(blockedRes.status).toBe(429);
    });

    it('assigns separate rate-limit buckets to distinct clients arriving via Cloudflare', async () => {
      const app = express();
      app.use('/api/auth-test', authLimiter, (_req, res) => {
        res.status(200).json({ ok: true });
      });

      const cloudflareEdgeIp = '172.64.0.10';
      const clientA = '198.51.100.11';
      const clientB = '198.51.100.22';

      // Client A exhausts all 5 auth attempts
      for (let i = 0; i < 5; i++) {
        const res = await request(app)
          .post('/api/auth-test')
          .set('X-Forwarded-For', `${clientA}, ${cloudflareEdgeIp}`)
          .set('CF-Connecting-IP', clientA);
        expect(res.status).toBe(200);
      }

      const clientABlocked = await request(app)
        .post('/api/auth-test')
        .set('X-Forwarded-For', `${clientA}, ${cloudflareEdgeIp}`)
        .set('CF-Connecting-IP', clientA);
      expect(clientABlocked.status).toBe(429);

      // Client B behind the exact same Cloudflare edge IP & Envoy pod is NOT affected
      const clientBAllowed = await request(app)
        .post('/api/auth-test')
        .set('X-Forwarded-For', `${clientB}, ${cloudflareEdgeIp}`)
        .set('CF-Connecting-IP', clientB);
      expect(clientBAllowed.status).toBe(200);
    });
  });
});
