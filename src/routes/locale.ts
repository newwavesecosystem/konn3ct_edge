import { Router, Request, Response } from 'express';

export const localeRouter = Router();

/**
 * ISO-3166-1 alpha-2 country code -> default official spoken & translation language
 * aligned with Deepgram Nova-3 supported languages in Konn3ct.
 */
export const COUNTRY_OFFICIAL_LANGUAGE_MAP: Record<
  string,
  { spoken: string; translation: string }
> = {
  // Africa — English official
  NG: { spoken: 'en', translation: 'en' },
  GH: { spoken: 'en', translation: 'en' },
  KE: { spoken: 'en', translation: 'en' },
  ZA: { spoken: 'en', translation: 'en' },
  UG: { spoken: 'en', translation: 'en' },
  TZ: { spoken: 'en', translation: 'en' },
  RW: { spoken: 'en', translation: 'en' },
  ZM: { spoken: 'en', translation: 'en' },
  ZW: { spoken: 'en', translation: 'en' },
  BW: { spoken: 'en', translation: 'en' },
  NA: { spoken: 'en', translation: 'en' },
  SL: { spoken: 'en', translation: 'en' },
  LR: { spoken: 'en', translation: 'en' },
  GM: { spoken: 'en', translation: 'en' },
  MW: { spoken: 'en', translation: 'en' },
  MU: { spoken: 'en', translation: 'en' },

  // Africa — French official
  SN: { spoken: 'fr', translation: 'fr' },
  CI: { spoken: 'fr', translation: 'fr' },
  CM: { spoken: 'fr', translation: 'fr' },
  BJ: { spoken: 'fr', translation: 'fr' },
  TG: { spoken: 'fr', translation: 'fr' },
  ML: { spoken: 'fr', translation: 'fr' },
  BF: { spoken: 'fr', translation: 'fr' },
  NE: { spoken: 'fr', translation: 'fr' },
  CD: { spoken: 'fr', translation: 'fr' },
  CG: { spoken: 'fr', translation: 'fr' },
  GA: { spoken: 'fr', translation: 'fr' },
  GN: { spoken: 'fr', translation: 'fr' },
  TD: { spoken: 'fr', translation: 'fr' },
  CF: { spoken: 'fr', translation: 'fr' },
  MG: { spoken: 'fr', translation: 'fr' },

  // Africa — Portuguese official
  AO: { spoken: 'pt', translation: 'pt' },
  MZ: { spoken: 'pt', translation: 'pt' },
  CV: { spoken: 'pt', translation: 'pt' },
  GW: { spoken: 'pt', translation: 'pt' },

  // Africa & Middle East — Arabic official
  EG: { spoken: 'ar', translation: 'ar' },
  MA: { spoken: 'ar', translation: 'ar' },
  DZ: { spoken: 'ar', translation: 'ar' },
  TN: { spoken: 'ar', translation: 'ar' },
  LY: { spoken: 'ar', translation: 'ar' },
  SD: { spoken: 'ar', translation: 'ar' },
  SA: { spoken: 'ar', translation: 'ar' },
  AE: { spoken: 'ar', translation: 'ar' },
  QA: { spoken: 'ar', translation: 'ar' },
  KW: { spoken: 'ar', translation: 'ar' },
  BH: { spoken: 'ar', translation: 'ar' },
  OM: { spoken: 'ar', translation: 'ar' },
  JO: { spoken: 'ar', translation: 'ar' },
  LB: { spoken: 'ar', translation: 'ar' },
  IQ: { spoken: 'ar', translation: 'ar' },
  SY: { spoken: 'ar', translation: 'ar' },
  YE: { spoken: 'ar', translation: 'ar' },
  PS: { spoken: 'ar', translation: 'ar' },

  // Americas & Oceania — English
  US: { spoken: 'en', translation: 'en' },
  GB: { spoken: 'en', translation: 'en' },
  IE: { spoken: 'en', translation: 'en' },
  CA: { spoken: 'en', translation: 'en' },
  AU: { spoken: 'en', translation: 'en' },
  NZ: { spoken: 'en', translation: 'en' },
  JM: { spoken: 'en', translation: 'en' },
  TT: { spoken: 'en', translation: 'en' },
  BB: { spoken: 'en', translation: 'en' },

  // Americas & Europe — Spanish
  ES: { spoken: 'es', translation: 'es' },
  MX: { spoken: 'es', translation: 'es' },
  CO: { spoken: 'es', translation: 'es' },
  AR: { spoken: 'es', translation: 'es' },
  CL: { spoken: 'es', translation: 'es' },
  PE: { spoken: 'es', translation: 'es' },
  VE: { spoken: 'es', translation: 'es' },
  EC: { spoken: 'es', translation: 'es' },
  GT: { spoken: 'es', translation: 'es' },
  CU: { spoken: 'es', translation: 'es' },
  DO: { spoken: 'es', translation: 'es' },
  BO: { spoken: 'es', translation: 'es' },
  PY: { spoken: 'es', translation: 'es' },
  UY: { spoken: 'es', translation: 'es' },
  CR: { spoken: 'es', translation: 'es' },
  PA: { spoken: 'es', translation: 'es' },
  HN: { spoken: 'es', translation: 'es' },
  SV: { spoken: 'es', translation: 'es' },
  NI: { spoken: 'es', translation: 'es' },

  // Europe
  FR: { spoken: 'fr', translation: 'fr' },
  DE: { spoken: 'de', translation: 'de' },
  AT: { spoken: 'de', translation: 'de' },
  CH: { spoken: 'de', translation: 'de' },
  IT: { spoken: 'it', translation: 'it' },
  PT: { spoken: 'pt', translation: 'pt' },
  BR: { spoken: 'pt', translation: 'pt' },
  NL: { spoken: 'nl', translation: 'nl' },
  BE: { spoken: 'nl', translation: 'nl' },
  PL: { spoken: 'pl', translation: 'pl' },
  RU: { spoken: 'ru', translation: 'ru' },
  UA: { spoken: 'uk', translation: 'uk' },
  BY: { spoken: 'be', translation: 'be' },
  SE: { spoken: 'sv', translation: 'sv' },
  NO: { spoken: 'no', translation: 'no' },
  DK: { spoken: 'da', translation: 'da' },
  FI: { spoken: 'fi', translation: 'fi' },
  CZ: { spoken: 'cs', translation: 'cs' },
  SK: { spoken: 'sk', translation: 'sk' },
  RO: { spoken: 'ro', translation: 'ro' },
  BG: { spoken: 'bg', translation: 'bg' },
  GR: { spoken: 'el', translation: 'el' },
  HU: { spoken: 'hu', translation: 'hu' },
  HR: { spoken: 'hr', translation: 'hr' },
  RS: { spoken: 'sr', translation: 'sr' },
  BA: { spoken: 'bs', translation: 'bs' },
  EE: { spoken: 'et', translation: 'et' },
  LV: { spoken: 'lv', translation: 'lv' },
  LT: { spoken: 'lt', translation: 'lt' },
  TR: { spoken: 'tr', translation: 'tr' },

  // South, East & Southeast Asia
  IN: { spoken: 'en-IN', translation: 'en' },
  PK: { spoken: 'ur', translation: 'ur' },
  BD: { spoken: 'bn', translation: 'bn' },
  CN: { spoken: 'zh', translation: 'zh' },
  TW: { spoken: 'zh', translation: 'zh' },
  HK: { spoken: 'zh', translation: 'zh' },
  SG: { spoken: 'en', translation: 'en' },
  JP: { spoken: 'ja', translation: 'ja' },
  KR: { spoken: 'ko', translation: 'ko' },
  ID: { spoken: 'id', translation: 'id' },
  MY: { spoken: 'ms', translation: 'ms' },
  VN: { spoken: 'vi', translation: 'vi' },
  TH: { spoken: 'th', translation: 'th' },
  PH: { spoken: 'tl', translation: 'tl' },
};

