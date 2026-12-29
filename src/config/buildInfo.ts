import fs from 'fs';
import path from 'path';

export interface BuildIdentity {
  service: string;
  version: string;
  commitSha: string | null;
  shortSha: string | null;
  buildId: string | null;
  builtAt: string | null;
  environment: string;
}

const SHA_HEX_RE = /^[0-9a-f]{7,40}$/i;

function normalizeSha(raw: string | undefined | null): string | null {
  const trimmed = (raw || '').trim();
  if (!trimmed || trimmed.toLowerCase() === 'unknown' || trimmed.toLowerCase() === 'unspecified') {
    return null;
  }
  return SHA_HEX_RE.test(trimmed) ? trimmed.toLowerCase() : null;
}

function readGitHeadSha(startDir: string): string | null {
  let dir = startDir;
  for (let depth = 0; depth < 5; depth++) {
    const gitDir = path.join(dir, '.git');
    try {
      if (fs.existsSync(gitDir)) {
        const stat = fs.statSync(gitDir);
        let resolvedGitDir = gitDir;
        if (stat.isFile()) {
          const pointer = fs.readFileSync(gitDir, 'utf8').trim();
          const m = pointer.match(/^gitdir:\s*(.+)$/i);
          if (m) {
            resolvedGitDir = path.resolve(dir, m[1].trim());
          }
        }
        const headPath = path.join(resolvedGitDir, 'HEAD');
        if (!fs.existsSync(headPath)) return null;
        const headContent = fs.readFileSync(headPath, 'utf8').trim();
        if (headContent.startsWith('ref:')) {
          const refRel = headContent.slice(4).trim();
          const refPath = path.join(resolvedGitDir, refRel);
          if (fs.existsSync(refPath)) {
            return normalizeSha(fs.readFileSync(refPath, 'utf8'));
          }
          const packedRefsPath = path.join(resolvedGitDir, 'packed-refs');
          if (fs.existsSync(packedRefsPath)) {
            const lines = fs.readFileSync(packedRefsPath, 'utf8').split(/\r?\n/);
            for (const line of lines) {
              if (!line || line.startsWith('#') || line.startsWith('^')) continue;
              const [sha, ref] = line.trim().split(/\s+/);
              if (ref === refRel) return normalizeSha(sha);
            }
          }
          return null;
        }
        return normalizeSha(headContent);
      }
    } catch {
      return null;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function readPackageVersion(): string {
  try {
    const pkgPath = path.resolve(__dirname, '../../package.json');
    if (fs.existsSync(pkgPath)) {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (typeof parsed?.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim();
      }
    }
  } catch {
    // ignore
  }
  return '1.0.0';
}

let cachedBuildInfo: BuildIdentity | null = null;

export function resetBuildInfoCacheForTests(): void {
  cachedBuildInfo = null;
}

export function getBuildInfo(): BuildIdentity {
  if (cachedBuildInfo) return cachedBuildInfo;

  const envSha =
    normalizeSha(process.env.COMMIT_SHA) ||
    normalizeSha(process.env.GIT_SHA) ||
    normalizeSha(process.env.BUILD_SHA) ||
    normalizeSha(process.env.VERIFIED_SHA) ||
    normalizeSha(process.env.GITHUB_SHA);

  const commitSha = envSha || readGitHeadSha(process.cwd());
  const shortSha = commitSha ? commitSha.slice(0, 7) : null;
  const rawBuildId = (process.env.BUILD_ID || process.env.RELEASE_VERSION || '').trim();
  const buildId = rawBuildId || shortSha;
  const builtAt = (process.env.BUILD_TIMESTAMP || process.env.BUILT_AT || '').trim() || null;

  cachedBuildInfo = {
    service: 'conn3ct-backend',
    version: readPackageVersion(),
    commitSha,
    shortSha,
    buildId,
    builtAt,
    environment: (process.env.APP_ENV || process.env.NODE_ENV || 'development').trim(),
  };

  return cachedBuildInfo;
}

export function applyBuildIdentityHeaders(setHeader: (name: string, value: string) => void): BuildIdentity {
  const info = getBuildInfo();
  if (info.commitSha) {
    setHeader('X-Commit-Sha', info.commitSha);
  }
  if (info.buildId) {
    setHeader('X-Build-Id', info.buildId);
  }
  if (info.version) {
    setHeader('X-App-Version', info.version);
  }
  return info;
}
