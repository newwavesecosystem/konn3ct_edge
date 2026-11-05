import crypto from 'crypto';
import OpenAI from 'openai';
import { GoogleGenAI } from '@google/genai';
import { redis } from '../redis';
import { logger } from '../logger';
import { normalizeLanguageCode } from './translationService';

const YARNGPT_BASE_URL = (process.env.YARNGPT_API_URL || 'https://api.yarngpt.ai/api/v1').replace(/\/+$/, '');
const SPITCH_BASE_URL = (process.env.SPITCH_API_URL || 'https://api.spitch.app/v1').replace(/\/+$/, '');

const DEEPGRAM_AURA_EN_VOICES = [
  'aura-asteria-en',
  'aura-orion-en',
  'aura-luna-en',
  'aura-arcas-en',
];

const OPENAI_STEERABLE_VOICES: Array<'coral' | 'sage' | 'ash' | 'onyx'> = [
  'coral',
  'sage',
  'ash',
  'onyx',
];

const OPENAI_LEGACY_VOICES: Array<'alloy' | 'echo' | 'nova' | 'onyx'> = [
  'alloy',
  'echo',
  'nova',
  'onyx',
];

const GEMINI_PREBUILT_VOICES = [
  'Kore',
  'Puck',
  'Charon',
  'Aoede',
];

// Native Spitch multi-voice pools per Nigerian language
const SPITCH_VOICES_BY_LANG: Record<string, string[]> = {
  yo: ['sade', 'segun', 'femi', 'funmi'],
  ig: ['obinna', 'ngozi'],
  ha: ['amina', 'hasan'],
  en: ['sade', 'segun', 'femi', 'funmi', 'obinna', 'ngozi', 'amina', 'hasan'],
};

// Curated cultural & regional speaker name hints for YarnGPT multi-voice pools
const YORUBA_VOICE_HINTS = [
  'yoruba',
  'idera',
  'tayo',
  'remi',
  'joke',
  'femi',
  'wura',
  'ayomide',
  'segun',
  'kemi',
  'wale',
  'funmi',
];

const IGBO_VOICE_HINTS = [
  'igbo',
  'chinenye',
  'nonso',
  'ebuka',
  'amaka',
  'chidi',
  'ngozi',
  'obinna',
  'ada',
];

const HAUSA_VOICE_HINTS = [
  'hausa',
  'zainab',
  'umar',
  'amina',
  'musa',
  'fatima',
  'ibrahim',
  'halima',
  'sani',
];

interface YarnGptVoiceEntry {
  id: string;
  name: string;
  rawText: string;
  isDefault?: boolean;
}

let cachedYarnGptVoices: YarnGptVoiceEntry[] | null = null;
let cachedYarnGptVoicesFetchedAt = 0;
const YARNGPT_VOICES_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

const localTtsCache = new Map<string, Buffer>();
const MAX_LOCAL_TTS_CACHE = 250;

