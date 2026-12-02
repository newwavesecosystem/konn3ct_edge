import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ParticipantsPanel } from '../ParticipantsPanel';
import * as meetingContext from '@/lib/meeting-context';

vi.mock('@/lib/meeting-context', () => ({
  useMeeting: vi.fn(),
}));

const mockUseMeeting = meetingContext.useMeeting as any;

describe('ParticipantsPanel Filters', () => {
  const mockParticipants = [
    {
      id: 'p_host',
      userId: 'user_host',
      name: 'Alice Host',
      role: 'host',
      isMuted: false,
      isCameraOn: true,
      isHandRaised: false,
      isScreenSharing: false,
    },
    {
      id: 'p_muted',
      userId: 'user_muted',
      name: 'Bob Muted',
      role: 'attendee',
      isMuted: true,
      isCameraOn: false,
      isHandRaised: true,
      isScreenSharing: false,
    },
    {
      id: 'p_presenter',
      userId: 'user_presenter',
      name: 'Charlie Presenter',
      role: 'presenter',
      isMuted: false,
      isCameraOn: true,
      isHandRaised: false,
      isScreenSharing: true,
    },
    {
      id: 'p_guest',
      userId: 'user_guest',
      name: 'David Guest',
      role: 'guest',
      isMuted: true,
      isCameraOn: false,
      isHandRaised: false,
      isScreenSharing: false,
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    mockUseMeeting.mockReturnValue({
      participants: mockParticipants,
      currentUser: { id: 'p_host', userId: 'user_host', role: 'host' },
      waitingUsers: [],
      admitUser: vi.fn(),
      denyUser: vi.fn(),
      admitAllUsers: vi.fn(),
      denyAllUsers: vi.fn(),
      forceMuteUser: vi.fn(),
      forceVideoOffUser: vi.fn(),
      kickUser: vi.fn(),
      changeUserRole: vi.fn(),
      roomSettings: { micLocked: false, videoLocked: false },
      askToUnmute: vi.fn(),
      participantScreenSharePermissions: {},
      setParticipantScreenSharePermission: vi.fn(),
      stopParticipantScreenShare: vi.fn(),
      pingParticipant: vi.fn(),
    });
  });

  it('renders all participants by default with filter pills and count badges', () => {
    render(<ParticipantsPanel />);

    expect(screen.getByText('Alice Host')).toBeInTheDocument();
    expect(screen.getByText('Bob Muted')).toBeInTheDocument();
    expect(screen.getByText('Charlie Presenter')).toBeInTheDocument();
    expect(screen.getByText('David Guest')).toBeInTheDocument();

    // Verify filter options exist
    expect(screen.getByRole('button', { name: /^all/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^muted/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^unmuted/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^raised hands/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^screen-sharing/i })).toBeInTheDocument();
  });

  it('filters by Muted participants', () => {
    render(<ParticipantsPanel />);

    fireEvent.click(screen.getByRole('button', { name: /^muted/i }));

    expect(screen.getByText('Bob Muted')).toBeInTheDocument();
    expect(screen.getByText('David Guest')).toBeInTheDocument();
    expect(screen.queryByText('Alice Host')).not.toBeInTheDocument();
    expect(screen.queryByText('Charlie Presenter')).not.toBeInTheDocument();
  });

  it('filters by Unmuted participants', () => {
    render(<ParticipantsPanel />);

    fireEvent.click(screen.getByRole('button', { name: /^unmuted/i }));

    expect(screen.getByText('Alice Host')).toBeInTheDocument();
    expect(screen.getByText('Charlie Presenter')).toBeInTheDocument();
    expect(screen.queryByText('Bob Muted')).not.toBeInTheDocument();
    expect(screen.queryByText('David Guest')).not.toBeInTheDocument();
  });

  it('filters by Raised hands', () => {
    render(<ParticipantsPanel />);

    fireEvent.click(screen.getByRole('button', { name: /^raised hands/i }));

    expect(screen.getByText('Bob Muted')).toBeInTheDocument();
    expect(screen.queryByText('Alice Host')).not.toBeInTheDocument();
    expect(screen.queryByText('Charlie Presenter')).not.toBeInTheDocument();
    expect(screen.queryByText('David Guest')).not.toBeInTheDocument();
  });

  it('filters by Screen-sharing', () => {
    render(<ParticipantsPanel />);

    fireEvent.click(screen.getByRole('button', { name: /^screen-sharing/i }));

    expect(screen.getByText('Charlie Presenter')).toBeInTheDocument();
    expect(screen.queryByText('Alice Host')).not.toBeInTheDocument();
    expect(screen.queryByText('Bob Muted')).not.toBeInTheDocument();
    expect(screen.queryByText('David Guest')).not.toBeInTheDocument();
  });

  it('shows empty state when no participants match filter and allows clearing filter', () => {
    // Only 1 unmuted participant who isn't raising hand or sharing screen
    mockUseMeeting.mockReturnValue({
      participants: [
        {
          id: 'p_host',
          userId: 'user_host',
          name: 'Alice Host',
          role: 'host',
          isMuted: false,
          isCameraOn: true,
          isHandRaised: false,
          isScreenSharing: false,
        }
      ],
      currentUser: { id: 'p_host', userId: 'user_host', role: 'host' },
      waitingUsers: [],
      admitUser: vi.fn(),
      denyUser: vi.fn(),
      admitAllUsers: vi.fn(),
      denyAllUsers: vi.fn(),
      forceMuteUser: vi.fn(),
      forceVideoOffUser: vi.fn(),
      kickUser: vi.fn(),
      changeUserRole: vi.fn(),
      roomSettings: { micLocked: false, videoLocked: false },
      askToUnmute: vi.fn(),
      participantScreenSharePermissions: {},
      setParticipantScreenSharePermission: vi.fn(),
      stopParticipantScreenShare: vi.fn(),
      pingParticipant: vi.fn(),
    });

    render(<ParticipantsPanel />);

    // Click Raised hands when none exist
    fireEvent.click(screen.getByRole('button', { name: /^raised hands/i }));

    expect(screen.getByText('No participants found')).toBeInTheDocument();
    expect(screen.getByText(/no participants match the "raised hands" filter/i)).toBeInTheDocument();

    // Click "Show all participants"
    const clearBtn = screen.getByRole('button', { name: /show all participants/i });
    fireEvent.click(clearBtn);

    expect(screen.getByText('Alice Host')).toBeInTheDocument();
  });

  it('combines text search with category filtering', () => {
    render(<ParticipantsPanel />);

    const searchInput = screen.getByPlaceholderText('Search participants...');
    fireEvent.change(searchInput, { target: { value: 'David' } });

    // Filter by Muted (David is muted)
    fireEvent.click(screen.getByRole('button', { name: /^muted/i }));
    expect(screen.getByText('David Guest')).toBeInTheDocument();

    // Filter by Unmuted (David is NOT unmuted)
    fireEvent.click(screen.getByRole('button', { name: /^unmuted/i }));
    expect(screen.queryByText('David Guest')).not.toBeInTheDocument();
    expect(screen.getByText('No participants found')).toBeInTheDocument();
  });

  it('lists participants and waiting users in case-insensitive alphabetical order within each group', () => {
    mockUseMeeting.mockReturnValue({
      participants: [
        { id: 'h2', userId: 'u_h2', name: 'Zara Host', role: 'host', isMuted: false, isCameraOn: true, isHandRaised: false, isScreenSharing: false },
        { id: 'h1', userId: 'u_h1', name: 'adam CoHost', role: 'co-host', isMuted: false, isCameraOn: true, isHandRaised: false, isScreenSharing: false },
        { id: 'pr2', userId: 'u_pr2', name: 'Victor Presenter', role: 'presenter', isMuted: false, isCameraOn: true, isHandRaised: false, isScreenSharing: false },
        { id: 'pr1', userId: 'u_pr1', name: 'Bella Presenter', role: 'presenter', isMuted: false, isCameraOn: true, isHandRaised: false, isScreenSharing: false },
        { id: 'a3', userId: 'u_a3', name: 'Tunde Guest', role: 'guest', isMuted: true, isCameraOn: false, isHandRaised: false, isScreenSharing: false },
        { id: 'a1', userId: 'u_a1', name: 'chioma Attendee', role: 'attendee', isMuted: true, isCameraOn: false, isHandRaised: false, isScreenSharing: false },
        { id: 'a2', userId: 'u_a2', name: 'Daniel Attendee', role: 'attendee', isMuted: false, isCameraOn: false, isHandRaised: false, isScreenSharing: false },
      ],
      currentUser: { id: 'h2', userId: 'u_h2', role: 'host' },
      waitingUsers: [
        { userId: 'w2', name: 'Yemi Waiting' },
        { userId: 'w1', name: 'amina Waiting' },
      ],
      admitUser: vi.fn(),
      denyUser: vi.fn(),
      admitAllUsers: vi.fn(),
      denyAllUsers: vi.fn(),
      forceMuteUser: vi.fn(),
      forceVideoOffUser: vi.fn(),
      kickUser: vi.fn(),
      changeUserRole: vi.fn(),
      roomSettings: { micLocked: false, videoLocked: false },
      askToUnmute: vi.fn(),
      participantScreenSharePermissions: {},
      setParticipantScreenSharePermission: vi.fn(),
      stopParticipantScreenShare: vi.fn(),
      pingParticipant: vi.fn(),
    });

    const { container } = render(<ParticipantsPanel />);
    const fullText = container.textContent || '';

    // Waiting Room: amina before Yemi
    expect(fullText.indexOf('amina Waiting')).toBeLessThan(fullText.indexOf('Yemi Waiting'));
    // Hosts: adam before Zara
    expect(fullText.indexOf('adam CoHost')).toBeLessThan(fullText.indexOf('Zara Host'));
    // Presenters: Bella before Victor
    expect(fullText.indexOf('Bella Presenter')).toBeLessThan(fullText.indexOf('Victor Presenter'));
    // Attendees: chioma -> Daniel -> Tunde
    expect(fullText.indexOf('chioma Attendee')).toBeLessThan(fullText.indexOf('Daniel Attendee'));
    expect(fullText.indexOf('Daniel Attendee')).toBeLessThan(fullText.indexOf('Tunde Guest'));
  });

  it('lists raised hands chronologically at the top with numbered badges and supports host Lower / Lower All', () => {
    const lowerHand = vi.fn();
    const lowerAllHands = vi.fn();

    mockUseMeeting.mockReturnValue({
      participants: [
        { id: 'p_alpha', userId: 'u_alpha', name: 'Aaron Attendee', role: 'attendee', isMuted: true, isCameraOn: false, isHandRaised: true, handRaisedAt: 3000, isScreenSharing: false },
        { id: 'p_zara', userId: 'u_zara', name: 'Zara Attendee', role: 'attendee', isMuted: true, isCameraOn: false, isHandRaised: true, handRaisedAt: 1000, isScreenSharing: false },
        { id: 'p_mike', userId: 'u_mike', name: 'Mike Presenter', role: 'presenter', isMuted: false, isCameraOn: true, isHandRaised: true, handRaisedAt: 2000, isScreenSharing: false },
        { id: 'p_host', userId: 'u_host', name: 'Host User', role: 'host', isMuted: false, isCameraOn: true, isHandRaised: false, handRaisedAt: null, isScreenSharing: false },
      ],
      currentUser: { id: 'p_host', userId: 'u_host', role: 'host' },
      waitingUsers: [],
      admitUser: vi.fn(),
      denyUser: vi.fn(),
      admitAllUsers: vi.fn(),
      denyAllUsers: vi.fn(),
      forceMuteUser: vi.fn(),
      forceVideoOffUser: vi.fn(),
      kickUser: vi.fn(),
      changeUserRole: vi.fn(),
      roomSettings: { micLocked: false, videoLocked: false },
      askToUnmute: vi.fn(),
      participantScreenSharePermissions: {},
      setParticipantScreenSharePermission: vi.fn(),
      stopParticipantScreenShare: vi.fn(),
      pingParticipant: vi.fn(),
      lowerHand,
      lowerAllHands,
    });

    const { container } = render(<ParticipantsPanel />);
    const section = screen.getByTestId('raised-hands-section');
    const sectionText = section.textContent || '';
    const fullText = container.textContent || '';

    // Raised Hands section appears above Hosts
    expect(fullText.indexOf('Raised Hands (3)')).toBeLessThan(fullText.indexOf('Hosts (1)'));

    // Chronological order: Zara (1000) -> Mike (2000) -> Aaron (3000)
    expect(sectionText.indexOf('Zara Attendee')).toBeLessThan(sectionText.indexOf('Mike Presenter'));
    expect(sectionText.indexOf('Mike Presenter')).toBeLessThan(sectionText.indexOf('Aaron Attendee'));

    // Numbered queue badges
    expect(screen.getByTestId('hand-order-p_zara')).toHaveTextContent('1');
    expect(screen.getByTestId('hand-order-p_mike')).toHaveTextContent('2');
    expect(screen.getByTestId('hand-order-p_alpha')).toHaveTextContent('3');

    // Host lower individual hand & lower all hands
    fireEvent.click(screen.getByRole('button', { name: /lower hand for zara attendee/i }));
    expect(lowerHand).toHaveBeenCalledWith('u_zara', 'p_zara');

    fireEvent.click(screen.getByRole('button', { name: /lower all/i }));
    expect(lowerAllHands).toHaveBeenCalledTimes(1);
  });

  it('places host moderation actions inside the More (...) dropdown menu instead of inline icons', () => {
    const changeUserRole = vi.fn();
    const forceMuteUser = vi.fn();
    const forceVideoOffUser = vi.fn();
    const kickUser = vi.fn();

    mockUseMeeting.mockReturnValue({
      participants: [
        { id: 'p_host', userId: 'u_host', name: 'Host User', role: 'host', isMuted: false, isCameraOn: true, isHandRaised: false, isScreenSharing: false },
        { id: 'p_lukman', userId: 'u_lukman', name: 'Lukman Attendee', role: 'attendee', isMuted: false, isCameraOn: true, isHandRaised: false, isScreenSharing: false },
      ],
      currentUser: { id: 'p_host', userId: 'u_host', role: 'host' },
      waitingUsers: [],
      admitUser: vi.fn(),
      denyUser: vi.fn(),
      admitAllUsers: vi.fn(),
      denyAllUsers: vi.fn(),
      forceMuteUser,
      forceVideoOffUser,
      kickUser,
      changeUserRole,
      roomSettings: { micLocked: false, videoLocked: false },
      askToUnmute: vi.fn(),
      participantScreenSharePermissions: {},
      setParticipantScreenSharePermission: vi.fn(),
      stopParticipantScreenShare: vi.fn(),
      pingParticipant: vi.fn(),
    });

    render(<ParticipantsPanel />);

    // Moderation actions are NOT rendered inline before opening the dropdown
    expect(screen.queryByRole('button', { name: /make co-host/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /remove from meeting/i })).not.toBeInTheDocument();

    // Open the ... dropdown for Lukman
    fireEvent.click(screen.getByRole('button', { name: /more actions for lukman attendee/i }));

    fireEvent.click(screen.getByRole('button', { name: /make co-host/i }));
    expect(changeUserRole).toHaveBeenCalledWith('u_lukman', 'co-host');

    fireEvent.click(screen.getByRole('button', { name: /more actions for lukman attendee/i }));
    fireEvent.click(screen.getByRole('button', { name: /mute user/i }));
    expect(forceMuteUser).toHaveBeenCalledWith('u_lukman');

    fireEvent.click(screen.getByRole('button', { name: /more actions for lukman attendee/i }));
    fireEvent.click(screen.getByRole('button', { name: /turn off video/i }));
    expect(forceVideoOffUser).toHaveBeenCalledWith('u_lukman');

    fireEvent.click(screen.getByRole('button', { name: /more actions for lukman attendee/i }));
    fireEvent.click(screen.getByRole('button', { name: /remove from meeting/i }));
    expect(kickUser).toHaveBeenCalledWith('u_lukman');
  });

  it('shows Pin/Unpin for Everyone only for Host & Co-Host and enforces max 6 limit', () => {
    const pinParticipantForEveryone = vi.fn();
    const unpinParticipantForEveryone = vi.fn();

    // 1. Host sees Pin for Everyone
    mockUseMeeting.mockReturnValue({
      participants: [
        { id: 'p_host', userId: 'u_host', name: 'Host User', role: 'host', isMuted: false, isCameraOn: true, isHandRaised: false, isScreenSharing: false },
        { id: 'p_att', userId: 'u_att', name: 'Guest One', role: 'attendee', isMuted: false, isCameraOn: true, isHandRaised: false, isScreenSharing: false },
      ],
      currentUser: { id: 'p_host', userId: 'u_host', role: 'host' },
      waitingUsers: [],
      admitUser: vi.fn(), denyUser: vi.fn(), admitAllUsers: vi.fn(), denyAllUsers: vi.fn(),
      forceMuteUser: vi.fn(), forceVideoOffUser: vi.fn(), kickUser: vi.fn(), changeUserRole: vi.fn(),
      roomSettings: { micLocked: false, videoLocked: false }, askToUnmute: vi.fn(),
      participantScreenSharePermissions: {}, setParticipantScreenSharePermission: vi.fn(),
      stopParticipantScreenShare: vi.fn(), pingParticipant: vi.fn(),
      pinnedParticipants: [],
      maxPinnedParticipants: 6,
      pinParticipantForEveryone,
      unpinParticipantForEveryone,
    });

    const { rerender } = render(<ParticipantsPanel />);
    fireEvent.click(screen.getByRole('button', { name: /more actions for guest one/i }));
    fireEvent.click(screen.getByRole('button', { name: /pin for everyone/i }));
    expect(pinParticipantForEveryone).toHaveBeenCalledWith('u_att', 'p_att');

    // 2. When 6 are already pinned, Pin button is disabled for a 7th user
    mockUseMeeting.mockReturnValue({
      participants: [
        { id: 'p_host', userId: 'u_host', name: 'Host User', role: 'host', isMuted: false, isCameraOn: true, isHandRaised: false, isScreenSharing: false },
        { id: 'p_att', userId: 'u_att', name: 'Guest Seven', role: 'attendee', isMuted: false, isCameraOn: true, isHandRaised: false, isScreenSharing: false },
      ],
      currentUser: { id: 'p_host', userId: 'u_host', role: 'host' },
      waitingUsers: [],
      admitUser: vi.fn(), denyUser: vi.fn(), admitAllUsers: vi.fn(), denyAllUsers: vi.fn(),
      forceMuteUser: vi.fn(), forceVideoOffUser: vi.fn(), kickUser: vi.fn(), changeUserRole: vi.fn(),
      roomSettings: { micLocked: false, videoLocked: false }, askToUnmute: vi.fn(),
      participantScreenSharePermissions: {}, setParticipantScreenSharePermission: vi.fn(),
      stopParticipantScreenShare: vi.fn(), pingParticipant: vi.fn(),
      pinnedParticipants: [
        { userId: 'u1', participantId: 'p1' },
        { userId: 'u2', participantId: 'p2' },
        { userId: 'u3', participantId: 'p3' },
        { userId: 'u4', participantId: 'p4' },
        { userId: 'u5', participantId: 'p5' },
        { userId: 'u6', participantId: 'p6' },
      ],
      maxPinnedParticipants: 6,
      pinParticipantForEveryone,
      unpinParticipantForEveryone,
    });
    rerender(<ParticipantsPanel />);
    fireEvent.click(screen.getByRole('button', { name: /more actions for guest seven/i }));
    expect(screen.getByRole('button', { name: /pin for everyone \(max 6\)/i })).toBeDisabled();

    // 3. Regular attendee does NOT see More actions / Pin for Everyone
    mockUseMeeting.mockReturnValue({
      participants: [
        { id: 'p_host', userId: 'u_host', name: 'Host User', role: 'host', isMuted: false, isCameraOn: true, isHandRaised: false, isScreenSharing: false },
        { id: 'p_att', userId: 'u_att', name: 'Guest One', role: 'attendee', isMuted: false, isCameraOn: true, isHandRaised: false, isScreenSharing: false },
      ],
      currentUser: { id: 'p_att', userId: 'u_att', role: 'attendee' },
      waitingUsers: [],
      admitUser: vi.fn(), denyUser: vi.fn(), admitAllUsers: vi.fn(), denyAllUsers: vi.fn(),
      forceMuteUser: vi.fn(), forceVideoOffUser: vi.fn(), kickUser: vi.fn(), changeUserRole: vi.fn(),
      roomSettings: { micLocked: false, videoLocked: false }, askToUnmute: vi.fn(),
      participantScreenSharePermissions: {}, setParticipantScreenSharePermission: vi.fn(),
      stopParticipantScreenShare: vi.fn(), pingParticipant: vi.fn(),
      pinnedParticipants: [],
      maxPinnedParticipants: 6,
      pinParticipantForEveryone,
      unpinParticipantForEveryone,
    });
    rerender(<ParticipantsPanel />);
    expect(screen.queryByRole('button', { name: /more actions for host user/i })).not.toBeInTheDocument();
  });
});
