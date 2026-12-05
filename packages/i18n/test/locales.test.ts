import { describe, expect, it } from 'vitest'
import { pickUiLanguage } from '../src/index'
import en from '../src/locales/en.json'
import ptBR from '../src/locales/pt-BR.json'

type Tree = { [key: string]: string | Tree }

function flatten(tree: Tree, prefix = ''): Map<string, string> {
  const out = new Map<string, string>()
  for (const [k, v] of Object.entries(tree)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out.set(key, v)
    else for (const [kk, vv] of flatten(v, key)) out.set(kk, vv)
  }
  return out
}

const vars = (s: string) => [...s.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort()

describe('locales', () => {
  const a = flatten(en as Tree)
  const b = flatten(ptBR as Tree)
  it('have the same keys in EN and PT-BR', () => {
    expect([...b.keys()].filter((k) => !a.has(k))).toEqual([])
    expect([...a.keys()].filter((k) => !b.has(k))).toEqual([])
  })
  it('have no empty strings', () => {
    for (const [k, v] of [...a, ...b]) expect(v.trim(), k).not.toBe('')
  })
  it('use the same interpolation variables', () => {
    for (const [k, v] of a) expect(vars(b.get(k) ?? ''), k).toEqual(vars(v))
  })
})

describe('pickUiLanguage', () => {
  it('picks PT-BR for any Portuguese locale and EN otherwise', () => {
    expect(pickUiLanguage('pt-BR')).toBe('pt-BR')
    expect(pickUiLanguage('pt_PT')).toBe('pt-BR')
    expect(pickUiLanguage('pt')).toBe('pt-BR')
    expect(pickUiLanguage('en-US')).toBe('en')
    expect(pickUiLanguage('es-ES')).toBe('en')
    expect(pickUiLanguage(undefined)).toBe('en')
  })
})

describe('keys', () => {
  it('never contain ":" (i18next reads it as a namespace separator)', () => {
    for (const k of flatten(en as Tree).keys()) expect(k, k).not.toContain(':')
  })
})
