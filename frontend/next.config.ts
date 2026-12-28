import fs from "fs";
import path from "path";
import type { NextConfig } from "next";

const SHA_RE = /^[0-9a-f]{7,40}$/i;

function resolveGitHeadSha(): string {
  const envSha = (
    process.env.NEXT_PUBLIC_COMMIT_SHA ||
    process.env.COMMIT_SHA ||
    process.env.GIT_SHA ||
    process.env.VERIFIED_SHA ||
    ""
  ).trim();
  if (SHA_RE.test(envSha)) return envSha.toLowerCase();

  let dir = __dirname;
  for (let i = 0; i < 4; i++) {
    const gitDir = path.join(dir, ".git");
    try {
      if (fs.existsSync(gitDir)) {
        const headPath = path.join(gitDir, "HEAD");
        if (fs.existsSync(headPath)) {
          const head = fs.readFileSync(headPath, "utf8").trim();
          if (head.startsWith("ref:")) {
            const refPath = path.join(gitDir, head.slice(4).trim());
            if (fs.existsSync(refPath)) {
              const sha = fs.readFileSync(refPath, "utf8").trim();
              if (SHA_RE.test(sha)) return sha.toLowerCase();
            }
          } else if (SHA_RE.test(head)) {
            return head.toLowerCase();
          }
        }
      }
    } catch {
      // ignore local git read failures in containerized builds
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return "";
}

const commitSha = resolveGitHeadSha();
const buildId = (
  process.env.NEXT_PUBLIC_BUILD_ID ||
  process.env.BUILD_ID ||
  (commitSha ? commitSha.slice(0, 7) : "")
).trim();

const nextConfig: NextConfig = {
  output: 'standalone',
  env: {
    NEXT_PUBLIC_COMMIT_SHA: commitSha,
    NEXT_PUBLIC_BUILD_ID: buildId,
  },
  turbopack: {
    root: __dirname,
  },
  async headers() {
    const buildHeaders: { key: string; value: string }[] = [];
    if (commitSha) buildHeaders.push({ key: "X-Commit-Sha", value: commitSha });
    if (buildId) buildHeaders.push({ key: "X-Build-Id", value: buildId });
    if (buildHeaders.length === 0) return [];
    return [
      {
        source: "/:path*",
        headers: buildHeaders,
      },
    ];
  },
  async rewrites() {
    return {
      beforeFiles: [],
      afterFiles: [],
      fallback: [
        {
          source: "/api/:path*",
          destination: `${process.env.BACKEND_URL || `https://${process.env.NEXT_PUBLIC_BACKEND_DOMAIN || 'meetingapi.konn3ct.com'}`}/api/:path*`, // Proxy to Backend
        },
      ],
    };
  },
};

export default nextConfig;
