/**
 * Link import as CLI commands (D-015), for collecting test videos and testing the downloader:
 *
 *   pnpm cli import-link <url> --lang pt [--max-height 1080] [--name "…"] [--resume <project-id>]
 *   pnpm cli ytdlp-info
 *
 * Progress goes to stderr and the result (project id, folder) to stdout as one JSON line.
 */

import { parseArgs } from 'node:util'
import { AppError } from '@shared/errors'
import { resources } from '@veroclip/i18n'
import { ytdlpVersion } from '../media/ytdlp'
import { startLinkImport, ytdlpTools } from '../pipeline/import-link'
import { registerCliCommand } from './index'
import { progressPrinter } from './progress'

function messageFor(code: string): string {
  const errors = resources.en.translation.errors as Record<string, string>
  return errors[code] ?? code
}

registerCliCommand('import-link', {
  summary: 'Create a project by downloading a video from a link (yt-dlp)',
  usage: 'import-link <url> --lang <code> [--max-height 1080] [--name <name>] [--resume <id>]',
  async run(ctx, argv) {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        lang: { type: 'string', default: 'en' },
        name: { type: 'string' },
        'max-height': { type: 'string', default: '1080' },
        resume: { type: 'string' },
      },
    })
    const url = positionals[0]
    if (!url) return 2
    const maxHeight = Number(values['max-height'])
    const p = progressPrinter()
    const t0 = Date.now()
    let audioAt: number | null = null
    const handle = startLinkImport(ctx, {
      url,
      language: values.lang ?? 'en',
      name: values.name,
      maxHeight,
      resumeProjectId: values.resume,
      onProgress: (stage, fraction) => p.update(stage, fraction),
    })
    handle.audioReady.then(
      (a) => {
        audioAt = (Date.now() - t0) / 1000
        p.done()
        console.error(`audio ready after ${audioAt.toFixed(1)} s: ${a.audioFile}`)
      },
      () => {},
    )
    try {
      const r = await handle.done
      p.done()
      console.log(
        JSON.stringify({ ...r, audioReadySec: audioAt, totalSec: (Date.now() - t0) / 1000 }),
      )
      return 0
    } catch (err) {
      p.done()
      if (err instanceof AppError) {
        console.error(`error ${err.code}: ${messageFor(err.code)}`)
        console.error(`detail: ${err.message}`)
        return 1
      }
      throw err
    }
  },
})

registerCliCommand('ytdlp-info', {
  summary: 'Show which yt-dlp and Deno the app would use, and their versions',
  usage: 'ytdlp-info',
  async run(ctx) {
    const tools = await ytdlpTools(ctx)
    console.log(JSON.stringify({ ...tools, version: await ytdlpVersion(tools) }, null, 2))
    return 0
  },
})
