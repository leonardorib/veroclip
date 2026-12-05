// Draws the app icons from the VeroClip mark (src/renderer/src/components/logo.tsx), in
// Chromium so they match the app:
// - build/icon-mac.png follows Apple's icon grid (the tile is 824 of 1024 px);
// - build/icon-win.png is the in-app mark, with the tile filling almost the whole image.
// electron-builder makes the .icns and .ico from them. The color is the --brand token,
// read from styles.css. Run it after changing the mark or the token:
//   pnpm --filter @veroclip/desktop icons
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow } from 'electron'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const css = readFileSync(join(root, 'src/renderer/src/styles.css'), 'utf8')
const brand = /--brand:\s*([^;]+);/.exec(css)?.[1]?.trim()
if (!brand) throw new Error('No --brand token in styles.css')

const SIZE = 1024
const ICONS = [
  // Apple's grid: a 824 px tile, 100 px in from each edge, corner radius about 185 px.
  { file: 'icon-mac.png', inset: (100 / SIZE) * 32, radius: (185.4 / SIZE) * 32 },
  // The in-app mark as it is: the tile spans 2..30 of 32 units, radius 8.
  { file: 'icon-win.png', inset: 2, radius: 8 },
]

/** The mark in a 32-unit box, its tile from `inset` to 32 - `inset`. Shapes as in logo.tsx. */
function svg({ inset, radius }) {
  const s = (32 - 2 * inset) / 28
  const t = inset - 2 * s
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="${SIZE}" height="${SIZE}">
<g transform="translate(${t} ${t}) scale(${s})">
<rect x="2" y="2" width="28" height="28" rx="${radius / s}" fill="${brand}"/>
<rect x="5" y="10.5" width="22" height="11" rx="2.2" fill="none" stroke="white" stroke-opacity="0.5" stroke-width="1.8"/>
<rect x="14.5" y="6" width="7.5" height="20" rx="2" fill="white"/>
</g>
</svg>`
}

// Not a top-level await: in an ES module entry it would hold back Electron's ready event.
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: SIZE,
    height: SIZE,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: { offscreen: true },
  })
  for (const icon of ICONS) {
    const html = `<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block}</style>${svg(icon)}`
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    await new Promise((resolve) => setTimeout(resolve, 300))
    let image = await win.webContents.capturePage()
    if (image.getSize().width !== SIZE) image = image.resize({ width: SIZE, quality: 'best' })
    writeFileSync(join(root, 'build', icon.file), image.toPNG())
    console.log(`build/${icon.file}`)
  }
  app.quit()
})
