import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { StageView, sortStageParticipants } from '../StageView';

vi.mock('@/lib/utils', () => ({ cn: (...args: any[]) => args.join(' ') }));
vi.mock('lucide-react', () => ({
  AlertTriangle: () => <div data-testid="alert-icon" />,
  RefreshCw: () => <div data-testid="refresh-icon" />,
  RotateCw: () => <div data-testid="rotate-icon" />,
  Maximize2: () => <div data-testid="maximize-icon" />,
  Minimize2: () => <div data-testid="minimize-icon" />,
  MonitorUp: () => <div data-testid="monitor-up-icon" />,
  MonitorOff: () => <div data-testid="monitor-off-icon" />,
  MousePointerClick: () => <div data-testid="mouse-icon" />,
  ChevronLeft: () => <div data-testid="chevron-left" />,
  ChevronRight: () => <div data-testid="chevron-right" />,
  Users: () => <div data-testid="users-icon" />,
  ZoomIn: () => <div data-testid="zoom-in-icon" />,
  ZoomOut: () => <div data-testid="zoom-out-icon" />,
  ArrowLeftRight: () => <div data-testid="swap-icon" />,
  Pin: () => <div data-testid="pin-icon" />,
  PinOff: () => <div data-testid="pinoff-icon" />,
}));

const mockUseVideoHealth = vi.fn().mockReturnValue({ health: 'good', remountKey: 0 });
vi.mock('@/hooks/useVideoHealth', () => ({ useVideoHealth: () => mockUseVideoHealth() }));

const mocks = vi.hoisted(() => ({
  meetingState: {} as any
}));

vi.mock('@/lib/meeting-context', () => ({ useMeeting: () => mocks.meetingState }));

// Mock children components to avoid rendering deep tree
vi.mock('../ParticipantTile', () => ({
  ParticipantTile: ({ participant, compact }: any) => (
    <div data-testid={`participant-tile-${participant.id}`} data-compact={String(Boolean(compact))}>
      {participant.name}
    </div>
  )
}));
vi.mock('../GridLayout', () => ({
  GridLayout: () => <div data-testid="grid-layout" />
}));
vi.mock('../SpeakerLayout', () => ({
  SpeakerLayout: () => <div data-testid="speaker-layout" />
}));
vi.mock('../SpotlightLayout', () => ({
  SpotlightLayout: () => <div data-testid="spotlight-layout" />
}));

// Mock ResizeObserver for jsdom
global.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
} as any;

// Mock MediaStream for jsdom
global.MediaStream = class MediaStream {
  tracks: any[] = [];
  constructor(tracks: any[] = []) {
    this.tracks = tracks;
  }
  getVideoTracks() {
    return this.tracks;
  }
  getTracks() {
    return this.tracks;
  }
  addTrack(track: any) {
    this.tracks.push(track);
  }
  removeTrack(track: any) {
    this.tracks = this.tracks.filter(t => t !== track);
  }
} as any;

// Mock HTMLMediaElement.prototype.play
window.HTMLMediaElement.prototype.play = () => Promise.resolve();

