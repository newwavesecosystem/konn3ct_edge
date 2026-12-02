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
