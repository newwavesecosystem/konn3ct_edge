import WebSocket from 'ws';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';

/**
 * Conn3ct Large-Room Load & Scale Test Harness (1,000 / 5,000 / 10,000 / 20,000 Participants)
 *
 * Usage:
 *   npx tsx scripts/load-test-large-room.ts --participants 1000 --room scale-room --url ws://localhost:3001
 */

interface LoadTestOptions {
  participants: number;
  concurrency: number;
  roomSlug: string;
  wsBaseUrl: string;
  jwtSecret: string;
  holdSeconds: number;
}

function parseArgs(): LoadTestOptions {
  const args = process.argv.slice(2);
  const getArg = (name: string, fallback: string) => {
    const idx = args.indexOf(`--${name}`);
    return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback;
  };

  return {
    participants: parseInt(getArg('participants', '1000'), 10),
    concurrency: parseInt(getArg('concurrency', '100'), 10),
    roomSlug: getArg('room', 'large-scale-room'),
    wsBaseUrl: getArg('url', process.env.WS_URL || 'ws://localhost:3000'),
    jwtSecret: getArg('secret', process.env.JWT_SECRET || 'supersecret'),
    holdSeconds: parseInt(getArg('hold', '15'), 10),
  };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function runLoadTest() {
  const opts = parseArgs();
  console.log(`\n=============================================================`);
  console.log(`🚀 Conn3ct Large-Room Scale Test`);
  console.log(`   Target Participants : ${opts.participants.toLocaleString()}`);
  console.log(`   Batch Concurrency   : ${opts.concurrency}`);
  console.log(`   Room Slug           : ${opts.roomSlug}`);
  console.log(`   Signaling Endpoint  : ${opts.wsBaseUrl}`);
  console.log(`=============================================================\n`);

  const sockets: WebSocket[] = [];
  const joinLatenciesMs: number[] = [];
  let connectedCount = 0;
  let failedCount = 0;
  let truncatedRosterObserved = false;
  let maxRosterPayloadSize = 0;
  let maxReportedTotalParticipants = 0;

  const connectOne = (index: number): Promise<void> => {
    return new Promise((resolve) => {
      const userId = index === 0 ? 'host-scale-user' : `scale_user_${index}`;
      const participantId = crypto.randomUUID();
      const role = index === 0 ? 'host' : index <= 5 ? 'co-host' : 'attendee';
      const name = index === 0 ? 'Scale Host' : `Attendee ${index}`;

      const token = jwt.sign(
        {
          userId,
          email: `${userId}@conn3ct.test`,
          name,
          role,
          roomId: opts.roomSlug,
        },
        opts.jwtSecret,
        { expiresIn: '12h' }
      );

      const startMs = Date.now();
      const wsUrl = `${opts.wsBaseUrl}/signal?roomId=${opts.roomSlug}&token=${token}&isMobile=false&participantId=${participantId}`;
      const ws = new WebSocket(wsUrl);

      const timeout = setTimeout(() => {
        failedCount++;
        try { ws.terminate(); } catch {}
        resolve();
      }, 15000);

      ws.on('message', (raw) => {
        try {
          const str = raw.toString();
          const msg = JSON.parse(str);
          if (msg.type === 'session_status' && (msg.status === 'active' || msg.status === 'waiting')) {
            clearTimeout(timeout);
            connectedCount++;
            joinLatenciesMs.push(Date.now() - startMs);
            sockets.push(ws);
            resolve();
          } else if (msg.type === 'participants_list') {
            if (Array.isArray(msg.participants)) {
              maxRosterPayloadSize = Math.max(maxRosterPayloadSize, msg.participants.length);
            }
            if (typeof msg.totalParticipantCount === 'number') {
              maxReportedTotalParticipants = Math.max(maxReportedTotalParticipants, msg.totalParticipantCount);
            }
            if (msg.isLargeRoomRosterTruncated) {
              truncatedRosterObserved = true;
            }
          }
        } catch {}
      });

      ws.on('error', () => {
        clearTimeout(timeout);
        failedCount++;
        resolve();
      });
    });
  };

  const startedAt = Date.now();
  for (let offset = 0; offset < opts.participants; offset += opts.concurrency) {
    const batchSize = Math.min(opts.concurrency, opts.participants - offset);
    const batchPromises: Promise<void>[] = [];
    for (let i = 0; i < batchSize; i++) {
      batchPromises.push(connectOne(offset + i));
    }
    await Promise.all(batchPromises);
    process.stdout.write(
      `\r   Progress: ${Math.min(offset + batchSize, opts.participants)}/${opts.participants} | Connected: ${connectedCount} | Failed: ${failedCount}`
    );
  }

  const totalRampTimeSec = ((Date.now() - startedAt) / 1000).toFixed(2);
  joinLatenciesMs.sort((a, b) => a - b);

  // Test paginated search query on the first socket if connected
  let searchQueryLatencyMs: number | null = null;
  if (sockets.length > 0 && sockets[0].readyState === WebSocket.OPEN) {
    searchQueryLatencyMs = await new Promise<number | null>((resolve) => {
      const t0 = Date.now();
      const timer = setTimeout(() => resolve(null), 5000);
      const handler = (raw: WebSocket.RawData) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'participants_query_result') {
            clearTimeout(timer);
            sockets[0].off('message', handler);
            resolve(Date.now() - t0);
          }
        } catch {}
      };
      sockets[0].on('message', handler);
      sockets[0].send(JSON.stringify({ type: 'query_participants', search: 'Attendee 50', offset: 0, limit: 50 }));
    });
  }

  console.log(`\n\n=============================================================`);
  console.log(`📊 Load Test Results (${opts.participants.toLocaleString()} Target)`);
  console.log(`=============================================================`);
  console.log(`   Connected Sessions            : ${connectedCount.toLocaleString()} / ${opts.participants.toLocaleString()}`);
  console.log(`   Failed Connections            : ${failedCount}`);
  console.log(`   Total Ramp-Up Duration        : ${totalRampTimeSec}s`);
  console.log(`   Handshake Latency (p50)       : ${percentile(joinLatenciesMs, 50)}ms`);
  console.log(`   Handshake Latency (p95)       : ${percentile(joinLatenciesMs, 95)}ms`);
  console.log(`   Handshake Latency (p99)       : ${percentile(joinLatenciesMs, 99)}ms`);
  console.log(`   Max Total Participants Seen   : ${maxReportedTotalParticipants}`);
  console.log(`   Max Roster Array Sent (<100)  : ${maxRosterPayloadSize} items`);
  console.log(`   500+ Roster Truncation Active : ${truncatedRosterObserved}`);
  console.log(`   Paginated Search Latency      : ${searchQueryLatencyMs !== null ? `${searchQueryLatencyMs}ms` : 'N/A'}`);
  console.log(`=============================================================\n`);

  if (opts.holdSeconds > 0 && sockets.length > 0) {
    console.log(`Holding ${sockets.length} connections open for ${opts.holdSeconds}s...`);
    await new Promise((r) => setTimeout(r, opts.holdSeconds * 1000));
  }

  console.log(`Closing ${sockets.length} connections...`);
  for (const ws of sockets) {
    try { ws.close(); } catch {}
  }
  process.exit(failedCount > 0 && connectedCount === 0 ? 1 : 0);
}

runLoadTest().catch((err) => {
  console.error('Load test failed:', err);
  process.exit(1);
});
