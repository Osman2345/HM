import AsyncStorage from '@react-native-async-storage/async-storage';
import { I18n } from 'i18n-js';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Platform } from 'react-native';
import { translations, type TranslationKey, type UserLanguage } from './translations';

const LANGUAGE_STORAGE_KEY = 'userLanguage';
const i18n = new I18n(translations);

type LanguageContextValue = {
  language: UserLanguage;
  setLanguage: (language: UserLanguage) => void;
  t: (key: TranslationKey) => string;
};

const LanguageContext = createContext<LanguageContextValue | null>(null);

const readStoredLanguage = async (): Promise<UserLanguage> => {
  const stored = Platform.OS === 'web'
    ? typeof window !== 'undefined' ? window.localStorage.getItem(LANGUAGE_STORAGE_KEY) : null
    : await AsyncStorage.getItem(LANGUAGE_STORAGE_KEY);
  return stored === 'fr' || stored === 'es' ? stored : 'en';
};

const persistLanguage = async (language: UserLanguage) => {
  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined') window.localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
    return;
  }
  await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, language);
};

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const [language, updateLanguage] = useState<UserLanguage>('en');

  useEffect(() => {
    let active = true;
    void readStoredLanguage()
      .then((storedLanguage) => {
        if (active) updateLanguage(storedLanguage);
      })
      .catch((error: unknown) => {
        console.error('Unable to load the saved customer language.', error);
      });
    return () => {
      active = false;
    };
  }, []);

  const setLanguage = useCallback((nextLanguage: UserLanguage) => {
    updateLanguage(nextLanguage);
    void persistLanguage(nextLanguage).catch((error: unknown) => {
      console.error('Unable to save the customer language.', error);
    });
  }, []);

  const t = useCallback((key: TranslationKey) => {
    i18n.locale = language;
    return i18n.t(key, { defaultValue: key });
  }, [language]);

  const value = useMemo(() => ({ language, setLanguage, t }), [language, setLanguage, t]);
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage() {
  const context = useContext(LanguageContext);
  if (!context) throw new Error('useLanguage must be used within a LanguageProvider.');
  return context;
}

export function translateDatabaseFeature(value: string, language: UserLanguage): string {
  const normalized = value.trim().toLowerCase();
  const translationsByFeature: Record<string, Record<UserLanguage, string>> = {
    queenbed: { en: 'queenbed', fr: 'lit queen-size', es: 'cama queen' },
    'queen bed': { en: 'Queen bed', fr: 'lit queen-size', es: 'cama queen' },
    balcony: { en: 'balcony', fr: 'balcon', es: 'balcón' },
    wifi: { en: 'wifi', fr: 'wifi', es: 'wifi' },
  };
  return translationsByFeature[normalized]?.[language] ?? value;
}
