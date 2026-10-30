import { defineConfig } from 'vitest/config';
import path from 'path';
import fs from 'fs';

const resolveFrontendOrRoot = (pkgPath: string, fallbackPath?: string) => {
  const frontendCandidate = path.resolve(__dirname, './frontend/node_modules', pkgPath);
  if (fs.existsSync(frontendCandidate)) return frontendCandidate;
  const rootCandidate = path.resolve(__dirname, './node_modules', pkgPath);
  if (fs.existsSync(rootCandidate)) return rootCandidate;
  return fallbackPath || frontendCandidate;
};

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './frontend'),
      'react': resolveFrontendOrRoot('react'),
      'react-dom': resolveFrontendOrRoot('react-dom'),
      '@testing-library/react': resolveFrontendOrRoot('@testing-library/react'),
      '@mediapipe/tasks-vision': resolveFrontendOrRoot(
        '@mediapipe/tasks-vision',
        path.resolve(__dirname, './test/mocks/mediapipe-tasks-vision.ts')
      ),
      'mediasoup-client': resolveFrontendOrRoot(
        'mediasoup-client',
        path.resolve(__dirname, './test/mocks/mediasoup-client.ts')
      ),
    }
  },
  test: {
    globals: true,
    environment: 'node',
    fileParallelism: false,
    pool: 'forks',
    forks: {
      singleFork: true,
    },
    setupFiles: ['./src/__tests__/setup.ts', './test/setup.ts'],
    exclude: [
      '**/node_modules/**', 
      '**/dist/**', 
      '**/.next/**', 
      '**/frontend/e2e/**', 
      '**/*.spec.ts', // Playwright tests use spec.ts, Vitest will use test.ts
      'test/unit/StageView.test.tsx',
      'test/unit/ai-panel.test.tsx',
      'test/unit/participant-tile.test.ts',
      'test/unit/webrtc.test.ts',
      'test/unit/mute-latency.test.ts',
      'test/unit/scale.test.ts',
      'test/unit/action-lifecycle.test.ts',
      'test/unit/video-processor.test.ts'
    ],
    include: ['test/**/*.test.{ts,tsx}', 'src/__tests__/**/*.test.{ts,tsx}'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      all: true,
      include: [
        'src/signaling/server.ts',
        'frontend/lib/meeting-context.tsx',
        'frontend/components/meeting/ParticipantTile.tsx',
        'frontend/lib/webrtc.ts',
        'frontend/lib/video-processor.ts',
        'frontend/lib/api-client.ts',
        'src/media/sfu.ts',
        'src/routes/auth.ts',
        'src/routes/scheduling.ts'
      ]
    },
  },
});
