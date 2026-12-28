import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import i18n from './index'
import { readSavedPreference } from '@/lib/saved-preference'
import { languagePreference, languageStorageKey, legacyLanguageStorageKey, resolveLanguage, type Language, type LanguagePreference } from './locale'

function savedPreference(): LanguagePreference {
  try { return languagePreference(readSavedPreference(languageStorageKey, legacyLanguageStorageKey)) }
  catch { return 'system' }
}

function applyLanguage(language: Language) {
  void i18n.changeLanguage(language)
  const t = i18n.getFixedT(language, 'common')
  document.documentElement.lang = language
  document.title = t('document.title')
  document.querySelector('meta[name="description"]')?.setAttribute('content', t('document.description'))
}

export function initializeLanguage() {
  applyLanguage(resolveLanguage(savedPreference(), navigator.languages))
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [preference, setPreference] = useState(savedPreference)
  const [languages, setLanguages] = useState(() => [...navigator.languages])
  const language = resolveLanguage(preference, languages)
  useLayoutEffect(() => { applyLanguage(language) }, [language])
  useEffect(() => {
    const updateBrowser = () => setLanguages([...navigator.languages])
    const updatePreference = (event: StorageEvent) => {
      if (event.key === languageStorageKey || event.key === null) setPreference(savedPreference())
    }
    window.addEventListener('languagechange', updateBrowser)
    window.addEventListener('storage', updatePreference)
    return () => {
      window.removeEventListener('languagechange', updateBrowser)
      window.removeEventListener('storage', updatePreference)
    }
  }, [])
  return children
}
