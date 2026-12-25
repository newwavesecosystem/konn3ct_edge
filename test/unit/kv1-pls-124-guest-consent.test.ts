import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('KV1-PLS-124 — Explicit Unchecked-by-Default Guest Account-Creation Consent (Web & Mobile)', () => {
  it('Web pre-join page defaults autoCreateAccount to false and renders unchecked consent checkbox (AC-GWT-01)', () => {
    const webJoinSrc = fs.readFileSync(
      path.resolve(__dirname, '../../frontend/app/join/[roomSlug]/page.tsx'),
      'utf8'
    );
    expect(webJoinSrc).toContain('const [autoCreateAccount, setAutoCreateAccount] = useState(false);');
    expect(webJoinSrc).toContain('id="join-auto-create-account"');
    expect(webJoinSrc).toContain('auto_create_account: hideSignupButton ? false : autoCreateAccount');
  });

  it('Mobile GuestJoinScreen defaults autoCreateAccount to false and renders explicit consent checkbox (AC-GWT-01)', () => {
    const mobileGuestSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/GuestJoinScreen.tsx'),
      'utf8'
    );
    expect(mobileGuestSrc).toContain('const [autoCreateAccount, setAutoCreateAccount] = useState(false);');
    expect(mobileGuestSrc).toContain('testID="guest-auto-create-account-checkbox"');
    expect(mobileGuestSrc).toContain('Create a Konn3ct account for me automatically using my name and email.');
    expect(mobileGuestSrc).toContain('const explicitOptIn = !authUser && Boolean(autoCreateAccount);');
  });

  it('Mobile edgeApi and rooms API explicitly forward auto_create_account defaulting to false (AC-GWT-02)', () => {
    const roomsSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/api/rooms.ts'),
      'utf8'
    );
    const edgeApiSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/api/edgeApi.ts'),
      'utf8'
    );
    expect(roomsSrc).toContain('autoCreateAccount: boolean = false');
    expect(roomsSrc).toContain('auto_create_account: Boolean(autoCreateAccount)');
    expect(edgeApiSrc).toContain('autoCreateAccount: boolean = false');
    expect(edgeApiSrc).toContain('joinRoomKv4(roomId, finalName, finalEmail, cam, mic, autoCreateAccount)');
  });
});
