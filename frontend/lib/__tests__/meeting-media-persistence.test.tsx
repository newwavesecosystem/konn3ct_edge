import React from 'react';
import { render, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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
      public pauseMic = vi.fn().mockResolvedValue(undefined);
      public resumeMic = vi.fn().mockResolvedValue(undefined);
      public sendMuteState = vi.fn();
      public enableCamera = vi.fn().mockResolvedValue(undefined);
      public disableCamera = vi.fn().mockResolvedValue(undefined);
      public sendCameraState = vi.fn();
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

describe('KV1-PLS-082 — MeetingProvider Media Defaults on Page Refresh vs Pre-Join Lobby', () => {
  const roomSlug = 'reload-test-room';
  let navSpy: ReturnType<typeof vi.spyOn> | null = null;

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

  afterEach(() => {
    navSpy?.mockRestore();
    navSpy = null;
  });

  it('defaults camera and microphone to OFF after page refresh even if both were ON pre-refresh and JWT has camera/mic true (AC-GWT-01)', () => {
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

    // Simulate active meeting prior to refresh: both mic ON and camera ON, no fresh prejoin_handoff
    sessionStorage.setItem(`konn3ct:media_state:${roomSlug}`, JSON.stringify({ isMuted: false, isCameraOn: true }));
    sessionStorage.setItem(`konn3ct:participant:${roomSlug}`, 'p-existing');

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

  it('defaults camera and microphone to OFF when browser navigation type is reload even if prejoin_handoff was still set', () => {
    navSpy = vi.spyOn(performance, 'getEntriesByType').mockReturnValue([
      { type: 'reload' } as PerformanceNavigationTiming,
    ]);

    sessionStorage.setItem(`konn3ct:media_state:${roomSlug}`, JSON.stringify({ isMuted: false, isCameraOn: true }));
    sessionStorage.setItem(`konn3ct:prejoin_handoff:${roomSlug}`, '1');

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

  it('allows manually unmuting mic after page refresh without a second reload (AC-GWT-02)', () => {
    sessionStorage.setItem(`konn3ct:media_state:${roomSlug}`, JSON.stringify({ isMuted: false, isCameraOn: true }));

    let capturedState: any = null;
    render(
      <MeetingProvider roomSlug={roomSlug}>
        <TestConsumer onState={(s) => { capturedState = s; }} />
      </MeetingProvider>
    );

    expect(capturedState.isMuted).toBe(true);
    expect(capturedState.isCameraOn).toBe(false);

    act(() => {
      capturedState.toggleMute();
    });

    expect(capturedState.isMuted).toBe(false);
    const saved = JSON.parse(sessionStorage.getItem(`konn3ct:media_state:${roomSlug}`) || '{}');
    expect(saved).toEqual({ isMuted: false, isCameraOn: false });
  });

  it('honors pre-join lobby camera/mic selections on fresh join and consumes the one-time handoff flag (Regression)', () => {
    navSpy = vi.spyOn(performance, 'getEntriesByType').mockReturnValue([
      { type: 'navigate' } as PerformanceNavigationTiming,
    ]);

    sessionStorage.setItem(`konn3ct:media_state:${roomSlug}`, JSON.stringify({ isMuted: false, isCameraOn: true }));
    sessionStorage.setItem(`konn3ct:prejoin_handoff:${roomSlug}`, '1');

    let capturedState: any = null;
    render(
      <MeetingProvider roomSlug={roomSlug}>
        <TestConsumer onState={(s) => { capturedState = s; }} />
      </MeetingProvider>
    );

    expect(capturedState).not.toBeNull();
    expect(capturedState.isMuted).toBe(false);
    expect(capturedState.isCameraOn).toBe(true);
    // One-time handoff flag must be cleared on mount so a subsequent F5 refresh defaults OFF
    expect(sessionStorage.getItem(`konn3ct:prejoin_handoff:${roomSlug}`)).toBeNull();
  });
});
