import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';

const pushMock = vi.fn();
const mockRouter = { push: pushMock };
const mockSearchParams = new URLSearchParams();
const disconnectMock = vi.fn();
let mockMeetingContext: any;

vi.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => mockSearchParams,
}));

vi.mock('next/dynamic', () => ({
  default: () => () => null,
}));

vi.mock('@/lib/meeting-context', () => ({
  useMeeting: () => mockMeetingContext,
}));

vi.mock('@/hooks/useWakeLock', () => ({
  useWakeLock: () => {},
}));

vi.mock('@/hooks/useAudioHealthDiagnostics', () => ({
  useAudioHealthDiagnostics: () => ({
    diagnosis: { needsResumeAudio: false },
    resumeAudio: vi.fn(),
  }),
}));

vi.mock('@/hooks/useSessionDataUsage', () => ({
  useSessionDataUsage: () => ({ totalMB: 0 }),
}));

import { MeetingShell } from '@/components/meeting/MeetingShell';

describe('KV1-PLS-077 — Meeting Ended "Join Another Meeting" CTA', () => {
  beforeEach(() => {
    pushMock.mockReset();
    disconnectMock.mockReset();
    mockMeetingContext = {
      activePanel: null,
      setActivePanel: vi.fn(),
      isMobilePanelOpen: false,
      setIsMobilePanelOpen: vi.fn(),
      isMuted: true,
      isCameraOn: false,
      isScreenSharing: false,
      isRecording: false,
      recordingStatus: 'idle',
      meetingInfo: { title: 'Weekly Sync', roomId: 'weekly-sync' },
      participants: [],
      totalParticipantCount: 0,
      meetingDuration: 120,
      webrtcStatus: 'ended',
      showDonationModal: false,
      setShowDonationModal: vi.fn(),
      currentUser: { id: 'u1', name: 'Yekini Sodiq', role: 'attendee' },
      logoutUrl: '',
      micError: null,
      audioPlaybackError: false,
      resumeAudioPlayback: vi.fn(),
      retryConnection: vi.fn(),
      endMeetingForAll: vi.fn(),
      leaveMeeting: vi.fn(),
      webrtcClientRef: { current: { disconnect: disconnectMock } },
    };
  });

  it('displays Join Another Meeting and Return to Dashboard on the Meeting Ended screen and cleanly disconnects before navigating (AC-GWT-01 & AC-GWT-02)', () => {
    render(<MeetingShell />);

    expect(screen.getByText('Meeting Ended')).toBeTruthy();
    const input = screen.getByPlaceholderText('Enter meeting link or room code...');
    const joinBtn = screen.getByRole('button', { name: /Join Another Meeting/i });
    const dashBtn = screen.getByRole('button', { name: /Return to Dashboard/i });

    expect(joinBtn).toBeTruthy();
    expect(dashBtn).toBeTruthy();

    fireEvent.change(input, { target: { value: 'next-standup-room' } });
    fireEvent.click(joinBtn);

    expect(disconnectMock).toHaveBeenCalledTimes(1);
    expect(pushMock).toHaveBeenCalledWith('/join/next-standup-room');
    expect(disconnectMock.mock.invocationCallOrder[0]).toBeLessThan(
      pushMock.mock.invocationCallOrder[pushMock.mock.calls.length - 1]
    );
  });

  it('also renders Join Another Meeting on denied and kicked states', () => {
    for (const status of ['denied', 'kicked'] as const) {
      mockMeetingContext.webrtcStatus = status;
      const { unmount } = render(<MeetingShell />);
      expect(screen.getByRole('button', { name: /Join Another Meeting/i })).toBeTruthy();
      expect(screen.getByRole('button', { name: /Return to Dashboard/i })).toBeTruthy();
      unmount();
    }
  });

  it('shows a friendly validation error on empty or invalid room code without navigating (Negative test)', () => {
    render(<MeetingShell />);
    pushMock.mockClear();

    const joinBtn = screen.getByRole('button', { name: /Join Another Meeting/i });
    fireEvent.click(joinBtn);

    expect(screen.getByRole('alert').textContent).toMatch(/Please enter a meeting link or room code/i);
    expect(pushMock).not.toHaveBeenCalled();

    const input = screen.getByPlaceholderText('Enter meeting link or room code...');
    fireEvent.change(input, { target: { value: 'https://evil.example.com/phish' } });
    fireEvent.click(joinBtn);

    expect(screen.getByRole('alert').textContent).toMatch(/valid|platform/i);
    expect(pushMock).not.toHaveBeenCalled();
  });

  it('keeps Return to Dashboard functional on the Meeting Ended screen (Regression)', () => {
    render(<MeetingShell />);

    fireEvent.click(screen.getByRole('button', { name: /Return to Dashboard/i }));
    expect(pushMock).toHaveBeenCalledWith('/dashboard');
  });

  it('exposes Join Another Meeting across post-meeting page and mobile Lobby/Meeting ended screens', () => {
    const postMeetingSrc = fs.readFileSync(
      path.resolve(__dirname, '../app/post-meeting/[roomId]/page.tsx'),
      'utf8'
    );
    const lobbySrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/LobbyScreen.tsx'),
      'utf8'
    );
    const mobileMeetingSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );

    expect(postMeetingSrc).toContain('Join Another Meeting');
    expect(lobbySrc).toContain('testID="lobby-join-another-meeting"');
    expect(lobbySrc).toContain('style={styles.joinAnotherBtn}');
    expect(lobbySrc).toContain('name: homeRoute as any');
    expect(lobbySrc).not.toContain("name: 'GuestJoin' as any");
    expect(mobileMeetingSrc).toContain('const targetRoute = isGuest ? "GuestJoin" : "MainTabs"');
    expect(mobileMeetingSrc).toContain('text: "Join Another Meeting"');
  });
});
