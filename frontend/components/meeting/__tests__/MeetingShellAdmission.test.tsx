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

  it('displays top-bar timer beside Connected, renders mobile brandingImage, fires 30m/15m/5m/1m warnings, and forces meeting end at meetingMaxDuration', () => {
    const endMeetingForAll = vi.fn();
    const leaveMeeting = vi.fn();

    // 60-minute max duration (3600 seconds)
    mockUseMeeting.mockReturnValue({
      ...baseMeetingState,
      webrtcStatus: 'connected',
      currentUser: { id: 'p1', userId: 'u1', name: 'Host Alice', role: 'host' },
      meetingInfo: {
        ...baseMeetingState.meetingInfo,
        brandingImage: 'https://cdn.konn3ct.com/partner-logo.png',
        meetingMaxDuration: 60,
      },
      meetingDuration: 1800, // 30 minutes elapsed -> 30 minutes remaining
      endMeetingForAll,
      leaveMeeting,
    });

    const { rerender } = render(<MeetingShell />);

    // Timer is in top bar
    expect(screen.getByTestId('top-bar-meeting-timer')).toHaveTextContent('30:00');
    // Mobile branding container rendered in top bar
    const mobileBranding = screen.getByTestId('meeting-branding-mobile');
    expect(mobileBranding.querySelector('img')).toHaveAttribute('src', 'https://cdn.konn3ct.com/partner-logo.png');

    // 1. 30-minute warning banner shown
    expect(screen.getByTestId('max-duration-warning-banner')).toHaveTextContent(/30 minutes remaining/i);

    // 2. 15-minute warning at 45m elapsed (2700s)
    mockUseMeeting.mockReturnValue({
      ...baseMeetingState,
      webrtcStatus: 'connected',
      currentUser: { id: 'p1', userId: 'u1', name: 'Host Alice', role: 'host' },
      meetingInfo: {
        ...baseMeetingState.meetingInfo,
        brandingImage: 'https://cdn.konn3ct.com/partner-logo.png',
        meetingMaxDuration: 60,
      },
      meetingDuration: 2700,
      endMeetingForAll,
      leaveMeeting,
    });
    rerender(<MeetingShell />);
    expect(screen.getByTestId('max-duration-warning-banner')).toHaveTextContent(/15 minutes remaining/i);

    // 3. 5-minute warning at 55m elapsed (3300s)
    mockUseMeeting.mockReturnValue({
      ...baseMeetingState,
      webrtcStatus: 'connected',
      currentUser: { id: 'p1', userId: 'u1', name: 'Host Alice', role: 'host' },
      meetingInfo: {
        ...baseMeetingState.meetingInfo,
        brandingImage: 'https://cdn.konn3ct.com/partner-logo.png',
        meetingMaxDuration: 60,
      },
      meetingDuration: 3300,
      endMeetingForAll,
      leaveMeeting,
    });
    rerender(<MeetingShell />);
    expect(screen.getByTestId('max-duration-warning-banner')).toHaveTextContent(/5 minutes remaining/i);

    // 4. 1-minute warning at 59m elapsed (3540s)
    mockUseMeeting.mockReturnValue({
      ...baseMeetingState,
      webrtcStatus: 'connected',
      currentUser: { id: 'p1', userId: 'u1', name: 'Host Alice', role: 'host' },
      meetingInfo: {
        ...baseMeetingState.meetingInfo,
        brandingImage: 'https://cdn.konn3ct.com/partner-logo.png',
        meetingMaxDuration: 60,
      },
      meetingDuration: 3540,
      endMeetingForAll,
      leaveMeeting,
    });
    rerender(<MeetingShell />);
    expect(screen.getByTestId('max-duration-warning-banner')).toHaveTextContent(/1 minute remaining/i);

    // 5. Forced meeting end at 60m elapsed (3600s)
    mockUseMeeting.mockReturnValue({
      ...baseMeetingState,
      webrtcStatus: 'connected',
      currentUser: { id: 'p1', userId: 'u1', name: 'Host Alice', role: 'host' },
      meetingInfo: {
        ...baseMeetingState.meetingInfo,
        brandingImage: 'https://cdn.konn3ct.com/partner-logo.png',
        meetingMaxDuration: 60,
      },
      meetingDuration: 3600,
      endMeetingForAll,
      leaveMeeting,
    });
    rerender(<MeetingShell />);
    expect(endMeetingForAll).toHaveBeenCalledOnce();
  });

  it('dynamically renders conference_logo.png when NEXT_PUBLIC_APP_NAME is not konn3ct', () => {
    const prevAppName = process.env.NEXT_PUBLIC_APP_NAME;
    process.env.NEXT_PUBLIC_APP_NAME = '1Gov Conference';

    try {
      mockUseMeeting.mockReturnValue({
        ...baseMeetingState,
        webrtcStatus: 'connecting',
      });

      const { rerender } = render(<MeetingShell />);

      const connectingLogo = screen.getByRole('img', { name: '1Gov Conference' });
      expect(connectingLogo).toHaveAttribute('src', '/conference_logo.png');

      mockUseMeeting.mockReturnValue({
        ...baseMeetingState,
        webrtcStatus: 'connected',
      });
      rerender(<MeetingShell />);

      const topBarLogo = screen.getByRole('img', { name: '1Gov Conference' });
      expect(topBarLogo).toHaveAttribute('src', '/conference_logo.png');
    } finally {
      if (prevAppName === undefined) delete process.env.NEXT_PUBLIC_APP_NAME;
      else process.env.NEXT_PUBLIC_APP_NAME = prevAppName;
    }
  });

  it('never claims green Connected while remote video is recovering or degradationStage is disconnected (HOTFIX-002 Item #4)', () => {
    mockUseMeeting.mockReturnValue({
      ...baseMeetingState,
      webrtcStatus: 'connected',
      degradationStage: 'normal',
      hasUnconfirmedRemoteVideo: true,
    });
    const { rerender } = render(<MeetingShell />);

    const badge = screen.getByTestId('webrtc-connection-badge');
    expect(badge).toHaveTextContent('Recovering video...');
    expect(badge).not.toHaveTextContent('Connected');

    // Degraded disconnected -> shows Reconnecting..., never Connected
    mockUseMeeting.mockReturnValue({
      ...baseMeetingState,
      webrtcStatus: 'connected',
      degradationStage: 'disconnected',
      hasUnconfirmedRemoteVideo: false,
    });
    rerender(<MeetingShell />);
    expect(screen.getByTestId('webrtc-connection-badge')).toHaveTextContent('Reconnecting...');

    // Once video confirms painting and stage is normal -> green Connected
    mockUseMeeting.mockReturnValue({
      ...baseMeetingState,
      webrtcStatus: 'connected',
      degradationStage: 'normal',
      hasUnconfirmedRemoteVideo: false,
    });
    rerender(<MeetingShell />);
    expect(screen.getByTestId('webrtc-connection-badge')).toHaveTextContent('Connected');
  });
});