function hashSpeaker(speakerId?: string): number {
  if (!speakerId) return 0;
  let hash = 0;
  for (let i = 0; i < speakerId.length; i++) {
    hash = (hash * 31 + speakerId.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function pickVoiceIndex(speakerId?: string, poolSize = 4): number {
  if (poolSize <= 1) return 0;
  return hashSpeaker(speakerId) % poolSize;
}

/**
 * Fetches and caches the live voice catalogue from `GET /api/v1/voices` on YarnGPT.
 */
async function getYarnGptCatalogueVoices(): Promise<YarnGptVoiceEntry[]> {
  const apiKey = process.env.YARNGPT_API_KEY;
  if (!apiKey) return [];

  const now = Date.now();
  if (cachedYarnGptVoices && cachedYarnGptVoices.length > 0 && now - cachedYarnGptVoicesFetchedAt < YARNGPT_VOICES_TTL_MS) {
    return cachedYarnGptVoices;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 4000);

  try {
    const res = await fetch(`${YARNGPT_BASE_URL}/voices`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`YarnGPT GET /voices HTTP ${res.status}`);
    }

    const data: any = await res.json();
    const rawList: any[] = Array.isArray(data)
      ? data
      : Array.isArray(data?.voices)
      ? data.voices
      : Array.isArray(data?.data)
      ? data.data
      : [];

    const parsed: YarnGptVoiceEntry[] = [];
    for (const item of rawList) {
      if (typeof item === 'string' && item.trim()) {
        parsed.push({
          id: item.trim(),
          name: item.trim().toLowerCase(),
          rawText: item.trim().toLowerCase(),
        });
      } else if (item && typeof item === 'object') {
        const id = String(item.id || item.voice_id || item.voice || item.name || '').trim();
        if (!id) continue;
        const name = String(item.name || id).trim().toLowerCase();
        const rawText = JSON.stringify(item).toLowerCase();
        parsed.push({
          id,
          name,
          rawText,
          isDefault: Boolean(item.default || item.is_default),
        });
      }
    }

    if (parsed.length > 0) {
      cachedYarnGptVoices = parsed;
      cachedYarnGptVoicesFetchedAt = now;
      logger.info(`[TTS] Loaded ${parsed.length} YarnGPT voices: ${parsed.map(v => v.id).join(', ')}`);
    }
    return parsed;
  } catch (err: any) {
    logger.warn(`[TTS] Could not fetch YarnGPT /voices catalogue: ${err?.message || err}`);
    return cachedYarnGptVoices || [];
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Selects a deterministic voice from a language-matched multi-voice pool for the given speakerId.
 */
async function pickYarnGptVoice(targetLang: string, speakerId?: string): Promise<string | undefined> {
  const catalogue = await getYarnGptCatalogueVoices();

  if (catalogue.length > 0) {
    let hints: string[] = [];
    if (targetLang === 'yo') hints = YORUBA_VOICE_HINTS;
    else if (targetLang === 'ig') hints = IGBO_VOICE_HINTS;
    else if (targetLang === 'ha') hints = HAUSA_VOICE_HINTS;

    let pool: YarnGptVoiceEntry[] = [];
    if (hints.length > 0) {
      pool = catalogue.filter(v =>
        hints.some(h => v.id.toLowerCase().includes(h) || v.name.includes(h) || v.rawText.includes(h))
      );
    }

    if (pool.length < 2) {
      const existingIds = new Set(pool.map(v => v.id));
      for (const v of catalogue) {
        if (!existingIds.has(v.id)) {
          pool.push(v);
        }
      }
    }

    if (pool.length > 0) {
      const idx = pickVoiceIndex(speakerId, pool.length);
      return pool[idx].id;
    }
  }

  const fallbackPools: Record<string, string[]> = {
    yo: ['idera', 'tayo', 'remi', 'joke'],
    ig: ['chinenye', 'nonso', 'idera', 'jude'],
    ha: ['zainab', 'umar', 'adam', 'mary'],
    en: ['idera', 'jude', 'tayo', 'chinenye', 'zainab', 'remi', 'umar', 'nonso'],
  };
  const fallbackPool = fallbackPools[targetLang] || fallbackPools.en;
  return fallbackPool[pickVoiceIndex(speakerId, fallbackPool.length)];
}

/**
 * Tier 1 for Nigerian languages (`yo`, `ig`, `ha`):
 * Synthesizes speech via YarnGPT API (`https://api.yarngpt.ai/api/v1`).
 */
async function synthesizeViaYarnGpt(
  text: string,
  targetLang: string,
  speakerId?: string
): Promise<Buffer | null> {
  const apiKey = process.env.YARNGPT_API_KEY;
  if (!apiKey) return null;

  const selectedVoice = await pickYarnGptVoice(targetLang, speakerId);

  const attemptPrepareAndStream = async (voiceToUse?: string): Promise<Buffer | null> => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 7500);

    try {
      const payload: Record<string, any> = {
        text,
        output_format: 'mp3',
      };
      if (voiceToUse) {
        payload.voice = voiceToUse;
      }

      const prepRes = await fetch(`${YARNGPT_BASE_URL}/tts/prepare`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!prepRes.ok) {
        if (prepRes.status === 422 && voiceToUse) {
          logger.warn(`[TTS] YarnGPT voice '${voiceToUse}' rejected with 422, retrying with default voice`);
          return attemptPrepareAndStream(undefined);
        }
        throw new Error(`YarnGPT /tts/prepare HTTP ${prepRes.status}`);
      }

      const contentType = (prepRes.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('audio/') || contentType.includes('application/octet-stream')) {
        const directBuf = Buffer.from(await prepRes.arrayBuffer());
        return directBuf.length > 0 ? directBuf : null;
      }

      const prepData: any = await prepRes.json();
      const ticket = prepData?.ticket;
      const rawStreamUrl: string | undefined = prepData?.stream_url || (ticket ? `/api/v1/tts/stream/${ticket}` : undefined);

      if (!rawStreamUrl) {
        throw new Error('YarnGPT /tts/prepare did not return stream_url or ticket');
      }

      const origin = new URL(YARNGPT_BASE_URL).origin;
      const fullStreamUrl = rawStreamUrl.startsWith('http')
        ? rawStreamUrl
        : `${origin}${rawStreamUrl.startsWith('/') ? '' : '/'}${rawStreamUrl}`;

      const streamRes = await fetch(fullStreamUrl, {
        method: 'GET',
        signal: controller.signal,
      });

      if (!streamRes.ok) {
        throw new Error(`YarnGPT stream HTTP ${streamRes.status}`);
      }

      const audioBuf = Buffer.from(await streamRes.arrayBuffer());
      return audioBuf.length > 0 ? audioBuf : null;
    } finally {
      clearTimeout(timeoutId);
    }
  };

  try {
    const buf = await attemptPrepareAndStream(selectedVoice);
    if (buf && buf.length > 0) {
      return buf;
    }
  } catch (prepErr: any) {
    logger.warn(`[TTS] YarnGPT /tts/prepare attempt failed (${prepErr?.message || prepErr}), trying /tts endpoint`);
  }

  // Secondary route on YarnGPT: POST /tts
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);
  try {
    const idempotencyKey = crypto.randomUUID();
    const payload: Record<string, any> = {
      text,
      output_format: 'mp3',
    };
    if (selectedVoice) {
      payload.voice = selectedVoice;
    }

    const res = await fetch(`${YARNGPT_BASE_URL}/tts`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`YarnGPT /tts HTTP ${res.status}`);
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('audio/') || contentType.includes('application/octet-stream')) {
      const buf = Buffer.from(await res.arrayBuffer());
      return buf.length > 0 ? buf : null;
    }

    const jobData: any = await res.json();
    if (jobData?.audio_url) {
      const audioRes = await fetch(jobData.audio_url, { signal: controller.signal });
      if (audioRes.ok) {
        const buf = Buffer.from(await audioRes.arrayBuffer());
        return buf.length > 0 ? buf : null;
      }
    }

    const jobId = jobData?.job_id || jobData?.id;
    if (jobId) {
      for (let i = 0; i < 12; i++) {
        await new Promise(r => setTimeout(r, 350));
        const statusRes = await fetch(`${YARNGPT_BASE_URL}/status/${encodeURIComponent(jobId)}`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: controller.signal,
        });
        if (!statusRes.ok) continue;
        const statusJson: any = await statusRes.json();
        const audioUrl = statusJson?.audio_url || statusJson?.url || statusJson?.output_url;
        if (audioUrl) {
          const dlRes = await fetch(audioUrl, { signal: controller.signal });
          if (dlRes.ok) {
            const buf = Buffer.from(await dlRes.arrayBuffer());
            return buf.length > 0 ? buf : null;
          }
        }
        const st = String(statusJson?.status || '').toLowerCase();
        if (st === 'failed' || st === 'error') break;
      }
    }

    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Tier 2 for Nigerian languages (`yo`, `ig`, `ha`):
 * Synthesizes speech via Spitch API (`POST https://api.spitch.app/v1/speech`).
 * Uses native multi-voice pools (`sade`, `segun`, `femi`, `funmi` for Yoruba; `obinna`, `ngozi` for Igbo; `amina`, `hasan` for Hausa).
 */
async function synthesizeViaSpitchTts(
  text: string,
  targetLang: string,
  speakerId?: string
): Promise<Buffer | null> {
  const apiKey = process.env.SPITCH_API_KEY;
  if (!apiKey) return null;

  const voicePool = SPITCH_VOICES_BY_LANG[targetLang] || SPITCH_VOICES_BY_LANG.en;
  const selectedVoice = voicePool[pickVoiceIndex(speakerId, voicePool.length)];

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 6500);

  try {
    const res = await fetch(`${SPITCH_BASE_URL}/speech`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        text,
        language: targetLang,
        voice: selectedVoice,
        format: 'mp3',
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`Spitch /speech HTTP ${res.status}`);
    }

    const arrayBuffer = await res.arrayBuffer();
    const buf = Buffer.from(arrayBuffer);
    return buf.length > 0 ? buf : null;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Wraps raw 16-bit mono PCM audio bytes (24kHz from Gemini TTS) in a standard 44-byte RIFF/WAV header.
 */
function pcm16MonoToWavBuffer(pcmBuffer: Buffer, sampleRate = 24000): Buffer {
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
 * Ensures Yoruba text has full tonal diacritics (Àmì Ohùn) and sub-dotted letters (ẹ, ọ, ṣ)
 * before speech synthesis, using Spitch's dedicated `/v1/diacritics` endpoint first, followed by OpenAI/Gemini.
 */
async function ensureYorubaTonalDiacritics(text: string): Promise<string> {
  const clean = text.trim();
  if (!clean) return clean;

  const yorubaToneMatches = clean.match(/[àáèéìíòóùúẹọṣÀÁÈÉÌÍÒÓÙÚẸỌṢ\u0300\u0301\u0323]/g);
  const wordCount = clean.split(/\s+/).length;
  if (yorubaToneMatches && yorubaToneMatches.length >= Math.max(1, Math.floor(wordCount * 0.6))) {
    return clean;
  }

  // 1. Try Spitch dedicated Yoruba tone-marking API (`POST /v1/diacritics`)
  if (process.env.SPITCH_API_KEY) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2500);
    try {
      const res = await fetch(`${SPITCH_BASE_URL}/diacritics`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.SPITCH_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          language: 'yo',
          text: clean,
        }),
        signal: controller.signal,
      });
      if (res.ok) {
        const data: any = await res.json();
        const diacritized = String(data?.text || data?.result || '').trim();
        if (diacritized) {
          return diacritized;
        }
      }
    } catch {
      // Fall through to OpenAI/Gemini
    } finally {
      clearTimeout(timeoutId);
    }
  }

  const prompt =
    `Rewrite the following Yoruba sentence with COMPLETE, accurate Yoruba tonal marks (Àmì Ohùn: acute ´ for high tone mí, grave \` for low tone dò) and sub-dotted letters (ẹ, ọ, ṣ) on every word so a native Yoruba voice synthesizer pronounces every tone accurately. Do not change the words or translate to English; return ONLY the properly diacritized Yoruba text:\n\n${clean}`;

  if (process.env.OPENAI_API_KEY) {
    try {
      const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 2500, maxRetries: 0 });
      const res = await openai.chat.completions.create({
        model: 'gpt-4o-mini',
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.1,
        max_tokens: 200,
      });
      const out = res.choices[0]?.message?.content?.trim();
      if (out) return out;
    } catch {
      // Fall through
    }
  }

  if (process.env.GEMINI_API_KEY) {
    try {
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
      const res = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: prompt,
      });
      const out = res.text?.trim();
      if (out) return out;
    } catch {
      // Fall through
    }
  }

  return clean;
}

