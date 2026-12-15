import Transport, { TransportStreamOptions } from 'winston-transport';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import crypto from 'crypto';
import { scrubPii } from './piiScrubber';
const uuidv4 = () => crypto.randomUUID();

export interface S3TransportOptions extends TransportStreamOptions {
  bucketName?: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  endpoint?: string;
  batchSize?: number;
  batchIntervalMs?: number;
}

function cleanEnvValue(val?: string): string | undefined {
  if (!val) return undefined;
  const cleaned = val.replace(/^["']+|["']+$/g, '').trim();
  return cleaned || undefined;
}

export class S3Transport extends Transport {
  private s3Client: S3Client | null = null;
  private bucketName: string | null = null;
  private logBuffer: any[] = [];
  private batchSize: number;
  private batchIntervalMs: number;
  private flushTimer: NodeJS.Timeout | null = null;
  private podId: string;
  private isFlushing = false;
  private nextRetryAt = 0;

  constructor(opts: S3TransportOptions = {}) {
    super(opts);
    
    this.batchSize = opts.batchSize || 100;
    this.batchIntervalMs = opts.batchIntervalMs || 60000;
    this.podId = process.env.POD_ID || 'pod-' + uuidv4();

    const bucket = cleanEnvValue(opts.bucketName || process.env.TELEMETRY_S3_BUCKET_NAME) || 'konn3ct-telemetry';
    const region = cleanEnvValue(opts.region || process.env.DO_SPACES_REGION) || 'nyc3';
    const accessKeyId = cleanEnvValue(opts.accessKeyId || process.env.DO_SPACES_KEY);
    const secretAccessKey = cleanEnvValue(opts.secretAccessKey || process.env.DO_SPACES_SECRET);
    const rawEndpoint = cleanEnvValue(opts.endpoint || process.env.DO_SPACES_ENDPOINT);
    const endpoint = rawEndpoint
      ? (rawEndpoint.startsWith('http') ? rawEndpoint : `https://${rawEndpoint}`)
      : undefined;

    if (bucket && accessKeyId && secretAccessKey) {
      try {
        this.bucketName = bucket;
        this.s3Client = new S3Client({
          region,
          endpoint,
          credentials: {
            accessKeyId,
            secretAccessKey
          },
          forcePathStyle: cleanEnvValue(process.env.S3_FORCE_PATH_STYLE)?.toLowerCase() === 'true',
        });
        
        this.startFlushTimer();
      } catch (err) {
        console.warn('[Logger] Failed to initialize S3 Telemetry client; disabling S3 transport:', err);
        this.s3Client = null;
      }
    } else {
      console.warn('[Logger] S3 Telemetry disabled due to missing configuration');
    }
  }

  private startFlushTimer() {
    this.flushTimer = setInterval(() => {
      this.flush().catch(err => console.error('[Logger] S3 flush error:', err));
    }, this.batchIntervalMs);
    if (this.flushTimer.unref) {
      this.flushTimer.unref();
    }
  }

  async flush() {
    if (this.isFlushing || this.logBuffer.length === 0 || !this.s3Client || !this.bucketName) return;
    if (Date.now() < this.nextRetryAt) return;

    this.isFlushing = true;
    const logsToUpload = this.logBuffer.splice(0, 500);

    try {
      const jsonl = logsToUpload.map(log => JSON.stringify(log)).join('\n');
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const key = `telemetry/${this.podId}/${timestamp}-${uuidv4()}.jsonl`;

      await this.s3Client.send(new PutObjectCommand({
        Bucket: this.bucketName,
        Key: key,
        Body: jsonl,
        ContentType: 'application/jsonx-lines',
        Tagging: `retention-days=${Math.min(30, Math.max(14, parseInt(process.env.DIAGNOSTIC_RETENTION_DAYS || '30', 10) || 30))}&classification=rtc-diagnostics`,
      }));
    } catch (err) {
      console.error('[Logger] Failed to upload telemetry to S3:', err);
      // Back off for 30s on failure so we never spin in a tight JSON.stringify/GC loop on every log call
      this.nextRetryAt = Date.now() + 30000;
      if (this.logBuffer.length < 500) {
        const remainingCapacity = 500 - this.logBuffer.length;
        this.logBuffer.unshift(...logsToUpload.slice(-remainingCapacity));
      }
    } finally {
      this.isFlushing = false;
    }
  }

  log(info: any, callback: () => void) {
    if (this.s3Client) {
      if (this.logBuffer.length >= 500) {
        this.logBuffer.shift();
      }
      this.logBuffer.push(scrubPii({ ...info, podId: this.podId, timestamp: new Date().toISOString() }));
      if (this.logBuffer.length >= this.batchSize && !this.isFlushing && Date.now() >= this.nextRetryAt) {
        this.flush().catch(() => {});
      }
    }
    callback();
  }
}