describe('StageView - Mobile Rotation & Multi Screen Share', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders a single screen share with mobile rotate button and zoom controls', () => {
    mocks.meetingState = {
      participants: [
        { id: '1', name: 'Alice', isScreenSharing: true, screenTrack: {} as any },
        { id: '2', name: 'Bob', isScreenSharing: false }
      ],
      layoutMode: 'grid',
      isScreenSharing: false,
      toggleScreenShare: vi.fn(),
      currentUser: { id: '3', role: 'attendee' },
    };

    render(<StageView />);
    
    expect(screen.getByTitle('Rotate screenshare (0°)')).toBeInTheDocument();
    expect(screen.getByTitle('Zoom In')).toBeInTheDocument();
    expect(screen.getByTitle('Zoom Out')).toBeInTheDocument();
    expect(screen.getByText('100%')).toBeInTheDocument();
  });

  it('cycles rotation through 90, 180, 270, 0 when clicking mobile rotate button', () => {
    mocks.meetingState = {
      participants: [
        { id: '1', name: 'Alice', isScreenSharing: true, screenTrack: {} as any },
      ],
      layoutMode: 'grid',
      isScreenSharing: false,
      toggleScreenShare: vi.fn(),
      currentUser: { id: '3', role: 'attendee' },
    };

    render(<StageView />);

    const rotateBtn = screen.getByTitle(/Rotate screenshare/i);
    expect(rotateBtn).toBeInTheDocument();

    // Initial state: 0 deg
    expect(rotateBtn).toHaveAttribute('title', 'Rotate screenshare (0°)');

    // Click 1: 90 deg
    fireEvent.click(rotateBtn);
    expect(rotateBtn).toHaveAttribute('title', 'Rotate screenshare (90°)');
    expect(screen.getByText('90°')).toBeInTheDocument();

    // Click 2: 180 deg
    fireEvent.click(rotateBtn);
    expect(rotateBtn).toHaveAttribute('title', 'Rotate screenshare (180°)');
    expect(screen.getByText('180°')).toBeInTheDocument();

    // Click 3: 270 deg
    fireEvent.click(rotateBtn);
    expect(rotateBtn).toHaveAttribute('title', 'Rotate screenshare (270°)');
    expect(screen.getByText('270°')).toBeInTheDocument();

    // Click 4: 0 deg
    fireEvent.click(rotateBtn);
    expect(rotateBtn).toHaveAttribute('title', 'Rotate screenshare (0°)');
    expect(screen.queryByText('0°')).not.toBeInTheDocument();
  });

  it('handles zoom in, zoom out, and reset to 100% across all devices', () => {
    mocks.meetingState = {
      participants: [
        { id: '1', name: 'Alice', isScreenSharing: true, screenTrack: {} as any },
      ],
      layoutMode: 'grid',
      isScreenSharing: false,
      toggleScreenShare: vi.fn(),
      currentUser: { id: '3', role: 'attendee' },
    };

    render(<StageView />);

    const zoomInBtn = screen.getByTitle('Zoom In');
    const zoomOutBtn = screen.getByTitle('Zoom Out');
    const resetBtn = screen.getByTitle(/Click to reset zoom/i);

    // Initial state: 100%
    expect(screen.getByText('100%')).toBeInTheDocument();
    expect(zoomOutBtn).toBeDisabled();

    // Zoom in to 125%
    fireEvent.click(zoomInBtn);
    expect(screen.getByText('125%')).toBeInTheDocument();
    expect(zoomOutBtn).not.toBeDisabled();

    // Zoom in to 150%
    fireEvent.click(zoomInBtn);
    expect(screen.getByText('150%')).toBeInTheDocument();

    // Zoom out back to 125%
    fireEvent.click(zoomOutBtn);
    expect(screen.getByText('125%')).toBeInTheDocument();

    // Zoom in to 200%
    fireEvent.click(zoomInBtn);
    fireEvent.click(zoomInBtn);
    expect(screen.getByText('200%')).toBeInTheDocument();

    // Click Reset button to return to 100%
    fireEvent.click(resetBtn);
    expect(screen.getByText('100%')).toBeInTheDocument();
    expect(zoomOutBtn).toBeDisabled();
  });

  it('swaps between large screenshare stage and large audience grid when clicking swap button', () => {
    mocks.meetingState = {
      participants: [
        { id: '1', name: 'Alice', isScreenSharing: true, screenTrack: {} as any },
        { id: '2', name: 'Bob', isScreenSharing: false }
      ],
      layoutMode: 'grid',
      isScreenSharing: false,
      toggleScreenShare: vi.fn(),
      currentUser: { id: '3', role: 'attendee' },
    };

    const { container } = render(<StageView />);

    const swapBtn = screen.getByTitle('Focus audience (show participants large on the left)');
    expect(swapBtn).toBeInTheDocument();

    // Default: screenshare is primary flex-1; participant strip is in sidebar
    expect(container.querySelector('.lg\\:w-44')).toBeInTheDocument();
    expect(container.querySelector('.lg\\:w-72')).not.toBeInTheDocument();

    // Click swap button -> participants become primary large stage
    fireEvent.click(swapBtn);

    // Now screenshare becomes compact sidebar on the right
    expect(screen.getByTitle('Focus screenshare (show screenshare large on the left)')).toBeInTheDocument();
    expect(container.querySelector('.lg\\:w-72')).toBeInTheDocument();
    expect(container.querySelector('.lg\\:w-44')).not.toBeInTheDocument();

    // Click swap button again -> restores screenshare to primary large stage
    fireEvent.click(screen.getByTitle('Focus screenshare (show screenshare large on the left)'));
    expect(screen.getByTitle('Focus audience (show participants large on the left)')).toBeInTheDocument();
    expect(container.querySelector('.lg\\:w-44')).toBeInTheDocument();
    expect(container.querySelector('.lg\\:w-72')).not.toBeInTheDocument();
  });

  it('correctly switches to other user shared screen when current user is also sharing screen', () => {
    const toggleScreenShareMock = vi.fn();
    mocks.meetingState = {
      participants: [
        { id: 'p_me', userId: 'user_me', name: 'Alice (Me)', isScreenSharing: true, screenTrack: {} as any },
        { id: 'p_bob', userId: 'user_bob', name: 'Bob', isScreenSharing: true, screenTrack: {} as any, screenStats: { consumerExists: true } }
      ],
      layoutMode: 'grid',
      isScreenSharing: true,
      toggleScreenShare: toggleScreenShareMock,
      currentUser: { id: 'p_me', userId: 'user_me', role: 'host' },
      clientParticipantId: 'p_me',
    };

    render(<StageView />);

    // Initially viewing own screen
    expect(screen.getByText('You are sharing')).toBeInTheDocument();
    expect(screen.getByText('Your screen is being shared to the room')).toBeInTheDocument();
    expect(screen.getByText('Stop Sharing')).toBeInTheDocument();

    // Multi-share pills exist
    const bobPill = screen.getByText("Bob's Screen");
    const myPill = screen.getByText('Your Screen');
    expect(bobPill).toBeInTheDocument();
    expect(myPill).toBeInTheDocument();

    // Switch to Bob's screen share
    fireEvent.click(bobPill);

    // Header must now say "Bob is sharing"
    expect(screen.getByText('Bob is sharing')).toBeInTheDocument();
    expect(screen.queryByText('You are sharing')).not.toBeInTheDocument();

    // The mock infinity mirror text should NOT be present
    expect(screen.queryByText('Your screen is being shared to the room')).not.toBeInTheDocument();

    // A "Stop My Share" button is still available
    expect(screen.getByText('Stop My Share')).toBeInTheDocument();
  });

  it('removes screen share display and returns to grid mode when the sharing participant disconnects or stops sharing', () => {
    // 1. Initially Bob is sharing
    mocks.meetingState = {
      participants: [
        { id: 'p_alice', userId: 'user_alice', name: 'Alice', role: 'attendee', isCameraOn: true, isScreenSharing: false },
        { id: 'p_bob', userId: 'user_bob', name: 'Bob', role: 'attendee', isCameraOn: true, isScreenSharing: true, screenTrack: {} as any },
      ],
      layoutMode: 'grid',
      isScreenSharing: false,
      toggleScreenShare: vi.fn(),
      currentUser: { id: 'p_alice', userId: 'user_alice', role: 'attendee' },
      clientParticipantId: 'p_alice',
    };

    const { rerender } = render(<StageView />);

    // Screen share layout is active
    expect(screen.getByText('Bob is sharing')).toBeInTheDocument();

    // 2. Bob disconnects (removed from participants list)
    mocks.meetingState = {
      participants: [
        { id: 'p_alice', userId: 'user_alice', name: 'Alice', role: 'attendee', isCameraOn: true, isScreenSharing: false },
      ],
      layoutMode: 'grid',
      isScreenSharing: false,
      toggleScreenShare: vi.fn(),
      currentUser: { id: 'p_alice', userId: 'user_alice', role: 'attendee' },
      clientParticipantId: 'p_alice',
    };

    rerender(<StageView />);

    // Screen share layout is completely removed
    expect(screen.queryByText('Bob is sharing')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Stop Sharing')).not.toBeInTheDocument();

    // Alice tile is visible in grid layout
    expect(screen.getByText('Alice')).toBeInTheDocument();
  });

  it('renders GlobalPinnedLayout with pinned tiles and shows Unpin All only to Host & Co-Host', () => {
    const clearAllPinnedParticipants = vi.fn();
    const baseParticipants = [
      { id: 'p_host', userId: 'u_host', name: 'Host User', role: 'host', isScreenSharing: false },
      { id: 'p_p1', userId: 'u_p1', name: 'Pinned One', role: 'attendee', isScreenSharing: false },
      { id: 'p_p2', userId: 'u_p2', name: 'Pinned Two', role: 'attendee', isScreenSharing: false },
      { id: 'p_other', userId: 'u_other', name: 'Other Attendee', role: 'attendee', isScreenSharing: false },
    ];
    const pinnedParticipants = [
      { userId: 'u_p1', participantId: 'p_p1', pinnedAt: 1000, pinnedBy: 'u_host' },
      { userId: 'u_p2', participantId: 'p_p2', pinnedAt: 2000, pinnedBy: 'u_host' },
    ];

    // As Host: sees pinned stage header and Unpin All button
    mocks.meetingState = {
      participants: baseParticipants,
      pinnedParticipants,
      maxPinnedParticipants: 6,
      clearAllPinnedParticipants,
      layoutMode: 'grid',
      isScreenSharing: false,
      toggleScreenShare: vi.fn(),
      currentUser: { id: 'p_host', userId: 'u_host', role: 'host' },
      clientParticipantId: 'p_host',
    };

    const { rerender } = render(<StageView />);
    expect(screen.getByTestId('global-pinned-layout')).toBeInTheDocument();
    expect(screen.getByText('Pinned for everyone (2/6)')).toBeInTheDocument();
    expect(screen.getByTestId('participant-tile-p_p1')).toBeInTheDocument();
    expect(screen.getByTestId('participant-tile-p_p2')).toBeInTheDocument();

    const unpinAllBtn = screen.getByRole('button', { name: /Unpin All/i });
    fireEvent.click(unpinAllBtn);
    expect(clearAllPinnedParticipants).toHaveBeenCalledTimes(1);

    // As Attendee: sees pinned stage header, but NO Unpin All button
    mocks.meetingState = {
      ...mocks.meetingState,
      currentUser: { id: 'p_other', userId: 'u_other', role: 'attendee' },
      clientParticipantId: 'p_other',
    };

    rerender(<StageView />);
    expect(screen.getByTestId('global-pinned-layout')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Unpin All/i })).not.toBeInTheDocument();
  });

  it('switches screen-share sidebar to compact 2-column grid when > 5 participants and falls back to 1-col on < 2xl when a drawer is open', () => {
    const makeParticipants = (count: number) =>
      Array.from({ length: count }, (_, idx) => ({
        id: `p_${idx + 1}`,
        userId: `u_${idx + 1}`,
        name: `User ${idx + 1}`,
        role: idx === 0 ? 'host' : 'attendee',
        isScreenSharing: idx === 0,
        screenTrack: idx === 0 ? ({} as any) : undefined,
      }));

    // 1. 5 participants -> single column, non-compact
    mocks.meetingState = {
      participants: makeParticipants(5),
      activePanel: null,
      layoutMode: 'grid',
      isScreenSharing: false,
      toggleScreenShare: vi.fn(),
      currentUser: { id: 'p_2', userId: 'u_2', role: 'attendee' },
    };

    const { rerender } = render(<StageView />);
    let sidebar = screen.getByTestId('screenshare-sidebar');
    expect(sidebar.className).toContain('lg:w-44');
    expect(sidebar.className).not.toContain('lg:grid-cols-2');
    expect(screen.getByTestId('participant-tile-p_1')).toHaveAttribute('data-compact', 'false');

    // 2. 6 participants, no drawer open -> 2-column compact sidebar at lg
    mocks.meetingState = {
      ...mocks.meetingState,
      participants: makeParticipants(6),
      activePanel: null,
    };

    rerender(<StageView />);
    sidebar = screen.getByTestId('screenshare-sidebar');
    expect(sidebar.className).toContain('lg:grid-cols-2');
    expect(sidebar.className).toContain('lg:w-64');
    expect(screen.getByTestId('participant-tile-p_1')).toHaveAttribute('data-compact', 'true');

    // 3. 6 participants, Chat drawer open -> 1-column fallback on lg/xl, 2-column only on 2xl
    mocks.meetingState = {
      ...mocks.meetingState,
      participants: makeParticipants(6),
      activePanel: 'chat',
    };

    rerender(<StageView />);
    sidebar = screen.getByTestId('screenshare-sidebar');
    expect(sidebar.className).toContain('lg:w-44');
    expect(sidebar.className).not.toContain('lg:grid-cols-2');
    expect(sidebar.className).toContain('2xl:grid-cols-2');
    expect(screen.getByTestId('participant-tile-p_1')).toHaveAttribute('data-compact', 'true');
  });

  it('orders participants as Pinned -> Host -> Co-Host -> Attendees and never rearranges on camera toggle', () => {
    const base: any[] = [
      { id: 'p_att_z', userId: 'u_att_z', name: 'Zara', role: 'attendee', isCameraOn: true },
      { id: 'p_cohost', userId: 'u_cohost', name: 'Chidi', role: 'co-host', isCameraOn: false },
      { id: 'p_att_a', userId: 'u_att_a', name: 'Ada', role: 'attendee', isCameraOn: false },
      { id: 'p_host', userId: 'u_host', name: 'Samuel', role: 'host', isCameraOn: false },
      { id: 'p_pinned_att', userId: 'u_pinned_att', name: 'Tunde', role: 'attendee', isCameraOn: false },
      { id: 'p_bot', userId: 'u_bot', name: 'Recorder', role: 'recorder', isCameraOn: false },
    ];
    const pins = [{ userId: 'u_pinned_att', participantId: 'p_pinned_att' }];

    const orderedBefore = sortStageParticipants(base, pins, 6);
    expect(orderedBefore.map((p) => p.id)).toEqual([
      'p_pinned_att', // 1. Pinned
      'p_host',       // 2. Host
      'p_cohost',     // 3. Co-Host
      'p_att_a',      // 4. Attendees (alphabetical: Ada before Zara, even though Zara has camera ON)
      'p_att_z',
    ]);

    // Toggle cameras on multiple participants -> exact same order preserved!
    const toggled = base.map((p) => ({ ...p, isCameraOn: !p.isCameraOn }));
    const orderedAfter = sortStageParticipants(toggled, pins, 6);
    expect(orderedAfter.map((p) => p.id)).toEqual(orderedBefore.map((p) => p.id));
  });

  it('stays silent during normal/POOR background ABR and renders dismissible Audio-Only notice only when degradationStage is audio_only (HF003.1)', () => {
    const exitAudioOnlyMode = vi.fn();
    mocks.meetingState = {
      participants: [{ id: 'p_1', userId: 'u_1', name: 'Samuel', role: 'host' }],
      layoutMode: 'grid',
      isScreenSharing: false,
      toggleScreenShare: vi.fn(),
      currentUser: { id: 'p_1', userId: 'u_1', role: 'host' },
      degradationStage: 'normal',
      exitAudioOnlyMode,
      enterTranscriptOnlyMode: vi.fn(),
    };

    const { rerender } = render(<StageView />);
    expect(screen.queryByTestId('weak-connection-banner')).not.toBeInTheDocument();

    mocks.meetingState = { ...mocks.meetingState, degradationStage: 'audio_only' };
    rerender(<StageView />);
    expect(screen.getByTestId('weak-connection-banner')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Restore Video/i }));
    expect(exitAudioOnlyMode).toHaveBeenCalledTimes(1);

    const dismissButton = screen.getByRole('button', { name: /Dismiss audio-only notice/i });
    expect(dismissButton).toHaveAttribute('title', 'Dismiss');
    fireEvent.click(dismissButton);
    expect(screen.queryByTestId('weak-connection-banner')).not.toBeInTheDocument();

    mocks.meetingState = { ...mocks.meetingState, degradationStage: 'normal' };
    rerender(<StageView />);
    mocks.meetingState = { ...mocks.meetingState, degradationStage: 'audio_only' };
    rerender(<StageView />);
    expect(screen.getByTestId('weak-connection-banner')).toBeInTheDocument();
  });
});
