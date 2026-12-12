import { describe, it, expect } from 'vitest';
import {
  detectInitialCaptionLanguages,
  mapLocaleTagToCaptionLanguages,
} from '../lib/caption-languages';

describe('Web Browser Locale Caption Language Detector', () => {
  it('maps browser locale tags to official spoken and translation languages', () => {
    expect(mapLocaleTagToCaptionLanguages('en-NG')).toEqual({
      spokenLanguage: 'en',
      translationLanguage: 'en',
    });
    expect(mapLocaleTagToCaptionLanguages('en-IN')).toEqual({
      spokenLanguage: 'en-IN',
      translationLanguage: 'en',
    });
    expect(mapLocaleTagToCaptionLanguages('ta-IN')).toEqual({
      spokenLanguage: 'ta',
      translationLanguage: 'ta',
    });
    expect(mapLocaleTagToCaptionLanguages('fr-SN')).toEqual({
      spokenLanguage: 'fr',
      translationLanguage: 'fr',
    });
    expect(mapLocaleTagToCaptionLanguages('nb-NO')).toEqual({
      spokenLanguage: 'no',
      translationLanguage: 'no',
    });
  });

  it('detects from navigator.languages priority order and preserves saved preferences', () => {
    const fromBrowser = detectInitialCaptionLanguages(['zz-ZZ', 'de-DE', 'en-US'], null, null);
    expect(fromBrowser.spokenLanguage).toBe('de');
    expect(fromBrowser.translationLanguage).toBe('de');
    expect(fromBrowser.matchedFromBrowser).toBe(true);

    const withSaved = detectInitialCaptionLanguages(['de-DE'], 'yo', 'original');
    expect(withSaved.spokenLanguage).toBe('yo');
    expect(withSaved.translationLanguage).toBe('original');
    expect(withSaved.hasSavedSpoken).toBe(true);
    expect(withSaved.hasSavedTranslation).toBe(true);
  });

  it('marks matchedFromBrowser=false when no browser locale matches so /api/locale fallback runs', () => {
    const unmatched = detectInitialCaptionLanguages(['zz-ZZ'], null, null);
    expect(unmatched.spokenLanguage).toBe('auto');
    expect(unmatched.translationLanguage).toBe('en');
    expect(unmatched.matchedFromBrowser).toBe(false);
  });
});
