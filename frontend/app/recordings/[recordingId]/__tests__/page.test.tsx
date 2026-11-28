import React, { Suspense } from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import RecordingViewerPage, { parseTranscriptEntries } from '../page';
import { buildRecordingMetadata } from '../layout';
import { getAppBranding } from '@/lib/branding';

const pushMock = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
}));

const getDetailsMock = vi.fn();
const getMeMock = vi.fn();

vi.mock('@/lib/api-client', () => ({
  apiClient: {
    recordings: {
      getDetails: (...args: any[]) => getDetailsMock(...args),
    },
    auth: {
      getMe: (...args: any[]) => getMeMock(...args),
    },
  },
}));

describe('RecordingViewerPage (/recordings/[recordingId])', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getMeMock.mockRejectedValue(new Error('Not logged in'));
  });

  it('renders video player, playback speed controls, insights, action items, chat/transcript drawer, and refreshes expired links on error', async () => {
    getDetailsMock.mockResolvedValueOnce({
      recording: {
        id: 'rec-123',
        title: 'Product Weekly Sync',
        status: 'completed',
        url: 'https://cdn.example.com/signed-v1.mp4',
        duration: 185,
        createdAt: '2026-11-26T10:00:00.000Z',
        room: { name: 'Product Room', slug: 'product-room' },
        owner: { name: 'Samuel', email: 'samuel@example.com' },
      },
      summary: {
        summary: 'Discussed Q4 launch readiness.',
        highlights: ['Recording playback page approved'],
        minutes: 'Team agreed on Friday rollout.',
        actionItems: JSON.stringify([{ assignee: 'Ada', task: 'Ship release notes' }]),
      },
      chatMessages: [
        { id: 'c1', senderName: 'Ada', content: 'Hello everyone!', createdAt: '2026-11-26T10:05:00.000Z' },
      ],
      transcriptions: [
        { id: 't1', speakerName: 'Samuel', content: 'Welcome to the sync.', createdAt: '2026-11-26T10:01:00.000Z' },
      ],
    });

    const paramsPromise = Promise.resolve({ recordingId: 'rec-123' });
    await act(async () => {
      render(
        <Suspense fallback={<div>loading</div>}>
          <RecordingViewerPage params={paramsPromise} />
        </Suspense>
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('recording-video-player')).toBeInTheDocument();
    });

    expect(screen.getByRole('heading', { name: 'Product Weekly Sync' })).toBeInTheDocument();
    expect(screen.getByText('3m 5s')).toBeInTheDocument();
    expect(screen.getByText('Discussed Q4 launch readiness.')).toBeInTheDocument();
    expect(screen.getByText('Recording playback page approved')).toBeInTheDocument();
    expect(screen.getByText('Ship release notes')).toBeInTheDocument();

    // Playback speed control updates video element playbackRate
    const videoEl = screen.getByTestId('recording-video-player') as HTMLVideoElement;
    fireEvent.click(screen.getByRole('button', { name: '1.5x' }));
    expect(videoEl.playbackRate).toBe(1.5);

    // Open Chat & switch to Transcript tab
    fireEvent.click(screen.getByRole('button', { name: /View Meeting Chat \(1\)/i }));
    expect(screen.getByText('Hello everyone!')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Transcript \(1\)$/ }));
    expect(screen.getByText('Welcome to the sync.')).toBeInTheDocument();

    // Simulate expired signed URL error -> Refresh Video Link re-fetches details
    getDetailsMock.mockResolvedValueOnce({
      recording: {
        id: 'rec-123',
        title: 'Product Weekly Sync',
        status: 'completed',
        url: 'https://cdn.example.com/signed-v2.mp4',
        duration: 185,
        createdAt: '2026-11-26T10:00:00.000Z',
        room: { name: 'Product Room', slug: 'product-room' },
        owner: { name: 'Samuel', email: 'samuel@example.com' },
      },
      summary: null,
      chatMessages: [],
      transcriptions: [],
    });

    fireEvent.error(videoEl);
    expect(screen.getByText('Unable to Play Video')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Refresh Video Link/i }));

    await waitFor(() => {
      expect(screen.getByTestId('recording-video-player')).toHaveAttribute('src', 'https://cdn.example.com/signed-v2.mp4');
    });

    // Sign In button navigates to /login with redirect back to recording
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
    expect(pushMock).toHaveBeenCalledWith('/login?redirect=%2Frecordings%2Frec-123');
  });

  it('shows Recording Not Found when recording does not exist', async () => {
    getDetailsMock.mockRejectedValueOnce(new Error('Recording not found'));
    const paramsPromise = Promise.resolve({ recordingId: 'missing-id' });
    await act(async () => {
      render(
        <Suspense fallback={<div>loading</div>}>
          <RecordingViewerPage params={paramsPromise} />
        </Suspense>
      );
    });

    await waitFor(() => {
      expect(screen.getByText('Recording Not Found')).toBeInTheDocument();
    });
  });

  it('uses konn3ct_logo.png when app name is konn3ct and conference_logo.png otherwise', async () => {
    expect(getAppBranding('konn3ct').logoPath).toBe('/konn3ct_logo.png');
    expect(getAppBranding('Konn3ct').logoPath).toBe('/konn3ct_logo.png');
    expect(getAppBranding('Gov Conference').logoPath).toBe('/conference_logo.png');

    const prevAppName = process.env.NEXT_PUBLIC_APP_NAME;
    process.env.NEXT_PUBLIC_APP_NAME = 'Gov Conference';
    try {
      getDetailsMock.mockResolvedValueOnce({
        recording: {
          id: 'rec-gov-1',
          title: 'Cabinet Briefing',
          status: 'completed',
          url: 'https://cdn.example.com/gov.mp4',
          duration: 60,
          createdAt: '2026-11-27T10:00:00.000Z',
        },
        summary: null,
        chatMessages: [],
        transcriptions: [],
      });

      const paramsPromise = Promise.resolve({ recordingId: 'rec-gov-1' });
      await act(async () => {
        render(
          <Suspense fallback={<div>loading</div>}>
            <RecordingViewerPage params={paramsPromise} />
          </Suspense>
        );
      });

      await waitFor(() => {
        expect(screen.getByTestId('recording-brand-logo')).toHaveAttribute('src', '/conference_logo.png');
      });
    } finally {
      if (prevAppName === undefined) delete process.env.NEXT_PUBLIC_APP_NAME;
      else process.env.NEXT_PUBLIC_APP_NAME = prevAppName;
    }
  });

  it('generates flexible brand-aware SEO metadata (OpenGraph, Twitter, canonical, robots)', () => {
    const konn3ctMeta = buildRecordingMetadata(
      'rec-1',
      {
        title: 'Family Celebration - Recording',
        roomName: 'Family Celebration',
        owner: 'Odejinmi Samuel',
        isPaid: false,
      },
      'https://meet.konn3ct.net',
      'konn3ct'
    );

    expect(konn3ctMeta.title).toBe('Family Celebration - Recording | konn3ct');
    expect(konn3ctMeta.description).toContain('Family Celebration - Recording');
    expect(konn3ctMeta.alternates?.canonical).toBe('https://meet.konn3ct.net/recordings/rec-1');
    expect((konn3ctMeta.openGraph as any)?.images?.[0]?.url).toBe('https://meet.konn3ct.net/konn3ct_logo.png');
    expect((konn3ctMeta.robots as any)?.index).toBe(true);

    const govPaidMeta = buildRecordingMetadata(
      'rec-2',
      {
        title: 'Executive Briefing',
        roomName: 'Cabinet Room',
        owner: 'Admin',
        isPaid: true,
      },
      'https://conference.gov.ng',
      'Gov Conference'
    );

    expect(govPaidMeta.title).toBe('Executive Briefing | Gov Conference');
    expect((govPaidMeta.openGraph as any)?.images?.[0]?.url).toBe('https://conference.gov.ng/conference_logo.png');
    expect((govPaidMeta.robots as any)?.index).toBe(false);
  });

  it('parses inline timestamped transcript blobs into merged speaker turns, renders Markdown summary headings cleanly, and resolves duration from video metadata', async () => {
    const turns = parseTranscriptEntries([
      {
        id: 'blob-1',
        content:
          '[7:40:25 AM] Joshua: First line. [7:40:31 AM] Odejinmi Samuel: I think [7:40:34 AM] Odejinmi Samuel: we should ship it.',
      },
    ]);
    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatchObject({ speaker: 'Joshua', timestamp: '7:40:25 AM', text: 'First line.' });
    expect(turns[1]).toMatchObject({
      speaker: 'Odejinmi Samuel',
      timestamp: '7:40:31 AM',
      text: 'I think we should ship it.',
    });

    getDetailsMock.mockResolvedValueOnce({
      recording: {
        id: 'rec-md-1',
        title: 'Standup Meeting - Recording',
        status: 'completed',
        url: 'https://cdn.example.com/standup.mp4',
        duration: 0,
        createdAt: '2026-11-26T10:00:00.000Z',
        room: { name: 'Standup Meeting', slug: 'standup' },
        owner: { name: 'Odejinmi Samuel', email: 'sam@example.com' },
      },
      summary: {
        summary: '### Key Discussion Points\n- UI issues were identified.\n- **Unique IDs** were approved.',
        highlights: [],
        minutes: '### Decisions Made\n- Remove hash number.',
        actionItems: null,
      },
      chatMessages: [],
      transcriptions: [],
    });

    const paramsPromise = Promise.resolve({ recordingId: 'rec-md-1' });
    await act(async () => {
      render(
        <Suspense fallback={<div>loading</div>}>
          <RecordingViewerPage params={paramsPromise} />
        </Suspense>
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('recording-video-player')).toBeInTheDocument();
    });

    // No "Unknown Duration" badge when duration is 0
    expect(screen.queryByText('Unknown Duration')).not.toBeInTheDocument();

    // Simulate video metadata loaded with 245 seconds -> displays "4m 5s"
    const videoEl = screen.getByTestId('recording-video-player') as HTMLVideoElement;
    Object.defineProperty(videoEl, 'duration', { value: 245, configurable: true });
    fireEvent.loadedMetadata(videoEl);
    expect(screen.getByText('4m 5s')).toBeInTheDocument();

    // Markdown headings rendered without raw "###"
    expect(screen.getByRole('heading', { name: 'Key Discussion Points' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Decisions Made' })).toBeInTheDocument();
    expect(screen.queryByText(/### Key Discussion Points/)).not.toBeInTheDocument();
  });

  it('downloads recording directly via attachment downloadUrl without opening a new tab', async () => {
    const windowOpenSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    try {
      getDetailsMock.mockResolvedValueOnce({
        recording: {
          id: 'rec-dl-1',
          title: 'Standup Meeting',
          status: 'completed',
          url: 'https://cdn.example.com/inline.mp4',
          downloadUrl: 'https://cdn.example.com/inline.mp4?response-content-disposition=attachment',
          duration: 120,
          createdAt: '2026-11-27T10:00:00.000Z',
        },
        downloadUrl: 'https://cdn.example.com/inline.mp4?response-content-disposition=attachment',
        summary: null,
        chatMessages: [],
        transcriptions: [],
      });

      const paramsPromise = Promise.resolve({ recordingId: 'rec-dl-1' });
      await act(async () => {
        render(
          <Suspense fallback={<div>loading</div>}>
            <RecordingViewerPage params={paramsPromise} />
          </Suspense>
        );
      });

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /Download Recording/i })).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: /Download Recording/i }));

      expect(windowOpenSpy).not.toHaveBeenCalled();
      expect(clickSpy).toHaveBeenCalledTimes(1);
    } finally {
      windowOpenSpy.mockRestore();
      clickSpy.mockRestore();
    }
  });
});
