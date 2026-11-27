import winston from 'winston';
import path from 'path';
import { S3Transport } from './logger/s3Transport';

const s3Transport = new S3Transport();

const transports: winston.transport[] = [
  new winston.transports.Console({
    format: process.env.NODE_ENV === 'production' 
      ? winston.format.json()
      : winston.format.combine(
          winston.format.colorize(),
          winston.format.simple()
        )
  }),
  s3Transport
];

if ((process.env.NODE_ENV !== 'test' && process.env.NODE_ENV !== 'production') || process.env.LOG_FILE) {
  try {
    const logFilePath = process.env.LOG_FILE || path.resolve(process.cwd(), 'backend.log');
    transports.push(new winston.transports.File({ filename: logFilePath }));
  } catch (err) {
    console.warn('[Logger] Failed to initialize File transport:', err);
  }
}

export const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  defaultMeta: { service: 'conn3ct-backend' },
  transports
});

// Force flush on termination
const gracefulShutdown = async () => {
  console.log('[Logger] Shutting down, flushing logs to S3...');
  await s3Transport.flush();
  process.exit(0);
};

function isTransientRedisError(err: any): boolean {
  if (!err) return false;
  const name = String(err.name || '');
  const code = String(err.code || '');
  const msg = String(err.message || '');
  return (
    name === 'AbortError' ||
    name === 'MaxRetriesPerRequestError' ||
    code === 'ECONNRESET' ||
    code === 'ECONNREFUSED' ||
    code === 'ETIMEDOUT' ||
    msg.includes('Command aborted due to connection close') ||
    msg.includes('Reached the max retries per request limit')
  );
}

if (process.env.NODE_ENV !== 'test') {
  process.on('SIGTERM', gracefulShutdown);
  process.on('SIGINT', gracefulShutdown);
  process.on('unhandledRejection', (reason: any) => {
    logger.error('Unhandled Promise Rejection', {
      message: reason?.message || String(reason),
      stack: reason?.stack,
    });
  });
  process.on('uncaughtException', async (err) => {
    if (isTransientRedisError(err)) {
      logger.error('Transient Redis error caught at process boundary (continuing without exit)', {
        name: err?.name,
        code: (err as any)?.code,
        message: err?.message,
        stack: err?.stack,
      });
      return;
    }
    logger.error('Uncaught Exception', { message: err.message, stack: err.stack });
    await s3Transport.flush();
    process.exit(1);
  });
}

export default logger;
