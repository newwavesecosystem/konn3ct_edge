import OpenAI from 'openai';
import { GoogleGenAI } from '@google/genai';
import { redis } from '../redis';
import { logger } from '../logger';

export const LANGUAGE_NAME_MAP: Record<string, string> = {
  en: 'English',
  fr: 'French',
  es: 'Spanish',
  de: 'German',
  zh: 'Chinese (Simplified)',
  yo: 'Yoruba',
  ha: 'Hausa',
  ig: 'Igbo',
  pt: 'Portuguese',
  ar: 'Arabic',
  // Indian Official & Regional Languages
  hi: 'Hindi',
  bn: 'Bengali',
  gu: 'Gujarati',
  kn: 'Kannada',
  ml: 'Malayalam',
  mr: 'Marathi',
  pa: 'Punjabi',
  ta: 'Tamil',
  te: 'Telugu',
  ur: 'Urdu',
  // Global Deepgram Nova-3 Languages
  ja: 'Japanese',
  ko: 'Korean',
  ru: 'Russian',
  it: 'Italian',
  nl: 'Dutch',
  tr: 'Turkish',
  pl: 'Polish',
  uk: 'Ukrainian',
  sv: 'Swedish',
  da: 'Danish',
  no: 'Norwegian',
  fi: 'Finnish',
  id: 'Indonesian',
  bg: 'Bulgarian',
  ca: 'Catalan',
  cs: 'Czech',
  el: 'Greek',
  et: 'Estonian',
  hu: 'Hungarian',
  lt: 'Lithuanian',
  lv: 'Latvian',
  ms: 'Malay',
  ro: 'Romanian',
  sk: 'Slovak',
  th: 'Thai',
  vi: 'Vietnamese',
  be: 'Belarusian',
  bs: 'Bosnian',
  hr: 'Croatian',
  sr: 'Serbian',
  tl: 'Tagalog',
};

// In-memory LRU cache for ultra-fast repeated lookup
const localTranslationCache = new Map<string, string>();
const MAX_LOCAL_CACHE = 5000;

export function normalizeLanguageCode(lang: string): string {
  if (!lang) return 'original';
  const trimmed = lang.trim().toLowerCase();
  if (trimmed === 'original' || trimmed === 'off') {
    return 'original';
  }
  if (trimmed === 'en' || trimmed === 'en-us' || trimmed === 'en-gb' || trimmed === 'en-in' || trimmed === 'en-au' || trimmed === 'en-nz' || trimmed === 'english') {
    return 'en';
  }
  const nameToCode: Record<string, string> = {
    french: 'fr',
    spanish: 'es',
    german: 'de',
    chinese: 'zh',
    yoruba: 'yo',
    hausa: 'ha',
    igbo: 'ig',
    hindi: 'hi',
    bengali: 'bn',
    gujarati: 'gu',
    kannada: 'kn',
    malayalam: 'ml',
    marathi: 'mr',
    punjabi: 'pa',
    tamil: 'ta',
    telugu: 'te',
    urdu: 'ur',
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
  if (nameToCode[trimmed]) return nameToCode[trimmed];
  return trimmed.split('-')[0];
}

async function translateViaGoogleGtx(text: string, targetLang: string): Promise<string | null> {
  const tl = targetLang === 'zh' ? 'zh-CN' : targetLang;
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(text)}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; Konn3ctTranslator/1.0)',
        'Accept': 'application/json',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`GTX HTTP ${res.status}`);
    }
    const data: any = await res.json();
    if (Array.isArray(data) && Array.isArray(data[0])) {
      const joined = data[0]
        .map((segment: any) => (Array.isArray(segment) && typeof segment[0] === 'string' ? segment[0] : ''))
        .join('')
        .trim();
      if (joined) return joined;
    }
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

function getLanguageOrthographyPrompt(targetLang: string): string {
  if (targetLang === 'yo') {
    return ' CRITICAL: Output natural conversational Nigerian Yoruba using FULL standard Yoruba orthography with complete tonal diacritics (Àmì Ohùn: acute accent ´ for high tone mí, grave accent ` for low tone dò, and sub-dotted letters ẹ, ọ, ṣ) on every applicable vowel and syllable so a Yoruba voice synthesizer pronounces the tones accurately.';
  }
  if (targetLang === 'ig') {
    return ' CRITICAL: Output natural conversational Nigerian Igbo using standard Ọnwụ orthography with sub-dotted vowels (ị, ọ, ụ), ṅ, and tone marks where helpful for accurate Igbo speech synthesis.';
  }
  if (targetLang === 'ha') {
    return ' CRITICAL: Output natural conversational Nigerian Hausa using standard Boko orthography (including ƙ, ɓ, ɗ).';
  }
  return '';
}

async function translateViaGemini(text: string, targetLang: string): Promise<string | null> {
  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) return null;
  const langName = LANGUAGE_NAME_MAP[targetLang] || targetLang;
  const orthoHint = getLanguageOrthographyPrompt(targetLang);
  const ai = new GoogleGenAI({ apiKey: geminiKey });
  const response = await ai.models.generateContent({
    model: 'gemini-2.5-flash',
    contents: `You are a real-time meeting caption translator. Translate the following spoken phrase into ${langName} (language code: '${targetLang}').${orthoHint} Return ONLY the translated text with no quotes, markdown, or explanation.\n\nText: ${text}`,
  });
  const out = response.text?.trim();
  return out || null;
}

