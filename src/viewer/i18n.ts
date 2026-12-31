import { ja } from './ja.ts'

export type Lang = 'en' | 'ja'
export const LANGS: Record<Lang, string> = { en: 'English', ja: '日本語' }
const KEY = 'sparrow-lang',
  known = (s: string | null | undefined): s is Lang => s === 'en' || s === 'ja'

/** `?lang=` wins, then the language chosen last time, then the browser setting. Anything else falls back to English. */
function detect(): Lang {
  if (typeof location === 'undefined') return 'en'
  const asked = new URLSearchParams(location.search).get('lang')
  if (known(asked)) return asked
  let saved: string | null = null
  try {
    saved = localStorage.getItem(KEY)
  } catch {
    // Storage can be blocked. The browser setting still works.
  }
  if (known(saved)) return saved
  return navigator.language.toLowerCase().startsWith('ja') ? 'ja' : 'en'
}
export const lang: Lang = detect()

/** The English text is the key. `{0}`, `{1}` … are replaced by the arguments. */
export function t(text: string, ...values: (string | number)[]): string {
  const s = lang === 'ja' ? (ja[text] ?? text) : text
  return values.length ? s.replace(/\{(\d)\}/g, (_, i: string) => `${values[+i]}`) : s
}

/** Remembers the language and reloads the page in it. */
export function setLang(next: Lang): void {
  try {
    localStorage.setItem(KEY, next)
  } catch {
    // Not remembered, but the URL below still applies it.
  }
  const url = new URL(location.href)
  url.searchParams.set('lang', next)
  location.replace(url)
}
