import crypto from 'crypto';
import OpenAI from 'openai';
import { GoogleGenAI } from '@google/genai';
import { redis } from '../redis';
import { logger } from '../logger';
import { normalizeLanguageCode } from './translationService';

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
  header.writeUInt32LE(16, 16); // Subchunk1Size (16 for PCM)
  header.writeUInt16LE(1, 20);  // AudioFormat (1 = PCM)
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
 * before speech synthesis, in case the caller sent undiacritized Yoruba from a basic translator.
 */
async function ensureYorubaTonalDiacritics(text: string): Promise<string> {
  const clean = text.trim();
  if (!clean) return clean;

  // Count how many tonal/sub-dotted Yoruba characters already exist
  const yorubaToneMatches = clean.match(/[àáèéìíòóùúẹọṣÀÁÈÉÌÍÒÓÙÚẸỌṢ\u0300\u0301\u0323]/g);
  const wordCount = clean.split(/\s+/).length;
  // If already well-diacritized (at least 1 tone/sub-dot per ~2 words), return as-is
  if (yorubaToneMatches && yorubaToneMatches.length >= Math.max(1, Math.floor(wordCount * 0.6))) {
    return clean;
  }

  // Otherwise, quickly apply full Yoruba Àmì Ohùn diacritics via OpenAI gpt-4o-mini or Gemini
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
      // Fall through to Gemini or original text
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
    case 'yo':
      return (
        'Language: Nigerian Yoruba (Èdè Yorùbá). ' +
        'Accent: Authentic, warm, fluent native Southwest Nigerian Yoruba speaker. ' +
        'Pronunciation rules: ' +
        '1. Strictly follow all Yoruba tonal marks (Àmì Ohùn): grave accent (`) = low tone (dò), unmarked vowel = mid tone (rè), acute accent (´) = high tone (mí). ' +
        '2. Pronounce "p" as the simultaneous labial-velar stop "kp" (never English "p"), and "gb" as the voiced labial-velar stop "gb". ' +
        '3. Pronounce "ẹ" as open-mid /ɛ/ (like "bet"), "ọ" as open-mid /ɔ/ (like "aw"), and "ṣ" as /ʃ/ ("sh"). ' +
        '4. Nasalized vowels (an, ẹn, in, ọ́n, un) must be nasalized without a hard English "n" consonant at the end. ' +
        '5. Never use an American or British accent; speak naturally and smoothly like a native Yoruba live interpreter.'
      );
    case 'ig':
      return (
        'Language: Nigerian Igbo (Asụsụ Igbo). ' +
        'Accent: Authentic, warm, fluent native Southeast Nigerian Igbo speaker. ' +
        'Pronounce all Igbo digraphs (gb, gh, gw, kp, kw, nw, ny, ch, sh), sub-dotted vowels (ị, ọ, ụ), nasal velar (ṅ), and tonal contours naturally without a Western accent.'
      );
    case 'ha':
      return (
        'Language: Nigerian Hausa (Harshen Hausa). ' +
        'Accent: Authentic, warm, fluent native Northern Nigerian Hausa speaker. ' +
        'Pronounce hooked consonants (ɓ, ɗ, ƙ), vowel lengths, and Hausa cadence naturally without a Western accent.'
      );
    case 'fr':
      return 'Speak in a natural, fluent native French interpreter voice with clear conversational cadence.';
    case 'es':
      return 'Speak in a natural, fluent native Spanish interpreter voice with clear conversational cadence.';
    case 'de':
      return 'Speak in a natural, fluent native German interpreter voice with clear conversational cadence.';
    case 'zh':
      return 'Speak in a natural, fluent native Mandarin Chinese interpreter voice with accurate four-tone pronunciation.';
    default:
      return 'Speak in a natural, clear, conversational live interpreter voice.';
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

/**
 * Synthesizes speech using Google Gemini 2.5 Native Audio TTS (gemini-2.5-flash-preview-tts),
 * which has strong native training on Nigerian tonal languages (Yoruba, Igbo, Hausa).
 * Returns a standard RIFF/WAV buffer (24kHz 16-bit mono PCM).
 */
async function synthesizeViaGeminiTts(
  text: string,
  targetLang: string,
  voiceIdx: number
): Promise<Buffer | null> {
  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) return null;

  const ai = new GoogleGenAI({ apiKey: geminiKey });
  const voiceName = GEMINI_PREBUILT_VOICES[voiceIdx % GEMINI_PREBUILT_VOICES.length];

  let promptText = text;
  if (targetLang === 'yo') {
    promptText =
      `Speak the following Yoruba sentence aloud in an authentic, warm, fluent native Nigerian Yoruba accent. ` +
      `Pay strict attention to Yoruba tonal marks (Àmì Ohùn: dò, rè, mí), sub-dotted letters (ẹ, ọ, ṣ), and labial-velar consonants (p = kp, gb). ` +
      `Read ONLY the Yoruba words aloud:\n${text}`;
  } else if (targetLang === 'ig') {
    promptText =
      `Speak the following Igbo sentence aloud in an authentic, warm, fluent native Nigerian Igbo accent. ` +
      `Read ONLY the Igbo words aloud:\n${text}`;
  } else if (targetLang === 'ha') {
    promptText =
      `Speak the following Hausa sentence aloud in an authentic, warm, fluent native Nigerian Hausa accent. ` +
      `Read ONLY the Hausa words aloud:\n${text}`;
  }

  const response: any = await ai.models.generateContent({
    model: 'gemini-2.5-flash-preview-tts',
    contents: [{ parts: [{ text: promptText }] }],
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
  // If already WAV or MP3, return directly; if raw L16 PCM, wrap in 24kHz WAV header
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

/**
 * Synthesizes speech using OpenAI's steerable `gpt-4o-mini-tts` model with native accent instructions
 * (falling back to `tts-1` if needed).
 */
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
    logger.warn(`[TTS] gpt-4o-mini-tts failed for ${targetLang}, trying fallback: ${err?.message || err}`);
  }

  // Fallback to legacy tts-1 only for non-tonal languages where tts-1 is acceptable
  if (targetLang !== 'yo' && targetLang !== 'ig') {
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

  return null;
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
 * Uses a 2-tier cache (In-Memory + Redis) so all listeners in a room share a single synthesis call,
 * and language-aware neural synthesis:
 *   - English ('en'): Deepgram Aura TTS -> OpenAI gpt-4o-mini-tts -> Google TTS
 *   - Yoruba / Igbo / Hausa ('yo', 'ig', 'ha'):
 *       1. Full Yoruba Àmì Ohùn tonal diacritization check
 *       2. Gemini 2.5 Native Audio TTS (gemini-2.5-flash-preview-tts) with native Nigerian voice steering
 *       3. OpenAI Steerable TTS (gpt-4o-mini-tts) with native Nigerian phonology & tone instructions
 *   - French, Spanish, German, Chinese, etc.:
 *       1. OpenAI Steerable TTS (gpt-4o-mini-tts) with native interpreter instructions
 *       2. Gemini 2.5 Native Audio TTS
 *       3. Google TTS fallback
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
  const voiceIdx = pickVoiceIndex(speakerId);

  // For Yoruba, ensure full tonal diacritics (Àmì Ohùn) are present before hashing/synthesizing
  if (effectiveLang === 'yo') {
    cleanText = await ensureYorubaTonalDiacritics(cleanText);
  }

  const textHash = crypto.createHash('sha256').update(cleanText).digest('hex').slice(0, 32);
  const cacheKey = `tts:v3:${effectiveLang}:v${voiceIdx}:${textHash}`;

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

  if (effectiveLang === 'en') {
    // Tier 1 for English: Deepgram Aura TTS (fastest TTFB ~150ms)
    try {
      audioBuffer = await synthesizeViaDeepgramAura(cleanText, voiceIdx);
    } catch (dgErr: any) {
      logger.warn(`[TTS] Deepgram Aura fallback triggered: ${dgErr?.message || dgErr}`);
    }
  }

  if (isNigerianLang) {
    // For Yoruba, Igbo, and Hausa:
    // 1. Try Gemini 2.5 Native Audio TTS first (trained on Nigerian tonal languages)
    try {
      audioBuffer = await synthesizeViaGeminiTts(cleanText, effectiveLang, voiceIdx);
    } catch (gemErr: any) {
      logger.warn(`[TTS] Gemini 2.5 TTS fallback triggered for ${effectiveLang}: ${gemErr?.message || gemErr}`);
    }

    // 2. Fallback to OpenAI steerable gpt-4o-mini-tts with explicit Nigerian tonal/phonology instructions
    if (!audioBuffer) {
      try {
        audioBuffer = await synthesizeViaOpenAI(cleanText, effectiveLang, voiceIdx);
      } catch (oaErr: any) {
        logger.warn(`[TTS] OpenAI gpt-4o-mini-tts fallback triggered for ${effectiveLang}: ${oaErr?.message || oaErr}`);
      }
    }
  } else {
    // For French, Spanish, German, Chinese, and English fallback:
    // 1. OpenAI steerable gpt-4o-mini-tts
    if (!audioBuffer) {
      try {
        audioBuffer = await synthesizeViaOpenAI(cleanText, effectiveLang, voiceIdx);
      } catch (oaErr: any) {
        logger.warn(`[TTS] OpenAI TTS fallback triggered for ${effectiveLang}: ${oaErr?.message || oaErr}`);
      }
    }

    // 2. Gemini 2.5 Native Audio TTS fallback
    if (!audioBuffer) {
      try {
        audioBuffer = await synthesizeViaGeminiTts(cleanText, effectiveLang, voiceIdx);
      } catch (gemErr: any) {
        logger.warn(`[TTS] Gemini TTS fallback triggered for ${effectiveLang}: ${gemErr?.message || gemErr}`);
      }
    }
  }

  // Final fallback: Google Translate TTS MP3 endpoint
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
