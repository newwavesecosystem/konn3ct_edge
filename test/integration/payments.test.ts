import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import { app } from '../../src/server';
import { db } from '../../src/db';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';

describe('Payments API', { timeout: 30000 }, () => {
  let token: string;
  let userId: string;
  let planId: string;
  let recordingId: string;

  let dbAvailable = false;

  beforeAll(async () => {
    await db.$connect();
    console.log('✅ Isolated PostgreSQL (konn3ct_test) connected successfully.');
    dbAvailable = true;

    // Fast cleanup: find existing test user and wipe dependent rows
    const existing = await db.user.findUnique({ where: { email: 'testpay@example.com' } });
    if (existing) {
      await db.paymentTransaction.deleteMany({ where: { userId: existing.id } });
      await db.subscription.deleteMany({ where: { userId: existing.id } });
      await db.recording.deleteMany({ where: { ownerId: existing.id } });
      await db.room.deleteMany({ where: { ownerId: existing.id } });
      await db.user.delete({ where: { id: existing.id } });
    }

    // Setup test data
    const user = await db.user.create({
      data: {
        email: 'testpay@example.com',
        passwordHash: 'hashed',
        name: 'Test Pay User'
      }
    });
    userId = user.id;
    token = jwt.sign({ userId, email: user.email }, process.env.JWT_SECRET || 'testsecret');

    const plan = await db.plan.upsert({
      where: { code: 'PRO_MONTHLY_TEST' },
      update: {},
      create: {
        code: 'PRO_MONTHLY_TEST',
        name: 'Pro Monthly Test',
        priceKobo: 500000,
        durationDays: 30,
        featuresJson: '[]'
      }
    });
    planId = plan.id;

    const recording = await db.recording.create({
      data: {
        ownerId: userId,
        title: 'Test Recording',
        url: 'http://test',
        isPaid: true,
        priceKobo: 100000
      }
    });
    recordingId = recording.id;

    process.env.PAYSTACK_MOCK_MODE = 'true';
    process.env.PAYSTACK_SECRET_KEY = 'sk_test_secret';
  }, 30000);

  afterAll(async () => {
    try {
      if (dbAvailable) {
        if (userId) {
          await db.paymentTransaction.deleteMany({ where: { userId } }).catch(() => {});
          await db.subscription.deleteMany({ where: { userId } }).catch(() => {});
          await db.recording.deleteMany({ where: { ownerId: userId } }).catch(() => {});
        }
        if (planId) {
          await db.plan.delete({ where: { id: planId } }).catch(() => {});
        }
        if (userId) {
          await db.user.delete({ where: { id: userId } }).catch(() => {});
        }
      }
    } finally {
      await db.$disconnect().catch(() => {});
    }
  }, 30000);

  describe('Subscriptions', () => {
    let mockRef: string;

    it('should initialize subscription payment in mock mode', async () => {
      if (!dbAvailable) return;
      const res = await request(app)
        .post('/api/payments/subscribe/initialize')
        .set('Authorization', `Bearer ${token}`)
        .send({ planId });

      expect(res.status).toBe(200);
      expect(res.body.reference).toBeDefined();
      expect(res.body.authorization_url).toContain('mock=true');
      mockRef = res.body.reference;
    });

    it('should reject invalid planId', async () => {
      if (!dbAvailable) return;
      const res = await request(app)
        .post('/api/payments/subscribe/initialize')
        .set('Authorization', `Bearer ${token}`)
        .send({ planId: 'invalid_id' });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Invalid plan selected.');
    });

    it('should ignore frontend amount and use plan amount', async () => {
      if (!dbAvailable) return;
      const res = await request(app)
        .post('/api/payments/subscribe/initialize')
        .set('Authorization', `Bearer ${token}`)
        .send({ planId, amountKobo: 100 }); // Attempting to cheat

      expect(res.status).toBe(200);
      expect(res.body.amountKobo).toBe(500000); // Should still use plan amount
    });

    it('should reject mock payment verification when PAYSTACK_MOCK_MODE is disabled', async () => {
      if (!dbAvailable) return;
      const originalMode = process.env.PAYSTACK_MOCK_MODE;
      try {
        process.env.PAYSTACK_MOCK_MODE = 'false';
        const res = await request(app)
          .get(`/api/payments/subscribe/verify/${mockRef}?mock=true`)
          .set('Authorization', `Bearer ${token}`);

        expect(res.status).toBe(403);
        expect(res.body.error).toBe('Mock payment verification is prohibited in this environment');
      } finally {
        process.env.PAYSTACK_MOCK_MODE = originalMode;
      }
    });

    it('should reject mock payment verification in production environment', async () => {
      if (!dbAvailable) return;
      const originalEnv = process.env.NODE_ENV;
      try {
        (process.env as any).NODE_ENV = 'production';
        const res = await request(app)
          .get(`/api/payments/subscribe/verify/${mockRef}?mock=true`)
          .set('Authorization', `Bearer ${token}`);

        expect(res.status).toBe(403);
        expect(res.body.error).toBe('Mock payment verification is prohibited in this environment');
      } finally {
        (process.env as any).NODE_ENV = originalEnv;
      }
    });

    it('should simulate valid webhook signature and activate subscription', async () => {
      if (!dbAvailable) return;
      const payload = {
        event: 'charge.success',
        data: {
          reference: mockRef,
          amount: 500000,
          id: 123456
        }
      };

      const hash = crypto.createHmac('sha512', 'sk_test_secret')
        .update(JSON.stringify(payload))
        .digest('hex');

      const res = await request(app)
        .post('/api/payments/webhook')
        .set('x-paystack-signature', hash)
        .send(payload);

      expect(res.status).toBe(200);

      const tx = await db.paymentTransaction.findUnique({ where: { reference: mockRef } });
      expect(tx?.status).toBe('success');

      const sub = await db.subscription.findFirst({ where: { userId } });
      expect(sub?.status).toBe('active');
    }, 15000);

    it('should reject invalid webhook signature', async () => {
      if (!dbAvailable) return;
      const payload = {
        event: 'charge.success',
        data: { reference: mockRef, amount: 500000 }
      };

      const res = await request(app)
        .post('/api/payments/webhook')
        .set('x-paystack-signature', 'invalid_hash_signature')
        .send(payload);

      expect(res.status).toBe(400);
    });

    it('should be idempotent (same webhook twice)', async () => {
      if (!dbAvailable) return;
      const payload = {
        event: 'charge.success',
        data: { reference: mockRef, amount: 500000, id: 123456 }
      };

      const hash = crypto.createHmac('sha512', 'sk_test_secret')
        .update(JSON.stringify(payload))
        .digest('hex');

      const res = await request(app)
        .post('/api/payments/webhook')
        .set('x-paystack-signature', hash)
        .send(payload);

      expect(res.status).toBe(200);
      // Ensure no duplicate subscription rows exist
      const subs = await db.subscription.findMany({ where: { userId } });
      expect(subs.length).toBe(1);
    });
  });
});
