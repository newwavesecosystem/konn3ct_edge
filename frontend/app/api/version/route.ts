import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function GET() {
  const commitSha =
    process.env.NEXT_PUBLIC_BUILD_SHA ||
    process.env.NEXT_PUBLIC_COMMIT_SHA ||
    process.env.BUILD_SHA ||
    process.env.COMMIT_SHA ||
    'unknown';
  const buildId =
    process.env.NEXT_PUBLIC_BUILD_ID ||
    process.env.BUILD_ID ||
    (commitSha !== 'unknown' ? commitSha.slice(0, 7) : undefined);
  const headers: Record<string, string> = {
    'Cache-Control': 'no-store, max-age=0',
  };
  if (commitSha && commitSha !== 'unknown') {
    headers['X-Commit-Sha'] = commitSha;
  }
  if (buildId) {
    headers['X-Build-Id'] = buildId;
  }
  return NextResponse.json(
    {
      service: 'konn3ct-frontend',
      commitSha,
      commit_sha: commitSha,
      ...(buildId ? { buildId, build_id: buildId } : {}),
      timestamp: new Date().toISOString(),
    },
    {
      status: 200,
      headers,
    }
  );
}
