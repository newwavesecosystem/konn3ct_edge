import { Producer, Router, PlainTransport, Consumer } from 'mediasoup/node/lib/types';
import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import dgram from 'dgram';
import { DeepgramClient } from '@deepgram/sdk';
import { logger } from '../logger';
import { db } from '../db';
import { redis } from '../redis';
import { EventEmitter } from 'events';
import WebSocket from 'ws';

const deepgramApiKey = process.env.DEEPGRAM_API_KEY;
const deepgram = deepgramApiKey ? new DeepgramClient({ apiKey: deepgramApiKey }) : null;
const SPITCH_BASE_URL = (process.env.SPITCH_API_URL || 'https://api.spitch.app/v1').replace(/\/+$/, '');

// Emitter to broadcast captions back to server.ts / media-server.ts
export const transcriberEvents = new EventEmitter();

// 4-digit port range for internal loopback RTP/RTCP
const TRANSCRIBER_MIN_PORT = 6500;
const TRANSCRIBER_MAX_PORT = 7500;
let currentPort = TRANSCRIBER_MIN_PORT;
const reservedPorts = new Set<number>();

async function isUdpPortAvailable(port: number): Promise<boolean> {
  if (reservedPorts.has(port)) return false;
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    socket.once('error', () => resolve(false));
    socket.bind(port, '127.0.0.1', () => {
      socket.close(() => resolve(true));
    });
  });
}

async function getGuaranteedFreePortPair(): Promise<{ rtpPort: number; rtcpPort: number }> {
  for (let attempt = 0; attempt < 500; attempt++) {
    const rtp = currentPort;
    const rtcp = currentPort + 1;
    currentPort += 2;
    if (currentPort > TRANSCRIBER_MAX_PORT - 2) {
      currentPort = TRANSCRIBER_MIN_PORT;
    }

    if (reservedPorts.has(rtp) || reservedPorts.has(rtcp)) {
      continue;
    }

    const [rtpOk, rtcpOk] = await Promise.all([
      isUdpPortAvailable(rtp),
      isUdpPortAvailable(rtcp)
    ]);

    if (rtpOk && rtcpOk && !reservedPorts.has(rtp) && !reservedPorts.has(rtcp)) {
      reservedPorts.add(rtp);
      reservedPorts.add(rtcp);
      return { rtpPort: rtp, rtcpPort: rtcp };
    }
  }

  // Fallback to OS assigned ephemeral port if range is saturated
  return new Promise((resolve, reject) => {
    const s1 = dgram.createSocket('udp4');
    s1.bind(0, '127.0.0.1', () => {
      const p1 = s1.address().port;
      s1.close(() => {
        const s2 = dgram.createSocket('udp4');
        s2.bind(0, '127.0.0.1', () => {
          const p2 = s2.address().port;
          s2.close(() => {
            reservedPorts.add(p1);
            reservedPorts.add(p2);
            resolve({ rtpPort: p1, rtcpPort: p2 });
          });
        });
        s2.once('error', reject);
      });
    });
    s1.once('error', reject);
  });
}

interface TranscriberSession {
  producerId: string;
  producer: Producer;
  router: Router;
  roomId: string;
  userId: string;
  userName: string;
  clientData?: { isBot?: boolean; role?: string };
  dgLanguage: string;
  rtpPort: number;
  rtcpPort: number;
  consumer: Consumer;
  plainTransport: PlainTransport;
  ffmpegProcess: ChildProcessWithoutNullStreams;
  dgSocket?: WebSocket;
  gracePeriodTimer?: NodeJS.Timeout;
  keepAliveInterval?: NodeJS.Timeout;
  pingInterval?: NodeJS.Timeout;
  cleanup: () => void;
  isPaused: boolean;
}

