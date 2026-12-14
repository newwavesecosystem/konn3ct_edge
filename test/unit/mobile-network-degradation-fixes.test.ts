import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { NetworkAdaptationController } from '../../konn3ct-mobile/src/webrtc/NetworkAdaptationController';

const mobileRoot = path.resolve(__dirname, '../../konn3ct-mobile');

describe('Mobile Network Degradation & SFU Protocol Alignment', () => {
  it('sends batched { adaptationEpoch, changes: [{ consumerId, pausedByNetwork }] } matching server.ts in MediasoupService', () => {
    const src = fs.readFileSync(path.join(mobileRoot, 'src/webrtc/MediasoupService.ts'), 'utf8');

    expect(src).toContain('_sendConsumerAdaptationChanges(');
    expect(src).toContain("type: 'set_consumer_adaptation'");
    expect(src).toContain('adaptationEpoch: this._adaptationEpoch');
    expect(src).toContain('pausedByNetwork:');

    // Ensure old flat `{ consumerId, pause: true/false }` payload is completely gone
    expect(src).not.toMatch(/type:\s*'set_consumer_adaptation',\s*consumerId:/);
  });

  it('includes 60s manual exit cooldown, transcript_only -> audio_only recovery (<20% loss), and stops forcing captions on every poor_network tick', () => {
    const src = fs.readFileSync(path.join(mobileRoot, 'src/webrtc/MediasoupService.ts'), 'utf8');

    expect(src).toContain('_manualDegradationCooldownUntil');
    expect(src).toContain('60_000');
    expect(src).toContain("this.degradationStage === 'transcript_only' && downlink.packetLossPercent < 20");
    // Captions should NOT be repeatedly forced on every poor_network stats tick
    expect(src).not.toContain("if (overallQuality === 'poor_network' && APP_CONFIG.SHOW_AI_INTELLIGENCE)");

    // User-friendly copy (no technical "packet loss" jargon) and clear action button label
    expect(src).toContain('Weak internet — video paused to keep your audio clear');
    expect(src).not.toContain('High packet loss detected');
    const screenSrc = fs.readFileSync(path.join(mobileRoot, 'src/screens/MeetingScreen.tsx'), 'utf8');
    expect(screenSrc).toContain('Restore Video');
    expect(screenSrc).toContain('Restore Audio');
    expect(screenSrc).toContain('dismiss-survival-mode-btn');
    expect(screenSrc).toContain('catchUpExpanded');
    expect(src).toContain('Do NOT request AI Catch-Up after audio_only');
  });

  it('restores network-suppressed mobile camera when uplink recovers to sustained FAIR (not only GOOD)', () => {
    const ctrl = new NetworkAdaptationController({ cameraReenableHoldWindowMs: 5000 });

    // Trigger CRITICAL uplink suppression
    (ctrl as any).cameraSuppressedByNetwork = true;
    const action1 = (ctrl as any).computeUplinkAction('FAIR', 10_000);
    expect(action1).toBeNull(); // Starts hold timer

    const action2 = (ctrl as any).computeUplinkAction('FAIR', 16_000);
    expect(action2).toEqual(
      expect.objectContaining({
        suppressCamera: false,
        restoreCamera: true,
        reason: 'uplink_recovered_fair_restore_camera',
      })
    );
  });
});