async function translateViaOpenAI(text: string, targetLang: string): Promise<string | null> {
  const openaiApiKey = process.env.OPENAI_API_KEY;
  if (!openaiApiKey) return null;
  const openai = new OpenAI({ apiKey: openaiApiKey, timeout: 3500, maxRetries: 0 });
  const langName = LANGUAGE_NAME_MAP[targetLang] || targetLang;
  const orthoHint = getLanguageOrthographyPrompt(targetLang);
  const response = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    messages: [
      {
        role: 'system',
        content: `You are a real-time meeting translator. Translate the given text into ${langName} (language code '${targetLang}').${orthoHint} Return ONLY the translated text with no conversational filler, quotes, or markdown.`
      },
      {
        role: 'user',
        content: text
      }
    ],
    temperature: 0.1,
    max_tokens: 256,
  });
  const out = response.choices[0]?.message?.content?.trim();
  return out || null;
}

/**
 * Translates a single text string into the target language.
 * Uses a two-tier cache (In-Memory + Redis) and a 3-tier translation fallback:
 *   1. Google Translate Fast GTX (<80ms latency, ideal for live captions)
 *   2. Google Gemini (gemini-2.5-flash)
 *   3. OpenAI (gpt-4o-mini)
 */
export async function translateText(text: string, targetLanguage: string, sourceLanguage?: string): Promise<string> {
  const normLang = normalizeLanguageCode(targetLanguage);
  const normSource = sourceLanguage ? normalizeLanguageCode(sourceLanguage) : undefined;
  if (!text || !text.trim() || !normLang || normLang === 'original') {
    return text;
  }
  if (normSource && normSource !== 'original' && normLang === normSource) {
    return text;
  }

  const cleanText = text.trim();
  const cacheKey = `trans:v2:${normLang}:${Buffer.from(cleanText).toString('base64').substring(0, 64)}`;

  // 1. Check local in-memory cache
  if (localTranslationCache.has(cacheKey)) {
    return localTranslationCache.get(cacheKey)!;
  }

  // 2. Check Redis cache
  try {
    const cached = await redis.get(cacheKey);
    if (cached) {
      localTranslationCache.set(cacheKey, cached);
      return cached;
    }
  } catch (err: any) {
    logger.warn(`Redis translation cache get error: ${err?.message || err}`);
  }

  let translated: string | null = null;
  const isTonalAfricanLang = normLang === 'yo' || normLang === 'ig' || normLang === 'ha';

  if (isTonalAfricanLang) {
    // For Yoruba, Igbo, and Hausa, prioritize OpenAI gpt-4o-mini / Gemini 2.5 Flash first
    // so full tonal diacritics (Àmì Ohùn) and sub-dotted letters (ẹ, ọ, ṣ) are preserved for TTS.
    try {
      translated = await translateViaOpenAI(cleanText, normLang);
    } catch (openaiErr: any) {
      logger.warn(`[Translation] OpenAI tonal translation fallback for ${normLang}: ${openaiErr?.message || openaiErr}`);
    }

    if (!translated) {
      try {
        translated = await translateViaGemini(cleanText, normLang);
      } catch (geminiErr: any) {
        logger.warn(`[Translation] Gemini tonal translation fallback for ${normLang}: ${geminiErr?.message || geminiErr}`);
      }
    }

    if (!translated) {
      try {
        translated = await translateViaGoogleGtx(cleanText, normLang);
      } catch (gtxErr: any) {
        logger.error(`[Translation] All providers failed for target ${normLang}: ${gtxErr?.message || gtxErr}`);
      }
    }
  } else {
    // Tier 1: Ultra-low-latency Google Translate GTX endpoint (<80ms)
    try {
      translated = await translateViaGoogleGtx(cleanText, normLang);
    } catch (gtxErr: any) {
      logger.warn(`[Translation] GTX fallback triggered for ${normLang}: ${gtxErr?.message || gtxErr}`);
    }

    // Tier 2: OpenAI (gpt-4o-mini) fallback
    if (!translated) {
      try {
        translated = await translateViaOpenAI(cleanText, normLang);
      } catch (openaiErr: any) {
        logger.warn(`[Translation] OpenAI fallback triggered for ${normLang}: ${openaiErr?.message || openaiErr}`);
      }
    }

    // Tier 3: Google Gemini fallback
    if (!translated) {
      try {
        translated = await translateViaGemini(cleanText, normLang);
      } catch (geminiErr: any) {
        logger.error(`[Translation] All providers failed for target ${normLang}: ${geminiErr?.message || geminiErr}`);
      }
    }
  }

  if (!translated) {
    return text;
  }

  // Cache result in Redis for 24 hours
  await redis.set(cacheKey, translated, 'EX', 86400).catch(() => {});

  // Cache in local memory
  if (localTranslationCache.size > MAX_LOCAL_CACHE) {
    localTranslationCache.clear();
  }
  localTranslationCache.set(cacheKey, translated);

  return translated;
}

/**
 * Translates text into multiple target languages in parallel.
 */
export async function translateToMultipleLanguages(
  text: string,
  targetLanguages: string[],
  sourceLanguage?: string
): Promise<Record<string, string>> {
  const translations: Record<string, string> = {};
  if (!text || !targetLanguages || targetLanguages.length === 0) return translations;

  const normSource = sourceLanguage ? normalizeLanguageCode(sourceLanguage) : 'en';
  const uniqueLangs = Array.from(new Set(targetLanguages)).filter(l => {
    if (!l) return false;
    const norm = normalizeLanguageCode(l);
    return norm !== 'original' && norm !== normSource;
  });

  if (uniqueLangs.length === 0) return translations;

  await Promise.all(
    uniqueLangs.map(async (rawLang) => {
      try {
        const normLang = normalizeLanguageCode(rawLang);
        const trans = await translateText(text, normLang, normSource);
        if (trans) {
          translations[rawLang] = trans;
          translations[normLang] = trans;
        }
      } catch (e: any) {
        logger.warn(`Batch translation error for ${rawLang}: ${e?.message || e}`);
      }
    })
  );

  return translations;
}
