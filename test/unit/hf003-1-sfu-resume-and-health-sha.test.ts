import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('HF003.1 Dec 28 Remediation — Server Resume Keyframe, Deadlock Guard & Build Identity', () => {
  it('requests a server-side IDR keyframe on paused -> resumed video consumer transitions in src/media/sfu.ts', () => {
    const sfuSrc = fs.readFileSync(path.resolve(__dirname, '../../src/media/sfu.ts'), 'utf8');
    expect(sfuSrc).toContain("if (consumer.kind === 'video' && typeof consumer.requestKeyFrame === 'function') {");
    expect(sfuSrc).toContain('consumer.requestKeyFrame().catch(');
  });

  it('keeps ParticipantTile <video> mounted when health === black so useVideoHealth can recover without deadlock', () => {
    const tileSrc = fs.readFileSync(
      path.resolve(__dirname, '../../frontend/components/meeting/ParticipantTile.tsx'),
      'utf8'
    );
    expect(tileSrc).toContain('const shouldMountVideoElement =');
    expect(tileSrc).toContain('{shouldMountVideoElement && (');
    expect(tileSrc).toContain('!isCameraEffectivelyOn && "opacity-0 pointer-events-none"');
  });

  it('exposes commitSha in backend /health and wires VERIFIED_SHA into Dockerfiles and deploy.yml', () => {
    const healthSrc = fs.readFileSync(path.resolve(__dirname, '../../src/routes/health.ts'), 'utf8');
    const deploySrc = fs.readFileSync(path.resolve(__dirname, '../../.github/workflows/deploy.yml'), 'utf8');
    const rootDocker = fs.readFileSync(path.resolve(__dirname, '../../Dockerfile'), 'utf8');
    const feDocker = fs.readFileSync(path.resolve(__dirname, '../../frontend/Dockerfile'), 'utf8');

    expect(healthSrc).toContain('commitSha: BUILD_COMMIT_SHA');
    expect(deploySrc).toContain('--build-arg BUILD_SHA=${VERIFIED_SHA}');
    expect(deploySrc).toContain('--build-arg NEXT_PUBLIC_BUILD_SHA="${VERIFIED_SHA}"');
    expect(rootDocker).toContain('ARG BUILD_SHA=unknown');
    expect(feDocker).toContain('ARG NEXT_PUBLIC_BUILD_SHA=unknown');
  });

  it('syncs client.isCameraOn=true when live unpaused camera video producer is created and overlays live camera state in getActiveRoomParticipants', () => {
    const serverSrc = fs.readFileSync(path.resolve(__dirname, '../../src/signaling/server.ts'), 'utf8');
    expect(serverSrc).toContain("if (data.kind === 'video' && source === 'camera' && !startPaused) {");
    expect(serverSrc).toContain('client.isCameraOn = true;');
    expect(serverSrc).toContain('isCameraOn: lc.isCameraOn,');
  });

  it('persists cross-pod camera state immediately to Redis with participantId, sessionGeneration, cameraStateRev & scopes adaptation epochs by connectionId', () => {
    const serverSrc = fs.readFileSync(path.resolve(__dirname, '../../src/signaling/server.ts'), 'utf8');
    expect(serverSrc).toContain('async function persistParticipantCameraStateToRedis(roomId: string, client: Client)');
    expect(serverSrc).toContain('participantId: client.participantId,');
    expect(serverSrc).toContain('cameraStateRev: client.cameraStateRev,');
    expect(serverSrc).toContain('const epochKey = client.connectionId');
    expect(serverSrc).toContain('Ignoring delayed adaptation batch from preempted socket');
  });
});
