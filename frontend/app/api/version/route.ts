import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function GET() {
  const commitSha = process.env.NEXT_PUBLIC_BUILD_SHA || process.env.BUILD_SHA || 'unknown';
  return NextResponse.json(
    {
      service: 'konn3ct-frontend',
      commitSha,
      timestamp: new Date().toISOString(),
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store, max-age=0',
      },
    }
  );
}
