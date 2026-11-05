import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { LangCode } from '../config/translations';

const LANG_STORAGE_KEY = '@konn3ct_language';

interface LanguageState {
  lang: LangCode;
  isHydrated: boolean;
  setLang: (lang: LangCode) => void;
  hydrate: () => Promise<void>;
}

export const useLanguageStore = create<LanguageState>((set) => ({
  lang: 'en',
  isHydrated: false,
  setLang: (lang) => {
    set({ lang });
    AsyncStorage.setItem(LANG_STORAGE_KEY, lang).catch(() => {});
  },
  hydrate: async () => {
    try {
      const saved = await AsyncStorage.getItem(LANG_STORAGE_KEY);
      if (saved === 'en' || saved === 'fr' || saved === 'sw') {
        set({ lang: saved, isHydrated: true });
      } else {
        set({ isHydrated: true });
      }
    } catch {
      set({ isHydrated: true });
    }
  },
}));
