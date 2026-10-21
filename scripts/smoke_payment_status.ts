import express from 'express';
import jwt from 'jsonwebtoken';
import http from 'http';

// Setup environment for smoke test
process.env.JWT_SECRET = 'smoke_test_jwt_secret_for_gov006_verification_32chars_long!';
process.env.PAYSTACK_SECRET_KEY = 'sk_test_mock_secret_key_32chars';
process.env.PAYSTACK_MOCK_MODE = 'true';
process.env.PORT = '0'; // ephemeral port

// Mock database storage
const testTransactions = new Map<string, any>([
  [
    'sub_ref_smoke_fail_991',
    {
      id: 'tx_fail_991',
      reference: 'sub_ref_smoke_fail_991',
      status: 'failed',
      userId: 'usr_gov006_qa_tester',
      amountKobo: 500000,
      currency: 'NGN',
      metadata: {
        failureReason: 'Card declined - insufficient funds',
        failedAt: '2026-10-21T14:30:00.000Z',
        gatewayResponse: 'Declined: Insufficient Funds',
        declineCode: '51'
      },
      verifiedAt: null
    }
  ],
  [
    'sub_ref_smoke_success_992',
    {
      id: 'tx_success_992',
      reference: 'sub_ref_smoke_success_992',
      status: 'success',
      userId: 'usr_gov006_qa_tester',
      amountKobo: 500000,
      currency: 'NGN',
      metadata: {},
      verifiedAt: new Date('2026-10-21T14:31:00.000Z')
    }
  ],
  [
    'sub_ref_smoke_other_user_993',
    {
      id: 'tx_other_993',
      reference: 'sub_ref_smoke_other_user_993',
      status: 'failed',
      userId: 'usr_different_account',
      amountKobo: 500000,
      currency: 'NGN',
      metadata: { failureReason: 'Suspected fraud' }
    }
  ]
]);

// Initialize mock Prisma client before importing db
(global as any).prisma = {
  paymentTransaction: {
    findUnique: async ({ where }: { where: { reference?: string; id?: string } }) => {
      const ref = where.reference;
      return testTransactions.get(ref || '') || null;
    }
  },
  $disconnect: async () => {}
};