// Map producerId -> active/warm transcriber session
const activeSessions = new Map<string, TranscriberSession>();
// Prevent concurrent duplicate startTranscription runs for the same producerId or user
const startingProducers = new Set<string>();
const startingUserProducers = new Map<string, string>();
// Per-user spoken language preference ("multi", "en", "fr", "es", "de", "zh", "yo", "ig", "ha", etc.)
const userSpokenLanguages = new Map<string, string>();

export const SUPPORTED_DG_SINGLE_LANGS = new Set([
  // Core & Global Deepgram Nova-3 General languages
  'en', 'fr', 'es', 'de', 'zh', 'pt', 'it', 'nl', 'ja', 'ko', 'ru', 'tr', 'pl', 'uk',
  'sv', 'da', 'no', 'fi', 'id', 'ar',
  // Additional Deepgram Nova-3 General languages
  'bg', 'ca', 'cs', 'el', 'et', 'hu', 'lt', 'lv', 'ms', 'ro', 'sk', 'th', 'vi',
  'be', 'bs', 'hr', 'sr', 'tl',
  // Indian Official & Regional Languages supported by Deepgram Nova-3
  'hi', 'ta', 'te', 'kn', 'ml', 'bn', 'mr', 'gu', 'pa', 'ur',
]);

// Regional locale variants explicitly supported by Deepgram Nova-3
const SUPPORTED_DG_REGIONAL_LANGS: Record<string, string> = {
  'en-in': 'en-IN',
  'en-us': 'en-US',
  'en-gb': 'en-GB',
  'en-au': 'en-AU',
  'en-nz': 'en-NZ',
  'es-419': 'es-419',
  'fr-ca': 'fr-CA',
  'de-ch': 'de-CH',
  'nl-be': 'nl-BE',
  'pt-br': 'pt-BR',
  'pt-pt': 'pt-PT',
  'da-dk': 'da-DK',
  'ko-kr': 'ko-KR',
  'sv-se': 'sv-SE',
  'th-th': 'th-TH',
  'gu-in': 'gu-IN',
  'pa-in': 'pa-IN',
};

const NIGERIAN_SPITCH_LANGS = new Set(['yo', 'ig', 'ha']);

export function resolveTranscriberLanguage(rawLang?: string | null): string {
  if (!rawLang) return 'multi';
  const clean = rawLang.trim().toLowerCase();
  if (clean === 'auto' || clean === 'multi' || clean === 'original') {
    return 'multi';
  }
  if (SUPPORTED_DG_REGIONAL_LANGS[clean]) {
    return SUPPORTED_DG_REGIONAL_LANGS[clean];
  }
  const nameMap: Record<string, string> = {
    yoruba: 'yo',
    igbo: 'ig',
    hausa: 'ha',
    english: 'en',
    'english (india)': 'en-IN',
    hindi: 'hi',
    tamil: 'ta',
    telugu: 'te',
    kannada: 'kn',
    malayalam: 'ml',
    bengali: 'bn',
    marathi: 'mr',
    gujarati: 'gu',
    punjabi: 'pa',
    urdu: 'ur',
    french: 'fr',
    spanish: 'es',
    german: 'de',
    chinese: 'zh',
    arabic: 'ar',
    portuguese: 'pt',
    italian: 'it',
    dutch: 'nl',
    japanese: 'ja',
    korean: 'ko',
    russian: 'ru',
    turkish: 'tr',
    polish: 'pl',
    ukrainian: 'uk',
    swedish: 'sv',
    danish: 'da',
    norwegian: 'no',
    finnish: 'fi',
    indonesian: 'id',
    bulgarian: 'bg',
    catalan: 'ca',
    czech: 'cs',
    greek: 'el',
    estonian: 'et',
    hungarian: 'hu',
    lithuanian: 'lt',
    latvian: 'lv',
    malay: 'ms',
    romanian: 'ro',
    slovak: 'sk',
    thai: 'th',
    vietnamese: 'vi',
    belarusian: 'be',
    bosnian: 'bs',
    croatian: 'hr',
    serbian: 'sr',
    tagalog: 'tl',
  };
  if (nameMap[clean]) return nameMap[clean];
  const base = clean.split('-')[0];
  if (NIGERIAN_SPITCH_LANGS.has(base)) {
    return base;
  }
  if (SUPPORTED_DG_SINGLE_LANGS.has(base)) {
    return base;
  }
  return 'multi';
}

