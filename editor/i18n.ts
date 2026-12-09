// Translations for the Graph tab. The texts live in `locales/<locale>.json` and are fetched from
// the plugin's own files (a frame can reach nothing else), so there is no build step.

export type Locale = 'en' | 'vi'
export type Messages = Readonly<Record<string, string>>
export type Params = Record<string, string | number>

/** `vi` and every `vi-*` tag choose Vietnamese. Every other tag, and none, choose English. */
export function pickLocale(tag: string | null | undefined): Locale {
  return /^vi(?:[-_]|$)/i.test(tag ?? '') ? 'vi' : 'en'
}

/** Replaces each `{name}` with its value. A name with no value stays as it is, so the gap shows. */
export function format(template: string, params: Params = {}): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole))
}

/** A `t` that reads `primary`, then `fallback`, and shows the key itself when neither has it. */
export function createT(primary: Messages, fallback: Messages): (key: string, params?: Params) => string {
  return (key, params) => format(primary[key] ?? fallback[key] ?? key, params)
}

async function fetchMessages(locale: Locale): Promise<Messages> {
  const response = await fetch(new URL(`../locales/${locale}.json`, import.meta.url))
  if (!response.ok) throw new Error(`locales/${locale}.json: HTTP ${response.status}`)
  return (await response.json()) as Messages
}

let translate = createT({}, {})

/** Loads the language for `tag` (and English as the fallback) and makes `t` use it. */
export async function initI18n(tag: string | null | undefined): Promise<Locale> {
  const locale = pickLocale(tag)
  const english = await fetchMessages('en')
  translate = createT(locale === 'en' ? english : await fetchMessages(locale), english)
  return locale
}

export function t(key: string, params?: Params): string {
  return translate(key, params)
}
