import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const mobileRoot = path.resolve(__dirname, '../../konn3ct-mobile');

describe('Mobile Deep-Link & Lobby Handoff — No Spurious "Leave meeting?" Prompt', () => {
  it('guards LobbyScreen handoffToMeeting so navigation.replace("Meeting") can never fire twice', () => {
    const lobbySrc = fs.readFileSync(path.join(mobileRoot, 'src/screens/LobbyScreen.tsx'), 'utf8');

    expect(lobbySrc).toContain('let hasNavigatedToMeeting = false;');
    expect(lobbySrc).toContain('if (hasNavigatedToMeeting || !isMountedRef.current) return;');
    expect(lobbySrc).toContain('hasNavigatedToMeeting = true;');
    expect(lobbySrc).toContain('clearTimeout(handoffTimer)');

    // Both onSessionStatusChange('active') and initialStatus === 'active' route through handoffToMeeting
    const replaceMatches = lobbySrc.match(/navigation\.replace\(meetingRoute/g) || [];
    expect(replaceMatches.length).toBe(1);
  });

  it('deduplicates rapid deep-link URL events and skips re-navigation when already in the same Meeting or Lobby', () => {
    const appSrc = fs.readFileSync(path.join(mobileRoot, 'App.tsx'), 'utf8');

    expect(appSrc).toContain('lastHandledDeepLinkRef');
    expect(appSrc).toContain("['Meeting', 'GuestMeeting', 'Lobby', 'GuestLobby'].includes(currentRoute.name)");
    expect(appSrc).toContain('currentRoomId === incomingRoomId');
  });
});
