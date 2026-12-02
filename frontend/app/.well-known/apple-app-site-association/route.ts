import { NextResponse } from "next/server";

/**
 * Apple App Site Association (iOS Universal Links verification) for:
 * - Production: https://meet.konn3ct.com/join/<roomSlug>
 * - Staging:    https://meet.konn3ct.net/join/<roomSlug>
 *
 * Bundle Identifier: com.konn3ct
 */
export async function GET() {
  const teamId = process.env.APPLE_TEAM_ID?.trim() || "Y7QBSMGG9Z";
  const appId = `${teamId}.com.konn3ct`;

  const payload = {
    applinks: {
      apps: [],
      details: [
        {
          appID: appId,
          paths: ["/join/*", "/meeting/*"],
        },
      ],
      components: [
        { "/": "/join/*", comment: "Matches meeting join links" },
        { "/": "/meeting/*", comment: "Matches direct meeting links" },
      ],
    },
  };

  return NextResponse.json(payload, {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
