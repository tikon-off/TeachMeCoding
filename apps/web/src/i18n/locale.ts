export const supportedLanguages = ['en'] as const
export type Language = typeof supportedLanguages[number]
export type LanguagePreference = Language | 'system'
export const languageStorageKey = 'rmhtc-language'
export const legacyLanguageStorageKey = 'tmc-language'

const isSupported = (value: unknown): value is Language => supportedLanguages.some((language) => language === value)

// A stored value that names a language this build no longer ships (for example an old "zh-CN") is ignored.
export function languagePreference(value: unknown): LanguagePreference {
  return isSupported(value) ? value : 'system'
}

export function resolveLanguage(preference: LanguagePreference, languages: readonly string[]): Language {
  if (preference !== 'system') return preference
  for (const language of languages) {
    try {
      const { language: base } = new Intl.Locale(language)
      if (isSupported(base)) return base
    } catch { /* Ignore malformed browser tags and try the next preference. */ }
  }
  return 'en'
}
