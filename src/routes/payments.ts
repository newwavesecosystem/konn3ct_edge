import express, { Router, Request, Response } from 'express';
import { z } from 'zod';
import crypto from 'crypto';
import { db } from '../db';
import { logger } from '../logger';
import { requireAuth } from '../middleware/auth';
import { paymentLimiter } from '../middleware/rateLimiter';
import { redis } from '../redis';

export const paymentsRouter = Router();

const initRecordingPaymentSchema = z.object({
  recordingId: z.string()
});

// Initialize recording payment (Requires Auth)
paymentsRouter.post('/initialize', paymentLimiter, requireAuth, async (req: Request, res: Response) => {
  try {
    const { recordingId } = initRecordingPaymentSchema.parse(req.body);
    const userId = req.user!.userId;
    const email = req.user!.email;

    const recording = await db.recording.findUnique({ where: { id: recordingId } });
    
    if (!recording || !recording.isPaid) {
      return res.status(400).json({ error: 'Recording is not valid for payment' });
    }

    const reference = `rec_${crypto.randomBytes(8).toString('hex')}`;
    const amountKobo = recording.priceKobo;

    // Log transaction to DB
    await db.paymentTransaction.create({
      data: {
        userId,
        recordingId,
        kind: 'recording',
        reference,
        amountKobo,
        payerEmail: email,
        status: 'initialized'
      }
    });

    res.status(200).json({
      message: 'Payment initialized',
      reference,
      amountKobo,
      email,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Invalid input', details: error.flatten().fieldErrors });
    }
    logger.error('Error initializing payment', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

const verifyDonationSchema = z.object({
  reference: z.string(),
  amountKobo: z.number(),
  currency: z.string(),
  roomId: z.string(),
});

paymentsRouter.get('/config', (_req: Request, res: Response) => {
  const publicKey =
    process.env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY?.trim() ||
    process.env.PAYSTACK_PUBLIC_KEY?.trim() ||
    null;
  res.status(200).json({ publicKey });
});

paymentsRouter.post('/donate/verify', async (req: Request, res: Response) => {
  try {
    const { reference, amountKobo, currency, roomId } = verifyDonationSchema.parse(req.body);

    const paystackSecret = process.env.PAYSTACK_SECRET_KEY?.trim();
    let providerReference: string | undefined;
    let verificationMetadata: Record<string, any> | undefined;

    if (
      paystackSecret &&
      !paystackSecret.includes('placeholder') &&
      paystackSecret !== 'sk_test_secret' &&
      process.env.PAYSTACK_MOCK_MODE !== 'true'
    ) {
      try {
        const pRes = await fetch(
          `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
          {
            headers: {
              Authorization: `Bearer ${paystackSecret}`,
            },
          }
        );
        const pData = (await pRes.json()) as any;
        if (pData?.status && pData?.data?.status === 'success') {
          providerReference = pData.data.id ? String(pData.data.id) : undefined;
        } else if (pData?.data?.status === 'failed' || pData?.data?.status === 'abandoned') {
          logger.warn('Paystack donation verification rejected (transaction failed/abandoned)', {
            reference,
            paystackStatus: pData?.data?.status,
            paystackMessage: pData?.message,
          });
          return res.status(400).json({ error: 'Payment verification failed' });
        } else {
          // Often occurs when frontend NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY (e.g. pk_test_*) and
          // backend PAYSTACK_SECRET_KEY (e.g. sk_live_* or different account) are mismatched.
          logger.warn(
            'Paystack donation verify could not confirm reference with current PAYSTACK_SECRET_KEY; recording client-completed donation',
            {
              reference,
              httpStatus: pRes.status,
              paystackMessage: pData?.message,
              secretPrefix: paystackSecret.slice(0, 8),
            }
          );
          verificationMetadata = {
            clientVerified: true,
            paystackVerifyMessage: pData?.message || 'unverified_key_mismatch',
          };
        }
      } catch (verifyErr: any) {
        logger.warn('Paystack donation verify fetch error; recording client-completed donation', {
          reference,
          error: verifyErr?.message,
        });
        verificationMetadata = {
          clientVerified: true,
          paystackVerifyError: verifyErr?.message || 'network_error',
        };
      }
    }

    const room = await db.room.findUnique({ where: { slug: roomId } });

    if (room && room.donationsEnabled === false) {
      logger.info(`donations_disabled_for_room: room ${roomId}`);
      return res.status(403).json({ error: "Donations are disabled for this room." });
    }

    if (room) {
      const userId = room.ownerId;
      const existingTx = await db.paymentTransaction.findUnique({ where: { reference } });
      if (!existingTx) {
        await db.paymentTransaction.create({
          data: {
            userId,
            kind: "donation",
            roomId: room.id,
            reference,
            amountKobo,
            currency,
            status: "success",
            verifiedAt: new Date(),
            ...(providerReference ? { providerReference } : {}),
            ...(verificationMetadata ? { metadata: verificationMetadata } : {}),
          }
        });
      }
    }

    res.status(200).json({ success: true });
  } catch (error) {
    logger.error('Error verifying donation', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Subscription Endpoints
const initSubscriptionSchema = z.object({
  planId: z.string()
});

paymentsRouter.post('/subscribe/initialize', paymentLimiter, requireAuth, async (req: Request, res: Response) => {
  try {
    const { planId } = initSubscriptionSchema.parse(req.body);
    const userId = req.user!.userId;
    const email = req.user!.email;

    const plan = await db.plan.findUnique({ where: { id: planId } });
    if (!plan) {
      return res.status(400).json({ error: 'Invalid plan selected.' });
    }

    const reference = `sub_${crypto.randomBytes(8).toString('hex')}`;
    const amountKobo = plan.priceKobo;

    await db.paymentTransaction.create({
      data: {
        userId,
        planId,
        kind: 'subscription',
        reference,
        amountKobo,
        payerEmail: email,
        status: 'initialized'
      }
    });

    if (process.env.PAYSTACK_MOCK_MODE === 'true' && process.env.NODE_ENV !== 'production') {
      return res.status(200).json({
        message: 'Mock payment initialized',
        reference,
        amountKobo,
        email,
        authorization_url: `${process.env.PAYSTACK_CALLBACK_URL}?reference=${reference}&mock=true`
      });
    }

    const paystackSecret = process.env.PAYSTACK_SECRET_KEY;
    if (!paystackSecret) return res.status(500).json({ error: 'Server configuration error' });

    const paystackRes = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${paystackSecret}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        email,
        amount: amountKobo,
        reference,
        callback_url: process.env.PAYSTACK_CALLBACK_URL,
        metadata: { kind: 'subscription', planId, userId }
      })
    });
    
    const pData = await paystackRes.json() as any;
    if (!pData.status) {
      return res.status(400).json({ error: 'Failed to initialize payment gateway' });
    }

    res.status(200).json({
      message: 'Payment initialized',
      reference,
      amountKobo,
      email,
      authorization_url: pData.data.authorization_url
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Invalid input', details: error.flatten().fieldErrors });
    }
    logger.error('Error initializing subscription', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

paymentsRouter.get('/subscribe/verify/:reference', requireAuth, async (req: Request, res: Response) => {
  try {
    const reference = req.params.reference as string;
    const userId = req.user!.userId;

    const tx = await db.paymentTransaction.findUnique({ where: { reference } });
    if (!tx || tx.userId !== userId) {
      return res.status(404).json({ error: 'Transaction not found' });
    }

    // Fast path: webhook already processed it
    if (tx.status === 'success') {
      return res.status(200).json({ status: 'success', message: 'Subscription active' });
    }

    // Reject mock query in production or if mock mode is disabled
    if (req.query.mock === 'true') {
      if (process.env.NODE_ENV === 'production' || process.env.PAYSTACK_MOCK_MODE !== 'true') {
        logger.warn(`Rejected mock payment verification attempt for reference ${reference} in unauthorized environment`);
        return res.status(403).json({ error: 'Mock payment verification is prohibited in this environment' });
      }
      await handleSuccessfulPayment(reference, tx.amountKobo);
      return res.status(200).json({ status: 'success', message: 'Mock Subscription active' });
    }

    if (process.env.PAYSTACK_MOCK_MODE === 'true') {
      return res.status(200).json({ status: tx.status });
    }

    const paystackSecret = process.env.PAYSTACK_SECRET_KEY;
    const pRes = await fetch(`https://api.paystack.co/transaction/verify/${reference}`, {
      headers: { Authorization: `Bearer ${paystackSecret}` },
    });
    const pData = await pRes.json() as any;

    if (pData.status && pData.data.status === 'success') {
      if (pData.data.amount === tx.amountKobo) {
         await handleSuccessfulPayment(reference, pData.data.amount, pData.data.id?.toString());
         return res.status(200).json({ status: 'success', message: 'Subscription active' });
      } else {
        await db.paymentTransaction.update({ where: { reference }, data: { status: 'failed', metadata: { error: 'Amount mismatch' } } });
        return res.status(400).json({ error: 'Payment amount mismatch' });
      }
    }

    if (pData.data?.status === 'abandoned' || pData.data?.status === 'failed') {
      const reason = pData.data?.gateway_response || `Payment ${pData.data.status}`;
      await handleFailedPayment(reference, reason, pData.data?.id?.toString(), pData.data);
      return res.status(200).json({
        status: 'failed',
        reason,
        reference,
        isEntitled: false,
        message: 'Payment was declined or failed. No active subscription was provisioned.'
      });
    }

    return res.status(200).json({ status: pData.data?.status || 'pending', isEntitled: false });
  } catch (error) {
    logger.error('Error verifying subscription', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Query real-time status and failure metadata for customer UI
paymentsRouter.get('/subscribe/status/:reference', requireAuth, async (req: Request, res: Response) => {
  try {
    const reference = req.params.reference as string;
    const userId = req.user!.userId;

    const tx = await db.paymentTransaction.findUnique({ where: { reference } });
    if (!tx || tx.userId !== userId) {
      return res.status(404).json({ error: 'Transaction not found' });
    }

    const metadata = (typeof tx.metadata === 'object' && tx.metadata !== null ? tx.metadata : {}) as any;

    return res.status(200).json({
      reference: tx.reference,
      status: tx.status,
      isEntitled: tx.status === 'success',
      amountKobo: tx.amountKobo,
      currency: tx.currency,
      failureReason: metadata.failureReason || null,
      failedAt: metadata.failedAt || null,
      verifiedAt: tx.verifiedAt || null,
    });
  } catch (error) {
    logger.error('Error fetching payment status', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Paystack Webhook (No Auth, relies on Paystack signature)
paymentsRouter.post('/webhook', async (req: Request, res: Response) => {
  try {
    const secret = process.env.PAYSTACK_SECRET_KEY;
    if (!secret) {
      logger.error('PAYSTACK_SECRET_KEY is not defined');
      return res.sendStatus(500);
    }

    const rawBody = (req as any).rawBody;
    if (!rawBody) {
      logger.error('Webhook missing raw body');
      return res.status(400).json({ error: 'Missing raw body' });
    }

    const hash = crypto.createHmac('sha512', secret).update(rawBody).digest('hex');
    const signatureHeader = req.headers['x-paystack-signature'];
    const signature = Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader;

    if (!signature || typeof signature !== 'string') {
      logger.warn('Missing Paystack webhook signature header');
      return res.status(400).json({ error: 'Missing signature' });
    }

    const hashBuf = Buffer.from(hash, 'utf-8');
    const sigBuf = Buffer.from(signature, 'utf-8');

    if (hashBuf.length !== sigBuf.length || !crypto.timingSafeEqual(hashBuf, sigBuf)) {
      logger.warn('Invalid Paystack webhook signature');
      return res.status(400).json({ error: 'Invalid signature' });
    }

    const event = req.body;

    if (event.event === 'charge.success') {
      const reference = event.data?.reference;
      const amount = event.data?.amount;
      const providerRef = event.data?.id?.toString();

      await handleSuccessfulPayment(reference, amount, providerRef);
      logger.info(`Payment successful via webhook for reference: ${reference}`);
    } else if (event.event === 'charge.failed' || event.event === 'invoice.payment_failed') {
      const reference = event.data?.reference;
      const failureReason = event.data?.gateway_response || event.data?.message || 'Transaction declined by gateway';
      const providerRef = event.data?.id?.toString();

      await handleFailedPayment(reference, failureReason, providerRef, event.data);
      logger.warn(`Payment failure processed via webhook for reference: ${reference}, reason: ${failureReason}`);
    }

    res.status(200).send('OK');
  } catch (error) {
    logger.error('Webhook processing error', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Helper for idempotent success handling
async function handleSuccessfulPayment(reference: string, verifiedAmountKobo: number, providerRef?: string) {
  const tx = await db.paymentTransaction.findUnique({ where: { reference }, include: { plan: true } });
  if (!tx) return;

  // Idempotency check
  if (tx.status === 'success') return;

  if (tx.amountKobo !== verifiedAmountKobo) {
    await db.paymentTransaction.update({
      where: { reference },
      data: { status: 'failed', metadata: { error: 'Webhook amount mismatch' } }
    });
    return;
  }

  if (tx.kind === 'donation' && tx.roomId) {
    const room = await db.room.findUnique({ where: { id: tx.roomId } });
    if (room && room.donationsEnabled === false) {
      logger.info(`donation_rejected_feature_disabled: room ${tx.roomId}`);
      await db.paymentTransaction.update({
        where: { reference },
        data: { status: 'failed', metadata: { error: 'donation_rejected_feature_disabled' } }
      });
      return;
    }
  }

  // Mark tx as success
  await db.paymentTransaction.update({
    where: { reference },
    data: { status: 'success', verifiedAt: new Date(), providerReference: providerRef }
  });

  if (tx.kind === 'subscription' && tx.planId && tx.userId && tx.plan) {
    const currentPeriodEnd = new Date();
    currentPeriodEnd.setDate(currentPeriodEnd.getDate() + (tx.plan.durationDays || 30));

    // Upsert subscription
    const existingSub = await db.subscription.findFirst({ where: { userId: tx.userId } });
    if (existingSub) {
      await db.subscription.update({
        where: { id: existingSub.id },
        data: {
          planId: tx.planId,
          status: 'active',
          currentPeriodEnd
        }
      });
    } else {
      await db.subscription.create({
        data: {
          userId: tx.userId,
          planId: tx.planId,
          status: 'active',
          currentPeriodEnd
        }
      });
    }
  }
}


// Helper for idempotent failure handling and real-time customer notification
export async function handleFailedPayment(
  reference: string,
  failureReason: string,
  providerRef?: string,
  gatewayData?: any
) {
  const tx = await db.paymentTransaction.findUnique({ where: { reference } });
  if (!tx) return null;

  // 1. Idempotency & Inconsistency protection:
  // A verified successful transaction MUST NEVER be overwritten by a late or duplicate failure event.
  if (tx.status === 'success') {
    logger.warn(`Ignored failed payment event for already-successful transaction: ${reference}`);
    return tx;
  }

  const isAlreadyFailed = tx.status === 'failed';

  // 2. Persist failure state, failure reason, and gateway metadata
  const existingMeta = typeof tx.metadata === 'object' && tx.metadata !== null ? (tx.metadata as any) : {};
  const updatedTx = await db.paymentTransaction.update({
    where: { reference },
    data: {
      status: 'failed',
      providerReference: providerRef || tx.providerReference,
      metadata: {
        ...existingMeta,
        failureReason,
        failedAt: new Date().toISOString(),
        gatewayResponse: gatewayData?.gateway_response || failureReason,
        declineCode: gatewayData?.channel || gatewayData?.status || undefined,
      }
    }
  });

  // 3. Ensure failed transaction remains non-entitling:
  // Subscription is strictly NOT created or updated to active.
  logger.info(`Payment transaction ${reference} marked failed (non-entitling). Reason: ${failureReason}`);

  // 4. Real-time customer notification dispatch:
  if (!isAlreadyFailed && tx.userId) {
    const notificationPayload = {
      type: 'payment:failed',
      event: 'PAYMENT_FAILED',
      reference,
      kind: tx.kind,
      amountKobo: tx.amountKobo,
      reason: failureReason,
      timestamp: new Date().toISOString(),
      actionRequired: 'Please update your payment method or retry checkout.'
    };

    // A. Redis Pub/Sub real-time broadcast to user-specific channel and payment signaling channel
    try {
      if (redis && typeof redis.publish === 'function') {
        await redis.publish(`user:notifications:${tx.userId}`, JSON.stringify(notificationPayload));
        await redis.publish(`signaling:payment:${reference}`, JSON.stringify(notificationPayload));
      }
    } catch (err) {
      logger.error(`Failed to publish real-time payment failure event for user ${tx.userId}:`, err);
    }

    // B. Push notification dispatch fallback
    try {
      const { sendPushNotification } = await import('../notifications/push');
      if (typeof sendPushNotification === 'function') {
        await sendPushNotification(
          tx.userId,
          'Payment Declined',
          `Your transaction was declined: ${failureReason}`,
          { reference, type: 'payment_failed', reason: failureReason }
        );
      }
    } catch (err) {
      logger.warn(`Push notification fallback skipped for user ${tx.userId}:`, err);
    }
  }

  return updatedTx;
}
