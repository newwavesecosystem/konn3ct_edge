import React from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { AudioHealthBanner } from '../AudioHealthBanner';
import type { AudioFaultDiagnosis } from '@/lib/audio-fault-discriminator';

describe('AudioHealthBanner', () => {
  afterEach(() => {
    cleanup();
  });
  it('renders nothing when diagnosis is HEALTHY', () => {
    const healthy: AudioFaultDiagnosis = {
      domain: 'HEALTHY',
      severity: 'none',
      title: 'Audio healthy',
      message: '',
      isUnmutedButSilent: false,
      isAudioRtpDead: false,
      needsResumeAudio: false,
    };
    const { container } = render(
      <AudioHealthBanner diagnosis={healthy} onResumeAudio={vi.fn()} />
    );
    expect(container.firstChild).toBeNull();
  });

  it('renders prominent Resume Audio button and invokes onResumeAudio when browser suspends audio', () => {
    const onResume = vi.fn();
    const suspended: AudioFaultDiagnosis = {
      domain: 'OUTPUT_AUTOPLAY_OR_AUDIOCONTEXT_SUSPENDED',
      severity: 'critical',
      title: 'Meeting sound is paused',
      message: 'Click Resume Audio to hear the others.',
      actionLabel: 'Resume Audio',
      isUnmutedButSilent: false,
      isAudioRtpDead: false,
      needsResumeAudio: true,
    };

    render(<AudioHealthBanner diagnosis={suspended} onResumeAudio={onResume} />);
    const btn = screen.getByTestId('resume-audio-button');
    expect(btn).toBeTruthy();
    fireEvent.click(btn);
    expect(onResume).toHaveBeenCalledTimes(1);
  });

  it('renders dismissible warning banner for OUTBOUND_RTP_STALL', () => {
    const stall: AudioFaultDiagnosis = {
      domain: 'OUTBOUND_RTP_STALL',
      severity: 'critical',
      title: "Others can't hear you",
      message: "Your voice isn't getting through. Please check your internet connection.",
      isUnmutedButSilent: true,
      isAudioRtpDead: true,
      needsResumeAudio: false,
    };

    render(<AudioHealthBanner diagnosis={stall} onResumeAudio={vi.fn()} />);
    expect(screen.getByTestId('audio-health-banner')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Dismiss audio warning'));
    expect(screen.queryByTestId('audio-health-banner')).toBeNull();
  });

  it('renders user-friendly dismissible warning banner for INBOUND_RTP_STALL', () => {
    const inboundStall: AudioFaultDiagnosis = {
      domain: 'INBOUND_RTP_STALL',
      severity: 'warning',
      title: "Can't hear others right now",
      message: "Their voices aren't reaching you. Please check your internet connection.",
      actionLabel: 'Check Network',
      isUnmutedButSilent: false,
      isAudioRtpDead: true,
      needsResumeAudio: false,
    };

    render(<AudioHealthBanner diagnosis={inboundStall} onResumeAudio={vi.fn()} />);
    expect(screen.getByTestId('audio-health-banner')).toBeTruthy();
    expect(screen.getByText(/Can't hear others right now/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Dismiss audio warning'));
    expect(screen.queryByTestId('audio-health-banner')).toBeNull();
  });
});
