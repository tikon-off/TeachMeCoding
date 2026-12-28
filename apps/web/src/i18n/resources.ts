import type { BusinessErrorCode } from '@remind-me-how-to-code/contracts'
import commonEn from './locales/en/common.json'
import homeEn from './locales/en/home.json'
import settingsEn from './locales/en/settings.json'
import learningEn from './locales/en/learning.json'
import workbenchEn from './locales/en/workbench.json'
import assessmentEn from './locales/en/assessment.json'
import libraryEn from './locales/en/library.json'
import errorsEn from './locales/en/errors.json'

export const resources = {
  en: { common: commonEn, home: homeEn, settings: settingsEn, learning: learningEn, workbench: workbenchEn, assessment: assessmentEn, library: libraryEn, errors: errorsEn satisfies Record<BusinessErrorCode, string> },
}

export type TranslationNamespace = keyof typeof resources.en
