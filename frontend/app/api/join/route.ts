import { NextRequest, NextResponse } from "next/server";
import jwt from "jsonwebtoken";
import { timingSafeEqual, randomBytes } from "crypto";
import Redis from "ioredis";

const SCID_REGEX = /^scid_[a-f0-9]{12,32}$/i;
function resolveScid(...candidates: unknown[]): string {
  for (const c of candidates) {
    if (typeof c === "string" && SCID_REGEX.test(c.trim())) {
      return c.trim();
    }
  }
  return `scid_${randomBytes(8).toString("hex")}`;
}

const redisUrl = process.env.REDIS_URL || "redis://localhost:6379";
const redis = new Redis(redisUrl, {
  retryStrategy: (times) => {
    if (process.env.NODE_ENV !== "production") return null;
    return Math.min(times * 50, 2000);
  },
  maxRetriesPerRequest: 1,
  connectTimeout: 2000,
});
redis.on("error", () => {});

let clusterCpuCache: { minCpu: number | null; expiresAt: number } | null = null;
const CLUSTER_CPU_CACHE_TTL_MS = 2000;
const POD_CPU_STALE_MS = 15000;

async function getClusterMinSignalingCpu(): Promise<number | null> {
  const now = Date.now();
  if (process.env.NODE_ENV !== "test" && clusterCpuCache && clusterCpuCache.expiresAt > now) {
    return clusterCpuCache.minCpu;
  }

  if (typeof (redis as any).hgetall !== "function") {
    return null;
  }

  const podsMap = await (redis as any).hgetall("signaling:pods:cpu");
  if (!podsMap || typeof podsMap !== "object") {
    return null;
  }

  const activeLoads: number[] = [];
  for (const raw of Object.values(podsMap)) {
    try {
      const parsed = JSON.parse(raw as string);
      const cpu = typeof parsed?.cpu === "number" ? parsed.cpu : parseFloat(String(parsed?.cpu));
      const updatedAt = typeof parsed?.updatedAt === "number" ? parsed.updatedAt : 0;
      if (!Number.isNaN(cpu) && (now - updatedAt <= POD_CPU_STALE_MS)) {
        activeLoads.push(cpu);
      }
    } catch {
      // Ignore malformed entries
    }
  }

  const minCpu = activeLoads.length > 0 ? Math.min(...activeLoads) : null;
  clusterCpuCache = { minCpu, expiresAt: now + CLUSTER_CPU_CACHE_TTL_MS };
  return minCpu;
}

