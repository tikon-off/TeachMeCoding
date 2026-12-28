type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

// Before the product was renamed, preferences were saved under tmc-* keys. The first read under the new key moves
// the old value over, so a returning learner keeps their choice. Remove the legacy argument in the release after next.
export function readSavedPreference(key: string, legacyKey: string, storage: Store = localStorage): string | null {
  const value = storage.getItem(key)
  if (value !== null) return value
  const legacy = storage.getItem(legacyKey)
  if (legacy === null) return null
  try { storage.setItem(key, legacy); storage.removeItem(legacyKey) } catch { /* Keep using the value for this page when storage rejects the write. */ }
  return legacy
}
