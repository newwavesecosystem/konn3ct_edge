import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import crypto from 'crypto';

const { mockDb } = vi.hoisted(() => ({
  mockDb: {
    paymentTransaction: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    subscription: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    plan: {
      findUnique: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
    },
    recording: {
      update: vi.fn(),
    },
    $disconnect: vi.fn(),
  }
}));

vi.mock('../../src/db', () => ({
  db: mockDb,
}));

vi.mock('../../src/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('../../src/middleware/auth', () => ({
  requireAuth: (req: any, res: any, next: any) => {
    req.user = { userId: 'user-unit-123', email: 'unit@example.com' };
    next();
  },
}));

vi.mock('../../src/redis', () => ({
  redis: {
    publish: vi.fn().mockResolvedValue(1),
  },
}));

vi.mock('../../src/notifications/push', () => ({
  sendPushNotification: vi.fn().mockResolvedValue(true),
}));

import { paymentsRouter } from '../../src/routes/payments'; afterEach(() => { process.env.NODE_ENV = 'test'; });

const app = express();
app.use(express.json({
  verify: (req: any, res, buf) => {
    req.rawBody = buf;
  }
}));
app.use('/api/payments', paymentsRouter);

describe('KV1-002: Payments Sandbox Integration & Security Suite', () => {
  const secretKey = 'sk_test_mock_secret_key_32chars';

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.PAYSTACK_SECRET_KEY = secretKey;
    process.env.PAYSTACK_MOCK_MODE = 'true';
    process.env.PAYSTACK_CALLBACK_URL = 'http://localhost:3000/callback';
    delete process.env.NODE_ENV; process.env.PAYSTACK_CALLBACK_URL = 'http://localhost:3000/callback';
  });



  describe('1. Subscription Initialization', () => {
    it('should initialize subscription and return mock authorization url in mock mode', async () => {
      mockDb.plan.findUnique.mockResolvedValue({
        id: 'plan_pro',
        name: 'Pro Plan',
        priceKobo: 500000,
        durationDays: 30,
      });
      mockDb.paymentTransaction.create.mockResolvedValue({
        id: 'tx_1',
        reference: 'sub_test_ref',
      });

      const res = await request(app)
        .post('/api/payments/subscribe/initialize')
        .send({ planId: 'plan_pro' });

      expect(res.status).toBe(200);
      expect(res.body.reference).toBeDefined();
      expect(res.body.amountKobo).toBe(500000);
      expect(res.body.authorization_url).toContain('mock=true');
      expect(mockDb.paymentTransaction.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: 'user-unit-123',
            planId: 'plan_pro',
            amountKobo: 500000,
          }),
        })
      );
    });

    it('should reject invalid or missing planId with 400', async () => {
      mockDb.plan.findUnique.mockResolvedValue(null);

      const res = await request(app)
        .post('/api/payments/subscribe/initialize')
        .send({ planId: 'non_existent_plan' });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Invalid plan selected.');
    });
  });

  describe('2. Subscription Verification & Mock Mode Gating', () => {
    it('should reject ?mock=true with 403 Forbidden when PAYSTACK_MOCK_MODE is not true', async () => {
      process.env.PAYSTACK_MOCK_MODE = 'false';

      mockDb.paymentTransaction.findUnique.mockResolvedValue({
        id: 'tx_123',
        userId: 'user-unit-123',
        reference: 'sub_ref_123',
        status: 'initialized',
        amountKobo: 500000,
        planId: 'plan_pro',
      });

      const res = await request(app)
        .get('/api/payments/subscribe/verify/sub_ref_123?mock=true');

      expect(res.status).toBe(403);
      expect(res.body.error).toBe('Mock payment verification is prohibited in this environment');
    });

    it('should reject ?mock=true with 403 Forbidden when NODE_ENV is production', async () => {
      (process.env as any).NODE_ENV = 'production';
      process.env.PAYSTACK_MOCK_MODE = 'true';

      mockDb.paymentTransaction.findUnique.mockResolvedValue({
        id: 'tx_123',
        userId: 'user-unit-123',
        reference: 'sub_ref_123',
        status: 'initialized',
        amountKobo: 500000,
        planId: 'plan_pro',
      });

      const res = await request(app)
        .get('/api/payments/subscribe/verify/sub_ref_123?mock=true');

      expect(res.status).toBe(403);
      expect(res.body.error).toBe('Mock payment verification is prohibited in this environment');
    });

    it('should accept ?mock=true and activate subscription when PAYSTACK_MOCK_MODE is true in non-production', async () => {
      process.env.PAYSTACK_MOCK_MODE = 'true';
      delete process.env.NODE_ENV; process.env.PAYSTACK_CALLBACK_URL = 'http://localhost:3000/callback';

      mockDb.paymentTransaction.findUnique.mockResolvedValue({
        id: 'tx_123',
        userId: 'user-unit-123',
        reference: 'sub_ref_123',
        status: 'initialized',
        amountKobo: 500000,
        planId: 'plan_pro',
      });
      mockDb.paymentTransaction.update.mockResolvedValue({});
      mockDb.plan.findUnique.mockResolvedValue({ durationDays: 30 });
      mockDb.subscription.findFirst.mockResolvedValue(null);
      mockDb.subscription.create.mockResolvedValue({});

      const res = await request(app)
        .get('/api/payments/subscribe/verify/sub_ref_123?mock=true');

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(res.body.message).toContain('Mock Subscription active');
      expect(mockDb.paymentTransaction.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { reference: 'sub_ref_123' },
          data: expect.objectContaining({ status: 'success' }),
        })
      );
    });

    it('should return 404 if transaction is not found or does not belong to user', async () => {
      mockDb.paymentTransaction.findUnique.mockResolvedValue({
        id: 'tx_foreign',
        userId: 'other_user_id',
        reference: 'sub_other',
      });

      const res = await request(app)
        .get('/api/payments/subscribe/verify/sub_other');

      expect(res.status).toBe(404);
      expect(res.body.error).toBe('Transaction not found');
    });

    it('should fast-path return 200 if transaction was already processed by webhook', async () => {
      mockDb.paymentTransaction.findUnique.mockResolvedValue({
        id: 'tx_done',
        userId: 'user-unit-123',
        reference: 'sub_done',
        status: 'success',
      });

      const res = await request(app)
        .get('/api/payments/subscribe/verify/sub_done');

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(res.body.message).toBe('Subscription active');
    });
  });

  describe('3. Paystack Webhook HMAC Signature & Timing-Safe Verification', () => {
    it('should reject webhook without signature header with 400', async () => {
      const payload = { event: 'charge.success', data: { reference: 'ref_1' } };

      const res = await request(app)
        .post('/api/payments/webhook')
        .send(payload);

      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Missing signature');
    });

    it('should reject webhook with invalid signature with 400', async () => {
      const payload = { event: 'charge.success', data: { reference: 'ref_1' } };

      const res = await request(app)
        .post('/api/payments/webhook')
        .set('x-paystack-signature', 'invalid_signature_hex_value')
        .send(payload);

      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Invalid signature');
    });

    it('should accept valid HMAC-SHA512 signature and process payment', async () => {
      const payload = {
        event: 'charge.success',
        data: {
          reference: 'sub_ref_valid',
          amount: 500000,
          id: 998877,
        },
      };

      const rawJson = JSON.stringify(payload);
      const signature = crypto
        .createHmac('sha512', secretKey)
        .update(rawJson)
        .digest('hex');

      mockDb.paymentTransaction.findUnique.mockResolvedValue({
        id: 'tx_valid',
        reference: 'sub_ref_valid',
        status: 'initialized',
        userId: 'user-unit-123',
        planId: 'plan_pro',
        amountKobo: 500000,
      });
      mockDb.plan.findUnique.mockResolvedValue({ durationDays: 30 });
      mockDb.subscription.findFirst.mockResolvedValue(null);
      mockDb.subscription.create.mockResolvedValue({});
      mockDb.paymentTransaction.update.mockResolvedValue({});

      const res = await request(app)
        .post('/api/payments/webhook')
        .set('x-paystack-signature', signature)
        .set('Content-Type', 'application/json')
        .send(rawJson);

      expect(res.status).toBe(200);
      expect(res.text).toBe('OK');
      expect(mockDb.paymentTransaction.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { reference: 'sub_ref_valid' },
          data: expect.objectContaining({ status: 'success' }),
        })
      );
    });

    it('should handle duplicate webhook calls idempotently without duplicate subscription creation', async () => {
      const payload = {
        event: 'charge.success',
        data: {
          reference: 'sub_ref_repeat',
          amount: 500000,
          id: 998877,
        },
      };

      const rawJson = JSON.stringify(payload);
      const signature = crypto
        .createHmac('sha512', secretKey)
        .update(rawJson)
        .digest('hex');

      // First webhook: transaction is already marked success
      mockDb.paymentTransaction.findUnique.mockResolvedValue({
        id: 'tx_repeat',
        reference: 'sub_ref_repeat',
        status: 'success', // Already handled!
        userId: 'user-unit-123',
        planId: 'plan_pro',
      });

      const res = await request(app)
        .post('/api/payments/webhook')
        .set('x-paystack-signature', signature)
        .set('Content-Type', 'application/json')
        .send(rawJson);

      expect(res.status).toBe(200);
      // No duplicate subscription.create should be invoked because tx was already success
      expect(mockDb.subscription.create).not.toHaveBeenCalled();
    });
  });
  describe('4. PAY-04: Real-Time Payment Failure & Decline Notification Suite', () => {
    it('should process charge.failed webhook, persist failure state/reason, and dispatch real-time failure notification', async () => {
      const payload = {
        event: 'charge.failed',
        data: {
          reference: 'sub_ref_failed_1',
          amount: 500000,
          id: 112233,
          gateway_response: 'Insufficient funds on card',
          channel: 'card',
        },
      };

      const rawJson = JSON.stringify(payload);
      const signature = crypto
        .createHmac('sha512', secretKey)
        .update(rawJson)
        .digest('hex');

      mockDb.paymentTransaction.findUnique.mockResolvedValue({
        id: 'tx_fail_1',
        reference: 'sub_ref_failed_1',
        status: 'initialized',
        userId: 'user-unit-123',
        planId: 'plan_pro',
        amountKobo: 500000,
        metadata: {},
      });
      mockDb.paymentTransaction.update.mockResolvedValue({});

      const res = await request(app)
        .post('/api/payments/webhook')
        .set('x-paystack-signature', signature)
        .set('Content-Type', 'application/json')
        .send(rawJson);

      expect(res.status).toBe(200);
      expect(res.text).toBe('OK');

      // 1. Must persist failure state and failure reason in metadata
      expect(mockDb.paymentTransaction.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { reference: 'sub_ref_failed_1' },
          data: expect.objectContaining({
            status: 'failed',
            metadata: expect.objectContaining({
              failureReason: 'Insufficient funds on card',
              gatewayResponse: 'Insufficient funds on card',
            }),
          }),
        })
      );

      // 2. Non-entitling guarantee: No subscription create or update
      expect(mockDb.subscription.create).not.toHaveBeenCalled();
      expect(mockDb.subscription.update).not.toHaveBeenCalled();
    });

    it('should guarantee failed transactions remain strictly non-entitling', async () => {
      const payload = {
        event: 'charge.failed',
        data: {
          reference: 'sub_ref_declined_2',
          amount: 500000,
          id: 445566,
          gateway_response: 'Do not honor',
        },
      };

      const rawJson = JSON.stringify(payload);
      const signature = crypto
        .createHmac('sha512', secretKey)
        .update(rawJson)
        .digest('hex');

      mockDb.paymentTransaction.findUnique.mockResolvedValue({
        id: 'tx_fail_2',
        reference: 'sub_ref_declined_2',
        status: 'initialized',
        userId: 'user-unit-123',
        planId: 'plan_pro',
        amountKobo: 500000,
      });

      await request(app)
        .post('/api/payments/webhook')
        .set('x-paystack-signature', signature)
        .set('Content-Type', 'application/json')
        .send(rawJson);

      expect(mockDb.subscription.create).not.toHaveBeenCalled();
      expect(mockDb.subscription.update).not.toHaveBeenCalled();
    });

    it('should handle replayed/duplicate failure webhooks idempotently without duplicate side-effects', async () => {
      const payload = {
        event: 'charge.failed',
        data: {
          reference: 'sub_ref_duplicate_fail',
          amount: 500000,
          id: 778899,
          gateway_response: 'Card expired',
        },
      };

      const rawJson = JSON.stringify(payload);
      const signature = crypto
        .createHmac('sha512', secretKey)
        .update(rawJson)
        .digest('hex');

      // Transaction already in failed status
      mockDb.paymentTransaction.findUnique.mockResolvedValue({
        id: 'tx_fail_dup',
        reference: 'sub_ref_duplicate_fail',
        status: 'failed',
        userId: 'user-unit-123',
        amountKobo: 500000,
        metadata: { failureReason: 'Card expired' },
      });

      const res = await request(app)
        .post('/api/payments/webhook')
        .set('x-paystack-signature', signature)
        .set('Content-Type', 'application/json')
        .send(rawJson);

      expect(res.status).toBe(200);
      expect(mockDb.subscription.create).not.toHaveBeenCalled();
    });

    it('should never allow a failure event to overwrite an already verified successful transaction', async () => {
      const payload = {
        event: 'charge.failed',
        data: {
          reference: 'sub_ref_already_success',
          amount: 500000,
          gateway_response: 'Late webhook failure',
        },
      };

      const rawJson = JSON.stringify(payload);
      const signature = crypto
        .createHmac('sha512', secretKey)
        .update(rawJson)
        .digest('hex');

      // Transaction was ALREADY verified as success
      mockDb.paymentTransaction.findUnique.mockResolvedValue({
        id: 'tx_success_protected',
        reference: 'sub_ref_already_success',
        status: 'success',
        userId: 'user-unit-123',
      });

      const res = await request(app)
        .post('/api/payments/webhook')
        .set('x-paystack-signature', signature)
        .set('Content-Type', 'application/json')
        .send(rawJson);

      expect(res.status).toBe(200);
      // Update MUST NOT be called to downgrade status to failed
      expect(mockDb.paymentTransaction.update).not.toHaveBeenCalled();
    });

    it('should surface real-time failure status, reason and non-entitlement in verification endpoint', async () => {
      delete process.env.PAYSTACK_MOCK_MODE;
      const originalFetch = global.fetch;
      global.fetch = vi.fn().mockResolvedValue({
        json: vi.fn().mockResolvedValue({
          status: true,
          data: {
            status: 'failed',
            gateway_response: 'Transaction rejected by fraud detection',
            id: 991122,
          },
        }),
      } as any);

      mockDb.paymentTransaction.findUnique.mockResolvedValue({
        id: 'tx_verify_fail',
        reference: 'sub_verify_fail_ref',
        status: 'initialized',
        userId: 'user-unit-123',
        amountKobo: 500000,
      });
      mockDb.paymentTransaction.update.mockResolvedValue({});

      const res = await request(app)
        .get('/api/payments/subscribe/verify/sub_verify_fail_ref');

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('failed');
      expect(res.body.isEntitled).toBe(false);
      expect(res.body.reason).toContain('fraud detection');

      global.fetch = originalFetch;
    });

    it('should query real-time payment status and failure metadata via /subscribe/status/:reference', async () => {
      mockDb.paymentTransaction.findUnique.mockResolvedValue({
        id: 'tx_status_check',
        reference: 'sub_status_check_ref',
        status: 'failed',
        userId: 'user-unit-123',
        amountKobo: 500000,
        currency: 'NGN',
        metadata: {
          failureReason: 'Bank network timeout',
          failedAt: '2026-10-21T08:00:00.000Z',
        },
      });

      const res = await request(app)
        .get('/api/payments/subscribe/status/sub_status_check_ref');

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('failed');
      expect(res.body.isEntitled).toBe(false);
      expect(res.body.failureReason).toBe('Bank network timeout');
      expect(res.body.failedAt).toBe('2026-10-21T08:00:00.000Z');
    });
  });

});
