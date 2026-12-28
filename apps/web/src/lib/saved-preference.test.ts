import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readSavedPreference } from './saved-preference.js'

function store(initial: Record<string, string>) {
  const values = new Map(Object.entries(initial))
  return { values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) }, removeItem: (key: string) => { values.delete(key) } }
}

test('an old saved value is moved to the new key once and the old key is removed', () => {
  const storage = store({ 'tmc-theme': 'dark' })
  assert.equal(readSavedPreference('rmhtc-theme', 'tmc-theme', storage), 'dark')
  assert.deepEqual([...storage.values], [['rmhtc-theme', 'dark']])
  assert.equal(readSavedPreference('rmhtc-theme', 'tmc-theme', storage), 'dark')
})

test('a value under the new key wins and the old key is left alone', () => {
  const storage = store({ 'tmc-theme': 'dark', 'rmhtc-theme': 'light' })
  assert.equal(readSavedPreference('rmhtc-theme', 'tmc-theme', storage), 'light')
  assert.equal(storage.values.get('tmc-theme'), 'dark')
})

test('nothing saved gives null, and a rejected write still returns the old value', () => {
  assert.equal(readSavedPreference('rmhtc-theme', 'tmc-theme', store({})), null)
  const rejecting = { getItem: (key: string) => key === 'tmc-theme' ? 'dark' : null, setItem() { throw new Error('quota') }, removeItem() { throw new Error('quota') } }
  assert.equal(readSavedPreference('rmhtc-theme', 'tmc-theme', rejecting), 'dark')
})
