export interface CaptionLanguageOption {
  value: string;
  label: string;
}

const CORE_LANGUAGES: CaptionLanguageOption[] = [
  // Primary & Nigerian languages
  { value: "en", label: "English" },
  { value: "en-IN", label: "English (India)" },
  { value: "yo", label: "Yoruba" },
  { value: "ha", label: "Hausa" },
  { value: "ig", label: "Igbo" },
  // Indian Official & Regional Languages (Deepgram Nova-3)
  { value: "hi", label: "Hindi (हिन्दी)" },
  { value: "bn", label: "Bengali (বাংলা)" },
  { value: "gu", label: "Gujarati (ગુજરાતી)" },
  { value: "kn", label: "Kannada (ಕನ್ನಡ)" },
  { value: "ml", label: "Malayalam (മലയാളം)" },
  { value: "mr", label: "Marathi (मराठी)" },
  { value: "pa", label: "Punjabi (ਪੰਜਾਬੀ)" },
  { value: "ta", label: "Tamil (தமிழ்)" },
  { value: "te", label: "Telugu (తెలుగు)" },
  { value: "ur", label: "Urdu (اردو)" },
  // All Other Deepgram Nova-3 Supported Languages (alphabetical)
  { value: "ar", label: "Arabic" },
  { value: "be", label: "Belarusian" },
  { value: "bs", label: "Bosnian" },
  { value: "bg", label: "Bulgarian" },
  { value: "ca", label: "Catalan" },
  { value: "zh", label: "Chinese" },
  { value: "hr", label: "Croatian" },
  { value: "cs", label: "Czech" },
  { value: "da", label: "Danish" },
  { value: "nl", label: "Dutch" },
  { value: "et", label: "Estonian" },
  { value: "fi", label: "Finnish" },
  { value: "fr", label: "French" },
  { value: "de", label: "German" },
  { value: "el", label: "Greek" },
  { value: "hu", label: "Hungarian" },
  { value: "id", label: "Indonesian" },
  { value: "it", label: "Italian" },
  { value: "ja", label: "Japanese" },
  { value: "ko", label: "Korean" },
  { value: "lv", label: "Latvian" },
  { value: "lt", label: "Lithuanian" },
  { value: "ms", label: "Malay" },
  { value: "no", label: "Norwegian" },
  { value: "pl", label: "Polish" },
  { value: "pt", label: "Portuguese" },
  { value: "ro", label: "Romanian" },
  { value: "ru", label: "Russian" },
  { value: "sr", label: "Serbian" },
  { value: "sk", label: "Slovak" },
  { value: "es", label: "Spanish" },
  { value: "sv", label: "Swedish" },
  { value: "tl", label: "Tagalog" },
  { value: "th", label: "Thai" },
  { value: "tr", label: "Turkish" },
  { value: "uk", label: "Ukrainian" },
  { value: "vi", label: "Vietnamese" },
];

export const SPOKEN_LANGUAGE_OPTIONS: CaptionLanguageOption[] = [
  { value: "auto", label: "Auto-detect (Multilingual)" },
  ...CORE_LANGUAGES,
];

export const AUTO_DETECT_LANGUAGE_HINT =
  "Auto-detect supports English, Hindi, Spanish, French, German, Italian, Japanese, Dutch, Portuguese, and Russian. For other regional or local languages (e.g., Tamil, Bengali, Yoruba), select your spoken language directly.";

export const TRANSLATION_LANGUAGE_OPTIONS: CaptionLanguageOption[] = [
  { value: "original", label: "Original Language (Off)" },
  ...CORE_LANGUAGES.filter((l) => l.value !== "en-IN"),
];

export const SPOKEN_LANGUAGE_STORAGE_KEY = "konn3ct_spoken_language";
export const TRANSLATION_LANGUAGE_STORAGE_KEY = "konn3ct_translation_language";

const SUPPORTED_SPOKEN_VALUES = new Set(SPOKEN_LANGUAGE_OPTIONS.map((l) => l.value));
const SUPPORTED_TRANSLATION_VALUES = new Set(TRANSLATION_LANGUAGE_OPTIONS.map((l) => l.value));

/**
 * Resolves a BCP-47 locale tag (e.g. "fr-FR", "hi-IN", "en-IN", "en-NG", "zh-CN")
 * into our supported spoken and translation language codes.
 */
export function mapLocaleTagToCaptionLanguages(
  tag?: string | null
): { spokenLanguage: string; translationLanguage: string } | null {
  if (!tag || typeof tag !== "string") return null;
  const trimmed = tag.trim();
  if (!trimmed) return null;

  if (trimmed.toLowerCase() === "en-in") {
    return { spokenLanguage: "en-IN", translationLanguage: "en" };
  }

  const base = trimmed.split(/[-_]/)[0].toLowerCase();
  // Map legacy Filipino/Hebrew/Norwegian tags cleanly
  const normalized =
    base === "fil" ? "tl" :
    base === "nb" || base === "nn" ? "no" :
    base;

  if (SUPPORTED_SPOKEN_VALUES.has(normalized)) {
    return {
      spokenLanguage: normalized,
      translationLanguage: SUPPORTED_TRANSLATION_VALUES.has(normalized) ? normalized : "en",
    };
  }
  return null;
}

/**
 * Detects default spoken & translation languages synchronously from browser locales
 * (respecting any previously saved user preference in localStorage).
 */
export function detectInitialCaptionLanguages(
  browserLocales?: readonly string[] | null,
  savedSpoken?: string | null,
  savedTranslation?: string | null
): {
  spokenLanguage: string;
  translationLanguage: string;
  hasSavedSpoken: boolean;
  hasSavedTranslation: boolean;
  matchedFromBrowser: boolean;
} {
  const validSavedSpoken =
    savedSpoken && SUPPORTED_SPOKEN_VALUES.has(savedSpoken) ? savedSpoken : null;
  const validSavedTranslation =
    savedTranslation && SUPPORTED_TRANSLATION_VALUES.has(savedTranslation)
      ? savedTranslation
      : null;

  const locales =
    browserLocales ??
    (typeof navigator !== "undefined"
      ? (Array.isArray(navigator.languages) && navigator.languages.length > 0
          ? navigator.languages
          : navigator.language
          ? [navigator.language]
          : [])
      : []);

  let browserMatch: { spokenLanguage: string; translationLanguage: string } | null = null;
  for (const tag of locales) {
    const match = mapLocaleTagToCaptionLanguages(tag);
    if (match) {
      browserMatch = match;
      break;
    }
  }

  return {
    spokenLanguage: validSavedSpoken ?? browserMatch?.spokenLanguage ?? "auto",
    translationLanguage: validSavedTranslation ?? browserMatch?.translationLanguage ?? "en",
    hasSavedSpoken: Boolean(validSavedSpoken),
    hasSavedTranslation: Boolean(validSavedTranslation),
    matchedFromBrowser: Boolean(browserMatch),
  };
}

