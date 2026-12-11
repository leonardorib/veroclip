// Checks on the static website in apps/website/public. The pages are hand-written HTML, so
// these catch what a build step would: broken links, a stale version, the two languages
// drifting apart, prices that no longer match the README.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/** The site's public address. Moving to a custom domain means changing it here and in the files. */
const SITE = 'https://veroclip.com/'
const BASE_PATH = new URL(SITE).pathname
const PUBLIC = path.join(import.meta.dirname, '..', 'public')
const ROOT = path.join(import.meta.dirname, '..', '..', '..')

const PAGES = [
  { file: 'index.html', url: SITE, lang: 'en' },
  { file: 'pt-br/index.html', url: `${SITE}pt-br/`, lang: 'pt-BR' },
]
const HTML_FILES = [...PAGES.map((p) => p.file), '404.html']
const TEXT_FILES = [...HTML_FILES, 'robots.txt', 'sitemap.xml', 'llms.txt']

const read = (file: string) => fs.readFileSync(path.join(PUBLIC, file), 'utf8')
const all = (re: RegExp, text: string) => [...text.matchAll(re)].map((m) => m[1] ?? '')
const decode = (text: string) =>
  text
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

function jsonLd(html: string) {
  const block = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)?.[1]
  if (!block) throw new Error('no JSON-LD')
  return JSON.parse(block) as { '@graph': Array<Record<string, unknown>> }
}