function getVoiceSteeringInstructions(targetLang: string): string {
  switch (targetLang) {
    case 'fr':
      return 'Speak in a natural, fluent native French interpreter voice with clear conversational cadence.';
    case 'es':
      return 'Speak in a natural, fluent native Spanish interpreter voice with clear conversational cadence.';
    case 'de':
      return 'Speak in a natural, fluent native German interpreter voice with clear conversational cadence.';
    case 'zh':
      return 'Speak in a natural, fluent native Mandarin Chinese interpreter voice with accurate four-tone pronunciation.';
    case 'en':
    default:
      return 'Speak in a natural, clear, warm conversational live interpreter voice.';
  }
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

async function synthesizeViaGeminiTts(
  text: string,
  voiceIdx: number
): Promise<Buffer | null> {
  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) return null;

  const ai = new GoogleGenAI({ apiKey: geminiKey });
  const voiceName = GEMINI_PREBUILT_VOICES[voiceIdx % GEMINI_PREBUILT_VOICES.length];

  const response: any = await ai.models.generateContent({
    model: 'gemini-2.5-flash-preview-tts',
    contents: [{ parts: [{ text }] }],
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName,
          },
        },
      },
    } as any,
  });

  const inlineData = response?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
  if (!inlineData?.data) {
    return null;
  }

  const rawBuf = Buffer.from(inlineData.data, 'base64');
  if (rawBuf.length === 0) return null;

  const mime = (inlineData.mimeType || '').toLowerCase();
  if (
    rawBuf.subarray(0, 4).toString('ascii') === 'RIFF' ||
    rawBuf.subarray(0, 3).toString('ascii') === 'ID3' ||
    mime.includes('mp3') ||
    mime.includes('wav')
  ) {
    return rawBuf;
  }

  return pcm16MonoToWavBuffer(rawBuf, 24000);
}

