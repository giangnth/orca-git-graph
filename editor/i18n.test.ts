// The locale files are read from disk here, the way the editor fetches them from the plugin's own
// files. Orca's `locale` tags are BCP-47 (`vi`, `vi-VN`, `en-US`).
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, describe, test } from 'orca/testing'
import { createT, format, pickLocale } from './i18n.ts'

const readLocale = (name: string): Record<string, string> =>
  JSON.parse(readFileSync(join(import.meta.dirname, '..', 'locales', `${name}.json`), 'utf8'))
const en = readLocale('en')
const vi = readLocale('vi')
const placeholders = (text: string): string[] => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()

describe('pickLocale', () => {
  test('vi and every vi-* tag choose vi, whatever the case', () => {
    for (const tag of ['vi', 'vi-VN', 'VI', 'vi-vn', 'vi_VN']) assert.equal(pickLocale(tag), 'vi', tag)
  })

  test('every other tag, an empty one and a missing one choose en', () => {
    for (const tag of ['en', 'en-US', 'fr', 'fr-CA', 'zh-Hant', 'vie', 'viz', '', undefined, null]) assert.equal(pickLocale(tag), 'en', String(tag))
  })
})

describe('locale files', () => {
  test('en.json and vi.json have the same keys', () => {
    assert.deepEqual(Object.keys(vi).sort(), Object.keys(en).sort())
  })

  test('every text is a non-empty string, and both languages use the same {placeholders}', () => {
    for (const [key, text] of Object.entries(en)) {
      assert.equal(typeof text === 'string' && text.trim() !== '', true, `en ${key}`)
      assert.equal(typeof vi[key] === 'string' && vi[key].trim() !== '', true, `vi ${key}`)
      assert.deepEqual(placeholders(vi[key]), placeholders(text), key)
    }
  })

  test('the two languages differ for the words people read (no vi key is a copy-paste of en)', () => {
    assert.notEqual(vi['toolbar.refresh'], en['toolbar.refresh'])
  })
})

describe('keys in the code', () => {
  const editorDir = import.meta.dirname
  const code = readdirSync(editorDir)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .map((name) => readFileSync(join(editorDir, name), 'utf8'))
    .join('\n')
  // `t('key'` calls, plus the agent states that graph.ts maps to keys, plus the two workspace
  // statuses that `workspaceStatusBadge` reads as `status.${status}`.
  const used = new Set([...code.matchAll(/\bt\('([\w.-]+)'/g), ...code.matchAll(/: '(agent\.\w+)'/g)].map((m) => m[1]))
  for (const key of ['status.todo', 'status.completed']) used.add(key)

  test('every key the code asks for is in en.json and vi.json', () => {
    assert.deepEqual([...used].filter((key) => !(key in en) || !(key in vi)).sort(), [])
  })

  test('every key in en.json is used by the code', () => {
    assert.deepEqual(Object.keys(en).filter((key) => !used.has(key)).sort(), [])
  })
})

describe('createT', () => {
  const t = createT({ 'a.b': 'Xin chào {name}, {n} mục' }, { 'a.b': 'Hello {name}', 'only.en': 'English only' })

  test('fills {name} placeholders with the given values', () => {
    assert.equal(t('a.b', { name: 'Lan', n: 3 }), 'Xin chào Lan, 3 mục')
  })

  test('a key missing from the chosen language falls back to en, and a key in neither shows the key itself', () => {
    assert.equal(t('only.en'), 'English only')
    assert.equal(t('nowhere'), 'nowhere')
  })

  test('a placeholder with no value stays visible instead of vanishing', () => {
    assert.equal(format('{n} files', {}), '{n} files')
  })

  test('a value is never read as a template: braces and $ inside it are kept as typed', () => {
    assert.equal(format('Open {name}', { name: '{n} $1' }), 'Open {n} $1')
  })
})