/**
 * Wraps raw 16-bit mono PCM audio bytes in a standard 44-byte RIFF/WAV header.
 */
function pcm16MonoToWavBuffer(pcmBuffer: Buffer, sampleRate = 16000): Buffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = pcmBuffer.length;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, pcmBuffer]);
}

/**
 * Calculates the Root-Mean-Square (RMS) amplitude of a 16-bit signed little-endian PCM buffer.
 */
function computePcm16Rms(pcmBuf: Buffer): number {
  const sampleCount = Math.floor(pcmBuf.length / 2);
  if (sampleCount === 0) return 0;
  let sumSquares = 0;
  const step = Math.max(1, Math.floor(sampleCount / 400));
  let counted = 0;
  for (let i = 0; i < sampleCount; i += step) {
    const sample = pcmBuf.readInt16LE(i * 2);
    sumSquares += sample * sample;
    counted++;
  }
  return counted > 0 ? Math.sqrt(sumSquares / counted) : 0;
}

/**
 * Sends a 16kHz mono WAV segment to Spitch STT (`POST https://api.spitch.app/v1/transcriptions`)
 * for Yoruba (`yo`), Igbo (`ig`), or Hausa (`ha`) transcription.
 */
async function transcribeWavViaSpitch(wavBuffer: Buffer, language: string): Promise<string | null> {
  const spitchApiKey = process.env.SPITCH_API_KEY;
  if (!spitchApiKey || wavBuffer.length <= 44) return null;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 6500);

  try {
    const formData = new FormData();
    const audioBlob = new Blob([new Uint8Array(wavBuffer)], { type: 'audio/wav' });
    formData.append('content', audioBlob, `segment_${Date.now()}.wav`);
    formData.append('language', language);

    const res = await fetch(`${SPITCH_BASE_URL}/transcriptions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${spitchApiKey}`,
      },
      body: formData,
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`Spitch STT HTTP ${res.status}`);
    }

    const data: any = await res.json();
    const text = String(data?.text || data?.transcript || '').trim();
    return text || null;
  } catch (err: any) {
    logger.warn(`[SPITCH-STT] Transcription warning (${language}): ${err?.message || err}`);
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function updateUserSpokenLanguage(roomId: string, userId: string, spokenLanguage: string) {
  const userKey = `${roomId}:${userId}`;
  const resolvedLang = resolveTranscriberLanguage(spokenLanguage);
  userSpokenLanguages.set(userKey, resolvedLang);

  for (const session of activeSessions.values()) {
    if (session.roomId === roomId && session.userId === userId) {
      if (session.dgLanguage !== resolvedLang) {
        logger.info(`[TRANSCRIBER] User ${userId} changed spoken language from '${session.dgLanguage}' to '${resolvedLang}'; restarting session`);
        const { producer, router, userName, clientData, isPaused } = session;
        session.cleanup();
        if (!producer.closed && !router.closed && !isPaused && !producer.paused) {
          await startTranscription(producer, router, roomId, userId, userName, clientData);
        }
      }
      break;
    }
  }
}

export async function startTranscription(
  producer: Producer,
  router: Router,
  roomId: string,
  userId: string,
  userName: string,
  clientData?: { isBot?: boolean; role?: string }
) {
  if (!producer || producer.closed) return;
  const userKey = `${roomId}:${userId}`;

  // If a warm session already exists, resume it immediately
  const existingSession = activeSessions.get(producer.id);
  if (existingSession) {
    if (existingSession.gracePeriodTimer) {
      clearTimeout(existingSession.gracePeriodTimer);
      existingSession.gracePeriodTimer = undefined;
    }
    if (existingSession.isPaused && !existingSession.consumer.closed) {
      try {
        await existingSession.consumer.resume();
        existingSession.isPaused = false;
        logger.info(`[TRANSCRIBER] Resumed warm transcription session for user ${userId} in room ${roomId}`);
        return;
      } catch (err) {
        logger.warn(`[TRANSCRIBER] Failed to resume warm consumer, rebuilding:`, err);
        existingSession.cleanup();
      }
    } else {
      return;
    }
  }

  // Guard against concurrent startTranscription calls for the same producer (e.g. produce + mute_state race)
  if (startingProducers.has(producer.id)) {
    logger.info(`[TRANSCRIBER] startTranscription already in progress for producer ${producer.id} (user ${userId}), skipping duplicate call`);
    return;
  }

  // Clean up any stale session for the same user in the same room (e.g. after mic track replacement / reconnect)
  for (const [oldPid, oldSession] of activeSessions.entries()) {
    if (oldPid !== producer.id && oldSession.roomId === roomId && oldSession.userId === userId) {
      logger.info(`[TRANSCRIBER] Cleaning up superseded session ${oldPid} for user ${userId} in room ${roomId}`);
      oldSession.cleanup();
    }
  }

  startingProducers.add(producer.id);
  startingUserProducers.set(userKey, producer.id);
  let rtpPort = 0;
  let rtcpPort = 0;

  try {
    logger.info(`[TRANSCRIBER] startTranscription called for user ${userId} in room ${roomId}`);
    
    const isBot = clientData?.isBot || clientData?.role === 'bot' || clientData?.role === 'recorder';
    const isLoadTestMode = process.env.LOAD_TEST_MODE === 'true';
    const disableForBots = process.env.DISABLE_TRANSCRIPTION_FOR_BOTS === 'true';

    if ((isBot || isLoadTestMode) && disableForBots) {
      logger.info(`[TRANSCRIBER] transcription_skipped_for_bot: user ${userId}`);
      return;
    }

    const room = await db.room.findFirst({
      where: { OR: [{ id: roomId }, { slug: roomId }] }
    });

    if (room && room.captionsEnabled === false) {
      logger.info(`[TRANSCRIBER] caption_disabled_no_connection: room ${roomId}`);
      return;
    }

    // Resolve user's spoken language preference ('yo', 'ig', 'ha' -> Spitch STT; others -> Deepgram Nova-2)
    let storedLang = userSpokenLanguages.get(userKey);
    if (!storedLang) {
      try {
        const redisSpoken = await redis.hget(`room:${roomId}:spoken_languages`, userId);
        if (redisSpoken) {
          storedLang = resolveTranscriberLanguage(redisSpoken);
          userSpokenLanguages.set(userKey, storedLang);
        }
      } catch {}
    }
    const dgLanguage = resolveTranscriberLanguage(storedLang);
    const useSpitchStt = NIGERIAN_SPITCH_LANGS.has(dgLanguage) && Boolean(process.env.SPITCH_API_KEY);

    const activeDeepgramApiKey = process.env.DEEPGRAM_API_KEY || deepgramApiKey;
    const activeDeepgram = deepgram || (activeDeepgramApiKey ? new DeepgramClient({ apiKey: activeDeepgramApiKey }) : null);

    if (!useSpitchStt && (!activeDeepgram || !activeDeepgramApiKey)) {
      logger.warn(`[DEEPGRAM] No API key found, skipping transcription for user ${userId}`);
      return;
    }

    if (producer.closed || router.closed || startingUserProducers.get(userKey) !== producer.id) {
      return;
    }

    // 1. Get guaranteed available 4-digit port pair (6500-7500)
    const ports = await getGuaranteedFreePortPair();
    rtpPort = ports.rtpPort;
    rtcpPort = ports.rtcpPort;

    if (producer.closed || router.closed || startingUserProducers.get(userKey) !== producer.id) {
      reservedPorts.delete(rtpPort);
      reservedPorts.delete(rtcpPort);
      return;
    }
    
    // 2. Create PlainTransport on Mediasoup to send RTP to FFmpeg
    const plainTransport = await router.createPlainTransport({
      listenIp: { ip: '127.0.0.1' },
      rtcpMux: false,
      comedia: false
    });
    
    await plainTransport.connect({
      ip: '127.0.0.1',
      port: rtpPort,
      rtcpPort: rtcpPort
    });
    
    const consumer = await plainTransport.consume({
      producerId: producer.id,
      rtpCapabilities: router.rtpCapabilities,
      paused: true
    });
    
    // 3. Spawn FFmpeg FIRST with low-latency flags and drained stderr so UDP port is bound and never deadlocks
    const codec = consumer.rtpParameters.codecs[0];
    const pt = codec.payloadType;
    const clockRate = codec.clockRate || 48000;
    const channels = codec.channels || 2;
    const sdpString = `v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=FFmpeg\r\nc=IN IP4 127.0.0.1\r\nt=0 0\r\nm=audio ${rtpPort} RTP/AVP ${pt}\r\na=rtpmap:${pt} opus/${clockRate}/${channels}\r\n`;
    
    const outputSampleRate = useSpitchStt ? '16000' : '48000';
    const ffmpegArgs = [
      '-loglevel', 'warning',
      '-protocol_whitelist', 'file,rtp,udp,pipe',
      '-fflags', 'nobuffer',
      '-flags', 'low_delay',
      '-probesize', '32',
      '-analyzeduration', '0',
      '-reorder_queue_size', '0',
      '-f', 'sdp',
      '-i', 'pipe:0',
      '-f', 's16le',
      '-ac', '1',
      '-ar', outputSampleRate,
      'pipe:1'
    ];
    
    const ffmpegProcess = spawn('ffmpeg', ffmpegArgs);
    
    // Drain stderr continuously so the 64KB OS pipe buffer never fills and blocks FFmpeg
    ffmpegProcess.stderr.on('data', (chunk: Buffer) => {
      const msg = chunk.toString().trim();
      if (msg && !msg.includes('Last message repeated')) {
        logger.debug(`[FFMPEG:${userId}] ${msg}`);
      }
    });

    ffmpegProcess.stdin.on('error', () => {});
    ffmpegProcess.stdin.write(sdpString);
    ffmpegProcess.stdin.end();

    let pingInterval: NodeJS.Timeout | undefined;
    let keepAliveInterval: NodeJS.Timeout | undefined;
    let vadFlushInterval: NodeJS.Timeout | undefined;
    let dgSocket: WebSocket | undefined;
    let intentionalClose = false;
    let cleanupStarted = false;

    const cleanup = () => {
      if (cleanupStarted) return;
      cleanupStarted = true;
      intentionalClose = true;

      logger.info(`[TRANSCRIBER] cleanup_started for user ${userId} (producer ${producer.id}, lang=${dgLanguage})`);
      
      if (keepAliveInterval) clearInterval(keepAliveInterval);
      if (pingInterval) clearInterval(pingInterval);
      if (vadFlushInterval) clearInterval(vadFlushInterval);
      
      if (rtpPort) reservedPorts.delete(rtpPort);
      if (rtcpPort) reservedPorts.delete(rtcpPort);

      const session = activeSessions.get(producer.id);
      if (session?.gracePeriodTimer) {
        clearTimeout(session.gracePeriodTimer);
      }
      activeSessions.delete(producer.id);

      producer.removeListener('transportclose', cleanup);
      producer.removeListener('@close' as any, cleanup);
      
      if (!consumer.closed) consumer.close();
      if (!plainTransport.closed) plainTransport.close();
      if (!ffmpegProcess.killed) {
        try { ffmpegProcess.kill('SIGTERM'); } catch (e) {}
      }
      
      if (dgSocket) {
        try {
          if (dgSocket.readyState === WebSocket.OPEN) {
            dgSocket.close();
          } else if (dgSocket.readyState === WebSocket.CONNECTING) {
            dgSocket.terminate();
          }
        } catch (e) {}
      }

      logger.info(`[TRANSCRIBER] cleanup_completed for user ${userId}`);
    };

    ffmpegProcess.on('error', (err: any) => {
      logger.error(`FFmpeg error for user ${userId}:`, err);
    });
    
    ffmpegProcess.on('exit', (code, signal) => {
      logger.warn(`FFmpeg process exited for user ${userId} with code ${code} signal ${signal}`);
      cleanup();
    });

    const session: TranscriberSession = {
      producerId: producer.id,
      producer,
      router,
      roomId,
      userId,
      userName,
      clientData,
      dgLanguage,
      rtpPort,
      rtcpPort,
      consumer,
      plainTransport,
      ffmpegProcess,
      dgSocket: undefined,
      cleanup,
      isPaused: false
    };

    activeSessions.set(producer.id, session);

    let lastEmittedText = '';
    let lastEmittedFinal = false;
    let lastEmittedAt = 0;

    if (useSpitchStt) {
      // --- SPITCH LIVE VAD STT ENGINE FOR YORUBA ('yo'), IGBO ('ig'), HAUSA ('ha') ---
      logger.info(`[SPITCH-STT] Starting live Spitch transcription (${dgLanguage}) for user ${userId} in room ${roomId}`);

      const SAMPLE_RATE = 16000;
      const BYTES_PER_SEC = SAMPLE_RATE * 2; // 32,000 bytes/sec (16-bit mono)
      const MIN_SPEECH_BYTES = Math.floor(BYTES_PER_SEC * 0.65); // >= 0.65s of voiced speech
      const MAX_SEGMENT_BYTES = Math.floor(BYTES_PER_SEC * 3.2); // Flush at 3.2s continuous speech
      const PRE_ROLL_MAX_BYTES = Math.floor(BYTES_PER_SEC * 0.2); // 200ms pre-roll
      const RMS_VOICE_THRESHOLD = 300;
      const SILENCE_HOLD_MS = 480;

      let preRollChunks: Buffer[] = [];
      let preRollBytes = 0;
      let speechChunks: Buffer[] = [];
      let speechBytes = 0;
      let isSpeaking = false;
      let lastVoicedAt = 0;
      let inFlightRequests = 0;

      const flushSpitchSegment = () => {
        if (speechBytes < MIN_SPEECH_BYTES) {
          speechChunks = [];
          speechBytes = 0;
          isSpeaking = false;
          return;
        }

        const pcmSegment = Buffer.concat(speechChunks);
        speechChunks = [];
        speechBytes = 0;
        isSpeaking = false;

        if (inFlightRequests >= 2) {
          return;
        }

        inFlightRequests++;
        const wavBuf = pcm16MonoToWavBuffer(pcmSegment, SAMPLE_RATE);

        transcribeWavViaSpitch(wavBuf, dgLanguage)
          .then((transcript) => {
            if (!transcript || cleanupStarted) return;
            const cleanText = transcript.trim();
            if (cleanText.length < 2) return;

            const now = Date.now();
            if (cleanText.toLowerCase() === lastEmittedText.toLowerCase() && now - lastEmittedAt < 2500) {
              return;
            }
            lastEmittedText = cleanText;
            lastEmittedFinal = true;
            lastEmittedAt = now;

            transcriberEvents.emit('caption', {
              roomId,
              userId,
              name: userName,
              text: cleanText,
              isFinal: true,
              lang: dgLanguage,
            });
          })
          .finally(() => {
            inFlightRequests = Math.max(0, inFlightRequests - 1);
          });
      };

      ffmpegProcess.stdout.on('data', (chunk: Buffer) => {
        if (cleanupStarted || session.isPaused) return;
        const now = Date.now();
        const rms = computePcm16Rms(chunk);

        if (rms >= RMS_VOICE_THRESHOLD) {
          if (!isSpeaking) {
            isSpeaking = true;
            if (preRollChunks.length > 0) {
              speechChunks.push(...preRollChunks);
              speechBytes += preRollBytes;
              preRollChunks = [];
              preRollBytes = 0;
            }
          }
          lastVoicedAt = now;
          speechChunks.push(chunk);
          speechBytes += chunk.length;

          if (speechBytes >= MAX_SEGMENT_BYTES) {
            flushSpitchSegment();
          }
        } else {
          if (isSpeaking) {
            speechChunks.push(chunk);
            speechBytes += chunk.length;
            if (now - lastVoicedAt >= SILENCE_HOLD_MS) {
              flushSpitchSegment();
            }
          } else {
            preRollChunks.push(chunk);
            preRollBytes += chunk.length;
            while (preRollBytes > PRE_ROLL_MAX_BYTES && preRollChunks.length > 1) {
              const removed = preRollChunks.shift()!;
              preRollBytes -= removed.length;
            }
          }
        }
      });

      // Handle Opus DTX silence gaps where FFmpeg stdout pauses right after the user stops speaking
      vadFlushInterval = setInterval(() => {
        if (isSpeaking && speechBytes >= MIN_SPEECH_BYTES && Date.now() - lastVoicedAt >= SILENCE_HOLD_MS) {
          flushSpitchSegment();
        }
      }, 200);

      // Resume consumer immediately for Spitch pipeline if not muted
      if (!session.isPaused && !producer.paused && !consumer.closed && !plainTransport.closed) {
        await consumer.resume().catch((err: any) => {
          logger.error(`[SPITCH-STT] Error resuming consumer for user ${userId}:`, err);
        });
      }
    } else {
      // --- DEEPGRAM NOVA-3 LIVE WEBSOCKET ENGINE ---
      const deepgramUrl = `wss://api.deepgram.com/v1/listen?model=nova-3&language=${dgLanguage}&smart_format=true&interim_results=true&endpointing=300&vad_events=true&encoding=linear16&sample_rate=48000&channels=1`;
      dgSocket = new WebSocket(deepgramUrl, {
        headers: {
          Authorization: `Token ${activeDeepgramApiKey}`
        }
      });
      session.dgSocket = dgSocket;
      
      // Pipe ffmpeg stdout to Deepgram
      ffmpegProcess.stdout.on('data', (data: Buffer) => {
        if (dgSocket && dgSocket.readyState === WebSocket.OPEN) {
          dgSocket.send(data);
        }
      });

      dgSocket.on('open', async () => {
        logger.info(`[DEEPGRAM] deepgram_connected: user ${userId} (lang=${dgLanguage})`);
        
        // Heartbeat ping every 15s to keep TCP connection healthy
        pingInterval = setInterval(() => {
          if (dgSocket && dgSocket.readyState === WebSocket.OPEN) {
            dgSocket.ping();
          }
        }, 15000);
        
        try {
          if (!consumer || consumer.closed) {
            logger.info(`[DEEPGRAM] sfu_consumer_resume_skipped: consumer closed for user ${userId}`);
            return;
          }
          if (!plainTransport || plainTransport.closed) return;
          if (!producer || producer.closed) return;

          if (session.isPaused || producer.paused) {
            logger.info(`[DEEPGRAM] Producer ${producer.id} is paused on open; keeping session warm for user ${userId}`);
            return;
          }

          await consumer.resume();
        } catch (err: any) {
          logger.error(`[DEEPGRAM] Error resuming consumer for user ${userId}:`, err);
        }
      });

      // KeepAlive frames every 5s so Deepgram never times out during speech pauses or warm mute window
      keepAliveInterval = setInterval(() => {
        if (dgSocket && dgSocket.readyState === WebSocket.OPEN) {
          dgSocket.send(JSON.stringify({ type: 'KeepAlive' }));
        }
      }, 5000);

      dgSocket.on('message', (data: any) => {
        try {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'Results') {
            const text = msg.channel?.alternatives?.[0]?.transcript;
            if (text && text.trim().length > 0) {
              const cleanText = text.trim();
              const isFinal = !!msg.is_final;
              const now = Date.now();
              if (cleanText === lastEmittedText && isFinal === lastEmittedFinal && (now - lastEmittedAt) < 1500) {
                return;
              }
              lastEmittedText = cleanText;
              lastEmittedFinal = isFinal;
              lastEmittedAt = now;

              const rawDetectedLang =
                msg.channel?.detected_language ||
                msg.channel?.alternatives?.[0]?.languages?.[0] ||
                (dgLanguage !== 'multi' ? dgLanguage : 'en');
              const detectedLang = String(rawDetectedLang).toLowerCase().split('-')[0] || 'en';

              transcriberEvents.emit('caption', {
                roomId,
                userId,
                name: userName,
                text: cleanText,
                isFinal,
                lang: detectedLang
              });
            }
          }
        } catch (e) {}
      });

      dgSocket.on('error', (err: any) => {
        if (err.message && err.message.includes('429')) {
          logger.warn(`[DEEPGRAM] deepgram_rate_limited for user ${userId}: 429 Too Many Requests`);
          return;
        }
        logger.error(`Deepgram error for user ${userId}:`, err);
      });

      dgSocket.on('close', () => {
        logger.warn(`[DEEPGRAM] WebSocket closed for user ${userId}`);
        if (keepAliveInterval) clearInterval(keepAliveInterval);
        if (pingInterval) clearInterval(pingInterval);
        const wasPaused = session.isPaused || producer.paused;
        if (!intentionalClose && !producer.closed && !wasPaused) {
          logger.info(`[DEEPGRAM] Reconnecting for user ${userId} in 2 seconds...`);
          cleanup();
          setTimeout(() => {
            if (!producer.closed && !producer.paused) {
              startTranscription(producer, router, roomId, userId, userName, clientData).catch(e => {
                logger.error(`Failed to restart transcription for ${userId}:`, e);
              });
            }
          }, 2000);
        } else if (!intentionalClose) {
          cleanup();
        }
      });
    }

    producer.on('transportclose', cleanup);
    producer.on('@close' as any, cleanup);
  } catch (err) {
    if (rtpPort) reservedPorts.delete(rtpPort);
    if (rtcpPort) reservedPorts.delete(rtcpPort);
    throw err;
  } finally {
    startingProducers.delete(producer.id);
  }
}

/**
 * Called when a user mutes their microphone.
 * Pauses audio consumption and starts a 15-second warm grace period before destroying resources.
 */
export function pauseTranscription(producerId: string) {
  const session = activeSessions.get(producerId);
  if (!session) return;

  session.isPaused = true;
  if (!session.consumer.closed) {
    session.consumer.pause().catch(() => {});
  }

  // Clear any existing timer
  if (session.gracePeriodTimer) {
    clearTimeout(session.gracePeriodTimer);
  }

  // Keep session warm for 15s. If no unmute occurs, teardown cleanly to free RAM/ports.
  session.gracePeriodTimer = setTimeout(() => {
    logger.info(`[TRANSCRIBER] 15s warm grace period expired for producer ${producerId}, cleaning up`);
    session.cleanup();
  }, 15000);
}

export function stopTranscription(producerId: string) {
  const session = activeSessions.get(producerId);
  if (session) {
    session.cleanup();
  }
}
