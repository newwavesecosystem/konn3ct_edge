export interface ParsedMeetingDestination {
  ok: true;
  path: string;
}

export interface ParsedMeetingError {
  ok: false;
  error: string;
}

export type ParseMeetingResult = ParsedMeetingDestination | ParsedMeetingError;

const SLUG_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

/**
 * Safely parses a pasted meeting link, relative path, or plain room code/slug
 * into an internal Next.js route (`/join/<slug>` or `/meeting/<slug>`).
 * Prevents open redirects by rejecting unrelated external URLs.
 */
export function parseMeetingDestination(
  rawInput: string,
  allowedHosts: string[] = []
): ParseMeetingResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: 'Please enter a meeting link or room code.' };
  }

  // 1. Plain room code / slug (e.g. "standup-meeting")
  if (SLUG_PATTERN.test(trimmed)) {
    return { ok: true, path: `/join/${encodeURIComponent(trimmed)}` };
  }

  // 2. Relative path (e.g. "/join/standup-meeting" or "/meeting/standup-meeting?token=...")
  if (trimmed.startsWith('/')) {
    try {
      const parsed = new URL(trimmed, 'https://local.konn3ct');
      const match = parsed.pathname.match(/^\/(join|meeting)\/([^/]+)\/?$/);
      if (match && SLUG_PATTERN.test(decodeURIComponent(match[2]))) {
        return { ok: true, path: `/${match[1]}/${match[2]}${parsed.search}` };
      }
      return { ok: false, error: 'Please enter a valid meeting link or room code.' };
    } catch {
      return { ok: false, error: 'Please enter a valid meeting link or room code.' };
    }
  }

  // 3. Full URL (with or without protocol, e.g. "https://meet.konn3ct.com/join/abc")
  const candidateUrl = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidateUrl);
    const hostname = parsed.hostname.toLowerCase();

    const normalizedAllowed = allowedHosts
      .map((h) => h.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0])
      .filter(Boolean);

    const isAllowedHost =
      normalizedAllowed.length === 0 ||
      normalizedAllowed.includes(hostname) ||
      hostname === 'localhost' ||
      hostname === '127.0.0.1';

    if (!isAllowedHost) {
      return { ok: false, error: 'Please enter a meeting link from this platform or a room code.' };
    }

    const match = parsed.pathname.match(/^\/(join|meeting)\/([^/]+)\/?$/);
    if (match && SLUG_PATTERN.test(decodeURIComponent(match[2]))) {
      return { ok: true, path: `/${match[1]}/${match[2]}${parsed.search}` };
    }

    return { ok: false, error: 'Meeting link must point to a valid /join/ or /meeting/ room.' };
  } catch {
    return { ok: false, error: 'Please enter a valid meeting link or room code.' };
  }
}
