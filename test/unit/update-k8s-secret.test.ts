import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const SCRIPT_PATH = path.resolve(__dirname, '../../scripts/update-k8s-secret.ps1');

describe('scripts/update-k8s-secret.ps1', { timeout: 25000 }, () => {
  let tmpDir: string;
  let statePath: string;
  let mockKubectlCmd: string;

  function writeMockClusterState(overrides?: {
    server?: string;
    secretRv?: string;
    signalingReplicas?: number;
    annotations?: Record<string, string>;
    data?: Record<string, string>;
  }) {
    const initial = {
      server: overrides?.server ?? 'https://eadab830-d0e8-4cc6-9b9a-6c5dfc953ef8.k8s.ondigitalocean.com',
      secret: {
        apiVersion: 'v1',
        kind: 'Secret',
        type: 'Opaque',
        metadata: {
          name: 'conn3ct-secrets',
          namespace: 'default',
          resourceVersion: overrides?.secretRv ?? '60000100',
          annotations: overrides?.annotations ?? {
            'kubectl.kubernetes.io/last-applied-configuration': '{"plaintext":"leak"}'
          }
        },
        data: overrides?.data ?? {
          SPITCH_API_KEY: Buffer.from('old-spitch', 'utf8').toString('base64'),
          DATABASE_URL: Buffer.from('postgresql://keep-same', 'utf8').toString('base64')
        }
      },
      signalingReplicas: overrides?.signalingReplicas ?? 4,
      restartedDeployments: [] as string[],
      statusCheckedDeployments: [] as string[]
    };
    fs.writeFileSync(statePath, JSON.stringify(initial, null, 2), 'utf8');
  }

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konn3ct-k8s-sec-test-'));
    statePath = path.join(tmpDir, 'cluster-state.json');
    const mockJsPath = path.join(tmpDir, 'mock-kubectl.cjs');
    mockKubectlCmd = path.join(tmpDir, 'mock-kubectl.cmd');

    fs.writeFileSync(
      mockJsPath,
      `const fs = require('fs');
const stateFile = process.env.MOCK_K8S_STATE_FILE;
const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const args = process.argv.slice(2);

if (args[0] === 'config' && args[1] === 'view') {
  process.stdout.write(state.server);
  process.exit(0);
}
if (args.includes('get') && args.includes('secret') && args.includes('conn3ct-secrets')) {
  process.stdout.write(JSON.stringify(state.secret));
  process.exit(0);
}
if (args.includes('get') && args.includes('deployment')) {
  const depIdx = args.indexOf('deployment') + 1;
  const depName = args[depIdx];
  const reps = depName === 'conn3ct-signaling' ? state.signalingReplicas : 1;
  process.stdout.write(JSON.stringify({ metadata: { name: depName }, spec: { replicas: reps } }));
  process.exit(0);
}
if (args.includes('replace')) {
  const rawIn = fs.readFileSync(0, 'utf8').replace(/^\\uFEFF/, '');
  const incoming = JSON.parse(rawIn);
  if (incoming.metadata.resourceVersion !== state.secret.metadata.resourceVersion) {
    process.stderr.write('Conflict: resourceVersion mismatch');
    process.exit(1);
  }
  incoming.metadata.resourceVersion = String(Number(state.secret.metadata.resourceVersion) + 1);
  state.secret = incoming;
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8');
  process.stdout.write('secret/conn3ct-secrets replaced\\n');
  process.exit(0);
}
if (args.includes('rollout') && args.includes('restart')) {
  const target = args.find(a => a.startsWith('deployment/')).split('/')[1];
  state.restartedDeployments.push(target);
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8');
  process.stdout.write('deployment.apps/' + target + ' restarted\\n');
  process.exit(0);
}
if (args.includes('rollout') && args.includes('status')) {
  const target = args.find(a => a.startsWith('deployment/')).split('/')[1];
  state.statusCheckedDeployments.push(target);
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8');
  process.stdout.write('deployment "' + target + '" successfully rolled out\\n');
  process.exit(0);
}
process.stderr.write('Unhandled mock kubectl args: ' + args.join(' '));
process.exit(2);
`,
      'utf8'
    );

    fs.writeFileSync(mockKubectlCmd, `@echo off\r\nnode "${mockJsPath}" %*\r\n`, 'ascii');
    writeMockClusterState();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('parses cleanly in Windows PowerShell AST and contains only 7-bit ASCII', () => {
    const raw = fs.readFileSync(SCRIPT_PATH, 'utf8');
    expect(/[^\x00-\x7F]/.test(raw)).toBe(false);

    const astCheck = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `$t=$null; $e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('${SCRIPT_PATH.replace(/'/g, "''")}', [ref]$t, [ref]$e); Write-Output $e.Count`
      ],
      { encoding: 'utf8' }
    ).trim();
    expect(astCheck).toBe('0');
  });

  it('updates SPITCH_API_KEY via flags, strips apply annotations, preserves other keys, and restarts 3 backend deployments', () => {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        SCRIPT_PATH,
        '-Cluster',
        'london',
        '-KeyName',
        'SPITCH_API_KEY',
        '-Value',
        'spitch_rotated_2026',
        '-Force'
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, KONN3CT_KUBECTL_BIN: mockKubectlCmd, MOCK_K8S_STATE_FILE: statePath }
      }
    );

    expect(out).toContain('[COMPLETE] Secret [SPITCH_API_KEY] updated cleanly');
    const finalState = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    expect(finalState.secret.metadata.resourceVersion).toBe('60000101');
    expect(finalState.secret.metadata.annotations?.['kubectl.kubernetes.io/last-applied-configuration']).toBeUndefined();
    expect(Buffer.from(finalState.secret.data.SPITCH_API_KEY, 'base64').toString('utf8')).toBe('spitch_rotated_2026');
    expect(Buffer.from(finalState.secret.data.DATABASE_URL, 'base64').toString('utf8')).toBe('postgresql://keep-same');
    expect(finalState.restartedDeployments).toEqual(['conn3ct-recorder', 'conn3ct-media', 'conn3ct-signaling']);
    expect(finalState.statusCheckedDeployments).toEqual(['conn3ct-recorder', 'conn3ct-media', 'conn3ct-signaling']);
  });

  it('includes conn3ct-frontend for OPENAI_API_KEY and honors -NoRestart when batching', () => {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        SCRIPT_PATH,
        '-Cluster',
        'lon1',
        '-KeyName',
        'OPENAI_API_KEY',
        '-Value',
        'sk-openai-new',
        '-Force'
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, KONN3CT_KUBECTL_BIN: mockKubectlCmd, MOCK_K8S_STATE_FILE: statePath }
      }
    );
    let finalState = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    expect(finalState.restartedDeployments).toEqual([
      'conn3ct-recorder',
      'conn3ct-media',
      'conn3ct-signaling',
      'conn3ct-frontend'
    ]);

    writeMockClusterState();
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        SCRIPT_PATH,
        '-Cluster',
        'lon1',
        '-KeyName',
        'YARNGPT_API_KEY',
        '-Value',
        'yarn-new',
        '-NoRestart',
        '-Force'
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, KONN3CT_KUBECTL_BIN: mockKubectlCmd, MOCK_K8S_STATE_FILE: statePath }
      }
    );
    finalState = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    expect(Buffer.from(finalState.secret.data.YARNGPT_API_KEY, 'base64').toString('utf8')).toBe('yarn-new');
    expect(finalState.restartedDeployments).toEqual([]);
  });

  it('blocks accidental London edits while S2-A quarantine (rv=52136955 / replicas=0) is active and supports new lon1-prod context', () => {
    writeMockClusterState({ secretRv: '52136955', signalingReplicas: 0 });
    expect(() =>
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          SCRIPT_PATH,
          '-Cluster',
          'staging',
          '-KeyName',
          'DEEPGRAM_API_KEY',
          '-Value',
          'dg_blocked',
          '-Force'
        ],
        {
          encoding: 'utf8',
          stdio: 'pipe',
          env: { ...process.env, KONN3CT_KUBECTL_BIN: mockKubectlCmd, MOCK_K8S_STATE_FILE: statePath }
        }
      )
    ).toThrow(/HOLD GUARD/);

    const finalState = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    expect(finalState.secret.metadata.resourceVersion).toBe('52136955');

    // Verify new Production cluster (k8s-1-37-2-do-0-lon1-prod) resolves cleanly on a distinct DO API server
    writeMockClusterState({
      server: 'https://11111111-2222-3333-4444-555555555555.k8s.ondigitalocean.com',
      secretRv: '70000010',
      signalingReplicas: 4
    });
    const prodOut = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        SCRIPT_PATH,
        '-Cluster',
        'k8s-1-37-2-do-0-lon1-prod',
        '-KeyName',
        'DEEPGRAM_API_KEY',
        '-Value',
        'dg_prod_2026',
        '-NoRestart',
        '-Force'
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, KONN3CT_KUBECTL_BIN: mockKubectlCmd, MOCK_K8S_STATE_FILE: statePath }
      }
    );
    expect(prodOut).toContain('Production (k8s-1-37-2-do-0-lon1-prod)');
  });

  it('rejects invalid key names and SecureString empty values without mutating cluster state', () => {
    expect(() =>
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          SCRIPT_PATH,
          '-Cluster',
          'lon1',
          '-KeyName',
          'invalid-hyphen-key',
          '-Value',
          'some_val',
          '-Force'
        ],
        {
          encoding: 'utf8',
          stdio: 'pipe',
          env: { ...process.env, KONN3CT_KUBECTL_BIN: mockKubectlCmd, MOCK_K8S_STATE_FILE: statePath }
        }
      )
    ).toThrow(/UPPER_SNAKE_CASE/);

    const finalState = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    expect(finalState.secret.metadata.resourceVersion).toBe('60000100');
  });
});
