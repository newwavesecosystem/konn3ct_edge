import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MeetingShell } from '../MeetingShell';
import * as meetingContext from '@/lib/meeting-context';

vi.mock('@/lib/meeting-context', () => ({
  useMeeting: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(''),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock('@/hooks/useWakeLock', () => ({
  useWakeLock: vi.fn(),
}));

vi.mock('../StageView', () => ({
  StageView: () => <div data-testid="stage-view">StageView</div>,
}));

vi.mock('../MeetingControls', () => ({
  MeetingControls: () => <div data-testid="meeting-controls">MeetingControls</div>,
}));

vi.mock('../CaptionsOverlay', () => ({
  CaptionsOverlay: () => null,
}));

vi.mock('../ReactionsLayer', () => ({
  ReactionsLayer: () => null,
}));

vi.mock('../LeaveDialog', () => ({
  LeaveDialog: () => null,
}));

vi.mock('../RecordingConsentModal', () => ({
  RecordingConsentModal: () => null,
}));

vi.mock('../MicIssueDialog', () => ({
  MicIssueDialog: () => null,
}));

vi.mock('../CamIssueDialog', () => ({
  CamIssueDialog: () => null,
}));

vi.mock('../QADiagnosticsOverlay', () => ({
  QADiagnosticsOverlay: () => null,
}));

vi.mock('../NetworkDebugOverlay', () => ({
  NetworkDebugOverlay: () => null,
}));

const mockUseMeeting = meetingContext.useMeeting as any;

const baseMeetingState = {
  activePanel: null,
  setActivePanel: vi.fn(),
  isMobilePanelOpen: false,
  setIsMobilePanelOpen: vi.fn(),
  isMuted: true,
  isCameraOn: false,
  isScreenSharing: false,
  isRecording: false,
  recordingStatus: 'idle',
  meetingInfo: { roomName: 'Test Room', roomSlug: 'test-room', roomType: 'meeting' },
  participants: [{ id: 'p1', userId: 'u1', name: 'Alice', role: 'attendee' }],
  meetingDuration: 0,
  showDonationModal: false,
  setShowDonationModal: vi.fn(),
  currentUser: { id: 'p1', userId: 'u1', name: 'Alice', role: 'attendee' },
  logoutUrl: null,
  micError: null,
  audioPlaybackError: false,
  resumeAudioPlayback: vi.fn(),
  retryConnection: vi.fn(),
};

describe('MeetingShell Pre-Admission & Waiting Room Flow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows Connecting to meeting screen before admission and transitions to Waiting or StageView appropriately', () => {
    mockUseMeeting.mockReturnValue({
      ...baseMeetingState,
      webrtcStatus: 'connecting',
    });

    const { rerender } = render(<MeetingShell />);

    // 1. Before session_status arrives, user sees Connecting card with real logo, NOT StageView
    expect(screen.getByText('Connecting to meeting...')).toBeInTheDocument();
    const connectingLogo = screen.getByRole('img', { name: /konn3ct/i });
    expect(connectingLogo).toHaveAttribute('src', '/konn3ct-icon.png');
    expect(connectingLogo).toHaveClass('w-16', 'h-16');
    expect(screen.queryByTestId('stage-view')).not.toBeInTheDocument();

    // 2. Room requires host admission -> transitions to waiting text
    mockUseMeeting.mockReturnValue({
      ...baseMeetingState,
      webrtcStatus: 'waiting',
    });
    rerender(<MeetingShell />);

    expect(screen.getByText('Waiting for the host to let you in')).toBeInTheDocument();
    expect(screen.queryByTestId('stage-view')).not.toBeInTheDocument();

    // 3. Even if status briefly hits reconnecting/connecting before admission, never show StageView
    mockUseMeeting.mockReturnValue({
      ...baseMeetingState,
      webrtcStatus: 'reconnecting',
    });
    rerender(<MeetingShell />);
    expect(screen.queryByTestId('stage-view')).not.toBeInTheDocument();

    // 4. Host admits participant -> StageView is rendered with top-bar logo at w-7 h-7
    mockUseMeeting.mockReturnValue({
      ...baseMeetingState,
      webrtcStatus: 'connected',
    });
    rerender(<MeetingShell />);
    expect(screen.getByTestId('stage-view')).toBeInTheDocument();
    const topBarLogo = screen.getByRole('img', { name: /konn3ct/i });
    expect(topBarLogo).toHaveAttribute('src', '/konn3ct-icon.png');
    expect(topBarLogo).toHaveClass('w-7', 'h-7');

    // 5. After admission, if signaling reconnects, StageView remains visible
    mockUseMeeting.mockReturnValue({
      ...baseMeetingState,
      webrtcStatus: 'reconnecting',
    });
    rerender(<MeetingShell />);
    expect(screen.getByTestId('stage-view')).toBeInTheDocument();
  });
});