describe('website', () => {
  it('links only to files that exist', () => {
    for (const file of HTML_FILES) {
      const html = read(file)
      const refs = all(/\s(?:href|src)="([^"]+)"/g, html).filter(
        (ref) => !/^(https?:|mailto:|#)/.test(ref),
      )
      for (const ref of refs) {
        const clean = ref.split(/[?#]/)[0] ?? ''
        const target = clean.startsWith('/')
          ? path.join(PUBLIC, clean.slice(BASE_PATH.length))
          : path.join(PUBLIC, path.dirname(file), clean)
        const resolved = clean.endsWith('/') ? path.join(target, 'index.html') : target
        expect(fs.existsSync(resolved), `${file} → ${ref}`).toBe(true)
      }
    }
    const css = read('styles.css')
    for (const ref of all(/url\("?([^")]+)"?\)/g, css)) {
      expect(fs.existsSync(path.join(PUBLIC, ref)), `styles.css → ${ref}`).toBe(true)
    }
  })

  it('points in-page links at ids on the same page', () => {
    for (const { file } of PAGES) {
      const html = read(file)
      const ids = new Set(all(/\sid="([^"]+)"/g, html))
      for (const anchor of all(/\shref="#([^"]+)"/g, html)) {
        expect(ids.has(anchor), `${file} → #${anchor}`).toBe(true)
      }
    }
  })

  it('loads nothing from other sites', () => {
    for (const file of HTML_FILES) {
      const html = read(file)
      const sources = all(/<(?:script|img|iframe|video|audio|source)\b[^>]*\ssrc="([^"]+)"/g, html)
      expect(
        sources.filter((src) => /^(https?:)?\/\//.test(src)),
        file,
      ).toEqual([])
      for (const tag of html.match(/<link\b[^>]*>/g) ?? []) {
        if (/rel="(?:canonical|alternate)"/.test(tag)) continue
        expect(tag, file).not.toMatch(/href="(?:https?:)?\/\//)
      }
    }
    const css = read('styles.css')
    expect(css).not.toMatch(/@import|url\("?(?:https?:)?\/\//)
  })

  it("uses the site's address for every self-reference", () => {
    for (const page of PAGES) {
      const html = read(page.file)
      expect(/<link rel="canonical" href="([^"]+)"/.exec(html)?.[1]).toBe(page.url)
      expect(/<meta property="og:url" content="([^"]+)"/.exec(html)?.[1]).toBe(page.url)
      expect(/<html lang="([^"]+)"/.exec(html)?.[1]).toBe(page.lang)
      const alternates = Object.fromEntries(
        [...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)"/g)].map((m) => [
          m[1],
          m[2],
        ]),
      )
      expect(alternates).toEqual({ en: SITE, 'pt-BR': `${SITE}pt-br/`, 'x-default': SITE })
    }
    // Nothing left from the first address (GitHub Pages), and every link to the site uses SITE.
    const host = new URL(SITE).host
    for (const file of TEXT_FILES) {
      const text = read(file)
      expect(text, file).not.toMatch(/github\.io/)
      for (const url of all(/(https?:\/\/(?:www\.)?veroclip\.com[^\s"'<)]*)/g, text)) {
        expect(url.startsWith(SITE), `${file}: ${url}`).toBe(true)
      }
    }
    // The Worker serves the domain SITE names (apps/website/wrangler.jsonc).
    const config = JSON.parse(
      fs
        .readFileSync(path.join(PUBLIC, '..', 'wrangler.jsonc'), 'utf8')
        .replace(/^\s*\/\/.*$/gm, ''),
    ) as {
      assets: { directory: string }
      routes: Array<{ pattern: string; custom_domain: boolean }>
    }
    expect(config.assets.directory).toBe('./public')
    expect(config.routes).toContainEqual({ pattern: host, custom_domain: true })
  })

  it('downloads the version the app is at', () => {
    const { version } = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'apps', 'desktop', 'package.json'), 'utf8'),
    ) as { version: string }
    const release = `https://github.com/leonardorib/veroclip/releases/download/v${version}/`
    const expected = [
      `${release}VeroClip-${version}-mac-arm64.dmg`,
      `${release}VeroClip-${version}-win-x64-setup.exe`,
    ]
    for (const { file } of PAGES) {
      const html = read(file)
      const downloads = all(/href="([^"]*\/releases\/download\/[^"]+)"/g, html)
      expect(downloads.length, file).toBeGreaterThan(0)
      for (const link of downloads) expect(expected, file).toContain(link)
      expect(html, file).toContain(`${version} `)
      const app = jsonLd(html)['@graph'].find((n) => n['@type'] === 'SoftwareApplication')
      expect(app?.softwareVersion).toBe(version)
    }
  })

  it('keeps the structured FAQ identical to the visible one', () => {
    for (const { file } of PAGES) {
      const html = read(file)
      const faq = jsonLd(html)['@graph'].find((n) => n['@type'] === 'FAQPage') as {
        mainEntity: Array<{ name: string; acceptedAnswer: { text: string } }>
      }
      const visible = [
        ...html.matchAll(
          /<details[^>]*>\s*<summary><h3>([\s\S]*?)<\/h3><\/summary>\s*<p>([\s\S]*?)<\/p>/g,
        ),
      ].map((m) => ({ q: decode(m[1] ?? ''), a: decode(m[2] ?? '') }))
      expect(visible.length, file).toBeGreaterThan(5)
      expect(
        faq.mainEntity.map((e) => ({ q: e.name, a: e.acceptedAnswer.text })),
        file,
      ).toEqual(visible)
    }
  })

  it('has the same structure and numbers in both languages', () => {
    const [en, pt] = PAGES.map((p) => read(p.file)) as [string, string]
    const shape = (html: string) => ({
      ids: all(/\sid="([^"]+)"/g, html),
      sections: all(/<section class="([^"]+)"/g, html),
      faq: (html.match(/<details/g) ?? []).length,
      costRows: all(/<tr (data-h="[^>]+)>/g, html),
      bars: all(/<li (?:class="us" )?style="([^"]+)"/g, html),
      trim: all(/data-dur="([^"]+)" aria-pressed="([^"]+)"/g, html),
      pickers: all(/data-pick="([^"]+)"/g, html),
      shots: all(/data-for="([^"]+)"/g, html),
    })
    expect(shape(pt)).toEqual(shape(en))
  })

  it("matches the README's monthly costs", () => {
    const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
    const rows = [
      ...readme.matchAll(
        /^\| (\d+) hours \| \*\*\$([\d.]+)\*\* \| \$(\d+) \| \$(\d+) \([^)]*\) \| \$(\d+) \([^)]*\) \|$/gm,
      ),
    ].map((m) => ({ h: m[1], vero: m[2], local: m[3], opus: m[4], klap: m[5] }))
    expect(rows.length).toBeGreaterThan(0)
    const site = [
      ...read('index.html').matchAll(
        /<tr data-h="(\d+)" data-vero="([\d.]+)" data-local="(\d+)" data-opus="(\d+)" data-klap="(\d+)">/g,
      ),
    ].map((m) => ({ h: m[1], vero: m[2], local: m[3], opus: m[4], klap: m[5] }))
    expect(site).toEqual(rows)
  })

  it('offers every language in each page’s picker, marking its own', () => {
    for (const page of PAGES) {
      const list = /<ul class="lang-list">([\s\S]*?)<\/ul>/.exec(read(page.file))?.[1]
      expect(list, page.file).toBeDefined()
      const links = [
        ...(list ?? '').matchAll(
          /<a href="([^"]+)" hreflang="([^"]+)" lang="([^"]+)"( aria-current="page")?>/g,
        ),
      ].map((m) => ({
        url: new URL(m[1] ?? '', page.url).href,
        hreflang: m[2],
        lang: m[3],
        current: Boolean(m[4]),
      }))
      expect(links, page.file).toEqual(
        PAGES.map((p) => ({ url: p.url, hreflang: p.lang, lang: p.lang, current: p === page })),
      )
    }
  })

  it('gives every image alt text and dimensions', () => {
    for (const file of HTML_FILES) {
      for (const img of read(file).match(/<img\b[^>]*>/g) ?? []) {
        expect(img, file).toMatch(/\salt="/)
        expect(img, file).toMatch(/\swidth="\d+" height="\d+"/)
      }
    }
  })

  it('ships demo data the script can read', () => {
    for (const { file } of PAGES) {
      for (const block of all(
        /<script type="application\/json" class="demo-data">([\s\S]*?)<\/script>/g,
        read(file),
      )) {
        const segments = JSON.parse(block) as Array<{ shot: string; text: string }>
        for (const s of segments) {
          expect(['a', 'b', 'wide']).toContain(s.shot)
          expect(s.text.length).toBeGreaterThan(0)
        }
      }
    }
  })
})
