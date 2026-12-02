import { describe, it, expect } from "vitest";
import {
  AUTO_DETECT_LANGUAGE_HINT,
  SPOKEN_LANGUAGE_OPTIONS,
  TRANSLATION_LANGUAGE_OPTIONS,
} from "../caption-languages";

describe("caption-languages", () => {
  it("includes all 11 Indian official and regional languages for spoken STT", () => {
    const spokenCodes = new Set(SPOKEN_LANGUAGE_OPTIONS.map((o) => o.value));
    const indianCodes = [
      "en-IN",
      "hi",
      "bn",
      "gu",
      "kn",
      "ml",
      "mr",
      "pa",
      "ta",
      "te",
      "ur",
    ];
    for (const code of indianCodes) {
      expect(spokenCodes.has(code)).toBe(true);
    }
  });

  it("includes all Deepgram Nova-3 global languages and preserves Nigerian languages", () => {
    const spokenCodes = new Set(SPOKEN_LANGUAGE_OPTIONS.map((o) => o.value));
    const expectedCodes = [
      "auto",
      "en",
      "yo",
      "ha",
      "ig",
      "ar",
      "be",
      "bs",
      "bg",
      "ca",
      "zh",
      "hr",
      "cs",
      "da",
      "nl",
      "et",
      "fi",
      "fr",
      "de",
      "el",
      "hu",
      "id",
      "it",
      "ja",
      "ko",
      "lv",
      "lt",
      "ms",
      "no",
      "pl",
      "pt",
      "ro",
      "ru",
      "sr",
      "sk",
      "es",
      "sv",
      "tl",
      "th",
      "tr",
      "uk",
      "vi",
    ];
    for (const code of expectedCodes) {
      expect(spokenCodes.has(code)).toBe(true);
    }
  });

  it("has no duplicate language codes and excludes en-IN from translation targets", () => {
    const spokenValues = SPOKEN_LANGUAGE_OPTIONS.map((o) => o.value);
    expect(new Set(spokenValues).size).toBe(spokenValues.length);

    const translationValues = TRANSLATION_LANGUAGE_OPTIONS.map((o) => o.value);
    expect(new Set(translationValues).size).toBe(translationValues.length);
    expect(translationValues[0]).toBe("original");
    expect(translationValues).not.toContain("en-IN");
    expect(translationValues).toContain("hi");
    expect(translationValues).toContain("ta");
  });

  it("provides a clear Auto-detect multilingual helper hint listing supported languages", () => {
    for (const lang of [
      "English",
      "Hindi",
      "Spanish",
      "French",
      "German",
      "Italian",
      "Japanese",
      "Dutch",
      "Portuguese",
      "Russian",
    ]) {
      expect(AUTO_DETECT_LANGUAGE_HINT).toContain(lang);
    }
    expect(AUTO_DETECT_LANGUAGE_HINT).toMatch(/select your spoken language directly/i);
  });
});
