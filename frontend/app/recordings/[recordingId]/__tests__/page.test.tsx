import React, { Suspense } from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import RecordingViewerPage from '../page';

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
});
