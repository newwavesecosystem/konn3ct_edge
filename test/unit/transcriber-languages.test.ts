import { describe, it, expect } from 'vitest';
import { resolveTranscriberLanguage, SUPPORTED_DG_SINGLE_LANGS } from '../../src/media/transcriber';
import { normalizeLanguageCode, LANGUAGE_NAME_MAP } from '../../src/services/translationService';

describe('Deepgram Nova-3 Indian & Global Language Support', () => {
  const indianCodes = ['hi', 'bn', 'gu', 'kn', 'ml', 'mr', 'pa', 'ta', 'te', 'ur'];
  const newNova3Codes = ['bg', 'ca', 'cs', 'el', 'et', 'hu', 'lt', 'lv', 'ms', 'ro', 'sk', 'th', 'vi', 'be', 'bs', 'hr', 'sr', 'tl'];

  it('supports all 11 Indian official & regional languages in transcriber and translationService', () => {
    expect(resolveTranscriberLanguage('en-IN')).toBe('en-IN');
    expect(resolveTranscriberLanguage('English (India)')).toBe('en-IN');
    expect(normalizeLanguageCode('en-IN')).toBe('en');

    for (const code of indianCodes) {
      expect(SUPPORTED_DG_SINGLE_LANGS.has(code)).toBe(true);
      expect(resolveTranscriberLanguage(code)).toBe(code);
      expect(normalizeLanguageCode(code)).toBe(code);
      expect(LANGUAGE_NAME_MAP[code]).toBeTruthy();
    }
  });

  it('supports all additional Deepgram Nova-3 global languages', () => {
    for (const code of newNova3Codes) {
      expect(SUPPORTED_DG_SINGLE_LANGS.has(code)).toBe(true);
      expect(resolveTranscriberLanguage(code)).toBe(code);
      expect(normalizeLanguageCode(code)).toBe(code);
      expect(LANGUAGE_NAME_MAP[code]).toBeTruthy();
    }
  });

  it('preserves Nigerian Spitch languages and multilingual auto-detect fallback', () => {
    expect(resolveTranscriberLanguage('yo')).toBe('yo');
    expect(resolveTranscriberLanguage('ig')).toBe('ig');
    expect(resolveTranscriberLanguage('ha')).toBe('ha');
    expect(resolveTranscriberLanguage('auto')).toBe('multi');
    expect(resolveTranscriberLanguage('unknown-lang')).toBe('multi');
  });
});
