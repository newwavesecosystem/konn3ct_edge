import React from 'react';
import { render, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MeetingProvider, useMeeting } from '../meeting-context';

vi.mock('../webrtc', () => {
  return {
    WebRTCClient: class MockWebRTCClient {
      public userId = 'u-test';
      public participantId = 'p-test';
      public connect = vi.fn().mockResolvedValue(undefined);
      public disconnect = vi.fn();
      public setAudioInputDevice = vi.fn();
      public setVideoInputDevice = vi.fn();
      public emitTelemetry = vi.fn();
      public setDesiredMicMuted = vi.fn();
      public getDesiredMicMuted = vi.fn().mockReturnValue(true);
    },
  };
});

function TestConsumer({ onState }: { onState: (val: { isMuted: boolean; isCameraOn: boolean; toggleMute: () => void; toggleCamera: () => void }) => void }) {
  const { isMuted, isCameraOn, toggleMute, toggleCamera } = useMeeting();
  React.useEffect(() => {
    onState({ isMuted, isCameraOn, toggleMute, toggleCamera });
  }, [isMuted, isCameraOn, toggleMute, toggleCamera, onState]);
  return null;
}

describe('MeetingProvider Media State Persistence Across Reload', () => {
  const roomSlug = 'reload-test-room';

  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    vi.clearAllMocks();
    Object.defineProperty(navigator, 'mediaDevices', {
      writable: true,
      configurable: true,
      value: {
        enumerateDevices: vi.fn().mockResolvedValue([]),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
  });

  it('restores isMuted and isCameraOn from sessionStorage on reload even when JWT token defaults to true', () => {
    // Create a mock JWT token where camera: true and mic: true
    const payload = {
      userId: 'u-1',
      roomId: roomSlug,
      name: 'Test User',
      email: 'test@conn3ct.com',
      role: 'host',
      camera: true,
      mic: true,
    };
    const fakeToken = `header.${btoa(JSON.stringify(payload))}.sig`;
    sessionStorage.setItem('conn3ct_session_token', fakeToken);

    // Simulate state before reload: user had muted mic (isMuted: true) and turned off camera (isCameraOn: false)
    sessionStorage.setItem(`konn3ct:media_state:${roomSlug}`, JSON.stringify({ isMuted: true, isCameraOn: false }));

    let capturedState: any = null;
    render(
      <MeetingProvider roomSlug={roomSlug}>
        <TestConsumer onState={(s) => { capturedState = s; }} />
      </MeetingProvider>
    );

    expect(capturedState).not.toBeNull();
    expect(capturedState.isMuted).toBe(true);
    expect(capturedState.isCameraOn).toBe(false);
  });

  it('persists updated isMuted state to sessionStorage when toggled during the meeting', () => {
    sessionStorage.setItem(`konn3ct:media_state:${roomSlug}`, JSON.stringify({ isMuted: false, isCameraOn: false }));

    let capturedState: any = null;
    render(
      <MeetingProvider roomSlug={roomSlug}>
        <TestConsumer onState={(s) => { capturedState = s; }} />
      </MeetingProvider>
    );

    expect(capturedState.isMuted).toBe(false);

    act(() => {
      capturedState.toggleMute();
    });

    expect(capturedState.isMuted).toBe(true);
    const saved = JSON.parse(sessionStorage.getItem(`konn3ct:media_state:${roomSlug}`) || '{}');
    expect(saved).toEqual({ isMuted: true, isCameraOn: false });
  });
});