export async function POST(request: NextRequest) {
  if (!process.env.JWT_SECRET) {
    return NextResponse.json({ error: 'Server misconfiguration' }, { status: 500 });
  }

  try {
    const body = await request.json();
    const { roomId, sessionToken, isBot, isPing, pin } = body;

    if (!roomId) {
      return NextResponse.json({ error: "Missing roomId" }, { status: 400 });
    }

    if (isPing) {
      return NextResponse.json({ token: "ping_ok" });
    }

    // Default values if no session (only for bots or fallback)
    let finalUserId = `user_${crypto.randomUUID().replace(/-/g, '').substring(0, 12)}`;
    let finalEmail = "guest@conn3ct.com";
    let finalName = "Guest";
    let finalRole = isBot ? "bot" : "attendee";
    let finalIsMobile = false;
    let isDashboardUser = false;

    if (isBot) {
      const botToken = request.nextUrl.searchParams.get('botToken') || request.headers.get('Authorization')?.split(' ')[1];
      if (!botToken) {
        return NextResponse.json({ error: 'Unauthorized: missing bot token' }, { status: 401 });
      }
      try {
        const decoded = jwt.verify(botToken, process.env.JWT_SECRET!) as any;
        if (decoded.purpose !== 'recording_bot') {
          console.error(JSON.stringify({ event: 'bot_join_rejected', reason: 'BOT_TOKEN_AUDIENCE_INVALID', roomSlug: roomId, status: 403 }));
          return NextResponse.json({ error: 'Invalid bot token purpose' }, { status: 403 });
        }
        if (decoded.role !== 'recorder' && decoded.role !== 'bot') {
          console.error(JSON.stringify({ event: 'bot_join_rejected', reason: 'BOT_TOKEN_ROLE_REJECTED', claimRole: decoded.role, roomSlug: roomId, status: 403 }));
          return NextResponse.json({ error: 'Invalid bot token role' }, { status: 403 });
        }
        if (decoded.roomId !== roomId && decoded.roomSlug !== roomId) {
          console.error(JSON.stringify({ event: 'bot_join_rejected', reason: 'BOT_TOKEN_ROOM_MISMATCH', claimRoomId: decoded.roomId, claimRoomSlug: decoded.roomSlug, expectedRoom: roomId, roomSlug: roomId, status: 403 }));
          return NextResponse.json({ error: 'Invalid bot token room mismatch' }, { status: 403 });
        }
        if (!decoded.participantId) {
          console.error(JSON.stringify({ event: 'recorder_participant_id_missing_or_invalid', reason: 'BOT_TOKEN_MISSING_PARTICIPANT_ID', roomSlug: roomId, status: 400 }));
          return NextResponse.json({ error: 'Missing participantId in bot token' }, { status: 400 });
        }
        finalUserId = decoded.participantId;
        finalRole = 'bot';
      } catch (err) {
        console.error(JSON.stringify({ event: 'bot_join_rejected', reason: 'BOT_TOKEN_INVALID_SIGNATURE', roomSlug: roomId, status: 401 }));
        return NextResponse.json({ error: 'Expired or malformed bot token' }, { status: 401 });
      }
    } else {
      const authCookie = request.headers.get("cookie");
      if (authCookie) {
        try {
          const backendUrl = process.env.BACKEND_URL || "http://localhost:3000";
          const meRes = await fetch(`${backendUrl}/api/auth/me`, {
            headers: { Cookie: authCookie }
          });
          if (meRes.ok) {
            const user = await meRes.json();
            if (user && user.id) {
              isDashboardUser = true;
              finalName = user.name;
              finalEmail = user.email;
              finalUserId = user.id;
              finalRole = "attendee"; // Will be upgraded by signaling server if they own the room
            }
          }
        } catch (e) {
          console.error("Backend auth check failed", e);
        }
      }

      if (!isDashboardUser && !sessionToken) {
        return NextResponse.json({ error: "Missing session token" }, { status: 403 });
      }

      if (sessionToken) {
        try {
          const sessionData = jwt.verify(sessionToken, process.env.JWT_SECRET!) as any;

          if (sessionData.roomId !== roomId) {
            return NextResponse.json({ error: "Invalid session for this room" }, { status: 403 });
          }

          // If dashboard user, we keep their authenticated userId and email, but allow them to override name/role from prejoin
          finalName = sessionData.name || finalName;
          finalRole = sessionData.role || finalRole;
          finalIsMobile = sessionData.isMobile;
          
          if (!isDashboardUser) {
            finalEmail = sessionData.email;
            if (sessionData.userId) finalUserId = sessionData.userId;
          }
        } catch (err) {
          if (isDashboardUser) {
            console.warn("Expired or invalid prejoin sessionToken ignored for authenticated dashboard user");
          } else {
            console.error("JWT Verification failed", err);
            return NextResponse.json({ error: "Session expired or invalid" }, { status: 403 });
          }
        }
      }
    }

    // ── Access PIN enforcement (decision: enforced here in /api/join) ──────────
    // Fetch the room record to check accessPin and guestJoinAllowed.
    // We call the backend REST API instead of Prisma directly (Next.js is a separate process).
    let fetchedRoomLimits: any = {};
    let canonicalRoomId = roomId;
    try {
      const backendUrl = process.env.BACKEND_URL || "http://localhost:3000";
      // Use the internal rooms slug endpoint — requires a service-level auth header
      const serviceSecret = process.env.SERVICE_JWT_SECRET || process.env.JWT_SECRET!;
      const roomRes = await fetch(`${backendUrl}/api/rooms/${roomId}`, {
        headers: {
          // Use a service JWT signed with the shared SERVICE_JWT_SECRET so the backend accepts it
          Authorization: `Bearer ${jwt.sign(
            { userId: "system", email: "system@conn3ct.internal" },
            serviceSecret,
            { expiresIn: "30s" }
          )}`,
        },
      });

      if (roomRes.status === 404) {
        return NextResponse.json(
          { error: "Meeting room not found" },
          { status: 404 }
        );
      }

      if (roomRes.ok) {
        const room = await roomRes.json() as {
          slug?: string;
          ownerId?: string;
          accessPin?: string | null;
          guestJoinAllowed?: boolean;
          mode?: string;
          maxParticipants?: number;
          maxWebinarAudience?: number;
          maxActiveCameras?: number;
          aiFeaturesEnabled?: boolean;
          captionsEnabled?: boolean;
          donationsEnabled?: boolean;
          virtualBackgroundEnabled?: boolean;
          isWaitingRoomEnabled?: boolean;
          recordingSetting?: 'off' | 'free' | 'paid';
          logoutUrl?: string | null;
          brandingImage?: string | null;
          meetingMaxDuration?: number | null;
        };

        if (room.slug) {
          canonicalRoomId = room.slug;
        }

        if (room.ownerId && isDashboardUser && room.ownerId === finalUserId) {
          finalRole = "host";
        }

        fetchedRoomLimits = {
          mode: room.mode ?? 'meeting',
          maxParticipants: room.maxParticipants ?? 100,
          maxWebinarAudience: room.maxWebinarAudience ?? 1000,
          maxActiveCameras: room.maxActiveCameras ?? 15,
          aiFeaturesEnabled: room.aiFeaturesEnabled ?? true,
          captionsEnabled: room.captionsEnabled ?? true,
          donationsEnabled: room.donationsEnabled ?? true,
          virtualBackgroundEnabled: room.virtualBackgroundEnabled ?? true,
          isWaitingRoomEnabled: room.isWaitingRoomEnabled ?? true,
          recordingSetting: room.recordingSetting ?? 'off',
          logoutUrl: room.logoutUrl ?? null,
          brandingImage: room.brandingImage ?? null,
          meetingMaxDuration: room.meetingMaxDuration ?? null,
        };

        // 1. Enforce access PIN (timing-safe comparison)
        if (room.accessPin) {
          const pinBuffer = Buffer.from(pin || '');
          const storedBuffer = Buffer.from(room.accessPin || '');
          const pinMatch = pinBuffer.length === storedBuffer.length &&
            timingSafeEqual(pinBuffer, storedBuffer);
          if (!pinMatch) {
            return NextResponse.json({ error: 'Incorrect access PIN' }, { status: 403 });
          }
        }

        // 2. Enforce guest join allowed (hosts bypass this check)
        if (room.guestJoinAllowed === false && finalRole !== "host" && !isBot) {
          return NextResponse.json(
            { error: "Guest join is not allowed for this room" },
            { status: 403 }
          );
        }
      }
      // If room lookup fails (backend unreachable), we fall through gracefully —
      // the signaling server will still validate the room on WebSocket upgrade.
    } catch (e) {
      console.warn("Room lookup for PIN check failed — proceeding without PIN enforcement:", e);
    }

    // ── Redis capacity pre-flight check ────────────────────────────────────────
    try {
      const maxRejectionLoad = parseFloat(process.env.MAX_REJECTION_CPU_LOAD || "90");
      const mappedPod = await redis.get(`room:${canonicalRoomId}:pod`);

      // Prefer cluster-wide signaling pod load: only reject with 503 if EVERY active signaling pod is overloaded.
      const clusterMinCpu = await getClusterMinSignalingCpu();
      if (clusterMinCpu !== null) {
        if (clusterMinCpu > maxRejectionLoad) {
          return NextResponse.json({
            error: "This meeting is currently at maximum capacity (Server Overload). Please wait for someone to leave."
          }, { status: 503 });
        }
      } else if (mappedPod) {
        // Fallback for older signaling pods that only publish per-pod `pod:<id>:cpu`
        const cpuStr = await redis.get(`pod:${mappedPod}:cpu`);
        if (cpuStr) {
          const cpuUsage = parseFloat(cpuStr);
          if (cpuUsage > maxRejectionLoad) {
            return NextResponse.json({
              error: "This meeting is currently at maximum capacity (Server Overload). Please wait for someone to leave."
            }, { status: 503 });
          }
        }
      }
    } catch (e) {
      console.warn("Redis is unreachable. Skipping capacity check. (Normal in local dev)");
    }

    const sessionCorrelationId = resolveScid(
      request.headers.get("x-session-correlation-id"),
      body?.sessionCorrelationId
    );

    const payload: any = {
      userId: finalUserId,
      email: finalEmail,
      name: finalName,
      role: finalRole,
      roomId: canonicalRoomId,
      isBot: !!isBot,
      isMobile: finalIsMobile,
      sessionCorrelationId,
      ...fetchedRoomLimits
    };

    // Forward any metadata from the session token (e.g. from external API)
    if (!isBot && sessionToken) {
      try {
        const sessionData = jwt.verify(sessionToken, process.env.JWT_SECRET!) as any;
        if (sessionData.action) payload.action = sessionData.action;
        if (sessionData.ownerEmail) payload.ownerEmail = sessionData.ownerEmail;
        if (sessionData.roomName) payload.roomName = sessionData.roomName;
        if (sessionData.mode && !payload.mode) payload.mode = sessionData.mode;
        if (sessionData.isWaitingRoomEnabled !== undefined && payload.isWaitingRoomEnabled === undefined) payload.isWaitingRoomEnabled = sessionData.isWaitingRoomEnabled;
        if (sessionData.recordingSetting !== undefined && !payload.recordingSetting) payload.recordingSetting = sessionData.recordingSetting;
        if (sessionData.logoutUrl && !payload.logoutUrl) payload.logoutUrl = sessionData.logoutUrl;
        if (sessionData.brandingImage !== undefined && !payload.brandingImage) payload.brandingImage = sessionData.brandingImage;
        if (sessionData.meetingMaxDuration !== undefined && !payload.meetingMaxDuration) payload.meetingMaxDuration = sessionData.meetingMaxDuration;
      } catch (e) {
        // Already verified above — ignore
      }
    }


    const token = jwt.sign(payload, process.env.JWT_SECRET!, { expiresIn: "12h" });
    const refreshedSessionToken = jwt.sign(
      {
        userId: finalUserId,
        roomId: canonicalRoomId,
        name: finalName,
        email: finalEmail,
        role: finalRole,
        isMobile: !!finalIsMobile,
      },
      process.env.JWT_SECRET!,
      { expiresIn: "12h" }
    );
    const response = NextResponse.json({ token, refreshedSessionToken, sessionCorrelationId });
    response.headers.set("X-Session-Correlation-Id", sessionCorrelationId);
    return response;
  } catch (error) {
    console.error("Token generation error:", error);
    return NextResponse.json(
      { error: "Failed to generate connection token" },
      { status: 500 }
    );
  }
}
