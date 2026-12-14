import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { parseMeetingDestination } from '../lib/parse-meeting-destination';

describe('parseMeetingDestination', () => {
  const allowedHosts = ['meet.konn3ct.com', 'meet.konn3ct.net'];

  it('routes a plain room code/slug to /join/<slug>', () => {
    expect(parseMeetingDestination('standup-meeting', allowedHosts)).toEqual({
      ok: true,
      path: '/join/standup-meeting',
    });
    expect(parseMeetingDestination('  quick_room-42  ', allowedHosts)).toEqual({
      ok: true,
      path: '/join/quick_room-42',
    });
  });

  it('parses full same-platform URLs and preserves query params', () => {
    expect(
      parseMeetingDestination('https://meet.konn3ct.com/join/team-sync?pin=1234', allowedHosts)
    ).toEqual({
      ok: true,
      path: '/join/team-sync?pin=1234',
    });

    expect(
      parseMeetingDestination('https://meet.konn3ct.net/meeting/exec-call?token=abc', allowedHosts)
    ).toEqual({
      ok: true,
      path: '/meeting/exec-call?token=abc',
    });
  });

  it('parses relative /join and /meeting paths', () => {
    expect(parseMeetingDestination('/join/alpha-room', allowedHosts)).toEqual({
      ok: true,
      path: '/join/alpha-room',
    });
  });

  it('rejects empty inputs, invalid paths, and external URLs', () => {
    expect(parseMeetingDestination('   ', allowedHosts).ok).toBe(false);
    expect(parseMeetingDestination('https://evil.example.com/join/standup', allowedHosts).ok).toBe(false);
    expect(parseMeetingDestination('https://meet.konn3ct.com/dashboard', allowedHosts).ok).toBe(false);
  });

  it('gates Measured Media Data Used on post-meeting page behind NEXT_PUBLIC_QA_DIAGNOSTICS === "true"', () => {
    const postMeetingSrc = fs.readFileSync(
      path.resolve(__dirname, '../app/post-meeting/[roomId]/page.tsx'),
      'utf8'
    );
    expect(postMeetingSrc).toContain('process.env.NEXT_PUBLIC_QA_DIAGNOSTICS === "true"');
    expect(postMeetingSrc).toContain('{showQaDiagnostics && mediaUsage && mediaUsage.totalBytes > 0 && (');
  });
});
