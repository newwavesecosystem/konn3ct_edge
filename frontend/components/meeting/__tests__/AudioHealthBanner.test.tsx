import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { AudioHealthBanner } from '../AudioHealthBanner';
import type { AudioFaultDiagnosis } from '@/lib/audio-fault-discriminator';

describe('AudioHealthBanner', () => {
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
      title: 'Audio playback is paused by your browser',
      message: 'Click Resume Audio to restore incoming meeting audio.',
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
      title: 'No outbound audio packets flowing',
      message: 'You appear unmuted and connected, but zero audio packets are leaving your browser.',
      isUnmutedButSilent: true,
      isAudioRtpDead: true,
      needsResumeAudio: false,
    };

    render(<AudioHealthBanner diagnosis={stall} onResumeAudio={vi.fn()} />);
    expect(screen.getByTestId('audio-health-banner')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Dismiss audio warning'));
    expect(screen.queryByTestId('audio-health-banner')).toBeNull();
  });
});
