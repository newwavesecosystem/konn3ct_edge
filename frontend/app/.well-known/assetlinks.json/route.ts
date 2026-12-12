import { NextResponse } from "next/server";

/**
 * Digital Asset Links (Android App Links verification) for:
 * - Production: https://meet.konn3ct.com/join/<roomSlug>
 * - Staging:    https://meet.konn3ct.net/join/<roomSlug>
 *
 * Package: com.konn3ct
 * Includes both the release signing certificate (konn3ctkey.jks) and debug keystore fingerprint,
 * plus optional PLAY_APP_SIGNING_SHA256 env override if Google Play App Signing rotates the key.
 */
export async function GET() {
  const fingerprints = [
    // Playstore Key
    "41:B6:55:09:FA:C1:33:D5:D0:B2:12:55:95:47:1C:6E:92:30:AB:61:9B:03:8F:D4:93:C8:82:F1:EB:42:B0:69",
    // Release keystore (konn3ctkey.jks)
    "A9:7A:08:13:87:74:AC:2B:A8:39:14:23:45:B7:36:EA:8C:D8:A4:FA:D6:13:07:24:2E:24:03:1B:7D:D8:58:0A",
    // Debug keystore (debug.keystore) for local development testing
    "FA:C6:17:45:DC:09:03:78:6F:B9:ED:E6:2A:96:2B:39:9F:73:48:F0:BB:6F:89:9B:83:32:66:75:91:03:3B:9C",
  ];

  const extraPlaySha = process.env.PLAY_APP_SIGNING_SHA256?.trim();
  if (extraPlaySha && !fingerprints.includes(extraPlaySha)) {
    fingerprints.unshift(extraPlaySha);
  }

  const payload = [
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: "com.konn3ct",
        sha256_cert_fingerprints: fingerprints,
      },
    },
  ];

  return NextResponse.json(payload, {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
