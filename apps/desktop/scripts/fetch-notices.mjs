// Downloads the license texts listed in apps/desktop/notices/sources.json into
// apps/desktop/notices/texts/ (committed). Run it after changing a pin:
//   node apps/desktop/scripts/fetch-notices.mjs
// A `url` text is fetched as is. A `wheel` text is read out of the smallest wheel of that
// PyPI release, checked against PyPI's SHA-256. Texts with only a `file` are already in the
// repository and are left alone.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { unzipSync } from 'fflate'

const noticesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'notices')
const textsDir = path.join(noticesDir, 'texts')
const { groups } = JSON.parse(fs.readFileSync(path.join(noticesDir, 'sources.json'), 'utf8'))

async function get(url) {
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

const wheels = new Map()
async function wheelFiles(jsonUrl) {
  if (!wheels.has(jsonUrl)) {
    const release = JSON.parse((await get(jsonUrl)).toString('utf8'))
    const wheel = release.urls
      .filter((u) => u.filename.endsWith('.whl'))
      .sort((a, b) => a.size - b.size)[0]
    if (!wheel) throw new Error(`${jsonUrl}: no wheel`)
    const bytes = await get(wheel.url)
    const sha = createHash('sha256').update(bytes).digest('hex')
    if (sha !== wheel.digests.sha256) throw new Error(`${wheel.filename}: SHA-256 mismatch`)
    console.log(`read ${wheel.filename}`)
    wheels.set(jsonUrl, unzipSync(new Uint8Array(bytes)))
  }
  return wheels.get(jsonUrl)
}

fs.mkdirSync(textsDir, { recursive: true })
for (const group of groups) {
  for (const item of group.items) {
    for (const text of item.texts) {
      let bytes
      if (text.url) bytes = await get(text.url)
      else if (text.wheel) {
        const member = (await wheelFiles(text.wheel))[text.member]
        if (!member) throw new Error(`${text.wheel}: no ${text.member}`)
        bytes = Buffer.from(member)
      } else continue
      const body = bytes.toString('utf8').replaceAll('\r\n', '\n')
      fs.writeFileSync(path.join(textsDir, text.file), body.endsWith('\n') ? body : `${body}\n`)
      console.log(`${text.file} (${bytes.length} bytes)`)
    }
  }
}