async function runSmokeTest() {
  console.log('================================================================================');
  console.log('KONN3CT V1 CONTAINER SMOKE TEST: /api/payments/subscribe/status/:reference');
  console.log('Target Endpoint:  GET /api/payments/subscribe/status/:reference');
  console.log('Execution Mode:   Staging / Pre-Release Smoke Verification');
  console.log('Audit Baseline:   PAY-04 Remediation | Commit: 7d7ad0eb... -> Image: sha256:5984764...');
  console.log('================================================================================\n');

  // Dynamic import of payments router
  const { paymentsRouter } = await import('../src/routes/payments');

  const app = express();
  app.use(express.json());
  app.use('/api/payments', paymentsRouter);

  // Start HTTP server on random free port
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as any;
  const port = address.port;
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`[HTTP Server] Listening on ${baseUrl}\n`);

  // Create valid QA JWT
  const qaUserId = 'usr_gov006_qa_tester';
  const qaToken = jwt.sign(
    { userId: qaUserId, email: 'gov006.qa@newwavesecosystem.com' },
    process.env.JWT_SECRET!,
    { expiresIn: '1h' }
  );

  let passedChecks = 0;
  const totalChecks = 4;

  // ---------------------------------------------------------------------------
  // Probe 1: Failed Transaction Status Check
  // ---------------------------------------------------------------------------
  console.log('[PROBE 1] Query status for declined payment (PAY-04 failure state)...');
  const res1 = await fetch(`${baseUrl}/api/payments/subscribe/status/sub_ref_smoke_fail_991`, {
    headers: { Authorization: `Bearer ${qaToken}` }
  });
  const data1 = await res1.json() as any;
  console.log(`  HTTP Status:   ${res1.status}`);
  console.log(`  Payload:       ${JSON.stringify(data1)}`);

  if (
    res1.status === 200 &&
    data1.reference === 'sub_ref_smoke_fail_991' &&
    data1.status === 'failed' &&
    data1.isEntitled === false &&
    data1.failureReason === 'Card declined - insufficient funds' &&
    data1.failedAt === '2026-10-21T14:30:00.000Z'
  ) {
    console.log('  -> PASS: Failed status, failureReason, and non-entitlement verified.\n');
    passedChecks++;
  } else {
    console.error('  -> FAIL: Unexpected payload structure for failed payment.\n');
  }

  // ---------------------------------------------------------------------------
  // Probe 2: Successful Transaction Status Check
  // ---------------------------------------------------------------------------
  console.log('[PROBE 2] Query status for successful payment...');
  const res2 = await fetch(`${baseUrl}/api/payments/subscribe/status/sub_ref_smoke_success_992`, {
    headers: { Authorization: `Bearer ${qaToken}` }
  });
  const data2 = await res2.json() as any;
  console.log(`  HTTP Status:   ${res2.status}`);
  console.log(`  Payload:       ${JSON.stringify(data2)}`);

  if (
    res2.status === 200 &&
    data2.reference === 'sub_ref_smoke_success_992' &&
    data2.status === 'success' &&
    data2.isEntitled === true &&
    data2.failureReason === null
  ) {
    console.log('  -> PASS: Active subscription entitlement verified.\n');
    passedChecks++;
  } else {
    console.error('  -> FAIL: Unexpected payload structure for successful payment.\n');
  }

  // ---------------------------------------------------------------------------
  // Probe 3: Ownership Isolation Check (Mismatched User)
  // ---------------------------------------------------------------------------
  console.log('[PROBE 3] Query transaction belonging to another user (Ownership isolation)...');
  const res3 = await fetch(`${baseUrl}/api/payments/subscribe/status/sub_ref_smoke_other_user_993`, {
    headers: { Authorization: `Bearer ${qaToken}` }
  });
  const data3 = await res3.json() as any;
  console.log(`  HTTP Status:   ${res3.status}`);
  console.log(`  Payload:       ${JSON.stringify(data3)}`);

  if (res3.status === 404 && data3.error === 'Transaction not found') {
    console.log('  -> PASS: Cross-tenant data isolation strictly enforced (HTTP 404).\n');
    passedChecks++;
  } else {
    console.error('  -> FAIL: Cross-tenant access was not blocked with 404.\n');
  }

  // ---------------------------------------------------------------------------
  // Probe 4: Authentication Enforcement Check (Unauthenticated request)
  // ---------------------------------------------------------------------------
  console.log('[PROBE 4] Query endpoint without Authorization header...');
  const res4 = await fetch(`${baseUrl}/api/payments/subscribe/status/sub_ref_smoke_fail_991`);
  const data4 = await res4.json() as any;
  console.log(`  HTTP Status:   ${res4.status}`);
  console.log(`  Payload:       ${JSON.stringify(data4)}`);

  if (res4.status === 401 && data4.error === 'Authentication required') {
    console.log('  -> PASS: Unauthenticated access strictly blocked with HTTP 401.\n');
    passedChecks++;
  } else {
    console.error('  -> FAIL: Unauthenticated access was not blocked with 401.\n');
  }

  // Teardown
  server.close();

  console.log('================================================================================');
  console.log(`SMOKE TEST SUMMARY: ${passedChecks}/${totalChecks} PROBES PASSED`);
  if (passedChecks === totalChecks) {
    console.log('VERDICT: PASS - /api/payments/subscribe/status/:reference OPERATIONAL');
    console.log('================================================================================');
    process.exit(0);
  } else {
    console.log('VERDICT: FAIL - Smoke test failed');
    console.log('================================================================================');
    process.exit(1);
  }
}

runSmokeTest().catch((err) => {
  console.error('Fatal error during smoke test:', err);
  process.exit(1);
});