const SUPPORTED_SPOKEN_SET = new Set([
  'en', 'en-IN', 'yo', 'ha', 'ig',
  'hi', 'bn', 'gu', 'kn', 'ml', 'mr', 'pa', 'ta', 'te', 'ur',
  'ar', 'be', 'bs', 'bg', 'ca', 'zh', 'hr', 'cs', 'da', 'nl',
  'et', 'fi', 'fr', 'de', 'el', 'hu', 'id', 'it', 'ja', 'ko',
  'lv', 'lt', 'ms', 'no', 'pl', 'pt', 'ro', 'ru', 'sr', 'sk',
  'es', 'sv', 'tl', 'th', 'tr', 'uk', 'vi',
]);

export function parseAcceptLanguageHeader(header?: string): { spoken: string; translation: string } | null {
  if (!header) return null;
  const parts = header
    .split(',')
    .map((p) => p.split(';')[0]?.trim())
    .filter(Boolean);

  for (const tag of parts) {
    if (tag.toLowerCase() === 'en-in') {
      return { spoken: 'en-IN', translation: 'en' };
    }
    const base = tag.split('-')[0].toLowerCase();
    if (SUPPORTED_SPOKEN_SET.has(base)) {
      return { spoken: base, translation: base };
    }
  }
  return null;
}

export function resolveRequestLocale(req: Pick<Request, 'headers'>): {
  country: string | null;
  spokenLanguage: string;
  translationLanguage: string;
  source: 'cf-ipcountry' | 'accept-language' | 'default';
} {
  const rawCountry =
    (req.headers['cf-ipcountry'] as string | undefined) ||
    (req.headers['x-country-code'] as string | undefined) ||
    (req.headers['x-vercel-ip-country'] as string | undefined);

  const country = rawCountry ? rawCountry.trim().toUpperCase() : null;
  if (country && country !== 'XX' && country !== 'T1' && COUNTRY_OFFICIAL_LANGUAGE_MAP[country]) {
    const mapped = COUNTRY_OFFICIAL_LANGUAGE_MAP[country];
    return {
      country,
      spokenLanguage: mapped.spoken,
      translationLanguage: mapped.translation,
      source: 'cf-ipcountry',
    };
  }

  const acceptLang = parseAcceptLanguageHeader(req.headers['accept-language'] as string | undefined);
  if (acceptLang) {
    return {
      country: country && country !== 'XX' && country !== 'T1' ? country : null,
      spokenLanguage: acceptLang.spoken,
      translationLanguage: acceptLang.translation,
      source: 'accept-language',
    };
  }

  return {
    country: country && country !== 'XX' && country !== 'T1' ? country : null,
    spokenLanguage: 'en',
    translationLanguage: 'en',
    source: 'default',
  };
}

/**
 * GET /api/locale
 * Returns the caller's Cloudflare IP country and default official spoken/translation language.
 */
localeRouter.get('/', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  return res.json(resolveRequestLocale(req));
});
