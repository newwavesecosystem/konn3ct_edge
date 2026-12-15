import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('Cross-Device Camera Aspect Ratio Preservation (Web + Mobile)', () => {
  it('uses objectFit="contain" with dark backdrop on Mobile local & remote camera RTCView tiles', () => {
    const mobileScreen = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/screens/MeetingScreen.tsx'),
      'utf8'
    );
    expect(mobileScreen).toContain('key={`local-cam-${cameraKey}-${localStream!.id}`}');
    expect(mobileScreen).toContain('key={`remote-video-${p.userId}-${p.stream!.id}-${mediaRecoveryKey}`}');

    // Verify both local and remote camera tiles use objectFit="contain"
    const localBlock = mobileScreen.slice(
      mobileScreen.indexOf('key={`local-cam-${cameraKey}-${localStream!.id}`}'),
      mobileScreen.indexOf('key={`local-cam-${cameraKey}-${localStream!.id}`}') + 350
    );
    expect(localBlock).toContain('objectFit="contain"');

    const remoteBlock = mobileScreen.slice(
      mobileScreen.indexOf('key={`remote-video-${p.userId}-${p.stream!.id}-${mediaRecoveryKey}`}'),
      mobileScreen.indexOf('key={`remote-video-${p.userId}-${p.stream!.id}-${mediaRecoveryKey}`}') + 350
    );
    expect(remoteBlock).toContain('objectFit="contain"');
  });

  it('wires computeVideoFitMode and per-tile Show full video / Crop to fill toggle in Web ParticipantTile', () => {
    const tileSrc = fs.readFileSync(
      path.resolve(__dirname, '../../frontend/components/meeting/ParticipantTile.tsx'),
      'utf8'
    );
    expect(tileSrc).toContain('computeVideoFitMode');
    expect(tileSrc).toContain('onLoadedMetadata={(e) => syncVideoDimensions(e.currentTarget)}');
    expect(tileSrc).toContain('Crop to fill tile');
    expect(tileSrc).toContain('Show full video');
  });
});
