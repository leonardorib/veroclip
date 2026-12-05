// Runs the whole pipeline inside a PACKAGED build (fuses on): import a fixture,
// transcribe (sherpa-onnx in a utility process), find clips (offline sample runner),
// analyze faces (hidden window: YuNet for Everyone clips), export a clip, and check the file.
// Usage: node scripts/check-packaged-pipeline.mjs <VeroClip executable> <models dir> <out dir> [port]
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const [exe, modelsDir, outDir, port = '9351'] = process.argv.slice(2)
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
fs.mkdirSync(outDir, { recursive: true })
const dataDir = fs.mkdtempSync(path.join(outDir, 'data-'))
const exportDir = fs.mkdtempSync(path.join(outDir, 'exports-'))
const child = spawn(exe, [`--remote-debugging-port=${port}`], {
  env: {
    ...process.env,
    VEROCLIP_DATA_DIR: dataDir,
    VEROCLIP_MODELS_DIR: modelsDir,
    VEROCLIP_TEST: '1',
    VEROCLIP_SAMPLE_AI: '1',
  },
  stdio: 'ignore',
})
const t0 = Date.now()
const log = (m) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${m}`)
let browser
try {
  for (let i = 0; i < 60 && !browser; i++) {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null)
    if (!browser) await new Promise((r) => setTimeout(r, 300))
  }
  const ctx = browser.contexts()[0]
  const page =
    ctx.pages().find((p) => p.url().includes('index.html')) ?? (await ctx.waitForEvent('page'))
  await page.waitForFunction(() => !!window.veroclip)
  const invoke = (c, i) => page.evaluate(([c, i]) => window.veroclip.invoke(c, i), [c, i])
  const imp = await invoke('projects:importFile', {
    path: path.join(repo, 'fixtures', 'talk-en-16x9.mp4'),
    language: 'en',
  })
  if (!imp.ok) throw new Error(`import failed: ${JSON.stringify(imp.error)}`)
  const id = imp.value.id
  log(`imported ${id}`)
  let project
  for (;;) {
    project = (await invoke('projects:get', { id })).value
    if (project.status === 'ready' || project.status === 'failed') break
    await new Promise((r) => setTimeout(r, 500))
  }
  log(`processing ${project.status} ${project.errorCode ?? ''} clips=${project.clipCount}`)
  if (project.status !== 'ready') throw new Error('processing failed')
  const clips = (await invoke('projects:clips', { id })).value.clips
  const job = (
    await invoke('export:start', {
      projectId: id,
      clipIds: [clips[0].id],
      aspects: ['9:16'],
      quality: 'standard',
      folder: exportDir,
    })
  ).value
  for (;;) {
    const files = fs.readdirSync(exportDir).filter((f) => f.endsWith('.mp4') && !f.startsWith('.'))
    if (files.length) {
      log(`exported ${files[0]} (${fs.statSync(path.join(exportDir, files[0])).size} bytes)`)
      break
    }
    if (Date.now() - t0 > 240000) throw new Error(`export timed out (job ${job.id})`)
    await new Promise((r) => setTimeout(r, 500))
  }
  const layout = JSON.parse(
    fs.readFileSync(path.join(dataDir, 'Projects', id, 'layout.json'), 'utf8'),
  )
  // Every clip's faces, found by YuNet (the Everyone default, D-026): it proves the
  // runtime's WASM, its .mjs and the model load from the app scheme with fuses on.
  const facesDir = path.join(dataDir, 'Projects', id, 'faces')
  for (const c of clips) {
    const faces = JSON.parse(fs.readFileSync(path.join(facesDir, `${c.id}.json`), 'utf8'))
    if (faces.detector !== 'yunet' || faces.frames.length === 0) {
      throw new Error(`clip ${c.id}: faces by ${faces.detector}, ${faces.frames.length} frames`)
    }
  }
  log(
    `layout.json has ${Object.keys(layout.clips).length} clip layouts; faces analyzed by YuNet for ${clips.length} clips`,
  )
} finally {
  await browser?.close().catch(() => {})
  child.kill()
}