async function synthesizeViaOpenAI(
  text: string,
  targetLang: string,
  voiceIdx: number
): Promise<Buffer | null> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return null;

  const openai = new OpenAI({ apiKey, timeout: 6500, maxRetries: 0 });
  const steerableVoice = OPENAI_STEERABLE_VOICES[voiceIdx % OPENAI_STEERABLE_VOICES.length];
  const instructions = getVoiceSteeringInstructions(targetLang);

  try {
    const mp3Response = await (openai.audio.speech as any).create({
      model: 'gpt-4o-mini-tts',
      voice: steerableVoice,
      input: text,
      instructions,
      response_format: 'mp3',
    });

    const arrayBuffer = await mp3Response.arrayBuffer();
    const buf = Buffer.from(arrayBuffer);
    if (buf.length > 0) return buf;
  } catch (err: any) {
    logger.warn(`[TTS] gpt-4o-mini-tts failed for ${targetLang}, trying tts-1 fallback: ${err?.message || err}`);
  }

  const legacyVoice = OPENAI_LEGACY_VOICES[voiceIdx % OPENAI_LEGACY_VOICES.length];
  const mp3Response = await openai.audio.speech.create({
    model: 'tts-1',
    voice: legacyVoice,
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
 * Synthesizes spoken audio (binary MP3 or WAV Buffer) for a translated caption.
 *
 * Provider routing:
 * 1. When `targetLanguage` is Yoruba / Igbo / Hausa (`'yo' | 'ig' | 'ha'`):
 *    - Tier 1: YarnGPT (`synthesizeViaYarnGpt`) with language-matched multi-voice pools
 *    - Tier 2: Spitch (`synthesizeViaSpitchTts`) with native multi-voice pools (`sade`, `segun`, `femi`, `funmi`, `obinna`, `ngozi`, `amina`, `hasan`)
 *    - Strictly NO non-native fallback (returns `null` if both fail)
 *
 * 2. When `targetLanguage` is NOT Yoruba / Igbo / Hausa (`'en'`, `'fr'`, `'es'`, `'de'`, `'zh'`, etc.):
 *    - Tier 1: OpenAI Steerable TTS (`gpt-4o-mini-tts` -> `tts-1`)
 *    - Tier 2: Deepgram Aura TTS (for `'en'`) + Gemini 2.5 Native Audio TTS (`gemini-2.5-flash-preview-tts`)
 *    - Tier 3: Google Translate TTS (`translate_tts`) emergency fallback
 */
export async function synthesizeSpeechMp3(
  text: string,
  targetLanguage: string,
  speakerId?: string
): Promise<Buffer | null> {
  let cleanText = text?.trim().slice(0, 500);
  if (!cleanText) return null;

  const normLang = normalizeLanguageCode(targetLanguage);
  const effectiveLang = normLang === 'original' ? 'en' : normLang;
  const voiceIdx = pickVoiceIndex(speakerId, 8);

  // For Yoruba, ensure full tonal diacritics (Àmì Ohùn) are present before hashing/synthesizing
  if (effectiveLang === 'yo') {
    cleanText = await ensureYorubaTonalDiacritics(cleanText);
  }

  const textHash = crypto.createHash('sha256').update(cleanText).digest('hex').slice(0, 32);
  const cacheKey = `tts:v5:${effectiveLang}:v${voiceIdx}:${textHash}`;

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
  const isNigerianLang = effectiveLang === 'yo' || effectiveLang === 'ig' || effectiveLang === 'ha';

  if (isNigerianLang) {
    // Tier 1 for Yoruba / Igbo / Hausa: YarnGPT API
    try {
      audioBuffer = await synthesizeViaYarnGpt(cleanText, effectiveLang, speakerId);
    } catch (yarnErr: any) {
      logger.warn(`[TTS] YarnGPT Tier 1 failed for ${effectiveLang}, falling back to Spitch Tier 2: ${yarnErr?.message || yarnErr}`);
    }

    // Tier 2 for Yoruba / Igbo / Hausa: Spitch API
    if (!audioBuffer) {
      try {
        audioBuffer = await synthesizeViaSpitchTts(cleanText, effectiveLang, speakerId);
      } catch (spitchErr: any) {
        logger.error(`[TTS] Spitch Tier 2 also failed for ${effectiveLang}: ${spitchErr?.message || spitchErr}`);
      }
    }

    // Do NOT use any Western/non-native fallback for yo, ig, ha
  } else {
    // Tier 1 for non-Nigerian languages ('en', 'fr', 'es', 'de', 'zh', etc.): OpenAI Steerable TTS
    try {
      audioBuffer = await synthesizeViaOpenAI(cleanText, effectiveLang, voiceIdx);
    } catch (oaErr: any) {
      logger.warn(`[TTS] OpenAI Steerable TTS failed for ${effectiveLang}, trying Tier 2 fallback: ${oaErr?.message || oaErr}`);
    }

    // Tier 2a for English: Deepgram Aura TTS
    if (!audioBuffer && effectiveLang === 'en') {
      try {
        audioBuffer = await synthesizeViaDeepgramAura(cleanText, voiceIdx);
      } catch (dgErr: any) {
        logger.warn(`[TTS] Deepgram Aura fallback failed: ${dgErr?.message || dgErr}`);
      }
    }

    // Tier 2b: Gemini 2.5 Native Audio TTS
    if (!audioBuffer) {
      try {
        audioBuffer = await synthesizeViaGeminiTts(cleanText, voiceIdx);
      } catch (gemErr: any) {
        logger.warn(`[TTS] Gemini TTS fallback failed for ${effectiveLang}: ${gemErr?.message || gemErr}`);
      }
    }

    // Tier 3 (Emergency safety net for non-Nigerian languages): Google Translate TTS
    if (!audioBuffer) {
      try {
        audioBuffer = await synthesizeViaGoogleTts(cleanText, effectiveLang);
      } catch (gErr: any) {
        logger.error(`[TTS] All TTS providers failed for ${effectiveLang}: ${gErr?.message || gErr}`);
      }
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
