// @ts-ignore
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
// @ts-ignore
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { logger } from '../logger';

const stripQuotes = (v?: string) => (v ? v.replace(/^["']+|["']+$/g, '').trim() : '');
// Check if we have S3 env vars
const region = stripQuotes(process.env.DO_SPACES_REGION) || 'us-east-1';
const accessKeyId = stripQuotes(process.env.DO_SPACES_KEY) || '';
const secretAccessKey = stripQuotes(process.env.DO_SPACES_SECRET) || '';
const rawEndpoint = stripQuotes(process.env.DO_SPACES_ENDPOINT) || undefined;
const endpoint = rawEndpoint ? (rawEndpoint.startsWith('http') ? rawEndpoint : (rawEndpoint.includes(':') || rawEndpoint.includes('minio') ? `http://${rawEndpoint}` : `https://${rawEndpoint}`)) : undefined;
const bucket = stripQuotes(process.env.DO_SPACES_BUCKET) || '';
const forcePathStyle = process.env.S3_FORCE_PATH_STYLE === 'true';

// @ts-ignore
let s3Client: S3Client | null = null;

if (accessKeyId && secretAccessKey) {
  // @ts-ignore
  s3Client = new S3Client({
    region,
    credentials: { accessKeyId, secretAccessKey },
    ...(endpoint ? { endpoint } : {}),
    ...(forcePathStyle ? { forcePathStyle: true } : {})
  });
}

export function sanitizeDownloadFilename(title?: string | null, fallbackId?: string): string {
  const base = (title || fallbackId || 'recording')
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 100);
  const safeBase = base || 'recording';
  return safeBase.toLowerCase().endsWith('.mp4') ? safeBase : `${safeBase}.mp4`;
}

export async function generateSignedPlaybackUrl(
  storageKey: string,
  ttlSeconds = 3600,
  downloadFilename?: string
): Promise<string> {
  if (!s3Client) {
    logger.warn('S3 client not configured, falling back to public url behavior if possible');
    return '';
  }

  if (!bucket) {
    throw new Error('S3 bucket not configured');
  }

  // @ts-ignore
  const command = new GetObjectCommand({
    Bucket: bucket,
    Key: storageKey,
    ...(downloadFilename
      ? { ResponseContentDisposition: `attachment; filename="${sanitizeDownloadFilename(downloadFilename)}"` }
      : {}),
  });

  try {
    // @ts-ignore
    let signedUrl = await getSignedUrl(s3Client, command, { expiresIn: ttlSeconds });
    const publicStorageUrl = process.env.PUBLIC_STORAGE_URL || (process.env.STORAGE_PUBLIC_DOMAIN ? `https://${process.env.STORAGE_PUBLIC_DOMAIN}` : null);
    if (publicStorageUrl && signedUrl) {
      const publicBase = publicStorageUrl.replace(/\/+$/, '');
      signedUrl = signedUrl.replace(/^https?:\/\/[^\/]+/, publicBase);
    }
    return signedUrl;
  } catch (error) {
    logger.error('Failed to generate signed S3 URL', error);
    throw new Error('Could not generate playback URL');
  }
}
