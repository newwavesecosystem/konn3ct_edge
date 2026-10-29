import crypto from 'crypto';
import OpenAI from 'openai';
import { redis } from '../redis';
import { logger } from '../logger';
import { normalizeLanguageCode } from './translationService';

const DEEPGRAM_AURA_EN_VOICES = [
  'aura-asteria-en',
  'aura-orion-en',
  'aura-luna-en',
  'aura-arcas-en',
];

const OPENAI_TTS_VOICES: Array<'alloy' | 'echo' | 'nova' | 'onyx'> = [
  'alloy',
  'echo',
  'nova',
  'onyx',
];

const localTtsCache = new Map<string, Buffer>();
const MAX_LOCAL_TTS_CACHE = 250;

function pickVoiceIndex(speakerId?: string): number {
  if (!speakerId) return 0;
  let hash = 0;
  for (let i = 0; i < speakerId.length; i++) {
    hash = (hash * 31 + speakerId.charCodeAt(i)) >>> 0;
  }
  return hash % 4;
}

async function synthesizeViaDeepgramAura(text: string, voiceIdx: number): Promise<Buffer | null> {
  const apiKey = process.env.DEEPGRAM_API_KEY;
  if (!apiKey) return null;

  const model = DEEPGRAM_AURA_EN_VOICES[voiceIdx % DEEPGRAM_AURA_EN_VOICES.length];
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 4500);

  try {
    const res = await fetch(`https://api.deepgram.com/v1/speak?model=${model}&encoding=mp3`, {
      method: 'POST',
      headers: {
        Authorization: `Token ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text }),
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`Deepgram Aura HTTP ${res.status}`);
    }

    const arrayBuffer = await res.arrayBuffer();
    const buf = Buffer.from(arrayBuffer);
    return buf.length > 0 ? buf : null;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function synthesizeViaOpenAI(text: string, voiceIdx: number): Promise<Buffer | null> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return null;

  const openai = new OpenAI({ apiKey, timeout: 5000, maxRetries: 0 });
  const voice = OPENAI_TTS_VOICES[voiceIdx % OPENAI_TTS_VOICES.length];

  const mp3Response = await openai.audio.speech.create({
    model: 'tts-1',
    voice,
    input: text,
    response_format: 'mp3',
  });

  const arrayBuffer = await mp3Response.arrayBuffer();
  const buf = Buffer.from(arrayBuffer);
  return buf.length > 0 ? buf : null;
}

async function synthesizeViaGoogleTts(text: string, targetLang: string): Promise<Buffer | null> {
  const tl = targetLang === 'zh' ? 'zh-CN' : targetLang;
  const truncated = text.slice(0, 200);
  const url = `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(truncated)}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 4000);

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; Konn3ctTTS/1.0)',
      },
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`Google TTS HTTP ${res.status}`);
    }

    const arrayBuffer = await res.arrayBuffer();
    const buf = Buffer.from(arrayBuffer);
    return buf.length > 0 ? buf : null;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Synthesizes spoken audio (binary MP3 Buffer) for a translated caption.
 * Uses a 2-tier cache (In-Memory + Redis) so all listeners in a room share a single synthesis call,
 * and a 3-tier provider pipeline:
 *   1. Deepgram Aura TTS (ultra-low latency for English target)
 *   2. OpenAI tts-1 (natural multilingual voices for French, Spanish, German, Chinese, etc.)
 *   3. Google Translate TTS MP3 fallback
 */
export async function synthesizeSpeechMp3(
  text: string,
  targetLanguage: string,
  speakerId?: string
): Promise<Buffer | null> {
  const cleanText = text?.trim().slice(0, 500);
  if (!cleanText) return null;

  const normLang = normalizeLanguageCode(targetLanguage);
  const effectiveLang = normLang === 'original' ? 'en' : normLang;
  const voiceIdx = pickVoiceIndex(speakerId);
  const textHash = crypto.createHash('sha256').update(cleanText).digest('hex').slice(0, 32);
  const cacheKey = `tts:v1:${effectiveLang}:v${voiceIdx}:${textHash}`;

  // 1. Check in-memory binary cache
  const memCached = localTtsCache.get(cacheKey);
  if (memCached) {
    return memCached;
  }

  // 2. Check Redis cache
  try {
    const redisCachedB64 = await redis.get(cacheKey);
    if (redisCachedB64) {
      const buf = Buffer.from(redisCachedB64, 'base64');
      if (buf.length > 0) {
        localTtsCache.set(cacheKey, buf);
        return buf;
      }
    }
  } catch (err: any) {
    logger.warn(`[TTS] Redis cache read warning: ${err?.message || err}`);
  }

  let audioBuffer: Buffer | null = null;

  // Tier 1: Deepgram Aura TTS for English (fastest TTFB ~150ms, uses DEEPGRAM_API_KEY)
  if (effectiveLang === 'en') {
    try {
      audioBuffer = await synthesizeViaDeepgramAura(cleanText, voiceIdx);
    } catch (dgErr: any) {
      logger.warn(`[TTS] Deepgram Aura fallback triggered: ${dgErr?.message || dgErr}`);
    }
  }

  // Tier 2: OpenAI tts-1 for French & multilingual voices (or fallback for English)
  if (!audioBuffer) {
    try {
      audioBuffer = await synthesizeViaOpenAI(cleanText, voiceIdx);
    } catch (oaErr: any) {
      logger.warn(`[TTS] OpenAI tts-1 fallback triggered for ${effectiveLang}: ${oaErr?.message || oaErr}`);
    }
  }

  // Tier 3: Google TTS MP3 endpoint fallback
  if (!audioBuffer) {
    try {
      audioBuffer = await synthesizeViaGoogleTts(cleanText, effectiveLang);
    } catch (gErr: any) {
      logger.error(`[TTS] All TTS providers failed for ${effectiveLang}: ${gErr?.message || gErr}`);
    }
  }

  if (!audioBuffer || audioBuffer.length === 0) {
    return null;
  }

  // Cache in Redis for 1 hour
  await redis.set(cacheKey, audioBuffer.toString('base64'), 'EX', 3600).catch(() => {});

  // Cache in memory
  if (localTtsCache.size >= MAX_LOCAL_TTS_CACHE) {
    const firstKey = localTtsCache.keys().next().value;
    if (firstKey) localTtsCache.delete(firstKey);
  }
  localTtsCache.set(cacheKey, audioBuffer);

  return audioBuffer;
}
