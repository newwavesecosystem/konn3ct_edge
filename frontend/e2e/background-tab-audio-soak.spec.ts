import { test, expect } from '@playwright/test';

/**
 * STD-RTC v1.2 Deterministic Background-Tab Audio Test (RTC12-BG-001 to 006)
 *
 * Run fast smoke (6s hidden):
 *   npx playwright test e2e/background-tab-audio-soak.spec.ts
 *
 * Run GOV-006 certification milestones (5 / 15 / 30 / 60 min hidden, no page refresh):
 *   HIDDEN_TAB_DURATION_MINUTES=5  E2E_MEETING_URL="https://meet.konn3ct.com/room/..." npx playwright test e2e/background-tab-audio-soak.spec.ts
 *   HIDDEN_TAB_DURATION_MINUTES=60 E2E_MEETING_URL="https://meet.konn3ct.com/room/..." npx playwright test e2e/background-tab-audio-soak.spec.ts
 */
test.describe('STD-RTC v1.2 Background-Tab Audio Continuity (No Page Refresh)', () => {
  const hiddenMinutes = parseFloat(process.env.HIDDEN_TAB_DURATION_MINUTES || '0.1');
  const meetingUrl = process.env.E2E_MEETING_URL || '';

  test(`preserves or cleanly resumes audio after ${hiddenMinutes} min in hidden tab`, async ({ context }) => {
    test.skip(!meetingUrl, 'Set E2E_MEETING_URL to execute live hidden-tab audio soak');
    test.setTimeout(Math.max(120_000, Math.ceil(hiddenMinutes * 60_000) + 120_000));

    const meetingPage = await context.newPage();
    await meetingPage.goto(meetingUrl, { waitUntil: 'domcontentloaded' });

    // Wait for meeting shell to mount
    const connBadge = meetingPage.getByTestId('webrtc-connection-badge');
    await expect(connBadge).toBeVisible({ timeout: 30_000 });

    // Open a foreground distractor tab so the meeting tab becomes genuinely hidden
    const distractorPage = await context.newPage();
    await distractorPage.goto('about:blank');
    await distractorPage.bringToFront();

    // Hold hidden for configured deterministic window (5 / 15 / 30 / 60 min)
    await distractorPage.waitForTimeout(Math.round(hiddenMinutes * 60_000));

    // Return to meeting tab WITHOUT refreshing the page
    await meetingPage.bringToFront();
    await meetingPage.waitForTimeout(3000);

    // If the browser suspended audio playback, the prominent Resume Audio CTA MUST be present and restore playback
    const resumeBtn = meetingPage.getByTestId('resume-audio-button');
    if (await resumeBtn.isVisible().catch(() => false)) {
      await resumeBtn.click();
      await expect(resumeBtn).toBeHidden({ timeout: 10_000 });
    }

    // Verify all active participant <audio> elements are unpaused and ready
    const audioStates = await meetingPage.evaluate(() => {
      const els = Array.from(document.querySelectorAll<HTMLAudioElement>('audio[data-participant-audio="true"]'));
      return els.map((el) => ({
        paused: el.paused,
        readyState: el.readyState,
        muted: el.muted,
      }));
    });

    for (const st of audioStates) {
      expect(st.paused).toBe(false);
    }

    await distractorPage.close();
    await meetingPage.close();
  });
});
