// Renders the images that can't be SVG: the link previews (og.png, og-pt-br.png, 1200 × 630)
// and apple-touch-icon.png, from the site's own fonts, styles and drawing. Run it after
// changing the headline, the brand color or img/scene.svg.
// Usage: pnpm --filter @veroclip/website images
import path from 'node:path'
import { chromium } from 'playwright'
import { PUBLIC_DIR, serve } from './serve.mjs'

const PREVIEWS = [
  {
    file: 'og.png',
    lang: 'en',
    title: 'Short clips from long videos, made on <mark>your own computer</mark>.',
    line: 'Free and open source · Windows and macOS · An OpusClip alternative',
    caption: ['Most', 'people', 'quit', 'right', 'before'],
    size: 70,
  },
  {
    file: 'og-pt-br.png',
    lang: 'pt-BR',
    title: 'Cortes curtos de vídeos longos, feitos no <mark>seu próprio computador</mark>.',
    line: 'Gratuito e de código aberto · Windows e macOS · Alternativa&nbsp;ao&nbsp;OpusClip',
    caption: ['A', 'maioria', 'desiste', 'logo', 'antes'],
    size: 62,
  },
]

const MARK = `<svg viewBox="0 0 32 32"><rect x="2" y="2" width="28" height="28" rx="8" fill="var(--brand)"/><rect x="5" y="10.5" width="22" height="11" rx="2.2" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="1.8"/><rect x="14.5" y="6" width="7.5" height="20" rx="2" fill="#fff"/></svg>`

function preview(base, p) {
  const words = p.caption
    .map((w, i) => `<span class="w${i === 2 ? ' on' : ''}">${w}</span>`)
    .join(' ')
  return `<!doctype html><html lang="${p.lang}"><head><base href="${base}"><link rel="stylesheet" href="styles.css">
<style>
  :root { color-scheme: light; }
  body { width: 1200px; height: 630px; overflow: hidden; position: relative; }
  .brand { position: absolute; left: 64px; top: 56px; font-size: 30px; gap: 14px; }
  .brand svg { width: 46px; height: 46px; }
  h1 { position: absolute; left: 64px; top: 150px; width: 700px; font-size: ${p.size}px; line-height: 1; }
  h1 mark { background: var(--brand); color: var(--on-brand); border-radius: .12em; padding: 0 .08em; margin: 0 -.08em;
    box-decoration-break: clone; -webkit-box-decoration-break: clone; }
  .tagline { position: absolute; left: 64px; bottom: 52px; width: 680px; font: 500 21px/1.35 var(--font-sans); color: var(--ink-2); }
  .tall { position: absolute; right: 72px; top: 54px; width: 294px; box-shadow: 0 24px 50px -20px rgb(20 12 4 / .55); }
</style></head>
<body data-shot="a" data-template="karaoke">
  <span class="brand">${MARK}<span>VeroClip</span></span>
  <h1 class="display">${p.title}</h1>
  <p class="tagline">${p.line}</p>
  <div class="frame tall"><div class="pane full"><img src="img/scene.svg" alt=""></div>
    <p class="cap"><span class="line">${words}</span></p></div>
</body></html>`
}

async function launch() {
  try {
    return await chromium.launch()
  } catch {
    return await chromium.launch({ channel: 'chrome' })
  }
}

const server = await serve(0)
const browser = await launch()
try {
  for (const p of PREVIEWS) {
    const page = await browser.newPage({ viewport: { width: 1200, height: 630 } })
    await page.goto(server.url)
    await page.setContent(preview(server.url, p), { waitUntil: 'networkidle' })
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: path.join(PUBLIC_DIR, p.file) })
    console.log(p.file)
    await page.close()
  }
  const icon = await browser.newPage({ viewport: { width: 180, height: 180 } })
  await icon.goto(server.url)
  await icon.setContent(
    `<base href="${server.url}"><link rel="stylesheet" href="styles.css"><style>body{margin:0;background:var(--brand)}svg{width:180px;height:180px}</style>
     <svg viewBox="2 2 28 28"><rect x="5" y="10.5" width="22" height="11" rx="2.2" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="1.8"/><rect x="14.5" y="6" width="7.5" height="20" rx="2" fill="#fff"/></svg>`,
    { waitUntil: 'networkidle' },
  )
  await icon.screenshot({ path: path.join(PUBLIC_DIR, 'apple-touch-icon.png') })
  console.log('apple-touch-icon.png')
} finally {
  await browser.close()
  server.close()
}
