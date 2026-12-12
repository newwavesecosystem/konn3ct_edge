import { describe, it, expect } from 'vitest';
import { resolveRequestLocale, parseAcceptLanguageHeader } from '../../src/routes/locale';
import { detectDeviceCaptionLanguages, mapLocaleTagToMobileLanguages } from '../../konn3ct-mobile/src/utils/localeLanguage';

describe('Backend Cloudflare /api/locale Resolver', () => {
  it('maps Cloudflare cf-ipcountry headers to official spoken & translation languages', () => {
    expect(resolveRequestLocale({ headers: { 'cf-ipcountry': 'NG' } })).toEqual({
      country: 'NG',
      spokenLanguage: 'en',
      translationLanguage: 'en',
      source: 'cf-ipcountry',
    });

    expect(resolveRequestLocale({ headers: { 'cf-ipcountry': 'SN' } })).toEqual({
      country: 'SN',
      spokenLanguage: 'fr',
      translationLanguage: 'fr',
      source: 'cf-ipcountry',
    });

    expect(resolveRequestLocale({ headers: { 'cf-ipcountry': 'IN' } })).toEqual({
      country: 'IN',
      spokenLanguage: 'en-IN',
      translationLanguage: 'en',
      source: 'cf-ipcountry',
    });

    expect(resolveRequestLocale({ headers: { 'cf-ipcountry': 'BR' } })).toEqual({
      country: 'BR',
      spokenLanguage: 'pt',
      translationLanguage: 'pt',
      source: 'cf-ipcountry',
    });

    expect(resolveRequestLocale({ headers: { 'cf-ipcountry': 'SA' } })).toEqual({
      country: 'SA',
      spokenLanguage: 'ar',
      translationLanguage: 'ar',
      source: 'cf-ipcountry',
    });
  });

  it('ignores Cloudflare unknown/Tor codes (XX/T1) and falls back to Accept-Language header', () => {
    expect(
      resolveRequestLocale({
        headers: { 'cf-ipcountry': 'XX', 'accept-language': 'es-MX,es;q=0.9,en;q=0.8' },
      })
    ).toEqual({
      country: null,
      spokenLanguage: 'es',
      translationLanguage: 'es',
      source: 'accept-language',
    });

    expect(parseAcceptLanguageHeader('en-IN,hi-IN;q=0.8')).toEqual({
      spoken: 'en-IN',
      translation: 'en',
    });
  });

  it('falls back safely to English when no headers are present', () => {
    expect(resolveRequestLocale({ headers: {} })).toEqual({
      country: null,
      spokenLanguage: 'en',
      translationLanguage: 'en',
      source: 'default',
    });
  });
});

describe('Mobile Device Locale Caption Language Detector', () => {
  it('maps BCP-47 device locales to supported spoken and translation languages', () => {
    expect(mapLocaleTagToMobileLanguages('fr-FR')).toEqual({
      spokenLanguage: 'fr',
      translationLanguage: 'fr',
    });
    expect(mapLocaleTagToMobileLanguages('hi-IN')).toEqual({
      spokenLanguage: 'hi',
      translationLanguage: 'hi',
    });
    expect(mapLocaleTagToMobileLanguages('en-IN')).toEqual({
      spokenLanguage: 'en-IN',
      translationLanguage: 'en',
    });
    expect(mapLocaleTagToMobileLanguages('fil-PH')).toEqual({
      spokenLanguage: 'tl',
      translationLanguage: 'tl',
    });
  });

  it('prioritizes saved user preference over device locale', () => {
    const res = detectDeviceCaptionLanguages('fr-FR', 'yo', 'en');
    expect(res.spokenLanguage).toBe('yo');
    expect(res.translationLanguage).toBe('en');
    expect(res.hasSavedSpoken).toBe(true);
    expect(res.hasSavedTranslation).toBe(true);
  });

  it('falls back to auto/en when device locale is unsupported', () => {
    const res = detectDeviceCaptionLanguages('zz-ZZ', null, null);
    expect(res.spokenLanguage).toBe('auto');
    expect(res.translationLanguage).toBe('en');
    expect(res.matchedFromDevice).toBe(false);
  });
});
