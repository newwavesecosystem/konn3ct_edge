const SUPPORTED_SPOKEN_CODES = new Set([
  'auto', 'en', 'en-IN', 'yo', 'ha', 'ig',
  'hi', 'bn', 'gu', 'kn', 'ml', 'mr', 'pa', 'ta', 'te', 'ur',
  'ar', 'be', 'bs', 'bg', 'ca', 'zh', 'hr', 'cs', 'da', 'nl',
  'et', 'fi', 'fr', 'de', 'el', 'hu', 'id', 'it', 'ja', 'ko',
  'lv', 'lt', 'ms', 'no', 'pl', 'pt', 'ro', 'ru', 'sr', 'sk',
  'es', 'sv', 'tl', 'th', 'tr', 'uk', 'vi',
]);

const SUPPORTED_TRANSLATION_CODES = new Set(
  Array.from(SUPPORTED_SPOKEN_CODES).filter((c) => c !== 'auto' && c !== 'en-IN').concat(['original'])
);

export function mapLocaleTagToMobileLanguages(
  tag?: string | null
): { spokenLanguage: string; translationLanguage: string } | null {
  if (!tag || typeof tag !== 'string') return null;
  const trimmed = tag.trim();
  if (!trimmed) return null;

  if (trimmed.toLowerCase() === 'en-in') {
    return { spokenLanguage: 'en-IN', translationLanguage: 'en' };
  }

  const base = trimmed.split(/[-_]/)[0].toLowerCase();
  const normalized =
    base === 'fil' ? 'tl' :
    base === 'nb' || base === 'nn' ? 'no' :
    base;

  if (SUPPORTED_SPOKEN_CODES.has(normalized)) {
    return {
      spokenLanguage: normalized,
      translationLanguage: SUPPORTED_TRANSLATION_CODES.has(normalized) ? normalized : 'en',
    };
  }
  return null;
}

export function detectDeviceCaptionLanguages(
  deviceLocale?: string | null,
  savedSpoken?: string | null,
  savedTranslation?: string | null
): {
  spokenLanguage: string;
  translationLanguage: string;
  hasSavedSpoken: boolean;
  hasSavedTranslation: boolean;
  matchedFromDevice: boolean;
} {
  const validSavedSpoken =
    savedSpoken && SUPPORTED_SPOKEN_CODES.has(savedSpoken) ? savedSpoken : null;
  const validSavedTranslation =
    savedTranslation && SUPPORTED_TRANSLATION_CODES.has(savedTranslation)
      ? savedTranslation
      : null;

  let resolvedLocale = deviceLocale;
  if (!resolvedLocale) {
    try {
      resolvedLocale = Intl.DateTimeFormat().resolvedOptions().locale;
    } catch {
      resolvedLocale = null;
    }
  }

  const match = mapLocaleTagToMobileLanguages(resolvedLocale);
  return {
    spokenLanguage: validSavedSpoken ?? match?.spokenLanguage ?? 'auto',
    translationLanguage: validSavedTranslation ?? match?.translationLanguage ?? 'en',
    hasSavedSpoken: Boolean(validSavedSpoken),
    hasSavedTranslation: Boolean(validSavedTranslation),
    matchedFromDevice: Boolean(match),
  };
}
